// A6: the projects page does rename, duplicate and delete per row, and an empty
// list offers a new project. Browser test against a real server in open mode.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const PORT = 4398;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tl = (title) => ({
  meta: {title, lang: 'ar', dir: 'rtl', fps: 30},
  theme: {bg1: '#121311', bg2: '#191b1a', accent: '#e05a4b', text: '#d8cbb4', muted: '#6e7370'},
  scenes: [{id: 's1', type: 'title', durationSec: 3, text: title}, {id: 's2', type: 'text', durationSec: 3, text: 'نص'}, {id: 's3', type: 'outro', durationSec: 2, text: 'تم'}],
});

test('projects: rename, duplicate, delete per row, and the empty state', {timeout: 180000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rmcp-prj-'));
  const srv = spawn(process.execPath, ['editor/server.mjs'], {env: {...process.env, PORT: String(PORT), AUTH_MODE: 'open', RMCP_DATA_DIR: dir}, stdio: 'ignore'});
  let browser;
  try {
    for (let i = 0; i < 40; i++) { try { await fetch(`${BASE}/api/state`); break; } catch { await sleep(250); } }

    // HTTP first: the three routes the page uses
    const mk = async (id, name) => (await fetch(`${BASE}/api/projects`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({id, name, timeline: tl(name)})})).status;
    assert.equal(await mk('pa', 'المشروع أ'), 200);
    assert.equal(await mk('pb', 'المشروع ب'), 200);
    const ren = await (await fetch(`${BASE}/api/projects/pa/rename`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({name: 'اسم جديد'})})).json();
    assert.equal(ren.ok, true);
    assert.equal(ren.project.name, 'اسم جديد');
    const blank = await fetch(`${BASE}/api/projects/pa/rename`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({name: '   '})});
    assert.equal(blank.status, 400, 'an empty name is refused');
    const dup = await (await fetch(`${BASE}/api/projects/pa/duplicate`, {method: 'POST'})).json();
    assert.equal(dup.ok, true);
    assert.ok(dup.project.id !== 'pa', 'the copy has its own id');
    assert.ok(dup.projects.some((p) => p.id === dup.project.id), 'the copy is in the list the route returns');
    const del = await (await fetch(`${BASE}/api/projects/pb`, {method: 'DELETE'})).json();
    assert.equal(del.ok, true);
    assert.ok(!del.projects.some((p) => p.id === 'pb'), 'the deleted project is gone from the list');
    assert.equal((await fetch(`${BASE}/api/projects/pb`)).status, 404, 'and a read of it is 404');

    const {ensureBrowser, openBrowser} = await import('@remotion/renderer');
    await ensureBrowser();
    browser = await openBrowser('chrome', {chromiumOptions: {}});
    const page = await browser.newPage({context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {}});
    await page.setViewport({width: 390, height: 820, deviceScaleFactor: 1});
    await page.goto({url: `${BASE}/index.html`, timeout: 30000});
    await sleep(900);
    await page.evaluate(() => { location.hash = '#/projects'; });
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => Boolean(document.querySelector('[data-pmenu]')))) break; await sleep(250); }

    const rows = await page.evaluate(() => [...document.querySelectorAll('.prow')].map((r) => {
      const k = r.querySelector('[data-pmenu]').getBoundingClientRect();
      return {name: r.querySelector('.t').textContent, kebab: [Math.round(k.left), Math.round(k.right), Math.round(k.height)]};
    }));
    assert.ok(rows.length >= 2, `the page lists ${rows.length} projects`);
    for (const r of rows) {
      assert.ok(r.kebab[2] >= 44, `the menu button on "${r.name}" is 44px`);
      assert.ok(r.kebab[0] >= 0 && r.kebab[1] <= 390, `the menu button on "${r.name}" is inside the viewport`);
    }

    // rename through the row menu
    const renamed = await page.evaluate(async () => {
      document.querySelector('[data-pmenu]').click();
      await new Promise((r) => setTimeout(r, 100));
      const items = [...document.querySelectorAll('.pmenu .mi')].map((b) => ({act: b.dataset.pact, h: Math.round(b.getBoundingClientRect().height)}));
      document.querySelector('.pmenu [data-pact="rename"]').click();
      await new Promise((r) => setTimeout(r, 150));
      const input = document.querySelector('.cdlg input');
      const focused = document.activeElement === input;
      const ir = input.getBoundingClientRect();
      const field = {h: Math.round(ir.height), l: Math.round(ir.left), r: Math.round(ir.right), selected: input.selectionStart === 0 && input.selectionEnd === input.value.length};
      input.value = 'اسم من القائمة';
      document.querySelector('.cdlg [data-cd="ok"]').click();
      await new Promise((r) => setTimeout(r, 700));
      return {items, focused, field, names: [...document.querySelectorAll('.prow .t')].map((e) => e.textContent)};
    });
    assert.deepEqual(renamed.items.map((i) => i.act), ['rename', 'dup', 'del'], 'the row menu holds rename, duplicate and delete');
    for (const i of renamed.items) assert.ok(i.h >= 44, `menu item ${i.act} is ${i.h}px high`);
    assert.ok(renamed.focused, 'the rename field takes focus');
    assert.ok(renamed.field.h >= 44, `the rename field is ${renamed.field.h}px high`);
    assert.ok(renamed.field.l >= 0 && renamed.field.r <= 390, 'the rename field is inside the viewport');
    assert.ok(renamed.field.selected, 'the current name is preselected so typing replaces it');
    assert.ok(renamed.names.includes('اسم من القائمة'), 'the row shows the new name');

    // duplicate
    const before = await page.evaluate(() => document.querySelectorAll('.prow').length);
    await page.evaluate(async () => {
      document.querySelector('[data-pmenu]').click();
      await new Promise((r) => setTimeout(r, 100));
      document.querySelector('.pmenu [data-pact="dup"]').click();
      await new Promise((r) => setTimeout(r, 800));
    });
    assert.equal(await page.evaluate(() => document.querySelectorAll('.prow').length), before + 1, 'duplicate adds a row');

    // delete asks first, then removes the row
    const deleted = await page.evaluate(async () => {
      const row = document.querySelector('.prow');
      const name = row.querySelector('.t').textContent;
      row.querySelector('[data-pmenu]').click();
      await new Promise((r) => setTimeout(r, 100));
      document.querySelector('.pmenu [data-pact="del"]').click();
      await new Promise((r) => setTimeout(r, 150));
      const dialog = Boolean(document.querySelector('.cdlg'));
      const stillThere = [...document.querySelectorAll('.prow .t')].some((e) => e.textContent === name);
      document.querySelector('.cdlg [data-cd="cancel"]').click();
      await new Promise((r) => setTimeout(r, 200));
      const afterCancel = [...document.querySelectorAll('.prow .t')].some((e) => e.textContent === name);
      document.querySelector('.prow [data-pmenu]').click();
      await new Promise((r) => setTimeout(r, 100));
      document.querySelector('.pmenu [data-pact="del"]').click();
      await new Promise((r) => setTimeout(r, 150));
      document.querySelector('.cdlg [data-cd="ok"]').click();
      await new Promise((r) => setTimeout(r, 800));
      return {dialog, stillThere, afterCancel, rows: document.querySelectorAll('.prow').length, name, names: [...document.querySelectorAll('.prow .t')].map((e) => e.textContent)};
    });
    assert.ok(deleted.dialog, 'delete asks first');
    assert.ok(deleted.stillThere && deleted.afterCancel, 'cancel keeps the project');
    assert.equal(deleted.rows, before, 'confirm removes one row');
    assert.ok(!deleted.names.includes(deleted.name), 'and the deleted name is gone');

    // empty state: delete everything, then the page offers a new project
    const ids = await page.evaluate(async () => (await (await fetch('/api/projects')).json()).projects.map((p) => p.id));
    assert.ok(ids.length > 0, 'there are projects to clear');
    for (const id of ids) await fetch(`${BASE}/api/projects/${id}`, {method: 'DELETE'});
    const left = await (await fetch(`${BASE}/api/projects`)).json();
    assert.equal(left.projects.length, 0, 'the server list is empty before the page is checked');
    await page.goto({url: `${BASE}/#/projects`, timeout: 30000});
    await page.evaluate(() => { location.hash = '#/projects'; });
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => Boolean(document.querySelector('.plate.empty')))) break; await sleep(250); }
    const empty = await page.evaluate(() => {
      const b = document.querySelector('.plate.empty [data-act="new-open"]');
      if (!b) return null;
      const r = b.getBoundingClientRect();
      return {h: Math.round(r.height), l: Math.round(r.left), rr: Math.round(r.right), text: b.textContent.trim()};
    });
    assert.ok(empty, 'the empty state shows');
    assert.ok(empty.h >= 44, 'the new-project button is 44px');
    assert.ok(empty.l >= 0 && empty.rr <= 390, 'the new-project button is inside the viewport');
    await page.evaluate(() => document.querySelector('.plate.empty [data-act="new-open"]').click());
    await sleep(600);
    assert.equal(await page.evaluate(() => location.hash), '#/editor', 'the button opens the editor');
  } finally {
    try { await browser?.close({silent: true}); } catch {}
    srv.kill();
  }
});

