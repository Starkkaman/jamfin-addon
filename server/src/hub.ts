// Browser websocket hub (/api/ws). One connection per browser, each tied to the HA user of its upgrade request.
// On connect: hello (version, user, TVs, features) and the chosen TV's state; afterwards TV state is pushed when
// its HA entities change (throttled to ≤ 4/s, deduplicated per browser). Commands: tv.select; tv.* (TvControl,
// tv.ts) and night.* (MovieNight, movienight.ts; night.join's URL only to the asking browser); account.* (accounts.ts);
// night2.* (the add-on's own movie night, night/room.ts: each browser gets its own view, pushed on every change).
// The rest are stubs.
import type { WebSocket } from 'ws';
import { HaError, type HaState } from './ha.js';
import { featuresOf, tvSummary, type JamfinTv } from './jamfin.js';
import { log } from './log.js';
import { MovieNight } from './movienight.js';
import { NightRoom, type NightAccess, type NightReply } from './night/room.js';
import type { HelloUser, ServerMessage } from './protocol.js';
import type { AccountContext, AccountReply } from './accounts.js';
import type { Store } from './store.js';
import { displayNameOf, type HaUser, type HaUsers } from './user.js';
import { VERSION } from './version.js';
import { TvCommandError, TvControl } from './tv.js';
import { PUSH_INTERVAL_MS, Throttle, tvState } from './tv-state.js';

export interface HubDeps {
  tvs(): JamfinTv[];
  states(): Map<string, HaState>;
  store: Store;
  users: HaUsers;
  callService(domain: string, service: string, data?: Record<string, unknown>, target?: Record<string, unknown>): Promise<unknown>;
  /** account.* commands (accounts.ts). */
  accounts?: { command(ctx: AccountContext, msg: Record<string, unknown>): Promise<AccountReply> };
  /** night2.*: a HA user's Jellyfin access (Library.context; throws not_linked). Without it night2 films fail. */
  nightAccess?(haUserId: string, deviceName: string): NightAccess;
  /** Fires an HA event (movie night phases). */
  fireEvent?(eventType: string, data: Record<string, unknown>): Promise<unknown>;
  /** The Jellyfin server's base URL (the TV's reported server, else the jellyfin_url option): Open in Jellyfin. */
  jellyfinUrl?(): string | null;
  /** Engine clock/timers/RNG (tests). */
  nightEngine?: ConstructorParameters<typeof NightRoom>[0]['engine'];
}

interface Browser {
  ws: WebSocket;
  user: HaUser;
  ready: boolean;
  queue: unknown[];
  /** Last `tv` message sent (JSON), to skip duplicates. */
  lastTv: string;
  /** Last TV list sent (JSON): the picker shows each TV's off / on / playing, so state changes resend it. */
  lastTvs: string;
  /** Last night2 view sent (JSON). */
  lastNight: string;
  /** HA display name (night2 default player name). */
  name: string;
}

type Msg = Record<string, unknown>;
type Id = number | string | undefined;

class BadRequest extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const isObj = (v: unknown): v is Msg => typeof v === 'object' && v !== null && !Array.isArray(v);

export class Hub {
  private browsers = new Set<Browser>();
  // Task 3: TV remote + movie night.
  private tvControl: TvControl;
  private night: MovieNight;
  private pushThrottle: Throttle;
  /** night2: the add-on's own movie night. */
  readonly nightRoom: NightRoom;

  constructor(private deps: HubDeps) {
    this.nightRoom = new NightRoom({
      access: (id, name) => {
        if (!deps.nightAccess) throw Object.assign(new Error('not linked'), { code: 'not_linked' });
        return deps.nightAccess(id, name);
      },
      ...(deps.fireEvent ? { fireEvent: deps.fireEvent } : {}),
      ...(deps.nightEngine ? { engine: deps.nightEngine } : {}),
      push: () => this.pushNightAll(),
    });
    this.tvControl = new TvControl({ store: deps.store, callService: deps.callService });
    this.night = new MovieNight({
      store: deps.store,
      callService: deps.callService,
      isAdmin: (id) => deps.users.isAdmin(id),
      displayName: async (id) => {
        const b = [...this.browsers].find((x) => x.user.id === id);
        const entry = await deps.users.lookup(id).catch(() => undefined);
        return displayNameOf(b?.user ?? { id, name: '', displayName: '' }, entry);
      },
    });
    this.pushThrottle = new Throttle(PUSH_INTERVAL_MS, () => {
      for (const b of this.browsers) {
        if (!b.ready) continue;
        this.pushTvs(b);
        this.pushTv(b);
      }
    });
  }

  get size() {
    return this.browsers.size;
  }

