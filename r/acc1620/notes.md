# acc1620: A6 gate fixes (on top of 4ecca7c, section B)

Commits since 4e6bc7f: `4ecca7c` B, `acc1620` the A6 gate fixes. DIFF.diff covers both.

## Fixes
1. Name limit: 120 chars enforced in `saveProject` (create, rename, import, MCP create/import/duplicate), 400 NAME_TOO_LONG; duplicate trims the source name so the copy fits. Dialog input already has maxlength 120. Tests: 121 refused, 120 accepted (HTTP create/rename, MCP import), duplicate of a 120-char name stays <= 120.
2. Viewer link: `removeProject()` (core/project-ops.mjs) revokes the link when it points at the deleted project, using the same `revokeViewer()` as the button. `GET /api/projects/:id/delete-info` tells the dialog; the dialog adds "the viewer link for this project will stop working". Tests: link active -> delete -> status revoked (HTTP and MCP).
3. Delete during a render: refused with 409 PROJECT_HAS_ACTIVE_RENDER while a task for the project is queued or running; the page shows a message instead of opening the dialog. Allowed after the task ends. Tests for queued, running, done (HTTP) and MCP projects_delete. A render works on a copy of the timeline, so deleting would not have broken it; refusing is the safer choice and keeps the task list pointing at a real project.
4. Tool-card values align to inline-start (right in AR): `tools-390-ar-open-card.png`.

## B (section B of the reviewer spec)
Canvas top bar: back arrow (44px, to `/#/home`, flips with direction) and one "..." menu holding MCP copy, phone preview (desktop only), language, sign out (only when a session exists; hidden in open mode). Closes on outside tap, Esc, or any pick. Both sheets already had a 44px X; the test now checks it. Mode tabs 44px. Test `canvas-menu.test.mjs`: 390, 360 and 1280. Screenshot `canvas-390-menu.png`.

## Proof and gaps
60/60 on the working tree. Fresh-clone run for acc1620 still to do before handover. Not proven: real phone; sign-out item is covered by logic only in open mode (hidden), the signed-in path is not exercised by a browser test; cloud/ Workers server has no project delete route in this change.
