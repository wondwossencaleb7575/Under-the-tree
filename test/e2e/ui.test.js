// Browser tests (Chromium here; Firefox and WebKit in CI). They drive the real
// app against a throwaway database and inspect real network responses.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { startTestApp } from '../helpers/app.js';
import { client, createTree, placeGift } from '../helpers/http.js';

const BROWSER = process.env.E2E_BROWSER ?? 'chromium';
// Clipboard permissions and isMobile are Chromium-only Playwright features.
const CHROMIUM = BROWSER === 'chromium';
const MSG = 'E2E-CANARY-MESSAGE-5521';
const NAME = 'E2E-CANARY-NAME-8830';
let t;
let browser;
let shared; // a tree with gifts, made over HTTP

before(async () => {
  t = await startTestApp();
  const pw = await import('playwright');
  browser = await pw[BROWSER].launch();
  shared = await createTree(t, client(t.base));
  await placeGift(t, client(t.base), shared.slug, { message: MSG, sender_mode: 'signed', sender_name: NAME });
  await placeGift(t, client(t.base), shared.slug, { message: `${MSG} two`, shape: 'round', wrapping_color: 'gold', ribbon: 'star_bow', pattern: 'dots' });
});
after(async () => {
  await browser?.close();
  await t?.stop();
});

/**
 * Clicks a submit button and waits for the page it leads to. Waiting for the
 * URL is not enough when a form posts back to its own URL (create, report, a
 * refused gift): the old page already matches, so WebKit could read it before
 * the new one arrived (the CI failures fixed in Phase 6).
 */
async function submitAndLoad(page, selector) {
  await Promise.all([page.waitForEvent('load'), page.click(selector)]);
}

