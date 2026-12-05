// Trailer player (#/trailer/:itemId?t=<trailerId>): a <video> streaming api/trailer/<id> (relative; the server proxies
// it with Range), native controls + full screen, "Continue on the TV" (the TV plays the trailer), "Play the film"
// (on the TV, busy flow as on the film page), "More trailers" (this film's others, then similar films that have one).
// A film with only remote trailers gets a link that opens them in a new tab.
import { api, apiUrl } from '../api';
import { errorState, loading } from '../components';
import { el, esc, frag, sized } from '../dom';
import { clock } from '../format';
import { icons } from '../icons';
import { onPlayState, playOnTv, showLine, syncButtons } from '../play';
import { href, type Route, type View } from '../router';
import type { LibraryDetail } from '../types';

export function trailerView(r: Route): View {
  const itemId = r.arg;
  const root = el('div', 'trailer');
  root.append(loading());
  const subs: (() => void)[] = [];
  let video: HTMLVideoElement | null = null;

  const render = (d: LibraryDetail) => {
    const want = r.query.get('t');
    const tr = d.trailers.local.find((t) => t.id === want) ?? d.trailers.local[0];
    root.replaceChildren();
    root.append(frag(`<div class="th"><span class="kick">TRAILER · ON THIS ${innerWidth >= 1024 ? 'SCREEN' : 'PHONE'}</span><h2>${esc(d.name)}</h2></div>`));
    const backdrop = sized(d.images.backdrop ?? d.images.thumb, 1280);
    if (tr) {
      const stage = el('div', 'stage');
      video = el('video');
      video.controls = true;
      video.playsInline = true;
      video.preload = 'metadata';
      if (backdrop) video.poster = backdrop;
      video.src = apiUrl(`api/trailer/${encodeURIComponent(tr.id)}`);
      video.dataset.testid = 'trailer-video';
      stage.append(video);
      const bar = frag(`<div class="tbar"><span class="kick">${esc(tr.name.toUpperCase())}${tr.durationS ? ` · ${clock(tr.durationS)}` : ''}</span>
        <button type="button" class="iconb" aria-label="Full screen" data-testid="fullscreen">${icons.full}</button></div>`);
      bar.querySelector('button')!.onclick = () => {
        const v = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
        if (v.requestFullscreen) void v.requestFullscreen().catch(() => v.webkitEnterFullscreen?.());
        else v.webkitEnterFullscreen?.();
      };
      root.append(stage, bar);
    } else {
      const remote = d.trailers.remote[0];
      root.append(
        remote
          ? frag(`<div class="state"><p>This trailer streams from the web, not from your Jellyfin server.</p><a class="btn accent" href="${esc(remote.url)}" target="_blank" rel="noopener noreferrer">${icons.ext}<span>Open the trailer</span></a></div>`)
          : frag(`<div class="state"><p>There’s no trailer for this on the server.</p></div>`),
      );
    }

    const actions = el('div', 'tmain');
    const msg = el('p', 'quiet');
    msg.setAttribute('role', 'status');
    const two = el('div', 'two');
    if (tr) {
      const onTv = frag(`<button type="button" class="btn big" data-play data-testid="continue-tv">Continue on the TV</button>`) as HTMLButtonElement;
      onTv.onclick = async () => {
        showLine(msg, '');
        const res = await playOnTv(d.id, { trailer: true, button: onTv });
        if (res.ok) {
          video?.pause();
          showLine(msg, 'The trailer is playing on the TV.');
        } else if (!res.busy) showLine(msg, res.message, 'err');
      };
      two.append(onTv);
    }
    if (['movie', 'episode', 'video'].includes(d.type)) {
      const film = frag(`<button type="button" class="btn accent big" data-play data-testid="play-film">Play the film</button>`) as HTMLButtonElement;
      film.onclick = async () => {
        showLine(msg, '');
        const res = await playOnTv(d.id, { button: film });
        if (res.ok) {
          video?.pause();
          showLine(msg, res.note ? `Playing on the TV. ${res.note}` : 'Playing on the TV.');
        } else if (!res.busy) showLine(msg, res.message, 'err');
      };
      two.append(film);
    } else two.append(frag(`<a class="btn accent big" href="${href('item', d.id)}">Open ${esc(d.name)}</a>`));
    actions.append(two, msg);
    const more = el('div', 'more');
    actions.append(more);
    actions.append(frag(`<p class="note">Trailers stream from your Jellyfin server to this ${innerWidth >= 1024 ? 'screen' : 'phone'}. Nothing changes on the TV.</p>`));
    root.append(actions);
    syncButtons(root);
    void moreTrailers(d, tr?.id ?? null, more);
  };

  const load = async () => {
    try {
      render(await api.item(itemId));
    } catch (err) {
      root.replaceChildren(errorState(err, () => void load()));
    }
  };
  void load();
  subs.push(onPlayState(() => syncButtons(root)));
  return {
    el: root,
    title: 'Trailer',
    back: true,
    immersive: true,
    nav: 'library',
    update(nr) {
      // Another trailer of the same film: swap the source in place.
      if (nr.arg !== itemId) return false;
      r = nr;
      root.replaceChildren(loading());
      void load();
      return true;
    },
    dispose() {
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
      subs.forEach((f) => f());
    },
  };
}

async function moreTrailers(d: LibraryDetail, current: string | null, box: HTMLElement) {
  const rows: HTMLElement[] = [];
  const art = (u: string | undefined) => (u ? `<img src="${esc(sized(u, 120)!)}" alt="" loading="lazy">` : '<span></span>');
  for (const t of d.trailers.local) {
    if (t.id === current) continue;
    rows.push(frag(`<a class="mrow" href="${href('trailer', d.id, { t: t.id })}">${art(d.images.primary)}<span><span class="ct">${esc(t.name)}</span><span class="cm">TRAILER${t.durationS ? ` · ${clock(t.durationS)}` : ''}</span></span></a>`));
  }
  const similar = (d.similar ?? []).slice(0, 6);
  const details = await Promise.all(similar.map((s) => api.item(s.id).catch(() => null)));
  for (const s of details) {
    if (rows.length >= 4) break;
    const t = s?.trailers.local[0];
    if (!s || !t) continue;
    rows.push(frag(`<a class="mrow" href="${href('trailer', s.id)}">${art(s.images.primary)}<span><span class="ct">${esc(s.name)}</span><span class="cm">TRAILER${t.durationS ? ` · ${clock(t.durationS)}` : ''}</span></span></a>`));
  }
  if (!rows.length) return;
  const list = el('div', 'mlist');
  list.append(...rows);
  box.append(frag(`<h2 class="kick">MORE TRAILERS</h2>`), list);
}
