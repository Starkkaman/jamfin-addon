#!/usr/bin/env node
// Captures the README screenshots from the dev stack (fake Jellyfin = the invented "Demo Library", fake HA = "Demo
// Home"; never a real library or house):
//   docs/screenshots/phone-home.png, phone-browser.png, phone-film.png, phone-tv.png, phone-night.png,
//   phone-accounts.png (390x844 @1.5x, night theme) and desktop.png (1280x800, day theme, with the TV rail).
// Run: pw-node tools/screenshots.mjs   (Playwright from pw-node's NODE_PATH; needs `npm ci` first).
// Every PNG should stay ≤ 300 KB: colour channels are rounded to 6 bits (invisible on these flat UIs) and the file is
// re-encoded here (per-row PNG filters, full deflate); the script fails when one is still too big.
/* global document, Image, OffscreenCanvas */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { HA_USERS, launchBrowser, startStack } from '../test/ui/stack.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(root, 'docs/screenshots');
const MAX = 300 * 1024;
const md5 = (s) => createHash('md5').update(s).digest('hex');

// ---- PNG encoding (RGB, 8 bit) without an image library: pixels come from Chromium's canvas. ----
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
function crc32(buf) { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function encodePng(w, h, rgba) {
  const stride = w * 3, raw = Buffer.alloc((stride + 1) * h), prev = Buffer.alloc(stride), cur = Buffer.alloc(stride);
  const cand = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride));
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) cur[x * 3 + k] = rgba[(y * w + x) * 4 + k];
    let best = 0, bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const o = cand[f]; let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 3 ? cur[i - 3] : 0, b = prev[i], c = i >= 3 ? prev[i - 3] : 0;
        const v = (cur[i] - [0, a, b, (a + b) >> 1, paeth(a, b, c)][f]) & 255;
        o[i] = v; sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) { bestSum = sum; best = f; }
    }
    raw[y * (stride + 1)] = best; cand[best].copy(raw, y * (stride + 1) + 1);
    cur.copy(prev);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const stack = await startStack({ base: Number(process.env.JAMFIN_SHOTS_PORT_BASE ?? 21000), env: { FAKE_HA_BIAS: '1' } });
const browser = await launchBrowser();
mkdirSync(OUT, { recursive: true });
let failed = false;

const PHONE = { w: 390, h: 844, scale: 1.5 };
async function open(hash, { w, h, scale = 1, theme = 'night', who = 'ada' } = PHONE) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: scale, colorScheme: theme === 'night' ? 'dark' : 'light' });
  const p = await ctx.newPage();
  p.setDefaultTimeout(20000);
  await p.goto(stack.page(who, hash));
  return p;
}
async function settle(p) {
  await p.evaluate(() => document.fonts.ready);
  // wait for the artwork that is on screen
  await p.waitForFunction(() => [...document.images].every((i) => i.complete), null, { timeout: 10000 }).catch(() => {});
  await p.waitForTimeout(700);
}
async function save(p, name) {
  await settle(p);
  const shot = await p.screenshot();
  // Decode in the page (canvas), round to 6 bits per channel, encode here.
  const { w, h, data } = await p.evaluate(async (b64) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
    const c = new OffscreenCanvas(img.width, img.height), g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, img.width, img.height).data;
    let s = ''; const CH = 0x8000;
    for (let i = 0; i < d.length; i += CH) s += String.fromCharCode(...d.subarray(i, i + CH));
    return { w: img.width, h: img.height, data: btoa(s) };
  }, shot.toString('base64'));
  const px = Buffer.from(data, 'base64');
  for (let i = 0; i < px.length; i++) if ((i & 3) !== 3) px[i] = Math.min(255, Math.round(px[i] / 4) * 4);
  const buf = encodePng(w, h, px);
  writeFileSync(path.join(OUT, `${name}.png`), buf);
  const kb = Math.round(buf.length / 1024);
  console.log(`${name}.png ${w}x${h} ${kb} KB`);
  if (buf.length > MAX) { console.warn(`  ${name}.png is over 300 KB`); failed = true; }
  await p.context().close();
}
const playing = () => stack.fakeHa({
  op: 'patch', entity_id: 'media_player.demo_tv', state: 'playing',
  attributes: {
    media_title: 'The Lantern Keeper', media_content_id: md5('film:The Lantern Keeper'), media_duration: 6240,
    media_position: 2520, media_position_updated_at: new Date().toISOString(), kind: 'film',
    bias: { available: true, on: true, mode: 'film', modes: ['picture', 'film', 'warm'], brightness: 60 },
  },
});

try {
  await stack.link('ada');
  await stack.link('bram');
  const api = async (p) => (await fetch(`http://127.0.0.1:${stack.ports.server}/api/library/${p}${p.includes('?') ? '&' : '?'}as=${HA_USERS.ada}`)).json();
  const { views } = await api('views');
  const films = views.find((v) => v.kind === 'movies');
  const all = (await api(`items?parent=${films.id}&limit=200`)).items;
  let film = null;
  for (const f of all) {
    const d = await api(`item/${f.id}`);
    if (d.trailers.local.length && d.people?.length) { film = d; break; }
  }
  film ??= await api(`item/${all[0].id}`);
  await playing();

  {
    const p = await open('#/');
    await p.locator('#view .card').first().waitFor();
    await save(p, 'phone-home');
  }
  {
    const p = await open(`#/browse/${films.id}`);
    await p.locator('[data-testid=grid] .card').first().waitFor();
    await save(p, 'phone-browser');
  }
  {
    const p = await open(`#/item/${film.id}`);
    await p.locator('[data-testid=meta]').waitFor();
    await save(p, 'phone-film');
  }
  {
    const p = await open('#/tv');
    await p.locator('.tvh-title', { hasText: 'The Lantern Keeper' }).waitFor();
    await save(p, 'phone-tv');
  }
  {
    const p = await open('#/accounts');
    await p.locator('[data-testid=you]').waitFor();
    await save(p, 'phone-accounts');
  }
  {
    const p = await open('#/', { w: 1280, h: 800, theme: 'day' });
    await p.locator('#view .card').first().waitFor();
    await p.locator('.tvh-title, [data-testid=rail] *').first().waitFor({ timeout: 5000 }).catch(() => {});
    await save(p, 'desktop');
  }
  // Movie night last: it takes over the TV.
  {
    const r = await stack.command('ada', { type: 'night.start', theme: 'Clockwork classics', picksPerPlayer: 3, maxRating: null, maxMinutes: null, unwatchedOnly: false });
    if (!r.ok) throw new Error(`night.start: ${r.code}`);
    const p = await open('#/night');
    await p.locator('.ncard h2').first().waitFor();
    await p.locator('[data-control=reveal]').click();
    await p.locator('[data-control=show_now]').click();
    await p.locator('.ncard h2', { hasText: 'Head to head' }).waitFor();
    // The fake HA's matchup carries only ids as titles; give it the Demo Library's.
    const film = (t, year) => ({ id: md5(`film:${t}`), title: t, year });
    await stack.fakeHa({
      op: 'patch', entity_id: 'sensor.demo_tv_movie_night',
      attributes: { matchup: { a: film('The Lantern Keeper', 2019), b: film('The Copper Orchard', 2012), voted: ['Bram'], winner: null, votes_a: null, votes_b: null, coin_flip: null } },
    });
    await p.locator('.ct', { hasText: 'The Copper Orchard' }).first().waitFor();
    await save(p, 'phone-night');
  }
} finally {
  await browser.close();
  await stack.stop();
}
if (failed) process.exitCode = 1;
