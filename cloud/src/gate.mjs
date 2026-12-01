// The only access check in the app. No accounts, no sessions.
// Off by default: when APP_PASSWORD is unset or empty, everything is open.
// To turn it on, set APP_PASSWORD. To turn it off, remove it.
// The password travels in the `x-app-password` header only: never a query
// parameter, so it never lands in a URL, a log line or a Referer.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value ?? '')));
  return new Uint8Array(bytes);
}

// Constant-time: compare fixed-length digests, never the raw strings.
export async function gateOk(request, env) {
  const want = env.APP_PASSWORD;
  if (!want) return true;
  const got = request.headers.get('x-app-password') || '';
  const [a, b] = await Promise.all([digest(got), digest(want)]);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  if (diff === 0) return true;
  await sleep(250); // slow down guessing; costs one worker request, not a render
  return false;
}
