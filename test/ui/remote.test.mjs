// UI tests, web app part B (1/2): the On the TV remote, the desktop TV rail, movie night (setup + live phases),
// layout rules for these screens. The dev stack with the bias light (FAKE_HA_BIAS=1); the fake TV plays as Ada.
// The fake HA's test control (stack.fakeHa) patches entities to reach states the simulation doesn't (segments,
// tie / bracket phases, bias unavailable).
// Run: pw-node --test --test-concurrency=1 test/ui/
/* global document, getComputedStyle, innerWidth, innerHeight, localStorage, location, sessionStorage, window */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { after, before, describe, test } from 'node:test';
import { startStack, TIMEOUT } from './stack.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const md5 = (s) => createHash('md5').update(s).digest('hex');
let stack, browser;

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const MP = 'media_player.demo_tv';
const NIGHT = 'sensor.demo_tv_movie_night';
const JOIN_URL = 'http://demo-tv.invalid:8097/join/DEMO42';
const BIAS = (o) => ({ bias: { available: true, on: false, mode: 'picture', modes: ['picture', 'film', 'warm'], brightness: 60, ...o } });
const PLAYING = { media_title: 'The Lantern Keeper', media_content_id: md5('film:The Lantern Keeper'), media_duration: 6240, media_position: 2520, kind: 'film' };

async function open(who, hash = '', { viewport = PHONE } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: 'dark' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(TIMEOUT);
  const errors = [];
  const sent = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('websocket', (ws) => ws.on('framesent', (f) => { try { sent.push(JSON.parse(String(f.payload))); } catch { /* not JSON */ } }));
  await page.goto(stack.page(who, hash));
  return { ctx, page, errors, sent, close: () => ctx.close() };
}
/** Wait until a command of this type was sent; returns it. */
async function sentOf(page, sent, type, pred = () => true) {
  const t0 = Date.now();
  for (;;) {
    const m = sent.find((x) => x.type === type && pred(x));
    if (m) return m;
    if (Date.now() - t0 > TIMEOUT) throw new Error(`${type} not sent: ${JSON.stringify(sent.map((x) => x.type))}`);
    await page.waitForTimeout(50);
  }
}
const text = (page, sel) => page.locator(sel).first().textContent();
const playing = () => stack.fakeHa({ op: 'patch', entity_id: MP, state: 'playing', attributes: { ...PLAYING, media_position_updated_at: new Date().toISOString() } });

before(async () => {
  stack = await startStack({ env: { FAKE_HA_BIAS: '1' } });
  await stack.link('ada');
  await stack.link('bram');
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await stack?.stop();
});

