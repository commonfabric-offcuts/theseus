import { replyWords } from '../../web/reply-basis.mjs';
import { askWords, mountAsk } from './ask.mjs';

// Only this reader's current, public, addressed question is interactive.
// Older cards and withdrawn, closed or archived questions keep their text.
export function askFor(item, reader, author) {
  const q = item.question;
  if (item.whisper || item.removal || item.withheld || item.withdrawal || q?.archived ||
      q?.state !== 'waiting' || !q.waiting_on?.includes(reader)) return;
  const matches = row => row.actor_id === reader && row.ask_id === item.id && row.revision === item.revision;
  const row = q.choice_rows?.find(matches);
  const wait = item.acts?.cover?.waiting?.find(matches);
  const goAhead = item.go_ahead === true;
  const options = row?.can_choose ? row.options : [];
  const canWrite = q.can_answer_by_reply === true && !goAhead;
  if (!canWrite && !goAhead && !options?.length) return;
  return {
    id: item.id, revision: item.revision, author,
    question: row?.text || wait?.text,
    options, compactDefault: row?.default ?? wait?.default, canWrite,
    goAhead: goAhead ? { yes: 'Go ahead', no: 'Skip' } : null,
    answerRevision: item.reactions?.answer_revision ?? wait?.answer_revision ?? 0,
    canChoose: goAhead || Boolean(options?.length), canSnooze: true,
    snoozed: q.snoozed?.find(value => value.actor_id === reader)?.until_ms,
  };
}

// Only split and format the body for a card being drawn. Thread badges
// also check askFor while scanning the reader's messages.
function messageAskWords(item, fallback, reader) {
  const body = item && !item.preview ? replyWords(item.body, item.reply_basis, item.author_kind === 'agent') : '';
  return askWords(body, fallback || (item?.preview ? item.body : ''), reader);
}

// Team supplies only a prompt. Reuse the full body solely for a matching,
// still-actionable revision already in this visit.
export function teamAskWords({ topic_id, message_id, wait }, messages, topicId, reader) {
  const item = messages.get(message_id);
  const match = item && topic_id === topicId && item.id === wait.ask_id && item.revision === wait.revision &&
    wait.actor_id === reader && askFor(item, reader);
  return messageAskWords(match && item, match?.question || wait.text, reader);
}

export function showAsk(entry, item, ask, session, handlers) {
  const { bootstrap, api } = session;
  const life = new AbortController();
  const host = entry.words.ownerDocument.createElement('div');
  if (ask.snoozed && ask.snoozed > Date.now()) {
    host.className = 'clew-ask-result';
    host.textContent = 'Snoozed until ' + new Date(ask.snoozed).toLocaleString();
    entry.card.append(host);
    return () => host.remove();
  }
  const jump = host.ownerDocument.createElement('button');
  jump.type = 'button';
  jump.className = 'asked-you';
  jump.textContent = 'asked you';
  host.tabIndex = -1;
  host.id = 'ask-' + ask.id;
  jump.setAttribute('aria-controls', host.id);
  jump.onclick = () => {
    const pane = host.closest('#cover-side') || (host.closest('#cover-drop') && host.closest('#cover-content'));
    if (pane) pane.scrollTop += host.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    else host.scrollIntoView({ block: 'start', behavior: 'instant' });
    host.focus({ preventScroll: true });
  };
  entry.meta.insertBefore(jump, entry.meta.querySelector('.message-edited'));
  entry.askHost = host;
  // The card moves with the cover. Give it its own copy of the original
  // message time, independent of the thread's grouped day dividers.
  entry.askDay = entry.day.cloneNode(false);
  mountAsk(host, {
    stamp: { day: entry.askDay, time: entry.time.cloneNode(true) },
    ask: { ...ask, ...messageAskWords(item, ask.question, bootstrap.actor) },
    api, signal: AbortSignal.any([handlers.signal, life.signal]),
    instanceId: bootstrap.instance_id, authority: () => bootstrap.authority,
    refreshAsk: handlers.refresh,
    openReply(id, done) {
      host.closest('#cover-drop')?.querySelector('[data-dismiss]').click();
      return handlers.openReply(id, done);
    },
    showReceipt(receipt) {
      // The card and its receipt occupy different places. Keep the reading
      // line when the question leaves above it, including after a lost reply.
      const held = host.ownerDocument.getElementById('held');
      const top = held.hidden ? 0 : held.firstElementChild.getBoundingClientRect().bottom;
      const pane = host.closest('#cover-drop, #cover-side');
      const above = pane || host.getBoundingClientRect().bottom <= top;
      handlers.place.paint(() => {
        entry.askHost = entry.askDay = null;
        host.remove();
        jump.remove();
        entry.card.append(receipt());
      }, false, null, above ? undefined : null);
      // The receipt belongs to the message. Keep focus in the panel
      // while another question or the cover remains open.
      return pane?.querySelector('#thread-asks > div, #thread-cover:not([hidden])') ?? (pane && held.querySelector('.held-title'));
    },
    settled(result) {
      entry.answered = { revision: ask.revision, until: result.until_ms };
      // Written answers already refresh through the writer's receipt.
      if (result.until_ms !== undefined) handlers.refresh();
      else if (!result.answered_ask) handlers.refreshSaved();
    },
  });
  return () => {
    entry.askHost = entry.askDay = null;
    life.abort();
    jump.remove();
    host.remove();
  };
}
