// The local render worker. It owns the queue: it claims queued tasks, runs them
// in their own folders, and keeps every state change in the task record.
//
// States: queued -> running -> done | failed, and running -> stopped when the
// worker disappears (crash, sleep, machine off). Nothing else may write a state.
import {existsSync, openSync, closeSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {renderTask} from './render.mjs';
import {listTasks, readTask, taskDir, updateTask, writeWorkerInfo, workerInfo} from './store.mjs';

const HEARTBEAT_MS = 5000;
const STALE_MS = 60000;

function claim(id) {
  const lock = join(taskDir(id), 'claim.lock');
  try {
    closeSync(openSync(lock, 'wx'));
    return true;
  } catch {
    return false;
  }
}

function release(id) {
  const lock = join(taskDir(id), 'claim.lock');
  try { unlinkSync(lock); } catch {}
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// A task left "running" by a worker that is gone is "stopped", never "running".
export function recoverStale() {
  const recovered = [];
  for (const t of listTasks({limit: 500})) {
    if (t.state !== 'running') continue;
    const beat = new Date(t.heartbeat || t.startedAt || t.updatedAt).getTime();
    const stale = Date.now() - beat > STALE_MS;
    const dead = t.workerPid ? !pidAlive(t.workerPid) : true;
    if (stale || dead) {
      updateTask(t.id, {
        state: 'stopped',
        finishedAt: new Date().toISOString(),
        error: {code: 'WORKER_LOST', message: 'the render worker stopped before this task finished (crash, sleep or shutdown)'},
      });
      release(t.id);
      recovered.push(t.id);
    }
  }
  return recovered;
}

export function startWorker({concurrency = 2, quiet = false} = {}) {
  const log = (...a) => { if (!quiet) console.error('[worker]', ...a); };
  const current = workerInfo();
  if (current.alive && current.pid !== process.pid) {
    log(`another worker is already running (pid ${current.pid}); not starting a second one`);
    return {started: false, pid: current.pid};
  }
  const recovered = recoverStale();
  if (recovered.length) log(`marked ${recovered.length} stale task(s) as stopped: ${recovered.join(', ')}`);
  writeWorkerInfo({pid: process.pid, startedAt: new Date().toISOString(), state: 'idle', currentTasks: []});
  log(`started (pid ${process.pid}, concurrency ${concurrency})`);

  const running = new Map(); // id -> promise
  let stopping = false;

  const beat = setInterval(() => {
    writeWorkerInfo({
      pid: process.pid,
      state: running.size ? 'rendering' : 'idle',
      currentTasks: [...running.keys()],
      lastRecovered: recovered,
    });
  }, HEARTBEAT_MS);

  const tick = () => {
    if (stopping) return;
    if (running.size >= concurrency) return;
    const queued = listTasks({limit: 200}).filter((t) => t.state === 'queued').sort((a, b) => (a.createdAt > b.createdAt ? 1 : -1));
    for (const t of queued) {
      if (running.size >= concurrency) break;
      if (running.has(t.id)) continue;
      if (!claim(t.id)) continue;
      const started = updateTask(t.id, {
        state: 'running', progress: 0, startedAt: new Date().toISOString(),
        heartbeat: new Date().toISOString(), workerPid: process.pid, error: null,
      });
      if (!started) { release(t.id); continue; }
      log(`task ${t.id} -> running (${t.ratio})`);
      const p = renderTask(started, {
        onProgress: ({progress}) => { if (progress % 25 === 0) log(`task ${t.id} ${progress}%`); },
      }).then((final) => {
        log(`task ${t.id} -> ${final?.state} ${final?.state === 'done' ? `(${final.renderSeconds}s, ${Math.round((final.bytes || 0) / 1024)} KB)` : `(${final?.error?.code})`}`);
        running.delete(t.id);
        release(t.id);
      }).catch((e) => {
        updateTask(t.id, {state: 'failed', error: {code: 'WORKER_EXCEPTION', message: String(e?.message || e)}});
        running.delete(t.id);
        release(t.id);
      });
      running.set(t.id, p);
    }
  };

  const loop = setInterval(tick, 800);
  tick();

  const shutdown = () => {
    stopping = true;
    clearInterval(loop);
    clearInterval(beat);
    writeWorkerInfo({pid: process.pid, state: 'stopped'});
  };
  process.on('SIGINT', () => { shutdown(); process.exit(0); });
  process.on('SIGTERM', () => { shutdown(); process.exit(0); });
  process.on('exit', shutdown);

  return {
    started: true,
    pid: process.pid,
    stop: () => { shutdown(); clearInterval(loop); },
    waitIdle: async () => {
      while (running.size) await Promise.allSettled([...running.values()]);
    },
  };
}

// CLI entry: node scripts/worker.mjs [--concurrency 2]
if (process.argv[1] && process.argv[1].endsWith('worker.mjs')) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--concurrency');
  const concurrency = i >= 0 ? Number(argv[i + 1]) || 2 : 2;
  const w = startWorker({concurrency});
  if (w.started) process.stdin.resume();
}
