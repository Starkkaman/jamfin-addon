// #/night Movie night (gold accent). No night running: the setup (theme, films per player, max rating, max length,
// unwatched only, who's home) → "Open the lobby on <TV>" (night.start). A night running: its live phase from the
// TV's state (lobby, reveal, match / countdown / tie, bracket, champion) with the host keys (night.control; shown
// to admins and the host only). "Join on this phone" asks night.join and opens the join URL in a new tab: the URL
// is never put in the page, never stored.
import { el, esc, sized } from '../dom';
import { menu } from '../menu';
import { playOnTv } from '../play';
import { quiet, switchHtml } from '../remote';
import type { View } from '../router';
import { avatarColour } from '../shell';
import type { AccountList, NightFilm, NightJoin, NightPlayer, TvState } from '../types';
import { onMessage, request, session } from '../ws';

const RATINGS = ['any', 'G', 'PG', 'PG-13', 'R', 'NC-17'];
/** [maxMinutes (0 = any), menu label, value shown]. */
const LENGTHS: [number, string, string][] = [
  [0, 'Any', 'ANY'],
  [90, 'Up to 1 h 30 min', '1H 30M'],
  [120, 'Up to 2 h', '2H'],
  [150, 'Up to 2 h 30 min', '2H 30M'],
  [180, 'Up to 3 h', '3H'],
];
/** When the TV lists no themes: presets + free text. */
const PRESETS = ['Comfort films', 'Feel-good', 'Family', 'Classics', 'Something new'];

const NIGHT_MESSAGES: Record<string, string> = {
  forbidden: 'Only the host or an admin can run the movie night.',
  no_lobby: 'No movie night is open to join.',
  not_in_foreground: 'Jamfin isn’t open on the TV. Open it on the TV and try again.',
  offline: 'The TV is off or Jamfin isn’t running.',
  no_tv: 'No Jamfin TV found in Home Assistant.',
  disconnected: 'Not connected to the add-on. Try again in a moment.',
};
const nightError = (code: string, error: string) => NIGHT_MESSAGES[code] ?? (error || 'The TV couldn’t do that.');

interface Setup {
  theme: string | null;
  free: string;
  picks: number;
  rating: string;
  minutes: number;
  unwatched: boolean;
}
const setup: Setup = { theme: null, free: '', picks: 2, rating: 'any', minutes: 0, unwatched: false };
/** TV id where this browser opened the current night (it hosts; memory only). */
let hostedHere: string | null = null;

