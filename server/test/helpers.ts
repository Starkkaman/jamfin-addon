// Test stack: fake Jellyfin + fake HA + the add-on, on spare ports, with a temp data dir. The add-on trusts the
// loopback alias TEST_PROXY_ADDRESS as "the ingress proxy" (see test/fake-ha/src/ingress.ts).
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startApp, type App, type AppOptions } from '../src/app.js';
import { startFakeHa, type FakeHa, type FakeHaOptions } from '../../test/fake-ha/src/server.js';
import { HA_USERS } from '../../test/fake-ha/src/fixture.js';
import { TEST_PROXY_ADDRESS, type IngressUser } from '../../test/fake-ha/src/ingress.js';
import { startFakeJellyfin, type FakeJellyfin } from '../../test/fake-jellyfin/src/server.js';

export const ADA: IngressUser = { id: HA_USERS.ada, name: 'ada', displayName: 'Ada' };
export const BRAM: IngressUser = { id: HA_USERS.bram, name: 'bram', displayName: 'Bram' };
export const CLEO: IngressUser = { id: HA_USERS.cleo, name: 'cleo', displayName: 'Cleo' };

export interface Stack {
  ha: FakeHa;
  jf: FakeJellyfin;
  app: App;
  dataDir: string;
  /** http://127.0.0.1:<port><path> */
  url(p: string): string;
  wsUrl: string;
  close(): Promise<void>;
}

export async function tempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'jamfin-test-'));
}

export async function until<T>(fn: () => T | Promise<T>, timeoutMs = 3000): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error('until: timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

export async function startStack(
  opts: { ha?: Partial<FakeHaOptions>; app?: Partial<AppOptions>; tvs?: number } = {},
): Promise<Stack> {
  const jf = await startFakeJellyfin();
  const ha = await startFakeHa({
    token: 'test-token',
    jellyfinUrl: jf.url,
    tvs: opts.tvs ?? 1,
    titleOf: (id) => jf.library.items.get(id)?.Name,
    hasTrailer: (id) => (jf.library.items.get(id)?.localTrailerIds?.length ?? 0) > 0,
    ...opts.ha,
  });
  const dataDir = await tempDir();
  const app = await startApp({
    port: 0,
    host: '127.0.0.1',
    haUrl: ha.url,
    haToken: 'test-token',
    webDir: path.join(dataDir, 'no-web'),
    dataDir,
    proxyAddress: TEST_PROXY_ADDRESS,
    registryDebounceMs: 20,
    ...opts.app,
  });
  await until(() => app.ha.connected && app.tvs().length === (opts.tvs ?? 1));
  return {
    ha,
    jf,
    app,
    dataDir,
    url: (p) => `http://127.0.0.1:${app.port}${p}`,
    wsUrl: `ws://127.0.0.1:${app.port}/api/ws`,
    close: async () => {
      await app.close();
      await ha.close();
      await jf.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

/** Link a HA user to a fake Jellyfin user (as task 4 will); returns the token. */
export async function link(stack: Stack, haUserId: string, jellyfinName: string): Promise<string> {
  const token = stack.jf.login(jellyfinName);
  const u = stack.jf.userByName(jellyfinName)!;
  await stack.app.store.setAccount(haUserId, { jellyfinUserId: u.Id, jellyfinName: u.Name, token, serverId: stack.jf.serverId, linkedAt: new Date().toISOString() });
  return token;
}
