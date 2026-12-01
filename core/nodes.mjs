// The node registry: sixteen flat kebab-case ids, in plan order, with the params
// each one takes and what the code can actually do today.
//
// Status is about the code, not the plan:
//   tested      implemented and covered by a test in this repo
//   implemented works, no dedicated test yet
//   registered  known to the registry, no execution behind it
//   planned     named in the plan, nothing in the code
// `shipped` means "registered", never "proven by a render". Nothing here claims a
// render for a node that has never rendered.
export const NODE_STATUSES = ['tested', 'implemented', 'registered', 'planned'];

export const NODE_TYPES = [
  {id: 'topic-input', ar: 'إدخال موضوع', input: 'text', output: 'text', status: 'planned',
   params: {lang: 'string', audience: 'string', targetSec: 'number'}},
  {id: 'script-input', ar: 'لصق سكريبت', input: 'text', output: 'script', status: 'planned',
   params: {lang: 'string', split: 'string'}},
  {id: 'upload-asset', ar: 'رفع ملف', input: 'file', output: 'text|script|image|audio', status: 'implemented',
   params: {mime: 'string', maxBytes: 'number'},
   note: 'two-step upload exists (assets_upload_begin then assets_upload_confirm); nothing consumes the result yet'},
  {id: 'script-to-scenes', ar: 'سكريبت لمشاهد', input: 'script', output: 'scenes', status: 'planned',
   params: {maxScenes: 'number', maxWordsPerScene: 'number'}},
  {id: 'template-picker', ar: 'اختيار قالب', input: 'scenes', output: 'scenes', status: 'registered',
   params: {template: 'string', ratio: 'string', safeMargins: 'number'}},
  {id: 'brand-palette', ar: 'ألوان الهوية', input: 'colors', output: 'colors', status: 'implemented',
   params: {bg1: 'string', bg2: 'string', accent: 'string', text: 'string', muted: 'string'},
   note: 'theme colours are validated for format and contrast by timeline validation'},
  {id: 'text-on-scene', ar: 'نص على المشهد', input: 'scenes', output: 'scenes', status: 'tested',
   params: {align: 'string', titleScale: 'number', textLimit: 'number'},
   note: 'the four scene types title/text/bullets/outro are what the editor and the renderer use'},
  {id: 'image-slot', ar: 'صورة في المشهد', input: 'scenes+image', output: 'scenes', status: 'registered',
   params: {fit: 'string', crop: 'string', focus: 'string'}},
  {id: 'arabic-typography-fixer', ar: 'مظبّط الخط العربي', input: 'scenes', output: 'scenes+report', status: 'registered',
   params: {font: 'string', maxLineChars: 'number'}},
  {id: 'tts-piper', ar: 'توليد صوت · Piper', input: 'text', output: 'audio', status: 'tested',
   params: {voice: 'string', speed: 'number', text: 'string'},
   note: 'core/piper.mjs plus core/audio.mjs: a scene with audio {kind:"tts"} is voiced before the render, the WAV header sets the scene length, and the licence sidecar stays in the task folder. Tested with a fake engine (including a real render whose MP4 is probed for an audio stream) and once with the real engine; nobody has listened to the output yet'},
  {id: 'audio-upload', ar: 'رفع تعليق صوتي', input: 'file', output: 'audio', status: 'registered',
   params: {trimStartSec: 'number', level: 'number'}},
  {id: 'captions-from-script', ar: 'ترجمة من السكريبت', input: 'script', output: 'captions', status: 'planned',
   params: {maxCharsPerLine: 'number', timing: 'string'}},
  {id: 'timeline-validator', ar: 'فحص الجدول الزمني', input: 'scenes', output: 'timeline+report', status: 'tested',
   params: {strict: 'boolean'},
   note: 'core/validate.mjs, covered by tests/foundation.test.mjs'},
  {id: 'preflight-check', ar: 'فحص قبل الرندر', input: 'timeline', output: 'report', status: 'registered',
   params: {level: 'string'}},
  {id: 'render-video', ar: 'طلب رندر', input: 'timeline', output: 'video', status: 'tested',
   params: {ratio: 'string', fps: 'number', codec: 'string'},
   note: 'core/render.mjs plus the worker, covered by the two-concurrent-renders test'},
  {id: 'download-artifacts', ar: 'تنزيل الناتج', input: 'video', output: 'file', status: 'implemented',
   params: {},
   note: 'the finished file is served at /api/tasks/<id>/file; no bundle of extras yet'},
];

// Every scene type is served by text-on-scene. The editor and the renderer share
// this mapping so neither can invent a node type the other does not know.
export const SCENE_NODE = {
  title: 'text-on-scene',
  text: 'text-on-scene',
  bullets: 'text-on-scene',
  outro: 'text-on-scene',
};

export function nodeById(id) {
  return NODE_TYPES.find((n) => n.id === id) || null;
}

export function nodeStatusSummary() {
  const out = {total: NODE_TYPES.length, shipped: NODE_TYPES.length, byStatus: {}};
  for (const s of NODE_STATUSES) out.byStatus[s] = 0;
  for (const n of NODE_TYPES) out.byStatus[n.status] += 1;
  out.note = 'shipped counts registered node ids, not nodes proven by a render';
  return out;
}
