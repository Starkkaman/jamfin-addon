// Movie night game screens. bracket: on its first showing every pick flips over ("Picked by"), then the bracket;
// match: one screen for match / countdown / tie / reveal (sides, votes, "Results in 3", the result with counts,
// "Tied! Coin flip in 5" with the coin); champion: the winner, its path, Play on the TV + Open in Jellyfin for HA users
// (the only time the TV is asked to do anything), New night for the host. Host strip: Show now, End (Flip now on a
// tie). The guest page uses these same screens (night/core.ts nightHost: no trailers, no champion extras).
import { el, esc } from '../dom';
import type { NightEntryView, NightView } from '../types';
import { nightHost, nightSend, patch, reducedMotion, say, twoTap, type Screen } from './core';
import { art, artFallback, bracketHtml, entryOf, filmMeta, pickedBy, playerRow, themeName } from './parts';

/** The header block: the same three lines on every screen (no jump between phases). */
export const head = (nv: NightView, title: string, sub = '') =>
  `<span class="kick ink">MOVIE NIGHT · ${esc(themeName(nv.theme).toUpperCase())}</span><h2>${esc(title)}</h2><p class="sub">${sub ? esc(sub) : '&nbsp;'}</p>`;

function hostStrip(nv: NightView, extra = ''): string {
  if (!nv.me?.host) return '';
  return `<div class="mn-host" data-testid="night-host"><span class="kick">HOST</span>${extra}<button type="button" class="btn" data-act="show">Show now</button><button type="button" class="btn" data-act="end">End</button></div>`;
}

/** Host strip clicks + an error line; shared by the game screens. */
function wire(page: HTMLElement, msg: HTMLElement, more?: (b: HTMLButtonElement) => boolean) {
  page.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act],button[data-vote]');
    if (!b || (more && more(b))) return;
    const send = async (type: string) => {
      const err = await nightSend({ type });
      if (err) say(msg, err);
    };
    if (b.dataset.act === 'show') await send('night2.host.show');
    else if (b.dataset.act === 'flip') await send('night2.host.flip');
    else if (b.dataset.act === 'end') twoTap(b, () => void send('night2.host.end'));
  });
}

const statusLine = (nv: NightView, cd: string, wait = '') =>
  nv.paused ? 'Paused by the host' : nv.countdown ? `<span data-cd="${esc(cd)}" data-wait="${esc(wait)}"></span>` : nv.auto ? '' : 'Waiting for the host';

// ---------- bracket (with the picks reveal) ----------

export function bracketScreen(): Screen {
  const page = el('div', 'mn-screen');
  page.dataset.screen = 'bracket';
  page.innerHTML = `<div class="mn-head" data-s="head"></div><div class="mn-reveal" data-s="cards" data-testid="night-reveal"></div>
    <div class="mn-status" data-s="status" aria-live="polite"></div><div data-s="bracket"></div><div data-s="host"></div>
    <p class="quiet" data-p="msg" role="status"></p>`;
  const $ = (k: string) => page.querySelector<HTMLElement>(`[data-s=${k}]`)!;
  const msg = page.querySelector<HTMLElement>('[data-p=msg]')!;
  wire(page, msg);
  artFallback(page);
  const timers: number[] = [];
  let cardsBuilt = false;

  const buildCards = (nv: NightView) => {
    cardsBuilt = true;
    if (nv.introMs <= 0 || !nv.entries.length) return;
    $('cards').innerHTML = nv.entries
      .map((e) => `<div class="mn-flip" data-film="${esc(e.film.id)}"><div class="faces"><span class="face front art">${art(e.film, 240)}</span><span class="face back" aria-hidden="true">?</span></div>
        <div class="cap"><span class="ct">${esc(e.film.title)}</span><span class="mn-by">${esc(pickedBy(e))}</span></div></div>`)
      .join('');
    const cards = [...$('cards').children] as HTMLElement[];
    // One deliberate sweep: ≤ 80 ms between cards, the whole reveal ≤ 2.5 s; reduced motion = all at once.
    if (reducedMotion()) return cards.forEach((c) => c.classList.add('shown'));
    const step = cards.length > 1 ? Math.min(80, 1500 / (cards.length - 1)) : 0;
    cards.forEach((c, i) => timers.push(window.setTimeout(() => c.classList.add('shown'), 300 + i * step)));
  };

  return {
    kind: 'bracket',
    el: page,
    update(nv) {
      if (!cardsBuilt) buildCards(nv);
      const intro = nv.introMs > 0;
      const first = !(nv.bracket ?? []).some((r) => r.matches.some((m) => m.winner && m.a && m.b));
      patch($('head'), head(nv, intro ? 'The picks' : 'The bracket', intro ? 'Here’s what everyone picked.' : nv.match ? `Next: ${nv.match.round}, match ${nv.match.no} of ${nv.match.of}` : ''));
      patch($('status'), `<span class="big num">${statusLine(nv, `${first ? 'First' : 'Next'} matchup in {n}`, 'Revealing the picks…') || (intro ? 'Revealing the picks…' : 'Get ready')}</span>`);
      patch($('bracket'), nv.bracket ? `<span class="kick">BRACKET</span>${bracketHtml(nv, nv.bracket)}` : '');
      patch($('host'), hostStrip(nv));
    },
    dispose() {
      timers.forEach(clearTimeout);
    },
  };
}

