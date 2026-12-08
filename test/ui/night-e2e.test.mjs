// UI end to end, movie night with a guest: the real engine (no routing) and the real guest listener on its own port
// (JAMFIN_GUEST_PORT, serving a built web app). Ada (host, HA user) + Bram (HA user) + Juno (guest, via a real link)
// play a whole night: join, a second guest the host takes out, secret picks (checked on the DOM and on every
// websocket frame before the reveal), the guest reloads and keeps the seat, auto start, the reveal, every match, the
// add-on websocket drops mid-match and comes back on the same screen, the guest goes away (heartbeat stops) and isn't
// counted for votes, a tie → coin flip, the champion with Play on the TV (play_item on the fake HA with the champion)
// and Open in Jellyfin for HA users only, then the host revokes the links and the guest page is over.
// Run: pw-node --test --test-concurrency=1 test/ui/night-e2e.test.mjs   (about 2 minutes: away takes 45 s)
/* global document */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { startStack, TIMEOUT, launchBrowser } from './stack.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const base = Number(process.env.JAMFIN_UI_PORT_BASE ?? 19000);
const guestPort = base + 95;
const PHONE = { width: 390, height: 844 };
let stack, browser, webDir;

before(async () => {
  webDir = mkdtempSync(path.join(tmpdir(), 'jamfin-e2e-web-'));
  const build = spawnSync(path.join(root, 'node_modules/.bin/vite'), ['build', '--outDir', webDir, '--emptyOutDir', '--logLevel', 'error'], { cwd: path.join(root, 'web'), encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  stack = await startStack({
    base,
    env: { JAMFIN_GUEST_PORT: String(guestPort), JAMFIN_GUEST_BASE_URL: `http://127.0.0.1:${guestPort}`, JAMFIN_WEB_DIR: webDir },
  });
  await stack.link('ada');
  await stack.link('bram');
  browser = await launchBrowser();
});
after(async () => {
  await browser?.close();
  await stack?.stop();
  if (webDir) rmSync(webDir, { recursive: true, force: true });
});

/** A phone; `frames` = every websocket frame the page received (parsed), `route` = drop the add-on socket. */
async function phone(url, { routeWs = false } = {}) {
  const ctx = await browser.newContext({ viewport: PHONE, colorScheme: 'dark' });
  const live = { ws: null };
  if (routeWs) await ctx.routeWebSocket(/\/api\/ws/, (ws) => { ws.connectToServer(); live.ws = ws; });
  const p = await openPage(ctx, url);
  return { ctx, ...p, live, drop: () => live.ws?.close() };
}
async function openPage(ctx, url) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(TIMEOUT);
  const errors = [];
  const frames = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && /Content Security Policy|Refused/.test(m.text())) errors.push(m.text()); });
  page.on('websocket', (ws) => ws.on('framereceived', (f) => { try { frames.push(JSON.parse(String(f.payload))); } catch { /* binary */ } }));
  await page.goto(url);
  return { page, errors, frames };
}
const screen = (page, name, timeout) => page.locator(`[data-screen=${name}]`).first().waitFor({ timeout });
/** The night views inside websocket frames (pushes and command replies). */
const viewsIn = (frames) => frames.flatMap((m) => (m.type === 'night2' ? [m.view] : m.type === 'result' && m.data?.phase ? [m.data] : m.type === 'result' && m.data?.view ? [m.data.view] : []));

async function pickInPanel(page, ids) {
  await page.locator('[data-testid=night-pick]').click();
  for (const id of ids) {
    await page.locator(`.nightv [data-pickfilm="${id}"]`).click();
    await page.locator(`.nightv [data-pickfilm="${id}"][aria-pressed=true]`).waitFor();
  }
  await page.locator('[data-testid=night-done]').click();
  await screen(page, 'lobby');
}

