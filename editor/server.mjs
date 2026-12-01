// The editor server: static files + a JSON API over the same core the CLI and
// MCP use. No framework, no dependencies. The editor never renders by itself and
// never says a video exists before the file is on disk.
//
// Two doors into the API:
//   - the app gate (password + signed session cookie) for the browser UI
//   - MCP: POST /mcp with a Bearer token, or the opt-in open path /mcp/o/<64 hex>,
//     which is the one written and labelled exception to the gate. Both are audited.
import {createServer} from 'node:http';
import {readFileSync, existsSync, statSync, createReadStream} from 'node:fs';
import {join, extname, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHmac, timingSafeEqual, randomBytes} from 'node:crypto';
import {validateTimeline, RATIOS} from '../core/validate.mjs';
import {removeProject, deleteInfo} from '../core/project-ops.mjs';
import {
  ROOT, MAX_NAME, listProjects, readProject, saveProject, duplicateProject,
  createTask, listTasks, readTask, workerInfo,
} from '../core/store.mjs';
import {handleRpc, toolCatalog, toolRegistry, PROTOCOL_VERSION, verifyDownload} from '../core/mcp.mjs';
import {
  tokenStatus, createToken, revokeToken, verifyBearer,
  openStatus, enableOpen, disableOpen, rotateOpen, verifyOpenPath,
  usage, readAudit, OPEN_CAPS,
} from '../core/mcp-auth.mjs';
import {receiveUpload, readAsset, MAX_ASSET_BYTES} from '../core/assets.mjs';
import {
  createViewerLink, revokeViewer, viewerStatus, verifyViewerToken, viewerById,
  viewerUsage, consumeViewerRequest, viewerRouteAllowed, VIEWER_DAILY_CAP,
} from '../core/viewer.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, 'public');
const PORT = Number(process.env.PORT || 4173);

// ---- gate. Default ON: no APP_PASSWORD means the server refuses to start.
// --open or AUTH_MODE=open is the explicit, opt-in exception.
const AUTH_MODE = process.env.AUTH_MODE || (process.argv.includes('--open') ? 'open' : 'password');
const APP_PASSWORD = process.env.APP_PASSWORD || '';
if (AUTH_MODE !== 'open' && !APP_PASSWORD) {
  console.error('refusing to start: APP_PASSWORD is required. Set it, or start with --open (or AUTH_MODE=open) for a machine with no gate.');
  process.exit(1);
}
const COOKIE = 'mj_session';
const SESSION_SECRET = process.env.SESSION_SECRET || randomBytes(32).toString('hex');
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // a session older than seven days is not a session
const sign = (v) => createHmac('sha256', SESSION_SECRET).update(v).digest('hex');
const issueSession = () => { const t = Date.now().toString(36); return t + '.' + sign(t); };
function validSession(c) {
  if (!c) return false;
  const [t, sig] = String(c).split('.');
  if (!t || !sig) return false;
  const want = sign(t);
  let same = false;
  try { same = sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want)); } catch (_) { return false; }
  if (!same) return false;
  // the timestamp is inside the cookie, so an old session is refused even though its
  // signature is still valid
  const issued = parseInt(t, 36);
  if (!Number.isFinite(issued)) return false;
  const age = Date.now() - issued;
  return age >= 0 && age <= SESSION_TTL_MS;
}

