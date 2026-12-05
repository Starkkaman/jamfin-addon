// UI tests for the 0.1.4 fixes: remote taps, slow plays ("Starting on <TV>…"), the busy alert's lifetime, the film
// page while the TV plays it, error vs note lines, contrast, clipping / targets, shell copy, chapter keys, readout
// format, Demo Library titles in the dev fake. Two stacks: the usual one (bias light on) and a protocol 1.3 one with
// a guest user (no profiles, no trailers on the TV).
// Run: pw-node --test --test-concurrency=1 test/ui/
/* global document, getComputedStyle, location */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { HA_USERS, startStack, TIMEOUT, launchBrowser } from './stack.mjs';

const md5 = (s) => createHash('md5').update(s).digest('hex');
const BASE = Number(process.env.JAMFIN_UI_PORT_BASE ?? 19000);
let stack, v13, browser;

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const MP = 'media_player.demo_tv';
const LANTERN = md5('film:The Lantern Keeper');
const ADA = { id: md5('user:ada'), name: 'Ada' };
const PLAYING = { media_title: 'The Lantern Keeper', media_content_id: LANTERN, media_duration: 6240, media_position: 2520, kind: 'film', active_profile: ADA };
const playing = (s = stack, extra = {}) => s.fakeHa({ op: 'patch', entity_id: MP, state: 'playing', attributes: { ...PLAYING, media_position_updated_at: new Date().toISOString(), ...extra } });

async function open(who, hash = '', { viewport = PHONE, scheme = 'dark', on = stack } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: scheme });
  const page = await ctx.newPage();
  page.setDefaultTimeout(TIMEOUT);
  const errors = [];
  const sent = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('websocket', (ws) => ws.on('framesent', (f) => { try { sent.push(JSON.parse(String(f.payload))); } catch { /* not JSON */ } }));
  await page.goto(on.page(who, hash));
  return { page, errors, sent, close: () => ctx.close() };
}
const text = async (page, sel) => ((await page.locator(sel).first().textContent()) ?? '').trim();
const strip = (page) => text(page, '[data-strip] .strip-state');

let films;
before(async () => {
  stack = await startStack({ env: { FAKE_HA_BIAS: '1' } });
  v13 = await startStack({ base: BASE + 400, env: { FAKE_HA_V13: '1', JAMFIN_GUEST_USER: 'Guest', JAMFIN_JELLYFIN_URL: `http://127.0.0.1:${BASE + 400 + 96}` } }); // 1.3 reports no server: the jellyfin_url option
  await stack.link('ada');
  await stack.link('bram');
  // The 1.3 stack: Ada (admin) links the guest account; Cleo (unlinked) browses and plays as the guest.
  const g = await v13.command('ada', { type: 'account.linkViaPassword', guest: true, username: 'Guest', password: '' });
  if (!g.ok) throw new Error(`guest link: ${g.code}`);
  browser = await launchBrowser();
  const api = async (p) => (await fetch(`http://127.0.0.1:${stack.ports.server}/api/library/${p}${p.includes('?') ? '&' : '?'}as=${HA_USERS.ada}`)).json();
  const { views } = await api('views');
  const movies = views.find((v) => v.kind === 'movies');
  const all = (await api(`items?parent=${movies.id}&limit=200`)).items;
  const withTrailer = [];
  for (const f of all) {
    if ((await api(`item/${f.id}`)).trailers.local.length) withTrailer.push(f);
    if (withTrailer.length >= 3) break;
  }
  const other = withTrailer.filter((f) => f.id !== LANTERN);
  films = { movies, a: other[0], b: other[1], plain: all.find((f) => f.id !== LANTERN && !withTrailer.includes(f)) };
});
after(async () => {
  await browser?.close();
  await stack?.stop();
  await v13?.stop();
});

