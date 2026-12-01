# Stage 2 MCP layer + view-only link

Commit `9f2ee55` on branch `editor-port`.
Canvas page content hash: **7b4cce9**.

This bundle answers the stage 2 NOT PASS verdict, and adds the stage 2b view-only link
from plan gen 35.

## The four verdict fixes

1. **Bearer scopes are enforced.** `SCOPE_DENIED` was defined but never read. `callTool`
   now maps the tool to the scope it needs (read, write, run, output) and refuses a
   Bearer call whose token lacks it. Test: a read-only token is refused on
   `projects_create`, `nodes_delete`, `pipeline_run` and `run_video`, and still reads
   with `projects_list`. The open path has no scopes; it is guarded by its secret and
   its caps.
2. **Origin applies to the Bearer route only.** `mcpPost` takes a `checkOrigin` flag;
   the open path passes `false`, because the plan says the secret path is its guard and
   it is not confirmed that ChatGPT sends an Origin. Test: a call on the open path with
   `Origin: https://some-other-origin.example` returns 200.
3. **Download signature compares with `timingSafeEqual`** on equal-length buffers, and
   refuses a length mismatch before comparing.
4. **The audit log stores a path id, not the path**: the first six characters of the
   open path's hash. Test asserts the audit line matches `^[0-9a-f]{6}$` and that the
   full path never appears in the log.
5. Small item: at 390px the three open-mode buttons (`فتح الوضع المفتوح`, `إيقاف فوري`,
   `غيّر المسار`) are reachable by scrolling the sheet. Test measures all three inside
   the viewport after scrolling to the bottom.

## Stage 2b: the view-only link (plan gen 35)

- `POST /api/viewer/link` (session only) mints a link from 32 random bytes:
  `/v/<64 hex>`. Only the SHA-256 hash is stored, and the link is shown once.
- Opening the link swaps the token for an HttpOnly `mj_viewer` cookie and redirects to
  `/v/`, so the token stops living in the address bar and in referrers.
  `Referrer-Policy: no-referrer` and `X-Robots-Tag: noindex` on the viewer pages.
- Enforcement is a route table, not a check sprinkled through handlers:
  `VIEWER_ROUTES` names the five allowed reads (`/api/viewer/state`,
  `/api/projects/<id>`, `/api/tasks/<id>`, `/api/tasks/<id>/file`, `/v/`). Anything not
  named is `403 VIEWER_FORBIDDEN`, so a route added later is closed by default. The test
  walks thirteen write routes plus seven non-allow-listed reads and expects 403 on
  every one, then asserts the table itself denies unknown paths and wrong methods.
- A link is scoped to one project by default: another project's id, or another
  project's task, answers 403 or 404.
- Revoke kills the open cookie at once, because the cookie only carries the link id and
  the record is checked on every request. A new link replaces the old one. An expiry can
  be set, and a link past its expiry is refused at the door.
- A daily request cap (2000) stops the viewer page with 429 when it is reached.
- The viewer page is read-only by construction: scene cards, the finished video if there
  is one, no inputs and no buttons (the test counts zero controls).

## Tests

- Fresh clone, `npm ci && npm test`: **37/37** (5 foundation, 19 MCP, 5 gate, 8 viewer),
  with the browser cache emptied first.
- Browser suite for the sheet and the viewer: **10/10** (viewer link shown once, clean
  url after the swap, four scene cards, zero edit controls, no horizontal overflow at
  390, the three action buttons reachable).

## Decisions I made alone

1. `/api/viewer/state` answers for a signed-in owner as well as for a viewer, so the
   same page works whether the person opening the link happens to be signed in. Every
   other viewer route still follows the allow list.
2. The viewer branch runs before the asset upload endpoint, so an upload request from a
   viewer is refused by the table instead of reaching the upload handler (it used to
   answer 400 there, which the route-table test caught).
3. The viewer cookie carries only the link id plus an HMAC; the scope and the expiry
   live in the link record, which is what makes revoke instant.
4. The viewer page is its own file with its own small stylesheet, using the same colour
   tokens, so the coming restyle can move it in one place.

## Claimed but not proven

- Still no real MCP client has connected. Nothing here has been tried against ChatGPT or
  Claude; the scope enforcement, the open path and the viewer link are proven by tests
  against this server, not by a live client.
- The viewer daily cap counts in the local data folder per UTC day; the hosted version
  needs the same counter in D1 or KV.
- Viewer links are for this local server. A deployed Worker needs the same table, and
  the cookie would need a secret that survives restarts (here it comes from
  `SESSION_SECRET`, which is random per process unless set).
- Screenshots are headless Chrome with software GL, not a real phone.
