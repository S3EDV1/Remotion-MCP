// Remotion-MCP cloud API: single-admin V1.
// Frontend: Cloudflare Pages. This worker owns auth, projects, snapshots,
// runs, assets (R2) and the signed callback from the render runner (D1).
import {currentUser, createSession, ensureAdmin, verifyPassword, sessionCookie, clearCookie, newId} from './auth.mjs';
import {sign, verify} from './hmac.mjs';
import {registry} from './nodes.mjs';

const JSON_HEAD = {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'};
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {status, headers: {...JSON_HEAD, ...headers}});
const bad = (message, status = 400, extra = {}) => json({ok: false, error: message, ...extra}, status);
const now = () => new Date().toISOString();

async function sha256Hex(buf) {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---- validation (server side, mirrors the node contract) ----
const SCENE_TYPES = new Set(['title', 'text', 'bullets', 'outro', 'image', 'audio']);
export function validateTimeline(tl) {
  const errors = [];
  if (!tl || typeof tl !== 'object') return ['timeline must be an object'];
  const meta = tl.meta || {};
  if (!meta.title || typeof meta.title !== 'string') errors.push('meta.title is required');
  const fps = Number(meta.fps);
  if (!Number.isFinite(fps) || fps < 1 || fps > 60) errors.push('meta.fps must be 1..60');
  const scenes = Array.isArray(tl.scenes) ? tl.scenes : null;
  if (!scenes || scenes.length === 0) errors.push('timeline needs at least one scene');
  else scenes.forEach((sc, i) => {
    if (!sc || typeof sc !== 'object') return errors.push(`scene ${i + 1} is not an object`);
    if (!SCENE_TYPES.has(sc.type)) errors.push(`scene ${i + 1}: unknown type ${sc.type}`);
    const d = Number(sc.durationSec);
    if (!Number.isFinite(d) || d < 0.5 || d > 60) errors.push(`scene ${i + 1}: durationSec must be 0.5..60`);
    if (sc.type !== 'image' && sc.type !== 'audio' && !String(sc.text || '').trim()) errors.push(`scene ${i + 1}: text is empty`);
    if ((sc.type === 'image' || sc.type === 'audio') && !sc.assetId) errors.push(`scene ${i + 1}: assetId is required`);
  });
  return errors;
}

// ---- handlers ----
async function handleLogin(request, env) {
  const body = await request.json().catch(() => null);
  if (!body || !body.email || !body.password) return bad('email and password are required');
  await ensureAdmin(env, env.ADMIN_EMAIL, env.ADMIN_PASSWORD_HASH || env.ADMIN_BOOTSTRAP_PASSWORD);
  const user = await env.DB.prepare('SELECT id, email, password_hash FROM users LIMIT 1').first();
  if (!user) return bad('no admin account is configured', 500);
  if (String(body.email).toLowerCase() !== String(user.email).toLowerCase()) return bad('wrong email or password', 401);
  if (!(await verifyPassword(body.password, user.password_hash))) return bad('wrong email or password', 401);
  const token = await createSession(env, user.id);
  await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, NULL, ?, ?, ?)')
    .bind(newId('evt'), 'login', user.email, now()).run();
  return json({ok: true, user: {email: user.email}}, 200, {'set-cookie': sessionCookie(token, 30 * 24 * 3600)});
}

async function handleMe(request, env, user) {
  if (!user) return json({ok: false, authed: false}, 200);
  return json({ok: true, authed: true, user: {email: user.email}});
}

async function listProjects(env) {
  const {results} = await env.DB.prepare('SELECT id, name, updated_at, created_at FROM projects ORDER BY updated_at DESC').all();
  const out = [];
  for (const row of results) {
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM runs WHERE project_id = ?').bind(row.id).first();
    out.push({id: row.id, name: row.name, updatedAt: row.updated_at, createdAt: row.created_at, runs: count?.n || 0});
  }
  return json({ok: true, projects: out});
}

