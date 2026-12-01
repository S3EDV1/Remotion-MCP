// View-only links. A link is one random 32 byte token, stored as a SHA-256 hash and
// shown once. Opening the link swaps the token for a viewer cookie and redirects to a
// clean url, so the token stops travelling in the address bar and in referrers.
//
// A viewer is read-only by construction: the server keeps a route allow list for
// viewer requests and refuses everything else, including routes added later.
import {join} from 'node:path';
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {DATA, atomicWriteJson, readJson} from './store.mjs';

const FILE = join(DATA, 'viewer.json');
const USAGE_FILE = join(DATA, 'viewer-usage.json');
const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

export const VIEWER_DAILY_CAP = 2000;

export function viewerStatus() {
  const v = readJson(FILE);
  if (!v) return {exists: false, state: 'never_created'};
  const expired = v.expiresAt ? Date.parse(v.expiresAt) < Date.now() : false;
  return {
    exists: true,
    state: v.revokedAt ? 'revoked' : expired ? 'expired' : 'active',
    id: v.id,
    projectId: v.projectId,
    createdAt: v.createdAt,
    expiresAt: v.expiresAt || null,
    revokedAt: v.revokedAt || null,
    lastOpenedAt: v.lastOpenedAt || null,
    note: 'the link itself was shown once and cannot be shown again',
  };
}

export function createViewerLink({projectId, ttlDays = 0} = {}) {
  const token = randomBytes(32).toString('hex');
  const record = {
    id: 'v-' + randomBytes(6).toString('hex'),
    hash: sha256(token),
    projectId: projectId || null,
    createdAt: new Date().toISOString(),
    expiresAt: ttlDays ? new Date(Date.now() + ttlDays * 86400000).toISOString() : null,
    revokedAt: null,
    lastOpenedAt: null,
  };
  atomicWriteJson(FILE, record);
  return {token, url: `/v/${token}`, record: {id: record.id, projectId: record.projectId, createdAt: record.createdAt, expiresAt: record.expiresAt}};
}

export function revokeViewer() {
  const v = readJson(FILE);
  if (!v) return {revoked: false, reason: 'no link exists'};
  atomicWriteJson(FILE, {...v, revokedAt: new Date().toISOString()});
  return {revoked: true};
}

// token in the url, at the door only
export function verifyViewerToken(token) {
  const v = readJson(FILE);
  if (!v) return {ok: false, code: 'VIEWER_LINK_NONE', message: 'no view-only link has been created'};
  const a = Buffer.from(sha256(String(token || '')));
  const b = Buffer.from(v.hash);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return {ok: false, code: 'VIEWER_LINK_BAD', message: 'this link is not the current one'};
  if (v.revokedAt) return {ok: false, code: 'VIEWER_LINK_REVOKED', message: 'this link was revoked'};
  if (v.expiresAt && Date.parse(v.expiresAt) < Date.now()) return {ok: false, code: 'VIEWER_LINK_EXPIRED', message: 'this link expired'};
  atomicWriteJson(FILE, {...v, lastOpenedAt: new Date().toISOString()});
  return {ok: true, id: v.id, projectId: v.projectId};
}

// the cookie holds the link id plus a signature; the link record holds the scope
export function viewerById(id) {
  const v = readJson(FILE);
  if (!v || v.id !== id) return null;
  if (v.revokedAt) return null;
  if (v.expiresAt && Date.parse(v.expiresAt) < Date.now()) return null;
  return v;
}

const today = () => new Date().toISOString().slice(0, 10);

export function viewerUsage() {
  const u = readJson(USAGE_FILE, {});
  return u[today()] || {requests: 0};
}

export function consumeViewerRequest(cap = VIEWER_DAILY_CAP) {
  const u = readJson(USAGE_FILE, {});
  const day = today();
  const cur = u[day] || {requests: 0};
  if (cur.requests >= cap) {
    return {ok: false, code: 'VIEWER_CAP_REACHED', message: `the viewer daily request cap is ${cap}`, limit: cap, used: cur.requests};
  }
  cur.requests += 1;
  u[day] = cur;
  atomicWriteJson(USAGE_FILE, u);
  return {ok: true, used: cur.requests, limit: cap};
}

// ---- the allow list. Anything not named here is refused for a viewer request, so a
// route added later is closed by default instead of open by accident.
export const VIEWER_ROUTES = [
  {method: 'GET', pattern: /^\/api\/viewer\/state$/},
  {method: 'GET', pattern: /^\/api\/projects\/[\w-]+$/},
  {method: 'GET', pattern: /^\/api\/tasks\/[\w-]+$/},
  {method: 'GET', pattern: /^\/api\/tasks\/[\w-]+\/file$/},
  {method: 'GET', pattern: /^\/v\/?$/},
];

export function viewerRouteAllowed(method, path) {
  return VIEWER_ROUTES.some((r) => r.method === method && r.pattern.test(path));
}
