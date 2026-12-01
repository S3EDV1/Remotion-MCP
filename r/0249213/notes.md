# 0249213: heartbeat endpoint + runner-offline UI, login-CSRF, setup warnings, CI port fix

Earlier bundle `r/1675296` was never pushed (I reported the commit but only pushed the bundle for 023e020); this one covers 023e020..0249213, which is `1675296` plus `0249213`.

## Heartbeat
POST /api/runner/heartbeat, HMAC over `heartbeat:<ts>` with a fresh x-ts (same window as callbacks); a successful claim also counts as a sign of life. /api/health gains `runner: {online, lastSeenAt, known}` in runner mode only (null in actions mode). Online = seen within 90 s. schema.sql adds `runner_heartbeat` (one row). Without the table the ping is dropped and health says offline instead of failing.

## Runner-offline UI
Top bar lamp: "الرنر مش متصل". Tasks banner: yellow border (--lamp), says the runner on your machine is offline with the last-seen time, or that none has connected yet; online and actions mode say nothing extra. Banner names the Worker host, not the full URL.

## Fixes in 0249213
- CI failed on 023e020: canvas-menu.test.mjs reused port 4392 (mcp-tools), only colliding when files run in parallel. Ports 4410-4413 are now unique.
- /api/login refuses `Sec-Fetch-Site: cross-site` with 403 CROSS_SITE; curl (no header) still works.
- Setup: APP_PASSWORD under 16 chars is `weak` and holds ready false; warnings name a short password and a missing SESSION_SECRET; SESSION_SECRET item explains sign-out-everywhere. README and Settings hint updated.

## Proof
Worker tests (never/online/offline, bad, stale and wrong-kind signatures, claim counts, closed gate, actions mode, schema-missing warning), browser test over all four UI states with a stub Worker (border colour equals --lamp, lamp label >= 14px, host shown without scheme). `npm run test:cloud` 38/38, `node --test tests/*.test.mjs` 62/62 at 0249213. CI green: https://github.com/S3EDV1/Remotion-MCP/actions/runs/46676300197

## Not proven
Runner script heartbeat against a live Worker (https-only, syntax-checked only); anything on a real Cloudflare account; real phone. Gate still accepts a short password at request time; only setup reports it.
