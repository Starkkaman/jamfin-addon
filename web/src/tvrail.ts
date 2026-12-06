// Desktop right rail (≥ 1024 px, via setTvRail): the compact remote. ON <TV> · AS <profile>, artwork, title,
// progress, −10 / play-pause / +30, Chapter / Audio / Subtitles rows that open pickers, the bias switch. Nothing
// playing: the TV's state, a link to the remote and the viewer's Continue watching (their own linked account's resume
// items, as on the library home; up to 6 rows: poster, title, progress, time left; row → detail, play key → the TV).
// (No movie night button here: it lives in the nav.)
import { api } from './api';
import { esc, sized } from './dom';
import { episodeCode, left } from './format';
import { icons } from './icons';
import { menu } from './menu';
import { playOnTv, syncButtons } from './play';
import { href } from './router';
import { biasLabel, chapterLine, clock, hasMedia, positionNow, quiet, send, switchHtml, titleOf } from './remote';
import { tvLine } from './shell';
import { pickerHtml } from './tvpicker';
import type { LibraryItem, TvState } from './types';
import { session } from './ws';

let slot: HTMLElement | null = null;
let timer = 0;

function art(t: TvState): string {
  const id = t.item?.id;
  const poster = sized(t.item?.poster, 320);
  // The backdrop fits the 16:9 frame; the poster is the fallback.
  if (id) return `<img class="tvr-art" src="art/${encodeURIComponent(id)}/Backdrop?w=640" alt="" data-fallback="${esc(poster ?? '')}">`;
  return poster ? `<img class="tvr-art poster" src="${esc(poster)}" alt="">` : '';
}

function head(t: TvState | null): string {
  const name = (t?.name ?? tvLine().name) || 'THE TV';
  const who = t?.activeProfile?.name ? ` · AS ${t.activeProfile.name}` : '';
  return pickerHtml(`ON ${name.toUpperCase()}${who.toUpperCase()}`);
}

const RESUME_MAX = 6;
/** Refetch the list when it is older than this (the server caches the home for 30 s). */
const RESUME_TTL_MS = 60_000;
let resume: { key: string; items: LibraryItem[]; at: number } | null = null;
let resumeLoading: string | null = null;
/** Something played since the list was fetched: progress moved. */
let resumeStale = false;

/** Whose list: only a viewer with their own linked account (a guest view shows nothing extra). */
const resumeKey = () => (session.account?.linked ? (session.account.jellyfinUserId ?? session.account.jellyfinName ?? 'me') : null);

function resumeRow(it: LibraryItem): string {
  const ep = it.type === 'episode' && it.seriesName;
  const title = ep ? it.seriesName! : it.name;
  const sub = ep ? [episodeCode(it), left(it)].filter(Boolean).join(' · ') : left(it);
  const img = sized(it.images.primary ?? it.images.thumb, 120);
  const pct = Math.min(100, Math.max(0, it.progress * 100)).toFixed(1);
  return `<div class="tvr-cw" data-id="${esc(it.id)}">
    <a href="${href('item', it.id)}" aria-label="${esc(ep ? `${title}, ${episodeCode(it)}` : title)}">
      <span class="tvr-cw-img">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ''}</span>
      <span class="tvr-cw-x"><span class="tvr-cw-t">${esc(title)}</span>${sub ? `<span class="tvr-cw-s">${esc(sub)}</span>` : ''}<span class="prog"><span style="width:${pct}%"></span></span></span>
    </a>
    <button type="button" class="iconb" data-play data-cw="${esc(it.id)}" aria-label="${esc(`Play ${title} on the TV`)}">${icons.play}</button>
  </div>`;
}

function drawResume(s: HTMLElement) {
  const box = s.querySelector<HTMLElement>('[data-p=resume]');
  if (!box) return;
  const key = resumeKey();
  const items = key && resume?.key === key ? resume.items.slice(0, RESUME_MAX) : [];
  const html = items.length
    ? `<section class="tvr-resume" data-testid="rail-resume" aria-label="Continue watching"><h2 class="kick">CONTINUE WATCHING</h2>${items.map(resumeRow).join('')}</section>`
    : '';
  // Unchanged: keep the buttons (one may be showing "Starting on…").
  if (box.dataset.html === html) return;
  box.dataset.html = html;
  box.innerHTML = html;
  syncButtons(box);
}

function loadResume(s: HTMLElement) {
  const key = resumeKey();
  drawResume(s);
  if (!key || resumeLoading === key) return;
  if (resume?.key === key && !resumeStale && Date.now() - resume.at < RESUME_TTL_MS) return;
  resumeLoading = key;
  resumeStale = false;
  api
    .home()
    .then((h) => (resume = { key, items: h.continueWatching.slice(0, RESUME_MAX), at: Date.now() }))
    .catch(() => (resume = { key, items: [], at: Date.now() }))
    .finally(() => {
      resumeLoading = null;
      if (slot && !hasMedia(session.tv)) drawResume(slot);
    });
}