/** New page with a fixed test IP (the app trusts x-test-ip in tests only) and console capture. */
async function newPage(opts = {}) {
  const ctx = await browser.newContext({ extraHTTPHeaders: { 'x-test-ip': `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, ...opts });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  return { ctx, page, problems };
}

test('full journey in a phone-sized browser: create, preview matches saved tree, share, gift, count', async () => {
  const { ctx, page, problems } = await newPage({ viewport: { width: 390, height: 844 }, ...(CHROMIUM ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}) });
  await page.goto(`${t.base}/create`);
  await page.fill('#display_name', 'Meron');
  await page.fill('#greeting', 'Leave me a note!');
  assert.equal(await page.textContent('[data-preview-out="name"]'), 'Meron', 'name preview updates live');
  await page.click('label:has-text("Fantasy Christmas")');
  await page.click('label:has-text("Magical night sky")');
  await page.click('summary');
  await page.click('label:has-text("Twinkling")');
  await page.click('label:has-text("Frosted glass")');
  await page.click('label:has-text("Snowflake")');
  await page.click('label:has-text("Snow flurry")');
  await page.click('label:has-text("Simple wrapping")');
  await page.selectOption('#timezone', 'Asia/Tokyo');
  const preview = await page.evaluate(() => {
    const s = document.querySelector('.scene--preview');
    const tr = s.querySelector('.tree-art');
    return { bg: s.dataset.bg, snow: s.dataset.snow, decor: s.dataset.decor, theme: tr.dataset.theme, lights: tr.dataset.lights, ornaments: tr.dataset.ornaments, topper: tr.dataset.topper };
  });
  assert.deepEqual(preview, { bg: 'night_sky', snow: 'flurry', decor: 'plain', theme: 'fantasy', lights: 'twinkle', ornaments: 'frosted', topper: 'snowflake' });
  await page.waitForTimeout(1100);
  await submitAndLoad(page, 'button:has-text("Create My Tree")');
  assert.equal((await page.textContent('h1')).trim(), 'Your Christmas tree is ready!');
  const key = (await page.textContent('[data-recovery-key]')).trim();
  assert.match(key, /^UTT1(-[0-9A-Z]{4}){8}$/);
  await page.click('button:has-text("Copy key")');
  if (CHROMIUM) assert.equal(await page.evaluate(() => navigator.clipboard.readText()), key);
  const link = await page.inputValue('[data-copy-source]');
  assert.match(link, /\/tree\/[0-9a-z]{12}$/);
  assert.ok(!link.includes(key.slice(5, 9)));
  await page.click('button:has-text("Copy link")');
  if (CHROMIUM) {
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link);
    assert.match(await page.textContent('.share [data-copy-status]'), /Link copied/);
  } else {
    assert.match(await page.textContent('.share [data-copy-status]'), /copied|copy/i);
  }
  const wa = await page.getAttribute('.btn-whatsapp', 'href');
  assert.equal(decodeURIComponent(wa.replace('https://wa.me/?text=', '')), `I made a Christmas tree! Leave me a little gift under it. I'll open it on Genna, 7 January. 🎄 ${link}`);
  const qr = await page.request.get(`${link.replace(/^https?:\/\/[^/]+/, t.base)}/qr.svg`);
  assert.equal(qr.status(), 200);
  assert.match(qr.headers()['content-type'], /image\/svg\+xml/);

  await page.check('input[name="saved"]');
  await page.click('button:has-text("Continue to my tree")');
  await page.waitForURL(/\/my-tree\?n=keysaved$/);

  // The saved tree is drawn exactly like the preview was.
  const slug = link.split('/').pop();
  await page.goto(`${t.base}/tree/${slug}`);
  const saved = await page.evaluate(() => {
    const s = document.querySelector('.scene');
    const tr = s.querySelector('.tree-art');
    return { bg: s.dataset.bg, snow: s.dataset.snow, decor: s.dataset.decor, theme: tr.dataset.theme, lights: tr.dataset.lights, ornaments: tr.dataset.ornaments, topper: tr.dataset.topper };
  });
  assert.deepEqual(saved, preview);
  assert.equal((await page.textContent('.tree-title')).trim(), "Meron's Christmas tree");
  assert.match(await page.textContent('[data-gift-count]'), /0\s+sealed gifts/);

  // A visitor leaves a signed gift.
  const v = await newPage({ viewport: { width: 360, height: 740 } });
  await v.page.goto(`${t.base}/tree/${slug}`);
  await v.page.click('text=Leave a Gift');
  await v.page.fill('#message', 'Merry Christmas from me');
  assert.equal((await v.page.textContent('#message-counter')).trim(), '23 / 1,000');
  await v.page.check('input[value="signed"]');
  await v.page.fill('#sender_name', 'Kidus');
  await v.page.click('label:has-text("Thank You")');
  await v.page.click('.choices--shape label:has-text("Rectangle")');
  await v.page.click('.choices--color label:has-text("Pink")');
  await v.page.click('.choices--ribbon label:has-text("Satin band")');
  await v.page.click('.choices--pattern label:has-text("Stripes")');
  const box = await v.page.evaluate(() => ({ ...document.querySelector('.gift-preview').dataset }));
  assert.deepEqual(box, { shape: 'rectangle', color: 'pink', ribbon: 'satin', pattern: 'stripes' });
  await v.page.waitForTimeout(1100);
  await v.page.click('button:has-text("Place Gift")');
  await v.page.waitForURL(/\/placed\?box=rectangle\.pink\.satin\.stripes$/);
  assert.equal((await v.page.textContent('h1')).trim(), "Your gift is under the tree. They'll open it on Genna, 7 January.");
  await v.page.click("text=Back to Meron's tree");
  await v.page.waitForURL(`${t.base}/tree/${slug}`);
  assert.match(await v.page.textContent('[data-gift-count]'), /1\s+sealed gift\b/);
  const onTree = await v.page.evaluate(() => ({ ...document.querySelector('.slot .gift').dataset }));
  assert.deepEqual(onTree, box);
  // Data persists after a refresh.
  await v.page.reload();
  assert.match(await v.page.textContent('[data-gift-count]'), /1\s+sealed gift\b/);
  assert.deepEqual(problems, []);
  assert.deepEqual(v.problems, []);
  await v.ctx.close();
  await ctx.close();
});

test('network inspection: nothing a visitor downloads contains gift content', async () => {
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 } });
  const bodies = [];
  page.on('response', async (r) => {
    try { bodies.push({ url: r.url(), body: (await r.body()).toString('utf8') }); } catch { /* redirects have no body */ }
  });
  for (const p of [`/tree/${shared.slug}`, `/send/${shared.slug}`, `/api/trees/${shared.slug}`, `/send/${shared.slug}/placed?box=square.red.satin.none`]) {
    await page.goto(t.base + p, { waitUntil: 'networkidle' });
  }
  assert.ok(bodies.length >= 8, `captured ${bodies.length} responses`);
  for (const b of bodies) {
    assert.ok(!b.body.includes(MSG), `message leaked in ${b.url}`);
    assert.ok(!b.body.includes(NAME), `name leaked in ${b.url}`);
    assert.ok(!b.body.includes(shared.key), `key leaked in ${b.url}`);
  }
  assert.ok(bodies.every((b) => b.url.startsWith(t.base)), 'no third-party requests');
  await ctx.close();
});

