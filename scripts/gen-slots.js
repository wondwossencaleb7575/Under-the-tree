// Generates the 48 gift-slot positions under the tree and writes them into
// public/css/app.css (between the markers). Slot 0 is front and centre; later
// slots spread outwards and backwards, so a few gifts already look full.
// x: % from the left of the stage, y: % from the bottom, s: scale, z: layer.
import { readFileSync, writeFileSync } from 'node:fs';

const ROWS = {
  A: { y: 1, s: 1, z: 60 },
  B: { y: 5, s: 0.9, z: 50 },
  C: { y: 9, s: 0.8, z: 40 },
  D: { y: 12.5, s: 0.74, z: 16 },
  E: { y: 15.5, s: 0.68, z: 14 },
  F: { y: 18.5, s: 0.62, z: 12 },
};
// [row, x] in fill order
const ORDER = [
  ['A', 50], ['A', 37], ['A', 63], ['B', 43.5], ['B', 56.5], ['C', 50],
  ['A', 24], ['A', 76], ['B', 30.5], ['B', 69.5], ['C', 38], ['C', 62],
  ['D', 26], ['D', 74], ['A', 11.5], ['A', 88.5], ['B', 18], ['B', 82],
  ['C', 26.5], ['C', 73.5], ['D', 15], ['D', 85], ['E', 22], ['E', 78],
  ['B', 7], ['B', 93], ['C', 15], ['C', 85], ['E', 11], ['E', 89],
  ['F', 17], ['F', 83], ['D', 6], ['D', 94], ['F', 27], ['F', 73],
  ['C', 6], ['C', 94], ['E', 30], ['E', 70], ['F', 8], ['F', 92],
  ['A', 31], ['A', 69], ['B', 37], ['B', 63], ['A', 44], ['A', 56],
];
if (ORDER.length !== 48) throw new Error(`expected 48 slots, got ${ORDER.length}`);
const seen = new Set();
const lines = ORDER.map(([row, x], i) => {
  const key = `${row}${x}`;
  if (seen.has(key)) throw new Error(`duplicate slot ${key}`);
  seen.add(key);
  const r = ROWS[row];
  // later slots in the same row sit slightly in front of earlier ones
  return `.slot-${i} { --x: ${x}; --y: ${r.y}; --s: ${r.s}; --z: ${r.z + (i % 5)}; animation-delay: ${(i % 12) * 40}ms; }`;
});
const START = '/* slots:start */';
const END = '/* slots:end */';
const path = new URL('../public/css/app.css', import.meta.url);
let css = readFileSync(path, 'utf8');
const block = `${START}\n${lines.join('\n')}\n${END}\n`;
if (css.includes(START)) css = css.replace(new RegExp(`${START.replace(/[*/]/g, '\\$&')}[\\s\\S]*?${END.replace(/[*/]/g, '\\$&')}\\n?`), block);
else css += block;
writeFileSync(path, css);
process.stdout.write(`wrote ${lines.length} slots\n`);
