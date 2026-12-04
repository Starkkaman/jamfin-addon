// #/accounts: your status card; linking (pick your profile → the TV asks → account.progress pushes: waiting_tv with
// a countdown, authorizing, linked, failed), the fallbacks (a Quick Connect code, shown big with its countdown; a
// username + password form whose password field is cleared on submit and never echoed), unlink with confirmation.
// Admins: everyone's status with Unlink (account.unlinkOther) and the guest account when the guest_user option is
// set. The theme setting lives here too.
import { el, esc } from '../dom';
import type { View } from '../router';
import { avatarColour } from '../shell';
import { themeControl } from '../theme';
import type { AccountList, AccountProgressMessage, LinkMethod } from '../types';
import { onMessage, refreshAccount, request, session } from '../ws';

const LINK_TIMEOUT = 5 * 60_000;

/** Friendly words per failure code (the server's own line otherwise). */
const FAILED: Record<string, string> = {
  declined: 'The TV said no. Ask whoever has the remote, or use a code or your password.',
  timeout: 'Nobody pressed OK on the TV in time. Try again, or use a code or your password.',
  busy: 'The TV is busy playing something and can’t ask right now. Try again when it’s free, or use a code.',
  rate_limited: 'The TV has asked too often. Wait a few minutes, or use a code or your password.',
  invalid_credentials: 'Wrong username or password.',
  expired: 'The code expired. Start again for a new one.',
  cancelled: 'Linking cancelled.',
  quick_connect_disabled: 'Quick Connect is off on the Jellyfin server. Sign in with your password instead.',
  not_supported: 'This TV can’t confirm links yet. Use a code or your password.',
  unknown_profile: 'The TV couldn’t find that profile. Update Jamfin on the TV, or use a code or your password.',
  jellyfin_unreachable: 'The Jellyfin server didn’t answer. Try again in a moment.',
  disconnected: 'Not connected to the add-on. Try again in a moment.',
};
const failedText = (code: string | undefined, error: string | undefined) => (code && FAILED[code]) || error || 'Linking didn’t work. Try again, or use a code or your password.';

interface Flow {
  method: LinkMethod | 'form';
  guest: boolean;
  state: 'starting' | AccountProgressMessage['state'] | 'form';
  profile?: string;
  deadline?: string;
  code?: string;
  failCode?: string;
  error?: string;
}

const mmss = (iso: string | undefined) => {
  const t = Math.max(0, Math.ceil(((iso ? Date.parse(iso) : 0) - Date.now()) / 1000));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};
const av = (id: string, name: string) => `<i class="av" style="background:${avatarColour(id)}" aria-hidden="true">${esc((name.trim()[0] ?? '?').toUpperCase())}</i>`;