const initial = (s: string) => esc((s.trim()[0] ?? '?').toUpperCase());
const mmss = (ms: number) => {
  const t = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

function mayHost(tv: TvState): boolean {
  const u = session.user;
  if (!u) return false;
  if (u.isAdmin || hostedHere === tv.id) return true;
  return !!(tv.night.host && u.jellyfinName && tv.night.host === u.jellyfinName);
}

export function nightView(): View {
  const root = el('div', 'nightv');
  let people: { name: string; note: string; id: string }[] | null = null;
  let phaseSig = '';

  const loadPeople = async () => {
    const u = session.user;
    if (!u) return;
    const own = { id: u.id, name: u.name, note: 'You · host' };
    if (!u.isAdmin) {
      people = [own];
    } else {
      const r = await request({ type: 'account.list' });
      if (r.ok) {
        const list = r.data as AccountList;
        people = [own, ...list.users.filter((x) => x.id !== u.id).map((x) => ({ id: x.id, name: x.name, note: x.linked ? 'Home · linked' : 'Home · not linked' }))];
      } else people = [own];
    }
    if (!session.tv || session.tv.night.phase === 'idle') render(true);
  };

  const render = (force = false) => {
    const tv = session.tv;
    const live = !!tv && tv.night.phase !== 'idle';
    if (!live) {
      if (tv && hostedHere === tv.id) hostedHere = null;
      const sig = JSON.stringify(['setup', tv?.id, tv?.name, tv?.night.themes, session.tvs.length]);
      if (!force && phaseSig === sig) return;
      phaseSig = sig;
      root.replaceChildren(setupPage(tv, people));
      return;
    }
    const sig = JSON.stringify([tv.night, mayHost(tv), tv.name]);
    if (!force && sig === phaseSig) return;
    phaseSig = sig;
    root.replaceChildren(livePage(tv));
    tickCountdown();
  };

  const tickCountdown = () => {
    const c = root.querySelector<HTMLElement>('[data-ends]');
    if (c) c.textContent = mmss(Date.parse(c.dataset.ends!) - Date.now());
  };

  const off = onMessage((m) => {
    if (m.type === 'hello') void loadPeople();
    if (m.type === 'tv' || m.type === 'tvs' || m.type === 'hello' || m.type === 'status') render();
  });
  const timer = window.setInterval(tickCountdown, 250);
  render(true);
  void loadPeople();
  return {
    el: root,
    title: 'Movie night',
    nav: 'night',
    dispose() {
      off();
      clearInterval(timer);
    },
  };
}

// ---------- setup ----------

function setupPage(tv: TvState | null, people: { name: string; note: string; id: string }[] | null): HTMLElement {
  const page = el('div', 'nset');
  const themes = tv?.night.themes ?? [];
  const tvName = tv?.name ?? session.tvs.find((t) => t.id === session.tvId)?.name ?? null;
  page.innerHTML = `
    <div class="ncard">
      <span class="kick gold">THE BRACKET GAME</span>
      <p>Everyone secretly picks films on their phone, they face off head to head, and the last one standing plays.</p>
    </div>
    <section class="nsec"><h2 class="kick">THEME</h2><div class="nthemes" data-p="themes"></div></section>
    <div class="nbox">
      <div class="nrow"><span>Films per player</span><span class="stepper">
        <button type="button" class="sbtn" data-act="fewer" aria-label="Fewer">−</button><span class="sval" data-p="picks" aria-live="polite"></span><button type="button" class="sbtn" data-act="more" aria-label="More">+</button>
      </span></div>
      <button type="button" class="nrow nopt" data-act="rating" aria-haspopup="menu"><span>Max age rating</span><span class="nval" data-p="rating"></span></button>
      <button type="button" class="nrow nopt" data-act="length" aria-haspopup="menu"><span>Max length</span><span class="nval" data-p="length"></span></button>
      <div class="nrow nopt"><span>Unwatched only</span><span data-p="unwatched"></span></div>
    </div>
    <div class="nbox">
      <h2 class="kick nbox-h">WHO’S HOME · JOIN FROM THEIR OWN PHONE</h2>
      <div data-p="people"></div>
    </div>
    <p class="quiet" data-p="msg" role="status"></p>
    <button type="button" class="btn big gold" data-act="start" ${tv ? '' : 'disabled'}>${esc(tvName ? `Open the lobby on ${tvName}` : 'No Jamfin TV found')}</button>
    <p class="note">Each person taps Join in their own Jamfin panel: name and colour come from their Home Assistant account, no QR scan. Guests can still scan the code on the TV.</p>`;
  const $ = (k: string) => page.querySelector<HTMLElement>(`[data-p=${k}]`)!;

  const renderThemes = () => {
    const opts: (string | null)[] = [null, ...(themes.length ? themes : PRESETS)];
    if (themes.length && setup.theme && !themes.includes(setup.theme)) setup.theme = null;
    $('themes').innerHTML =
      opts.map((t) => `<button type="button" class="chipbtn" data-theme-pick="${esc(t ?? '')}" aria-pressed="${t === setup.theme && !setup.free}">${esc(t ?? 'Anything')}</button>`).join('') +
      (themes.length ? '' : `<label class="sbox ntext"><span class="sr">Or type a theme</span><input type="text" maxlength="80" placeholder="Or type a theme" data-p="free" value="${esc(setup.free)}"></label>`);
  };
  const renderOpts = () => {
    $('picks').textContent = String(setup.picks);
    page.querySelector<HTMLButtonElement>('[data-act=fewer]')!.disabled = setup.picks <= 1;
    page.querySelector<HTMLButtonElement>('[data-act=more]')!.disabled = setup.picks >= 5;
    $('rating').textContent = setup.rating === 'any' ? 'ANY' : setup.rating;
    $('length').textContent = LENGTHS.find((l) => l[0] === setup.minutes)?.[2] ?? 'ANY';
    $('unwatched').innerHTML = switchHtml(setup.unwatched, 'Unwatched only', 'data-act="unwatched"');
  };
  const you = session.user;
  const list = people ?? (you ? [{ id: you.id, name: you.name, note: 'You · host' }] : []);
  $('people').innerHTML = list.map((p) => `<div class="person-row"><i class="av" style="background:${avatarColour(p.id)}" aria-hidden="true">${initial(p.name)}</i><span class="pr-name">${esc(p.name)}</span><span class="pr-note">${esc(p.note)}</span></div>`).join('');
  renderThemes();
  renderOpts();

  page.addEventListener('input', (e) => {
    const i = e.target as HTMLInputElement;
    if (i.dataset.p === 'free') {
      setup.free = i.value;
      for (const b of page.querySelectorAll('[data-theme-pick]')) b.setAttribute('aria-pressed', String(!setup.free.trim() && (b as HTMLElement).dataset.themePick === (setup.theme ?? '')));
    }
  });
  page.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act],[data-theme-pick]');
    if (!b) return;
    if (b.dataset.themePick !== undefined) {
      setup.theme = b.dataset.themePick || null;
      setup.free = '';
      renderThemes();
      return;
    }
    switch (b.dataset.act) {
      case 'fewer':
        setup.picks = Math.max(1, setup.picks - 1);
        return renderOpts();
      case 'more':
        setup.picks = Math.min(5, setup.picks + 1);
        return renderOpts();
      case 'unwatched':
        setup.unwatched = !setup.unwatched;
        return renderOpts();
      case 'rating':
        return menu(b, [{ title: 'MAX AGE RATING', options: RATINGS.map((r) => ({ label: r === 'any' ? 'Any' : r, value: r, on: r === setup.rating })) }], (v) => {
          setup.rating = v;
          renderOpts();
        });
      case 'length':
        return menu(b, [{ title: 'MAX LENGTH', options: LENGTHS.map(([m, l]) => ({ label: l, value: String(m), on: m === setup.minutes })) }], (v) => {
          setup.minutes = Number(v);
          renderOpts();
        });
      case 'start':
        return void start(b);
    }
  });

  const start = async (b: HTMLButtonElement) => {
    const tvNow = session.tv;
    if (!tvNow) return;
    const free = setup.free.trim();
    b.disabled = true;
    // Starting a night may power the TV on and open Jamfin first: wait as long as for a play.
    const r = await request({
      type: 'night.start',
      theme: free || setup.theme,
      picksPerPlayer: setup.picks,
      maxRating: setup.rating === 'any' ? null : setup.rating,
      maxMinutes: setup.minutes || null,
      unwatchedOnly: setup.unwatched,
    }, 70_000);
    b.disabled = false;
    if (r.ok) hostedHere = tvNow.id;
    else quiet($('msg'), nightError(r.code, r.error));
  };
  return page;
}