describe('remote', () => {
  test('a tap outside the buttons sends no command (the theme’s data-mode is not a bias mode)', async () => {
    await playing();
    const { page, sent, close } = await open('ada', '#/tv');
    await page.locator('.tvh-title', { hasText: 'The Lantern Keeper' }).waitFor();
    await page.locator('#view .tvread').click();
    await page.locator('#view .tvh').click();
    await page.waitForTimeout(400);
    assert.deepEqual(sent.filter((m) => typeof m.type === 'string' && m.type.startsWith('tv.')).map((m) => m.type), []);
    await close();
  });

  test('one readout format (m:ss, h:mm:ss from an hour); next chapter is off on the last chapter', async () => {
    await playing();
    const { page, close } = await open('ada', '#/tv');
    await page.locator('.tvh-title', { hasText: 'The Lantern Keeper' }).waitFor();
    assert.match(await text(page, '[data-p=time]'), /^4\d:\d\d$/);
    assert.match(await text(page, '[data-p=left]'), /^\d:\d\d:\d\d$/);
    assert.equal(await page.locator('#view [data-act=next]').isDisabled(), false);
    await stack.command('ada', { type: 'tv.seek', seconds: 6100 });
    await page.waitForFunction(() => /^1:4\d:\d\d$/.test(document.querySelector('[data-p=time]')?.textContent ?? ''));
    await page.waitForFunction(() => document.querySelector('#view [data-act=next]')?.disabled === true);
    assert.equal(await page.locator('#view [data-act=prev]').isDisabled(), false);
    await close();
  });

  test('the header doesn’t say PLAYING while the TV is off', async () => {
    await stack.fakeHa({ op: 'patch', entity_id: MP, state: 'off', attributes: PLAYING });
    const { page, close } = await open('ada', '#/tv');
    await page.waitForFunction(() => /TV off/i.test(document.querySelector('[data-strip]')?.textContent ?? ''));
    const head = await page.locator('#view').textContent();
    assert.doesNotMatch(head, /PLAYING/);
    await close();
    await playing();
  });
});

describe('playing on the TV', () => {
  test('Play shows “Starting on Demo TV…” until the TV answers, then clears', async () => {
    await playing();
    await stack.fakeHa({ op: 'delay', service: 'play_item', ms: 1500 });
    try {
      const { page, close } = await open('ada', `#/item/${films.plain.id}`);
      const play = page.locator('[data-testid=play]');
      await play.click();
      await page.waitForFunction(() => /Starting on Demo TV…/.test(document.querySelector('[data-testid=play]')?.textContent ?? ''));
      assert.equal(await play.isDisabled(), true);
      await page.waitForFunction(() => /Playing on the TV/.test(document.querySelector('.dmain .quiet')?.textContent ?? ''), null, { timeout: 6000 });
      // The TV now plays this film: the page shows it instead of the buttons; nothing says "Starting" any more.
      await page.locator('[data-testid=now-on-tv]').waitFor();
      assert.doesNotMatch(await page.locator('#view').textContent(), /Starting on/);
      await close();
    } finally {
      await stack.fakeHa({ op: 'delay', service: 'play_item', ms: 0 });
    }
  });

  test('the busy alert goes away when the other profile stops', async () => {
    await playing();
    const { page, close } = await open('bram', `#/item/${films.a.id}`);
    await page.locator('[data-testid=play]').click();
    const alert = page.locator('[data-testid=busy]');
    await alert.waitFor();
    await stack.fakeHa({ op: 'patch', entity_id: MP, state: 'idle', attributes: { media_title: null, media_content_id: null, kind: null } });
    await alert.waitFor({ state: 'detached' });
    assert.equal(await page.locator('[data-testid=play]').isDisabled(), false);
    assert.equal(await page.locator('.hint:not([hidden])').count(), 0);
    await close();
  });

  test('“Got it” forces only the next play, even when that one fails', async () => {
    await playing();
    const { page, sent, close } = await open('bram', `#/item/${films.a.id}`);
    const plays = () => sent.filter((m) => m.type === 'tv.play');
    await page.locator('[data-testid=play]').click();
    const alert = page.locator('[data-testid=busy]');
    await alert.waitFor();
    await alert.getByRole('button', { name: 'Got it' }).click();
    await stack.fakeHa({ op: 'fail', service: 'play_item', translation_key: 'command_not_in_foreground' });
    try {
      await page.locator('[data-testid=trailer-tv]').click();
      await page.locator('.dmain .err').waitFor();
      assert.equal(plays()[1].force, true);
    } finally {
      await stack.fakeHa({ op: 'fail', service: null });
    }
    await page.locator('[data-testid=play]').click();
    await page.waitForFunction(() => document.querySelector('[data-testid=busy]') || /Playing on the TV/.test(document.querySelector('.dmain .quiet')?.textContent ?? ''));
    assert.equal(plays().length, 3);
    assert.equal(plays()[2].force, undefined);
    await close();
  });

  test('the film page of what the TV plays: live position and the remote instead of a stale Resume', async () => {
    await playing();
    const { page, close } = await open('ada', `#/item/${LANTERN}`);
    const now = page.locator('[data-testid=now-on-tv]');
    await now.waitFor();
    assert.match(await now.textContent(), /Playing on Demo TV · 4\d:\d\d/);
    assert.equal(await page.locator('[data-testid=play]').count(), 0);
    assert.equal(await page.locator('[data-testid=from-start]').count(), 0);
    assert.equal(await page.getByRole('link', { name: 'Open the remote' }).getAttribute('href'), '#/tv');
    const t1 = await now.textContent();
    await page.waitForTimeout(1300);
    assert.notEqual(await now.textContent(), t1, 'the position moves');
    await stack.fakeHa({ op: 'patch', entity_id: MP, state: 'paused', attributes: { media_position_updated_at: new Date().toISOString() } });
    await page.waitForFunction(() => /^Paused on Demo TV/.test(document.querySelector('[data-testid=now-on-tv]')?.textContent ?? ''));
    await stack.fakeHa({ op: 'patch', entity_id: MP, state: 'idle', attributes: { media_title: null, media_content_id: null, kind: null } });
    await page.locator('[data-testid=play]', { hasText: /Resume at 4\d:\d\d/ }).waitFor();
    assert.equal(await now.count(), 0);
    await close();
    await playing();
  });

  test('Demo Library titles in the dev fake after a play', async () => {
    const r = await stack.command('ada', { type: 'tv.play', itemId: films.plain.id });
    assert.equal(r.ok, true);
    const { page, close } = await open('ada', '#/');
    await page.waitForFunction((t) => (document.querySelector('[data-strip]')?.textContent ?? '').includes(t), films.plain.name);
    await close();
    await playing();
  });
});

