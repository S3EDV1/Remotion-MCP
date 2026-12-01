# Stage 1 fixes + stage 2 MCP layer

Commit `6945309` on branch `editor-port`.
Canvas page content hash: **9f4b82c**.

This bundle answers the stage 1 NOT PASS verdict and adds the stage 2 MCP layer.

## The four gate fixes

1. **Login throttle.** Five wrong passwords in ten minutes from one address, then
   `429` with a `Retry-After` header in seconds. The counter is per address
   (`x-forwarded-for` first hop, else the socket address), in memory, and a successful
   login clears it. The Worker version will need D1 or KV for this counter, because
   Workers do not keep memory between requests.
2. **Server-side session expiry.** The timestamp is inside the signed cookie, so the
   server checks it on every request: older than seven days is `401`, and a cookie
   stamped in the future is refused too.
3. **Secure cookie.** `Secure` is added when the request is HTTPS or
   `x-forwarded-proto` says `https`. On plain http (localhost) it stays off, or nobody
   could sign in locally.
4. **Origin/Host check on POST.** Any POST to `/api/*` whose `Origin` is present and
   does not match the request `Host` is refused with `403 ORIGIN_MISMATCH`.

Also done (the optional item): the password is HMACed on both sides before comparison,
so the comparison cannot leak the password length.

## Stage 2: the MCP layer

Transport is JSON-RPC 2.0 over HTTP POST, no sessions, protocol version pinned at
`2025-06-18`. Two doors: `POST /mcp` with `Authorization: Bearer <token>`, and the
opt-in open path `POST /mcp/o/<64 hex>`.

- **Bearer token**: generated from the MCP sheet in the editor, shown once, stored as a
  SHA-256 hash, with scopes and an expiry, revocable at once.
- **Open mode**: off by default. Turning it on generates a path from 32 random bytes
  (64 hex characters), stored as a hash and shown once. It carries its own daily caps
  (write 200, render 20, total 2000, adjustable), counted separately from the Bearer
  token's. A kill switch closes it immediately, and rotate retires the old path.
- **Origin allow list** applies to the Bearer route (default `chatgpt.com`,
  `chat.openai.com`, `claude.ai`, `claude.com`, overridable with
  `MCP_ALLOWED_ORIGINS`). The open path does not depend on Origin, because it is not
  confirmed that ChatGPT sends one.
- **Audit log**: every `tools/call` writes the tool, the time, the route (bearer or
  open), the result, the project id, a task id and the duration. No token, no content,
  no download urls. The last ten calls are shown in the sheet, and the connection lamp
  reads the newest one.
- **32 tools**: project lifecycle (`projects_list/get/create/duplicate/delete/export/
  import`), the graph (`nodes_list/create/update/delete/move`, `wires_list`,
  `wires_connect/disconnect`), params (`node_params_get/set`, `project_settings_get/set`),
  runs (`pipeline_run`, `node_run`, `run_status`, `run_progress`, `run_cancel`,
  `run_video`, `run_frames`, `runs_list`), assets (`assets_upload_begin/confirm`,
  `assets_list`), plus `nodes_types` and `validate_timeline`.
- **Tool names use underscores** (`nodes_create`, not `nodes.create`). MCP clients
  accept `[a-zA-Z0-9_-]` and reject dots, so the plan's dotted names could not be used
  as written. The mapping is one to one.
- **Read tools carry `readOnlyHint`** (13 of 32). Delete tools never do, and
  `nodes_delete` and `projects_delete` carry `destructiveHint`, so a client asks first.
- **instructions string**: 938 characters, and the first 512 stand alone: the order to
  call things in, the scene types, the text limits, the project caps, that wires follow
  scene order, and that open-mode writes and renders are capped.
- **Two-step asset upload**: `assets_upload_begin` returns a one-time upload url and
  token; the bytes go there; `assets_upload_confirm` checks the size, the SHA-256 and
  the real file type read from the bytes. SVG is not on the allowed list at all.
- **Signed download links**: `run_video` returns `/api/mcp/file/<id>?exp=..&sig=..`,
  valid for ten minutes, signed with a secret that lives in the data folder.

## What the editor shows now

The MCP sheet was a mockup with a hardcoded worker url and a placeholder token. It is
now real: the endpoint comes from `location.origin`, the token state says never
created / live / revoked, the config block carries the real token the one time it is
shown, open mode has its red warning, the kill switch, the rotate button and the one
time path, and the last calls are listed. No placeholder token and no mockup url is
left in product code (checked by a test).

## Tests

- Fresh clone, `npm ci && npm test`: **26/26 pass** (5 foundation, 16 MCP, 5 gate). The
  browser cache was emptied before the run on purpose.
- Editor suite against a real server: **15/15**.
- MCP sheet suite in a real browser: **16/16** (endpoint real, no placeholder, token
  generated and shown once, red warning appears, path 64 hex, kill and rotate, lamp and
  call log, 44px buttons at 390, no JS errors).
- Gate tests: 429 with Retry-After after five failures and the right password still
  refused while blocked, another address unaffected; an eight day old session refused
  while a one minute old one works; `Secure` present with `x-forwarded-proto: https` and
  absent on plain http; `Origin: https://evil.example` refused on POST.

## Decisions I made alone

1. Tool names use underscores, not the plan's dots, for client compatibility.
2. The open path lives at `/mcp/o/<hex>`, not `/mcp/<hex>`, so the Bearer route keeps
   one exact path and the open route cannot be confused with it.
3. `wires_connect` and `wires_disconnect` exist and always refuse with `WIRES_DERIVED`,
   pointing at `nodes_move`. A missing tool would look like a client bug.
4. An empty project can be created (a legitimate starting point) but
   `validate_timeline` and `pipeline_run` still refuse it.
5. `node_run` only runs the export node, because a scene renders as part of the
   pipeline; anything else answers `NODE_NOT_RUNNABLE` with the reason.
6. `run_frames` answers `FRAMES_NOT_AVAILABLE` instead of inventing urls, and
   `run_progress` says per-node progress is unavailable rather than faking a number.
7. `run_cancel` cancels a queued run (new `cancelled` state); a render that has already
   started cannot be stopped in this build, and the tool says so.
8. Caps count in the local data folder, per UTC day, with Bearer usage counted
   separately so neither eats the other's budget.

## Claimed but not proven

- No real MCP client has connected yet. Nothing here has been tried against ChatGPT or
  Claude: the protocol version, the tool schemas and the open path are correct by
  construction and by test, not by a live client.
- Whether ChatGPT accepts a url with a secret in it, sends an Origin, or keeps the url
  in its logs is still unknown and needs the first real trial.
- The asset upload's second step needs a client that can PUT bytes to a url. ChatGPT
  cannot, so in practice that step is for a script or a desktop client until the hosted
  version uses presigned R2 urls.
- Signed download links are served by this local server; R2 presigned urls are the
  hosted equivalent and are not built.
- The throttle counter is in memory: it resets when the process restarts, and it does
  not exist across Workers instances yet.
- Screenshots are headless Chrome with software GL in this sandbox, not a real phone.