describe('On the TV', () => {
  test('header, a moving readout, play / pause', async () => {
    await playing();
    const { page, sent, errors, close } = await open('ada', '#/tv');
    await page.locator('.tvh-title', { hasText: 'The Lantern Keeper' }).waitFor();
    assert.equal(await text(page, '.tvh .kick'), 'PLAYING · AS ADA');
    assert.match(await text(page, '.tvh-ch'), /^Ch 2 · The harbour$/);
    assert.equal(await page.locator('.scrub-ticks i').count(), 3, 'one tick per chapter after the first');
    const t1 = await text(page, '[data-p=time]');
    await page.waitForTimeout(1300);
    assert.notEqual(await text(page, '[data-p=time]'), t1, 'the readout moves while playing');
    assert.match(t1, /^00:4\d:\d\d$/);
    await page.locator('#view [data-act=toggle][aria-label=Pause]').click();
    await sentOf(page, sent, 'tv.toggle');
    await page.locator('#view [data-act=toggle][aria-label=Play]').waitFor();
    await page.locator('.tvh .kick', { hasText: 'PAUSED' }).waitFor();
    await page.locator('#view [data-act=toggle]').click();
    await page.locator('#view [data-act=toggle][aria-label=Pause]').waitFor();
    assert.deepEqual(errors, []);
    await close();
  });

  test('scrubber: drag previews, release sends tv.seek; −10 / +30 / chapter steps', async () => {
    const { page, sent, close } = await open('ada', '#/tv');
    const sc = page.locator('#view [data-p=scrub]');
    await sc.waitFor();
    const box = await sc.boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.35, y, { steps: 4 });
    await page.mouse.move(box.x + box.width * 0.5, y, { steps: 4 });
    assert.equal(sent.filter((m) => m.type === 'tv.seek').length, 0, 'no seek while dragging');
    assert.match(await text(page, '[data-p=time]'), /^00:5[12]:\d\d$/, 'the readout previews the drag');
    await page.mouse.up();
    const seek = await sentOf(page, sent, 'tv.seek');
    assert.ok(Math.abs(seek.seconds - 3120) < 80, `seek to ${seek.seconds}`);
    await page.waitForFunction(() => /^00:5[12]:/.test(document.querySelector('[data-p=time]')?.textContent ?? ''));
    await page.locator('#view [data-act=back]').click();
    await sentOf(page, sent, 'tv.seek', (m) => m !== seek && m.seconds < seek.seconds);
    await page.locator('#view [data-act=next]').click();
    await sentOf(page, sent, 'tv.stepChapter', (m) => m.delta === 1);
    await page.locator('#view [data-act=prev]').click();
    await sentOf(page, sent, 'tv.stepChapter', (m) => m.delta === -1);
    await close();
  });

  test('chapter tap, audio and subtitle select (current marked)', async () => {
    const { page, sent, close } = await open('ada', '#/tv');
    await page.locator('.lrow', { hasText: 'Lights out' }).click();
    assert.equal((await sentOf(page, sent, 'tv.chapter')).index, 2);
    await page.locator('.lrow[aria-pressed=true]', { hasText: 'Lights out' }).waitFor();
    assert.match(await text(page, '.lrow[aria-pressed=true]'), /NOW/);
    await page.locator('[data-tab=audio]').click();
    await page.locator('.lrow[aria-pressed=true]', { hasText: 'English - AAC - Stereo' }).waitFor();
    await page.locator('.lrow', { hasText: 'Commentary' }).click();
    assert.equal((await sentOf(page, sent, 'tv.audio')).option, 'Commentary - AAC - Stereo');
    await page.locator('.lrow[aria-pressed=true]', { hasText: 'Commentary' }).waitFor();
    await page.locator('[data-tab=subtitles]').click();
    await page.locator('.lrow', { hasText: 'English' }).click();
    assert.equal((await sentOf(page, sent, 'tv.subtitles')).option, 'English');
    await page.locator('.lrow[aria-pressed=true]', { hasText: 'English' }).waitFor();
    await close();
  });

  test('Skip <segment> shows while one is skippable', async () => {
    const { page, sent, close } = await open('ada', '#/tv');
    await page.locator('#view [data-p=scrub]').waitFor();
    assert.equal(await page.locator('#view [data-p=skip]').isVisible(), false);
    await stack.fakeHa({ op: 'patch', entity_id: 'sensor.demo_tv_segment', state: 'intro', attributes: { start: 2500, end: 2700, action: 'skip' } });
    await page.locator('#view [data-p=skip]', { hasText: 'Skip intro' }).click();
    await sentOf(page, sent, 'tv.skipSegment');
    await page.locator('#view [data-p=skip]').waitFor({ state: 'hidden' });
    await close();
  });

  test('bias light: hidden when unavailable; switch, modes, brightness → tv.bias', async () => {
    await stack.fakeHa({ op: 'patch', entity_id: MP, attributes: BIAS({ available: false }) });
    const { page, sent, close } = await open('ada', '#/tv');
    await page.locator('#view [data-p=scrub]').waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#view [data-p=bias]').isVisible(), false);
    await stack.fakeHa({ op: 'patch', entity_id: MP, attributes: BIAS({}) });
    await page.locator('#view [data-p=bias]').waitFor();
    assert.equal(await text(page, '[data-testid=bias-line]'), 'Off');
    assert.equal(await page.locator('.mode').count(), 0, 'modes only while on');
    await page.locator('.bias [role=switch]').click();
    assert.equal((await sentOf(page, sent, 'tv.bias')).on, true);
    await page.locator('.bias [role=switch][aria-checked=true]').waitFor();
    assert.deepEqual(await page.locator('.mode').allTextContents(), ['Match the picture', 'Film colour', 'Warm white']);
    await page.locator('.mode', { hasText: 'Film colour' }).click();
    assert.equal((await sentOf(page, sent, 'tv.bias', (m) => m.mode)).mode, 'film');
    await page.locator('.mode[aria-pressed=true]', { hasText: 'Film colour' }).waitFor();
    await page.locator('#view [data-act=bright]').fill('80');
    assert.equal((await sentOf(page, sent, 'tv.bias', (m) => m.brightness !== undefined)).brightness, 80);
    await close();
  });

  test('Stop → tv.stop; nothing playing shows the idle card with its links', async () => {
    const { page, sent, close } = await open('ada', '#/tv');
    await page.locator('#view [data-act=stop]').click();
    await sentOf(page, sent, 'tv.stop');
    const idle = page.locator('[data-testid=tv-idle]');
    await idle.waitFor();
    assert.equal(await idle.locator('a', { hasText: 'Open the library' }).getAttribute('href'), '#/');
    assert.equal(await idle.locator('a', { hasText: 'Start a movie night' }).getAttribute('href'), '#/night');
    await playing();
    await page.locator('#view [data-p=scrub]').waitFor();
    await close();
  });
});

