# Review: 4e6bc7f — A6, the projects page manages projects per row

Commit under review: `4e6bc7f` on `editor-port` (parent `2dc4bdd`).
Run it: `PORT=4193 AUTH_MODE=open RMCP_DATA_DIR=/tmp/x node editor/server.mjs`, open `/#/projects` at 390 or 1280.

## What this commit adds

Per row on the projects page, a kebab button (44px) opens a small menu with
**rename**, **duplicate**, **delete**. Rename opens the same confirm dialog every
other write uses, with a text field that is focused and preselected, Enter
confirms. Delete is the danger variant of that same dialog. An empty list shows a
plate that says there are no projects yet and a button that opens the editor.

Server side, three routes, each answering with the fresh project list so the page
never re-reads separately:

- `DELETE /api/projects/:id`
- `POST /api/projects/:id/duplicate` (new id, own name, same timeline)
- `POST /api/projects/:id/rename` (400 on a blank name)

`hashchange` clears any open row menu and re-reads state on `#/projects`, so a
menu cannot survive a route change.

## What the tests prove (tests/projects.test.mjs, browser + HTTP, 390 wide)

- The three routes: rename returns the new name, a blank name is 400, duplicate
  gets its own id and appears in the returned list, delete removes it and a read
  of it is 404.
- Every row's kebab is at least 44px and inside the viewport.
- The row menu holds exactly rename, duplicate, delete, each 44px high.
- Rename: the field takes focus, the current name is preselected, the field is
  44px and inside the viewport, and the row shows the new name afterwards.
- Duplicate adds one row.
- Delete asks first: cancel keeps the project, confirm removes exactly one row
  and the name is gone.
- Empty state: with the list empty the plate shows, the new-project button is
  44px and inside the viewport, and it opens `#/editor`.

Full suite 56/56 on a fresh clone of `4e6bc7f` (`git archive` into a temp dir,
`npm ci`, `node --test tests/*.test.mjs`, with the chrome cache moved aside so
the browser really downloads).

## The two notes from the A5 gate

1. **English tool descriptions expanding on tap inside the RTL card at 390.**
   Checked visually, not just by the test: `tools-390-ar-open-card.png` shows a
   card open in Arabic RTL at 390. The expanded box sits at x 23–367 inside the
   390 viewport, the English effect line wraps inside the card, nothing clips and
   nothing overlaps the kind chip (the chip lives in the header row above the
   expanded box). `document.documentElement.scrollWidth` is 390, so no sideways
   overflow. The Arabic label, the English text and the `read` scope row all
   render; the descriptions themselves stay English by design (titles are
   translated, content is not) — that gap is already noted.
2. **Delete project / node must use the same confirm dialog, with tests.**
   Delete project now uses `askConfirm` with the danger variant, tested above.
   Delete node in the editor already used the same dialog in A5
   (`tests/confirm.test.mjs` clicks `[data-act="del-scene"]` and asserts the
   dialog, cancel and confirm paths, plus the last-scene refusal). Nothing new
   was needed there; A6 only had to bring project deletion onto the same dialog.

## Claimed but not proven

- Nothing is measured on a real phone; all browser runs are headless Chrome at
  a 390 viewport with software rendering.
- Rename/duplicate/delete are only tested in Arabic RTL at 390. English LTR is
  not exercised by a test here, and the reviewer should eyeball it if that
  matters.
- Duplicate keeps the same scene ids inside the copied timeline. Two projects
  with identical scene ids is fine because ids are only unique inside a project,
  but that is a reasoning claim, not something a test asserts.

## Decisions made alone

- Menu order: rename, duplicate, delete (delete last, in the danger colour).
- Rename asks through the confirm dialog with an input instead of an inline
  edit in the row: one dialog component, one keyboard path, and it matches
  delete.
- Duplicate keeps the name and appends a copy suffix from the server, rather
  than asking the user for a name.
- A blank or whitespace-only name is refused with 400 rather than silently
  trimmed to the old name.

## Screenshots (390 wide, Arabic RTL)

- `projects-390-menu.png` — rows with the kebab menu open
- `projects-390-rename.png` — rename dialog, field focused and preselected
- `projects-390-delete.png` — delete confirmation, danger variant
- `projects-390-empty.png` — empty state with the new-project button
- `tools-390-ar-open-card.png` — A5 note 1: an English description expanded
  inside an Arabic RTL card