function isHttps(req) {
  if (req.socket && req.socket.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function sessionCookie(req, value, maxAgeSec) {
  const parts = [`${COOKIE}=${value}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAgeSec}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

// ---- viewer sessions: a read-only visitor. The cookie holds the link id and a
// signature; the link record holds the scope, so revoking the link kills the cookie.
const VIEWER_COOKIE = 'mj_viewer';
const viewerSig = (id) => createHmac('sha256', SESSION_SECRET).update('viewer:' + id).digest('hex');

function viewerSession(req) {
  const raw = cookies(req)[VIEWER_COOKIE];
  if (!raw) return null;
  const [id, sig] = String(raw).split('.');
  if (!id || !sig) return null;
  const want = viewerSig(id);
  try {
    if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  } catch { return null; }
  const record = viewerById(id);
  if (!record) return null;
  return {id, record};
}

function viewerCookie(req, id, maxAgeSec) {
  const parts = [`${VIEWER_COOKIE}=${id}.${viewerSig(id)}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAgeSec}`];
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

const VIEWER_HEADERS = {'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex, nofollow'};

// login throttle: five failures per ten minutes per address, then 429 with Retry-After
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_FAILS = 5;
const loginFails = new Map();
const ipOf = (req) => (String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || 'unknown';
function loginBlocked(ip) {
  const rec = loginFails.get(ip);
  if (!rec) return null;
  const now = Date.now();
  rec.times = rec.times.filter((t) => now - t < LOGIN_WINDOW_MS);
  if (rec.times.length < LOGIN_MAX_FAILS) return null;
  const retryMs = LOGIN_WINDOW_MS - (now - rec.times[0]);
  return {retryAfter: Math.max(1, Math.ceil(retryMs / 1000))};
}
function noteLoginFailure(ip) {
  const rec = loginFails.get(ip) || {times: []};
  rec.times.push(Date.now());
  loginFails.set(ip, rec);
}
const clearLoginFailures = (ip) => loginFails.delete(ip);
function cookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}
const authed = (req) => AUTH_MODE === 'open' || validSession(cookies(req)[COOKIE]);
function passwordOk(given) {
  if (typeof given !== 'string' || !given) return false;
  // HMAC both sides first, so the comparison never leaks the password length
  const a = createHmac('sha256', SESSION_SECRET).update(given).digest();
  const b = createHmac('sha256', SESSION_SECRET).update(APP_PASSWORD).digest();
  return timingSafeEqual(a, b);
}

// Origin must match Host on POST API routes: a form on another site cannot post here
function sameHostOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return u.host === String(req.headers.host || '');
  } catch {
    return false;
  }
}
function sendCookie(res, code, body, cookie) {
  res.writeHead(code, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': cookie});
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.mp4': 'video/mp4'};

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, {'content-type': type, 'cache-control': 'no-store'});
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((res2, rej) => {
    let s = '';
    req.on('data', (c) => { s += c; if (s.length > 4e6) req.destroy(); });
    req.on('end', () => { try { res2(s ? JSON.parse(s) : {}); } catch (e) { rej(e); } });
    req.on('error', rej);
  });
}

function readRaw(req, limit) {
  return new Promise((res2, rej) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { req.destroy(); rej(new Error('too large')); return; }
      chunks.push(c);
    });
    req.on('end', () => res2(Buffer.concat(chunks)));
    req.on('error', rej);
  });
}

function taskPublic(t) {
  return {
    id: t.id, state: t.state, progress: t.progress, ratio: t.ratio,
    projectName: t.projectName, createdAt: t.createdAt, updatedAt: t.updatedAt,
    renderSeconds: t.renderSeconds, bytes: t.bytes,
    videoUrl: t.state === 'done' && existsSync(t.outputPath) ? `/api/tasks/${t.id}/file` : null,
    error: t.error,
  };
}

function ensureWorker() {
  const info = workerInfo();
  if (info.alive) return {ok: true, started: false, pid: info.pid};
  try {
    const child = spawn(process.execPath, [join(ROOT, 'scripts', 'worker.mjs'), '--concurrency', '2'], {
      cwd: ROOT, detached: true, stdio: 'ignore',
    });
    child.unref();
    return {ok: true, started: true, pid: child.pid};
  } catch (e) {
    return {ok: false, error: String(e?.message || e)};
  }
}

// ---- MCP transport. POST only, JSON-RPC 2.0, no session: every call is
// authenticated by its Bearer token, or by the opt-in open path.
const MCP_ALLOWED_ORIGINS = (process.env.MCP_ALLOWED_ORIGINS || 'https://chatgpt.com,https://chat.openai.com,https://claude.ai,https://claude.com')
  .split(',').map((s) => s.trim()).filter(Boolean);

function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // server to server clients send no Origin
  return MCP_ALLOWED_ORIGINS.includes(origin);
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  const h = {'cache-control': 'no-store'};
  if (origin && MCP_ALLOWED_ORIGINS.includes(origin)) {
    h['access-control-allow-origin'] = origin;
    h['access-control-allow-headers'] = 'authorization, content-type, mcp-protocol-version';
    h['access-control-allow-methods'] = 'POST, OPTIONS';
    h['vary'] = 'origin';
  }
  return h;
}

async function mcpPost(req, res, ctx, {checkOrigin = true} = {}) {
  // The Origin allow list belongs to the Bearer route. The open path is guarded by its
  // secret, not by Origin: it is not confirmed that ChatGPT sends one.
  if (checkOrigin && !originOk(req)) {
    return send(res, 403, {ok: false, error: {code: 'ORIGIN_NOT_ALLOWED', message: 'this Origin is not on the allow list'}});
  }
  let msg;
  try { msg = await readBody(req); } catch (e) {
    res.writeHead(400, {'content-type': 'application/json; charset=utf-8', ...corsHeaders(req)});
    return res.end(JSON.stringify({jsonrpc: '2.0', id: null, error: {code: -32700, message: 'parse error'}}));
  }
  const out = await handleRpc(msg, ctx);
  const headers = {'content-type': 'application/json; charset=utf-8', ...corsHeaders(req)};
  if (!out) { res.writeHead(202, headers); return res.end(); }
  res.writeHead(200, headers);
  return res.end(JSON.stringify(out));
}

function mcpStatus() {
  return {
    ok: true,
    endpoint: '/mcp',
    protocolVersion: PROTOCOL_VERSION,
    tools: toolCatalog().length,
    token: tokenStatus(),
    open: openStatus(),
    caps: OPEN_CAPS,
    usage: usage(),
    recent: readAudit({limit: 10}),
  };
}

const routes = {
  'POST /api/login': async (req) => {
    const ip = ipOf(req);
    const blocked = loginBlocked(ip);
    if (blocked) {
      return {__raw: true, code: 429, headers: {'retry-after': String(blocked.retryAfter)}, body: {ok: false, error: {code: 'TOO_MANY_ATTEMPTS', message: `too many wrong passwords; try again in ${blocked.retryAfter} seconds`, retryAfter: blocked.retryAfter}}};
    }
    const body = await readBody(req);
    if (!passwordOk(body.password)) {
      noteLoginFailure(ip);
      return [401, {ok: false, error: {code: 'BAD_PASSWORD', message: 'wrong password'}}];
    }
    clearLoginFailures(ip);
    return {__cookie: sessionCookie(req, issueSession(), 604800), ok: true};
  },
  'POST /api/logout': (req) => ({__cookie: sessionCookie(req, '', 0), ok: true}),
  'GET /api/session': (req) => ({ok: true, auth: AUTH_MODE, signedIn: authed(req)}),
  'GET /api/state': () => ({
    // capability flag: this server has the MCP layer, the cloud Worker does not
    mcp: true,
    worker: workerInfo(),
    projects: listProjects(),
    tasks: listTasks({limit: 30}).map(taskPublic),
    ratios: RATIOS,
  }),
  'GET /api/projects': () => ({projects: listProjects()}),
  'GET /api/tasks': () => ({worker: workerInfo(), tasks: listTasks({limit: 50}).map(taskPublic)}),

  'POST /api/projects': async (req) => {
    const body = await readBody(req);
    const res = validateTimeline(body.timeline);
    if (!res.ok) return [422, {ok: false, problems: res.problems}];
    let record;
    try { record = saveProject({id: body.id, name: body.name, timeline: body.timeline}); } catch (e) {
      if (e?.code === 'NAME_TOO_LONG') return [400, {ok: false, error: {code: 'NAME_TOO_LONG', message: e.message}}];
      throw e;
    }
    return [200, {ok: true, project: {id: record.id, name: record.name, updatedAt: record.updatedAt}, warnings: res.problems}];
  },

  'POST /api/render': async (req) => {
    const body = await readBody(req);
    const timeline = body.timeline || (body.projectId ? readProject(body.projectId)?.timeline : null);
    if (!timeline) return [400, {ok: false, error: {code: 'NO_PROJECT', message: 'no timeline and no saved project id'}}];
    const ratio = String(body.ratio || '9x16');
    if (!RATIOS.includes(ratio)) return [400, {ok: false, error: {code: 'RATIO_INVALID', message: `ratio must be one of ${RATIOS.join(', ')}`}}];
    const res = validateTimeline(timeline);
    if (!res.ok) return [422, {ok: false, error: {code: 'TIMELINE_INVALID', message: 'the project did not pass validation'}, problems: res.problems}];
    const worker = ensureWorker();
    if (!worker.ok) {
      return [503, {ok: false, error: {code: 'RENDER_OFFLINE', message: 'the render worker could not be started on this machine', detail: worker.error}}];
    }
    const task = createTask({projectId: body.projectId ?? null, projectName: body.name ?? timeline?.meta?.title, timeline, ratio});
    return [200, {ok: true, task: taskPublic(readTask(task.id)), worker}];
  },

  // ---- MCP settings (session-gated, same door as the rest of the editor UI)
  'GET /api/mcp': () => mcpStatus(),
  'GET /api/mcp/tools': () => {
    const tools = toolRegistry();
    const by = (f) => tools.filter(f).length;
    return {ok: true, tools, counters: {total: tools.length, read: by((t) => t.kind === 'read'), write: by((t) => t.kind === 'write' && !t.destructive), run: by((t) => t.kind === 'render' || t.kind === 'output'), destructive: by((t) => t.destructive)}, caps: OPEN_CAPS};
  },
  'POST /api/mcp/token': () => {
    const {token, record} = createToken({});
    return {
      ok: true,
      token,
      tokenId: record.id,
      scopes: record.scopes,
      expiresAt: record.expiresAt,
      shownOnce: 'this is the only time the token is shown; the server keeps only its hash',
    };
  },
  'POST /api/mcp/token/revoke': () => ({ok: true, ...revokeToken(), token: tokenStatus()}),
  'POST /api/mcp/open/enable': async (req) => {
    const body = await readBody(req).catch(() => ({}));
    const caps = {};
    for (const k of ['write', 'render', 'total']) {
      if (body?.[k] != null && Number.isFinite(Number(body[k]))) caps[k] = Math.max(1, Number(body[k]));
    }
    const {path, record} = enableOpen({caps});
    return {ok: true, path, pathShownOnce: 'this is the only time the open path is shown', caps: record.caps, open: openStatus()};
  },
  'POST /api/mcp/open/disable': () => ({ok: true, ...disableOpen(), open: openStatus()}),
  'POST /api/mcp/open/rotate': () => {
    const r = rotateOpen();
    if (!r.ok) return [409, {ok: false, error: r.error}];
    return {ok: true, path: r.path, pathShownOnce: 'this is the only time the new open path is shown', open: openStatus()};
  },
  'GET /api/mcp/audit': () => ({ok: true, calls: readAudit({limit: 10})}),

  // ---- view-only link (session-gated: only the owner creates or revokes one)
  'GET /api/viewer': () => ({ok: true, viewer: viewerStatus(), cap: VIEWER_DAILY_CAP, usage: viewerUsage()}),
  'POST /api/viewer/link': async (req) => {
    const body = await readBody(req).catch(() => ({}));
    // a link always names one project: there is no all-projects link unless someone
    // asks for one, and then it would be its own decision
    const projectId = body?.projectId;
    if (!projectId || typeof projectId !== 'string') {
      return [400, {ok: false, error: {code: 'PROJECT_REQUIRED', message: 'a viewer link needs a projectId; there is no all-projects link'}}];
    }
    if (!readProject(projectId)) {
      return [400, {ok: false, error: {code: 'PROJECT_NOT_FOUND', message: `no project with id ${projectId}`}}];
    }
    const ttlDays = body?.ttlDays != null ? Math.max(0, Number(body.ttlDays) || 0) : 0;
    const {url, record} = createViewerLink({projectId, ttlDays});
    return {ok: true, url, pathShownOnce: 'this is the only time the link is shown; the server keeps only its hash', link: record, viewer: viewerStatus()};
  },
  'POST /api/viewer/revoke': () => ({ok: true, ...revokeViewer(), viewer: viewerStatus()}),
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  try {
    const key = `${req.method} ${path}`;

    // ---- view-only link. /v/<token> is the door: it swaps the token for a cookie and
    // redirects to a clean url, so the token stops living in the address bar.
    let vm;
    if ((vm = path.match(/^\/v\/([0-9a-f]{32,128})\/?$/))) {
      const who = verifyViewerToken(vm[1]);
      if (!who.ok) {
        res.writeHead(401, {'content-type': 'text/html; charset=utf-8', ...VIEWER_HEADERS, 'cache-control': 'no-store'});
        return res.end('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>رابط غير صالح</title><body style="font-family:system-ui;background:#121311;color:#d8cbb4;padding:32px"><h1 style="font-size:18px">الرابط ده مش شغال</h1><p style="color:#6e7370">اتلغى أو انتهت صلاحيته. اطلب رابط جديد من صاحب المشروع.</p></body></html>');
      }
      res.writeHead(302, {location: '/v/', 'set-cookie': viewerCookie(req, who.id, 30 * 24 * 3600), ...VIEWER_HEADERS, 'cache-control': 'no-store'});
      return res.end();
    }
    if (path === '/v' || path === '/v/') {
      const vs = viewerSession(req);
      if (!vs) {
        res.writeHead(401, {'content-type': 'text/html; charset=utf-8', ...VIEWER_HEADERS, 'cache-control': 'no-store'});
        return res.end('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>رابط مطلوب</title><body style="font-family:system-ui;background:#121311;color:#d8cbb4;padding:32px"><h1 style="font-size:18px">افتح رابط المشاهدة الكامل</h1><p style="color:#6e7370">الصفحة دي بتتفتح من الرابط اللي وصلك، مش من العنوان لوحده.</p></body></html>');
      }
      const cap = consumeViewerRequest();
      if (!cap.ok) {
        res.writeHead(429, {'content-type': 'text/html; charset=utf-8', ...VIEWER_HEADERS, 'cache-control': 'no-store'});
        return res.end('<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>حد الطلبات</title><body style="font-family:system-ui;background:#121311;color:#d8cbb4;padding:32px"><h1 style="font-size:18px">وصلت لحد الطلبات النهارده</h1><p style="color:#6e7370">جرّب تاني بكرة.</p></body></html>');
      }
      const page = readFileSync(join(PUBLIC, 'viewer', 'index.html'));
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8', ...VIEWER_HEADERS, 'cache-control': 'no-store'});
      return res.end(page);
    }

    // ---- MCP endpoints. Deliberately before the app gate: they carry their own auth.
    if (path === '/mcp' || path.startsWith('/mcp/')) {
      if (req.method === 'OPTIONS') {
        if (!originOk(req)) return send(res, 403, {ok: false, error: {code: 'ORIGIN_NOT_ALLOWED', message: 'this Origin is not on the allow list'}});
        res.writeHead(204, corsHeaders(req));
        return res.end();
      }
      if (req.method !== 'POST') {
        res.writeHead(405, {'allow': 'POST', 'content-type': 'application/json; charset=utf-8'});
        return res.end(JSON.stringify({ok: false, error: {code: 'METHOD_NOT_ALLOWED', message: 'MCP is POST only in this build'}}));
      }
      if (path === '/mcp') {
        const who = verifyBearer(req.headers.authorization);
        if (!who.ok) {
          res.writeHead(401, {'content-type': 'application/json; charset=utf-8', 'www-authenticate': 'Bearer', ...corsHeaders(req)});
          return res.end(JSON.stringify({ok: false, error: {code: who.code, message: who.message}}));
        }
        return mcpPost(req, res, {scope: 'bearer', tokenId: who.tokenId, scopes: who.scopes});
      }
      const m = path.match(/^\/mcp\/o\/([0-9a-f]{16,128})$/);
      if (!m) return send(res, 404, {ok: false, error: {code: 'NOT_FOUND', message: 'no such MCP endpoint'}});
      const who = verifyOpenPath(m[1]);
      if (!who.ok) {
        res.writeHead(401, {'content-type': 'application/json; charset=utf-8', ...corsHeaders(req)});
        return res.end(JSON.stringify({ok: false, error: {code: who.code, message: who.message}}));
      }
      return mcpPost(req, res, {scope: 'open', caps: who.caps, pathId: who.pathId}, {checkOrigin: false});
    }

    // ---- signed download for MCP clients (no session: the signature is the auth)
    let m;
    if ((m = path.match(/^\/api\/mcp\/file\/([\w-]+)$/)) && req.method === 'GET') {
      const t = readTask(m[1]);
      if (!verifyDownload(m[1], url.searchParams.get('exp'), url.searchParams.get('sig'))) {
        return send(res, 403, {ok: false, error: {code: 'LINK_BAD', message: 'this download link is wrong or expired'}});
      }
      if (!t || t.state !== 'done' || !existsSync(t.outputPath)) return send(res, 404, {ok: false, error: {code: 'NO_FILE'}});
      res.writeHead(200, {'content-type': 'video/mp4', 'content-length': statSync(t.outputPath).size, 'cache-control': 'no-store'});
      return createReadStream(t.outputPath).pipe(res);
    }

    // ---- viewer API: read-only, allow-listed, scoped to one project.
    if (path.startsWith('/api/')) {
      const vs = viewerSession(req);
      // A signed-in owner keeps full access; the viewer allow list applies to a viewer
      // without a session. /api/viewer/state answers for both, so the same page works
      // whether the person opening the link happens to be signed in or not.
      const owner = authed(req);
      // signing in, out and asking about the session must work even when the browser
      // still holds a viewer cookie from a link it opened earlier
      const sessionRoutes = ['/api/login', '/api/session', '/api/logout'];
      if (vs && !sessionRoutes.includes(path) && (path === '/api/viewer/state' || !owner)) {
        if (!viewerRouteAllowed(req.method, path)) {
          return send(res, 403, {ok: false, error: {code: 'VIEWER_FORBIDDEN', message: 'this link is view only'}});
        }
        const cap = consumeViewerRequest();
        if (!cap.ok) return send(res, 429, {ok: false, error: {code: cap.code, message: cap.message}});
        if (path === '/api/viewer/state') {
          const p = vs.record.projectId ? readProject(vs.record.projectId) : null;
          if (!p) return send(res, 404, {ok: false, error: {code: 'PROJECT_NOT_FOUND', message: 'the project behind this link is gone'}});
          const tasks = listTasks({limit: 100}).filter((t) => t.projectId === p.id && t.state === 'done');
          return send(res, 200, {
            ok: true, viewOnly: true,
            project: {id: p.id, name: p.name, updatedAt: p.updatedAt, timeline: p.timeline},
            videos: tasks.map((t) => ({id: t.id, ratio: t.ratio, bytes: t.bytes, url: `/api/tasks/${t.id}/file`})),
          });
        }
        const pm = path.match(/^\/api\/projects\/([\w-]+)$/);
        if (pm) {
          if (vs.record.projectId && pm[1] !== vs.record.projectId) {
            return send(res, 403, {ok: false, error: {code: 'VIEWER_FORBIDDEN', message: 'this link is for one project'}});
          }
          const p = readProject(pm[1]);
          return p ? send(res, 200, {ok: true, viewOnly: true, project: p}) : send(res, 404, {ok: false, error: {code: 'NOT_FOUND'}});
        }
        const tm = path.match(/^\/api\/tasks\/([\w-]+)(\/file)?$/);
        if (tm) {
          const t = readTask(tm[1]);
          if (!t || (vs.record.projectId && t.projectId !== vs.record.projectId)) {
            return send(res, 404, {ok: false, error: {code: 'NOT_FOUND'}});
          }
          if (tm[2]) {
            if (t.state !== 'done' || !existsSync(t.outputPath)) return send(res, 404, {ok: false, error: {code: 'NO_FILE'}});
            res.writeHead(200, {'content-type': 'video/mp4', 'content-length': statSync(t.outputPath).size, 'cache-control': 'no-store', ...VIEWER_HEADERS});
            return createReadStream(t.outputPath).pipe(res);
          }
          return send(res, 200, {ok: true, viewOnly: true, task: taskPublic(t)});
        }
        return send(res, 403, {ok: false, error: {code: 'VIEWER_FORBIDDEN', message: 'this link is view only'}});
      }
    }

    // ---- asset upload endpoint: the upload token is the auth, not the session
    if ((m = path.match(/^\/api\/assets\/upload\/([\w-]+)$/)) && (req.method === 'PUT' || req.method === 'POST')) {
      let buf;
      try { buf = await readRaw(req, MAX_ASSET_BYTES + 1); } catch (e) {
        return send(res, 413, {ok: false, error: {code: 'ASSET_TOO_LARGE', message: `the limit is ${MAX_ASSET_BYTES} bytes`}});
      }
      const out = receiveUpload(m[1], url.searchParams.get('token'), buf);
      if (!out.ok) return send(res, 400, {ok: false, error: out.error});
      return send(res, 200, out);
    }

    // an Origin that is not this host cannot post to the API
    if (req.method === 'POST' && path.startsWith('/api/') && !sameHostOk(req)) {
      return send(res, 403, {ok: false, error: {code: 'ORIGIN_MISMATCH', message: 'the Origin header does not match this host'}});
    }
    // gate: every API route except login/logout/session needs a session
    if (path.startsWith('/api/') && !['/api/login', '/api/logout', '/api/session'].includes(path) && !authed(req)) {
      return send(res, 401, {ok: false, error: {code: 'AUTH_REQUIRED', message: 'sign in first'}});
    }
    if (routes[key]) {
      const out = await routes[key](req);
      if (out && out.__cookie) {
        // the session travels in the Set-Cookie header only: the body must never carry
        // it, or HttpOnly means nothing
        const {__cookie, ...body} = out;
        return sendCookie(res, 200, body, __cookie);
      }
      if (out && out.__raw) {
        res.writeHead(out.code, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(out.headers || {})});
        return res.end(JSON.stringify(out.body));
      }
      if (Array.isArray(out)) return send(res, out[0], out[1]);
      return send(res, 200, out);
    }
    // gate: the pages that drive the API are gated too, so nothing looks half-loaded
    if (['/', '/index.html', '/canvas/', '/canvas/index.html'].includes(path) && !authed(req)) {
      res.writeHead(302, {location: '/login.html', 'cache-control': 'no-store'});
      return res.end();
    }
    if ((m = path.match(/^\/api\/projects\/([\w-]+)$/)) && req.method === 'GET') {
      const p = readProject(m[1]);
      return p ? send(res, 200, {ok: true, project: p}) : send(res, 404, {ok: false, error: {code: 'NOT_FOUND'}});
    }
    // rename, duplicate and delete: the projects page does these per row, and each one
    // answers with the new state of the list so the page never guesses
    if ((m = path.match(/^\/api\/projects\/([\w-]+)$/)) && req.method === 'DELETE') {
      if (!readProject(m[1])) return send(res, 404, {ok: false, error: {code: 'PROJECT_NOT_FOUND', message: 'no project with that id'}});
      try {
        const r = removeProject(m[1]);
        return send(res, 200, {ok: true, revokedViewer: r.revokedViewer, projects: listProjects()});
      } catch (e) {
        if (e?.code === 'PROJECT_HAS_ACTIVE_RENDER') return send(res, 409, {ok: false, error: {code: e.code, message: e.message}});
        throw e;
      }
    }
    if ((m = path.match(/^\/api\/projects\/([\w-]+)\/delete-info$/)) && req.method === 'GET') {
      if (!readProject(m[1])) return send(res, 404, {ok: false, error: {code: 'PROJECT_NOT_FOUND', message: 'no project with that id'}});
      return send(res, 200, {ok: true, ...deleteInfo(m[1])});
    }
    if ((m = path.match(/^\/api\/projects\/([\w-]+)\/duplicate$/)) && req.method === 'POST') {
      const src = readProject(m[1]);
      if (!src) return send(res, 404, {ok: false, error: {code: 'PROJECT_NOT_FOUND', message: 'no project with that id'}});
      let copy;
      try { copy = duplicateProject(m[1]); } catch (e) {
        if (e?.code === 'NAME_TOO_LONG') return send(res, 400, {ok: false, error: {code: 'NAME_TOO_LONG', message: e.message}});
        throw e;
      }
      return send(res, 200, {ok: true, project: {id: copy.id, name: copy.name, updatedAt: copy.updatedAt}, projects: listProjects()});
    }
    if ((m = path.match(/^\/api\/projects\/([\w-]+)\/rename$/)) && req.method === 'POST') {
      const src = readProject(m[1]);
      if (!src) return send(res, 404, {ok: false, error: {code: 'PROJECT_NOT_FOUND', message: 'no project with that id'}});
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      if (!name) return send(res, 400, {ok: false, error: {code: 'NAME_REQUIRED', message: 'a project needs a name'}});
      if (name.length > MAX_NAME) return send(res, 400, {ok: false, error: {code: 'NAME_TOO_LONG', message: `a project name is at most ${MAX_NAME} characters`}});
      const saved = saveProject({id: src.id, name, timeline: src.timeline});
      return send(res, 200, {ok: true, project: {id: saved.id, name: saved.name, updatedAt: saved.updatedAt}, projects: listProjects()});
    }
    if ((m = path.match(/^\/api\/tasks\/([\w-]+)$/)) && req.method === 'GET') {
      const t = readTask(m[1]);
      return t ? send(res, 200, {ok: true, task: taskPublic(t), worker: workerInfo()}) : send(res, 404, {ok: false, error: {code: 'NOT_FOUND'}});
    }
    if ((m = path.match(/^\/api\/tasks\/([\w-]+)\/file$/)) && req.method === 'GET') {
      const t = readTask(m[1]);
      if (!t || t.state !== 'done' || !existsSync(t.outputPath)) return send(res, 404, {ok: false, error: {code: 'NO_FILE', message: 'no finished file for this task'}});
      res.writeHead(200, {'content-type': 'video/mp4', 'content-length': statSync(t.outputPath).size});
      return createReadStream(t.outputPath).pipe(res);
    }
    if ((m = path.match(/^\/api\/assets\/([\w-]+)$/)) && req.method === 'GET') {
      const a = readAsset(m[1]);
      if (!a) return send(res, 404, {ok: false, error: {code: 'NOT_FOUND'}});
      res.writeHead(200, {'content-type': a.mime, 'content-length': statSync(a.path).size});
      return createReadStream(a.path).pipe(res);
    }
    // static
    const rel = path === '/' ? 'index.html' : path.slice(1);
    let file = resolve(PUBLIC, rel);
    // directories serve their index.html, so a page can live in its own folder
    if (file.startsWith(PUBLIC) && existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!file.startsWith(PUBLIC) || !existsSync(file)) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, readFileSync(file), MIME[extname(file)] || 'application/octet-stream');
  } catch (e) {
    return send(res, 500, {ok: false, error: {code: 'SERVER_ERROR', message: String(e?.message || e)}});
  }
});

server.listen(PORT, () => console.log(`editor on http://localhost:${PORT} (auth: ${AUTH_MODE})`));
