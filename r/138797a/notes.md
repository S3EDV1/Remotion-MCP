# Stage 1 · real editor port

Commit `6714edc` on branch `editor-port` (pushed to GitHub).
Canvas page content hash: **138797a** (sha256 of `editor/public/canvas/index.html`, first 7).

## What this is

The approved node-canvas design (mockup bundle `r/6ea491d`) ported into the real editor and
wired to the real project data. No mock data is left in product code: every node, badge, wire
and the strip come from a project file loaded over the API.

Run it:

```
npm ci
APP_PASSWORD=your-password node editor/server.mjs
# then open /login.html
```

The server refuses to start without `APP_PASSWORD` unless you pass `--open` (or set
`AUTH_MODE=open`). `--open` is for local development only.

## What the editor does

- The project file is the single source of truth. The canvas is a view of `timeline.scenes`.
- Scene to node mapping: `title` becomes a node with a scene-type badge, `text`, `bullets` and
  `outro` become nodes with their own badges. Duration comes from `durationSec`. The scene type
  is also a field in the inspector.
- One export node sits at the end of the chain, showing ratio and fps.
- Wires are derived from scene order, never stored. There is no stored wire list.
- Load: `/api/state` then `/api/projects/:id`. Save: `POST /api/projects`, which writes the
  project file. The Save button persists edits for real; the test suite proves the value
  round-trips.
- Gate: `login.html` sets an HMAC-signed `mj_session` cookie. Every `/api` route answers 401
  without it. `/`, `/index.html`, `/canvas/` and `/canvas/index.html` answer 302 to the login
  page.
- Chrome strings go through `i18n.js` in Arabic and English (35 new `canvas.*` keys). Arabic is
  the default; the English pass is screenshot-checked in the test run.

## Which registry node types this editor actually exposes

The plan (gen 34) marks five registry types as working: `script-to-scenes`, `template-picker`,
`text-on-scene`, `image-slot`, `audio-upload`.

Stage 1 exposes **one** of them: `text-on-scene`, in the form of the four scene types
`title`, `text`, `bullets` and `outro`. `script-to-scenes`, `template-picker`, `image-slot` and
`audio-upload` are **not** in the editor. The export node is an editor view of the project's
ratio and fps, not a registry node type. The other ten registry types are planned and absent.

## Not implemented in stage 1 (not claimed anywhere)

- Node drag and scene reorder: this is stage 1b, deliberately later.
- Image, voice, music and logo nodes: they stay out until each has a real editable input.
- Adding or deleting scenes from the canvas.
- Scrubbing real rendered frames in the timeline strip.
- Triggering a render from the canvas.

## Decisions I made alone

1. The gate check runs **before** route dispatch. When it sat after dispatch, an
   unauthenticated `GET /api/state` returned 200. Found by test, fixed, now covered.
2. The session cookie is HMAC-signed and carries no password. A changed `APP_PASSWORD`
   invalidates old sessions.
3. The canvas is its own page at `/canvas/`. `app.js` and the existing rail editor are untouched.
4. Export node ratio comes from the project's most recent render task, and falls back to 9:16
   when the project has never rendered. fps comes from `meta.fps`.
5. `bullets` items are joined with ` · ` for the card body only. The project file keeps
   `items[]` as a list.
6. `login.html` carries its own styles and does not load `styles.css`, so the app stylesheet
   cannot fight the card layout.
7. Render preflight: the Chrome Headless Shell is downloaded once, before any render launches.
   On a machine that has never rendered, two concurrent renders both fetched it and one tried
   to spawn the half-written binary (`ETXTBSY`, a real failure on a fresh clone).

## What the tests prove

- Fresh clone, `npm ci && npm test`: **5/5 pass**. The browser cache was emptied first on
  purpose, because that is the state where the concurrency bug appears.
- Editor suite, **15/15 pass**, run against a real server on port 4199:
  401 without a session, 302 to login for pages, 401 on a bad password, cookie set on login,
  200 with the session, project seeding, login page fields present, redirect to the canvas,
  boot with 5 nodes from a 4-scene project plus export, save button 44px and transparent,
  Arabic and English labels, no horizontal overflow at 390, MCP button 44x44.

## Claimed but not proven

- Screenshots come from headless Chrome with software GL in this sandbox. They are not a
  real-phone capture, and no performance number is claimed for a phone.
- Save is proven against the local server writing a project file, not against a deployed
  instance.
- No real MCP client has talked to this server yet. The MCP layer is stage 2.
- Arabic text renders with the Cairo webfont in the browser; no video frames were rendered
  for this bundle.
