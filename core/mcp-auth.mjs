// MCP access: one Bearer token, and an opt-in "open MCP" path for clients that
// cannot send a Bearer header. Both are stored as SHA-256 hashes, never as text,
// and both are shown exactly once, at the moment they are generated.
//
// The open path is a written, labelled exception to the app gate: the settings API
// turns it on and off, and it is the only route outside the gate. It has its own
// daily caps, counted separately from the Bearer token's.
import {join} from 'node:path';
import {appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {DATA, atomicWriteJson, readJson} from './store.mjs';

const DIR = join(DATA, 'mcp');
mkdirSync(DIR, {recursive: true});
const TOKEN_FILE = join(DIR, 'token.json');
const OPEN_FILE = join(DIR, 'open.json');
const USAGE_FILE = join(DIR, 'usage.json');
const AUDIT_FILE = join(DIR, 'audit.jsonl');
const AUDIT_MAX_LINES = 1000;

const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

export const SCOPES = ['read', 'write', 'run', 'output'];
export const OPEN_CAPS = {write: 200, render: 20, total: 2000};

// ---- Bearer token
export function tokenStatus() {
  const t = readJson(TOKEN_FILE);
  if (!t) return {exists: false, state: 'never_created'};
  const revoked = !!t.revokedAt;
  const expired = t.expiresAt ? Date.parse(t.expiresAt) < Date.now() : false;
  return {
    exists: true,
    state: revoked ? 'revoked' : expired ? 'expired' : 'active',
    id: t.id, scopes: t.scopes, createdAt: t.createdAt, expiresAt: t.expiresAt,
    revokedAt: t.revokedAt || null, lastUsedAt: t.lastUsedAt || null,
    note: 'the token itself was shown once and cannot be shown again',
  };
}

export function createToken({scopes = SCOPES, ttlDays = 90} = {}) {
  const token = 'rmcp_' + randomBytes(32).toString('hex');
  const record = {
    id: 'k-' + randomBytes(6).toString('hex'),
    hash: sha256(token),
    scopes: scopes.filter((s) => SCOPES.includes(s)),
    createdAt: new Date().toISOString(),
    expiresAt: ttlDays ? new Date(Date.now() + ttlDays * 86400000).toISOString() : null,
    revokedAt: null, lastUsedAt: null,
  };
  atomicWriteJson(TOKEN_FILE, record);
  return {token, record: {id: record.id, scopes: record.scopes, createdAt: record.createdAt, expiresAt: record.expiresAt}};
}

export function revokeToken() {
  const t = readJson(TOKEN_FILE);
  if (!t) return {revoked: false, reason: 'no token exists'};
  atomicWriteJson(TOKEN_FILE, {...t, revokedAt: new Date().toISOString()});
  return {revoked: true};
}

export function verifyBearer(header) {
  const m = /^Bearer\s+(.+)$/i.exec(String(header || ''));
  if (!m) return {ok: false, code: 'MCP_TOKEN_MISSING', message: 'send Authorization: Bearer <token>'};
  const t = readJson(TOKEN_FILE);
  if (!t) return {ok: false, code: 'MCP_TOKEN_MISSING', message: 'no MCP token has been created yet'};
  const a = Buffer.from(sha256(m[1]));
  const b = Buffer.from(t.hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return {ok: false, code: 'MCP_TOKEN_BAD', message: 'that token is not the current token'};
  }
  if (t.revokedAt) return {ok: false, code: 'MCP_TOKEN_REVOKED', message: 'this token was revoked'};
  if (t.expiresAt && Date.parse(t.expiresAt) < Date.now()) return {ok: false, code: 'MCP_TOKEN_EXPIRED', message: 'this token expired'};
  atomicWriteJson(TOKEN_FILE, {...t, lastUsedAt: new Date().toISOString()});
  return {ok: true, scope: 'bearer', tokenId: t.id, scopes: t.scopes};
}

// ---- open MCP mode
export function openStatus() {
  const o = readJson(OPEN_FILE);
  if (!o || !o.enabled) return {enabled: false, state: o ? 'disabled' : 'never_enabled'};
  return {
    enabled: true, state: 'enabled', createdAt: o.createdAt, lastUsedAt: o.lastUsedAt || null,
    pathShown: 'once, at the moment it was generated',
    caps: o.caps || OPEN_CAPS,
    warning: 'anyone who has this link can call the tools. Read tools are uncapped; write and render calls are capped per day.',
  };
}

function newOpenPath() {
  return randomBytes(32).toString('hex'); // 32 random bytes, 64 hex characters
}

export function enableOpen({caps = OPEN_CAPS} = {}) {
  const path = newOpenPath();
  const record = {
    enabled: true, hash: sha256(path), createdAt: new Date().toISOString(),
    lastUsedAt: null, caps: {...OPEN_CAPS, ...caps},
  };
  atomicWriteJson(OPEN_FILE, record);
  return {path, record: {createdAt: record.createdAt, caps: record.caps}};
}

export function disableOpen() {
  const o = readJson(OPEN_FILE);
  if (!o) return {enabled: false};
  atomicWriteJson(OPEN_FILE, {...o, enabled: false, disabledAt: new Date().toISOString()});
  return {enabled: false, disabledAt: new Date().toISOString()};
}

export function rotateOpen() {
  const o = readJson(OPEN_FILE);
  if (!o || !o.enabled) return {ok: false, error: {code: 'OPEN_MODE_OFF', message: 'open mode is off; turn it on to get a path'}};
  const path = newOpenPath();
  const record = {...o, hash: sha256(path), rotatedAt: new Date().toISOString(), createdAt: new Date().toISOString()};
  atomicWriteJson(OPEN_FILE, record);
  return {ok: true, path, record: {createdAt: record.createdAt, caps: record.caps}};
}

export function verifyOpenPath(path) {
  const o = readJson(OPEN_FILE);
  if (!o || !o.enabled) return {ok: false, code: 'OPEN_MODE_OFF', message: 'open mode is off'};
  const a = Buffer.from(sha256(String(path || '')));
  const b = Buffer.from(o.hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return {ok: false, code: 'OPEN_PATH_BAD', message: 'no such endpoint'};
  }
  atomicWriteJson(OPEN_FILE, {...o, lastUsedAt: new Date().toISOString()});
  // the audit log records which open path was used by its first six hash characters,
  // never the path itself
  return {ok: true, scope: 'open', caps: o.caps || OPEN_CAPS, pathId: String(o.hash).slice(0, 6)};
}

// ---- daily caps (open mode). Bearer calls are counted too, but separately and
// without caps, so the two never eat each other's budget.
const today = () => new Date().toISOString().slice(0, 10);

export function usage() {
  const u = readJson(USAGE_FILE, {});
  return u[today()] || {write: 0, render: 0, total: 0, bearer: {total: 0, write: 0, render: 0}};
}

export function consume(scope, kind, caps = OPEN_CAPS) {
  const u = readJson(USAGE_FILE, {});
  const day = today();
  const cur = u[day] || {write: 0, render: 0, total: 0, bearer: {total: 0, write: 0, render: 0}};
  if (scope === 'bearer') {
    cur.bearer = cur.bearer || {total: 0, write: 0, render: 0};
    cur.bearer.total += 1;
    if (kind !== 'read') cur.bearer[kind] = (cur.bearer[kind] || 0) + 1;
    u[day] = cur;
    atomicWriteJson(USAGE_FILE, u);
    return {ok: true};
  }
  const limit = kind === 'read' ? caps.total : caps[kind];
  const used = kind === 'read' ? cur.total : cur[kind];
  if (kind !== 'read' && used >= limit) {
    return {ok: false, code: 'OPEN_CAP_REACHED', message: `the daily ${kind} cap for open mode is ${limit}; ${used} used today`, limit, used};
  }
  if (cur.total >= caps.total) {
    return {ok: false, code: 'OPEN_CAP_REACHED', message: `the daily request cap for open mode is ${caps.total}`, limit: caps.total, used: cur.total};
  }
  if (kind !== 'read') cur[kind] += 1;
  cur.total += 1;
  u[day] = cur;
  atomicWriteJson(USAGE_FILE, u);
  return {ok: true};
}

// ---- audit log: the tool, the time, the result, which route, a task id. Never a
// token, never file content, never a download url.
export function appendAudit(entry) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    scope: entry.scope,
    pathId: entry.pathId ?? null,
    tool: entry.tool,
    projectId: entry.projectId ?? null,
    status: entry.status,
    code: entry.code ?? null,
    taskId: entry.taskId ?? null,
    ms: entry.ms ?? null,
  });
  appendFileSync(AUDIT_FILE, line + '\n');
  trimAudit();
}

function trimAudit() {
  try {
    const text = readFileSync(AUDIT_FILE, 'utf8');
    const lines = text.split('\n').filter(Boolean);
    if (lines.length > AUDIT_MAX_LINES) {
      writeFileSync(AUDIT_FILE, lines.slice(-AUDIT_MAX_LINES).join('\n') + '\n');
    }
  } catch { /* first write, nothing to trim */ }
}

export function readAudit({limit = 10} = {}) {
  if (!existsSync(AUDIT_FILE)) return [];
  const lines = readFileSync(AUDIT_FILE, 'utf8').split('\n').filter(Boolean);
  return lines.slice(-Math.max(1, Math.min(200, limit))).reverse().map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}
