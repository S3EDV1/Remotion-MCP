// Piper TTS: the voice engine behind the `tts-piper` node.
//
// Nothing large is committed: the engine is a Python package installed at runtime (GPL-3.0-or-later)
// and the voice is a model file downloaded at runtime (CC BY 4.0, attribution required). This module
// resolves both, refuses loudly when either is missing, checks the model's checksum before use, and
// returns a real WAV with its duration read from the file itself.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, statSync, writeFileSync, unlinkSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname, join} from 'node:path';

export class PiperError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

// One entry per voice, each checked on its own. The engine licence never carries a voice licence.
export const VOICES = {
  'ar_JO-clartts-medium': {
    file: 'ar_JO-clartts-medium.onnx',
    config: 'ar_JO-clartts-medium.onnx.json',
    bytes: 63221984,
    sha256: '51b34b7b88800a6c76ec6e7ea9a6f968b7c8a76803ca7cf4410b0fc801bc8a09',
    lang: 'ar',
    label: 'العربية (فصحى)',
    licence: 'CC BY 4.0',
    licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    dataset: {name: 'ClArTTS', url: 'https://www.clartts.com/'},
    attribution: 'Voice: ar_JO-clartts-medium, trained on the ClArTTS dataset (https://www.clartts.com/), CC BY 4.0 · Engine: Piper (GPL-3.0-or-later)',
    minEngine: '1.5.0',
    url: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/ar/ar_JO/clartts/medium/ar_JO-clartts-medium.onnx',
    cardUrl: 'https://huggingface.co/rhasspy/piper-voices/raw/main/ar/ar_JO/clartts/medium/MODEL_CARD',
  },
};
// Named so the registry and the UI never offer a voice that has not been checked.
// Checked against each voice's own MODEL_CARD on 1 Dec 2026, not assumed:
//   kareem: dataset https://github.com/AliMokhammad/arabicttstrain/ with "License: See URL" (no stated
//   licence), finetuned from the lessac voice. Nothing states what a redistribution may do, so it is
//   not offered. clartts: dataset https://www.clartts.com/, "Attribution 4.0 International", offered.
export const EXCLUDED_VOICES = {
  'ar_JO-kareem-low': 'its MODEL_CARD names a dataset licensed only as "See URL" and says it is finetuned from the lessac voice; no stated licence for the voice, so it is not offered',
  'ar_JO-kareem-medium': 'its MODEL_CARD names a dataset licensed only as "See URL" and says it is finetuned from the lessac voice; no stated licence for the voice, so it is not offered',
};

const dataDir = () => process.env.RMCP_DATA_DIR || join(homedir(), '.remotion-mcp');
export const modelDir = () => process.env.RMCP_PIPER_MODEL_DIR || join(dataDir(), 'piper');
export const engineBin = () => process.env.RMCP_PIPER_BIN || join(modelDir(), 'bin', 'piper');
export const enginePython = () => process.env.RMCP_PIPER_PYTHON || 'python3';

const run = (cmd, args, {input, timeoutMs = 120000} = {}) => new Promise((resolve) => {
  let child;
  try {
    child = spawn(cmd, args, {stdio: ['pipe', 'pipe', 'pipe']});
  } catch (e) {
    resolve({code: -1, out: '', err: String(e?.message || e)});
    return;
  }
  let out = '', err = '';
  const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } }, timeoutMs);
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('error', (e) => { clearTimeout(t); resolve({code: -1, out, err: String(e?.message || e)}); });
  child.on('close', (code) => { clearTimeout(t); resolve({code, out, err}); });
  if (input != null) { child.stdin.end(input); } else { child.stdin.end(); }
});

// ---- WAV: read the duration from the file, do not guess it from the text
export function wavInfo(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new PiperError('PIPER_BAD_WAV', 'the engine did not produce a WAV file');
  }
  let off = 12, byteRate = 0, dataBytes = 0, sampleRate = 0, channels = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ' && off + 16 <= buf.length) {
      channels = buf.readUInt16LE(off + 10);
      sampleRate = buf.readUInt32LE(off + 12);
      byteRate = buf.readUInt32LE(off + 16);
    } else if (id === 'data') {
      dataBytes = Math.min(size, buf.length - off - 8);
    }
    off += 8 + size + (size % 2);
  }
  if (!byteRate || !dataBytes) throw new PiperError('PIPER_BAD_WAV', 'the WAV has no audio data');
  return {sampleRate, channels, durationSec: Number((dataBytes / byteRate).toFixed(3)), bytes: buf.length};
}

