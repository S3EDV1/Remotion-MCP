# Verdict 3 fixes (viewer 2b)

Commit `ed7dd47` on `editor-port`. Three fixes, all server-side in `editor/server.mjs`. No UI change.

## 1. A browser holding a viewer cookie can log in again

`/api/login`, `/api/session` and `/api/logout` now bypass the viewer branch. Before, a viewer cookie made all three answer `403 VIEWER_FORBIDDEN`, so the only way in was clearing cookies by hand. `/api/login` stays under the existing throttle.

## 2. The login body no longer carries the cookie

The dispatcher used to return the session cookie inside the JSON body as `__cookie`, which defeats HttpOnly. It is now stripped at the single dispatch point and only ever set as a `Set-Cookie` header. `POST /api/login` returns `{ok:true}`. This also covered stage 1 code, so every route benefits.

## 3. A viewer link always names an existing project

`POST /api/viewer/link` used to accept a missing `projectId` and create a link with `projectId: null`, which read as "all projects". It now answers `400 PROJECT_REQUIRED` when the id is missing and `400 PROJECT_NOT_FOUND` when it does not match an existing project. There is no all-projects option.

## Tests the reviewer reruns

- `a browser holding a viewer cookie can still sign in, and the login body carries no cookie`
- `a viewer link without a project id, or with an unknown one, is refused`
- updated: `every write route answers 403 for a viewer, and the route table denies by default` - the three session routes are now asserted to be NOT 403 for a viewer cookie instead of 403.

All three live in `tests/viewer.test.mjs`.

## Full suite on a fresh clone

`npm ci && npm test` from `git archive HEAD` in an empty directory, with the Chrome headless cache emptied first: 39 tests, 39 pass, 0 fail.

## What the screenshots show, and what they do not

`desktop-1280.png` is the login page and `mobile-390.png` is the viewer on a 390px screen. Both surfaces look exactly as they did before these fixes - that is the point, this was a behavior fix, not a design change. The screenshots do not prove any of the three fixes; the tests above do.

## Not proven

- No real-phone test. Everything ran in a software-GL headless browser.
- The throttle on `/api/login` was not re-tuned; it is the same one from stage 1.
