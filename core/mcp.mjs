// The MCP layer: JSON-RPC 2.0 over HTTP POST, no sessions, every call authenticated
// on its own (Bearer token, or the opt-in open path). It is a thin skin over the
// same core the editor uses, so an agent and the editor write the same project file.
//
// Tool names use underscores on purpose: MCP clients (ChatGPT among them) accept
// [a-zA-Z0-9_-] and reject dots, so the plan's nodes.create is exposed as
// nodes_create. The mapping is one to one.
//
// Read tools carry readOnlyHint, so a client does not ask for confirmation on every
// read. Delete tools never do: they stay write tools, so the client asks first.
import {removeProject} from './project-ops.mjs';
import {existsSync, statSync, readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {validateTimeline, formatProblems, RATIOS} from './validate.mjs';
import {
  ROOT, listProjects, readProject, saveProject as saveProjectRaw, duplicateProject as duplicateProjectRaw,
  createTask, readTask, listTasks, updateTask, workerInfo,
} from './store.mjs';
import {NODE_TYPES, NODE_STATUSES, nodeStatusSummary, nodeById, SCENE_NODE} from './nodes.mjs';
import {beginUpload, confirmUpload, listAssets, MAX_ASSET_BYTES, ALLOWED_MIME} from './assets.mjs';
import {appendAudit, consume, usage, OPEN_CAPS} from './mcp-auth.mjs';
import {DATA} from './store.mjs';

export const PROTOCOL_VERSION = '2025-06-18';
export const SERVER_INFO = {name: 'montaj', title: 'Montaj', version: '0.4.0'};

// The first 512 characters have to stand alone: a client may show only them.
export const INSTRUCTIONS = [
  'Montaj builds Arabic-first videos from a project file. Work in this order:',
  '1) projects_list or projects_create to pick a project.',
  '2) nodes_list to see the scenes. Each scene is one node; wires follow scene order.',
  '3) nodes_create / node_params_set to write the scenes, nodes_move to reorder.',
  '4) validate_timeline, then pipeline_run. It returns a run id at once; poll run_status.',
  '',
  'Rules that matter: scene types are title, text, bullets and outro. Durations are seconds.',
  'Text limits: title 120, text 220, outro 120 characters; bullets up to 5 items of 60.',
  'A project is capped at 40 scenes and 180 seconds. The export node is fixed and cannot be',
  'deleted. Wires are derived from scene order, so wires_connect always refuses; use nodes_move.',
  'Read tools are free. In open mode, write and render calls have a daily cap and the call',
  'fails with OPEN_CAP_REACHED when it is reached. Deleting a project or a node is destructive',
  'and cannot be undone.',
].join('\n');

// ---- schema helpers
const S = (properties, required = []) => ({type: 'object', properties, required, additionalProperties: false});
const str = (description, extra = {}) => ({type: 'string', description, ...extra});
const num = (description, extra = {}) => ({type: 'number', description, ...extra});
const int = (description, extra = {}) => ({type: 'integer', description, ...extra});
const bool = (description) => ({type: 'boolean', description});
const arr = (description, items) => ({type: 'array', description, items});

const OUT_OK = S({ok: {type: 'boolean'}}, ['ok']);

class ToolError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}
const fail = (code, message, extra) => { throw new ToolError(code, message, extra); };
const nameGuard = (fn) => (...a) => { try { return fn(...a); } catch (e) { if (e?.code === 'NAME_TOO_LONG') fail('NAME_TOO_LONG', e.message); throw e; } };
const saveProject = nameGuard(saveProjectRaw);
const duplicateProject = nameGuard(duplicateProjectRaw);

// ---- project helpers
function project(projectId) {
  const p = readProject(String(projectId || ''));
  if (!p) fail('PROJECT_NOT_FOUND', `no project with id ${projectId}. Use projects_list to see the ids.`);
  return p;
}

function saveValidated(p, timeline) {
  const res = validateTimeline(timeline);
  if (!res.ok) {
    fail('TIMELINE_INVALID', formatProblems(res.problems.filter((x) => x.severity === 'error')), {problems: res.problems});
  }
  const record = saveProject({id: p.id, name: p.name, timeline});
  return {ok: true, project: {id: record.id, name: record.name, updatedAt: record.updatedAt}, warnings: res.problems.filter((x) => x.severity === 'warning')};
}

const sceneId = (scenes) => {
  let i = scenes.length + 1;
  while (scenes.some((s) => s.id === `s${i}`)) i += 1;
  return `s${i}`;
};

function sceneFromArgs(args) {
  const type = String(args.type || 'text');
  if (!Object.keys(SCENE_NODE).includes(type)) {
    fail('SCENE_TYPE_INVALID', `scene type must be one of ${Object.keys(SCENE_NODE).join(', ')}`);
  }
  const scene = {id: args.id || null, type, durationSec: args.durationSec ?? 3};
  if (type === 'bullets') {
    scene.items = Array.isArray(args.items) ? args.items : [];
    if (args.text) scene.text = args.text;
  } else {
    scene.text = args.text ?? '';
  }
  if (args.kicker) scene.kicker = args.kicker;
  return scene;
}

