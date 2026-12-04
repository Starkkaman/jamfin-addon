// Shell page: connects to /api/ws and prints the hello (the real web app arrives in tasks 5/6).
import type { ServerMessage } from './types.js';

const status = document.getElementById('status')!;
const out = document.getElementById('hello')!;

if (matchMedia('(prefers-color-scheme: light)').matches) document.documentElement.dataset.mode = 'day';

function connect(delay = 1000) {
  // Relative URL: works behind the HA ingress path and through Vite's dev proxy.
  const url = new URL('api/ws', location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.search = location.search; // dev: ?as=<HA user id>
  const ws = new WebSocket(url);
  // The listener is attached right away, before `open`: the hello is the first thing the server sends.
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data)) as ServerMessage;
    if (msg.type === 'hello') {
      status.textContent = `Hello, ${msg.user.name}`;
      out.textContent = JSON.stringify(msg, null, 2);
    }
  });
  ws.addEventListener('open', () => (status.textContent = 'Connected'));
  ws.addEventListener('close', () => {
    status.textContent = 'Reconnecting…';
    setTimeout(() => connect(Math.min(delay * 2, 15000)), delay);
  });
}

connect();
