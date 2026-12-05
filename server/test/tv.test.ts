import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HaError } from '../src/ha.js';
import { mapJamfinError } from '../src/tv.js';
import { DEMO_PLAYING_ITEM, DEMO_PROFILES } from '../../test/fake-ha/src/fixture.js';
import { hexId } from '../../test/fake-jellyfin/src/library.js';
import { ingressSocket, type IngressSocket } from '../../test/fake-ha/src/ingress.js';
import { ADA, BRAM, CLEO, link, startStack, until, type Stack } from './helpers.js';

type M = Record<string, unknown>;

const ADA_JF = DEMO_PROFILES[0]!.id;
const BRAM_JF = DEMO_PROFILES[1]!.id;
const WITH_TRAILER = hexId('film:The Lantern Keeper'); // film 0: has a local trailer
const NO_TRAILER = hexId('film:Seven Small Harbours'); // film 1: none

function harness(opts: Parameters<typeof startStack>[0] = {}) {
  const h = {
    s: undefined as unknown as Stack,
    open: [] as IngressSocket[],
    seq: 0,
    async connect(user = ADA) {
      const c = ingressSocket(h.s.wsUrl, { user });
      h.open.push(c);
      await c.next((m) => m.type === 'hello');
      await c.next((m) => m.type === 'tv');
      return c;
    },
    /** Send a command and await its result. */
    async cmd(c: IngressSocket, msg: M): Promise<M> {
      const id = ++h.seq;
      c.send({ ...msg, id });
      return c.next((m) => m.type === 'result' && m.id === id);
    },
    last: () => h.s.ha.calls.at(-1)!,
  };
  beforeAll(async () => {
    h.s = await startStack(opts);
  });
  afterEach(() => {
    for (const c of h.open.splice(0)) c.close();
    h.s.ha.failService = null;
  });
  afterAll(() => h.s.close());
  return h;
}

