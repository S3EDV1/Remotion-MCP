// Runs one render for one task, inside that task's own folder.
// Nothing here writes a shared path: props, log and output all live under data/tasks/<id>/.
import {spawn} from 'node:child_process';
import {createWriteStream, existsSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {ROOT, atomicWriteJson, readJson, taskDir, updateTask} from './store.mjs';
import {prepareAudio, timelineFrames} from './audio.mjs';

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

// The render command for one task. A task that carries a voice gets its own public folder: generated
// audio is served from there, never from a shared path that two renders could write at the same time.
export function buildRenderArgs({propsPath, outPath, ratio, publicDir}) {
  const args = [
    'remotion', 'render', 'src/index.ts', compositionId(ratio), outPath,
    `--props=${propsPath}`, '--codec=h264', '--overwrite', '--bundle-cache=false',
  ];
  if (publicDir) args.push(`--public-dir=${publicDir}`);
  return args;
}

// Everything that has to happen before Remotion starts: voices synthesised, scene lengths taken from
// the WAV files, props written. The timeline as submitted (project.json) is the source and is never
// rewritten; props.json is the derived copy the renderer reads.
export async function prepareRenderInputs({task, dir = taskDir(task.id), prepare = prepareAudio}) {
  const submitted = readJson(join(dir, 'project.json'))?.timeline ?? readJson(join(dir, 'props.json'))?.timeline ?? null;
  if (!submitted) {
    return {ok: false, error: {code: 'TIMELINE_MISSING', message: 'this task folder has no project.json or props.json to render'}};
  }
  let prep;
  try {
    prep = await prepare({dir, timeline: submitted});
  } catch (e) {
    return {ok: false, error: {code: e?.code || 'AUDIO_FAILED', message: String(e?.message || e), sceneId: e?.sceneId ?? null, cause: e?.cause ?? null}};
  }
  const propsPath = join(dir, 'props.json');
  atomicWriteJson(propsPath, {timeline: prep.timeline});
  const fps = Number(prep.timeline?.meta?.fps) || 30;
  return {
    ok: true,
    propsPath,
    timeline: prep.timeline,
    publicDir: prep.publicDir || null,
    audio: prep.audio || null,
    framesTotal: timelineFrames(prep.timeline, fps),
  };
}

// Render a task that is already marked running. Resolves with the final task record.
export async function renderTask(task, {onProgress, prepare = prepareAudio} = {}) {
  // Serialised before the spawn below: see ensureBrowserOnce.
  try {
    await ensureBrowserOnce();
  } catch (e) {
    // Not fatal on its own: a machine with a browser already configured renders fine.
    // The render below reports its own failure if there really is no usable browser.
    console.error('[render] browser preflight failed:', e?.message || e);
  }
  const dir = taskDir(task.id);
  const outPath = task.outputPath;
  const log = createWriteStream(task.logPath, {flags: 'a'});
  const startedAt = Date.now();

  // Voices first. A scene that asks for speech either gets a real WAV whose length sets the scene, or
  // the task fails with the reason; a missing engine never leaves a silent scene behind.
  const prep = await prepareRenderInputs({task, dir, prepare});
  if (!prep.ok) {
    log.write(`\n[audio] ${prep.error.code}: ${prep.error.message}\n`);
    log.end();
    return updateTask(task.id, {
      state: 'failed', finishedAt: new Date().toISOString(),
      error: prep.error, renderSeconds: Math.round((Date.now() - startedAt) / 1000),
    });
  }
  if (prep.audio) {
    log.write(`\n[audio] ${prep.audio.scenes.length} voice scene(s); ${prep.audio.licencesPath}\n`);
    updateTask(task.id, {
      framesTotal: prep.framesTotal,
      audio: {
        scenes: prep.audio.scenes.map((s) => ({sceneId: s.sceneId, audioSec: s.audioSec, finalSec: s.finalSec, adjusted: s.adjusted, licence: s.licence})),
        adjusted: prep.audio.adjusted,
        licencesPath: prep.audio.licencesPath,
      },
    });
  }

  // --bundle-cache=false on purpose: Remotion's bundle cache is a shared folder,
  // and two renders started at the same time can read a half-written bundle from
  // it. That is the real cause of the one-off failure in the two-concurrent-renders
  // test, not timing. Bundling per render costs a few seconds and removes the race.
  const args = buildRenderArgs({propsPath: prep.propsPath, outPath, ratio: task.ratio, publicDir: prep.publicDir});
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
        const total = Number(m[2]) || prep.framesTotal || task.framesTotal || 0;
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
