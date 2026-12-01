#!/usr/bin/env node
// Command line for the task queue. Same core as the editor and the MCP server.
//
//   node scripts/task.mjs submit --project timelines/instinct-ar.json --ratio 9x16 [--json]
//   node scripts/task.mjs status <task-id> [--json]
//   node scripts/task.mjs list [--json]
//   node scripts/task.mjs wait <task-id> [--timeout 600]
//   node scripts/task.mjs validate --project <file>
import {readFileSync, existsSync} from 'node:fs';
import {createTask, listTasks, readTask, workerInfo, readProject} from '../core/store.mjs';
import {validateTimeline, formatProblems, RATIOS} from '../core/validate.mjs';
import {renderTask} from '../core/render.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0];
const flags = {};
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) flags[a.slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  else (flags._ ||= []).push(a);
}
const json = Boolean(flags.json);
const out = (o) => console.log(json ? JSON.stringify(o) : (o.text ?? JSON.stringify(o, null, 2)));
const die = (o) => { out(o); process.exit(1); };

function loadTimeline() {
  if (flags.project) {
    const p = flags.project;
    if (!existsSync(p)) return {error: {code: 'PROJECT_NOT_FOUND', message: `no file at ${p}`}};
    if (p.includes('/projects/') || p.endsWith('.json') === false) { /* fall through */ }
    try { return {timeline: JSON.parse(readFileSync(p, 'utf8'))}; }
    catch (e) { return {error: {code: 'PROJECT_NOT_JSON', message: `${p} is not valid JSON: ${e.message}`}}; }
  }
  if (flags.id) {
    const rec = readProject(flags.id);
    if (!rec) return {error: {code: 'PROJECT_NOT_FOUND', message: `no saved project ${flags.id}`}};
    return {timeline: rec.timeline, projectId: rec.id, projectName: rec.name};
  }
  return {error: {code: 'NO_PROJECT', message: 'pass --project <file.json> or --id <saved-project-id>'}};
}

if (cmd === 'validate') {
  const {timeline, error} = loadTimeline();
  if (error) die({ok: false, error});
  const res = validateTimeline(timeline);
  out({ok: res.ok, problems: res.problems, text: res.ok ? `valid (${res.problems.length} warning(s))` : `invalid: ${formatProblems(res.problems)}`});
  process.exit(res.ok ? 0 : 1);
}

if (cmd === 'submit') {
  const ratio = String(flags.ratio || '9x16');
  if (!RATIOS.includes(ratio)) die({ok: false, error: {code: 'RATIO_INVALID', message: `ratio must be one of ${RATIOS.join(', ')}`}});
  const {timeline, error, projectId, projectName} = loadTimeline();
  if (error) die({ok: false, error});
  const res = validateTimeline(timeline);
  if (!res.ok) die({ok: false, error: {code: 'TIMELINE_INVALID', message: formatProblems(res.problems.filter((p) => p.severity === 'error')), problems: res.problems}});
  const task = createTask({projectId, projectName, timeline, ratio});
  if (flags['run-now']) {
    const final = await renderTask(task);
    out({...final, text: `task ${final.id} ${final.state}`});
    process.exit(final.state === 'done' ? 0 : 1);
  }
  out({taskId: task.id, state: task.state, ratio, dir: task.id, text: `queued ${task.id} (${ratio})`});
  process.exit(0);
}

if (cmd === 'status') {
  const id = flags._[0];
  const t = readTask(id);
  if (!t) die({ok: false, error: {code: 'TASK_NOT_FOUND', message: `no task ${id}`}});
  out({...t, text: `${t.id} ${t.state} ${t.progress}%${t.error ? ' - ' + t.error.code : ''}`});
  process.exit(0);
}

if (cmd === 'list') {
  const tasks = listTasks({limit: Number(flags.limit) || 20});
  out({tasks, worker: workerInfo(), text: tasks.map((t) => `${t.id} ${t.state} ${t.progress}% ${t.ratio}`).join('\n') || 'no tasks'});
  process.exit(0);
}

if (cmd === 'wait') {
  const id = flags._[0];
  const timeoutMs = (Number(flags.timeout) || 600) * 1000;
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const t = readTask(id);
    if (!t) die({ok: false, error: {code: 'TASK_NOT_FOUND', message: `no task ${id}`}});
    if (['done', 'failed', 'stopped'].includes(t.state)) { out({...t, text: `${t.id} ${t.state}`}); process.exit(t.state === 'done' ? 0 : 1); }
    await new Promise((r) => setTimeout(r, 500));
  }
  die({ok: false, error: {code: 'WAIT_TIMEOUT', message: `task ${id} did not finish in ${timeoutMs / 1000}s`}});
}

console.error(`usage: node scripts/task.mjs submit|status|list|wait|validate [options]\n  submit --project <file.json> --ratio ${RATIOS.join('|')} [--run-now]`);
process.exit(2);