const nodeView = (s, i) => ({
  id: s.id, index: i, type: s.type, nodeType: SCENE_NODE[s.type] || 'text-on-scene',
  durationSec: s.durationSec, text: s.text ?? null, items: s.items ?? null,
  chars: s.type === 'bullets' ? (s.items || []).join(' ').length : (s.text || '').length,
});

function exportNode(timeline, p) {
  const tasks = listTasks({limit: 200}).filter((t) => t.projectId === p.id && t.ratio);
  const ratio = tasks[0]?.ratio || '9x16';
  return {id: 'export', index: timeline.scenes.length, type: 'export', derived: true, ratio, fps: timeline.meta?.fps ?? 30};
}

function ensureWorker() {
  // Tests queue runs without starting a renderer; nothing else sets this.
  if (process.env.RMCP_NO_WORKER === '1') return {started: false, disabled: 'RMCP_NO_WORKER'};
  const info = workerInfo();
  if (info.alive) return {started: false, pid: info.pid};
  try {
    const child = spawn(process.execPath, [join(ROOT, 'scripts', 'worker.mjs'), '--concurrency', '2'], {cwd: ROOT, detached: true, stdio: 'ignore'});
    child.unref();
    return {started: true, pid: child.pid};
  } catch (e) {
    return {started: false, error: String(e?.message || e)};
  }
}

// Signed, short-lived file links. The secret lives in the data folder and is never
// handed to a client; the link itself expires.
const DL_SECRET_FILE = join(DATA, 'mcp', 'download-secret');
let dlSecret = null;
function downloadSecret() {
  if (dlSecret) return dlSecret;
  try { dlSecret = readFileSync(DL_SECRET_FILE, 'utf8').trim(); } catch { dlSecret = ''; }
  if (!dlSecret) {
    dlSecret = randomBytes(32).toString('hex');
    mkdirSync(join(DATA, 'mcp'), {recursive: true});
    writeFileSync(DL_SECRET_FILE, dlSecret, {mode: 0o600});
  }
  return dlSecret;
}

export function signDownload(taskId, ttlMs = 10 * 60 * 1000) {
  const exp = Date.now() + ttlMs;
  const sig = createHmac('sha256', downloadSecret()).update(`${taskId}.${exp}`).digest('hex').slice(0, 32);
  return {url: `/api/mcp/file/${taskId}?exp=${exp}&sig=${sig}`, expiresAt: new Date(exp).toISOString()};
}

