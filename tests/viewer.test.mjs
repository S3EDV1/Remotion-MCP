// Viewer link tests (plan gen 35). A view-only link must be read-only by construction:
// every route that writes is tried as a viewer and must answer 403, and the route table
// itself is checked so a route added later cannot slip through.
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4194;
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'test-pass-123';
const DATA = mkdtempSync(join(tmpdir(), 'rmcp-viewer-'));
process.env.RMCP_DATA_DIR = DATA; // the in-process imports below must use the same data folder as the server
let child;
let cookie = '';
let projectId = '';
let otherId = '';
let link = '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const admin = (path, opts = {}) => fetch(`${BASE}${path}`, {...opts, headers: {cookie, 'content-type': 'application/json', ...(opts.headers || {})}});
const viewer = (path, opts = {}) => fetch(`${BASE}${path}`, {redirect: 'manual', ...opts});

before(async () => {
  child = spawn(process.execPath, [join(ROOT, 'editor', 'server.mjs')], {
    cwd: ROOT,
    env: {...process.env, PORT: String(PORT), APP_PASSWORD: PW, SESSION_SECRET: 'viewer-test', RMCP_DATA_DIR: DATA, RMCP_NO_WORKER: '1'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/api/session`)).ok) break; } catch {}
    await sleep(150);
  }
  const r = await fetch(`${BASE}/api/login`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({password: PW})});
  cookie = (r.headers.get('set-cookie') || '').split(';')[0];

  const tl = (title) => ({
    meta: {title, lang: 'ar', dir: 'rtl', fps: 30},
    theme: {bg1: '#121311', bg2: '#191b1a', accent: '#e05a4b', text: '#d8cbb4', muted: '#6e7370'},
    scenes: [{id: 's1', type: 'title', durationSec: 3, text: 'عنوان'}, {id: 's2', type: 'outro', durationSec: 2, text: 'آخر'}],
  });
  const a = await admin('/api/projects', {method: 'POST', body: JSON.stringify({name: 'معروض', timeline: tl('معروض')})}).then((x) => x.json());
  projectId = a.project.id;
  const b = await admin('/api/projects', {method: 'POST', body: JSON.stringify({name: 'تاني', timeline: tl('تاني')})}).then((x) => x.json());
  otherId = b.project.id;
});

after(() => { try { child.kill(); } catch {} });

test('a new link is one 64 character token, shown once, and only its hash is stored', async () => {
  const r = await admin('/api/viewer/link', {method: 'POST', body: JSON.stringify({projectId})});
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.match(j.url, /^\/v\/[0-9a-f]{64}$/);
  link = j.url;
  assert.match(j.pathShownOnce, /only time/);
  const status = await admin('/api/viewer').then((x) => x.json());
  assert.equal(status.viewer.state, 'active');
  assert.equal(status.viewer.projectId, projectId);
  assert.ok(!('hash' in status.viewer), 'the status must never carry the hash');
});

test('opening the link swaps the token for a cookie and redirects to a clean url', async () => {
  const r = await viewer(link);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/v/');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  const setCookie = r.headers.get('set-cookie') || '';
  assert.match(setCookie, /mj_viewer=/);
  assert.match(setCookie, /HttpOnly/);
});

test('the viewer cookie reads the project and the scene list, and nothing that writes', async () => {
  const open = await viewer(link);
  const vcookie = (open.headers.get('set-cookie') || '').split(';')[0];
  const page = await fetch(`${BASE}/v/`, {headers: {cookie: vcookie}});
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.match(await page.text(), /مشاهدة فقط/);

  const state = await fetch(`${BASE}/api/viewer/state`, {headers: {cookie: vcookie}}).then((x) => x.json());
  assert.equal(state.ok, true);
  assert.equal(state.viewOnly, true);
  assert.equal(state.project.id, projectId);
  assert.equal(state.project.timeline.scenes.length, 2);
  assert.deepEqual(state.videos, []);
});

test('every write route answers 403 for a viewer, and the route table denies by default', async () => {
  const open = await viewer(link);
  const vcookie = (open.headers.get('set-cookie') || '').split(';')[0];
  const call = (method, path, body) => fetch(`${BASE}${path}`, {
    method, headers: {cookie: vcookie, 'content-type': 'application/json'}, body: body ? JSON.stringify(body) : undefined, redirect: 'manual',
  });

  const writeRoutes = [
    ['POST', '/api/projects', {name: 'x', timeline: {}}],
    ['POST', '/api/render', {projectId}],
    ['POST', '/api/mcp/token', {}],
    ['POST', '/api/mcp/token/revoke', {}],
    ['POST', '/api/mcp/open/enable', {}],
    ['POST', '/api/mcp/open/disable', {}],
    ['POST', '/api/mcp/open/rotate', {}],
    ['POST', '/api/viewer/link', {}],
    ['POST', '/api/viewer/revoke', {}],
    ['POST', '/api/assets/upload/u-deadbeef?token=x', {}],
    ['PUT', '/api/assets/upload/u-deadbeef?token=x', {}],
  ];
  for (const [method, path, body] of writeRoutes) {
    const r = await call(method, path, body);
    assert.equal(r.status, 403, `${method} ${path} must be 403 for a viewer, got ${r.status}`);
    const j = await r.json().catch(() => ({}));
    assert.equal(j.error?.code, 'VIEWER_FORBIDDEN', `${method} ${path} must say VIEWER_FORBIDDEN`);
  }

  // reads that are not on the allow list are refused too
  // signing in, out and the session question are deliberately open to a viewer cookie
  for (const [m, path] of [['POST', '/api/login'], ['POST', '/api/logout'], ['GET', '/api/session']]) {
    const r = await call(m, path, m === 'POST' ? {password: PW} : undefined);
    assert.notEqual(r.status, 403, `${m} ${path} must not be refused for a viewer cookie`);
  }

  for (const path of ['/api/state', '/api/projects', '/api/tasks', '/api/mcp', '/api/mcp/audit', '/api/viewer']) {
    const r = await call('GET', path);
    assert.equal(r.status, 403, `GET ${path} must be 403 for a viewer, got ${r.status}`);
  }

  // the allow list is a table, so a route added later is closed unless it is named
  const {viewerRouteAllowed} = await import('../core/viewer.mjs');
  assert.equal(viewerRouteAllowed('GET', '/api/viewer/state'), true);
  assert.equal(viewerRouteAllowed('GET', `/api/projects/${projectId}`), true);
  assert.equal(viewerRouteAllowed('POST', '/api/viewer/state'), false);
  assert.equal(viewerRouteAllowed('GET', '/api/projects'), false);
  assert.equal(viewerRouteAllowed('GET', '/api/something/new'), false);
  assert.equal(viewerRouteAllowed('DELETE', '/api/tasks/x'), false);
});

test('the link is scoped to one project: another project and its tasks are refused', async () => {
  const open = await viewer(link);
  const vcookie = (open.headers.get('set-cookie') || '').split(';')[0];
  const mine = await fetch(`${BASE}/api/projects/${projectId}`, {headers: {cookie: vcookie}});
  assert.equal(mine.status, 200);
  const other = await fetch(`${BASE}/api/projects/${otherId}`, {headers: {cookie: vcookie}});
  assert.equal(other.status, 403);
  assert.equal((await other.json()).error.code, 'VIEWER_FORBIDDEN');
});

test('revoking the link kills the open cookie at once, and a new link replaces the old one', async () => {
  const open = await viewer(link);
  const vcookie = (open.headers.get('set-cookie') || '').split(';')[0];
  assert.equal((await fetch(`${BASE}/api/viewer/state`, {headers: {cookie: vcookie}})).status, 200);

  const revoked = await admin('/api/viewer/revoke', {method: 'POST'}).then((x) => x.json());
  assert.equal(revoked.revoked, true);

  assert.equal((await fetch(`${BASE}/api/viewer/state`, {headers: {cookie: vcookie}})).status, 401, 'the old cookie is dead');
  const door = await viewer(link);
  assert.equal(door.status, 401, 'the old link is dead at the door too');

  const fresh = await admin('/api/viewer/link', {method: 'POST', body: JSON.stringify({projectId})}).then((x) => x.json());
  assert.notEqual(fresh.url, link);
  assert.equal((await viewer(fresh.url)).status, 302);
});

test('a link with an expiry stops working when it passes', async () => {
  const made = await admin('/api/viewer/link', {method: 'POST', body: JSON.stringify({projectId, ttlDays: 0.00001})}).then((x) => x.json());
  await sleep(1200);
  const r = await viewer(made.url);
  assert.equal(r.status, 401);
});

test('the viewer daily cap stops the page with 429 once it is reached', async () => {
  const {consumeViewerRequest} = await import('../core/viewer.mjs');
  let last = null;
  for (let i = 0; i < 3; i++) last = consumeViewerRequest(2);
  assert.equal(last.ok, false);
  assert.equal(last.code, 'VIEWER_CAP_REACHED');
});

// ---- verdict 3 fixes
test('a browser holding a viewer cookie can still sign in, and the login body carries no cookie', async () => {
  const made = await admin('/api/viewer/link', {method: 'POST', body: JSON.stringify({projectId})}).then((x) => x.json());
  const open = await viewer(made.url);
  const vcookie = (open.headers.get('set-cookie') || '').split(';')[0];

  const session = await fetch(`${BASE}/api/session`, {headers: {cookie: vcookie}});
  assert.equal(session.status, 200, '/api/session must not be refused for a viewer cookie');

  const login = await fetch(`${BASE}/api/login`, {
    method: 'POST', headers: {'content-type': 'application/json', cookie: vcookie}, body: JSON.stringify({password: PW}),
  });
  assert.equal(login.status, 200, 'a viewer cookie must not block signing in');
  const body = await login.json();
  assert.equal(body.ok, true);
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes('mj_session'), 'the login body must never carry the session cookie');
  assert.ok(!('__cookie' in body), 'the __cookie field must not leak into the JSON body');
  const setCookie = login.headers.get('set-cookie') || '';
  assert.match(setCookie, /mj_session=/);

  const owner = (setCookie.split(';')[0]);
  const state = await fetch(`${BASE}/api/state`, {headers: {cookie: `${owner}; ${vcookie}`}});
  assert.equal(state.status, 200, 'signed in with a viewer cookie still present means owner access');

  const logout = await fetch(`${BASE}/api/logout`, {method: 'POST', headers: {cookie: vcookie}});
  assert.equal(logout.status, 200, 'sign out must not be refused for a viewer cookie');
  assert.ok(!JSON.stringify(await logout.json()).includes('mj_session'));
});

test('a viewer link without a project id, or with an unknown one, is refused', async () => {
  const none = await admin('/api/viewer/link', {method: 'POST', body: JSON.stringify({})});
  assert.equal(none.status, 400);
  assert.equal((await none.json()).error.code, 'PROJECT_REQUIRED');

  const unknown = await admin('/api/viewer/link', {method: 'POST', body: JSON.stringify({projectId: 'p-does-not-exist'})});
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).error.code, 'PROJECT_NOT_FOUND');

  const ok = await admin('/api/viewer/link', {method: 'POST', body: JSON.stringify({projectId})});
  assert.equal(ok.status, 200);
});
