import { Api, follow } from '../../web/api.mjs';
import { Live, liveOffered, refreshesContent, refreshesReading } from '../../web/live.mjs';
import { SessionRenewal } from '../../web/session-renewal.mjs';
import { isPeopleSessionChange, readPeopleSessionMarker, samePeopleSessionMarker } from '../../web/people-session-change.mjs';

// Only the authenticated listener can establish a reader. Never carry the
// old reader's DOM, live connection or writer across a change of identity.
export async function connect({ token, signal, refresh, reading, expired, cover, timing }) {
  if (!token) throw Error('Missing session.');
  const marker = readPeopleSessionMarker(window);
  const makeApi = token => new Api(token, (url, options) => {
    if (!options.headers?.['X-AIM-Read-Cause']) return fetch(url, options);
    return fetch(url, { ...options, headers: { ...options.headers, 'X-AIM-Page': 'clew' } });
  });
  const api = makeApi(token);
  api.openingTiming = timing;
  const bootstrap = await api.bootstrap({ signal });
  if (!bootstrap?.instance_id || !bootstrap.actor || !bootstrap.authority || bootstrap.error) {
    throw Error('Reader unavailable.');
  }
  signal.throwIfAborted();
  const person = Boolean(bootstrap.person);
  if (person && (marker?.pending || !samePeopleSessionMarker(marker, readPeopleSessionMarker(window)))) {
    throw Error('Reader changed while opening.');
  }
  // A people session can confirm the same token on a different build.
  // Only use a stamp after the shared identity check succeeds.
  let live, confirmed = bootstrap.clew_build;
  class ClewRenewal extends SessionRenewal {
    confirm(answer, token, change) {
      const result = super.confirm(answer, token, change);
      if (result) confirmed = answer.clew_build;
      return result;
    }
  }
  const renewal = new ClewRenewal({ api, bootstrap, live: () => live,
    makeApi, unavailable: expired, adopted: () => live?.reopen() });
  live = liveOffered(bootstrap) ? new Live({ token, initialSeq: bootstrap.transport.live.seq,
    renewing: () => Boolean(renewal.running) }) : null;
  const confirm = async () => {
    if (signal.aborted) return null;
    if (person) {
      api.peopleChecking = true;
      cover(true);
    }
    const result = await renewal.renew({ signal, passiveSession: true }).catch(() => null);
    if (signal.aborted) return null;
    if (!result) {
      if (person) expired();
      return null;
    }
    if (person && !document.hidden) {
      api.peopleChecking = false;
      cover(false);
    }
    return result;
  };
  api.live = live;
  api.refused = confirm;
  live?.listen(event => {
    if (signal.aborted) return;
    if (event.kind === 'refused') void confirm();
    else if (refreshesContent(event)) {
      api.invalidateViews();
      if (!document.hidden) refresh();
    } else if (refreshesReading(event)) {
      // Another tab can clear an unread badge without changing content.
      // Only wake the projection. The current visit and draft stay put.
      api.invalidateViews();
      if (!document.hidden) reading();
    }
  });
  const wake = async () => {
    if (document.hidden) {
      if (person) {
        api.peopleChecking = true;
        cover(true);
      }
      return;
    }
    if ((person && !await confirm()) || signal.aborted || document.hidden) return;
    live?.wake();
    refresh();
  };
  if (person) window.addEventListener('storage', event => {
    if (isPeopleSessionChange(event)) expired();
  }, { signal });
  document.addEventListener('visibilitychange', wake, { signal });
  window.addEventListener('online', wake, { signal });
  const poll = setInterval(() => {
    if (!document.hidden && !live?.connected) refresh();
  }, 15000);
  signal.addEventListener('abort', () => {
    clearInterval(poll);
    live?.stop();
    follow(null);
    api.signedOut = true;
    api.peopleChecking = false;
    api.invalidateViews();
  }, { once: true });
  if (person && document.hidden) wake();
  follow(live);
  live?.start();
  return { api, bootstrap, live, confirmedBuild: () => confirmed };
}
