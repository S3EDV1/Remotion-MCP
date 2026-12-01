import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker from '../src/index.mjs';
import {sign} from '../src/hmac.mjs';
import {cleanup} from '../src/retention.mjs';
import {reapStale} from '../src/reaper.mjs';
import {setupReport} from '../src/setup.mjs';
import {issueSession, validSession, SESSION_TTL_MS} from '../src/session.mjs';
import {mkEnv, makeDB, makeBucket} from './helpers.mjs';

const BASE = 'https://api.test';
const call = (env, path, {method = 'GET', body, cookie, headers = {}, raw} = {}) =>
  worker.fetch(new Request(BASE + path, {
    method, headers: {...(cookie ? {cookie} : {}), ...(body && !raw ? {'content-type': 'application/json'} : {}), ...headers},
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  }), env);

const login = async () => undefined; // no accounts: kept so tests read the same
const TL = (() => { const t = JSON.parse(readFileSync(new URL('../../timelines/instinct-ar.json', import.meta.url), 'utf8')); t.scenes = t.scenes.slice(0, 2); t.scenes[0].text = 'مرحبا'; return t; })();
const sha256 = async (buf) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
// a probe that matches the two-scene TL below at the ratio the run used (9x16 by default)
const probeFor = (tl = TL, ratio = '9x16') => {
  const seconds = (tl.scenes || []).reduce((a, x) => a + (Number(x.durationSec) || 0), 0);
  const dims = {'9x16': [1080, 1920], '16x9': [1920, 1080], '1x1': [1080, 1080], '4x5': [1080, 1350]}[ratio];
  return {durationSec: seconds, sizeBytes: 4, formatName: 'mov,mp4', video: {codec: 'h264', width: dims[0], height: dims[1], fps: 30, frames: Math.round(seconds * 30), durationSec: seconds}, audio: null};
};
const signedPost = async (env, obj, secret = 'cb-secret') => {
  const raw = JSON.stringify({ts: Date.now(), ...obj});
  return call(env, '/api/render-callback', {method: 'POST', raw, headers: {'x-signature': await sign(secret, raw)}});
};

