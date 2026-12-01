// Honest setup report: reads what is really present on this deployment.
// It never returns a secret value, only whether something exists.
const has = (v) => typeof v === 'string' ? v.trim().length > 0 : Boolean(v);
const bound = (b) => Boolean(b) && typeof b === 'object';

export const MIN_PASSWORD = 16;

// schema: what the live database actually has, when the caller could check it
// ({runnerHeartbeat: boolean}). Omitted by callers that have no database to look at.
export function setupReport(env, {mode = 'actions', schema = null} = {}) {
  const weak = has(env.APP_PASSWORD) && String(env.APP_PASSWORD).length < MIN_PASSWORD;
  const items = [
    {id: 'd1', label: 'Cloudflare D1 database (binding DB)', required: true, set: bound(env.DB),
      unlocks: 'saved projects and run history', how: 'wrangler d1 create, then put the id in wrangler.toml and run schema.sql'},
    {id: 'r2', label: 'Cloudflare R2 bucket (binding BUCKET)', required: true, set: bound(env.BUCKET),
      unlocks: 'file storage: uploads, render snapshots and finished MP4s', how: 'wrangler r2 bucket create, then bind it as BUCKET in wrangler.toml'},
    {id: 'callback', label: 'CALLBACK_SECRET', required: true, set: has(env.CALLBACK_SECRET),
      unlocks: 'the render runner can read snapshots and report results', how: 'wrangler secret put CALLBACK_SECRET, and add the same value as a GitHub Actions secret'},
    {id: 'github', label: 'GITHUB_TOKEN + RENDER_REPO + RENDER_WORKFLOW', required: mode === 'actions',
      set: has(env.GITHUB_TOKEN) && has(env.RENDER_REPO) && has(env.RENDER_WORKFLOW),
      unlocks: 'rendering videos through GitHub Actions', how: 'fine-grained token with Actions write on your render repo; set RENDER_REPO and RENDER_WORKFLOW in wrangler.toml'},
    {id: 'render-gate', label: 'APP_PASSWORD (or ALLOW_OPEN=true)', required: true,
      set: has(env.APP_PASSWORD) || String(env.ALLOW_OPEN || '').toLowerCase() === 'true',
      unlocks: 'the whole API: with neither set, every call except the health check and the signed runner routes is refused (503 GATE_REQUIRED), so a deployment nobody secured answers nobody',
      how: 'wrangler secret put APP_PASSWORD (recommended), or set ALLOW_OPEN=true in wrangler.toml if you really want it open'},
    {id: 'password', label: `APP_PASSWORD (at least ${MIN_PASSWORD} characters)`, required: false, set: has(env.APP_PASSWORD) && !weak, weak,
      unlocks: 'protects your URL so strangers cannot read your projects or use your render minutes', how: `wrangler secret put APP_PASSWORD, ${MIN_PASSWORD} or more characters. Also add a Cloudflare rate-limiting rule on /api/login: this Worker keeps no lockout counter`},
    {id: 'schema', label: 'schema.sql applied', required: true, set: schema ? schema.runnerHeartbeat !== false : true,
      unlocks: 'the runner heartbeat and the tables the API writes to', how: 'npx wrangler d1 execute <database> --file cloud/schema.sql (safe to run again)'},
    {id: 'session-secret', label: 'SESSION_SECRET', required: false, set: has(env.SESSION_SECRET),
      unlocks: 'sessions are stateless: nothing on the server can end one. To sign every browser out, change APP_PASSWORD or SESSION_SECRET. Setting SESSION_SECRET lets you do that without changing the password', how: 'wrangler secret put SESSION_SECRET (any long random value)'},
    {id: 'ai', label: 'AI API keys', required: false, set: has(env.AI_API_KEY),
      unlocks: 'future AI features only, not needed for V1', how: 'not used yet'},
  ];
  // a password that is set but too short is not a pass: say so, and hold renders back
  const warnings = [];
  if (schema && schema.runnerHeartbeat === false) warnings.push('the database is missing the runner_heartbeat table: run the schema update (cloud/schema.sql, every statement is CREATE IF NOT EXISTS), or the runner heartbeat is dropped');
  if (weak) warnings.push(`APP_PASSWORD is shorter than ${MIN_PASSWORD} characters: choose a longer one`);
  if (has(env.APP_PASSWORD) && !has(env.SESSION_SECRET)) warnings.push('SESSION_SECRET is not set: sessions are stateless, so signing everyone out means changing APP_PASSWORD');
  const ready = items.filter((i) => i.required).every((i) => i.set) && !weak;
  return {ready, warnings, items: items.map((i) => ({...i, status: weak && i.id === 'password' ? 'weak' : i.set ? 'set' : (i.required ? 'missing' : 'optional-not-set')}))};
}
