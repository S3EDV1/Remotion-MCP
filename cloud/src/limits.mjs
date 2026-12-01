// Every cap the API enforces, read from the deployment's environment with safe
// defaults. Nothing here is a secret; the values only bound what one deployment
// will spend on renders. Server-side: a client cannot raise them.
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
const flag = (v) => ['1', 'true', 'yes', 'on'].includes(String(v ?? '').trim().toLowerCase());

export const ACTIVE_STATUSES = ['queued', 'dispatched', 'running'];

export function limits(env) {
  return {
    maxDurationSec: num(env.MAX_DURATION_SEC, 180),      // total timeline seconds
    maxScenes: num(env.MAX_SCENES, 40),
    maxOutputBytes: num(env.MAX_OUTPUT_BYTES, 50 * 1024 * 1024),
    maxSnapshotBytes: num(env.MAX_SNAPSHOT_BYTES, 2 * 1024 * 1024),
    maxAssetBytes: num(env.MAX_ASSET_BYTES, 25 * 1024 * 1024),
    maxStorageBytes: num(env.MAX_STORAGE_BYTES, 2 * 1024 * 1024 * 1024),
    staleRunMinutes: num(env.STALE_RUN_MINUTES, 45),
    staleQueuedMinutes: num(env.STALE_QUEUED_MINUTES, 120),
    maxDailyRenders: num(env.MAX_DAILY_RENDERS, 20),     // rolling 24 hours
    retentionDays: num(env.RETENTION_DAYS, 30),
    callbackWindowSec: num(env.CALLBACK_WINDOW_SEC, 600),
    allowOpen: flag(env.ALLOW_OPEN),
    killed: flag(env.RENDER_KILL_SWITCH),
  };
}

// What a timeline costs before anyone spends a render minute on it.
export function timelineCost(tl) {
  const scenes = Array.isArray(tl?.scenes) ? tl.scenes.length : 0;
  const seconds = (tl?.scenes || []).reduce((a, s) => a + (Number(s?.durationSec) || 0), 0);
  return {scenes, seconds: Math.round(seconds * 1000) / 1000};
}

// Public, non-secret view of the caps, for the editor and the health check.
export const publicLimits = (env) => {
  const l = limits(env);
  return {
    maxDurationSec: l.maxDurationSec, maxScenes: l.maxScenes, maxOutputBytes: l.maxOutputBytes,
    maxDailyRenders: l.maxDailyRenders, retentionDays: l.retentionDays,
    killSwitch: l.killed, allowOpen: l.allowOpen,
  };
};
