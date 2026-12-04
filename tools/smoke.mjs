#!/usr/bin/env node
// Dev stack smoke test: starts tools/dev.mjs on spare ports with a throwaway data dir, waits until the server is
// linked to the fake HA and has found the demo TV, checks that Vite serves the shell page, opens /api/ws through
// Vite's proxy and checks the hello. Exits 0 on success. Used by CI until the UI tests arrive.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const spare = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(String(port)));
    });
  });
const [ha, jf, server, vite] = [await spare(), await spare(), await spare(), await spare()];
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'jamfin-smoke-'));
const child = spawn(process.execPath, ['tools/dev.mjs'], {
  cwd: root,
  env: { ...process.env, FAKE_HA_PORT: ha, FAKE_JELLYFIN_PORT: jf, JAMFIN_PORT: server, JAMFIN_VITE_PORT: vite, JAMFIN_DATA: dataDir, JAMFIN_LOG_LEVEL: 'info', JAMFIN_DEV_NO_WATCH: '1' },
  stdio: ['ignore', 'inherit', 'inherit'],
});

const deadline = Date.now() + 60_000;
async function until(what, fn) {
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      // not yet
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

let ok = false;
try {
  await until('server + HA + TV', async () => {
    const h = await (await fetch(`http://127.0.0.1:${server}/api/health`)).json();
    return h.ha && h.tvs === 1;
  });
  await until('vite shell', async () => (await (await fetch(`http://127.0.0.1:${vite}/`)).text()).includes('Jamfin'));
  const hello = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${vite}/api/ws`);
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.type === 'hello') {
        ws.close();
        resolve(m);
      }
    });
    ws.on('error', reject);
    setTimeout(() => reject(new Error('no hello')), 10_000);
  });
  if (hello.user?.name !== 'Ada' || hello.tvs?.length !== 1) throw new Error(`unexpected hello ${JSON.stringify(hello)}`);
  console.log(`smoke: OK (hello for ${hello.user.name}, TV ${hello.tvs[0].name}, version ${hello.version})`);
  ok = true;
} catch (err) {
  console.error(`smoke: FAILED: ${err.message}`);
} finally {
  child.kill('SIGTERM');
  await new Promise((r) => child.once('exit', r));
  await rm(dataDir, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}
