// Starts the dev stack for UI tests on its own ports: fake Jellyfin "Demo Library" + fake HA "Demo Home" → Jamfin
// server (dev mode) → Vite. Ports from JAMFIN_UI_PORT_BASE (default 19000). Users: the page picks the HA user with
// `?as=<id>` (dev mode). link() links an HA user to a Demo Library user through the real account.linkViaPassword flow.
// Usage: const stack = await startStack(); ... await stack.stop();  (or `node test/ui/stack.mjs` to keep it running)
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const bin = (name) => path.join(root, 'node_modules', '.bin', name);
const md5 = (s) => createHash('md5').update(s).digest('hex');

/** Wait budget for UI conditions (ms); CI runners are slower than a dev box. */
export const TIMEOUT = Number(process.env.JAMFIN_UI_TIMEOUT ?? 15000);
/** The fake HA's users (test/fake-ha/src/fixture.ts HA_USERS). */
export const HA_USERS = { ada: md5('ha-user:ada'), bram: md5('ha-user:bram'), cleo: md5('ha-user:cleo') };

/** Extra env per test file, e.g. { FAKE_HA_BIAS: '1', JAMFIN_GUEST_USER: 'Guest' }. */
export async function startStack({ base = Number(process.env.JAMFIN_UI_PORT_BASE ?? 19000), log = false, env: extra = {} } = {}) {
  const data = mkdtempSync(path.join(tmpdir(), 'jamfin-ui-'));
  const ports = { jf: base + 96, ha: base + 124, server: base + 99, vite: base + 173 };
  const env = {
    ...process.env,
    FAKE_JELLYFIN_PORT: String(ports.jf), FAKE_JELLYFIN_URL: `http://127.0.0.1:${ports.jf}`,
    FAKE_HA_PORT: String(ports.ha), FAKE_HA_TOKEN: 'ui-token',
    JAMFIN_DEV: '1', JAMFIN_DEV_USER: HA_USERS.ada,
    JAMFIN_HA_URL: `ws://127.0.0.1:${ports.ha}/api/websocket`, JAMFIN_HA_TOKEN: 'ui-token',
    JAMFIN_PORT: String(ports.server), JAMFIN_VITE_PORT: String(ports.vite), JAMFIN_DATA: data, JAMFIN_LOG_LEVEL: 'warn',
    FAKE_HA_CONTROL: '1', ...extra,
  };
  const procs = [
    spawn(bin('tsx'), ['test/fake-jellyfin/src/main.ts'], { cwd: root, env }),
    spawn(bin('tsx'), ['test/fake-ha/src/main.ts'], { cwd: root, env }),
    spawn(bin('tsx'), ['server/src/index.ts'], { cwd: root, env }),
    spawn(bin('vite'), ['--strictPort', '--host', '127.0.0.1', '--port', String(ports.vite)], { cwd: path.join(root, 'web'), env }),
  ];
  for (const p of procs) {
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    if (log) { p.stdout.on('data', (d) => process.stdout.write(d)); p.stderr.on('data', (d) => process.stderr.write(d)); }
  }
  const url = `http://127.0.0.1:${ports.vite}/`;
  const t0 = Date.now();
  for (;;) {
    // Vite is often up before the server (tsx compiles first): wait for both, the HA link and the TV.
    try {
      const health = await (await fetch(`http://127.0.0.1:${ports.server}/api/health`)).json();
      if (health.ha && health.tvs > 0 && (await fetch(url)).ok) break;
    } catch { /* not up yet */ }
    if (Date.now() - t0 > 30000) { for (const p of procs) p.kill('SIGTERM'); throw new Error('dev stack did not start'); }
    await new Promise((r) => setTimeout(r, 250));
  }
  const stack = {
    url, ports, data,
    /** Page URL as an HA user: stack.page('bram', '#/browse'). */
    page: (who = 'ada', hash = '') => `${url}?as=${HA_USERS[who]}${hash}`,
    /** One websocket command as an HA user; resolves with the result. */
    command: (who, msg) => command(ports.server, HA_USERS[who], msg),
    /** Link an HA user to the Demo Library user of the same name (password flow). */
    async link(who, jellyfinName = who[0].toUpperCase() + who.slice(1)) {
      const r = await command(ports.server, HA_USERS[who], { type: 'account.linkViaPassword', username: jellyfinName, password: `demo-${jellyfinName.toLowerCase()}` });
      if (!r.ok) throw new Error(`link ${who}: ${r.code}`);
    },
    /** Fake HA test control: { op: 'patch', entity_id, attributes?, state? } | { op: 'linkResult', result }. */
    async fakeHa(body) {
      const r = await fetch(`http://127.0.0.1:${ports.ha}/__fake/control`, { method: 'POST', body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`fake HA control ${JSON.stringify(body)}: ${r.status}`);
    },
    /** The fake HA's service calls so far: [{domain, service, service_data, target}]. */
    async haCalls() {
      return (await fetch(`http://127.0.0.1:${ports.ha}/__fake/calls`)).json();
    },
    /** The fake Jellyfin authorizes a Quick Connect code as a Jellyfin user (someone typed it in a Jellyfin app). */
    async authorizeCode(code, userId) {
      const r = await fetch(`http://127.0.0.1:${ports.jf}/__fake/quickconnect/authorize?code=${encodeURIComponent(code)}&userId=${encodeURIComponent(userId)}`, { method: 'POST' });
      return r.ok && (await r.json()) === true;
    },
    async stop() {
      for (const p of procs) if (p.exitCode === null) p.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 300));
      rmSync(data, { recursive: true, force: true });
    },
  };
  return stack;
}

