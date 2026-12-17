// Solves the proof-of-work puzzle off the main thread (see src/security/pow.js):
// find a decimal nonce so that SHA-256("utt:pow:v1:" + token + ":" + nonce)
// starts with `bits` zero bits. Plain WebCrypto, nothing else.
'use strict';
const enc = new TextEncoder();
function zeroBits(buf) {
  const b = new Uint8Array(buf);
  let n = 0;
  for (let i = 0; i < b.length; i++) {
    if (b[i] === 0) { n += 8; continue; }
    return n + Math.clz32(b[i]) - 24;
  }
  return n;
}
self.onmessage = async (e) => {
  const { token, bits } = e.data || {};
  if (typeof token !== 'string' || typeof bits !== 'number') return;
  const prefix = 'utt:pow:v1:' + token + ':';
  for (let n = 0; n < 1e9; n++) {
    const h = await crypto.subtle.digest('SHA-256', enc.encode(prefix + n));
    if (zeroBits(h) >= bits) { self.postMessage({ nonce: String(n) }); return; }
  }
};