// A run in a given state, written straight into the stand-in database so the
// state machine can be tested without a real dispatch.
async function seedRun(env, status = 'dispatched', {ageMs = 0, timeline = TL} = {}) {
  const id = `run-${crypto.randomUUID()}`;
  const prj = `prj-${crypto.randomUUID()}`;
  const snp = `snp-${crypto.randomUUID()}`;
  const ts = new Date(Date.now() - ageMs).toISOString();
  const snapBytes = new TextEncoder().encode(JSON.stringify({runId: id, projectId: prj, timeline, ratio: '9x16'}));
  await env.DB.prepare('INSERT INTO projects (id, name, timeline, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .bind(prj, 'seed', JSON.stringify(timeline), ts, ts).run();
  await env.BUCKET.put(`snapshots/${id}.json`, snapBytes, {});
  await env.DB.prepare('INSERT INTO snapshots (id, project_id, r2_key, sha256, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(snp, prj, `snapshots/${id}.json`, await sha256(snapBytes), ts).run();
  await env.DB.prepare('INSERT INTO runs (id, project_id, snapshot_id, status, ratio, progress, dispatch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)')
    .bind(id, prj, snp, status, '9x16', 'dispatched', ts, ts).run();
  await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(`evt-${crypto.randomUUID()}`, id, 'run.created', '{}', ts).run();
  return {id, prj, snp};
}

test('gate is off by default and one password turns it on', async () => {
  const open = mkEnv();
  assert.equal((await call(open, '/api/projects')).status, 200);
  const gated = mkEnv({APP_PASSWORD: 'shared-pw'});
  assert.equal((await call(gated, '/api/projects')).status, 401);
  assert.equal((await call(gated, '/api/projects', {headers: {'x-app-password': 'wrong'}})).status, 401);
  assert.equal((await call(gated, '/api/projects', {headers: {'x-app-password': 'shared-pw'}})).status, 200);
});

test('gated deployment still accepts the HMAC-signed runner callback without the password', async () => {
  const env = mkEnv({APP_PASSWORD: 'shared-pw'});
  const raw = JSON.stringify({runId: 'run-does-not-exist-1', ts: Date.now(), status: 'running'});
  const r = await call(env, '/api/render-callback', {method: 'POST', raw, headers: {'x-signature': await sign('cb-secret', raw)}});
  assert.equal(r.status, 404); // passed signature + gate, run simply does not exist
});

test('the gate fails closed: no password and no ALLOW_OPEN means every /api route refuses, except health and the signed runner routes', async () => {
  const bare = {DB: makeDB(), BUCKET: makeBucket(), CALLBACK_SECRET: 'cb-secret'};
  for (const [method, path] of [['GET', '/api/projects'], ['POST', '/api/projects'], ['GET', '/api/runs'], ['GET', '/api/setup'], ['GET', '/api/nodes'], ['POST', '/api/maintenance/cleanup'], ['GET', '/api/assets/x'], ['GET', '/api/projects/abc'], ['POST', '/api/projects/abc/render'], ['GET', '/api/runs/abc/video']]) {
    const r = await call(bare, path, {method, body: method === 'POST' ? {timeline: TL} : undefined});
    assert.equal(r.status, 503, `${method} ${path} must be refused`);
    assert.equal((await r.json()).code, 'GATE_REQUIRED', `${method} ${path} names the reason`);
  }
  // a wrong or missing password header does not open a closed gate either
  assert.equal((await call(bare, '/api/projects', {headers: {'x-app-password': ''}})).status, 503);
  assert.equal((await call(bare, '/api/projects', {headers: {'x-app-password': 'anything'}})).status, 503);
  // health stays reachable and says why the API is closed
  const h = await call(bare, '/api/health');
  assert.equal(h.status, 200);
  const hb = await h.json();
  assert.equal(hb.gate, false);
  assert.equal(hb.gateMode, 'closed');
  // the signed runner callback keeps its own HMAC check (not the gate)
  const raw = JSON.stringify({runId: 'run-does-not-exist-1', ts: Date.now(), status: 'running'});
  const cb = await call(bare, '/api/render-callback', {method: 'POST', raw, headers: {'x-signature': await sign('cb-secret', raw)}});
  assert.equal(cb.status, 404);
  // runner routes without a signature are refused by their own check, not served
  assert.notEqual((await call(bare, '/api/runner/claim', {method: 'POST', body: {}})).status, 200);
});

test('ALLOW_OPEN=true opens it on purpose; a password turns the gate on; each state is reported by health', async () => {
  const open = {DB: makeDB(), BUCKET: makeBucket(), CALLBACK_SECRET: 'cb-secret', ALLOW_OPEN: 'true'};
  assert.equal((await call(open, '/api/projects')).status, 200);
  assert.equal((await (await call(open, '/api/health')).json()).gateMode, 'open');
  const {project} = await (await call(open, '/api/projects', {method: 'POST', body: {timeline: TL}})).json();
  assert.equal((await call(open, `/api/projects/${project.id}/render`, {method: 'POST', body: {}})).status, 202);
  const pw = {DB: makeDB(), BUCKET: makeBucket(), CALLBACK_SECRET: 'cb-secret', APP_PASSWORD: 'shared-pw'};
  assert.equal((await (await call(pw, '/api/health')).json()).gateMode, 'password');
  assert.equal((await call(pw, '/api/projects')).status, 401);
  assert.equal((await call(pw, '/api/projects', {headers: {'x-app-password': 'shared-pw'}})).status, 200);
  // a password wins over ALLOW_OPEN: still gated
  const both = {...pw, ALLOW_OPEN: 'true'};
  assert.equal((await call(both, '/api/projects')).status, 401);
  // an empty-string password is not a password
  const empty = {DB: makeDB(), BUCKET: makeBucket(), CALLBACK_SECRET: 'cb-secret', APP_PASSWORD: ''};
  assert.equal((await call(empty, '/api/projects')).status, 503);
});

test('create project, render, reload: project and run history survive, and an undispatched run is failed, not queued forever', async () => {
  const env = mkEnv();
  const cookie = await login(env);
  const c = await call(env, '/api/projects', {method: 'POST', cookie, body: {timeline: TL}});
  assert.equal(c.status, 201);
  const {project} = await c.json();
  const rr = await call(env, `/api/projects/${project.id}/render`, {method: 'POST', cookie, body: {ratio: '16x9'}});
  assert.equal(rr.status, 202);
  const {run} = await rr.json();
  assert.equal(run.status, 'failed');
  assert.equal(run.error.code, 'NOT_DISPATCHED');
  assert.match(run.dispatch, /not-dispatched/); // honest: no GitHub token configured
  const list = await (await call(env, '/api/runs', {cookie})).json();
  assert.equal(list.runs.length, 1);
  assert.equal(list.runs[0].status, 'failed');
  const got = await (await call(env, `/api/projects/${project.id}`, {cookie})).json();
  assert.equal(got.runs.length, 1);
  // the failed run does not hold the single active slot
  assert.equal((await call(env, `/api/projects/${project.id}/render`, {method: 'POST', cookie, body: {}})).status, 202);
});

test('invalid timeline is refused before any run exists', async () => {
  const env = mkEnv();
  const cookie = await login(env);
  const r = await call(env, '/api/projects', {method: 'POST', cookie, body: {timeline: {...TL, scenes: []}}});
  assert.equal(r.status, 422);
});

test('snapshot is immutable: editing the project after render does not change it', async () => {
  const env = mkEnv();
  const cookie = await login(env);
  const {project} = await (await call(env, '/api/projects', {method: 'POST', cookie, body: {timeline: TL}})).json();
  const {run} = await (await call(env, `/api/projects/${project.id}/render`, {method: 'POST', cookie, body: {}})).json();
  const edited = structuredClone(TL); edited.scenes[0].text = 'تغيّر';
  await call(env, `/api/projects/${project.id}`, {method: 'PUT', cookie, body: {timeline: edited}});
  const snap = JSON.parse(new TextDecoder().decode(env.BUCKET._m.get(run.snapshotKey).bytes));
  assert.equal(snap.timeline.scenes[0].text, 'مرحبا');
});

test('callback: bad signature rejected, done without MP4 in R2 rejected, real done accepted and video streams', async () => {
  const env = mkEnv();
  const cookie = await login(env);
  const {project} = await (await call(env, '/api/projects', {method: 'POST', cookie, body: {timeline: TL}})).json();
  const {run} = await (await call(env, `/api/projects/${project.id}/render`, {method: 'POST', cookie, body: {}})).json();
  const raw = JSON.stringify({runId: run.id, ts: Date.now(), status: 'running', progress: 10});
  assert.equal((await call(env, '/api/render-callback', {method: 'POST', raw, headers: {'x-signature': await sign('wrong', raw)}})).status, 401);
  // a run that never dispatched cannot report progress either
  assert.equal((await signedPost(env, {runId: run.id, status: 'running', progress: 40})).status, 409);

  const {id} = await seedRun(env);
  assert.equal((await signedPost(env, {runId: id, status: 'running', progress: 40})).status, 200);
  assert.equal((await signedPost(env, {runId: id, status: 'done', r2Key: 'videos/missing.mp4', bytes: 4, sha256: '0'.repeat(64)})).status, 409);
  const mp4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  const sha = await sha256(mp4);
  const put = (sig, h = sha) => call(env, `/api/runner/upload?runId=${id}`, {method: 'PUT', raw: mp4, headers: {'x-sha256': h, 'x-signature': sig}});
  assert.equal((await put(await sign('cb-secret', `upload:${id}:${sha}`))).status, 200);
  assert.equal((await signedPost(env, {runId: id, status: 'done', r2Key: `videos/${id}.mp4`, bytes: mp4.length, sha256: sha, renderSeconds: 9, probe: probeFor()})).status, 200);
  const v = await call(env, `/api/runs/${id}/video`, {cookie});
  assert.equal(v.status, 200);
  assert.equal(v.headers.get('content-type'), 'video/mp4');
  const d = await (await call(env, `/api/runs/${id}`, {cookie})).json();
  assert.equal(d.run.status, 'done');
  assert.ok(d.events.length >= 3);
});

test('callback replay: ts is required, an old ts is refused, and a finished run cannot finish twice', async () => {
  const env = mkEnv();
  const {id} = await seedRun(env);
  const noTs = JSON.stringify({runId: id, status: 'running', progress: 5});
  assert.equal((await call(env, '/api/render-callback', {method: 'POST', raw: noTs, headers: {'x-signature': await sign('cb-secret', noTs)}})).status, 400);
  const old = JSON.stringify({runId: id, ts: Date.now() - 3600_000, status: 'running', progress: 5});
  const stale = await call(env, '/api/render-callback', {method: 'POST', raw: old, headers: {'x-signature': await sign('cb-secret', old)}});
  assert.equal(stale.status, 400);
  assert.equal((await stale.json()).code, 'STALE_CALLBACK');

  const mp4 = new Uint8Array([1, 2, 3, 4]);
  const sha = await sha256(mp4);
  await call(env, `/api/runner/upload?runId=${id}`, {method: 'PUT', raw: mp4, headers: {'x-sha256': sha, 'x-signature': await sign('cb-secret', `upload:${id}:${sha}`)}});
  assert.equal((await signedPost(env, {runId: id, status: 'done', r2Key: `videos/${id}.mp4`, bytes: 4, sha256: sha, probe: probeFor()})).status, 200);
  assert.equal((await signedPost(env, {runId: id, status: 'done', r2Key: `videos/${id}.mp4`, bytes: 4, sha256: sha, probe: probeFor()})).status, 409);
});

test('a run that is still queued cannot report progress', async () => {
  const env = mkEnv();
  const {id} = await seedRun(env, 'queued');
  assert.equal((await signedPost(env, {runId: id, status: 'running', progress: 5})).status, 409);
});

test('one active render: a second request is refused while a run is active', async () => {
  const env = mkEnv();
  const {project} = await (await call(env, '/api/projects', {method: 'POST', body: {timeline: TL}})).json();
  await seedRun(env, 'running');
  const r = await call(env, `/api/projects/${project.id}/render`, {method: 'POST', body: {}});
  assert.equal(r.status, 409);
  const body = await r.json();
  assert.equal(body.code, 'RENDER_ACTIVE');
  assert.ok(body.activeRun);
});

test('caps: duration, scene count and the daily limit are enforced server-side', async () => {
  const env = mkEnv({MAX_DURATION_SEC: '5'});
  const {project} = await (await call(env, '/api/projects', {method: 'POST', body: {timeline: TL}})).json();
  const long = await call(env, `/api/projects/${project.id}/render`, {method: 'POST', body: {}});
  assert.equal(long.status, 422);
  assert.equal((await long.json()).code, 'TOO_LONG');

  const scenes = mkEnv({MAX_SCENES: '1'});
  const p2 = (await (await call(scenes, '/api/projects', {method: 'POST', body: {timeline: TL}})).json()).project;
  const many = await call(scenes, `/api/projects/${p2.id}/render`, {method: 'POST', body: {}});
  assert.equal(many.status, 422);
  assert.equal((await many.json()).code, 'TOO_MANY_SCENES');

  const daily = mkEnv({MAX_DAILY_RENDERS: '1'});
  const p3 = (await (await call(daily, '/api/projects', {method: 'POST', body: {timeline: TL}})).json()).project;
  assert.equal((await call(daily, `/api/projects/${p3.id}/render`, {method: 'POST', body: {}})).status, 202);
  const second = await call(daily, `/api/projects/${p3.id}/render`, {method: 'POST', body: {}});
  assert.equal(second.status, 429);
  assert.equal((await second.json()).code, 'DAILY_CAP');
});

test('kill switch stops new renders and says so', async () => {
  const env = mkEnv({RENDER_KILL_SWITCH: 'true'});
  const {project} = await (await call(env, '/api/projects', {method: 'POST', body: {timeline: TL}})).json();
  const r = await call(env, `/api/projects/${project.id}/render`, {method: 'POST', body: {}});
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, 'KILL_SWITCH');
  assert.equal((await (await call(env, '/api/health')).json()).caps.killSwitch, true);
});

test('upload: only while dispatched, only once, and never over the size cap', async () => {
  const env = mkEnv();
  const failed = await seedRun(env, 'failed');
  const mp4 = new Uint8Array([1, 2, 3, 4]);
  const sha = await sha256(mp4);
  // a run that never dispatched takes no upload, even with a valid signature
  const failedSig = await sign('cb-secret', `upload:${failed.id}:${sha}`);
  assert.equal((await call(env, `/api/runner/upload?runId=${failed.id}`, {method: 'PUT', raw: mp4, headers: {'x-sha256': sha, 'x-signature': failedSig}})).status, 409);

  const {id} = await seedRun(env);
  const good = await call(env, `/api/runner/upload?runId=${id}`, {method: 'PUT', raw: mp4, headers: {'x-sha256': sha, 'x-signature': await sign('cb-secret', `upload:${id}:${sha}`)}});
  assert.equal(good.status, 200);
  const again = await call(env, `/api/runner/upload?runId=${id}`, {method: 'PUT', raw: mp4, headers: {'x-sha256': sha, 'x-signature': await sign('cb-secret', `upload:${id}:${sha}`)}});
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, 'ALREADY_UPLOADED');

  const small = mkEnv({MAX_OUTPUT_BYTES: '4'});
  const big = await seedRun(small);
  const bytes = new Uint8Array(8);
  const bigSha = await sha256(bytes);
  const over = await call(small, `/api/runner/upload?runId=${big.id}`, {method: 'PUT', raw: bytes, headers: {'x-sha256': bigSha, 'x-signature': await sign('cb-secret', `upload:${big.id}:${bigSha}`)}});
  assert.equal(over.status, 413);
  assert.equal((await over.json()).code, 'TOO_BIG');
  assert.equal(small.BUCKET._m.has(`videos/${big.id}.mp4`), false);
});

