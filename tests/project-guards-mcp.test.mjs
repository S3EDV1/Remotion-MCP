// The MCP tools obey the same project guards as the projects page: name limit, delete refused
// while a render is active, viewer link revoked on delete.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

process.env.RMCP_DATA_DIR = mkdtempSync(join(tmpdir(), 'rmcp-guard-'));
const {callTool} = await import('../core/mcp.mjs');
const {createTask, updateTask, saveProject} = await import('../core/store.mjs');
const {createViewerLink, viewerStatus} = await import('../core/viewer.mjs');
const ctx = {scope: 'open', caps: {render: 1e6, write: 1e6, total: 1e6}};
const tl = {
  meta: {title: 't', lang: 'ar', dir: 'rtl', fps: 30},
  theme: {bg1: '#121311', bg2: '#191b1a', accent: '#e05a4b', text: '#d8cbb4', muted: '#6e7370'},
  scenes: [{id: 's1', type: 'title', durationSec: 3, text: 'x'}],
};

test('MCP: 121-char names refused, 120 accepted', async () => {
  const ok = await callTool('projects_import', {project: tl, name: 'a'.repeat(120)}, ctx);
  assert.ok(!ok.isError, JSON.stringify(ok.body));
  const bad = await callTool('projects_import', {project: tl, name: 'a'.repeat(121)}, ctx);
  assert.ok(bad.isError);
  assert.equal(bad.body.error.code, 'NAME_TOO_LONG');
});

test('MCP: delete revokes the viewer link and is refused during a render', async () => {
  const p = saveProject({id: 'pg', name: 'g', timeline: tl});
  createViewerLink({projectId: p.id});
  const task = createTask({projectId: p.id, projectName: 'g', timeline: tl, ratio: '16:9'});
  const busy = await callTool('projects_delete', {projectId: p.id}, ctx);
  assert.ok(busy.isError);
  assert.equal(busy.body.error.code, 'PROJECT_HAS_ACTIVE_RENDER');
  updateTask(task.id, {state: 'done'});
  const done = await callTool('projects_delete', {projectId: p.id}, ctx);
  assert.ok(!done.isError, JSON.stringify(done.body));
  assert.equal(viewerStatus().state, 'revoked');
});
