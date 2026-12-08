// UI tests: movie night in the add-on (#/night, night2.*). The page's websocket is routed through Playwright: every
// night2.* command is answered by a small in-test fixture of the NightView projection (fixtureNight below), all other
// messages (hello, TV state, tv.play) go to the real dev server. Films are the Demo Library's (fake Jellyfin), so the
// posters come through the add-on's art proxy. Happy path: open the lobby → pick films (tray, theme change drops a
// pick) → start → the picks flip over + bracket → vote, change vote, results, tie + coin flip → champion → Play on
// the TV. Layout rules (no overflow, text ≥ 12 px, targets ≥ 44 px) on every screen.
// With JAMFIN_UX_SHOTS=<dir> each screen is saved there (390 night, plus 1280 and day variants).
// The last test plays a whole night against the real engine (server/src/night, no routing): two HA users, auto
// start when everyone has their picks, a tie and its coin flip, the champion.
// Run: pw-node --test --test-concurrency=1 test/ui/night.test.mjs
/* global document, getComputedStyle, innerWidth, innerHeight */
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { HA_USERS, startStack, TIMEOUT, launchBrowser } from './stack.mjs';

let stack, browser;
const SHOTS = process.env.JAMFIN_UX_SHOTS;
const PHONE = { width: 390, height: 844 };
let FILMS = [];

const FILTERS = { maxRating: null, unratedOk: true, fromYear: null, toYear: null, maxMinutes: null, unwatchedOnly: false, minScore: null, genresIn: [], genresOut: [] };
const ANY = { id: 'any', name: 'Anything', kind: 'any', group: null };
const THEMES = [ANY, { id: 'genre:Comedy', name: 'Comedy', kind: 'genre', group: null }, { id: 'genre:Drama', name: 'Drama', kind: 'genre', group: null }];