test('image upload is stored in R2; image scenes are refused until the renderer can draw them', async () => {
  const env = mkEnv();
  const fd = new FormData();
  fd.append('file', new File([new Uint8Array([137, 80, 78, 71])], 'pic.png', {type: 'image/png'}));
  const up = await call(env, '/api/assets', {method: 'POST', raw: fd});
  assert.equal(up.status, 201);
  const {asset} = await up.json();
  assert.ok(env.BUCKET._m.has(asset.key));
  const tl = structuredClone(TL); tl.scenes[0] = {id: 'a', type: 'image', durationSec: 3, assetId: asset.id};
  const r = await call(env, '/api/projects', {method: 'POST', body: {timeline: tl}});
  assert.equal(r.status, 422);
});

test('runner flow: signed snapshot fetch with its hash, signed upload through the Worker, then done callback', async () => {
  const env = mkEnv();
  const {id} = await seedRun(env);
  assert.equal((await call(env, `/api/runner/snapshot?runId=${id}`, {headers: {'x-signature': 'bad'}})).status, 401);
  const s = await call(env, `/api/runner/snapshot?runId=${id}`, {headers: {'x-signature': await sign('cb-secret', `snapshot:${id}`)}});
  assert.equal(s.status, 200);
  const headerHash = s.headers.get('x-snapshot-sha256');
  const bytes = new Uint8Array(await s.arrayBuffer());
  assert.equal(await sha256(bytes), headerHash); // the runner can prove it read our snapshot
  assert.equal(JSON.parse(new TextDecoder().decode(bytes)).runId, id);
});

