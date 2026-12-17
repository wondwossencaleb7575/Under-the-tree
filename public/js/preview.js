// Live preview for creating and customising a tree. It only flips data
// attributes on the same markup the saved tree uses, so the preview is exact.
(() => {
  'use strict';
  const form = document.querySelector('form[data-tree-form]');
  const scene = document.querySelector('.scene--preview');
  if (!form || !scene) return;
  const tree = scene.querySelector('.tree-art');
  const ON_TREE = { theme: 'theme', lights: 'lights', ornaments: 'ornaments', topper: 'topper' };
  const ON_SCENE = { background: 'bg', snow: 'snow', gift_decor: 'decor' };

  form.addEventListener('change', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || el.type !== 'radio' || !el.checked) return;
    if (ON_TREE[el.name] && tree) tree.dataset[ON_TREE[el.name]] = el.value;
    if (ON_SCENE[el.name]) scene.dataset[ON_SCENE[el.name]] = el.value;
  });

  form.querySelectorAll('[data-preview-text]').forEach((input) => {
    const out = document.querySelector(`[data-preview-out="${input.dataset.previewText}"]`);
    if (!out) return;
    const update = () => {
      const v = input.value.trim();
      out.textContent = v || out.dataset.fallback || '';
    };
    input.addEventListener('input', update);
  });

  // Suggest the visitor's own timezone (they can still change it).
  const tz = form.querySelector('select[data-detect-timezone="yes"]');
  if (tz) {
    const ALIASES = {
      'Asia/Calcutta': 'Asia/Kolkata', 'Asia/Katmandu': 'Asia/Kathmandu', 'Asia/Saigon': 'Asia/Ho_Chi_Minh',
      'Asia/Rangoon': 'Asia/Yangon', 'Europe/Kiev': 'Europe/Kyiv', 'America/Godthab': 'America/Nuuk',
      'America/Buenos_Aires': 'America/Argentina/Buenos_Aires', 'Atlantic/Faeroe': 'Atlantic/Faroe', 'Etc/UTC': 'UTC', 'Etc/GMT': 'UTC',
    };
    let zone = '';
    try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { zone = ''; }
    const has = (z) => Array.from(tz.options).some((o) => o.value === z);
    const pick = has(zone) ? zone : has(ALIASES[zone]) ? ALIASES[zone] : '';
    if (pick) tz.value = pick;
  }
})();
