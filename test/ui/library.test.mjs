// UI tests, web app part A: the shell, Library home, media browser, detail, busy alert, trailer player, layout rules.
// The real dev stack (fake Jellyfin "Demo Library" + fake HA "Demo Home" + Jamfin server + Vite) in Chromium.
// Run: pw-node --test --test-concurrency=1 test/ui/   (Playwright comes from pw-node's NODE_PATH).
// HA users: Ada (linked to Jellyfin Ada; the Demo TV plays as her), Bram (linked to Bram), Cleo (not linked, no guest).
/* global document, getComputedStyle, innerWidth, innerHeight, location, window */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { HA_USERS, startStack, TIMEOUT, launchBrowser } from './stack.mjs';

let stack, browser;

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

/** A page as an HA user; records page errors and the websocket frames it sends. */
async function open(who, hash = '', { viewport = PHONE, scheme = 'dark', search = '' } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: scheme });
  const page = await ctx.newPage();
  page.setDefaultTimeout(TIMEOUT);
  const errors = [];
  const sent = [];
  const requests = [];
  page.on('request', (r) => requests.push(r.url()));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('websocket', (ws) => ws.on('framesent', (f) => { try { sent.push(JSON.parse(String(f.payload))); } catch { /* not JSON */ } }));
  await page.goto(stack.page(who, `${search}${hash}`));
  return { page, errors, sent, requests, close: () => ctx.close() };
}
const hashOf = (page) => page.evaluate(() => location.hash);
const cards = (page) => page.locator('[data-testid=grid] .card');
async function countText(page) { return (await page.locator('[data-testid=count]').textContent()) ?? ''; }

let ids;
before(async () => {
  stack = await startStack();
  await stack.link('ada');
  await stack.link('bram');
  browser = await launchBrowser();
  // Demo Library ids through the API (as Ada).
  const api = async (p) => (await fetch(`http://127.0.0.1:${stack.ports.server}/api/library/${p}${p.includes('?') ? '&' : '?'}as=${HA_USERS.ada}`)).json();
  const { views } = await api('views');
  const films = views.find((v) => v.kind === 'movies');
  const shows = views.find((v) => v.kind === 'tvshows');
  const all = (await api(`items?parent=${films.id}&limit=200`)).items;
  let withTrailer = null;
  for (const f of all) {
    const d = await api(`item/${f.id}`);
    // Not the film the fake TV plays (its page shows the live position and the remote instead of Play).
    if (d.trailers.local.length && d.name !== 'The Lantern Keeper') { withTrailer = d; break; }
  }
  const series = (await api(`items?parent=${shows.id}`)).items.find((s) => s.name);
  ids = { films, shows, filmCount: all.length, withTrailer, series };
});
after(async () => {
  await browser?.close();
  await stack?.stop();
});

describe('shell', () => {
  test('nav entries and the B routes (#/tv, #/night, #/accounts) mount their views', async () => {
    const { page, errors, close } = await open('ada', '#/');
    for (const [hash, title, nav] of [['#/tv', 'On the TV', 'tv'], ['#/night', 'Movie night', 'night'], ['#/accounts', 'Accounts', 'accounts']]) {
      await page.locator(`.bnav a[href="${hash}"]`).click();
      await page.waitForFunction((t) => document.querySelector('.top-title')?.textContent === t, title);
      assert.equal(await page.locator('.bnav a.on').getAttribute('data-nav'), nav);
    }
    await page.locator('.bnav a[href="#/"]').click();
    await page.locator('.home .sec').first().waitFor();
    assert.deepEqual(errors, []);
    await close();
  });

  test('user chip: name + linked; the TV strip links to #/tv', async () => {
    const { page, close } = await open('ada', '#/');
    await page.locator('[data-chip][data-state=linked]').waitFor();
    assert.match(await page.locator('[data-chip]').textContent(), /Ada/);
    const strip = page.locator('[data-strip]');
    await page.waitForFunction(() => /Playing/.test(document.querySelector('[data-strip]')?.textContent ?? ''));
    assert.equal(await strip.getAttribute('href'), '#/tv');
    assert.match(await strip.textContent(), /DEMO TV/);
    await close();
  });

  test('not linked and no guest: a friendly card linking to #/accounts', async () => {
    const { page, close } = await open('cleo', '#/');
    const card = page.locator('[data-testid=not-linked]');
    await card.waitFor();
    assert.equal(await card.locator('a').getAttribute('href'), '#/accounts');
    await page.locator('[data-chip][data-state=unlinked]').waitFor();
    await close();
  });
});

