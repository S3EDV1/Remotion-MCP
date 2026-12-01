// The cloud password must never reach localStorage: the URL is saved, the password stays in memory,
// and one left by an older version is scrubbed on load.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const PORT = 4393;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test('cloud password is not stored in localStorage', {timeout: 120000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rmcp-pw-'));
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
    await page.evaluate(() => localStorage.setItem('montaj.cloud.v1', JSON.stringify({url: 'http://127.0.0.1:1', password: 'SECRET-LEFTOVER'})));
    await page.goto({url: `http://127.0.0.1:${PORT}/#/settings`, timeout: 30000});
    await sleep(1500);
    const afterLoad = await page.evaluate(() => localStorage.getItem('montaj.cloud.v1'));
    assert.ok(!afterLoad.includes('SECRET-LEFTOVER'), 'an old stored password is scrubbed on load');
    assert.ok(afterLoad.includes('127.0.0.1:1'), 'the URL is kept');
    // saving a connection from the settings form stores the URL only
    await page.evaluate(async () => {
      document.querySelector('[data-cloud="url"]').value = 'http://127.0.0.1:1';
      document.querySelector('[data-cloud="url"]').dispatchEvent(new Event('input', {bubbles: true}));
      document.querySelector('[data-cloud="password"]').value = 'TYPED-SECRET';
      document.querySelector('[data-cloud="password"]').dispatchEvent(new Event('input', {bubbles: true}));
      document.querySelector('[data-act="cloud-save"]').click();
      await new Promise((r) => setTimeout(r, 1500));
    });
    const stored = await page.evaluate(() => JSON.stringify({ls: {...localStorage}, ss: {...sessionStorage}, cookie: document.cookie}));
    assert.ok(!stored.includes('TYPED-SECRET'), 'the typed password is in no browser storage');
    assert.ok(stored.includes('127.0.0.1:1'), 'the URL was saved');
  } finally {
    try { await browser?.close({silent: true}); } catch {}
    srv.kill();
  }
});
