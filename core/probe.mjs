// What the finished file actually is, checked against what the timeline asked for.
// The runner reads it with ffprobe; the Worker compares it before a run may be called done.
// Pure functions here, so the comparison is tested without a renderer or ffprobe.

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

// Compare a probe against the timeline and ratio the run was created from.
export function checkProbe(probe, {timeline, ratio}) {
  const problems = [];
  if (!probe) return {ok: false, problems: [{code: 'PROBE_MISSING', message: 'the runner sent no ffprobe data'}]};
  const scenes = Array.isArray(timeline?.scenes) ? timeline.scenes : [];
  const expectedSec = scenes.reduce((a, s) => a + (Number(s?.durationSec) || 0), 0);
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
  // audio is optional, but when the timeline has a voice scene the file must carry audio
  const wantsAudio = scenes.some((s) => s?.audio || s?.voice || s?.type === 'voice');
  if (wantsAudio && !probe.audio) problems.push({code: 'AUDIO_MISSING', message: 'the timeline asks for a voice and the file has no audio stream'});
  return {ok: problems.length === 0, problems};
}
