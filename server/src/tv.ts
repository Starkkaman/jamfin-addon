// TV control through the Jamfin integration's Home Assistant services: play (as the requester's Jellyfin profile,
// protocol 1.4, with force / trailer; plain play on 1.3), transport (media_player), seek (jamfin.seek), chapter
// steps and skip (buttons), audio / subtitle / chapter (select.select_option), stop, bias (1.5). Integration errors
// are mapped to replies the UI can act on (busy → the top alert; not_in_foreground / offline / no_trailer → text).
import { HaError, type HaState } from './ha.js';
import { featuresOf, num, str, v14Attr, type JamfinTv } from './jamfin.js';
import { GUEST_KEY, type Store } from './store.js';
import type { PlayResult } from './tv-protocol.js';
import type { HaUser } from './user.js';

export type CallService = (domain: string, service: string, data?: Record<string, unknown>, target?: Record<string, unknown>) => Promise<unknown>;

/** A command refused with a code the UI understands; `details` are merged into the result message. */
export class TvCommandError extends Error {
  constructor(
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface CommandContext {
  tv: JamfinTv;
  states: Map<string, HaState>;
  user: HaUser;
}

type Msg = Record<string, unknown>;

const bad = (message: string) => new TvCommandError('bad_request', message);

/** "1:02:03" / "4:05" → seconds. */
function clockSeconds(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d+(:\d{1,2}){1,2}$/.test(v)) return null;
  return v.split(':').reduce((acc, p) => acc * 60 + Number(p), 0);
}

/** The integration's error key: `command_busy_other_profile` and `busy_other_profile` alike. */
export function jamfinErrorKey(err: HaError): string | null {
  const key = err.translationKey;
  if (!key) return null;
  const k = key.startsWith('command_') ? key.slice('command_'.length) : key;
  if (k === 'not_foreground') return 'not_in_foreground';
  if (k === 'not_connected') return 'offline';
  return k;
}

const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

/** Map an integration error to a reply; anything else is rethrown as is. */
export function mapJamfinError(err: unknown, tv: JamfinTv): never {
  if (!(err instanceof HaError)) throw err;
  const key = jamfinErrorKey(err);
  const p = err.placeholders ?? {};
  switch (key) {
    case 'busy_other_profile': {
      const profileName = str(p.profile_name) ?? 'Someone';
      const t = str(p.title);
      const title = t && t !== 'something' ? t : null;
      const positionS = num(p.position_s) ?? clockSeconds(p.position_s) ?? clockSeconds(p.position);
      const pos = positionS !== null ? ` (${clock(positionS)} in)` : '';
      throw new TvCommandError('busy', `${profileName} is watching ${title ?? 'something'} on the TV${pos}`, { profileName, title, positionS });
    }
    case 'not_in_foreground':
      throw new TvCommandError('not_in_foreground', `Jamfin isn't open on ${tv.name}. Open Jamfin on the TV and try again.`);
    case 'offline':
      throw new TvCommandError('offline', `${tv.name} is off or Jamfin isn't running.`);
    case 'no_trailer':
      throw new TvCommandError('no_trailer', 'There is no trailer for this on the server.');
    default:
      throw err;
  }
}

/** The Jellyfin user id to play as: the requester's linked account, else the guest account, else none. */
export function profileFor(store: Store, haUserId: string): string | null {
  return store.account(haUserId)?.jellyfinUserId ?? store.account(GUEST_KEY)?.jellyfinUserId ?? null;
}

/** Poster through the add-on's artwork proxy, relative to the panel (works under the ingress prefix). */
export function posterUrl(itemId: string | null, width = 400): string | null {
  return itemId && /^[A-Za-z0-9-]{1,64}$/.test(itemId) ? `art/${itemId}/Primary?w=${width}` : null;
}

const SELECTS: Record<string, string> = { 'tv.audio': 'select.audio_track', 'tv.subtitles': 'select.subtitle_track' };

export class TvControl {
  constructor(
    private deps: {
      store: Store;
      callService: CallService;
    },
  ) {}

