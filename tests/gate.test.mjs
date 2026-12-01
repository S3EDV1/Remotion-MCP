// Gate tests: the things the reviewer asked to see proven.
// Login throttle, session expiry, the Secure cookie on HTTPS, and the Origin/Host
// check on POST routes. Each one talks to a real server over HTTP.
import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHmac} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = 4195;
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'test-pass-123';
const SECRET = 'gate-test-secret';
const DATA = mkdtempSync(join(tmpdir(), 'rmcp-gate-'));
let child;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const login = (password, headers = {}) => fetch(`${BASE}/api/login`, {
  method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify({password}),
});
const cookieFor = (issuedAtMs) => {
  const t = issuedAtMs.toString(36);
  return `mj_session=${t}.${createHmac('sha256', SECRET).update(t).digest('hex')}`;
};

before(async () => {
  child = spawn(process.execPath, [join(ROOT, 'editor', 'server.mjs')], {
    cwd: ROOT,
    env: {...process.env, PORT: String(PORT), APP_PASSWORD: PW, SESSION_SECRET: SECRET, RMCP_DATA_DIR: DATA, RMCP_NO_WORKER: '1'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/api/session`)).ok) return; } catch {}
    await sleep(150);
  }
  throw new Error('server did not start');
});

after(() => { try { child.kill(); } catch {} });

test('five wrong passwords then 429 with Retry-After, and the right password still works from another address', async () => {
  const codes = [];
  for (let i = 0; i < 5; i++) {
    const r = await login('wrong', {'x-forwarded-for': '203.0.113.9'});
    codes.push(r.status);
  }
  assert.deepEqual(codes, [401, 401, 401, 401, 401], 'the first five failures are plain 401s');

  const sixth = await login('wrong', {'x-forwarded-for': '203.0.113.9'});
  assert.equal(sixth.status, 429, 'the sixth attempt in the window must be throttled');
  const retry = sixth.headers.get('retry-after');
  assert.ok(Number(retry) > 0, 'a Retry-After header in seconds is required');
  const body = await sixth.json();
  assert.equal(body.error.code, 'TOO_MANY_ATTEMPTS');

  const blockedEvenIfRight = await login(PW, {'x-forwarded-for': '203.0.113.9'});
  assert.equal(blockedEvenIfRight.status, 429, 'the throttle holds even for the right password');

  const other = await login(PW, {'x-forwarded-for': '198.51.100.4'});
  assert.equal(other.status, 200, 'another address is not throttled by this one');
});

test('a session older than seven days is refused, and a fresh one is not', async () => {
  const fresh = await fetch(`${BASE}/api/state`, {headers: {cookie: cookieFor(Date.now() - 60 * 1000)}});
  assert.equal(fresh.status, 200, 'a one minute old session is fine');

  const old = await fetch(`${BASE}/api/state`, {headers: {cookie: cookieFor(Date.now() - 8 * 24 * 60 * 60 * 1000)}});
  assert.equal(old.status, 401, 'an eight day old session must be refused even though its signature is valid');
  assert.equal((await old.json()).error.code, 'AUTH_REQUIRED');

  const future = await fetch(`${BASE}/api/state`, {headers: {cookie: cookieFor(Date.now() + 5 * 60 * 1000)}});
  assert.equal(future.status, 401, 'a cookie stamped in the future is refused too');
});

test('the session cookie is Secure when the request came over HTTPS, and not on plain http', async () => {
  const plain = await login(PW, {'x-forwarded-for': '198.51.100.5'});
  const plainCookie = plain.headers.get('set-cookie') || '';
  assert.match(plainCookie, /HttpOnly/);
  assert.ok(!/;\s*Secure/i.test(plainCookie), 'no Secure flag on plain http, or localhost could never sign in');

  const https = await login(PW, {'x-forwarded-for': '198.51.100.6', 'x-forwarded-proto': 'https'});
  const httpsCookie = https.headers.get('set-cookie') || '';
  assert.match(httpsCookie, /;\s*Secure/i, 'Secure is required when x-forwarded-proto says https');
  assert.match(httpsCookie, /HttpOnly/);
  assert.match(httpsCookie, /SameSite=Lax/);
});

test('a POST whose Origin is another host is refused, and the same host is allowed', async () => {
  const ok = await login(PW, {'x-forwarded-for': '198.51.100.7', origin: BASE});
  assert.equal(ok.status, 200, 'same-origin posts work');

  const bad = await login(PW, {'x-forwarded-for': '198.51.100.8', origin: 'https://evil.example'});
  assert.equal(bad.status, 403);
  assert.equal((await bad.json()).error.code, 'ORIGIN_MISMATCH');
});

test('the password comparison does not depend on the password length', async () => {
  // a short wrong password and a long wrong password both fail the same way
  const short = await login('x', {'x-forwarded-for': '198.51.100.9'});
  const long = await login('x'.repeat(400), {'x-forwarded-for': '198.51.100.10'});
  assert.equal(short.status, 401);
  assert.equal(long.status, 401);
  assert.equal((await short.json()).error.code, 'BAD_PASSWORD');
  assert.equal((await long.json()).error.code, 'BAD_PASSWORD');
});
