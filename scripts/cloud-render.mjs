// Runs inside GitHub Actions. Fetches the immutable snapshot from the Worker,
// renders it with the same core as the local worker, uploads the MP4 back through
// the Worker, then reports the result. Needs only API_URL, RUN_ID, CALLBACK_SECRET.
import {createHash, createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {validateTimeline, formatProblems} from '../core/validate.mjs';
import {createTask} from '../core/store.mjs';
import {renderTask} from '../core/render.mjs';

const {API_URL, RUN_ID, CALLBACK_SECRET} = process.env;
if (!API_URL || !RUN_ID || !CALLBACK_SECRET) { console.error('API_URL, RUN_ID and CALLBACK_SECRET are required'); process.exit(2); }
const hmac = (m) => createHmac('sha256', CALLBACK_SECRET).update(m).digest('hex');
const base = API_URL.replace(/\/+$/, '');

async function report(body) {
  const raw = JSON.stringify({runId: RUN_ID, ...body});
  const r = await fetch(`${base}/api/render-callback`, {method: 'POST', headers: {'x-signature': hmac(raw), 'content-type': 'application/json'}, body: raw});
  if (!r.ok) console.error('callback failed', r.status, await r.text());
  return r.ok;
}
const fail = async (code, message) => { console.error(code, message); await report({status: 'failed', error: {code, message: String(message).slice(0, 500)}}); process.exit(1); };

await report({status: 'running', progress: 1});
const sres = await fetch(`${base}/api/runner/snapshot?runId=${encodeURIComponent(RUN_ID)}`, {headers: {'x-signature': hmac(`snapshot:${RUN_ID}`)}});
if (!sres.ok) await fail('SNAPSHOT_FETCH', `snapshot request returned ${sres.status}`);
const snap = await sres.json();
const check = validateTimeline(snap.timeline);
if (!check.ok) await fail('SNAPSHOT_INVALID', formatProblems(check.problems.filter((p) => p.severity === 'error')));

const task = createTask({projectId: snap.projectId, projectName: snap.projectName, timeline: snap.timeline, ratio: snap.ratio});
let last = 0;
const final = await renderTask({...task, state: 'running'}, {onProgress: ({progress}) => { if (progress - last >= 20) { last = progress; report({status: 'running', progress}); } }});
if (final.state !== 'done') await fail(final.error?.code || 'RENDER_FAILED', final.error?.message || 'render failed');

const bytes = readFileSync(task.outputPath);
const sha = createHash('sha256').update(bytes).digest('hex');
const up = await fetch(`${base}/api/runner/upload?runId=${encodeURIComponent(RUN_ID)}`, {method: 'PUT', headers: {'x-sha256': sha, 'x-signature': hmac(`upload:${RUN_ID}:${sha}`)}, body: bytes});
if (!up.ok) await fail('UPLOAD_FAILED', `upload returned ${up.status}`);
const {r2Key} = await up.json();
const ok = await report({status: 'done', r2Key, bytes: bytes.length, renderSeconds: final.renderSeconds});
process.exit(ok ? 0 : 1);
