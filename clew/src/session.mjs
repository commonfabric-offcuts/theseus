import { build } from './opening.mjs';
import { warmRelease } from './pieces.mjs';
import { Api, follow } from '../../web/api.mjs';
import { POSITION_FORMAT, expandPositions } from '../../web/dossier-positions.mjs';
import { Live, liveOffered, refreshesContent, refreshesReading } from '../../web/live.mjs';
import { SessionRenewal } from '../../web/session-renewal.mjs';
import { isPeopleSessionChange, readPeopleSessionMarker, samePeopleSessionMarker } from '../../web/people-session-change.mjs';

// Older servers offer position tables on message reads alone. Follow the
// separate feed offer on every authenticated bootstrap, including renewals.
export class ClewApi extends Api {
  adoptReadFormats(answer) {
    super.adoptReadFormats(answer);
    const formats = answer?.read_formats?.topic_feed_positions;
    this.packFeeds = Boolean(answer?.instance_id && answer.actor && !answer.error &&
      Array.isArray(formats) && formats.includes(POSITION_FORMAT));
  }

  // A queued or replayed read can outlive its session. Choose the wire
  // format alongside the bearer on every attempt, leaving shared args alone.
  attempt(path, data, options, observation) {
    if (path === '/api/view' && this.packFeeds &&
        (data.name === 'topic_opening' || data.name === 'topic_dossiers') &&
        !Object.hasOwn(data.args, 'position_format')) {
      data = { ...data, args: { ...data.args, position_format: POSITION_FORMAT } };
    }
    return super.attempt(path, data, options, observation);
  }

  view(name, args, options) {
    const read = super.view(name, args, options);
    if (name !== 'topic_opening' && name !== 'topic_dossiers') return read;
    if (name === 'topic_dossiers') return read.then(expandPositions);
    return read.then(answer => answer?.feed && !answer.error
      ? { ...answer, feed: expandPositions(answer.feed) } : answer);
  }
}

// Only the authenticated listener can establish a reader. Never carry the
// old reader's DOM, live connection or writer across a change of identity.
export async function connect({ token, signal, refresh, reading, expired, cover, reconnecting, timing }) {
  if (!token) throw Error('Missing session.');
  const marker = readPeopleSessionMarker(window);
  const makeApi = token => new ClewApi(token, (url, options) => {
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
  let live, generation = 0, confirmed;
  function confirmBuild(stamp) {
    if (confirmed === stamp) return;
    confirmed = stamp;
    if (!build || stamp === build || signal.aborted) return;
    try { warmRelease(document, stamp, signal); } catch { /* Cache hints cannot block session recovery. */ }
  }
  confirmBuild(bootstrap.clew_build);
  class ClewRenewal extends SessionRenewal {
    confirm(answer, token, change) {
      const result = super.confirm(answer, token, change);
      if (result === 'current') api.adoptReadFormats(answer);
      if (result) confirmBuild(answer.clew_build);
      return result;
    }
  }
  const renewal = new ClewRenewal({ api, bootstrap, live: () => live,
    makeApi, personChange: () => generation, unavailable: expired, adopted: () => live?.reopen() });
  live = liveOffered(bootstrap) ? new Live({ token, initialSeq: bootstrap.transport.live.seq,
    renewing: () => Boolean(renewal.running) }) : null;
  // The People gate protects reads and commands. Its lifetime spans all
  // unanswered probes. Only a confirmed identity or retirement releases it.
  let checking = false, retry, note, ready, delay = 1000;
  function clearWait() {
    clearTimeout(retry);
    clearTimeout(note);
    retry = note = undefined;
    delay = 1000;
    reconnecting(false);
  }
  function changedReader() {
    if (samePeopleSessionMarker(marker, readPeopleSessionMarker(window))) return false;
    expired();
    return true;
  }
  async function probe() {
    if (signal.aborted || document.hidden || changedReader() || checking) return;
    const turn = generation;
    checking = true;
    if (note === undefined) note = setTimeout(() => reconnecting(true), 5000);
    const result = await renewal.renew({ signal, passiveSession: true }).catch(() => null);
    checking = false;
    if (signal.aborted || document.hidden || changedReader()) return;
    // An answer from before the tab was hidden cannot confirm its return.
    if (turn !== generation) return probe();
    if (!result) {
      retry = setTimeout(() => { retry = undefined; void probe(); }, delay);
      delay = Math.min(15000, delay * 2);
      return;
    }
    clearWait();
    ready = undefined;
    api.peopleChecking = false;
    cover(false);
  }
  function confirm() {
    if (signal.aborted) return Promise.resolve(null);
    if (!person) return renewal.renew({ signal, passiveSession: true }).catch(() => null);
    api.peopleChecking = true;
    const waiting = ready ??= api.peopleCheck.ready.then(() => signal.aborted ? null : 'current');
    if (retry === undefined) void probe();
    return waiting;
  }
  if (person) {
    api.connectionMissed = confirm;
    window.addEventListener('offline', confirm, { signal });
  }
  api.live = live;
  api.refused = confirm;
  live?.listen(event => {
    if (signal.aborted) return;
    if (event.kind === 'refused' || (person && event.state === 'down')) void confirm();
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
        generation++;
        clearWait();
        api.peopleChecking = true;
        // Without readable storage there is no way to rule out an
        // intervening account switch until the cookie is checked.
        if (!marker) cover(true);
      }
      return;
    }
    clearTimeout(retry);
    retry = undefined;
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
    if (!document.hidden && !api.peopleChecking && !live?.connected) refresh();
  }, 15000);
  signal.addEventListener('abort', () => {
    clearInterval(poll);
    clearWait();
    live?.stop();
    follow(null);
    api.signedOut = true;
    api.peopleChecking = false;
    api.invalidateViews();
  }, { once: true });
  if (person && document.hidden) wake();
  follow(live);
  live?.start();
  // A failed stamped asset can be the first sign of a Clew-only release.
  // Even a server retaining the very same token must supply a fresh stamp.
  async function updated() {
    if (!build || signal.aborted || person && changedReader()) return false;
    if (!confirmed || confirmed === build) {
      const turn = generation, current = api.token;
      try {
        const answer = await makeApi(current).bootstrap({ signal, passiveSession: true });
        if (signal.aborted || current !== api.token || !renewal.confirm(answer, current, turn)) return false;
      } catch {
        if (signal.aborted || !await confirm()) return false;
      }
    }
    return Boolean(confirmed && confirmed !== build && !signal.aborted && (!person || !changedReader()));
  }
  return { api, bootstrap, live, confirm, updated, confirmedBuild: () => confirmed };
}
