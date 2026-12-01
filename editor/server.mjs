// The editor server: static files + a JSON API over the same core the CLI and
// MCP use. No framework, no dependencies. The editor never renders by itself and
// never says a video exists before the file is on disk.
import {createServer} from 'node:http';
import {readFileSync, existsSync, statSync, createReadStream} from 'node:fs';
import {join, extname, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHmac, timingSafeEqual, randomBytes} from 'node:crypto';
import {validateTimeline, RATIOS} from '../core/validate.mjs';
import {
  ROOT, listProjects, readProject, saveProject,
  createTask, listTasks, readTask, workerInfo,
} from '../core/store.mjs';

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
const sign = (v) => createHmac('sha256', SESSION_SECRET).update(v).digest('hex');
const issueSession = () => { const t = Date.now().toString(36); return t + '.' + sign(t); };
function validSession(c) {
  if (!c) return false;
  const [t, sig] = String(c).split('.');
  if (!t || !sig) return false;
  const want = sign(t);
  try { return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want)); } catch (_) { return false; }
}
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
  const a = Buffer.from(given), b = Buffer.from(APP_PASSWORD);
  return a.length === b.length && timingSafeEqual(a, b);
}
function sendCookie(res, code, body, cookie) {
  res.writeHead(code, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': cookie});
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.mp4': 'video/mp4'};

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

const routes = {
  'POST /api/login': async (req) => {
    const body = await readBody(req);
    if (!passwordOk(body.password)) return [401, {ok: false, error: {code: 'BAD_PASSWORD', message: 'wrong password'}}];
    const value = issueSession();
    return {__cookie: `${COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`, ok: true};
  },
  'POST /api/logout': () => ({__cookie: `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`, ok: true}),
  'GET /api/session': (req) => ({ok: true, auth: AUTH_MODE, signedIn: authed(req)}),
  'GET /api/state': () => ({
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
    const record = saveProject({id: body.id, name: body.name, timeline: body.timeline});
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
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  try {
    const key = `${req.method} ${path}`;
    // gate: every API route except login/logout/session needs a session
    if (path.startsWith('/api/') && !['/api/login', '/api/logout', '/api/session'].includes(path) && !authed(req)) {
      return send(res, 401, {ok: false, error: {code: 'AUTH_REQUIRED', message: 'sign in first'}});
    }
    if (routes[key]) {
      const out = await routes[key](req);
      if (out && out.__cookie) return sendCookie(res, 200, out, out.__cookie);
      if (Array.isArray(out)) return send(res, out[0], out[1]);
      return send(res, 200, out);
    }
    // gate: the pages that drive the API are gated too, so nothing looks half-loaded
    if (['/', '/index.html', '/canvas/', '/canvas/index.html'].includes(path) && !authed(req)) {
      res.writeHead(302, {location: '/login.html', 'cache-control': 'no-store'});
      return res.end();
    }
    let m;
    if ((m = path.match(/^\/api\/projects\/([\w-]+)$/)) && req.method === 'GET') {
      const p = readProject(m[1]);
      return p ? send(res, 200, {ok: true, project: p}) : send(res, 404, {ok: false, error: {code: 'NOT_FOUND'}});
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
