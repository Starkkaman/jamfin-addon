// The Jamfin integration as seen through Home Assistant: discovery of the Jamfin TV device(s) from the entity
// registry (platform "jamfin": the media_player plus its siblings by device_id) and normalisation of their entity
// states into the browser's TvState. The movie night join_url is stripped here; joinUrlOf() reads it on demand.
import type { HaDevice, HaEntity, HaState } from './ha-types.js';
import type { BiasState, Chapter, Features, MovieNightState, NowPlaying, TrackOptions, TvProfile, TvState, TvSummary } from './protocol.js';

export const PLATFORM = 'jamfin';

export interface JamfinTv {
  /** HA device id. */
  id: string;
  name: string;
  /** The integration's config entry (its actions take `config_entry_id`). */
  configEntryId: string | null;
  mediaPlayer: string;
  /** `<domain>.<key>` (e.g. `sensor.movie_night`, `select.chapter`) → entity id. */
  entities: Record<string, string>;
}

const domainOf = (entityId: string) => entityId.split('.')[0] ?? '';
const objectOf = (entityId: string) => entityId.split('.').slice(1).join('.');

/** Jamfin TVs, sorted by name (the first is the default choice). */
export function discoverTvs(entities: HaEntity[], devices: HaDevice[]): JamfinTv[] {
  const jamfin = entities.filter((e) => e.platform === PLATFORM && !e.disabled_by);
  const byId = new Map(devices.map((d) => [d.id, d]));
  const tvs: JamfinTv[] = [];
  for (const mp of jamfin) {
    if (domainOf(mp.entity_id) !== 'media_player' || !mp.device_id) continue;
    const device = byId.get(mp.device_id);
    const tv: JamfinTv = {
      id: mp.device_id,
      name: device?.name_by_user || device?.name || mp.name || mp.original_name || objectOf(mp.entity_id),
      configEntryId: mp.config_entry_id,
      mediaPlayer: mp.entity_id,
      entities: {},
    };
    const prefix = mp.unique_id ? `${mp.unique_id}_` : null;
    const objPrefix = `${objectOf(mp.entity_id)}_`;
    for (const e of jamfin) {
      if (e.device_id !== mp.device_id || e === mp) continue;
      let key: string;
      if (prefix && e.unique_id?.startsWith(prefix)) key = e.unique_id.slice(prefix.length);
      else if (objectOf(e.entity_id).startsWith(objPrefix)) key = objectOf(e.entity_id).slice(objPrefix.length);
      else key = objectOf(e.entity_id);
      tv.entities[`${domainOf(e.entity_id)}.${key}`] = e.entity_id;
    }
    tvs.push(tv);
  }
  return tvs.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const UNAVAILABLE = new Set(['unavailable', 'unknown']);

function entityState(tv: JamfinTv, states: Map<string, HaState>, key: string): HaState | undefined {
  const id = tv.entities[key];
  return id ? states.get(id) : undefined;
}

/** A protocol 1.4+ attribute: on the media player, else on the profile sensor. */
function v14Attr(tv: JamfinTv, states: Map<string, HaState>, name: string): unknown {
  const mp = states.get(tv.mediaPlayer);
  if (mp && name in mp.attributes) return mp.attributes[name];
  return entityState(tv, states, 'sensor.profile')?.attributes[name];
}

function has14(tv: JamfinTv, states: Map<string, HaState>, name: string): boolean {
  const mp = states.get(tv.mediaPlayer);
  return Boolean((mp && name in mp.attributes) || (entityState(tv, states, 'sensor.profile')?.attributes ?? {})[name] !== undefined);
}

export function featuresOf(tv: JamfinTv | undefined, states: Map<string, HaState>): Features {
  if (!tv) return { v14: false, bias: false };
  const bias = v14Attr(tv, states, 'bias');
  return {
    v14: has14(tv, states, 'profiles') || has14(tv, states, 'server') || has14(tv, states, 'active_profile'),
    bias: isObj(bias) && bias.available === true,
  };
}

function tracks(s: HaState | undefined): TrackOptions {
  if (!s || UNAVAILABLE.has(s.state)) return { options: [], current: null };
  const options = Array.isArray(s.attributes.options) ? s.attributes.options.filter((o): o is string => typeof o === 'string') : [];
  return { options, current: options.includes(s.state) ? s.state : null };
}

function chapters(tv: JamfinTv, states: Map<string, HaState>): { current: number | null; items: Chapter[] } {
  const sel = entityState(tv, states, 'select.chapter');
  const raw = sel && !UNAVAILABLE.has(sel.state) && Array.isArray(sel.attributes.chapters) ? sel.attributes.chapters : [];
  const items: Chapter[] = raw.filter(isObj).map((c, i) => ({ name: str(c.name) ?? `Chapter ${i + 1}`, start: num(c.start) ?? 0 }));
  const sensor = entityState(tv, states, 'sensor.chapter');
  return { current: items.length ? num(sensor?.attributes.index) : null, items };
}

function media(mp: HaState | undefined): NowPlaying | null {
  if (!mp) return null;
  const a = mp.attributes;
  const active = ['playing', 'paused', 'buffering'].includes(mp.state);
  if (!active && !str(a.media_title)) return null;
  return {
    title: str(a.media_title),
    series: str(a.media_series_title),
    kind: str(a.kind),
    position: num(a.media_position),
    positionAt: str(a.media_position_updated_at),
    duration: num(a.media_duration),
    paused: mp.state === 'paused',
    playing: mp.state === 'playing',
    image: str(a.entity_picture),
    private: a.private === true,
  };
}

function movieNight(s: HaState | undefined): MovieNightState {
  if (!s || UNAVAILABLE.has(s.state)) return { phase: 'idle', joinable: false, attrs: {} };
  const { join_url: joinUrl, ...rest } = s.attributes;
  // Only the attributes the integration defines for the game (no HA bookkeeping like friendly_name/icon).
  delete rest.friendly_name;
  delete rest.icon;
  return { phase: s.state, joinable: typeof joinUrl === 'string' && joinUrl.length > 0, attrs: rest };
}

function profiles(v: unknown): TvProfile[] {
  if (!Array.isArray(v)) return [];
  return v.filter(isObj).flatMap((p) => {
    const id = str(p.id);
    return id ? [{ id, name: str(p.name) ?? id, picture: str(p.picture) }] : [];
  });
}

function bias(v: unknown): BiasState | null {
  if (!isObj(v)) return null;
  return {
    available: v.available === true,
    on: v.on === true,
    mode: str(v.mode),
    modes: Array.isArray(v.modes) ? v.modes.filter((m): m is string => typeof m === 'string') : [],
    brightness: num(v.brightness),
  };
}

export function tvSummary(tv: JamfinTv, states: Map<string, HaState>): TvSummary {
  const mp = states.get(tv.mediaPlayer);
  return { id: tv.id, name: tv.name, available: Boolean(mp && mp.state !== 'unavailable') };
}

/** The browser-facing state of one TV (no join_url, no server URL or addresses). */
export function tvState(tv: JamfinTv, states: Map<string, HaState>): TvState {
  const mp = states.get(tv.mediaPlayer);
  const available = Boolean(mp && mp.state !== 'unavailable');
  const playback = entityState(tv, states, 'sensor.playback');
  const seg = entityState(tv, states, 'sensor.segment');
  const active = v14Attr(tv, states, 'active_profile');
  const server = v14Attr(tv, states, 'server');
  return {
    id: tv.id,
    name: tv.name,
    available,
    power: !available ? 'unavailable' : mp!.state === 'off' ? 'off' : 'on',
    app: str(playback?.attributes.app_state),
    playerState: mp?.state ?? 'unavailable',
    media: available ? media(mp) : null,
    chapters: chapters(tv, states),
    audio: tracks(entityState(tv, states, 'select.audio_track')),
    subtitles: tracks(entityState(tv, states, 'select.subtitle_track')),
    segment:
      seg && !UNAVAILABLE.has(seg.state) && seg.state !== 'none'
        ? { kind: seg.state, start: num(seg.attributes.start), end: num(seg.attributes.end), action: str(seg.attributes.action) }
        : null,
    activeProfile: isObj(active) && str(active.id) ? { id: str(active.id)!, name: str(active.name) ?? '' } : null,
    profiles: profiles(v14Attr(tv, states, 'profiles')),
    movieNight: movieNight(entityState(tv, states, 'sensor.movie_night')),
    server: isObj(server) && str(server.id) ? { id: str(server.id)!, name: str(server.name) ?? '' } : null,
    bias: bias(v14Attr(tv, states, 'bias')),
    features: featuresOf(tv, states),
  };
}

/** The movie night join URL (only for the browser that asks). */
export function joinUrlOf(tv: JamfinTv, states: Map<string, HaState>): string | null {
  return str(entityState(tv, states, 'sensor.movie_night')?.attributes.join_url);
}

/** The Jellyfin server URL the TV reports (protocol 1.4 `server.url`). */
export function serverUrlOf(tv: JamfinTv, states: Map<string, HaState>): string | null {
  const server = v14Attr(tv, states, 'server');
  return isObj(server) ? str(server.url) : null;
}

/** Entity ids of a TV (to filter state changes). */
export function entityIdsOf(tv: JamfinTv): string[] {
  return [tv.mediaPlayer, ...Object.values(tv.entities)];
}
