// Remotion-MCP cloud API: single-admin V1.
// Frontend: Cloudflare Pages. This worker owns auth, projects, snapshots,
// runs, assets (R2) and the signed callback from the render runner (D1).
//
// Guardrails live here, server-side, because this is the only place a client
// cannot edit: one active render, duration/size/daily caps, a kill switch, and
// a signed callback that cannot be replayed.
import {gateOk, gateMode, authenticate} from './gate.mjs';
import {issueSession, sessionCookie, SESSION_TTL_MS} from './session.mjs';
import {verify} from './hmac.mjs';
import {setupReport} from './setup.mjs';
import {limits, timelineCost, publicLimits, ACTIVE_STATUSES} from './limits.mjs';
import {cleanup, storageUsed} from './retention.mjs';
import {reapStale, failQueued} from './reaper.mjs';
import {validateTimeline as coreValidate} from '../../core/validate.mjs';
import {checkProbe} from '../../core/probe.mjs';
const newId = (prefix) => `${prefix}-${crypto.randomUUID()}`;
import {registry} from './nodes.mjs';

const JSON_HEAD = {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'};
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {status, headers: {...JSON_HEAD, ...headers}});
const bad = (message, status = 400, extra = {}) => json({ok: false, error: message, ...extra}, status);
const now = () => new Date().toISOString();
const changed = (res) => Number(res?.meta?.changes ?? res?.changes ?? 0);
const RUN_ID = /^run-[A-Za-z0-9-]{8,64}$/;
const RATIOS = ['9x16', '16x9', '1x1', '4x5'];
// How this deployment starts renders. One mode per deployment: 'actions' dispatches
// the workflow, 'runner' leaves runs queued for a runner that claims them.
const renderMode = (env) => (String(env.RENDER_MODE || 'actions').toLowerCase() === 'runner' ? 'runner' : 'actions');

async function sha256Hex(buf) {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---- validation: one source of truth, the same core the local worker and runner use ----
export function validateTimeline(tl) {
  const res = coreValidate(tl);
  return res.ok ? [] : res.problems.filter((p) => p.severity === 'error').map((p) => `${p.field || ''} ${p.message}`.trim());
}

// ---- handlers ----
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

// An uploaded file is served back from the app's own origin, so only formats we
// are willing to hand to a browser are accepted, and the cap is checked before
// the multipart body is parsed, not after.
const ASSET_TYPES = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'],
  ['audio/mpeg', 'mp3'], ['audio/wav', 'wav'], ['audio/x-wav', 'wav'], ['audio/mp4', 'm4a'], ['audio/x-m4a', 'm4a'],
]);

async function uploadAsset(request, env) {
  const lim = limits(env);
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > lim.maxAssetBytes) {
    return bad(`asset is larger than the ${lim.maxAssetBytes} byte cap`, 413, {code: 'TOO_BIG'});
  }
  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!file || typeof file === 'string') return bad('file is required');
  const type = String(file.type || '').toLowerCase();
  if (!ASSET_TYPES.has(type)) {
    return bad(`unsupported file type ${type || '(none)'}: allowed are png, jpeg, webp, gif, mp3, wav, m4a`, 415, {code: 'BAD_TYPE'});
  }
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > lim.maxAssetBytes) return bad(`asset is larger than the ${lim.maxAssetBytes} byte cap`, 413, {code: 'TOO_BIG'});

  // storage ceiling: assets plus finished videos, so a deployment cannot fill R2
  const used = await storageUsed(env);
  if (used.assets + used.videos + bytes.byteLength > lim.maxStorageBytes) {
    return bad(`storage ceiling reached (${lim.maxStorageBytes} bytes): delete something before uploading`, 507, {code: 'STORAGE_FULL', used});
  }

  const id = newId('ast');
  const safeName = String(file.name || 'file').replace(/[^\w.\-]+/g, '_').slice(-60);
  const key = `assets/${id}/${safeName}`;
  await env.BUCKET.put(key, bytes, {httpMetadata: {contentType: type}});
  const hash = await sha256Hex(bytes);
  await env.DB.prepare('INSERT INTO assets (id, key, name, mime, bytes, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, key, safeName, type, bytes.byteLength, hash, now()).run();
  return json({ok: true, asset: {id, key, name: safeName, mime: type, bytes: bytes.byteLength, sha256: hash}}, 201);
}

