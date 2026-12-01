# 023e020: B fix + cloud security items 1, 2, 3

Commits on top of acc1620: `47892bc` (1), `2b90ed3` (2), `d020598` (B fix), `023e020` (3). DIFF.diff covers all four.

## B fix (phone bar widths)
Brand mark, lamp and Save leave the phone bar. Save is a "..." menu item on a phone; the lamp state shows as a dot on the "..." button (green on, red error, grey off). Visible in the bar at 390/360: back arrow, four mode tabs, "...", Go. `topbar.test.mjs` now asserts every visible button AND the back arrow is >= 44px wide and high and inside the viewport at 390 and 360. Shots: canvas-390-bar, canvas-390-bar-menu, canvas-360-bar, canvas-360-bar-menu.

## 1. Gate fails closed (cloud/src/gate.mjs)
Neither APP_PASSWORD nor ALLOW_OPEN=true: every /api route except /api/health, /api/render-callback and the signed runner routes answers 503 GATE_REQUIRED. Health reports gateMode: password, open or closed. Empty-string password counts as none. A password wins over ALLOW_OPEN. setup.mjs text, README, wrangler.toml, .dev.vars.example updated. Tests cover ten routes closed, wrong header on a closed gate, health, callback and runner routes still on their own HMAC checks, open, password, both, empty.

## 2. Worker sessions (cloud/src/session.mjs)
POST /api/login, POST /api/logout, GET /api/session. Cookie `mj_session`: HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800. Value is issue time plus HMAC; key derives from SESSION_SECRET (optional), APP_PASSWORD and CALLBACK_SECRET, so changing the password signs everyone out. A write that authenticates by cookie must have Origin equal to the Worker's own origin (missing or foreign: 403 ORIGIN_MISMATCH). A request with the x-app-password header (CLI, runner) needs no Origin. Login from a foreign Origin is refused; empty or non-string passwords get 401 and no cookie. Tests: attributes, body never carries the session, reads on cookie, writes with no/foreign/own Origin, header path, tampered signature, changed time, 7 day expiry, re-keyed, logout clears.
Editor: localStorage keeps the cloud URL only. The password stays in this tab's memory; an old stored one is removed on load. Browser test `cloud-password-storage.test.mjs`.

## 3. Retention race (cloud/src/retention.mjs)
An orphan snapshot must be older than one hour; delete is one conditional statement that re-checks no run references it; the R2 object is deleted only if the row went. Tests: fresh orphan kept, old orphan removed, and a run inserted after the scan keeps its snapshot (simulated by wrapping the DB).

## CI
New `.github/workflows/test.yml`: `npm run test:cloud`, then `npm test`, on push to main/editor-port and on pull requests. Not yet seen to run on GitHub.

## Claimed but not proven / known gaps
- DECISION NEEDED (item 2): SameSite=Strict cookies are not sent when the editor page and the Worker are different sites. Today the editor calls the Worker cross-origin with a header; the Worker sends no CORS headers at all, so a browser editor on another origin cannot call it in the first place. The cookie design is only usable when the Worker serves the editor itself (same origin). Until then the cloud path from a browser is not proven end to end; the cookie and Origin logic is tested at the Worker, not in a real browser. The editor has no cloud login form yet.
- Login has only the 250 ms slowdown on a wrong password; the Worker is stateless so there is no per-IP lockout like the local server's five-per-ten-minutes.
- Sign-out path on the canvas is not browser-tested (only shown with a session); main shell has no back arrow (old flat `#/editor`); cloud Worker has no project delete route.
- No real phone; headless Chrome only.
- Workflow file and secrets: no secrets in the diff.
