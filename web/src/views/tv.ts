// #/tv "On the TV": the remote for what Jamfin plays. Header (poster, PLAYING · AS <profile> / PAUSED, title,
// chapter), readout timecode (extrapolated while playing) + time left, a chapter-tick scrubber (drag, tv.seek on
// release), transport (prev chapter / −10 / play-pause / +30 / next chapter), Skip <segment>, the bias light block
// (only when the TV reports one), Chapters | Audio | Subtitles lists, Stop (asks first, inline, when the TV plays under
// someone else's profile). Nothing playing: an idle card.
// The page is built once per mode (idle / playing) and updated in place, so a drag or a list scroll survives pushes.
import { el, esc, frag, sized } from '../dom';
import { icons } from '../icons';
import { biasLabel, biasLine, chapterLine, clock, hasMedia, kicker, positionNow, quiet, segmentLabel, send, stopQuestion, stopSig, switchHtml, titleOf } from '../remote';
import type { View } from '../router';
import { canLaunch } from '../shell';
import { canPick, pickerHtml } from '../tvpicker';
import type { TvState } from '../types';
import { onMessage, session } from '../ws';

const ICON = {
  prev: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 5v14"/><path d="M19 5 9 12l10 7z"/></svg>',
  next: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M18 5v14"/><path d="M5 5l10 7-10 7z"/></svg>',
};

type Tab = 'chapters' | 'audio' | 'subtitles';

/** Run `fn` only when `sig` changed since the last call for this element. */
function keyed(e: HTMLElement, sig: string, fn: () => void) {
  if (e.dataset.sig === sig) return;
  e.dataset.sig = sig;
  fn();
}

export function idleCard(tv: TvState | null): HTMLElement {
  const name = tv?.name ?? session.tvs.find((t) => t.id === session.tvId)?.name ?? '';
  let power = 'No Jamfin TV in Home Assistant yet.';
  let jamfin = '';
  if (tv || session.tvs.length) {
    power = !tv || !tv.available ? 'The TV isn’t available right now.' : tv.power === 'on' ? 'The TV is on.' : 'The TV is off.';
    jamfin = tv?.jamfinOpen ? 'Jamfin is open and ready.' : canLaunch() ? 'Jamfin isn’t open: it opens when you play something.' : 'Jamfin isn’t open: open it on the TV to play.';
  }
  return frag(`<div class="card-note idle" data-testid="tv-idle">
    ${canPick() ? `<div class="tvpick-row">${pickerHtml(`ON ${name.toUpperCase()}`)}</div>` : `<span class="kick">${esc(name.toUpperCase() || 'THE TV')}</span>`}
    <h2>Nothing is playing</h2>
    <p>${esc(power)}${jamfin ? `<br><span class="dim">${esc(jamfin)}</span>` : ''}</p>
    <div class="two">
      <a class="btn accent" href="#/">Open the library</a>
      <a class="btn gold" href="#/night">Start a movie night</a>
    </div>
  </div>`);
}

