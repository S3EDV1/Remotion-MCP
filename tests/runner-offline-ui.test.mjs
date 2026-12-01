// With a cloud URL saved and the deployment in runner mode, the editor says when the runner on the
// owner's machine is offline (or never connected), and says nothing when it is online or not used.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const PORT = 4394;
const STUB = 4395;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test('runner-offline state in the editor, from the Worker health flag', {timeout: 180000}, async () => {
  let health = {};
  const stub = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    res.setHeader('content-type', 'application/json');
    if (req.url.startsWith('/api/health')) return res.end(JSON.stringify({ok: true, gate: true, caps: {}, mcp: false, ...health}));
    if (req.url.startsWith('/api/runs')) return res.end(JSON.stringify({ok: true, runs: []}));
    res.end(JSON.stringify({ok: true, projects: [], runs: []}));
  });
  await new Promise((r) => stub.listen(STUB, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'rmcp-ro-'));
  const srv = spawn(process.execPath, ['editor/server.mjs'], {env: {...process.env, PORT: String(PORT), AUTH_MODE: 'open', RMCP_DATA_DIR: dir}, stdio: 'ignore'});
  let browser;
  try {
    for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/state`); break; } catch { await sleep(250); } }
    const {ensureBrowser, openBrowser} = await import('@remotion/renderer');
    await ensureBrowser();
    browser = await openBrowser('chrome', {chromiumOptions: {}});
    const page = await browser.newPage({context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {}});
    await page.setViewport({width: 390, height: 820, deviceScaleFactor: 1});
    await page.goto({url: `http://127.0.0.1:${PORT}/login.html`, timeout: 30000});
    await page.evaluate((u) => localStorage.setItem('montaj.cloud.v1', JSON.stringify({url: u})), `http://127.0.0.1:${STUB}`);

    const read = async (h) => {
      health = h;
      await page.goto({url: 'about:blank', timeout: 30000});
      await page.goto({url: `http://127.0.0.1:${PORT}/#/tasks`, timeout: 30000});
      await page.evaluate(() => { location.hash = '#/tasks'; });
      await sleep(1800);
      return page.evaluate(() => ({text: document.body.innerText, lamp: document.querySelector('header.top .s')?.textContent || ''}));
    };
    const off = await read({mode: 'runner', runner: {online: false, lastSeenAt: new Date(Date.now() - 600000).toISOString(), known: true}});
    assert.ok(off.lamp.includes('الرنر مش متصل'), `lamp says the runner is offline (${off.lamp})`);
    assert.ok(off.text.includes('الرنر على جهازك مش متصل'), 'the tasks page explains runs wait');
    const never = await read({mode: 'runner', runner: {online: false, lastSeenAt: null, known: true}});
    assert.ok(never.text.includes('لسه مفيش رنر اتصل'), 'never connected is its own message');
    const on = await read({mode: 'runner', runner: {online: true, lastSeenAt: new Date().toISOString(), known: true}});
    assert.ok(!on.text.includes('مش متصل (آخر') && !on.text.includes('لسه مفيش رنر'), 'online: no runner warning');
    assert.ok(on.lamp.includes('متصل بالسحابة'), `online: lamp is the normal cloud text (${on.lamp})`);
    const actions = await read({mode: 'actions', runner: null});
    assert.ok(!actions.text.includes('الرنر على جهازك') && !actions.lamp.includes('الرنر'), 'actions mode never mentions a runner');
  } finally {
    try { await browser?.close({silent: true}); } catch {}
    srv.kill();
    stub.close();
  }
});