const WIDTHS = [360, 390, 414, 768, 1280];
test('no horizontal scrolling at common widths, on every page', async () => {
  const owner = await newPage();
  // become the owner of the shared tree on this context via recovery
  await owner.page.goto(`${t.base}/recover`);
  await owner.page.fill('#recovery_key', shared.key);
  await owner.page.waitForTimeout(1100);
  await owner.page.click('button:has-text("Recover my tree")');
  await owner.page.waitForURL(/\/my-tree/);
  const pages = ['/', '/create', `/tree/${shared.slug}`, `/send/${shared.slug}`, `/send/${shared.slug}/placed?box=tall.blue.curly.stars`, '/my-tree', '/my-tree/delete', '/recover', '/privacy', '/terms', '/safety', '/nope'];
  for (const w of WIDTHS) {
    await owner.page.setViewportSize({ width: w, height: 800 });
    for (const p of pages) {
      await owner.page.goto(t.base + p);
      const [sw, iw] = await owner.page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      assert.ok(sw <= iw, `${p} at ${w}px scrolls sideways (${sw} > ${iw})`);
    }
  }
  assert.deepEqual(owner.problems.filter((p) => !p.includes('404')), [], 'no console or CSP errors');
  await owner.ctx.close();
});

test('touch targets: buttons, links in nav and choices are at least 44px tall on a phone', async () => {
  const { ctx, page } = await newPage({ viewport: { width: 360, height: 740 }, hasTouch: true, ...(BROWSER === 'firefox' ? {} : { isMobile: true }) });
  for (const p of [`/send/${shared.slug}`, '/create', `/tree/${shared.slug}`]) {
    await page.goto(t.base + p);
    const small = await page.evaluate(() => Array.from(document.querySelectorAll('.btn, .choice-face, .site-nav a, .footer-nav a, .input'))
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({ cls: el.className, h: el.getBoundingClientRect().height }))
      .filter((x) => x.h < 44));
    assert.deepEqual(small, [], `${p}: small targets`);
  }
  await ctx.close();
});

