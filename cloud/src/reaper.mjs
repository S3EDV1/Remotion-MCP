// Stale runs: an active run whose runner never came back must not hold the single
// active-render slot forever. A dispatched or running run older than the workflow
// timeout plus a margin becomes failed/STALE. A queued run gets a longer window,
// because in runner mode a queue can legitimately wait for a runner to claim it.
export async function reapStale(env, {activeMinutes = 45, queuedMinutes = 120, now = new Date()} = {}) {
  const out = {ok: true, failed: [], queuedFailed: []};

  const stale = new Date(now.getTime() - activeMinutes * 60000).toISOString();
  const running = await env.DB.prepare(
    `SELECT id, status FROM runs WHERE status IN ('dispatched','running') AND created_at < ? LIMIT 100`,
  ).bind(stale).all();
  for (const row of running.results || []) {
    const upd = await env.DB.prepare(
      `UPDATE runs SET status='failed', error_code='STALE', error_message=?, updated_at=? WHERE id=? AND status IN ('dispatched','running')`,
    ).bind(`no runner reported on this run for ${activeMinutes} minutes`, now.toISOString(), row.id).run();
    if (Number(upd?.meta?.changes ?? 0)) {
      out.failed.push(row.id);
      await env.DB.prepare('INSERT INTO events (id, run_id, kind, detail, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(`evt-${crypto.randomUUID()}`, row.id, 'run.stale', JSON.stringify({afterMinutes: activeMinutes}), now.toISOString()).run();
    }
  }

  const oldQueue = new Date(now.getTime() - queuedMinutes * 60000).toISOString();
  const queued = await env.DB.prepare(`SELECT id FROM runs WHERE status='queued' AND created_at < ? LIMIT 100`).bind(oldQueue).all();
  for (const row of queued.results || []) {
    const upd = await env.DB.prepare(`UPDATE runs SET status='failed', error_code='STALE', error_message=?, updated_at=? WHERE id=? AND status='queued'`)
      .bind(`queued for ${queuedMinutes} minutes with no runner`, now.toISOString(), row.id).run();
    if (Number(upd?.meta?.changes ?? 0)) out.queuedFailed.push(row.id);
  }
  return out;
}

// The kill switch stops new renders; this stops the ones already queued.
export async function failQueued(env, {code = 'KILL_SWITCH', message = 'renders are switched off on this deployment', now = new Date()} = {}) {
  const upd = await env.DB.prepare(`UPDATE runs SET status='failed', error_code=?, error_message=?, updated_at=? WHERE status='queued'`)
    .bind(code, message, now.toISOString()).run();
  return {ok: true, failed: Number(upd?.meta?.changes ?? 0)};
}
