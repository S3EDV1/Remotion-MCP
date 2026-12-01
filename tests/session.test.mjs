// A3 + A4: signing out, and what a dead session looks like from an open tab.
// The cookie is stateless (signed with SESSION_SECRET), so a "dead session" is a
// cookie the running server no longer accepts. That is what the restart below models.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const PORT = 4394;
const PW = 'sess-pw';
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function boot(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rmcp-sess-'));
  const srv = spawn(process.execPath, ['editor/server.mjs'], {
    env: {...process.env, PORT: String(PORT), APP_PASSWORD: PW, RMCP_DATA_DIR: dir, ...extra},
    stdio: 'ignore',
  });
  return {srv, dir};
}
async function up() {
  for (let i = 0; i < 40; i++) { try { await fetch(`${BASE}/login.html`); return; } catch { await sleep(250); } }
  throw new Error('server did not start');
}

test('logout clears the session cookie and the next API call is 401', {timeout: 60000}, async () => {
  const {srv} = boot();
  try {
    await up();
    const anon = await fetch(`${BASE}/api/state`);
    assert.equal(anon.status, 401, 'no session: 401');
    const bad = await fetch(`${BASE}/api/login`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({password: 'nope'})});
    assert.equal(bad.status, 401, 'wrong password: 401');
    const ok = await fetch(`${BASE}/api/login`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({password: PW})});
    assert.equal(ok.status, 200, 'right password: 200');
    const setCookie = ok.headers.get('set-cookie') || '';
    const cookie = setCookie.split(';')[0];
    assert.match(cookie, /^mj_session=.+/, 'login sets a session cookie');
    const signedIn = await fetch(`${BASE}/api/state`, {headers: {cookie}});
    assert.equal(signedIn.status, 200, 'the session works');

    const out = await fetch(`${BASE}/api/logout`, {method: 'POST', headers: {cookie, 'content-type': 'application/json'}, body: '{}'});
    assert.equal(out.status, 200, 'logout answers 200');
    const clear = out.headers.get('set-cookie') || '';
    assert.match(clear, /Max-Age=0/, 'logout clears the cookie in the browser');
    // what the browser holds after that answer is an empty cookie
    const after = await fetch(`${BASE}/api/state`, {headers: {cookie: 'mj_session='}});
    assert.equal(after.status, 401, 'after logout the next API call is 401');
    const session = await fetch(`${BASE}/api/session`, {headers: {cookie: 'mj_session='}});
    const body = await session.json();
    assert.equal(body.signedIn, false, '/api/session says signed out');
  } finally { srv.kill(); }
});

