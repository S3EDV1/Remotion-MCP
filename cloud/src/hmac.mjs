// Callback signature: hex HMAC-SHA256 over the exact raw request body.
// Comparison is constant-time over the decoded bytes, not the hex strings.
const enc = new TextEncoder();

async function keyFrom(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign', 'verify']);
}

export async function sign(secret, body) {
  const key = await keyFrom(secret);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const hexToBytes = (hex) => {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

export async function verify(secret, body, signature) {
  const given = hexToBytes(signature || '');
  if (!given) return false;
  const expected = hexToBytes(await sign(secret, body));
  if (!expected || expected.length !== given.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ given[i];
  return diff === 0;
}