describe('tv.play (protocol 1.4)', () => {
  const h = harness();
  const entry = () => h.s.ha.home.tvs[0]!.configEntryId;

  it('plays as the requester\'s linked Jellyfin user', async () => {
    await link(h.s, ADA.id, 'Ada');
    const c = await h.connect(ADA);
    const r = await h.cmd(c, { type: 'tv.play', itemId: NO_TRAILER, fromStart: true });
    expect(r).toMatchObject({ ok: true, data: { profile: true } });
    expect(h.last()).toMatchObject({
      domain: 'jamfin',
      service: 'play_item',
      service_data: { config_entry_id: entry(), jellyfin_item_id: NO_TRAILER, from_start: true, profile: ADA_JF },
    });
    expect(h.last().service_data).not.toHaveProperty('force');
    await c.next((m) => m.type === 'tv' && (m.state as { item: { id: string } }).item?.id === NO_TRAILER);
  });

  it('busy_other_profile → busy with who, what, where; then force plays', async () => {
    await link(h.s, BRAM.id, 'Bram');
    const c = await h.connect(BRAM);
    const r = await h.cmd(c, { type: 'tv.play', itemId: DEMO_PLAYING_ITEM });
    expect(r).toMatchObject({ ok: false, code: 'busy', profileName: 'Ada', title: 'Seven Small Harbours', positionS: expect.any(Number) });
    expect(r.error).toMatch(/^Ada is watching Seven Small Harbours on the TV \(\d+:\d\d in\)$/);
    expect(h.last().service_data).toMatchObject({ profile: BRAM_JF });
    const forced = await h.cmd(c, { type: 'tv.play', itemId: DEMO_PLAYING_ITEM, force: true });
    expect(forced).toMatchObject({ ok: true, data: { profile: true } });
    expect(h.last().service_data).toMatchObject({ profile: BRAM_JF, force: true, jellyfin_item_id: DEMO_PLAYING_ITEM });
    await c.next((m) => m.type === 'tv' && (m.state as { activeProfile: { name: string } }).activeProfile?.name === 'Bram');
  });

  it('busy with a private profile: no title', async () => {
    const c = await h.connect(ADA);
    h.s.ha.patchAttributes('media_player.demo_tv', { private: true });
    try {
      const r = await h.cmd(c, { type: 'tv.play', itemId: NO_TRAILER });
      expect(r).toMatchObject({ ok: false, code: 'busy', profileName: 'Bram', title: null });
      expect(r.error).toMatch(/^Bram is watching something on the TV/);
    } finally {
      h.s.ha.patchAttributes('media_player.demo_tv', { private: false });
    }
  });

  it('an unlinked user plays without a profile and is told so', async () => {
    const c = await h.connect(CLEO);
    const r = await h.cmd(c, { type: 'tv.play', itemId: NO_TRAILER, fromStart: false });
    expect(r).toMatchObject({ ok: true, data: { profile: false, note: expect.stringContaining('Not linked') } });
    expect(h.last().service_data).toEqual({ config_entry_id: entry(), jellyfin_item_id: NO_TRAILER, from_start: false });
  });

  it('trailer on the TV; no_trailer gets a friendly reply', async () => {
    expect(h.s.jf.library.items.get(NO_TRAILER)?.localTrailerIds).toEqual([]);
    expect(h.s.jf.library.items.get(WITH_TRAILER)?.localTrailerIds).toHaveLength(1);
    const c = await h.connect(BRAM);
    const r = await h.cmd(c, { type: 'tv.play', itemId: WITH_TRAILER, trailer: true, fromStart: true });
    expect(r).toMatchObject({ ok: true });
    expect(h.last().service_data).toEqual({ config_entry_id: entry(), jellyfin_item_id: WITH_TRAILER, trailer: true, profile: BRAM_JF });
    await c.next((m) => m.type === 'tv' && (m.state as { kind: string }).kind === 'trailer');
    const none = await h.cmd(c, { type: 'tv.play', itemId: NO_TRAILER, trailer: true });
    expect(none).toMatchObject({ ok: false, code: 'no_trailer', error: 'There is no trailer for this on the server.' });
  });

  it('not_in_foreground and offline come back as clear errors', async () => {
    const c = await h.connect(BRAM);
    h.s.ha.failService = () => ({ code: 'home_assistant_error', message: 'x', translation_key: 'command_not_in_foreground', translation_placeholders: { name: 'Demo TV' } });
    expect(await h.cmd(c, { type: 'tv.play', itemId: NO_TRAILER })).toMatchObject({ ok: false, code: 'not_in_foreground', error: expect.stringContaining("Jamfin isn't open on Demo TV") });
    h.s.ha.failService = () => ({ code: 'home_assistant_error', message: 'x', translation_key: 'not_connected', translation_placeholders: { name: 'Demo TV' } });
    expect(await h.cmd(c, { type: 'tv.pause' })).toMatchObject({ ok: false, code: 'offline', error: expect.stringContaining('Demo TV is off') });
  });

  it('an integration that knows profiles but a TV that doesn\'t: plays without and says so', async () => {
    const c = await h.connect(BRAM);
    h.s.ha.failService = (call) => (call.service_data.profile ? { code: 'service_validation_error', message: 'needs profiles', translation_key: 'needs_profiles' } : null);
    const r = await h.cmd(c, { type: 'tv.play', itemId: NO_TRAILER, fromStart: true });
    expect(r).toMatchObject({ ok: true, data: { profile: false, note: expect.stringContaining('no profile support') } });
    expect(h.last().service_data).toEqual({ config_entry_id: entry(), jellyfin_item_id: NO_TRAILER, from_start: true });
  });

  it('validates the item id and flags', async () => {
    const c = await h.connect(BRAM);
    expect(await h.cmd(c, { type: 'tv.play', itemId: '../x' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await h.cmd(c, { type: 'tv.play', itemId: NO_TRAILER, force: 'yes' })).toMatchObject({ ok: false, code: 'bad_request' });
  });
});

describe('tv remote commands', () => {
  const h = harness();
  const mp = { entity_id: 'media_player.demo_tv' };

  it('pause / resume / toggle / stop go to the media player; transport moves the position', async () => {
    const c = await h.connect(BRAM);
    expect(await h.cmd(c, { type: 'tv.pause' })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ domain: 'media_player', service: 'media_pause', target: mp });
    await c.next((m) => m.type === 'tv' && (m.state as { paused: boolean }).paused);
    expect(await h.cmd(c, { type: 'tv.resume' })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ domain: 'media_player', service: 'media_play', target: mp });
    expect(await h.cmd(c, { type: 'tv.toggle' })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ domain: 'media_player', service: 'media_play_pause', target: mp });
    expect(h.s.ha.getState('media_player.demo_tv')!.state).toBe('paused');
    expect(h.s.ha.getState('media_player.demo_tv')!.attributes.media_position).toBeGreaterThanOrEqual(2520);
    await h.cmd(c, { type: 'tv.toggle' });
  });

  it('seek → jamfin.seek; validation', async () => {
    const c = await h.connect(BRAM);
    expect(await h.cmd(c, { type: 'tv.seek', seconds: 2500.25 })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ domain: 'jamfin', service: 'seek', service_data: { config_entry_id: h.s.ha.home.tvs[0]!.configEntryId, position: 2500.3 } });
    await c.next((m) => m.type === 'tv' && (m.state as { position: number; chapter: number }).position === 2500.3);
    expect(await h.cmd(c, { type: 'tv.seek', seconds: 'soon' })).toMatchObject({ ok: false, code: 'bad_request' });
  });

  it('chapter steps press the buttons; the state follows', async () => {
    const c = await h.connect(BRAM);
    const before = h.s.ha.getState('sensor.demo_tv_chapter')!.attributes.index as number;
    expect(await h.cmd(c, { type: 'tv.stepChapter', delta: 1 })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ domain: 'button', service: 'press', target: { entity_id: 'button.demo_tv_next_chapter' } });
    await c.next((m) => m.type === 'tv' && (m.state as { chapter: number }).chapter === before + 1);
    expect(await h.cmd(c, { type: 'tv.stepChapter', delta: -1 })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ target: { entity_id: 'button.demo_tv_previous_chapter' } });
    expect(await h.cmd(c, { type: 'tv.stepChapter', delta: 2 })).toMatchObject({ ok: false, code: 'bad_request' });
  });

  it('skip segment presses the button', async () => {
    const c = await h.connect(BRAM);
    h.s.ha.setState('sensor.demo_tv_segment', 'credits', { start: 6000, end: 6200, action: 'ask' });
    await c.next((m) => m.type === 'tv' && (m.state as { segment: { kind: string } | null }).segment?.kind === 'credits');
    expect(await h.cmd(c, { type: 'tv.skipSegment' })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ domain: 'button', service: 'press', target: { entity_id: 'button.demo_tv_skip_segment' } });
    await c.next((m) => m.type === 'tv' && (m.state as { segment: unknown }).segment === null && (m.state as { position: number }).position === 6200);
  });

  it('audio, subtitles and chapter through select.select_option', async () => {
    const c = await h.connect(BRAM);
    expect(await h.cmd(c, { type: 'tv.audio', option: 'Commentary - AAC - Stereo' })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ domain: 'select', service: 'select_option', service_data: { option: 'Commentary - AAC - Stereo' }, target: { entity_id: 'select.demo_tv_audio_track' } });
    expect(await h.cmd(c, { type: 'tv.subtitles', option: 'English' })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ service_data: { option: 'English' }, target: { entity_id: 'select.demo_tv_subtitle_track' } });
    expect(await h.cmd(c, { type: 'tv.chapter', index: 3 })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ service_data: { option: 'Morning' }, target: { entity_id: 'select.demo_tv_chapter' } });
    const m = await c.next((x) => x.type === 'tv' && (x.state as { chapter: number }).chapter === 3);
    expect(m.state).toMatchObject({ audio: { current: 'Commentary - AAC - Stereo' }, subtitles: { current: 'English' }, position: 4800 });
    expect(await h.cmd(c, { type: 'tv.audio', option: 'Klingon' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await h.cmd(c, { type: 'tv.chapter', index: 9 })).toMatchObject({ ok: false, code: 'bad_request' });
  });

  it('bias without a bias light: unavailable, no call', async () => {
    const c = await h.connect(BRAM);
    const n = h.s.ha.calls.length;
    expect(await h.cmd(c, { type: 'tv.bias', on: true })).toMatchObject({ ok: false, code: 'unavailable' });
    expect(h.s.ha.calls.length).toBe(n);
  });

  it('stop → media_stop', async () => {
    const c = await h.connect(BRAM);
    expect(await h.cmd(c, { type: 'tv.stop' })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ domain: 'media_player', service: 'media_stop', target: mp });
    await c.next((m) => m.type === 'tv' && (m.state as { item: unknown }).item === null);
  });

  it('pushes are throttled to ≤ 4 per second, and the last state always arrives', async () => {
    const c = await h.connect(CLEO);
    h.s.ha.patchAttributes('media_player.demo_tv', { media_title: 'Demo', kind: 'film', media_position: 100 });
    h.s.ha.setState('media_player.demo_tv', 'playing');
    await c.next((m) => m.type === 'tv' && (m.state as { position: number }).position === 100);
    await new Promise((r) => setTimeout(r, 300));
    const before = c.messages.filter((m) => m.type === 'tv').length;
    const start = Date.now();
    for (let i = 1; i <= 40; i++) {
      h.s.ha.patchAttributes('media_player.demo_tv', { media_position: 100 + i });
      await new Promise((r) => setTimeout(r, 25));
    }
    await c.next((m) => m.type === 'tv' && (m.state as { position: number }).position === 140);
    const elapsed = (Date.now() - start) / 1000;
    const pushed = c.messages.filter((m) => m.type === 'tv').length - before;
    expect(pushed).toBeLessThanOrEqual(Math.ceil(elapsed * 4) + 1);
    expect(pushed).toBeGreaterThanOrEqual(2);
  });
});

