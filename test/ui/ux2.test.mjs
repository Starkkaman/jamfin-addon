// UI tests, 0.1.6 UX: the TV picker (two Jamfin TVs: the rail header / the On the TV header opens a small list with
// each TV's state; picking one sends tv.select and play, remote, busy alert and rail follow it) and the "Play S1 · E1"
// key on a series nobody has started (first unwatched episode; started series keep Resume / Next up).
// Stack: two fake TVs (Demo TV plays as Ada, Demo Projector is off). Ada + Bram linked.
// With JAMFIN_UX_SHOTS=<dir> the picker (390, night) and the series page (1280, day) are saved there.
// Run: pw-node --test --test-concurrency=1 test/ui/
/* global document, getComputedStyle */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { startStack, TIMEOUT, launchBrowser } from './stack.mjs';

const md5 = (s) => createHash('md5').update(s).digest('hex');
let stack, browser;

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const TV = md5('device:demo_tv');
const PROJECTOR = md5('device:demo_projector');
const SHOTS = process.env.JAMFIN_UX_SHOTS;
const OBSERVATORY = md5('series:The Quiet Observatory');
const FENNICK = md5('series:Neighbours of Fennick Lane');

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
/** Text ≥ 12 px and buttons / links ≥ 44 px tall inside `sel`. */
async function sizes(page, sel) {
  return page.evaluate((sel) => {
    const bad = [];
    for (const root of document.querySelectorAll(sel)) {
      for (const e of [root, ...root.querySelectorAll('*')]) {
        const r = e.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (own && parseFloat(getComputedStyle(e).fontSize) < 12) bad.push(`text ${e.className} ${getComputedStyle(e).fontSize}`);
        if ((e.tagName === 'BUTTON' || e.tagName === 'A') && r.height < 44) bad.push(`target ${e.className || e.tagName} ${r.height}`);
      }
    }
    return bad;
  }, sel);
}
const select = (who, tvId) => stack.command(who, { type: 'tv.select', tvId });

before(async () => {
  stack = await startStack({ env: { FAKE_HA_TVS: '2' } });
  await stack.link('ada');
  await stack.link('bram');
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await stack?.stop();
});

describe('TV picker (two TVs)', () => {
  test('desktop rail: header opens the list with each TV’s state; picking follows that TV', async () => {
    await select('ada', TV);
    const { page, sent, errors, close } = await open('ada', '#/', { viewport: DESKTOP });
    const pick = page.locator('#tv-rail [data-tvpick]');
    await pick.waitFor();
    assert.match(await pick.textContent(), /ON DEMO TV/);
    assert.equal(await pick.getAttribute('aria-expanded'), 'false');
    await pick.click();
    const list = page.locator('.tvmenu');
    await list.waitFor();
    assert.equal(await pick.getAttribute('aria-expanded'), 'true');
    const rows = list.locator('.menu-i');
    assert.equal(await rows.count(), 2);
    const text = await list.textContent();
    assert.match(text, /Demo TV.*Playing/s);
    assert.match(text, /Demo Projector.*Off/s);
    assert.equal(await list.locator('[aria-checked=true]').textContent().then((t) => /Demo TV/.test(t)), true);
    assert.deepEqual(await sizes(page, '.tvmenu'), []);
    await list.locator('.menu-i', { hasText: 'Demo Projector' }).click();
    const m = await sentOf(page, sent, 'tv.select');
    assert.equal(m.tvId, PROJECTOR);
    await list.waitFor({ state: 'detached' });
    await page.waitForFunction(() => /ON DEMO PROJECTOR/.test(document.querySelector('#tv-rail [data-tvpick]')?.textContent ?? ''));
    assert.match(await page.locator('#tv-rail').textContent(), /TV off/);
    // Escape closes without a pick.
    await page.locator('#tv-rail [data-tvpick]').click();
    await list.waitFor();
    await page.keyboard.press('Escape');
    await list.waitFor({ state: 'detached' });
    assert.equal(sent.filter((x) => x.type === 'tv.select').length, 1);
    assert.deepEqual(errors, []);
    await close();
  });

  test('play goes to the picked TV ("Starting on Demo Projector…") and the list follows its state', async () => {
    await select('ada', PROJECTOR);
    await stack.fakeHa({ op: 'delay', service: 'play_item', ms: 1500 });
    const film = md5('film:The Lantern Keeper');
    const { page, errors, close } = await open('ada', `#/item/${film}`, { viewport: DESKTOP });
    const play = page.locator('[data-testid=play]');
    await play.click();
    await page.waitForFunction(() => /Starting on Demo Projector…/.test(document.querySelector('[data-testid=play]')?.textContent ?? ''));
    await page.waitForFunction(() => /Playing on the TV/.test(document.querySelector('.dmain .quiet')?.textContent ?? ''));
    await stack.fakeHa({ op: 'delay', service: 'play_item', ms: 0 });
    await page.waitForFunction(() => /ON DEMO PROJECTOR/.test(document.querySelector('#tv-rail [data-tvpick]')?.textContent ?? '') && document.querySelector('#tv-rail .tvr-title'));
    await page.locator('#tv-rail [data-tvpick]').click();
    await page.waitForFunction(() => /Demo Projector.*Playing/s.test(document.querySelector('.tvmenu')?.textContent ?? ''));
    await page.keyboard.press('Escape');
    await stack.command('ada', { type: 'tv.stop' });
    assert.deepEqual(errors, []);
    await close();
  });

  test('phone: the On the TV header picks the TV; the remote follows (night, 390)', async () => {
    await select('ada', TV);
    const { page, sent, errors, close } = await open('ada', '#/tv');
    await page.locator('.tvh-title').waitFor();
    const pick = page.locator('#view [data-tvpick]');
    await pick.waitFor();
    assert.match(await pick.textContent(), /ON DEMO TV/);
    assert.equal(await page.locator('[data-strip] [data-tvpick]').count(), 0, 'the strip stays a link to the remote');
    await pick.click();
    await page.locator('.tvmenu').waitFor();
    assert.deepEqual(await sizes(page, '.tvmenu, #view [data-tvpick]'), []);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'picker-390-night.png') });
    await page.locator('.tvmenu .menu-i', { hasText: 'Demo Projector' }).click();
    assert.equal((await sentOf(page, sent, 'tv.select')).tvId, PROJECTOR);
    await page.locator('[data-testid=tv-idle]').waitFor();
    assert.match(await page.locator('#view [data-tvpick]').textContent(), /ON DEMO PROJECTOR/);
    assert.match(await page.locator('[data-testid=tv-idle]').textContent(), /Nothing is playing/);
    assert.deepEqual(errors, []);
    await close();
  });

  test('day mode picker keeps sizes; the busy alert goes when another TV is picked', async () => {
    const { page, errors, close } = await open('bram', '#/tv', { mode: 'light' });
    await page.locator('#view [data-tvpick]').click();
    await page.locator('.tvmenu').waitFor();
    assert.deepEqual(await sizes(page, '.tvmenu, #view [data-tvpick]'), []);
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
    await close();

    await select('bram', TV);
    const p2 = await open('bram', `#/item/${md5('episode:Neighbours of Fennick Lane:1:3')}`, { viewport: DESKTOP });
    await p2.page.locator('[data-testid=play]').click();
    await p2.page.locator('[data-testid=busy]').waitFor();
    await p2.page.locator('#tv-rail [data-tvpick]').click();
    await p2.page.locator('.tvmenu .menu-i', { hasText: 'Demo Projector' }).click();
    await p2.page.locator('[data-testid=busy]').waitFor({ state: 'detached' });
    assert.equal(await p2.page.locator('[data-testid=play]').isDisabled(), false);
    assert.deepEqual(p2.errors, []);
    await p2.close();
  });
});

