// Shared progressive enhancements. Everything works without this file; it
// adds snow, live countdowns, copy/share buttons and friendlier forms.
// It never uses innerHTML: all text goes in through textContent.
(() => {
  'use strict';
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // ---------- falling snow (one small canvas per scene) ----------
  const DENSITY = { gentle: 0.00009, flurry: 0.00026, none: 0 };
  function snow(scene) {
    const canvas = scene.querySelector('canvas.snowfall');
    if (!canvas || !canvas.getContext) return;
    const ctx = canvas.getContext('2d');
    let w = 0; let h = 0; let flakes = []; let visible = true; let raf = 0; let last = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const make = (y) => ({ x: Math.random() * w, y: y ?? Math.random() * h, r: 0.8 + Math.random() * 2.2, v: 14 + Math.random() * 30, drift: Math.random() * Math.PI * 2, o: 0.45 + Math.random() * 0.5 });
    function resize() {
      const rect = scene.getBoundingClientRect();
      w = rect.width; h = rect.height;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      sync(true);
    }
    function target() { return Math.min(260, Math.round(w * h * (DENSITY[scene.dataset.snow] ?? 0))); }
    function sync(redrawStatic) {
      const n = target();
      while (flakes.length < n) flakes.push(make());
      if (flakes.length > n) flakes.length = n;
      if (reduceMotion.matches && redrawStatic) draw();
    }
    function draw() {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#F5F3EE';
      for (const f of flakes) { ctx.globalAlpha = f.o; ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 6.283); ctx.fill(); }
      ctx.globalAlpha = 1;
    }
    function frame(t) {
      raf = 0;
      if (!visible || document.hidden || reduceMotion.matches) return;
      const dt = Math.min(0.05, (t - (last || t)) / 1000); last = t;
      if (flakes.length !== target()) sync(false);
      for (const f of flakes) {
        f.drift += dt * 0.8;
        f.y += f.v * dt;
        f.x += Math.sin(f.drift) * 12 * dt;
        if (f.y > h + 4) Object.assign(f, make(-4));
        if (f.x < -4) f.x = w + 4; else if (f.x > w + 4) f.x = -4;
      }
      draw();
      raf = requestAnimationFrame(frame);
    }
    const start = () => { if (!raf && visible && !document.hidden && !reduceMotion.matches) { last = 0; raf = requestAnimationFrame(frame); } };
    new ResizeObserver(resize).observe(scene);
    new IntersectionObserver((entries) => { visible = entries[0].isIntersecting; start(); }).observe(scene);
    document.addEventListener('visibilitychange', start);
    reduceMotion.addEventListener?.('change', () => { sync(true); start(); });
    new MutationObserver(() => { sync(true); start(); }).observe(scene, { attributes: true, attributeFilter: ['data-snow'] });
    resize();
    start();
  }
  $$('.scene').forEach(snow);

  // ---------- countdowns ----------
  // Informational only: the server decides when gifts open. The countdown runs
  // on the server's clock (so a wrong phone clock can't skew it), never shows
  // negative numbers, catches up after the device sleeps, and at zero asks the
  // server whether the reveal has really been reached before showing it (P4-12).
  $$('[data-countdown]').forEach((el) => {
    let skew = Date.parse(el.dataset.serverNow) - Date.now();
    const reveal = el.hasAttribute('data-local-christmas') ? new Date(2026, 11, 25, 0, 0, 0).getTime() : Date.parse(el.dataset.revealAt);
    if (!Number.isFinite(reveal) || !Number.isFinite(skew)) return;
    const statusUrl = el.dataset.statusUrl;
    const refreshTo = el.dataset.refreshTo;
    const out = { days: el.querySelector('[data-cd="days"]'), hours: el.querySelector('[data-cd="hours"]'), minutes: el.querySelector('[data-cd="minutes"]'), seconds: el.querySelector('[data-cd="seconds"]') };
    const units = el.querySelector('.countdown-units');
    const done = el.querySelector('[data-cd-done]');
    const pad = (n) => String(n).padStart(2, '0');
    const secondsLeft = () => Math.max(0, Math.floor((reveal - (Date.now() + skew)) / 1000));
    let timer = 0;
    let checking = false;
    let tries = 0;
    let hiddenAt = 0;
    function show(left) {
      out.days.textContent = String(Math.floor(left / 86400));
      out.hours.textContent = pad(Math.floor((left % 86400) / 3600));
      out.minutes.textContent = pad(Math.floor((left % 3600) / 60));
      out.seconds.textContent = pad(left % 60);
    }
    function finish() { units.hidden = true; done.hidden = false; }
    function tick() {
      clearTimeout(timer);
      const left = secondsLeft();
      show(left);
      if (left > 0) {
        timer = setTimeout(tick, 1000 - ((Date.now() + skew) % 1000) + 5);
        return;
      }
      if (statusUrl) check();
      else finish();
    }
    async function check() {
      if (checking) return;
      checking = true;
      clearTimeout(timer);
      try {
        const r = await fetch(statusUrl, { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } });
        if (!r.ok) throw new Error('status');
        const j = await r.json();
        const now = Date.parse(j.serverNow);
        if (Number.isFinite(now)) skew = now - Date.now();
        if (j.revealed === true) {
          finish();
          if (refreshTo) window.location.assign(refreshTo);
          else window.location.reload();
          return;
        }
        checking = false;
        if (secondsLeft() > 0) { tries = 0; tick(); return; }
      } catch {
        checking = false;
      }
      // not yet, or no answer: ask again, a little less often each time
      tries += 1;
      timer = setTimeout(check, Math.min(60_000, 1000 * 2 ** Math.min(tries, 6)));
    }
    // Timers are slowed or paused while a tab sleeps: catch up as soon as it
    // is visible again, and re-read the server clock after a long sleep.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (statusUrl && hiddenAt && Date.now() - hiddenAt > 60_000) check();
      else if (!checking) tick();
    });
    tick();
  });

  // ---------- copy, share and download ----------
  // The nearest status line: walk up until an ancestor contains one.
  function statusFor(el) {
    for (let node = el.parentElement; node; node = node.parentElement) {
      const s = node.querySelector('[data-copy-status]');
      if (s) return s;
    }
    return null;
  }
  function say(el, text, isError) {
    const s = statusFor(el);
    if (!s) return;
    s.textContent = text;
    s.classList.toggle('is-error', Boolean(isError));
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', ''); ta.className = 'hp';
      document.body.append(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    }
  }
  const sourceText = (sel) => { const t = document.querySelector(sel); return t ? (('value' in t && t.value) || t.textContent || '').trim() : ''; };
  $$('[data-copy]').forEach((btn) => btn.addEventListener('click', async () => {
    const ok = await copyText(sourceText(btn.dataset.copy));
    say(btn, ok ? btn.dataset.copyOk || 'Copied!' : "Couldn't copy automatically. Please select the text and copy it.", !ok);
  }));
  $$('[data-native-share]').forEach((btn) => {
    if (!navigator.share) btn.querySelector('[data-share-label]').textContent = 'Copy link to share';
    btn.addEventListener('click', async () => {
      const data = { title: btn.dataset.shareTitle, text: btn.dataset.shareText, url: btn.dataset.shareUrl };
      if (navigator.share) {
        try { await navigator.share(data); return; } catch (e) { if (e && e.name === 'AbortError') return; }
      }
      const ok = await copyText(`${data.text} ${data.url}`);
      say(btn, ok ? 'Message and link copied. Paste it anywhere to share.' : "Couldn't copy automatically. Please copy the link above.", !ok);
    });
  });
  $$('[data-download-key]').forEach((btn) => btn.addEventListener('click', () => {
    const key = sourceText(btn.dataset.downloadKey);
    const text = `Under the Tree: recovery key\n\n${key}\n\nKeep this private. Anyone with this key can manage your tree.\nTo use it, open ${location.origin}/recover\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'under-the-tree-recovery-key.txt';
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    say(btn, 'Downloaded. Keep the file somewhere private.');
  }));

  // ---------- character counters (counted like the server: characters, not bytes) ----------
  $$('[data-counter]').forEach((input) => {
    const out = document.querySelector(`[data-counter-for="${input.id}"]`);
    const max = Number(input.dataset.counter);
    if (!out || !max) return;
    const update = () => {
      const n = Array.from(input.value).length;
      out.textContent = `${n.toLocaleString('en-US')} / ${max.toLocaleString('en-US')}`;
      out.classList.toggle('is-near', n >= max * 0.9 && n <= max);
      out.classList.toggle('is-over', n > max);
    };
    input.addEventListener('input', update);
    update();
  });

  // ---------- forms: friendly validation, confirmation, one submit only ----------
  function showError(field, text) {
    const id = `js-err-${field.name || field.id}`;
    let p = document.getElementById(id);
    if (!p) {
      p = document.createElement('p');
      p.className = 'field-error'; p.id = id;
      const anchor = field.closest('.field, .choice-group, .check') || field;
      anchor.append(p);
    }
    p.textContent = text;
    field.setAttribute('aria-invalid', 'true');
    const described = new Set((field.getAttribute('aria-describedby') || '').split(' ').filter(Boolean));
    described.add(id);
    field.setAttribute('aria-describedby', [...described].join(' '));
  }
  function clearError(field) {
    const p = document.getElementById(`js-err-${field.name || field.id}`);
    if (p) p.remove();
    field.removeAttribute('aria-invalid');
  }
  $$('form[data-once]').forEach((form) => {
    form.addEventListener('input', (e) => { if (e.target.willValidate && e.target.checkValidity()) clearError(e.target); });
    form.addEventListener('change', (e) => { if (e.target.willValidate && e.target.checkValidity()) clearError(e.target); });
    form.addEventListener('submit', (e) => {
      if (form.dataset.submitted === '1') { e.preventDefault(); return; }
      const invalid = $$('input, select, textarea', form).filter((f) => f.willValidate && !f.disabled && !f.checkValidity());
      if (invalid.length) {
        e.preventDefault();
        const seen = new Set();
        for (const f of invalid) {
          if (seen.has(f.name)) continue;
          seen.add(f.name);
          showError(f, f.dataset.msg || (f.type === 'checkbox' ? 'Please tick this box to continue.' : f.type === 'radio' ? 'Please choose one of the options.' : f.validationMessage || 'Please fill this in.'));
        }
        invalid[0].focus();
        return;
      }
      if (form.dataset.confirm && !window.confirm(form.dataset.confirm)) { e.preventDefault(); return; }
      form.dataset.submitted = '1';
      const btn = form.querySelector('button[type="submit"]');
      if (btn) {
        if (btn.dataset.busyLabel) { btn.dataset.label = btn.textContent; btn.textContent = btn.dataset.busyLabel; }
        setTimeout(() => btn.setAttribute('aria-disabled', 'true'), 0);
      }
    });
  });
  // Coming back with the Back button re-enables forms.
  window.addEventListener('pageshow', () => {
    $$('form[data-once]').forEach((form) => {
      delete form.dataset.submitted;
      const btn = form.querySelector('button[type="submit"]');
      if (btn) { btn.removeAttribute('aria-disabled'); if (btn.dataset.label) btn.textContent = btn.dataset.label; }
    });
  });

  const auto = document.querySelector('[data-autofocus]');
  if (auto) auto.focus({ preventScroll: true });
})();
