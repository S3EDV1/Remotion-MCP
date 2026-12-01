// The Settings "agent tools (MCP)" list, checked in a real browser at 390 and 360.
// Two things are proven here: the page renders exactly the tools the server returns (no
// hand-written list), and nothing clips or shrinks below the 44px target on a phone width.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {toolRegistry} from '../core/mcp.mjs';

const PORT = 4393;
const names = toolRegistry().map((t) => t.name).sort();

test('settings tool list: server-driven, no clipping at 390 and 360, every control 44px', {timeout: 180000}, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rmcp-tools-'));
  const srv = spawn(process.execPath, ['editor/server.mjs'], {env: {...process.env, PORT: String(PORT), AUTH_MODE: 'open', RMCP_DATA_DIR: dir}, stdio: 'ignore'});
  let browser;
  try {
    for (let i = 0; i < 40; i++) { try { await fetch(`http://127.0.0.1:${PORT}/api/mcp/tools`); break; } catch { await new Promise((r) => setTimeout(r, 250)); } }
    const api = await (await fetch(`http://127.0.0.1:${PORT}/api/mcp/tools`)).json();
    assert.ok(api.ok, 'the endpoint answers');
    assert.equal(api.tools.length, names.length, 'the endpoint returns the whole registry');

    const {ensureBrowser, openBrowser} = await import('@remotion/renderer');
    await ensureBrowser();
    browser = await openBrowser('chrome', {chromiumOptions: {}});
    const page = await browser.newPage({context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {}});
    for (const w of [390, 360]) {
      await page.setViewport({width: w, height: 820, deviceScaleFactor: 1});
      await page.goto({url: `http://127.0.0.1:${PORT}/#/settings`, timeout: 30000});
      await page.evaluate(() => { location.hash = '#/settings'; });
      for (let i = 0; i < 40; i++) {
        const ready = await page.evaluate(() => Boolean(document.querySelector('#toolList .tcard')));
        if (ready) break;
        await new Promise((r) => setTimeout(r, 250));
      }
      // wait for any entry animation to settle, or a scaled plate measures 43.5px instead of 44
      await page.evaluate(async () => { await new Promise((q) => { const t = setInterval(() => { if (document.getAnimations().every((a) => a.playState !== 'running')) { clearInterval(t); q(); } }, 50); setTimeout(() => { clearInterval(t); q(); }, 3000); }); });
      const r = await page.evaluate(() => {
        const box = (el) => { const q = el.getBoundingClientRect(); return {l: q.left, r: q.right, h: q.height, w: q.width}; };
        const cards = [...document.querySelectorAll('#toolList .tcard')];
        return {
          inner: innerWidth,
          docW: document.documentElement.scrollWidth,
          names: cards.map((c) => c.querySelector('[data-tool]').dataset.tool).sort(),
          cards: cards.map((c) => ({name: c.querySelector('[data-tool]').dataset.tool, ...box(c)})),
          hits: [...document.querySelectorAll('#toolList .thit')].map(box),
          chips: [...document.querySelectorAll('[data-tfilter]')].map(box),
          search: box(document.querySelector('[data-input="toolsq"]')),
          foot: (document.querySelector('#toolFoot') || {}).textContent || '',
          title: (document.querySelector('.toolsplate h3') || {}).textContent || '',
        };
      });
      assert.equal(r.inner, w, `${w}: viewport applied`);
      assert.deepEqual(r.names, names, `${w}: the page renders exactly the server's tools`);
      assert.ok(r.docW <= r.inner + 1, `${w}: page does not scroll sideways (${r.docW} > ${r.inner})`);
      assert.ok(r.foot.includes(String(api.counters.total)), `${w}: footer counters come from the same response`);
      assert.ok(r.title.includes(String(api.counters.total)), `${w}: the heading shows the tool count`);
      for (const c of r.cards) assert.ok(c.l >= 0 && c.r <= r.inner, `${w}: card ${c.name} at ${Math.round(c.l)}..${Math.round(c.r)} is outside 0..${r.inner}`);
      for (const b of r.hits) assert.ok(b.h >= 44, `${w}: a tool row is ${Math.round(b.h)}px high, needs 44`);
      for (const b of r.chips) assert.ok(b.h >= 44, `${w}: a filter chip is ${Math.round(b.h)}px high, needs 44`);
      assert.ok(r.search.h >= 44, `${w}: the search field is ${Math.round(r.search.h)}px high, needs 44`);
    }

    // expand one card: the effect, the inputs and the cap line come from the server record
    await page.setViewport({width: 390, height: 820, deviceScaleFactor: 1});
    await page.goto({url: `http://127.0.0.1:${PORT}/#/settings`, timeout: 30000});
    await page.evaluate(() => { location.hash = '#/settings'; });
    for (let i = 0; i < 40; i++) {
      if (await page.evaluate(() => Boolean(document.querySelector('#toolList .tcard')))) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const first = await page.evaluate(() => document.querySelector('#toolList [data-tool]').dataset.tool);
    await page.evaluate((n) => document.querySelector(`#toolList [data-tool="${n}"]`).click(), first);
    const opened = await page.evaluate((n) => {
      const card = document.querySelector(`#toolList [data-tool="${n}"]`).closest('.tcard');
      const open = card.querySelector('.topen');
      return {has: Boolean(open), text: open ? open.textContent : '', expanded: card.querySelector('[data-tool]').getAttribute('aria-expanded')};
    }, first);
    assert.ok(opened.has, 'tapping a tool opens its detail');
    assert.equal(opened.expanded, 'true', 'the row reports its expanded state');
    const rec = api.tools.find((t) => t.name === first);
    assert.ok(opened.text.includes(rec.effect), 'the detail shows the server effect line');
    assert.ok(opened.text.includes(rec.scope), 'the detail shows the scope the tool needs');
    const capN = rec.cap === 'render' ? api.caps.render : rec.cap === 'write' ? api.caps.write : api.caps.total;
    assert.ok(opened.text.includes(String(capN)), `a ${rec.cap}-class tool shows that cap's number from the server`);

    // the search box narrows the same server list
    await page.evaluate(() => {
      const i = document.querySelector('[data-input="toolsq"]');
      i.value = 'render';
      i.dispatchEvent(new Event('input', {bubbles: true}));
    });
    const narrowed = await page.evaluate(() => document.querySelectorAll('#toolList .tcard').length);
    assert.ok(narrowed > 0 && narrowed < names.length, `search narrows the list (${narrowed} of ${names.length})`);

    // a filter chip narrows by kind (with the search box cleared again)
    await page.evaluate(() => {
      const i = document.querySelector('[data-input="toolsq"]');
      i.value = '';
      i.dispatchEvent(new Event('input', {bubbles: true}));
      document.querySelector('[data-tfilter="destructive"]').click();
    });
    const destructive = await page.evaluate(() => [...document.querySelectorAll('#toolList [data-tool]')].map((b) => b.dataset.tool).sort());
    assert.deepEqual(destructive, api.tools.filter((t) => t.destructive).map((t) => t.name).sort(), 'the delete chip shows exactly the destructive tools');
  } finally {
    try { await browser?.close({silent: true}); } catch {}
    srv.kill();
  }
});