export function verifyDownload(taskId, exp, sig) {
  if (!exp || !sig) return false;
  if (Number(exp) < Date.now()) return false;
  const want = createHmac('sha256', downloadSecret()).update(`${taskId}.${exp}`).digest('hex').slice(0, 32);
  const a = Buffer.from(String(sig));
  const b = Buffer.from(want);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const runView = (t) => ({
  runId: t.id, state: t.state, progress: t.progress, ratio: t.ratio, projectId: t.projectId,
  projectName: t.projectName, createdAt: t.createdAt, renderSeconds: t.renderSeconds,
  bytes: t.bytes, error: t.error,
  next_poll_ms: t.state === 'queued' ? 3000 : t.state === 'running' ? 2000 : null,
});

// ---- tools
const T = [];
const tool = (def) => { T.push(def); return def; };

tool({
  name: 'projects_list', title: 'List projects', kind: 'read',
  description: 'Use when you need to see which projects exist before choosing one to edit or render.',
  inputSchema: S({}),
  handler: async () => ({ok: true, projects: listProjects()}),
});

tool({
  name: 'projects_get', title: 'Read one project', kind: 'read',
  description: 'Use when you need the full project file: meta, theme and every scene, plus the fixed export node.',
  inputSchema: S({projectId: str('project id from projects_list')}, ['projectId']),
  handler: async ({projectId}) => {
    const p = project(projectId);
    return {ok: true, project: p, nodes: p.timeline.scenes.map(nodeView), export: exportNode(p.timeline, p)};
  },
});

tool({
  name: 'projects_create', title: 'Create a project', kind: 'write',
  description: 'Use when you are starting a new video and need a project to write scenes into.',
  inputSchema: S({
    name: str('project name, shown in the editor'),
    lang: str('language code', {default: 'ar'}),
    dir: str('rtl or ltr', {enum: ['rtl', 'ltr'], default: 'rtl'}),
    fps: int('frames per second, 1 to 60', {minimum: 1, maximum: 60, default: 30}),
    scenes: arr('optional starting scenes', S({
      type: str('title, text, bullets or outro'), text: str('scene text'),
      items: arr('bullet items', {type: 'string'}), durationSec: num('seconds', {minimum: 0.5, maximum: 60}),
    }, ['type'])),
  }, ['name']),
  handler: async (args) => {
    const timeline = {
      meta: {title: args.name, lang: args.lang || 'ar', dir: args.dir || 'rtl', fps: args.fps ?? 30},
      theme: {bg1: '#121311', bg2: '#191b1a', accent: '#e05a4b', text: '#d8cbb4', muted: '#6e7370'},
      scenes: [],
    };
    for (const raw of args.scenes || []) {
      const s = sceneFromArgs(raw);
      s.id = s.id || sceneId(timeline.scenes);
      timeline.scenes.push(s);
    }
    // An empty project is a legitimate starting point: it is saved as a draft, and
    // validation refuses it at validate_timeline and pipeline_run, not here.
    if (timeline.scenes.length > 0) {
      const res = validateTimeline(timeline);
      if (!res.ok) fail('TIMELINE_INVALID', formatProblems(res.problems.filter((x) => x.severity === 'error')), {problems: res.problems});
    }
    const record = saveProject({name: args.name, timeline});
    return {
      ok: true, project: {id: record.id, name: record.name}, nodes: record.timeline.scenes.map(nodeView),
      note: timeline.scenes.length ? null : 'empty project: add scenes with nodes_create before rendering',
    };
  },
});

tool({
  name: 'projects_duplicate', title: 'Duplicate a project', kind: 'write',
  description: 'Use when you want a safe copy to experiment on without touching the original.',
  inputSchema: S({projectId: str('project to copy'), name: str('name for the copy')}, ['projectId']),
  handler: async ({projectId, name}) => {
    const copy = duplicateProject(projectId, name);
    if (!copy) fail('PROJECT_NOT_FOUND', `no project with id ${projectId}`);
    return {ok: true, project: {id: copy.id, name: copy.name}};
  },
});

tool({
  name: 'projects_delete', title: 'Delete a project', kind: 'write', destructive: true,
  description: 'Use only when the user asks to delete a project. This removes the project file and cannot be undone.',
  inputSchema: S({projectId: str('project to delete')}, ['projectId']),
  handler: async ({projectId}) => {
    const p = readProject(projectId);
    if (!p) fail('PROJECT_NOT_FOUND', `no project with id ${projectId}`);
    try { var r = removeProject(projectId); } catch (e) { if (e?.code === 'PROJECT_HAS_ACTIVE_RENDER') fail(e.code, e.message); throw e; }
    return {ok: true, deleted: projectId, viewerLinkRevoked: r.revokedViewer};
  },
});

tool({
  name: 'projects_export', title: 'Export a project file', kind: 'read',
  description: 'Use when you need the project as one JSON document to copy, back up or hand to another tool.',
  inputSchema: S({projectId: str('project id')}, ['projectId']),
  handler: async ({projectId}) => {
    const p = project(projectId);
    return {ok: true, format: 'montaj-project-v1', project: p};
  },
});

tool({
  name: 'projects_import', title: 'Import a project file', kind: 'write',
  description: 'Use when you have a project JSON document and want it saved as a project here.',
  inputSchema: S({project: {type: 'object', description: 'a project object with meta, theme and scenes'}, name: str('optional new name')}, ['project']),
  handler: async ({project: incoming, name}) => {
    const timeline = incoming.timeline || incoming;
    const res = validateTimeline(timeline);
    if (!res.ok) fail('TIMELINE_INVALID', formatProblems(res.problems.filter((x) => x.severity === 'error')), {problems: res.problems});
    const record = saveProject({name: name || timeline?.meta?.title, timeline});
    return {ok: true, project: {id: record.id, name: record.name}};
  },
});

tool({
  name: 'nodes_list', title: 'List scene nodes', kind: 'read',
  description: 'Use when you need to see the scenes of a project in order, with their ids and durations.',
  inputSchema: S({projectId: str('project id')}, ['projectId']),
  handler: async ({projectId}) => {
    const p = project(projectId);
    return {ok: true, projectId: p.id, nodes: p.timeline.scenes.map(nodeView), export: exportNode(p.timeline, p), wiresDerivedFromOrder: true};
  },
});

tool({
  name: 'nodes_types', title: 'List node types and their status', kind: 'read',
  description: 'Use before building, so you only use node types this build actually executes. Status says tested, implemented, registered or planned.',
  inputSchema: S({}),
  handler: async () => ({
    ok: true,
    statuses: NODE_STATUSES,
    summary: nodeStatusSummary(),
    sceneTypes: Object.keys(SCENE_NODE),
    nodeTypes: NODE_TYPES.map((n) => ({id: n.id, ar: n.ar, status: n.status, params: n.params, note: n.note || null})),
  }),
});

tool({
  name: 'nodes_create', title: 'Add a scene node', kind: 'write',
  description: 'Use when the project needs another scene. Position defaults to the end of the chain.',
  inputSchema: S({
    projectId: str('project id'),
    type: str('title, text, bullets or outro', {enum: Object.keys(SCENE_NODE)}),
    text: str('scene text'),
    items: arr('bullet items, only for bullets', {type: 'string'}),
    durationSec: num('seconds, 0.5 to 60', {minimum: 0.5, maximum: 60}),
    kicker: str('small line above the text'),
    at: int('insert position, 0 based; omit to append', {minimum: 0}),
  }, ['projectId', 'type']),
  handler: async (args) => {
    const p = project(args.projectId);
    const timeline = structuredClone(p.timeline);
    const scene = sceneFromArgs(args);
    scene.id = scene.id || sceneId(timeline.scenes);
    const at = args.at == null ? timeline.scenes.length : Math.max(0, Math.min(timeline.scenes.length, Number(args.at)));
    timeline.scenes.splice(at, 0, scene);
    const out = saveValidated(p, timeline);
    return {...out, node: nodeView(scene, at)};
  },
});

tool({
  name: 'nodes_update', title: 'Change a scene node', kind: 'write',
  description: 'Use when a scene needs different text, items, duration or type.',
  inputSchema: S({
    projectId: str('project id'), nodeId: str('scene id'),
    type: str('new scene type', {enum: Object.keys(SCENE_NODE)}),
    text: str('new text'), items: arr('new bullet items', {type: 'string'}),
    durationSec: num('new duration in seconds', {minimum: 0.5, maximum: 60}),
    kicker: str('new kicker'),
  }, ['projectId', 'nodeId']),
  handler: async (args) => {
    const p = project(args.projectId);
    const timeline = structuredClone(p.timeline);
    const i = timeline.scenes.findIndex((s) => s.id === args.nodeId);
    if (i < 0) fail('NODE_NOT_FOUND', `no scene ${args.nodeId} in project ${p.id}`);
    const cur = timeline.scenes[i];
    const next = {...cur};
    if (args.type && args.type !== cur.type) {
      next.type = args.type;
      if (next.type === 'bullets') { next.items = args.items || cur.items || []; delete next.text; }
      else { next.text = args.text ?? cur.text ?? ''; delete next.items; }
    }
    if (args.text != null && next.type === 'bullets') {
      fail('TEXT_NOT_APPLICABLE', 'a bullets scene carries items, not text; send items instead');
    }
    if (args.text != null) next.text = args.text;
    if (args.items != null && next.type === 'bullets') next.items = args.items;
    if (args.durationSec != null) next.durationSec = args.durationSec;
    if (args.kicker != null) next.kicker = args.kicker;
    timeline.scenes[i] = next;
    const out = saveValidated(p, timeline);
    return {...out, node: nodeView(next, i)};
  },
});

tool({
  name: 'nodes_delete', title: 'Delete a scene node', kind: 'write', destructive: true,
  description: 'Use only when the user asks to remove a scene. Deleting a scene cannot be undone.',
  inputSchema: S({projectId: str('project id'), nodeId: str('scene id')}, ['projectId', 'nodeId']),
  handler: async ({projectId, nodeId}) => {
    const p = project(projectId);
    if (nodeId === 'export') fail('EXPORT_NODE_FIXED', 'the export node is fixed; it is the project settings, not a scene');
    const timeline = structuredClone(p.timeline);
    const i = timeline.scenes.findIndex((s) => s.id === nodeId);
    if (i < 0) fail('NODE_NOT_FOUND', `no scene ${nodeId} in project ${p.id}`);
    timeline.scenes.splice(i, 1);
    const out = saveValidated(p, timeline);
    return {...out, deleted: nodeId};
  },
});

tool({
  name: 'nodes_move', title: 'Move a scene node', kind: 'write',
  description: 'Use when scenes are out of order. Moving a scene is what changes the chain, because wires follow order.',
  inputSchema: S({projectId: str('project id'), nodeId: str('scene id'), to: int('new position, 0 based', {minimum: 0})}, ['projectId', 'nodeId', 'to']),
  handler: async ({projectId, nodeId, to}) => {
    const p = project(projectId);
    const timeline = structuredClone(p.timeline);
    const i = timeline.scenes.findIndex((s) => s.id === nodeId);
    if (i < 0) fail('NODE_NOT_FOUND', `no scene ${nodeId} in project ${p.id}`);
    const [scene] = timeline.scenes.splice(i, 1);
    const at = Math.max(0, Math.min(timeline.scenes.length, Number(to)));
    timeline.scenes.splice(at, 0, scene);
    const out = saveValidated(p, timeline);
    return {...out, nodeId, from: i, to: at, order: timeline.scenes.map((s) => s.id)};
  },
});

tool({
  name: 'wires_list', title: 'List wires', kind: 'read',
  description: 'Use when you need the chain. Wires are derived from scene order, never stored.',
  inputSchema: S({projectId: str('project id')}, ['projectId']),
  handler: async ({projectId}) => {
    const p = project(projectId);
    const ids = [...p.timeline.scenes.map((s) => s.id), 'export'];
    return {
      ok: true, derived: true,
      wires: ids.slice(0, -1).map((id, i) => ({from: id, to: ids[i + 1]})),
      note: 'the chain follows scene order; change it with nodes_move',
    };
  },
});

const derivedWire = () => fail('WIRES_DERIVED', 'wires are derived from scene order in this build, so they cannot be connected or disconnected. Use nodes_move to change the chain.');

tool({
  name: 'wires_connect', title: 'Connect two nodes', kind: 'write',
  description: 'Not available: the chain follows scene order. Kept so a client gets a clear answer instead of a missing tool.',
  inputSchema: S({projectId: str('project id'), from: str('source node'), to: str('target node')}, ['projectId', 'from', 'to']),
  handler: async () => derivedWire(),
});

tool({
  name: 'wires_disconnect', title: 'Disconnect two nodes', kind: 'write',
  description: 'Not available: the chain follows scene order. Kept so a client gets a clear answer instead of a missing tool.',
  inputSchema: S({projectId: str('project id'), from: str('source node'), to: str('target node')}, ['projectId', 'from', 'to']),
  handler: async () => derivedWire(),
});

tool({
  name: 'node_params_get', title: 'Read node params', kind: 'read',
  description: 'Use when you need every editable field of one scene before changing it.',
  inputSchema: S({projectId: str('project id'), nodeId: str('scene id')}, ['projectId', 'nodeId']),
  handler: async ({projectId, nodeId}) => {
    const p = project(projectId);
    const i = p.timeline.scenes.findIndex((s) => s.id === nodeId);
    if (i < 0) fail('NODE_NOT_FOUND', `no scene ${nodeId} in project ${p.id}`);
    const s = p.timeline.scenes[i];
    return {ok: true, nodeId, nodeType: SCENE_NODE[s.type] || 'text-on-scene', params: {type: s.type, text: s.text ?? null, items: s.items ?? null, durationSec: s.durationSec, kicker: s.kicker ?? null}};
  },
});

tool({
  name: 'node_params_set', title: 'Change node params', kind: 'write',
  description: 'Use when one field of a scene changes. Values are validated against the scene schema and a bad value comes back with a specific error.',
  inputSchema: S({
    projectId: str('project id'), nodeId: str('scene id'),
    params: S({
      type: str('scene type', {enum: Object.keys(SCENE_NODE)}), text: str('scene text'),
      items: arr('bullet items', {type: 'string'}), durationSec: num('seconds', {minimum: 0.5, maximum: 60}),
      kicker: str('kicker line'),
    }),
  }, ['projectId', 'nodeId', 'params']),
  handler: async ({projectId, nodeId, params}) => {
    const upd = T.find((t) => t.name === 'nodes_update');
    return upd.handler({projectId, nodeId, ...params});
  },
});

tool({
  name: 'project_settings_get', title: 'Read project settings', kind: 'read',
  description: 'Use when you need the language, direction, fps or theme colours of a project.',
  inputSchema: S({projectId: str('project id')}, ['projectId']),
  handler: async ({projectId}) => {
    const p = project(projectId);
    return {ok: true, meta: p.timeline.meta, theme: p.timeline.theme, export: exportNode(p.timeline, p)};
  },
});

tool({
  name: 'project_settings_set', title: 'Change project settings', kind: 'write',
  description: 'Use when the language, direction, fps, title or theme colours change.',
  inputSchema: S({
    projectId: str('project id'),
    title: str('project title'), lang: str('language code'), dir: str('rtl or ltr', {enum: ['rtl', 'ltr']}),
    fps: int('frames per second', {minimum: 1, maximum: 60}),
    theme: S({bg1: str('hex'), bg2: str('hex'), accent: str('hex'), text: str('hex'), muted: str('hex')}),
  }, ['projectId']),
  handler: async (args) => {
    const p = project(args.projectId);
    const timeline = structuredClone(p.timeline);
    if (args.title != null) timeline.meta.title = args.title;
    if (args.lang != null) timeline.meta.lang = args.lang;
    if (args.dir != null) timeline.meta.dir = args.dir;
    if (args.fps != null) timeline.meta.fps = args.fps;
    if (args.theme) timeline.theme = {...timeline.theme, ...args.theme};
    const out = saveValidated(p, timeline);
    return {...out, meta: timeline.meta, theme: timeline.theme};
  },
});

tool({
  name: 'validate_timeline', title: 'Validate a project', kind: 'read',
  description: 'Use before rendering, and after a batch of edits, to get field by field problems.',
  inputSchema: S({projectId: str('project to check')}, ['projectId']),
  handler: async ({projectId}) => {
    const p = project(projectId);
    const res = validateTimeline(p.timeline);
    return {ok: res.ok, problems: res.problems};
  },
});

tool({
  name: 'assets_upload_begin', title: 'Start an asset upload', kind: 'write',
  description: 'Use when a file has to get into the project. Returns a one-time upload url and token; confirm afterwards with assets_upload_confirm.',
  inputSchema: S({
    filename: str('file name'), mime: str(`declared type, one of ${ALLOWED_MIME.join(', ')}`),
    bytes: int('declared size in bytes', {minimum: 1}),
  }, ['filename']),
  handler: async ({filename, mime, bytes}) => {
    const r = beginUpload({filename, declaredMime: mime, declaredBytes: bytes});
    if (!r.ok) fail(r.error.code, r.error.message);
    return {ok: true, ...r, maxBytes: MAX_ASSET_BYTES};
  },
});

tool({
  name: 'assets_upload_confirm', title: 'Confirm an asset upload', kind: 'write',
  description: 'Use after the bytes have been sent to the upload url. Checks size, sha256 and the real file type before keeping the file.',
  inputSchema: S({
    uploadId: str('upload id from assets_upload_begin'),
    sha256: str('sha256 of the bytes'), bytes: int('size in bytes', {minimum: 1}), mime: str('type'),
  }, ['uploadId']),
  handler: async ({uploadId, sha256, bytes, mime}) => {
    const r = confirmUpload({uploadId, sha256, bytes, mime});
    if (!r.ok) fail(r.error.code, r.error.message);
    return {ok: true, asset: r.asset};
  },
});

tool({
  name: 'assets_list', title: 'List assets', kind: 'read',
  description: 'Use when you need to know which files have already been uploaded.',
  inputSchema: S({}),
  handler: async () => ({ok: true, assets: listAssets()}),
});

tool({
  name: 'pipeline_run', title: 'Render a project', kind: 'render',
  description: 'Use when the scenes are final. Queues a render and returns a run id at once; it never waits. Poll run_status.',
  inputSchema: S({
    projectId: str('project id'),
    ratio: str('aspect ratio', {enum: RATIOS, default: '9x16'}),
  }, ['projectId']),
  handler: async ({projectId, ratio}) => {
    const p = project(projectId);
    const res = validateTimeline(p.timeline);
    if (!res.ok) fail('TIMELINE_INVALID', formatProblems(res.problems.filter((x) => x.severity === 'error')), {problems: res.problems});
    const r = ratio || '9x16';
    if (!RATIOS.includes(r)) fail('RATIO_INVALID', `ratio must be one of ${RATIOS.join(', ')}`);
    const task = createTask({projectId: p.id, projectName: p.name, timeline: p.timeline, ratio: r});
    const worker = ensureWorker();
    return {ok: true, run: runView(readTask(task.id)), worker, next: `poll run_status with runId ${task.id}`};
  },
});

tool({
  name: 'node_run', title: 'Run one node', kind: 'render',
  description: 'Use to run the export node, which renders the project. Scene nodes render as part of the pipeline, not alone.',
  inputSchema: S({projectId: str('project id'), nodeId: str('scene id or export'), ratio: str('aspect ratio', {enum: RATIOS})}, ['projectId', 'nodeId']),
  handler: async ({projectId, nodeId, ratio}) => {
    if (nodeId !== 'export') {
      fail('NODE_NOT_RUNNABLE', `${nodeId} is a scene node; scenes render as part of the pipeline. Use pipeline_run, or node_run with nodeId "export".`);
    }
    const run = T.find((t) => t.name === 'pipeline_run');
    return run.handler({projectId, ratio});
  },
});

tool({
  name: 'run_status', title: 'Read a run', kind: 'read',
  description: 'Use to poll a render. Respect next_poll_ms so you do not burn the request budget.',
  inputSchema: S({runId: str('run id from pipeline_run')}, ['runId']),
  handler: async ({runId}) => {
    const t = readTask(runId);
    if (!t) fail('RUN_NOT_FOUND', `no run with id ${runId}`);
    const out = {ok: t.state === 'done', run: runView(t)};
    if (t.state === 'done') out.video = signDownload(t.id);
    return out;
  },
});

tool({
  name: 'run_progress', title: 'Read per-node progress', kind: 'read',
  description: 'Use when you need progress per node. This build reports the render total and says plainly when per-node progress is unavailable.',
  inputSchema: S({runId: str('run id')}, ['runId']),
  handler: async ({runId}) => {
    const t = readTask(runId);
    if (!t) fail('RUN_NOT_FOUND', `no run with id ${runId}`);
    return {
      ok: true, runId, state: t.state, progress: t.progress ?? null,
      framesDone: t.framesDone ?? null, framesTotal: t.framesTotal ?? null,
      perNode: null,
      note: 'per-node progress is not available in this build; the number above is the render total',
    };
  },
});

tool({
  name: 'run_cancel', title: 'Cancel a run', kind: 'write', destructive: true,
  description: 'Use when a queued render should not run. A render that has already started cannot be stopped in this build.',
  inputSchema: S({runId: str('run id')}, ['runId']),
  handler: async ({runId}) => {
    const t = readTask(runId);
    if (!t) fail('RUN_NOT_FOUND', `no run with id ${runId}`);
    if (t.state === 'queued') {
      const next = updateTask(t.id, {state: 'cancelled', finishedAt: new Date().toISOString(), error: {code: 'CANCELLED', message: 'cancelled before it started'}});
      return {ok: true, run: runView(next)};
    }
    fail('RUN_ALREADY_STARTED', `this run is ${t.state}; a render that has started cannot be stopped in this build`);
  },
});

tool({
  name: 'run_video', title: 'Get the video link', kind: 'output',
  description: 'Use when a run is done and you need a link to the file. The link is signed and expires in ten minutes.',
  inputSchema: S({runId: str('run id')}, ['runId']),
  handler: async ({runId}) => {
    const t = readTask(runId);
    if (!t) fail('RUN_NOT_FOUND', `no run with id ${runId}`);
    if (t.state !== 'done') fail('RUN_NOT_DONE', `this run is ${t.state}; there is no video yet`);
    if (!existsSync(t.outputPath) || statSync(t.outputPath).size === 0) fail('RUN_FILE_MISSING', 'the task says done but the file is not on disk');
    return {ok: true, runId, bytes: statSync(t.outputPath).size, video: signDownload(t.id)};
  },
});

tool({
  name: 'run_frames', title: 'Get frame images', kind: 'output',
  description: 'Use when you need still frames. This build does not produce frames, and says so instead of inventing urls.',
  inputSchema: S({runId: str('run id')}, ['runId']),
  handler: async ({runId}) => {
    const t = readTask(runId);
    if (!t) fail('RUN_NOT_FOUND', `no run with id ${runId}`);
    fail('FRAMES_NOT_AVAILABLE', 'this build renders video only; frame images are not produced yet');
  },
});

tool({
  name: 'runs_list', title: 'List runs', kind: 'read',
  description: 'Use when you need recent renders and their states.',
  inputSchema: S({limit: int('how many', {minimum: 1, maximum: 50})}),
  handler: async ({limit}) => ({ok: true, worker: workerInfo(), runs: listTasks({limit: limit || 10}).map(runView)}),
});

// ---- protocol
const KIND_SCOPE = {read: 'read', write: 'write', render: 'run', output: 'output'};

// Which daily counter a tool moves. callTool and toolRegistry both read this, so
// what the tool list says and what the server enforces cannot drift apart:
//   render  -> the render cap
//   write   -> the write cap (every write tool, destructive or not)
//   total   -> read and output tools: only the overall daily limit
export function capClass(t) {
  if (t.kind === 'render') return 'render';
  if (t.kind === 'read' || t.kind === 'output') return 'total';
  return 'write';
}
// consume() calls the overall-only counter 'read'; capClass names it 'total'.
const consumeKind = (c) => (c === 'total' ? 'read' : c);


// What each tool touches and does, in one short line. Rendered by the editor's tools list.
// Every registry tool must have an entry here (tests/mcp-tools.test.mjs fails otherwise).
const TOUCHES = ['projects', 'nodes', 'wires', 'params', 'settings', 'assets', 'runs', 'video'];
const META = {
  projects_list: ['projects', 'Lists saved projects. Changes nothing.'],
  projects_get: ['projects', 'Reads one project with its scenes. Changes nothing.'],
  projects_create: ['projects', 'Creates a new project file.'],
  projects_duplicate: ['projects', 'Creates a copy of a project under a new id.'],
  projects_delete: ['projects', 'Deletes a project.'],
  projects_export: ['projects', 'Reads a project as a portable file. Changes nothing.'],
  projects_import: ['projects', 'Creates a project from an exported file.'],
  nodes_list: ['nodes', 'Lists the scene nodes of a project. Changes nothing.'],
  nodes_types: ['nodes', 'Lists node types and whether each can run here. Changes nothing.'],
  nodes_create: ['nodes', 'Adds a scene node to a project.'],
  nodes_update: ['nodes', 'Edits a scene node.'],
  nodes_delete: ['nodes', 'Removes a scene node from a project.'],
  nodes_move: ['nodes', 'Changes the order of a scene node.'],
  wires_list: ['wires', 'Lists the wires between nodes. Changes nothing.'],
  wires_connect: ['wires', 'Connects two nodes with a wire.'],
  wires_disconnect: ['wires', 'Removes a wire between two nodes.'],
  node_params_get: ['params', 'Reads the parameters of a node. Changes nothing.'],
  node_params_set: ['params', 'Changes the parameters of a node.'],
  project_settings_get: ['settings', 'Reads project settings. Changes nothing.'],
  project_settings_set: ['settings', 'Changes project settings.'],
  validate_timeline: ['projects', 'Checks a project for problems. Changes nothing.'],
  assets_upload_begin: ['assets', 'Starts an asset upload and returns a one-time upload link.'],
  assets_upload_confirm: ['assets', 'Finishes an asset upload after the file arrived.'],
  assets_list: ['assets', 'Lists uploaded assets. Changes nothing.'],
  pipeline_run: ['runs', 'Starts a render of a whole project. Counts toward the render cap.'],
  node_run: ['runs', 'Runs a single node. Counts toward the render cap.'],
  run_status: ['runs', 'Reads the state of a run. Changes nothing.'],
  run_progress: ['runs', 'Reads per-node progress of a run. Changes nothing.'],
  run_cancel: ['runs', 'Stops a running render.'],
  run_video: ['video', 'Returns a link to the finished video file.'],
  run_frames: ['video', 'Returns still frames from a run.'],
  runs_list: ['runs', 'Lists recent runs. Changes nothing.'],
};
for (const t of T) {
  const m = META[t.name];
  if (m) { t.touches = [m[0]]; t.effect = m[1]; }
}

export function toolRegistry() {
  return T.map((t) => {
    const props = t.inputSchema?.properties || {};
    const req = new Set(t.inputSchema?.required || []);
    return {
      name: t.name, title: t.title, description: t.description, kind: t.kind,
      destructive: !!t.destructive, scope: KIND_SCOPE[t.kind] || 'read',
      touches: t.touches || [], effect: t.effect || '',
      cap: capClass(t),
      inputs: Object.entries(props).map(([k, v]) => ({name: k, type: Array.isArray(v.type) ? v.type.join('|') : (v.type || 'any'), required: req.has(k), description: v.description || ''})),
    };
  });
}

export function toolCatalog() {
  return T.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    annotations: {
      readOnlyHint: t.kind === 'read',
      destructiveHint: !!t.destructive,
      idempotentHint: t.kind === 'read',
      openWorldHint: false,
    },
  }));
}

