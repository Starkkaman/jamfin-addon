import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HaClient, HaError } from '../src/ha.js';
import { startFakeHa, type FakeHa } from '../../test/fake-ha/src/server.js';
import { DEMO_PROFILES } from '../../test/fake-ha/src/fixture.js';
import { until } from './helpers.js';

describe('HA client vs the fake HA', () => {
  let ha: FakeHa;
  let client: HaClient;
  beforeAll(async () => {
    ha = await startFakeHa({ token: 't', linkDelayMs: 10 });
    client = new HaClient({ url: ha.url, token: 't', reconnectMs: 50 });
    await client.connect();
  });
  afterAll(async () => {
    client.close();
    await ha.close();
  });
  const entry = () => ha.home.tvs[0]!.configEntryId;

  it('rejects a bad token', async () => {
    const bad = new HaClient({ url: ha.url, token: 'nope' });
    await expect(bad.connect()).rejects.toMatchObject({ code: 'auth_invalid' });
  });

  it('call_service with return_response', async () => {
    const r = await client.callService('jamfin', 'browse', { config_entry_id: entry(), path: 'continue' }, undefined, true);
    expect(r.response).toEqual({ items: [], path: 'continue' });
  });

  it('busy_other_profile carries its translation key and placeholders; force plays', async () => {
    const err = await client
      .callService('jamfin', 'play_item', { config_entry_id: entry(), jellyfin_item_id: 'abc', profile: DEMO_PROFILES[1]!.id })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HaError);
    // As jamfin-ha raises it: `command_<code>`, position_s (seconds, where the film is now) + position (clock).
    expect(err).toMatchObject({ translationKey: 'command_busy_other_profile', placeholders: { profile_name: 'Ada', title: 'The Lantern Keeper', position_s: expect.any(Number) } });
    expect((err as HaError).placeholders!.position_s).toBeGreaterThanOrEqual(2520);
    await client.callService('jamfin', 'play_item', { config_entry_id: entry(), jellyfin_item_id: 'abc', profile: DEMO_PROFILES[1]!.id, force: true });
    expect(ha.getState('media_player.demo_tv')!.attributes.active_profile).toEqual({ id: DEMO_PROFILES[1]!.id, name: 'Bram' });
  });

  it('link_account fires its result as a jamfin_event', async () => {
    const events: Record<string, unknown>[] = [];
    await client.subscribeEvents('jamfin_event', (e) => events.push(e.data));
    const r = await client.callService('jamfin', 'link_account', { config_entry_id: entry(), code: '123456', profile: DEMO_PROFILES[0]!.id, requester: 'Cleo' }, undefined, true);
    expect(r.response).toEqual({ status: 'prompted', timeout_s: 60 });
    await until(() => events.length > 0);
    expect(events[0]).toMatchObject({ event: 'link_account', data: { result: 'approved', profile: DEMO_PROFILES[0]!.id.replace(/-/g, ''), requester: 'Cleo' } });
  });

  it('config/auth/list', async () => {
    const users = await client.listUsers();
    expect(users.map((u) => u.name)).toEqual(['Ada', 'Bram', 'Cleo', 'Supervisor']);
  });

  it('reconnects and resubscribes after a drop', async () => {
    const seen: string[] = [];
    await client.subscribeEvents('state_changed', (e) => seen.push(String(e.data.entity_id)));
    ha.dropClients();
    await until(() => !client.connected);
    await until(() => client.connected, 5000);
    await until(() => ha.commands.filter((c) => c === 'subscribe_events').length >= 4);
    ha.setState('light.demo_lamp', 'off');
    await until(() => seen.includes('light.demo_lamp'));
  });
});

describe('protocol v1.3 fake', () => {
  it('rejects v1.4 fields', async () => {
    const ha = await startFakeHa({ token: 't', v14: false });
    const client = new HaClient({ url: ha.url, token: 't' });
    await client.connect();
    try {
      await expect(
        client.callService('jamfin', 'play_item', { config_entry_id: ha.home.tvs[0]!.configEntryId, jellyfin_item_id: 'x', profile: 'p' }),
      ).rejects.toMatchObject({ code: 'invalid_format' });
      expect(ha.getState('media_player.demo_tv')!.attributes.profiles).toBeUndefined();
    } finally {
      client.close();
      await ha.close();
    }
  });
});
