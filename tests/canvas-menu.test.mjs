// B: the canvas top bar keeps a back arrow and one "..." menu (MCP copy, phone preview, language,
// sign out). Real browser, 390 and 360 wide: every control inside the viewport and 44px, the menu
// closes on Esc and on a pick, each sheet has a 44px close X that works.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const PORT = 4392;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
test('canvas: back arrow, "..." menu and sheet close buttons', {timeout: 180000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rmcp-menu-'));
  const srv = spawn(process.execPath, ['editor/server.mjs'], {env: {...process.env, PORT: String(PORT), AUTH_MODE: 'open', RMCP_DATA_DIR: dir}, stdio: 'ignore'});
  let browser;
  try {
    for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/canvas/`); break; } catch { await sleep(250); } }
    const {ensureBrowser, openBrowser} = await import('@remotion/renderer');
    await ensureBrowser();
    browser = await openBrowser('chrome', {chromiumOptions: {}});
    const page = await browser.newPage({context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {}});
    const box = `(el) => { const q = el.getBoundingClientRect(); return {l: Math.round(q.left), r: Math.round(q.right), t: Math.round(q.top), b: Math.round(q.bottom), w: Math.round(q.width), h: Math.round(q.height)}; }`;
    for (const w of [390, 360]) {
      await page.setViewport({width: w, height: 800, deviceScaleFactor: 1});
      await page.goto({url: `http://127.0.0.1:${PORT}/canvas/`, timeout: 30000});
      await sleep(2500);
      const r = await page.evaluate(async (boxSrc) => {
        const bx = eval(boxSrc);
        const out = {inner: innerWidth};
        out.back = bx(document.querySelector('#backbtn'));
        out.backHref = document.querySelector('#backbtn').getAttribute('href');
        out.menuHiddenAtStart = document.querySelector('#cmenu').hidden;
        document.querySelector('#morebtn').click();
        await new Promise((q) => setTimeout(q, 150));
        out.open = !document.querySelector('#cmenu').hidden;
        out.expanded = document.querySelector('#morebtn').getAttribute('aria-expanded');
        out.items = [...document.querySelectorAll('#cmenu .mi')].filter((e) => e.offsetParent !== null).map((e) => ({id: e.id, ...bx(e)}));
        out.hiddenIds = [...document.querySelectorAll('#cmenu .mi')].filter((e) => e.offsetParent === null).map((e) => e.id);
        document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}));
        await new Promise((q) => setTimeout(q, 100));
        out.closedByEsc = document.querySelector('#cmenu').hidden;
        // pick MCP: menu closes and the sheet opens, its X is 44px and closes it
        document.querySelector('#morebtn').click();
        await new Promise((q) => setTimeout(q, 100));
        document.querySelector('#mcpbtn').click();
        await new Promise((q) => setTimeout(q, 500));
        out.menuAfterPick = !document.querySelector('#cmenu').hidden;
        out.sheetOpen = document.querySelector('#mcpsheet').classList.contains('open');
        out.mcpX = bx(document.querySelector('#mcpX'));
        document.querySelector('#mcpX').click();
        await new Promise((q) => setTimeout(q, 200));
        out.sheetClosed = !document.querySelector('#mcpsheet').classList.contains('open');
        return out;
      }, box);
      assert.ok(r.back.h >= 44 && r.back.w >= 44, `${w}: back arrow is ${r.back.w}x${r.back.h}`);
      assert.ok(r.back.l >= 0 && r.back.r <= r.inner, `${w}: back arrow inside the viewport`);
      assert.equal(r.backHref, '/#/home', `${w}: back goes to the app home`);
      assert.ok(r.menuHiddenAtStart, `${w}: the menu starts closed`);
      assert.ok(r.open && r.expanded === 'true', `${w}: "..." opens the menu`);
      const ids = r.items.map((i) => i.id);
      assert.ok(ids.includes('mcpbtn') && ids.includes('langbtn') && ids.includes('savemenu'), `${w}: menu has MCP copy and language (${ids})`);
      assert.ok(r.hiddenIds.includes('phone'), `${w}: phone preview is not offered on a phone`);
      for (const i of r.items) {
        assert.ok(i.h >= 44, `${w}: ${i.id} is ${i.h}px high`);
        assert.ok(i.l >= 0 && i.r <= r.inner && i.t >= 0, `${w}: ${i.id} inside the viewport`);
      }
      assert.ok(r.closedByEsc, `${w}: Esc closes the menu`);
      assert.ok(!r.menuAfterPick && r.sheetOpen, `${w}: picking MCP closes the menu and opens the sheet`);
      assert.ok(r.mcpX.h >= 44 && r.mcpX.w >= 44, `${w}: the MCP sheet X is ${r.mcpX.w}x${r.mcpX.h}`);
      assert.ok(r.mcpX.l >= 0 && r.mcpX.r <= r.inner, `${w}: the MCP sheet X is inside the viewport`);
      assert.ok(r.sheetClosed, `${w}: the X closes the sheet`);
    }
    // desktop: phone preview is offered, mode tabs are 44px
    await page.setViewport({width: 1280, height: 800, deviceScaleFactor: 1});
    await page.goto({url: `http://127.0.0.1:${PORT}/canvas/`, timeout: 30000});
    await sleep(2500);
    const d = await page.evaluate(async () => {
      document.querySelector('#morebtn').click();
      await new Promise((q) => setTimeout(q, 150));
      return {phone: document.querySelector('#phone').offsetParent !== null, tabs: [...document.querySelectorAll('#stseg button')].map((b) => Math.round(b.getBoundingClientRect().height))};
    });
    assert.ok(d.phone, 'desktop: phone preview is in the menu');
    for (const h of d.tabs) assert.ok(h >= 44, `desktop: a mode tab is ${h}px`);
  } finally {
    try { await browser?.close({silent: true}); } catch {}
    srv.kill();
  }
});
