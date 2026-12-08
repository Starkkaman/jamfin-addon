// Rate limits and the client address for the guest listener.
// The public proxy forwards /j/ to the guest port and adds X-Forwarded-For. That header is honoured only when the
// socket peer is the configured trusted proxy (add-on option guest_trusted_proxy; empty = always the socket address),
// and then only its rightmost entry (the address the proxy itself saw), so a client can't pick its own address.
import type { IncomingMessage } from 'node:http';
import { normaliseAddress } from '../ingress.js';

/** Sliding-window counter: at most `limit` hits per `windowMs` per key. */
export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    readonly limit: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Count a hit; false = over the limit (the hit is not counted then). */
  hit(key: string): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => x > t - this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.prune();
    return true;
  }

  /** Would a hit pass now (without counting it)? */
  allowed(key: string): boolean {
    const t = this.now();
    return (this.hits.get(key) ?? []).filter((x) => x > t - this.windowMs).length < this.limit;
  }

  prune() {
    const t = this.now();
    for (const [k, v] of this.hits) if (!v.some((x) => x > t - this.windowMs)) this.hits.delete(k);
  }
}

/** The client's address: the socket peer, or the proxy's rightmost X-Forwarded-For entry when the peer is the
 *  trusted proxy. */
export function clientAddress(req: IncomingMessage, trustedProxy: string | undefined): string {
  const peer = normaliseAddress(req.socket.remoteAddress);
  if (!trustedProxy || peer !== normaliseAddress(trustedProxy)) return peer;
  const xff = req.headers['x-forwarded-for'];
  const raw = (Array.isArray(xff) ? xff.join(',') : (xff ?? '')).split(',').map((s) => s.trim()).filter(Boolean);
  const last = raw[raw.length - 1];
  return last && last.length <= 64 && /^[0-9A-Fa-f:.]+$/.test(last) ? normaliseAddress(last) : peer;
}

/** Did the browser reach us over https (proxy header, or the base URL when no header)? */
export function viaHttps(req: IncomingMessage, baseUrl: string): boolean {
  const xfp = req.headers['x-forwarded-proto'];
  const proto = (Array.isArray(xfp) ? xfp[0] : xfp)?.split(',')[0]?.trim().toLowerCase();
  if (proto) return proto === 'https';
  return baseUrl.startsWith('https:');
}