test('keyboard: skip link, visible focus, radio groups work with arrow keys', async () => {
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${t.base}/send/${shared.slug}`);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.className), 'skip-link');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => location.hash === '#main');
  await page.focus('input[name="category"][value="appreciation"]');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => document.querySelector('input[name="category"]:checked').value), 'memory');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement.nextElementSibling).outlineStyle);
  assert.notEqual(outline, 'none', 'focused choice shows a focus ring');
  await page.focus('#message');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'message');
  const btnOutline = await page.evaluate(() => {
    const b = document.querySelector('button[type="submit"]');
    b.focus();
    return getComputedStyle(b).outlineStyle;
  });
  assert.notEqual(btnOutline, 'none');
  await ctx.close();
});

test('form labels: every visible field has an accessible name', async () => {
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 } });
  for (const p of ['/create', `/send/${shared.slug}`, '/recover']) {
    await page.goto(t.base + p);
    const unnamed = await page.evaluate(() => Array.from(document.querySelectorAll('input:not([type=hidden]), select, textarea'))
      .filter((el) => !el.closest('.hp'))
      .filter((el) => !(el.labels && el.labels.length) && !el.getAttribute('aria-label'))
      .map((el) => el.name));
    assert.deepEqual(unnamed, [], p);
  }
  await ctx.close();
});

test('front-end validation stops an empty gift before it is sent, and explains why', async () => {
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`${t.base}/send/${shared.slug}`);
  let posts = 0;
  page.on('request', (r) => { if (r.method() === 'POST') posts++; });
  await page.click('button:has-text("Place Gift")');
  assert.equal(posts, 0);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'message');
  assert.match(await page.textContent('#js-err-message'), /write a message/);
  assert.equal(await page.getAttribute('#message', 'aria-invalid'), 'true');
  await ctx.close();
});

test('choosing "anonymous" means the typed name is not even sent', async () => {
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`${t.base}/send/${shared.slug}`);
  await page.fill('#message', 'from someone');
  await page.check('input[value="signed"]');
  await page.fill('#sender_name', 'Typed Then Changed');
  await page.check('input[value="anonymous"]');
  await page.waitForTimeout(1100);
  const [req] = await Promise.all([page.waitForRequest((r) => r.method() === 'POST'), page.click('button:has-text("Place Gift")')]);
  assert.ok(!req.postData().includes('Typed'), 'name not in the request body');
  assert.match(req.postData(), /sender_mode=anonymous/);
  await page.waitForURL(/placed/);
  await ctx.close();
});

test('double-clicking "Place Gift" places one gift', async () => {
  const s = await createTree(t, client(t.base));
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`${t.base}/send/${s.slug}`);
  await page.fill('#message', 'double');
  await page.check('input[value="anonymous"]');
  await page.waitForTimeout(1100);
  await page.dblclick('button:has-text("Place Gift")');
  await page.waitForURL(/placed/);
  const n = (await client(t.base).get(`/api/trees/${s.slug}`)).json().giftCount;
  assert.equal(n, 1);
  await ctx.close();
});

test('works without JavaScript: create a tree and leave a gift', async () => {
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });
  await page.goto(`${t.base}/create`);
  await page.fill('#display_name', 'NoScript');
  await page.selectOption('#timezone', 'Europe/London');
  await page.waitForTimeout(1100);
  await submitAndLoad(page, 'button:has-text("Create My Tree")');
  assert.equal((await page.textContent('h1')).trim(), 'Your Christmas tree is ready!');
  const link = await page.inputValue('[data-copy-source]');
  const v = await newPage({ javaScriptEnabled: false });
  await v.page.goto(`${link.replace(/^https?:\/\/[^/]+/, t.base).replace('/tree/', '/send/')}`);
  await v.page.fill('#message', 'no js gift');
  await v.page.check('input[value="anonymous"]');
  await v.page.waitForTimeout(1100);
  await v.page.click('button:has-text("Place Gift")');
  await v.page.waitForURL(/placed/);
  await v.ctx.close();
  await ctx.close();
});

test('reduced motion: animations and falling snow are switched off', async () => {
  const { ctx, page } = await newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await page.goto(`${t.base}/`);
  const anim = await page.evaluate(() => ['.scene .slot', '.tree-art .light', '.hero-copy .display'].map((s) => getComputedStyle(document.querySelector(s)).animationName));
  assert.deepEqual(anim, ['none', 'none', 'none']);
  const moving = await page.evaluate(async () => {
    const c = document.querySelector('canvas.snowfall');
    const a = c.toDataURL();
    await new Promise((r) => setTimeout(r, 400));
    return a !== c.toDataURL();
  });
  assert.equal(moving, false);
  await ctx.close();
});

test('many gifts: the page draws at most 48 boxes, stays small and shows "+N more"', async () => {
  const s = await createTree(t, client(t.base));
  await t.db.su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, pattern, request_hash, abuse_ref)
    SELECT $1, gen_random_uuid(), $2, true, 'wish', (ARRAY['square','rectangle','tall','round'])[1 + i % 4], (ARRAY['red','green','gold','silver','blue','purple','white','pink'])[1 + i % 8],
           (ARRAY['classic_bow','satin','curly','star_bow'])[1 + i % 4], (ARRAY['none','stripes','dots','snowflakes','stars'])[1 + i % 5], sha256(i::text::bytea), sha256(i::text::bytea)
    FROM generate_series(1, 1500) i`, [s.treeId, randomBytes(64)]);
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 } });
  const res = await page.goto(`${t.base}/tree/${s.slug}`);
  const html = await res.text();
  assert.ok(html.length < 200_000, `tree page is ${html.length} bytes`);
  assert.equal(await page.locator('.slot').count(), 48);
  assert.equal((await page.textContent('.more-gifts')).trim(), '+1,452 more');
  assert.match(await page.textContent('[data-gift-count]'), /1,500\s+sealed gifts/);
  const api = (await client(t.base).get(`/api/trees/${s.slug}`)).json();
  assert.equal(api.boxes.length, 48);
  assert.equal(api.giftCount, 1500);
  const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(sw <= iw);
  await ctx.close();
});

// ---------------- Phase 3 ----------------

/** Three bot signals from one network: from then on its senders must solve the puzzle. */
async function flagNetwork(ip, slug) {
  for (let i = 0; i < 3; i++) {
    await client(t.base, { ip }).post(`/send/${slug}`, { form: { form_token: 'forged.token', message: 'x' } });
  }
}

