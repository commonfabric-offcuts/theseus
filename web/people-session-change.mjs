export function safeDestination(value) {
  if (typeof value !== 'string' || !value.startsWith('/?') || value.length > 256) return '/';
  const query = new URLSearchParams(value.slice(2));
  const topic = query.get('topic'), message = query.get('message');
  if (!/^t-[0-9a-f]{32}$/.test(topic) || (message !== null && !/^m-[0-9a-f]{32}$/.test(message))
      || [...query].length !== (message === null ? 1 : 2) || query.getAll('topic').length !== 1) return '/';
  return `/?topic=${topic}${message === null ? '' : `&message=${message}`}`;
}

const notice = 'theseus-people-session-change';

export function signalPeopleSession(win) {
  try { win.localStorage.setItem(notice, win.crypto.randomUUID()); } catch { /* Focus also checks the session. */ }
}

export function isPeopleSessionChange(event) {
  return event.key === notice && Boolean(event.newValue);
}