test('setup report reads real presence and never leaks values', async () => {
  const bare = {DB: {}, BUCKET: {}};
  // a closed gate refuses /api/setup itself, so the empty case reads the report directly
  assert.equal((await call(bare, '/api/setup')).status, 503);
  const r1 = setupReport(bare);
  assert.equal(r1.ready, false);
  assert.equal(r1.items.find((i) => i.id === 'github').status, 'missing');
  assert.equal(r1.items.find((i) => i.id === 'render-gate').status, 'missing');
  assert.equal(r1.items.find((i) => i.id === 'password').status, 'optional-not-set');
  const full = {...bare, CALLBACK_SECRET: 'sss-secret-value', GITHUB_TOKEN: 'ghp_x', RENDER_REPO: 'a/b', RENDER_WORKFLOW: 'render.yml', APP_PASSWORD: 'pw-secret-value-long-enough', SESSION_SECRET: 'sess-secret-value'};
  const raw = await (await call(full, '/api/setup', {headers: {'x-app-password': 'pw-secret-value-long-enough'}})).text();
  assert.equal(JSON.parse(raw).ready, true);
  assert.equal(JSON.parse(raw).renderReady, true);
  assert.ok(!raw.includes('sss-secret-value') && !raw.includes('ghp_x') && !raw.includes('pw-secret-value-long-enough') && !raw.includes('sess-secret-value'));
});

test('health is open even when gated, and says whether the gate is on', async () => {
  const env = mkEnv({APP_PASSWORD: 'x'});
  const h = await (await call(env, '/api/health')).json();
  assert.equal(h.gate, true);
  assert.equal(h.caps.killSwitch, false);
});

test('node registry is served and honest about the V1 target', async () => {
  const env = mkEnv();
  const cookie = await login(env);
  const n = await (await call(env, '/api/nodes', {cookie})).json();
  assert.equal(n.v1Target, 15);
  assert.ok(n.shipped < n.v1Target);
});

test('retention cleanup deletes old runs and their objects, and never touches an active one', async () => {
  const env = mkEnv();
  const old = await seedRun(env, 'done', {ageMs: 40 * 86400 * 1000});
  const active = await seedRun(env, 'running', {ageMs: 40 * 86400 * 1000});
  await env.BUCKET.put(`videos/${old.id}.mp4`, new Uint8Array([9, 9]), {});
  await env.DB.prepare('UPDATE runs SET video_key = ? WHERE id = ?').bind(`videos/${old.id}.mp4`, old.id).run();
  const out = await cleanup(env, {days: 30});
  assert.equal(out.runsDeleted, 1);
  assert.equal(env.BUCKET._m.has(`videos/${old.id}.mp4`), false);
  assert.equal(env.BUCKET._m.has(`snapshots/${old.id}.json`), false);
  assert.ok(env.BUCKET._m.has(`snapshots/${active.id}.json`));
  const left = await (await call(env, '/api/runs')).json();
  assert.equal(left.runs.length, 1);
  assert.equal(left.runs[0].id, active.id);
});

test('a runner that is not GitHub Actions claims the next queued run, exactly once', async () => {
  const env = mkEnv();
  const {id} = await seedRun(env, 'queued');
  const claim = (ts, sig) => call(env, '/api/runner/claim', {method: 'POST', headers: {'x-ts': String(ts), 'x-signature': sig}});
  const t = Date.now();
  assert.equal((await claim(t, 'bad')).status, 401);
  assert.equal((await claim(0, await sign('cb-secret', 'claim:0'))).status, 400);
  const ok = await claim(t, await sign('cb-secret', `claim:${t}`));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).run.id, id);
  const second = await claim(t, await sign('cb-secret', `claim:${t}`));
  assert.equal((await second.json()).run, null); // nothing left to take
  const run = await (await call(env, `/api/runs/${id}`)).json();
  assert.equal(run.run.status, 'dispatched');
  assert.equal(run.run.dispatch, 'claimed-by-runner');
});

