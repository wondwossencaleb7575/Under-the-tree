// Browser tests for Christmas morning (Phase 4): the countdown only informs,
// the server decides; a wrong phone clock reveals nothing; the owner can
// unwrap gifts and read the memory book on a phone-sized screen.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startTestApp } from '../helpers/app.js';
import { client, createTree, placeGift } from '../helpers/http.js';

const BROWSER = process.env.E2E_BROWSER ?? 'chromium';
const ADDIS = '2026-12-24T21:00:00Z';
const MSG = 'E2E-REVEAL-CANARY-7718';
let t;
let browser;
let owner; // { c, slug, treeId } created over HTTP; c holds the session cookie

before(async () => {
  t = await startTestApp();
  const pw = await import('playwright');
  browser = await pw[BROWSER].launch();
  await t.db.setNow('2026-12-17T12:00:00Z');
  const c = client(t.base);
  owner = { c, ...(await createTree(t, c)) };
  await placeGift(t, client(t.base), owner.slug, { message: MSG, sender_mode: 'signed', sender_name: 'Mimi' });
  await placeGift(t, client(t.base), owner.slug, { message: `${MSG} anonymous`, shape: 'round', wrapping_color: 'gold' });
});
after(async () => {
  await browser?.close();
  await t?.stop();
});

async function newPage({ asOwner = false, ...opts } = {}) {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-test-ip': `198.19.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, ...opts });
  if (asOwner) {
    await ctx.addCookies([...owner.c.jar].map(([name, value]) => ({ name, value, url: t.base })));
  }
  const page = await ctx.newPage();
  const problems = [];
  // the sealed page is a deliberate 403: the browser logs that, and it is not a problem
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 403/.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  return { ctx, page, problems };
}

test('at zero the countdown asks the server, and keeps the gifts sealed until the SERVER reaches the reveal', async () => {
  await t.db.setNow(new Date(Date.parse(ADDIS) - 3000).toISOString());
  const { ctx, page, problems } = await newPage();
  await page.goto(`${t.base}/tree/${owner.slug}`);
  assert.match(await page.textContent('[data-cd="seconds"]'), /^0[123]$/);
  // the client reaches zero, but the (frozen) server clock is still 3 s early
  const statusCalls = [];
  page.on('request', (r) => { if (r.url().endsWith(`/api/trees/${owner.slug}`)) statusCalls.push(Date.now()); });
  await page.waitForTimeout(4500);
  assert.ok(statusCalls.length >= 1, 'asked the server at zero');
  assert.equal(await page.locator('text=These gifts are ready').count(), 0, 'nothing shown as revealed');
  assert.equal(await page.locator('.countdown-units').isVisible(), true, 'countdown resynced to the server clock');
  const secs = Number(await page.textContent('[data-cd="seconds"]'));
  assert.ok(secs >= 0 && secs <= 3, `never negative: ${secs}`);
  // the server reaches the reveal: the next check reloads into the revealed page
  await t.db.setNow(ADDIS);
  await page.waitForSelector('text=These gifts are ready', { timeout: 15_000 });
  assert.equal(await page.locator('[data-countdown]').count(), 0);
  assert.deepEqual(problems, []);
  await ctx.close();
  await t.db.setNow('2026-12-17T12:00:00Z');
});

