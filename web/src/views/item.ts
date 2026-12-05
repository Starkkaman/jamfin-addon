// Film / show / season / episode / collection detail (#/item/:id): backdrop + logo or title, colour band, meta line,
// Resume at X / From start on the TV (busy alert flow in play.ts), trailer on this phone or on the TV, Mark watched,
// overview, "In this file", cast, similar; series → season tabs → episodes with progress and per-episode play;
// collections → their films.
import { api, apiMessage } from '../api';
import { errorState, loading, posterCard, row, section } from '../components';
import { el, esc, frag, sized } from '../dom';
import { clock, episodeCode, runtime } from '../format';
import { icons } from '../icons';
import { onPlayState, playOnTv, playState, showLine, syncButtons } from '../play';
import { hasMedia, positionNow } from '../remote';
import { href, type Route, type View } from '../router';
import { setTitle } from '../shell';
import type { LibraryDetail, LibraryItem, TvItem, TvState } from '../types';
import { onMessage, session } from '../ws';

function metaLine(d: LibraryDetail): string {
  const parts: string[] = [];
  if (d.type === 'episode') parts.push(episodeCode(d));
  if (d.year) parts.push(String(d.year));
  if (d.runtime) parts.push(runtime(d.runtime));
  if (d.rating) parts.push(d.rating);
  if (d.media?.video?.resolution) parts.push(d.media.video.resolution.toUpperCase());
  if (d.media?.video?.range && d.media.video.range !== 'SDR') parts.push(d.media.video.range.toUpperCase());
  if (d.communityRating) parts.push(`★ ${d.communityRating.toFixed(1)}`);
  if (d.type === 'series' && d.seasons) parts.push(`${d.seasons.length} SEASON${d.seasons.length === 1 ? '' : 'S'}`);
  return parts.join(' · ');
}

/** "In this file": audio, subtitles, chapters. */
function fileBlock(d: LibraryDetail): HTMLElement | null {
  if (!d.media && !d.chapters.length) return null;
  const lines: string[] = [];
  if (d.media?.video?.label) lines.push(`Video: ${d.media.video.label}`);
  if (d.media?.audio.length) lines.push(`Audio: ${d.media.audio.map((a) => a.label).join(', ')}`);
  const subs = d.media?.subtitles.length ? `Subtitles: ${d.media.subtitles.map((s) => s.label).join(', ')}` : 'No subtitles';
  lines.push(`${subs}${d.chapters.length ? ` · ${d.chapters.length} chapters` : ''}`);
  const b = el('div', 'infile');
  b.dataset.testid = 'in-file';
  for (const l of lines) b.append(el('p', '', esc(l)));
  return section('IN THIS FILE', b);
}

function castRow(d: LibraryDetail): HTMLElement | null {
  const people = d.people.filter((p) => p.kind === 'Actor' || !p.kind).slice(0, 12);
  const crew = d.people.filter((p) => p.kind === 'Director');
  if (!people.length && !crew.length) return null;
  const cards = [...crew, ...people].map((p) => {
    const img = sized(p.image, 160);
    return frag(`<div class="person"><span class="art p23">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : `<span class="noart">${esc((p.name[0] ?? '?').toUpperCase())}</span>`}</span>
      <span class="ct">${esc(p.name)}</span><span class="cm">${esc(p.kind === 'Director' ? 'DIRECTOR' : (p.role ?? '').toUpperCase())}</span></div>`);
  });
  return section('CAST', row(cards, 'people'));
}