/**
 * Chromium for the UI tests. With JAMFIN_UI_ARTIFACTS=<dir> (CI) every context records a Playwright trace; contexts
 * still open when the browser closes are the ones a failed test left behind (the tests close their pages only on
 * success), so those get a screenshot of each page and their trace saved to <dir>. Passing contexts drop the trace.
 */
export async function launchBrowser() {
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const dir = process.env.JAMFIN_UI_ARTIFACTS;
  if (!dir) return browser;
  const out = path.resolve(root, dir);
  mkdirSync(out, { recursive: true });
  const file = path.basename(process.argv[1] ?? 'ui', '.mjs');
  const open = new Set();
  let n = 0;
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (opts) => {
    const ctx = await newContext(opts);
    await ctx.tracing.start({ screenshots: true, snapshots: true });
    const close = ctx.close.bind(ctx);
    ctx.close = async (o) => {
      if (open.delete(ctx)) await ctx.tracing.stop().catch(() => {});
      return close(o);
    };
    open.add(ctx);
    return ctx;
  };
  const closeBrowser = browser.close.bind(browser);
  browser.close = async (o) => {
    for (const ctx of [...open]) {
      open.delete(ctx);
      const id = `${file}-${++n}`;
      for (const [i, p] of ctx.pages().entries()) await p.screenshot({ path: path.join(out, `${id}-page${i + 1}.png`) }).catch(() => {});
      await ctx.tracing.stop({ path: path.join(out, `${id}-trace.zip`) }).catch(() => {});
      console.error(`UI artifacts: ${path.join(dir, id)}-*`);
    }
    return closeBrowser(o);
  };
  return browser;
}

function command(port, as, msg) {
  const WS = require('ws');
  const s = new WS(`ws://127.0.0.1:${port}/api/ws?as=${as}`);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { s.close(); reject(new Error('no answer from the server')); }, 15000);
    s.once('error', reject);
    s.on('message', (d) => {
      const m = JSON.parse(String(d));
      if (m.type === 'hello') s.send(JSON.stringify({ ...msg, id: 1 }));
      if (m.type === 'result' && m.id === 1) { clearTimeout(t); s.close(); resolve(m); }
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await startStack({ log: true });
  await s.link('ada');
  await s.link('bram');
  console.log('UI stack on', s.page('ada'));
  process.on('SIGINT', () => void s.stop().then(() => process.exit(0)));
}
