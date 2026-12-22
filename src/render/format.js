// Display helpers: timezone list for the picker, and date formatting.

const REVEAL_PROBE = new Date('2027-01-06T12:00:00Z');

/** "UTC+03:00" style offset of a zone on the eve of Genna 2027. @param {string} tz */
export function offsetLabel(tz) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
      .formatToParts(REVEAL_PROBE).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
    return part === 'GMT' ? 'UTC+00:00' : part.replace('GMT', 'UTC');
  } catch {
    return '';
  }
}

/** @type {null | { key: number, groups: { region: string, zones: { value: string, label: string }[] }[] }} */
let cache = null;

/**
 * Zones allowed by the database AND known to Node's Intl, grouped by region.
 * @param {Set<string>} allowed
 */
export function timezoneGroups(allowed) {
  if (cache && cache.key === allowed.size) return cache.groups;
  const zones = Intl.supportedValuesOf('timeZone').filter((z) => allowed.has(z));
  if (allowed.has('UTC') && !zones.includes('UTC')) zones.push('UTC');
  /** @type {Map<string, { value: string, label: string }[]>} */
  const byRegion = new Map();
  for (const z of zones.sort()) {
    const region = z.includes('/') ? z.split('/')[0] : 'Other';
    const city = z.includes('/') ? z.split('/').slice(1).join(' / ').replaceAll('_', ' ') : z;
    if (!byRegion.has(region)) byRegion.set(region, []);
    byRegion.get(region)?.push({ value: z, label: `${city} (${offsetLabel(z)})` });
  }
  const groups = [...byRegion.entries()].map(([region, list]) => ({ region, zones: list }));
  cache = { key: allowed.size, groups };
  return groups;
}

/** @param {Date} d @param {string} tz */
export function formatDateTime(d, tz) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' }).format(d);
}

/** @param {number} n */
export const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
