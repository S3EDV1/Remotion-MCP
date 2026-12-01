// The finished file, measured and compared with the timeline. Pure functions: no ffprobe needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseProbe, checkProbe, expectedSeconds, toleranceFor, DIMENSIONS} from '../core/probe.mjs';
import {timelineFrames} from '../core/audio.mjs';

const tl = {meta: {fps: 30}, scenes: [{id: 'a', type: 'title', durationSec: 3}, {id: 'b', type: 'text', durationSec: 4}]};

const ffprobe = (over = {}) => ({
  format: {duration: '7.02', size: '123456', format_name: 'mov,mp4,m4a,3gp,3g2,mj2'},
  streams: [
    {codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, r_frame_rate: '30/1', nb_frames: '210', duration: '7.02'},
    ...(over.audio === false ? [] : [{codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000', duration: '7.0'}]),
  ],
  ...over.extra,
});

test('parseProbe reads duration, size, video and audio from real ffprobe output', () => {
  const p = parseProbe(ffprobe());
  assert.equal(p.durationSec, 7.02);
  assert.equal(p.sizeBytes, 123456);
  assert.deepEqual([p.video.codec, p.video.width, p.video.height, p.video.fps], ['h264', 1080, 1920, 30]);
  assert.deepEqual([p.audio.codec, p.audio.channels, p.audio.sampleRate], ['aac', 2, 48000]);
  assert.equal(parseProbe(ffprobe({audio: false})).audio, null);
  assert.equal(parseProbe({}).video, null, 'empty input is not a crash');
  assert.equal(parseProbe(null).durationSec, null);
});

test('a file that matches the timeline and ratio passes', () => {
  const v = checkProbe(parseProbe(ffprobe()), {timeline: tl, ratio: '9x16'});
  assert.equal(v.ok, true, JSON.stringify(v.problems));
});

test('duration, fps, dimensions and missing audio are each caught, with the numbers', () => {
  const short = parseProbe({...ffprobe(), format: {duration: '2.0', size: '1', format_name: 'mp4'}});
  const d = checkProbe(short, {timeline: tl, ratio: '9x16'});
  assert.equal(d.ok, false);
  assert.equal(d.problems[0].code, 'DURATION_MISMATCH');
  assert.equal(d.problems[0].expected, 7);
  assert.equal(d.problems[0].actual, 2);
  const w = checkProbe(parseProbe(ffprobe()), {timeline: tl, ratio: '16x9'});
  assert.ok(w.problems.some((p) => p.code === 'DIMENSIONS_MISMATCH'), 'a 9x16 file is not a 16x9 file');
  const wrongFps = parseProbe({...ffprobe(), streams: [{codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, r_frame_rate: '25/1'}]});
  assert.ok(checkProbe(wrongFps, {timeline: tl, ratio: '9x16'}).problems.some((p) => p.code === 'FPS_MISMATCH'));
  // the real shape the renderer and the validator use: a scene carrying audio.kind === 'tts'
  const voiceTl = {...tl, scenes: [...tl.scenes, {id: 'c', type: 'text', durationSec: 2, text: 'سطر', audio: {kind: 'tts', text: 'سطر يتكلم'}}]};
  const audioReport = [{sceneId: 'c', audioSec: 1.9, finalSec: 2.25}];
  const silent = parseProbe(ffprobe({audio: false}));
  assert.ok(checkProbe(silent, {timeline: voiceTl, ratio: '9x16', audio: audioReport}).problems.some((p) => p.code === 'AUDIO_MISSING'), 'a tts-piper scene needs an audio stream');
  assert.equal(checkProbe(null, {timeline: tl, ratio: '9x16'}).problems[0].code, 'PROBE_MISSING');
  assert.ok(checkProbe({}, {timeline: tl, ratio: '9x16'}).problems.some((p) => p.code === 'NO_VIDEO_STREAM'));
});

test('the duration tolerance is 5% with a 1.5 s floor, and the four ratios have their sizes', () => {
  assert.equal(toleranceFor(10), 1.5);
  assert.equal(toleranceFor(100), 5);
  assert.deepEqual(Object.keys(DIMENSIONS).sort(), ['16x9', '1x1', '4x5', '9x16']);
  assert.deepEqual(DIMENSIONS['16x9'], {width: 1920, height: 1080});
});


// ---- a timeline with a voice: the length of the file is not the length the timeline declared
const voicedTl = {
  meta: {fps: 30},
  scenes: [
    {id: 'a', type: 'title', durationSec: 3},
    {id: 'b', type: 'text', durationSec: 2, text: 'سطر', audio: {kind: 'tts', text: 'جملة طويلة تتكلم'}},
  ],
};

test('a real tts-piper scene without an audio stream is AUDIO_MISSING, whatever else matches', () => {
  // the file is exactly as long as the declared timeline, so only the audio is wrong
  const silent = parseProbe({...ffprobe(), format: {duration: '5.0', size: '1', format_name: 'mp4'}, streams: ffprobe({audio: false}).streams});
  const v = checkProbe(silent, {timeline: voicedTl, ratio: '9x16', audio: [{sceneId: 'b', audioSec: 2, finalSec: 2.35}]});
  assert.equal(v.ok, false);
  const hit = v.problems.find((p) => p.code === 'AUDIO_MISSING');
  assert.ok(hit, `expected AUDIO_MISSING, got ${v.problems.map((p) => p.code).join(',')}`);
  assert.match(hit.message, /\bb\b/, 'the message names the scene that asks for speech');
  assert.ok(!v.problems.some((p) => p.code === 'DURATION_MISMATCH'), 'nothing else is blamed');
});

test('a voiced timeline without the runner\'s audio lengths is refused, not guessed at', () => {
  const v = checkProbe(parseProbe(ffprobe()), {timeline: voicedTl, ratio: '9x16'});
  assert.equal(v.ok, false);
  assert.ok(v.problems.some((p) => p.code === 'AUDIO_REPORT_MISSING'), v.problems.map((p) => p.code).join(','));
});

test('the expected length comes from the WAVs the runner measured, not from the declared durations', () => {
  // declared: 3 + 2 = 5 s. The voice turned out 6.4 s, so the file should run 3 + 6.75 = 9.75 s.
  const audio = [{sceneId: 'b', audioSec: 6.4, finalSec: 6.75}];
  assert.equal(expectedSeconds({timeline: voicedTl, audio}).total, 9.75);
  const good = parseProbe({...ffprobe(), format: {duration: '9.7', size: '1', format_name: 'mp4'},
    streams: [
      {codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, r_frame_rate: '30/1', nb_frames: '291', duration: '9.7'},
      {codec_type: 'audio', codec_name: 'aac', channels: 1, sample_rate: '22050', duration: '9.7'},
    ]});
  const v = checkProbe(good, {timeline: voicedTl, ratio: '9x16', audio});
  assert.equal(v.ok, true, JSON.stringify(v.problems));
  // a file built on the declared 5 s is now the wrong file
  const short = parseProbe({...ffprobe(), format: {duration: '5.0', size: '1', format_name: 'mp4'}});
  const w = checkProbe(short, {timeline: voicedTl, ratio: '9x16', audio});
  assert.ok(w.problems.some((p) => p.code === 'DURATION_MISMATCH'), w.problems.map((p) => p.code).join(','));
});

test('an audio stream that stops before the picture does is AUDIO_SHORT', () => {
  const audio = [{sceneId: 'b', audioSec: 2, finalSec: 2.35}];
  const cut = parseProbe({...ffprobe(), format: {duration: '5.0', size: '1', format_name: 'mp4'},
    streams: [
      {codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, r_frame_rate: '30/1', duration: '5.0'},
      {codec_type: 'audio', codec_name: 'aac', channels: 1, sample_rate: '22050', duration: '2.3'},
    ]});
  const v = checkProbe(cut, {timeline: voicedTl, ratio: '9x16', audio});
  assert.ok(v.problems.some((p) => p.code === 'AUDIO_SHORT'), v.problems.map((p) => p.code).join(','));
});

// ---- overlap and rounding: the renderer has no transitions, so the worst case is frame rounding
test('scenes are sequential (no transitions), and frame rounding over 40 scenes stays inside the tolerance', () => {
  // Every scene starts where the previous one ended: src/Main.tsx advances `from` by Math.round(sec*fps)
  // and there is no transition or overlap field in the timeline. So the only way the file can differ from
  // the declared total is rounding, and that is what this checks at the worst case the limits allow.
  const scenes = Array.from({length: 40}, (_, i) => ({id: `s${i}`, type: 'text', durationSec: 0.51 + (i % 7) * 0.033, text: 'س'}));
  const tl40 = {meta: {fps: 30}, scenes};
  const declared = scenes.reduce((a, s) => a + s.durationSec, 0);
  const rounded = timelineFrames(tl40, 30) / 30;
  assert.ok(Math.abs(rounded - declared) <= 40 * (1 / 30) + 1e-9, `rounding drift ${(rounded - declared).toFixed(3)}s stays under half a frame per scene`);
  assert.ok(Math.abs(rounded - declared) < toleranceFor(declared), 'and well inside the 5% / 1.5 s tolerance');
  const probe = parseProbe({...ffprobe(), format: {duration: String(rounded), size: '1', format_name: 'mp4'},
    streams: [{codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, r_frame_rate: '30/1', duration: String(rounded)}]});
  const v = checkProbe(probe, {timeline: tl40, ratio: '9x16'});
  assert.equal(v.ok, true, JSON.stringify(v.problems));
});
