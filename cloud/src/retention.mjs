// Retention: old runs, their R2 objects and unreferenced assets are deleted.
// Runs that are still active are never touched, whatever their age.
import {ACTIVE_STATUSES} from './limits.mjs';

const placeholders = ACTIVE_STATUSES.map(() => '?').join(',');

// Asset ids any saved project still points at. Read in JS because the timeline
// lives in one JSON column; the project table is small by design.
async function referencedAssetIds(env) {
  const {results} = await env.DB.prepare('SELECT timeline FROM projects').all();
  const ids = new Set();
  for (const row of results || []) {
    try {
      const tl = JSON.parse(row.timeline);
      for (const scene of tl.scenes || []) if (scene.assetId) ids.add(scene.assetId);
    } catch { /* one broken row is not a reason to skip everything else */ }
  }
  return ids;
}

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
  const orphan = await env.DB.prepare('SELECT id, r2_key FROM snapshots WHERE id NOT IN (SELECT snapshot_id FROM runs) LIMIT 200').all();
  for (const row of orphan.results || []) {
    if (env.BUCKET?.delete) { await env.BUCKET.delete(row.r2_key); objects += 1; }
    await env.DB.prepare('DELETE FROM snapshots WHERE id = ?').bind(row.id).run();
  }

  // assets: keep anything a project still points at, drop the rest once it is old
  const keep = await referencedAssetIds(env);
  const oldAssets = await env.DB.prepare('SELECT id, key, bytes, created_at FROM assets WHERE created_at < ? LIMIT 200').bind(cutoff).all();
  let assetsDeleted = 0, bytesFreed = 0;
  for (const row of oldAssets.results || []) {
    if (keep.has(row.id)) continue;
    if (env.BUCKET?.delete) { await env.BUCKET.delete(row.key); objects += 1; }
    await env.DB.prepare('DELETE FROM assets WHERE id = ?').bind(row.id).run();
    assetsDeleted += 1;
    bytesFreed += Number(row.bytes) || 0;
  }

  return {
    ok: true, cutoff, runsDeleted: deleted, objectsDeleted: objects,
    snapshotsDeleted: (orphan.results || []).length, assetsDeleted, bytesFreed,
  };
}

export async function storageUsed(env) {
  const assets = await env.DB.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM assets').first();
  const videos = await env.DB.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM runs WHERE video_key IS NOT NULL').first();
  return {assets: Number(assets?.n || 0), videos: Number(videos?.n || 0)};
}
