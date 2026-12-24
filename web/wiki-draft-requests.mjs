import { notebookStore } from './notebook-writing.mjs';

// A replacement sheet may open in the same turn. Wait only for this tab's
// queued journal writes and Web Lock release, never for the server.
const closing = new Map();

export async function openWikiDraft(binding, win) {
  await closing.get(JSON.stringify(binding));
  return notebookStore(binding, win);
}

export function closeWikiDraft(binding, writes, store) {
  if (!store) return;
  const key = JSON.stringify(binding);
  const closed = writes.catch(() => {}).then(() => store.close()).finally(() => {
    if (closing.get(key) === closed) closing.delete(key);
  });
  closing.set(key, closed);
  return closed;
}

// A dismissed sheet leaves the exact envelope in the journal. Checking it
// explicitly in the same session can join the original send or take its
// answer. Only the sheet that still owns the journal may consume that answer.
const sessions = new WeakMap();

export async function sendWikiDraft(session, request, send, current) {
  const requests = sessions.get(session) ?? new Map();
  sessions.set(session, requests);
  const id = request.operation_id;
  const answer = requests.get(id) ?? send(request);
  requests.set(id, answer);
  try {
    return await answer;
  } finally {
    if (current() && requests.get(id) === answer) requests.delete(id);
  }
}
