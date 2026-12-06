// Accounts: each HA user links once to a Jellyfin user; the token lives only in the store (accounts.json, 0600).
// Flows:
//   tv       — Quick Connect Initiate → jamfin.link_account {code, profile, requester} → the TV asks (60 s) → the
//              link_account result event; on approved poll Connect until Authenticated → AuthenticateWithQuickConnect.
//   code     — Quick Connect Initiate → the user types the code in any signed-in Jellyfin app → poll (5 min max).
//   password — AuthenticateByName. The password is passed straight through: never stored, logged or echoed.
// Guest: the guest_user option names a Jellyfin user; an admin links it once (any flow, `guest: true`) under GUEST_KEY.
// Unlinked users then browse as the guest (store.token() falls back to it). Unlink revokes the token in Jellyfin.
// Nothing here logs or replies with a token, a password, a Quick Connect secret or (in logs) a code.
import type { EventEmitter } from 'node:events';
import type { HaAuthUser, HaState } from './ha-types.js';
import { HaError } from './ha.js';
import { featuresOf, type JamfinTv } from './jamfin.js';
import { tvState } from './tv-state.js';
import { JellyfinError, type JellyfinSession, type Jellyfin, type JfAuthResult } from './jellyfin.js';
import { log } from './log.js';
import type { AccountErrorCode, AccountList, AccountListEntry, AccountProgressMessage, AccountStatus, GuestStatus, LinkMethod, ServerMessage } from './protocol.js';
import { GUEST_KEY, type Account, type Store } from './store.js';
import { displayNameOf, isAdminUser, type HaUser, type HaUsers } from './user.js';

export interface AccountTimings {
  /** How long the TV prompt stays up when link_account doesn't say (`timeout_s`; Jamfin: 60 s). */
  tvPromptMs: number;
  /** Extra wait for the TV's result event after the prompt deadline. */
  tvGraceMs: number;
  /** Approved on the TV → Jellyfin must report the code authorized within this. */
  authorizeMs: number;
  /** Poll interval of QuickConnect/Connect after a TV approval. */
  pollMs: number;
  /** Code flow: how long the code is offered (5 min). */
  codeMs: number;
  /** Code flow poll interval. */
  codePollMs: number;
}

export const DEFAULT_TIMINGS: AccountTimings = {
  tvPromptMs: 60_000,
  tvGraceMs: 15_000,
  authorizeMs: 30_000,
  pollMs: 1000,
  codeMs: 5 * 60_000,
  codePollMs: 2000,
};

export interface AccountsDeps {
  store: Store;
  jellyfin: Jellyfin;
  users: HaUsers;
  /** HA `config/auth/list` (fresh, for account.list). */
  listUsers(): Promise<HaAuthUser[]>;
  tvFor(haUserId: string): JamfinTv | undefined;
  states(): Map<string, HaState>;
  /** Calls a HA service with return_response and resolves with its response. */
  callServiceWithResponse(domain: string, service: string, data: Record<string, unknown>): Promise<unknown>;
  /** Emits 'link_account' with the event data ({result, profile, requester, device_id}). */
  events: EventEmitter;
  /** The guest_user option: a Jellyfin user name, or empty/undefined for no guest view. */
  guestUser?: string | undefined;
  timings?: Partial<AccountTimings>;
}

/** The browser a command came from. */
export interface AccountContext {
  user: HaUser;
  push(msg: ServerMessage): void;
}

export type AccountReply = { ok: true; data?: unknown } | { ok: false; code: AccountErrorCode; error: string };

