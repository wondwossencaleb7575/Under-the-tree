// The Christmas tree, drawn as one inline SVG. Every variant (theme, lights,
// ornaments, topper) is present in the markup and chosen with data
// attributes + CSS, so the live preview and the saved tree use the exact
// same drawing. Only enum values ever reach this markup, never user text.
import { LIGHTS, ORNAMENTS, THEMES, TOPPERS, values } from '../domain/options.js';
import { assertOneOf, f, rng } from './util.js';

const CX = 200;
// apexY, baseY, halfWidth (bottom tier first so upper tiers overlap)
const TIERS = [
  [232, 456, 166],
  [166, 370, 136],
  [106, 288, 106],
  [62, 205, 72],
];

function tierPath(ay, by, hw) {
  const L = CX - hw;
  const R = CX + hw;
  const h = by - ay;
  const n = Math.max(5, Math.round((hw * 2) / 30));
  const dx = (R - L) / n;
  let d = `M${CX} ${ay}C${f(CX - hw * 0.2)} ${f(ay + h * 0.4)} ${f(CX - hw * 0.74)} ${f(by - h * 0.14)} ${f(L)} ${f(by)}`;
  for (let i = 0; i < n; i++) {
    const x0 = L + dx * i;
    d += `Q${f(x0 + dx / 2)} ${f(by + 14)} ${f(x0 + dx)} ${f(by)}`;
  }
  d += `C${f(CX + hw * 0.74)} ${f(by - h * 0.14)} ${f(CX + hw * 0.2)} ${f(ay + h * 0.4)} ${CX} ${ay}Z`;
  return d;
}

function highlightPath(ay, by, hw) {
  const h = by - ay;
  return `M${CX - 2} ${ay + 10}C${f(CX - hw * 0.2)} ${f(ay + h * 0.42)} ${f(CX - hw * 0.56)} ${f(by - h * 0.2)} ${f(CX - hw * 0.84)} ${f(by - 5)}Q${f(CX - hw * 0.42)} ${f(by - h * 0.22)} ${CX - 2} ${ay + 10}Z`;
}

function snowCap(ay, by, hw, rand) {
  const L = CX - hw + 4;
  const R = CX + hw - 4;
  const n = Math.max(5, Math.round((hw * 2) / 30));
  const dx = (R - L) / n;
  let d = `M${f(L)} ${f(by - 2)}`;
  for (let i = 0; i < n; i++) d += `Q${f(L + dx * i + dx / 2)} ${f(by + 8)} ${f(L + dx * (i + 1))} ${f(by - 2)}`;
  const m = n * 2;
  const ux = (R - L) / m;
  for (let i = m; i > 0; i--) {
    const x1 = L + ux * (i - 1);
    d += `Q${f(L + ux * i - ux / 2)} ${f(by - 13 - rand() * 7)} ${f(x1)} ${f(by - 6 - rand() * 4)}`;
  }
  return `${d}Z`;
}

function texture(ay, by, hw, rand) {
  let d = '';
  const count = Math.round(hw / 9);
  for (let i = 0; i < count; i++) {
    const y = ay + 26 + rand() * (by - ay - 40);
    const span = hw * ((y - ay) / (by - ay)) * 0.85;
    const x = CX - span + rand() * span * 2;
    const dir = x < CX ? -1 : 1;
    d += `M${f(x)} ${f(y)}q${f(dir * 4)} ${f(5)} ${f(dir * 10)} ${f(3)}`;
  }
  return d;
}

const MINIMAL = [
  [66, 212, 82],
  [140, 330, 122],
  [226, 452, 164],
];

// Garlands as quadratic curves: [x0,y0, cx,cy, x1,y1, lightCount]
const GARLANDS = [
  [150, 170, 200, 204, 251, 161, 5],
  [124, 252, 200, 300, 280, 244, 7],
  [94, 334, 204, 396, 310, 322, 8],
  [66, 420, 200, 472, 338, 410, 9],
];
const q = (a, c, b, t) => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * c + t * t * b;

const ORNAMENT_SPOTS = [
  [184, 126, 7.5], [219, 138, 7.5], [152, 226, 9], [248, 222, 9], [200, 250, 8.5],
  [120, 308, 10], [282, 302, 10], [170, 338, 9.5], [236, 334, 9.5],
  [102, 398, 11], [300, 392, 11], [150, 426, 10.5], [252, 428, 10.5], [200, 410, 11],
  [128, 360, 8], [272, 366, 8],
];

