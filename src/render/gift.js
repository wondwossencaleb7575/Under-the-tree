// Gift boxes as inline SVG. Colours, patterns and ribbon colours come from
// CSS (data attributes), so a box on the tree and the box in the sender's
// live preview are drawn by the same code. Only enum values are accepted.
import { COLORS, PATTERNS, RIBBONS, SHAPES, values } from '../domain/options.js';
import { assertOneOf, f } from './util.js';

const RECT_SHAPES = {
  square: { body: [22, 48, 76, 68], lid: [18, 36, 84, 16], bowY: 36 },
  rectangle: { body: [8, 74, 104, 42], lid: [4, 63, 112, 14], bowY: 63 },
  tall: { body: [34, 32, 52, 84], lid: [30, 21, 60, 14], bowY: 21 },
};

function bow(type, y) {
  switch (type) {
    case 'classic_bow':
      return `<path class="rb" d="M58 ${y + 1}L49 ${y + 19}L54.5 ${y + 16}L57 ${y + 22}L62 ${y + 3}Z"/><path class="rb" d="M62 ${y + 1}L71 ${y + 19}L65.5 ${y + 16}L63 ${y + 22}L58 ${y + 3}Z"/>`
        + `<path class="rb" d="M60 ${y}C45 ${y - 21} 30 ${y - 7} 41 ${y + 2}C47 ${y + 6} 55 ${y + 3} 60 ${y}Z"/><path class="rb" d="M60 ${y}C75 ${y - 21} 90 ${y - 7} 79 ${y + 2}C73 ${y + 6} 65 ${y + 3} 60 ${y}Z"/>`
        + `<path class="rb-dark" d="M60 ${y}C52 ${y - 9} 44 ${y - 8} 43 ${y - 1}C49 ${y - 5} 55 ${y - 3} 60 ${y}Z"/><path class="rb-dark" d="M60 ${y}C68 ${y - 9} 76 ${y - 8} 77 ${y - 1}C71 ${y - 5} 65 ${y - 3} 60 ${y}Z"/>`
        + `<ellipse class="rb" cx="60" cy="${y}" rx="5.5" ry="4.5"/>`;
    case 'satin':
      return `<path class="rb" d="M60 ${y}C47 ${y - 13} 33 ${y - 9} 36 ${y + 1}C42 ${y + 5} 53 ${y + 3} 60 ${y}Z"/><path class="rb" d="M60 ${y}C73 ${y - 13} 87 ${y - 9} 84 ${y + 1}C78 ${y + 5} 67 ${y + 3} 60 ${y}Z"/>`
        + `<path class="rb-sheen" d="M58 ${y - 2}C50 ${y - 9} 42 ${y - 8} 40 ${y - 3}"/><path class="rb-sheen" d="M62 ${y - 2}C70 ${y - 9} 78 ${y - 8} 80 ${y - 3}"/>`
        + `<rect class="rb" x="55" y="${y - 4}" width="10" height="8" rx="2"/>`;
    case 'curly':
      return `<path class="rb-curl" d="M60 ${y}c-4 -10 -15 -12 -17 -4c-1 5 5 7 8 3c2 -3 -1 -6 -4 -5"/><path class="rb-curl" d="M60 ${y}c4 -10 15 -12 17 -4c1 5 -5 7 -8 3c-2 -3 1 -6 4 -5"/>`
        + `<path class="rb-curl" d="M60 ${y}c-3 -14 2 -22 8 -20c4 1 3 7 -1 7"/><path class="rb-curl" d="M60 ${y}c-9 3 -20 12 -14 18c3 3 8 0 6 -4"/><path class="rb-curl" d="M60 ${y}c9 3 20 12 14 18c-3 3 -8 0 -6 -4"/>`
        + `<circle class="rb" cx="60" cy="${y}" r="3.5"/>`;
    case 'star_bow': {
      let d = '';
      for (let i = 0; i < 16; i++) {
        const r = i % 2 === 0 ? 13 : 6.5;
        const a = -Math.PI / 2 + (i * Math.PI) / 8;
        d += `${i ? 'L' : 'M'}${f(60 + r * Math.cos(a))} ${f(y - 5 + r * Math.sin(a))}`;
      }
      return `<path class="rb" d="${d}Z"/><circle class="rb-dark" cx="60" cy="${y - 5}" r="5"/><circle class="rb-sheen-dot" cx="58.5" cy="${y - 6.5}" r="1.6"/>`;
    }
    default:
      throw new Error('render: unknown ribbon');
  }
}

