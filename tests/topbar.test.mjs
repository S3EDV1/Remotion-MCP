// Real-browser layout check: at 390 and 360 wide, every visible control in the canvas top bar
// must sit fully inside the viewport (an absolutely positioned bar can clip without any scrollbar).
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const PORT = 4391;
test('canvas top bar: every visible button is inside the viewport at 390 and 360', {timeout: 120000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rmcp-top-'));
  const srv = spawn(process.execPath, ['editor/server.mjs'], {env: {...process.env, PORT: String(PORT), AUTH_MODE: 'open', RMCP_DATA_DIR: dir}, stdio: 'ignore'});
  let browser;
  try {
    for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/canvas/`); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
    const {ensureBrowser, openBrowser} = await import('@remotion/renderer');
    await ensureBrowser();
    browser = await openBrowser('chrome', {chromiumOptions: {}});
    const page = await browser.newPage({context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {}});
    for (const w of [390, 360]) {
      await page.setViewport({width: w, height: 800, deviceScaleFactor: 1});
      await page.goto({url: `http://127.0.0.1:${PORT}/canvas/`, timeout: 30000});
      await new Promise((r) => setTimeout(r, 2500));
      const r = await page.evaluate(() => {
        const out = {inner: innerWidth, mob: document.body.classList.contains('mob'), btns: []};
        for (const b of document.querySelectorAll('#top button')) {
          const q = b.getBoundingClientRect();
          if (q.width === 0 || q.height === 0) continue;
          out.btns.push({id: b.id || b.textContent.trim().slice(0, 12), l: Math.round(q.left), r: Math.round(q.right), h: Math.round(q.height), w: Math.round(q.width)});
        }
        const bq = document.querySelector('#backbtn').getBoundingClientRect();
        out.back = {l: Math.round(bq.left), r: Math.round(bq.right), w: Math.round(bq.width), h: Math.round(bq.height)};
        return out;
      });
      assert.ok(r.mob, `${w}: mobile layout active`);
      for (const id of ['go', 'morebtn']) assert.ok(r.btns.some((b) => b.id === id), `${w}: #${id} is visible`);
      for (const b of r.btns) assert.ok(b.w >= 44, `${w}: ${b.id} is ${b.w}px wide, needs 44`);
      assert.ok(r.back && r.back.w >= 44 && r.back.h >= 44 && r.back.l >= 0 && r.back.r <= r.inner, `${w}: the back arrow is 44x44 and inside`);
      for (const b of r.btns) assert.ok(b.h >= 44, `${w}: ${b.id} is ${b.h}px high, needs 44`);
      for (const b of r.btns) assert.ok(b.l >= 0 && b.r <= r.inner, `${w}: ${b.id} at ${b.l}..${b.r} is outside 0..${r.inner}`);
    }
  } finally {
    try { await browser?.close({silent: true}); } catch {}
    srv.kill();
  }
});
