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
    run: async () => { const info = db.prepare(sql).run(...args); return {success: true, meta: {changes: Number(info.changes || 0)}}; },
  });
  return {prepare: (sql) => stmt(sql)};
}

export function makeBucket() {
  const m = new Map();
  return {
    put: async (k, v, o) => {
      let bytes = v;
      if (v instanceof ReadableStream) {
        const chunks = [];
        for await (const c of v) chunks.push(c);
        const total = chunks.reduce((a, c) => a + c.byteLength, 0);
        bytes = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { bytes.set(c, off); off += c.byteLength; }
      } else if (v instanceof ArrayBuffer) bytes = new Uint8Array(v);
      m.set(k, {bytes, o});
    },
    get: async (k) => (m.has(k) ? {body: m.get(k).bytes} : null),
    head: async (k) => (m.has(k) ? {key: k, size: m.get(k).bytes.byteLength} : null),
    delete: async (k) => { m.delete(k); },
    _m: m,
  };
}

export const mkEnv = (extra = {}) => ({
  DB: makeDB(), BUCKET: makeBucket(),
  CALLBACK_SECRET: 'cb-secret',
  ALLOW_OPEN: 'true', // tests that care about the render gate build their own env
  ...extra,
});
