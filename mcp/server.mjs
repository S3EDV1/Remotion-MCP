// MCP server (stdio). Free/local first.
// Tools: list_templates, validate_timeline, render_video, render_status, render_list, render_wait.
//
// render_video never waits for the render: it queues a task and returns its id at once.
// The local worker (scripts/worker.mjs) does the render; if no worker is alive, the
// server starts one in the background.
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {RATIOS, validateTimeline, formatProblems} from '../core/validate.mjs';
import {ROOT, createTask, listTasks, readTask, workerInfo} from '../core/store.mjs';

const server = new McpServer({name: 'remotion-mcp', version: '0.2.0'});
const text = (o) => ({content: [{type: 'text', text: JSON.stringify(o, null, 2)}]});

function ensureWorker() {
  const info = workerInfo();
  if (info.alive) return {started: false, pid: info.pid};
  const child = spawn(process.execPath, [join(ROOT, 'scripts', 'worker.mjs'), '--concurrency', '2'], {
    cwd: ROOT, detached: true, stdio: 'ignore',
  });
  child.unref();
  return {started: true, pid: child.pid};
}

server.tool('list_templates', 'List aspect-ratio templates', {}, async () =>
  text({ratios: RATIOS, ids: RATIOS.map((r) => `Main-${r}`)}));

server.tool('validate_timeline', 'Validate a timeline JSON object and get field-by-field problems',
  {timeline: z.any()}, async ({timeline}) => {
    const res = validateTimeline(timeline);
    return text({ok: res.ok, problems: res.problems});
  });

server.tool('render_video', 'Queue a render and return its task id immediately (does not wait)',
  {
    timeline: z.any(),
    ratio: z.enum(['9x16', '16x9', '1x1', '4x5']).default('9x16'),
    name: z.string().regex(/^[\w-]+$/).default('video'),
  },
  async ({timeline, ratio, name}) => {
    const res = validateTimeline(timeline);
    if (!res.ok) {
      return text({ok: false, error: {code: 'TIMELINE_INVALID', message: formatProblems(res.problems.filter((p) => p.severity === 'error'))}, problems: res.problems});
    }
    const task = createTask({projectName: name, timeline, ratio});
    const worker = ensureWorker();
    return text({ok: true, taskId: task.id, state: task.state, ratio, worker, next: `call render_status with taskId ${task.id}`});
  });

server.tool('render_status', 'Read one render task: state, progress, output path, or the error',
  {taskId: z.string()}, async ({taskId}) => {
    const t = readTask(taskId);
    if (!t) return text({ok: false, error: {code: 'TASK_NOT_FOUND', message: `no task ${taskId}`}});
    return text({
      ok: true, taskId: t.id, state: t.state, progress: t.progress, ratio: t.ratio,
      outputPath: t.state === 'done' ? t.outputPath : null, bytes: t.bytes,
      renderSeconds: t.renderSeconds, error: t.error,
    });
  });

server.tool('render_list', 'List recent render tasks', {limit: z.number().int().min(1).max(100).default(20)},
  async ({limit}) => text({ok: true, worker: workerInfo(), tasks: listTasks({limit})}));

server.tool('render_wait', 'Wait up to timeoutSec for a task to finish, then report its state',
  {taskId: z.string(), timeoutSec: z.number().int().min(1).max(600).default(120)},
  async ({taskId, timeoutSec}) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutSec * 1000) {
      const t = readTask(taskId);
      if (!t) return text({ok: false, error: {code: 'TASK_NOT_FOUND', message: `no task ${taskId}`}});
      if (['done', 'failed', 'stopped'].includes(t.state)) {
        return text({ok: t.state === 'done', taskId: t.id, state: t.state, outputPath: t.state === 'done' ? t.outputPath : null, error: t.error});
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    const t = readTask(taskId);
    return text({ok: false, stillRunning: true, taskId, state: t?.state, progress: t?.progress});
  });

server.tool('read_output', 'Check that a finished task has a real file on disk', {taskId: z.string()}, async ({taskId}) => {
  const t = readTask(taskId);
  if (!t) return text({ok: false, error: {code: 'TASK_NOT_FOUND', message: `no task ${taskId}`}});
  return text({ok: t.state === 'done' && existsSync(t.outputPath), state: t.state, outputPath: t.outputPath});
});

await server.connect(new StdioServerTransport());
