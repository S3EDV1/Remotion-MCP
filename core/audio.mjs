// Scene audio: a voice request inside a scene becomes a real WAV before the renderer starts.
//
// A scene may carry `audio: {kind: 'tts', text, voice?, speed?}`. This module synthesises it with
// core/piper.mjs, reads the length from the WAV header itself, puts the file where Remotion can serve
// it (the task's own public folder), writes the licence sidecar beside it, and hands back a copy of the
// timeline whose scene lengths follow the audio. The original timeline is never modified: a run's
// snapshot stays exactly what was asked for, and the prepared copy only ever exists inside the task.
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {EXCLUDED_VOICES, PiperError, VOICES, licenceRecord, synthesize, wavInfo, writeSidecar} from './piper.mjs';

export const AUDIO_KINDS = ['tts'];

export const AUDIO_LIMITS = {
  text: 2000,
  // 50 ms kept after the last loud sample so a soft final consonant is not clipped; tuned by ear
  // later if the voice sounds cut off.
  silence: {thresholdDb: -45, keepLeadSec: 0.02, keepTailSec: 0.05},
  speed: {min: 0.5, max: 2},
  tailPadSec: {min: 0, max: 5, default: 0.35},
  sceneSec: {min: 0.5, max: 60},
};

export const DEFAULT_VOICE = 'ar_JO-clartts-medium';

export const round3 = (n) => Math.round(n * 1000) / 1000;
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// Piper puts its own silence at both ends of every WAV (a real one measured 0.168 s before the first
// word and 0.116 s after the last). Left alone, that silence lands in the video: the voice starts late
// and the tail is the pad plus whatever the engine left. So the WAV is trimmed to the speech itself,
// with a 20 ms pre-roll so the first consonant is not clipped, and the amounts removed are recorded.
// Only 16-bit PCM is handled (what Piper writes); anything else is returned untouched.
export function trimSilence(buf, {thresholdDb = AUDIO_LIMITS.silence.thresholdDb, keepLeadSec = AUDIO_LIMITS.silence.keepLeadSec, keepTailSec = AUDIO_LIMITS.silence.keepTailSec} = {}) {
  const info = wavInfo(buf);
  let off = 12, dataStart = -1, dataLen = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'data') { dataStart = off + 8; dataLen = Math.min(size, buf.length - off - 8); break; }
    off += 8 + size + (size % 2);
  }
  if (dataStart < 0 || !dataLen) return {buffer: buf, leadSec: 0, tailSec: 0, changed: false};
  const channels = info.channels || 1;
  const frameBytes = channels * 2;
  const frames = Math.floor(dataLen / frameBytes);
  const threshold = Math.round(32768 * Math.pow(10, thresholdDb / 20));
  const loud = (i) => {
    for (let c = 0; c < channels; c++) if (Math.abs(buf.readInt16LE(dataStart + i * frameBytes + c * 2)) > threshold) return true;
    return false;
  };
  let first = -1;
  for (let i = 0; i < frames; i++) if (loud(i)) { first = i; break; }
  if (first < 0) return {buffer: buf, leadSec: 0, tailSec: 0, changed: false}; // all silence: not ours to cut
  let last = first;
  for (let i = frames - 1; i >= first; i--) if (loud(i)) { last = i; break; }
  const sr = info.sampleRate || 22050;
  const start = Math.max(0, first - Math.round(keepLeadSec * sr));
  const end = Math.min(frames, last + 1 + Math.round(keepTailSec * sr));
  const leadSec = round3(start / sr);
  const tailSec = round3((frames - end) / sr);
  if (start === 0 && end === frames) return {buffer: buf, leadSec: 0, tailSec: 0, changed: false};
  const data = buf.subarray(dataStart + start * frameBytes, dataStart + end * frameBytes);
  const header = Buffer.from(buf.subarray(0, dataStart));
  header.writeUInt32LE(36 + data.length, 4);       // RIFF size
  header.writeUInt32LE(data.length, dataStart - 4); // data size
  return {buffer: Buffer.concat([header, data]), leadSec, tailSec, changed: true};
}

// The frames a scene takes, using the same arithmetic as src/Main.tsx (Math.round(sec * fps)).
export const sceneFrames = (sec, fps) => Math.round(Number(sec) * fps);
export const timelineFrames = (timeline, fps) =>
  (timeline?.scenes || []).reduce((a, s) => a + sceneFrames(Number(s?.durationSec) || 0, fps), 0);

// What a scene is asking for, or null when it asks for nothing. Kept pure so the validator, the
// renderer and the tests all read a scene the same way.
export function audioRequest(scene) {
  const a = scene?.audio;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  if (a.kind !== 'tts') return null;
  const tail = Number(a.tailPadSec);
  return {
    text: String(a.text ?? '').replace(/\s+/g, ' ').trim(),
    voiceId: a.voice || DEFAULT_VOICE,
    speed: Number(a.speed) || 1,
    tailPadSec: Number.isFinite(tail) ? Math.min(AUDIO_LIMITS.tailPadSec.max, Math.max(AUDIO_LIMITS.tailPadSec.min, tail)) : AUDIO_LIMITS.tailPadSec.default,
  };
}

export const hasAudio = (timeline) => (timeline?.scenes || []).some((s) => !!audioRequest(s));

