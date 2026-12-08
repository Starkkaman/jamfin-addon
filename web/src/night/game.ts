// Movie night game screens. bracket: on its first showing every pick flips over ("Picked by"), then the bracket;
// match: one screen for match / countdown / tie / reveal (sides, votes, "Results in 3", the result with counts,
// "Tied! Coin flip in 5" with the coin); champion: the winner, its path, Play on the TV (the only time the TV is
// asked to do anything), New night for the host. Host strip: Show now, End (Flip now on a tie).
import { el, esc } from '../dom';
import { onPlayState, playOnTv, showLine, syncButtons } from '../play';
import { href } from '../router';
import type { NightEntryView, NightView } from '../types';
import { nightSend, patch, twoTap, type Screen } from '../views/night';
import { quiet } from '../remote';
import { art, bracketHtml, entryOf, filmMeta, pickedBy, playerRow, reducedMotion, themeName } from './parts';
import { session } from '../ws';

const head = (nv: NightView, title: string, sub = '') =>
  `<span class="kick ink">MOVIE NIGHT · ${esc(themeName(nv.theme).toUpperCase())}</span><h2>${esc(title)}</h2>${sub ? `<p class="sub">${esc(sub)}</p>` : ''}`;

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
      if (err) quiet(msg, err);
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
    const span = Math.max(1200, nv.introMs - 1600);
    const step = Math.min(900, Math.max(250, span / cards.length));
    cards.forEach((c, i) => timers.push(window.setTimeout(() => c.classList.add('shown'), (reducedMotion() ? 200 : 500) + i * step)));
  };

  return {
    kind: 'bracket',
    el: page,
    update(nv) {
      if (!cardsBuilt) buildCards(nv);
      const intro = nv.introMs > 0;
      const first = !(nv.bracket ?? []).some((r) => r.matches.some((m) => m.winner && m.a && m.b));
      patch($('head'), head(nv, intro ? 'The picks' : 'The bracket', intro ? 'Here’s what everyone picked.' : nv.match ? `Next: ${nv.match.round}, match ${nv.match.no} of ${nv.match.of}` : ''));
      patch($('status'), `<span class="big">${statusLine(nv, `${first ? 'First' : 'Next'} matchup in {n}`, 'Revealing the picks…') || (intro ? 'Revealing the picks…' : 'Get ready')}</span>`);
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
    <span class="acts">${f ? `<a class="btn" href="${href('trailer', f.id)}" data-testid="trailer-${k ? 'b' : 'a'}">Trailer</a>` : ''}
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
      return `${r?.how === 'coin' ? coin(nv) : ''}<span class="big" data-testid="night-result">${esc(`${w} ${how}`)}</span><span class="dim">${statusLine(nv, next)}</span>`;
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
  wire(page, msg, (b) => {
    if (b.dataset.vote === undefined) return false;
    void nightSend({ type: 'night2.vote', side: Number(b.dataset.vote) as 0 | 1 }).then((err) => err && quiet(msg, err));
    return true;
  });
  return {
    kind: 'match',
    el: page,
    update(nv) {
      const m = nv.match;
      patch($('head'), head(nv, m ? m.round : 'Head to head', m ? `Match ${m.no} of ${m.of}${m.sudden ? ' · revote' : ''}` : ''));
      patch($('vs'), m ? `${side(nv, entryOf(nv, m.a), 0)}<span class="mn-x">VS</span>${side(nv, entryOf(nv, m.b), 1)}` : '');
      patch($('status'), matchStatus(nv));
      patch($('host'), hostStrip(nv, nv.phase === 'tie' ? '<button type="button" class="btn" data-act="flip">Flip now</button>' : ''));
      patch($('players'), `<span class="kick">PLAYERS</span>${nv.players.map((p) => playerRow(p, nv, { votes: nv.phase === 'match' || nv.phase === 'countdown' })).join('')}`);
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
  const msg = el('p', 'quiet');
  let id = '';
  const offPlay = onPlayState(() => syncButtons(page));
  page.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
    if (!b) return;
    if (b.dataset.act === 'play' && id) {
      const o = await playOnTv(id, { button: b });
      showLine(msg, o.ok ? (o.note ? `Playing on the TV. ${o.note}` : 'Playing on the TV.') : o.busy ? null : o.message, o.ok ? 'ok' : 'err');
    } else if (b.dataset.act === 'new') {
      twoTap(b, async () => {
        const err = (await nightSend({ type: 'night2.host.end' })) ?? (await nightSend({ type: 'night2.join', name: session.user?.name.slice(0, 20) }));
        if (err) quiet(msg, err);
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
      page.innerHTML = `<div class="mn-head">${head(nv, 'Tonight’s film')}</div>
        <div class="mn-champ" data-testid="night-champion"><span class="art">${art(c.film, 600)}</span>
          <div class="mn-actions"><span class="kick ink">CHAMPION</span><h2>${esc(c.film.title)}</h2>
            <p class="dim">${esc(filmMeta(c.film))}</p><p>${esc(pickedBy(c))}</p>
            <button type="button" class="btn big gold" data-act="play" data-play data-testid="night-play">Play on the TV</button>
            <div class="mn-box"><span class="kick">THE PATH</span><ul class="mn-path">${path(nv, c.film.id)}</ul></div>
            ${nv.me?.host ? '<button type="button" class="btn" data-act="new" data-label="New night">New night</button>' : '<p class="mn-why">The host can start a new night.</p>'}
          </div></div>`;
      page.querySelector('.mn-actions')!.append(msg);
      syncButtons(page);
    },
    dispose: offPlay,
  };
}
