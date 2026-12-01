// Two-step asset upload: begin (a one-time upload URL and token), then confirm
// (size, sha256 and the real file type are checked against what actually landed).
// Files live under data/uploads/<id>/ until confirmed, then under data/assets/<id>/.
import {mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, renameSync, rmSync, statSync} from 'node:fs';
import {join, basename} from 'node:path';
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import {DATA, atomicWriteJson, readJson} from './store.mjs';

const UPLOADS = join(DATA, 'uploads');
const ASSETS = join(DATA, 'assets');
for (const d of [UPLOADS, ASSETS]) mkdirSync(d, {recursive: true});

export const MAX_ASSET_BYTES = 25 * 1024 * 1024;
export const ALLOWED_MIME = [
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'audio/mpeg', 'audio/wav', 'audio/mp4', 'audio/ogg',
  'text/plain', 'text/csv', 'application/json',
];

// The real type, read from the bytes. An extension never decides this, and SVG is
// not on the list at all, so it can never sneak in as an image.
export function sniffMime(buf) {
  const b = Buffer.from(buf);
  const hex = b.subarray(0, 12).toString('hex');
  if (hex.startsWith('89504e47')) return 'image/png';
  if (hex.startsWith('ffd8ff')) return 'image/jpeg';
  if (b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (b.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WAVE') return 'audio/wav';
  if (b.subarray(0, 3).toString('ascii') === 'ID3') return 'audio/mpeg';
  if (hex.startsWith('fffb') || hex.startsWith('fff3') || hex.startsWith('fff2')) return 'audio/mpeg';
  if (b.subarray(4, 8).toString('ascii') === 'ftyp') return 'audio/mp4';
  if (b.subarray(0, 4).toString('ascii') === 'OggS') return 'audio/ogg';
  const head = b.subarray(0, 64).toString('utf8').trimStart();
  if (head.startsWith('{') || head.startsWith('[')) return 'application/json';
  if (/^[\w \t.,;:"'()\-]+$/m.test(head) && !head.includes('<')) {
    if (head.includes(',') && head.split('\n')[0].includes(',')) return 'text/csv';
    return 'text/plain';
  }
  return 'application/octet-stream';
}

const safeName = (name) => basename(String(name || 'file')).replace(/[^\w.\-]/g, '_').slice(0, 80) || 'file';
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

export function beginUpload({filename, declaredMime, declaredBytes}) {
  if (declaredBytes && Number(declaredBytes) > MAX_ASSET_BYTES) {
    return {ok: false, error: {code: 'ASSET_TOO_LARGE', message: `the limit is ${MAX_ASSET_BYTES} bytes`}};
  }
  if (declaredMime && !ALLOWED_MIME.includes(declaredMime)) {
    return {ok: false, error: {code: 'ASSET_TYPE_NOT_ALLOWED', message: `allowed types: ${ALLOWED_MIME.join(', ')}`}};
  }
  const uploadId = 'u-' + randomBytes(12).toString('hex');
  const token = randomBytes(32).toString('hex');
  const dir = join(UPLOADS, uploadId);
  mkdirSync(dir, {recursive: true});
  const record = {
    uploadId, filename: safeName(filename), declaredMime: declaredMime || null,
    declaredBytes: Number(declaredBytes) || null,
    tokenHash: sha256(token), createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(), received: null,
  };
  atomicWriteJson(join(dir, 'upload.json'), record);
  return {
    ok: true,
    uploadId,
    token,
    method: 'PUT',
    url: `/api/assets/upload/${uploadId}?token=${token}`,
    expiresAt: record.expiresAt,
    maxBytes: MAX_ASSET_BYTES,
    next: 'PUT the bytes to that url, then call assets_upload_confirm with the size and sha256 it returns',
  };
}

export function readUpload(uploadId) {
  return readJson(join(UPLOADS, safeName(uploadId), 'upload.json'));
}

export function tokenOk(record, token) {
  const a = Buffer.from(sha256(String(token || '')));
  const b = Buffer.from(record?.tokenHash || '');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function receiveUpload(uploadId, token, buf) {
  const record = readUpload(uploadId);
  if (!record) return {ok: false, error: {code: 'UPLOAD_NOT_FOUND', message: 'no such upload'}};
  if (Date.parse(record.expiresAt) < Date.now()) return {ok: false, error: {code: 'UPLOAD_EXPIRED', message: 'this upload url expired'}};
  if (!tokenOk(record, token)) return {ok: false, error: {code: 'UPLOAD_TOKEN_BAD', message: 'the upload token does not match'}};
  if (buf.length > MAX_ASSET_BYTES) return {ok: false, error: {code: 'ASSET_TOO_LARGE', message: `the limit is ${MAX_ASSET_BYTES} bytes`}};
  const dir = join(UPLOADS, uploadId);
  const path = join(dir, record.filename);
  writeFileSync(path, buf);
  const received = {bytes: buf.length, sha256: sha256(buf), sniffedMime: sniffMime(buf), receivedAt: new Date().toISOString()};
  atomicWriteJson(join(dir, 'upload.json'), {...record, received});
  return {ok: true, uploadId, ...received};
}

export function confirmUpload({uploadId, sha256: claimedHash, bytes, mime}) {
  const record = readUpload(uploadId);
  if (!record) return {ok: false, error: {code: 'UPLOAD_NOT_FOUND', message: 'no such upload'}};
  if (!record.received) return {ok: false, error: {code: 'UPLOAD_NOT_RECEIVED', message: 'no bytes arrived for this upload yet'}};
  const r = record.received;
  if (claimedHash && claimedHash !== r.sha256) {
    return {ok: false, error: {code: 'ASSET_HASH_MISMATCH', message: 'the sha256 you sent is not the sha256 of the bytes that arrived'}};
  }
  if (bytes != null && Number(bytes) !== r.bytes) {
    return {ok: false, error: {code: 'ASSET_SIZE_MISMATCH', message: `you said ${bytes} bytes, ${r.bytes} arrived`}};
  }
  if (!ALLOWED_MIME.includes(r.sniffedMime)) {
    rmSync(join(UPLOADS, uploadId), {recursive: true, force: true});
    return {ok: false, error: {code: 'ASSET_TYPE_NOT_ALLOWED', message: `the bytes are ${r.sniffedMime}, which is not on the allowed list`}};
  }
  if (mime && mime !== r.sniffedMime) {
    return {ok: false, error: {code: 'ASSET_TYPE_MISMATCH', message: `you said ${mime}, the bytes are ${r.sniffedMime}`}};
  }
  const assetId = 'a-' + randomBytes(8).toString('hex');
  const assetDir = join(ASSETS, assetId);
  mkdirSync(assetDir, {recursive: true});
  const src = join(UPLOADS, uploadId, record.filename);
  renameSync(src, join(assetDir, record.filename));
  const asset = {
    id: assetId, filename: record.filename, mime: r.sniffedMime, bytes: r.bytes, sha256: r.sha256,
    createdAt: new Date().toISOString(), url: `/api/assets/${assetId}`,
  };
  atomicWriteJson(join(assetDir, 'asset.json'), asset);
  rmSync(join(UPLOADS, uploadId), {recursive: true, force: true});
  return {ok: true, asset};
}

export function listAssets({limit = 50} = {}) {
  if (!existsSync(ASSETS)) return [];
  return readdirSync(ASSETS)
    .map((d) => readJson(join(ASSETS, d, 'asset.json')))
    .filter(Boolean)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, limit);
}

export function readAsset(id) {
  const dir = join(ASSETS, safeName(id));
  const meta = readJson(join(dir, 'asset.json'));
  if (!meta) return null;
  const file = join(dir, meta.filename);
  if (!existsSync(file)) return null;
  return {...meta, path: file, sizeOnDisk: statSync(file).size};
}

export function assetBytes(id) {
  const a = readAsset(id);
  return a ? readFileSync(a.path) : null;
}
