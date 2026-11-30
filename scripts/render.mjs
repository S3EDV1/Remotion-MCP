#!/usr/bin/env node
// Usage: node scripts/render.mjs --timeline timelines/instinct-ar.json --ratio 9x16 --out out/video.mp4 [--json]
// Prints one JSON object on stdout when --json is set (progress goes to stderr).
import {spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync, statSync} from 'node:fs';
import {validateTimeline, RATIOS} from './lib.mjs';

const a = {timeline: 'timelines/instinct-ar.json', ratio: '9x16', out: null, json: false};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const k = argv[i];
  if (k === '--json') a.json = true;
  else if (k.startsWith('--')) a[k.slice(2)] = argv[++i];
}
a.out ||= `out/video-${a.ratio}.mp4`;
const fail = (error) => {
  (a.json ? console.log : console.error)(a.json ? JSON.stringify({ok: false, error}) : `Error: ${error}`);
  process.exit(1);
};
if (!RATIOS.includes(a.ratio)) fail(`ratio must be one of ${RATIOS.join(', ')}`);
let tl;
try { tl = JSON.parse(readFileSync(a.timeline, 'utf8')); } catch (e) { fail(`cannot read timeline: ${e.message}`); }
const problems = validateTimeline(tl);
if (problems.length) fail(`invalid timeline: ${problems.join('; ')}`);

mkdirSync('out', {recursive: true});
writeFileSync('out/props.json', JSON.stringify({timeline: tl}));
const t0 = Date.now();
const r = spawnSync('npx', ['remotion', 'render', 'src/index.ts', `Main-${a.ratio}`, a.out, '--props=out/props.json', '--codec=h264'],
  {stdio: ['ignore', a.json ? 2 : 1, 2]});
if (r.status !== 0) fail(`remotion exited with ${r.status}`);
const seconds = tl.scenes.reduce((s, x) => s + x.durationSec, 0);
const res = {ok: true, out: a.out, ratio: a.ratio, bytes: statSync(a.out).size, videoSeconds: seconds, renderSeconds: Math.round((Date.now() - t0) / 1000)};
console.log(a.json ? JSON.stringify(res) : `Done: ${res.out} (${res.videoSeconds}s video, ${res.renderSeconds}s render)`);
