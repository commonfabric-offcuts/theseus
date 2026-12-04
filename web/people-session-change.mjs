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
  const random = win.crypto?.randomUUID ? win.crypto : globalThis.crypto;
  const id = random.randomUUID(), key = pendingPrefix + id;
  async function run(locked) {
    try {
      const storage = win.localStorage;
      storage.setItem(key, locked ? String(Date.now() + pendingTime) : '');
      storage.setItem(notice, id);
    } catch { /* A reader without storage keeps the return cover. */ }
    const controller = new AbortController();
    const close = () => controller.abort();
    win.addEventListener?.('pagehide', close, { once: true });
    try {
      return await request(controller.signal);
    } finally {
      win.removeEventListener?.('pagehide', close);
      try {
        const storage = win.localStorage;
        storage.setItem(notice, random.randomUUID());
        storage.removeItem(key);
      } catch { /* Keep the marker unresolved on a storage error. */ }
    }
  }
  const locks = win.navigator?.locks;
  if (!locks) return run(false);
  let entered = false;
  try {
    return await locks.request(key, () => {
      entered = true;
      return run(true);
    });
  } catch (error) {
    if (entered) throw error;
    return run(false);
  }
}

export function isPeopleSessionChange(event) {
  return event.key === null || event.key === notice || Boolean(event.key?.startsWith(pendingPrefix));
}