describe('desktop TV rail', () => {
  test('artwork, progress, transport, pickers, bias switch; no movie night button', async () => {
    await stack.fakeHa({ op: 'patch', entity_id: MP, attributes: BIAS({ on: false }) });
    const { page, sent, errors, close } = await open('ada', '#/', { viewport: DESKTOP });
    const rail = page.locator('#tv-rail');
    await rail.locator('.tvr-title', { hasText: 'The Lantern Keeper' }).waitFor();
    assert.match(await rail.locator('.kick').first().textContent(), /^ON DEMO TV · AS ADA$/);
    assert.ok(await rail.locator('.tvr-art').isVisible());
    await rail.locator('[data-act=fwd]').click();
    await sentOf(page, sent, 'tv.seek');
    await rail.locator('[data-act=toggle]').click();
    await sentOf(page, sent, 'tv.toggle');
    await rail.locator('[data-pick=chapter]').click();
    await page.locator('.menu .menu-i', { hasText: 'Morning' }).click();
    assert.equal((await sentOf(page, sent, 'tv.chapter')).index, 3);
    await rail.locator('[data-pick=audio]').click();
    await page.locator('.menu .menu-i', { hasText: 'English - AAC' }).click();
    await sentOf(page, sent, 'tv.audio');
    await rail.locator('[role=switch]').click();
    await sentOf(page, sent, 'tv.bias', (m) => m.on === true);
    assert.equal(await rail.locator('a[href="#/night"], [data-act=night]').count(), 0);
    await stack.command('ada', { type: 'tv.resume' });
    assert.deepEqual(errors, []);
    await close();
  });
});

describe('movie night', () => {
  test('setup sends night.start with the fields; the lobby renders with the host', async () => {
    const { page, sent, close } = await open('ada', '#/night');
    await page.locator('[data-theme-pick="Clockwork classics"]').click();
    await page.locator('#view [data-act=more]').click();
    await page.locator('#view [data-act=more]').click();
    assert.equal(await text(page, '[data-p=picks]'), '4');
    await page.locator('#view [data-act=rating]').click();
    await page.locator('.menu [data-value="PG-13"]').click();
    await page.locator('#view [data-act=length]').click();
    await page.locator('.menu [data-value="120"]').click();
    await page.locator('#view [data-act=unwatched]').click();
    assert.match(await text(page, '.person-row'), /Ada.*You · host/);
    await page.locator('#view [data-act=start]', { hasText: 'Open the lobby on Demo TV' }).click();
    const m = await sentOf(page, sent, 'night.start');
    assert.deepEqual({ ...m, id: undefined }, { type: 'night.start', id: undefined, theme: 'Clockwork classics', picksPerPlayer: 4, maxRating: 'PG-13', maxMinutes: 120, unwatchedOnly: true });
    await page.locator('.ncard h2', { hasText: 'The lobby is open' }).waitFor();
    assert.match(await text(page, '.nlive .person-row'), /Ada\s*HOST/);
    await page.locator('[data-testid=host-keys]').waitFor();
    await close();
  });

  test('join opens the join URL in a new tab; the URL never appears in the page', async () => {
    const { ctx, page, close } = await open('bram', '#/night');
    await ctx.route('http://demo-tv.invalid:8097/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<p>join</p>' }));
    await page.locator('#view [data-act=join]').waitFor();
    assert.equal(await page.locator('[data-testid=host-keys]').count(), 0, 'no host keys for a non-admin guest player');
    const [popup] = await Promise.all([ctx.waitForEvent('page'), page.locator('#view [data-act=join]').click()]);
    await popup.waitForURL(JOIN_URL);
    await page.locator('.nlive .quiet', { hasText: 'new tab' }).waitFor();
    const leaked = await page.evaluate((u) => {
      const all = document.documentElement.outerHTML + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
      return all.includes(u) || all.includes('DEMO42');
    }, JOIN_URL);
    assert.equal(leaked, false);
    assert.equal(await popup.evaluate(() => window.opener), null);
    await close();
  });

  test('phases render as the night advances; host keys; trailer; champion → Play it on the TV', async () => {
    const host = await open('ada', '#/night');
    const guest = await open('bram', '#/night');
    const { page, sent } = host;
    await page.locator('[data-control=reveal]').click();
    await page.locator('.ncard h2', { hasText: 'Revealing the films' }).waitFor();
    await page.locator('[data-control=show_now]').click();
    await page.locator('.ncard h2', { hasText: 'Head to head' }).waitFor();
    assert.equal(await page.locator('.vs .side').count(), 2);
    assert.match(await text(page, '[data-ends]'), /^0:[0-3]\d$/);
    await page.locator('.side[data-side=b] [data-act=trailer]').click();
    assert.equal((await sentOf(page, sent, 'night.trailer')).side, 'b');
    await page.locator('.nlive .quiet', { hasText: 'trailer' }).waitFor();
    // Bram (not host, not admin) sees the match but no host keys.
    await guest.page.locator('.ncard h2', { hasText: 'Head to head' }).waitFor();
    assert.equal(await guest.page.locator('[data-testid=host-keys]').count(), 0);
    // A non-host night.control is refused by the server too.
    const r = await stack.command('bram', { type: 'night.control', command: 'end' });
    assert.equal(r.code, 'forbidden');
    // Pause / Resume follows auto_advance.
    await page.locator('[data-control=pause]').click();
    await page.locator('[data-control=resume]').waitFor();
    await page.locator('[data-control=resume]').click();
    await page.locator('[data-control=pause]').waitFor();
    // Tie (patched): the coin.
    await stack.fakeHa({ op: 'patch', entity_id: NIGHT, state: 'tie' });
    await page.locator('.ncard h2', { hasText: 'It’s a tie' }).waitFor();
    await page.locator('[data-control=flip_now]').click();
    await page.locator('.ncard h2', { hasText: 'Tonight’s film' }).waitFor();
    assert.match(await text(page, '.champ-t'), /won the final 1–0 on a coin flip/);
    await page.locator('#view [data-act=play]', { hasText: 'Play it on the TV' }).click();
    const play = await sentOf(page, sent, 'tv.play');
    assert.equal(play.itemId, md5('film:The Lantern Keeper'));
    await page.locator('.nlive .quiet', { hasText: 'Playing on the TV' }).waitFor();
    // Bracket (patched) renders too.
    await stack.fakeHa({ op: 'patch', entity_id: NIGHT, state: 'bracket', attributes: { round_name: 'Semi-final' } });
    await page.locator('.ncard h2', { hasText: 'The bracket' }).waitFor();
    await page.locator('[data-control=end]').click();
    await page.locator('#view [data-act=start]').waitFor();
    await guest.page.locator('#view [data-act=start]').waitFor();
    await host.close();
    await guest.close();
  });
});