describe('series nobody started', () => {
  test('Play S1 · E1 plays the first episode through the normal flow (busy alert included)', async () => {
    await select('ada', TV);
    const { page, sent, errors, close } = await open('ada', `#/item/${OBSERVATORY}`, { viewport: DESKTOP, mode: 'light' });
    const play = page.locator('[data-testid=play]');
    await play.waitFor();
    assert.equal((await play.textContent()).trim(), 'Play S1 · E1');
    assert.equal(await page.locator('[data-testid=from-start]').count(), 0);
    assert.deepEqual(await sizes(page, '.playbox'), []);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'series-1280-day.png') });
    await stack.fakeHa({ op: 'delay', service: 'play_item', ms: 1200 });
    await play.click();
    await page.waitForFunction(() => /Starting on Demo TV…/.test(document.querySelector('[data-testid=play]')?.textContent ?? ''));
    const m = await sentOf(page, sent, 'tv.play');
    assert.equal(m.itemId, md5('episode:The Quiet Observatory:1:1'));
    await page.waitForFunction(() => /Playing on the TV/.test(document.querySelector('.dmain .quiet')?.textContent ?? ''));
    await stack.fakeHa({ op: 'delay', service: 'play_item', ms: 0 });
    assert.deepEqual(errors, []);
    await close();
  });

  test('another profile on the TV: the busy alert, as for films', async () => {
    await select('bram', TV);
    // Bram's account has only a resume point on S1 · E1; the TV plays a film as Ada.
    await stack.fakeHa({ op: 'patch', entity_id: 'media_player.demo_tv', state: 'playing', attributes: { media_title: 'The Lantern Keeper', media_content_id: md5('film:The Lantern Keeper'), kind: 'film', media_position: 100, media_duration: 6240, media_position_updated_at: new Date().toISOString() } });
    const { page, sent, close } = await open('bram', `#/item/${OBSERVATORY}`);
    const play = page.locator('[data-testid=play]');
    await play.waitFor();
    assert.equal((await play.textContent()).trim(), 'Resume S1 · E1');
    await page.locator('[data-testid=from-start]').waitFor();
    await play.click();
    await page.locator('[data-testid=busy]').waitFor();
    assert.equal((await sentOf(page, sent, 'tv.play')).itemId, md5('episode:The Quiet Observatory:1:1'));
    await stack.command('ada', { type: 'tv.stop' });
    await close();
  });

  test('a started series keeps its next up', async () => {
    const { page, close } = await open('ada', `#/item/${FENNICK}`);
    const play = page.locator('[data-testid=play]');
    await play.waitFor();
    assert.equal((await play.textContent()).trim(), 'Play S1 · E3');
    await close();
  });
});
