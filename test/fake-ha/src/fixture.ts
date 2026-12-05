// Invented "Demo Home" for the fake HA: HA users, one or two Jamfin TVs (jamfin-ha entities of protocol v1.3, plus
// the v1.4 attributes profiles / active_profile / server when `v14`), and one unrelated light. No real names.
import { hexId, SERVER_ID, SERVER_NAME } from '../../fake-jellyfin/src/library.js';

export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
  context: { id: string; parent_id: string | null; user_id: string | null };
}

export interface HaAuthUser {
  id: string;
  username: string | null;
  name: string;
  is_owner: boolean;
  is_active: boolean;
  local_only: boolean;
  system_generated: boolean;
  group_ids: string[];
  credentials: { type: string }[];
}

export interface DemoTv {
  deviceId: string;
  jamfinId: string;
  configEntryId: string;
  slug: string;
  name: string;
  mediaPlayer: string;
}

export interface DemoHomeOptions {
  /** Number of Jamfin TVs (1 or 2; default 1). */
  tvs?: number;
  /** Protocol v1.4 attributes and actions (default true). */
  v14?: boolean;
  /** Protocol v1.5 bias block (default false). */
  bias?: boolean;
  /** The integration reports a launch / power-on entity (`can_launch: true`; default false). */
  launch?: boolean;
  /** The Jellyfin URL reported in `server` (v1.4). */
  jellyfinUrl?: string;
}

/** Jellyfin profiles the demo TV knows (the fake Jellyfin's demo users). */
export const DEMO_PROFILES = [
  { id: hexId('user:ada'), name: 'Ada', picture: null },
  { id: hexId('user:bram'), name: 'Bram', picture: null },
];

/** The Jellyfin item id of the film the demo TV plays (The Lantern Keeper in the fake Jellyfin). */
export const DEMO_PLAYING_ITEM = hexId('film:The Lantern Keeper');

/** The two films of the demo movie night matchup (Demo Library ids). */
export const DEMO_NIGHT_FILMS: [string, string] = [hexId('film:The Lantern Keeper'), hexId('film:The Copper Orchard')];

export const DEMO_THEMES = ['Harbour night', 'Clockwork classics', 'Rainy Sunday'];
export const DEMO_JOIN_URL = 'http://demo-tv.invalid:8097/join/DEMO42';

/** HA user ids (32 hex like HA's). */
export const HA_USERS = {
  ada: hexId('ha-user:ada'),
  bram: hexId('ha-user:bram'),
  cleo: hexId('ha-user:cleo'),
  supervisor: hexId('ha-user:supervisor'),
};

export function demoUsers(): HaAuthUser[] {
  const u = (id: string, username: string | null, name: string, groups: string[], extra: Partial<HaAuthUser> = {}): HaAuthUser => ({
    id,
    username,
    name,
    is_owner: false,
    is_active: true,
    local_only: false,
    system_generated: false,
    group_ids: groups,
    credentials: username ? [{ type: 'homeassistant' }] : [],
    ...extra,
  });
  return [
    u(HA_USERS.ada, 'ada', 'Ada', ['system-admin'], { is_owner: true }),
    u(HA_USERS.bram, 'bram', 'Bram', ['system-users']),
    u(HA_USERS.cleo, 'cleo', 'Cleo', ['system-users']),
    u(HA_USERS.supervisor, null, 'Supervisor', ['system-admin'], { system_generated: true }),
  ];
}

export function makeState(entityId: string, state: string, attributes: Record<string, unknown> = {}): HaState {
  const now = new Date().toISOString();
  return { entity_id: entityId, state, attributes, last_changed: now, last_updated: now, context: { id: `ctx_${entityId}`, parent_id: null, user_id: null } };
}

export const CHAPTERS = [
  { start: 0, name: 'Opening' },
  { start: 600, name: 'The harbour' },
  { start: 2400, name: 'Lights out' },
  { start: 4800, name: 'Morning' },
];

export function emptyMovieNight(): Record<string, unknown> {
  return {
    countdown_kind: null,
    countdown_ends_at: null,
    theme: null,
    picks_per_player: null,
    auto_advance: null,
    host: null,
    round: null,
    round_name: null,
    match: null,
    matches_in_round: null,
    players: [],
    matchup: null,
    champion: null,
    join_url: null,
    themes: DEMO_THEMES,
  };
}

export interface DemoHome {
  users: HaAuthUser[];
  tvs: DemoTv[];
  devices: Record<string, unknown>[];
  entities: Record<string, unknown>[];
  configEntries: Record<string, unknown>[];
  states: HaState[];
}

const TV_ENTITIES: [domain: string, key: string][] = [
  ['sensor', 'playback'],
  ['sensor', 'profile'],
  ['sensor', 'media_kind'],
  ['sensor', 'chapter'],
  ['sensor', 'segment'],
  ['sensor', 'movie_night'],
  ['sensor', 'film_colour'],
  ['select', 'audio_track'],
  ['select', 'subtitle_track'],
  ['select', 'chapter'],
  ['button', 'next_chapter'],
  ['button', 'previous_chapter'],
  ['button', 'skip_segment'],
  ['button', 'go_home'],
  ['button', 'start_movie_night'],
  ['image', 'poster'],
  ['image', 'backdrop'],
  ['binary_sensor', 'in_disc_menu'],
];