/** The night2 projection for one viewer (the page's HA user), driven by its commands and by host "Show now". */
function fixtureNight({ joined = false, phase = 'idle' } = {}) {
  const sent = [];
  const st = { v: 1, phase, theme: ANY, filters: { ...FILTERS }, picksEach: 2, myPicks: [], dropped: [], vote: null, tieNext: false, queue: [], qi: 0, match: null, last: null, countdown: null, introMs: 0, entries: [], bracket: null, champion: null };
  const me = { id: 'p1', name: 'Ada', kind: 'ha', host: true };
  const others = [
    { id: 'p2', name: 'Bram', kind: 'ha', host: false, away: false, picks: 2, ready: true, voted: false, films: () => [FILMS[5], FILMS[6]] },
    { id: 'p3', name: 'Cleo', kind: 'guest', host: false, away: true, picks: 1, ready: false, voted: false, films: () => [FILMS[7]] },
  ];
  if (phase !== 'idle') { me.host = false; others[0].host = true; }
  let inNight = joined;
  const player = (p, picks) => ({ id: p.id, name: p.name, kind: p.kind, host: p.host, away: p.away ?? false, picks, ready: picks >= st.picksEach, voted: p.voted ?? false });
  const view = () => ({
    v: st.v++, phase: st.phase,
    me: inNight ? { ...me, picks: st.myPicks, dropped: st.dropped, vote: st.vote } : null,
    players: st.phase === 'idle' ? [] : [...(inNight ? [player(me, st.myPicks.length)] : []), ...others.map((o) => player(o, o.picks))],
    maxPlayers: 12, picksEach: st.picksEach, theme: st.theme, filters: st.filters, auto: true, paused: false,
    canStart: inNight && me.host && new Set([...st.myPicks, ...others.flatMap((o) => o.films())].map((f) => f.id)).size >= 2,
    entries: st.entries, bracket: st.bracket, match: st.match, last: st.last, countdown: st.countdown, introMs: st.introMs, champion: st.champion,
  });
  const cd = (kind, ms) => ({ kind, leftMs: ms, ms, waitMs: 0 });
  const startNight = () => {
    const by = new Map();
    for (const [p, fs] of [[me, st.myPicks], ...others.map((o) => [o, o.films()])]) for (const f of fs) {
      if (!by.has(f.id)) by.set(f.id, { film: f, pickedBy: [] });
      by.get(f.id).pickedBy.push({ id: p.id, name: p.name });
    }
    st.entries = [...by.values()];
    const id = (i) => st.entries[i].film.id;
    // 5 films → 8 slots: one first-round match and three byes.
    st.bracket = [
      { name: 'Quarter-final', matches: [{ a: id(0), b: id(1), winner: null }, { a: id(2), b: null, winner: id(2) }, { a: id(3), b: null, winner: id(3) }, { a: id(4), b: null, winner: id(4) }] },
      { name: 'Semi-final', matches: [{ a: null, b: id(2), winner: null }, { a: id(3), b: id(4), winner: null }] },
      { name: 'Final', matches: [{ a: null, b: null, winner: null }] },
    ];
    st.queue = [[0, 0], [1, 0], [1, 1], [2, 0]];
    st.qi = 0;
    st.match = { round: 'Quarter-final', no: 1, of: 4, a: id(0), b: id(1), voters: 2, voted: 0, sudden: false };
    st.phase = 'bracket';
    st.introMs = 4000;
    st.countdown = { kind: 'open', leftMs: 7000, ms: 3000, waitMs: 4000 };
  };
  const openMatch = () => {
    const [r, i] = st.queue[st.qi];
    const m = st.bracket[r].matches[i];
    st.match = { round: st.bracket[r].name, no: st.qi + 1, of: st.queue.length, a: m.a, b: m.b, voters: 2, voted: 0, sudden: false };
    st.phase = 'match'; st.vote = null; st.last = null; st.countdown = null; st.introMs = 0;
    others[0].voted = false;
  };
  const settle = (winnerSide, how) => {
    const m = st.match;
    const winner = winnerSide ? m.b : m.a;
    st.last = { winner, loser: winnerSide ? m.a : m.b, votes: how === 'coin' ? [1, 1] : [2, 0], how };
    st.phase = 'reveal';
    st.countdown = cd('next', 6000);
    const [r, i] = st.queue[st.qi];
    st.bracket[r].matches[i].winner = winner;
    const next = st.bracket[r + 1]?.matches[Math.floor(i / 2)];
    if (next) next[i % 2 ? 'b' : 'a'] = winner;
    if (r === 0) st.bracket[1].matches[0].a = winner;
  };
  const show = () => {
    switch (st.phase) {
      case 'bracket': return openMatch();
      case 'match': st.phase = 'countdown'; st.countdown = cd('results', 3000); return;
      case 'countdown': if (st.tieNext) { st.tieNext = false; st.phase = 'tie'; st.countdown = cd('coin', 5000); return; } return settle(0, 'votes');
      case 'tie': return settle(1, 'coin');
      case 'reveal':
        st.qi++;
        if (st.qi < st.queue.length) return openMatch();
        st.phase = 'champion'; st.countdown = null;
        st.champion = st.entries.find((e) => e.film.id === st.last.winner);
        return;
    }
  };
  const ok = (data) => ({ ok: true, ...(data === undefined ? {} : { data }) });
  async function handle(m) {
    sent.push(m);
    switch (m.type) {
      case 'night2.view': case 'night2.heartbeat': return ok();
      case 'night2.join': inNight = true; if (st.phase === 'idle') { st.phase = 'lobby'; me.host = true; } me.name = m.name ?? me.name; return ok();
      case 'night2.themes': return ok({ themes: THEMES });
      case 'night2.films': {
        const q = (m.query ?? '').toLowerCase();
        const list = FILMS.filter((f) => f.title.toLowerCase().includes(q));
        return ok({ films: list.slice(m.start ?? 0, (m.start ?? 0) + (m.limit ?? 60)), start: m.start ?? 0, total: list.length });
      }
      case 'night2.pick': {
        if (st.myPicks.length >= st.picksEach) return { ok: false, code: 'picks_full', error: 'full' };
        st.myPicks = [...st.myPicks, FILMS.find((f) => f.id === m.filmId)]; st.dropped = []; return ok();
      }
      case 'night2.unpick': st.myPicks = st.myPicks.filter((f) => f.id !== m.filmId); return ok();
      case 'night2.host.theme': st.theme = THEMES.find((t) => t.id === m.themeId) ?? ANY; if (st.myPicks.length) { st.dropped = [st.myPicks[0]]; st.myPicks = st.myPicks.slice(1); } return ok();
      case 'night2.host.filters': st.filters = { ...st.filters, ...m.filters }; return ok();
      case 'night2.host.picks': st.picksEach = m.n; return ok();
      case 'night2.host.start': startNight(); return ok();
      case 'night2.vote': st.vote = m.side; others[0].voted = true; st.match = { ...st.match, voted: 2 }; return ok();
      case 'night2.host.show': case 'night2.host.flip': show(); return ok();
      case 'night2.host.end': st.phase = 'idle'; inNight = false; return ok();
      case 'night2.host.guestlink': return ok({ url: 'http://guest.invalid/j/demo-one-night-token', expiresAt: new Date(Date.now() + 3 * 3600e3).toISOString() });
      case 'night2.host.remove': others.splice(others.findIndex((o) => o.id === m.playerId), 1); return ok();
      default: return { ok: false, code: 'bad_request', error: m.type };
    }
  }
  return { sent, st, view, handle };
}

