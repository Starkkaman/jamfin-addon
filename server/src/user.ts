// Who is asking: the Home Assistant user behind an ingress request, and whether they are an admin.
// The X-Remote-User-* headers are trusted only from the ingress proxy. In dev mode (JAMFIN_DEV=1) a `?as=<HA user
// id>` query or the dev default user stands in for them.
import type { IncomingMessage } from 'node:http';
import type { HaAuthUser } from './ha-types.js';
import { fromProxy, type IngressOptions } from './ingress.js';
import { log } from './log.js';

export interface HaUser {
  id: string;
  /** HA user name (login), may be empty. */
  name: string;
  /** Display name, may be empty (filled from the HA user list later). */
  displayName: string;
}

export interface IdentifyOptions extends IngressOptions {
  /** Dev mode: the HA user id used when there is no `?as=` (JAMFIN_DEV_USER). */
  devUser?: string;
}

const MAX_LEN = 200;

function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name];
  const s = Array.isArray(v) ? v[0] : v;
  return (s ?? '').trim().slice(0, MAX_LEN);
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The HA user of a request, or null (refuse). */
export function identify(req: IncomingMessage, opts: IdentifyOptions): HaUser | null {
  if (fromProxy(req, opts)) {
    const id = header(req, 'x-remote-user-id');
    if (ID_RE.test(id)) {
      return { id, name: header(req, 'x-remote-user-name'), displayName: header(req, 'x-remote-user-display-name') };
    }
    if (!opts.dev) return null;
  }
  if (!opts.dev) return null;
  const as = new URL(req.url ?? '/', 'http://localhost').searchParams.get('as') ?? '';
  const id = ID_RE.test(as) ? as : (opts.devUser ?? 'dev');
  return { id, name: '', displayName: '' };
}

export function isAdminUser(u: HaAuthUser): boolean {
  return u.is_admin === true || u.is_owner || u.group_ids.includes('system-admin');
}

export interface HaUsersOptions {
  /** Fetches `config/auth/list`. */
  list(): Promise<HaAuthUser[]>;
  /** An unknown id triggers a refresh at most this often (default 30 s). */
  minRefreshMs?: number;
  now?: () => number;
}

/** HA user directory: loaded once, cached, refreshed when an unknown id shows up. */
export class HaUsers {
  private users = new Map<string, HaAuthUser>();
  private loadedAt = -Infinity;
  private loading: Promise<void> | null = null;
  private loaded = false;

  constructor(private opts: HaUsersOptions) {}

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  private refresh(): Promise<void> {
    if (!this.loading) {
      this.loading = this.opts
        .list()
        .then((list) => {
          this.users = new Map(list.map((u) => [u.id, u]));
          this.loaded = true;
        })
        .catch((err: Error) => log.warn(`HA user list failed: ${err.message}`))
        .finally(() => {
          this.loadedAt = this.now();
          this.loading = null;
        });
    }
    return this.loading;
  }

  /** The HA user with this id (undefined when HA doesn't know it or the list can't be read). */
  async lookup(id: string): Promise<HaAuthUser | undefined> {
    if (!this.loaded || (!this.users.has(id) && this.now() - this.loadedAt >= (this.opts.minRefreshMs ?? 30_000))) {
      await this.refresh();
    }
    return this.users.get(id);
  }

  async isAdmin(id: string): Promise<boolean> {
    const u = await this.lookup(id);
    return u ? isAdminUser(u) : false;
  }

  /** Forget the cache (e.g. after a reconnect); the next lookup loads again. */
  invalidate() {
    this.loaded = false;
  }
}

/** Display name for a user: ingress header display name, else the HA user list's name, else the login name. */
export function displayNameOf(user: HaUser, entry: HaAuthUser | undefined): string {
  return user.displayName || entry?.name || user.name || entry?.username || 'Home Assistant user';
}
