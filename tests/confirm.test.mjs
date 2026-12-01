// A5: one confirm dialog for destructive actions, checked in a real browser.
// What it proves: the dialog is a real modal (role, focus on Cancel, Esc cancels,
// Tab stays inside, the scrim cancels), nothing destructive happens before the
// second button, and it is a bottom sheet on a phone and a centred card above.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const PORT = 4396;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('confirm dialogs: modal, focus on Cancel, Esc cancels, confirm acts', {timeout: 180000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rmcp-confirm-'));
  const srv = spawn(process.execPath, ['editor/server.mjs'], {env: {...process.env, PORT: String(PORT), AUTH_MODE: 'open', RMCP_DATA_DIR: dir}, stdio: 'ignore'});
  let browser;
  try {
    for (let i = 0; i < 40; i++) { try { await fetch(`${BASE}/api/state`); break; } catch { await sleep(250); } }
    const {ensureBrowser, openBrowser} = await import('@remotion/renderer');
    await ensureBrowser();
    browser = await openBrowser('chrome', {chromiumOptions: {}});
    const page = await browser.newPage({context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {}});

    // ---- the app shell at 390
    await page.setViewport({width: 390, height: 820, deviceScaleFactor: 1});
    await page.goto({url: `${BASE}/#/editor`, timeout: 30000});
    await page.evaluate(() => { location.hash = '#/editor'; });
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => Boolean(document.querySelector('[data-act="del-scene"]')))) break; await sleep(250); }
    const scenes0 = await page.evaluate(() => document.querySelectorAll('.frame-cell').length);
    assert.ok(scenes0 > 1, `the editor starts with ${scenes0} scenes`);

    const opened = await page.evaluate(() => {
      document.querySelector('[data-act="del-scene"]').click();
      const d = document.querySelector('.cdlg');
      const r = d.getBoundingClientRect();
      return {
        has: Boolean(d), role: d.getAttribute('role'), modal: d.getAttribute('aria-modal'),
        focus: document.activeElement?.dataset?.cd || document.activeElement?.id || '',
        top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height),
        inner: innerHeight, scrim: Boolean(document.querySelector('.scrim')),
        okH: Math.round(d.querySelector('[data-cd="ok"]').getBoundingClientRect().height),
        cancelH: Math.round(d.querySelector('[data-cd="cancel"]').getBoundingClientRect().height),
      };
    });
    assert.ok(opened.has, 'the dialog opened');
    assert.equal(opened.role, 'dialog');
    assert.equal(opened.modal, 'true', 'the dialog says it is modal');
    assert.equal(opened.focus, 'cancel', 'focus starts on Cancel');
    assert.ok(opened.scrim, 'there is a scrim behind it');
    assert.ok(opened.top > opened.inner / 2, `at 390 the dialog is a bottom sheet (top ${opened.top} of ${opened.inner})`);
    assert.ok(opened.okH >= 44 && opened.cancelH >= 44, 'both buttons are 44px');

    // Tab stays inside
    const trapped = await page.evaluate(() => {
      const d = document.querySelector('.cdlg');
      d.querySelector('[data-cd="cancel"]').focus();
      return document.activeElement.dataset.cd;
    });
    assert.equal(trapped, 'cancel');
    await page.evaluate(() => document.querySelector('.cdlg [data-cd="ok"]').focus());
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Tab', bubbles: true})));
    assert.equal(await page.evaluate(() => document.activeElement.dataset.cd), 'cancel', 'Tab from the last button wraps to the first');

    // Esc cancels and nothing is deleted
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true})));
    await sleep(150);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('.cdlg'))), false, 'Esc closes the dialog');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.frame-cell').length), scenes0, 'Esc deleted nothing');

    // the scrim cancels too
    await page.evaluate(() => document.querySelector('[data-act="del-scene"]').click());
    await sleep(150);
    await page.evaluate(() => document.querySelector('.scrim').click());
    await sleep(150);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('.cdlg'))), false, 'the scrim closes the dialog');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.frame-cell').length), scenes0, 'the scrim deleted nothing');

    // confirm deletes
    await page.evaluate(() => document.querySelector('[data-act="del-scene"]').click());
    await sleep(150);
    await page.evaluate(() => document.querySelector('.cdlg [data-cd="ok"]').click());
    await sleep(300);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.frame-cell').length), scenes0 - 1, 'confirm deletes one scene');

    // ---- the same dialog is a centred card on a wide screen
    await page.setViewport({width: 1280, height: 900, deviceScaleFactor: 1});
    await page.evaluate(() => { location.hash = '#/editor'; document.querySelector('[data-act="del-scene"]').click(); });
    await sleep(300);
    const wide = await page.evaluate(() => {
      const d = document.querySelector('.cdlg');
      if (!d) return null;
      const r = d.getBoundingClientRect();
      return {top: Math.round(r.top), bottom: Math.round(r.bottom), w: Math.round(r.width), inner: innerHeight};
    });
    assert.ok(wide, 'the dialog opened at 1280');
    assert.ok(wide.top > 0 && wide.bottom < wide.inner, 'the card is fully inside the viewport');
    assert.ok(wide.top < wide.inner / 2 && wide.bottom > wide.inner / 2, 'the card is centred vertically');
    assert.ok(wide.w <= 440, `the card is a card, not a full-width bar (${wide.w}px)`);
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true})));

    // ---- the canvas page: revoking a token asks first
    await page.setViewport({width: 390, height: 820, deviceScaleFactor: 1});
    await page.goto({url: `${BASE}/canvas/`, timeout: 30000});
    await sleep(2000);
    await page.evaluate(() => document.querySelector('#morebtn').click());
    await sleep(200);
    await page.evaluate(() => document.querySelector('#mcpbtn').click());
    await sleep(800);
    await page.evaluate(() => document.querySelector('#mcpGen').click());
    for (let i = 0; i < 40; i++) {
      const st = await page.evaluate(async () => (await (await fetch('/api/mcp')).json()).token.state);
      if (st === 'active') break;
      await sleep(250);
    }
    assert.equal(await page.evaluate(async () => (await (await fetch('/api/mcp')).json()).token.state), 'active', 'a token exists before the revoke');

    await page.evaluate(() => document.querySelector('#mcpRevoke').click());
    await sleep(300);
    const cdlg = await page.evaluate(() => {
      const d = document.querySelector('#cdlg');
      const r = d.querySelector('.cdbox').getBoundingClientRect();
      return {open: d.classList.contains('open'), top: Math.round(r.top), inner: innerHeight, focus: document.activeElement.id};
    });
    assert.ok(cdlg.open, 'the canvas dialog opened');
    assert.equal(cdlg.focus, 'cdCancel', 'canvas: focus starts on Cancel');
    assert.ok(cdlg.top > cdlg.inner / 2, 'canvas: bottom sheet on a phone');
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true})));
    await sleep(400);
    assert.equal(await page.evaluate(async () => (await (await fetch('/api/mcp')).json()).token.state), 'active', 'Esc did not revoke the token');

    await page.evaluate(() => document.querySelector('#mcpRevoke').click());
    await sleep(250);
    await page.evaluate(() => document.querySelector('#cdOk').click());
    for (let i = 0; i < 40; i++) {
      const st = await page.evaluate(async () => (await (await fetch('/api/mcp')).json()).token.state);
      if (st === 'revoked') break;
      await sleep(250);
    }
    assert.equal(await page.evaluate(async () => (await (await fetch('/api/mcp')).json()).token.state), 'revoked', 'confirm revoked the token');
  } finally {
    try { await browser?.close({silent: true}); } catch {}
    srv.kill();
  }
});