async function getAsset(env, id) {
  const row = await env.DB.prepare('SELECT key, mime FROM assets WHERE id = ?').bind(id).first();
  if (!row) return bad('asset not found', 404);
  const obj = await env.BUCKET.get(row.key);
  if (!obj) return bad('asset bytes are missing from R2', 410);
  return new Response(obj.body, {headers: {
    'content-type': row.mime || 'application/octet-stream',
    'cache-control': 'private, max-age=3600',
    'x-content-type-options': 'nosniff',
    'content-disposition': `inline; filename="${String(row.key || 'asset').split('/').pop().replace(/[^\w.\-]+/g, '_')}"`,
  }});
}

async function dispatchRender(env, {runId, ratio}) {
  if (!env.GITHUB_TOKEN || !env.RENDER_REPO || !env.RENDER_WORKFLOW) {
    return 'not-dispatched: render repo token or coordinates are not configured';
  }
  // Only the inputs render.yml declares. An undeclared input makes GitHub reject
  // the whole dispatch with 422, so this body is kept to the workflow's contract
  // and a test asserts the two lists match.
  const body = {ref: env.RENDER_REF || 'main', inputs: {run_id: runId, ratio}};
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 10_000);
  try {
    const res = await fetch(`https://api.github.com/repos/${env.RENDER_REPO}/actions/workflows/${env.RENDER_WORKFLOW}/dispatches`, {
      method: 'POST',
      headers: {authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'user-agent': 'remotion-mcp-worker'},
      body: JSON.stringify(body),
      signal: abort.signal,
    });
    return res.ok ? 'dispatched' : `dispatch-failed: ${res.status}`;
  } catch (e) {
    return `dispatch-failed: ${e?.name === 'AbortError' ? 'timeout' : String(e?.message || e).slice(0, 120)}`;
  } finally {
    clearTimeout(timer);
  }
}

