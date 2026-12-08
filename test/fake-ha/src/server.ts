// Fake Home Assistant websocket API (the subset the Jamfin add-on uses) backed by the Demo Home fixture:
// auth, get_states, subscribe_events (state_changed, jamfin_event, registry events), registries, config/auth/list,
// call_service (with return_response) for the jamfin actions of protocol v1.3 + v1.4 and media_player / select /
// button services.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { buildDemoHome, DEMO_JOIN_URL, DEMO_NIGHT_FILMS, DEMO_PROFILES, emptyMovieNight, makeState, type DemoHome, type DemoHomeOptions, type DemoTv, type HaState } from './fixture.js';

export interface FakeHaOptions extends DemoHomeOptions {
  port?: number;
  host?: string;
  /** Token the client must send in the auth message. */
  token: string;
  /** Item id → title for play_item (default: the id). */
  titleOf?: (itemId: string) => string | undefined;
  /** play_item {trailer: true}: whether the item has a local trailer (default: yes). */
  hasTrailer?: (itemId: string) => boolean;
  /**
   * link_account: overrides what the TV does (returns the result to fire). Default: the `linkResult` hook; on
   * 'approved' the TV authorizes the Quick Connect code as that profile in the fake Jellyfin (`jellyfinUrl`).
   */
  onLinkAccount?: (call: { code: string; profile: string; requester: string }) => Promise<string> | string;
  /** Delay before the link_account result event (default 50 ms): the person on the sofa answering. */
  linkDelayMs?: number;
  /**
   * Test control over HTTP (UI tests run the fake as a separate process): POST /__fake/control with JSON
   * {op: 'patch', entity_id, attributes?, state?} | {op: 'linkResult', result}; GET /__fake/calls = the service
   * calls so far (ServiceCall[]). Off unless set.
   */
  control?: boolean;
}

/** What the simulated TV answers to link_account; 'none' never answers (the add-on's own deadline applies). */
export type LinkResult = 'approved' | 'declined' | 'timeout' | 'busy' | 'rate_limited' | 'error' | 'none';

export interface ServiceCall {
  domain: string;
  service: string;
  service_data: Record<string, unknown>;
  target: Record<string, unknown>;
  return_response: boolean;
}

export interface ServiceError {
  code: string;
  message: string;
  translation_key?: string;
  translation_placeholders?: Record<string, unknown>;
}

export interface FakeHa {
  port: number;
  /** ws://host:port/api/websocket */
  url: string;
  home: DemoHome;
  calls: ServiceCall[];
  /** Websocket command types received (after auth). */
  commands: string[];
  /** Test hook: return an error to make a service call fail (the call is still recorded). */
  failService: ((call: ServiceCall) => ServiceError | string | null) | null;
  /** Test hook: answer a service call only after this many ms (a slow TV power-on / Jamfin launch). */
  serviceDelay: ((call: ServiceCall) => number) | null;
  /** Test hook: make config/auth/list fail (non-admin token). */
  authListFails: boolean;
  /** Test hook: the TV's answer to the next link_account calls (default 'approved'). */
  linkResult: LinkResult;
  /** link_account calls (code, profile, requester) as received. */
  linkRequests: { code: string; profile: string; requester: string }[];
  getState(entityId: string): HaState | undefined;
  setState(entityId: string, state: string, attributes?: Record<string, unknown>): void;
  /** Merge attributes into an entity's state. */
  patchAttributes(entityId: string, attributes: Record<string, unknown>): void;
  fireEvent(eventType: string, data: Record<string, unknown>): void;
  /** Registry changes (fires entity_registry_updated). */
  addEntity(entry: Record<string, unknown>, state?: HaState): void;
  /** Drop every client connection (tests reconnects). */
  dropClients(): void;
  clientCount(): number;
  close(): Promise<void>;
}

interface Client {
  ws: WebSocket;
  authed: boolean;
  /** subscription id → event_type filter (undefined = all) */
  subs: Map<number, string | undefined>;
}

const HA_VERSION = '2026.11.0';