// ---------- match / countdown / tie / reveal ----------

function side(nv: NightView, e: NightEntryView | null, k: 0 | 1): string {
  const f = e?.film ?? null;
  const res = nv.phase === 'reveal' ? nv.last : null;
  const win = res ? res.winner === f?.id : false;
  const lose = res ? res.loser === f?.id : false;
  const canVote = !!nv.me && (nv.phase === 'match' || nv.phase === 'countdown');
  const mine = nv.me?.vote === k;
  const label = res ? `${res.votes[k]} ${res.votes[k] === 1 ? 'vote' : 'votes'}` : mine ? 'Your vote' : 'Vote';
  return `<div class="mn-side${win ? ' win' : ''}${lose ? ' lose' : ''}" data-side="${k}">
    <span class="art p23">${art(f, 360)}</span>
    <span class="t">${esc(f?.title ?? '?')}</span>
    <span class="m">${esc(f ? filmMeta(f) : '')}</span>
    <span class="mn-by">${esc(pickedBy(e))}</span>
    <span class="acts">${f && nightHost.trailer ? `<a class="btn" href="${esc(nightHost.trailer(f.id))}" data-testid="trailer-${k ? 'b' : 'a'}">Trailer</a>` : ''}
    ${nv.me || res ? `<button type="button" class="btn mn-vote" data-vote="${k}" aria-pressed="${mine}" ${canVote ? '' : 'disabled'} aria-label="${esc(`${label}: ${f?.title ?? ''}`)}">${esc(label)}${mine && res ? '<small>YOUR VOTE</small>' : ''}</button>` : ''}</span>
  </div>`;
}

function coin(nv: NightView): string {
  const r = nv.phase === 'reveal' && nv.last?.how === 'coin' ? nv.last : null;
  const to = r && nv.match ? (r.winner === nv.match.a ? 'to-a' : 'to-b') : '';
  return `<div class="mn-coin" aria-hidden="true"><div class="c ${to}"><i class="a">A</i><i class="b">B</i></div></div>`;
}

function matchStatus(nv: NightView): string {
  const m = nv.match;
  if (!m) return '<span class="big">Getting the next matchup ready…</span>';
  const voted = `${m.voted} of ${m.voters} voted`;
  switch (nv.phase) {
    case 'countdown':
      return `<span class="big num">${statusLine(nv, 'Results in {n}') || 'Results coming'}</span><span class="dim">${voted}</span>`;
    case 'tie':
      return `${coin(nv)}<span class="big">${statusLine(nv, 'Tied! Coin flip in {n}') || 'Tied! A coin flip decides'}</span>`;
    case 'reveal': {
      const r = nv.last;
      const w = entryOf(nv, r?.winner)?.film.title ?? 'The winner';
      const how = !r ? '' : r.how === 'coin' ? 'wins the coin flip' : r.how === 'skip' ? 'goes through' : `wins ${Math.max(...r.votes)}–${Math.min(...r.votes)}`;
      const next = m.round === 'Final' ? 'The champion in {n}' : 'Next matchup in {n}';
      return `${r?.how === 'coin' ? coin(nv) : ''}<span class="big" data-testid="night-result">${esc(`${w} ${how}`)}</span><span class="dim num">${statusLine(nv, next)}</span>`;
    }
    default:
      return `<span class="big mn-count" data-testid="night-voted">${esc(voted)}</span><span class="dim">${nv.me ? (m.sudden ? 'Tied: vote again. You can change your vote until the countdown ends.' : 'You can change your vote until the countdown ends.') : 'You’re watching this one.'}</span>`;
  }
}

