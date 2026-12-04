// UI tests, web app part B (2/2): Accounts. Linking via the TV (the fake TV answers approved / declined / timeout /
// never, set with stack.fakeHa({op: 'linkResult'})), the Quick Connect code fallback (the fake Jellyfin authorizes the
// code), the password fallback (the field is cleared, never echoed), unlink with confirmation, the admin list and
// the guest section (JAMFIN_GUEST_USER set). Cleo starts unlinked; Ada (admin) and Bram are linked.
// Run: pw-node --test --test-concurrency=1 test/ui/
/* global document, getComputedStyle */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { after, before, describe, test } from 'node:test';
import { HA_USERS, startStack, TIMEOUT } from './stack.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const md5 = (s) => createHash('md5').update(s).digest('hex');
const JF = { ada: md5('user:ada'), bram: md5('user:bram') };
let stack, browser;

async function open(who, hash = '#/accounts') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(TIMEOUT);
  const errors = [];
  const sent = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('websocket', (ws) => ws.on('framesent', (f) => { try { sent.push(JSON.parse(String(f.payload))); } catch { /* not JSON */ } }));
  await page.goto(stack.page(who, hash));
  return { page, errors, sent, close: () => ctx.close() };
}
const you = (page) => page.locator('[data-testid=you] .arow-s');
async function unlinkCleo() {
  const r = await stack.command('cleo', { type: 'account.unlink' });
  assert.ok(r.ok || r.code === 'not_linked', JSON.stringify(r));
}

before(async () => {
  stack = await startStack({ env: { JAMFIN_GUEST_USER: 'Guest' } });
  await stack.link('ada');
  await stack.link('bram');
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await stack?.stop();
});

describe('link via the TV', () => {
  for (const [result, words] of [['declined', /The TV said no/], ['timeout', /Nobody pressed OK on the TV in time/]]) {
    test(`${result}: a friendly line, the picker stays`, async () => {
      await stack.fakeHa({ op: 'linkResult', result });
      const { page, sent, close } = await open('cleo');
      await page.locator('[data-act=tv][data-name=Ada]').click();
      await page.locator('[data-testid=link-failed]', { hasText: words }).waitFor();
      assert.equal(sent.find((m) => m.type === 'account.linkViaTv').profileId, JF.ada);
      await page.locator('[data-act=tv]').first().waitFor();
      await close();
    });
  }

  test('waiting: look at the TV, a countdown, Cancel', async () => {
    await stack.fakeHa({ op: 'linkResult', result: 'none' });
    const { page, sent, close } = await open('cleo');
    await page.locator('[data-act=tv][data-name=Ada]').click();
    const flow = page.locator('[data-testid=flow][data-state=waiting_tv]');
    await flow.waitFor();
    assert.match(await flow.textContent(), /Look at the TV: press OK on the remote/);
    assert.match(await flow.locator('[data-deadline]').textContent(), /^[01]:\d\d$/);
    await flow.locator('[data-act=cancel]').click();
    assert.ok(sent.some((m) => m.type === 'account.cancel'));
    await page.locator('[data-testid=link-failed]', { hasText: 'Linking cancelled.' }).waitFor();
    await close();
  });

  test('approved: linked, the status card and the chip update; unlink asks first', async () => {
    await stack.fakeHa({ op: 'linkResult', result: 'approved' });
    const { page, errors, close } = await open('cleo');
    await page.locator('[data-act=tv][data-name=Ada]').click();
    await page.locator('[data-testid=linked]').waitFor();
    await you(page).filter({ hasText: 'Linked to Jellyfin “Ada”' }).waitFor();
    await page.locator('[data-chip][data-state=linked]').waitFor();
    await page.locator('[data-act=unlink-ask]').click();
    await page.locator('[data-act=keep]').click();
    await you(page).filter({ hasText: 'Linked to Jellyfin' }).waitFor();
    await page.locator('[data-act=unlink-ask]').click();
    await page.locator('[data-act=unlink][data-who=self]').click();
    await you(page).filter({ hasText: /^Not linked/ }).waitFor();
    await page.locator('[data-chip][data-state=unlinked]').waitFor();
    assert.deepEqual(errors, []);
    await close();
  });
});

