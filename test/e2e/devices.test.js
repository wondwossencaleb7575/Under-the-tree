// Phase 6 device sweep: every public, owner and reveal page at six screen
// sizes (small, standard and large phone, tablet, laptop, desktop), before
// and after the reveal. On each page: no sideways scrolling, every visible
// control inside the screen and not covered by another element, no console
// error, no failed request, and no unexpected error response.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startTestApp } from '../helpers/app.js';
import { client, createTree, placeGift } from '../helpers/http.js';

const BROWSER = process.env.E2E_BROWSER ?? 'chromium';
const DEVICES = [
  ['small phone', 320, 568],
  ['standard phone', 390, 844],
  ['large phone', 430, 932],
  ['tablet', 768, 1024],
  ['laptop', 1366, 768],
  ['desktop', 1920, 1080],
];
let t;
let browser;
let owner;
let giftId;

before(async () => {
  t = await startTestApp();
  const pw = await import('playwright');
  browser = await pw[BROWSER].launch();
  await t.db.setNow('2026-12-31T10:00:00Z');
  const c = client(t.base);
  owner = { c, ...(await createTree(t, c, { display_name: 'Abebech Woldemariam', greeting: 'A long greeting to check wrapping on narrow screens: Merry Christmas to all of you!' })) };
  await placeGift(t, client(t.base), owner.slug, { message: 'Device sweep gift with a fairly long line of text that must wrap cleanly on every screen size we test.', sender_mode: 'signed', sender_name: 'Tsion' });
  await placeGift(t, client(t.base), owner.slug, { message: 'Anonymous device sweep gift', shape: 'tall', wrapping_color: 'purple' });
  giftId = (await t.db.su.query('SELECT id FROM utt.gifts WHERE tree_id = $1 ORDER BY id LIMIT 1', [owner.treeId])).rows[0].id;
});
after(async () => {
  await browser?.close();
  await t?.db.setNow(null);
  await t?.stop();
});

/** Problems on the current page: overflow, off-screen or covered controls. */
async function layoutProblems(page) {
  return page.evaluate(() => {
    const out = [];
    const root = document.documentElement;
    if (root.scrollWidth > innerWidth) out.push(`page scrolls sideways (${root.scrollWidth} > ${innerWidth})`);
    const controls = [...document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary')]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        // radio and checkbox inputs are drawn by their labels; screen-reader-only text is intentionally clipped
        return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.opacity !== '0'
          && !el.closest('.sr-only, .skip-link, [aria-hidden="true"]') // honeypot and screen-reader-only items are hidden on purpose
          && !(el.closest('details:not([open])') && !el.closest('summary')); // inside a closed disclosure: not shown
      });
    for (const el of controls) {
      if (el.closest('.table-wrap')) continue; // tables scroll inside their own region
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); // the site scrolls smoothly; measure after an instant jump
      const r = el.getBoundingClientRect();
      const name = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} "${(el.textContent || el.getAttribute('aria-label') || el.name || '').trim().slice(0, 30)}"`;
      if (r.left < -1 || r.right > innerWidth + 1) { out.push(`${name} is off-screen (${Math.round(r.left)}..${Math.round(r.right)})`); continue; }
      const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
      const y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
      const hit = document.elementFromPoint(x, y);
      const label = el.id ? document.querySelector(`label[for="${el.id}"]`) : null;
      const ok = hit && (hit === el || el.contains(hit) || hit.contains(el) || (label && (label === hit || label.contains(hit))) || hit.closest('label')?.contains(el));
      if (!ok) out.push(`${name} is covered by ${hit ? `${hit.tagName.toLowerCase()}.${hit.className}` : 'nothing'}`);
    }
    // text that must stay inside its box: the countdown labels and numbers
    for (const el of document.querySelectorAll('.cd-name, .cd-num')) {
      const r = el.getBoundingClientRect();
      const box = el.closest('.cd-unit').getBoundingClientRect();
      if (r.left < box.left - 0.5 || r.right > box.right + 0.5) out.push(`countdown "${el.textContent.trim()}" spills out of its box (${Math.round(r.width)}px in ${Math.round(box.width)}px)`);
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    return out;
  });
}

async function sweep(pages, expectStatus) {
  const failures = [];
  for (const [device, width, height] of DEVICES) {
    const ctx = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { 'x-test-ip': `198.18.200.${width % 250}` } });
    await ctx.addCookies([...owner.c.jar].map(([name, value]) => ({ name, value, url: t.base })));
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (403|404)/.test(m.text())) errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    // a request the browser itself cancels because the test moved to the next page is not a fault
    // (Firefox: NS_BINDING_ABORTED, Chromium: net::ERR_ABORTED, WebKit: cancelled); broken files
    // still show up as error responses below
    page.on('requestfailed', (r) => {
      const why = r.failure()?.errorText ?? '';
      if (!/NS_BINDING_ABORTED|ERR_ABORTED|cancelled/i.test(why)) errors.push(`failed request ${r.url()} ${why}`);
    });
    page.on('response', (r) => { if (r.status() >= 400 && r.request().resourceType() !== 'document') errors.push(`${r.status()} for ${r.url()}`); });
    for (const p of pages) {
      const res = await page.goto(t.base + p);
      const want = expectStatus[p] ?? 200;
      if (res.status() !== want) failures.push(`${device} ${p}: status ${res.status()}, expected ${want}`);
      for (const problem of await layoutProblems(page)) failures.push(`${device} (${width}×${height}) ${p}: ${problem}`);
    }
    for (const e of errors) failures.push(`${device}: ${e}`);
    await ctx.close();
  }
  return failures;
}

test('six screen sizes, before the reveal: public, sender and owner pages', async () => {
  const pages = ['/', '/create', `/tree/${owner.slug}`, `/send/${owner.slug}`, `/send/${owner.slug}/placed?box=tall.blue.curly.stars`,
    '/my-tree', '/my-tree/open', '/my-tree/delete', '/recover', '/privacy', '/terms', '/safety', '/help', `/tree/${owner.slug}/report`, '/no-such-page'];
  const failures = await sweep(pages, { '/my-tree/open': 403, '/no-such-page': 404 });
  assert.deepEqual(failures, []);
});

test('six screen sizes, after the reveal: the gift list, a gift and the memory book', async () => {
  await t.db.setNow('2027-01-07T08:00:00Z');
  // open one gift through the real endpoint so the memory book has an entry
  const { mint } = await import('../helpers/http.js');
  assert.equal((await owner.c.post(`/my-tree/open/${giftId}`, { form: { form_token: mint(t.config, 'open', owner.treeId) } })).status, 303);
  const failures = await sweep(['/my-tree', '/my-tree/open', `/my-tree/open/${giftId}`, '/my-tree/memories', `/tree/${owner.slug}`], {});
  assert.deepEqual(failures, []);
  await t.db.setNow('2026-12-31T10:00:00Z');
});
