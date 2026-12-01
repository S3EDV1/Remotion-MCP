// The Piper node: refusals are specific, the checksum is real, and the audio is a real WAV whose
// duration comes from the file. These tests use a fake engine and a fake voice, so they run with
// no Piper installed; the real engine runs only when RMCP_PIPER_REAL=1.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import {VOICES, EXCLUDED_VOICES, PiperError, downloadVoice, engineStatus, licenceRecord, piperStatus, synthesize, voiceStatus, wavInfo, writeSidecar} from '../core/piper.mjs';

const dir = mkdtempSync(join(tmpdir(), 'piper-test-'));

// a tiny valid 16-bit mono WAV: 0.5 s at 22050 Hz
function wav(seconds = 0.5, rate = 22050) {
  const samples = Math.round(seconds * rate);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) data.writeInt16LE(Math.round(Math.sin(i / 10) * 8000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// a fake engine: reads stdin, writes a WAV to --output_file, or fails when the text says "FAIL"
const fakeEngine = (() => {
  const p = join(dir, 'fake-piper');
  writeFileSync(p, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const out = args[args.indexOf('--output_file') + 1];
let text = '';
process.stdin.on('data', (d) => { text += d; });
process.stdin.on('end', () => {
  if (text.includes('FAIL')) { process.stderr.write('boom'); process.exit(3); }
  if (args.includes('--version')) { process.stdout.write('1.8.0'); return; }
  fs.writeFileSync(out, Buffer.from(process.env.FAKE_WAV_HEX, 'hex'));
});
`);
  chmodSync(p, 0o755);
  return p;
})();

const fakeVoice = (modelBytes) => {
  const name = `voice-${createHash('sha256').update(modelBytes).digest('hex').slice(0, 8)}.onnx`;
  const model = join(dir, name);
  writeFileSync(model, modelBytes);
  writeFileSync(join(dir, `${name}.json`), '{}');
  return {voices: {'fake-voice': {file: name, config: `${name}.json`, dataset: {name: 'FakeSet', url: 'https://example.test/fakeset'}, licenceUrl: 'https://creativecommons.org/licenses/by/4.0/', sha256: createHash('sha256').update(modelBytes).digest('hex'), bytes: modelBytes.length, lang: 'ar', label: 'fake', licence: 'CC BY 4.0', attribution: 'fake voice (CC BY 4.0) · Piper (GPL-3.0-or-later)', minEngine: '1.5.0', url: ''}}, model};
};

process.env.RMCP_PIPER_BIN = fakeEngine;
process.env.FAKE_WAV_HEX = wav(0.5).toString('hex');
process.env.RMCP_PIPER_MODEL_DIR = dir;

test('with nothing installed the refusals name what is missing', async () => {
  const saved = process.env.RMCP_PIPER_BIN;
  delete process.env.RMCP_PIPER_BIN;
  process.env.RMCP_PIPER_PYTHON = join(dir, 'no-python-here');
  const engine = await engineStatus();
  assert.equal(engine.ok, false);
  assert.equal(engine.code, 'PIPER_ENGINE_MISSING');
  assert.match(engine.message, /pip install piper-tts/);
  const voice = voiceStatus('ar_JO-clartts-medium', {'ar_JO-clartts-medium': {...VOICES['ar_JO-clartts-medium'], file: 'absent.onnx'}});
  assert.equal(voice.code, 'PIPER_MODEL_MISSING');
  await assert.rejects(synthesize({text: 'مرحبا'}), (e) => e instanceof PiperError && e.code === 'PIPER_MODEL_MISSING');
  process.env.RMCP_PIPER_BIN = saved;
});

test('the voice checksum is checked before anything runs', () => {
  const model = join(dir, 'bad.onnx');
  writeFileSync(model, Buffer.from('not the real model'));
  writeFileSync(join(dir, 'bad.onnx.json'), '{}');
  const voices = {'ar_JO-clartts-medium': {...VOICES['ar_JO-clartts-medium'], file: 'bad.onnx', config: 'bad.onnx.json'}};
  const v = voiceStatus('ar_JO-clartts-medium', voices);
  assert.equal(v.ok, false);
  assert.equal(v.code, 'PIPER_MODEL_BAD_SHA');
  assert.equal(v.expected, VOICES['ar_JO-clartts-medium'].sha256);
  assert.match(v.message, /download it again/);
});

test('a voice without its config file is refused as incomplete', () => {
  const name = 'lonely.onnx';
  writeFileSync(join(dir, name), Buffer.from('model with no json beside it'));
  const voices = {'ar_JO-clartts-medium': {...VOICES['ar_JO-clartts-medium'], file: name, config: `${name}.json`}};
  const v = voiceStatus('ar_JO-clartts-medium', voices);
  assert.equal(v.code, 'PIPER_MODEL_INCOMPLETE');
  assert.match(v.missing, /\.json$/);
});

test('text guards: empty, too long, unknown voice', async () => {
  await assert.rejects(synthesize({text: '   '}), (e) => e.code === 'PIPER_TEXT_EMPTY');
  await assert.rejects(synthesize({text: 'ا'.repeat(2001)}), (e) => e.code === 'PIPER_TEXT_TOO_LONG');
  await assert.rejects(synthesize({text: 'مرحبا', voiceId: 'nope'}), (e) => e.code === 'PIPER_VOICE_UNKNOWN');
  assert.ok(EXCLUDED_VOICES['ar_JO-kareem-low'], 'the excluded voices carry a reason');
});

test('a real WAV comes back with its duration read from the file, and a licence record', async () => {
  const {voices} = fakeVoice(Buffer.from('model bytes for the success path'));
  const r = await synthesize({text: 'أهلاً بكم في مونتاج', voiceId: 'fake-voice', voices, outPath: join(dir, 'ok.wav')});
  assert.equal(r.bytes, 44 + 22050);
  assert.equal(r.durationSec, 0.5);
  assert.equal(r.sampleRate, 22050);
  assert.equal(r.channels, 1);
  assert.equal(r.voice.licence, 'CC BY 4.0');
  assert.match(r.attribution, /CC BY 4\.0/);
  assert.equal(r.engine.kind, 'binary');
  const rec = licenceRecord(r);
  assert.equal(rec.engineLicence, 'GPL-3.0-or-later');
  assert.equal(rec.dataset.url, 'https://example.test/fakeset', 'the sidecar names the dataset');
  assert.equal(rec.licenceUrl, 'https://creativecommons.org/licenses/by/4.0/', 'and the licence url');
  assert.match(rec.attribution, /fake voice/);
  assert.equal(rec.voice, 'fake-voice');
  assert.equal(rec.audioSha256, r.sha256);
  assert.equal(rec.textSha256, createHash('sha256').update(r.text).digest('hex'));
  const side = writeSidecar(r, join(dir, 'ok.json'));
  assert.ok(existsSync(side));
  assert.equal(JSON.parse(readFileSync(side, 'utf8')).voiceLicence, 'CC BY 4.0');
});

test('an engine failure is reported with its output, and leaves no half-written file', async () => {
  const {voices} = fakeVoice(Buffer.from('model for the failure path'));
  const out = join(dir, 'fail.wav');
  await assert.rejects(synthesize({text: 'FAIL please', voiceId: 'fake-voice', voices, outPath: out}), (e) => {
    assert.equal(e.code, 'PIPER_FAILED');
    assert.match(e.detail, /boom/);
    return true;
  });
  assert.equal(existsSync(out), false);
});

test('a file that is not a WAV is refused, not passed on', () => {
  assert.throws(() => wavInfo(Buffer.from('RIFF....WAVEnot-really')), (e) => e.code === 'PIPER_BAD_WAV');
  assert.throws(() => wavInfo(Buffer.alloc(10)), (e) => e.code === 'PIPER_BAD_WAV');
});

test('status lists the shipped voice with its licence and the excluded ones with a reason', async () => {
  const st = await piperStatus();
  assert.equal(st.engine.ok, true);
  assert.ok(st.voices.some((v) => v.id === 'ar_JO-clartts-medium' && v.licence === 'CC BY 4.0'));
  assert.equal(Object.keys(st.excluded).length, 2);
  assert.match(st.note, /GPL-3\.0-or-later/);
});

test('the real engine, when this machine has one (RMCP_PIPER_REAL=1)', {skip: process.env.RMCP_PIPER_REAL !== '1'}, async () => {
  // point at the machine's real engine and model: RMCP_PIPER_REAL_PYTHON, RMCP_PIPER_REAL_MODEL
  delete process.env.RMCP_PIPER_BIN;
  if (process.env.RMCP_PIPER_REAL_PYTHON) process.env.RMCP_PIPER_PYTHON = process.env.RMCP_PIPER_REAL_PYTHON;
  if (process.env.RMCP_PIPER_REAL_MODEL) {
    copyFileSync(process.env.RMCP_PIPER_REAL_MODEL, join(dir, 'ar_JO-clartts-medium.onnx'));
    copyFileSync(`${process.env.RMCP_PIPER_REAL_MODEL}.json`, join(dir, 'ar_JO-clartts-medium.onnx.json'));
  }
  const st = await piperStatus();
  assert.ok(st.ok, JSON.stringify(st));
  const r = await synthesize({text: 'أهلاً بكم في مونتاج، ده اختبار حقيقي للصوت.', outPath: join(dir, 'real.wav')});
  assert.ok(r.durationSec > 1 && r.durationSec < 15, `duration ${r.durationSec}`);
  assert.equal(r.sampleRate, 22050);
  assert.match(r.engine.version, /1\./);
});

test('the shipped attribution credits the dataset, not just the licence', () => {
  const v = VOICES['ar_JO-clartts-medium'];
  assert.match(v.attribution, /ClArTTS dataset/);
  assert.match(v.attribution, /https:\/\/www\.clartts\.com\//);
  assert.match(v.attribution, /CC BY 4\.0/);
  assert.match(v.attribution, /GPL-3\.0-or-later/);
  assert.equal(v.licenceUrl, 'https://creativecommons.org/licenses/by/4.0/');
  assert.match(v.cardUrl, /MODEL_CARD$/);
  assert.match(EXCLUDED_VOICES['ar_JO-kareem-medium'], /See URL/);
  assert.match(EXCLUDED_VOICES['ar_JO-kareem-medium'], /lessac/);
});

test('downloadVoice fetches the model, its config and the MODEL_CARD, and checks the checksum', async () => {
  const modelBytes = Buffer.from('a stand-in model for the download test');
  const sha = createHash('sha256').update(modelBytes).digest('hex');
  const served = new Map([
    ['/model', modelBytes],
    ['/model.json', Buffer.from('{}')],
    ['/MODEL_CARD', Buffer.from('# Model card for the test voice')],
  ]);
  const srv = createServer((req, res) => {
    const b = served.get(req.url);
    if (!b) { res.writeHead(404); return res.end(); }
    res.end(b);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  srv.unref();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const voices = {'test-voice': {file: 'test.onnx', config: 'test.onnx.json', bytes: modelBytes.length, sha256: sha, licence: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/', dataset: {name: 'D', url: 'https://example.test/'}, attribution: 'a', minEngine: '1.5.0', url: `${base}/model`, cardUrl: `${base}/MODEL_CARD`}};
  const out = join(dir, 'dl');
  const r = await downloadVoice({voiceId: 'test-voice', dir: out, voices});
  assert.equal(r.ok, true);
  assert.ok(existsSync(join(out, 'test.onnx')));
  assert.ok(existsSync(join(out, 'test.onnx.json')));
  assert.ok(existsSync(join(out, 'MODEL_CARD')), 'the model card is kept next to the voice');
  assert.equal(readFileSync(join(out, 'MODEL_CARD'), 'utf8'), '# Model card for the test voice');
  const badVoices = {'test-voice': {...voices['test-voice'], sha256: 'f'.repeat(64)}};
  await assert.rejects(downloadVoice({voiceId: 'test-voice', dir: join(dir, 'dl2'), voices: badVoices}), (e) => e.code === 'PIPER_MODEL_BAD_SHA');
  assert.equal(existsSync(join(dir, 'dl2', 'test.onnx')), false);
  srv.closeAllConnections?.();
  srv.close();
});