// ---- model: present, the right size, and the checksum from this file
const shaCache = new Map();
export function modelSha256(path) {
  if (shaCache.has(path)) return shaCache.get(path);
  const buf = readFileSync(path);
  const hex = createHash('sha256').update(buf).digest('hex');
  shaCache.set(path, hex);
  return hex;
}

export function voiceStatus(voiceId = 'ar_JO-clartts-medium', voices = VOICES) {
  const v = voices[voiceId];
  if (!v) return {id: voiceId, ok: false, code: 'PIPER_VOICE_UNKNOWN', message: `unknown voice ${voiceId}`};
  const path = process.env.RMCP_PIPER_MODEL && voiceId === 'ar_JO-clartts-medium' ? process.env.RMCP_PIPER_MODEL : join(modelDir(), v.file);
  if (!existsSync(path)) {
    return {id: voiceId, ok: false, code: 'PIPER_MODEL_MISSING', path, message: `the voice model is not on this machine (${path})`, licence: v.licence};
  }
  // Piper needs the voice's json beside the model; half a voice is not a voice.
  const cfg = process.env.RMCP_PIPER_MODEL && voiceId === 'ar_JO-clartts-medium'
    ? `${process.env.RMCP_PIPER_MODEL}.json`
    : join(modelDir(), v.config || `${v.file}.json`);
  if (!existsSync(cfg)) {
    return {id: voiceId, ok: false, code: 'PIPER_MODEL_INCOMPLETE', path, missing: cfg, message: `the voice model is missing its config file (${cfg})`, licence: v.licence};
  }
  const bytes = statSync(path).size;
  const sha = modelSha256(path);
  if (sha !== v.sha256) {
    return {id: voiceId, ok: false, code: 'PIPER_MODEL_BAD_SHA', path, bytes, sha256: sha, expected: v.sha256, message: 'the voice model file does not match its checksum; delete it and download it again', licence: v.licence};
  }
  return {id: voiceId, ok: true, path, bytes, sha256: sha, licence: v.licence, licenceUrl: v.licenceUrl || null, dataset: v.dataset || null, attribution: v.attribution, label: v.label, minEngine: v.minEngine, card: existsSync(join(modelDir(), 'MODEL_CARD')) ? join(modelDir(), 'MODEL_CARD') : null};
}

export async function engineStatus() {
  const bin = engineBin();
  if (existsSync(bin)) {
    const r = await run(bin, ['--version'], {timeoutMs: 20000});
    if (r.code === 0) return {ok: true, kind: 'binary', path: bin, version: (r.out + r.err).trim().split('\n')[0]};
    return {ok: false, code: 'PIPER_ENGINE_BROKEN', path: bin, message: (r.err || r.out).trim().slice(0, 300)};
  }
  // no binary: is the Python package importable? (pip install piper-tts in a venv)
  const r = await run(enginePython(), ['-c', 'import piper, importlib.metadata as m; print(m.version("piper-tts"))'], {timeoutMs: 30000});
  if (r.code === 0) return {ok: true, kind: 'python', path: enginePython(), version: r.out.trim()};
  return {ok: false, code: 'PIPER_ENGINE_MISSING', message: 'the Piper engine is not installed here: pip install piper-tts (GPL-3.0-or-later) in a virtualenv, or set RMCP_PIPER_BIN', detail: (r.err || '').trim().slice(0, 300)};
}

export async function piperStatus(voiceId = 'ar_JO-clartts-medium', {voices = VOICES} = {}) {
  const [engine, voice] = [await engineStatus(), voiceStatus(voiceId, voices)];
  return {
    ok: engine.ok && voice.ok,
    engine,
    voice,
    voices: Object.entries(voices).map(([id, v]) => ({id, label: v.label, licence: v.licence, minEngine: v.minEngine})),
    excluded: EXCLUDED_VOICES,
    note: 'the engine is GPL-3.0-or-later and installed at runtime; each voice is licensed on its own and attribution is required where the audio is produced',
  };
}

