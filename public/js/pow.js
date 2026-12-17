// Proof-of-work for the create and gift forms. The puzzle starts solving in a
// Web Worker as soon as the page opens, so it is usually done long before the
// person presses the button. The server checks it only when lots of requests
// come from one network (or the whole site is busy); otherwise it is ignored.
(() => {
  'use strict';
  const MAX_WAIT_MS = 20000;

  async function solveHere(token, bits) {
    // fallback without Web Workers: same puzzle on the main thread (digest is async)
    const enc = new TextEncoder();
    const prefix = 'utt:pow:v1:' + token + ':';
    for (let n = 0; n < 1e9; n++) {
      const b = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(prefix + n)));
      let z = 0;
      for (let i = 0; i < b.length; i++) { if (b[i] === 0) { z += 8; continue; } z += Math.clz32(b[i]) - 24; break; }
      if (z >= bits) return String(n);
    }
    return '';
  }

  function solve(form) {
    const token = form.querySelector('input[name="form_token"]')?.value || '';
    const bits = Number(form.dataset.powBits);
    if (!token || !Number.isInteger(bits) || bits < 1 || !window.crypto?.subtle) return Promise.resolve('');
    if (window.Worker && form.dataset.powWorker) {
      return new Promise((resolve) => {
        let w;
        try { w = new Worker(form.dataset.powWorker); } catch { resolve(solveHere(token, bits)); return; }
        w.onmessage = (e) => { resolve(e.data && e.data.nonce ? e.data.nonce : ''); w.terminate(); };
        w.onerror = () => { w.terminate(); resolve(solveHere(token, bits)); };
        w.postMessage({ token, bits });
      });
    }
    return solveHere(token, bits);
  }

  document.querySelectorAll('form[data-pow-bits]').forEach((form) => {
    const field = form.querySelector('input[name="pow"]');
    if (!field) return;
    const solution = solve(form).then((nonce) => { field.value = nonce; return nonce; });
    let waiting = false;
    form.addEventListener('submit', (e) => {
      if (e.defaultPrevented || field.value || waiting) { if (waiting) e.preventDefault(); return; }
      e.preventDefault();
      waiting = true;
      const timeout = new Promise((resolve) => setTimeout(resolve, MAX_WAIT_MS));
      Promise.race([solution, timeout]).then(() => form.submit());
    });
  });
})();
