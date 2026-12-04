export function safeDestination(value) {
  if (typeof value !== 'string' || !value.startsWith('/?') || value.length > 256) return '/';
  const query = new URLSearchParams(value.slice(2));
  const topic = query.get('topic'), message = query.get('message');
  if (!/^t-[0-9a-f]{32}$/.test(topic) || (message !== null && !/^m-[0-9a-f]{32}$/.test(message))
      || [...query].length !== (message === null ? 1 : 2) || query.getAll('topic').length !== 1) return '/';
  return `/?topic=${topic}${message === null ? '' : `&message=${message}`}`;
}

const notice = 'theseus-people-session-change';
const pendingPrefix = notice + ':pending:';
const pendingTime = 30_000;
export const peopleSessionUnavailable = 'This browser can’t safely change accounts right now. Try again or open Theseus in another browser.';

const changeUnavailable = () => Object.assign(new Error(peopleSessionUnavailable), { code: 'PEOPLE_SESSION_UNAVAILABLE' });

export function readPeopleSessionMarker(win) {
  try {
    const storage = win.localStorage;
    const value = storage.getItem(notice);
    let pending = false, recheckAt = null;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key?.startsWith(pendingPrefix)) continue;
      const deadline = Number(storage.getItem(key));
      pending = true;
      if (Number.isFinite(deadline) && deadline > 0) recheckAt = recheckAt === null ? deadline : Math.min(recheckAt, deadline);
    }
    return { value, pending, recheckAt };
  } catch {
    return undefined;
  }
}

export function samePeopleSessionMarker(left, right) {
  return left?.value === right?.value && left?.pending === right?.pending && left?.recheckAt === right?.recheckAt;
}

export function waitForPeopleSession(win, marker, check) {
  const locks = win.navigator?.locks;
  if (marker.recheckAt === null || !locks) return undefined;
  return win.setTimeout(async () => {
    try {
      const storage = win.localStorage;
      for (let index = storage.length - 1; index >= 0; index--) {
        const key = storage.key(index);
        if (!key?.startsWith(pendingPrefix)) continue;
        const value = storage.getItem(key), deadline = Number(value);
        if (!(deadline > 0 && deadline <= Date.now())) continue;
        // Time alone does not settle a request. A closed document releases
        // its lock and terminates its non-keepalive fetch.
        await locks.request(key, { ifAvailable: true }, lock => {
          if (lock && storage.getItem(key) === value) storage.removeItem(key);
        });
      }
    } catch { /* Keep the marker unresolved on a storage or lock error. */ }
    check();
  }, Math.max(1000, marker.recheckAt - Date.now()));
}

export async function changePeopleSession(win, request) {
  const locks = win.navigator?.locks;
  if (!locks) throw changeUnavailable();
  const random = win.crypto?.randomUUID ? win.crypto : globalThis.crypto;
  const id = random.randomUUID(), key = pendingPrefix + id;
  let entered = false;
  try {
    return await locks.request(key, async () => {
      entered = true;
      const controller = new AbortController();
      const close = () => controller.abort();
      let storage;
      try {
        win.localStorage.getItem(notice);
        storage = win.localStorage;
      } catch { /* Without readable storage, the existing return cover still applies. */ }
      try {
        if (storage) {
          try {
            storage.setItem(key, String(Date.now() + pendingTime));
            storage.setItem(notice, id);
          } catch {
            throw changeUnavailable();
          }
        }
        win.addEventListener?.('pagehide', close, { once: true });
        return await request(controller.signal);
      } finally {
        win.removeEventListener?.('pagehide', close);
        if (storage) {
          try { storage.setItem(notice, random.randomUUID()); } catch { /* The start value remains changed. */ }
          try { storage.removeItem(key); } catch { /* A later reader can take the released lock. */ }
        }
      }
    });
  } catch (error) {
    if (entered) throw error;
    throw changeUnavailable();
  }
}

export function isPeopleSessionChange(event) {
  return event.key === null || event.key === notice || Boolean(event.key?.startsWith(pendingPrefix));
}
