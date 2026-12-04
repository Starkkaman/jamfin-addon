#!/usr/bin/env node
// `npm run dev`: fake Jellyfin + fake HA → Jamfin server (tsx watch) → Vite dev server, all in one terminal.
// Ports: fake Jellyfin 8096, fake HA 8124, server 8099, Vite 5173 (override with FAKE_JELLYFIN_PORT, FAKE_HA_PORT,
// JAMFIN_PORT, JAMFIN_VITE_PORT). Dev mode (JAMFIN_DEV=1): any client, the HA user from `?as=<id>` or the demo
// admin (Ada). Ctrl-C stops everything.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = (name) => path.join(root, 'node_modules', '.bin', name);

const haPort = process.env.FAKE_HA_PORT ?? '8124';
const jfPort = process.env.FAKE_JELLYFIN_PORT ?? '8096';
const token = 'dev-token';
const env = {
  ...process.env,
  FAKE_HA_PORT: haPort,
  FAKE_HA_TOKEN: token,
  FAKE_JELLYFIN_PORT: jfPort,
  FAKE_JELLYFIN_URL: `http://127.0.0.1:${jfPort}`,
  JAMFIN_DEV: '1',
  // The fake HA's demo admin (test/fake-ha/src/fixture.ts HA_USERS.ada).
  JAMFIN_DEV_USER: process.env.JAMFIN_DEV_USER ?? createHash('md5').update('ha-user:ada').digest('hex'),
  JAMFIN_HA_URL: `ws://127.0.0.1:${haPort}/api/websocket`,
  JAMFIN_HA_TOKEN: token,
  JAMFIN_PORT: process.env.JAMFIN_PORT ?? '8099',
  JAMFIN_VITE_PORT: process.env.JAMFIN_VITE_PORT ?? '5173',
  JAMFIN_DATA: process.env.JAMFIN_DATA ?? path.join(root, '.dev-data'),
  JAMFIN_LOG_LEVEL: process.env.JAMFIN_LOG_LEVEL ?? 'debug',
};

const watch = process.env.JAMFIN_DEV_NO_WATCH === '1' ? [] : ['watch', '--clear-screen=false'];
const procs = [
  { name: 'fake-jellyfin', color: 34, cmd: bin('tsx'), args: ['test/fake-jellyfin/src/main.ts'] },
  { name: 'fake-ha', color: 35, cmd: bin('tsx'), args: ['test/fake-ha/src/main.ts'] },
  { name: 'server', color: 36, cmd: bin('tsx'), args: [...watch, 'server/src/index.ts'] },
  { name: 'web', color: 33, cmd: bin('vite'), args: ['--strictPort'], cwd: path.join(root, 'web') },
];

const children = [];
let stopping = false;

function prefix(p, stream, out) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) out.write(`\x1b[${p.color}m[${p.name}]\x1b[0m ${line}\n`);
  });
}

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
  setTimeout(() => process.exit(code), 1500).unref();
}

for (const p of procs) {
  const child = spawn(p.cmd, p.args, { cwd: p.cwd ?? root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  prefix(p, child.stdout, process.stdout);
  prefix(p, child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (!stopping) {
      console.error(`[${p.name}] exited with ${code}; stopping the rest`);
      stop(code ?? 1);
    } else if (children.every((c) => c.exitCode !== null || c.signalCode !== null)) {
      process.exit(0);
    }
  });
  children.push(child);
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