describe('bias (protocol 1.5)', () => {
  const h = harness({ ha: { bias: true } });

  it('set_bias with on / mode / brightness; state mirrors it', async () => {
    const c = await h.connect(BRAM);
    expect(await h.cmd(c, { type: 'tv.bias', on: true, mode: 'film', brightness: 80.4 })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ domain: 'jamfin', service: 'set_bias', service_data: { config_entry_id: h.s.ha.home.tvs[0]!.configEntryId, on: true, mode: 'film', brightness: 80 } });
    await c.next((m) => m.type === 'tv' && (m.state as { bias: { on: boolean; mode: string } }).bias?.mode === 'film');
    expect(await h.cmd(c, { type: 'tv.bias', mode: 'disco' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await h.cmd(c, { type: 'tv.bias', brightness: 101 })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await h.cmd(c, { type: 'tv.bias' })).toMatchObject({ ok: false, code: 'bad_request' });
  });
});

describe('protocol 1.3 fallback', () => {
  const h = harness({ ha: { v14: false } });

  it('hello features: no v14; play without profile and say so; no trailers', async () => {
    await link(h.s, BRAM.id, 'Bram');
    const c = await h.connect(BRAM);
    expect(c.messages[0]!.features).toEqual({ v14: false, bias: false, launch: false });
    const r = await h.cmd(c, { type: 'tv.play', itemId: NO_TRAILER, fromStart: true, force: true });
    expect(r).toMatchObject({ ok: true, data: { profile: false, note: expect.stringContaining('no profile support') } });
    expect(h.last().service_data).toEqual({ config_entry_id: h.s.ha.home.tvs[0]!.configEntryId, jellyfin_item_id: NO_TRAILER, from_start: true });
    expect(await h.cmd(c, { type: 'tv.play', itemId: WITH_TRAILER, trailer: true })).toMatchObject({ ok: false, code: 'unavailable' });
  });

  it('night.start without profile', async () => {
    const c = await h.connect(BRAM);
    expect(await h.cmd(c, { type: 'night.start', theme: null, picksPerPlayer: 2 })).toMatchObject({ ok: true });
    expect(h.last()).toMatchObject({ service: 'start_movie_night', service_data: { config_entry_id: h.s.ha.home.tvs[0]!.configEntryId, picks_per_player: 2 } });
    expect(h.last().service_data).not.toHaveProperty('profile');
    await until(() => h.s.ha.getState('sensor.demo_tv_movie_night')!.state === 'lobby');
  });
});

describe('slow plays (TV power-on + Jamfin launch)', () => {
  // HA commands time out after 150 ms here; play / movie night starts get the long play timeout.
  const h = harness({ app: { haCommandTimeoutMs: 150, playTimeoutMs: 3000 } });

  it('play_item and start_movie_night wait past the ordinary command timeout; other commands do not', async () => {
    await link(h.s, ADA.id, 'Ada');
    const c = await h.connect(ADA);
    h.s.ha.serviceDelay = (call) => (call.service === 'play_item' || call.service === 'start_movie_night' || call.service === 'seek' ? 400 : 0);
    try {
      expect(await h.cmd(c, { type: 'tv.play', itemId: NO_TRAILER })).toMatchObject({ ok: true });
      expect(await h.cmd(c, { type: 'night.start', theme: null, picksPerPlayer: 2 })).toMatchObject({ ok: true });
      expect(await h.cmd(c, { type: 'tv.seek', seconds: 60 })).toMatchObject({ ok: false });
    } finally {
      h.s.ha.serviceDelay = null;
    }
  });
});

describe('integration error mapping', () => {
  const tv = { id: 'd', name: 'Demo TV', configEntryId: 'E', mediaPlayer: 'media_player.demo_tv', entities: {} };
  const map = (e: HaError) => {
    try {
      mapJamfinError(e, tv);
    } catch (err) {
      return err as Error & { code: string; details?: M };
    }
    throw new Error('not thrown');
  };

  it('reads position_s, else the clock placeholder; "something" means withheld', () => {
    expect(map(new HaError('x', 'm', 'busy_other_profile', { profile_name: 'Ada', title: 'T', position_s: 61 }))).toMatchObject({ code: 'busy', details: { profileName: 'Ada', title: 'T', positionS: 61 } });
    expect(map(new HaError('x', 'm', 'command_busy_other_profile', { profile_name: 'Ada', title: 'something', position: '1:02:03' }))).toMatchObject({
      code: 'busy',
      message: 'Ada is watching something on the TV (1:02:03 in)',
      details: { title: null, positionS: 3723 },
    });
  });

  it('leaves other errors alone', () => {
    const e = new HaError('not_connected', 'not connected to HA');
    expect(map(e)).toBe(e);
    const other = new HaError('x', 'm', 'command_unsupported');
    expect(map(other)).toBe(other);
  });
});