test('the "..." menu signs out; open mode has no logout button', {timeout: 180000}, async () => {
  const {ensureBrowser, openBrowser} = await import('@remotion/renderer');
  await ensureBrowser();
  const browser = await openBrowser('chrome', {chromiumOptions: {}});
  const page = await browser.newPage({context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {}});
  let srv = null;
  try {
    ({srv} = boot());
    await up();
    await page.setViewport({width: 390, height: 820, deviceScaleFactor: 1});
    await page.goto({url: `${BASE}/login.html`, timeout: 30000});
    await page.evaluate((pw) => { document.querySelector('#pw').value = pw; document.querySelector('#f').dispatchEvent(new Event('submit')); }, PW);
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => location.pathname.startsWith('/canvas'))) break; await sleep(250); }
    assert.ok(await page.evaluate(() => location.pathname.startsWith('/canvas')), 'signing in lands on the canvas');

    await page.goto({url: `${BASE}/#/home`, timeout: 30000});
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => Boolean(document.querySelector('#more')))) break; await sleep(250); }
    const menu = await page.evaluate(() => {
      document.querySelector('#more').click();
      const m = document.querySelector('#appMenu');
      const items = m ? [...m.querySelectorAll('.mi')].map((x) => ({text: x.textContent.trim(), h: Math.round(x.getBoundingClientRect().height), logout: x.dataset.act === 'logout'})) : [];
      const b = document.querySelector('#more').getBoundingClientRect();
      return {items, more: [Math.round(b.left), Math.round(b.right), Math.round(b.height)], expanded: document.querySelector('#more').getAttribute('aria-expanded'), inner: innerWidth};
    });
    assert.equal(menu.expanded, 'true', 'the menu button reports itself expanded');
    assert.ok(menu.items.some((i) => i.logout), 'the menu holds a sign-out item');
    for (const i of menu.items) assert.ok(i.h >= 44, `menu item "${i.text}" is ${i.h}px high, needs 44`);
    assert.ok(menu.more[2] >= 44, 'the "..." button is 44px');
    assert.ok(menu.more[0] >= 0 && menu.more[1] <= menu.inner, 'the "..." button is inside the viewport');

    // the Settings page carries the same sign-out
    await page.goto({url: `${BASE}/#/settings`, timeout: 30000});
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => Boolean(document.querySelector('[data-act="logout"]')))) break; await sleep(250); }
    assert.ok(await page.evaluate(() => Boolean(document.querySelector('[data-act="logout"]'))), 'Settings has a sign-out button');

    // sign out from the menu
    await page.goto({url: `${BASE}/#/home`, timeout: 30000});
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => Boolean(document.querySelector('#more')))) break; await sleep(250); }
    await page.evaluate(() => { document.querySelector('#more').click(); document.querySelector('[data-act="logout"]').click(); });
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => location.pathname === '/login.html')) break; await sleep(250); }
    assert.equal(await page.evaluate(() => location.pathname), '/login.html', 'signing out lands on the login page');
    const after = await page.evaluate(async () => (await fetch('/api/state')).status);
    assert.equal(after, 401, 'the session is gone: the next API call is 401');

    // A4: an open tab whose session dies gets one toast, then the login page.
    srv.kill();
    await sleep(400);
    ({srv} = boot({SESSION_SECRET: 'a-different-secret'}));
    await up();
    await page.goto({url: `${BASE}/login.html`, timeout: 30000});
    await page.evaluate((pw) => { document.querySelector('#pw').value = pw; document.querySelector('#f').dispatchEvent(new Event('submit')); }, PW);
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => location.pathname.startsWith('/canvas'))) break; await sleep(250); }
    await page.goto({url: `${BASE}/#/tasks`, timeout: 30000});
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => Boolean(document.querySelector('#more')))) break; await sleep(250); }
    srv.kill();
    await sleep(400);
    ({srv} = boot({SESSION_SECRET: 'yet-another-secret'}));
    await up();
    let toast = '';
    let landed = false;
    for (let i = 0; i < 60; i++) {
      const s = await page.evaluate(() => ({t: (document.querySelector('#toast.show') || {}).textContent || '', p: location.pathname}));
      if (s.t) toast = s.t;
      if (s.p === '/login.html') { landed = true; break; }
      await sleep(250);
    }
    assert.ok(toast.length > 0, 'a toast was shown when the session died');
    assert.ok(landed, 'a dead session lands on the login page');

    // open mode: nothing to sign out of
    srv.kill();
    await sleep(400);
    ({srv} = boot({AUTH_MODE: 'open', APP_PASSWORD: ''}));
    await up();
    await page.goto({url: `${BASE}/#/home`, timeout: 30000});
    for (let i = 0; i < 40; i++) { if (await page.evaluate(() => Boolean(document.querySelector('#more')))) break; await sleep(250); }
    const openMode = await page.evaluate(() => {
      document.querySelector('#more').click();
      const m = document.querySelector('#appMenu');
      const menuHas = Boolean(m && m.querySelector('[data-act="logout"]'));
      location.hash = '#/settings';
      return {menuHas, settingsHas: Boolean(document.querySelector('[data-act="logout"]'))};
    });
    assert.equal(openMode.menuHas, false, 'open mode: no sign-out in the menu');
    await sleep(800);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('[data-act="logout"]'))), false, 'open mode: no sign-out in Settings');
  } finally {
    try { await browser?.close({silent: true}); } catch {}
    srv?.kill();
  }
});