const BAND = { classic_bow: 11, satin: 14, curly: 7, star_bow: 9 };

function rectBands(type, s) {
  const [bx, by, bw, bh] = s.body;
  const [, ly] = s.lid;
  const w = BAND[type];
  let out = `<rect class="rb band" x="${f(60 - w / 2)}" y="${ly}" width="${w}" height="${by + bh - ly}"/>`;
  out += `<rect class="rb band" x="${bx}" y="${f(by + bh * 0.42 - w / 2)}" width="${bw}" height="${w}"/>`;
  if (type === 'satin') out += `<rect class="rb-sheen-band" x="${f(60 - w / 2 + 2)}" y="${ly}" width="3" height="${by + bh - ly}"/>`;
  return out;
}

function rectShape(shape, ribbons) {
  const s = RECT_SHAPES[shape];
  const [bx, by, bw, bh] = s.body;
  const [lx, ly, lw, lh] = s.lid;
  let g = `<g class="shape shape-${shape}">`;
  g += `<ellipse class="gift-shadow" cx="60" cy="${by + bh}" rx="${f(bw / 2 + 6)}" ry="4"/>`;
  g += `<rect class="body" x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="2"/>`;
  g += `<rect class="pat" x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="2"/>`;
  g += `<rect class="side-shade" x="${f(bx + bw * 0.74)}" y="${by}" width="${f(bw * 0.26)}" height="${bh}"/>`;
  g += `<rect class="side-light" x="${bx}" y="${by}" width="${f(bw * 0.08)}" height="${bh}"/>`;
  g += `<rect class="lid-cast" x="${bx}" y="${by}" width="${bw}" height="5"/>`;
  g += `<rect class="lid" x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="2.5"/>`;
  g += `<rect class="pat" x="${lx}" y="${ly}" width="${lw}" height="${lh}" rx="2.5"/>`;
  g += `<rect class="side-shade" x="${f(lx + lw * 0.76)}" y="${ly}" width="${f(lw * 0.24)}" height="${lh}" rx="2"/>`;
  for (const r of ribbons) {
    g += `<g class="rib rib-${r}">${rectBands(r, s)}${bow(r, s.bowY)}</g>`;
  }
  g += glints(ly);
  return `${g}</g>`;
}

function roundShape(ribbons) {
  let g = '<g class="shape shape-round">';
  g += '<ellipse class="gift-shadow" cx="60" cy="112" rx="46" ry="5"/>';
  g += '<path class="body" d="M20 56V104A40 10 0 0 0 100 104V56Z"/>';
  g += '<path class="pat" d="M20 56V104A40 10 0 0 0 100 104V56Z"/>';
  g += '<path class="side-shade" d="M82 56V112.4A40 10 0 0 0 100 104V56Z"/>';
  g += '<path class="side-light" d="M20 56V104A40 10 0 0 0 26 109.5V56Z"/>';
  g += '<path class="lid" d="M16 44V55A44 11 0 0 0 104 55V44Z"/>';
  g += '<path class="pat" d="M16 44V55A44 11 0 0 0 104 55V44Z"/>';
  g += '<path class="side-shade" d="M86 44V64A44 11 0 0 0 104 55V44Z"/>';
  g += '<ellipse class="lid-top" cx="60" cy="44" rx="44" ry="11"/>';
  for (const r of ribbons) {
    const w = BAND[r];
    let bands = `<path class="rb band" d="M${f(60 - w / 2)} 54V114H${f(60 + w / 2)}V54Z"/>`;
    bands += `<path class="rb band" d="M${f(60 - w / 2)} 33.2V65.8H${f(60 + w / 2)}V33.2Z"/>`;
    g += `<g class="rib rib-${r}">${bands}${bow(r, 34)}</g>`;
  }
  g += glints(34);
  return `${g}</g>`;
}

