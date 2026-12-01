# 99f689e: the Worker serves the editor UI (same origin, gated)

## What changed
- `cloud/wrangler.toml`: `[assets] directory = "../editor/public"`, `binding = "ASSETS"`, so `wrangler deploy` uploads the editor.
- `cloud/src/index.mjs`: every non-`/api` request is a static file. Pages (`/`, `/index.html`, `*.html`, extension-less paths) are gated: in password mode a signed-out visitor gets `/login.html` (same origin), and the login page posts to the same-origin `/api/login`; assets are served ungated because they hold no data. A closed gate refuses pages with 503. No `ASSETS` binding: 404 naming the `[assets]` setting.
- `editor/public/app.js`: `probeHost()` asks `/api/health` on its own origin; if the answer has `mcp: false` and a render `mode` (only the Worker shapes it that way), the editor treats its own origin as the cloud: no saved URL, no typed password, cookie session. The local-server path is untouched (its health says `mcp: true`).

## Proof
Cloud tests 41/41: signed-out page gets the login page; `/login.html` always served; `/app.js` ungated; with the session cookie the real page is served; API still 401 without the cookie and 200 with it; closed gate refuses pages with GATE_REQUIRED; missing ASSETS gives the hint; open mode serves the editor. Local suite 62/62 unchanged, which is the check that the probe does not break the local path.

## Not proven
- Nothing has run on a real Cloudflare account: `[assets]` with a directory outside the config folder is assumed to work, not verified with `wrangler deploy`.
- The editor's same-origin detection is not exercised in a browser (no Worker to point one at). Negative case covered by every existing editor test still passing.
- No viewer route on the Worker in V1 per your decision, so no viewer-cookie test.