test('a whole night: host + HA user + guest via a real link', { timeout: 300_000 }, async () => {
  // ---- the lobby: Ada hosts, Bram joins, two guests come in through a link, the host takes one out
  const ada = await phone(stack.page('ada', '#/night'));
  await screen(ada.page, 'idle');
  await ada.page.locator('[data-act=open]').click();
  await screen(ada.page, 'lobby');
  const bram = await phone(stack.page('bram', '#/night'), { routeWs: true });
  await screen(bram.page, 'lobby');
  await bram.page.locator('[data-act=join]').click();
  await ada.page.locator('[data-player] .pname', { hasText: 'Bram' }).waitFor();

  const link = await stack.command('ada', { type: 'night2.host.guestlink' });
  assert.ok(link.ok, JSON.stringify(link));
  assert.match(link.data.url, new RegExp(`^http://127\\.0\\.0\\.1:${guestPort}/j/[A-Za-z0-9_-]{43}$`));
  assert.equal((await stack.command('bram', { type: 'night2.host.guestlink' })).code, 'host_only');

  const juno = await phone(link.data.url);
  await juno.page.getByLabel('Your name').fill('Juno');
  await juno.page.getByRole('button', { name: 'Join' }).click();
  await juno.page.locator('[data-screen=lobby]').waitFor();
  const kit = await phone(link.data.url);
  await kit.page.getByLabel('Your name').fill('Kit');
  await kit.page.getByRole('button', { name: 'Join' }).click();
  await kit.page.locator('[data-screen=lobby]').waitFor();
  await ada.page.locator('[data-player]', { hasText: 'Juno' }).locator('.mn-tag.guest').waitFor();
  const out = ada.page.locator('[data-player]', { hasText: 'Kit' }).locator('[data-act=remove]');
  await out.click();
  await out.click();
  await kit.page.getByText(/took you out/).waitFor();
  await ada.page.locator('[data-player]', { hasText: 'Kit' }).waitFor({ state: 'detached' });
  assert.equal(await bram.page.locator('[data-act=remove]').count(), 0, 'only the host takes guests out');

  // ---- secret picks
  const films = (await stack.command('ada', { type: 'night2.films' })).data.films.map((f) => f.id);
  assert.ok(films.length >= 8);
  const picks = { ada: films.slice(0, 2), bram: films.slice(2, 4), juno: films.slice(4, 6) };
  await pickInPanel(ada.page, picks.ada);
  await pickInPanel(bram.page, picks.bram);
  await juno.page.locator(`[data-film="${picks.juno[0]}"]`).click();
  await juno.page.locator(`[data-film="${picks.juno[0]}"][aria-pressed=true]`).waitFor();

  // the guest reloads: same seat, the pick is still there, no second Juno
  await juno.page.reload();
  await juno.page.locator(`[data-film="${picks.juno[0]}"][aria-pressed=true]`).waitFor();
  assert.equal(await ada.page.locator('[data-player]', { hasText: 'Juno' }).count(), 1);

  // nobody sees anyone else's picks: not on screen, not in any frame
  const title = async (id) => (await stack.command('ada', { type: 'night2.films' })).data.films.find((f) => f.id === id).title;
  const titles = { ada: await Promise.all(picks.ada.map(title)), bram: await Promise.all(picks.bram.map(title)) };
  const lobbyText = (p) => p.page.locator('[data-screen=lobby]').innerText();
  for (const t of titles.bram) assert.ok(!(await lobbyText(ada)).includes(t), 'Ada’s lobby shows none of Bram’s picks');
  for (const t of titles.ada) assert.ok(!(await lobbyText(bram)).includes(t), 'Bram’s lobby shows none of Ada’s picks');
  const pressed = await juno.page.locator('[data-film][aria-pressed=true]').evaluateAll((es) => es.map((e) => e.dataset.film));
  assert.deepEqual(pressed, [picks.juno[0]], 'the guest sees only its own pick marked');

  await juno.page.locator(`[data-film="${picks.juno[1]}"]`).click();

  // ---- everyone has their picks: it starts by itself; the picks flip over everywhere
  for (const p of [ada, bram, juno]) await screen(p.page, 'bracket');
  for (const [who, p, mine] of [['bram', bram, picks.bram], ['juno', juno, picks.juno]]) {
    const before = viewsIn(p.frames).filter((v) => v.phase === 'lobby' || v.phase === 'idle');
    assert.ok(before.length > 0, `${who} got lobby views`);
    const others = films.slice(0, 6).filter((id) => !mine.includes(id));
    for (const v of before) {
      const { me, ...rest } = v;
      const s = JSON.stringify(rest);
      for (const id of others) assert.ok(!s.includes(id), `${who}: a lobby view leaks a pick (${id})`);
      for (const f of me?.picks ?? []) assert.ok(mine.includes(f.id), `${who}: me.picks holds someone else’s film`);
      assert.deepEqual(v.entries, []);
    }
  }
  await ada.page.waitForFunction(() => document.querySelectorAll('.mn-flip.shown').length === 6, null, { timeout: 30000 });
  await juno.page.waitForFunction(() => document.querySelectorAll('.mn-flip.shown').length === 6, null, { timeout: 30000 });
  assert.equal(await juno.page.locator('[data-testid=night-host]').count(), 0, 'no host strip for guests');
  await ada.page.locator('[data-act=show]').click();

  // ---- match 1: all three vote; Bram's add-on socket drops mid-match and the match comes back with his vote
  for (const p of [ada, bram, juno]) await screen(p.page, 'match');
  await bram.page.locator('[data-vote="0"]').click();
  await bram.page.locator('[data-vote="0"][aria-pressed=true]').waitFor();
  bram.drop();
  await bram.page.waitForTimeout(500);
  await screen(bram.page, 'match');
  await bram.page.locator('[data-vote="0"][aria-pressed=true]').waitFor({ timeout: 30000 });
  await ada.page.locator('[data-vote="0"]').click();
  await ada.page.locator('[data-testid=night-voted]', { hasText: '2 of 3 voted' }).waitFor();
  await bram.page.locator('[data-vote="0"]:not([disabled])').click(); // the socket is back: commands work
  await juno.page.locator('[data-vote="1"]').click();
  await ada.page.locator('[data-testid=night-result]', { hasText: /wins 2–1/ }).waitFor({ timeout: 30000 });
  await juno.page.locator('[data-testid=night-result]', { hasText: /wins 2–1/ }).waitFor();

  // ---- Juno closes the page: away after 45 s, not counted; Ada A + Bram B = a tie → the coin
  await juno.page.close();
  await ada.page.locator('[data-act=show]').click();
  await screen(ada.page, 'match');
  await ada.page.locator('[data-player]', { hasText: 'Juno' }).locator('.pnote', { hasText: 'Away' }).waitFor({ timeout: 70000 });
  await ada.page.locator('[data-testid=night-voted]', { hasText: '0 of 2 voted' }).waitFor();
  await ada.page.locator('[data-vote="0"]').click();
  await bram.page.locator('[data-vote="1"]').click();
  await ada.page.locator('.mn-status', { hasText: /Tied! Coin flip in \d/ }).waitFor({ timeout: 30000 });
  await ada.page.locator('[data-testid=night-result]', { hasText: /wins the coin flip/ }).waitFor({ timeout: 30000 });

  // ---- Juno comes back (same seat, no name form) and plays to the end
  const juno2 = await openPage(juno.ctx, link.data.url);
  await juno2.page.locator('[data-screen=match], [data-screen=bracket]').first().waitFor();
  assert.equal(await juno2.page.getByLabel('Your name').count(), 0);
  for (let i = 0; i < 8 && !(await ada.page.locator('[data-screen=champion]').count()); i++) {
    if (await ada.page.locator('[data-testid=night-result]').count()) await ada.page.locator('[data-act=show]').click();
    await ada.page.locator('[data-vote="0"]:not([disabled]), [data-screen=champion]').first().waitFor({ timeout: 30000 });
    if (await ada.page.locator('[data-screen=champion]').count()) break;
    for (const p of [ada.page, bram.page, juno2.page]) await p.locator('[data-vote="0"]:not([disabled])').click();
    await ada.page.locator('[data-testid=night-result]', { hasText: /wins 3–0/ }).waitFor({ timeout: 30000 });
  }

  // ---- the champion: Play on the TV for HA users (play_item with the champion), Open in Jellyfin; not for guests
  for (const p of [ada.page, bram.page, juno2.page]) await screen(p, 'champion', 30000);
  const champ = await ada.page.locator('[data-testid=night-champion]').getAttribute('data-film');
  assert.ok(champ && films.slice(0, 6).includes(champ));
  const jf = ada.page.locator('[data-testid=night-jellyfin]');
  await jf.waitFor();
  assert.match(await jf.getAttribute('href'), new RegExp(`^http://127\\.0\\.0\\.1:${stack.ports.jf}/web/#/details\\?id=${champ}`));
  assert.equal(await bram.page.locator('[data-testid=night-play]').count(), 1);
  assert.equal(await juno2.page.locator('[data-testid=night-play], [data-testid=night-jellyfin]').count(), 0, 'guests get neither Play nor Jellyfin');
  assert.equal(await juno2.page.getByRole('button', { name: /Play/ }).count(), 0);
  await ada.page.locator('[data-testid=night-play]').click();
  await ada.page.locator('[data-testid=night-champion] .quiet', { hasText: 'Playing on the TV' }).waitFor({ timeout: 30000 });
  const calls = (await stack.haCalls()).filter((c) => c.service === 'play_item');
  assert.equal(calls.length, 1, 'the TV is asked once, by the button');
  assert.equal(calls[0].service_data.jellyfin_item_id, champ);

  // ---- the host takes the links back: the guest page is over, the link opens nothing
  const rv = await stack.command('ada', { type: 'night2.host.guestrevoke' });
  assert.ok(rv.ok, JSON.stringify(rv));
  await juno2.page.getByRole('heading', { name: 'This movie night is over' }).waitFor();
  // a revoked (or expired: server/test/guest.test.ts) link opens only the plain "ended" page: no name entry
  const late = await phone('about:blank');
  const res = await late.page.goto(link.data.url);
  assert.equal(res.status(), 404);
  await late.page.getByText(/link has ended/).waitFor();
  assert.equal(await late.page.getByLabel('Your name').count(), 0);

  assert.deepEqual([...ada.errors, ...bram.errors, ...juno.errors, ...juno2.errors, ...kit.errors, ...late.errors], []);
  for (const c of [ada, bram, juno, kit, late]) await c.ctx.close();
});