const SPARKLES = [[52, 128, 7], [350, 160, 6], [36, 300, 5], [366, 318, 7], [84, 206, 5], [318, 246, 5], [60, 420, 6], [346, 430, 5]];

function sparkle(x, y, s) {
  return `M${x} ${y - s}Q${x} ${y} ${x + s} ${y}Q${x} ${y} ${x} ${y + s}Q${x} ${y} ${x - s} ${y}Q${x} ${y} ${x} ${y - s}Z`;
}

function starPath(cx, cy, outer, inner, points = 5) {
  let d = '';
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    d += `${i === 0 ? 'M' : 'L'}${f(cx + r * Math.cos(a))} ${f(cy + r * Math.sin(a))}`;
  }
  return `${d}Z`;
}

function snowflake(cx, cy, r) {
  let d = '';
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3 - Math.PI / 2;
    const ex = cx + r * Math.cos(a);
    const ey = cy + r * Math.sin(a);
    d += `M${cx} ${cy}L${f(ex)} ${f(ey)}`;
    const bx = cx + r * 0.6 * Math.cos(a);
    const by = cy + r * 0.6 * Math.sin(a);
    for (const s of [-1, 1]) {
      const ba = a + s * 0.7;
      d += `M${f(bx)} ${f(by)}L${f(bx + r * 0.32 * Math.cos(ba))} ${f(by + r * 0.32 * Math.sin(ba))}`;
    }
  }
  return d;
}

/** Static parts are built once; only the data attributes change per tree. */
const BODY = (() => {
  const rand = rng(1225);
  let organic = '';
  let snow = '';
  TIERS.forEach(([ay, by, hw], i) => {
    organic += `<path class="tier" fill="url(#__P__-tier)" d="${tierPath(ay, by, hw)}"/>`;
    organic += `<path class="tier-light" d="${highlightPath(ay, by, hw)}"/>`;
    organic += `<path class="needles" d="${texture(ay, by, hw, rand)}"/>`;
    snow += `<path class="snowcap" d="${snowCap(ay, by, hw, rand)}"/>`;
    if (i === TIERS.length - 1) snow += `<path class="snowcap" d="M${CX - 16} ${ay + 26}Q${CX} ${ay + 6} ${CX + 16} ${ay + 26}Q${CX} ${ay + 20} ${CX - 16} ${ay + 26}Z"/>`;
  });
  for (let i = 0; i < 14; i++) {
    const t = TIERS[i % 4];
    const y = t[0] + 40 + rand() * (t[1] - t[0] - 70);
    const span = t[2] * ((y - t[0]) / (t[1] - t[0])) * 0.7;
    snow += `<ellipse class="snowdab" cx="${f(CX - span + rand() * span * 2)}" cy="${f(y)}" rx="${f(5 + rand() * 6)}" ry="${f(2 + rand() * 1.5)}"/>`;
  }
  const minimal = MINIMAL.map(([ay, by, hw], i) =>
    `<path class="tier-min m${i}" d="M${CX} ${ay}L${CX + hw} ${by}L${CX - hw} ${by}Z"/>`).join('');

  let garlands = '';
  let lights = '';
  let n = 0;
  for (const [x0, y0, cx, cy, x1, y1, count] of GARLANDS) {
    garlands += `<path d="M${x0} ${y0}Q${cx} ${cy} ${x1} ${y1}"/>`;
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const x = f(q(x0, cx, x1, t));
      const y = f(q(y0, cy, y1, t));
      lights += `<g class="light c${n % 5} d${n % 6}"><circle class="halo" cx="${x}" cy="${y}" r="10"/><circle class="halo2" cx="${x}" cy="${y}" r="5.6"/><circle class="bulb" cx="${x}" cy="${y}" r="3.1"/></g>`;
      n++;
    }
  }

  const ornaments = ORNAMENT_SPOTS.map(([x, y, r], i) =>
    `<g class="orn o${i % 4}"><path class="hook" d="M${x} ${f(y - r - 5)}v4"/><rect class="cap" x="${f(x - r * 0.28)}" y="${f(y - r - 2.4)}" width="${f(r * 0.56)}" height="3.4" rx="1"/><circle class="ball" cx="${x}" cy="${y}" r="${r}"/><path class="ball-shade" d="M${f(x - r * 0.92)} ${f(y + r * 0.2)}A${r} ${r} 0 0 0 ${f(x + r * 0.92)} ${f(y + r * 0.2)}A${f(r * 1.05)} ${f(r * 0.8)} 0 0 1 ${f(x - r * 0.92)} ${f(y + r * 0.2)}Z"/><circle class="shine" cx="${f(x - r * 0.35)}" cy="${f(y - r * 0.38)}" r="${f(r * 0.28)}"/></g>`).join('');

  const sparkles = SPARKLES.map(([x, y, s], i) => `<path class="sparkle k${i % 4}" d="${sparkle(x, y, s)}"/>`).join('');

  const toppers =
    `<g class="topper topper-star"><circle class="topper-glow" fill="url(#__P__-aura)" cx="200" cy="50" r="46"/><path class="star" d="${starPath(200, 50, 25, 10.5)}"/><path class="star-shine" d="${starPath(196, 46, 8, 3.4)}"/></g>` +
    `<g class="topper topper-angel"><circle class="topper-glow" fill="url(#__P__-aura)" cx="200" cy="46" r="44"/><ellipse class="halo-ring" cx="200" cy="22" rx="9" ry="3"/><path class="wing" d="M196 42C184 24 168 26 170 44C172 54 186 54 196 48Z"/><path class="wing" d="M204 42C216 24 232 26 230 44C228 54 214 54 204 48Z"/><path class="gown" d="M200 36L184 72Q200 78 216 72Z"/><circle class="face" cx="200" cy="33" r="6.5"/></g>` +
    `<g class="topper topper-snowflake"><circle class="topper-glow" fill="url(#__P__-aura)" cx="200" cy="44" r="44"/><path class="flake" d="${snowflake(200, 44, 22)}"/><circle class="flake-core" cx="200" cy="44" r="3.5"/></g>` +
    `<g class="topper topper-bow"><path class="bow-tail" d="M197 52L184 78L191 75L194 82L201 56Z"/><path class="bow-tail" d="M203 52L216 78L209 75L206 82L199 56Z"/><path class="bow-loop" d="M200 50C184 28 164 36 172 52C176 60 190 58 200 50Z"/><path class="bow-loop" d="M200 50C216 28 236 36 228 52C224 60 210 58 200 50Z"/><ellipse class="bow-knot" cx="200" cy="50" rx="6.5" ry="5.5"/></g>`;

  const swirl = '<path class="swirl" d="M128 446C210 470 330 430 296 386C262 342 120 360 112 314C104 268 276 284 286 240C296 196 158 210 156 172C154 134 240 140 236 108C233 84 206 80 200 74"/>';

  return { organic, snow, minimal, garlands, lights, ornaments, sparkles, toppers, swirl };
})();

