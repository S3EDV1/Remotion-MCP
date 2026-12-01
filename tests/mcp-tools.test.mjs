import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {toolCatalog, toolRegistry} from '../core/mcp.mjs';

const KINDS = new Set(['read', 'write', 'render', 'output']);
const TOUCH = new Set(['projects', 'nodes', 'wires', 'params', 'settings', 'assets', 'runs', 'video']);

test('every registry tool has title, description, kind, touches and an effect line', () => {
  const reg = toolRegistry();
  assert.ok(reg.length > 0);
  for (const t of reg) {
    assert.ok(t.title && t.description, `${t.name}: title and description`);
    assert.ok(KINDS.has(t.kind), `${t.name}: kind`);
    assert.ok(t.touches.length && t.touches.every((x) => TOUCH.has(x)), `${t.name}: touches`);
    assert.ok(t.effect.length > 5, `${t.name}: effect`);
    assert.ok(['read', 'write', 'run', 'output'].includes(t.scope), `${t.name}: scope`);
  }
  assert.deepEqual(reg.map((t) => t.name), toolCatalog().map((t) => t.name));
});

test('GET /api/mcp/tools returns exactly the registry names and needs a session', async () => {
  const PORT = 4392;
  const srv = spawn(process.execPath, ['editor/server.mjs'], {env: {...process.env, PORT: String(PORT), APP_PASSWORD: 'tools-test-pw', RMCP_DATA_DIR: mkdtempSync(join(tmpdir(), 'rmcp-tools-'))}, stdio: 'ignore'});
  try {
    for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/state`); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
    const no = await fetch(`http://127.0.0.1:${PORT}/api/mcp/tools`);
    assert.equal(no.status, 401);
    const lr = await fetch(`http://127.0.0.1:${PORT}/api/login`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({password: 'tools-test-pw'})});
    const cookie = (lr.headers.get('set-cookie') || '').split(';')[0];
    const r = await fetch(`http://127.0.0.1:${PORT}/api/mcp/tools`, {headers: {cookie}});
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual(j.tools.map((t) => t.name), toolCatalog().map((t) => t.name));
    assert.equal(j.counters.total, j.tools.length);
    assert.ok(j.caps && typeof j.caps === 'object');
  } finally { srv.kill(); }
});