export function buildDemoHome(opts: DemoHomeOptions = {}): DemoHome {
  const v14 = opts.v14 ?? true;
  const count = Math.max(1, Math.min(2, opts.tvs ?? 1));
  const names = ['Demo TV', 'Demo Projector'];
  const devices: Record<string, unknown>[] = [];
  const entities: Record<string, unknown>[] = [];
  const configEntries: Record<string, unknown>[] = [];
  const states: HaState[] = [];
  const tvs: DemoTv[] = [];

  for (let i = 0; i < count; i++) {
    const name = names[i]!;
    const slug = name.toLowerCase().replace(/\s+/g, '_');
    const tv: DemoTv = {
      deviceId: hexId(`device:${slug}`),
      jamfinId: hexId(`jamfin:${slug}`).slice(0, 16),
      configEntryId: hexId(`entry:${slug}`).slice(0, 26).toUpperCase(),
      slug,
      name,
      mediaPlayer: `media_player.${slug}`,
    };
    tvs.push(tv);
    devices.push({ id: tv.deviceId, name, name_by_user: null, manufacturer: 'Jamfin', model: 'Android TV', area_id: null, config_entries: [tv.configEntryId] });
    configEntries.push({ entry_id: tv.configEntryId, domain: 'jamfin', title: name, state: 'loaded' });
    const reg = (entityId: string, uniqueId: string) =>
      entities.push({
        entity_id: entityId,
        name: null,
        original_name: null,
        platform: 'jamfin',
        device_id: tv.deviceId,
        area_id: null,
        config_entry_id: tv.configEntryId,
        disabled_by: null,
        hidden_by: null,
        unique_id: uniqueId,
      });
    reg(tv.mediaPlayer, `${tv.jamfinId}_media_player`); // as the real integration registers it
    for (const [domain, key] of TV_ENTITIES) reg(`${domain}.${slug}_${key}`, `${tv.jamfinId}_${key}`);

    const on = i === 0;
    const v14Attrs = v14
      ? {
          profiles: DEMO_PROFILES,
          active_profile: on ? { id: DEMO_PROFILES[0]!.id, name: DEMO_PROFILES[0]!.name } : null,
          server: { id: SERVER_ID, name: SERVER_NAME, url: opts.jellyfinUrl ?? null, addresses: opts.jellyfinUrl ? [opts.jellyfinUrl] : [] },
        }
      : {};
    const extra = {
      ...(opts.bias ? { bias: { available: true, on: false, mode: 'picture', modes: ['picture', 'film', 'warm'], brightness: 60 } } : {}),
      ...(opts.launch ? { can_launch: true } : {}),
    };
    states.push(
      makeState(
        tv.mediaPlayer,
        on ? 'playing' : 'off',
        on
          ? {
              friendly_name: name,
              media_title: 'The Lantern Keeper',
              media_content_id: DEMO_PLAYING_ITEM,
              media_content_type: 'movie',
              media_duration: 6240,
              media_position: 2520,
              media_position_updated_at: new Date().toISOString(),
              entity_picture: `/api/media_player_proxy/${tv.mediaPlayer}?cache=1`,
              private: false,
              kind: 'film',
              source: 'jellyfin',
              ...v14Attrs,
              ...extra,
            }
          : { friendly_name: name, private: false, kind: null, source: null, ...v14Attrs, ...extra },
      ),
    );
    const s = (key: string, state: string, attrs: Record<string, unknown> = {}) => states.push(makeState(`${key.split('.')[0]}.${slug}_${key.split('.')[1]}`, state, attrs));
    s('sensor.playback', on ? 'playing' : 'idle', {
      app_state: on ? 'foreground' : null,
      title: on ? 'The Lantern Keeper' : null,
      kind: on ? 'film' : null,
      series: null,
      private: false,
      preview_state: null,
      preview_kind: null,
      preview_title: null,
    });
    // Protocol 1.4: profiles / active_profile / server on the media player and on the profile sensor.
    s('sensor.profile', on ? 'Ada' : 'unknown', { ...v14Attrs });
    s('sensor.media_kind', on ? 'film' : 'none');
    s('sensor.chapter', on ? 'The harbour' : 'unknown', { index: on ? 1 : null, start: on ? 600 : null, count: on ? CHAPTERS.length : 0 });
    s('sensor.segment', 'none', { start: null, end: null, action: null });
    s('sensor.movie_night', 'idle', emptyMovieNight());
    s('sensor.film_colour', on ? '#7a5c3e' : 'unknown');
    s('select.audio_track', on ? 'English - AAC - Stereo' : 'unavailable', { options: on ? ['English - AAC - Stereo', 'Commentary - AAC - Stereo'] : [] });
    s('select.subtitle_track', on ? 'Off' : 'unavailable', { options: on ? ['Off', 'English'] : [] });
    s('select.chapter', on ? 'The harbour' : 'unavailable', { options: on ? CHAPTERS.map((c) => c.name) : [], chapters: on ? CHAPTERS : [] });
    for (const k of ['next_chapter', 'previous_chapter', 'skip_segment', 'go_home', 'start_movie_night']) s(`button.${k}`, 'unknown');
    s('image.poster', on ? new Date().toISOString() : 'unknown');
    s('image.backdrop', on ? new Date().toISOString() : 'unknown');
    s('binary_sensor.in_disc_menu', 'off');
  }

  // Something that isn't Jamfin.
  entities.push({ entity_id: 'light.demo_lamp', name: null, platform: 'demo', device_id: null, area_id: null, config_entry_id: null, disabled_by: null, hidden_by: null, unique_id: 'demo_lamp' });
  states.push(makeState('light.demo_lamp', 'on', { friendly_name: 'Demo Lamp' }));

  return { users: demoUsers(), tvs, devices, entities, configEntries, states };
}
