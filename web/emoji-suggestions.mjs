// Topic visits replace Reactions, but keep this document. Read once on the
// first picker open, and let later opens see the last confirmed row. Neither
// creating the owner nor painting a message accesses storage or the network.
import { emojiKey, loadEmojiCatalog } from './emoji-catalog.mjs';

const sessions = new WeakMap();
const stamp = 'theseus-emoji-session';

function cachedRow(win, key) {
  try {
    const saved = JSON.parse(win?.localStorage?.getItem(key) ?? 'null');
    if (Array.isArray(saved) && saved.length <= 8 && saved.every(pair => Array.isArray(pair) && pair.length === 2 &&
        pair.every(text => typeof text === 'string' && text.length && text.length <= 128))) return saved;
  } catch { /* Storage is optional. */ }
  return null;
}

function sessionFor(owner) {
  const { instanceId, viewer, doc } = owner;
  const key = 'theseus-emoji:' + JSON.stringify([instanceId, viewer]);
  // outline_session is the public login identifier, never the bearer token.
  const login = owner.session();
  const id = JSON.stringify([instanceId, viewer, login]);
  const prior = sessions.get(doc ?? owner);
  if (prior?.id === id) return prior;
  const win = doc?.defaultView;
  const saved = cachedRow(win, key);
  const session = { key, id, login, row: saved ?? [], fresh: false, pending: null };
  try { session.fresh = saved !== null && win?.sessionStorage?.getItem(stamp) === id; }
  catch { /* Fall back to memory for this document. */ }
  sessions.set(doc ?? owner, session);
  return session;
}

async function refresh(owner, session) {
  const { api, doc } = owner;
  const win = doc?.defaultView;
  const current = () => owner.current() && !api.signedOut && sessions.get(doc ?? owner) === session &&
    session.pending === current && owner.session() === session.login;
  session.pending = current;
  try {
    // A post-commit refresh must not join a read that started before the write.
    const [catalog, answer] = await Promise.all([
      loadEmojiCatalog(), api.view('emoji_suggestions', {}, { readClass: 'background', retryBusy: false }),
    ]);
    if (!current() || answer?.instance_id !== owner.instanceId || !Array.isArray(answer.emoji) ||
        !answer.emoji.every(value => typeof value === 'string')) return;
    const entries = new Set(answer.emoji.map(value => catalog.byEmoji.get(emojiKey(value))).filter(Boolean));
    session.row = [...entries].slice(0, 8).map(([emoji, name]) => [emoji, name]);
    session.fresh = true;
    win?.localStorage?.setItem(session.key, JSON.stringify(session.row));
    win?.sessionStorage?.setItem(stamp, session.id);
  } catch { /* Preserve the last good row if a read or storage fails. */ }
  finally { if (session.pending === current) session.pending = null; }
}

export function suggestedEmoji(owner, { committed = false } = {}) {
  if (!owner.instanceId || !owner.viewer || !owner.current() || owner.api.signedOut) return [];
  const session = sessionFor(owner);
  if (committed) {
    // Clicking an existing chip before opening the picker needs no read.
    if (!session.fresh && !session.pending) return session.row;
    // If this refresh fails, the next open (even after reload) must retry.
    session.fresh = false;
    try { owner.doc?.defaultView?.sessionStorage?.removeItem(stamp); }
    catch { /* This document still tracks freshness in memory. */ }
  }
  if (committed || (!session.fresh && !session.pending?.())) void refresh(owner, session);
  return session.row;
}