const MESSAGES: Record<AccountErrorCode, string> = {
  declined: 'The TV said no. Ask whoever is on the sofa, or link with a code or your password.',
  timeout: 'Nobody answered on the TV in time. Try again, or link with a code or your password.',
  busy: 'The TV is busy playing something and can’t ask right now. Try again when it’s free, or link with a code.',
  rate_limited: 'Too many link requests on the TV. Wait a few minutes, or link with a code or your password.',
  error: 'Linking didn’t work. Try again, or link with a code or your password.',
  quick_connect_disabled: 'Quick Connect is off on the Jellyfin server. Link with your username and password instead.',
  invalid_credentials: 'Wrong username or password.',
  expired: 'The code expired. Start again for a new one.',
  cancelled: 'Linking cancelled.',
  no_tv: 'No Jamfin TV found.',
  not_supported: 'This TV can’t confirm links yet (needs Jamfin 0.9.3). Link with a code or your password.',
  unknown_profile: 'That profile isn’t on the TV.',
  not_linked: 'No Jellyfin account is linked.',
  forbidden: 'Only Home Assistant admins can do that.',
  guest_disabled: 'No guest user is set in the add-on options.',
  guest_mismatch: 'That isn’t the guest user set in the add-on options.',
  unknown_user: 'Unknown Home Assistant user.',
  no_server: 'No Jellyfin server known yet (Jamfin 0.9.3 reports it, or set jellyfin_url in the add-on options).',
  jellyfin_unreachable: 'The Jellyfin server didn’t answer.',
  bad_request: 'Bad request.',
};

const TV_RESULTS: readonly string[] = ['approved', 'declined', 'timeout', 'busy', 'rate_limited', 'error'];

