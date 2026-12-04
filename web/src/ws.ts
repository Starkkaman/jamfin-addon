// The websocket to the add-on (/api/ws, relative so it works under the HA ingress path): hello, TV state pushes,
// reconnect with backoff, and request() for commands (resolves with the server's `result`).
// Dev mode: the page's `?as=<HA user id>` is passed on (the server ignores it outside JAMFIN_DEV=1).
import type { AccountStatus, ClientMessage, Features, HelloUser, ServerMessage, TvState, TvSummary } from './types';

export interface ResultOk {
  ok: true;
  data?: unknown;
}
export interface ResultErr {
  ok: false;
  code: string;
  error: string;
  /** Busy refusals spread their details here (profileName, title, positionS). */
  [k: string]: unknown;
}
export type Result = ResultOk | ResultErr;

export interface Session {
  connected: boolean;
  user: HelloUser | null;
  /** From account.status after each hello (null until known). */
  account: AccountStatus | null;
  tvs: TvSummary[];
  tvId: string | null;
  tv: TvState | null;
  features: Features | null;
}

export const session: Session = { connected: false, user: null, account: null, tvs: [], tvId: null, tv: null, features: null };

type Listener = (m: ServerMessage | { type: 'status' }) => void;
const listeners = new Set<Listener>();
/** Called on every message (and on connect / disconnect as `{type: 'status'}`); returns an unsubscribe. */
export function onMessage(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const emit = (m: ServerMessage | { type: 'status' }) => {
  for (const fn of [...listeners]) fn(m);
};

let ws: WebSocket | null = null;
let delay = 500;
let nextId = 0;
const pending = new Map<string, { resolve: (r: Result) => void; timer: number }>();

export function wsUrl(): string {
  const url = new URL('api/ws', location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.hash = '';
  const as = new URLSearchParams(location.search).get('as');
  url.search = as ? `?as=${encodeURIComponent(as)}` : '';
  return url.toString();
}

export function connect() {
  const s = new WebSocket(wsUrl());
  ws = s;
  // Listener first: the hello can be the first frame after `open`.
  s.addEventListener('message', (ev) => {
    let m: ServerMessage;
    try {
      m = JSON.parse(String(ev.data)) as ServerMessage;
    } catch {
      return;
    }
    handle(m);
  });
  s.addEventListener('open', () => {
    delay = 500;
    session.connected = true;
    emit({ type: 'status' });
  });
  s.addEventListener('close', () => {
    if (ws !== s) return;
    session.connected = false;
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, code: 'disconnected', error: 'The connection to the add-on dropped.' });
      pending.delete(id);
    }
    emit({ type: 'status' });
    setTimeout(connect, delay);
    delay = Math.min(delay * 2, 15000);
  });
}

function handle(m: ServerMessage) {
  switch (m.type) {
    case 'hello':
      session.user = m.user;
      session.tvs = m.tvs;
      session.tvId = m.tvId;
      session.features = m.features;
      void request({ type: 'account.status' }).then((r) => {
        if (r.ok) {
          session.account = r.data as AccountStatus;
          emit({ type: 'status' });
        }
      });
      break;
    case 'tvs':
      session.tvs = m.tvs;
      session.tvId = m.tvId;
      if (!m.tvId) session.tv = null;
      break;
    case 'tv':
      if (!m.tvId || m.tvId === session.tvId || !session.tvId) session.tv = m.state;
      break;
    case 'result': {
      const p = pending.get(String(m.id));
      if (p) {
        clearTimeout(p.timer);
        pending.delete(String(m.id));
        const { type: _t, id: _i, ...rest } = m;
        p.resolve(rest as Result);
      }
      break;
    }
  }
  emit(m);
}

/** Re-read account.status (after linking / unlinking) and tell the shell. */
export async function refreshAccount(): Promise<void> {
  const r = await request({ type: 'account.status' });
  if (!r.ok) return;
  const st = r.data as AccountStatus;
  session.account = st;
  if (session.user) session.user = { ...session.user, linked: st.linked, jellyfinName: st.jellyfinName };
  emit({ type: 'status' });
}

/** Send a command with an id; resolves with the result (never rejects). */
export function request(msg: ClientMessage, timeoutMs = 40000): Promise<Result> {
  return new Promise((resolve) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      resolve({ ok: false, code: 'disconnected', error: 'Not connected to the add-on.' });
      return;
    }
    const id = `w${++nextId}`;
    const timer = window.setTimeout(() => {
      pending.delete(id);
      resolve({ ok: false, code: 'timeout', error: 'No answer from the add-on.' });
    }, timeoutMs);
    pending.set(id, { resolve, timer });
    ws.send(JSON.stringify({ ...msg, id }));
  });
}
