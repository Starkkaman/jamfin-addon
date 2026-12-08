// One-night guest links: a 256-bit random token per link (crypto.randomBytes(32), base64url), made only by the host
// through the hub. In memory only (an add-on restart ends every link). A link dies at its expiry (≤ 6 h), when it is
// revoked or when its night ends. Lookups compare SHA-256 digests with timingSafeEqual against every live link (no
// early exit), so the time taken says nothing about how much of a guess was right. Tokens are never logged.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const TOKEN_BYTES = 32;
export const LINK_TTL_MS = 6 * 60 * 60 * 1000;
/** base64url of 32 bytes: 43 characters. */
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export interface GuestLink {
  /** A short id for logs and maps (never the token, not derivable to it). */
  id: string;
  nightId: string;
  createdAt: number;
  expiresAt: number;
  /** SHA-256 of the token (the token itself is not kept). */
  digest: Buffer;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest();

export function newToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

export class GuestLinks {
  private links = new Map<string, GuestLink>();
  private seq = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** A new link for this night; expires after `ttlMs` (default and maximum 6 h). Returns the token once. */
  create(nightId: string, ttlMs = LINK_TTL_MS): { token: string; link: GuestLink } {
    this.sweep();
    const token = newToken();
    const t = this.now();
    const link: GuestLink = {
      id: `g${++this.seq}`,
      nightId,
      createdAt: t,
      expiresAt: t + Math.min(Math.max(ttlMs, 0), LINK_TTL_MS),
      digest: sha256(token),
    };
    this.links.set(link.id, link);
    return { token, link };
  }

  /** The live link for a presented token, or null. Constant time with respect to the token's content. */
  find(token: string): GuestLink | null {
    // Shape check first (length and alphabet only: reveals nothing about any live token).
    const wellFormed = TOKEN_RE.test(token);
    const digest = sha256(wellFormed ? token : '');
    const t = this.now();
    let hit: GuestLink | null = null;
    for (const link of this.links.values()) {
      const same = timingSafeEqual(digest, link.digest);
      if (same && wellFormed && link.expiresAt > t) hit = link;
    }
    return hit;
  }

  get(id: string): GuestLink | null {
    const link = this.links.get(id);
    return link && link.expiresAt > this.now() ? link : null;
  }

  /** Revoke one link. */
  revoke(id: string): boolean {
    return this.links.delete(id);
  }

  /** Revoke every link of a night (the night ended or the host took the link back). Returns the ids revoked. */
  revokeNight(nightId: string): string[] {
    const ids = [...this.links.values()].filter((l) => l.nightId === nightId).map((l) => l.id);
    for (const id of ids) this.links.delete(id);
    return ids;
  }

  /** Drop expired links; returns the ids dropped. */
  sweep(): string[] {
    const t = this.now();
    const ids = [...this.links.values()].filter((l) => l.expiresAt <= t).map((l) => l.id);
    for (const id of ids) this.links.delete(id);
    return ids;
  }

  live(): GuestLink[] {
    const t = this.now();
    return [...this.links.values()].filter((l) => l.expiresAt > t);
  }
}
