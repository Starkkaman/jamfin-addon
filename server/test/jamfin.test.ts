import { describe, expect, it } from 'vitest';
import type { HaDevice, HaEntity, HaState } from '../src/ha-types.js';
import { discoverTvs, featuresOf, joinUrlOf, serverUrlOf, tvState } from '../src/jamfin.js';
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
});

describe('TV state normalisation', () => {
  it('normalises the playing demo TV', () => {
    const { tvs, states } = load();
    const s = tvState(tvs[0]!, states);
    expect(s).toMatchObject({ available: true, power: 'on', app: 'foreground', playerState: 'playing' });
    expect(s.media).toMatchObject({ title: 'The Lantern Keeper', kind: 'film', position: 2520, duration: 6240, playing: true, paused: false });
    expect(s.chapters.items).toHaveLength(4);
    expect(s.chapters.current).toBe(1);
    expect(s.audio.options).toHaveLength(2);
    expect(s.subtitles.current).toBe('Off');
    expect(s.segment).toBeNull();
    expect(s.activeProfile?.name).toBe('Ada');
    expect(s.profiles.map((p) => p.name)).toEqual(['Ada', 'Bram']);
    expect(s.server).toEqual({ id: expect.any(String), name: 'Demo Library' });
    expect(s.features).toEqual({ v14: true, bias: false });
    expect(s.movieNight).toMatchObject({ phase: 'idle', joinable: false });
  });

  it('protocol v1.3: no profiles/server, v14 off; server URL unknown', () => {
    const { tvs, states } = load({ v14: false });
    const s = tvState(tvs[0]!, states);
    expect(s.features.v14).toBe(false);
    expect(s.profiles).toEqual([]);
    expect(s.activeProfile).toBeNull();
    expect(serverUrlOf(tvs[0]!, states)).toBeNull();
  });

  it('bias feature from protocol 1.5', () => {
    const { tvs, states } = load({ bias: true });
    expect(featuresOf(tvs[0]!, states).bias).toBe(true);
    expect(tvState(tvs[0]!, states).bias).toMatchObject({ available: true, modes: ['picture', 'film', 'warm'] });
  });

  it('strips join_url from the movie night state; joinUrlOf reads it on demand', () => {
    const { tvs, states } = load();
    const id = 'sensor.demo_tv_movie_night';
    const cur = states.get(id)!;
    states.set(id, { ...cur, state: 'lobby', attributes: { ...cur.attributes, join_url: DEMO_JOIN_URL, host: 'Ada' } });
    const s = tvState(tvs[0]!, states);
    expect(s.movieNight.phase).toBe('lobby');
    expect(s.movieNight.joinable).toBe(true);
    expect(s.movieNight.attrs.host).toBe('Ada');
    expect(JSON.stringify(s)).not.toContain('join_url');
    expect(JSON.stringify(s)).not.toContain('DEMO42');
    expect(joinUrlOf(tvs[0]!, states)).toBe(DEMO_JOIN_URL);
  });

  it('never exposes the server URL or addresses', () => {
    const { tvs, states } = load();
    expect(serverUrlOf(tvs[0]!, states)).toBe('http://jellyfin.invalid:8096');
    expect(JSON.stringify(tvState(tvs[0]!, states))).not.toContain('jellyfin.invalid');
  });

  it('off and unavailable TVs', () => {
    const { tvs, states } = load({ tvs: 2 });
    const off = tvState(tvs[0]!, states); // Demo Projector
    expect(off).toMatchObject({ power: 'off', media: null, audio: { options: [], current: null } });
    states.delete('media_player.demo_projector');
    expect(tvState(tvs[0]!, states)).toMatchObject({ available: false, power: 'unavailable' });
  });
});
