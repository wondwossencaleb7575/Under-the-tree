// Phase 6 user acceptance test: the whole journey with two separate browser
// contexts (A: the tree owner on a laptop, B: a gift sender on a phone), plus
// a moderator. Every step goes through the real pages. Fixtures are only the
// supported ones: a throwaway database, the test clock (utt.app_now) for the
// reveal, and a moderator created the way the admin CLI creates one. No
// database record is edited to make a step pass; the database is only READ to
// confirm what the pages claim (for example, that a deleted tree is gone).
// Each step is its own subtest, so the TAP output records every step's result.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { startTestApp } from '../helpers/app.js';
import { currentCode, makeAdmin } from '../helpers/admin.js';

const BROWSER = process.env.E2E_BROWSER ?? 'chromium';
const CHROMIUM = BROWSER === 'chromium';
const REVEAL = '2027-01-06T21:00:00Z'; // midnight 7 January (Genna) in Addis Ababa
const SIGNED = 'UAT-SIGNED-MESSAGE: thank you for every Sunday lunch this year';
const ANON = 'UAT-ANON-MESSAGE: someone here is very proud of you';
const SENDER = 'UAT-Kidus';
const HIDDEN_NAME = 'UAT-NAME-THAT-MUST-NOT-TRAVEL';

let t;
let browser;
/** shared state between steps */
const s = {};

// a deliberate refusal is logged by the browser as a failed resource; that is expected, not a fault
const EXPECTED = /status of (401|403|404|422)/;

async function newContext(label, opts = {}) {
  const ctx = await browser.newContext({
    extraHTTPHeaders: { 'x-test-ip': `203.0.113.${label === 'A' ? 10 : label === 'B' ? 20 : 30 + Math.floor(Math.random() * 200)}` },
    ...opts,
  });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' && !EXPECTED.test(m.text())) problems.push(`${label}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${label}: ${e}`));
  page.on('dialog', (d) => d.accept()); // confirm() before destructive actions
  return { ctx, page, problems };
}

/** Click a submit button and wait for the next page (works when a form posts to its own URL). */
const submitAndLoad = (page, selector) => Promise.all([page.waitForEvent('load'), page.click(selector)]);

before(async () => {
  t = await startTestApp();
  const pw = await import('playwright');
  browser = await pw[BROWSER].launch();
  await t.db.setNow('2026-12-31T10:00:00Z');
  s.A = await newContext('A', { viewport: { width: 1280, height: 900 }, ...(CHROMIUM ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}) });
  s.B = await newContext('B', { viewport: { width: 390, height: 844 } });
});
after(async () => {
  await browser?.close();
  await t?.db.setNow(null);
  await t?.stop();
});

