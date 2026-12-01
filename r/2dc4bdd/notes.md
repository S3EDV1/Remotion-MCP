# A5 confirm dialogs, editor-port 2dc4bdd

## What is in it
One dialog, used by both pages, for every destructive action that exists today: delete scene, new project over unsaved changes, disconnect from the cloud, revoke the MCP token, revoke the viewer link, rotate the open-mode path. Delete project and delete node come with A6.
Behaviour: bottom sheet on a phone, centred 420px card from 600px up, flat scrim (var(--scrim), no blur), role=dialog + aria-modal, focus starts on Cancel, Esc cancels, Tab wraps inside, the scrim cancels, and the page behind does not react while it is open. Deleting the last scene is refused with a message instead of a dialog.
Button colour: the destructive button is the primary action inside its own dialog, so it takes the red accent. `.btn.danger` (a --bad outline) exists for destructive buttons that are not primary and A6 uses it in the row menu.

## Proven (tests/confirm.test.mjs, real browser)
- role=dialog, aria-modal=true, scrim present, focus on Cancel.
- At 390 the dialog top is below half the viewport (bottom sheet); at 1280 it is centred, 420px wide, fully inside the viewport.
- Tab from the last button wraps to the first.
- Esc closes it and the scene count is unchanged; the scrim closes it and the scene count is unchanged; confirm deletes exactly one scene.
- Canvas page: generating a token then clicking revoke opens the dialog; Esc leaves the token active; confirm revokes it (checked against /api/mcp).
- 55/55 on the working tree.

## Screenshots (390 unless said)
menu-390-open.png: the "..." menu open (open mode, so sign out is correctly absent).
settings-tools-390.png: the Settings tool list.
confirm-390.png: the bottom sheet.
confirm-1280.png: the same dialog as a centred card.

## Not proven
- No real phone and no real screen reader; focus behaviour was checked with document.activeElement, not by a person using a keyboard.
- Delete project and delete node are not in this commit (A6).

## Decisions made alone
- The dialog's confirm button keeps the red accent because it is the primary action of that dialog; the --bad outline is reserved for destructive buttons that are secondary.
- The scrim cancels (standard for a modal) even though the spec only named Esc.