export function itemView(r: Route): View {
  const id = r.arg;
  const root = el('div', 'detail');
  root.append(loading());
  const subs: (() => void)[] = [];

  const render = (d: LibraryDetail) => {
    root.replaceChildren();
    const backdrop = sized(d.images.backdrop ?? d.images.thumb ?? d.images.primary, 1280);
    const logo = sized(d.images.logo, 600);
    const titleText = d.type === 'episode' && d.seriesName ? d.seriesName : d.name;
    if (root.isConnected) setTitle(titleText);
    const hero = frag(`<div class="hero">${backdrop ? `<img class="bd" src="${esc(backdrop)}" alt="">` : ''}<span class="fade"></span>
      ${logo ? `<img class="logo" src="${esc(logo)}" alt="${esc(titleText)}">` : `<h2 class="htitle">${esc(titleText)}</h2>`}</div>`);
    const band = el('div', 'band');
    root.append(hero, band);
    const main = el('div', 'dmain');
    root.append(main);
    if (d.type === 'episode') main.append(frag(`<h2 class="eptitle">${esc(d.name)}</h2>`));
    main.append(frag(`<p class="kick meta" data-testid="meta">${esc(metaLine(d))}</p>`));

    // --- play on the TV; while the TV plays this, its live position and the remote instead
    const playTarget: LibraryItem | null = d.type === 'series' ? (d.nextUp ?? null) : ['movie', 'episode', 'video'].includes(d.type) ? d : null;
    const msg = el('p', 'quiet');
    msg.setAttribute('role', 'status');
    const hint = el('p', 'hint');
    const showMsg = (t: string, tone: 'ok' | 'err' = 'ok') => showLine(msg, t, tone);
    const play = async (target: LibraryItem, fromStart: boolean, btn?: HTMLButtonElement) => {
      showMsg('');
      const res = await playOnTv(target.id, { fromStart, ...(btn ? { button: btn } : {}) });
      if (res.ok) showMsg(res.note ? `Playing on the TV. ${res.note}` : 'Playing on the TV.');
      else if (!res.busy) showMsg(res.message, 'err');
    };
    const playBox = el('div', 'playbox');
    /** The TV state when it plays (or pauses on) this item, else null. */
    const onTv = (): (TvState & { item: TvItem }) | null => {
      const t = session.tv;
      if (!playTarget || !hasMedia(t) || !(t.playing || t.paused) || t.kind === 'trailer' || t.kind === 'preview') return null;
      return t.item.id === playTarget.id ? t : null;
    };
    /** Where the TV was in this item (the Resume label after it stops). */
    let lastPos: number | null = null;
    const renderPlay = () => {
      if (!playTarget) return;
      const t = onTv();
      if (t) lastPos = positionNow(t);
      else if (lastPos !== null) {
        if (lastPos > 0) playTarget.positionS = Math.floor(lastPos);
        lastPos = null;
      }
      const sig = t ? 'tv' : `play|${playTarget.positionS}`;
      if (playBox.dataset.sig !== sig) {
        playBox.dataset.sig = sig;
        if (t) {
          playBox.replaceChildren(
            frag(`<div class="nowtv"><p class="nowtv-t" data-testid="now-on-tv"></p><a class="btn accent big" href="#/tv">${icons.tv}<span>Open the remote</span></a></div>`),
          );
        } else {
          const resume = playTarget.positionS > 0 && !playTarget.watched;
          const label = d.type === 'series' ? `${resume ? 'Resume' : 'Play'} ${episodeCode(playTarget)}` : resume ? `Resume at ${clock(playTarget.positionS)}` : 'Play on the TV';
          const btns = frag(`<div class="playrow${resume ? '' : ' one'}">
            <button type="button" class="btn accent big" data-play data-testid="play">${icons.play}<span>${esc(label)}</span></button>
            ${resume ? `<button type="button" class="btn big" data-play data-testid="from-start">From start</button>` : ''}</div>`);
          const [b1, b2] = btns.querySelectorAll<HTMLButtonElement>('button');
          b1!.onclick = () => void play(playTarget, false, b1);
          if (b2) b2.onclick = () => void play(playTarget, true, b2);
          playBox.replaceChildren(btns);
          syncButtons(playBox);
        }
      }
      const line = playBox.querySelector('[data-testid=now-on-tv]');
      if (t && line) line.textContent = `${t.paused ? 'Paused' : 'Playing'} on ${t.name} · ${clock(positionNow(t))}`;
    };
    if (playTarget) {
      renderPlay();
      main.append(playBox, hint, msg);
      subs.push(onMessage((m) => (m.type === 'tv' || m.type === 'hello') && renderPlay()));
      const tick = window.setInterval(renderPlay, 1000);
      subs.push(() => clearInterval(tick));
    } else main.append(msg);
    const syncHint = () => {
      const s = playState();
      hint.className = s.busy ? 'hint warn' : 'hint';
      hint.textContent = s.busy ? 'Read the message at the top and tap Got it first.' : s.forceNext ? `Playing now stops ${s.stopping ? `${s.stopping}’s film` : 'what’s on the TV'}.` : '';
      hint.hidden = !hint.textContent;
    };
    syncHint();
    subs.push(onPlayState(syncHint));

    // --- trailer
    const local = d.trailers.local[0];
    const remote = d.trailers.remote[0];
    if (local || remote) {
      const tb = el('div', 'two');
      const phone = local
        ? frag(`<a class="btn" href="${href('trailer', d.id)}" data-testid="trailer-phone">${icons.phone}<span class="ph-only">On this phone</span><span class="dt-only">On this screen</span></a>`)
        : frag(`<a class="btn" href="${esc(remote!.url)}" target="_blank" rel="noopener noreferrer" data-testid="trailer-phone">${icons.ext}<span>Watch online</span></a>`);
      tb.append(phone);
      if (local) {
        const tv = frag(`<button type="button" class="btn" data-play data-testid="trailer-tv">${icons.tv}<span>On the TV</span></button>`) as HTMLButtonElement;
        tv.onclick = async () => {
          showMsg('');
          const res = await playOnTv(d.id, { trailer: true, button: tv });
          if (res.ok) showMsg('The trailer is playing on the TV.');
          else if (!res.busy) showMsg(res.message, 'err');
        };
        tb.append(tv);
      }
      main.append(section('TRAILER', tb));
    }

    // --- watched toggle
    if (['movie', 'episode', 'series', 'season', 'video'].includes(d.type)) {
      const w = frag(`<button type="button" class="btn toggle" aria-pressed="${d.watched}" data-testid="watched">${icons.tick}<span>${d.watched ? 'Watched' : 'Mark watched'}</span></button>`) as HTMLButtonElement;
      w.onclick = async () => {
        const want = w.getAttribute('aria-pressed') !== 'true';
        w.disabled = true;
        try {
          const res = await api.played(d.id, want);
          w.setAttribute('aria-pressed', String(res.watched));
          w.querySelector('span')!.textContent = res.watched ? 'Watched' : 'Mark watched';
        } catch (err) {
          showMsg(apiMessage(err), 'err');
        } finally {
          w.disabled = false;
        }
      };
      main.append(w);
    }

    if (d.overview) main.append(frag(`<p class="overview">${esc(d.overview)}</p>`));
    if (d.genres.length) main.append(frag(`<p class="kick">${esc(d.genres.join(' · ').toUpperCase())}</p>`));
    const file = fileBlock(d);
    if (file) main.append(file);

    // --- series: seasons → episodes; season: its episodes; collection: its films
    if (d.type === 'series' && d.seasons?.length) main.append(seasonsBlock(d, play));
    if (d.type === 'season' && d.episodes) main.append(section('EPISODES', episodeList(d.episodes, play)));
    if (d.type === 'boxset' && d.children?.length) {
      const g = el('div', 'grid');
      g.append(...d.children.map((c) => posterCard(c)));
      main.append(section(`${d.children.length} FILMS`, g));
    }
    const cast = castRow(d);
    if (cast) main.append(cast);
    if (d.similar?.length) main.append(section('MORE LIKE THIS', row(d.similar.map((s) => posterCard(s, { meta: false, width: 220 })), 'posters')));
    if (d.type === 'episode' && d.seriesId) main.append(frag(`<a class="btn" href="${href('item', d.seriesId)}">All episodes of ${esc(d.seriesName ?? 'the show')}</a>`));
    syncButtons(root);
  };

  const load = async () => {
    try {
      render(await api.item(id));
    } catch (err) {
      root.replaceChildren(errorState(err, () => void load()));
    }
  };
  void load();
  return {
    el: root,
    title: 'Jamfin',
    back: true,
    nav: 'library',
    dispose: () => subs.forEach((f) => f()),
  };
}