async function open(hash = '#/night', { viewport = PHONE, scheme = 'dark', who = 'ada', fx = fixtureNight(), scale = 1 } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: scheme, deviceScaleFactor: scale });
  if (fx) await ctx.routeWebSocket(/\/api\/ws/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage(async (raw) => {
      let m;
      try { m = JSON.parse(String(raw)); } catch { server.send(raw); return; }
      if (!String(m.type).startsWith('night2.')) { fx.sent.push(m); server.send(raw); return; }
      const r = await fx.handle(m);
      ws.send(JSON.stringify({ type: 'result', id: m.id, ...r }));
      if (r.ok && m.type !== 'night2.films' && m.type !== 'night2.themes' && m.type !== 'night2.heartbeat') ws.send(JSON.stringify({ type: 'night2', view: fx.view() }));
    });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(TIMEOUT);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(stack.page(who, hash));
  return { ctx, page, errors, fx, close: () => ctx.close() };
}

const shot = async (page, name) => {
  if (!SHOTS) return;
  await page.waitForTimeout(400); // the screen's fade-in
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};
const screen = (page, name) => page.locator(`.nightv [data-screen=${name}]`).waitFor();

/** Layout problems on the visible part of the page: overflow, text < 12 px, targets < 44 px. */
async function layoutBad(page, where) {
  const bad = await page.evaluate(() => {
    const out = [];
    const over = document.documentElement.scrollWidth - innerWidth;
    if (over > 0) out.push(`overflow ${over}px`);
    const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && r.bottom > 0 && r.top < innerHeight; };
    for (const e of document.querySelectorAll('body *')) {
      if (!visible(e)) continue;
      const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (own && parseFloat(getComputedStyle(e).fontSize) < 12) out.push(`text ${e.className || e.tagName} ${getComputedStyle(e).fontSize}`);
    }
    for (const e of document.querySelectorAll('.nightv a[href], .nightv button, .nightv input, .mn-tray button, .mn-tray a, .mn-sheet button')) {
      if (!visible(e)) continue;
      const r = e.getBoundingClientRect();
      if (r.height < 43.5 || r.width < 43.5) out.push(`target ${e.className || e.tagName} "${(e.textContent || '').trim().slice(0, 20)}" ${Math.round(r.width)}×${Math.round(r.height)}`);
    }
    return out;
  });
  assert.deepEqual(bad, [], where);
}

