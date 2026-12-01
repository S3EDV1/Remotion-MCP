// Deleting a project touches more than its file: a render may still be using it and a
// view-only link may point at it. One function does it all, so the projects page and the
// MCP tool cannot disagree.
import {readProject, deleteProject, listTasks} from './store.mjs';
import {viewerStatus, revokeViewer} from './viewer.mjs';

export class ProjectBusy extends Error {
  constructor(n) { super(`this project has ${n} render${n === 1 ? '' : 's'} queued or running; wait for it or stop it first`); this.code = 'PROJECT_HAS_ACTIVE_RENDER'; }
}

const ACTIVE = new Set(['queued', 'running']);

// what deleting this project would affect, for the confirm dialog
export function deleteInfo(id) {
  const activeRenders = listTasks({limit: 500}).filter((t) => t.projectId === id && ACTIVE.has(t.state)).length;
  const v = viewerStatus();
  const viewerLink = Boolean(v.exists && v.projectId === id && v.state === 'active');
  return {activeRenders, viewerLink};
}

export function removeProject(id) {
  if (!readProject(id)) return {ok: false, notFound: true};
  const info = deleteInfo(id);
  if (info.activeRenders) throw new ProjectBusy(info.activeRenders);
  let revokedViewer = false;
  if (info.viewerLink) { revokeViewer(); revokedViewer = true; }
  deleteProject(id);
  return {ok: true, revokedViewer};
}
