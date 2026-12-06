// The Jamfin integration as seen through Home Assistant: discovery of the Jamfin TV device(s) from the entity
// registry (platform "jamfin": the media_player plus its siblings by device_id), feature detection and attribute
// helpers. The browser-facing TvState is built in tv-state.ts; joinUrlOf() reads the movie night join URL on demand.
import type { HaDevice, HaEntity, HaState } from './ha-types.js';
import type { Features, TvSummary } from './protocol.js';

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
    // The integration's unique ids are `<tv id>_<key>`, the media player's `<tv id>_media_player` (older builds: `<tv id>`).
    // The media player's entity id can carry a `_2`-style suffix that its siblings don't (e.g. after a re-add).
    const prefix = mp.unique_id ? `${mp.unique_id.replace(/_media_player$/, '')}_` : null;
    const objPrefix = `${objectOf(mp.entity_id).replace(/_\d+$/, '')}_`;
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

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
export const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const UNAVAILABLE = new Set(['unavailable', 'unknown']);

export function entityState(tv: JamfinTv, states: Map<string, HaState>, key: string): HaState | undefined {
  const id = tv.entities[key];
  return id ? states.get(id) : undefined;
}

/** A protocol 1.4+ attribute: on the media player, else on the profile sensor. */
export function v14Attr(tv: JamfinTv, states: Map<string, HaState>, name: string): unknown {
  const mp = states.get(tv.mediaPlayer);
  if (mp && name in mp.attributes) return mp.attributes[name];
  return entityState(tv, states, 'sensor.profile')?.attributes[name];
}

function has14(tv: JamfinTv, states: Map<string, HaState>, name: string): boolean {
  const mp = states.get(tv.mediaPlayer);
  return Boolean((mp && name in mp.attributes) || (entityState(tv, states, 'sensor.profile')?.attributes ?? {})[name] !== undefined);
}

export function featuresOf(tv: JamfinTv | undefined, states: Map<string, HaState>): Features {
  if (!tv) return { v14: false, bias: false, launch: false };
  const bias = v14Attr(tv, states, 'bias');
  return {
    v14: has14(tv, states, 'profiles') || has14(tv, states, 'server') || has14(tv, states, 'active_profile'),
    bias: isObj(bias) && bias.available === true,
    launch: v14Attr(tv, states, 'can_launch') === true,
  };
}

export function tvSummary(tv: JamfinTv, states: Map<string, HaState>): TvSummary {
  const mp = states.get(tv.mediaPlayer);
  const available = Boolean(mp && mp.state !== 'unavailable');
  const st = available ? mp!.state : 'off';
  const state = ['playing', 'paused', 'buffering'].includes(st) ? 'playing' : ['off', 'standby', 'unknown'].includes(st) || !available ? 'off' : 'on';
  return { id: tv.id, name: tv.name, available, state };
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
