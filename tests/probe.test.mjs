// The finished file, measured and compared with the timeline. Pure functions: no ffprobe needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseProbe, checkProbe, toleranceFor, DIMENSIONS} from '../core/probe.mjs';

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
  const voiceTl = {...tl, scenes: [...tl.scenes, {id: 'c', type: 'voice', durationSec: 2, audio: 'a.wav'}]};
  const silent = parseProbe(ffprobe({audio: false}));
  assert.ok(checkProbe(silent, {timeline: voiceTl, ratio: '9x16'}).problems.some((p) => p.code === 'AUDIO_MISSING'), 'a voice timeline needs an audio stream');
  assert.equal(checkProbe(null, {timeline: tl, ratio: '9x16'}).problems[0].code, 'PROBE_MISSING');
  assert.ok(checkProbe({}, {timeline: tl, ratio: '9x16'}).problems.some((p) => p.code === 'NO_VIDEO_STREAM'));
});

test('the duration tolerance is 5% with a 1.5 s floor, and the four ratios have their sizes', () => {
  assert.equal(toleranceFor(10), 1.5);
  assert.equal(toleranceFor(100), 5);
  assert.deepEqual(Object.keys(DIMENSIONS).sort(), ['16x9', '1x1', '4x5', '9x16']);
  assert.deepEqual(DIMENSIONS['16x9'], {width: 1920, height: 1080});
});