async function requestRender(request, env, projectId, baseUrl) {
  const lim = limits(env);

  // An open deployment is a stranger's render minutes. Rendering needs a gate,
  // or an owner who said out loud that they accept an open one.
  if (gateMode(env) === 'closed') {
    return bad('set APP_PASSWORD before rendering, or set ALLOW_OPEN=true if you really want an open deployment', 403, {code: 'GATE_REQUIRED'});
  }
  if (lim.killed) return bad('renders are switched off on this deployment (RENDER_KILL_SWITCH)', 503, {code: 'KILL_SWITCH'});
  const mode = renderMode(env);
  // A runner that vanished must not hold the slot: reap before deciding.
  await reapStale(env, {activeMinutes: lim.staleRunMinutes, queuedMinutes: lim.staleQueuedMinutes});

  const body = await request.json().catch(() => ({}));
  const ratio = String(body.ratio || '9x16');
  if (!RATIOS.includes(ratio)) return bad(`ratio must be one of ${RATIOS.join(', ')}`, 422, {code: 'BAD_RATIO'});
  const row = await env.DB.prepare('SELECT id, name, timeline FROM projects WHERE id = ?').bind(projectId).first();
  if (!row) return bad('project not found', 404);
  const timeline = JSON.parse(row.timeline);
  const errors = validateTimeline(timeline);
  if (errors.length) return bad('timeline is not valid', 422, {problems: errors});

  // Caps, checked here on the exact timeline that will be rendered.
  const cost = timelineCost(timeline);
  if (cost.scenes > lim.maxScenes) return bad(`too many scenes (${cost.scenes} > ${lim.maxScenes})`, 422, {code: 'TOO_MANY_SCENES'});
  if (cost.seconds > lim.maxDurationSec) return bad(`timeline is ${cost.seconds}s, longer than the ${lim.maxDurationSec}s cap`, 422, {code: 'TOO_LONG'});

  const since = new Date(Date.now() - 86400 * 1000).toISOString();
  const day = await env.DB.prepare('SELECT COUNT(*) AS n FROM runs WHERE created_at >= ?').bind(since).first();
  if ((day?.n || 0) >= lim.maxDailyRenders) return bad(`daily render cap reached (${lim.maxDailyRenders} in 24h)`, 429, {code: 'DAILY_CAP'});

  // cheap check first: no point writing a snapshot when the slot is taken
  const activeCheck = ACTIVE_STATUSES.map(() => '?').join(',');
  const busyRun = await env.DB.prepare(`SELECT id FROM runs WHERE status IN (${activeCheck}) LIMIT 1`).bind(...ACTIVE_STATUSES).first();
  if (busyRun) return bad('another render is already active on this deployment', 409, {code: 'RENDER_ACTIVE', activeRun: busyRun.id});

  // immutable snapshot: the render never reads the live project row
  const snapshot = {
    version: 1,
    runId: null,
    projectId,
    projectName: row.name,
    ratio,
    timeline,
    assets: await referencedAssets(env, timeline),
    createdAt: now(),
  };
  const runId = newId('run');
  snapshot.runId = runId;
  const snapshotBody = new TextEncoder().encode(JSON.stringify(snapshot));
  if (snapshotBody.byteLength > lim.maxSnapshotBytes) return bad(`snapshot is larger than the ${lim.maxSnapshotBytes} byte cap`, 413, {code: 'SNAPSHOT_TOO_BIG'});
  const snapshotKey = `snapshots/${runId}.json`;
  await env.BUCKET.put(snapshotKey, snapshotBody, {httpMetadata: {contentType: 'application/json'}});
  const hash = await sha256Hex(snapshotBody);
  const snapshotId = newId('snp');
  const ts = now();
  await env.DB.prepare('INSERT INTO snapshots (id, project_id, r2_key, sha256, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(snapshotId, projectId, snapshotKey, hash, ts).run();

  // One active render: the insert only lands when no other run is active, in a
  // single statement, so two requests cannot both win the slot.
  const active = ACTIVE_STATUSES.map(() => '?').join(',');
  const ins = await env.DB.prepare(
    `INSERT INTO runs (id, project_id, snapshot_id, status, ratio, progress, dispatch, created_at, updated_at)
     SELECT ?, ?, ?, 'queued', ?, 0, 'pending', ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM runs WHERE status IN (${active}))`,
  ).bind(runId, projectId, snapshotId, snapshot.ratio, ts, ts, ...ACTIVE_STATUSES).run();
  if (!changed(ins)) {
    if (env.BUCKET?.delete) await env.BUCKET.delete(snapshotKey);
    await env.DB.prepare('DELETE FROM snapshots WHERE id = ?').bind(snapshotId).run();
    const current = await env.DB.prepare(`SELECT id FROM runs WHERE status IN (${active}) LIMIT 1`).bind(...ACTIVE_STATUSES).first();
    return bad('another render is already active on this deployment', 409, {code: 'RENDER_ACTIVE', activeRun: current?.id || null});
  }

  await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(newId('evt'), runId, 'run.created', JSON.stringify({snapshotKey, sha256: hash, scenes: cost.scenes, seconds: cost.seconds}), ts).run();

  const dispatch = mode === 'runner' ? 'runner-mode: waiting for a runner to claim it' : await dispatchRender(env, {runId, ratio: snapshot.ratio});
  if (mode === 'runner') {
    await env.DB.prepare(`UPDATE runs SET dispatch=?, updated_at=? WHERE id=? AND status='queued'`)
      .bind(dispatch, now(), runId).run();
  } else if (dispatch === 'dispatched') {
    // queued -> dispatched is conditional: nothing else may move this run
    await env.DB.prepare(`UPDATE runs SET status='dispatched', dispatch=?, updated_at=? WHERE id=? AND status='queued'`)
      .bind(dispatch, now(), runId).run();
  } else {
    // Nothing will ever report on it, so it must not hold the single active slot.
    await env.DB.prepare(`UPDATE runs SET status='failed', dispatch=?, error_code='NOT_DISPATCHED', error_message=?, updated_at=? WHERE id=? AND status='queued'`)
      .bind(dispatch, `the render was not dispatched: ${dispatch}`, now(), runId).run();
  }
  const run = await env.DB.prepare('SELECT id, status, dispatch, error_code FROM runs WHERE id = ?').bind(runId).first();
  return json({ok: true, run: {id: runId, status: run.status, dispatch, snapshotKey, sha256: hash, error: run.error_code ? {code: run.error_code, message: `the render was not dispatched: ${dispatch}`} : null}}, 202);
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

// ---- the signed callback ----
// The signature covers the raw body, and the body carries `ts`, so an old
// callback cannot be replayed later. Each transition is a conditional update:
// a run finishes once, and only after its upload landed.
function callbackTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') { const t = Date.parse(value); return Number.isFinite(t) ? t : null; }
  return null;
}

async function renderCallback(request, env) {
  const raw = await request.text();
  const signature = request.headers.get('x-signature') || '';
  if (!env.CALLBACK_SECRET) return bad('callback secret is not configured', 500);
  if (!(await verify(env.CALLBACK_SECRET, raw, signature))) return bad('bad signature', 401);

  let body;
  try { body = JSON.parse(raw || '{}'); } catch { return bad('body must be JSON'); }
  const runId = body.runId;
  if (!runId || !RUN_ID.test(runId)) return bad('runId is required');

  const lim = limits(env);
  const ts = callbackTime(body.ts);
  if (ts == null) return bad('ts is required in the signed body');
  if (Math.abs(Date.now() - ts) > lim.callbackWindowSec * 1000) return bad('callback timestamp is outside the accepted window', 400, {code: 'STALE_CALLBACK'});

  const run = await env.DB.prepare('SELECT id, status, video_key, video_sha256 FROM runs WHERE id = ?').bind(runId).first();
  if (!run) return bad('run not found', 404);

  const status = body.status === 'done' ? 'done' : body.status === 'failed' ? 'failed' : body.status === 'running' ? 'running' : null;
  if (!status) return bad('status must be running, done or failed');

  if (status === 'running') {
    const upd = await env.DB.prepare(`UPDATE runs SET status='running', progress=?, updated_at=? WHERE id=? AND status IN ('dispatched','running')`)
      .bind(Math.min(99, Math.max(0, Number(body.progress) || 0)), now(), runId).run();
    if (!changed(upd)) return bad(`a ${run.status} run cannot report progress`, 409, {code: 'BAD_STATE'});
    await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(newId('evt'), runId, 'run.running', JSON.stringify({progress: Number(body.progress) || 0}), now()).run();
    return json({ok: true, runId, status: 'running'});
  }

  if (status === 'failed') {
    const upd = await env.DB.prepare(`UPDATE runs SET status='failed', progress=?, error_code=?, error_message=?, updated_at=? WHERE id=? AND status IN ('queued','dispatched','running')`)
      .bind(Number(body.progress) || 0, String(body.error?.code || 'RENDER_FAILED').slice(0, 60), String(body.error?.message || '').slice(0, 500), now(), runId).run();
    if (!changed(upd)) return bad(`a ${run.status} run cannot fail again`, 409, {code: 'BAD_STATE'});
    await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(newId('evt'), runId, 'run.failed', JSON.stringify({code: body.error?.code || null}), now()).run();
    return json({ok: true, runId, status: 'failed'});
  }

  // done: the MP4 must already be the one this run uploaded, and the snapshot
  // the runner rendered must be the exact snapshot we recorded.
  const expectedKey = `videos/${runId}.mp4`;
  if (body.r2Key !== expectedKey) return bad(`a run can only finish with ${expectedKey}`, 409, {code: 'WRONG_KEY'});
  const obj = await env.BUCKET.head(expectedKey);
  if (!obj) return bad('the runner reported done but the MP4 is not in R2', 409, {code: 'MISSING_VIDEO'});
  const bytes = Number(body.bytes);
  if (!Number.isFinite(bytes) || bytes <= 0) return bad('bytes is required for a done run');
  if (bytes > lim.maxOutputBytes) return bad(`the reported size is above the ${lim.maxOutputBytes} byte cap`, 413, {code: 'TOO_BIG'});
  if (Number(obj.size) && Number(obj.size) !== bytes) return bad('the reported size does not match the stored file', 409, {code: 'SIZE_MISMATCH'});

  const snapRow = await env.DB.prepare('SELECT s.r2_key, s.sha256 FROM snapshots s WHERE s.id = (SELECT snapshot_id FROM runs WHERE id = ?)').bind(runId).first();
  if (!snapRow) return bad('snapshot record is missing', 410);
  const snapObj = await env.BUCKET.get(snapRow.r2_key);
  if (!snapObj) return bad('snapshot bytes are missing from R2', 410);
  const snapBytes = await new Response(snapObj.body).arrayBuffer();
  if ((await sha256Hex(snapBytes)) !== snapRow.sha256) return bad('the stored snapshot does not match the recorded hash', 409, {code: 'SNAPSHOT_HASH_MISMATCH'});

  if (String(body.sha256 || '').toLowerCase() !== String(run.video_sha256 || '').toLowerCase()) {
    return bad('the reported sha256 does not match the upload this run accepted', 409, {code: 'SHA_MISMATCH'});
  }
  // the file must be what the timeline asked for, measured by the runner's ffprobe. A timeline with a
  // tts-piper voice has no fixed length until the WAVs exist, so the runner sends what it measured from
  // each WAV and the check adds those up itself.
  const snapJson = JSON.parse(new TextDecoder().decode(snapBytes));
  const audio = Array.isArray(body.audio) ? body.audio.slice(0, 40) : null;
  const verdict = checkProbe(body.probe || null, {timeline: snapJson.timeline, ratio: snapJson.ratio, audio});
  if (!verdict.ok) {
    const why = verdict.problems.map((p) => `${p.code}: ${p.message}`).join('; ').slice(0, 500);
    const failed = await env.DB.prepare(`UPDATE runs SET status='failed', error_code='OUTPUT_MISMATCH', error_message=?, video_key=NULL, bytes=NULL, updated_at=? WHERE id=? AND status IN ('dispatched','running')`)
      .bind(why, now(), runId).run();
    if (changed(failed) && env.BUCKET?.delete) await env.BUCKET.delete(expectedKey);
    await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(newId('evt'), runId, 'run.output_mismatch', JSON.stringify({problems: verdict.problems}).slice(0, 2000), now()).run();
    return bad(why, 409, {code: 'OUTPUT_MISMATCH', problems: verdict.problems});
  }
  const upd = await env.DB.prepare(`UPDATE runs SET status='done', progress=100, render_seconds=?, updated_at=? WHERE id=? AND status IN ('dispatched','running') AND video_key IS NOT NULL`)
    .bind(Number(body.renderSeconds) || null, now(), runId).run();
  if (!changed(upd)) return bad(`a ${run.status} run cannot finish`, 409, {code: 'BAD_STATE'});
  await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(newId('evt'), runId, 'run.done', JSON.stringify({r2Key: expectedKey, bytes, probe: body.probe || null, audio: audio || null}).slice(0, 2000), now()).run();
  return json({ok: true, runId, status: 'done'});
}

// ---- runner-facing endpoints ----
// No R2 keys ever leave Cloudflare: the runner reads the snapshot and uploads
// the MP4 through these, each call signed with CALLBACK_SECRET.
async function runnerAuth(request, env, message) {
  if (!env.CALLBACK_SECRET) return false;
  return verify(env.CALLBACK_SECRET, message, request.headers.get('x-signature') || '');
}

async function runnerSnapshot(request, env, url) {
  const runId = url.searchParams.get('runId') || '';
  if (!RUN_ID.test(runId)) return bad('bad run id');
  if (!(await runnerAuth(request, env, `snapshot:${runId}`))) return bad('bad signature', 401);
  const key = `snapshots/${runId}.json`;
  const obj = await env.BUCKET.get(key);
  if (!obj) return bad('snapshot not found', 404);
  const bytes = await new Response(obj.body).arrayBuffer();
  const row = await env.DB.prepare('SELECT sha256 FROM snapshots WHERE r2_key = ?').bind(key).first();
  if (!row) return bad('snapshot record not found', 404);
  // the runner verifies this hash before it renders anything
  return new Response(bytes, {headers: {'content-type': 'application/json', 'cache-control': 'no-store', 'x-snapshot-sha256': row.sha256}});
}

async function runnerUpload(request, env, url) {
  const runId = url.searchParams.get('runId') || '';
  if (!RUN_ID.test(runId)) return bad('bad run id');
  const lim = limits(env);

  // The bytes are never buffered and never re-hashed here: a 100 MB file held in
  // memory would blow the Worker's 128 MB, and hashing it would blow the free
  // plan's CPU budget. The runner signs the hash it computed, the cap is enforced
  // while the stream passes through, and R2 stores the object.
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > lim.maxOutputBytes) return bad(`upload is larger than the ${lim.maxOutputBytes} byte cap`, 413, {code: 'TOO_BIG'});
  const sha = (request.headers.get('x-sha256') || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) return bad('x-sha256 must be a hex sha256 of the uploaded bytes', 400);
  if (!(await runnerAuth(request, env, `upload:${runId}:${sha}`))) return bad('bad signature', 401);
  if (!request.body) return bad('an upload body is required');

  const run = await env.DB.prepare('SELECT id, status, video_key FROM runs WHERE id = ?').bind(runId).first();
  if (!run) return bad('run not found', 404);
  // In flight only: a run that is queued, done or failed never takes an upload.
  // Progress callbacks legitimately move a run to 'running' before it uploads.
  if (run.status !== 'dispatched' && run.status !== 'running') return bad(`this run is ${run.status}: an upload is accepted only while it is in flight`, 409, {code: 'BAD_STATE'});
  if (run.video_key) return bad('a video was already uploaded for this run', 409, {code: 'ALREADY_UPLOADED'});

  const key = `videos/${runId}.mp4`;
  const claim = await env.DB.prepare(`UPDATE runs SET video_key=?, bytes=?, video_sha256=?, updated_at=? WHERE id=? AND status IN ('dispatched','running') AND video_key IS NULL`)
    .bind(key, declared || null, sha, now(), runId).run();
  if (!changed(claim)) return bad('a video was already uploaded for this run', 409, {code: 'ALREADY_UPLOADED'});

  const release = async () => {
    await env.DB.prepare('UPDATE runs SET video_key=NULL, bytes=NULL, updated_at=? WHERE id=?').bind(now(), runId).run();
  };

  let seen = 0;
  const limiter = new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > lim.maxOutputBytes) { controller.error(new Error('TOO_BIG')); return; }
      controller.enqueue(chunk);
    },
  });

  try {
    await env.BUCKET.put(key, request.body.pipeThrough(limiter), {httpMetadata: {contentType: 'video/mp4'}});
  } catch (e) {
    await release();
    if (String(e?.message || e).includes('TOO_BIG')) return bad(`upload is larger than the ${lim.maxOutputBytes} byte cap`, 413, {code: 'TOO_BIG'});
    return bad('the upload could not be stored', 502, {code: 'STORE_FAILED'});
  }

  if (declared && seen !== declared) {
    if (env.BUCKET?.delete) await env.BUCKET.delete(key);
    await release();
    return bad('the bytes received do not match the declared content-length', 409, {code: 'SIZE_MISMATCH'});
  }
  await env.DB.prepare('UPDATE runs SET bytes=? WHERE id=?').bind(seen, runId).run();
  const stored = await env.BUCKET.head(key);
  if (!stored || Number(stored.size) !== seen) {
    if (env.BUCKET?.delete) await env.BUCKET.delete(key);
    await release();
    return bad('the stored file does not match the declared size', 409, {code: 'SIZE_MISMATCH'});
  }
  return json({ok: true, r2Key: key, bytes: seen, sha256: sha});
}