// Prepare every voice in a timeline, inside the task's own folder.
//   dir      the task folder (data/tasks/<id>)
//   timeline the timeline as it was submitted; not modified
// Returns {timeline, publicDir, licencesPath, audio}; `publicDir` is null when nothing is voiced.
export async function prepareAudio({dir, timeline, synthesizeImpl = synthesize, voices = VOICES} = {}) {
  const scenes = Array.isArray(timeline?.scenes) ? timeline.scenes : [];
  const fps = Number(timeline?.meta?.fps) || 30;
  if (!scenes.some((s) => audioRequest(s))) {
    return {timeline, publicDir: null, licencesPath: null, audio: null};
  }
  if (!dir) throw new PiperError('AUDIO_NO_TASK_DIR', 'a voiced timeline needs the task folder to write the audio into');

  const publicDir = join(dir, 'public');
  const audioDir = join(publicDir, 'audio');
  mkdirSync(audioDir, {recursive: true});

  const prepared = [];
  const records = [];
  const preparedScenes = [];

  for (const scene of scenes) {
    const req = audioRequest(scene);
    if (!req) {
      preparedScenes.push(scene);
      continue;
    }
    const file = `${scene.id}.wav`;
    const wavPath = join(audioDir, file);
    let result;
    try {
      result = await synthesizeImpl({text: req.text, voiceId: req.voiceId, speed: req.speed, outPath: wavPath, voices});
    } catch (e) {
      throw new PiperError('AUDIO_FAILED', `scene ${scene.id} could not be voiced: ${e?.message || e}`, {
        sceneId: scene.id, cause: e?.code || null, detail: e?.detail || null,
      });
    }
    if (!existsSync(wavPath)) {
      throw new PiperError('AUDIO_FAILED', `scene ${scene.id}: the engine reported success but wrote no WAV`, {sceneId: scene.id, cause: 'AUDIO_NO_FILE'});
    }
    // Trim the engine's own silence so the voice starts at the scene start and the tail is the pad.
    const raw = readFileSync(wavPath);
    const cut = trimSilence(raw);
    if (cut.changed) {
      writeFileSync(wavPath, cut.buffer);
      result = {...result, sha256: sha256(cut.buffer), durationSec: wavInfo(cut.buffer).durationSec};
    }
    // The length comes from the file, not from the engine's word and not from the timeline's guess.
    let info;
    try {
      info = wavInfo(readFileSync(wavPath));
    } catch (e) {
      throw new PiperError('AUDIO_FAILED', `scene ${scene.id}: the generated file is not a usable WAV (${e?.message || e})`, {sceneId: scene.id, cause: e?.code || null});
    }
    const sidecarPath = writeSidecar(result, `${wavPath}.licence.json`);
    const declaredSec = Number(scene.durationSec) || 0;
    const finalSec = Math.max(AUDIO_LIMITS.sceneSec.min, Math.min(AUDIO_LIMITS.sceneSec.max, round3(info.durationSec + req.tailPadSec)));
    const record = {
      sceneId: scene.id,
      declaredSec,
      audioSec: info.durationSec,
      tailPadSec: req.tailPadSec,
      finalSec,
      frames: sceneFrames(finalSec, fps),
      adjusted: Math.abs(declaredSec - finalSec) > 1 / fps,
      file: `audio/${file}`,
      sidecar: `${file}.licence.json`,
      bytes: statSync(wavPath).size,
      trimmedLeadSec: cut.leadSec,
      trimmedTailSec: cut.tailSec,
      sampleRate: info.sampleRate,
      channels: info.channels,
      voice: result.voice.id,
      licence: result.voice.licence,
      licenceUrl: result.voice.licenceUrl || null,
      attribution: result.attribution,
      record: licenceRecord(result),
    };
    prepared.push(record);
    records.push(record.record);
    preparedScenes.push({
      ...scene,
      durationSec: finalSec,
      audio: {
        kind: 'tts',
        src: `audio/${file}`,
        durationSec: info.durationSec,
        voice: result.voice.id,
        licence: result.voice.licence,
        licenceUrl: result.voice.licenceUrl || null,
        attribution: result.attribution,
      },
    });
  }

  const outTimeline = {...timeline, scenes: preparedScenes};
  const licencesPath = join(dir, 'audio-licences.json');
  const licences = {
    kind: 'audio-licences',
    generatedAt: new Date().toISOString(),
    fps,
    attribution: [...new Set(prepared.map((r) => r.attribution))],
    engine: {name: 'Piper', licence: 'GPL-3.0-or-later', note: 'installed at runtime, not distributed with this repo'},
    scenes: prepared.map((r) => ({
      sceneId: r.sceneId, file: r.file, sidecar: r.sidecar, voice: r.voice, licence: r.licence,
      licenceUrl: r.licenceUrl, attribution: r.attribution, audioSec: r.audioSec, finalSec: r.finalSec,
      trimmedLeadSec: r.trimmedLeadSec, trimmedTailSec: r.trimmedTailSec,
      record: r.record,
    })),
  };
  writeFileSync(licencesPath, JSON.stringify(licences, null, 2));

  return {
    timeline: outTimeline,
    publicDir,
    licencesPath,
    audio: {
      scenes: prepared,
      adjusted: prepared.filter((r) => r.adjusted).map((r) => ({sceneId: r.sceneId, declaredSec: r.declaredSec, finalSec: r.finalSec})),
      attribution: licences.attribution,
      licencesPath,
      framesTotal: timelineFrames(outTimeline, fps),
    },
  };
}

// Voices the renderer may offer: the checked ones, and why the others are left out.
export function offeredVoices(voices = VOICES) {
  return {offered: Object.keys(voices), excluded: EXCLUDED_VOICES};
}