class CallError extends Error {
  constructor(public err: ServiceError) {
    super(err.message);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export async function startFakeHa(opts: FakeHaOptions): Promise<FakeHa> {
  const bindHost = opts.host ?? '127.0.0.1';
  const v14 = opts.v14 ?? true;
  const home = buildDemoHome(opts);
  const states = new Map(home.states.map((s) => [s.entity_id, s]));
  const clients = new Set<Client>();
  const calls: ServiceCall[] = [];
  const commands: string[] = [];
  let ctxCounter = 0;
  const fake = { failService: null, serviceDelay: null, authListFails: false, linkResult: 'approved', linkRequests: [] } as unknown as FakeHa;

  const broadcast = (eventType: string, data: Record<string, unknown>) => {
    const event = { event_type: eventType, data, origin: 'LOCAL', time_fired: new Date().toISOString(), context: { id: `ctx_ev_${++ctxCounter}`, parent_id: null, user_id: null } };
    for (const c of clients) {
      for (const [id, type] of c.subs) if (type === undefined || type === eventType) c.ws.send(JSON.stringify({ id, type: 'event', event }));
    }
  };

  const setState = (entityId: string, state: string, attributes?: Record<string, unknown>) => {
    const old = states.get(entityId) ?? null;
    const now = new Date().toISOString();
    const next = makeState(entityId, state, attributes ?? old?.attributes ?? {});
    next.last_updated = now;
    next.last_changed = old && old.state === state ? old.last_changed : now;
    next.context = { id: `ctx_${++ctxCounter}`, parent_id: null, user_id: null };
    states.set(entityId, next);
    broadcast('state_changed', { entity_id: entityId, old_state: old, new_state: next });
  };
  const patch = (entityId: string, attrs: Record<string, unknown>, state?: string) => {
    const cur = states.get(entityId);
    setState(entityId, state ?? cur?.state ?? 'unknown', { ...(cur?.attributes ?? {}), ...attrs });
  };

  const tvByEntry = (data: Record<string, unknown>): DemoTv => {
    const tv = home.tvs.find((t) => t.configEntryId === data.config_entry_id);
    if (!tv) throw new CallError({ code: 'service_validation_error', message: 'config_entry_id is not a loaded Jamfin entry' });
    return tv;
  };
  const tvByEntity = (target: Record<string, unknown>): DemoTv => {
    const ids = Array.isArray(target.entity_id) ? target.entity_id : [target.entity_id];
    const tv = home.tvs.find((t) => ids.includes(t.mediaPlayer));
    if (!tv) throw new CallError({ code: 'not_found', message: 'entity not found' });
    return tv;
  };
  const extraKeys = (data: Record<string, unknown>, allowed: string[]) => {
    const extra = Object.keys(data).find((k) => !allowed.includes(k));
    if (extra) throw new CallError({ code: 'invalid_format', message: `extra keys not allowed @ data['${extra}']` });
  };
  const ent = (tv: DemoTv, domain: string, key: string) => `${domain}.${tv.slug}_${key}`;
  const nowIso = () => new Date().toISOString();
  /** The media player's position now (extrapolated while playing). */
  const positionNow = (mp: HaState): number => {
    const pos = typeof mp.attributes.media_position === 'number' ? mp.attributes.media_position : 0;
    const at = Date.parse(String(mp.attributes.media_position_updated_at ?? ''));
    return mp.state === 'playing' && Number.isFinite(at) ? pos + Math.max(0, (Date.now() - at) / 1000) : pos;
  };
  /** A Jamfin command error as jamfin-ha raises it (translation key `command_<code>` + placeholders). */
  const jamfinError = (code: string, message: string, placeholders: Record<string, unknown> = {}, validation = false) =>
    new CallError({
      code: validation ? 'service_validation_error' : 'home_assistant_error',
      message,
      translation_key: `command_${code}`,
      translation_placeholders: placeholders,
    });
  const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  /** Protocol 1.4 attributes live on the media player and the profile sensor. */
  const setProfileAttrs = (tv: DemoTv, attrs: Record<string, unknown>) => {
    patch(tv.mediaPlayer, attrs);
    patch(ent(tv, 'sensor', 'profile'), attrs);
  };
  /** Chapter n: select + sensor + position. */
  const goToChapter = (tv: DemoTv, n: number) => {
    const sel = states.get(ent(tv, 'select', 'chapter'));
    const chapters = (sel?.attributes.chapters ?? []) as { start: number; name: string }[];
    const c = chapters[n];
    if (!sel || !c) return;
    setState(sel.entity_id, c.name, sel.attributes);
    patch(ent(tv, 'sensor', 'chapter'), { index: n, start: c.start }, c.name);
    patch(tv.mediaPlayer, { media_position: c.start, media_position_updated_at: nowIso() });
  };
  const chapterAt = (tv: DemoTv, position: number): number => {
    const sel = states.get(ent(tv, 'select', 'chapter'));
    const chapters = (sel?.attributes.chapters ?? []) as { start: number }[];
    let n = -1;
    chapters.forEach((c, i) => {
      if (c.start <= position) n = i;
    });
    return n;
  };
  const demoFilm = (id: string) => ({ id, title: opts.titleOf?.(id) ?? id, year: 2020 });

  /** The TV's side of link_account: on approval Jamfin authorizes the Quick Connect code as the chosen profile. */
  const simulateTv = async (tv: DemoTv, req: { code: string; profile: string }, answer: LinkResult): Promise<string> => {
    if (answer !== 'approved') return answer;
    // The TV only knows the profiles it lists.
    const known = states.get(tv.mediaPlayer)?.attributes.profiles;
    if (!Array.isArray(known) || !known.some((p) => (p as { id?: unknown }).id === req.profile)) return 'error';
    if (!opts.jellyfinUrl) return 'approved';
    const url = `${opts.jellyfinUrl}/__fake/quickconnect/authorize?code=${encodeURIComponent(req.code)}&userId=${encodeURIComponent(req.profile)}`;
    const res = await fetch(url, { method: 'POST' }).catch(() => null);
    return res?.ok && (await res.json()) === true ? 'approved' : 'error';
  };

  const handleService = async (call: ServiceCall): Promise<unknown> => {
    const { domain, service, service_data: data, target } = call;
    if (domain === 'jamfin') {
      const tv = tvByEntry(data);
      const mp = states.get(tv.mediaPlayer)!;
      switch (service) {
        case 'play_item': {
          extraKeys(data, ['config_entry_id', 'jellyfin_item_id', 'start_position', 'from_start', ...(v14 ? ['profile', 'force', 'trailer'] : [])]);
          const item = String(data.jellyfin_item_id ?? '');
          if (!item) throw new CallError({ code: 'invalid_format', message: "required key not provided @ data['jellyfin_item_id']" });
          const active = mp.attributes.active_profile as { id: string | null; name: string } | null | undefined;
          const profile = typeof data.profile === 'string' ? data.profile : undefined;
          const busy = ['playing', 'paused', 'buffering'].includes(mp.state);
          if (v14 && profile && active && active.id !== profile && busy && data.force !== true) {
            const priv = mp.attributes.private === true;
            const pos = Math.floor(positionNow(mp));
            throw jamfinError('busy_other_profile', `${active.name} is watching on the TV`, {
              name: tv.name,
              command: 'play_item',
              code: 'busy_other_profile',
              profile_name: active.name,
              title: priv ? null : (mp.attributes.media_title ?? null),
              position_s: pos,
              position: clock(pos),
            });
          }
          const title = opts.titleOf?.(item) ?? item;
          const trailer = data.trailer === true;
          if (trailer && opts.hasTrailer && !opts.hasTrailer(item)) {
            throw jamfinError('no_trailer', `That item has no local trailer on ${tv.name}.`, { name: tv.name, command: 'play_item', code: 'no_trailer' });
          }
          const resume = data.from_start === true ? 0 : typeof data.start_position === 'number' ? data.start_position : 1200;
          const next: Record<string, unknown> = {
            media_title: trailer ? `${title} (trailer)` : title,
            media_content_id: item,
            kind: trailer ? 'trailer' : 'film',
            media_position: trailer ? 0 : resume,
            media_position_updated_at: nowIso(),
            media_duration: trailer ? 120 : 6000,
            private: false,
          };
          patch(tv.mediaPlayer, next, 'playing');
          patch(ent(tv, 'sensor', 'playback'), { app_state: 'foreground', title: next.media_title, kind: next.kind }, 'playing');
          if (v14 && profile) setProfileAttrs(tv, { active_profile: { id: profile, name: DEMO_PROFILES.find((p) => p.id === profile)?.name ?? 'Someone' } });
          return null;
        }
        case 'seek': {
          const position = Number(data.position ?? 0);
          patch(tv.mediaPlayer, { media_position: position, media_position_updated_at: nowIso() });
          const n = chapterAt(tv, position);
          const sel = states.get(ent(tv, 'select', 'chapter'));
          if (n >= 0 && sel) {
            const name = (sel.attributes.options as string[])[n]!;
            setState(sel.entity_id, name, sel.attributes);
            patch(ent(tv, 'sensor', 'chapter'), { index: n }, name);
          }
          return null;
        }
        case 'browse':
          return { items: [], path: data.path ?? null };
        case 'start_movie_night': {
          extraKeys(data, ['config_entry_id', 'theme', 'picks_per_player', 'max_rating', 'max_minutes', 'unwatched_only', ...(v14 ? ['profile', 'force'] : [])]);
          const host = (typeof data.profile === 'string' && DEMO_PROFILES.find((p) => p.id === data.profile)?.name) || 'Host';
          const picks = Number(data.picks_per_player ?? 2);
          setState(ent(tv, 'sensor', 'movie_night'), 'lobby', {
            ...emptyMovieNight(),
            theme: data.theme ?? null,
            picks_per_player: picks,
            auto_advance: true,
            host,
            players: [{ name: host, emoji: null, colour: '#e4572e', picked: 0, of: picks, away: false, host: true }],
            join_url: DEMO_JOIN_URL,
          });
          return null;
        }
        case 'movienight_control': {
          // The game, simplified: lobby → reveal → match (vote countdown) → champion; revote = the match again.
          const night = ent(tv, 'sensor', 'movie_night');
          const cur = states.get(night)!;
          const cmd = String(data.command ?? '');
          const phase = cur.state;
          const notNow = () => jamfinError('not_now', `${cmd} isn't possible during ${phase}`, { name: tv.name, command: 'movienight_control', code: 'not_now' }, true);
          if (!['reveal', 'show_now', 'flip_now', 'revote', 'pause', 'resume', 'end'].includes(cmd)) {
            throw new CallError({ code: 'invalid_format', message: "value must be one of reveal, show_now, flip_now, revote, pause, resume, end @ data['command']" });
          }
          if (phase === 'idle') throw notNow();
          const [a, b] = DEMO_NIGHT_FILMS.map(demoFilm);
          const match = { a, b, voted: [], winner: null, votes_a: null, votes_b: null, coin_flip: null };
          if (cmd === 'end') setState(night, 'idle', emptyMovieNight());
          else if (cmd === 'pause' || cmd === 'resume') patch(night, { auto_advance: cmd === 'resume' });
          else if (cmd === 'reveal') {
            if (phase !== 'lobby') throw notNow();
            setState(night, 'reveal', { ...cur.attributes, round: 1, round_name: 'Final', match: 1, matches_in_round: 1, matchup: match });
          } else if (cmd === 'show_now' || cmd === 'revote') {
            if (phase === 'lobby' || phase === 'champion') throw notNow();
            setState(night, 'match', { ...cur.attributes, matchup: match, countdown_kind: 'vote', countdown_ends_at: new Date(Date.now() + 30_000).toISOString() });
          } else if (cmd === 'flip_now') {
            if (phase !== 'match' && phase !== 'tie') throw notNow();
            setState(night, 'champion', {
              ...cur.attributes,
              countdown_kind: null,
              countdown_ends_at: null,
              matchup: { ...match, winner: 'a', votes_a: 1, votes_b: 0, coin_flip: true },
              champion: a,
            });
          }
          return null;
        }
        case 'movienight_trailer': {
          const night = states.get(ent(tv, 'sensor', 'movie_night'))!;
          if (data.side !== 'a' && data.side !== 'b') throw new CallError({ code: 'invalid_format', message: "value must be one of a, b @ data['side']" });
          if (!night.attributes.matchup) throw jamfinError('not_now', 'No matchup on the TV', { name: tv.name, command: 'movienight_trailer', code: 'not_now' }, true);
          return null;
        }
        case 'link_account': {
          if (!v14) throw new CallError({ code: 'not_found', message: 'Service jamfin.link_account not found.' });
          extraKeys(data, ['config_entry_id', 'code', 'profile', 'requester']);
          const req = { code: String(data.code ?? ''), profile: String(data.profile ?? ''), requester: String(data.requester ?? '') };
          if (!req.code || !req.profile) throw new CallError({ code: 'invalid_format', message: "required key not provided @ data['code']" });
          fake.linkRequests.push(req);
          const answer = fake.linkResult;
          // Like Jamfin: the action returns at once ({status: prompted, timeout_s}); the person's answer comes later
          // as jamfin_event {device_id, jamfin_id, event: link_account, data: {result, profile (undashed, as Jamfin may echo it), requester}}, like jamfin-ha.
          setTimeout(() => {
            void Promise.resolve(opts.onLinkAccount ? opts.onLinkAccount(req) : simulateTv(tv, req, answer)).then((result) => {
              if (result === 'none') return;
              broadcast('jamfin_event', { device_id: tv.deviceId, jamfin_id: tv.deviceId, event: 'link_account', data: { result, profile: String(req.profile).replace(/-/g, ''), requester: req.requester } });
            });
          }, opts.linkDelayMs ?? 50);
          return { status: 'prompted', timeout_s: 60 };
        }
        case 'set_bias': {
          if (!opts.bias) throw new CallError({ code: 'not_found', message: 'Service jamfin.set_bias not found.' });
          extraKeys(data, ['config_entry_id', 'on', 'mode', 'brightness']);
          const cur = (mp.attributes.bias ?? {}) as Record<string, unknown>;
          if ('mode' in data && !((cur.modes ?? []) as unknown[]).includes(data.mode)) throw new CallError({ code: 'invalid_format', message: "unknown bias mode @ data['mode']" });
          const nb = { ...cur };
          for (const k of ['on', 'mode', 'brightness']) if (k in data) nb[k] = data[k];
          setProfileAttrs(tv, { bias: nb });
          return null;
        }
        default:
          throw new CallError({ code: 'not_found', message: `Service jamfin.${service} not found.` });
      }
    }
    if (domain === 'media_player') {
      const tv = tvByEntity(target);
      const mp = states.get(tv.mediaPlayer)!;
      // Transport keeps the position honest: it moves while playing and freezes where it was on pause.
      const at = { media_position: Math.floor(positionNow(mp)), media_position_updated_at: nowIso() };
      const idle = !['playing', 'paused', 'buffering'].includes(mp.state);
      const notPlaying = () => jamfinError('not_playing', 'Nothing is playing', { name: tv.name, code: 'not_playing' });
      switch (service) {
        case 'media_play':
          if (idle) throw notPlaying();
          return void patch(tv.mediaPlayer, at, 'playing');
        case 'media_pause':
          if (idle) throw notPlaying();
          return void patch(tv.mediaPlayer, at, 'paused');
        case 'media_play_pause':
          if (idle) throw notPlaying();
          return void patch(tv.mediaPlayer, at, mp.state === 'playing' ? 'paused' : 'playing');
        case 'media_stop':
          patch(ent(tv, 'sensor', 'playback'), { title: null, kind: null }, 'idle');
          return void patch(tv.mediaPlayer, { media_title: null, media_content_id: null, media_position: null, media_duration: null, kind: null }, 'idle');
        case 'media_seek':
          return void patch(tv.mediaPlayer, { media_position: Number(data.seek_position ?? 0), media_position_updated_at: nowIso() });
        case 'turn_off':
          return void setState(tv.mediaPlayer, 'off', { friendly_name: tv.name });
        default:
          throw new CallError({ code: 'not_found', message: `Service media_player.${service} not found.` });
      }
    }
    if (domain === 'select' && service === 'select_option') {
      const id = String(Array.isArray(target.entity_id) ? target.entity_id[0] : target.entity_id);
      const cur = states.get(id);
      const options = (cur?.attributes.options ?? []) as string[];
      if (!cur || !options.includes(String(data.option))) throw new CallError({ code: 'service_validation_error', message: 'unknown option' });
      const tv = home.tvs.find((t) => id === ent(t, 'select', 'chapter'));
      if (tv) goToChapter(tv, options.indexOf(String(data.option)));
      else setState(id, String(data.option), cur.attributes);
      return null;
    }
    if (domain === 'button' && service === 'press') {
      const id = String(Array.isArray(target.entity_id) ? target.entity_id[0] : target.entity_id);
      const tv = home.tvs.find((t) => id.startsWith(`button.${t.slug}_`));
      if (!tv || !states.has(id)) throw new CallError({ code: 'not_found', message: 'entity not found' });
      const key = id.slice(`button.${tv.slug}_`.length);
      const index = Number(states.get(ent(tv, 'sensor', 'chapter'))?.attributes.index ?? -1);
      if (key === 'next_chapter') goToChapter(tv, index + 1);
      else if (key === 'previous_chapter') goToChapter(tv, Math.max(0, index - 1));
      else if (key === 'skip_segment') {
        const seg = states.get(ent(tv, 'sensor', 'segment'))!;
        if (seg.state === 'none') throw jamfinError('not_now', 'No segment to skip', { name: tv.name, code: 'not_now' });
        patch(tv.mediaPlayer, { media_position: Number(seg.attributes.end ?? 0), media_position_updated_at: nowIso() });
        setState(seg.entity_id, 'none', { start: null, end: null, action: null });
      } else if (key === 'go_home') {
        patch(ent(tv, 'sensor', 'playback'), { title: null, kind: null, app_state: 'foreground' }, 'idle');
        patch(tv.mediaPlayer, { media_title: null, media_content_id: null, media_position: null, media_duration: null, kind: null }, 'idle');
      }
      return null;
    }
    throw new CallError({ code: 'not_found', message: `Service ${domain}.${service} not found.` });
  };

  const handleMessage = async (c: Client, msg: Record<string, unknown>) => {
    const send = (obj: unknown) => c.ws.send(JSON.stringify(obj));
    if (!c.authed) {
      if (msg.type === 'auth' && msg.access_token === opts.token) {
        c.authed = true;
        send({ type: 'auth_ok', ha_version: HA_VERSION });
      } else {
        send({ type: 'auth_invalid', message: 'Invalid access token or password' });
        c.ws.close();
      }
      return;
    }
    const id = msg.id as number;
    commands.push(String(msg.type));
    const ok = (result: unknown) => send({ id, type: 'result', success: true, result });
    const fail = (error: ServiceError) => send({ id, type: 'result', success: false, error });
    switch (msg.type) {
      case 'ping':
        return send({ id, type: 'pong' });
      case 'get_states':
        return ok([...states.values()]);
      case 'subscribe_events':
        c.subs.set(id, typeof msg.event_type === 'string' ? msg.event_type : undefined);
        return ok(null);
      case 'unsubscribe_events':
        c.subs.delete(msg.subscription as number);
        return ok(null);
      case 'fire_event':
        broadcast(String(msg.event_type), isObj(msg.event_data) ? msg.event_data : {});
        return ok({ context: { id: `ctx_fire_${++ctxCounter}`, parent_id: null, user_id: null } });
      case 'config/device_registry/list':
        return ok(home.devices);
      case 'config/entity_registry/list':
        return ok(home.entities);
      case 'config/auth/list':
        if (fake.authListFails) return fail({ code: 'unauthorized', message: 'Unauthorized' });
        return ok(home.users);
      case 'config_entries/get': {
        const domain = typeof msg.domain === 'string' ? msg.domain : undefined;
        return ok(home.configEntries.filter((e) => !domain || e.domain === domain));
      }
      case 'call_service': {
        const call: ServiceCall = {
          domain: String(msg.domain),
          service: String(msg.service),
          service_data: isObj(msg.service_data) ? msg.service_data : {},
          target: isObj(msg.target) ? msg.target : {},
          return_response: msg.return_response === true,
        };
        calls.push(call);
        const delay = fake.serviceDelay?.(call) ?? 0;
        if (delay > 0) await new Promise((r) => setTimeout(r, delay));
        const hooked = fake.failService?.(call);
        if (hooked) return fail(typeof hooked === 'string' ? { code: 'home_assistant_error', message: hooked } : hooked);
        try {
          const response = await handleService(call);
          return ok({ context: { id: `ctx_call_${calls.length}`, parent_id: null, user_id: null }, ...(call.return_response ? { response } : {}) });
        } catch (err) {
          if (err instanceof CallError) return fail(err.err);
          return fail({ code: 'unknown_error', message: (err as Error).message });
        }
      }
      default:
        return fail({ code: 'unknown_command', message: `Unknown command: ${String(msg.type)}` });
    }
  };

  const control = (body: Record<string, unknown>): boolean => {
    if (body.op === 'patch' && typeof body.entity_id === 'string' && states.has(body.entity_id)) {
      const attrs = typeof body.attributes === 'object' && body.attributes !== null ? (body.attributes as Record<string, unknown>) : {};
      patch(body.entity_id, attrs, typeof body.state === 'string' ? body.state : undefined);
      return true;
    }
    if (body.op === 'delay' && typeof body.service === 'string' && typeof body.ms === 'number') {
      const { service, ms } = body;
      fake.serviceDelay = ms > 0 ? (call) => (call.service === service ? ms : 0) : null;
      return true;
    }
    if (body.op === 'fail') {
      const { service, translation_key: key } = body;
      fake.failService =
        typeof service === 'string' && typeof key === 'string'
          ? (call) => (call.service === service ? { code: 'home_assistant_error', message: key, translation_key: key, translation_placeholders: { name: 'Demo TV' } } : null)
          : null;
      return true;
    }
    if (body.op === 'linkResult' && typeof body.result === 'string') {
      fake.linkResult = body.result as LinkResult;
      return true;
    }
    return false;
  };
  const server = http.createServer((req, res) => {
    if (opts.control && req.method === 'GET' && req.url === '/__fake/calls') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(calls));
      return;
    }
    if (opts.control && req.method === 'POST' && req.url === '/__fake/control') {
      let raw = '';
      req.setEncoding('utf8');
      req.on('data', (d: string) => (raw += d));
      req.on('end', () => {
        let ok = false;
        try {
          ok = control(JSON.parse(raw) as Record<string, unknown>);
        } catch {
          ok = false;
        }
        res.writeHead(ok ? 200 : 400, { 'content-type': 'application/json' }).end(JSON.stringify(ok));
      });
      return;
    }
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/api/websocket')) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const c: Client = { ws, authed: false, subs: new Map() };
      clients.add(c);
      ws.on('close', () => clients.delete(c));
      ws.on('message', (raw) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(raw));
        } catch {
          return;
        }
        // HA accepts batched messages as a JSON array.
        for (const m of Array.isArray(parsed) ? parsed : [parsed]) void handleMessage(c, m as Record<string, unknown>);
      });
      ws.send(JSON.stringify({ type: 'auth_required', ha_version: HA_VERSION }));
    });
  });

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, bindHost, resolve));
  const port = (server.address() as AddressInfo).port;

  Object.assign(fake, {
    port,
    url: `ws://${bindHost}:${port}/api/websocket`,
    home,
    calls,
    commands,
    getState: (id: string) => states.get(id),
    setState,
    patchAttributes: (id: string, attrs: Record<string, unknown>) => patch(id, attrs),
    fireEvent: broadcast,
    addEntity: (entry: Record<string, unknown>, state?: HaState) => {
      home.entities.push(entry);
      if (state) states.set(state.entity_id, state);
      broadcast('entity_registry_updated', { action: 'create', entity_id: entry.entity_id });
    },
    dropClients: () => {
      for (const c of clients) c.ws.terminate();
    },
    clientCount: () => clients.size,
    close: async () => {
      for (const c of clients) c.ws.terminate();
      wss.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  });
  return fake;
}
