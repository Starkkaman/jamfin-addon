import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HaDevice, HaEntity, HaState } from '../src/ha-types.js';
import { discoverTvs } from '../src/jamfin.js';
import { nightState } from '../src/movienight.js';
import { Throttle, tvState } from '../src/tv-state.js';
import { buildDemoHome, CHAPTERS, DEMO_JOIN_URL, DEMO_NIGHT_FILMS, DEMO_PLAYING_ITEM } from '../../test/fake-ha/src/fixture.js';

function load(opts: Parameters<typeof buildDemoHome>[0] = {}) {
  const home = buildDemoHome({ jellyfinUrl: 'http://jellyfin.invalid:8096', ...opts });
  const states = new Map(home.states.map((s) => [s.entity_id, s as unknown as HaState]));
  const tvs = discoverTvs(home.entities as unknown as HaEntity[], home.devices as unknown as HaDevice[]);
  const set = (id: string, state: string | null, attrs: Record<string, unknown> = {}) => {
    const cur = states.get(id)!;
    states.set(id, { ...cur, state: state ?? cur.state, attributes: { ...cur.attributes, ...attrs } });
  };
  return { home, states, tvs, set };
}

describe('TV state normaliser', () => {
  it('normalises the playing demo TV', () => {
    const { tvs, states } = load();
    const s = tvState(tvs[0]!, states);
    expect(s).toMatchObject({
      available: true,
      power: 'on',
      jamfinOpen: true,
      playing: true,
      paused: false,
      kind: 'film',
      position: 2520,
      duration: 6240,
      item: { id: DEMO_PLAYING_ITEM, title: 'The Lantern Keeper', poster: `art/${DEMO_PLAYING_ITEM}/Primary?w=400` },
      filmColour: '#7a5c3e',
      activeProfile: { name: 'Ada' },
      server: { id: expect.any(String), name: 'Demo Library' },
      features: { v14: true, bias: false, launch: false },
      bias: null,
    });
    expect(typeof s.updatedAt).toBe('string');
    expect(s.profiles.map((p) => p.name)).toEqual(['Ada', 'Bram']);
  });

  it('chapters from the chapter select, index from the chapter sensor (else the select)', () => {
    const { tvs, states, set } = load();
    let s = tvState(tvs[0]!, states);
    expect(s.chapters).toEqual(CHAPTERS.map((c) => ({ start: c.start, name: c.name })));
    expect(s.chapter).toBe(1);
    set('sensor.demo_tv_chapter', null, { index: null });
    set('select.demo_tv_chapter', 'Lights out');
    s = tvState(tvs[0]!, states);
    expect(s.chapter).toBe(2);
    set('select.demo_tv_chapter', 'unavailable');
    expect(tvState(tvs[0]!, states)).toMatchObject({ chapters: [], chapter: null });
  });

  it('audio and subtitle options from the selects', () => {
    const { tvs, states, set } = load();
    const s = tvState(tvs[0]!, states);
    expect(s.audio).toEqual({ options: ['English - AAC - Stereo', 'Commentary - AAC - Stereo'], current: 'English - AAC - Stereo' });
    expect(s.subtitles).toEqual({ options: ['Off', 'English'], current: 'Off' });
    set('select.demo_tv_subtitle_track', 'Klingon');
    expect(tvState(tvs[0]!, states).subtitles.current).toBeNull();
  });

  it('segment from the segment sensor', () => {
    const { tvs, states, set } = load();
    expect(tvState(tvs[0]!, states).segment).toBeNull();
    set('sensor.demo_tv_segment', 'intro', { start: 30, end: 95, action: 'ask' });
    expect(tvState(tvs[0]!, states).segment).toEqual({ kind: 'intro', end: 95, action: 'ask' });
  });

  it('a trailer / pre-show alone shows as the preview', () => {
    const { tvs, states, set } = load();
    set('media_player.demo_tv', 'idle', { media_title: null, kind: null, media_content_id: null });
    set('sensor.demo_tv_playback', 'idle', { preview_state: 'playing', preview_kind: 'preshow', preview_title: 'Coming up' });
    expect(tvState(tvs[0]!, states)).toMatchObject({ kind: 'preview', playing: true, item: { title: 'Coming up', id: null, poster: null } });
    set('media_player.demo_tv', 'playing', { media_title: 'A trailer', kind: 'trailer', media_content_id: 'abc123' });
    expect(tvState(tvs[0]!, states)).toMatchObject({ kind: 'trailer', item: { id: 'abc123' } });
  });

  it('a private profile withholds the item; active profile may have a name only', () => {
    const { tvs, states, set } = load();
    set('media_player.demo_tv', null, { private: true, active_profile: { id: null, name: 'Bram' } });
    const s = tvState(tvs[0]!, states);
    expect(s.item).toEqual({ id: null, title: null, series: null, year: null, poster: null });
    expect(s.activeProfile).toEqual({ id: null, name: 'Bram' });
    expect(s.playing).toBe(true);
  });

  it('protocol 1.4 attributes fall back to the profile sensor', () => {
    const { tvs, states } = load();
    const mp = states.get('media_player.demo_tv')!;
    const { profiles: _p, active_profile: _a, server: _s, ...rest } = mp.attributes;
    states.set(mp.entity_id, { ...mp, attributes: rest });
    const s = tvState(tvs[0]!, states);
    expect(s.features.v14).toBe(true);
    expect(s.activeProfile?.name).toBe('Ada');
    expect(s.profiles).toHaveLength(2);
  });

  it('protocol 1.3: no profiles, no server, v14 off', () => {
    const { tvs, states } = load({ v14: false });
    const s = tvState(tvs[0]!, states);
    expect(s).toMatchObject({ profiles: [], activeProfile: null, server: null, features: { v14: false, bias: false } });
  });

  it('bias mirrored only when present', () => {
    const { tvs, states } = load({ bias: true });
    expect(tvState(tvs[0]!, states)).toMatchObject({ bias: { available: true, on: false, mode: 'picture', modes: ['picture', 'film', 'warm'], brightness: 60 }, features: { bias: true } });
  });

  it('never exposes the server URL or the join URL', () => {
    const { tvs, states, set } = load();
    set('sensor.demo_tv_movie_night', 'lobby', { join_url: DEMO_JOIN_URL, host: 'Ada' });
    const json = JSON.stringify(tvState(tvs[0]!, states));
    expect(json).not.toContain('jellyfin.invalid');
    expect(json).not.toContain('DEMO42');
    expect(json).not.toContain('join_url');
    expect(tvState(tvs[0]!, states).night).toMatchObject({ phase: 'lobby', joinable: true, host: 'Ada' });
  });

  it('off and unavailable TVs', () => {
    const { tvs, states } = load({ tvs: 2 });
    const off = tvState(tvs[0]!, states); // Demo Projector
    expect(off).toMatchObject({ power: 'off', jamfinOpen: false, playing: false, item: null, position: null, audio: { options: [], current: null } });
    states.delete('media_player.demo_projector');
    expect(tvState(tvs[0]!, states)).toMatchObject({ available: false, power: 'unavailable', item: null });
  });
});

