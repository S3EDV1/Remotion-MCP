import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {scan} from '../scripts/check-tokens.mjs';
import {run as contrast} from '../scripts/contrast.mjs';

test('no colour literal outside tokens.css (theme.js is the documented video-data exception)', () => {
  const hits = scan().filter((h) => h.kind === 'colour');
  assert.deepEqual(hits, []);
});
test('no blur, backdrop-filter, filter, drop-shadow or WebGL anywhere in the editor UI', () => {
  const hits = scan().filter((h) => h.kind === 'effect');
  assert.deepEqual(hits, []);
});
test('contrast: every token pair meets its WCAG target', () => {
  const bad = contrast().filter((x) => !x.ok);
  assert.deepEqual(bad.map((x) => `${x.f} on ${x.b} ${x.r.toFixed(2)}`), []);
});
test('no CDN at runtime: fonts are self-hosted and every font file exists', () => {
  const root = new URL('../editor/public/', import.meta.url);
  for (const f of ['index.html', 'login.html', 'viewer/index.html', 'canvas/index.html']) {
    const h = readFileSync(new URL(f, root), 'utf8');
    assert.ok(!/fonts\.googleapis|fonts\.gstatic|cdn\./i.test(h), f);
    assert.ok(h.includes('/tokens.css') || h.includes('tokens.css'), f + ' uses tokens.css');
  }
  const css = readFileSync(new URL('fonts.css', root), 'utf8');
  for (const m of css.matchAll(/url\(([^)]+)\)/g)) {
    const p = m[1].replace(/['"]/g, '');
    assert.ok(!/^https?:/.test(p), p);
    assert.ok(existsSync(new URL(p.replace(/^\//, ''), root)), p);
  }
});
test('motion: only transform/opacity animate and prefers-reduced-motion disables it', () => {
  const css = readFileSync(new URL('../editor/public/tokens.css', import.meta.url), 'utf8');
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  const all = ['tokens.css', 'app.css', 'canvas/canvas.css'].map((f) => readFileSync(new URL('../editor/public/' + f, import.meta.url), 'utf8')).join('\n');
  for (const m of all.matchAll(/transition:\s*([^;}]+)/g)) assert.ok(/^(none|(transform|opacity)\b)/.test(m[1].trim()) || /^(transform|opacity)/.test(m[1].trim()), 'transition ' + m[1]);
});

test('node look: flat node surface (no tint fill), cubic wires, 10px ports on the edge, orange only on output ports and active wires', () => {
  const css = readFileSync(new URL('../editor/public/canvas/canvas.css', import.meta.url), 'utf8');
  const js = readFileSync(new URL('../editor/public/canvas/index.html', import.meta.url), 'utf8');
  assert.ok(!/\.node\[data-type[^{]*\]\s*\{[^}]*background/.test(css), 'no per-type background on .node');
  assert.match(css, /\.node\{[^}]*background:var\(--node\)/);
  assert.ok(!/elbow/.test(js), 'no elbow wires');
  assert.match(js, /' C'/, 'wires are cubic bezier paths');
  assert.match(css, /\.node \.port\{[^}]*inline-size:10px;block-size:10px/);
  assert.match(css, /#wires path\{[^}]*stroke:var\(--wire\);stroke-width:1\.5/);
  const outUse = [...css.matchAll(/[^\n}]*var\(--out\)[^\n}]*/g)].map((m) => m[0]);
  for (const u of outUse) assert.ok(/port|wires|#pulse/.test(u), 'var(--out) used outside ports/wires: ' + u);
});
