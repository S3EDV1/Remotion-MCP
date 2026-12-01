-- D1 schema. No users or sessions: access is one optional shared password (APP_PASSWORD).
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  timeline TEXT NOT NULL,           -- editable working copy (JSON)
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  r2_key TEXT NOT NULL,             -- immutable render input in R2
  sha256 TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  snapshot_id TEXT NOT NULL,
  status TEXT NOT NULL,             -- queued | dispatched | running | done | failed
  ratio TEXT,
  progress INTEGER NOT NULL DEFAULT 0,
  video_key TEXT,
  video_sha256 TEXT,            -- sha256 the runner signed at upload
  bytes INTEGER,
  render_seconds INTEGER,
  error_code TEXT,
  error_message TEXT,
  dispatch TEXT,                    -- what we actually did to start the render
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  kind TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  name TEXT,
  mime TEXT,
  bytes INTEGER,
  sha256 TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
CREATE INDEX IF NOT EXISTS idx_events_run ON events(run_id, created_at);

-- last time the runner on the owner's machine said it is alive (one row). Re-run this file on an
-- existing database to add it: every statement is CREATE IF NOT EXISTS.
CREATE TABLE IF NOT EXISTS runner_heartbeat (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  seen_at TEXT NOT NULL
);
