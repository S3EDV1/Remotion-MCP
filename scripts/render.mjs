#!/usr/bin/env node
// One-shot render (the old entry point, now task-scoped).
// Usage: node scripts/render.mjs --timeline timelines/instinct-ar.json --ratio 9x16 --out out/video.mp4 [--json]
// Each run gets its own folder under data/tasks/<id>/; --out only copies the finished file.
import {copyFileSync, mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {createTask} from '../core/store.mjs';
import {validateTimeline, formatProblems, RATIOS} from '../core/validate.mjs';
import {renderTask} from '../core/render.mjs';
import {readFileSync} from 'node:fs';

const a = {timeline: 'timelines/instinct-ar.json', ratio: '9x16', out: null, json: false};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const k = argv[i];
  if (k === '--json') a.json = true;
  else if (k.startsWith('--')) a[k.slice(2)] = argv[++i];
}
const fail = (error) => {
  (a.json ? console.log : console.error)(a.json ? JSON.stringify({ok: false, error}) : `Error: ${error.message}`);
  process.exit(1);
};
if (!RATIOS.includes(a.ratio)) fail({code: 'RATIO_INVALID', message: `ratio must be one of ${RATIOS.join(', ')}`});

let tl;
try { tl = JSON.parse(readFileSync(a.timeline, 'utf8')); } catch (e) { fail({code: 'PROJECT_NOT_JSON', message: `cannot read ${a.timeline}: ${e.message}`}); }
const res = validateTimeline(tl);
if (!res.ok) fail({code: 'TIMELINE_INVALID', message: formatProblems(res.problems.filter((p) => p.severity === 'error')), problems: res.problems});

const task = createTask({projectName: tl?.meta?.title, timeline: tl, ratio: a.ratio});
const final = await renderTask(task);
if (final.state !== 'done') fail(final.error || {code: 'RENDER_FAILED', message: 'render failed'});
if (a.out) {
  mkdirSync(dirname(a.out), {recursive: true});
  copyFileSync(final.outputPath, a.out);
  // the licence record for any generated voice travels with the copy of the video
  if (final.audio?.licencesPath) copyFileSync(final.audio.licencesPath, a.out.replace(/\.mp4$/i, '') + '.licences.json');
}
// the real length of the file is the prepared one: a voiced scene is as long as its WAV, not as long as
// the timeline guessed, so the declared total is only right for a silent timeline.
const seconds = final.audio?.scenes?.length
  ? tl.scenes.reduce((s, x) => s + (final.audio.scenes.find((v) => v.sceneId === x.id)?.finalSec ?? x.durationSec), 0)
  : tl.scenes.reduce((s, x) => s + x.durationSec, 0);
const result = {ok: true, taskId: final.id, out: a.out || final.outputPath, ratio: a.ratio, bytes: final.bytes, videoSeconds: Number(seconds.toFixed(3)), renderSeconds: final.renderSeconds,
  audio: final.audio ? {scenes: final.audio.scenes, adjusted: final.audio.adjusted, licences: final.audio.licencesPath} : null};
console.log(a.json ? JSON.stringify(result) : `Done: ${result.out} (${result.videoSeconds}s video, ${result.renderSeconds}s render)`);