/** Text below 4.5:1 against its own background (visible, enabled, not over a poster). */
async function contrastBad(page, where) {
  const bad = await page.evaluate(() => {
    const rgb = (c) => { const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]; return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
    const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const bgOf = (e) => { for (let n = e; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c.a > 0.5) return c; } return rgb(getComputedStyle(document.body).backgroundColor); };
    const out = [];
    for (const e of document.querySelectorAll('.nightv *')) {
      const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      const r = e.getBoundingClientRect();
      if (!own || !r.width || r.bottom < 0 || r.top > innerHeight || e.closest('.art, [aria-hidden=true], :disabled, .away')) continue;
      const fg = rgb(getComputedStyle(e).color);
      const [a, b] = [lum(fg), lum(bgOf(e))];
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < 4.5) out.push(`${e.className || e.tagName} "${e.textContent.trim().slice(0, 16)}" ${ratio.toFixed(2)}`);
    }
    return out;
  });
  assert.deepEqual(bad, [], where);
}

before(async () => {
  stack = await startStack();
  await stack.link('ada');
  await stack.link('bram');
  const r = await (await fetch(`http://127.0.0.1:${stack.ports.server}/api/library/items?type=movie&limit=24&as=${HA_USERS.ada}`)).json();
  FILMS = r.items.map((it) => ({ id: it.id, title: it.name, year: it.year ?? null, runtimeMin: it.runtime ? Math.round(it.runtime / 60) : null, officialRating: 'PG', communityScore: null, genres: [], overview: null }));
  assert.ok(FILMS.length >= 10, 'the Demo Library has films');
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await stack?.stop();
});

