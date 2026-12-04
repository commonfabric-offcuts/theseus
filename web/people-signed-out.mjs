import { safeDestination, samePeopleSessionMarker, waitForPeopleSession } from './people-session-change.mjs';

export function showPeopleSignedOut(doc, reason, keep, location) {
  if (doc.body.dataset.peopleSession !== 'other-person') doc.body.dataset.peopleSession = reason;
  const main = doc.getElementById('main') ?? doc.body;
  if (reason === 'other-person') {
    doc.title = 'Theseus';
    for (const dialog of doc.querySelectorAll('dialog[open]')) dialog.close();
  }
  const already = doc.getElementById('people-signed-out');
  if (already) {
    if (reason === 'other-person') main.prepend(already);
    return;
  }
  const bar = doc.createElement('aside');
  bar.id = 'people-signed-out';
  const words = doc.createElement('p');
  words.setAttribute('role', 'status');
  words.textContent = 'You’re signed out, so nothing new loads or sends. What you’ve written stays on this page.';
  const proceed = doc.createElement('button');
  proceed.type = 'button';
  proceed.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"
    stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="4"/><path d="m11 11 9 9m-5-5 2-2m1 5 2-2"/></svg><span>Sign in with a passkey</span>`;
  const error = doc.createElement('p');
  error.className = 'people-signed-out-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  proceed.onclick = async () => {
    proceed.disabled = true;
    error.hidden = true;
    try {
      await keep();
      const address = new URLSearchParams(location.search);
      const destination = new URLSearchParams();
      for (const key of ['topic', 'message']) if (address.has(key)) destination.set(key, address.get(key));
      location.replace(safeDestination('/?' + destination));
    } catch {
      error.textContent = 'This device could not keep your writing. Keep this page open.';
      error.hidden = false;
      proceed.disabled = false;
    }
  };
  bar.append(words, proceed, error);
  function place() {
    const dialogs = doc.body.dataset.peopleSession === 'other-person' ? [] : [...doc.querySelectorAll('dialog[open]:modal')];
    const focused = doc.activeElement?.closest?.('dialog:modal');
    const dialog = dialogs.includes(focused) ? focused : dialogs.at(-1);
    const host = dialog ?? main;
    if (bar.parentElement !== host) host.prepend(bar);
  }
  place();
  doc.addEventListener?.('toggle', event => {
    if (event.target.matches?.('dialog')) place();
  }, true);
  doc.addEventListener?.('close', event => {
    if (event.target.matches?.('dialog')) place();
  }, true);
}

export function guardPeopleHistory(doc, win) {
  win.addEventListener('pagehide', event => {
    if (event.persisted) doc.body.dataset.peopleHistory = 'suspended';
  });
  win.addEventListener('pageshow', event => {
    if (event.persisted) win.location.reload();
  });
}

export function guardPeopleIdentity(doc, {
  api, pause, renewal, current, resumed, readMarker = () => undefined,
  confirmedMarker = () => undefined, confirmMarker = () => {}, parkSignedOut, win = globalThis,
}) {
  let generation = 0, checking = null, title, observed, pendingTimer;

  function fence() {
    if (doc.body.dataset.peopleChecking) return;
    title = doc.title;
    doc.body.dataset.peopleChecking = 'true';
    doc.title = 'Theseus';
    pause();
  }

  async function check(trigger, options) {
    if (!current() || options?.signal?.aborted) return;
    if (trigger === 'hidden') { generation++; return; }
    if (trigger === 'online' && !api.peopleChecking) return;
    const before = readMarker();
    const changed = before === undefined || before.value !== confirmedMarker();
    if (trigger === 'repeat' && before === undefined) return;
    if (api.signedOut && !before?.pending && !doc.body.dataset.peopleChecking &&
        (!changed || doc.body.dataset.peopleSession === 'other-person')) return;
    if ((trigger === 'marker' || trigger === 'repeat') &&
        !changed && !before?.pending && !doc.body.dataset.peopleChecking) return;
    if (!api.peopleChecking || !samePeopleSessionMarker(before, observed)) generation++;
    observed = before;
    api.peopleChecking = true;
    if (changed || before?.pending) fence();
    win.clearTimeout(pendingTimer);
    if (before?.pending) {
      pendingTimer = waitForPeopleSession(win, before, () => void check('marker'));
      return;
    }
    if (api.signedOut) {
      // A signed-out page may still show writing for its previous reader.
      // Keep that writing concealed when a new account change has settled.
      await parkSignedOut();
      return;
    }
    if (doc.visibilityState !== 'visible' || checking === generation) return;
    const version = checking = generation;
    try {
      // A renewal begun before this return cannot confirm the current cookie.
      await renewal.running;
      if (!current() || version !== generation || api.signedOut || options?.signal?.aborted) return;
      const result = await renewal.renew(options);
      if (!current() || version !== generation || api.signedOut || options?.signal?.aborted) return;
      if (!samePeopleSessionMarker(before, readMarker())) {
        return await check('marker', options);
      }
      if (!result || doc.visibilityState !== 'visible') return;
      confirmMarker(before?.value);
      delete doc.body.dataset.peopleChecking;
      api.peopleChecking = false;
      if (title !== undefined) doc.title = title;
      title = undefined;
      if (!options?.passiveSession) await resumed(result);
      return result;
    } finally {
      if (checking === version) checking = null;
    }
  }

  return { check, generation: () => generation };
}
