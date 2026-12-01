// Prints WCAG contrast ratios for the token pairs the UI uses. Exit 1 if any pair is below its target.
import {readFileSync} from 'node:fs';
const css = readFileSync(new URL('../editor/public/tokens.css', import.meta.url), 'utf8');
const tok = {};
for (const m of css.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\b/g)) tok[m[1]] = m[2];
const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const L = (h) => { const n = parseInt(h.slice(1), 16); return 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255); };
export const ratio = (a, b) => { const [x, y] = [L(a), L(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// [foreground, background, minimum, what]
export const PAIRS = [
  ['bone', 'panel', 4.5, 'body text on panel'],
  ['bone-2', 'panel', 4.5, 'secondary text on panel'],
  ['bone', 'ink', 4.5, 'body text on page'],
  ['bone-2', 'ink', 4.5, 'secondary text on page'],
  ['accent-ink', 'accent', 4.5, 'white text on red primary button (all sizes)'],
  ['tab-ink', 'tab', 4.5, 'dark text on blue active tab'],
  ['steel', 'panel', 3, 'inactive tab icon/text (large) on panel'],
  ['steel', 'char', 3, 'inactive bottom tab on bar'],
  ['tab', 'char', 3, 'active tab on bar'],
  ['ok', 'panel', 3, 'green status on panel'],
  ['bad', 'panel', 4.5, 'error text on panel'],
  ['lamp', 'panel', 3, 'yellow warning on panel'],
  ['port-title', 'panel', 3, 'port title'], ['port-text', 'panel', 3, 'port text'], ['port-image', 'panel', 3, 'port image'],
  ['port-voice', 'panel', 3, 'port voice'], ['port-music', 'panel', 3, 'port music'], ['port-export', 'panel', 3, 'port export'],
  ['bone', 'accent-deep', 4.5, 'text in warning box'],
  ['bone', 'node', 4.5, 'node title on node surface'], ['bone-2', 'node', 4.5, 'node small text on node surface'],
  ['bone', 'panel-2', 4.5, 'node body row text'], ['bone-2', 'panel-2', 4.5, 'chip text on panel-2'],
  ['out', 'node', 3, 'output port / active wire on node (non-text)'], ['out', 'ink', 3, 'active wire on canvas (non-text)'],
  ['wire', 'ink', 3, 'wire on canvas (non-text)'], ['bone', 'ink', 3, 'input port ring contrast (non-text)'],
  ['bad', 'panel-2', 4.5, 'destructive chip text on panel-2 (tool card)'],
  ['steel', 'panel-2', 3, 'mono tool name on panel-2 card'],
  ['tab', 'char', 3, 'tool list link count on the MCP sheet'],
];
export function run() {
  return PAIRS.map(([f, b, min, what]) => ({f, b, min, what, r: ratio(tok[f], tok[b])})).map((x) => ({...x, ok: x.r >= x.min}));
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = run();
  for (const x of rows) console.log(`${x.ok ? 'PASS' : 'FAIL'} ${x.r.toFixed(2).padStart(5)}:1 (>= ${x.min}) ${x.f} on ${x.b}  ${x.what}`);
  process.exit(rows.every((x) => x.ok) ? 0 : 1);
}
