// The only access check in the app. No accounts, no sessions.
// Fails closed: with neither APP_PASSWORD nor ALLOW_OPEN=true, every /api route
// except the health check and the HMAC-signed runner routes answers 503 GATE_REQUIRED.
// An open deployment has to be asked for out loud (ALLOW_OPEN=true).
// The password travels in the `x-app-password` header only: never a query
// parameter, so it never lands in a URL, a log line or a Referer.
import {validSession, readCookie, originOk} from './session.mjs';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value ?? '')));
  return new Uint8Array(bytes);
}

const flag = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase());

// 'password' = a password is set; 'open' = no password and the owner said so; 'closed' = neither.
export function gateMode(env) {
  if (typeof env.APP_PASSWORD === 'string' ? env.APP_PASSWORD.length > 0 : Boolean(env.APP_PASSWORD)) return 'password';
  return flag(env.ALLOW_OPEN) ? 'open' : 'closed';
}

// Constant-time: compare fixed-length digests, never the raw strings.
export async function gateOk(request, env) {
  const mode = gateMode(env);
  if (mode === 'open') return true;
  if (mode === 'closed') return false;
  const want = env.APP_PASSWORD;
  const got = request.headers.get('x-app-password') || '';
  const [a, b] = await Promise.all([digest(got), digest(want)]);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  if (diff === 0) return true;
  await sleep(250); // slow down guessing; costs one worker request, not a render
  return false;
}

// Who is asking, and how. The password header (CLI, runner, scripts) and the session cookie
// (browsers) are both accepted; a write that arrives on the cookie must also pass the Origin check.
export async function authenticate(request, env, url) {
  const mode = gateMode(env);
  if (mode === 'open') return {ok: true, via: 'open'};
  if (mode === 'closed') return {ok: false, code: 'GATE_REQUIRED'};
  if (request.headers.get('x-app-password')) {
    return (await gateOk(request, env)) ? {ok: true, via: 'header'} : {ok: false, code: 'BAD_PASSWORD'};
  }
  if (await validSession(env, readCookie(request))) {
    return originOk(request, url) ? {ok: true, via: 'cookie'} : {ok: false, code: 'ORIGIN_MISMATCH'};
  }
  await sleep(250);
  return {ok: false, code: 'AUTH_REQUIRED'};
}
