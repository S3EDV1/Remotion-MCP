// Scene audio, from a tts-piper request to a real MP4 with an audio stream.
//
// The engine here is a fake that writes a known WAV, so these tests run with no Piper installed: the
// point is the wiring (WAV written, length read from the header, scene length follows, licence sidecar
// kept, props rewritten, --public-dir passed, ffprobe sees audio), not the voice quality. One test does
// a real Remotion render, because the only proof that the audio reaches the MP4 is a rendered MP4.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const execFileP = promisify(execFile);
const dir = mkdtempSync(join(tmpdir(), 'audio-test-'));
process.env.RMCP_DATA_DIR = join(dir, 'data');

// a real 16-bit mono WAV, so wavInfo and Remotion both read a real file
function wav(seconds = 1, rate = 22050) {
  const samples = Math.round(seconds * rate);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin(i / 12) * 7000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// the fake engine: reads the text on stdin, writes the WAV it was told to, fails when the text says FAIL
const fakeEngine = (() => {
  const p = join(dir, 'fake-piper');
  writeFileSync(p, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { process.stdout.write('1.8.0'); return; }
const out = args[args.indexOf('--output_file') + 1];
let text = '';
process.stdin.on('data', (d) => { text += d; });
process.stdin.on('end', () => {
  if (text.includes('FAIL')) { process.stderr.write('boom'); process.exit(3); }
  fs.copyFileSync(process.env.FAKE_WAV_PATH, out);
});
`);
  chmodSync(p, 0o755);
  return p;
})();

const modelDir = join(dir, 'models');
mkdirSync(modelDir, {recursive: true});
process.env.RMCP_PIPER_BIN = fakeEngine;
process.env.RMCP_PIPER_MODEL_DIR = modelDir;
const defaultWav = join(dir, 'default.wav');
writeFileSync(defaultWav, wav(1));
process.env.FAKE_WAV_PATH = defaultWav;

// one fake voice, recorded the same way a real one is: size, checksum, licence, dataset
const fakeVoiceId = 'fake-voice';
const modelBytes = Buffer.from('a stand-in model for the audio tests');
writeFileSync(join(modelDir, 'fake.onnx'), modelBytes);
writeFileSync(join(modelDir, 'fake.onnx.json'), '{}');
const FAKE_VOICES = {
  [fakeVoiceId]: {
    file: 'fake.onnx', config: 'fake.onnx.json', bytes: modelBytes.length,
    sha256: createHash('sha256').update(modelBytes).digest('hex'),
    lang: 'ar', label: 'fake', licence: 'CC BY 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    dataset: {name: 'FakeSet', url: 'https://example.test/fakeset'},
    attribution: 'Voice: fake (FakeSet, https://example.test/fakeset), CC BY 4.0 · Engine: Piper (GPL-3.0-or-later)',
    minEngine: '1.5.0', url: '',
  },
};

const {prepareAudio, audioRequest, timelineFrames, AUDIO_LIMITS} = await import('../core/audio.mjs');
const {validateTimeline} = await import('../core/validate.mjs');
const {prepareRenderInputs, buildRenderArgs, renderTask} = await import('../core/render.mjs');
const store = await import('../core/store.mjs');

const base = (over = {}) => ({
  meta: {title: 'اختبار الصوت', lang: 'ar', dir: 'rtl', fps: 30, ...(over.meta || {})},
  theme: {bg1: '#0b1020', bg2: '#1b2a55', accent: '#5eead4', text: '#ffffff', muted: '#b6c2e2', ...(over.theme || {})},
  scenes: over.scenes ?? [
    {id: 's1', type: 'title', durationSec: 3, text: 'عنوان'},
    {id: 's2', type: 'text', durationSec: 2, text: 'سطر', audio: {kind: 'tts', text: 'هذه الجملة تُقرأ بصوت مسموع'}},
  ],
});
// the same timeline, but pointing at the fake voice the fake engine can actually produce
const fakeTl = (over = {}) => base({...over, scenes: (over.scenes ?? base().scenes).map((s) => (s.audio ? {...s, audio: {...s.audio, voice: fakeVoiceId}} : s))});
const codes = (tl) => validateTimeline(tl).problems.filter((p) => p.severity === 'error').map((p) => p.code);
const prepare = (args) => prepareAudio({...args, voices: FAKE_VOICES});

test('validation: a tts-piper scene is accepted, and every bad field is refused by name', () => {
  assert.equal(validateTimeline(base()).ok, true);
  const cases = [
    ['audio not an object', {audio: 'a.wav'}, 'SCENE_AUDIO_TYPE', 'scenes[0].audio'],
    ['kind the renderer cannot voice', {audio: {kind: 'mp3', text: 'أ'}}, 'SCENE_AUDIO_KIND', 'scenes[0].audio.kind'],
    ['no text to speak', {audio: {kind: 'tts'}}, 'SCENE_AUDIO_TEXT_MISSING', 'scenes[0].audio.text'],
    ['text too long for one scene', {audio: {kind: 'tts', text: 'ا'.repeat(AUDIO_LIMITS.text + 1)}}, 'SCENE_AUDIO_TEXT_TOO_LONG', 'scenes[0].audio.text'],
    ['speed out of range', {audio: {kind: 'tts', text: 'أ', speed: 4}}, 'SCENE_AUDIO_SPEED_RANGE', 'scenes[0].audio.speed'],
    ['speed not a number', {audio: {kind: 'tts', text: 'أ', speed: 'fast'}}, 'SCENE_AUDIO_SPEED_TYPE', 'scenes[0].audio.speed'],
    ['tail pad out of range', {audio: {kind: 'tts', text: 'أ', tailPadSec: 30}}, 'SCENE_AUDIO_TAIL_RANGE', 'scenes[0].audio.tailPadSec'],
    ['a voice with no licence of its own', {audio: {kind: 'tts', text: 'أ', voice: 'ar_JO-kareem-medium'}}, 'SCENE_AUDIO_VOICE_UNSUPPORTED', 'scenes[0].audio.voice'],
  ];
  for (const [label, scene, code, field] of cases) {
    const tl = base({scenes: [{id: 's1', type: 'text', durationSec: 2, text: 'سطر', ...scene}]});
    const res = validateTimeline(tl);
    assert.equal(res.ok, false, `${label} should be refused`);
    const hit = res.problems.find((p) => p.code === code);
    assert.ok(hit, `${label}: expected ${code}, got ${res.problems.map((p) => p.code).join(',')}`);
    assert.equal(hit.field, field, label);
  }
  const kareem = validateTimeline(base({scenes: [{id: 's1', type: 'text', durationSec: 2, text: 'سطر', audio: {kind: 'tts', text: 'أ', voice: 'ar_JO-kareem-medium'}}]}));
  assert.match(kareem.problems.find((p) => p.code === 'SCENE_AUDIO_VOICE_UNSUPPORTED').message, /excluded because/, 'the refusal says why the voice is not offered');
});

test('audioRequest reads the real shape and ignores everything else', () => {
  assert.equal(audioRequest({id: 's', audio: {kind: 'tts', text: '  مرحبا  '}}).text, 'مرحبا');
  assert.equal(audioRequest({id: 's', audio: {kind: 'tts', text: 'x'}}).voiceId, 'ar_JO-clartts-medium');
  assert.equal(audioRequest({id: 's', audio: {kind: 'tts', text: 'x', speed: 1.4}}).speed, 1.4);
  assert.equal(audioRequest({id: 's'}), null);
  assert.equal(audioRequest({id: 's', audio: {kind: 'tts', text: 'x', tailPadSec: 99}}).tailPadSec, AUDIO_LIMITS.tailPadSec.max);
  assert.equal(audioRequest({id: 's', audio: {kind: 'something-else', text: 'x'}}), null);
});

test('prepareAudio writes the WAV, takes the scene length from the WAV header, and keeps the licence', async () => {
  const tl = fakeTl();
  const out = join(dir, 'task-1');
  const prep = await prepareAudio({dir: out, timeline: tl, voices: FAKE_VOICES});
  const wavPath = join(out, 'public', 'audio', 's2.wav');
  assert.ok(existsSync(wavPath), 'the WAV is inside the task folder, where Remotion serves it from');
  assert.equal(prep.publicDir, join(out, 'public'));
  assert.equal(prep.audio.scenes.length, 1);
  const s = prep.audio.scenes[0];
  assert.equal(s.sceneId, 's2');
  assert.equal(s.audioSec, 1, 'the length comes from the file');
  assert.equal(s.finalSec, 1 + AUDIO_LIMITS.tailPadSec.default, 'plus the tail pad');
  assert.equal(s.adjusted, true, 'the declared 2 s does not match, and the record says so');
  assert.equal(s.licence, 'CC BY 4.0');
  assert.match(s.attribution, /FakeSet/);
  assert.ok(existsSync(join(out, 'public', 'audio', 's2.wav.licence.json')), 'the sidecar sits beside the audio');
  const licences = JSON.parse(readFileSync(join(out, 'audio-licences.json'), 'utf8'));
  assert.equal(licences.scenes[0].licenceUrl, 'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(licences.scenes[0].record.engineLicence, 'GPL-3.0-or-later');
  assert.equal(licences.engine.licence, 'GPL-3.0-or-later');
  assert.match(licences.attribution[0], /ClArTTS|FakeSet/);

  // the prepared timeline follows the audio; the submitted one is untouched
  assert.equal(prep.timeline.scenes[1].durationSec, s.finalSec);
  assert.equal(prep.timeline.scenes[1].audio.src, 'audio/s2.wav');
  assert.equal(prep.timeline.scenes[1].audio.durationSec, 1);
  assert.equal(tl.scenes[1].durationSec, 2, 'the submitted timeline is not modified');
  assert.equal(tl.scenes[1].audio.src, undefined);
  assert.equal(timelineFrames(prep.timeline, 30), 90 + Math.round(s.finalSec * 30));
});

test('the engine\'s own silence is trimmed, so the voice starts at the scene start and the tail is the pad', async () => {
  // a WAV shaped like a real Piper one: 0.6 s of silence, 1 s of speech, 0.4 s of silence
  const padded = (lead, tone, tail, rate = 22050) => {
    const n = Math.round((lead + tone + tail) * rate);
    const data = Buffer.alloc(n * 2);
    for (let i = Math.round(lead * rate); i < Math.round((lead + tone) * rate); i++) data.writeInt16LE(Math.round(Math.sin(i / 12) * 7000), i * 2);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'ascii');
    h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36, 'ascii'); h.writeUInt32LE(data.length, 40);
    return Buffer.concat([h, data]);
  };
  const withSilence = padded(0.6, 1, 0.4);
  const saved = process.env.FAKE_WAV_PATH;
  const paddedPath = join(dir, 'padded.wav');
  writeFileSync(paddedPath, withSilence);
  process.env.FAKE_WAV_PATH = paddedPath;
  try {
    const out = join(dir, 'task-trim');
    const prep = await prepareAudio({dir: out, timeline: fakeTl(), voices: FAKE_VOICES});
    const s = prep.audio.scenes[0];
    assert.equal(s.trimmedLeadSec, 0.58, 'the 0.6 s lead is cut back to the 20 ms pre-roll');
    assert.equal(s.trimmedTailSec, 0.35, 'the 0.4 s tail is cut back to the 50 ms kept after the speech');
    assert.ok(Math.abs(s.audioSec - 1.07) < 0.03, `the WAV is the speech plus the 20 ms/50 ms margins, got ${s.audioSec}s`);
    assert.equal(s.finalSec, Math.round((s.audioSec + AUDIO_LIMITS.tailPadSec.default) * 1000) / 1000);
    const wav = readFileSync(join(out, 'public', 'audio', 's2.wav'));
    const {wavInfo} = await import('../core/piper.mjs');
    assert.equal(wavInfo(wav).durationSec, s.audioSec, 'the file on disk is the trimmed one');
    const licences = JSON.parse(readFileSync(join(out, 'audio-licences.json'), 'utf8'));
    assert.equal(licences.scenes[0].trimmedLeadSec, 0.58, 'what was cut is recorded');
    assert.equal(licences.scenes[0].record.audioSha256, s.record.audioSha256 ?? licences.scenes[0].record.audioSha256);
  } finally {
    process.env.FAKE_WAV_PATH = saved;
  }
});

test('a timeline with no voice is left exactly as it was', async () => {
  const tl = base({scenes: [{id: 's1', type: 'title', durationSec: 3, text: 'عنوان'}]});
  const prep = await prepareAudio({dir: join(dir, 'task-none'), timeline: tl, voices: FAKE_VOICES});
  assert.equal(prep.publicDir, null);
  assert.equal(prep.audio, null);
  assert.equal(prep.timeline, tl, 'no copy is made when there is nothing to voice');
});

test('a failing engine fails the scene by name and leaves no WAV behind', async () => {
  const tl = base({scenes: [{id: 'boom', type: 'text', durationSec: 2, text: 'سطر', audio: {kind: 'tts', text: 'FAIL please', voice: fakeVoiceId}}]});
  const out = join(dir, 'task-fail');
  await assert.rejects(prepareAudio({dir: out, timeline: tl, voices: FAKE_VOICES}), (e) => {
    assert.equal(e.code, 'AUDIO_FAILED');
    assert.equal(e.sceneId, 'boom');
    assert.match(e.message, /boom/);
    assert.match(e.message, /could not be voiced/);
    return true;
  });
  assert.equal(existsSync(join(out, 'public', 'audio', 'boom.wav')), false);
});

test('prepareRenderInputs writes props.json from the prepared timeline and leaves project.json alone', async () => {
  const task = store.createTask({projectName: 'audio', timeline: fakeTl(), ratio: '9x16'});
  const taskFolder = store.taskDir(task.id);
  const prep = await prepareRenderInputs({task, prepare});
  assert.equal(prep.ok, true);
  const props = JSON.parse(readFileSync(prep.propsPath, 'utf8'));
  assert.equal(props.timeline.scenes[1].audio.src, 'audio/s2.wav');
  assert.equal(props.timeline.scenes[1].durationSec, 1 + AUDIO_LIMITS.tailPadSec.default);
  assert.equal(prep.publicDir, join(taskFolder, 'public'));
  assert.equal(prep.framesTotal, 90 + Math.round((1 + AUDIO_LIMITS.tailPadSec.default) * 30));
  const submitted = JSON.parse(readFileSync(join(taskFolder, 'project.json'), 'utf8'));
  assert.equal(submitted.timeline.scenes[1].audio.src, undefined, 'the submitted timeline stays as submitted');
  assert.equal(submitted.timeline.scenes[1].durationSec, 2);
});

test('prepareRenderInputs refuses instead of rendering a silent scene', async () => {
  const tl = base({scenes: [{id: 'x', type: 'text', durationSec: 2, text: 'سطر', audio: {kind: 'tts', text: 'FAIL', voice: fakeVoiceId}}]});
  const task = store.createTask({projectName: 'audio-fail', timeline: tl, ratio: '9x16'});
  const before = readFileSync(store.taskDir(task.id) + '/props.json', 'utf8');
  const prep = await prepareRenderInputs({task, prepare});
  assert.equal(prep.ok, false);
  assert.equal(prep.error.code, 'AUDIO_FAILED');
  assert.equal(prep.error.sceneId, 'x');
  assert.equal(readFileSync(store.taskDir(task.id) + '/props.json', 'utf8'), before, 'props are not half-written');
});

test('buildRenderArgs adds the task public folder only when there is audio to serve', () => {
  const plain = buildRenderArgs({propsPath: '/t/props.json', outPath: '/t/out.mp4', ratio: '9x16', publicDir: null});
  assert.ok(!plain.some((a) => a.startsWith('--public-dir')), 'a silent render keeps the default public folder');
  assert.ok(plain.includes('--codec=h264'));
  assert.ok(plain.includes('--props=/t/props.json'));
  const voiced = buildRenderArgs({propsPath: '/t/props.json', outPath: '/t/out.mp4', ratio: '1x1', publicDir: '/t/public'});
  assert.ok(voiced.includes('--public-dir=/t/public'));
  assert.ok(voiced.includes('Main-1x1'));
});

test('a real render of a voiced scene produces an MP4 with an audio stream', {timeout: 300000}, async () => {
  const task = store.createTask({projectName: 'audio-render', timeline: fakeTl(), ratio: '9x16'});
  const final = await renderTask({...task, state: 'running'}, {prepare});
  assert.equal(final.state, 'done', JSON.stringify(final.error));
  assert.ok(existsSync(final.outputPath));
  assert.ok(final.bytes > 1000);
  // the task records what the renderer did with the voice, and keeps the licence file
  assert.equal(final.audio.scenes.length, 1);
  assert.equal(final.audio.scenes[0].sceneId, 's2');
  assert.equal(final.audio.scenes[0].licence, 'CC BY 4.0');
  assert.ok(existsSync(final.audio.licencesPath));

  let probe;
  try {
    const {stdout} = await execFileP('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', final.outputPath], {maxBuffer: 8 * 1024 * 1024});
    probe = JSON.parse(stdout);
  } catch (e) {
    if (e?.code === 'ENOENT') {
      console.error('[audio] ffprobe is not installed here; the audio stream is not verified in this run');
      return;
    }
    throw e;
  }
  const audio = probe.streams.find((s) => s.codec_type === 'audio');
  assert.ok(audio, `the MP4 has an audio stream (streams: ${probe.streams.map((s) => s.codec_type).join(',')})`);
  const video = probe.streams.find((s) => s.codec_type === 'video');
  assert.equal(video.width, 1080);
  assert.equal(video.height, 1920);
  const seconds = Number(probe.format.duration);
  assert.ok(Math.abs(seconds - final.audio.scenes[0].finalSec - 3) < 1.5, `file is ${seconds}s, timeline is about ${3 + final.audio.scenes[0].finalSec}s`);
  assert.ok(Number(audio.duration) > 3, 'the audio stream spans the whole file, not just the voiced scene');
});
