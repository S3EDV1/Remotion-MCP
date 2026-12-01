import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.mjs';
import {sign} from '../src/hmac.mjs';
import {mkEnv} from './helpers.mjs';

const BASE = 'https://api.test';
const call = (env, path, {method = 'GET', body, cookie, headers = {}, raw} = {}) =>
  worker.fetch(new Request(BASE + path, {
    method, headers: {...(cookie ? {cookie} : {}), ...(body && !raw ? {'content-type': 'application/json'} : {}), ...headers},
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  }), env);

const login = async () => undefined; // no accounts: kept so tests read the same
import {readFileSync} from 'node:fs';
const TL = (() => { const t = JSON.parse(readFileSync(new URL('../../timelines/instinct-ar.json', import.meta.url), 'utf8')); t.scenes = t.scenes.slice(0, 2); t.scenes[0].text = 'مرحبا'; return t; })();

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
  const raw = JSON.stringify({runId: 'run-x', status: 'running'});
  const r = await call(env, '/api/render-callback', {method: 'POST', raw, headers: {'x-signature': await sign('cb-secret', raw)}});
  assert.equal(r.status, 404); // passed signature + gate, run simply does not exist
});

test('create project, render, reload: project and run history survive', async () => {
  const env = mkEnv();
  const cookie = await login(env);
  const c = await call(env, '/api/projects', {method: 'POST', cookie, body: {timeline: TL}});
  assert.equal(c.status, 201);
  const {project} = await c.json();
  const rr = await call(env, `/api/projects/${project.id}/render`, {method: 'POST', cookie, body: {ratio: '16x9'}});
  assert.equal(rr.status, 202);
  const {run} = await rr.json();
  assert.equal(run.status, 'queued');
  assert.match(run.dispatch, /not-dispatched/); // honest: no GitHub token configured
  const list = await (await call(env, '/api/runs', {cookie})).json();
  assert.equal(list.runs.length, 1);
  const got = await (await call(env, `/api/projects/${project.id}`, {cookie})).json();
  assert.equal(got.runs.length, 1);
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
  const post = async (obj, secret = 'cb-secret') => {
    const raw = JSON.stringify(obj);
    return call(env, '/api/render-callback', {method: 'POST', raw, headers: {'x-signature': await sign(secret, raw)}});
  };
  assert.equal((await post({runId: run.id, status: 'running', progress: 10}, 'wrong')).status, 401);
  assert.equal((await post({runId: run.id, status: 'done', r2Key: 'videos/missing.mp4'})).status, 409);
  assert.equal((await post({runId: run.id, status: 'running', progress: 40})).status, 200);
  await env.BUCKET.put(`videos/${run.id}.mp4`, new Uint8Array([0, 0, 0, 24]).buffer, {});
  assert.equal((await post({runId: run.id, status: 'done', r2Key: `videos/${run.id}.mp4`, bytes: 4, renderSeconds: 9})).status, 200);
  const v = await call(env, `/api/runs/${run.id}/video`, {cookie});
  assert.equal(v.status, 200);
  assert.equal(v.headers.get('content-type'), 'video/mp4');
  const d = await (await call(env, `/api/runs/${run.id}`, {cookie})).json();
  assert.equal(d.run.status, 'done');
  assert.ok(d.events.length >= 3);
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

test('runner flow: signed snapshot fetch, signed upload through the Worker, then done callback', async () => {
  const env = mkEnv();
  const {project} = await (await call(env, '/api/projects', {method: 'POST', body: {timeline: TL}})).json();
  const {run} = await (await call(env, `/api/projects/${project.id}/render`, {method: 'POST', body: {}})).json();
  assert.equal((await call(env, `/api/runner/snapshot?runId=${run.id}`, {headers: {'x-signature': 'bad'}})).status, 401);
  const s = await call(env, `/api/runner/snapshot?runId=${run.id}`, {headers: {'x-signature': await sign('cb-secret', `snapshot:${run.id}`)}});
  assert.equal(s.status, 200);
  assert.equal((await s.json()).runId, run.id);
  const mp4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', mp4))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const put = (sig, h = sha) => call(env, `/api/runner/upload?runId=${run.id}`, {method: 'PUT', raw: mp4, headers: {'x-sha256': h, 'x-signature': sig}});
  assert.equal((await put('bad')).status, 401);
  assert.equal((await put(await sign('cb-secret', `upload:${run.id}:${sha}`), 'f'.repeat(64))).status, 400);
  const ok = await put(await sign('cb-secret', `upload:${run.id}:${sha}`));
  assert.equal(ok.status, 200);
  const {r2Key} = await ok.json();
  const raw = JSON.stringify({runId: run.id, status: 'done', r2Key, bytes: mp4.length});
  assert.equal((await call(env, '/api/render-callback', {method: 'POST', raw, headers: {'x-signature': await sign('cb-secret', raw)}})).status, 200);
  assert.equal((await call(env, `/api/runs/${run.id}/video`)).status, 200);
});

test('setup report reads real presence and never leaks values', async () => {
  const bare = {DB: {}, BUCKET: {}};
  const r1 = await (await call(bare, '/api/setup')).json();
  assert.equal(r1.ready, false);
  assert.equal(r1.items.find((i) => i.id === 'github').status, 'missing');
  assert.equal(r1.items.find((i) => i.id === 'password').status, 'optional-not-set');
  const full = {...bare, CALLBACK_SECRET: 'sss-secret-value', GITHUB_TOKEN: 'ghp_x', RENDER_REPO: 'a/b', RENDER_WORKFLOW: 'render.yml', APP_PASSWORD: 'pw-secret-value'};
  const raw = await (await call(full, '/api/setup', {headers: {'x-app-password': 'pw-secret-value'}})).text();
  assert.equal(JSON.parse(raw).ready, true);
  assert.ok(!raw.includes('sss-secret-value') && !raw.includes('ghp_x') && !raw.includes('pw-secret-value'));
});

test('health is open even when gated, and says whether the gate is on', async () => {
  const env = mkEnv({APP_PASSWORD: 'x'});
  const h = await (await call(env, '/api/health')).json();
  assert.equal(h.gate, true);
});

test('node registry is served and honest about the V1 target', async () => {
  const env = mkEnv();
  const cookie = await login(env);
  const n = await (await call(env, '/api/nodes', {cookie})).json();
  assert.equal(n.v1Target, 15);
  assert.ok(n.shipped < n.v1Target);
});
