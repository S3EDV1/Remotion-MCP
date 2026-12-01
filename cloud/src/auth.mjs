// Single admin account. One user row, one password, sessions in D1.
// Password format: pbkdf2$<iterations>$<salt-b64>$<hash-b64>

const ITER = 120000;

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name: 'PBKDF2', salt, iterations, hash: 'SHA-256'}, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password, salt = crypto.getRandomValues(new Uint8Array(16)), iterations = ITER) {
  const hash = await pbkdf2(password, salt, iterations);
  return `pbkdf2$${iterations}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password, stored) {
  const [scheme, iters, saltB64, hashB64] = String(stored || '').split('$');
  if (scheme !== 'pbkdf2') return false;
  const salt = unb64(saltB64);
  const expected = unb64(hashB64);
  const actual = await pbkdf2(password, salt, Number(iters));
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

export const newId = (prefix) => `${prefix}-${crypto.randomUUID()}`;

export function cookieFrom(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) return rest.join('=');
  }
  return null;
}

export function sessionCookie(token, maxAgeSeconds) {
  return `sess=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function clearCookie() {
  return 'sess=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0';
}

export async function createSession(env, userId) {
  const token = crypto.randomUUID() + '.' + b64(crypto.getRandomValues(new Uint8Array(18))).replace(/[+/=]/g, '');
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 24 * 3600 * 1000);
  await env.DB.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(token, userId, now.toISOString(), expires.toISOString()).run();
  return token;
}

export async function currentUser(request, env) {
  const token = cookieFrom(request, 'sess');
  if (!token) return null;
  const row = await env.DB.prepare('SELECT s.user_id, s.expires_at, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?')
    .bind(token).first();
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  return {id: row.user_id, email: row.email, token};
}

export async function ensureAdmin(env, email, password) {
  const existing = await env.DB.prepare('SELECT id FROM users LIMIT 1').first();
  if (existing) return existing.id;
  const id = newId('usr');
  const hash = await hashPassword(password);
  await env.DB.prepare('INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, email, hash, new Date().toISOString()).run();
  return id;
}
