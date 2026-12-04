// Browser websocket hub (/api/ws). One connection per browser, each tied to the HA user of its upgrade request.
// On connect: hello (version, user, TVs, features) and the chosen TV's state; afterwards TV state is pushed when
// its HA entities change (deduplicated per browser). Commands: tv.select, tv.command (play/pause/seek passthrough),
// movienight.joinUrl (only to the asking browser), account.* (accounts.ts); everything else is a stub until task 3.
import type { WebSocket } from 'ws';
import { HaError, type HaState } from './ha.js';
import { featuresOf, joinUrlOf, tvState, tvSummary, type JamfinTv } from './jamfin.js';
import { log } from './log.js';
import type { HelloUser, ServerMessage, TvCommand } from './protocol.js';
import type { AccountContext, AccountReply } from './accounts.js';
import type { Store } from './store.js';
import { displayNameOf, type HaUser, type HaUsers } from './user.js';
import { VERSION } from './version.js';

export interface HubDeps {
  tvs(): JamfinTv[];
  states(): Map<string, HaState>;
  store: Store;
  users: HaUsers;
  callService(domain: string, service: string, data?: Record<string, unknown>, target?: Record<string, unknown>): Promise<unknown>;
  /** account.* commands (accounts.ts). */
  accounts?: { command(ctx: AccountContext, msg: Record<string, unknown>): Promise<AccountReply> };
}

interface Browser {
  ws: WebSocket;
  user: HaUser;
  ready: boolean;
  queue: unknown[];
  /** Last `tv` message sent (JSON), to skip duplicates. */
  lastTv: string;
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
const TV_COMMANDS: Record<TvCommand, string> = {
  play: 'media_play',
  pause: 'media_pause',
  play_pause: 'media_play_pause',
  stop: 'media_stop',
  seek: 'media_seek',
};

export class Hub {
  private browsers = new Set<Browser>();

  constructor(private deps: HubDeps) {}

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
    const b: Browser = { ws, user, ready: false, queue: [], lastTv: '' };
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
        this.send(b, { type: 'hello', version: VERSION, user: u, ...this.tvList(user.id), features: this.features(user.id) });
        this.pushTv(b, true);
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

  /** HA states changed: push each browser's TV if its state differs from what it last got. */
  update() {
    for (const b of this.browsers) if (b.ready) this.pushTv(b);
  }

  /** The TV list changed (registry reload): new list + state to everyone. */
  tvsChanged() {
    for (const b of this.browsers) {
      if (!b.ready) continue;
      this.send(b, { type: 'tvs', ...this.tvList(b.user.id) });
      this.pushTv(b);
    }
  }

  /** A user's account or admin flag changed: send their browsers a fresh hello. */
  async refreshUser(userId: string) {
    for (const b of this.browsers) {
      if (b.user.id !== userId || !b.ready) continue;
      const u = await this.helloUser(b.user);
      this.send(b, { type: 'hello', version: VERSION, user: u, ...this.tvList(userId), features: this.features(userId) });
      this.pushTv(b, true);
    }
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
    try {
      switch (msg.type) {
        case 'tv.select':
          await this.select(b, msg);
          return this.reply(b, id, { ok: true });
        case 'tv.command':
          await this.command(b, msg);
          return this.reply(b, id, { ok: true });
        case 'movienight.joinUrl': {
          const tv = this.tvFor(b.user.id);
          if (!tv) throw new BadRequest('no_tv', 'no Jamfin TV found');
          this.send(b, { type: 'joinUrl', ...(id !== undefined ? { id } : {}), tvId: tv.id, url: joinUrlOf(tv, this.deps.states()) });
          return;
        }
        default:
          // tv.play, movienight.*, bias.*: task 3.
          throw new BadRequest('not_implemented', `${msg.type} is not available yet`);
      }
    } catch (err) {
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
      this.send(o, { type: 'tvs', ...this.tvList(b.user.id) });
      this.pushTv(o, true);
    }
    await write;
  }

  private async command(b: Browser, msg: Msg) {
    const tv = this.tvFor(b.user.id);
    if (!tv) throw new BadRequest('no_tv', 'no Jamfin TV found');
    const command = msg.command as TvCommand;
    const service = typeof command === 'string' ? TV_COMMANDS[command] : undefined;
    if (!service) throw new BadRequest('bad_request', 'command must be play, pause, play_pause, stop or seek');
    const data: Record<string, unknown> = {};
    if (command === 'seek') {
      const pos = msg.position;
      if (typeof pos !== 'number' || !Number.isFinite(pos) || pos < 0) throw new BadRequest('bad_request', 'position must be a number ≥ 0 (seconds)');
      data.seek_position = pos;
    }
    await this.deps.callService('media_player', service, data, { entity_id: tv.mediaPlayer });
  }

  close() {
    for (const b of this.browsers) b.ws.close(1001, 'shutting down');
    this.browsers.clear();
  }
}
