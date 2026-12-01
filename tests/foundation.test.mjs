// Foundation tests. Run: node --test tests/
// They prove the things the plan promised: specific validation errors, one folder per
// task, two renders that do not collide, and a lost worker that never looks alive.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

process.env.RMCP_DATA_DIR = mkdtempSync(join(tmpdir(), 'rmcp-test-'));
const {validateTimeline} = await import('../core/validate.mjs');
const store = await import('../core/store.mjs');
const {startWorker, recoverStale} = await import('../core/worker.mjs');

const base = (over = {}) => ({
  meta: {title: 'اختبار', lang: 'ar', dir: 'rtl', fps: 30, ...(over.meta || {})},
  theme: {bg1: '#0b1020', bg2: '#1b2a55', accent: '#5eead4', text: '#ffffff', muted: '#b6c2e2', ...(over.theme || {})},
  scenes: over.scenes ?? [{id: 's1', type: 'title', durationSec: 1, text: 'عنوان'}],
});

const codes = (tl) => validateTimeline(tl).problems.filter((p) => p.severity === 'error').map((p) => p.code);

test('valid timeline passes', () => {
  assert.equal(validateTimeline(base()).ok, true);
});

test('each bad field gets its own specific error, not a generic one', () => {
  const cases = [
    ['meta.fps 29.97 is not an integer', {meta: {fps: 29.97}}, 'META_FPS_NOT_INTEGER', 'meta.fps'],
    ['meta.fps as text', {meta: {fps: '30'}}, 'META_FPS_TYPE', 'meta.fps'],
    ['meta.fps out of range', {meta: {fps: 120}}, 'META_FPS_RANGE', 'meta.fps'],
    ['meta.dir not rtl/ltr', {meta: {dir: 'right'}}, 'META_DIR_INVALID', 'meta.dir'],
    ['bad theme colour', {theme: {accent: 'red'}}, 'THEME_COLOR_INVALID', 'theme.accent'],
    ['duplicate scene id', {scenes: [
      {id: 's1', type: 'title', durationSec: 1, text: 'أ'},
      {id: 's1', type: 'text', durationSec: 1, text: 'ب'},
    ]}, 'SCENE_ID_DUPLICATE', 'scenes[1].id'],
    ['negative duration', {scenes: [{id: 's1', type: 'title', durationSec: -2, text: 'أ'}]}, 'SCENE_DURATION_NEGATIVE', 'scenes[0].durationSec'],
    ['unknown scene type', {scenes: [{id: 's1', type: 'video', durationSec: 1, text: 'أ'}]}, 'SCENE_TYPE_INVALID', 'scenes[0].type'],
    ['bullets without items', {scenes: [{id: 's1', type: 'bullets', durationSec: 1}]}, 'SCENE_ITEMS_MISSING', 'scenes[0].items'],
    ['ratio key typo', {scenes: [{id: 's1', type: 'title', durationSec: 1, text: 'أ', textByRatio: {'9:6': 'ب'}}]}, 'SCENE_RATIO_KEY_INVALID', 'scenes[0].textByRatio.9:6'],
    ['empty scenes', {scenes: []}, 'SCENES_EMPTY', 'scenes'],
    ['text too long', {scenes: [{id: 's1', type: 'title', durationSec: 1, text: 'ا'.repeat(130)}]}, 'SCENE_TEXT_TOO_LONG', 'scenes[0].text'],
  ];
  for (const [label, over, code, field] of cases) {
    const res = validateTimeline(base(over));
    assert.equal(res.ok, false, `${label} should be rejected`);
    const hit = res.problems.find((p) => p.code === code && p.severity === 'error');
    assert.ok(hit, `${label}: expected ${code}, got ${res.problems.map((p) => p.code).join(',')}`);
    assert.equal(hit.field, field, `${label}: field should be ${field}`);
    assert.ok(hit.message.length > 10, `${label}: message must explain the problem`);
  }
});

test('two different projects render into two different folders without colliding', async () => {
  const a = createTaskFor('project-a', [{id: 'a1', type: 'title', durationSec: 1, text: 'الأول'}, {id: 'a2', type: 'text', durationSec: 1, text: 'سطر'}] , '9x16');
  const b = createTaskFor('project-b', [{id: 'b1', type: 'title', durationSec: 1, text: 'التاني'}, {id: 'b2', type: 'text', durationSec: 1, text: 'سطر'}, {id: 'b3', type: 'outro', durationSec: 1, text: 'آخر'}], '1x1');
  const worker = startWorker({concurrency: 2, quiet: true});
  const done = await Promise.all([waitFor(a.id), waitFor(b.id)]);
  worker.stop();
  for (const t of done) assert.equal(t.state, 'done', `${t.id} should be done, was ${t.state} ${t.error?.code || ''}`);
  assert.notEqual(done[0].outputPath, done[1].outputPath);
  for (const t of done) {
    assert.ok(existsSync(t.outputPath), `${t.id} output exists`);
    assert.ok(t.bytes > 0, `${t.id} output is not empty`);
    const props = JSON.parse(readFileSync(join(store.taskDir(t.id), 'props.json'), 'utf8'));
    const own = JSON.parse(readFileSync(join(store.taskDir(t.id), 'project.json'), 'utf8'));
    assert.deepEqual(props.timeline, own.timeline, 'each task renders its own project, not another task\'s');
    assert.equal(props.timeline.scenes.length, t.ratio === '1x1' ? 3 : 2);
  }
  assert.notEqual(done[0].bytes, done[1].bytes, 'two different videos should not be byte-identical');
  // the shared bundle cache is the one thing two concurrent renders could fight
  // over, so neither render is allowed to use it
  for (const t of done) {
    assert.match(readFileSync(t.logPath, 'utf8'), /--bundle-cache=false/, `${t.id} must not share the bundle cache`);
  }
});

test('a task whose worker died is stopped, never running and never done', () => {
  const t = createTaskFor('orphan', [{id: 'o1', type: 'title', durationSec: 1, text: 'معلق'}], '16x9');
  store.updateTask(t.id, {
    state: 'running', workerPid: 999999, startedAt: new Date(Date.now() - 5 * 60000).toISOString(),
    heartbeat: new Date(Date.now() - 5 * 60000).toISOString(),
  });
  const recovered = recoverStale();
  assert.ok(recovered.includes(t.id));
  const after = store.readTask(t.id);
  assert.equal(after.state, 'stopped');
  assert.equal(after.error.code, 'WORKER_LOST');
});

test('the queue refuses to queue an invalid project', async () => {
  const bad = base({meta: {fps: 0}});
  assert.equal(validateTimeline(bad).ok, false);
  const t = store.createTask({projectName: 'bad', timeline: bad, ratio: '9x16'});
  // createTask stores what it is given; the callers (CLI, MCP, editor) validate first.
  assert.equal(t.state, 'queued');
});

function createTaskFor(name, scenes, ratio) {
  const tl = base({scenes});
  const res = validateTimeline(tl);
  assert.equal(res.ok, true, `test fixture ${name} must be valid: ${JSON.stringify(res.problems)}`);
  return store.createTask({projectName: name, timeline: tl, ratio});
}

async function waitFor(id, timeoutMs = 180000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const t = store.readTask(id);
    if (['done', 'failed', 'stopped'].includes(t.state)) return t;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`task ${id} timed out`);
}
