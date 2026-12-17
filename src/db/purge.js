// Retention purge driver (P4-02). utt.purge_expired() does at most one batch of
// each kind of data per call, so no single statement can run into the
// statement timeout however much has expired. This repeats it until nothing is
// left or the time budget is spent; the next run carries on where it stopped.

/**
 * @param {(sql: string, params: unknown[]) => Promise<{ rows: any[] }>} query
 * @param {{ budgetMs?: number, batch?: number, maxCalls?: number }} [opts]
 * @returns {Promise<{ done: boolean, calls: number, totals: Record<string, number> }>}
 */
export async function runPurge(query, { budgetMs = 8000, batch = 2000, maxCalls = 10000 } = {}) {
  const started = Date.now();
  /** @type {Record<string, number>} */
  const totals = {};
  let calls = 0;
  let more = true;
  while (more && calls < maxCalls) {
    const { rows } = await query('SELECT utt.purge_expired($1) AS out', [batch]);
    calls += 1;
    const out = rows[0].out;
    more = out.more === true;
    for (const [k, v] of Object.entries(out)) if (typeof v === 'number') totals[k] = (totals[k] ?? 0) + v;
    if (Date.now() - started >= budgetMs) break;
  }
  return { done: !more, calls, totals };
}