export function tvView(): View {
  const root = el('div', 'tvv');
  let mode: 'idle' | 'play' | '' = '';
  let tab: Tab = 'chapters';
  /** Scrubber: seconds under the finger while dragging, or the target just sent (until the TV catches up). */
  let drag: number | null = null;
  let hold: { t: number; until: number } | null = null;
  let parts: Record<string, HTMLElement> = {};

  const tv = () => session.tv;

  const build = () => {
    root.replaceChildren(
      frag(`<div class="tvpick-row" data-p="pick" hidden></div>`),
      frag(`<div class="tvh" data-p="head"></div>`),
      frag(`<div class="tvread">
        <span class="readout" data-p="time" aria-label="Position">0:00</span>
        <span class="tvleft"><span class="kick">LEFT</span><span data-p="left"></span></span>
      </div>`),
      frag(`<div class="scrub" data-p="scrub" role="slider" tabindex="0" aria-label="Position in the film" aria-valuemin="0">
        <span class="scrub-track"></span><span class="scrub-fill"></span><span class="scrub-ticks"></span><span class="scrub-thumb"></span>
      </div>`),
      frag(`<div class="transport">
        <button type="button" class="tbtn" data-act="prev" aria-label="Previous chapter">${ICON.prev}</button>
        <button type="button" class="tbtn mono" data-act="back" aria-label="Back 10 seconds">−10</button>
        <button type="button" class="tbtn pp" data-act="toggle" aria-label="Pause"></button>
        <button type="button" class="tbtn mono" data-act="fwd" aria-label="Forward 30 seconds">+30</button>
        <button type="button" class="tbtn" data-act="next" aria-label="Next chapter">${ICON.next}</button>
      </div>`),
      frag(`<button type="button" class="btn skip" data-p="skip" hidden></button>`),
      frag(`<div class="bias" data-p="bias" hidden></div>`),
      frag(`<div class="tabs tv-tabs" role="tablist" aria-label="Chapters, audio and subtitles">
        <button type="button" role="tab" data-tab="chapters">Chapters</button>
        <button type="button" role="tab" data-tab="audio">Audio</button>
        <button type="button" role="tab" data-tab="subtitles">Subtitles</button>
      </div>`),
      frag(`<div class="tvlist" data-p="list" role="tabpanel"></div>`),
      frag(`<p class="quiet" data-p="msg" role="status"></p>`),
      frag(`<div class="stopbox" data-p="stopbox"></div>`),
    );
    parts = {};
    for (const e of root.querySelectorAll<HTMLElement>('[data-p]')) parts[e.dataset.p!] = e;
    wireScrub(parts.scrub!);
    asking = null;
    renderStop();
  };

  /** Stop under someone else's profile asks first: the key turns into an inline confirm row (6 s, or until the TV
   *  changes). `asking` holds the TV signature the question was about. */
  let asking: string | null = null;
  let askTimer = 0;
  const renderStop = (question?: string) => {
    const box = parts.stopbox;
    if (!box) return;
    if (asking && question) {
      box.innerHTML = `<div class="stop-ask" role="group" aria-label="Confirm stop" data-testid="stop-ask">
        <p></p>
        <div class="two"><button type="button" class="btn danger" data-act="stop-yes">Stop it</button><button type="button" class="btn" data-act="stop-no">Keep playing</button></div>
      </div>`;
      box.querySelector('p')!.textContent = question;
      box.querySelector<HTMLButtonElement>('[data-act=stop-no]')!.focus();
    } else box.innerHTML = `<button type="button" class="btn stop" data-act="stop">Stop and go to Jamfin home</button>`;
    fit();
  };
  const cancelAsk = () => {
    clearTimeout(askTimer);
    if (asking === null) return;
    asking = null;
    renderStop();
  };

  const say = (t: string | null) => quiet(parts.msg!, t);
  const run = async (msg: Parameters<typeof send>[0]) => say(await send(msg));

  const wireRoot = () => {
    root.addEventListener('click', (e) => {
      // Only this view's controls (the theme's data-mode on <html> is not a bias mode).
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act],[data-tab],[data-pick],[data-bias-mode]');
      const t = tv();
      if (!b || !t || !root.contains(b)) return;
      if (b.dataset.tab) {
        tab = b.dataset.tab as Tab;
        update();
        return;
      }
      if (b.dataset.pick !== undefined) {
        const v = b.dataset.pick;
        if (tab === 'chapters') void run({ type: 'tv.chapter', index: Number(v) });
        else void run({ type: tab === 'audio' ? 'tv.audio' : 'tv.subtitles', option: v });
        return;
      }
      if (b.dataset.biasMode) {
        void run({ type: 'tv.bias', mode: b.dataset.biasMode });
        return;
      }
      const pos = positionNow(t);
      switch (b.dataset.act) {
        case 'prev':
          return void run({ type: 'tv.stepChapter', delta: -1 });
        case 'next':
          return void run({ type: 'tv.stepChapter', delta: 1 });
        case 'back':
          return seek(Math.max(0, pos - 10));
        case 'fwd':
          return seek(t.duration ? Math.min(t.duration - 1, pos + 30) : pos + 30);
        case 'toggle':
          return void run({ type: 'tv.toggle' });
        case 'skip':
          return void run({ type: 'tv.skipSegment' });
        case 'bias':
          return void run({ type: 'tv.bias', on: !t.bias?.on });
        case 'stop': {
          const q = stopQuestion(t);
          if (!q) return void run({ type: 'tv.stop' });
          asking = stopSig(t);
          clearTimeout(askTimer);
          askTimer = window.setTimeout(cancelAsk, 6000);
          return renderStop(q);
        }
        case 'stop-yes':
          cancelAsk();
          return void run({ type: 'tv.stop' });
        case 'stop-no':
          return cancelAsk();
      }
    });
    root.addEventListener('change', (e) => {
      const i = e.target as HTMLInputElement;
      if (i.dataset.act === 'bright') void run({ type: 'tv.bias', brightness: Number(i.value) });
    });
    root.addEventListener('input', (e) => {
      const i = e.target as HTMLInputElement;
      if (i.dataset.act === 'bright') root.querySelector('[data-p=bright]')!.textContent = `${i.value}%`;
    });
  };

  /** Scrubber: drag previews, release seeks; arrows step. */
  const wireScrub = (sc: HTMLElement) => {
    const at = (x: number) => {
      const t = tv();
      const r = sc.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (x - r.left) / Math.max(1, r.width)));
      return Math.round(f * (t?.duration ?? 0));
    };
    sc.addEventListener('pointerdown', (e) => {
      if (!tv()?.duration) return;
      sc.setPointerCapture(e.pointerId);
      drag = at(e.clientX);
      tickClock();
    });
    sc.addEventListener('pointermove', (e) => {
      if (drag === null) return;
      drag = at(e.clientX);
      tickClock();
    });
    sc.addEventListener('pointerup', (e) => {
      if (drag === null) return;
      const t = at(e.clientX);
      drag = null;
      seek(t);
    });
    sc.addEventListener('pointercancel', () => {
      drag = null;
      tickClock();
    });
    sc.addEventListener('keydown', (e) => {
      const t = tv();
      if (!t?.duration) return;
      const d = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -10 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 30 : 0;
      if (!d) return;
      e.preventDefault();
      seek(Math.min(t.duration - 1, Math.max(0, (hold?.t ?? positionNow(t)) + d)));
    });
  };

  const seek = (seconds: number) => {
    hold = { t: seconds, until: Date.now() + 3000 };
    tickClock();
    void run({ type: 'tv.seek', seconds });
  };

  /** Readout, left, scrubber fill/thumb (every 250 ms and on pushes). */
  const tickClock = () => {
    const t = tv();
    if (mode !== 'play' || !t) return;
    if (hold && Date.now() > hold.until) hold = null;
    const pos = drag ?? hold?.t ?? positionNow(t);
    const dur = t.duration ?? 0;
    parts.time!.textContent = clock(pos);
    parts.left!.textContent = dur ? clock(dur - pos) : '–';
    const f = dur ? Math.min(1, pos / dur) : 0;
    const sc = parts.scrub!;
    sc.style.setProperty('--f', String(f));
    sc.setAttribute('aria-valuemax', String(Math.round(dur)));
    sc.setAttribute('aria-valuenow', String(Math.round(pos)));
    const n = t.chapter !== null ? `, chapter ${t.chapter + 1} of ${t.chapters.length}` : '';
    sc.setAttribute('aria-valuetext', `${clock(pos)} of ${clock(dur)}${n}`);
    sc.classList.toggle('dragging', drag !== null);
  };

  const update = () => {
    const t = tv();
    if (asking !== null && asking !== stopSig(t)) cancelAsk();
    if (!hasMedia(t)) {
      if (mode !== 'idle') {
        mode = 'idle';
        asking = null;
        clearTimeout(askTimer);
        parts = {};
        root.classList.remove('tall');
      }
      const card = idleCard(t);
      keyed(root, `idle|${card.outerHTML}`, () => root.replaceChildren(card));
      return;
    }
    if (mode !== 'play') {
      mode = 'play';
      root.dataset.sig = '';
      build();
    }
    // A push with the TV near the seek target ends the hold.
    if (hold && Math.abs(positionNow(t) - hold.t) < 5) hold = null;
    keyed(parts.pick!, JSON.stringify([canPick(), t.name]), () => {
      parts.pick!.hidden = !canPick();
      parts.pick!.innerHTML = canPick() ? pickerHtml(`ON ${t.name.toUpperCase()}`) : '';
    });
    const poster = sized(t.item?.poster, 160);
    keyed(parts.head!, JSON.stringify([poster, kicker(t), titleOf(t), chapterLine(t)]), () => {
      parts.head!.innerHTML = `${poster ? `<img src="${esc(poster)}" alt="">` : '<span class="noposter"></span>'}
        <span class="tvh-t"><span class="kick">${esc(kicker(t))}</span><span class="tvh-title">${esc(titleOf(t))}</span><span class="tvh-ch">${esc(chapterLine(t))}</span></span>`;
    });
    const dur = t.duration ?? 0;
    keyed(parts.scrub!, JSON.stringify([dur, t.chapters.map((c) => c.start)]), () => {
      parts.scrub!.querySelector('.scrub-ticks')!.innerHTML = dur ? t.chapters.filter((c) => c.start > 0 && c.start < dur).map((c) => `<i style="left:${((c.start / dur) * 100).toFixed(2)}%"></i>`).join('') : '';
    });
    const pp = root.querySelector<HTMLButtonElement>('[data-act=toggle]')!;
    keyed(pp, String(t.playing), () => {
      pp.innerHTML = t.playing ? icons.pause : icons.bigPlay;
      pp.setAttribute('aria-label', t.playing ? 'Pause' : 'Play');
    });
    root.querySelector<HTMLButtonElement>('[data-act=prev]')!.disabled = !t.chapters.length;
    // No next chapter after the last one.
    root.querySelector<HTMLButtonElement>('[data-act=next]')!.disabled = !t.chapters.length || (t.chapter !== null && t.chapter >= t.chapters.length - 1);
    const skip = parts.skip!;
    skip.hidden = !t.segment;
    if (t.segment) {
      skip.textContent = segmentLabel(t.segment.kind);
      skip.dataset.act = 'skip';
    }
    renderBias(t);
    for (const b of root.querySelectorAll<HTMLElement>('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    renderList(t);
    fit();
    tickClock();
  };

  /** Phone: one screen with the list scrolling inside, unless that leaves the list too short (then the page scrolls). */
  const fit = () => {
    if (mode !== 'play') return;
    const list = parts.list!;
    const top = list.scrollTop;
    root.classList.remove('tall');
    if (innerWidth < 1024 && (list.clientHeight < 94 || root.scrollHeight > root.clientHeight + 1)) root.classList.add('tall');
    list.scrollTop = top;
  };

  const renderBias = (t: TvState) => {
    const box = parts.bias!;
    const b = t.bias;
    box.hidden = !b?.available;
    if (!b?.available) return;
    keyed(box, JSON.stringify([b.on, b.mode, b.modes]), () => {
      box.innerHTML = `<div class="bias-row">
          <span class="bias-t"><span class="kick">BIAS LIGHT</span><span data-testid="bias-line">${esc(biasLine(t))}</span></span>
          ${switchHtml(b.on, 'Bias light', 'data-act="bias"')}
        </div>
        ${
          b.on
            ? `<div class="modes">${b.modes.map((m) => `<button type="button" class="mode" data-bias-mode="${esc(m)}" aria-pressed="${m === b.mode}">${esc(biasLabel(m))}</button>`).join('')}</div>
        <label class="bright"><span class="kick">BRIGHTNESS</span><input type="range" min="0" max="100" step="5" data-act="bright" aria-label="Bias light brightness"><span class="mono" data-p="bright"></span></label>`
            : ''
        }`;
    });
    const range = box.querySelector<HTMLInputElement>('[data-act=bright]');
    if (range && document.activeElement !== range && b.brightness !== null) {
      range.value = String(b.brightness);
      box.querySelector('[data-p=bright]')!.textContent = `${b.brightness}%`;
    }
  };

  const renderList = (t: TvState) => {
    const list = parts.list!;
    let rows: { label: string; time?: string; on: boolean; pick: string }[];
    let empty: string;
    if (tab === 'chapters') {
      rows = t.chapters.map((c, i) => ({ label: c.name, time: clock(c.start), on: i === t.chapter, pick: String(i) }));
      empty = 'No chapters for this.';
    } else {
      const tr = tab === 'audio' ? t.audio : t.subtitles;
      rows = tr.options.map((o) => ({ label: o, on: o === tr.current, pick: o }));
      empty = tab === 'audio' ? 'No audio choices.' : 'No subtitles.';
    }
    keyed(list, JSON.stringify([tab, rows]), () => {
      const top = list.scrollTop;
      list.innerHTML = rows.length
        ? rows
            .map(
              (r) => `<button type="button" class="lrow" data-pick="${esc(r.pick)}" aria-pressed="${r.on}">
          ${r.time !== undefined ? `<span class="lrow-time">${esc(r.time)}</span>` : ''}<span class="lrow-name">${esc(r.label)}</span>${r.on ? `<span class="lrow-now">${tab === 'chapters' ? 'NOW' : 'ON'}</span>` : ''}
        </button>`,
            )
            .join('')
        : `<p class="lrow-empty">${esc(empty)}</p>`;
      list.scrollTop = top;
    });
  };

  const off = onMessage((m) => {
    if (m.type === 'tv' || m.type === 'tvs' || m.type === 'hello' || m.type === 'status') update();
  });
  const timer = window.setInterval(tickClock, 250);
  window.addEventListener('resize', fit);
  wireRoot();
  update();
  return {
    el: root,
    title: 'On the TV',
    nav: 'tv',
    dispose() {
      off();
      clearInterval(timer);
      clearTimeout(askTimer);
      window.removeEventListener('resize', fit);
    },
  };
}