test('asset upload: type allowlist, size cap, storage ceiling, and safe serving headers', async () => {
  const env = mkEnv();
  const form = (name, type, bytes) => { const fd = new FormData(); fd.append('file', new File([new Uint8Array(bytes)], name, {type})); return fd; };

  const html = await call(env, '/api/assets', {method: 'POST', raw: form('x.html', 'text/html', [60, 104, 116, 109, 108, 62])});
  assert.equal(html.status, 415);
  assert.equal((await html.json()).code, 'BAD_TYPE');

  const svg = await call(env, '/api/assets', {method: 'POST', raw: form('x.svg', 'image/svg+xml', [60, 115, 118, 103, 62])});
  assert.equal(svg.status, 415);

  const okPng = await call(env, '/api/assets', {method: 'POST', raw: form('p.png', 'image/png', [137, 80, 78, 71])});
  assert.equal(okPng.status, 201);
  const {asset} = await okPng.json();
  const served = await call(env, `/api/assets/${asset.id}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
  assert.match(served.headers.get('content-disposition') || '', /^inline; filename="/);

  const small = mkEnv({MAX_ASSET_BYTES: '4'});
  assert.equal((await call(small, '/api/assets', {method: 'POST', raw: form('big.png', 'image/png', new Array(8).fill(1))})).status, 413);

  const full = mkEnv({MAX_STORAGE_BYTES: '4'});
  const ceiling = await call(full, '/api/assets', {method: 'POST', raw: form('p.png', 'image/png', new Array(8).fill(1))});
  assert.equal(ceiling.status, 507);
  assert.equal((await ceiling.json()).code, 'STORAGE_FULL');
});

test('cancel: an in-flight run can be cancelled, a finished one cannot', async () => {
  const env = mkEnv();
  const live = await seedRun(env, 'running');
  const c = await call(env, `/api/runs/${live.id}/cancel`, {method: 'POST'});
  assert.equal(c.status, 200);
  const after = await (await call(env, `/api/runs/${live.id}`)).json();
  assert.equal(after.run.status, 'failed');
  assert.equal(after.run.error_code, 'CANCELLED');
  const again = await call(env, `/api/runs/${live.id}/cancel`, {method: 'POST'});
  assert.equal(again.status, 409);
});

test('stale reaper: an abandoned active run fails and frees the slot, a fresh one is left alone', async () => {
  const env = mkEnv();
  const old = await seedRun(env, 'running', {ageMs: 60 * 60 * 1000});
  const fresh = await seedRun(env, 'running');
  const staleQueued = await seedRun(env, 'queued', {ageMs: 3 * 60 * 60 * 1000});
  const out = await reapStale(env, {activeMinutes: 45, queuedMinutes: 120});
  assert.deepEqual(out.failed, [old.id]);
  assert.deepEqual(out.queuedFailed, [staleQueued.id]);
  const freshRun = await (await call(env, `/api/runs/${fresh.id}`)).json();
  assert.equal(freshRun.run.status, 'running');
  const oldRun = await (await call(env, `/api/runs/${old.id}`)).json();
  assert.equal(oldRun.run.status, 'failed');
  assert.equal(oldRun.run.error_code, 'STALE');
});

test('kill switch drains queued runs, and the maintenance route reaps and cleans', async () => {
  const env = mkEnv({RENDER_KILL_SWITCH: 'true'});
  const q = await seedRun(env, 'queued');
  const m = await call(env, '/api/maintenance/cleanup', {method: 'POST'});
  assert.equal(m.status, 200);
  const body = await m.json();
  assert.equal(body.killSwitch.failed, 1);
  const after = await (await call(env, `/api/runs/${q.id}`)).json();
  assert.equal(after.run.status, 'failed');
  assert.equal(after.run.error_code, 'KILL_SWITCH');
  assert.ok(body.cleanup && typeof body.cleanup.runsDeleted === 'number');
});

test('dispatch body carries exactly the inputs render.yml declares', async () => {
  const yml = readFileSync(new URL('../../.github/workflows/render.yml', import.meta.url), 'utf8');
  const declared = [...yml.matchAll(/^ {6}([a-z_][a-z0-9_]*):$/gm)].map((m) => m[1]);
  assert.deepEqual(declared.sort(), ['ratio', 'run_id']);

  const env = mkEnv({GITHUB_TOKEN: 'ghp_fake', RENDER_REPO: 'me/repo', RENDER_WORKFLOW: 'render.yml'});
  const {project} = await (await call(env, '/api/projects', {method: 'POST', body: {timeline: TL}})).json();
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { seen.push({url: String(url), body: JSON.parse(init.body)}); return new Response('{}', {status: 204}); };
  try {
    const r = await call(env, `/api/projects/${project.id}/render`, {method: 'POST', body: {ratio: '16x9'}});
    assert.equal(r.status, 202);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(seen.length, 1);
  assert.match(seen[0].url, /actions\/workflows\/render\.yml\/dispatches$/);
  assert.deepEqual(Object.keys(seen[0].body.inputs).sort(), declared.sort());
  assert.equal(seen[0].body.inputs.ratio, '16x9');
  assert.match(seen[0].body.inputs.run_id, /^run-/);
});

test('reaper uses updated_at: an old run with a recent progress update is not reaped', async () => {
  const env = mkEnv();
  const live = await seedRun(env, 'running', {ageMs: 60 * 60 * 1000});
  await env.DB.prepare('UPDATE runs SET updated_at = ? WHERE id = ?').bind(new Date().toISOString(), live.id).run();
  const out = await reapStale(env, {activeMinutes: 45, queuedMinutes: 120});
  assert.deepEqual(out.failed, []);
});

test('cancel clears video_key and bytes with the status change', async () => {
  const env = mkEnv();
  const live = await seedRun(env, 'running');
  await env.BUCKET.put(`videos/${live.id}.mp4`, new Uint8Array([1]), {});
  await env.DB.prepare('UPDATE runs SET video_key = ?, bytes = 1 WHERE id = ?').bind(`videos/${live.id}.mp4`, live.id).run();
  await call(env, `/api/runs/${live.id}/cancel`, {method: 'POST'});
  const r = (await (await call(env, `/api/runs/${live.id}`)).json()).run;
  assert.equal(r.video_key, null);
  assert.equal(r.bytes, null);
  assert.equal(env.BUCKET._m.has(`videos/${live.id}.mp4`), false);
});

test('node registry lists the 15 flat pipeline ids and counts only tested nodes as shipped', async () => {
  const env = mkEnv();
  const cookie = await login(env);
  const n = await (await call(env, '/api/nodes', {cookie})).json();
  assert.equal(n.pipeline.length, 15);
  assert.ok(n.pipeline.every((p) => /^[a-z]+(-[a-z]+)*$/.test(p.id) && p.purpose));
  assert.equal(n.shipped, 5);
  assert.deepEqual(n.nodes.map((x) => x.id), ['scene.title', 'scene.text', 'scene.outro', 'image.still', 'audio.track']);
  assert.equal(n.pipeline.filter((p) => p.status === 'registered').length >= 1, true);
  assert.equal(n.tested, 0);
  assert.ok(n.nodes.every((x) => x.tested === false));
});

// ---- browser sessions: signed cookie, Origin check on writes
const pwEnv = () => ({DB: makeDB(), BUCKET: makeBucket(), CALLBACK_SECRET: 'cb-secret', APP_PASSWORD: 'shared-pw'});
const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];

test('login sets a signed HttpOnly Secure SameSite=Strict cookie and never puts it in the body', async () => {
  const env = pwEnv();
  const r = await call(env, '/api/login', {method: 'POST', body: {password: 'shared-pw'}});
  assert.equal(r.status, 200);
  const sc = r.headers.get('set-cookie');
  assert.match(sc, /^mj_session=/);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/', 'Max-Age=604800']) assert.ok(sc.includes(flag), `cookie has ${flag}`);
  const raw = await r.text();
  assert.ok(!raw.includes(cookieOf(r).split('=')[1]), 'the body does not carry the session');
  assert.ok(!raw.includes('shared-pw'));
  // a wrong or empty password gets no cookie
  for (const body of [{password: 'nope'}, {password: ''}, {}, {password: 5}]) {
    const bad = await call(env, '/api/login', {method: 'POST', body});
    assert.equal(bad.status, 401);
    assert.equal(bad.headers.get('set-cookie'), null);
  }
});

test('the cookie authenticates reads; writes on a cookie need this site as Origin; the password header needs no Origin', async () => {
  const env = pwEnv();
  const cookie = cookieOf(await call(env, '/api/login', {method: 'POST', body: {password: 'shared-pw'}}));
  assert.equal((await call(env, '/api/projects', {cookie})).status, 200);
  assert.equal((await call(env, '/api/session', {cookie})).status, 200);
  assert.equal((await (await call(env, '/api/session', {cookie})).json()).signedIn, true);
  assert.equal((await (await call(env, '/api/session')).json()).signedIn, false);
  const write = (headers) => call(env, '/api/projects', {method: 'POST', cookie, body: {timeline: TL}, headers});
  const none = await write({});
  assert.equal(none.status, 403);
  assert.equal((await none.json()).code, 'ORIGIN_MISMATCH');
  assert.equal((await write({origin: 'https://evil.example'})).status, 403, 'a foreign Origin is refused');
  assert.equal((await write({origin: BASE})).status, 201, 'this site as Origin is accepted');
  // CLI / runner style: header password, no cookie, no Origin
  const cli = await call(env, '/api/projects', {method: 'POST', body: {timeline: TL}, headers: {'x-app-password': 'shared-pw'}});
  assert.equal(cli.status, 201);
  // no cookie and no header
  assert.equal((await call(env, '/api/projects')).status, 401);
});

test('a tampered, expired or re-keyed cookie is not a session; logout clears it', async () => {
  const env = pwEnv();
  const good = await issueSession(env);
  assert.equal(await validSession(env, good), true);
  assert.equal(await validSession(env, good.slice(0, -2) + 'ff'), false, 'a changed signature fails');
  const [t, sig] = good.split('.');
  assert.equal(await validSession(env, `${(parseInt(t, 36) + 1).toString(36)}.${sig}`), false, 'a changed time fails');
  const old = await issueSession(env, Date.now() - SESSION_TTL_MS - 1000);
  assert.equal(await validSession(env, old), false, 'older than seven days is not a session');
  assert.equal(await validSession({...env, APP_PASSWORD: 'other-pw'}, good), false, 'changing the password signs everyone out');
  assert.equal(await validSession({...env, APP_PASSWORD: ''}, good), false);
  assert.equal((await call(env, '/api/projects', {cookie: `mj_session=${old}`})).status, 401);
  const out = await call(env, '/api/logout', {method: 'POST', cookie: `mj_session=${good}`});
  assert.equal(out.status, 200);
  assert.match(out.headers.get('set-cookie'), /Max-Age=0/);
});

test('login from a foreign Origin is refused, and a closed gate refuses login too', async () => {
  const env = pwEnv();
  const r = await call(env, '/api/login', {method: 'POST', body: {password: 'shared-pw'}, headers: {origin: 'https://evil.example'}});
  assert.equal(r.status, 403);
  assert.equal(r.headers.get('set-cookie'), null);
  const closed = {DB: makeDB(), BUCKET: makeBucket(), CALLBACK_SECRET: 'cb-secret'};
  assert.equal((await call(closed, '/api/login', {method: 'POST', body: {password: 'x'}})).status, 503);
});

// ---- retention: an orphan snapshot may be a render being created right now
async function seedSnapshot(env, ageMs) {
  const prj = `prj-${crypto.randomUUID()}`;
  const snp = `snp-${crypto.randomUUID()}`;
  const key = `snapshots/${snp}.json`;
  const ts = new Date(Date.now() - ageMs).toISOString();
  await env.DB.prepare('INSERT INTO projects (id, name, timeline, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(prj, 'p', JSON.stringify(TL), ts, ts).run();
  await env.BUCKET.put(key, new Uint8Array([1, 2, 3]), {});
  await env.DB.prepare('INSERT INTO snapshots (id, project_id, r2_key, sha256, created_at) VALUES (?, ?, ?, ?, ?)').bind(snp, prj, key, 'x', ts).run();
  return {prj, snp, key};
}

test('retention keeps a fresh orphan snapshot (a render being created) and removes an old one', async () => {
  const env = mkEnv();
  const fresh = await seedSnapshot(env, 60 * 1000);
  const stale = await seedSnapshot(env, 2 * 3600 * 1000);
  const out = await cleanup(env, {days: 30});
  assert.equal(out.snapshotsDeleted, 1);
  assert.ok(env.BUCKET._m.has(fresh.key), 'a one-minute-old snapshot is not an orphan yet');
  assert.ok(!env.BUCKET._m.has(stale.key), 'a two-hour-old orphan is deleted');
  assert.ok(await env.DB.prepare('SELECT id FROM snapshots WHERE id = ?').bind(fresh.snp).first());
  assert.equal(await env.DB.prepare('SELECT id FROM snapshots WHERE id = ?').bind(stale.snp).first(), null);
});

test('retention re-checks before deleting: a run that claims the snapshot after the scan keeps it', async () => {
  const env = mkEnv();
  const s = await seedSnapshot(env, 2 * 3600 * 1000);
  const real = env.DB;
  // after the orphan scan returns, a run is created on that snapshot (the race)
  env.DB = {prepare: (sql) => {
    const st = real.prepare(sql);
    if (!/FROM snapshots s WHERE/.test(sql)) return st;
    return {bind: (...a) => { const b = st.bind(...a); return {all: async () => {
      const r = await b.all();
      const ts = new Date().toISOString();
      await real.prepare('INSERT INTO runs (id, project_id, snapshot_id, status, ratio, progress, dispatch, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)')
        .bind(`run-${crypto.randomUUID()}`, s.prj, s.snp, 'queued', '9x16', 'pending', ts, ts).run();
      return r;
    }}; }};
  }};
  const out = await cleanup(env, {days: 30});
  assert.equal(out.snapshotsDeleted, 0, 'nothing deleted');
  assert.ok(env.BUCKET._m.has(s.key), 'the object is still there');
  assert.ok(await real.prepare('SELECT id FROM snapshots WHERE id = ?').bind(s.snp).first(), 'and so is the row');
});

// ---- runner heartbeat: the editor can say "runner offline"
test('runner heartbeat: signed and fresh only; health shows never, online, then offline', async () => {
  const env = mkEnv({RENDER_MODE: 'runner'});
  const health = async () => (await (await call(env, '/api/health')).json());
  let h = await health();
  assert.equal(h.mode, 'runner');
  assert.deepEqual([h.runner.online, h.runner.lastSeenAt], [false, null], 'no ping yet: never seen');
  const ping = (ts, sig) => call(env, '/api/runner/heartbeat', {method: 'POST', headers: {'x-ts': String(ts), 'x-signature': sig}});
  const t = Date.now();
  assert.equal((await ping(t, 'bad')).status, 401, 'unsigned ping refused');
  assert.equal((await ping(0, await sign('cb-secret', 'heartbeat:0'))).status, 400, 'a missing or old time is refused');
  assert.equal((await ping(t, await sign('wrong-secret', `heartbeat:${t}`))).status, 401);
  assert.equal((await ping(t, await sign('cb-secret', `claim:${t}`))).status, 401, 'a claim signature is not a heartbeat signature');
  assert.equal((await health()).runner.online, false, 'refused pings change nothing');
  assert.equal((await ping(t, await sign('cb-secret', `heartbeat:${t}`))).status, 200);
  h = await health();
  assert.equal(h.runner.online, true);
  assert.ok(h.runner.lastSeenAt);
  // 2 minutes later with no ping: offline, with the last time it was seen
  await env.DB.prepare('UPDATE runner_heartbeat SET seen_at = ? WHERE id = 1').bind(new Date(Date.now() - 120000).toISOString()).run();
  h = await health();
  assert.equal(h.runner.online, false);
  assert.ok(h.runner.lastSeenAt, 'the last time it was seen is still reported');
  // a claim counts as a sign of life too
  await env.DB.prepare('UPDATE runner_heartbeat SET seen_at = ? WHERE id = 1').bind(new Date(Date.now() - 120000).toISOString()).run();
  const t2 = Date.now();
  await call(env, '/api/runner/claim', {method: 'POST', headers: {'x-ts': String(t2), 'x-signature': await sign('cb-secret', `claim:${t2}`)}});
  assert.equal((await health()).runner.online, true);
});

test('runner heartbeat works on a closed gate, and actions mode reports no runner', async () => {
  const closed = {DB: makeDB(), BUCKET: makeBucket(), CALLBACK_SECRET: 'cb-secret', RENDER_MODE: 'runner'};
  const t = Date.now();
  const r = await call(closed, '/api/runner/heartbeat', {method: 'POST', headers: {'x-ts': String(t), 'x-signature': await sign('cb-secret', `heartbeat:${t}`)}});
  assert.equal(r.status, 200, 'the signed runner route does not use the gate');
  const actions = mkEnv();
  assert.equal((await (await call(actions, '/api/health')).json()).runner, null);
});

test('login refuses cross-site browser requests but still works from curl; setup warns about weak passwords and a missing SESSION_SECRET', async () => {
  const env = pwEnv();
  const cross = await call(env, '/api/login', {method: 'POST', body: {password: 'shared-pw'}, headers: {'sec-fetch-site': 'cross-site'}});
  assert.equal(cross.status, 403);
  assert.equal((await cross.json()).code, 'CROSS_SITE');
  assert.equal(cross.headers.get('set-cookie'), null);
  assert.equal((await call(env, '/api/login', {method: 'POST', body: {password: 'shared-pw'}, headers: {'sec-fetch-site': 'same-origin', origin: BASE}})).status, 200);
  assert.equal((await call(env, '/api/login', {method: 'POST', body: {password: 'shared-pw'}})).status, 200, 'curl: no Origin, no Sec-Fetch-Site');
  const short = setupReport({DB: {}, BUCKET: {}, CALLBACK_SECRET: 'c', APP_PASSWORD: 'short-pw'});
  assert.equal(short.items.find((i) => i.id === 'password').status, 'weak');
  assert.equal(short.ready, false);
  assert.ok(short.warnings.some((w) => /shorter than 16/.test(w)));
  const noSecret = setupReport({DB: {}, BUCKET: {}, CALLBACK_SECRET: 'c', APP_PASSWORD: 'a-long-enough-password'});
  assert.ok(noSecret.warnings.some((w) => /SESSION_SECRET is not set/.test(w)), 'a missing SESSION_SECRET is warned about');
  const ok = setupReport({DB: {}, BUCKET: {}, CALLBACK_SECRET: 'c', APP_PASSWORD: 'a-long-enough-password', SESSION_SECRET: 's'});
  assert.ok(!ok.warnings.some((w) => /SESSION_SECRET|shorter/.test(w)));
});

test('setup says to run the schema update when the database is missing runner_heartbeat', async () => {
  const env = mkEnv({APP_PASSWORD: 'a-long-enough-password', SESSION_SECRET: 's', RENDER_MODE: 'runner'});
  const hdr = {'x-app-password': 'a-long-enough-password'};
  let body = await (await call(env, '/api/setup', {headers: hdr})).json();
  assert.equal(body.items.find((i) => i.id === 'schema').status, 'set', 'a fresh schema has the table');
  assert.ok(!body.warnings.some((w) => /schema update/.test(w)));
  await env.DB.prepare('DROP TABLE runner_heartbeat').run();
  body = await (await call(env, '/api/setup', {headers: hdr})).json();
  assert.equal(body.items.find((i) => i.id === 'schema').status, 'missing');
  assert.ok(body.warnings.some((w) => /schema update/.test(w)), 'the warning names the schema update');
  const h = await (await call(env, '/api/health')).json();
  assert.equal(h.runner.online, false);
});

// ---- the Worker serves the editor UI from its own origin
const fakeAssets = () => {
  const seen = [];
  return {
    seen,
    fetch: async (req) => {
      const u = new URL(req.url);
      seen.push(u.pathname);
      return new Response(`static:${u.pathname}`, {status: 200, headers: {'content-type': 'text/html'}});
    },
  };
};

test('the Worker serves the editor, sends a signed-out visitor to the login page, and leaves assets open', async () => {
  const env = {...pwEnv(), ASSETS: fakeAssets()};
  const page = await call(env, '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /static:\/login\.html/, 'a signed-out page request gets the login page');
  assert.ok(env.ASSETS.seen.includes('/login.html'));
  const login = await call(env, '/login.html');
  assert.equal(login.status, 200, 'the login page itself is always served');
  const asset = await call(env, '/app.js');
  assert.equal(asset.status, 200, 'assets are not gated: they hold no data');
  const cookie = cookieOf(await call(env, '/api/login', {method: 'POST', body: {password: 'shared-pw'}}));
  const signedIn = await call(env, '/', {cookie});
  assert.match(await signedIn.text(), /static:\//, 'signed in: the real page is served');
  assert.ok(!env.ASSETS.seen.slice(-1)[0].includes('login'), `signed in serves the page itself (${env.ASSETS.seen.slice(-1)[0]})`);
  assert.equal((await call(env, '/api/projects')).status, 401);
  assert.equal((await call(env, '/api/projects', {cookie})).status, 200);
});

test('a closed gate refuses pages too; a deployment with no bundled editor says how to add one', async () => {
  const closed = {DB: makeDB(), BUCKET: makeBucket(), CALLBACK_SECRET: 'c', ASSETS: fakeAssets()};
  const r = await call(closed, '/');
  assert.equal(r.status, 503);
  assert.equal((await r.json()).code, 'GATE_REQUIRED');
  const noAssets = pwEnv();
  const n = await call(noAssets, '/');
  assert.equal(n.status, 404);
  assert.match((await n.json()).error, /\[assets\]/);
  const openEnv = {DB: makeDB(), BUCKET: makeBucket(), CALLBACK_SECRET: 'c', ALLOW_OPEN: 'true', ASSETS: fakeAssets()};
  assert.equal((await call(openEnv, '/')).status, 200, 'open mode serves the editor');
});

// ---- the viewer page is UI only: no project data, no API call that skips auth
test('editor/public/viewer holds only UI code: no embedded project data, no unauthenticated API', async () => {
  const {readFileSync, readdirSync} = await import('node:fs');
  const dir = new URL('../../editor/public/viewer/', import.meta.url);
  const files = readdirSync(dir).filter((f) => !f.startsWith('.'));
  assert.deepEqual(files.sort(), ['index.html'], `only the page itself (${files})`);
  const html = readFileSync(new URL('index.html', dir), 'utf8');
  const calls = [...html.matchAll(/fetch\(([^)]*)\)/g)].map((m) => m[1].trim());
  assert.deepEqual(calls, ["'/api/viewer/state', {cache: 'no-store'}"], 'one API call, and it is the viewer endpoint');
  // the page reads the project from the response; it must not carry one itself
  assert.ok(!/scenes\s*:\s*\[\s*\{/.test(html), 'no literal scene array is embedded');
  assert.ok(!/<script[^>]*application\/json/.test(html), 'no JSON data block');
  assert.ok(!/data:[a-z]+\/[a-z]+;base64,[A-Za-z0-9+/]{200,}/.test(html), 'no embedded media');
  assert.ok(!/localStorage|sessionStorage|document\.cookie/.test(html), 'the page stores nothing');
  assert.ok(!/https?:\/\//.test(html.replace(/https?:\/\/www\.w3\.org[^"']*/g, '')), 'no third-party requests');
});

// ---- the Worker refuses to call a run done when the file is not what was asked for
test('done is refused when the probe disagrees with the timeline, and the run is failed honestly', async () => {
  const env = mkEnv();
  const id = (await seedRun(env, 'dispatched')).id;
  const bytes = new Uint8Array([1, 2, 3, 4]);
  await env.BUCKET.put(`videos/${id}.mp4`, bytes, {});
  const sha = await sha256(bytes);
  await env.DB.prepare('UPDATE runs SET video_key = ?, video_sha256 = ? WHERE id = ?').bind(`videos/${id}.mp4`, sha, id).run();
  const done = (probe) => signedPost(env, {runId: id, status: 'done', r2Key: `videos/${id}.mp4`, bytes: bytes.length, sha256: sha, probe});
  const noProbe = await done(undefined);
  assert.equal(noProbe.status, 409);
  assert.equal((await noProbe.json()).code, 'OUTPUT_MISMATCH');
  const row = await env.DB.prepare('SELECT status, error_code, error_message FROM runs WHERE id = ?').bind(id).first();
  assert.equal(row.status, 'failed');
  assert.equal(row.error_code, 'OUTPUT_MISMATCH');
  assert.match(row.error_message, /PROBE_MISSING/);
  assert.equal(env.BUCKET._m.has(`videos/${id}.mp4`), false, 'the bad file is removed from R2');
  const ev = await env.DB.prepare("SELECT kind FROM events WHERE run_id = ? AND kind = 'run.output_mismatch'").bind(id).first();
  assert.ok(ev, 'the mismatch is recorded as an event');
});

test('a probe with the wrong duration or the wrong size is refused too', async () => {
  for (const [name, probe] of [['duration', {...probeFor(), durationSec: 99}], ['dimensions', {...probeFor(), video: {...probeFor().video, width: 1920, height: 1080}}]]) {
    const env = mkEnv();
    const id = (await seedRun(env, 'dispatched')).id;
    const bytes = new Uint8Array([9, 9]);
    await env.BUCKET.put(`videos/${id}.mp4`, bytes, {});
    const sha = await sha256(bytes);
    await env.DB.prepare('UPDATE runs SET video_key = ?, video_sha256 = ? WHERE id = ?').bind(`videos/${id}.mp4`, sha, id).run();
    const r = await signedPost(env, {runId: id, status: 'done', r2Key: `videos/${id}.mp4`, bytes: bytes.length, sha256: sha, probe});
    assert.equal(r.status, 409, name);
    const body = await r.json();
    assert.equal(body.code, 'OUTPUT_MISMATCH');
    assert.ok(body.problems.some((p) => p.code === (name === 'duration' ? 'DURATION_MISMATCH' : 'DIMENSIONS_MISMATCH')), name);
  }
});


// ---- a timeline with a tts-piper voice: the Worker cannot know how long the WAV turned out, so the
// runner reports it, and the Worker still refuses a file with no audio or no report to check it against.
test('a voiced run is refused without the audio lengths or without an audio stream, and accepted when both are there', async () => {
  const voiced = {
    ...TL,
    scenes: [...TL.scenes, {id: 'v', type: 'text', durationSec: 2, text: 'سطر', audio: {kind: 'tts', text: 'جملة تُقرأ'}}],
  };
  const declared = voiced.scenes.reduce((a, s) => a + s.durationSec, 0);
  const audio = [{sceneId: 'v', audioSec: 2, finalSec: 2.35}];
  const expected = declared - 2 + 2.35;
  const probe = (over = {}) => ({
    durationSec: expected, sizeBytes: 4, formatName: 'mov,mp4',
    video: {codec: 'h264', width: 1080, height: 1920, fps: 30, frames: Math.round(expected * 30), durationSec: expected},
    audio: over.silent ? null : {codec: 'aac', channels: 1, sampleRate: 22050, durationSec: expected},
  });
  const stage = async (over = {}) => {
    const env = mkEnv();
    const {id} = await seedRun(env, 'dispatched', {timeline: voiced});
    const bytes = new Uint8Array([5, 6, 7]);
    await env.BUCKET.put(`videos/${id}.mp4`, bytes, {});
    const sha = await sha256(bytes);
    await env.DB.prepare('UPDATE runs SET video_key = ?, video_sha256 = ? WHERE id = ?').bind(`videos/${id}.mp4`, sha, id).run();
    const r = await signedPost(env, {runId: id, status: 'done', r2Key: `videos/${id}.mp4`, bytes: bytes.length, sha256: sha, probe: over.probe, audio: over.audio});
    return {r, env, id};
  };

  const noReport = await stage({probe: probe()});
  assert.equal(noReport.r.status, 409);
  assert.ok((await noReport.r.json()).problems.some((p) => p.code === 'AUDIO_REPORT_MISSING'), 'the runner must say what it rendered');

  const silent = await stage({probe: probe({silent: true}), audio});
  assert.equal(silent.r.status, 409);
  assert.ok((await silent.r.json()).problems.some((p) => p.code === 'AUDIO_MISSING'), 'a voiced timeline needs an audio stream');

  const ok = await stage({probe: probe(), audio});
  assert.equal(ok.r.status, 200, JSON.stringify(await ok.r.json()));
  const row = await ok.env.DB.prepare('SELECT status FROM runs WHERE id = ?').bind(ok.id).first();
  assert.equal(row.status, 'done');
  const ev = await ok.env.DB.prepare("SELECT detail FROM events WHERE run_id = ? AND kind = 'run.done'").bind(ok.id).first();
  assert.match(ev.detail, /"finalSec":2\.35/, 'the audio lengths are kept with the done event');
});
