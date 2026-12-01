// Fails when a colour literal appears in the editor UI outside tokens.css.
// Also fails on blur / backdrop-filter / filter / WebGL (no heavy effects on a phone).
// Documented exception: editor/public/theme.js holds the default colours of the VIDEO a project
// renders. That is render data stored in timeline JSON, not interface styling.
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
const ROOT = new URL('../editor/public/', import.meta.url).pathname;
const ALLOW_COLOUR = new Set(['tokens.css', 'theme.js']);
const COLOUR = /#[0-9a-fA-F]{3,8}\b(?![\w-])|\brgba?\s*\(|\bhsla?\s*\(/g;
const EFFECT = /\bblur\s*\(|backdrop-filter|[^-\w]filter\s*:|\bwebgl2?\b|getContext\(\s*['"]webgl|drop-shadow/gi;
export function scan() {
  const hits = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) { if (n !== 'fonts') walk(p); continue; }
      if (!/\.(css|html|js)$/.test(n)) continue;
      const rel = relative(ROOT, p);
      const lines = readFileSync(p, 'utf8').split('\n');
      lines.forEach((ln, i) => {
        // &#39; style HTML entities and URL fragments are not colours
        const clean = ln.replace(/&#\d+;/g, '').replace(/href="#[^"]*"/g, '').replace(/url\([^)]*\)/g, '');
        if (!ALLOW_COLOUR.has(n)) for (const m of clean.matchAll(COLOUR)) hits.push({file: rel, line: i + 1, kind: 'colour', text: m[0]});
        if (n !== 'tokens.css' || true) for (const m of clean.matchAll(EFFECT)) hits.push({file: rel, line: i + 1, kind: 'effect', text: m[0]});
      });
    }
  };
  walk(ROOT);
  return hits;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const h = scan();
  for (const x of h) console.log(`${x.file}:${x.line} ${x.kind} ${x.text}`);
  console.log(h.length ? `FAIL ${h.length}` : 'OK: 0 colour literals outside tokens.css, 0 blur/filter/webgl');
  process.exit(h.length ? 1 : 0);
}
