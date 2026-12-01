// Stage 2 tests: the MCP layer. Everything here talks to a real server over HTTP:
// the protocol, the Bearer door, the opt-in open path and its caps, the audit log,
// the two-step asset upload and the signed download links.
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4197;
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'test-pass-123';
const DATA = mkdtempSync(join(tmpdir(), 'rmcp-mcp-'));
process.env.RMCP_DATA_DIR = DATA; // in-process imports must use the same data folder as the server
let child;
let cookie = '';
let token = '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer() {
  child = spawn(process.execPath, [join(ROOT, 'editor', 'server.mjs')], {
    cwd: ROOT,
    env: {...process.env, PORT: String(PORT), APP_PASSWORD: PW, RMCP_DATA_DIR: DATA, RMCP_NO_WORKER: '1'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${BASE}/api/session`);
      if (r.ok) return;
    } catch {}
    await sleep(150);
  }
  throw new Error(`server did not start: ${out}`);
}

before(async () => {
  await startServer();
  const r = await fetch(`${BASE}/api/login`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({password: PW})});
  cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  assert.match(cookie, /^mj_session=/, 'login must set the session cookie');
});

after(() => { try { child.kill(); } catch {} });

const admin = (path, opts = {}) => fetch(`${BASE}${path}`, {...opts, headers: {cookie, 'content-type': 'application/json', ...(opts.headers || {})}});

async function rpc(method, params, {auth = token, path = '/mcp'} = {}) {
  const r = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: {'content-type': 'application/json', ...(auth ? {authorization: `Bearer ${auth}`} : {})},
    body: JSON.stringify({jsonrpc: '2.0', id: Math.floor(Math.random() * 1e6), method, params}),
  });
  return {status: r.status, body: await r.json().catch(() => null)};
}

async function call(name, args, opts) {
  const r = await rpc('tools/call', {name, arguments: args}, opts);
  return r.body?.result?.structuredContent ?? r.body;
}

// ---- protocol
test('the MCP endpoint refuses a call with no token and answers 405 to GET', async () => {
  const noTok = await fetch(`${BASE}/mcp`, {method: 'POST', headers: {'content-type': 'application/json'}, body: '{"jsonrpc":"2.0","id":1,"method":"initialize"}'});
  assert.equal(noTok.status, 401);
  const body = await noTok.json();
  assert.equal(body.error.code, 'MCP_TOKEN_MISSING');

  const get = await fetch(`${BASE}/mcp`);
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');
});

test('initialize pins the protocol version and ships instructions that stand alone in their first 512 characters', async () => {
  const created = await admin('/api/mcp/token', {method: 'POST'});
  const made = await created.json();
  token = made.token;
  assert.match(token, /^rmcp_[0-9a-f]{64}$/);
  assert.ok(made.shownOnce, 'the response must say the token is shown once');

  const r = await rpc('initialize', {protocolVersion: '2025-06-18'});
  assert.equal(r.body.result.protocolVersion, '2025-06-18');
  assert.equal(r.body.result.serverInfo.name, 'montaj');
  assert.ok(r.body.result.capabilities.tools);
  const head = r.body.result.instructions.slice(0, 512);
  assert.match(head, /projects_list/, 'the first 512 characters must name the tools to call first');
  assert.match(head, /scene order/, 'the first 512 characters must state that wires follow scene order');
  assert.match(head, /pipeline_run/);
});

test('every read tool is marked readOnlyHint and no delete tool is', async () => {
  const r = await rpc('tools/list', {});
  const tools = r.body.result.tools;
  assert.ok(tools.length >= 25, `expected the full catalog, got ${tools.length}`);
  for (const t of tools) {
    assert.ok(t.inputSchema && t.inputSchema.type === 'object', `${t.name} needs an object input schema`);
    assert.equal(typeof t.description, 'string');
  }
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const name of ['projects_list', 'nodes_list', 'run_status', 'nodes_types', 'wires_list', 'validate_timeline']) {
    assert.equal(byName[name].annotations.readOnlyHint, true, `${name} must be readOnlyHint`);
  }
  for (const name of ['projects_delete', 'nodes_delete', 'run_cancel']) {
    assert.equal(byName[name].annotations.readOnlyHint, false, `${name} must NOT be readOnlyHint`);
  }
  assert.equal(byName.nodes_delete.annotations.destructiveHint, true);
});

test('an unknown tool comes back as an error result, not a broken response', async () => {
  const r = await rpc('tools/call', {name: 'does_not_exist', arguments: {}});
  assert.equal(r.status, 200);
  assert.equal(r.body.result.isError, true);
  assert.equal(r.body.result.structuredContent.error.code, 'TOOL_NOT_FOUND');
});

test('an unknown method is a JSON-RPC method-not-found', async () => {
  const r = await rpc('resources/subscribe', {});
  assert.equal(r.body.error.code, -32601);
});

// ---- projects and nodes
test('a project goes through create, list, duplicate, export, import and delete', async () => {
  const made = await call('projects_create', {name: 'اختبار MCP', scenes: [{type: 'title', text: 'عنوان'}, {type: 'text', text: 'سطر'}]});
  assert.equal(made.ok, true);
  const id = made.project.id;
  assert.equal(made.nodes.length, 2);

  const list = await call('projects_list', {});
  assert.ok(list.projects.some((p) => p.id === id));

  const dup = await call('projects_duplicate', {projectId: id, name: 'نسخة'});
  assert.equal(dup.ok, true);
  assert.notEqual(dup.project.id, id);

  const exported = await call('projects_export', {projectId: id});
  assert.equal(exported.format, 'montaj-project-v1');
  assert.equal(exported.project.timeline.scenes.length, 2);

  const imported = await call('projects_import', {project: exported.project, name: 'مستورد'});
  assert.equal(imported.ok, true);

  const gone = await call('projects_delete', {projectId: imported.project.id});
  assert.equal(gone.ok, true);
  const after = await call('projects_get', {projectId: imported.project.id});
  assert.equal(after.error.code, 'PROJECT_NOT_FOUND');
});

test('node create, update, move and delete keep the project valid, and a bad value names its field', async () => {
  const made = await call('projects_create', {name: 'ترتيب', scenes: [{type: 'title', text: 'أ'}, {type: 'text', text: 'ب'}]});
  const id = made.project.id;

  const added = await call('nodes_create', {projectId: id, type: 'bullets', items: ['١', '٢'], durationSec: 4});
  assert.equal(added.ok, true);
  const bulletsId = added.node.id;

  const moved = await call('nodes_move', {projectId: id, nodeId: bulletsId, to: 0});
  assert.equal(moved.order[0], bulletsId);

  const updated = await call('node_params_set', {projectId: id, nodeId: bulletsId, params: {items: ['واحد']}});
  assert.equal(updated.ok, true);
  assert.deepEqual(updated.node.items, ['واحد']);

  const textOnBullets = await call('nodes_update', {projectId: id, nodeId: bulletsId, text: 'نص'});
  assert.equal(textOnBullets.error.code, 'TEXT_NOT_APPLICABLE', 'a bullets scene must not silently swallow text');

  const textNode = await call('nodes_create', {projectId: id, type: 'text', text: 'سطر'});
  const bad = await call('nodes_update', {projectId: id, nodeId: textNode.node.id, text: 'ا'.repeat(400)});
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'TIMELINE_INVALID');
  assert.ok(bad.error.problems.some((p) => p.field.startsWith('scenes[')), 'the error must name the field');

  const del = await call('nodes_delete', {projectId: id, nodeId: bulletsId});
  assert.equal(del.ok, true);
  const exportDel = await call('nodes_delete', {projectId: id, nodeId: 'export'});
  assert.equal(exportDel.error.code, 'EXPORT_NODE_FIXED');
});

test('wires are refused with the reason instead of pretending to connect', async () => {
  const made = await call('projects_create', {name: 'وصلات', scenes: [{type: 'title', text: 'أ'}, {type: 'text', text: 'ب'}]});
  const id = made.project.id;
  const w = await call('wires_connect', {projectId: id, from: 's1', to: 's2'});
  assert.equal(w.error.code, 'WIRES_DERIVED');
  const list = await call('wires_list', {projectId: id});
  assert.deepEqual(list.wires, [{from: 's1', to: 's2'}, {from: 's2', to: 'export'}]);
});

test('nodes_types reports what this build can execute, not what the plan wishes', async () => {
  const r = await call('nodes_types', {});
  assert.equal(r.nodeTypes.length, 16);
  const byId = Object.fromEntries(r.nodeTypes.map((n) => [n.id, n.status]));
  assert.equal(byId['text-on-scene'], 'tested');
  assert.equal(byId['render-video'], 'tested');
  assert.equal(byId['script-to-scenes'], 'planned');
  assert.equal(byId['tts-piper'], 'tested', 'the renderer now voices a scene and a render is probed for its audio stream');
  assert.equal(r.summary.shipped, 16);
  assert.match(r.summary.note, /registered/);
});

// ---- open mode
test('open mode: a 64 character path works with no auth, a wrong path is refused, and the kill switch closes it', async () => {
  const enabled = await admin('/api/mcp/open/enable', {method: 'POST', body: JSON.stringify({write: 5, render: 2, total: 50})});
  const e = await enabled.json();
  assert.equal(e.ok, true);
  assert.equal(e.path.length, 64, 'the open path must be at least 32 random bytes');

  const ok = await rpc('tools/list', {}, {auth: '', path: `/mcp/o/${e.path}`});
  assert.equal(ok.status, 200);
  assert.ok(ok.body.result.tools.length > 20);

  const wrong = await rpc('tools/list', {}, {auth: '', path: `/mcp/o/${'0'.repeat(64)}`});
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error.code, 'OPEN_PATH_BAD');

  const status = await admin('/api/mcp').then((r) => r.json());
  assert.equal(status.open.state, 'enabled');
  assert.equal(status.open.enabled, true);

  const killed = await admin('/api/mcp/open/disable', {method: 'POST'});
  assert.equal((await killed.json()).ok, true);
  const afterKill = await rpc('tools/list', {}, {auth: '', path: `/mcp/o/${e.path}`});
  assert.equal(afterKill.status, 401);
  assert.equal(afterKill.body.error.code, 'OPEN_MODE_OFF');
});

test('open mode caps stop a call with a clear error, counted apart from the Bearer token', async () => {
  const enabled = await admin('/api/mcp/open/enable', {method: 'POST', body: JSON.stringify({write: 1, render: 1, total: 100})});
  const {path} = await enabled.json();
  const open = (name, args) => call(name, args, {auth: '', path: `/mcp/o/${path}`});

  const first = await open('projects_create', {name: 'حدود'});
  assert.equal(first.ok, true, 'the first write is inside the cap');
  const second = await open('projects_create', {name: 'حدود ٢'});
  assert.equal(second.ok, false);
  assert.equal(second.error.code, 'OPEN_CAP_REACHED');
  assert.match(second.error.message, /write/);

  const readStillWorks = await open('projects_list', {});
  assert.equal(readStillWorks.ok, true, 'reads are not capped');

  const bearerWrite = await call('projects_create', {name: 'من التوكن'});
  assert.equal(bearerWrite.ok, true, 'Bearer calls have their own counters and are not capped');

  await admin('/api/mcp/open/disable', {method: 'POST'});
});

test('rotate gives a new path and retires the old one', async () => {
  const enabled = await admin('/api/mcp/open/enable', {method: 'POST'});
  const oldPath = (await enabled.json()).path;
  const rotated = await admin('/api/mcp/open/rotate', {method: 'POST'});
  const body = await rotated.json();
  assert.equal(body.ok, true);
  assert.notEqual(body.path, oldPath);
  const oldCall = await rpc('tools/list', {}, {auth: '', path: `/mcp/o/${oldPath}`});
  assert.equal(oldCall.status, 401);
  const newCall = await rpc('tools/list', {}, {auth: '', path: `/mcp/o/${body.path}`});
  assert.equal(newCall.status, 200);
  await admin('/api/mcp/open/disable', {method: 'POST'});
});

test('the audit log records the tool, the route and the result, and never the token', async () => {
  await call('projects_list', {});
  const r = await admin('/api/mcp/audit').then((x) => x.json());
  assert.ok(r.calls.length > 0);
  const line = r.calls[0];
  assert.equal(line.tool, 'projects_list');
  assert.equal(line.scope, 'bearer');
  assert.ok(line.ts);
  const raw = JSON.stringify(r.calls);
  assert.ok(!raw.includes(token), 'the audit log must never contain the token');
  assert.ok(!raw.includes('rmcp_'), 'no token prefix anywhere in the audit log');
});

// ---- assets
test('two-step upload checks the hash, the size and the real type, and refuses SVG', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000154a24f6d0000000049454e44ae426082', 'hex');
  const begin = await call('assets_upload_begin', {filename: 'shot.png', mime: 'image/png', bytes: png.length});
  assert.equal(begin.ok, true);
  assert.equal(begin.method, 'PUT');

  const put = await fetch(`${BASE}${begin.url}`, {method: 'PUT', headers: {'content-type': 'application/octet-stream'}, body: png});
  assert.equal(put.status, 200);
  const received = await put.json();
  assert.equal(received.bytes, png.length);
  assert.equal(received.sniffedMime, 'image/png');

  const wrongHash = await call('assets_upload_confirm', {uploadId: begin.uploadId, sha256: '0'.repeat(64)});
  assert.equal(wrongHash.error.code, 'ASSET_HASH_MISMATCH');

  const good = await call('assets_upload_confirm', {uploadId: begin.uploadId, sha256: received.sha256, bytes: png.length, mime: 'image/png'});
  assert.equal(good.ok, true);
  assert.equal(good.asset.mime, 'image/png');
  assert.match(good.asset.sha256, /^[0-9a-f]{64}$/);

  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const svgBegin = await call('assets_upload_begin', {filename: 'x.svg', bytes: svg.length});
  await fetch(`${BASE}${svgBegin.url}`, {method: 'PUT', body: svg});
  const svgConfirm = await call('assets_upload_confirm', {uploadId: svgBegin.uploadId, bytes: svg.length});
  assert.equal(svgConfirm.error.code, 'ASSET_TYPE_NOT_ALLOWED');
});

// ---- runs
test('a run returns an id at once, run_video refuses before the file exists, and the download link is signed', async () => {
  const made = await call('projects_create', {name: 'رندر', scenes: [{type: 'title', text: 'عنوان'}, {type: 'outro', text: 'آخر'}]});
  const id = made.project.id;

  const run = await call('pipeline_run', {projectId: id, ratio: '9x16'});
  assert.equal(run.ok, true);
  assert.ok(run.run.runId, 'pipeline_run must return a run id');
  assert.equal(run.run.state, 'queued');
  assert.ok(run.run.next_poll_ms > 0, 'the client must be told how long to wait before polling');

  const early = await call('run_video', {runId: run.run.runId});
  assert.equal(early.error.code, 'RUN_NOT_DONE');

  const status = await call('run_status', {runId: run.run.runId});
  assert.equal(status.run.runId, run.run.runId);

  const frames = await call('run_frames', {runId: run.run.runId});
  assert.equal(frames.error.code, 'FRAMES_NOT_AVAILABLE');

  const cancel = await call('run_cancel', {runId: run.run.runId});
  assert.equal(cancel.ok, true);
  assert.equal(cancel.run.state, 'cancelled');

  // a signed link for a task that has no file still refuses at the door
  const {signDownload} = await import('../core/mcp.mjs');
  const link = signDownload('t-19700101-000000-0000');
  const bad = await fetch(`${BASE}${link.url.replace(/sig=[0-9a-f]+/, 'sig=' + '0'.repeat(32))}`);
  assert.equal(bad.status, 403);
});

test('the settings endpoint tells the truth about the token and the open path', async () => {
  const r = await admin('/api/mcp').then((x) => x.json());
  assert.equal(r.token.state, 'active');
  assert.equal(r.token.exists, true);
  assert.match(r.token.note, /shown once/);
  assert.ok(!('hash' in r.token), 'the settings response must never carry the hash');
  assert.equal(r.open.enabled, false);
  assert.ok(r.usage, 'usage counters are reported');
  const revoke = await admin('/api/mcp/token/revoke', {method: 'POST'}).then((x) => x.json());
  assert.equal(revoke.revoked, true);
  const afterRevoke = await rpc('tools/list', {}, {auth: token});
  assert.equal(afterRevoke.status, 401);
  assert.equal(afterRevoke.body.error.code, 'MCP_TOKEN_REVOKED');
});

// ---- verdict 2 fixes
test('a read-only Bearer token is refused on write, render and output tools, and still reads', async () => {
  const {createToken} = await import('../core/mcp-auth.mjs');
  const ro = createToken({scopes: ['read']}).token;

  const list = await call('projects_list', {}, {auth: ro});
  assert.equal(list.ok, true, 'a read scope reads');

  for (const [name, args] of [
    ['projects_create', {name: 'x'}],
    ['nodes_delete', {projectId: 'p', nodeId: 's1'}],
    ['pipeline_run', {projectId: 'p'}],
    ['run_video', {runId: 't-1'}],
  ]) {
    const r = await call(name, args, {auth: ro});
    assert.equal(r.error?.code, 'SCOPE_DENIED', `${name} must be refused for a read-only token, got ${JSON.stringify(r).slice(0, 120)}`);
  }
});

test('the open path is not gated on Origin, and its audit lines carry a path id, never the path', async () => {
  const enabled = await admin('/api/mcp/open/enable', {method: 'POST', body: JSON.stringify({write: 5, render: 5, total: 100})});
  const {path} = await enabled.json();
  const r = await fetch(`${BASE}/mcp/o/${path}`, {
    method: 'POST',
    headers: {'content-type': 'application/json', origin: 'https://some-other-origin.example'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'projects_list', arguments: {}}}),
  });
  assert.equal(r.status, 200, 'the open path must not depend on an Origin header');

  const audit = await admin('/api/mcp/audit').then((x) => x.json());
  const openLine = audit.calls.find((c) => c.scope === 'open');
  assert.ok(openLine, 'an open call must be in the audit log');
  assert.match(String(openLine.pathId), /^[0-9a-f]{6}$/, 'the audit line carries six hash characters as the path id');
  const raw = JSON.stringify(audit.calls);
  assert.ok(!raw.includes(path), 'the audit log must never contain the open path');
  await admin('/api/mcp/open/disable', {method: 'POST'});
});

test('a tampered download signature is refused', async () => {
  const {signDownload} = await import('../core/mcp.mjs');
  const link = signDownload('t-20260101-000000-0000');
  const tampered = link.url.replace(/sig=([0-9a-f]{2})/, (m, h) => 'sig=' + (h === 'ff' ? '00' : 'ff'));
  const r = await fetch(`${BASE}${tampered}`);
  assert.equal(r.status, 403);
});