function rpcError(id, code, message, data) {
  return {jsonrpc: '2.0', id: id ?? null, error: {code, message, ...(data ? {data} : {})}};
}

export async function callTool(name, args, ctx) {
  const t = T.find((x) => x.name === name);
  if (!t) return {isError: true, body: {ok: false, error: {code: 'TOOL_NOT_FOUND', message: `no tool named ${name}`}}};
  // A Bearer token carries scopes, and they are enforced here: read, write, run, output.
  // The open path has no scopes; it is guarded by its secret and its caps instead.
  if (ctx.scope === 'bearer') {
    const need = KIND_SCOPE[t.kind] || 'read';
    const have = Array.isArray(ctx.scopes) ? ctx.scopes : [];
    if (!have.includes(need)) {
      return {isError: true, body: {ok: false, error: {
        code: 'SCOPE_DENIED',
        message: `this token has no "${need}" scope, which ${name} needs`,
        needed: need, scopes: have,
      }}};
    }
  }
  const cap = consume(ctx.scope, consumeKind(capClass(t)), ctx.caps || OPEN_CAPS);
  if (!cap.ok) return {isError: true, body: {ok: false, error: {code: cap.code, message: cap.message, limit: cap.limit, used: cap.used}}};
  const started = Date.now();
  try {
    const body = await t.handler(args || {}, ctx);
    return {isError: false, body, ms: Date.now() - started};
  } catch (e) {
    if (e instanceof ToolError) return {isError: true, body: {ok: false, error: {code: e.code, message: e.message, ...e.extra}}, ms: Date.now() - started};
    return {isError: true, body: {ok: false, error: {code: 'TOOL_FAILED', message: String(e?.message || e)}}, ms: Date.now() - started};
  }
}

