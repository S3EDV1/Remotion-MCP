# 21c4262: the Piper attribution fix (gate on a7ee8cd)

1. Attribution is now: `Voice: ar_JO-clartts-medium, trained on the ClArTTS dataset (https://www.clartts.com/), CC BY 4.0 · Engine: Piper (GPL-3.0-or-later)`.
2. `downloadVoice()` fetches three files together: the model, its `.onnx.json`, and the voice's `MODEL_CARD`, which is kept next to the voice. It verifies size and sha256 and removes a mismatched download. New refusal `PIPER_DOWNLOAD_FAILED`.
3. The licence record and the sidecar now carry `dataset {name, url}` and `licenceUrl` (https://creativecommons.org/licenses/by/4.0/). Tests assert the sidecar has the dataset url and the licence url.
4. README: this repo does not distribute Piper; the engine is installed at runtime and runs as a separate process, which is how a GPL program is used without the MIT project becoming GPL. Commercial use of generated audio rests on CC BY plus the Piper project's own note that a model trained on recordings leaves derivative rights unsettled. Stated as a description of the licences, not legal advice.
5. The kareem exclusion was unverified; I read its MODEL_CARD on the piper-voices repo: dataset `https://github.com/AliMokhammad/arabicttstrain/`, "License: See URL", "Finetuned from U.S English lessac voice (medium quality)". The reason now says exactly that, instead of claiming there is no licence at all. The clartts card says dataset https://www.clartts.com/, "Attribution 4.0 International", which is what the attribution line and the record now name.

## Proof
`tests/piper.test.mjs` 11 tests: 10 run by default (fake engine and voice), 1 skipped (real engine). New: the shipped attribution names the dataset and its url and the licence url; `downloadVoice` keeps the MODEL_CARD and rejects a mismatched model without leaving it behind. With the real engine on this machine (`RMCP_PIPER_REAL=1`) all 11 pass and a real Arabic WAV comes back with the new attribution in its record. Full suite 72 pass, 0 fail.

## Not proven
No render consumes the audio yet (node stays `implemented`); sound quality untested by ear; the real-engine test is skipped in CI.
