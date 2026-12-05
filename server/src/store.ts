// Persistent state in $JAMFIN_DATA (default /data):
//   accounts.json (0600): { haUserId → Account }; the guest account (if any) under GUEST_KEY.
//   settings.json: add-on settings (TV choice per HA user, ...).
// Writes are atomic (temp file 0600 + fsync + rename) and serialised per file. Tokens never leave this module except
// through `token()` for server-side Jellyfin calls: everything browser-facing goes through `publicAccount()`.
import { chmod, mkdir, open, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import type { LinkMethod } from './protocol.js';

export type { LinkMethod };

export interface Account {
  jellyfinUserId: string;
  jellyfinName: string;
  /** Jellyfin access token: server-side only. */
  token: string;
  serverId: string;
  /** ISO time. */
  linkedAt: string;
  /** Jellyfin server name at link time (optional: older files lack it). */
  serverName?: string;
  /** How the link was made: tv (Quick Connect confirmed on the TV), code (Quick Connect code), password. */
  method?: LinkMethod;
}

const METHODS: readonly string[] = ['tv', 'code', 'password'];

/** What may be shown about an account (no token). */
export interface PublicAccount {
  linked: boolean;
  jellyfinUserId: string | null;
  jellyfinName: string | null;
  serverId: string | null;
  linkedAt: string | null;
}

export interface Settings {
  version: 1;
  /** Chosen TV (Jamfin device id) per HA user id. */
  tvChoice: Record<string, string>;
  /** The last Jellyfin server URL a TV reported: the library keeps working while the TV is off. */
  lastServerUrl?: string;
}

/** Key of the guest account in accounts.json (HA user ids are hex, so this can't collide). */
export const GUEST_KEY = '@guest';

export function dataDir(): string {
  return process.env.JAMFIN_DATA ?? '/data';
}

function defaultSettings(): Settings {
  return { version: 1, tvChoice: {} };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

function parseAccount(v: unknown): Account | null {
  if (!isObj(v)) return null;
  const { jellyfinUserId, jellyfinName, token, serverId, linkedAt, serverName, method } = v;
  if (!isStr(jellyfinUserId) || !isStr(token) || !jellyfinUserId || !token) return null;
  return {
    jellyfinUserId,
    jellyfinName: isStr(jellyfinName) ? jellyfinName : '',
    token,
    serverId: isStr(serverId) ? serverId : '',
    linkedAt: isStr(linkedAt) ? linkedAt : new Date(0).toISOString(),
    ...(isStr(serverName) ? { serverName } : {}),
    ...(isStr(method) && METHODS.includes(method) ? { method: method as LinkMethod } : {}),
  };
}

function parseSettings(v: unknown): Settings {
  const s = defaultSettings();
  if (!isObj(v)) return s;
  if (isObj(v.tvChoice)) for (const [k, x] of Object.entries(v.tvChoice)) if (isStr(x)) s.tvChoice[k] = x;
  return s;
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || err instanceof SyntaxError) return undefined;
    throw err;
  }
}

/** Serialised atomic JSON writer for one file. */
class AtomicFile {
  private chain: Promise<void> = Promise.resolve();
  private seq = 0;

  constructor(
    readonly file: string,
    private mode: number,
  ) {}

  write(data: unknown): Promise<void> {
    const body = JSON.stringify(data, null, 2) + '\n';
    const tmp = `${this.file}.${process.pid}.${++this.seq}.tmp`;
    const write = this.chain.then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true });
      const fh = await open(tmp, 'w', this.mode);
      try {
        await fh.chmod(this.mode); // umask may have narrowed or widened the create mode
        await fh.writeFile(body);
        await fh.sync();
      } finally {
        await fh.close();
      }
      await rename(tmp, this.file);
      await chmod(this.file, this.mode);
    });
    // Keep the chain alive after a failed write; the caller still sees the error.
    this.chain = write.catch(() => undefined);
    return write;
  }
}

export class Store {
  private accounts = new Map<string, Account>();
  settings: Settings = defaultSettings();
  private accountsFile: AtomicFile;
  private settingsFile: AtomicFile;

  constructor(readonly dir: string = dataDir()) {
    this.accountsFile = new AtomicFile(path.join(dir, 'accounts.json'), 0o600);
    this.settingsFile = new AtomicFile(path.join(dir, 'settings.json'), 0o600);
  }

  async load(): Promise<void> {
    const raw = await readJson(this.accountsFile.file);
    this.accounts.clear();
    if (isObj(raw)) {
      for (const [id, v] of Object.entries(raw)) {
        const a = parseAccount(v);
        if (a) this.accounts.set(id, a);
      }
    }
    this.settings = parseSettings(await readJson(this.settingsFile.file));
  }

  account(haUserId: string): Account | undefined {
    return this.accounts.get(haUserId);
  }

  /** The token for server-side Jellyfin calls: the user's own, else the guest's. */
  token(haUserId: string): { token: string; guest: boolean } | undefined {
    const own = this.accounts.get(haUserId);
    if (own) return { token: own.token, guest: false };
    const guest = this.accounts.get(GUEST_KEY);
    return guest ? { token: guest.token, guest: true } : undefined;
  }

  publicAccount(haUserId: string): PublicAccount {
    const a = this.accounts.get(haUserId);
    return {
      linked: Boolean(a),
      jellyfinUserId: a?.jellyfinUserId ?? null,
      jellyfinName: a?.jellyfinName ?? null,
      serverId: a?.serverId ?? null,
      linkedAt: a?.linkedAt ?? null,
    };
  }

  /** HA user ids with a linked account (guest excluded). */
  linkedUsers(): string[] {
    return [...this.accounts.keys()].filter((k) => k !== GUEST_KEY);
  }

  /** Link (or with null unlink) an account. Memory changes at once; the promise settles when it's on disk. */
  setAccount(haUserId: string, account: Account | null): Promise<void> {
    if (account) this.accounts.set(haUserId, { ...account });
    else this.accounts.delete(haUserId);
    return this.accountsFile.write(Object.fromEntries(this.accounts));
  }

  /** Merge a settings patch. Memory changes at once (broadcast before awaiting); settles when it's on disk. */
  updateSettings(patch: Partial<Omit<Settings, 'version'>>): Promise<void> {
    this.settings = { ...this.settings, ...patch, version: 1 };
    return this.settingsFile.write(this.settings);
  }
}