// A runner that is not GitHub Actions (a VPS, a laptop, cron) asks for the next
// queued run instead of being handed one. The claim is a conditional update, so
// two runners cannot both take the same run.
// The runner says it is alive: a signed ping, kept as one row. Health reads it so the editor can
// say "your runner is offline" instead of leaving runs queued with no explanation.
export const RUNNER_ONLINE_SEC = 90;
async function touchRunner(env) {
  try {
    await env.DB.prepare('INSERT INTO runner_heartbeat (id, seen_at) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET seen_at = excluded.seen_at').bind(now()).run();
  } catch { /* a database that has not run the new schema yet: the ping is dropped, nothing else breaks */ }
}
// Which tables this database actually has. Only used to tell the owner to run the schema update.
async function schemaState(env) {
  try {
    const row = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='runner_heartbeat'").first();
    return {runnerHeartbeat: Boolean(row)};
  } catch { return null; }
}

async function runnerStatus(env, nowMs = Date.now()) {
  if (renderMode(env) !== 'runner') return null;
  let row = null;
  try { row = await env.DB.prepare('SELECT seen_at FROM runner_heartbeat WHERE id = 1').first(); } catch { return {online: false, lastSeenAt: null, known: false}; }
  const seen = row?.seen_at ? Date.parse(row.seen_at) : NaN;
  const online = Number.isFinite(seen) && nowMs - seen <= RUNNER_ONLINE_SEC * 1000;
  return {online, lastSeenAt: Number.isFinite(seen) ? row.seen_at : null, known: true, staleAfterSec: RUNNER_ONLINE_SEC};
}
async function runnerHeartbeat(request, env) {
  const lim = limits(env);
  const ts = Number(request.headers.get('x-ts') || 0);
  if (!Number.isFinite(ts) || !ts || Math.abs(Date.now() - ts) > lim.callbackWindowSec * 1000) {
    return bad('a fresh x-ts header is required', 400, {code: 'STALE_PING'});
  }
  if (!(await runnerAuth(request, env, `heartbeat:${ts}`))) return bad('bad signature', 401);
  await touchRunner(env);
  return json({ok: true});
}