// A6 gate fixes: name limit, viewer link revoked on delete, delete refused while a render is active.
test('projects: 120-char name limit, viewer link revoked on delete, active render blocks delete', {timeout: 60000}, async () => {
  const PORT2 = 4399;
  const B2 = `http://127.0.0.1:${PORT2}`;
  const dir = mkdtempSync(join(tmpdir(), 'rmcp-prj2-'));
  const srv = spawn(process.execPath, ['editor/server.mjs'], {env: {...process.env, PORT: String(PORT2), AUTH_MODE: 'open', RMCP_DATA_DIR: dir}, stdio: 'ignore'});
  const post = (p, b) => fetch(B2 + p, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(b || {})});
  try {
    for (let i = 0; i < 40; i++) { try { await fetch(`${B2}/api/state`); break; } catch { await sleep(250); } }
    const ok120 = 'ا'.repeat(120);
    const bad121 = 'ا'.repeat(121);
    assert.equal((await post('/api/projects', {id: 'pn', name: ok120, timeline: tl('x')})).status, 200, '120 chars accepted on create');
    const r121 = await post('/api/projects', {id: 'pm', name: bad121, timeline: tl('x')});
    assert.equal(r121.status, 400);
    assert.equal((await r121.json()).error.code, 'NAME_TOO_LONG');
    assert.equal((await post('/api/projects/pn/rename', {name: ok120})).status, 200, '120 chars accepted on rename');
    const rr = await post('/api/projects/pn/rename', {name: bad121});
    assert.equal(rr.status, 400);
    assert.equal((await rr.json()).error.code, 'NAME_TOO_LONG');
    // duplicating a 120-char name stays inside the limit
    const dup = await (await post('/api/projects/pn/duplicate')).json();
    assert.ok(dup.ok && dup.project.name.length <= 120, `copy name is ${dup.project.name.length} chars`);

    // viewer link is revoked when its project is deleted
    assert.equal((await post('/api/projects', {id: 'pv', name: 'مع رابط', timeline: tl('x')})).status, 200);
    assert.equal((await post('/api/viewer/link', {projectId: 'pv'})).status, 200);
    const info = await (await fetch(`${B2}/api/projects/pv/delete-info`)).json();
    assert.equal(info.viewerLink, true, 'delete-info says a viewer link exists');
    const del = await (await fetch(`${B2}/api/projects/pv`, {method: 'DELETE'})).json();
    assert.equal(del.ok, true);
    assert.equal(del.revokedViewer, true);
    assert.equal((await (await fetch(`${B2}/api/viewer`)).json()).viewer.state, 'revoked', 'the link is revoked');

    // a queued render blocks the delete: refused with 409, project stays; after it ends, delete works
    assert.equal((await post('/api/projects', {id: 'pr', name: 'عليه رندر', timeline: tl('x')})).status, 200);
    process.env.RMCP_DATA_DIR = dir; // the store reads its folder when first imported
    const {createTask, updateTask} = await import('../core/store.mjs');
    const task = createTask({projectId: 'pr', projectName: 'عليه رندر', timeline: tl('x'), ratio: '16:9'});
    assert.equal(task.state, 'queued');
    assert.equal((await (await fetch(`${B2}/api/projects/pr/delete-info`)).json()).activeRenders, 1);
    const blocked = await fetch(`${B2}/api/projects/pr`, {method: 'DELETE'});
    assert.equal(blocked.status, 409, 'delete is refused while a render is queued');
    assert.equal((await blocked.json()).error.code, 'PROJECT_HAS_ACTIVE_RENDER');
    assert.equal((await fetch(`${B2}/api/projects/pr`)).status, 200, 'the project is still there');
    updateTask(task.id, {state: 'running'});
    assert.equal((await fetch(`${B2}/api/projects/pr`, {method: 'DELETE'})).status, 409, 'and while it runs');
    updateTask(task.id, {state: 'done'});
    assert.equal((await fetch(`${B2}/api/projects/pr`, {method: 'DELETE'})).status, 200, 'once the render has ended, delete works');
  } finally {
    srv.kill();
  }
});
