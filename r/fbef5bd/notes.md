# Restyle (look-v3) editor-port fbef5bd
Tests: 44/44 (39 before + 5 style tests), fresh clone npm ci && npm test.
Style tests: no colour literal outside tokens.css (theme.js = video theme data, documented exception); no blur/backdrop-filter/filter/WebGL; contrast per token pair; no CDN; reduced-motion + transform/opacity only.
Browser checks: stage1 15/15, MCP sheet 16/16, viewer 10/10. No horizontal scroll at 390; bottom tabs 70px; no control under 44px on app pages.
Not tested: real-phone performance, sound, a person's eyes on every state.
Contrast:
PASS 15.18:1 (>= 4.5) bone on panel  body text on panel
PASS  7.11:1 (>= 4.5) bone-2 on panel  secondary text on panel
PASS 16.76:1 (>= 4.5) bone on ink  body text on page
PASS  7.85:1 (>= 4.5) bone-2 on ink  secondary text on page
PASS  3.96:1 (>= 3) accent-ink on accent  white text on red primary button (19px bold = large text; every .btn is >= 19px bold)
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
