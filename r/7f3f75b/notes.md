# 7f3f75b: Piper audio in the renderer, plus the checkProbe fix from the be975b0 gate

## What changed

**A scene can carry a voice.** `audio: {kind: "tts", text, voice?, speed?, tailPadSec?}` on any scene.
`core/audio.mjs` (new) runs before Remotion starts:

- synthesises each voiced scene with `core/piper.mjs` into `data/tasks/<id>/public/audio/<scene>.wav`
  (the task's own folder, never a shared path);
- reads the length from the WAV header itself (`wavInfo`), not from the engine's word and not from the
  declared `durationSec`, and sets the scene length to `audio + tailPadSec` (default 0.35 s, 0-5);
- writes `<scene>.wav.licence.json` beside the WAV and one `audio-licences.json` for the task: voice,
  voice licence and URL, the ClArTTS dataset, the engine and its GPL licence, the text and audio hashes;
- returns a prepared copy of the timeline with `durationSec` and `audio.src` filled in. The submitted
  timeline is never modified: `project.json` keeps exactly what was asked for, `props.json` is the
  derived copy Remotion reads.
- `--public-dir=<task>/public` is passed only for a task that has audio, so a silent render keeps the
  default public folder and two renders never share an audio file.

**A missing engine fails the task** with `AUDIO_FAILED` naming the scene and carrying Piper's own code
(`PIPER_ENGINE_MISSING`, `PIPER_MODEL_MISSING`, ...). A voice is never replaced by a silent scene.
`AUDIO_FAILED` also covers an engine that claims success and writes nothing, and a file that is not a
usable WAV.

**Validation** (`core/validate.mjs`) checks the shape before anything renders: `kind` must be `tts`,
`text` required and <= 2000 characters, `speed` 0.5-2, `tailPadSec` 0-5, and `voice` must be one of the
voices this build offers - naming why an excluded voice is excluded (`SCENE_AUDIO_VOICE_UNSUPPORTED`).

**The be975b0 gate fix.** `checkProbe` keyed the audio requirement on `scene.audio || scene.voice ||
type === "voice"`; only the first of those was ever real, and no field called `voice` exists anywhere in
`validate.mjs`. It now keys on `audioRequest(scene)` - a scene whose `audio.kind === "tts"` - so a real
tts-piper scene triggers `AUDIO_MISSING`. A voiced timeline whose runner sent no audio lengths is
`AUDIO_REPORT_MISSING`, and the expected length comes from the WAVs the runner measured (`expectedSeconds`)
rather than the declared durations. An audio stream that stops before the picture does is `AUDIO_SHORT`.
The Worker passes `body.audio` through; `scripts/cloud-render.mjs` sends it in the done callback.

**Overlap/transition check.** There is no transition feature in this renderer: `src/Main.tsx` advances
`from` by `Math.round(sec * fps)` and there is no overlap, cross-fade or transition field in the timeline
schema. So the only way a file can differ from the declared total is frame rounding, and the new test
covers that at the limits (40 scenes, fractional durations): drift stays under half a frame per scene and
well inside the 5% / 1.5 s tolerance, and a probe built on the rounded total passes.

**Also:** `scripts/render.mjs` copies `audio-licences.json` next to the `--out` file and reports the real
video length (prepared, not declared); `core/nodes.mjs` moves `tts-piper` from `implemented` to `tested`
with a note that says what is still not proven; `timelines/voice-ar.json` is a demo timeline with two
voiced scenes; README documents the scene shape, what happens to the length, and the limits.

## Proof

- `tests/audio.test.mjs` (9 tests): validation by name for every bad audio field; the WAV written into the
  task folder; scene length taken from the WAV header plus the tail; the licence sidecar and the task
  licences file with the dataset and licence URLs; the submitted timeline untouched; a failing engine
  fails the scene by name and leaves no WAV; `prepareRenderInputs` rewrites props and refuses instead of
  rendering silently; `buildRenderArgs` adds `--public-dir` only when there is audio; and a **real
  Remotion render** of a voiced timeline whose MP4 is probed with ffprobe for an audio stream.
- `tests/probe.test.mjs` (9 tests, 4 new): a real tts-piper scene with a silent file is `AUDIO_MISSING`
  and nothing else is blamed; a voiced timeline with no audio report is refused; the expected length comes
  from the reported WAV lengths (a 9.75 s file passes, a 5 s file built on the declared durations does
  not); `AUDIO_SHORT`; and the 40-scene rounding test above.
- Cloud suite 45/45 (one new test): a voiced run is refused without the audio lengths, refused with no
  audio stream, and accepted when both are right, with the lengths kept in the `run.done` event.
- Local suite: 90 tests, 0 fail (the real-engine Piper test still skips unless `RMCP_PIPER_REAL=1`).

## Real render with the real engine (this machine)

`node scripts/render.mjs --timeline /tmp/real-render.json --ratio 1x1 --out /downloads/piper-voice-real.mp4`
with `RMCP_PIPER_PYTHON` at the local piper-tts 1.8.0 venv and the real `ar_JO-clartts-medium` model:

- Piper produced a 3.251 s WAV in about 1 s; the scene became 3.601 s; the file is 5.056 s.
- ffprobe: h264 1080x1080 30 fps, aac 48 kHz stereo, audio stream duration 5.056 s = the whole file,
  378374 bytes, 22 s to render.
- `/downloads/piper-voice-real.licences.json` sits beside the MP4 with the voice, the ClArTTS dataset,
  the CC BY 4.0 URL and the engine's GPL-3.0-or-later.
- A second run on the full `timelines/voice-ar.json` prepared both WAVs (6.269 s and 3.855 s) and planned
  415 frames; that full render was not run to the end in this pass.

## Not proven

- Nobody has listened to the generated speech and judged it. It is a real WAV with real speech-shaped
  audio, nothing more has been checked.
- The cloud path (snapshot -> runner -> audio lengths -> Worker) has still not run against a live Worker;
  the pieces are tested separately and the Worker test uses a stand-in D1 and R2.
- `speed` is only tested as a parameter that reaches the engine, not as a change anyone judged by ear.
- The audio track is AAC produced by Remotion's h264 render; no loudness normalisation, no ducking, no
  per-scene volume.
- No real phone, no real Cloudflare account.

## Decisions made alone

- The scene length is driven by the audio (plus a 0.35 s tail) rather than warning and keeping the
  declared length: a scene whose text runs longer than planned would otherwise clip its own voice. The
  mismatch is still recorded as `adjusted` in the task record.
- A missing engine fails the whole task instead of rendering that one scene silent.
- No transition/overlap support was added; the tolerance is proven against frame rounding instead.
- The licence record travels with the task folder and next to a `--out` copy, not inside the MP4.