async function runnerClaim(request, env) {
  const lim = limits(env);
  const ts = Number(request.headers.get('x-ts') || 0);
  if (!Number.isFinite(ts) || !ts || Math.abs(Date.now() - ts) > lim.callbackWindowSec * 1000) {
    return bad('a fresh x-ts header is required', 400, {code: 'STALE_CLAIM'});
  }
  if (!(await runnerAuth(request, env, `claim:${ts}`))) return bad('bad signature', 401);
  await touchRunner(env); // a claim is also proof the runner is alive
  const next = await env.DB.prepare(`SELECT id, ratio, project_id FROM runs WHERE status='queued' ORDER BY created_at LIMIT 1`).first();
  if (!next) return json({ok: true, run: null});
  const claim = await env.DB.prepare(`UPDATE runs SET status='dispatched', dispatch='claimed-by-runner', updated_at=? WHERE id=? AND status='queued'`)
    .bind(now(), next.id).run();
  if (!changed(claim)) return json({ok: true, run: null});
  await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(newId('evt'), next.id, 'run.claimed', JSON.stringify({by: 'runner'}), now()).run();
  return json({ok: true, run: {id: next.id, ratio: next.ratio, projectId: next.project_id}});
}

// Cancel: a run the owner no longer wants. Only an in-flight run can be cancelled.
async function cancelRun(env, id) {
  const run = await env.DB.prepare('SELECT id, status, video_key FROM runs WHERE id = ?').bind(id).first();
  if (!run) return bad('run not found', 404);
  if (!ACTIVE_STATUSES.includes(run.status)) return bad(`this run is ${run.status}: only a queued, dispatched or running run can be cancelled`, 409, {code: 'BAD_STATE'});
  const upd = await env.DB.prepare(`UPDATE runs SET status='failed', error_code='CANCELLED', error_message=?, video_key=NULL, bytes=NULL, updated_at=? WHERE id=? AND status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`)
    .bind('cancelled by the owner', now(), id, ...ACTIVE_STATUSES).run();
  if (!changed(upd)) return bad('the run changed state before the cancel landed', 409, {code: 'BAD_STATE'});
  if (run.video_key && env.BUCKET?.delete) await env.BUCKET.delete(run.video_key);
  await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(newId('evt'), id, 'run.cancelled', '{}', now()).run();
  return json({ok: true, runId: id, status: 'failed', code: 'CANCELLED'});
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
  return new Response(obj.body, {headers: {
    'content-type': 'video/mp4',
    'cache-control': 'private, max-age=3600',
    'x-content-type-options': 'nosniff',
    'content-disposition': `inline; filename="${id}.mp4"`,
  }});
}