type PlayFn = (it: LibraryItem, fromStart: boolean, btn?: HTMLButtonElement) => Promise<void>;

function episodeList(eps: LibraryItem[], play: PlayFn): HTMLElement {
  const list = el('ol', 'eps');
  list.dataset.testid = 'episodes';
  for (const e of eps) {
    const img = sized(e.images.primary ?? e.images.thumb, 320);
    const li = frag(`<li class="ep">
      <a class="ep-main" href="${href('item', e.id)}">
        <span class="art p169">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ''}${e.progress > 0 && e.progress < 1 ? `<span class="prog"><span style="width:${(e.progress * 100).toFixed(1)}%"></span></span>` : ''}${e.watched ? `<span class="tick" role="img" aria-label="Watched">${icons.tick}</span>` : ''}</span>
        <span class="ep-t"><span class="ct">${esc(e.index != null ? `${e.index}. ${e.name}` : e.name)}</span><span class="cm">${esc([runtime(e.runtime), e.positionS > 0 && !e.watched ? `AT ${clock(e.positionS)}` : ''].filter(Boolean).join(' · '))}</span></span>
      </a>
      <button type="button" class="iconb ep-play" data-play aria-label="Play ${esc(e.name)} on the TV">${icons.play}</button>
    </li>`);
    const b = li.querySelector<HTMLButtonElement>('button')!;
    b.onclick = () => void play(e, false, b);
    list.append(li);
  }
  return list;
}

function seasonsBlock(d: LibraryDetail, play: PlayFn): HTMLElement {
  const seasons = d.seasons!;
  const box = el('div', 'seasons');
  const tabs = el('div', 'tabs scroll');
  tabs.setAttribute('role', 'tablist');
  const body = el('div', 'season-body');
  box.append(tabs, body);
  const start = d.nextUp?.seasonId ? Math.max(0, seasons.findIndex((s) => s.id === d.nextUp!.seasonId)) : 0;
  let gen = 0;
  const pick = async (i: number) => {
    const my = ++gen;
    for (const [j, t] of [...tabs.children].entries()) t.setAttribute('aria-selected', String(j === i));
    body.replaceChildren(loading());
    try {
      const s = await api.item(seasons[i]!.id);
      if (my !== gen) return;
      body.replaceChildren(episodeList(s.episodes ?? [], play));
      syncButtons(body);
    } catch (err) {
      if (my === gen) body.replaceChildren(errorState(err, () => void pick(i)));
    }
  };
  seasons.forEach((s, i) => {
    const t = el('button', '', esc(s.name));
    t.type = 'button';
    t.setAttribute('role', 'tab');
    t.onclick = () => void pick(i);
    tabs.append(t);
  });
  void pick(start);
  return section('SEASONS', box);
}