// ---------- live ----------

const PHASE_TITLE: Record<string, string> = {
  lobby: 'The lobby is open',
  reveal: 'Revealing the films',
  match: 'Head to head',
  countdown: 'Head to head',
  tie: 'It’s a tie',
  bracket: 'The bracket',
  champion: 'Tonight’s film',
};

function poster(f: NightFilm | null, w = 240): string {
  const img = sized(f?.poster, w);
  return img ? `<img src="${esc(img)}" alt="">` : `<span class="noart">${esc(f?.title ?? '?')}</span>`;
}

function playerRow(p: NightPlayer): string {
  const done = p.of > 0 && p.picked >= p.of;
  const prog = p.of ? `${done ? '✓ ' : ''}${p.picked}/${p.of}` : '';
  const face = p.emoji ? esc(p.emoji) : initial(p.name);
  return `<div class="person-row${p.away ? ' away' : ''}"><i class="av" style="background:${esc(p.colour ?? '#a29d8f')}" aria-hidden="true">${face}</i><span class="pr-name">${esc(p.name)}${p.host ? ' <span class="tag">HOST</span>' : ''}</span><span class="pr-note${done ? ' ok' : ''}">${esc(p.away ? 'away' : prog)}</span></div>`;
}

function livePage(tv: TvState): HTMLElement {
  const n = tv.night;
  const page = el('div', `nlive phase-${n.phase.replace(/[^a-z_]/g, '')}`);
  const host = mayHost(tv);
  const round = n.round ? [n.round.name ?? (n.round.number ? `Round ${n.round.number}` : ''), n.round.match && n.round.matches ? `match ${n.round.match} of ${n.round.matches}` : ''].filter(Boolean).join(' · ') : '';
  const keys: [string, string][] = [];
  let body = '';
  const m = n.matchup;
  switch (n.phase) {
    case 'lobby': {
      const ready = n.players.filter((p) => p.of > 0 && p.picked >= p.of).length;
      body = `<p class="nlead">${n.players.length ? `${ready} of ${n.players.length} ready` : 'Waiting for players'}</p>
        <div class="nbox">${n.players.map(playerRow).join('') || '<p class="lrow-empty">Nobody has joined yet.</p>'}</div>
        ${n.joinable ? '<button type="button" class="btn big gold" data-act="join">Join on this phone</button>' : ''}
        <p class="note">Pick your films on your phone. Guests can scan the code on the TV.</p>`;
      keys.push(['reveal', 'Reveal'], ['end', 'End']);
      break;
    }
    case 'champion': {
      const c = n.champion;
      const score = m && m.votesA !== null && m.votesB !== null ? (m.winner === 'b' ? `${m.votesB}–${m.votesA}` : `${m.votesA}–${m.votesB}`) : null;
      body = `<div class="champ"><span class="art p23">${poster(c, 360)}</span>
          <div class="champ-t"><span class="kick gold">CHAMPION</span><h2>${esc(c?.title ?? 'The winner')}</h2>
          <p class="dim">${score ? `won the final ${esc(score)}` : 'won the final'}${m?.coinFlip ? ' on a coin flip' : ''}</p></div></div>
          ${c?.id ? `<button type="button" class="btn big gold" data-act="play" data-play>Play it on the TV</button>` : ''}`;
      keys.push(['end', 'End']);
      break;
    }
    default: {
      // reveal / match / countdown / tie / bracket (and anything newer): the matchup when there is one.
      const side = (k: 'a' | 'b') => {
        const f = m?.[k] ?? null;
        const votes = k === 'a' ? m?.votesA : m?.votesB;
        const win = m?.winner === k;
        return `<div class="side${win ? ' win' : ''}" data-side="${k}"><span class="art p23">${poster(f)}</span>
          <span class="ct">${esc(f?.title ?? '?')}</span>
          <span class="cm">${votes !== null && votes !== undefined ? `${votes} VOTE${votes === 1 ? '' : 'S'}` : f?.year ? String(f.year) : ''}${win ? ' · WINNER' : ''}</span>
          <button type="button" class="btn" data-act="trailer" data-side="${k}">Trailer</button></div>`;
      };
      const cd = n.countdown ? `<span class="cdown"><span class="kick">${esc((n.countdown.kind ?? 'vote') === 'vote' ? 'VOTING ENDS IN' : 'NEXT IN')}</span><span class="mono big" data-ends="${esc(n.countdown.endsAt)}"></span></span>` : '';
      const tie = n.phase === 'tie' || m?.coinFlip ? `<p class="nlead gold">${n.phase === 'tie' ? 'Tie: a coin flip decides.' : 'Decided by a coin flip.'}</p>` : '';
      body = `${m ? `<div class="vs">${side('a')}<span class="vs-x kick">VS</span>${side('b')}</div>` : '<p class="nlead">Getting the next match ready…</p>'}
        ${cd}${tie}
        ${m ? `<p class="dim voters">${m.voted.length ? `Voted: ${esc(m.voted.join(', '))}` : 'Nobody has voted yet.'}</p>` : ''}
        ${n.phase === 'bracket' && n.players.length ? `<div class="nbox">${n.players.map(playerRow).join('')}</div>` : ''}`;
      keys.push(['show_now', 'Show now'], ['revote', 'Revote']);
      if (n.phase === 'tie') keys.push(['flip_now', 'Flip the coin']);
      keys.push([n.autoAdvance === false ? 'resume' : 'pause', n.autoAdvance === false ? 'Resume' : 'Pause'], ['end', 'End']);
    }
  }
  page.innerHTML = `<div class="ncard">
      <span class="kick gold">MOVIE NIGHT · ${esc((n.theme ?? 'Anything').toUpperCase())}</span>
      <h2>${esc(PHASE_TITLE[n.phase] ?? n.phase)}</h2>
      ${round ? `<p class="dim">${esc(round)}</p>` : ''}
    </div>
    ${body}
    ${host ? `<div class="hostkeys" data-testid="host-keys"><span class="kick">HOST</span><div class="hk">${keys.map(([c, l]) => `<button type="button" class="btn" data-control="${c}">${esc(l)}</button>`).join('')}</div></div>` : ''}
    <p class="quiet" data-p="msg" role="status"></p>`;
  const msg = page.querySelector<HTMLElement>('[data-p=msg]')!;

  page.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act],[data-control]');
    if (!b) return;
    if (b.dataset.control) {
      b.disabled = true;
      const r = await request({ type: 'night.control', command: b.dataset.control as 'end' });
      b.disabled = false;
      if (!r.ok) quiet(msg, nightError(r.code, r.error));
      return;
    }
    switch (b.dataset.act) {
      case 'trailer': {
        const r = await request({ type: 'night.trailer', side: b.dataset.side as 'a' | 'b' });
        quiet(msg, r.ok ? 'The trailer plays on the TV.' : nightError(r.code, r.error), r.ok ? 'ok' : 'err');
        return;
      }
      case 'join':
        return void join(msg);
      case 'play': {
        const id = tv.night.champion?.id;
        if (!id) return;
        const o = await playOnTv(id, { button: b });
        quiet(msg, o.ok ? (o.note ? `Playing on the TV. ${o.note}` : 'Playing on the TV.') : o.busy ? null : o.message, o.ok ? 'ok' : 'err');
        return;
      }
    }
  });
  return page;
}

/**
 * Join from this phone: the tab opens inside the tap (pop-up blockers), then goes to the join URL once the server
 * answers. The URL is only handed to the new tab: never written into the page or kept.
 */
async function join(msg: HTMLElement) {
  const w = window.open('', '_blank');
  const r = await request({ type: 'night.join' });
  if (!r.ok) {
    w?.close();
    quiet(msg, nightError(r.code, r.error));
    return;
  }
  if (!w) {
    quiet(msg, 'Your browser blocked the new tab. Allow pop-ups for this page and tap Join again.');
    return;
  }
  w.opener = null;
  w.location.href = (r.data as NightJoin).joinUrl;
  quiet(msg, 'The join page opened in a new tab.', 'ok');
}
