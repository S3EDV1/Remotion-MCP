// In-memory D1 + R2 stand-ins. D1 is backed by node:sqlite running the REAL schema.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';

export function makeDB() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({results: db.prepare(sql).all(...args)}),
    run: async () => { db.prepare(sql).run(...args); return {success: true}; },
  });
  return {prepare: (sql) => stmt(sql)};
}

export function makeBucket() {
  const m = new Map();
  return {
    put: async (k, v, o) => { m.set(k, {bytes: v instanceof ArrayBuffer ? new Uint8Array(v) : v, o}); },
    get: async (k) => (m.has(k) ? {body: m.get(k).bytes} : null),
    head: async (k) => (m.has(k) ? {key: k} : null),
    _m: m,
  };
}

export const mkEnv = (extra = {}) => ({
  DB: makeDB(), BUCKET: makeBucket(),
  ADMIN_EMAIL: 'owner@example.com', ADMIN_BOOTSTRAP_PASSWORD: 'pw-test-123',
  CALLBACK_SECRET: 'cb-secret', ...extra,
});
