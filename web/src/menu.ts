// A small popover menu anchored to a button: options as 44 px rows, Escape / outside tap closes, focus returns.
import { el } from './dom';

export interface MenuOption {
  label: string;
  value: string;
  on?: boolean;
  /** Second line under the label (e.g. a TV's state) and a state dot before it. */
  sub?: string;
  dot?: 'off' | 'on' | 'play';
}

let open: { box: HTMLElement; anchor: HTMLElement; close: () => void } | null = null;

export function closeMenu() {
  open?.close();
}

export function menu(anchor: HTMLElement, groups: { title?: string; options: MenuOption[] }[], onPick: (value: string) => void, cls = '') {
  if (open?.anchor === anchor) return closeMenu();
  closeMenu();
  const box = el('div', cls ? `menu ${cls}` : 'menu');
  box.setAttribute('role', 'menu');
  for (const g of groups) {
    if (g.title) box.append(el('span', 'kick menu-k', g.title));
    for (const o of g.options) {
      const b = el('button', 'menu-i');
      b.type = 'button';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(!!o.on));
      if (o.sub !== undefined || o.dot) {
        if (o.dot) {
          const d = el('i', `dot ${o.dot}`);
          d.setAttribute('aria-hidden', 'true');
          b.append(d);
        }
        const n = el('span', 'menu-n');
        n.textContent = o.label;
        const sub = el('span', 'menu-s');
        sub.textContent = o.sub ?? '';
        const t = el('span', 'menu-t');
        t.append(n, sub);
        b.append(t);
      } else b.textContent = o.label;
      b.dataset.value = o.value;
      b.onclick = () => {
        close();
        onPick(o.value);
      };
      box.append(b);
    }
  }
  document.body.append(box);
  const r = anchor.getBoundingClientRect();
  const w = Math.min(280, innerWidth - 16);
  box.style.width = `${w}px`;
  box.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
  const below = innerHeight - r.bottom;
  box.style.maxHeight = `${Math.max(200, Math.max(below, r.top) - 16)}px`;
  if (below >= Math.min(320, box.scrollHeight) || below > r.top) box.style.top = `${r.bottom + 4}px`;
  else box.style.bottom = `${innerHeight - r.top + 4}px`;
  anchor.setAttribute('aria-expanded', 'true');
  const onDoc = (e: Event) => {
    if (!box.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      close();
      anchor.focus();
    }
  };
  function close() {
    box.remove();
    anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onDoc, true);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('hashchange', close);
    if (open?.box === box) open = null;
  }
  document.addEventListener('pointerdown', onDoc, true);
  document.addEventListener('keydown', onKey);
  window.addEventListener('hashchange', close);
  open = { box, anchor, close };
  (box.querySelector<HTMLElement>('[aria-checked=true]') ?? box.querySelector<HTMLElement>('button'))?.focus();
}