describe('lines and notes (protocol 1.3, guest)', () => {
  test('the no-profile note is a quiet note; an unavailable refusal shows the server’s words as an error', async () => {
    const { page, close } = await open('cleo', `#/item/${films.a.id}`, { on: v13 });
    await page.locator('[data-testid=play]').click();
    const ok = page.locator('.dmain .quiet', { hasText: 'Playing on the TV' });
    await ok.waitFor();
    assert.match(await ok.textContent(), /no profile support/);
    assert.equal(await ok.getAttribute('role'), 'status');
    await page.locator('[data-testid=trailer-tv]').click();
    const err = page.locator('.dmain .err');
    await err.waitFor();
    assert.match(await err.textContent(), /can't play trailers yet \(needs a newer Jamfin\)/);
    assert.equal(await err.getAttribute('role'), 'alert');
    assert.equal(await page.locator('.dmain .quiet', { hasText: /trailer/i }).count(), 0, 'an error is not styled as a quiet line');
    await close();
  });
});

describe('shell', () => {
  test('TV strip: no “opens when you play” unless the integration can launch Jamfin', async () => {
    await stack.fakeHa({ op: 'patch', entity_id: MP, state: 'off', attributes: { media_title: null, media_content_id: null, kind: null } });
    const { page, close } = await open('ada', '#/');
    await page.waitForFunction(() => /TV off/.test(document.querySelector('[data-strip]')?.textContent ?? ''));
    assert.equal(await strip(page), 'TV off · Open Jamfin on the TV to play');
    await stack.fakeHa({ op: 'patch', entity_id: MP, attributes: { can_launch: true } });
    await page.waitForFunction(() => /Jamfin opens when you play/.test(document.querySelector('[data-strip]')?.textContent ?? ''));
    await stack.fakeHa({ op: 'patch', entity_id: MP, attributes: { can_launch: false } });
    await close();
    await playing();
  });

  test('the top bar title follows the view', async () => {
    const { page, close } = await open('ada', `#/item/${films.a.id}`);
    await page.waitForFunction((t) => document.querySelector('.top-title')?.textContent === t, films.a.name);
    await page.evaluate((h) => { location.hash = h; }, `#/browse/${films.movies.id}`);
    await page.waitForFunction((t) => document.querySelector('.top-title')?.textContent === t, films.movies.name);
    await page.evaluate(() => { location.hash = '#/tv'; });
    await page.waitForFunction(() => document.querySelector('.top-title')?.textContent === 'On the TV');
    await close();
  });
});

describe('contrast, clipping, targets', () => {
  /** Contrast of an element's text against a background colour (CSS colours from getComputedStyle). */
  const contrast = (page, setup) => page.evaluate((src) => {
    const { fg, bg } = new Function(src)();
    const rgb = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = (c) => { const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const [a, b] = [lum(fg), lum(bg)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }, setup);
  const HINT = `const h = document.createElement('p'); h.className = 'hint warn'; h.textContent = 'x'; document.querySelector('#view').append(h);
    return { fg: getComputedStyle(h).color, bg: getComputedStyle(document.body).backgroundColor };`;
  const NOW = `const l = document.createElement('div'); l.className = 'tvlist'; l.innerHTML = '<button class="lrow" aria-pressed="true"><span class="lrow-now">NOW</span></button>';
    document.querySelector('#view').append(l); return { fg: getComputedStyle(l.querySelector('.lrow-now')).color, bg: getComputedStyle(l.querySelector('.lrow')).backgroundColor };`;
  const GOLD = `const b = document.createElement('a'); b.className = 'btn gold'; b.textContent = 'x'; document.querySelector('#view').append(b);
    return { fg: getComputedStyle(b).color, bg: getComputedStyle(b).backgroundColor };`;
  const ERR = `const e = document.createElement('p'); e.className = 'err'; e.textContent = 'x'; document.querySelector('#view').append(e);
    return { fg: getComputedStyle(e).color, bg: getComputedStyle(document.body).backgroundColor };`;

  const AZOFF = `const b = document.createElement('button'); b.className = 'azl'; b.disabled = true; b.textContent = 'Q'; document.querySelector('#view').append(b);
    return { fg: getComputedStyle(b).color, bg: getComputedStyle(document.body).backgroundColor };`;

  for (const scheme of ['light', 'dark']) {
    test(`disabled A–Z letters ≥ 3:1 (${scheme === 'light' ? 'day' : 'night'})`, async () => {
      const { page, close } = await open('ada', '#/', { scheme });
      await page.locator('#view > *').first().waitFor();
      const c = await contrast(page, AZOFF);
      assert.ok(c >= 3, `${c.toFixed(2)}:1`);
      await close();
    });
    test(`text contrast ≥ 4.5:1 (${scheme === 'light' ? 'day' : 'night'}): busy hint, NOW, gold buttons, error lines`, async () => {
      const { page, close } = await open('ada', '#/', { scheme });
      await page.locator('#view > *').first().waitFor();
      for (const [name, src] of Object.entries({ HINT, NOW, GOLD, ERR })) {
        const c = await contrast(page, src);
        assert.ok(c >= 4.5, `${name} ${c.toFixed(2)}:1`);
      }
      await close();
    });
  }

  test('desktop rail: SUBTITLES fits its column', async () => {
    await playing();
    const { page, close } = await open('ada', '#/', { viewport: DESKTOP });
    await page.locator('.tvr-row .kick', { hasText: 'SUBTITLES' }).waitFor();
    const over = await page.evaluate(() => [...document.querySelectorAll('.tvr-row .kick')].map((k) => k.scrollWidth - k.clientWidth));
    assert.ok(over.every((o) => o <= 0), `overflow ${over}`);
    await close();
  });

  test('A–Z letters are 44 px wide targets; the filter chips scroll with an edge fade', async () => {
    const { page, close } = await open('ada', `#/browse/${films.movies.id}`, { viewport: { width: 360, height: 760 } });
    await page.locator('.azl').first().waitFor();
    const widths = await page.evaluate(() => [...document.querySelectorAll('.azl')].map((b) => b.getBoundingClientRect().width));
    assert.ok(widths.every((w) => w >= 44), `A–Z widths ${widths.slice(0, 3)}`);
    const tools = await page.evaluate(() => {
      const t = document.querySelector('.tools');
      return { scrolls: t.scrollWidth > t.clientWidth, overflow: getComputedStyle(t).overflowX, fade: getComputedStyle(t, '::after').content };
    });
    assert.equal(tools.overflow, 'auto');
    assert.ok(tools.scrolls, 'the chips run past the edge at 360 px');
    assert.notEqual(tools.fade, 'none', 'an edge fade');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
    await close();
  });
});
