// Render one run for a cloud deployment. Standalone on purpose: GitHub Actions is
// only one way to start it. The same script runs by hand, from cron, or from a
// systemd timer on a VPS or a personal machine.
//
//   API_URL=https://your-worker.example CALLBACK_SECRET=... RUN_ID=run-... node scripts/cloud-render.mjs
//   API_URL=https://your-worker.example CALLBACK_SECRET=... node scripts/cloud-render.mjs        # claims the next queued run
//   ... node scripts/cloud-render.mjs --loop 60                                                  # keeps claiming every 60s
//
// It never holds Cloudflare keys: it reads the snapshot from the Worker, verifies
// its hash, renders with the same core as the local worker, uploads the MP4 back
// through the Worker, and reports by signed callback.
import {createHash, createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {validateTimeline, formatProblems} from '../core/validate.mjs';
import {createTask} from '../core/store.mjs';
import {renderTask} from '../core/render.mjs';

const {API_URL, CALLBACK_SECRET, RUN_ID, RATIO} = process.env;
const RUN_ID_PATTERN = /^run-[A-Za-z0-9-]{8,64}$/;
const RATIOS = ['9x16', '16x9', '1x1', '4x5'];

if (!API_URL || !CALLBACK_SECRET) { console.error('API_URL and CALLBACK_SECRET are required'); process.exit(2); }
if (!/^https:\/\//.test(API_URL)) { console.error('API_URL must be https'); process.exit(2); }
if (RUN_ID && !RUN_ID_PATTERN.test(RUN_ID)) { console.error('RUN_ID does not look like a run id'); process.exit(2); }
if (RATIO && !RATIOS.includes(RATIO)) { console.error('RATIO is not one of the supported ratios'); process.exit(2); }

const base = API_URL.replace(/\/+$/, '');
const hmac = (m) => createHmac('sha256', CALLBACK_SECRET).update(m).digest('hex');
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// ts is inside the signed body: the Worker refuses an old callback, so a captured
// one cannot be replayed later.
async function report(runId, body) {
  const raw = JSON.stringify({runId, ts: Date.now(), ...body});
  const r = await fetch(`${base}/api/render-callback`, {method: 'POST', headers: {'x-signature': hmac(raw), 'content-type': 'application/json'}, body: raw});
  if (!r.ok) console.error('callback failed', r.status, await r.text());
  return r.ok;
}

// Tell the Worker we are alive. Fire and forget: a missed ping only makes the editor say
// "runner offline" a little early; it never stops a render.
async function ping() {
  const ts = Date.now();
  try { await fetch(`${base}/api/runner/heartbeat`, {method: 'POST', headers: {'x-ts': String(ts), 'x-signature': hmac(`heartbeat:${ts}`)}}); } catch { /* offline: try again next time */ }
}

async function claimNext() {
  const ts = Date.now();
  const r = await fetch(`${base}/api/runner/claim`, {method: 'POST', headers: {'x-ts': String(ts), 'x-signature': hmac(`claim:${ts}`)}});
  if (!r.ok) { console.error('claim failed', r.status, await r.text()); return null; }
  const {run} = await r.json();
  return run;
}

async function renderRun(runId, ratioFromRun) {
  try {
    return await renderRunInner(runId, ratioFromRun);
  } catch (e) {
    // anything thrown in here still has to reach the Worker, or the run sits active
    const message = String(e?.message || e).slice(0, 500);
    console.error('RENDER_CRASH', message);
    await report(runId, {status: 'failed', error: {code: 'RENDER_CRASH', message}});
    return false;
  }
}

const execFileP = promisify(execFile);

// ffprobe the finished file before uploading it: duration, size, fps, codec, audio. The Worker
// checks the same numbers against the timeline, so a run cannot be called done on a file that is
// not what was asked for.
async function probeFile(path) {
  let out;
  try {
    out = await execFileP('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], {maxBuffer: 8 * 1024 * 1024});
  } catch (e) {
    const missing = e?.code === 'ENOENT';
    const err = new Error(missing ? 'ffprobe is not installed on this runner (apt install ffmpeg)' : `ffprobe failed: ${String(e?.stderr || e?.message).slice(0, 300)}`);
    err.code = missing ? 'PROBE_UNAVAILABLE' : 'PROBE_FAILED';
    throw err;
  }
  return parseProbe(JSON.parse(out.stdout));
}

async function renderRunInner(runId, ratioFromRun) {
  const ratio = ratioFromRun || RATIO || '9x16';
  const fail = async (code, message) => { console.error(code, message); await report(runId, {status: 'failed', error: {code, message: String(message).slice(0, 500)}}); return false; };

  await report(runId, {status: 'running', progress: 1});

  const sres = await fetch(`${base}/api/runner/snapshot?runId=${encodeURIComponent(runId)}`, {headers: {'x-signature': hmac(`snapshot:${runId}`)}});
  if (!sres.ok) return fail('SNAPSHOT_FETCH', `snapshot request returned ${sres.status}`);
  const snapshotBytes = new Uint8Array(await sres.arrayBuffer());
  const expected = sres.headers.get('x-snapshot-sha256') || '';
  if (!expected) return fail('SNAPSHOT_HASH_MISSING', 'the snapshot response carried no sha256 header');
  if (sha256(snapshotBytes) !== expected) return fail('SNAPSHOT_HASH_MISMATCH', 'the snapshot bytes do not match the hash the Worker recorded');

  const snap = JSON.parse(new TextDecoder().decode(snapshotBytes));
  if (snap.runId !== runId) return fail('SNAPSHOT_RUN_MISMATCH', 'the snapshot belongs to a different run');
  const check = validateTimeline(snap.timeline);
  if (!check.ok) return fail('SNAPSHOT_INVALID', formatProblems(check.problems.filter((p) => p.severity === 'error')));

  const task = createTask({projectId: snap.projectId, projectName: snap.projectName, timeline: snap.timeline, ratio: snap.ratio || ratio});
  let last = 0;
  const final = await renderTask({...task, state: 'running'}, {onProgress: ({progress}) => { if (progress - last >= 20) { last = progress; report(runId, {status: 'running', progress}); } }});
  if (final.state !== 'done') return fail(final.error?.code || 'RENDER_FAILED', final.error?.message || 'render failed');

  // what the renderer measured from each generated WAV, so the Worker can add up the length the file
  // should have (a voiced scene has no fixed length in the snapshot)
  const audio = final.audio?.scenes?.map((s) => ({sceneId: s.sceneId, audioSec: s.audioSec, finalSec: s.finalSec})) || null;

  let probe;
  try {
    probe = await probeFile(task.outputPath);
  } catch (e) {
    return fail(e.code || 'PROBE_FAILED', e.message);
  }
  const verdict = checkProbe(probe, {timeline: snap.timeline, ratio: snap.ratio || ratio, audio});
  if (!verdict.ok) return fail('OUTPUT_MISMATCH', verdict.problems.map((p) => `${p.code}: ${p.message}`).join('; '));
  console.log('probe', JSON.stringify({durationSec: probe.durationSec, size: probe.sizeBytes, fps: probe.video?.fps, codec: probe.video?.codec, audio: probe.audio?.codec || null}));

  const bytes = readFileSync(task.outputPath);
  const sha = sha256(bytes);
  const up = await fetch(`${base}/api/runner/upload?runId=${encodeURIComponent(runId)}`, {method: 'PUT', headers: {'x-sha256': sha, 'x-signature': hmac(`upload:${runId}:${sha}`)}, body: bytes});
  if (up.status === 413) return fail('UPLOAD_TOO_BIG', 'the Worker refused the MP4: it is over the deployment size cap');
  if (!up.ok) return fail('UPLOAD_FAILED', `upload returned ${up.status}`);
  const {r2Key} = await up.json();
  return report(runId, {status: 'done', r2Key, bytes: bytes.length, sha256: sha, renderSeconds: final.renderSeconds, probe, audio});
}

const loopArg = process.argv.indexOf('--loop');
const loopSeconds = loopArg > -1 ? Math.max(5, Number(process.argv[loopArg + 1]) || 60) : 0;

if (RUN_ID) {
  const ok = await renderRun(RUN_ID);
  process.exit(ok ? 0 : 1);
}

let beat = null;
if (loopSeconds) {
  // every 30 seconds, also while a long render is running
  beat = setInterval(ping, 30000);
  beat.unref?.();
  await ping();
}

do {
  const run = await claimNext();
  if (run) {
    const ok = await renderRun(run.id, run.ratio);
    if (!ok && !loopSeconds) process.exit(1);
  } else if (!loopSeconds) {
    console.log('no queued run');
    process.exit(0);
  }
  if (loopSeconds) await new Promise((r) => setTimeout(r, loopSeconds * 1000));
} while (loopSeconds);
