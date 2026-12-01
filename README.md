# Remotion-MCP

Personal Arabic video maker: Remotion renders a video from a timeline JSON, a local
worker runs renders in the background, and a web editor + MCP server sit on the same
core. Templates for 9:16, 16:9, 1:1, 4:5. Arabic/RTL ready.
Public repo: never commit secrets.

## Pieces

- `core/` the one core: full validation (`validate.mjs`), task and project storage
  (`store.mjs`), the renderer (`render.mjs`) and the queue worker (`worker.mjs`).
- `scripts/task.mjs` CLI for the queue: `submit`, `status`, `list`, `wait`, `validate`.
- `scripts/worker.mjs` the local render worker: claims queued tasks, renders them in
  their own folders, reports honest states.
- `scripts/render.mjs` one-shot render (kept for compatibility, now task-scoped).
- `mcp/server.mjs` MCP server over the same core; `render_video` returns a task id at
  once instead of waiting for the render.
- `docs/TASK-CONTRACT.md` who owns each task state and how recovery works.
- `editor/` the Arabic web editor (phase 3).

## Quick start

    npm ci                                            # required first; a bare clone without it fails some tests
    npm test                                          # foundation tests
    node scripts/worker.mjs &                         # start the render worker
    node scripts/task.mjs submit --project timelines/instinct-ar.json --ratio 9x16
    node scripts/task.mjs wait <task-id>
    node scripts/task.mjs status <task-id>            # shows state, progress, output path

Every render is a task with its own folder under `data/tasks/<taskId>/`: props, log and
output never mix between two renders. States: `queued -> running -> done | failed`, and
`stopped` when the worker is lost (sleep, crash, shutdown) - a stopped task is never
shown as running or done.

Rendering also runs on GitHub Actions (workflow_dispatch and push) and uploads the mp4
as an artifact. Actions is for tests and demos, not a production render service.

Arabic rule: never split text into letters or add letter-spacing. Animate whole lines
or words only. The Cairo font is loaded before the first frame.

## Self-host the cloud version (MIT, your own accounts)

Anyone can run their own copy. Nothing here points at the author's instance; every
name, id and secret is yours. Free Cloudflare plan is enough to start.

1. Fork or clone this repo. `npm ci`.
2. `cd cloud && npx wrangler d1 create remotion-mcp` and paste the id into `wrangler.toml`.
3. `npx wrangler r2 bucket create remotion-mcp`.
4. `npx wrangler d1 execute remotion-mcp --remote --file schema.sql`.
5. Set secrets: `npx wrangler secret put CALLBACK_SECRET` and `GITHUB_TOKEN`
   (fine-grained, Actions write on your render repo only). Set `RENDER_REPO` in `wrangler.toml`.
   Required in practice: `npx wrangler secret put APP_PASSWORD` (without it, or `ALLOW_OPEN=true`, the API stays closed; see Access).
6. `npx wrangler deploy`.

Local dev: copy `cloud/.dev.vars.example` to `cloud/.dev.vars`, run `npx wrangler dev`.
Tests (no Cloudflare account needed): `npm run test:cloud`.

**Running the tests:** use `npm test`. Its `pretest` step downloads the headless browser once; several
test files run in parallel and, on a cold machine, a file run on its own can race another for that
download and fail on a half-written zip. That is a test-harness race, not a product failure.

**The editor on the Worker.** `cloud/wrangler.toml` bundles `editor/public` as static assets and the
Worker serves it, so the editor and the API share one origin: the session cookie is first-party
(`SameSite=Strict`), no CORS, no CSRF token. Pages are gated; the login page and the static files
are not (they hold no data). In that deployment there is no cloud URL to type: the editor asks
`/api/health`, sees the Worker's answer, and uses its own origin. If you deploy the API alone,
opening the Worker URL says the editor is not bundled and how to add it.

**Access:** there are no accounts or login. One shared password: set `APP_PASSWORD` and
every API call must send it in the `x-app-password` header. Leave it unset and the API refuses
everything unless you set `ALLOW_OPEN=true` to run open on purpose.
It exists so a stranger who finds your URL cannot burn your GitHub Actions minutes.
**Sessions and sign-out:** browser sessions are stateless (a signed cookie, seven days), so
nothing on the server can end one. To sign every browser out, change `APP_PASSWORD` or
`SESSION_SECRET` (set `SESSION_SECRET` so you can do it without touching the password).
Use an `APP_PASSWORD` of at least 16 characters, and add a Cloudflare rate-limiting rule on
`/api/login`: the Worker keeps no lockout counter. `/api/login` refuses cross-site browser requests.
No shared data between deployments.
Without a render-repo token the API says `not-dispatched` honestly and keeps the run queued.

