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

    npm install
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
   Optional: `npx wrangler secret put APP_PASSWORD` to protect your URL (see Access).
6. `npx wrangler deploy`.

Local dev: copy `cloud/.dev.vars.example` to `cloud/.dev.vars`, run `npx wrangler dev`.
Tests (no Cloudflare account needed): `npm run test:cloud`.

**Access:** there are no accounts or login. One optional shared password: set `APP_PASSWORD` and
every API call must send it in the `x-app-password` header; leave it unset and the app is open.
It exists so a stranger who finds your URL cannot burn your GitHub Actions minutes.
No shared data between deployments.
Without a render-repo token the API says `not-dispatched` honestly and keeps the run queued.

**Editor against your deployment:** the same editor (`npm run editor`) drives either back end.
Open `#/setup`, paste your Worker URL (and the shared password if you set one) and the editor lists
your projects, queues renders and shows run history from that deployment. The setup page reads
`/api/setup` and marks each piece set or missing with what it unlocks; it never shows something as
configured unless the deployment really has it. Clear the URL to go back to the local server. The URL
and password live in that browser only.

**Database choice:** this project uses Cloudflare D1. Another SQLite-style database such as Turso could work as a replacement, but that would be a code change and is not supported today.