test('proof-of-work: on a flagged network the browser solves the puzzle in a worker and the gift goes through', async () => {
  const s = await createTree(t, client(t.base));
  const ip = '198.19.7.7';
  await flagNetwork(ip, s.slug);
  const { ctx, page, problems } = await newPage({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'x-test-ip': ip } });
  await page.goto(`${t.base}/send/${s.slug}`);
  await page.fill('#message', 'solved in the browser');
  await page.check('input[value="anonymous"]');
  await page.waitForTimeout(1100);
  const [req] = await Promise.all([
    page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/send/${s.slug}`)),
    page.click('button:has-text("Place Gift")'),
  ]);
  assert.match(new URLSearchParams(req.postData()).get('pow'), /^\d+$/, 'a solution was sent');
  await page.waitForURL(/placed/);
  assert.equal((await client(t.base).get(`/api/trees/${s.slug}`)).json().giftCount, 1);
  assert.deepEqual(problems, [], 'no console errors or CSP violations');
  await ctx.close();
});

test('proof-of-work without JavaScript: a flagged network gets a clear message, keeps its words, and cannot send (known limitation)', async () => {
  const s = await createTree(t, client(t.base));
  const ip = '198.19.7.8';
  await flagNetwork(ip, s.slug);
  const { ctx, page } = await newPage({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false, extraHTTPHeaders: { 'x-test-ip': ip } });
  await page.goto(`${t.base}/send/${s.slug}`);
  await page.fill('#message', 'no js on a busy network');
  await page.check('input[value="anonymous"]');
  await page.waitForTimeout(1100);
  await submitAndLoad(page, 'button:has-text("Place Gift")');
  assert.match(await page.textContent('.alert-error'), /keep this page open for a few seconds/);
  assert.equal(await page.inputValue('#message'), 'no js on a busy network');
  assert.equal((await client(t.base).get(`/api/trees/${s.slug}`)).json().giftCount, 0);
  await ctx.close();
});

test('owner controls and report page work in the browser without console errors', async () => {
  const { ctx, page, problems } = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`${t.base}/create`);
  await page.fill('#display_name', 'PauseMe');
  await page.waitForTimeout(1100);
  await submitAndLoad(page, 'button:has-text("Create My Tree")');
  await page.goto(`${t.base}/my-tree`);
  await page.click('button:has-text("Pause new gifts")');
  await page.waitForURL(/n=paused/);
  assert.match(await page.textContent('[role="status"]'), /New gifts are paused/);
  assert.match(await page.textContent('.activity'), /New gifts paused/);
  const slug = /\/tree\/([0-9a-z]{12})/.exec(await page.content())[1];
  const v = await newPage({ viewport: { width: 390, height: 844 } });
  await v.page.goto(`${t.base}/tree/${slug}`);
  assert.equal(await v.page.locator('a:has-text("Leave a Gift")').count(), 0);
  await v.page.click('a:has-text("Report this tree")');
  await v.page.check('input[value="spam"]');
  await v.page.waitForTimeout(1100);
  await submitAndLoad(v.page, 'button:has-text("Send report")');
  assert.match(await v.page.textContent('h1'), /Thank you for telling us/);
  const [sw, iw] = await v.page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(sw <= iw);
  assert.deepEqual([...problems, ...v.problems], []);
  await v.ctx.close();
  await ctx.close();
});

test('moderator sign-in and console render without console errors, on a phone too', async () => {
  const { makeAdmin, currentCode } = await import('../helpers/admin.js');
  const mod = await makeAdmin(t, `e2e.${randomBytes(3).toString('hex')}`);
  const { ctx, page, problems } = await newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(`${t.base}/admin`);
  await page.fill('#username', mod.username);
  await page.fill('#password', mod.password);
  await page.fill('#code', currentCode(mod));
  await page.waitForTimeout(600);
  await submitAndLoad(page, 'button:has-text("Sign in")');
  assert.match(await page.textContent('h1'), /Overview/);
  const cookie = (await ctx.cookies()).find((c) => c.name === 'utt_admin');
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.sameSite, 'Strict');
  await submitAndLoad(page, 'a:has-text("Activity log")');
  assert.match(await page.textContent('table'), /Signed in/);
  const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(sw <= iw + 1, `admin audit scroll ${sw} > ${iw}`);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test('admin dashboard (Phase 5): every page on a phone and a desktop, keyboard-only actions, no console errors', async () => {
  const { makeAdmin, currentCode } = await import('../helpers/admin.js');
  const mod = await makeAdmin(t, `dash.${randomBytes(3).toString('hex')}`);
  const target = await createTree(t, client(t.base), { display_name: 'Keyboard Target' });
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    await t.db.su.query('UPDATE utt.admins SET totp_last_step = 0 WHERE id = $1', [mod.id]);
    const { ctx, page, problems } = await newPage({ viewport });
    await page.goto(`${t.base}/admin`);
    await page.fill('#username', mod.username);
    await page.fill('#password', mod.password);
    await page.fill('#code', currentCode(mod));
    await page.waitForTimeout(600);
    await submitAndLoad(page, 'button:has-text("Sign in")');
    assert.match(await page.textContent('h1'), /Overview/);
    for (const [link, heading] of [['Trees', /Trees/], ['Reports', /Reports/], ['Activity log', /Activity log/], ['Settings', /Settings/], ['Overview', /Overview/]]) {
      await submitAndLoad(page, `.admin-nav-link:has-text("${link}")`);
      assert.match(await page.textContent('h1'), heading);
      assert.equal(await page.getAttribute(`.admin-nav-link:has-text("${link}")`, 'aria-current'), 'page');
      // only the scrollable table region may be wider than a phone
      const [sw, iw, culprits] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth,
        [...document.querySelectorAll('body *')].filter((e) => !e.closest('.table-wrap') && e.getBoundingClientRect().right > innerWidth + 1)
          .slice(0, 4).map((e) => `${e.tagName}.${e.className} "${(e.textContent || '').trim().slice(0, 40)}"`)]);
      assert.ok(sw <= iw + 1, `${link} at ${viewport.width}px: page scrolls sideways (${sw} > ${iw}): ${culprits.join(' | ')}`);
    }
    // a moderation action with the keyboard only: open, choose a reason, submit
    await page.goto(`${t.base}/admin/trees/${target.slug}`);
    page.on('dialog', (d) => d.accept()); // the destructive-action confirm
    const paused = await page.$('summary:has-text("Allow new gifts again")');
    const label = paused ? 'Allow new gifts again' : 'Pause new gifts (moderators)';
    await page.focus(`summary:has-text("${label}")`);
    await page.keyboard.press('Enter');
    const details = page.locator(`details:has(summary:has-text("${label}"))`);
    assert.equal(await details.evaluate((d) => d.open), true, 'Enter opens the action');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => document.activeElement?.tagName);
    assert.ok(['SELECT', 'TEXTAREA', 'BUTTON'].includes(focused), `focus moves into the form (${focused})`);
    await details.locator('select[name="reason"]').selectOption({ index: 1 });
    await details.locator('button[type="submit"]').focus();
    await Promise.all([page.waitForEvent('load'), page.keyboard.press('Enter')]);
    assert.match(await page.textContent('[role="status"]'), /paused|allowed again/i);
    assert.deepEqual(problems, [], `console errors at ${viewport.width}px`);
    await ctx.close();
  }
});

test('maintenance page: readable on a phone, says gifts are safe, links to help', async () => {
  await t.db.su.query("UPDATE utt.settings SET maintenance = true, maintenance_message = NULL, updated_at = now()");
  const { ctx, page, problems } = await newPage({ viewport: { width: 390, height: 844 } });
  try {
    // the gate caches the switch for up to 10 seconds per instance
    let res;
    // a fresh URL each time: the home page is publicly cacheable for 60 s, so the
    // browser (or a CDN) can keep showing a copy fetched before maintenance began
    for (let i = 0; i < 25; i++) {
      res = await page.goto(`${t.base}/?m=${i}`);
      if (res.status() === 503) break;
      await page.waitForTimeout(500);
    }
    assert.equal(res.status(), 503);
    assert.match(await page.textContent('h1'), /Back very soon/);
    assert.match(await page.textContent('main'), /safe and still sealed/);
    await submitAndLoad(page, 'a:has-text("Help")');
    assert.match(await page.textContent('h1'), /Help/);
    const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    assert.ok(sw <= iw + 1);
    assert.deepEqual(problems.filter((p) => !/503/.test(p)), []);
  } finally {
    await t.db.su.query('UPDATE utt.settings SET maintenance = false, updated_at = now()');
    await ctx.close();
  }
});