**Editor against your deployment:** the same editor (`npm run editor`) drives either back end.
Open `#/setup`, paste your Worker URL (and the shared password if you set one) and the editor lists
your projects, queues renders and shows run history from that deployment. The setup page reads
`/api/setup` and marks each piece set or missing with what it unlocks; it never shows something as
configured unless the deployment really has it. Clear the URL to go back to the local server. The URL
and password live in that browser only.

**Caps and the kill switch.** All server-side, so a client cannot raise them:

| env var | default | what it stops |
| --- | --- | --- |
| `MAX_DURATION_SEC` | 180 | a timeline longer than this is refused before a run exists |
| `MAX_SCENES` | 40 | too many scenes |
| `MAX_OUTPUT_BYTES` | 50 MB | an MP4 larger than this (enforced while the upload streams, not after) |
| `MAX_ASSET_BYTES` | 25 MB | one uploaded image or audio file |
| `MAX_STORAGE_BYTES` | 2 GB | assets plus finished videos together |
| `STALE_RUN_MINUTES` | 45 | an active run with no runner report for this long becomes `failed` / `STALE` |
| `STALE_QUEUED_MINUTES` | 120 | a queued run nobody claimed for this long becomes `failed` / `STALE` |
| `MAX_DAILY_RENDERS` | 20 | more than this many runs in a rolling 24 hours |
| `RENDER_KILL_SWITCH` | off | set `true` to refuse every new render |
| `RETENTION_DAYS` | 30 | runs, snapshots and unreferenced assets older than this are deleted |

`RENDER_MODE` picks how a deployment starts renders: `actions` (default) dispatches the workflow,
`runner` leaves every run queued for a runner you start yourself. One mode per deployment.

`POST /api/runs/<id>/cancel` cancels a queued, dispatched or running run (it becomes
`failed` / `CANCELLED`). `POST /api/maintenance/cleanup` drains the queue when the kill switch is on,
reaps stale runs and deletes expired runs, snapshots and assets; the `wrangler.toml` cron trigger
runs the same maintenance once a day. Uploaded assets must be png, jpeg, webp, gif, mp3, wav or m4a,
are served with `x-content-type-options: nosniff` and a `content-disposition` filename.

One render runs at a time: the run row is inserted with a single conditional statement, so a
second request gets `409 RENDER_ACTIVE` instead of a second render. A run that could not be
dispatched is marked `failed` with `NOT_DISPATCHED`, so it never holds that slot.
With neither `APP_PASSWORD` nor `ALLOW_OPEN=true`, the cloud API refuses every call
(`503 GATE_REQUIRED`) except the health check and the signed runner routes. Set a password, or
set `ALLOW_OPEN=true` on purpose.

**The runner checks the file it produced.** Before uploading, `scripts/cloud-render.mjs` runs `ffprobe` on
the MP4 and sends duration, size, fps, video codec and dimensions, and the audio stream if there is one.
The Worker compares that against the snapshot's timeline and ratio and refuses to mark the run done when
they disagree: the run is failed with `OUTPUT_MISMATCH`, the file is removed from R2, and the event says
which numbers were wrong. A runner without `ffprobe` fails with `PROBE_UNAVAILABLE` instead of pretending.
Tolerance is 5% of the timeline duration with a 1.5 s floor; fps must match the timeline exactly.

**Run the renderer anywhere.** `scripts/cloud-render.mjs` is a plain Node script: GitHub Actions
is only one way to start it. It needs `API_URL` and `CALLBACK_SECRET`, never Cloudflare keys.

    # 1. GitHub Actions (the workflow dispatches it for you)
    #    .github/workflows/render.yml, started by the Worker's dispatch call.

    # 2. One run by hand, from anywhere with Node 22
    API_URL=https://your-worker.example CALLBACK_SECRET=... RUN_ID=run-... node scripts/cloud-render.mjs

    # 3. A VPS or a personal machine: claim whatever is queued, then exit
    API_URL=https://your-worker.example CALLBACK_SECRET=... node scripts/cloud-render.mjs

    # 4. Keep claiming, every 60 seconds (systemd timer, cron @reboot, or this loop)
    API_URL=https://your-worker.example CALLBACK_SECRET=... node scripts/cloud-render.mjs --loop 60

The claim route is `POST /api/runner/claim`, signed with `CALLBACK_SECRET` and a fresh `x-ts`, and
it moves one queued run to `dispatched` with a conditional update, so two runners never take the
same run. Whatever starts it, the runner verifies the snapshot hash before rendering and reports
through the same signed callbacks.

**Database choice:** this project uses Cloudflare D1. Another SQLite-style database such as Turso could work as a replacement, but that would be a code change and is not supported today.

## Cancel and stale runs