export function accountsView(): View {
  const root = el('div', 'accv');
  let flow: Flow | null = null;
  let confirm: string | null = null;
  let list: AccountList | null = null;
  let note: string | null = null;

  root.innerHTML = `
    <p class="lead">Each Home Assistant person sees their own Jellyfin library, Continue watching and Next up. Play on the TV switches the TV to their profile.</p>
    <div data-p="you"></div>
    <div data-p="link"></div>
    <div data-p="all"></div>
    <section class="sec"><div class="sech"><h2 class="kick">THEME</h2></div><div data-p="theme"></div></section>
    <p class="note">Nothing is shared with Home Assistant itself: each person’s Jellyfin key stays inside the add-on. Only admins can unlink someone else.</p>`;
  const $ = (k: string) => root.querySelector<HTMLElement>(`[data-p=${k}]`)!;
  $('theme').append(themeControl());

  // ---------- render ----------
  const renderYou = () => {
    const u = session.user;
    const a = session.account;
    if (!u) {
      $('you').innerHTML = '';
      return;
    }
    const linked = a?.linked ?? u.linked;
    const name = a?.jellyfinName ?? u.jellyfinName;
    const sub = linked ? `Linked to Jellyfin “${name ?? '?'}”${a?.serverName ? ` on ${a.serverName}` : ''}` : a?.asGuest ? 'Not linked · sees the Guest library' : 'Not linked';
    $('you').innerHTML = `<div class="abox" data-testid="you">
      <div class="arow">${av(u.id, u.name)}<span class="arow-t"><span class="arow-n">${esc(u.name)} (you)</span><span class="arow-s ${linked ? 'ok' : ''}">${esc(sub)}</span></span>
      ${linked && confirm !== 'self' ? '<button type="button" class="btn" data-act="unlink-ask" data-who="self">Unlink</button>' : ''}</div>
      ${confirm === 'self' ? confirmHtml('self', 'Unlink your Jellyfin account? You can link it again any time.') : ''}
      ${note ? `<p class="quiet" role="status">${esc(note)}</p>` : ''}
    </div>`;
  };

  const confirmHtml = (who: string, text: string) => `<div class="confirm" role="alertdialog" aria-label="Confirm unlink"><p>${esc(text)}</p><div class="two">
      <button type="button" class="btn danger" data-act="unlink" data-who="${esc(who)}">Unlink</button><button type="button" class="btn" data-act="keep">Keep</button></div></div>`;

  const renderLink = () => {
    const u = session.user;
    const box = $('link');
    const own = flow && !flow.guest ? flow : null;
    if (!u) {
      box.innerHTML = '';
      return;
    }
    if (session.account?.linked ?? u.linked) {
      box.innerHTML = own?.state === 'linked' ? '<p class="ok-line" role="status" data-testid="linked">Linked. Your own films, progress and watch list show here now.</p>' : '';
      return;
    }
    if (own && own.state !== 'linked' && own.method !== 'form' && !(own.state === 'failed')) {
      box.innerHTML = progressHtml(own);
      return;
    }
    if (own?.method === 'form') {
      box.innerHTML = passwordHtml(false);
      return;
    }
    const tv = session.tv;
    const profiles = tv?.features.v14 ? tv.profiles : [];
    const failed = own?.state === 'failed' ? `<p class="fail" role="alert" data-testid="link-failed">${esc(failedText(own.failCode, own.error))}</p>` : '';
    box.innerHTML = `<section class="abox link" data-testid="link">
        <h2 class="kick">LINK YOUR JELLYFIN ACCOUNT</h2>
        ${failed}
        ${
          profiles.length
            ? `<p>Pick your profile. The TV asks to confirm: press OK on the remote.</p>
          <div class="profiles">${profiles.map((p) => `<button type="button" class="btn prof" data-act="tv" data-profile="${esc(p.id)}" data-name="${esc(p.name)}">${av(p.id, p.name)}<span>${esc(p.name)}</span></button>`).join('')}</div>`
            : `<p class="dim">${tv ? 'This TV can’t confirm links yet.' : 'No Jamfin TV to confirm on.'} Use a code or your password.</p>`
        }
        <div class="two"><button type="button" class="btn" data-act="code">Use a code instead</button><button type="button" class="btn" data-act="form">Sign in with password</button></div>
      </section>`;
  };

  const progressHtml = (f: Flow) => {
    const tvName = session.tv?.name ?? 'the TV';
    const who = session.user?.name ?? 'you';
    if (f.method === 'code' && f.code) {
      return `<section class="abox flow" data-testid="flow" data-state="${f.state}">
        <span class="flow-h"><span class="kick accent">ENTER THIS CODE</span><span class="mono" data-deadline="${esc(f.deadline ?? '')}"></span></span>
        <span class="qc" data-testid="qc-code">${esc(f.code)}</span>
        <p>Open any Jellyfin app where you are signed in (Settings → Quick Connect) and enter this code.</p>
        <button type="button" class="btn" data-act="cancel">Cancel</button>
      </section>`;
    }
    let text = 'Asking the TV…';
    if (f.state === 'waiting_tv') text = `Look at the TV: press OK on the remote. ${tvName} asks to link ${who}’s Home Assistant to the profile <b>${esc(f.profile ?? '')}</b>.`;
    if (f.state === 'authorizing') text = 'Approved on the TV. Finishing the link…';
    if (f.method === 'code' && f.state === 'starting') text = 'Getting a code…';
    if (f.method === 'password') text = 'Signing in…';
    return `<section class="abox flow" data-testid="flow" data-state="${f.state}">
      <span class="flow-h"><span class="kick accent">LINKING ${esc((f.guest ? 'the guest account' : who).toUpperCase())}</span>${f.state === 'waiting_tv' ? `<span class="mono" data-deadline="${esc(f.deadline ?? '')}"></span>` : ''}</span>
      <p class="flow-t">${text}</p>
      ${
        f.method === 'tv'
          ? `<ol class="steps"><li>Pick the profile: ${esc(f.profile ?? '')}</li><li>Confirm on the TV (Cancel is selected first)</li><li>Done: your films show here</li></ol>
      <div class="two"><button type="button" class="btn" data-act="code">Use a code instead</button><button type="button" class="btn" data-act="cancel">Cancel</button></div>`
          : ''
      }
    </section>`;
  };

  const passwordHtml = (guest: boolean) => `<form class="abox pwform" data-testid="pwform" data-guest="${guest}" autocomplete="on">
      <h2 class="kick">${guest ? 'SIGN IN AS THE GUEST USER' : 'SIGN IN WITH YOUR JELLYFIN PASSWORD'}</h2>
      <label class="field"><span>Username</span><input name="username" autocomplete="username" required maxlength="256" value="${guest ? esc(list?.guest.configured ?? '') : ''}"></label>
      <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" maxlength="1024"></label>
      <p class="fail" role="alert" data-p="pwerr" hidden></p>
      <div class="two"><button type="submit" class="btn accent">Sign in</button><button type="button" class="btn" data-act="back">Cancel</button></div>
    </form>`;

  const renderAll = () => {
    const box = $('all');
    if (!session.user?.isAdmin || !list) {
      box.innerHTML = '';
      return;
    }
    const others = list.users.filter((x) => x.id !== session.user?.id);
    const g = list.guest;
    const gflow = flow?.guest ? flow : null;
    let guest = '';
    if (g.configured) {
      const gst = g.linked ? `Linked to Jellyfin “${g.jellyfinName ?? g.configured}”` : `Not linked yet (guest user “${g.configured}”)`;
      guest = `<section class="sec"><div class="sech"><h2 class="kick">GUEST VIEW</h2></div>
        <div class="abox" data-testid="guest"><p class="dim">People without a link browse the library as this Jellyfin user (read-only).</p>
        <div class="arow"><span class="arow-t"><span class="arow-n">Guest</span><span class="arow-s ${g.linked ? 'ok' : ''}">${esc(gst)}</span></span>
        ${g.linked ? (confirm === '@guest' ? '' : '<button type="button" class="btn" data-act="unlink-ask" data-who="@guest">Unlink</button>') : gflow?.method === 'form' ? '' : '<button type="button" class="btn" data-act="guest-form">Link</button>'}</div>
        ${confirm === '@guest' ? confirmHtml('@guest', 'Unlink the guest account? People without a link then see nothing.') : ''}
        ${gflow?.method === 'form' ? passwordHtml(true) : ''}
        ${gflow?.state === 'failed' ? `<p class="fail" role="alert">${esc(failedText(gflow.failCode, gflow.error))}</p>` : ''}
        </div></section>`;
    }
    box.innerHTML = `<section class="sec"><div class="sech"><h2 class="kick">EVERYONE IN HOME ASSISTANT</h2></div>
      <div class="abox list" data-testid="everyone">${
        others
          .map(
            (x) => `<div class="arow" data-user="${esc(x.id)}">${av(x.id, x.name)}<span class="arow-t"><span class="arow-n">${esc(x.name)}${x.isAdmin ? ' <span class="tag">ADMIN</span>' : ''}</span>
          <span class="arow-s ${x.linked ? 'ok' : ''}">${esc(x.linked ? `Linked to Jellyfin “${x.jellyfinName ?? '?'}”` : g.linked ? 'Not linked · sees the Guest library' : 'Not linked')}</span></span>
          ${x.linked && confirm !== x.id ? `<button type="button" class="btn" data-act="unlink-ask" data-who="${esc(x.id)}">Unlink</button>` : ''}</div>
          ${confirm === x.id ? confirmHtml(x.id, `Unlink ${x.name}’s Jellyfin account? They can link again from their own panel.`) : ''}`,
          )
          .join('') || '<p class="lrow-empty">Nobody else yet.</p>'
      }</div></section>${guest}`;
  };

  const render = () => {
    renderYou();
    renderLink();
    renderAll();
    tick();
  };
  const tick = () => {
    for (const e of root.querySelectorAll<HTMLElement>('[data-deadline]')) e.textContent = mmss(e.dataset.deadline);
  };
  const loadList = async () => {
    if (!session.user?.isAdmin) return;
    const r = await request({ type: 'account.list' });
    if (r.ok) {
      list = r.data as AccountList;
      renderAll();
    }
  };

  // ---------- actions ----------
  const finish = async (ok: boolean, guest: boolean) => {
    if (ok) {
      if (!guest) await refreshAccount();
      await loadList();
    }
    render();
  };

  const linkTv = async (profileId: string, profile: string) => {
    flow = { method: 'tv', guest: false, state: 'starting', profile };
    note = null;
    render();
    const r = await request({ type: 'account.linkViaTv', profileId }, LINK_TIMEOUT);
    if (flow?.method !== 'tv') return; // replaced by another flow
    flow = r.ok ? { ...flow, state: 'linked' } : { ...flow, state: 'failed', failCode: r.code, error: r.error };
    await finish(r.ok, false);
  };

  const linkCode = async (guest = false) => {
    flow = { method: 'code', guest, state: 'starting' };
    render();
    const r = await request({ type: 'account.linkViaCode', ...(guest ? { guest: true } : {}) });
    if (flow?.method !== 'code') return;
    if (r.ok) {
      const d = r.data as { quickConnectCode: string; deadline: string };
      flow = { ...flow, state: 'waiting_code', code: d.quickConnectCode, deadline: d.deadline };
    } else flow = { ...flow, state: 'failed', failCode: r.code, error: r.error };
    render();
  };

  const linkPassword = async (form: HTMLFormElement) => {
    const guest = form.dataset.guest === 'true';
    const user = form.querySelector<HTMLInputElement>('[name=username]')!;
    const pw = form.querySelector<HTMLInputElement>('[name=password]')!;
    const username = user.value.trim();
    const password = pw.value;
    pw.value = ''; // cleared at once: never kept in the page
    const err = form.querySelector<HTMLElement>('[data-p=pwerr]')!;
    if (!username) {
      err.hidden = false;
      err.textContent = 'Enter your Jellyfin username.';
      return;
    }
    for (const b of form.querySelectorAll('button')) b.disabled = true;
    const r = await request({ type: 'account.linkViaPassword', username, password, ...(guest ? { guest: true } : {}) }, LINK_TIMEOUT);
    for (const b of form.querySelectorAll('button')) b.disabled = false;
    if (r.ok) {
      flow = { method: 'password', guest, state: 'linked' };
      await finish(true, guest);
      if (guest) flow = null;
      renderAll();
      return;
    }
    err.hidden = false;
    err.textContent = failedText(r.code, r.error);
    pw.focus();
  };

  root.addEventListener('submit', (e) => {
    e.preventDefault();
    void linkPassword(e.target as HTMLFormElement);
  });
  root.addEventListener('click', async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-act]');
    if (!b) return;
    switch (b.dataset.act) {
      case 'tv':
        return void linkTv(b.dataset.profile!, b.dataset.name ?? '');
      case 'code':
        return void linkCode(false);
      case 'form':
        flow = { method: 'form', guest: false, state: 'form' };
        render();
        root.querySelector<HTMLInputElement>('[name=username]')?.focus();
        return;
      case 'guest-form':
        flow = { method: 'form', guest: true, state: 'form' };
        render();
        return;
      case 'back':
        flow = null;
        return render();
      case 'cancel': {
        const guest = flow?.guest ?? false;
        await request({ type: 'account.cancel', ...(guest ? { guest: true } : {}) });
        flow = { method: flow?.method === 'code' ? 'code' : 'tv', guest, state: 'failed', failCode: 'cancelled' };
        return render();
      }
      case 'unlink-ask':
        confirm = b.dataset.who === 'self' ? 'self' : b.dataset.who!;
        return render();
      case 'keep':
        confirm = null;
        return render();
      case 'unlink': {
        const who = b.dataset.who!;
        b.disabled = true;
        const r = who === 'self' ? await request({ type: 'account.unlink' }) : who === '@guest' ? await request({ type: 'account.unlink', guest: true }) : await request({ type: 'account.unlinkOther', haUserId: who });
        confirm = null;
        note = r.ok ? (who === 'self' ? 'Unlinked. Link again any time.' : null) : failedText(r.code, r.error);
        if (who === 'self') flow = null;
        if (r.ok && who === 'self') await refreshAccount();
        await loadList();
        return render();
      }
    }
  });

  const off = onMessage((m) => {
    if (m.type === 'account.progress') {
      const want = m.flow;
      if (!flow || flow.method !== want || flow.guest !== m.guest) return;
      if (m.state === 'failed') flow = { ...flow, state: 'failed', failCode: m.code, error: m.error };
      else flow = { ...flow, state: m.state, ...(m.deadline ? { deadline: m.deadline } : {}), ...(m.quickConnectCode ? { code: m.quickConnectCode } : {}) };
      if (m.state === 'linked') void finish(true, m.guest);
      else render();
      return;
    }
    if (m.type === 'hello') void loadList();
    if (m.type === 'hello' || m.type === 'status') {
      renderYou();
      if (!root.querySelector('form')) renderLink();
    }
    if (m.type === 'tv' && !root.querySelector('form') && (!flow || flow.state === 'failed' || flow.state === 'linked')) {
      const sig = JSON.stringify([session.tv?.profiles, session.tv?.features.v14, session.tv?.name]);
      if (root.dataset.sig !== sig) {
        root.dataset.sig = sig;
        renderLink();
      }
    }
  });
  const timer = window.setInterval(tick, 250);
  render();
  void loadList();
  return {
    el: root,
    title: 'Accounts',
    nav: 'accounts',
    dispose() {
      off();
      clearInterval(timer);
    },
  };
}
