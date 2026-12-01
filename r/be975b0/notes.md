# be975b0: ffprobe in the runner, checked against the timeline

## What changed
- `core/probe.mjs`: `parseProbe()` reads real ffprobe JSON (duration, size, format, video codec/width/height/fps/frames, audio codec/channels/sample rate). `checkProbe()` compares it with the run's snapshot: duration within `max(1.5s, 5%)`, fps exact, dimensions for the ratio (1080x1920, 1920x1080, 1080x1080, 1080x1350), and an audio stream required when a scene asks for a voice.
- `scripts/cloud-render.mjs`: probes the finished file before upload. A missing ffprobe fails the run with `PROBE_UNAVAILABLE`, a failed probe with `PROBE_FAILED`, and a mismatch with `OUTPUT_MISMATCH` before anything is uploaded. The probe travels in the done callback.
- `cloud/src/index.mjs`: on `done`, the Worker re-checks the probe against the snapshot. A mismatch fails the run (`error_code OUTPUT_MISMATCH`, the numbers in the message), deletes the uploaded file from R2, records a `run.output_mismatch` event, and answers 409. A matching probe is stored in the `run.done` event.

## Proof
- `tests/probe.test.mjs` (4 tests): parsing real-shaped ffprobe output, a matching file passing, duration/fps/dimensions/missing-audio each caught with their numbers, tolerance and dimension table.
- Cloud tests 44/44: two existing done-callbacks updated to send a probe; new tests that a done with no probe fails the run and removes the file from R2 with the event recorded, and that a wrong duration or wrong dimensions is refused.
- Real ffprobe on a real MP4 in this sandbox (`actions-video-9x16.mp4`): duration 25.045 s, 2420762 bytes, h264, 1080x1920, 30 fps, aac - parsed by `parseProbe` with no errors.
- Full suite 76 pass, 0 fail.

## Not proven
- The runner path itself (probe -> upload -> callback) has not been run end to end against a live Worker; the pieces are tested separately and the pure comparison is tested directly.
- No real phone, no real Cloudflare account.
- Audio-required only triggers for a scene carrying `audio`/`voice` or type `voice`; the renderer does not yet produce audio, so this check is dormant until the voice node reaches the renderer.
