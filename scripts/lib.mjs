// Compatibility layer: older imports use validateTimeline() from scripts/lib.mjs
// and expect a plain array of strings. The real rules live in core/validate.mjs.
export {RATIOS, RATIO_KEYS, SCENE_TYPES, LIMITS, formatProblems, totalSeconds} from '../core/validate.mjs';
import {validateTimeline as full} from '../core/validate.mjs';

export function validateTimeline(tl) {
  const {problems} = full(tl);
  return problems.map((p) => `${p.field ? p.field + ': ' : ''}${p.message}`);
}

export function validateTimelineDetailed(tl) {
  return full(tl);
}
