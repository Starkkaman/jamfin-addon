import { describe, expect, it } from 'vitest';
import type { HaDevice, HaEntity, HaState } from '../src/ha-types.js';
import { discoverTvs, featuresOf, joinUrlOf, serverUrlOf } from '../src/jamfin.js';
import { buildDemoHome, DEMO_JOIN_URL } from '../../test/fake-ha/src/fixture.js';

function load(opts: Parameters<typeof buildDemoHome>[0] = {}) {
  const home = buildDemoHome({ jellyfinUrl: 'http://jellyfin.invalid:8096', ...opts });
  const states = new Map(home.states.map((s) => [s.entity_id, s as unknown as HaState]));
  const tvs = discoverTvs(home.entities as unknown as HaEntity[], home.devices as unknown as HaDevice[]);
  return { home, states, tvs };
}

describe('Jamfin device discovery', () => {
  it('finds the media player and its siblings by device, keyed by entity key', () => {
    const { tvs, home } = load();
    expect(tvs).toHaveLength(1);
    const tv = tvs[0]!;
    expect(tv).toMatchObject({ id: home.tvs[0]!.deviceId, name: 'Demo TV', mediaPlayer: 'media_player.demo_tv', configEntryId: home.tvs[0]!.configEntryId });
    expect(tv.entities['sensor.movie_night']).toBe('sensor.demo_tv_movie_night');
    expect(tv.entities['select.chapter']).toBe('select.demo_tv_chapter');
    expect(tv.entities['sensor.chapter']).toBe('sensor.demo_tv_chapter');
    expect(Object.values(tv.entities)).not.toContain('light.demo_lamp');
  });

  it('lists several TVs sorted by name; skips disabled ones and other platforms', () => {
    const { tvs, home } = load({ tvs: 2 });
    expect(tvs.map((t) => t.name)).toEqual(['Demo Projector', 'Demo TV']);
    const entities = (home.entities as unknown as HaEntity[]).map((e) => (e.entity_id === 'media_player.demo_projector' ? { ...e, disabled_by: 'user' } : e));
    expect(discoverTvs(entities, home.devices as unknown as HaDevice[]).map((t) => t.name)).toEqual(['Demo TV']);
    expect(discoverTvs(entities.map((e) => ({ ...e, platform: 'other' })), [])).toEqual([]);
  });

  it('falls back to the entity id when unique ids are missing; uses name_by_user', () => {
    const { home } = load();
    const entities = (home.entities as unknown as HaEntity[]).map((e) => ({ ...e, unique_id: undefined }) as HaEntity);
    const devices = (home.devices as unknown as HaDevice[]).map((d) => ({ ...d, name_by_user: 'Den screen' }));
    const tv = discoverTvs(entities, devices)[0]!;
    expect(tv.name).toBe('Den screen');
    expect(tv.entities['sensor.movie_night']).toBe('sensor.demo_tv_movie_night');
  });
  it('maps sibling entities when the media player has a numbered entity id (real HA after a re-add)', () => {
    const { home } = load();
    const entities = (home.entities as unknown as HaEntity[]).map((e) => (e.entity_id === 'media_player.demo_tv' ? { ...e, entity_id: 'media_player.demo_tv_3' } : e));
    const tv = discoverTvs(entities, home.devices as unknown as HaDevice[])[0]!;
    expect(tv.entities['select.audio_track']).toBe('select.demo_tv_audio_track');
    expect(tv.entities['select.subtitle_track']).toBe('select.demo_tv_subtitle_track');
    expect(tv.entities['select.chapter']).toBe('select.demo_tv_chapter');
    const noIds = entities.map((e) => ({ ...e, unique_id: undefined }) as HaEntity);
    expect(discoverTvs(noIds, home.devices as unknown as HaDevice[])[0]!.entities['select.chapter']).toBe('select.demo_tv_chapter');
  });
});

describe('features and on-demand attributes', () => {
  it('protocol 1.4 detected from the media player; server URL from server.url', () => {
    const { tvs, states } = load();
    expect(featuresOf(tvs[0]!, states)).toEqual({ v14: true, bias: false, launch: false });
    expect(serverUrlOf(tvs[0]!, states)).toBe('http://jellyfin.invalid:8096');
  });

  it('protocol 1.4 read from the profile sensor when the media player lacks it', () => {
    const { tvs, states } = load();
    const mp = states.get('media_player.demo_tv')!;
    const { profiles: _p, active_profile: _a, server: _s, ...rest } = mp.attributes;
    states.set(mp.entity_id, { ...mp, attributes: rest });
    expect(featuresOf(tvs[0]!, states).v14).toBe(true);
    expect(serverUrlOf(tvs[0]!, states)).toBe('http://jellyfin.invalid:8096');
  });

  it('protocol v1.3: v14 off; server URL unknown', () => {
    const { tvs, states } = load({ v14: false });
    expect(featuresOf(tvs[0]!, states).v14).toBe(false);
    expect(serverUrlOf(tvs[0]!, states)).toBeNull();
  });

  it('bias feature from protocol 1.5', () => {
    const { tvs, states } = load({ bias: true });
    expect(featuresOf(tvs[0]!, states).bias).toBe(true);
  });

  it('launch only when the integration reports a launch / power-on entity (can_launch)', () => {
    const { tvs, states } = load({ launch: true });
    expect(featuresOf(tvs[0]!, states).launch).toBe(true);
    const mp = states.get('media_player.demo_tv')!;
    states.set(mp.entity_id, { ...mp, attributes: { ...mp.attributes, can_launch: false } });
    expect(featuresOf(tvs[0]!, states).launch).toBe(false);
    expect(featuresOf(load().tvs[0]!, load().states).launch).toBe(false);
  });

  it('joinUrlOf reads the movie night join URL on demand', () => {
    const { tvs, states } = load();
    const id = 'sensor.demo_tv_movie_night';
    const cur = states.get(id)!;
    expect(joinUrlOf(tvs[0]!, states)).toBeNull();
    states.set(id, { ...cur, state: 'lobby', attributes: { ...cur.attributes, join_url: DEMO_JOIN_URL } });
    expect(joinUrlOf(tvs[0]!, states)).toBe(DEMO_JOIN_URL);
  });
});
