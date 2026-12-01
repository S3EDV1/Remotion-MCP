// What the finished file actually is, checked against what the timeline asked for.
// The runner reads it with ffprobe; the Worker compares it before a run may be called done.
// Pure functions here, so the comparison is tested without a renderer or ffprobe.
import {audioRequest} from './audio.mjs';

export const DIMENSIONS = {
  '9x16': {width: 1080, height: 1920},
  '16x9': {width: 1920, height: 1080},
  '1x1': {width: 1080, height: 1080},
  '4x5': {width: 1080, height: 1350},
};

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const ratioOf = (s) => {
  if (!s || typeof s !== 'string' || !s.includes('/')) return null;
  const [a, b] = s.split('/').map(Number);
  return b ? a / b : null;
};

// ffprobe -print_format json -show_format -show_streams
export function parseProbe(json) {
  const streams = Array.isArray(json?.streams) ? json.streams : [];
  const video = streams.find((s) => s.codec_type === 'video') || null;
  const audio = streams.find((s) => s.codec_type === 'audio') || null;
  const durationSec = num(json?.format?.duration) ?? num(video?.duration) ?? null;
  return {
    durationSec,
    sizeBytes: num(json?.format?.size) ?? null,
    formatName: json?.format?.format_name || null,
    video: video ? {
      codec: video.codec_name || null,
      width: num(video.width),
      height: num(video.height),
      fps: ratioOf(video.r_frame_rate || video.avg_frame_rate),
      frames: num(video.nb_frames),
      durationSec: num(video.duration),
    } : null,
    audio: audio ? {
      codec: audio.codec_name || null,
      channels: num(audio.channels),
      sampleRate: num(audio.sample_rate),
      durationSec: num(audio.duration),
    } : null,
    probedAt: new Date().toISOString(),
  };
}

export const toleranceFor = (expectedSec) => Math.max(1.5, expectedSec * 0.05);

// How long the file should be. A scene that asks for a voice has no fixed length until the WAV exists,
// so the runner reports what it measured from each WAV and this adds it up: voiced scenes use the
// reported length, every other scene uses the duration the timeline declared.
// Returns the total and the ids of the scenes that carry speech.
export function expectedSeconds({timeline, audio = null}) {
  const reported = new Map();
  for (const a of Array.isArray(audio) ? audio : []) {
    if (a && typeof a.sceneId === 'string') reported.set(a.sceneId, Number(a.finalSec));
  }
  const scenes = Array.isArray(timeline?.scenes) ? timeline.scenes : [];
  let total = 0;
  const voiced = [];
  for (const s of scenes) {
    if (audioRequest(s)) {
      voiced.push(s.id);
      const v = reported.get(s.id);
      total += Number.isFinite(v) && v > 0 ? v : Number(s?.durationSec) || 0;
    } else {
      total += Number(s?.durationSec) || 0;
    }
  }
  return {total, voiced};
}

// Compare a probe against the timeline and ratio the run was created from.
// `audio` is what the runner measured from the WAVs it generated, one {sceneId, finalSec} per voiced
// scene; without it a timeline that asks for speech cannot be checked, so that is a refusal too.
export function checkProbe(probe, {timeline, ratio, audio = null}) {
  const problems = [];
  if (!probe) return {ok: false, problems: [{code: 'PROBE_MISSING', message: 'the runner sent no ffprobe data'}]};
  const {total: expectedSec, voiced} = expectedSeconds({timeline, audio});
  const tol = toleranceFor(expectedSec);
  if (probe.durationSec == null) problems.push({code: 'PROBE_NO_DURATION', message: 'the file reports no duration'});
  else if (expectedSec > 0 && Math.abs(probe.durationSec - expectedSec) > tol) {
    problems.push({code: 'DURATION_MISMATCH', message: `the file is ${probe.durationSec.toFixed(2)}s, the timeline is ${expectedSec.toFixed(2)}s (allowed ${tol.toFixed(2)}s)`, expected: expectedSec, actual: probe.durationSec});
  }
  const want = DIMENSIONS[ratio];
  if (!probe.video) problems.push({code: 'NO_VIDEO_STREAM', message: 'the file has no video stream'});
  else if (want && (probe.video.width !== want.width || probe.video.height !== want.height)) {
    problems.push({code: 'DIMENSIONS_MISMATCH', message: `the file is ${probe.video.width}x${probe.video.height}, ${ratio} is ${want.width}x${want.height}`, expected: want, actual: {width: probe.video.width, height: probe.video.height}});
  }
  const fps = Number(timeline?.meta?.fps) || 30;
  if (probe.video?.fps && Math.abs(probe.video.fps - fps) > 0.01) {
    problems.push({code: 'FPS_MISMATCH', message: `the file is ${probe.video.fps}fps, the timeline is ${fps}fps`, expected: fps, actual: probe.video.fps});
  }
  // Audio is optional, but a scene with a tts-piper voice (audio.kind === 'tts') means the file must
  // carry an audio stream, and the runner must have reported the length it rendered each voice at.
  if (voiced.length) {
    if (!Array.isArray(audio)) {
      problems.push({code: 'AUDIO_REPORT_MISSING', message: `the timeline asks for a voice in ${voiced.join(', ')} and the runner sent no audio lengths to check the file against`});
    }
    if (!probe.audio) problems.push({code: 'AUDIO_MISSING', message: `the timeline asks for a voice in ${voiced.join(', ')} and the file has no audio stream`});
    // The audio stream spans the whole file (Remotion pads the gaps with silence), so a stream that
    // stops short means the voice was cut off.
    else if (probe.audio.durationSec != null && probe.audio.durationSec + 0.25 < expectedSec) {
      problems.push({code: 'AUDIO_SHORT', message: `the audio stream is ${probe.audio.durationSec}s but the file should run ${expectedSec.toFixed(2)}s`, expected: expectedSec, actual: probe.audio.durationSec});
    }
  }
  return {ok: problems.length === 0, problems};
}
