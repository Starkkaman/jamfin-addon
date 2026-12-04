// Ingress simulation: requests and websockets as the Supervisor's ingress proxy sends them, i.e. from the proxy's
// address with the X-Remote-User-* headers of a HA user. Tests run the add-on with `proxyAddress` set to a loopback
// alias (default 127.0.0.2) and send from that address; anything else is "not the proxy".
import http from 'node:http';
import WebSocket from 'ws';

export const TEST_PROXY_ADDRESS = '127.0.0.2';

export interface IngressUser {
  id: string;
  name: string;
  displayName: string;
}

export function ingressHeaders(user: IngressUser | null): Record<string, string> {
  if (!user) return {};
  return { 'x-remote-user-id': user.id, 'x-remote-user-name': user.name, 'x-remote-user-display-name': user.displayName };
}

export interface IngressRequestOptions {
  user?: IngressUser | null;
  /** Source address (default TEST_PROXY_ADDRESS; '127.0.0.1' = not the proxy). */
  from?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface IngressResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  text(): string;
  json<T = unknown>(): T;
}

/** An HTTP request through the simulated ingress proxy. */
export function ingressRequest(url: string, opts: IngressRequestOptions = {}): Promise<IngressResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: opts.method ?? 'GET',
        localAddress: opts.from ?? TEST_PROXY_ADDRESS,
        headers: { ...ingressHeaders(opts.user ?? null), ...opts.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            text: () => body.toString('utf8'),
            json: <T>() => JSON.parse(body.toString('utf8')) as T,
          });
        });
      },
    );
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

export interface IngressSocket {
  ws: WebSocket;
  /** Every message received so far (parsed). The listener is attached before `open`, so nothing is missed. */
  messages: Record<string, unknown>[];
  /** Resolves with the first message (already received or future) matching `pred`. */
  next(pred: (m: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<Record<string, unknown>>;
  send(msg: unknown): void;
  /** Resolves on open; rejects if the upgrade is refused. */
  opened: Promise<void>;
  close(): void;
}

/** A websocket through the simulated ingress proxy. */
export function ingressSocket(url: string, opts: { user?: IngressUser | null; from?: string } = {}): IngressSocket {
  const ws = new WebSocket(url, { localAddress: opts.from ?? TEST_PROXY_ADDRESS, headers: ingressHeaders(opts.user ?? null) });
  const messages: Record<string, unknown>[] = [];
  const waiters: { pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void; from: number }[] = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw)) as Record<string, unknown>;
    messages.push(m);
    for (const w of [...waiters]) {
      if (w.pred(m)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(m);
      }
    }
  });
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
    ws.once('unexpected-response', (_req, res) => reject(new Error(`upgrade refused: ${res.statusCode}`)));
  });
  opened.catch(() => undefined);
  return {
    ws,
    messages,
    opened,
    next: (pred, timeoutMs = 3000) => {
      const found = messages.find(pred);
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve: (m: Record<string, unknown>) => (clearTimeout(t), resolve(m)), from: messages.length };
        const t = setTimeout(() => {
          waiters.splice(waiters.indexOf(w), 1);
          reject(new Error('timed out waiting for a message'));
        }, timeoutMs);
        waiters.push(w);
      });
    },
    send: (msg) => ws.send(JSON.stringify(msg)),
    close: () => ws.close(),
  };
}