describe('movie night normaliser', () => {
  it('idle by default, themes listed', () => {
    const { tvs, states } = load();
    expect(tvState(tvs[0]!, states).night).toMatchObject({ phase: 'idle', joinable: false, themes: ['Harbour night', 'Clockwork classics', 'Rainy Sunday'], matchup: null, champion: null, round: null });
  });

  it('players, matchup with poster art, countdown, round, champion; no join URL', () => {
    const [a, b] = DEMO_NIGHT_FILMS;
    const s = nightState({
      entity_id: 'sensor.x',
      state: 'match',
      attributes: {
        countdown_kind: 'vote',
        countdown_ends_at: '2026-01-01T20:00:30+00:00',
        theme: 'Rainy Sunday',
        themes: ['Rainy Sunday'],
        picks_per_player: 2,
        auto_advance: true,
        host: 'Ada',
        round: 1,
        round_name: 'Final',
        match: 1,
        matches_in_round: 1,
        players: [{ name: 'Ada', emoji: null, colour: '#e4572e', picked: 2, of: 2, away: false, host: true }, { colour: 'nameless' }],
        matchup: { a: { id: a, title: 'A', year: 2001 }, b: { id: b, title: 'B', year: 2002 }, voted: ['Ada'], winner: null, votes_a: null, votes_b: null, coin_flip: null },
        champion: null,
        join_url: DEMO_JOIN_URL,
      },
      last_changed: '',
      last_updated: '',
    } as unknown as HaState);
    expect(s).toMatchObject({
      phase: 'match',
      joinable: true,
      countdown: { kind: 'vote', endsAt: '2026-01-01T20:00:30+00:00' },
      round: { number: 1, name: 'Final', match: 1, matches: 1 },
      players: [{ name: 'Ada', host: true, picked: 2, of: 2 }],
      matchup: { a: { id: a, poster: `art/${a}/Primary?w=400`, year: 2001 }, b: { id: b }, voted: ['Ada'], winner: null },
    });
    expect(JSON.stringify(s)).not.toContain('DEMO42');
  });
});

describe('Throttle', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs the first call at once, coalesces the rest into one trailing run per window', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const t = new Throttle(250, fn);
    t.schedule();
    expect(fn).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 10; i++) t.schedule();
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(249);
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(2);
    // 1 s of constant changes: at most 4 more runs.
    for (let ms = 0; ms < 1000; ms += 10) {
      t.schedule();
      vi.advanceTimersByTime(10);
    }
    expect(fn.mock.calls.length - 2).toBeLessThanOrEqual(4);
    t.cancel();
  });

  it('cancel drops the pending run', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const t = new Throttle(250, fn);
    t.schedule();
    t.schedule();
    t.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