function render(s: HTMLElement) {
  const t = session.tv;
  if (!hasMedia(t)) {
    const l = tvLine();
    const sig = `idle|${t?.name}|${l.state}|${session.tvs.length}`;
    if (s.dataset.sig !== sig) {
      s.dataset.sig = sig;
      s.innerHTML = `${head(t)}<p class="tvr-state"><i class="dot ${l.dot}" aria-hidden="true"></i>${esc(l.state)}</p><a class="btn" href="#/tv">Open the remote</a>
        <div data-p="resume"></div><p class="quiet" data-p="msg" role="status"></p>`;
    }
    loadResume(s);
    return;
  }
  resumeStale = true;
  const ch = t.chapter !== null ? t.chapters[t.chapter] : undefined;
  const sig = JSON.stringify(['p', session.tvs.length, t.name, t.activeProfile, t.item, t.playing, t.duration, ch, t.chapter, t.audio.current, t.subtitles.current, t.bias, t.chapters.length, t.audio.options.length, t.subtitles.options.length]);
  if (s.dataset.sig !== sig) {
    s.dataset.sig = sig;
    const b = t.bias;
    const row = (key: string, label: string, value: string, n: number) =>
      `<button type="button" class="tvr-row" data-pick="${key}" aria-haspopup="menu" ${n ? '' : 'disabled'}><span class="kick">${label}</span><span class="tvr-v">${esc(value || '–')}</span></button>`;
    s.innerHTML = `${head(t)}${art(t)}
      <span class="tvr-title">${esc(titleOf(t))}</span>
      <div class="tvr-prog"><span class="mono" data-p="pos"></span><span class="bar"><span data-p="fill"></span></span><span class="mono dim">${esc(clock(t.duration ?? 0))}</span></div>
      <div class="tvr-tr">
        <button type="button" class="tbtn mono" data-act="back" aria-label="Back 10 seconds">−10</button>
        <button type="button" class="tbtn pp" data-act="toggle" aria-label="${t.playing ? 'Pause' : 'Play'}">${t.playing ? icons.pause : icons.bigPlay}</button>
        <button type="button" class="tbtn mono" data-act="fwd" aria-label="Forward 30 seconds">+30</button>
      </div>
      <div class="tvr-rows">
        ${row('chapter', 'CHAPTER', ch ? chapterLine(t).replace(/^Ch /, '') : '', t.chapters.length)}
        ${row('audio', 'AUDIO', t.audio.current ?? '', t.audio.options.length)}
        ${row('subtitles', 'SUBTITLES', t.subtitles.current ?? '', t.subtitles.options.length)}
      </div>
      ${
        b?.available
          ? `<div class="tvr-bias"><span class="bias-t"><span class="kick">BIAS LIGHT</span><span>${esc(b.on ? biasLabel(b.mode) || 'On' : 'Off')}</span></span>${switchHtml(b.on, 'Bias light', 'data-act="bias"')}</div>`
          : ''
      }
      <p class="quiet" data-p="msg" role="status"></p>`;
    const img = s.querySelector<HTMLImageElement>('img[data-fallback]');
    if (img)
      img.onerror = () => {
        const f = img.dataset.fallback;
        img.removeAttribute('data-fallback');
        img.onerror = null;
        if (f) {
          img.src = f;
          img.classList.add('poster');
        } else img.remove();
      };
  }
  tick();
}

function tick() {
  const t = session.tv;
  if (!slot || !hasMedia(t)) return;
  const pos = positionNow(t);
  const p = slot.querySelector('[data-p=pos]');
  const f = slot.querySelector<HTMLElement>('[data-p=fill]');
  if (p) p.textContent = clock(pos);
  if (f) f.style.width = `${t.duration ? Math.min(100, (pos / t.duration) * 100).toFixed(2) : 0}%`;
}

async function playResume(b: HTMLButtonElement) {
  const msg = slot?.querySelector<HTMLElement>('[data-p=msg]');
  const r = await playOnTv(b.dataset.cw!, { button: b });
  if (!msg || !msg.isConnected) return;
  if (r.ok) quiet(msg, r.note, 'ok');
  else if (!r.busy) quiet(msg, r.message);
}

function onClick(e: MouseEvent) {
  const cw = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-cw]');
  if (cw) return void playResume(cw);
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act],[data-pick]');
  const t = session.tv;
  if (!b || !t || !slot) return;
  const msg = slot.querySelector<HTMLElement>('[data-p=msg]');
  const run = async (m: Parameters<typeof send>[0]) => {
    const err = await send(m);
    if (msg) quiet(msg, err);
  };
  const pos = positionNow(t);
  switch (b.dataset.act) {
    case 'back':
      return void run({ type: 'tv.seek', seconds: Math.max(0, pos - 10) });
    case 'fwd':
      return void run({ type: 'tv.seek', seconds: t.duration ? Math.min(t.duration - 1, pos + 30) : pos + 30 });
    case 'toggle':
      return void run({ type: 'tv.toggle' });
    case 'bias':
      return void run({ type: 'tv.bias', on: !t.bias?.on });
  }
  const pick = b.dataset.pick;
  if (pick === 'chapter') {
    menu(b, [{ title: 'CHAPTERS', options: t.chapters.map((c, i) => ({ label: `${clock(c.start)} · ${c.name}`, value: String(i), on: i === t.chapter })) }], (v) => void run({ type: 'tv.chapter', index: Number(v) }));
  } else if (pick === 'audio' || pick === 'subtitles') {
    const tr = pick === 'audio' ? t.audio : t.subtitles;
    menu(b, [{ title: pick.toUpperCase(), options: tr.options.map((o) => ({ label: o, value: o, on: o === tr.current })) }], (v) => void run({ type: pick === 'audio' ? 'tv.audio' : 'tv.subtitles', option: v }));
  }
}

/** The rail renderer for setTvRail (called on every TV / session change). */
export function tvRail(s: HTMLElement) {
  if (slot !== s) {
    slot = s;
    s.dataset.testid = 'tv-rail';
    s.addEventListener('click', onClick);
    clearInterval(timer);
    timer = window.setInterval(tick, 500);
  }
  render(s);
}
