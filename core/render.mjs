// Runs one render for one task, inside that task's own folder.
// Nothing here writes a shared path: props, log and output all live under data/tasks/<id>/.
import {spawn} from 'node:child_process';
import {createWriteStream, existsSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {ROOT, taskDir, updateTask} from './store.mjs';

const PROGRESS = /Rendered\s+(\d+)\/(\d+)/;

// One shared promise for the Chrome Headless Shell download. On a machine that has
// never rendered, two renders starting together both fetch it and one spawns the
// half-written binary (ETXTBSY). Downloading once, before any render launches,
// removes that race; later renders reuse the cached shell.
let browserReady = null;
function ensureBrowserOnce() {
  if (!browserReady) {
    browserReady = import('@remotion/renderer')
      .then(({ensureBrowser}) => ensureBrowser())
      .then(() => true)
      .catch((e) => {
        browserReady = null;
        throw e;
      });
  }
  return browserReady;
}

export function compositionId(ratio) {
  return `Main-${ratio}`;
}

// Render a task that is already marked running. Resolves with the final task record.
export async function renderTask(task, {onProgress} = {}) {
  // Serialised before the spawn below: see ensureBrowserOnce.
  try {
    await ensureBrowserOnce();
  } catch (e) {
    // Not fatal on its own: a machine with a browser already configured renders fine.
    // The render below reports its own failure if there really is no usable browser.
    console.error('[render] browser preflight failed:', e?.message || e);
  }
  const dir = taskDir(task.id);
  const propsPath = join(dir, 'props.json');
  const outPath = task.outputPath;
  const log = createWriteStream(task.logPath, {flags: 'a'});
  // --bundle-cache=false on purpose: Remotion's bundle cache is a shared folder,
  // and two renders started at the same time can read a half-written bundle from
  // it. That is the real cause of the one-off failure in the two-concurrent-renders
  // test, not timing. Bundling per render costs a few seconds and removes the race.
  const args = [
    'remotion', 'render', 'src/index.ts', compositionId(task.ratio), outPath,
    `--props=${propsPath}`, '--codec=h264', '--overwrite', '--bundle-cache=false',
  ];
  const startedAt = Date.now();
  log.write(`\n$ npx ${args.join(' ')}\n`);

  return new Promise((resolve) => {
    const child = spawn('npx', args, {cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe']});
    let lastWrite = 0;
    let lastError = '';
    const handle = (chunk, isErr) => {
      const s = chunk.toString();
      log.write(s);
      if (isErr) lastError = (lastError + s).slice(-2000);
      let m;
      const re = new RegExp(PROGRESS.source, 'g');
      while ((m = re.exec(s))) {
        const done = Number(m[1]);
        const total = Number(m[2]) || task.framesTotal || 0;
        const progress = total ? Math.min(99, Math.round((done / total) * 100)) : 0;
        const now = Date.now();
        if (now - lastWrite > 700) {
          lastWrite = now;
          updateTask(task.id, {progress, framesDone: done, framesTotal: total, heartbeat: new Date().toISOString()});
          onProgress?.({progress, framesDone: done, framesTotal: total});
        }
      }
    };
    child.stdout.on('data', (c) => handle(c, false));
    child.stderr.on('data', (c) => handle(c, true));

    child.on('close', (code, signal) => {
      log.end();
      const renderSeconds = Math.round((Date.now() - startedAt) / 1000);
      const ok = code === 0 && existsSync(outPath) && statSync(outPath).size > 0;
      if (ok) {
        const final = updateTask(task.id, {
          state: 'done', progress: 100, finishedAt: new Date().toISOString(), renderSeconds,
          bytes: statSync(outPath).size, error: null,
        });
        resolve(final);
      } else {
        const tail = lastError.trim().split('\n').slice(-6).join('\n') || `remotion exited with code ${code} signal ${signal}`;
        const final = updateTask(task.id, {
          state: 'failed', finishedAt: new Date().toISOString(), renderSeconds,
          error: {code: 'RENDER_FAILED', message: tail, exitCode: code, signal},
        });
        resolve(final);
      }
    });

    child.on('error', (e) => {
      log.end();
      resolve(updateTask(task.id, {
        state: 'failed', finishedAt: new Date().toISOString(),
        error: {code: 'RENDER_SPAWN_FAILED', message: String(e?.message || e)},
      }));
    });
  });
}
