// Storage for projects and render tasks. One folder per task, so two renders
// never share a file. Every write is atomic (write to a temp file, then rename).
import {mkdirSync, writeFileSync, renameSync, readFileSync, existsSync, readdirSync, rmSync} from 'node:fs';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA = process.env.RMCP_DATA_DIR ? resolve(process.env.RMCP_DATA_DIR) : join(ROOT, 'data');
export const TASKS_DIR = join(DATA, 'tasks');
export const PROJECTS_DIR = join(DATA, 'projects');
export const WORKER_FILE = join(DATA, 'worker.json');

for (const d of [DATA, TASKS_DIR, PROJECTS_DIR]) mkdirSync(d, {recursive: true});

export function atomicWriteJson(file, value) {
  mkdirSync(dirname(file), {recursive: true});
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, file);
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function newId(prefix) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `${prefix}-${stamp}-${randomBytes(2).toString('hex')}`;
}

export const taskDir = (id) => join(TASKS_DIR, id);
export const taskFile = (id) => join(taskDir(id), 'task.json');

export function createTask({projectId, projectName, timeline, ratio}) {
  const id = newId('t');
  const dir = taskDir(id);
  mkdirSync(join(dir, 'out'), {recursive: true});
  atomicWriteJson(join(dir, 'project.json'), {projectId, projectName, timeline});
  atomicWriteJson(join(dir, 'props.json'), {timeline});
  const task = {
    id,
    state: 'queued',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    projectId: projectId ?? null,
    projectName: projectName ?? timeline?.meta?.title ?? 'video',
    ratio,
    progress: 0,
    framesDone: 0,
    framesTotal: 0,
    outputPath: join(dir, 'out', `video-${ratio}.mp4`),
    logPath: join(dir, 'render.log'),
    error: null,
    worker: null,
    startedAt: null,
    finishedAt: null,
    renderSeconds: null,
    bytes: null,
  };
  atomicWriteJson(taskFile(id), task);
  return task;
}

export function readTask(id) {
  return readJson(taskFile(id));
}

export function updateTask(id, patch) {
  const cur = readTask(id);
  if (!cur) return null;
  const next = {...cur, ...patch, updatedAt: new Date().toISOString()};
  atomicWriteJson(taskFile(id), next);
  return next;
}

export function listTasks({limit = 50} = {}) {
  if (!existsSync(TASKS_DIR)) return [];
  return readdirSync(TASKS_DIR)
    .filter((d) => existsSync(taskFile(d)))
    .map((d) => readJson(taskFile(d)))
    .filter(Boolean)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, limit);
}

export function deleteTask(id) {
  rmSync(taskDir(id), {recursive: true, force: true});
}

// ---- projects
const projectFile = (id) => join(PROJECTS_DIR, `${id}.json`);

// A project name is a label, not a document: one limit, enforced where it is written.
export const MAX_NAME = 120;
export class NameTooLong extends Error {
  constructor() { super(`a project name is at most ${MAX_NAME} characters`); this.code = 'NAME_TOO_LONG'; }
}

export function saveProject({id, name, timeline}) {
  const pid = id || newId('p');
  const finalName = name || timeline?.meta?.title || 'مشروع';
  if (String(finalName).length > MAX_NAME) throw new NameTooLong();
  const record = {id: pid, name: finalName, updatedAt: new Date().toISOString(), timeline};
  atomicWriteJson(projectFile(pid), record);
  return record;
}

export function readProject(id) {
  return readJson(projectFile(id));
}

export function listProjects() {
  if (!existsSync(PROJECTS_DIR)) return [];
  return readdirSync(PROJECTS_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJson(join(PROJECTS_DIR, f)))
    .filter(Boolean)
    .map((p) => ({id: p.id, name: p.name, updatedAt: p.updatedAt, scenes: p.timeline?.scenes?.length ?? 0}))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
}

// ---- worker presence
export function workerInfo() {
  const info = readJson(WORKER_FILE);
  if (!info) return {alive: false, ...{}};
  const ageMs = Date.now() - new Date(info.heartbeat).getTime();
  let pidAlive = false;
  try {
    process.kill(info.pid, 0);
    pidAlive = true;
  } catch {
    pidAlive = false;
  }
  return {...info, ageMs, alive: pidAlive && ageMs < 30000};
}

export function writeWorkerInfo(patch) {
  const cur = readJson(WORKER_FILE, {});
  atomicWriteJson(WORKER_FILE, {...cur, ...patch, heartbeat: new Date().toISOString()});
}

export function deleteProject(id) {
  const file = projectFile(id);
  if (!existsSync(file)) return false;
  rmSync(file, {force: true});
  return true;
}

export function duplicateProject(id, name) {
  const src = readProject(id);
  if (!src) return null;
  return saveProject({name: name || `${String(src.name).slice(0, MAX_NAME - 7)} (copy)`, timeline: structuredClone(src.timeline)});
}
