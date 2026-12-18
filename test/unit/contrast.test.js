// Phase 5 accessibility check: the colour pairs the site uses for text meet
// WCAG 2.2 AA contrast (4.5:1 for body text, 3:1 for large text and focus
// rings). Colours are read from the stylesheet's :root tokens, so a change to
// a token that breaks contrast fails here. Translucent colours are blended
// over the page background the way the browser draws them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../../public/css/app.css', import.meta.url), 'utf8');
const root = /:root\s*\{([^}]*)\}/.exec(css)[1];
/** @type {Record<string, string>} */
const tokens = {};
for (const m of root.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) tokens[m[1]] = m[2].trim();

/** @param {string} v @returns {[number, number, number, number]} */
function parse(v) {
  const ref = /^var\(--([a-z0-9-]+)\)$/.exec(v);
  if (ref) return parse(tokens[ref[1]]);
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).concat(1);
  const rgba = /^rgba?\(([^)]+)\)$/.exec(v);
  if (rgba) {
    const [r, g, b, a = '1'] = rgba[1].split(',').map((s) => s.trim());
    return [Number(r), Number(g), Number(b), Number(a)];
  }
  throw new Error(`cannot parse colour ${v}`);
}
const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1);
const lum = (c) => {
  const [r, g, b] = c.slice(0, 3).map((x) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** Contrast of a (possibly translucent) colour drawn on a background. */
function contrast(fgVar, bgColour) {
  const fg = over(parse(fgVar), bgColour);
  const [a, b] = [lum(fg), lum(bgColour)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

const page = parse('var(--midnight)');
const card = over(parse('var(--surface)'), page);
const goldButton = parse('var(--gold)');
const dangerButton = parse('var(--burgundy)');
const errorAlert = over(parse('rgba(141, 48, 65, .28)'), card);

const PAIRS = [
  // [what, text colour, background, minimum]
  ['body text on the page', 'var(--snow)', page, 7],
  ['muted text on the page', 'var(--muted)', page, 4.5],
  ['muted text on a card (admin labels, hints)', 'var(--muted)', card, 4.5],
  ['links and eyebrows (gold) on the page', 'var(--gold)', page, 4.5],
  ['gold on a card (links, warning badges)', 'var(--gold)', card, 4.5],
  ['status messages (blue) on the page', 'var(--blue)', page, 4.5],
  ['field errors on the page', 'var(--error)', page, 4.5],
  ['field errors on a card', 'var(--error)', card, 4.5],
  ['text inside an error alert', 'var(--snow)', errorAlert, 4.5],
  ['gold button and current admin tab label', 'var(--midnight)', goldButton, 4.5],
  ['danger button label', 'var(--snow)', dangerButton, 4.5],
  ['focus ring (gold) against the page', 'var(--gold)', page, 3],
];

for (const [what, fg, bg, min] of PAIRS) {
  test(`contrast: ${what} is at least ${min}:1`, () => {
    const ratio = contrast(fg, bg);
    assert.ok(ratio >= min, `${what}: ${ratio.toFixed(2)}:1 < ${min}:1`);
  });
}
