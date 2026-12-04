import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GUEST_KEY, Store, type Account } from '../src/store.js';
import { tempDir } from './helpers.js';

const acc = (n: number): Account => ({
  jellyfinUserId: `u${n}`,
  jellyfinName: `User ${n}`,
  token: `secret-token-${n}`,
  serverId: 'srv',
  linkedAt: '2026-12-01T00:00:00.000Z',
});

describe('store', () => {
  let dir = '';
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('starts empty, persists accounts (0600) and settings, reloads them', async () => {
    dir = await tempDir();
    const s = new Store(dir);
    await s.load();
    expect(s.account('ha1')).toBeUndefined();
    await s.setAccount('ha1', acc(1));
    await s.updateSettings({ tvChoice: { ha1: 'tv2' } });
    expect((await stat(path.join(dir, 'accounts.json'))).mode & 0o777).toBe(0o600);
    expect((await stat(path.join(dir, 'settings.json'))).mode & 0o777).toBe(0o600);
    const again = new Store(dir);
    await again.load();
    expect(again.account('ha1')).toEqual(acc(1));
    expect(again.settings.tvChoice).toEqual({ ha1: 'tv2' });
  });

  it('serialises concurrent writes: the last one wins, no temp files left', async () => {
    dir = await tempDir();
    const s = new Store(dir);
    await s.load();
    await Promise.all(Array.from({ length: 20 }, (_, i) => s.setAccount(`ha${i}`, acc(i))));
    await Promise.all([s.setAccount('ha3', null), s.setAccount('ha4', acc(44))]);
    const raw = JSON.parse(await readFile(path.join(dir, 'accounts.json'), 'utf8')) as Record<string, Account>;
    expect(Object.keys(raw)).toHaveLength(19);
    expect(raw.ha3).toBeUndefined();
    expect(raw.ha4!.jellyfinUserId).toBe('u44');
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('memory changes before the disk write settles (broadcast first)', async () => {
    dir = await tempDir();
    const s = new Store(dir);
    await s.load();
    const p = s.updateSettings({ tvChoice: { a: 'b' } });
    expect(s.settings.tvChoice).toEqual({ a: 'b' });
    await p;
  });

  it('survives a corrupt or partial file and drops invalid entries', async () => {
    dir = await tempDir();
    await writeFile(path.join(dir, 'accounts.json'), '{"ha1": {"jellyfinUserId": "u1", "tok');
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ tvChoice: { a: 5, b: 'tv' } }));
    const s = new Store(dir);
    await s.load();
    expect(s.linkedUsers()).toEqual([]);
    expect(s.settings.tvChoice).toEqual({ b: 'tv' });
    await writeFile(path.join(dir, 'accounts.json'), JSON.stringify({ ok: acc(1), bad: { jellyfinUserId: 'x' } }));
    await s.load();
    expect(s.linkedUsers()).toEqual(['ok']);
  });

  it('public accounts never carry the token; guest is the fallback token', async () => {
    dir = await tempDir();
    const s = new Store(dir);
    await s.load();
    await s.setAccount('ha1', acc(1));
    await s.setAccount(GUEST_KEY, acc(9));
    const pub = s.publicAccount('ha1');
    expect(JSON.stringify(pub)).not.toContain('secret-token');
    expect(pub).toMatchObject({ linked: true, jellyfinName: 'User 1' });
    expect(s.publicAccount('nobody')).toMatchObject({ linked: false, jellyfinName: null });
    expect(s.token('ha1')).toEqual({ token: 'secret-token-1', guest: false });
    expect(s.token('nobody')).toEqual({ token: 'secret-token-9', guest: true });
    expect(s.linkedUsers()).toEqual(['ha1']);
  });
});