// One JSON-RPC message in, one response out (or null for notifications).
export async function handleRpc(msg, ctx) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return rpcError(null, -32600, 'invalid request: expected one JSON-RPC object');
  }
  const {id, method, params} = msg;
  const isNotification = id === undefined || id === null;
  if (msg.jsonrpc !== '2.0' || typeof method !== 'string') {
    return rpcError(id, -32600, 'invalid request: jsonrpc must be "2.0" and method must be a string');
  }
  if (method === 'notifications/initialized' || method.startsWith('notifications/')) return null;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: params?.protocolVersion && params.protocolVersion === PROTOCOL_VERSION ? PROTOCOL_VERSION : PROTOCOL_VERSION,
        capabilities: {tools: {listChanged: false}},
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      },
    };
  }
  if (method === 'ping') return {jsonrpc: '2.0', id, result: {}};
  if (method === 'tools/list') return {jsonrpc: '2.0', id, result: {tools: toolCatalog()}};
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    if (typeof name !== 'string') return rpcError(id, -32602, 'invalid params: tools/call needs a tool name');
    const out = await callTool(name, args, ctx);
    appendAudit({
      scope: ctx.scope, pathId: ctx.pathId ?? null, tool: name, projectId: args.projectId ?? null,
      status: out.isError ? 'error' : 'ok',
      code: out.isError ? out.body?.error?.code : null,
      taskId: out.body?.run?.runId ?? out.body?.runId ?? null,
      ms: out.ms ?? null,
    });
    if (isNotification) return null;
    return {
      jsonrpc: '2.0', id,
      result: {
        content: [{type: 'text', text: JSON.stringify(out.body)}],
        structuredContent: out.body,
        isError: out.isError,
      },
    };
  }
  if (method === 'resources/list') return {jsonrpc: '2.0', id, result: {resources: []}};
  if (method === 'prompts/list') return {jsonrpc: '2.0', id, result: {prompts: []}};
  return rpcError(id, -32601, `method not found: ${method}`);
}

export {usage};