describe('movie night (night2)', () => {
  test('happy path: lobby → picks → reveal → match → tie → champion → Play on the TV', async () => {
    const { page, errors, fx, close } = await open();
    await screen(page, 'idle');
    assert.equal(await page.locator('[data-p=name]').inputValue(), 'Ada');
    await page.locator('[data-act=open]').click();

    // lobby: host settings, players with dots (counts only), Start explains why it's off
    await screen(page, 'lobby');
    await page.locator('.mn-player .mn-tag').first().waitFor();
    assert.equal(await page.locator('[data-act=start]').isDisabled(), false, 'Bram and Cleo picked 3 films: Start works');
    assert.equal(await page.locator('[data-player=p3] .pnote').textContent(), 'Away');
    assert.equal(await page.locator('[data-player=p2] .mn-dots i.on').count(), 2);
    // the player's own next step leads, above tonight's settings (one summary row)
    assert.match(await page.locator('[data-testid=night-pick]').innerText(), /Pick films\s+\(0 of 2\)/);
    const order = await page.evaluate(() => [document.querySelector('[data-testid=night-next]'), document.querySelector('[data-testid=night-settings]')].map((e) => e.getBoundingClientRect().top));
    assert.ok(order[0] < order[1], 'Pick films comes before the settings');
    assert.equal(await page.locator('[data-testid=night-settings] .v').innerText(), 'Anything · any rating · any length · 2 picks each');
    assert.ok(await page.evaluate(() => document.scrollingElement.scrollHeight <= innerHeight + 1), 'the lobby fits a 390×844 phone');
    await page.locator('[data-testid=night-settings]').click();
    await page.locator('[data-testid=night-settings-sheet] [data-rating=PG-13]').click();
    await page.locator('[data-rating=PG-13][aria-pressed=true]').waitFor();
    await page.locator('[data-act=more]').click();
    await page.locator('.sval', { hasText: '3' }).waitFor();
    await page.locator('[data-act=fewer]').click();
    await page.locator('.sval', { hasText: '2' }).waitFor();
    await shot(page, 'settings-390-night');
    await page.locator('[data-testid=night-settings-sheet] [data-close]').click();
    await page.locator('[data-testid=night-settings] .v', { hasText: 'up to PG-13' }).waitFor();
    await shot(page, 'lobby-390-night');
    await layoutBad(page, 'lobby');

    // film browser: pick two, the tray shows chips; a chip takes a pick out
    await page.locator('[data-testid=night-pick]').click();
    await screen(page, 'browse');
    await page.locator('.mn-film').nth(9).waitFor();
    await page.locator('[data-pickfilm]').nth(0).click();
    await page.locator('[data-pickfilm][aria-pressed=true]').first().waitFor();
    await page.locator('[data-pickfilm]').nth(1).click();
    await page.locator('.mn-chip[data-unpick]').nth(1).waitFor();
    assert.equal(await page.locator('[data-pickfilm]').nth(4).isDisabled(), true, 'full: other Pick buttons are off');
    await page.locator('.mn-chip[data-unpick]').nth(1).click();
    await page.waitForFunction(() => document.querySelectorAll('.mn-chip[data-unpick]').length === 1);
    await page.locator('[data-pickfilm]').nth(2).click();
    await page.waitForFunction(() => document.querySelectorAll('.mn-chip[data-unpick]').length === 2);
    await page.locator('[data-p=q]').fill(FILMS[3].title.slice(0, 6));
    await page.waitForFunction(() => document.querySelectorAll('.mn-film').length < 10);
    await page.locator('[data-p=q]').fill('');
    await page.waitForFunction(() => document.querySelectorAll('.mn-film').length >= 10);
    await shot(page, 'browser-390-night');
    await layoutBad(page, 'browser');

    // back in the lobby the host changes the theme: the fixture drops a pick and the toast says so
    await page.locator('[data-testid=night-done]').click();
    await screen(page, 'lobby');
    await page.locator('[data-testid=night-settings]').click();
    await page.locator('[data-act=theme]').click();
    await page.locator('[data-testid=night-sheet] [data-v="genre:Comedy"]').waitFor();
    await shot(page, 'theme-sheet-390-night');
    await page.locator('[data-testid=night-sheet] [data-v="genre:Comedy"]').click();
    await page.locator('[data-testid=night-toast]').waitFor();
    assert.match(await page.locator('[data-testid=night-toast]').textContent(), /out of your picks/);
    await page.locator('[data-testid=night-settings-sheet] .mn-row .val', { hasText: 'Comedy' }).waitFor();
    await page.locator('[data-testid=night-settings-sheet] [data-close]').click();
    await page.locator('[data-testid=night-settings] .v', { hasText: 'Comedy' }).waitFor();
    await page.locator('[data-testid=night-pick]').click();
    await screen(page, 'browse');
    await page.locator('[data-pickfilm]:not([aria-pressed=true])').nth(3).click();
    await page.locator('[data-testid=night-done]', { hasText: 'Done' }).click();

    // start: every pick flips over with "Picked by", then the bracket with byes
    await page.locator('[data-act=start]').click();
    await screen(page, 'bracket');
    await page.waitForFunction(() => document.querySelectorAll('.mn-flip.shown').length === 5);
    await page.waitForTimeout(800);
    assert.match(await page.locator('.mn-flip .mn-by').first().textContent(), /^Picked by Ada/);
    assert.equal(await page.locator('.mn-m .bye').count(), 3);
    await page.locator('.mn-m.now').waitFor();
    await shot(page, 'reveal-390-night');
    await layoutBad(page, 'reveal');
    await page.locator('.mn-bracket').scrollIntoViewIfNeeded();
    await shot(page, 'bracket-390-night');
    await layoutBad(page, 'bracket');

    // match: vote A, change to B; "N of M voted"; trailer link plays on this device
    await page.locator('[data-act=show]').click();
    await screen(page, 'match');
    assert.match(await page.locator('[data-testid=night-voted]').textContent(), /0 of 2 voted/);
    assert.match(await page.locator('[data-testid=trailer-a]').getAttribute('href'), /^#\/trailer\//);
    await page.locator('[data-vote="0"]').click();
    await page.locator('[data-vote="0"][aria-pressed=true]').waitFor();
    await page.locator('[data-vote="1"]').click();
    await page.locator('[data-vote="1"][aria-pressed=true]').waitFor();
    assert.equal(await page.locator('[data-vote="0"]').getAttribute('aria-pressed'), 'false');
    assert.match(await page.locator('[data-testid=night-voted]').textContent(), /2 of 2 voted/);
    await shot(page, 'match-390-night');
    await layoutBad(page, 'match');
    await page.locator('[data-act=show]').click();
    await page.locator('.mn-status', { hasText: /Results in \d/ }).waitFor();
    await shot(page, 'countdown-390-night');
    await page.locator('[data-act=show]').click();
    await page.locator('[data-testid=night-result]', { hasText: /wins 2–0/ }).waitFor();
    await page.locator('.mn-status', { hasText: /Next matchup in \d/ }).waitFor();
    await page.locator('.mn-side.win').waitFor();
    await shot(page, 'result-390-night');

    // next match: a tie, the coin flips
    fx.st.tieNext = true;
    await page.locator('[data-act=show]').click();
    await page.locator('[data-testid=night-voted]').waitFor();
    await page.locator('[data-vote="0"]').click();
    await page.locator('[data-act=show]').click();
    await page.locator('[data-act=show]').click();
    await page.locator('.mn-status', { hasText: /Tied! Coin flip in \d/ }).waitFor();
    await page.locator('.mn-coin .c').waitFor();
    await page.waitForTimeout(300);
    await shot(page, 'tie-390-night');
    await page.locator('[data-act=show]').click();
    await page.locator('[data-testid=night-result]', { hasText: /wins the coin flip/ }).waitFor();
    await page.locator('.mn-coin .c.to-b').waitFor();
    await page.waitForTimeout(1700);
    await shot(page, 'coin-result-390-night');

    // the rest of the bracket, then the champion
    for (let i = 0; i < 12 && !(await page.locator('[data-screen=champion]').count()); i++) {
      await page.locator('[data-act=show]').click();
      await page.waitForTimeout(150);
    }
    await screen(page, 'champion');
    await page.locator('.mn-path li').first().waitFor();
    assert.match(await page.locator('[data-testid=night-champion]').textContent(), /Picked by/);
    await shot(page, 'champion-390-night');
    await layoutBad(page, 'champion');
    await page.locator('[data-testid=night-play]').click();
    await page.locator('[data-testid=night-champion] .quiet', { hasText: 'Playing on the TV' }).waitFor({ timeout: 30000 });
    assert.ok(!fx.sent.some((m) => /^night\./.test(m.type)), 'the old TV night commands are never sent');
    assert.deepEqual(errors, []);
    await close();
  });

  test('an HA user who isn’t in yet joins the lobby with the HA name (editable)', async () => {
    const fx = fixtureNight({ phase: 'lobby' });
    const { page, errors, close } = await open('#/night', { who: 'bram', fx });
    await screen(page, 'lobby');
    const name = page.locator('[data-p=name]');
    assert.equal(await name.inputValue(), 'Bram');
    await name.fill('Bram B');
    await page.locator('[data-act=join]').click();
    await page.locator('[data-testid=night-pick]').waitFor();
    assert.equal(fx.sent.find((m) => m.type === 'night2.join').name, 'Bram B');
    assert.equal(await page.locator('[data-act=start]').count(), 0, 'not the host: no Start');
    assert.deepEqual(errors, []);
    await close();
  });

  test('host: Invite a guest shows a QR + the link with Copy; a guest can be taken out', async () => {
    const { page, errors, fx, close } = await open();
    await page.locator('[data-act=open]').click();
    await screen(page, 'lobby');
    await page.locator('[data-player=p3] .mn-tag.guest').waitFor();
    await page.locator('[data-act=invite]').click();
    await page.locator('[data-testid=night-invite] svg.mn-qr').waitFor();
    assert.equal(await page.locator('#mn-guest-url').inputValue(), 'http://guest.invalid/j/demo-one-night-token');
    assert.match(await page.locator('[data-testid=night-invite]').textContent(), /Works tonight only · ends \d/);
    await page.locator('[data-testid=night-invite] [data-act=copy]').click();
    await page.locator('[data-testid=night-invite] [data-p=copied]', { hasText: /Copied|Select the link/ }).waitFor();
    await shot(page, 'invite-390-night');
    await layoutBad(page, 'invite');
    await page.locator('[data-testid=night-invite] [data-close]').click();
    assert.equal(await page.locator('[data-testid=night-invite]').count(), 0);
    assert.equal(await page.locator('[data-player=p2] [data-act=remove]').count(), 0, 'HA players have no Take out');
    await page.locator('[data-player=p3] [data-act=remove]').click();
    await page.locator('[data-player=p3] [data-act=remove]', { hasText: 'Tap again' }).click();
    await page.locator('[data-player=p3]').waitFor({ state: 'detached' });
    assert.equal(fx.sent.find((m) => m.type === 'night2.host.remove').playerId, 'p3');
    assert.deepEqual(errors, []);
    await close();
  });

  test('desktop 1280 and day mode render the lobby and a match', async () => {
    for (const [scheme, vp, scale] of [['dark', { width: 1280, height: 800 }, 0.75], ['light', PHONE, 1]]) {
      const mode = scheme === 'dark' ? 'night' : 'day';
      const { page, errors, close } = await open('#/night', { viewport: vp, scheme, scale });
      await page.locator('[data-act=open]').click();
      await screen(page, 'lobby');
      await shot(page, `lobby-${vp.width}-${mode}`);
      await layoutBad(page, `lobby ${vp.width} ${mode}`);
      await contrastBad(page, `lobby ${vp.width} ${mode}`);
      await page.locator('[data-testid=night-pick]').click();
      await page.locator('[data-pickfilm]').nth(0).click();
      await page.locator('.mn-chip[data-unpick]').first().waitFor();
      await page.locator('[data-pickfilm]').nth(1).click();
      await page.waitForFunction(() => document.querySelectorAll('.mn-chip[data-unpick]').length === 2);
      if (vp.width > 1000) await shot(page, `browser-${vp.width}-${mode}`);
      await page.locator('[data-testid=night-done]').click();
      await page.locator('[data-act=start]').click();
      await page.locator('[data-act=show]').click();
      await screen(page, 'match');
      await page.locator('[data-vote="0"]').click();
      await page.locator('[data-vote="0"][aria-pressed=true]').waitFor();
      await shot(page, `match-${vp.width}-${mode}`);
      await layoutBad(page, `match ${vp.width} ${mode}`);
      await contrastBad(page, `match ${vp.width} ${mode}`);
      // match cards keep one height whatever the titles
      const hs = await page.locator('.mn-side').evaluateAll((es) => es.map((e) => Math.round(e.getBoundingClientRect().height)));
      assert.equal(hs[0], hs[1], 'both sides are the same height');
      assert.deepEqual(errors, []);
      await close();
    }
  });

  test('the real engine: two players, auto start, tie → coin flip, champion → Play on the TV', async () => {
    const ada = await open('#/night', { fx: null });
    await screen(ada.page, 'idle');
    await ada.page.locator('[data-act=open]').click();
    await screen(ada.page, 'lobby');
    // Bram joins first (one player with all picks would start the night alone)
    const bram = await open('#/night', { who: 'bram', fx: null });
    await screen(bram.page, 'lobby');
    await bram.page.locator('[data-act=join]').click();
    await ada.page.locator('[data-player] .pname', { hasText: 'Bram' }).waitFor();
    await ada.page.locator('[data-testid=night-pick]').click();
    await ada.page.locator('.nightv [data-pickfilm]').nth(1).waitFor();
    await ada.page.locator('.nightv [data-pickfilm]').nth(0).click();
    await ada.page.locator('.mn-chip[data-unpick]').first().waitFor();
    await ada.page.locator('.nightv [data-pickfilm]').nth(1).click();
    await ada.page.waitForFunction(() => document.querySelectorAll('.mn-chip[data-unpick]').length === 2);
    await ada.page.locator('[data-testid=night-done]').click();
    await screen(ada.page, 'lobby');
    await ada.page.locator('[data-player] .pname', { hasText: 'Ada' }).waitFor();

    await bram.page.locator('[data-testid=night-pick]').click();
    await bram.page.locator('.nightv [data-pickfilm]').nth(3).waitFor();
    await bram.page.locator('.nightv [data-pickfilm]').nth(2).click();
    await bram.page.locator('.mn-chip[data-unpick]').first().waitFor();
    await bram.page.locator('.nightv [data-pickfilm]').nth(3).click();

    // everyone has their picks: the night starts by itself; the picks flip over on both phones
    for (const p of [ada.page, bram.page]) await screen(p, 'bracket');
    await ada.page.waitForFunction(() => document.querySelectorAll('.mn-flip.shown').length === 4, null, { timeout: 30000 });
    assert.equal(await ada.page.locator('[data-testid=night-host]').count(), 1);
    assert.equal(await bram.page.locator('[data-testid=night-host]').count(), 0, 'Bram isn’t the host');
    await ada.page.locator('[data-act=show]').click();

    // first match: a tie → the coin flip decides
    for (const p of [ada.page, bram.page]) await screen(p, 'match');
    await ada.page.locator('[data-vote="0"]').click();
    await bram.page.locator('[data-vote="1"]').click();
    await ada.page.locator('.mn-status', { hasText: /Results in \d|Tied! Coin flip in \d/ }).waitFor();
    await ada.page.locator('.mn-status', { hasText: /Tied! Coin flip in \d/ }).waitFor({ timeout: 30000 });
    await ada.page.locator('[data-testid=night-result]', { hasText: /wins the coin flip/ }).waitFor({ timeout: 30000 });

    // the rest: both vote A; Show now skips each wait
    for (let i = 0; i < 6 && !(await ada.page.locator('[data-screen=champion]').count()); i++) {
      if (await ada.page.locator('[data-testid=night-result]').count()) await ada.page.locator('[data-act=show]').click();
      await ada.page.locator('[data-vote="0"]:not([disabled]), [data-screen=champion]').first().waitFor({ timeout: 30000 });
      if (await ada.page.locator('[data-screen=champion]').count()) break;
      await ada.page.locator('[data-vote="0"]').click();
      await bram.page.locator('[data-vote="0"]:not([disabled])').click();
      await ada.page.locator('[data-testid=night-result]', { hasText: /wins 2–0/ }).waitFor({ timeout: 30000 });
    }
    await screen(ada.page, 'champion');
    await screen(bram.page, 'champion');
    await ada.page.locator('.mn-path li').first().waitFor();
    await ada.page.locator('[data-testid=night-play]').click();
    await ada.page.locator('[data-testid=night-champion] .quiet', { hasText: 'Playing on the TV' }).waitFor({ timeout: 30000 });
    await ada.page.locator('[data-act=new]').click();
    await ada.page.locator('[data-act=new]').click();
    await screen(ada.page, 'lobby');
    assert.deepEqual([...ada.errors, ...bram.errors], []);
    await bram.close();
    await ada.close();
  });
});