test('a phone clock set to next year reveals nothing: the countdown follows the server clock', async () => {
  // 30 s past the hour, so the expected value isn't on a boundary: at exactly
  // 7 d 9 h, a browser that ticks at once (WebKit) rightly shows 8 h 59 m 59 s
  await t.db.setNow('2026-12-17T12:00:30Z');
  const { ctx, page, problems } = await newPage({ asOwner: true });
  await page.clock.install({ time: new Date('2027-06-01T00:00:00Z') });
  await page.goto(`${t.base}/my-tree`);
  // 2026-12-17 12:00:30 UTC to 2026-12-24 21:00 UTC (Addis midnight) is 7 d 8 h 59 m 30 s
  assert.equal(await page.textContent('[data-cd="days"]'), '7');
  assert.equal(await page.textContent('[data-cd="hours"]'), '08');
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('[data-cd-done]').isVisible(), false);
  // and asking for the gifts directly is refused by the server
  const res = await page.goto(`${t.base}/my-tree/open`);
  assert.equal(res.status(), 403);
  assert.ok(!(await page.content()).includes(MSG));
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('a phone clock set a year BACK, after the reveal: the server still opens the gifts; the countdown never hides them', async () => {
  await t.db.setNow('2026-12-25T08:00:00Z');
  const { ctx, page, problems } = await newPage({ asOwner: true, viewport: { width: 390, height: 844 } });
  await page.clock.install({ time: new Date('2025-12-01T00:00:00Z') });
  await page.goto(`${t.base}/my-tree`);
  // the server says Christmas has come: no countdown is drawn, the gifts are offered
  assert.equal(await page.locator('[data-countdown]').count(), 0);
  assert.equal(await page.locator('a:has-text("Open your gifts"), a:has-text("See your gifts")').count(), 1);
  const res = await page.goto(`${t.base}/my-tree/open`);
  assert.equal(res.status(), 200);
  // and on a visitor's page the old phone clock does not bring a countdown back
  await page.goto(`${t.base}/tree/${owner.slug}`);
  assert.equal(await page.locator('[data-countdown]').count(), 0);
  assert.ok(!(await page.content()).includes(MSG), 'a visitor page never shows the message');
  assert.deepEqual(problems, []);
  await ctx.close();
  await t.db.setNow('2026-12-17T12:00:00Z');
});

test('a phone clock set back, before the reveal: the countdown still counts to the SERVER\'s Christmas', async () => {
  await t.db.setNow('2026-12-24T20:00:30Z'); // 59 m 30 s before midnight in Addis Ababa
  const { ctx, page, problems } = await newPage();
  await page.clock.install({ time: new Date('2025-06-01T00:00:00Z') });
  await page.goto(`${t.base}/tree/${owner.slug}`);
  assert.equal(await page.textContent('[data-cd="days"]'), '0');
  assert.equal(await page.textContent('[data-cd="hours"]'), '00');
  assert.equal(await page.textContent('[data-cd="minutes"]'), '59');
  assert.ok(!(await page.content()).includes(MSG));
  assert.deepEqual(problems, []);
  await ctx.close();
  await t.db.setNow('2026-12-17T12:00:00Z');
});

test('the sealed page moves on to the gifts by itself once the server reaches the reveal', async () => {
  await t.db.setNow(new Date(Date.parse(ADDIS) - 2000).toISOString());
  const { ctx, page, problems } = await newPage({ asOwner: true });
  const res = await page.goto(`${t.base}/my-tree/open`);
  assert.equal(res.status(), 403);
  await page.waitForTimeout(500);
  await t.db.setNow(ADDIS);
  await page.waitForSelector('text=your gifts are here', { timeout: 15_000 });
  assert.equal(new URL(page.url()).pathname, '/my-tree/open');
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('Christmas morning on a phone: open a gift, read it, find it in the memory book; nothing overflows', async () => {
  await t.db.setNow('2026-12-25T07:00:00Z');
  const { ctx, page, problems } = await newPage({ asOwner: true, viewport: { width: 390, height: 844 } });
  await page.goto(`${t.base}/my-tree`);
  await page.click('a:has-text("Open your gifts")');
  await page.waitForURL(/\/my-tree\/open$/);
  assert.ok(!(await page.content()).includes(MSG), 'the list shows wrapping only');
  const boxes = page.locator('.open-box');
  assert.equal(await boxes.count(), 2);
  await boxes.first().click();
  assert.ok(!(await page.content()).includes(MSG), 'a wrapped gift shows wrapping only');
  await page.click('button:has-text("Unwrap this gift")');
  await page.waitForSelector('.gift-message');
  const text = await page.textContent('.gift-message');
  assert.ok(text.startsWith(MSG));
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.ok(fits, 'no sideways scrolling on the gift page');
  await page.click('a:has-text("Memory book")');
  await page.waitForURL(/\/my-tree\/memories$/);
  assert.equal(await page.locator('.memory').count(), 1);
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)), 'no sideways scrolling in the memory book');
  assert.deepEqual(problems, []);
  await ctx.close();
});