export default {
  // Cron (see wrangler.toml): retention and stale-run reaping on their own, with
  // no request from anyone.
  async scheduled(event, env) {
    const lim = limits(env);
    const killed = lim.killed ? await failQueued(env) : {failed: 0};
    const reaped = await reapStale(env, {activeMinutes: lim.staleRunMinutes, queuedMinutes: lim.staleQueuedMinutes});
    const cleaned = await cleanup(env, {days: lim.retentionDays});
    console.log('scheduled maintenance', JSON.stringify({killSwitch: killed, reaped, cleanup: cleaned}));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method;

    // The signed runner callback has its own HMAC check and never uses the gate.
    if (path === '/api/render-callback' && method === 'POST') return renderCallback(request, env);

    // mcp: false is a capability flag, not a failure: this Worker has no MCP surface yet,
    // so the editor shows "not available on this host" instead of a broken tool list.
    if (path === '/api/health') return json({ok: true, gate: gateMode(env) === 'password', gateMode: gateMode(env), mode: renderMode(env), runner: await runnerStatus(env), caps: publicLimits(env), mcp: false});
    if (path === '/api/runner/snapshot' && method === 'GET') return runnerSnapshot(request, env, url);
    if (path === '/api/runner/upload' && method === 'PUT') return runnerUpload(request, env, url);
    if (path === '/api/runner/claim' && method === 'POST') return runnerClaim(request, env);
    if (path === '/api/runner/heartbeat' && method === 'POST') return runnerHeartbeat(request, env);

    // The one and only access check. Closed unless APP_PASSWORD or ALLOW_OPEN=true is set:
    // a Worker that was deployed without either answers nothing, instead of everything.
    // The editor UI is served from this same origin, so the session cookie is first-party and
    // SameSite=Strict works with no CORS and no CSRF tokens. Pages are gated; the assets they
    // load are not (they hold no data). Anything that is not /api is a static file.
    if (!path.startsWith('/api/')) {
      if (!env.ASSETS) return bad('this deployment serves the API only: bundle the editor by adding the [assets] directory to wrangler.toml', 404);
      const isPage = (request.method === 'GET' || request.method === 'HEAD')
        && (path === '/' || path === '/index.html' || path.endsWith('.html') || !/\.[a-z0-9]+$/i.test(path));
      if (isPage && gateMode(env) === 'password') {
        const who = await authenticate(request, env, url);
        if (!who.ok && path !== '/login.html') {
          return env.ASSETS.fetch(new Request(new URL('/login.html', url), {method: 'GET', headers: request.headers}));
        }
      }
      if (isPage && gateMode(env) === 'closed') return bad('this deployment has no access gate: set APP_PASSWORD', 503, {code: 'GATE_REQUIRED'});
      return env.ASSETS.fetch(request);
    }

    if (path.startsWith('/api/')) {
      if (gateMode(env) === 'closed') return bad('this deployment has no access gate: set APP_PASSWORD (recommended), or ALLOW_OPEN=true to run open on purpose', 503, {code: 'GATE_REQUIRED'});
      // sign in: the password is checked here and never stored; the browser gets a session cookie
      if (path === '/api/login' && method === 'POST') {
        const url2 = url;
        if (gateMode(env) === 'open') return json({ok: true, auth: 'open'});
        // login-CSRF: a page on another site must not be able to sign a browser in. Browsers say where
        // a request came from in Sec-Fetch-Site; curl and scripts send nothing and still work.
        if (request.headers.get('sec-fetch-site') === 'cross-site') return bad('cross-site login is refused', 403, {code: 'CROSS_SITE'});
        if (request.headers.get('origin') && request.headers.get('origin') !== url2.origin) return bad('wrong origin', 403, {code: 'ORIGIN_MISMATCH'});
        let body = {};
        try { body = await request.json(); } catch { /* empty body: wrong password below */ }
        if (typeof body?.password !== 'string' || !body.password) return bad('wrong password', 401, {code: 'BAD_PASSWORD'});
        const fake = new Request(request.url, {headers: {'x-app-password': body.password}});
        if (!(await gateOk(fake, env))) return bad('wrong password', 401, {code: 'BAD_PASSWORD'});
        const value = await issueSession(env);
        return json({ok: true, auth: 'password'}, 200, {'set-cookie': sessionCookie(value, SESSION_TTL_MS / 1000)});
      }
      if (path === '/api/logout' && method === 'POST') {
        return json({ok: true}, 200, {'set-cookie': sessionCookie('', 0)});
      }
      const who = await authenticate(request, env, url);
      if (path === '/api/session') return json({ok: true, auth: gateMode(env), signedIn: who.ok});
      if (!who.ok) {
        if (who.code === 'ORIGIN_MISMATCH') return bad('this request did not come from this site', 403, {code: 'ORIGIN_MISMATCH'});
        return bad('password required', 401, {code: 'AUTH_REQUIRED'});
      }
    }

    if (path === '/api/setup') {
      const report = setupReport(env, {mode: renderMode(env), schema: await schemaState(env)});
      const lim = limits(env);
      return json({ok: true, ...report, renderReady: report.ready && gateMode(env) !== 'closed'});
    }
    if (path === '/api/nodes') return json({ok: true, ...registry()});
    if (path === '/api/projects' && method === 'GET') return listProjects(env);
    if (path === '/api/projects' && method === 'POST') return createProject(request, env);
    if (path === '/api/assets' && method === 'POST') return uploadAsset(request, env);
    if (path === '/api/runs' && method === 'GET') return listRuns(env, url.searchParams.get('project'));
    if (path === '/api/maintenance/cleanup' && method === 'POST') {
      const lim = limits(env);
      const killed = lim.killed ? await failQueued(env) : {failed: 0};
      const reaped = await reapStale(env, {activeMinutes: lim.staleRunMinutes, queuedMinutes: lim.staleQueuedMinutes});
      const cleaned = await cleanup(env, {days: lim.retentionDays});
      return json({ok: true, killSwitch: killed, reaped, cleanup: cleaned});
    }

    const assetMatch = path.match(/^\/api\/assets\/([\w-]+)$/);
    if (assetMatch) return getAsset(env, assetMatch[1]);
    const projectMatch = path.match(/^\/api\/projects\/([\w-]+)$/);
    if (projectMatch && method === 'GET') return getProject(env, projectMatch[1]);
    if (projectMatch && method === 'PUT') return updateProject(request, env, projectMatch[1]);
    const renderMatch = path.match(/^\/api\/projects\/([\w-]+)\/render$/);
    if (renderMatch && method === 'POST') return requestRender(request, env, renderMatch[1], url.origin);
    const cancelMatch = path.match(/^\/api\/runs\/([\w-]+)\/cancel$/);
    if (cancelMatch && method === 'POST') return cancelRun(env, cancelMatch[1]);
    const runMatch = path.match(/^\/api\/runs\/([\w-]+)$/);
    if (runMatch) return getRun(env, runMatch[1]);
    const videoMatch = path.match(/^\/api\/runs\/([\w-]+)\/video$/);
    if (videoMatch) return getVideo(env, videoMatch[1]);

    return bad('not found', 404);
  },
};
