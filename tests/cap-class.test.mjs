// The tool list tells a person which daily cap a tool counts against. This test
// holds that claim to the code that actually enforces it: for every class, the
// counter that moves is the one the registry named, and a zero cap stops exactly
// that class and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

process.env.RMCP_DATA_DIR = mkdtempSync(join(tmpdir(), 'rmcp-caps-'));
const {toolRegistry, callTool} = await import('../core/mcp.mjs');
const {usage} = await import('../core/mcp-auth.mjs');

const ofClass = (c) => toolRegistry().filter((t) => t.cap === c);
const counters = () => {
  const u = usage() || {};
  return {write: u.write || 0, render: u.render || 0, total: u.total || 0};
};
const code = (out) => out?.body?.error?.code || null;

test('every tool names a cap class the server knows', () => {
  for (const t of toolRegistry()) assert.ok(['render', 'write', 'total'].includes(t.cap), `${t.name} has cap ${t.cap}`);
  assert.ok(ofClass('render').length >= 1 && ofClass('write').length >= 3 && ofClass('total').length >= 3, 'all three classes are populated');
});

test('the counter that moves is the class the registry named', async () => {
  const caps = {write: 500, render: 500, total: 5000};
  const moved = {render: 'render', write: 'write', total: 'total'};
  for (const cls of ['render', 'write', 'total']) {
    for (const tool of ofClass(cls).slice(0, 3)) {
      const before = counters();
      // arguments are deliberately useless: consume() runs before the handler, so the
      // counter moves either way, and nothing is created by accident
      await callTool(tool.name, {}, {scope: 'open', caps});
      const after = counters();
      // every open-mode call moves the overall counter; a classed call moves its own too
      assert.equal(after.total, before.total + 1, `${tool.name} (${cls}) must move the overall counter`);
      if (moved[cls] !== 'total') assert.equal(after[moved[cls]], before[moved[cls]] + 1, `${tool.name} (${cls}) must move the ${moved[cls]} counter`);
      for (const other of ['render', 'write']) {
        if (other !== moved[cls]) assert.equal(after[other], before[other], `${tool.name} (${cls}) must not move the ${other} counter`);
      }
    }
  }
});

test('a zero cap stops exactly its own class', async () => {
  const caps = {write: 0, render: 0, total: 5000};
  const w = await callTool(ofClass('write')[0].name, {}, {scope: 'open', caps});
  assert.equal(code(w), 'OPEN_CAP_REACHED', 'a write tool is refused by the write cap');
  const r = await callTool(ofClass('render')[0].name, {}, {scope: 'open', caps});
  assert.equal(code(r), 'OPEN_CAP_REACHED', 'a render tool is refused by the render cap');
  const before = counters();
  const t = await callTool('projects_list', {}, {scope: 'open', caps});
  assert.equal(code(t), null, 'a read tool is not refused while the overall cap has room');
  assert.equal(counters().total, before.total + 1, 'and it moves only the overall counter');
});