// ---- synthesis
export async function synthesize({text, voiceId = 'ar_JO-clartts-medium', speed = 1, outPath, timeoutMs = 300000, voices = VOICES} = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) throw new PiperError('PIPER_TEXT_EMPTY', 'there is no text to speak');
  if (clean.length > 2000) throw new PiperError('PIPER_TEXT_TOO_LONG', 'the script for one scene is at most 2000 characters');
  const voice = voiceStatus(voiceId, voices);
  if (!voice.ok) throw new PiperError(voice.code, voice.message, {voice});
  const engine = await engineStatus();
  if (!engine.ok) throw new PiperError(engine.code, engine.message, {engine});
  const out = outPath || join(modelDir(), `tts-${Date.now().toString(36)}.wav`);
  mkdirSync(dirname(out), {recursive: true});
  const rate = Math.min(2, Math.max(0.5, Number(speed) || 1));
  const args = engine.kind === 'binary'
    ? ['--model', voice.path, '--output_file', out, '--length_scale', String(1 / rate)]
    : ['-m', 'piper', '--model', voice.path, '--output_file', out, '--length_scale', String(1 / rate)];
  const r = await run(engine.kind === 'binary' ? engine.path : enginePython(), args, {input: clean + '\n', timeoutMs});
  if (r.code !== 0) {
    try { unlinkSync(out); } catch { /* nothing to remove */ }
    throw new PiperError('PIPER_FAILED', 'the engine could not produce audio for this text', {detail: (r.err || r.out).trim().slice(0, 500), code2: r.code});
  }
  if (!existsSync(out)) throw new PiperError('PIPER_NO_OUTPUT', 'the engine finished but wrote no file');
  const buf = readFileSync(out);
  const info = wavInfo(buf);
  return {
    path: out,
    bytes: info.bytes,
    sha256: createHash('sha256').update(buf).digest('hex'),
    durationSec: info.durationSec,
    sampleRate: info.sampleRate,
    channels: info.channels,
    voice: {id: voice.id, label: voice.label, licence: voice.licence, licenceUrl: voice.licenceUrl || null, dataset: voice.dataset || null, sha256: voice.sha256},
    engine: {kind: engine.kind, version: engine.version},
    attribution: voice.attribution,
    text: clean,
  };
}

// ---- download a voice at runtime: the model, its config, and the voice's MODEL_CARD, kept beside it
export async function downloadVoice({voiceId = 'ar_JO-clartts-medium', dir = modelDir(), fetchImpl = fetch, voices = VOICES} = {}) {
  const v = voices[voiceId];
  if (!v) throw new PiperError('PIPER_VOICE_UNKNOWN', `unknown voice ${voiceId}`);
  mkdirSync(dir, {recursive: true});
  const get = async (url, dest) => {
    const r = await fetchImpl(url);
    if (!r.ok) throw new PiperError('PIPER_DOWNLOAD_FAILED', `could not download ${url} (${r.status})`, {status: r.status});
    const buf = Buffer.from(await r.arrayBuffer());
    writeFileSync(dest, buf);
    return buf;
  };
  const model = join(dir, v.file);
  const buf = await get(v.url, model);
  if (buf.length !== v.bytes || createHash('sha256').update(buf).digest('hex') !== v.sha256) {
    try { unlinkSync(model); } catch { /* nothing to remove */ }
    throw new PiperError('PIPER_MODEL_BAD_SHA', 'the downloaded voice does not match its recorded size and checksum; it was removed');
  }
  await get(`${v.url}.json`, join(dir, v.config));
  if (v.cardUrl) await get(v.cardUrl, join(dir, 'MODEL_CARD'));
  return {ok: true, dir, model, config: join(dir, v.config), card: v.cardUrl ? join(dir, 'MODEL_CARD') : null, bytes: buf.length, sha256: v.sha256};
}

// ---- the licence record that travels with generated audio
export function licenceRecord(result) {
  return {
    kind: 'tts-piper',
    voice: result.voice.id,
    voiceLicence: result.voice.licence,
    engine: 'Piper',
    engineLicence: 'GPL-3.0-or-later',
    engineVersion: result.engine.version,
    licenceUrl: result.voice.licenceUrl || null,
    dataset: result.voice.dataset || null,
    attribution: result.attribution,
    textSha256: createHash('sha256').update(result.text).digest('hex'),
    audioSha256: result.sha256,
    durationSec: result.durationSec,
    generatedAt: new Date().toISOString(),
  };
}

// Write a small file the renderer can read, so a missing engine never leaves a silent scene.
export function writeSidecar(result, path) {
  writeFileSync(path, JSON.stringify(licenceRecord(result), null, 2));
  return path;
}
