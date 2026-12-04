// Ingress guard. In the add-on only the Supervisor's ingress proxy may talk to Jamfin; loopback may only read
// /api/health. Dev mode (JAMFIN_DEV=1, never inferred from a missing token) allows everyone.
import type { IncomingMessage } from 'node:http';

/** The Supervisor ingress gateway address (a fixed Home Assistant constant). */
export const SUPERVISOR_INGRESS_IP = '172.30.32.2';
const LOOPBACK = new Set(['127.0.0.1', '::1']);

export interface IngressOptions {
  dev: boolean;
  /** The trusted proxy address (default SUPERVISOR_INGRESS_IP; tests use a loopback alias). */
  proxyAddress?: string;
}

export function normaliseAddress(addr: string | undefined): string {
  if (!addr) return '';
  return addr.startsWith('::ffff:') ? addr.slice('::ffff:'.length) : addr;
}

export function fromProxy(req: IncomingMessage, opts: IngressOptions): boolean {
  return normaliseAddress(req.socket.remoteAddress) === (opts.proxyAddress ?? SUPERVISOR_INGRESS_IP);
}

export function isLoopback(req: IncomingMessage): boolean {
  return LOOPBACK.has(normaliseAddress(req.socket.remoteAddress));
}

/** The request path without the ingress prefix (/api/hassio_ingress/<token>), if the proxy left it on. */
export function routePath(req: IncomingMessage): string {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
  const m = /^\/api\/hassio_ingress\/[^/]+(\/.*)?$/.exec(pathname);
  return m ? (m[1] ?? '/') : pathname;
}

/** May this request be served at all? (Identity is a separate question: see user.ts.) */
export function requestAllowed(req: IncomingMessage, opts: IngressOptions): boolean {
  if (opts.dev || fromProxy(req, opts)) return true;
  return isLoopback(req) && routePath(req) === '/api/health';
}

/** Websocket upgrade route: the browser protocol at /api/ws, behind the same guard; null = refuse. */
export function upgradeRoute(req: IncomingMessage, opts: IngressOptions): 'ws' | null {
  if (!(opts.dev || fromProxy(req, opts))) return null;
  return routePath(req) === '/api/ws' ? 'ws' : null;
}
