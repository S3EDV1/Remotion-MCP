// The only access check in the app. No accounts, no sessions.
// Off by default: when APP_PASSWORD is unset or empty, everything is open.
// To turn it on, set APP_PASSWORD. To turn it off, remove it.
// Clients send the password in the `x-app-password` header.
export async function gateOk(request, env) {
  const want = env.APP_PASSWORD;
  if (!want) return true;
  const got = request.headers.get('x-app-password') || '';
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(got)),
    crypto.subtle.digest('SHA-256', enc.encode(want)),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
