// UI smoke, movie night guests: the guest page (built web app) served by the real guest listener against the fake
// bridge (test/ui/guest-stack.ts). Name entry → lobby (pick two of tonight's films) → reload keeps the seat → match
// (vote) → champion (no Play on the TV) → the host ends the link → "over". Checks the CSP holds (no violations).
// Run: pw-node --test --test-concurrency=1 test/ui/
/* global document */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { TIMEOUT, launchBrowser } from './stack.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const bin = (name) => path.join(root, 'node_modules', '.bin', name);
const base = Number(process.env.JAMFIN_UI_PORT_BASE ?? 19000);
let proc, browser, info, webDir;

before(async () => {
  webDir = mkdtempSync(path.join(tmpdir(), 'jamfin-guest-web-'));
  const build = spawnSync(bin('vite'), ['build', '--outDir', webDir, '--emptyOutDir', '--logLevel', 'error'], { cwd: path.join(root, 'web'), encoding: 'utf8' });
  assert.equal(build.status, 0, build.stderr);
  proc = spawn(bin('tsx'), ['test/ui/guest-stack.ts'], {
    cwd: root,
    env: { ...process.env, GUEST_PORT: String(base + 98), GUEST_CONTROL_PORT: String(base + 97), JAMFIN_WEB_DIR: webDir, JAMFIN_LOG_LEVEL: 'warn' },
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (d) => process.stderr.write(d));
  info = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('guest stack did not start')), 30000);
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => {
      buf += d;
      const line = buf.split('\n').find((l) => l.startsWith('{'));
      if (line) { clearTimeout(t); resolve(JSON.parse(line)); }
    });
  });
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  if (proc?.exitCode === null) proc.kill('SIGTERM');
  if (webDir) rmSync(webDir, { recursive: true, force: true });
});

// With JAMFIN_UX_SHOTS=<dir> the guest screens are saved there (390 night).
const shot = async (page, name) => {
  if (!process.env.JAMFIN_UX_SHOTS) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(process.env.JAMFIN_UX_SHOTS, `${name}.png`) });
};
const control = async (op) => (await fetch(`${info.control}/${op}`, { method: 'POST' })).json();

test('a guest joins, picks, keeps the seat on reload, votes and sees the champion', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(TIMEOUT);
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) problems.push(`console: ${m.text()}`); });

  await page.goto(info.link);
  await page.getByRole('heading', { name: 'Join movie night' }).waitFor();
  // The house look: theme tokens + bundled fonts load from /j/.
  assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), 'night');
  await shot(page, 'guest-join-390-night');
  await page.getByLabel('Your name').fill('Juno');
  await page.getByRole('button', { name: 'Join' }).click();
  await page.getByRole('heading', { name: 'Pick 2 more films' }).waitFor();
  const films = page.locator('.g-film');
  await films.first().waitFor();
  assert.equal(await films.count(), 6);
  // Posters come through the proxy (same origin, under /j/<token>/art/).
  const src = await films.first().locator('img').getAttribute('src');
  assert.match(src, /^\/j\/[A-Za-z0-9_-]{43}\/art\/demo-/);
  await page.getByRole('searchbox', { name: /Search/ }).fill('glass');
  assert.equal(await films.count(), 1);
  await films.first().click();
  await page.getByRole('heading', { name: 'Pick 1 more film' }).waitFor();
  await page.getByRole('searchbox', { name: /Search/ }).fill('');
  await page.locator('.g-film[data-film="demo-lantern"]').click();
  await page.getByRole('heading', { name: 'Your picks are in' }).waitFor();
  await shot(page, 'guest-lobby-390-night');
  assert.deepEqual((await control('state')).players, [{ name: 'Juno', picks: ['demo-glass', 'demo-lantern'], vote: null }]);

  // Reload: the seat cookie brings the same seat back (no second player, no name entry).
  await page.reload();
  await page.getByRole('heading', { name: 'Your picks are in' }).waitFor();
  assert.equal((await control('state')).players.length, 1);

  await control('match');
  // The match is the panel's own screen (web/src/night/game.ts), without the host strip and trailers.
  await page.locator('.nightv [data-screen=match]').waitFor();
  assert.equal(await page.locator('[data-testid=night-host], [data-testid^=trailer]').count(), 0);
  await page.locator('[data-vote="1"]').click();
  await page.locator('[data-vote="1"][aria-pressed="true"]').waitFor();
  await shot(page, 'guest-match-390-night');
  assert.equal((await control('state')).players[0].vote, 1);

  await control('champion');
  await page.locator('.nightv [data-screen=champion]').waitFor();
  await page.getByText('Tonight’s film').waitFor();
  await page.getByRole('heading', { name: 'The Lantern Keeper' }).waitFor();
  assert.equal(await page.getByRole('button', { name: /Play/ }).count(), 0, 'no Play on the TV for guests');
  assert.equal(await page.locator('[data-testid=night-jellyfin]').count(), 0, 'no Open in Jellyfin for guests');
  await shot(page, 'guest-champion-390-night');

  await control('end');
  await page.getByRole('heading', { name: 'This movie night is over' }).waitFor();
  assert.deepEqual(problems, []);
  await ctx.close();
});
