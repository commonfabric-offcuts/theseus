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
    let pendingUntil = 0;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(pendingPrefix)) pendingUntil = Math.max(pendingUntil, Number(storage.getItem(key)) || 0);
    }
    return { value, pendingUntil: pendingUntil > Date.now() ? pendingUntil : 0 };
  } catch {
    return undefined;
  }
}

export function samePeopleSessionMarker(left, right) {
  return left?.value === right?.value && left?.pendingUntil === right?.pendingUntil;
}

export async function changePeopleSession(win, request) {
  let pending;
  try {
    const storage = win.localStorage;
    const now = Date.now();
    for (let index = storage.length - 1; index >= 0; index--) {
      const key = storage.key(index);
      if (key?.startsWith(pendingPrefix) && Number(storage.getItem(key)) <= now) storage.removeItem(key);
    }
    const id = win.crypto.randomUUID();
    const key = pendingPrefix + id;
    // Each request owns its pending entry. Keep a changed value after expiry
    // so a suspended tab still rechecks after an abandoned request.
    storage.setItem(key, String(now + pendingTime));
    pending = key;
    storage.setItem(notice, id);
  } catch { /* A reader without storage keeps the return cover. */ }
  try {
    return await request();
  } finally {
    if (pending) {
      try {
        const storage = win.localStorage;
        storage.setItem(notice, win.crypto.randomUUID());
        storage.removeItem(pending);
      } catch { /* The pending marker also expires if this tab closes. */ }
    }
  }
}

export function isPeopleSessionChange(event) {
  return event.key === null || event.key === notice || Boolean(event.key?.startsWith(pendingPrefix));
}