let counter = 0;

/**
 * @param {{ theme: string, lights: string, ornaments: string, topper: string, idPrefix?: string }} o
 */
export function treeSvg(o) {
  assertOneOf(o.theme, values(THEMES), 'theme');
  assertOneOf(o.lights, values(LIGHTS), 'lights');
  assertOneOf(o.ornaments, values(ORNAMENTS), 'ornaments');
  assertOneOf(o.topper, values(TOPPERS), 'topper');
  const p = o.idPrefix ?? `tr${++counter}`;
  if (!/^[a-z][a-z0-9-]{0,20}$/.test(p)) throw new Error('bad id prefix');
  const B = BODY;
  return `<svg class="tree-art" viewBox="0 0 400 520" data-theme="${o.theme}" data-lights="${o.lights}" data-ornaments="${o.ornaments}" data-topper="${o.topper}" aria-hidden="true" focusable="false">`
    + `<defs><linearGradient id="${p}-tier" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="tier-top"/><stop offset="1" class="tier-bottom"/></linearGradient>`
    + `<radialGradient id="${p}-aura"><stop offset="0" class="aura-in"/><stop offset="1" class="aura-out"/></radialGradient></defs>`
    + `<ellipse class="aura" cx="200" cy="300" rx="198" ry="236" fill="url(#${p}-aura)"/>`
    + `<ellipse class="ground-shadow" cx="200" cy="494" rx="150" ry="13"/>`
    + `<path class="trunk" d="M184 440h32l4 50q-20 6-40 0z"/>`
    + `<g class="tiers-organic">${B.organic.replaceAll('__P__', p)}</g>`
    + `<g class="tiers-minimal">${B.minimal}</g>`
    + `<g class="snow-layer">${B.snow}</g>`
    + B.swirl
    + `<g class="garlands">${B.garlands}</g>`
    + `<g class="ornaments">${B.ornaments}</g>`
    + `<g class="lights">${B.lights}</g>`
    + `<g class="sparkles">${B.sparkles}</g>`
    + B.toppers.replaceAll('__P__', p)
    + '</svg>';
}