  /** The TV a user looks at: their stored choice if it still exists, else the first TV. */
  tvFor(userId: string): JamfinTv | undefined {
    const tvs = this.deps.tvs();
    const want = this.deps.store.settings.tvChoice[userId];
    return tvs.find((t) => t.id === want) ?? tvs[0];
  }

  attach(ws: WebSocket, user: HaUser) {
    const b: Browser = { ws, user, ready: false, queue: [], lastTv: '', lastTvs: '', lastNight: '', name: user.displayName || user.name || '' };
    this.browsers.add(b);
    // Listen at once: messages that arrive before the hello is out are queued, not lost.
    ws.on('message', (raw) => {
      let msg: unknown;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (b.ready) void this.handle(b, msg);
      else b.queue.push(msg);
    });
    ws.on('close', () => this.browsers.delete(b));
    ws.on('error', () => this.browsers.delete(b));
    void this.helloUser(user)
      .then((u) => {
        const list = this.tvList(user.id);
        b.lastTvs = JSON.stringify(list);
        b.name = u.name;
        this.send(b, { type: 'hello', version: VERSION, user: u, ...list, features: this.features(user.id) });
        this.pushTv(b, true);
        this.pushNight(b, true);
        b.ready = true;
        for (const m of b.queue.splice(0)) void this.handle(b, m);
      })
      .catch((err: Error) => {
        log.error(`hello failed: ${err.message}`);
        ws.close(1011, 'hello failed');
      });
  }

  private async helloUser(user: HaUser): Promise<HelloUser> {
    const entry = await this.deps.users.lookup(user.id).catch(() => undefined);
    const isAdmin = await this.deps.users.isAdmin(user.id).catch(() => false);
    const acc = this.deps.store.publicAccount(user.id);
    return { id: user.id, name: displayNameOf(user, entry), isAdmin, linked: acc.linked, jellyfinName: acc.jellyfinName };
  }

  private tvList(userId: string) {
    const states = this.deps.states();
    return { tvs: this.deps.tvs().map((t) => tvSummary(t, states)), tvId: this.tvFor(userId)?.id ?? null };
  }

  /** Send the TV list when it differs from the last one this browser got (`force`: always). */
  private pushTvs(b: Browser, force = false) {
    const list = this.tvList(b.user.id);
    const raw = JSON.stringify(list);
    if (!force && raw === b.lastTvs) return;
    b.lastTvs = raw;
    this.send(b, { type: 'tvs', ...list });
  }

  private features(userId: string) {
    return featuresOf(this.tvFor(userId), this.deps.states());
  }

  private send(b: Browser, msg: ServerMessage) {
    if (b.ws.readyState === b.ws.OPEN) b.ws.send(JSON.stringify(msg));
  }

  private pushTv(b: Browser, force = false) {
    const tv = this.tvFor(b.user.id);
    if (!tv) {
      if (force || b.lastTv !== 'none') this.send(b, { type: 'tv', tvId: '', state: null });
      b.lastTv = 'none';
      return;
    }
    const msg: ServerMessage = { type: 'tv', tvId: tv.id, state: tvState(tv, this.deps.states()) };
    const raw = JSON.stringify(msg);
    if (!force && raw === b.lastTv) return;
    b.lastTv = raw;
    if (b.ws.readyState === b.ws.OPEN) b.ws.send(raw);
  }

  /** Each browser's own night2 view, when it differs from the last one it got. */
  private pushNight(b: Browser, force = false) {
    const raw = JSON.stringify({ type: 'night2', view: this.nightRoom.view(b.user.id) } satisfies ServerMessage);
    if (!force && raw === b.lastNight) return;
    b.lastNight = raw;
    if (b.ws.readyState === b.ws.OPEN) b.ws.send(raw);
  }

  /** Called after every night2 change (the guest links: guest/night-bridge.ts). */
  onNightChange: (() => void) | null = null;
  /** Extra night2.* commands tried before the room (guest links); null = not handled. */
  nightCommand: ((viewer: { id: string; name: string }, msg: Record<string, unknown>) => Promise<NightReply | null>) | null = null;

  private pushNightAll() {
    for (const b of this.browsers) if (b.ready) this.pushNight(b);
    this.onNightChange?.();
  }

  /** HA states changed: push each browser's TV if its state differs from what it last got (≤ 4/s). */
  update() {
    this.pushThrottle.schedule();
  }

  /** The TV list changed (registry reload): new list + state to everyone. */
  tvsChanged() {
    for (const b of this.browsers) {
      if (!b.ready) continue;
      this.pushTvs(b, true);
      this.pushTv(b);
    }
  }

