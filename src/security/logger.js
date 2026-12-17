// Structured JSON logs. The logger only writes fields from an allowlist, so
// bodies, cookies, recovery keys, messages, names and raw IPs cannot end up
// in logs even by mistake. Values are truncated.

const ALLOWED = new Set([
  'event', 'reqId', 'method', 'route', 'status', 'ms', 'ipTag', 'code', 'reason', 'limit', 'errName', 'errCode', 'detail',
]);

/** @type {(line: string) => void} */
let sink = (line) => process.stdout.write(`${line}\n`);

/** Tests capture log lines through this. @param {(line: string) => void} fn */
export function setLogSink(fn) {
  sink = fn;
}

/** @param {'info'|'warn'|'error'} level @param {Record<string, unknown>} fields */
export function log(level, fields) {
  /** @type {Record<string, unknown>} */
  const out = { t: new Date().toISOString(), level };
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED.has(k) || v === undefined) continue;
    out[k] = typeof v === 'string' ? v.slice(0, 120) : typeof v === 'number' || typeof v === 'boolean' ? v : String(v).slice(0, 120);
  }
  sink(JSON.stringify(out));
}

/** Route pattern, never the raw URL (query strings could carry anything). @param {import('express').Request} req */
export function routePattern(req) {
  const r = /** @type {any} */ (req).route;
  return r?.path ? `${req.baseUrl}${typeof r.path === 'string' ? r.path : '[pattern]'}` : 'unmatched';
}