  /** Handles a `tv.*` message (except tv.select); resolves with the result data. */
  async handle(type: string, msg: Msg, ctx: CommandContext): Promise<unknown> {
    const { tv } = ctx;
    const call = (domain: string, service: string, data: Record<string, unknown> = {}, target?: Record<string, unknown>) =>
      this.deps.callService(domain, service, data, target).catch((err: unknown) => mapJamfinError(err, tv));
    const mp = { entity_id: tv.mediaPlayer };
    const entity = (key: string) => {
      const id = tv.entities[key];
      if (!id) throw new TvCommandError('unavailable', `${tv.name} has no ${key}`);
      return { entity_id: id };
    };
    switch (type) {
      case 'tv.play':
        return this.play(msg, ctx, call);
      case 'tv.pause':
        return void (await call('media_player', 'media_pause', {}, mp));
      case 'tv.resume':
        return void (await call('media_player', 'media_play', {}, mp));
      case 'tv.toggle':
        return void (await call('media_player', 'media_play_pause', {}, mp));
      case 'tv.stop':
        return void (await call('media_player', 'media_stop', {}, mp));
      case 'tv.seek': {
        const s = msg.seconds;
        if (typeof s !== 'number' || !Number.isFinite(s) || s < 0) throw bad('seconds must be a number ≥ 0');
        return void (await call('jamfin', 'seek', { config_entry_id: tv.configEntryId, position: Math.round(s * 10) / 10 }));
      }
      case 'tv.stepChapter': {
        if (msg.delta !== 1 && msg.delta !== -1) throw bad('delta must be 1 or -1');
        return void (await call('button', 'press', {}, entity(msg.delta === 1 ? 'button.next_chapter' : 'button.previous_chapter')));
      }
      case 'tv.skipSegment':
        return void (await call('button', 'press', {}, entity('button.skip_segment')));
      case 'tv.audio':
      case 'tv.subtitles': {
        const target = entity(SELECTS[type]!);
        const option = msg.option;
        const s = ctx.states.get(target.entity_id);
        const options = Array.isArray(s?.attributes.options) ? (s.attributes.options as unknown[]) : [];
        if (typeof option !== 'string' || !options.includes(option)) throw bad('option must be one of the TV\'s options');
        return void (await call('select', 'select_option', { option }, target));
      }
      case 'tv.chapter': {
        const target = entity('select.chapter');
        const s = ctx.states.get(target.entity_id);
        const options = Array.isArray(s?.attributes.options) ? (s.attributes.options as unknown[]) : [];
        const i = msg.index;
        if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= options.length || typeof options[i] !== 'string') throw bad('index must be a chapter index');
        return void (await call('select', 'select_option', { option: options[i] }, target));
      }
      case 'tv.bias':
        return this.bias(msg, ctx, call);
      default:
        throw new TvCommandError('bad_request', `unknown command ${type}`);
    }
  }

  private async play(msg: Msg, ctx: CommandContext, call: (d: string, s: string, data?: Record<string, unknown>) => Promise<unknown>): Promise<PlayResult> {
    const { tv, states, user } = ctx;
    const itemId = msg.itemId;
    if (typeof itemId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(itemId)) throw bad('itemId must be a Jellyfin item id');
    for (const k of ['fromStart', 'trailer', 'force'] as const) if (msg[k] !== undefined && typeof msg[k] !== 'boolean') throw bad(`${k} must be a boolean`);
    const v14 = featuresOf(tv, states).v14;
    const trailer = msg.trailer === true;
    if (trailer && !v14) throw new TvCommandError('unavailable', `${tv.name} can't play trailers yet (needs a newer Jamfin).`);
    const base: Record<string, unknown> = { config_entry_id: tv.configEntryId, jellyfin_item_id: itemId };
    if (trailer) base.trailer = true;
    else if (msg.fromStart !== undefined) base.from_start = msg.fromStart;
    const profile = v14 ? profileFor(this.deps.store, user.id) : null;
    if (!profile) {
      await call('jamfin', 'play_item', base);
      return v14 ? { profile: false, note: 'Not linked to a Jellyfin account: played as the TV\'s current profile.' } : { profile: false, note: 'This TV\'s Jamfin has no profile support: played as its current profile.' };
    }
    try {
      await call('jamfin', 'play_item', { ...base, profile, ...(msg.force === true ? { force: true } : {}) });
      return { profile: true };
    } catch (err) {
      // An integration that knows profiles but a TV that doesn't (older Jamfin): play without.
      if (err instanceof HaError && jamfinErrorKey(err) === 'needs_profiles') {
        await call('jamfin', 'play_item', base);
        return { profile: false, note: 'This TV\'s Jamfin has no profile support: played as its current profile.' };
      }
      throw err;
    }
  }

  private async bias(msg: Msg, ctx: CommandContext, call: (d: string, s: string, data?: Record<string, unknown>) => Promise<unknown>) {
    const { tv, states } = ctx;
    if (!featuresOf(tv, states).bias) throw new TvCommandError('unavailable', `${tv.name} has no bias light.`);
    const cur = v14Attr(tv, states, 'bias');
    const modes = Array.isArray((cur as { modes?: unknown })?.modes) ? ((cur as { modes: unknown[] }).modes) : [];
    const data: Record<string, unknown> = { config_entry_id: tv.configEntryId };
    if (msg.on !== undefined) {
      if (typeof msg.on !== 'boolean') throw bad('on must be a boolean');
      data.on = msg.on;
    }
    if (msg.mode !== undefined) {
      if (typeof msg.mode !== 'string' || !modes.includes(msg.mode)) throw bad('mode must be one of the bias modes');
      data.mode = msg.mode;
    }
    if (msg.brightness !== undefined) {
      const b = msg.brightness;
      if (typeof b !== 'number' || !Number.isFinite(b) || b < 0 || b > 100) throw bad('brightness must be 0–100');
      data.brightness = Math.round(b);
    }
    if (Object.keys(data).length === 1) throw bad('nothing to change (on, mode or brightness)');
    await call('jamfin', 'set_bias', data);
  }
}