export class LinkError extends Error {
  constructor(
    public code: AccountErrorCode,
    message = MESSAGES[code],
  ) {
    super(message);
  }
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Map a Jellyfin failure to an account error (messages carry no secrets: method + path only). */
function fromJellyfin(err: unknown): LinkError {
  if (err instanceof LinkError) return err;
  if (err instanceof JellyfinError) {
    if (err.kind === 'no_server') return new LinkError('no_server');
    if (err.kind === 'timeout' || err.kind === 'network') return new LinkError('jellyfin_unreachable');
    return new LinkError('error');
  }
  return new LinkError('error');
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new LinkError('cancelled'));
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new LinkError('cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Settles with p, or rejects with `cancelled` as soon as the signal aborts. */
function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    p.catch(() => undefined);
    return Promise.reject(new LinkError('cancelled'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new LinkError('cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** Who a link is for: the requester themselves, or (admins) the guest pseudo-user. */
interface Target {
  key: string;
  guest: boolean;
  /** Jellyfin device name for the session (the requester's HA display name, or "Guest"). */
  deviceName: string;
  /** HA display name of the person asking (the TV shows it). */
  requester: string;
}

interface Flow {
  ctrl: AbortController;
  method: LinkMethod;
}

export class Accounts {
  private flows = new Map<string, Flow>();
  private timings: AccountTimings;
  /** Called after a HA user's link changed (the hub sends their browsers a fresh hello). */
  onChange: (haUserId: string) => void = () => undefined;

  constructor(private deps: AccountsDeps) {
    this.timings = { ...DEFAULT_TIMINGS, ...deps.timings };
  }

  get guestUser(): string | null {
    return this.deps.guestUser?.trim() || null;
  }

  /** Startup: drop a guest account that no longer matches the guest_user option (guest view off or changed). */
  async init(): Promise<void> {
    const g = this.deps.store.account(GUEST_KEY);
    if (!g) return;
    const want = this.guestUser;
    if (want && want.toLowerCase() === g.jellyfinName.toLowerCase()) return;
    log.info(want ? 'guest_user changed: unlinking the old guest account' : 'no guest_user option: unlinking the guest account');
    await this.deps.store.setAccount(GUEST_KEY, null);
    void this.revoke(GUEST_KEY, g);
  }

  // --- read side ---------------------------------------------------------------------------------------------------

  status(haUserId: string): AccountStatus {
    const a = this.deps.store.account(haUserId);
    if (a) return { linked: true, jellyfinName: a.jellyfinName || null, jellyfinUserId: a.jellyfinUserId || null, serverName: a.serverName || null, method: a.method ?? null, asGuest: false };
    return { linked: false, jellyfinName: null, jellyfinUserId: null, serverName: null, method: null, asGuest: this.guestActive() };
  }

  guestStatus(): GuestStatus {
    const g = this.guestActive() ? this.deps.store.account(GUEST_KEY) : undefined;
    return { configured: this.guestUser, linked: Boolean(g), jellyfinName: g?.jellyfinName ?? null };
  }

  private guestActive(): boolean {
    return Boolean(this.guestUser && this.deps.store.account(GUEST_KEY));
  }

  /** The Jellyfin user a HA user acts as (own link, else the guest's: read-only), or null. */
  profileFor(haUserId: string): { jellyfinUserId: string; guest: boolean } | null {
    const own = this.deps.store.account(haUserId);
    if (own) return { jellyfinUserId: own.jellyfinUserId, guest: false };
    const g = this.guestActive() ? this.deps.store.account(GUEST_KEY) : undefined;
    return g ? { jellyfinUserId: g.jellyfinUserId, guest: true } : null;
  }

  async list(): Promise<AccountList> {
    const all = (await this.deps.listUsers()).filter((u) => !u.system_generated);
    const entry = (id: string, name: string, isAdmin: boolean): AccountListEntry => {
      const a = this.deps.store.account(id);
      return {
        id,
        name,
        isAdmin,
        linked: Boolean(a),
        jellyfinName: a?.jellyfinName ?? null,
        serverName: a?.serverName ?? null,
        method: a?.method ?? null,
        linkedAt: a?.linkedAt ?? null,
      };
    };
    const users = all.map((u) => entry(u.id, u.name || u.username || 'Home Assistant user', isAdminUser(u)));
    // Links of HA users that no longer exist (or are system users): still listed, so an admin can unlink them.
    const known = new Set(users.map((u) => u.id));
    for (const id of this.deps.store.linkedUsers()) if (!known.has(id)) users.push(entry(id, 'Unknown user', false));
    users.sort((a, b) => a.name.localeCompare(b.name));
    return { users, guest: this.guestStatus() };
  }

  // --- commands ----------------------------------------------------------------------------------------------------

  /** account.* websocket commands. Never throws; replies never carry tokens or passwords. */
  async command(ctx: AccountContext, msg: Record<string, unknown>): Promise<AccountReply> {
    const type = String(msg.type);
    try {
      const data = await this.dispatch(ctx, type, msg);
      return data === undefined ? { ok: true } : { ok: true, data };
    } catch (err) {
      if (err instanceof LinkError) return { ok: false, code: err.code, error: err.message };
      log.warn(`${type} failed: ${err instanceof JellyfinError || err instanceof HaError ? err.message : 'internal error'}`);
      return { ok: false, code: 'error', error: MESSAGES.error };
    }
  }

  private async dispatch(ctx: AccountContext, type: string, msg: Record<string, unknown>): Promise<unknown> {
    switch (type) {
      case 'account.status':
        return msg.guest === true ? (await this.requireAdmin(ctx.user.id), this.guestStatus()) : this.status(ctx.user.id);
      case 'account.list':
        await this.requireAdmin(ctx.user.id);
        return this.list();
      case 'account.linkViaTv':
        return this.linkViaTv(ctx, await this.target(ctx, msg), msg.profileId);
      case 'account.linkViaCode':
        return this.linkViaCode(ctx, await this.target(ctx, msg));
      case 'account.linkViaPassword':
        return this.linkViaPassword(ctx, await this.target(ctx, msg), msg.username, msg.password);
      case 'account.cancel': {
        const t = await this.target(ctx, msg);
        return { cancelled: this.cancel(t.key) };
      }
      case 'account.unlink': {
        const t = await this.target(ctx, msg);
        return this.unlink(t.key);
      }
      case 'account.unlinkOther': {
        await this.requireAdmin(ctx.user.id);
        const id = msg.haUserId;
        if (typeof id !== 'string' || !ID_RE.test(id)) throw new LinkError('bad_request', 'haUserId must be a HA user id');
        return this.unlink(id);
      }
      default:
        throw new LinkError('bad_request', `unknown command ${type}`);
    }
  }

  private async requireAdmin(haUserId: string) {
    if (!(await this.deps.users.isAdmin(haUserId).catch(() => false))) throw new LinkError('forbidden');
  }

  private async target(ctx: AccountContext, msg: Record<string, unknown>): Promise<Target> {
    const entry = await this.deps.users.lookup(ctx.user.id).catch(() => undefined);
    const requester = displayNameOf(ctx.user, entry);
    if (msg.guest === true) {
      await this.requireAdmin(ctx.user.id);
      if (!this.guestUser) throw new LinkError('guest_disabled');
      return { key: GUEST_KEY, guest: true, deviceName: 'Guest', requester };
    }
    return { key: ctx.user.id, guest: false, deviceName: requester, requester };
  }

  private session(t: Target, token?: string): JellyfinSession {
    try {
      return this.deps.jellyfin.session({ haUserId: t.key, deviceName: t.deviceName, ...(token ? { token } : {}) });
    } catch (err) {
      throw fromJellyfin(err);
    }
  }

  /** Stop a running link flow for this key (the Quick Connect code then simply expires in Jellyfin). */
  cancel(key: string): boolean {
    const f = this.flows.get(key);
    if (!f) return false;
    f.ctrl.abort();
    this.flows.delete(key);
    return true;
  }

  private push(ctx: AccountContext, t: Target, flow: LinkMethod, p: Omit<AccountProgressMessage, 'type' | 'flow' | 'guest'>) {
    ctx.push({ type: 'account.progress', flow, guest: t.guest, ...p });
  }

  /** Run one link flow: one per key at a time (a new one cancels the old); stores the result; pushes linked/failed. */
  private async run(ctx: AccountContext, t: Target, method: LinkMethod, body: (signal: AbortSignal, session: JellyfinSession) => Promise<JfAuthResult>) {
    this.cancel(t.key);
    const flow: Flow = { ctrl: new AbortController(), method };
    this.flows.set(t.key, flow);
    try {
      const session = this.session(t);
      const auth = await body(flow.ctrl.signal, session);
      if (flow.ctrl.signal.aborted) {
        // Cancelled while the last request was in flight: don't keep the fresh token.
        void this.revoke(t.key, { token: auth.AccessToken });
        throw new LinkError('cancelled');
      }
      const result = await this.finish(t, auth, method);
      this.push(ctx, t, method, { state: 'linked', ...(t.guest ? {} : { status: result }) });
      return t.guest ? { guest: this.guestStatus() } : { status: result };
    } catch (err) {
      const e = err instanceof LinkError ? err : fromJellyfin(err);
      if (!(err instanceof LinkError)) log.warn(`linking (${method}) failed: ${(err as Error).message}`);
      else log.info(`linking (${method}) ${t.guest ? 'the guest account' : `for HA user ${t.key}`} ended: ${e.code}`);
      this.push(ctx, t, method, { state: 'failed', code: e.code, error: e.message });
      throw e;
    } finally {
      if (this.flows.get(t.key) === flow) this.flows.delete(t.key);
    }
  }

  /** Store a fresh link; revoke the replaced token. */
  private async finish(t: Target, auth: JfAuthResult, method: LinkMethod): Promise<AccountStatus> {
    const name = auth.User?.Name ?? '';
    if (!auth.AccessToken || !auth.User?.Id) throw new LinkError('error');
    if (t.guest && name.toLowerCase() !== (this.guestUser ?? '').toLowerCase()) {
      void this.revoke(t.key, { token: auth.AccessToken });
      throw new LinkError('guest_mismatch', `That is ${name || 'another user'}, not the guest user ${this.guestUser ?? ''}.`);
    }
    let serverName = '';
    try {
      serverName = (await this.session(t, auth.AccessToken).publicInfo()).ServerName ?? '';
    } catch {
      // Fall back to the name the TV reports (protocol 1.4 `server`).
      const tv = this.deps.tvFor(t.key);
      serverName = (tv && tvState(tv, this.deps.states()).server?.name) || '';
    }
    const old = this.deps.store.account(t.key);
    const account: Account = {
      jellyfinUserId: auth.User.Id,
      jellyfinName: name,
      token: auth.AccessToken,
      serverId: auth.ServerId ?? auth.User.ServerId ?? '',
      linkedAt: new Date().toISOString(),
      serverName,
      method,
    };
    await this.deps.store.setAccount(t.key, account);
    if (old && old.token !== account.token) void this.revoke(t.key, old);
    log.info(`${t.guest ? 'guest account' : `HA user ${t.key}`} linked to Jellyfin user ${name} (${method})`);
    if (!t.guest) this.onChange(t.key);
    return this.status(t.guest ? '' : t.key);
  }

  /** Revoke a token in Jellyfin (Sessions/Logout with that token). Best effort; true when Jellyfin accepted it. */
  private async revoke(key: string, account: Pick<Account, 'token'>): Promise<boolean> {
    try {
      const s = this.deps.jellyfin.session({ haUserId: key, deviceName: key === GUEST_KEY ? 'Guest' : 'Home Assistant user', token: account.token });
      await s.raw('/Sessions/Logout', { method: 'POST' });
      return true;
    } catch (err) {
      log.debug(`token revoke failed: ${err instanceof JellyfinError ? err.kind : 'error'}`);
      return false;
    }
  }

  private async unlink(key: string): Promise<{ revoked: boolean }> {
    const acc = this.deps.store.account(key);
    if (!acc) throw new LinkError('not_linked');
    this.cancel(key);
    await this.deps.store.setAccount(key, null);
    const revoked = await this.revoke(key, acc);
    log.info(`${key === GUEST_KEY ? 'guest account' : `HA user ${key}`} unlinked${revoked ? '' : ' (token not revoked in Jellyfin)'}`);
    if (key !== GUEST_KEY) this.onChange(key);
    return { revoked };
  }

  // --- Quick Connect -----------------------------------------------------------------------------------------------

  private async initiate(session: JellyfinSession, signal: AbortSignal) {
    let enabled: boolean;
    try {
      enabled = await abortable(session.quickConnectEnabled(), signal);
    } catch (err) {
      throw fromJellyfin(err);
    }
    if (!enabled) throw new LinkError('quick_connect_disabled');
    try {
      const qc = await abortable(session.quickConnectInitiate(), signal);
      if (!qc?.Secret || !qc.Code) throw new LinkError('error');
      return qc;
    } catch (err) {
      if (err instanceof JellyfinError && (err.kind === 'unauthorized' || err.kind === 'forbidden')) throw new LinkError('quick_connect_disabled');
      throw fromJellyfin(err);
    }
  }

  /** Poll Connect until the code is authorized, then authenticate. `onTimeout` is the error after `maxMs`. */
  private async authorized(session: JellyfinSession, secret: string, maxMs: number, pollMs: number, onTimeout: AccountErrorCode, signal: AbortSignal) {
    const end = Date.now() + maxMs;
    for (;;) {
      try {
        const st = await abortable(session.quickConnectState(secret), signal);
        if (st?.Authenticated) return await abortable(session.quickConnectAuthenticate(secret), signal);
      } catch (err) {
        if (err instanceof LinkError) throw err;
        if (err instanceof JellyfinError && err.kind === 'not_found') throw new LinkError('expired');
        // Transient (network, timeout, 5xx): keep polling until the deadline.
        if (!(err instanceof JellyfinError) || !['network', 'timeout', 'http'].includes(err.kind)) throw fromJellyfin(err);
      }
      if (Date.now() >= end) throw new LinkError(onTimeout);
      await sleep(Math.min(pollMs, Math.max(0, end - Date.now())), signal);
    }
  }

  /** Wait for the TV's link_account result for this request. */
  private tvResult(tvId: string, profile: string, requester: string, signal: AbortSignal) {
    const events = this.deps.events;
    let cleanup = () => undefined as void;
    let timer: NodeJS.Timeout | undefined;
    let settle: (r: string) => void = () => undefined;
    let settled = false;
    const promise = new Promise<string>((resolve, reject) => {
      const onEvent = (d: Record<string, unknown>) => {
        // Profile ids may come back dashed or not, in any case (Jellyfin GUIDs).
        const norm = (v: unknown) => (typeof v === 'string' ? v.replace(/-/g, '').toLowerCase() : '');
        if (!isObj(d) || norm(d.profile) !== norm(profile) || d.requester !== requester) return;
        if (d.device_id && d.device_id !== tvId) return;
        done();
        resolve(typeof d.result === 'string' && TV_RESULTS.includes(d.result) ? d.result : 'error');
      };
      const onAbort = () => {
        done();
        reject(new LinkError('cancelled'));
      };
      settle = (r) => {
        done();
        resolve(r);
      };
      const done = () => {
        settled = true;
        clearTimeout(timer);
        events.off('link_account', onEvent);
        signal.removeEventListener('abort', onAbort);
      };
      cleanup = done;
      events.on('link_account', onEvent);
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    promise.catch(() => undefined);
    return {
      promise,
      cancel: () => cleanup(),
      /** Settle as approved (Quick Connect already reports the code authorized; the event may be late or lost). */
      approve: () => { if (!settled) settle('approved'); },
      get settled() { return settled; },
      /** Start the deadline (the prompt's timeout + grace): no event by then counts as `timeout`. */
      arm: (promptMs: number) => {
        if (settled) return;
        clearTimeout(timer);
        timer = setTimeout(() => settle('timeout'), promptMs + this.timings.tvGraceMs);
      },
    };
  }

  // --- flows -------------------------------------------------------------------------------------------------------

  private async linkViaTv(ctx: AccountContext, t: Target, profileId: unknown) {
    if (typeof profileId !== 'string' || !ID_RE.test(profileId)) throw new LinkError('bad_request', 'profileId must be a Jellyfin user id');
    const tv = this.deps.tvFor(ctx.user.id);
    if (!tv) throw new LinkError('no_tv');
    const states = this.deps.states();
    if (!featuresOf(tv, states).v14) throw new LinkError('not_supported');
    const profiles = tvState(tv, states).profiles;
    if (profiles.length && !profiles.some((p) => p.id === profileId)) throw new LinkError('unknown_profile');
    return this.run(ctx, t, 'tv', async (signal, session) => {
      const qc = await this.initiate(session, signal);
      const wait = this.tvResult(tv.id, profileId, t.requester, signal);
      let response: unknown;
      try {
        response = await abortable(
          this.deps.callServiceWithResponse('jamfin', 'link_account', {
            ...(tv.configEntryId ? { config_entry_id: tv.configEntryId } : {}),
            code: qc.Code,
            profile: profileId,
            requester: t.requester,
          }),
          signal,
        );
      } catch (err) {
        wait.cancel();
        if (err instanceof LinkError) throw err;
        const key = err instanceof HaError ? (err.translationKey ?? '') : '';
        if (TV_RESULTS.includes(key) && key !== 'approved') throw new LinkError(key as AccountErrorCode);
        // Jamfin TV ≤ 0.9.3 answers an unmatched profile id as no_profile (shown as "Pick a profile…"); 0.9.4+ says unknown_profile.
        if (/(^|_)(unknown|no)_profile$/.test(key)) throw new LinkError('unknown_profile');
        log.warn(`jamfin.link_account failed: ${(err as Error).message}`);
        throw new LinkError('error');
      }
      // Jamfin answers at once ({status: prompted, timeout_s}); the person's answer comes as a jamfin_event.
      const r = isObj(response) ? response : {};
      if (typeof r.status === 'string' && r.status !== 'prompted' && TV_RESULTS.includes(r.status)) {
        wait.cancel();
        throw new LinkError(r.status === 'approved' ? 'error' : (r.status as AccountErrorCode));
      }
      const promptMs = typeof r.timeout_s === 'number' && r.timeout_s > 0 && r.timeout_s <= 600 ? r.timeout_s * 1000 : this.timings.tvPromptMs;
      wait.arm(promptMs);
      this.push(ctx, t, 'tv', { state: 'waiting_tv', deadline: new Date(Date.now() + promptMs).toISOString() });
      // Don't depend on the event alone: poll Quick Connect while the TV asks; Authenticated means the TV approved.
      void (async () => {
        while (!wait.settled && !signal.aborted) {
          try { await sleep(this.timings.pollMs, signal); } catch { return; }
          if (wait.settled) return;
          try {
            const st = await abortable(session.quickConnectState(qc.Secret), signal);
            if (st?.Authenticated) { wait.approve(); return; }
          } catch { /* transient or expired: the event / deadline decide */ }
        }
      })();
      const result = await wait.promise;
      if (result !== 'approved') throw new LinkError(result as AccountErrorCode);
      this.push(ctx, t, 'tv', { state: 'authorizing' });
      return this.authorized(session, qc.Secret, this.timings.authorizeMs, this.timings.pollMs, 'error', signal);
    });
  }

  /** Replies with the code at once; the rest (poll → store) continues and ends with a linked/failed push. */
  private linkViaCode(ctx: AccountContext, t: Target): Promise<{ quickConnectCode: string; deadline: string }> {
    return new Promise((resolve, reject) => {
      this.run(ctx, t, 'code', async (signal, session) => {
        const qc = await this.initiate(session, signal);
        const deadline = new Date(Date.now() + this.timings.codeMs).toISOString();
        this.push(ctx, t, 'code', { state: 'waiting_code', quickConnectCode: qc.Code, deadline });
        resolve({ quickConnectCode: qc.Code, deadline });
        return this.authorized(session, qc.Secret, this.timings.codeMs, this.timings.codePollMs, 'expired', signal);
      }).catch(reject); // after resolve(): a no-op (the failure went out as a push)
    });
  }

  private linkViaPassword(ctx: AccountContext, t: Target, username: unknown, password: unknown) {
    if (typeof username !== 'string' || !username.trim() || username.length > 256) throw new LinkError('bad_request', 'username is required');
    if (typeof password !== 'string' || password.length > 1024) throw new LinkError('bad_request', 'password must be a string');
    return this.run(ctx, t, 'password', async (signal, session) => {
      try {
        return await abortable(session.authenticateByName(username.trim(), password), signal);
      } catch (err) {
        if (err instanceof JellyfinError && (err.kind === 'unauthorized' || err.kind === 'forbidden' || err.kind === 'bad_request')) {
          throw new LinkError('invalid_credentials');
        }
        throw fromJellyfin(err);
      }
    });
  }

  // --- REST (/api/accounts) ----------------------------------------------------------------------------------------

  /**
   * GET /api/accounts/me (status) · DELETE /api/accounts/me (unlink) · GET /api/accounts (admins: list) ·
   * DELETE /api/accounts/<haUserId|guest> (admins: unlink). Linking itself goes over /api/ws (progress pushes).
   */
  async http(route: string, method: string, user: HaUser): Promise<{ status: number; body: unknown }> {
    const rest = route.replace(/^\/api\/accounts\/?/, '');
    const err = (e: LinkError) => ({
      status: e.code === 'forbidden' ? 403 : e.code === 'not_linked' ? 404 : e.code === 'bad_request' ? 400 : 500,
      body: { error: e.code, message: e.message },
    });
    try {
      if (rest === 'me') {
        if (method === 'GET') return { status: 200, body: this.status(user.id) };
        if (method === 'DELETE') return { status: 200, body: await this.unlink(user.id) };
        return { status: 405, body: { error: 'method_not_allowed' } };
      }
      if (rest === '') {
        if (method !== 'GET') return { status: 405, body: { error: 'method_not_allowed' } };
        await this.requireAdmin(user.id);
        return { status: 200, body: await this.list() };
      }
      if (method !== 'DELETE') return { status: 405, body: { error: 'method_not_allowed' } };
      await this.requireAdmin(user.id);
      if (rest === 'guest') return { status: 200, body: await this.unlink(GUEST_KEY) };
      if (!ID_RE.test(rest)) throw new LinkError('bad_request');
      return { status: 200, body: await this.unlink(rest) };
    } catch (e) {
      if (e instanceof LinkError) return err(e);
      log.warn(`/api/accounts: ${e instanceof JellyfinError || e instanceof HaError ? e.message : 'internal error'}`);
      return { status: 500, body: { error: 'error' } };
    }
  }

  close() {
    for (const key of [...this.flows.keys()]) this.cancel(key);
  }
}