describe('layout rules (B screens)', () => {
  const routes = ['#/tv', '#/night', '#/accounts'];
  for (const width of [360, 390, 411, 1280]) {
    test(`no horizontal overflow at ${width} px`, async () => {
      const { page, close } = await open('ada', '#/tv', { viewport: { width, height: 800 } });
      for (const h of routes) {
        await page.evaluate((x) => { location.hash = x; }, h);
        await page.waitForTimeout(500);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(over <= 0, `${h} at ${width}: ${over}px too wide`);
      }
      await close();
    });
  }

  for (const vp of [PHONE, DESKTOP]) {
    test(`text ≥ 12 px and targets ≥ 44 px (${vp.width} px)`, async () => {
      await stack.fakeHa({ op: 'patch', entity_id: MP, attributes: BIAS({ on: true }) });
      const { page, close } = await open('ada', '#/tv', { viewport: vp });
      for (const h of routes) {
        await page.evaluate((x) => { location.hash = x; }, h);
        await page.waitForTimeout(600);
        const bad = await page.evaluate(() => {
          const out = [];
          const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && r.bottom > 0 && r.top < innerHeight; };
          for (const e of document.querySelectorAll('body *')) {
            if (!visible(e)) continue;
            const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
            if (own && parseFloat(getComputedStyle(e).fontSize) < 12) out.push(`text ${e.className || e.tagName} ${getComputedStyle(e).fontSize}`);
          }
          for (const e of document.querySelectorAll('a[href], button, input, [role=tab], [role=slider]')) {
            if (!visible(e)) continue;
            const r = e.getBoundingClientRect();
            if (r.height < 44 || r.width < 44) out.push(`target ${e.className || e.tagName} "${(e.textContent || '').trim().slice(0, 20)}" ${Math.round(r.width)}×${Math.round(r.height)}`);
          }
          return out;
        });
        assert.deepEqual(bad, [], h);
      }
      await stack.fakeHa({ op: 'patch', entity_id: MP, attributes: BIAS({ on: false }) });
      await close();
    });
  }

  test('On the TV fits 360×720 without page scroll (the list scrolls inside)', async () => {
    const { page, close } = await open('ada', '#/tv', { viewport: { width: 360, height: 720 } });
    await page.locator('#view [data-p=scrub]').waitFor();
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), 0);
    const stop = await page.locator('#view [data-act=stop]').boundingBox();
    const nav = await page.locator('.bnav').boundingBox();
    assert.ok(stop.y + stop.height <= nav.y, 'Stop sits above the bottom nav');
    await close();
  });
});
