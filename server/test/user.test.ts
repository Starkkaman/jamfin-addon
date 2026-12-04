import { describe, expect, it } from 'vitest';
import type { HaAuthUser } from '../src/ha-types.js';
import { displayNameOf, HaUsers, isAdminUser } from '../src/user.js';

const user = (id: string, extra: Partial<HaAuthUser> = {}): HaAuthUser => ({
  id,
  username: id,
  name: id.toUpperCase(),
  is_owner: false,
  is_active: true,
  system_generated: false,
  group_ids: ['system-users'],
  ...extra,
});

describe('admin lookup', () => {
  it('admin = owner, system-admin group or is_admin', () => {
    expect(isAdminUser(user('a', { is_owner: true }))).toBe(true);
    expect(isAdminUser(user('b', { group_ids: ['system-admin'] }))).toBe(true);
    expect(isAdminUser(user('c', { is_admin: true }))).toBe(true);
    expect(isAdminUser(user('d'))).toBe(false);
  });

  it('loads once, caches, and refreshes on unknown ids at most every minRefreshMs', async () => {
    let calls = 0;
    let now = 0;
    let list = [user('a', { is_owner: true }), user('b')];
    const users = new HaUsers({ list: async () => (calls++, list), minRefreshMs: 1000, now: () => now });
    expect(await users.isAdmin('a')).toBe(true);
    expect(await users.isAdmin('b')).toBe(false);
    expect(calls).toBe(1);
    // Unknown id right after a load: no refresh yet.
    expect(await users.lookup('c')).toBeUndefined();
    expect(calls).toBe(1);
    // Later, a new user appears in HA: the unknown id triggers one refresh.
    list = [...list, user('c', { group_ids: ['system-admin'] })];
    now = 2000;
    expect(await users.isAdmin('c')).toBe(true);
    expect(calls).toBe(2);
    expect(await users.isAdmin('a')).toBe(true);
    expect(calls).toBe(2);
  });

  it('concurrent lookups share one load; a failing list means not admin', async () => {
    let calls = 0;
    const ok = new HaUsers({ list: async () => (calls++, [user('a', { is_owner: true })]) });
    await Promise.all([ok.isAdmin('a'), ok.isAdmin('a'), ok.lookup('a')]);
    expect(calls).toBe(1);
    const failing = new HaUsers({ list: async () => Promise.reject(new Error('Unauthorized')) });
    expect(await failing.isAdmin('a')).toBe(false);
  });

  it('display name: header, else HA user name, else login', () => {
    expect(displayNameOf({ id: 'x', name: 'ada', displayName: 'Ada L.' }, user('x'))).toBe('Ada L.');
    expect(displayNameOf({ id: 'x', name: 'ada', displayName: '' }, user('x'))).toBe('X');
    expect(displayNameOf({ id: 'x', name: 'ada', displayName: '' }, undefined)).toBe('ada');
  });
});
