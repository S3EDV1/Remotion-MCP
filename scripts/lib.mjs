export const RATIOS = ['9x16', '16x9', '1x1', '4x5'];
const TYPES = ['title', 'text', 'bullets', 'outro'];
export function validateTimeline(tl) {
  const p = [];
  if (!tl || typeof tl !== 'object') return ['timeline must be an object'];
  const m = tl.meta || {};
  if (!m.fps || m.fps < 1 || m.fps > 60) p.push('meta.fps must be 1-60');
  if (!['rtl', 'ltr'].includes(m.dir)) p.push('meta.dir must be rtl or ltr');
  if (!m.lang) p.push('meta.lang is required');
  for (const k of ['bg1', 'bg2', 'accent', 'text', 'muted']) if (!tl.theme?.[k]) p.push(`theme.${k} is required`);
  if (!Array.isArray(tl.scenes) || !tl.scenes.length) p.push('scenes must be a non-empty array');
  else tl.scenes.forEach((s, i) => {
    if (!s.id) p.push(`scenes[${i}].id missing`);
    if (!TYPES.includes(s.type)) p.push(`scenes[${i}].type must be ${TYPES.join('|')}`);
    if (!(s.durationSec > 0 && s.durationSec <= 60)) p.push(`scenes[${i}].durationSec must be 0-60`);
    if (s.type === 'bullets' ? !s.items?.length : !s.text) p.push(`scenes[${i}] needs ${s.type === 'bullets' ? 'items' : 'text'}`);
  });
  return p;
}
