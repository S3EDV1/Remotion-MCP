// Browser sessions for the Worker, same design as the local server: a signed cookie that
// JavaScript cannot read (HttpOnly), sent only over HTTPS (Secure) and only on requests the
// site itself makes (SameSite=Strict). The cookie holds an issue time and a signature, so
// there is nothing to look up and nothing stored. The key comes from the deployment's own
// secrets, so changing APP_PASSWORD signs everyone out.
import {sign} from './hmac.mjs';

export const COOKIE = 'mj_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const key = (env) => `session-v1:${env.SESSION_SECRET || ''}:${env.APP_PASSWORD || ''}:${env.CALLBACK_SECRET || ''}`;

export async function issueSession(env, now = Date.now()) {
  const t = now.toString(36);
  return `${t}.${await sign(key(env), `session:${t}`)}`;
}

export async function validSession(env, value, now = Date.now()) {
  if (!value || !env.APP_PASSWORD) return false;
  const [t, sig] = String(value).split('.');
  if (!t || !sig) return false;
  const want = await sign(key(env), `session:${t}`);
  if (sig.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= sig.charCodeAt(i) ^ want.charCodeAt(i);
  if (diff !== 0) return false;
  const issued = parseInt(t, 36);
  if (!Number.isFinite(issued)) return false;
  const age = now - issued;
  return age >= 0 && age <= SESSION_TTL_MS;
}

export function readCookie(request, name = COOKIE) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return ''; }
    }
  }
  return '';
}

export const sessionCookie = (value, maxAgeSec) =>
  `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

// A cookie rides along on anything the browser sends, so a write that arrives on a cookie must
// say it came from this site. A request that carries the password header itself (CLI, runner)
// is not ambient and needs no Origin.
export function originOk(request, url) {
  if (SAFE.has(request.method)) return true;
  const origin = request.headers.get('origin');
  return Boolean(origin) && origin === url.origin;
}