async function createProject(request, env) {
  const body = await request.json().catch(() => null);
  if (!body) return bad('body must be JSON');
  const timeline = body.timeline;
  const errors = validateTimeline(timeline);
  if (errors.length) return bad('timeline is not valid', 422, {problems: errors});
  const id = newId('prj');
  const ts = now();
  await env.DB.prepare('INSERT INTO projects (id, name, timeline, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, String(timeline.meta.title).slice(0, 120), JSON.stringify(timeline), ts, ts).run();
  return json({ok: true, project: {id, name: timeline.meta.title, timeline, createdAt: ts, updatedAt: ts}}, 201);
}

async function getProject(env, id) {
  const row = await env.DB.prepare('SELECT id, name, timeline, created_at, updated_at FROM projects WHERE id = ?').bind(id).first();
  if (!row) return bad('project not found', 404);
  const runs = await env.DB.prepare('SELECT id, status, ratio, progress, video_key, bytes, render_seconds, created_at FROM runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 20').bind(id).all();
  return json({ok: true, project: {id: row.id, name: row.name, timeline: JSON.parse(row.timeline), createdAt: row.created_at, updatedAt: row.updated_at}, runs: runs.results});
}

async function updateProject(request, env, id) {
  const body = await request.json().catch(() => null);
  if (!body || !body.timeline) return bad('timeline is required');
  const errors = validateTimeline(body.timeline);
  if (errors.length) return bad('timeline is not valid', 422, {problems: errors});
  const exists = await env.DB.prepare('SELECT id FROM projects WHERE id = ?').bind(id).first();
  if (!exists) return bad('project not found', 404);
  await env.DB.prepare('UPDATE projects SET name = ?, timeline = ?, updated_at = ? WHERE id = ?')
    .bind(String(body.timeline.meta.title).slice(0, 120), JSON.stringify(body.timeline), now(), id).run();
  return json({ok: true, updated: true});
}

async function uploadAsset(request, env) {
  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!file || typeof file === 'string') return bad('file is required');
  const bytes = await file.arrayBuffer();
  const id = newId('ast');
  const safeName = String(file.name || 'file').replace(/[^\w.\-]+/g, '_').slice(-60);
  const key = `assets/${id}/${safeName}`;
  await env.BUCKET.put(key, bytes, {httpMetadata: {contentType: file.type || 'application/octet-stream'}});
  const hash = await sha256Hex(bytes);
  await env.DB.prepare('INSERT INTO assets (id, key, name, mime, bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, key, safeName, file.type || 'application/octet-stream', bytes.byteLength, hash, now()).run();
  return json({ok: true, asset: {id, key, name: safeName, mime: file.type, bytes: bytes.byteLength, sha256: hash}}, 201);
}

async function getAsset(env, id) {
  const row = await env.DB.prepare('SELECT key, mime FROM assets WHERE id = ?').bind(id).first();
  if (!row) return bad('asset not found', 404);
  const obj = await env.BUCKET.get(row.key);
  if (!obj) return bad('asset bytes are missing from R2', 410);
  return new Response(obj.body, {headers: {'content-type': row.mime || 'application/octet-stream', 'cache-control': 'private, max-age=3600'}});
}

async function dispatchRender(env, {runId, snapshotKey, ratio, callbackUrl}) {
  if (!env.GITHUB_TOKEN || !env.RENDER_REPO || !env.RENDER_WORKFLOW) {
    return 'not-dispatched: render repo token or coordinates are not configured';
  }
  const res = await fetch(`https://api.github.com/repos/${env.RENDER_REPO}/actions/workflows/${env.RENDER_WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: {authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'remotion-mcp-worker'},
    body: JSON.stringify({ref: env.RENDER_REF || 'main', inputs: {run_id: runId, snapshot_key: snapshotKey, ratio, callback_url: callbackUrl}}),
  });
  return res.ok ? 'dispatched' : `dispatch-failed: ${res.status}`;
}

async function requestRender(request, env, projectId, baseUrl) {
  const body = await request.json().catch(() => ({}));
  const row = await env.DB.prepare('SELECT id, name, timeline FROM projects WHERE id = ?').bind(projectId).first();
  if (!row) return bad('project not found', 404);
  const timeline = JSON.parse(row.timeline);
  const errors = validateTimeline(timeline);
  if (errors.length) return bad('timeline is not valid', 422, {problems: errors});

  // immutable snapshot: the render never reads the live project row
  const snapshot = {
    version: 1,
    runId: null,
    projectId,
    projectName: row.name,
    ratio: body.ratio || '9x16',
    timeline,
    assets: await referencedAssets(env, timeline),
    createdAt: now(),
  };
  const runId = newId('run');
  snapshot.runId = runId;
  const snapshotBody = new TextEncoder().encode(JSON.stringify(snapshot));
  const snapshotKey = `snapshots/${runId}.json`;
  await env.BUCKET.put(snapshotKey, snapshotBody, {httpMetadata: {contentType: 'application/json'}});
  const hash = await sha256Hex(snapshotBody);
  const snapshotId = newId('snp');
  const ts = now();
  await env.DB.prepare('INSERT INTO snapshots (id, project_id, r2_key, sha256, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(snapshotId, projectId, snapshotKey, hash, ts).run();
  await env.DB.prepare('INSERT INTO runs (id, project_id, snapshot_id, status, ratio, progress, dispatch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)')
    .bind(runId, projectId, snapshotId, 'queued', snapshot.ratio, 'pending', ts, ts).run();
  await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(newId('evt'), runId, 'run.created', JSON.stringify({snapshotKey, sha256: hash}), ts).run();

  const dispatch = await dispatchRender(env, {runId, snapshotKey, ratio: snapshot.ratio, callbackUrl: `${baseUrl}/api/render-callback`});
  await env.DB.prepare('UPDATE runs SET status = ?, dispatch = ?, updated_at = ? WHERE id = ?')
    .bind(dispatch === 'dispatched' ? 'dispatched' : 'queued', dispatch, now(), runId).run();
  return json({ok: true, run: {id: runId, status: dispatch === 'dispatched' ? 'dispatched' : 'queued', dispatch, snapshotKey, sha256: hash}}, 202);
}

async function referencedAssets(env, timeline) {
  const ids = [...new Set((timeline.scenes || []).map((s) => s.assetId).filter(Boolean))];
  const out = [];
  for (const id of ids) {
    const row = await env.DB.prepare('SELECT id, key, mime, sha256, bytes FROM assets WHERE id = ?').bind(id).first();
    if (row) out.push(row);
  }
  return out;
}

async function renderCallback(request, env) {
  const raw = await request.text();
  const signature = request.headers.get('x-signature') || '';
  if (!env.CALLBACK_SECRET) return bad('callback secret is not configured', 500);
  if (!(await verify(env.CALLBACK_SECRET, raw, signature))) return bad('bad signature', 401);
  const body = JSON.parse(raw || '{}');
  const runId = body.runId;
  if (!runId) return bad('runId is required');
  const run = await env.DB.prepare('SELECT id, status FROM runs WHERE id = ?').bind(runId).first();
  if (!run) return bad('run not found', 404);

  const status = body.status === 'done' ? 'done' : body.status === 'failed' ? 'failed' : body.status === 'running' ? 'running' : null;
  if (!status) return bad('status must be running, done or failed');

  if (status === 'done') {
    if (!body.r2Key) return bad('r2Key is required for a done run');
    const obj = await env.BUCKET.head(body.r2Key);
    if (!obj) return bad('the runner reported done but the MP4 is not in R2', 409);
  }
  await env.DB.prepare('UPDATE runs SET status = ?, progress = ?, video_key = COALESCE(?, video_key), bytes = COALESCE(?, bytes), render_seconds = COALESCE(?, render_seconds), error_code = ?, error_message = ?, updated_at = ? WHERE id = ?')
    .bind(status, status === 'done' ? 100 : Number(body.progress) || 0, body.r2Key || null, body.bytes ?? null, body.renderSeconds ?? null, body.error?.code || null, body.error?.message || null, now(), runId).run();
  await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(newId('evt'), runId, `run.${status}`, JSON.stringify({r2Key: body.r2Key || null, bytes: body.bytes ?? null}), now()).run();
  return json({ok: true, runId, status});
}

async function listRuns(env, projectId) {
  const q = projectId
    ? env.DB.prepare('SELECT * FROM runs WHERE project_id = ? ORDER BY created_at DESC LIMIT 50').bind(projectId)
    : env.DB.prepare('SELECT * FROM runs ORDER BY created_at DESC LIMIT 50');
  const {results} = await q.all();
  return json({ok: true, runs: results});
}

async function getRun(env, id) {
  const run = await env.DB.prepare('SELECT * FROM runs WHERE id = ?').bind(id).first();
  if (!run) return bad('run not found', 404);
  const events = await env.DB.prepare('SELECT kind, detail, created_at FROM events WHERE run_id = ? ORDER BY created_at').bind(id).all();
  const snapshot = await env.DB.prepare('SELECT r2_key, sha256 FROM snapshots WHERE id = ?').bind(run.snapshot_id).first();
  return json({ok: true, run, snapshot, events: events.results});
}

async function getVideo(env, id) {
  const run = await env.DB.prepare('SELECT video_key FROM runs WHERE id = ?').bind(id).first();
  if (!run?.video_key) return bad('this run has no video yet', 404);
  const obj = await env.BUCKET.get(run.video_key);
  if (!obj) return bad('video bytes are missing from R2', 410);
  return new Response(obj.body, {headers: {'content-type': 'video/mp4', 'cache-control': 'private, max-age=3600'}});
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method;

    if (path === '/api/login' && method === 'POST') return handleLogin(request, env);
    if (path === '/api/render-callback' && method === 'POST') return renderCallback(request, env);

    const user = await currentUser(request, env);
    if (path === '/api/me') return handleMe(request, env, user);
    if (path === '/api/logout' && method === 'POST') {
      if (user) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(user.token).run();
      return json({ok: true}, 200, {'set-cookie': clearCookie()});
    }
    if (path.startsWith('/api/') && !user) return bad('sign in first', 401);

    if (path === '/api/nodes') return json({ok: true, ...registry()});
    if (path === '/api/projects' && method === 'GET') return listProjects(env);
    if (path === '/api/projects' && method === 'POST') return createProject(request, env);
    if (path === '/api/assets' && method === 'POST') return uploadAsset(request, env);
    if (path === '/api/runs' && method === 'GET') return listRuns(env, url.searchParams.get('project'));

    const assetMatch = path.match(/^\/api\/assets\/([\w-]+)$/);
    if (assetMatch) return getAsset(env, assetMatch[1]);
    const projectMatch = path.match(/^\/api\/projects\/([\w-]+)$/);
    if (projectMatch && method === 'GET') return getProject(env, projectMatch[1]);
    if (projectMatch && method === 'PUT') return updateProject(request, env, projectMatch[1]);
    const renderMatch = path.match(/^\/api\/projects\/([\w-]+)\/render$/);
    if (renderMatch && method === 'POST') return requestRender(request, env, renderMatch[1], url.origin);
    const runMatch = path.match(/^\/api\/runs\/([\w-]+)$/);
    if (runMatch) return getRun(env, runMatch[1]);
    const videoMatch = path.match(/^\/api\/runs\/([\w-]+)\/video$/);
    if (videoMatch) return getVideo(env, videoMatch[1]);

    return bad('not found', 404);
  },
};
