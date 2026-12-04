// The browser-facing state of one Jamfin TV, normalised from the integration's entities: power, Jamfin in front,
// transport, now playing (poster through /art), chapters, audio / subtitle options from the selects, segment,
// profiles (protocol 1.4), film colour, bias (1.5, mirrored only when present) and the movie night (without its
// join URL). Plus the push throttle (≤ 4 states per second).
import type { HaState } from './ha-types.js';
import { entityState, featuresOf, isObj, num, str, UNAVAILABLE, v14Attr, type JamfinTv } from './jamfin.js';
import { nightState } from './movienight.js';
import { posterUrl } from './tv.js';
import type { BiasState, Chapter, MediaKind, Segment, TrackOptions, TvItem, TvProfile, TvState } from './tv-protocol.js';

function tracks(s: HaState | undefined): TrackOptions {
  if (!s || UNAVAILABLE.has(s.state)) return { options: [], current: null };
  const options = Array.isArray(s.attributes.options) ? s.attributes.options.filter((o): o is string => typeof o === 'string') : [];
  return { options, current: options.includes(s.state) ? s.state : null };
}

function chapters(tv: JamfinTv, states: Map<string, HaState>): { index: number | null; items: Chapter[] } {
  const sel = entityState(tv, states, 'select.chapter');
  const raw = sel && !UNAVAILABLE.has(sel.state) && Array.isArray(sel.attributes.chapters) ? sel.attributes.chapters : [];
  const items: Chapter[] = raw.filter(isObj).map((c, i) => ({ start: num(c.start) ?? 0, name: str(c.name) ?? `Chapter ${i + 1}` }));
  if (!items.length) return { index: null, items };
  const index = num(entityState(tv, states, 'sensor.chapter')?.attributes.index);
  if (index !== null && index >= 0 && index < items.length) return { index, items };
  // No index: the select's current option names the chapter.
  const byName = sel ? items.findIndex((c) => c.name === sel.state) : -1;
  return { index: byName >= 0 ? byName : null, items };
}

function segment(s: HaState | undefined): Segment | null {
  if (!s || UNAVAILABLE.has(s.state) || s.state === 'none') return null;
  return { kind: s.state, end: num(s.attributes.end), action: str(s.attributes.action) };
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

const KINDS: Record<string, MediaKind> = { film: 'film', episode: 'episode', trailer: 'trailer', preshow: 'preview', preview: 'preview' };
const ACTIVE = new Set(['playing', 'paused', 'buffering']);

/** The browser-facing state of one TV (no join URL, no server URL or addresses). */
export function tvState(tv: JamfinTv, states: Map<string, HaState>): TvState {
  const mp = states.get(tv.mediaPlayer);
  const available = Boolean(mp && mp.state !== 'unavailable');
  const a = available ? mp!.attributes : {};
  const playback = entityState(tv, states, 'sensor.playback');
  const pa = playback && !UNAVAILABLE.has(playback.state) ? playback.attributes : {};
  const ch = chapters(tv, states);
  const active = v14Attr(tv, states, 'active_profile');
  const server = v14Attr(tv, states, 'server');
  const colour = entityState(tv, states, 'sensor.film_colour')?.state ?? '';
  const playerState = available ? mp!.state : 'unavailable';

  // Main media on the media player; a trailer / pre-show alone shows up as the playback sensor's preview.
  let kind: MediaKind | null = KINDS[str(a.kind) ?? ''] ?? null;
  let title = str(a.media_title);
  let playing = playerState === 'playing';
  let paused = playerState === 'paused';
  let itemId = str(a.media_content_id);
  if (!ACTIVE.has(playerState) && !title && str(pa.preview_kind) && ACTIVE.has(str(pa.preview_state) ?? '')) {
    kind = KINDS[str(pa.preview_kind)!] ?? 'preview';
    title = str(pa.preview_title);
    playing = pa.preview_state === 'playing';
    paused = pa.preview_state === 'paused';
    itemId = null;
  }
  const hasMedia = available && (ACTIVE.has(playerState) || Boolean(title));
  const isPrivate = a.private === true;
  const item: TvItem | null = hasMedia
    ? {
        id: isPrivate ? null : itemId,
        title: isPrivate ? null : title,
        series: isPrivate ? null : str(a.media_series_title),
        year: num(a.media_year) ?? num(a.year),
        poster: isPrivate ? null : posterUrl(itemId),
      }
    : null;

  return {
    id: tv.id,
    name: tv.name,
    available,
    power: !available ? 'unavailable' : mp!.state === 'off' ? 'off' : 'on',
    jamfinOpen: available && pa.app_state === 'foreground',
    playing: hasMedia && playing,
    paused: hasMedia && paused,
    kind: hasMedia ? kind : null,
    item,
    position: hasMedia ? num(a.media_position) : null,
    duration: hasMedia ? num(a.media_duration) : null,
    updatedAt: hasMedia ? str(a.media_position_updated_at) : null,
    chapters: ch.items,
    chapter: ch.index,
    audio: tracks(entityState(tv, states, 'select.audio_track')),
    subtitles: tracks(entityState(tv, states, 'select.subtitle_track')),
    segment: segment(entityState(tv, states, 'sensor.segment')),
    activeProfile: isObj(active) && (str(active.id) || str(active.name)) ? { id: str(active.id), name: str(active.name) ?? '' } : null,
    profiles: profiles(v14Attr(tv, states, 'profiles')),
    filmColour: /^#[0-9a-fA-F]{6}$/.test(colour) ? colour.toLowerCase() : null,
    bias: bias(v14Attr(tv, states, 'bias')),
    server: isObj(server) && str(server.id) ? { id: str(server.id)!, name: str(server.name) ?? '' } : null,
    night: nightState(entityState(tv, states, 'sensor.movie_night')),
    features: featuresOf(tv, states),
  };
}

/**
 * Runs `fn` at most once per `intervalMs`: the first call runs at once, calls inside the window are coalesced into
 * one trailing run at the end of it (so the latest state always goes out).
 */
export class Throttle {
  private last = -Infinity;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private intervalMs: number,
    private fn: () => void,
    private now: () => number = Date.now,
  ) {}

  schedule() {
    if (this.timer) return;
    const wait = this.last + this.intervalMs - this.now();
    if (wait <= 0) return this.run();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run();
    }, wait);
  }

  private run() {
    this.last = this.now();
    this.fn();
  }

  cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** ≤ 4 TV state pushes per second. */
export const PUSH_INTERVAL_MS = 250;