export function matchScreen(): Screen {
  const page = el('div', 'mn-screen');
  page.dataset.screen = 'match';
  page.innerHTML = `<div class="mn-head" data-s="head"></div><div class="mn-vs" data-s="vs"></div>
    <div class="mn-status" data-s="status" aria-live="polite"></div><div data-s="host"></div>
    <p class="quiet" data-p="msg" role="status"></p><div class="mn-box" data-s="players"></div>`;
  const $ = (k: string) => page.querySelector<HTMLElement>(`[data-s=${k}]`)!;
  const msg = page.querySelector<HTMLElement>('[data-p=msg]')!;
  let last: NightView | null = null;
  wire(page, msg, (b) => {
    if (b.dataset.vote === undefined) return false;
    const vote = Number(b.dataset.vote) as 0 | 1;
    // The vote shows at once; the server's view follows (or an error puts the last view back).
    if (last?.me) draw({ ...last, me: { ...last.me, vote } });
    void nightSend({ type: 'night2.vote', side: vote }).then((err) => {
      if (!err) return;
      say(msg, err);
      if (last) draw(last);
    });
    return true;
  });
  artFallback(page);
  const draw = (nv: NightView) => {
    const m = nv.match;
    patch($('head'), head(nv, m ? m.round : 'Head to head', m ? `Match ${m.no} of ${m.of}${m.sudden ? ' · revote' : ''}` : ''));
    patch($('vs'), m ? `${side(nv, entryOf(nv, m.a), 0)}<span class="mn-x">VS</span>${side(nv, entryOf(nv, m.b), 1)}` : '');
    patch($('status'), matchStatus(nv));
    patch($('host'), hostStrip(nv, nv.phase === 'tie' ? '<button type="button" class="btn" data-act="flip">Flip now</button>' : ''));
    patch($('players'), `<span class="kick">PLAYERS</span>${nv.players.map((p) => playerRow(p, nv, { votes: nv.phase === 'match' || nv.phase === 'countdown' })).join('')}`);
  };
  return {
    kind: 'match',
    el: page,
    update(nv) {
      last = nv;
      draw(nv);
    },
  };
}

// ---------- champion ----------

function path(nv: NightView, id: string): string {
  const rows: string[] = [];
  for (const r of nv.bracket ?? []) {
    const m = r.matches.find((x) => x.a === id || x.b === id);
    if (!m) continue;
    const opp = m.a === id ? m.b : m.a;
    const final = nv.last && nv.last.winner === id && r === nv.bracket![nv.bracket!.length - 1];
    const how = final ? (nv.last!.how === 'coin' ? 'coin flip' : `${Math.max(...nv.last!.votes)}–${Math.min(...nv.last!.votes)}`) : '';
    rows.push(`<li><span>${opp ? `Beat ${esc(entryOf(nv, opp)?.film.title ?? '?')}` : 'A bye'}${how ? ` <span class="dim">· ${esc(how)}</span>` : ''}</span><span class="r">${esc(r.name.toUpperCase())}</span></li>`);
  }
  return rows.join('');
}

export function championScreen(): Screen {
  const page = el('div', 'mn-screen');
  page.dataset.screen = 'champion';
  artFallback(page);
  const msg = el('p', 'quiet');
  let id = '';
  const extras = nightHost.champion?.() ?? null;
  page.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-act],a[data-act]');
    if (!b || !id) return;
    if (extras && (await extras.click(b, id, msg))) return;
    if (b.dataset.act === 'new' && b instanceof HTMLButtonElement) {
      twoTap(b, async () => {
        const err = (await nightSend({ type: 'night2.host.end' })) ?? (await nightSend({ type: 'night2.join', name: nightHost.myName().slice(0, 20) }));
        if (err) say(msg, err);
      });
    }
  });
  return {
    kind: 'champion',
    el: page,
    update(nv) {
      const c = nv.champion;
      if (!c) return;
      const sig = JSON.stringify([c.film.id, nv.me?.host, nv.bracket, nv.last]);
      if (page.dataset.sig === sig) return;
      page.dataset.sig = sig;
      id = c.film.id;
      page.innerHTML = `<div class="mn-head">${head(nv, 'Tonight’s film', `${nv.entries.length} films, one winner.`)}</div>
        <div class="mn-champ" data-testid="night-champion" data-film="${esc(c.film.id)}"><span class="art">${art(c.film, 600)}</span>
          <div class="mn-actions"><span class="kick ink">CHAMPION</span><h2>${esc(c.film.title)}</h2>
            <p class="dim">${esc(filmMeta(c.film))}</p><p>${esc(pickedBy(c))}</p>
            ${extras ? extras.html(c.film.id) : '<p class="mn-why">Enjoy the film!</p>'}
            <div class="mn-box"><span class="kick">THE PATH</span><ul class="mn-path">${path(nv, c.film.id)}</ul></div>
            ${nv.me?.host ? '<button type="button" class="btn" data-act="new" data-label="New night">New night</button>' : extras ? '<p class="mn-why">The host can start a new night.</p>' : ''}
          </div></div>`;
      page.querySelector('.mn-actions')!.append(msg);
      extras?.mount(page, id, msg);
    },
    dispose: () => extras?.dispose(),
  };
}
