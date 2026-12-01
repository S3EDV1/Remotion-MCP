# a7ee8cd: Piper stage 3, the tts-piper node

## What it does
`core/piper.mjs`:
- Engine: `piper-tts` (GPL-3.0-or-later, 1.5+) found as a `piper` binary (`RMCP_PIPER_BIN`) or as a Python package (`RMCP_PIPER_PYTHON`, default python3). Nothing is committed.
- Voice `ar_JO-clartts-medium` (CC BY 4.0): the `.onnx` must be 63221984 bytes with sha256 51b34b7b…8a09, and its `.onnx.json` must sit beside it. Both are checked before any run.
- `synthesize()` pipes the text to the engine, then reads duration, sample rate and channels from the WAV header itself (no guessing from text length, no ffprobe).
- `licenceRecord()` / `writeSidecar()`: voice id and licence, engine and its licence and version, the attribution line, sha256 of the text and of the audio, duration.
- Refusals are specific: PIPER_ENGINE_MISSING, PIPER_ENGINE_BROKEN, PIPER_MODEL_MISSING, PIPER_MODEL_INCOMPLETE, PIPER_MODEL_BAD_SHA, PIPER_VOICE_UNKNOWN, PIPER_TEXT_EMPTY, PIPER_TEXT_TOO_LONG, PIPER_FAILED (with the engine's stderr), PIPER_BAD_WAV.
- `ar_JO-kareem-low/medium` are listed as excluded with the reason, never offered.

`scripts/tts.mjs` (`npm run tts -- "text" out.wav`) prints the licence record. Registry: `tts-piper`, status `implemented` (real audio; no render consumes it yet, so not `tested`). Registry is now 16 ids; the plan's "fifteen" counted the pre-Piper list, and the prep notes call `tts-piper` a node type of its own.

## Proof
`tests/piper.test.mjs` (9 tests, 8 run + 1 skipped by default): missing engine and missing model produce their codes; a wrong checksum is refused with the expected sha; a model without its json is PIPER_MODEL_INCOMPLETE; empty/too-long text and unknown voice; a fake engine produces a WAV whose duration comes out as 0.5 s at 22050 Hz mono with the licence record and sidecar; an engine failure reports its stderr and leaves no file; a non-WAV is refused; status lists the shipped voice and both excluded ones.
Real engine on this machine (venv piper-tts 1.8.0 + the real model): `RMCP_PIPER_REAL=1 … node --test tests/piper.test.mjs` -> 9/9 including a real 1.5 s Arabic WAV. `npm run tts -- "أهلاً بكم في مونتاج"` produced a 1.683 s WAV plus its licence sidecar.

## Also in this commit
- The viewer page says viewer links are V1.1 and local only when `/api/viewer/state` is missing (the Worker), instead of looking broken.
- README: the test-harness race (a single test file on a cold machine can race another for the browser download; use `npm test`), and a Piper section with the exact model bytes, checksum, env vars and refusal codes.

## Not proven
- No render consumes the generated audio yet: the node is `implemented`, not `tested`, and I am not claiming a video with speech.
- Sound quality is untested by ear; only duration and format are measured.
- The real-engine test is skipped in CI (no Piper there) and only runs where the engine exists.
