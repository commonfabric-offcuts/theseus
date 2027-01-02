import { attemptOf, isReadCancellation } from '../../web/api.mjs';
import { readFailure } from '../../web/freshness.mjs';

export const openingTopicWords = 'Still trying to open this topic…';
export const openingOfflineWords = 'You’re offline. This topic will open when you’re back.';
export const openingTeamWords = 'Still trying to open Team…';
export const openingReadOptions = { singleRead: true, propagateOpeningErrors: true };
export const openingFailuresKey = 'clew.opening-failures';
const delays = [250, 750, 1500, 3000, 6000, 10000];
const reported = new Set([
  'AUTHORITY_BUSY', 'AUTHORITY_CHANGED', 'CAPABILITIES_UNAVAILABLE', 'DATABASE_BUSY',
  'FORBIDDEN', 'INVALID_BINDING', 'NOT_FOUND', 'ORIGIN_REFUSED', 'PAGE_DELETED',
  'PERSON_SESSION_REQUIRED', 'REQUEST_UNCONFIRMED', 'RESOURCE_NOT_CURRENT',
  'SERVER_BUSY', 'SESSION_REQUIRED', 'SIGN_IN_REQUIRED', 'VIEW_TOO_LARGE',
]);

// Only a named read for a saved hint can be dropped. A link still needs
// its landing proof, and renewal always belongs to the session.
export function refusedHint(error, initial, target, messageId) {
  return initial && target && target !== messageId && !error?.renewal && error?.status !== 401 &&
    readFailure(error).code === 'FORBIDDEN';
}

function classify(error) {
  const attempt = attemptOf(error);
  const { code, kind } = readFailure(error);
  const received = attempt?.status ?? error?.status;
  const status = Number.isInteger(received) && received >= 100 && received < 600 ? received : 0;
  if (isReadCancellation(error) || isReadCancellation(attempt?.cause)) return null;
  const denied = ['authority', 'forbidden', 'reconnect', 'superseded'].includes(kind) ||
    [401, 403, 404, 410].includes(status) ||
    ['NOT_FOUND', 'PERSON_SESSION_REQUIRED', 'SIGN_IN_REQUIRED', 'VIEW_TOO_LARGE'].includes(code);
  return {
    code: reported.has(code) ? code : status ? 'HTTP_' + String(status) :
      attempt?.timedOut ? 'TRANSPORT_TIMEOUT' :
      attempt?.details === null ? 'CONNECTION_INTERRUPTED' : 'READ_FAILED',
    temporary: !denied && Boolean(attempt || code !== 'READ_FAILED') &&
      (kind === 'retry' || status >= 500 && status < 600),
  };
}

function record(document, code) {
  try {
    const storage = document.defaultView.sessionStorage;
    const saved = JSON.parse(storage.getItem(openingFailuresKey) ?? '[]');
    const rows = Array.isArray(saved) ? saved.slice(-99) : [];
    rows.push({ at_ms: Date.now(), code });
    storage.setItem(openingFailuresKey, JSON.stringify(rows));
  } catch { /* Opening must still work when storage is blocked or full. */ }
}

// First reads go straight through. After a failure, the tab spaces
// retries across empty surfaces and starts none while hidden. Each
// surface retains a single in-flight request until it answers or times out.
export function openingRetries(document, signal) {
  const pending = new Set();
  const win = document.defaultView;
  const offline = () => win?.navigator?.onLine === false;
  let timer, nextStart = 0;

  function schedule() {
    clearTimeout(timer);
    if (signal.aborted || document.hidden || !pending.size) return;
    const next = [...pending].reduce((first, entry) => {
      if (!first || entry.manual && !first.manual || entry.manual === first.manual && entry.due < first.due) return entry;
      return first;
    }, null);
    timer = setTimeout(() => {
      if (signal.aborted || document.hidden || !pending.has(next)) return schedule();
      pending.delete(next);
      next.manual = false;
      nextStart = Date.now() + delays[0];
      void next.run();
      schedule();
    }, Math.max(0, next.due - Date.now(), nextStart - Date.now()));
  }
  document.addEventListener('visibilitychange', schedule, { signal });
  win?.addEventListener?.('online', () => {
    nextStart = 0;
    for (const entry of pending) entry.online();
    schedule();
  }, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });

  return function owner(lifetime, waiting = () => {}) {
    let active, entry;
    return {
      read(work) {
        if (active) return active;
        let resolve, reject, failures = 0, shown = false;
        active = new Promise((yes, no) => { resolve = yes; reject = no; });
        const result = active;
        function show(value) {
          if (shown === value) return;
          shown = value;
          waiting(value);
        }
        function online() {
          entry.due = Date.now();
          if (shown === 'offline') show(failures > 1 ? 'retrying' : false);
        }
        function settle(error, value) {
          pending.delete(entry);
          entry = active = null;
          lifetime.removeEventListener('abort', cancel);
          show(false);
          if (error) reject(error);
          else resolve(value);
          schedule();
        }
        function cancel() { settle(lifetime.reason); }
        async function run() {
          try {
            lifetime.throwIfAborted();
            const value = await work();
            if (!lifetime.aborted) settle(null, value);
          } catch (error) {
            if (lifetime.aborted) return;
            const failure = classify(error);
            if (failure) record(document, failure.code);
            if (!failure?.temporary) return settle(error);
            entry.due = Date.now() + delays[Math.min(failures++, delays.length - 1)];
            pending.add(entry);
            if (offline()) show('offline');
            else if (failures > 1) show('retrying');
            schedule();
          }
        }
        entry = { due: 0, manual: false, run, online };
        if (lifetime.aborted) cancel();
        else {
          lifetime.addEventListener('abort', cancel, { once: true });
          void run();
        }
        return result;
      },
      retry() {
        if (!active) return false;
        if (pending.has(entry)) {
          entry.due = Date.now();
          entry.manual = true;
          schedule();
        }
        return active;
      },
    };
  };
}
