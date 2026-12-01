// Retention: old runs and their R2 objects are deleted, newest kept.
// Runs that are still active are never touched, whatever their age.
import {ACTIVE_STATUSES} from './limits.mjs';

const placeholders = ACTIVE_STATUSES.map(() => '?').join(',');

export async function cleanup(env, {days = 30, now = new Date()} = {}) {
  const cutoff = new Date(now.getTime() - days * 86400 * 1000).toISOString();
  const old = await env.DB.prepare(
    `SELECT id, video_key FROM runs WHERE created_at < ? AND status NOT IN (${placeholders}) ORDER BY created_at LIMIT 200`,
  ).bind(cutoff, ...ACTIVE_STATUSES).all();
  const rows = old.results || [];
  let deleted = 0, objects = 0;
  for (const row of rows) {
    if (row.video_key && env.BUCKET?.delete) { await env.BUCKET.delete(row.video_key); objects += 1; }
    const snap = await env.DB.prepare('SELECT r2_key FROM snapshots WHERE id = (SELECT snapshot_id FROM runs WHERE id = ?)').bind(row.id).first();
    if (snap?.r2_key && env.BUCKET?.delete) { await env.BUCKET.delete(snap.r2_key); objects += 1; }
    await env.DB.prepare('DELETE FROM events WHERE run_id = ?').bind(row.id).run();
    await env.DB.prepare('DELETE FROM runs WHERE id = ?').bind(row.id).run();
    deleted += 1;
  }
  // snapshots that no run points at any more
  const orphan = await env.DB.prepare('SELECT id, r2_key FROM snapshots WHERE id NOT IN (SELECT snapshot_id FROM runs) LIMIT 200').all();
  for (const row of orphan.results || []) {
    if (env.BUCKET?.delete) { await env.BUCKET.delete(row.r2_key); objects += 1; }
    await env.DB.prepare('DELETE FROM snapshots WHERE id = ?').bind(row.id).run();
  }
  return {ok: true, cutoff, runsDeleted: deleted, objectsDeleted: objects, snapshotsDeleted: (orphan.results || []).length};
}