  /** A user's account or admin flag changed: send their browsers a fresh hello. */
  async refreshUser(userId: string) {
    for (const b of this.browsers) {
      if (b.user.id !== userId || !b.ready) continue;
      const u = await this.helloUser(b.user);
      const list = this.tvList(userId);
      b.lastTvs = JSON.stringify(list);
      this.send(b, { type: 'hello', version: VERSION, user: u, ...list, features: this.features(userId) });
      this.pushTv(b, true);
    }
  }

  /** night2.jellyfin (HA users only; the guest listener never forwards it): the champion on the Jellyfin web app. */
  private jellyfinLink(userId: string): { ok: true; data: { url: string } } | { ok: false; code: string; error: string } {
    const champ = this.nightRoom.view(userId).champion;
    if (!champ) return { ok: false, code: 'not_now', error: 'No champion yet.' };
    const base = this.deps.jellyfinUrl?.()?.replace(/\/+$/, '');
    if (!base) return { ok: false, code: 'no_server', error: 'No Jellyfin server known.' };
    return { ok: true, data: { url: `${base}/web/#/details?id=${encodeURIComponent(champ.film.id)}` } };
  }

  private reply(b: Browser, id: Id, result: { ok: true; data?: unknown } | { ok: false; code: string; error: string }) {
    if (id !== undefined) this.send(b, { type: 'result', id, ...result });
  }

  private async handle(b: Browser, msg: unknown) {
    if (!isObj(msg) || typeof msg.type !== 'string') return;
    const id = typeof msg.id === 'number' || typeof msg.id === 'string' ? msg.id : undefined;
    // account.*: the accounts module replies itself (never throws, never a token or password in a reply or log).
    if (msg.type.startsWith('account.') && this.deps.accounts) {
      const reply = await this.deps.accounts.command({ user: b.user, push: (m) => this.send(b, m) }, msg);
      return this.reply(b, id, reply);
    }
    if (msg.type.startsWith('night2.')) {
      log.debug(`${msg.type} by ${b.user.id}`);
      const viewer = { id: b.user.id, name: b.name };
      if (msg.type === 'night2.jellyfin') return this.reply(b, id, this.jellyfinLink(viewer.id));
      const extra = this.nightCommand ? await this.nightCommand(viewer, msg) : null;
      return this.reply(b, id, extra ?? (await this.nightRoom.command(viewer, msg)));
    }
    try {
      switch (msg.type) {
        case 'tv.select':
          await this.select(b, msg);
          return this.reply(b, id, { ok: true });
        default: {
          // Task 3: tv.* / night.* commands (the join URL only travels in this reply, to this browser).
          if (msg.type.startsWith('tv.') || msg.type.startsWith('night.')) {
            const tv = this.tvFor(b.user.id);
            if (!tv) throw new BadRequest('no_tv', 'no Jamfin TV found');
            const ctx = { tv, states: this.deps.states(), user: b.user };
            // Names only: never the message's payload (night.join's reply carries the join URL).
            log.debug(`${msg.type} by ${b.user.id} on ${tv.name}`);
            const data = msg.type.startsWith('tv.') ? await this.tvControl.handle(msg.type, msg, ctx) : await this.night.handle(msg.type, msg, ctx);
            return this.reply(b, id, data === undefined ? { ok: true } : { ok: true, data });
          }
          // account.*: task 4.
          throw new BadRequest('not_implemented', `${msg.type} is not available yet`);
        }
      }
    } catch (err) {
      if (err instanceof TvCommandError) {
        if (id !== undefined) this.send(b, { type: 'result', id, ok: false, code: err.code, error: err.message, ...err.details } as ServerMessage);
        return;
      }
      if (err instanceof BadRequest) return this.reply(b, id, { ok: false, code: err.code, error: err.message });
      if (err instanceof HaError) return this.reply(b, id, { ok: false, code: err.translationKey ?? err.code, error: err.message });
      log.warn(`${msg.type} failed: ${(err as Error).message}`);
      return this.reply(b, id, { ok: false, code: 'error', error: (err as Error).message });
    }
  }

  private async select(b: Browser, msg: Msg) {
    const tvId = msg.tvId;
    if (typeof tvId !== 'string' || !this.deps.tvs().some((t) => t.id === tvId)) throw new BadRequest('unknown_tv', 'unknown TV');
    const write = this.deps.store.updateSettings({ tvChoice: { ...this.deps.store.settings.tvChoice, [b.user.id]: tvId } });
    // Every browser of this user follows the choice; tell them before waiting for the disk.
    for (const o of this.browsers) {
      if (o.user.id !== b.user.id || !o.ready) continue;
      this.pushTvs(o, true);
      this.pushTv(o, true);
    }
    await write;
  }

  close() {
    this.pushThrottle.cancel();
    this.nightRoom.close();
    for (const b of this.browsers) b.ws.close(1001, 'shutting down');
    this.browsers.clear();
  }
}
