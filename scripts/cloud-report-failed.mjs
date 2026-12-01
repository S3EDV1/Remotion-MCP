// Reports a failed run to the Worker. Used by the workflow's `if: failure()` step so
// a run that dies in setup (npm ci, apt-get, a crash) never sits active until the
// stale reaper has to clean it up.
const {API_URL, CALLBACK_SECRET, RUN_ID} = process.env;
if (!API_URL || !CALLBACK_SECRET || !RUN_ID) { console.error('API_URL, CALLBACK_SECRET and RUN_ID are required'); process.exit(2); }
if (!/^run-[A-Za-z0-9-]{8,64}$/.test(RUN_ID)) { console.error('RUN_ID does not look like a run id'); process.exit(2); }
if (!/^https:\/\//.test(API_URL)) { console.error('API_URL must be https'); process.exit(2); }

const {createHmac} = await import('node:crypto');
const raw = JSON.stringify({
  runId: RUN_ID,
  ts: Date.now(),
  status: 'failed',
  error: {code: process.env.FAIL_CODE || 'WORKFLOW_FAILED', message: (process.env.FAIL_MESSAGE || 'the workflow failed before it could report').slice(0, 500)},
});
const sig = createHmac('sha256', CALLBACK_SECRET).update(raw).digest('hex');
const res = await fetch(`${API_URL.replace(/\/+$/, '')}/api/render-callback`, {method: 'POST', headers: {'x-signature': sig, 'content-type': 'application/json'}, body: raw});
console.log('failure report', res.status, await res.text().catch(() => ''));
process.exit(res.ok ? 0 : 1);
