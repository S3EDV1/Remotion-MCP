# bf40662: trimming the engine's own silence from a generated voice

Fixes the check the reviewer raised on 7f3f75b: the voice started 1.72 s into a file whose voiced
scene starts at 1.50 s, and the tail was longer than the 0.35 s pad.

## What the measurement showed

- The real Piper WAV itself: silence 0 to 0.168 s, speech, then trailing silence at the very end.
- The MP4 before the fix: silence 0 to 1.724 s, speech, silence 4.663 to 5.163 s (0.500 s).
- So the lead-in was the 1.50 s title scene (intended) plus 0.168 s of the engine's own leading
  silence (not intended), and the tail was the 0.35 s pad plus the engine's trailing silence.

## What changed

`core/audio.mjs`: `trimSilence()` reads the WAV data chunk, finds the first and last sample above
-45 dBFS, keeps a 20 ms pre-roll before the first and nothing after the last, rewrites the header and
the data, and reports how much was cut. It runs before the length is read, so:

- the scene length is computed from the trimmed WAV;
- the audio hash in the licence record is the trimmed file's hash (the sidecar describes the file that
  ships, not the one the engine first wrote);
- trimmedLeadSec / trimmedTailSec are recorded per scene in the task record and in audio-licences.json,
  so the cut is auditable rather than invisible.

Only 16-bit PCM is trimmed (what Piper writes). A WAV that is all silence is left alone rather than cut
to nothing.

## Proof

- New test: a WAV shaped like a real one (0.6 s silence, 1 s tone, 0.4 s silence) comes back with
  trimmedLeadSec 0.58, trimmedTailSec 0.4, an audio length of 1.02 s, and the file on disk is the
  trimmed one; the licence file records the cut.
- Full audio suite 10/10, including the real Remotion render probed with ffprobe.
- Real render after the change, same timeline and same real model: WAV 3.018 s (was 3.251 s), scene
  3.368 s, file 4.928 s, 362297 bytes, 22 s to render. ffprobe: h264 1080x1080 30 fps, aac 48 kHz
  stereo. silencedetect: speech starts at 1.580 s (scene start 1.500 s, so 80 ms of pre-roll plus AAC
  priming and the -40 dB threshold), tail 0.406 s = the 0.35 s pad plus encoder margin.

## Known gap, as asked

No loudness normalisation. The voice is rendered at whatever level Piper produced (mean -25.3 dB, peak
-3.0 dB on this sample). No target LUFS, no true-peak limiting, no ducking under music. Recorded in the
log repo as an open gap.

## Not proven

- Still nobody has listened to the speech; the level numbers are measurements, not a judgement.
- The 20 ms pre-roll and the -45 dB threshold are chosen, not tuned by ear.
- The cloud path has not run against a live Worker.
