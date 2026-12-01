# Lumora node look, editor-port 7013b08
Nodes: surface --node, 1px border, 14px radius, inset highlight, no tint fill. Type shows on the 24px icon chip ring only. Header: icon chip, title 14px 700, S0x chip, lamp, "..." (selects the node and opens the inspector). Body row in --panel-2, mono values.
Wires: cubic bezier, 1.5px --wire, 2px --out when active. Wires between rows use vertical tangents. No wire animation.
Ports: 10px on the card edge, 2px ink ring, input --bone, output --out.
Background: ink, one static radial glow on #poster::before, 24px dot grid at 6%.
Desktop: preview card top-end with a "Live preview" chip, round zoom control, inspector under the preview.
Mobile 390: top bar fits at 390 and 360, every #top button is 44px tall (test checks height and bounds), vertical chain, node width = stage - 24px, inspector bottom sheet.
Tests: 46/46 fresh clone. Stage-1 15/15, MCP sheet 16/16, viewer 10/10.
Not in this commit: section B (menu, close X, back arrow) and section A.
Not proven: real-phone performance; the wire look in the 5-node serpentine layout was checked on one project only.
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
PASS 15.59:1 (>= 4.5) bone on node  node title on node surface
PASS  7.30:1 (>= 4.5) bone-2 on node  node small text on node surface
PASS 13.95:1 (>= 4.5) bone on panel-2  node body row text
PASS  6.53:1 (>= 4.5) bone-2 on panel-2  chip text on panel-2
PASS  6.49:1 (>= 3) out on node  output port / active wire on node (non-text)
PASS  6.97:1 (>= 3) out on ink  active wire on canvas (non-text)
PASS  7.04:1 (>= 3) wire on ink  wire on canvas (non-text)
PASS 16.76:1 (>= 3) bone on ink  input port ring contrast (non-text)
