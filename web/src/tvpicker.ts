// The TV picker (two or more Jamfin TVs): the "ON <TV>" header of the desktop rail and of the On the TV page is a
// button that opens a small list of the TVs (name + off / on / playing). Picking one sends tv.select; the server
// stores the choice per HA user and pushes the new list + that TV's state, so play, the remote, the busy alert and the
// rail follow it. With one TV the header stays plain text.
import { esc } from './dom';
import { icons } from './icons';
import { menu } from './menu';
import type { TvSummary } from './types';
import { request, session } from './ws';

export const canPick = (): boolean => session.tvs.length >= 2;

const STATE: Record<TvSummary['state'], { label: string; dot: 'off' | 'on' | 'play' }> = {
  off: { label: 'Off', dot: 'off' },
  on: { label: 'On', dot: 'on' },
  playing: { label: 'Playing', dot: 'play' },
};

/** The header: `label` as a kicker; a picker button when there are TVs to pick from. */
export function pickerHtml(label: string, cls = ''): string {
  const kick = `<span class="kick${cls ? ` ${cls}` : ''}">${esc(label)}</span>`;
  if (!canPick()) return kick;
  return `<button type="button" class="tvpick" data-tvpick aria-haspopup="menu" aria-expanded="false" aria-label="${esc(`${label}. Pick the TV`)}">${kick}${icons.caret}</button>`;
}

/** A state line per TV (the current TV's own state when known: it is fresher than the list). */
function stateOf(t: TvSummary): { label: string; dot: 'off' | 'on' | 'play' } {
  if (!t.available) return { label: 'Unavailable', dot: 'off' };
  const st = STATE[t.state] ?? STATE.off;
  const cur = session.tv;
  if (cur && cur.id === t.id && cur.paused) return { label: 'Paused', dot: 'play' };
  return st;
}

function openPicker(b: HTMLElement) {
  const options = session.tvs.map((t) => {
    const st = stateOf(t);
    return { label: t.name, value: t.id, on: t.id === session.tvId, sub: st.label, dot: st.dot };
  });
  menu(
    b,
    [{ title: 'PLAY ON', options }],
    (tvId) => {
      if (tvId !== session.tvId) void request({ type: 'tv.select', tvId });
    },
    'tvmenu',
  );
}

// One delegated listener for every picker button (the rail and the page re-render their headers).
document.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-tvpick]');
  if (b) openPicker(b);
});
