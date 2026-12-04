// Day / night: `data-mode` on <html>. Auto follows prefers-color-scheme; the setting (auto | day | night) is kept
// in localStorage (per browser). themeControl() is the segmented control the Accounts screen shows.
import { el } from './dom';

export type ThemePref = 'auto' | 'day' | 'night';
const KEY = 'jamfin.theme';
const mq = matchMedia('(prefers-color-scheme: light)');

export function themePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'day' || v === 'night') return v;
  } catch {
    /* storage blocked */
  }
  return 'auto';
}

export function applyTheme() {
  const p = themePref();
  document.documentElement.dataset.mode = p === 'auto' ? (mq.matches ? 'day' : 'night') : p;
}

export function setThemePref(p: ThemePref) {
  try {
    if (p === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, p);
  } catch {
    /* storage blocked */
  }
  applyTheme();
}

export function initTheme() {
  applyTheme();
  mq.addEventListener('change', applyTheme);
}

/** Auto / Day / Night segmented control. */
export function themeControl(): HTMLElement {
  const box = el('div', 'seg');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', 'Theme');
  const render = () => {
    const cur = themePref();
    box.replaceChildren(
      ...(['auto', 'day', 'night'] as const).map((p) => {
        const b = el('button', '', p === 'auto' ? 'Auto' : p === 'day' ? 'Day' : 'Night');
        b.type = 'button';
        b.dataset.theme = p;
        b.setAttribute('aria-pressed', String(cur === p));
        b.onclick = () => {
          setThemePref(p);
          render();
        };
        return b;
      }),
    );
  };
  render();
  return box;
}