describe('fallbacks', () => {
  test('a code: shown big with its countdown, linked once entered in a Jellyfin app', async () => {
    await unlinkCleo();
    const { page, close } = await open('cleo');
    await page.locator('[data-act=code]').click();
    const code = page.locator('[data-testid=qc-code]');
    await code.waitFor();
    const value = (await code.textContent()).trim();
    assert.match(value, /^\w{4,8}$/);
    assert.match(await code.evaluate((e) => getComputedStyle(e).fontFamily), /Plex Mono/);
    assert.match(await page.locator('[data-testid=flow] [data-deadline]').textContent(), /^\d+:\d\d$/);
    assert.equal(await stack.authorizeCode(value, JF.bram), true);
    await you(page).filter({ hasText: 'Linked to Jellyfin “Bram”' }).waitFor();
    await close();
  });

  test('password: wrong → message and the field cleared; right → linked; never echoed', async () => {
    await unlinkCleo();
    const { page, sent, close } = await open('cleo');
    await page.locator('[data-act=form]').click();
    const form = page.locator('[data-testid=pwform]');
    await form.locator('[name=username]').fill('Bram');
    await form.locator('[name=password]').fill('not-the-password');
    await form.locator('button[type=submit]').click();
    await form.locator('[data-p=pwerr]', { hasText: 'Wrong username or password.' }).waitFor();
    assert.equal(await form.locator('[name=password]').inputValue(), '');
    await form.locator('[name=password]').fill('demo-bram');
    await form.locator('button[type=submit]').click();
    assert.equal(await form.locator('[name=password]').inputValue().catch(() => ''), '');
    await you(page).filter({ hasText: 'Linked to Jellyfin “Bram”' }).waitFor();
    const html = await page.evaluate(() => document.documentElement.outerHTML);
    assert.ok(!html.includes('demo-bram') && !html.includes('not-the-password'), 'the password is never in the page');
    assert.equal(sent.filter((m) => m.type === 'account.linkViaPassword').length, 2);
    await close();
  });
});

describe('admins', () => {
  test('everyone with status and Unlink (account.unlinkOther); the guest section', async () => {
    const { page, sent, close } = await open('ada');
    const list = page.locator('[data-testid=everyone]');
    await list.locator(`[data-user="${HA_USERS.cleo}"]`).locator('.arow-s', { hasText: 'Linked to Jellyfin “Bram”' }).waitFor();
    await list.locator(`[data-user="${HA_USERS.bram}"]`).waitFor();
    assert.equal(await list.locator(`[data-user="${HA_USERS.ada}"]`).count(), 0, 'you are in your own card');
    await list.locator(`[data-user="${HA_USERS.cleo}"]`).locator('[data-act=unlink-ask]').click();
    await page.locator('.confirm', { hasText: 'Unlink Cleo' }).locator('[data-act=unlink]').click();
    const m = sent.find((x) => x.type === 'account.unlinkOther');
    assert.ok(m && typeof m.haUserId === 'string');
    await list.locator(`[data-user="${HA_USERS.cleo}"]`).locator('.arow-s', { hasText: /^Not linked/ }).waitFor();
    const guest = page.locator('[data-testid=guest]');
    await guest.waitFor();
    assert.match(await guest.textContent(), /guest user “Guest”/);
    await close();
  });

  test('non-admins see only their own card', async () => {
    const { page, close } = await open('bram');
    await you(page).filter({ hasText: 'Linked to Jellyfin “Bram”' }).waitFor();
    await page.waitForTimeout(400);
    assert.equal(await page.locator('[data-testid=everyone], [data-testid=guest]').count(), 0);
    await close();
  });
});