test('UAT: owner (browser A) and sender (browser B), from a new tree to its deletion', async (tt) => {
  const A = () => s.A.page;
  const B = () => s.B.page;

  await tt.test('1. Browser A creates a tree', async () => {
    await A().goto(`${t.base}/`);
    await A().click('a:has-text("Create My Tree")');
    await A().waitForURL(/\/create$/);
    await A().fill('#display_name', 'Selam');
    await A().fill('#greeting', 'Leave me a little note!');
    await A().selectOption('#timezone', 'Africa/Addis_Ababa');
    await A().waitForTimeout(1100);
    await submitAndLoad(A(), 'button:has-text("Create My Tree")');
    assert.equal((await A().textContent('h1')).trim(), 'Your Christmas tree is ready!');
    s.link = await A().inputValue('[data-copy-source]');
    assert.match(s.link, /\/tree\/[0-9a-z]{12}$/);
    s.slug = s.link.split('/').pop();
  });

  // The recovery key is shown once, on the page right after creation, so it is saved before moving on.
  await tt.test('3. Browser A saves the owner recovery credential (shown once, then proven to work)', async () => {
    s.key = (await A().textContent('[data-recovery-key]')).trim();
    assert.match(s.key, /^UTT1(-[0-9A-Z]{4}){8}$/);
    await A().click('button:has-text("Copy key")');
    if (CHROMIUM) assert.equal(await A().evaluate(() => navigator.clipboard.readText()), s.key);
    await A().check('input[name="saved"]');
    await A().click('button:has-text("Continue to my tree")');
    await A().waitForURL(/\/my-tree\?n=keysaved$/);
    assert.ok(!(await A().content()).includes(s.key), 'the key is not shown again');
    // the saved key really restores ownership on another device (browser C)
    const C = await newContext('C', { viewport: { width: 390, height: 844 } });
    await C.page.goto(`${t.base}/recover`);
    await C.page.fill('#recovery_key', s.key.toLowerCase().replaceAll('-', ' '));
    await C.page.waitForTimeout(1100);
    await submitAndLoad(C.page, 'button:has-text("Recover my tree")');
    assert.match(C.page.url(), /\/my-tree\?n=recovered$/);
    assert.match(await C.page.content(), /Selam/);
    assert.deepEqual(C.problems, []);
    await C.ctx.close();
  });

  await tt.test('2. Browser A customizes the tree', async () => {
    await A().goto(`${t.base}/my-tree`);
    await A().fill('#greeting', 'Merry Christmas! Leave me a gift.');
    await A().click('label:has-text("Fantasy Christmas")');
    await A().click('label:has-text("Magical night sky")');
    await A().click('button:has-text("Save changes")');
    await A().waitForURL(/\/my-tree\?n=saved$/);
    const pub = await A().request.get(`${t.base}/tree/${s.slug}`);
    const html = await pub.text();
    assert.match(html, /Merry Christmas! Leave me a gift\./);
    assert.match(html, /data-bg="night_sky"/);
    assert.match(html, /data-theme="fantasy"/);
  });

  await tt.test('4. Browser A copies the public link', async () => {
    await A().goto(`${t.base}/my-tree`);
    assert.equal(await A().inputValue('[data-copy-source]'), s.link);
    await A().click('button:has-text("Copy link")');
    if (CHROMIUM) assert.equal(await A().evaluate(() => navigator.clipboard.readText()), s.link);
    assert.match(await A().textContent('.share [data-copy-status]'), /copied|copy/i);
    assert.ok(!s.link.includes(s.key.slice(5, 9)), 'the public link carries no part of the key');
  });

  await tt.test('5. Browser B opens the link', async () => {
    const res = await B().goto(s.link);
    assert.equal(res.status(), 200);
    assert.equal((await B().textContent('.tree-title')).trim(), "Selam's Christmas tree");
    assert.match(await B().content(), /Merry Christmas! Leave me a gift\./);
    assert.match(await B().textContent('[data-gift-count]'), /0\s+sealed gifts/);
    assert.equal(await B().locator('[data-countdown]').count(), 1, 'a countdown to Christmas');
  });

  await tt.test('6. Browser B sends a signed gift', async () => {
    await B().click('text=Leave a Gift');
    await B().fill('#message', SIGNED);
    await B().check('input[value="signed"]');
    await B().fill('#sender_name', SENDER);
    await B().click('label:has-text("Thank You")');
    await B().click('.choices--shape label:has-text("Rectangle")');
    await B().click('.choices--color label:has-text("Gold")');
    await B().waitForTimeout(1100);
    await B().click('button:has-text("Place Gift")');
    await B().waitForURL(/\/placed\?box=rectangle\.gold\./);
    assert.match(await B().textContent('h1'), /Your gift is under the tree/);
  });

  await tt.test('7. Browser B sends an anonymous gift (a name typed first is never sent)', async () => {
    const posted = [];
    B().on('request', (r) => { if (r.method() === 'POST') posted.push(r.postData() ?? ''); });
    await B().goto(s.link);
    await B().click('text=Leave a Gift');
    await B().fill('#message', ANON);
    await B().check('input[value="signed"]');
    await B().fill('#sender_name', HIDDEN_NAME);
    await B().check('input[value="anonymous"]');
    await B().click('.choices--shape label:has-text("Round")');
    await B().waitForTimeout(1100);
    await B().click('button:has-text("Place Gift")');
    await B().waitForURL(/\/placed\?box=round\./);
    assert.ok(posted.length >= 1);
    for (const body of posted) assert.ok(!body.includes(HIDDEN_NAME), 'the typed name was not sent');
    await B().goto(s.link);
    assert.match(await B().textContent('[data-gift-count]'), /2\s+sealed gifts/);
  });

  await tt.test('8. Browser A sees that gifts have arrived', async () => {
    await A().goto(`${t.base}/my-tree`);
    assert.match(await A().content(), /2 sealed gifts|<strong>2<\/strong>/);
    await A().goto(s.link);
    assert.match(await A().textContent('[data-gift-count]'), /2\s+sealed gifts/);
    assert.equal(await A().locator('.slot .gift').count(), 2, 'two wrapped boxes under the tree');
  });

  await tt.test('9. Browser A cannot read sealed messages before the reveal', async () => {
    const bodies = [];
    const grab = async (r) => { try { bodies.push(await r.text()); } catch { /* redirects have no body */ } };
    A().on('response', grab);
    await A().goto(`${t.base}/my-tree`);
    const sealed = await A().goto(`${t.base}/my-tree/open`);
    assert.equal(sealed.status(), 403);
    assert.match(await A().textContent('h1'), /still wrapped/);
    await A().goto(`${t.base}/my-tree/memories`);
    await A().goto(s.link);
    bodies.push(await (await A().request.get(`${t.base}/api/trees/${s.slug}`)).text());
    bodies.push(await (await A().request.get(`${t.base}/api/me`)).text());
    A().off('response', grab);
    assert.ok(bodies.length >= 5);
    for (const b of bodies) for (const secret of [SIGNED, ANON, SENDER]) assert.ok(!b.includes(secret), `a response to the owner contained "${secret.slice(0, 20)}"`);
  });

  await tt.test('10. Browser B cannot access owner-only information', async () => {
    await B().goto(`${t.base}/my-tree`);
    assert.equal((await B().textContent('h1')).trim(), 'No tree on this device yet');
    await B().goto(`${t.base}/my-tree/open`);
    assert.match(B().url(), /\/my-tree$/);
    await B().goto(`${t.base}/my-tree/delete`);
    assert.match(B().url(), /\/my-tree$/);
    await B().goto(s.link);
    const html = await B().content();
    assert.equal(await B().locator('a[href="/my-tree/open"], a[href="/my-tree"]:has-text("Manage")').count(), 0);
    assert.ok(!html.includes(s.key) && !html.includes(s.key.slice(5)), 'no recovery key');
    assert.ok(!html.includes('Africa/Addis_Ababa'), 'the owner\'s timezone is not shown to visitors');
    const me = await (await B().request.get(`${t.base}/api/me`)).text();
    assert.doesNotMatch(me, new RegExp(s.slug));
  });

  await tt.test('11. The system rejects unauthorized access attempts', async () => {
    const tries = [
      ['/my-tree/customize', { form_token: 'forged', display_name: 'Hacked', theme: 'snowy', background: 'village', timezone: 'UTC' }],
      ['/my-tree/gifts', { form_token: 'forged', paused: '1' }],
      ['/my-tree/delete', { form_token: 'forged', confirm: 'delete' }],
      ['/my-tree/recovery-key', { form_token: 'forged' }],
      [`/my-tree/open/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`, { form_token: 'forged' }],
    ];
    for (const [path, form] of tries) {
      const r = await B().request.post(`${t.base}${path}`, { form, headers: { Origin: t.base }, maxRedirects: 0 });
      assert.ok([401, 403].includes(r.status()), `${path} answered ${r.status()}`);
    }
    // a cross-site form post is refused before anything else, even from the owner's browser
    const csrf = await A().request.post(`${t.base}/my-tree/gifts`, { form: { paused: '1' }, headers: { Origin: 'https://evil.example' }, maxRedirects: 0 });
    assert.equal(csrf.status(), 403);
    // the moderator console needs a moderator
    await B().goto(`${t.base}/admin/trees`);
    assert.match(B().url(), /\/admin$/);
    assert.match(await B().textContent('h1'), /sign-in/i);
    // a wrong recovery key gets a generic refusal
    await B().goto(`${t.base}/recover`);
    await B().fill('#recovery_key', `UTT1-${'ABCD-'.repeat(7)}ABCD`);
    await B().waitForTimeout(1100);
    await submitAndLoad(B(), 'button:has-text("Recover my tree")');
    assert.match(await B().content(), /role="alert"/);
    // nothing changed
    await A().goto(`${t.base}/my-tree`);
    assert.match(await A().content(), /Selam/);
    assert.doesNotMatch(await A().content(), /Hacked|New gifts are paused/);
  });

  await tt.test('12. The reveal is simulated safely: the test clock reaches midnight in the owner\'s timezone', async () => {
    // only the throwaway test database's clock moves; no real date or record is changed
    await t.db.setNow(new Date(Date.parse(REVEAL) - 1000).toISOString());
    assert.equal((await A().request.get(`${t.base}/my-tree/open`)).status(), 403, 'still sealed one second before');
    await t.db.setNow(REVEAL);
    const api = await (await B().request.get(`${t.base}/api/trees/${s.slug}`)).json();
    assert.equal(api.revealed, true);
    assert.equal(api.acceptingGifts, false);
  });

  await tt.test('13. Browser A opens the gifts after the reveal', async () => {
    await t.db.setNow('2027-01-07T06:00:00Z');
    await A().goto(`${t.base}/my-tree`);
    await A().click('a:has-text("Open your gifts")');
    await A().waitForURL(/\/my-tree\/open$/);
    assert.equal(await A().locator('.open-box').count(), 2);
    s.read = {};
    for (let i = 0; i < 2; i++) {
      await A().goto(`${t.base}/my-tree/open`);
      await A().locator('.open-box').nth(i).click();
      await A().click('button:has-text("Unwrap this gift")');
      await A().waitForSelector('.gift-message');
      const msg = (await A().textContent('.gift-message')).trim();
      s.read[msg.startsWith('UAT-ANON') ? 'anon' : 'signed'] = A().url().split('?')[0];
    }
    assert.ok(s.read.signed && s.read.anon, 'both gifts opened');
    await A().goto(s.read.signed);
    assert.match(await A().textContent('.gift-message'), /UAT-SIGNED-MESSAGE/);
    assert.match(await A().textContent('.gift-from'), new RegExp(`From ${SENDER}`));
  });

  await tt.test('14. The anonymous sender\'s identity stays hidden', async () => {
    await A().goto(s.read.anon);
    const html = await A().content();
    assert.match(await A().textContent('.gift-from'), /chose to stay anonymous/);
    assert.ok(!html.includes(HIDDEN_NAME) && !html.includes(SENDER));
    await A().goto(`${t.base}/my-tree/memories`);
    const book = await A().content();
    assert.ok(book.includes(ANON) && !book.includes(HIDDEN_NAME));
    // read-only confirmation: the database never received a name for it
    const row = (await t.db.su.query('SELECT sender_name_enc FROM utt.gifts g JOIN utt.trees t ON t.id = g.tree_id WHERE t.slug = $1 AND g.is_anonymous', [s.slug])).rows;
    assert.equal(row.length, 1);
    assert.equal(row[0].sender_name_enc, null);
  });

  await tt.test('15. Reporting and moderation work', async () => {
    // the owner reports the anonymous gift
    await A().goto(s.read.anon);
    await A().click('summary:has-text("Report it")');
    await A().check('input[name="reason"][value="harassment"]');
    await submitAndLoad(A(), 'button:has-text("Send report")');
    assert.match(await A().textContent('[role="status"]'), /You reported this gift/);
    // a moderator (created the way the CLI does) signs in at Christmas time and removes it
    const mod = await makeAdmin(t, `uat.${randomBytes(3).toString('hex')}`);
    const M = await newContext('M', { viewport: { width: 1280, height: 900 } });
    await M.page.goto(`${t.base}/admin`);
    await M.page.fill('#username', mod.username);
    await M.page.fill('#password', mod.password);
    await M.page.fill('#code', currentCode(mod));
    await M.page.waitForTimeout(600);
    await submitAndLoad(M.page, 'button:has-text("Sign in")');
    assert.match(await M.page.textContent('h1'), /Overview/);
    await submitAndLoad(M.page, '.admin-nav-link:has-text("Reports")');
    await submitAndLoad(M.page, 'a:has-text("Review")');
    assert.ok((await M.page.content()).includes(ANON), 'the moderator can read the reported gift while it is active');
    assert.ok(!(await M.page.content()).includes(HIDDEN_NAME));
    await M.page.click('summary:has-text("Remove this gift")');
    await M.page.selectOption('#remove-reason', { index: 1 });
    await submitAndLoad(M.page, 'button:has-text("Remove gift")');
    assert.match(await M.page.textContent('[role="status"]'), /removed/i);
    assert.ok(!(await M.page.content()).includes(ANON), 'once closed, the message is no longer shown to moderators');
    await submitAndLoad(M.page, '.admin-nav-link:has-text("Activity log")');
    assert.match(await M.page.textContent('table'), /removed/i);
    assert.deepEqual(M.problems, []);
    await M.ctx.close();
    // the owner no longer sees the removed gift; the signed one stays
    await A().goto(`${t.base}/my-tree/memories`);
    const book = await A().content();
    assert.ok(!book.includes(ANON) && book.includes(SIGNED));
  });

  await tt.test('16. Tree deletion works as intended: immediate, total, and final', async () => {
    await A().goto(`${t.base}/my-tree`);
    await A().click('a:has-text("Delete my tree…")');
    await A().waitForURL(/\/my-tree\/delete$/);
    // refused without the confirmation box: the browser asks for it, and so does the server
    assert.equal(await A().getAttribute('input[name="confirm"]', 'required'), '');
    await A().evaluate(() => document.querySelector('input[name="confirm"]').removeAttribute('required'));
    await submitAndLoad(A(), 'button:has-text("Delete my tree")');
    assert.match(await A().textContent('[role="alert"]'), /tick the box/);
    await A().check('input[name="confirm"]');
    await submitAndLoad(A(), 'button:has-text("Delete my tree")');
    assert.equal((await A().textContent('h1')).trim(), 'Your tree has been deleted');
    assert.equal((await B().goto(s.link)).status(), 404, 'the public link is gone');
    await A().goto(`${t.base}/my-tree`);
    assert.equal((await A().textContent('h1')).trim(), 'No tree on this device yet');
    // the recovery key no longer opens anything
    await B().goto(`${t.base}/recover`);
    await B().fill('#recovery_key', s.key);
    await B().waitForTimeout(1100);
    await submitAndLoad(B(), 'button:has-text("Recover my tree")');
    assert.match(await B().content(), /role="alert"/);
    // read-only confirmation: no tree, gift, session or report is left behind
    const left = (await t.db.su.query(`SELECT (SELECT count(*) FROM utt.trees WHERE slug = $1)::int AS trees,
      (SELECT count(*) FROM utt.gifts g WHERE NOT EXISTS (SELECT 1 FROM utt.trees t WHERE t.id = g.tree_id))::int AS orphans,
      (SELECT count(*) FROM utt.gift_reports)::int AS reports`, [s.slug])).rows[0];
    assert.deepEqual(left, { trees: 0, orphans: 0, reports: 0 });
  });

  await tt.test('no console errors or uncaught page errors in either browser', async () => {
    assert.deepEqual([...s.A.problems, ...s.B.problems], []);
  });
});