function glints(top) {
  const s = (x, y, r) => `M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z`;
  return `<path class="glint g1" d="${s(24, top - 4, 6)}"/><path class="glint g2" d="${s(98, top + 10, 5)}"/><path class="glint g3" d="${s(88, top - 12, 3.5)}"/>`;
}

const ALL_RIBBONS = values(RIBBONS);
const CACHE = new Map();

/**
 * One gift box. With `all: true` every shape and ribbon is drawn and the
 * data attributes choose (used for live previews).
 * @param {{ shape: string, color: string, ribbon: string, pattern: string, all?: boolean, className?: string }} g
 */
export function giftSvg(g) {
  assertOneOf(g.shape, values(SHAPES), 'shape');
  assertOneOf(g.color, values(COLORS), 'color');
  assertOneOf(g.ribbon, values(RIBBONS), 'ribbon');
  assertOneOf(g.pattern, values(PATTERNS), 'pattern');
  const cls = g.className ?? '';
  if (!/^[a-z0-9 -]*$/.test(cls)) throw new Error('bad class');
  const key = g.all ? 'all' : `${g.shape}|${g.ribbon}`;
  let inner = CACHE.get(key);
  if (!inner) {
    if (g.all) inner = Object.keys(RECT_SHAPES).map((s) => rectShape(s, ALL_RIBBONS)).join('') + roundShape(ALL_RIBBONS);
    else inner = g.shape === 'round' ? roundShape([g.ribbon]) : rectShape(g.shape, [g.ribbon]);
    CACHE.set(key, inner);
  }
  return `<svg class="gift ${cls}" viewBox="0 0 120 120" data-shape="${g.shape}" data-color="${g.color}" data-ribbon="${g.ribbon}" data-pattern="${g.pattern}" aria-hidden="true" focusable="false">${inner}</svg>`;
}

/** Shared pattern definitions (once per page that shows gifts). */
export function giftDefs() {
  const pats = (suffix, fill, op) => `
<pattern id="utt-pat-stripes${suffix}" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(40)"><rect width="4" height="10" fill="${fill}" fill-opacity="${op}"/></pattern>
<pattern id="utt-pat-dots${suffix}" width="12" height="12" patternUnits="userSpaceOnUse"><circle cx="3" cy="3" r="2" fill="${fill}" fill-opacity="${op}"/><circle cx="9" cy="9" r="2" fill="${fill}" fill-opacity="${op}"/></pattern>
<pattern id="utt-pat-snowflakes${suffix}" width="22" height="22" patternUnits="userSpaceOnUse"><path d="M6 2v8M2 6h8M3.2 3.2l5.6 5.6M8.8 3.2l-5.6 5.6M17 13v8M13 17h8M14.2 14.2l5.6 5.6M19.8 14.2l-5.6 5.6" stroke="${fill}" stroke-opacity="${op}" stroke-width="1.2" stroke-linecap="round" fill="none"/></pattern>
<pattern id="utt-pat-stars${suffix}" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M5 1.5l1.1 2.4 2.6.3-1.9 1.8.5 2.6L5 7.3 2.7 8.6l.5-2.6L1.3 4.2l2.6-.3z" fill="${fill}" fill-opacity="${op}"/><path d="M15 11.5l1.1 2.4 2.6.3-1.9 1.8.5 2.6-2.3-1.3-2.3 1.3.5-2.6-1.9-1.8 2.6-.3z" fill="${fill}" fill-opacity="${op}"/></pattern>`;
  return `<svg class="svg-defs" width="0" height="0" aria-hidden="true" focusable="false"><defs>${pats('', '#ffffff', 0.34)}${pats('-d', '#10182B', 0.16)}</defs></svg>`;
}