describe('library home', () => {
  test('rows render: continue watching with progress, next up, recently added, collections', async () => {
    const { page, errors, close } = await open('ada', '#/');
    await page.locator('.home .sec').first().waitFor();
    const heads = await page.locator('.home .sec h2').allTextContents();
    assert.ok(heads.some((h) => h.startsWith('CONTINUE WATCHING')), heads.join());
    assert.ok(heads.includes('NEXT UP'), heads.join());
    assert.ok(heads.some((h) => h.startsWith('RECENTLY ADDED')), heads.join());
    assert.ok(heads.includes('COLLECTIONS'), heads.join());
    assert.ok((await page.locator('.row.wide .card .prog').count()) >= 1, 'progress bars on continue watching');
    assert.ok((await page.locator('.row.posters .card').count()) >= 4);
    // See all → the browser sorted by date added.
    await page.locator('.sec .seeall').first().click();
    await page.locator('[data-testid=grid] .card').first().waitFor();
    assert.match(await hashOf(page), /^#\/browse\/[0-9a-f]+\?sort=added$/);
    assert.match(await countText(page), /RECENTLY ADDED/);
    assert.deepEqual(errors, []);
    await close();
  });
});

describe('media browser', () => {
  test('tabs, sort, filters, A–Z update the grid and the URL; Back undoes', async () => {
    const { page, errors, close } = await open('ada', '#/browse');
    await page.waitForFunction(() => /^#\/browse\/[0-9a-f]+/.test(location.hash));
    await cards(page).first().waitFor();
    assert.match(await countText(page), new RegExp(`· ${ids.filmCount} · A–Z`));
    // Sort: Year (newest first).
    await page.locator('[data-testid=sort]').click();
    await page.locator('.menu [data-value="s:year"]').click();
    await page.waitForFunction(() => location.hash.includes('sort=year'));
    await page.waitForFunction(() => /YEAR/.test(document.querySelector('[data-testid=count]')?.textContent ?? ''));
    const years = (await page.locator('[data-testid=grid] .card .cm').allTextContents()).slice(0, 6).map((t) => Number(t.slice(0, 4)));
    assert.deepEqual(years, [...years].sort((a, b) => b - a));
    // Order: ascending.
    await page.locator('[data-testid=sort]').click();
    await page.locator('.menu [data-value="o:asc"]').click();
    await page.waitForFunction(() => location.hash.includes('order=asc'));
    // Filter: Unwatched → "N OF total".
    await page.locator('[data-filter=unwatched]').click();
    await page.waitForFunction(() => location.hash.includes('filters=unwatched'));
    await page.waitForFunction(() => / OF /.test(document.querySelector('[data-testid=count]')?.textContent ?? ''));
    assert.equal(await page.locator('[data-filter=unwatched]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('[data-testid=grid] .tick').count(), 0, 'no watched ticks under Unwatched');
    // Decade menu.
    await page.locator('[data-menu=decade]').click();
    await page.locator('.menu [data-value="2000"]').click();
    await page.waitForFunction(() => location.hash.includes('decade=2000'));
    await page.waitForFunction(() => [...document.querySelectorAll('[data-testid=grid] .card .cm')].every((e) => e.textContent.startsWith('200')));
    // Back: the decade goes, unwatched stays.
    await page.goBack();
    await page.waitForFunction(() => !location.hash.includes('decade='));
    assert.match(await hashOf(page), /filters=unwatched/);
    assert.equal(await page.locator('[data-menu=decade]').getAttribute('aria-pressed'), 'false');
    // A–Z: letters from /letters; disabled ones can't be tapped; a letter filters.
    const enabled = page.locator('.az .azl:not([disabled])');
    await page.waitForFunction(() => document.querySelectorAll('.az .azl[disabled]').length > 0);
    const letter = await enabled.nth(1).getAttribute('data-letter');
    await enabled.nth(1).click();
    await page.waitForFunction((l) => location.hash.includes(`letter=${encodeURIComponent(l)}`), letter);
    await page.waitForFunction((l) => (document.querySelector('[data-testid=count]')?.textContent ?? '').includes(`LETTER ${l}`), letter);
    assert.ok((await cards(page).count()) >= 1);
    // Tabs: Shows.
    await page.locator('.tabs [role=tab]', { hasText: ids.shows.name }).click();
    await page.waitForFunction((id) => location.hash === `#/browse/${id}`, ids.shows.id);
    await page.waitForFunction(() => /^SHOWS/.test(document.querySelector('[data-testid=count]')?.textContent ?? ''));
    assert.equal(await page.locator('.tabs [aria-selected=true]').textContent(), ids.shows.name);
    assert.deepEqual(errors, []);
    await close();
  });

  test('search in the browser: debounced, in the URL, results in the grid', async () => {
    const { page, close } = await open('ada', `#/browse/${ids.films.id}`);
    await cards(page).first().waitFor();
    const first = (await cards(page).first().getAttribute('aria-label')).split(' ').slice(-1)[0];
    await page.locator('[data-testid=browse-q]').fill(first);
    await page.waitForFunction((q) => location.hash.includes(`q=${encodeURIComponent(q)}`), first);
    await page.waitForFunction(() => /RESULTS? FOR/.test(document.querySelector('[data-testid=count]')?.textContent ?? ''));
    assert.ok((await cards(page).count()) >= 1);
    assert.equal(await page.locator('.az').isHidden(), true);
    await close();
  });

  test('infinite scroll pages through the library', async () => {
    const { page, requests, close } = await open('ada', `#/browse/${ids.films.id}`, { search: '&pagesize=12' });
    const starts = () => new Set(requests.map((u) => /api\/library\/items\?.*start=(\d+)/.exec(u)?.[1]).filter(Boolean).map(Number));
    await cards(page).first().waitFor();
    const t0 = Date.now();
    while ((await cards(page).count()) < ids.filmCount && Date.now() - t0 < TIMEOUT) {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(200);
    }
    assert.equal(await cards(page).count(), ids.filmCount, `starts: ${[...starts()]}`);
    assert.ok(starts().has(12) && starts().has(24), `paged: ${[...starts()]}`);
    const names = await cards(page).evaluateAll((els) => els.map((e) => e.dataset.id));
    assert.equal(new Set(names).size, names.length, 'no duplicates across pages');
    await close();
  });

  test('search view (#/search?q=) groups results', async () => {
    const { page, close } = await open('ada', '#/search?q=the');
    await page.locator('[data-testid=count]').waitFor();
    const heads = await page.locator('.search .sec h2').allTextContents();
    assert.ok(heads.some((h) => h.startsWith('FILMS')), heads.join());
    await close();
  });
});

describe('detail', () => {
  test('a film: meta, play, trailer buttons, in this file, cast; watched toggles', async () => {
    const f = ids.withTrailer;
    const { page, errors, close } = await open('ada', `#/item/${f.id}`);
    await page.locator('[data-testid=meta]').waitFor();
    assert.match(await page.locator('[data-testid=meta]').textContent(), new RegExp(String(f.year)));
    await page.locator('[data-testid=play]').waitFor();
    await page.locator('[data-testid=trailer-phone]').waitFor();
    await page.locator('[data-testid=trailer-tv]').waitFor();
    assert.match(await page.locator('[data-testid=in-file]').textContent(), /Audio: .*chapters/s);
    assert.ok((await page.locator('.people .person').count()) >= 1);
    const w = page.locator('[data-testid=watched]');
    const was = await w.getAttribute('aria-pressed');
    await w.click();
    await page.waitForFunction((v) => document.querySelector('[data-testid=watched]')?.getAttribute('aria-pressed') !== v, was);
    await w.click();
    await page.waitForFunction((v) => document.querySelector('[data-testid=watched]')?.getAttribute('aria-pressed') === v, was);
    assert.deepEqual(errors, []);
    await close();
  });

  test('a series: seasons tabs and episodes with play buttons', async () => {
    const { page, errors, close } = await open('ada', `#/item/${ids.series.id}`);
    await page.locator('[data-testid=episodes] .ep').first().waitFor();
    const tabs = page.locator('.seasons [role=tab]');
    assert.ok((await tabs.count()) >= 1);
    assert.ok((await page.locator('[data-testid=episodes] .ep-play').count()) >= 1);
    if ((await tabs.count()) > 1) {
      await tabs.nth(1).click();
      await page.waitForFunction(() => document.querySelectorAll('.seasons [role=tab]')[1]?.getAttribute('aria-selected') === 'true');
      await page.locator('[data-testid=episodes] .ep').first().waitFor();
      assert.match(await page.locator('[data-testid=episodes]').textContent(), /season 2/i);
    }
    assert.deepEqual(errors, []);
    await close();
  });

  test('busy alert: another profile is watching → alert at the top, play disabled until Got it, then force', async () => {
    const { page, sent, close } = await open('bram', `#/item/${ids.withTrailer.id}`);
    const play = page.locator('[data-testid=play]');
    await play.click();
    const alert = page.locator('[data-testid=busy]');
    await alert.waitFor();
    assert.match(await alert.textContent(), /Ada is watching .+ on the TV \(\d+:\d\d in\)/);
    // At the top: right under the top bar.
    const [top, box] = await Promise.all([page.locator('.top').boundingBox(), alert.boundingBox()]);
    assert.ok(Math.abs(box.y - (top.y + top.height)) <= 1, `alert at ${box.y}`);
    assert.equal(await play.isDisabled(), true);
    assert.equal(await page.locator('[data-testid=trailer-tv]').isDisabled(), true);
    const plays = () => sent.filter((m) => m.type === 'tv.play');
    assert.equal(plays().length, 1);
    assert.equal(plays()[0].force, undefined);
    await alert.getByRole('button', { name: 'Got it' }).click();
    await alert.waitFor({ state: 'detached' });
    assert.equal(await play.isDisabled(), false);
    assert.match(await page.locator('.hint').textContent(), /stops Ada’s film/);
    await play.click();
    await page.waitForFunction(() => /Playing on the TV/.test(document.querySelector('.dmain .quiet')?.textContent ?? ''));
    assert.equal(plays().length, 2);
    assert.equal(plays()[1].force, true);
    assert.equal(plays()[1].itemId, ids.withTrailer.id);
    await close();
  });
});

describe('trailer', () => {
  test('the <video> streams api/trailer/<id> and gets a 206', async () => {
    const f = ids.withTrailer;
    const { page, close } = await open('ada', `#/item/${f.id}`);
    const got = page.waitForResponse((r) => /\/api\/trailer\/[0-9a-f]+/.test(r.url()) && r.status() === 206);
    await page.locator('[data-testid=trailer-phone]').click();
    const video = page.locator('[data-testid=trailer-video]');
    await video.waitFor();
    const src = await video.getAttribute('src');
    assert.match(src, /^api\/trailer\/[0-9a-f]+/, 'relative URL');
    const res = await got;
    assert.equal(res.status(), 206);
    assert.match(await page.locator('.trailer .th h2').textContent(), new RegExp(f.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await page.locator('[data-testid=continue-tv]').waitFor();
    await page.locator('[data-testid=play-film]').waitFor();
    await page.locator('[data-testid=fullscreen]').waitFor();
    await close();
  });
});

describe('layout rules', () => {
  const routes = () => ['#/', `#/browse/${ids.films.id}`, `#/item/${ids.withTrailer.id}`, `#/item/${ids.series.id}`, `#/trailer/${ids.withTrailer.id}`, '#/search?q=the', '#/tv'];
  const ready = (page) => page.waitForFunction(() => !document.querySelector('[aria-busy=true]') && document.querySelector('#view')?.childElementCount > 0);

  for (const width of [360, 390, 411, 1280]) {
    test(`no horizontal overflow at ${width} px`, async () => {
      const { page, close } = await open('ada', '#/', { viewport: { width, height: 800 } });
      for (const h of routes()) {
        await page.evaluate((x) => { location.hash = x; }, h);
        await ready(page);
        await page.waitForTimeout(300);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(over <= 0, `${h} at ${width}: ${over}px too wide`);
      }
      await close();
    });
  }

  for (const vp of [PHONE, DESKTOP]) {
    test(`text ≥ 12 px and targets ≥ 44 px (${vp.width} px)`, async () => {
      const { page, close } = await open('ada', '#/', { viewport: vp });
      for (const h of routes()) {
        await page.evaluate((x) => { location.hash = x; }, h);
        await ready(page);
        await page.waitForTimeout(300);
        const bad = await page.evaluate(() => {
          const out = [];
          const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && r.bottom > 0 && r.top < innerHeight; };
          for (const e of document.querySelectorAll('body *')) {
            if (!visible(e)) continue;
            const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
            if (own && parseFloat(getComputedStyle(e).fontSize) < 12) out.push(`text ${e.className || e.tagName} ${getComputedStyle(e).fontSize}`);
          }
          // The A–Z rail is one scrub strip (drag picks the letter), so its letters are exempt, as in the mockup.
          for (const e of document.querySelectorAll('a[href], button, input, [role=tab]')) {
            if (!visible(e) || e.closest('.az')) continue;
            const r = e.getBoundingClientRect();
            if (r.height < 44 || r.width < 44) out.push(`target ${e.className || e.tagName} "${(e.textContent || '').trim().slice(0, 20)}" ${Math.round(r.width)}×${Math.round(r.height)}`);
          }
          return out;
        });
        assert.deepEqual(bad, [], `${h}`);
      }
      await close();
    });
  }

  test('day and night both render (auto + the setting)', async () => {
    for (const [scheme, mode, bg] of [['light', 'day', 'rgb(239, 235, 226)'], ['dark', 'night', 'rgb(16, 20, 29)']]) {
      const { page, close } = await open('ada', '#/', { scheme });
      await page.locator('.home .sec').first().waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), mode);
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), bg);
      await close();
    }
    const { page, close } = await open('ada', '#/accounts', { scheme: 'light' });
    await page.locator('[data-theme=night]').click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), 'night');
    await page.reload();
    await page.locator('[data-theme=night][aria-pressed=true]').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), 'night');
    await close();
  });
});
