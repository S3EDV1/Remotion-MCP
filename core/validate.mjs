// Full timeline validation. Every problem names the field and the reason.
import {AUDIO_KINDS, AUDIO_LIMITS, DEFAULT_VOICE} from './audio.mjs';
import {EXCLUDED_VOICES, VOICES} from './piper.mjs';
// Returns {ok, problems:[{severity, code, field, message}]}. ok === no errors.
export const RATIOS = ['9x16', '16x9', '1x1', '4x5'];
export const RATIO_KEYS = ['9:16', '16:9', '1:1', '4:5'];
export const SCENE_TYPES = ['title', 'text', 'bullets', 'outro'];

export const LIMITS = {
  fps: {min: 1, max: 60},
  scenes: 40,
  sceneDurationSec: {min: 0.5, max: 60},
  totalDurationSec: 180,
  kicker: 40,
  text: {title: 120, text: 220, outro: 120, bullets: 0},
  bullets: 5,
  bullet: 60,
};

const HEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const THEME_KEYS = ['bg1', 'bg2', 'accent', 'text', 'muted'];
const META_KEYS = ['title', 'lang', 'dir', 'fps'];
const TOP_KEYS = ['meta', 'theme', 'scenes'];
const SCENE_KEYS = ['id', 'type', 'durationSec', 'kicker', 'text', 'textByRatio', 'items', 'audio'];
const AUDIO_KEYS = ['kind', 'text', 'voice', 'speed', 'tailPadSec'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;

export function validateTimeline(tl) {
  const problems = [];
  const err = (code, field, message) => problems.push({severity: 'error', code, field, message});
  const warn = (code, field, message) => problems.push({severity: 'warning', code, field, message});

  if (!isObj(tl)) {
    err('TIMELINE_NOT_OBJECT', '', 'timeline must be a JSON object with meta, theme and scenes');
    return {ok: false, problems};
  }

  for (const k of Object.keys(tl)) if (!TOP_KEYS.includes(k)) warn('UNKNOWN_TOP_FIELD', k, `unknown top-level field "${k}" is ignored`);

  // ---- meta
  if (!isObj(tl.meta)) {
    err('META_MISSING', 'meta', 'meta is required (title, lang, dir, fps)');
  } else {
    if (!isStr(tl.meta.title)) err('META_TITLE_MISSING', 'meta.title', 'meta.title must be a non-empty string');
    else if (tl.meta.title.length > 120) err('META_TITLE_TOO_LONG', 'meta.title', `meta.title is ${tl.meta.title.length} characters, the limit is 120`);
    if (!isStr(tl.meta.lang)) err('META_LANG_MISSING', 'meta.lang', 'meta.lang must be a non-empty string such as "ar"');
    if (!['rtl', 'ltr'].includes(tl.meta.dir)) err('META_DIR_INVALID', 'meta.dir', `meta.dir is ${JSON.stringify(tl.meta.dir)}, it must be "rtl" or "ltr"`);
    const fps = tl.meta.fps;
    if (typeof fps !== 'number' || !Number.isFinite(fps)) err('META_FPS_TYPE', 'meta.fps', `meta.fps is ${JSON.stringify(fps)}, it must be a whole number between 1 and 60`);
    else if (!Number.isInteger(fps)) err('META_FPS_NOT_INTEGER', 'meta.fps', `meta.fps is ${fps}, it must be a whole number (23, 24, 25, 30, 50 or 60)`);
    else if (fps < LIMITS.fps.min || fps > LIMITS.fps.max) err('META_FPS_RANGE', 'meta.fps', `meta.fps is ${fps}, the allowed range is 1 to 60`);
    for (const k of Object.keys(tl.meta)) if (!META_KEYS.includes(k)) warn('UNKNOWN_META_FIELD', `meta.${k}`, `unknown meta field "meta.${k}" is ignored`);
  }

  // ---- theme
  if (!isObj(tl.theme)) {
    err('THEME_MISSING', 'theme', `theme is required with ${THEME_KEYS.join(', ')}`);
  } else {
    for (const k of THEME_KEYS) {
      const v = tl.theme[k];
      if (v === undefined || v === null || v === '') err('THEME_COLOR_MISSING', `theme.${k}`, `theme.${k} is required`);
      else if (typeof v !== 'string' || !HEX.test(v)) err('THEME_COLOR_INVALID', `theme.${k}`, `theme.${k} is ${JSON.stringify(v)}, it must be a hex colour such as #0b1020`);
    }
    for (const k of Object.keys(tl.theme)) if (!THEME_KEYS.includes(k)) warn('UNKNOWN_THEME_FIELD', `theme.${k}`, `unknown theme field "theme.${k}" is ignored`);
  }

  // ---- scenes
  if (!Array.isArray(tl.scenes)) {
    err('SCENES_NOT_ARRAY', 'scenes', 'scenes must be an array');
    return {ok: false, problems};
  }
  if (tl.scenes.length === 0) err('SCENES_EMPTY', 'scenes', 'scenes is empty, a video needs at least one scene');
  if (tl.scenes.length > LIMITS.scenes) err('SCENES_TOO_MANY', 'scenes', `scenes has ${tl.scenes.length} items, the limit is ${LIMITS.scenes}`);

  const seen = new Map();
  let total = 0;
  tl.scenes.forEach((s, i) => {
    const at = `scenes[${i}]`;
    if (!isObj(s)) {
      err('SCENE_NOT_OBJECT', at, `${at} must be an object`);
      return;
    }
    // id
    if (!isStr(s.id)) err('SCENE_ID_MISSING', `${at}.id`, `${at}.id is required and must be a non-empty string`);
    else if (!ID.test(s.id)) err('SCENE_ID_INVALID', `${at}.id`, `${at}.id is ${JSON.stringify(s.id)}, it may only use letters, numbers, "-" and "_" (max 40)`);
    else if (seen.has(s.id)) err('SCENE_ID_DUPLICATE', `${at}.id`, `${at}.id is ${JSON.stringify(s.id)}, already used by scenes[${seen.get(s.id)}]`);
    else seen.set(s.id, i);
    // type
    if (!SCENE_TYPES.includes(s.type)) err('SCENE_TYPE_INVALID', `${at}.type`, `${at}.type is ${JSON.stringify(s.type)}, it must be one of ${SCENE_TYPES.join(', ')}`);
    // duration
    const d = s.durationSec;
    if (typeof d !== 'number' || !Number.isFinite(d)) err('SCENE_DURATION_TYPE', `${at}.durationSec`, `${at}.durationSec is ${JSON.stringify(d)}, it must be a number of seconds`);
    else if (d <= 0) err('SCENE_DURATION_NEGATIVE', `${at}.durationSec`, `${at}.durationSec is ${d}, it must be greater than 0`);
    else if (d < LIMITS.sceneDurationSec.min) err('SCENE_DURATION_TOO_SHORT', `${at}.durationSec`, `${at}.durationSec is ${d}, the shortest scene is ${LIMITS.sceneDurationSec.min}s`);
    else if (d > LIMITS.sceneDurationSec.max) err('SCENE_DURATION_TOO_LONG', `${at}.durationSec`, `${at}.durationSec is ${d}, the longest scene is ${LIMITS.sceneDurationSec.max}s`);
    else total += d;
    // kicker
    if (s.kicker !== undefined) {
      if (typeof s.kicker !== 'string') err('SCENE_KICKER_TYPE', `${at}.kicker`, `${at}.kicker must be a string`);
      else if (s.kicker.length > LIMITS.kicker) err('SCENE_KICKER_TOO_LONG', `${at}.kicker`, `${at}.kicker is ${s.kicker.length} characters, the limit is ${LIMITS.kicker}`);
    }
    // body text
    const textLimit = LIMITS.text[s.type];
    if (s.type === 'bullets') {
      if (!Array.isArray(s.items) || s.items.length === 0) err('SCENE_ITEMS_MISSING', `${at}.items`, `${at}.items is required for a bullets scene and must hold at least one line`);
      else {
        if (s.items.length > LIMITS.bullets) err('SCENE_ITEMS_TOO_MANY', `${at}.items`, `${at}.items has ${s.items.length} lines, the limit is ${LIMITS.bullets}`);
        s.items.forEach((it, j) => {
          if (typeof it !== 'string' || it.trim() === '') err('SCENE_ITEM_EMPTY', `${at}.items[${j}]`, `${at}.items[${j}] must be a non-empty string`);
          else if (it.length > LIMITS.bullet) err('SCENE_ITEM_TOO_LONG', `${at}.items[${j}]`, `${at}.items[${j}] is ${it.length} characters, the limit is ${LIMITS.bullet}`);
        });
      }
    } else if (!isStr(s.text)) {
      err('SCENE_TEXT_MISSING', `${at}.text`, `${at}.text is required for a ${s.type} scene`);
    } else if (textLimit && s.text.length > textLimit) {
      err('SCENE_TEXT_TOO_LONG', `${at}.text`, `${at}.text is ${s.text.length} characters, the limit for ${s.type} is ${textLimit}`);
    }
    // per-ratio text
    if (s.textByRatio !== undefined) {
      if (!isObj(s.textByRatio)) err('SCENE_RATIO_TEXT_TYPE', `${at}.textByRatio`, `${at}.textByRatio must be an object keyed by ${RATIO_KEYS.join(', ')}`);
      else for (const [k, v] of Object.entries(s.textByRatio)) {
        if (!RATIO_KEYS.includes(k)) err('SCENE_RATIO_KEY_INVALID', `${at}.textByRatio.${k}`, `${at}.textByRatio.${k}: "${k}" is not a ratio, use one of ${RATIO_KEYS.join(', ')}`);
        else if (typeof v !== 'string' || v.trim() === '') err('SCENE_RATIO_TEXT_EMPTY', `${at}.textByRatio.${k}`, `${at}.textByRatio.${k} must be a non-empty string`);
        else if (textLimit && v.length > textLimit) err('SCENE_RATIO_TEXT_TOO_LONG', `${at}.textByRatio.${k}`, `${at}.textByRatio.${k} is ${v.length} characters, the limit is ${textLimit}`);
      }
    }
    // audio: the voice for this scene. Checked here so a bad request is refused before a render
    // starts; the length of the generated WAV is what the renderer uses for durationSec.
    if (s.audio !== undefined) {
      const a = s.audio;
      if (!isObj(a)) err('SCENE_AUDIO_TYPE', `${at}.audio`, `${at}.audio must be an object such as {"kind":"tts","text":"..."}`);
      else {
        if (!AUDIO_KINDS.includes(a.kind)) {
          err('SCENE_AUDIO_KIND', `${at}.audio.kind`, `${at}.audio.kind is ${JSON.stringify(a.kind)}, it must be ${AUDIO_KINDS.map((k) => `"${k}"`).join(' or ')} (the only node the renderer can voice today)`);
        }
        if (!isStr(a.text)) err('SCENE_AUDIO_TEXT_MISSING', `${at}.audio.text`, `${at}.audio.text is required: it is the line the voice speaks`);
        else if (a.text.length > AUDIO_LIMITS.text) err('SCENE_AUDIO_TEXT_TOO_LONG', `${at}.audio.text`, `${at}.audio.text is ${a.text.length} characters, the limit for one scene is ${AUDIO_LIMITS.text}`);
        if (a.voice !== undefined) {
          if (typeof a.voice !== 'string' || a.voice.trim() === '') err('SCENE_AUDIO_VOICE_TYPE', `${at}.audio.voice`, `${at}.audio.voice must be a voice id`);
          else if (!VOICES[a.voice]) {
            const excluded = EXCLUDED_VOICES[a.voice] ? `; ${a.voice} is excluded because ${EXCLUDED_VOICES[a.voice]}` : '';
            err('SCENE_AUDIO_VOICE_UNSUPPORTED', `${at}.audio.voice`, `${at}.audio.voice is ${JSON.stringify(a.voice)}; offered: ${Object.keys(VOICES).join(', ') || DEFAULT_VOICE}${excluded}`);
          }
        }
        if (a.speed !== undefined) {
          const sp = a.speed;
          if (typeof sp !== 'number' || !Number.isFinite(sp)) err('SCENE_AUDIO_SPEED_TYPE', `${at}.audio.speed`, `${at}.audio.speed is ${JSON.stringify(sp)}, it must be a number between ${AUDIO_LIMITS.speed.min} and ${AUDIO_LIMITS.speed.max}`);
          else if (sp < AUDIO_LIMITS.speed.min || sp > AUDIO_LIMITS.speed.max) err('SCENE_AUDIO_SPEED_RANGE', `${at}.audio.speed`, `${at}.audio.speed is ${sp}, the allowed range is ${AUDIO_LIMITS.speed.min} to ${AUDIO_LIMITS.speed.max}`);
        }
        if (a.tailPadSec !== undefined) {
          const tp = a.tailPadSec;
          if (typeof tp !== 'number' || !Number.isFinite(tp)) err('SCENE_AUDIO_TAIL_TYPE', `${at}.audio.tailPadSec`, `${at}.audio.tailPadSec is ${JSON.stringify(tp)}, it must be a number of seconds`);
          else if (tp < AUDIO_LIMITS.tailPadSec.min || tp > AUDIO_LIMITS.tailPadSec.max) err('SCENE_AUDIO_TAIL_RANGE', `${at}.audio.tailPadSec`, `${at}.audio.tailPadSec is ${tp}, the allowed range is ${AUDIO_LIMITS.tailPadSec.min} to ${AUDIO_LIMITS.tailPadSec.max} seconds`);
        }
        for (const k of Object.keys(a)) if (!AUDIO_KEYS.includes(k)) warn('UNKNOWN_AUDIO_FIELD', `${at}.audio.${k}`, `unknown audio field "${at}.audio.${k}" is ignored`);
      }
    }
    for (const k of Object.keys(s)) if (!SCENE_KEYS.includes(k)) warn('UNKNOWN_SCENE_FIELD', `${at}.${k}`, `unknown scene field "${at}.${k}" is ignored`);
  });

  if (total > LIMITS.totalDurationSec) {
    err('TOTAL_DURATION_TOO_LONG', 'scenes', `the scenes add up to ${total.toFixed(1)}s, the limit is ${LIMITS.totalDurationSec}s`);
  }

  return {ok: !problems.some((p) => p.severity === 'error'), problems};
}

export function formatProblems(problems) {
  return problems.map((p) => `${p.field ? p.field + ': ' : ''}${p.message}`).join('; ');
}

export function totalSeconds(tl) {
  if (!isObj(tl) || !Array.isArray(tl.scenes)) return 0;
  return tl.scenes.reduce((a, s) => a + (typeof s?.durationSec === 'number' ? s.durationSec : 0), 0);
}
