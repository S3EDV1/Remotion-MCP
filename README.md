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
