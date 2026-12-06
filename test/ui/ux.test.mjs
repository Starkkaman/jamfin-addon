// UI tests, 0.1.5 UX: Stop asks first when the TV plays under someone else's profile (inline confirm row, auto-cancel
// after 6 s or on a TV change), and the desktop rail's "Continue watching" list while nothing plays.
// The fake TV plays as Ada; Bram is linked (his own resume points: a film and an episode); Cleo browses as the guest.
// With JAMFIN_UX_SHOTS=<dir> the rail (1280, night) and the stop confirm (390, night) are saved there.
// Run: pw-node --test --test-concurrency=1 test/ui/
/* global document, getComputedStyle, innerWidth */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { startStack, TIMEOUT, launchBrowser } from './stack.mjs';

const md5 = (s) => createHash('md5').update(s).digest('hex');
let stack, browser;

const PHONE = { width: 390, height: 844 };
const TABLET = { width: 768, height: 1024 };
const DESKTOP = { width: 1280, height: 800 };
const MP = 'media_player.demo_tv';
const SHOTS = process.env.JAMFIN_UX_SHOTS;
const PLAYING = { media_title: 'The Lantern Keeper', media_content_id: md5('film:The Lantern Keeper'), media_duration: 6240, media_position: 2520, kind: 'film' };

async function open(who, hash = '', { viewport = PHONE, mode = 'dark' } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: mode });
  const page = await ctx.newPage();
  page.setDefaultTimeout(TIMEOUT);
  const errors = [];
  const sent = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('websocket', (ws) => ws.on('framesent', (f) => { try { sent.push(JSON.parse(String(f.payload))); } catch { /* not JSON */ } }));
  await page.goto(stack.page(who, hash));
  return { ctx, page, errors, sent, close: () => ctx.close() };
}
async function sentOf(page, sent, type, pred = () => true) {
  const t0 = Date.now();
  for (;;) {
    const m = sent.find((x) => x.type === type && pred(x));
    if (m) return m;
    if (Date.now() - t0 > TIMEOUT) throw new Error(`${type} not sent: ${JSON.stringify(sent.map((x) => x.type))}`);
    await page.waitForTimeout(50);
  }
}
const playing = (extra = {}) => stack.fakeHa({ op: 'patch', entity_id: MP, state: 'playing', attributes: { ...PLAYING, ...extra, media_position_updated_at: new Date().toISOString() } });
const idle = () => stack.command('ada', { type: 'tv.stop' });

/** Text ≥ 12 px and buttons / links ≥ 44 px tall inside `sel`. */
async function sizes(page, sel) {
  return page.evaluate((sel) => {
    const bad = [];
    const root = document.querySelector(sel);
    for (const e of root.querySelectorAll('*')) {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (own && parseFloat(getComputedStyle(e).fontSize) < 12) bad.push(`text ${e.className} ${getComputedStyle(e).fontSize}`);
      if ((e.tagName === 'BUTTON' || e.tagName === 'A') && r.height < 44) bad.push(`target ${e.className || e.tagName} ${r.height}`);
    }
    return bad;
  }, sel);
}

before(async () => {
  stack = await startStack({ env: { JAMFIN_GUEST_USER: 'Guest' } });
  await stack.link('ada');
  await stack.link('bram');
  await stack.command('ada', { type: 'account.linkViaPassword', guest: true, username: 'Guest', password: '' });
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await stack?.stop();
});

