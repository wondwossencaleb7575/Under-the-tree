/** Round to 1 decimal for compact SVG. @param {number} n */
export const f = (n) => Math.round(n * 10) / 10;

/** Deterministic PRNG (mulberry32) so drawings are identical on every render. @param {number} seed */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Renderers only accept known enum values; anything else is a bug. */
export function assertOneOf(value, allowed, name) {
  if (!allowed.includes(value)) throw new Error(`render: unknown ${name}`);
}