Cancelling or reaping a run only marks it failed in the database. It does not cancel the
GitHub Actions job (the workflow run id is never stored): the job keeps running and its
upload is rejected because the run is no longer in flight.

## Look and fonts

All interface colours live in `editor/public/tokens.css`. `npm test` fails on any colour literal elsewhere in `editor/public`, on blur/filter/WebGL, and on a token pair below its contrast target (`node scripts/contrast.mjs` prints the ratios). Fonts are self-hosted from `editor/public/fonts/` (Cairo and IBM Plex Mono, SIL Open Font License, licence files included). There is no CDN at runtime.

## Speech with Piper (`tts-piper`)

`core/piper.mjs` turns a line of text into a WAV with Piper. Nothing large lives in this repo: the
engine is a Python package installed at runtime and the voice is a model file downloaded at runtime.

- Engine: `piper-tts` (GPL-3.0-or-later), version 1.5 or newer. `python3 -m venv ~/.venvs/piper && ~/.venvs/piper/bin/pip install piper-tts`.
- Voice `ar_JO-clartts-medium` (**CC BY 4.0**, attribution required). Download
  `ar_JO-clartts-medium.onnx` and `ar_JO-clartts-medium.onnx.json` from the piper-voices repo into
  `~/.remotion-mcp/piper/`. The model must be **63221984** bytes with
  sha256 `51b34b7b88800a6c76ec6e7ea9a6f968b7c8a76803ca7cf4410b0fc801bc8a09`; the code checks it before use
  and refuses a file that does not match.
- Point at a different install with `RMCP_PIPER_PYTHON` (a venv's python) or `RMCP_PIPER_BIN` (a
  `piper` binary), and `RMCP_PIPER_MODEL_DIR` for the folder holding the model.
- `npm run tts -- "أهلاً بكم" out.wav` writes the WAV and `out.wav.licence.json`, which records the voice,
  its licence, the engine and its licence, and the hashes of the text and the audio.
- The `ar_JO-kareem-*` voices are **not** offered: they carry no licence of their own.
- Every refusal has its own code: `PIPER_ENGINE_MISSING`, `PIPER_MODEL_MISSING`,
  `PIPER_MODEL_INCOMPLETE` (the `.json` beside the model is required), `PIPER_MODEL_BAD_SHA`,
  `PIPER_TEXT_EMPTY`, `PIPER_TEXT_TOO_LONG`, `PIPER_FAILED`.

**Licensing, plainly.** This repo does not distribute Piper. The engine is installed at runtime and runs as
a separate process, which is how a GPL program is used without the MIT project becoming GPL. The voice is
CC BY 4.0: credit the voice, the ClArTTS dataset (https://www.clartts.com/) and the licence
(https://creativecommons.org/licenses/by/4.0/), which `npm run tts` records in the sidecar next to the WAV.
Whether audio generated from a model trained on recordings can be used commercially is not settled by
either licence; the Piper project says as much. This is a description of the licences, not legal advice.

The node is registered as `tts-piper` with status `tested`: a scene with a voice is rendered with its
audio, and a render is probed for an audio stream (see below).

### A voice inside a scene

A scene can carry a voice:

    {"id": "s2", "type": "text", "durationSec": 2, "text": "سطر على الشاشة",
     "audio": {"kind": "tts", "text": "الجملة اللي تتقرأ", "voice": "ar_JO-clartts-medium", "speed": 1}}

Before the renderer starts, `core/audio.mjs` synthesises every voiced scene into the task's own folder
(`data/tasks/<id>/public/audio/<scene>.wav`), writes `<scene>.wav.licence.json` beside it plus one
`audio-licences.json` for the whole task, and sets the scene length from the WAV header plus a 0.35 s tail
(`tailPadSec`, 0 to 5). The submitted timeline is never modified: the prepared copy is what Remotion
renders, and `--public-dir` points at that task's folder so two renders never share an audio file.
A scene whose declared `durationSec` disagrees with the audio is recorded as adjusted in the task record,
and the run's `audio` field lists what was measured. If the engine or the voice is missing the task fails
with `AUDIO_FAILED` naming the scene: a voice is never silently replaced by a silent scene.

The runner ffprobes the finished MP4, and the Worker refuses to call a run done unless the file carries an
audio stream and matches the lengths the runner measured from the WAVs (`AUDIO_MISSING`,
`AUDIO_REPORT_MISSING`, `AUDIO_SHORT`, `DURATION_MISMATCH`).

Try it: `node scripts/render.mjs --timeline timelines/voice-ar.json --ratio 9x16 --out out/voice.mp4`.

Limits, plainly: nobody has listened to the output and judged the voice; `speed` is Piper's length scale
(0.5 to 2), not a quality setting; the audio in the MP4 is AAC, muxed by Remotion's h264 render.
