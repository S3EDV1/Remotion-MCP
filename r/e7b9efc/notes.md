# Restyle fixes, editor-port e7b9efc
FIX 1: mobile top bar. At 390 and 360 every visible button in #top is inside 0..innerWidth (tests/topbar.test.mjs, real browser, fails on clipping). Hidden on mobile: project name, #phone, #mcpbtn. A "..." button (#morebtn, 44px) opens the MCP sheet. Brand shows its mark only. Visible: brand mark, lamp, state tabs, "..." , Save, Go.
FIX 2: --accent is now #CC4A46 (tokens.css only). White on it 4.53:1; the script requires 4.5.
Tests: 45/45 on a fresh clone (npm ci && npm test).
Stage-1 save-button check now: the button exists and is at least 44px tall (so visible). Phone preview is not offered on mobile.
Known debt: old editor page (#/editor) is a flat restyle only, not rebuilt to the mockup layout.
Not proven: real-phone performance, sound.
Contrast:
PASS 15.18:1 (>= 4.5) bone on panel  body text on panel
PASS  7.11:1 (>= 4.5) bone-2 on panel  secondary text on panel
PASS 16.76:1 (>= 4.5) bone on ink  body text on page
PASS  7.85:1 (>= 4.5) bone-2 on ink  secondary text on page
PASS  4.53:1 (>= 4.5) accent-ink on accent  white text on red primary button (all sizes)
PASS  7.75:1 (>= 4.5) tab-ink on tab  dark text on blue active tab
PASS  5.19:1 (>= 3) steel on panel  inactive tab icon/text (large) on panel
PASS  5.51:1 (>= 3) steel on char  inactive bottom tab on bar
PASS  8.03:1 (>= 3) tab on char  active tab on bar
PASS  9.55:1 (>= 3) ok on panel  green status on panel
PASS  6.45:1 (>= 4.5) bad on panel  error text on panel
PASS  9.22:1 (>= 3) lamp on panel  yellow warning on panel
PASS  7.09:1 (>= 3) port-title on panel  port title
PASS 10.84:1 (>= 3) port-text on panel  port text
PASS  8.53:1 (>= 3) port-image on panel  port image
PASS 10.53:1 (>= 3) port-voice on panel  port voice
PASS  8.13:1 (>= 3) port-music on panel  port music
PASS 11.51:1 (>= 3) port-export on panel  port export
PASS 13.04:1 (>= 4.5) bone on accent-deep  text in warning box