describe('Stop asks first for someone else’s film', () => {
  test('own film: one tap stops', async () => {
    await playing();
    const { page, sent, close } = await open('ada', '#/tv');
    await page.locator('.tvh-title', { hasText: 'The Lantern Keeper' }).waitFor();
    await page.locator('#view [data-act=stop]').click();
    await sentOf(page, sent, 'tv.stop');
    assert.equal(await page.locator('[data-testid=stop-ask]').count(), 0);
    await close();
  });

  test('another profile: Keep playing cancels, Stop it stops', async () => {
    await playing();
    const { page, sent, errors, close } = await open('bram', '#/tv');
    await page.locator('.tvh-title', { hasText: 'The Lantern Keeper' }).waitFor();
    await page.locator('#view [data-act=stop]').click();
    const ask = page.locator('[data-testid=stop-ask]');
    await ask.waitFor();
    assert.equal((await ask.locator('p').textContent()).trim(), 'Stop Ada’s film?');
    assert.equal(await page.locator('#view [data-act=stop]').count(), 0, 'the Stop key turned into the confirm row');
    assert.ok(await ask.locator('.btn.danger', { hasText: 'Stop it' }).isVisible());
    assert.deepEqual(await sizes(page, '[data-testid=stop-ask]'), []);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'stop-confirm-390-night.png') });
    await ask.locator('button', { hasText: 'Keep playing' }).click();
    await page.locator('#view [data-act=stop]').waitFor();
    assert.equal(sent.filter((m) => m.type === 'tv.stop').length, 0);
    await page.locator('#view [data-act=stop]').click();
    await ask.locator('button', { hasText: 'Stop it' }).click();
    await sentOf(page, sent, 'tv.stop');
    await page.locator('[data-testid=tv-idle]').waitFor();
    assert.deepEqual(errors, []);
    await close();
  });

  test('guest: episode and trailer wording; auto-cancel after 6 s and on a TV change', async () => {
    await playing({ kind: 'episode' });
    const { page, sent, close } = await open('cleo', '#/tv');
    await page.locator('#view [data-act=stop]').click();
    const ask = page.locator('[data-testid=stop-ask]');
    assert.equal((await ask.locator('p').textContent()).trim(), 'Stop Ada’s episode?');
    // Any TV change (here: a trailer starts) cancels.
    await playing({ kind: 'trailer', media_title: 'The Lantern Keeper (trailer)' });
    await page.locator('#view [data-act=stop]').waitFor();
    assert.equal(await ask.count(), 0);
    await page.locator('#view [data-act=stop]').click();
    assert.equal((await ask.locator('p').textContent()).trim(), 'Stop the trailer?');
    await page.waitForTimeout(6500);
    assert.equal(await ask.count(), 0, 'cancelled after 6 s');
    await page.locator('#view [data-act=stop]').waitFor();
    assert.equal(sent.filter((m) => m.type === 'tv.stop').length, 0);
    await close();
  });

  for (const [vp, mode] of [[TABLET, 'light'], [DESKTOP, 'dark'], [PHONE, 'light']]) {
    test(`confirm row fits ${vp.width} ${mode}`, async () => {
      await playing();
      const { page, close } = await open('bram', '#/tv', { viewport: vp, mode });
      await page.locator('#view [data-act=stop]').click();
      await page.locator('[data-testid=stop-ask]').waitFor();
      assert.deepEqual(await sizes(page, '[data-testid=stop-ask]'), []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');
      await close();
    });
  }
});

describe('desktop rail: Continue watching', () => {
  test('nothing playing: the viewer’s in-progress items; row → detail; play key → tv.play; hidden while playing', async () => {
    await idle();
    const { page, sent, errors, close } = await open('bram', '#/accounts', { viewport: DESKTOP });
    const rail = page.locator('#tv-rail');
    const cw = rail.locator('[data-testid=rail-resume]');
    await cw.waitFor();
    assert.match(await cw.locator('.kick').first().textContent(), /^CONTINUE WATCHING$/);
    const rows = cw.locator('.tvr-cw');
    assert.equal(await rows.count(), 2);
    // Most recent first: Bram's episode, then his film.
    const ep = rows.nth(0);
    assert.equal(await ep.locator('.tvr-cw-t').textContent(), 'The Quiet Observatory');
    assert.match(await ep.locator('.tvr-cw-s').textContent(), /^S1 · E1 · \d+ MIN LEFT$/);
    assert.ok(await ep.locator('img').count());
    assert.ok(await ep.locator('.prog span').count(), 'a progress bar');
    assert.deepEqual(await sizes(page, '[data-testid=rail-resume]'), []);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'rail-1280-night.png') });
    const href = await rows.nth(1).locator('a').getAttribute('href');
    assert.match(href, /^#\/item\/[0-9a-f]+$/);
    await rows.nth(1).locator('a').click();
    await page.waitForURL((u) => u.hash === href);
    await rows.nth(1).locator('[data-play]').click();
    const play = await sentOf(page, sent, 'tv.play');
    assert.equal(play.itemId, href.split('/').pop());
    // Something plays: the rail shows the remote, no list.
    await rail.locator('.tvr-title').waitFor();
    assert.equal(await cw.count(), 0);
    await idle();
    await cw.waitFor();
    assert.deepEqual(errors, []);
    await close();
  });

  test('day mode: the list renders with the same sizes', async () => {
    await idle();
    const { page, close } = await open('ada', '#/', { viewport: DESKTOP, mode: 'light' });
    const cw = page.locator('#tv-rail [data-testid=rail-resume]');
    await cw.waitFor();
    assert.equal(await cw.locator('.tvr-cw').count(), 2);
    assert.deepEqual(await sizes(page, '[data-testid=rail-resume]'), []);
    await close();
  });

  test('guest without an account: no list', async () => {
    await idle();
    const { page, close } = await open('cleo', '#/', { viewport: DESKTOP });
    await page.locator('#tv-rail .tvr-state').waitFor();
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('#tv-rail [data-testid=rail-resume]').count(), 0);
    await close();
  });
});

describe('one TV: no picker', () => {
  test('the rail header and the On the TV header stay plain text', async () => {
    const d = await open('ada', '#/', { viewport: DESKTOP });
    await d.page.locator('#tv-rail .kick').first().waitFor();
    assert.equal(await d.page.locator('[data-tvpick]').count(), 0);
    await d.close();
    const p = await open('ada', '#/tv');
    await p.page.locator('#view .kick').first().waitFor();
    assert.equal(await p.page.locator('[data-tvpick]').count(), 0);
    await p.close();
  });
});
