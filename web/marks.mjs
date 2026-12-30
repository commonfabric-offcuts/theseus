import { delegatePill } from './message-attribution.mjs';
import { detailChildren } from './card-detail-dom.mjs';
import { editChangeMark } from './message-changes.mjs';
import { cardRevisionTime, paintCardEditHistory } from './edit-echo.mjs';
// The person's marks on messages, as this page knows them. A mark's revision
// is its whole state (odd marked, even not, 0 never marked) and only grows, so
// the page keeps, for each message, the highest revision anything has told it:
// the marks view, an open's editor_state, a receipt, or a refusal's
// current_versions. Nothing here reads a delivery or writes anything but
// message.mark.
//
// Clearing is the person's act of reading: a card's click or keypress, the
// topic's Read it, or an explicit unread landing. The revision that act may clear is the one the page knew
// for that message at the act (capture), never one an answer brings later, so
// a mark renewed while the open is under way survives: the clear is refused.
// The clear is sent only for an open that succeeded and is still the one shown,
// while the page is in front; a page in the background sends it when it is
// shown again, if that same open is still shown.
import { shownTime, timeNode } from './times.mjs';

const PAGE = 50;
const pairOf = authority => ({ authority_id: authority?.authority_id, authority_epoch: authority?.authority_epoch });
const revision = value => Number.isSafeInteger(value) && value >= 0;

function validPage(page, instance, topicId, cursor) {
  if (!page || page.error || page.instance_id !== instance || page.topic_id !== topicId || !Array.isArray(page.items) ||
      !(page.next_cursor === null || Number.isSafeInteger(page.next_cursor))) return false;
  let previous = cursor ?? 0;
  for (const item of page.items) {
    if (typeof item?.message_id !== 'string' || !item.message_id || !Number.isSafeInteger(item.seq) || item.seq <= previous ||
        !revision(item.mark_revision) || item.mark_revision % 2 !== 1) return false;
    previous = item.seq;
  }
  return page.next_cursor === null || (page.items.length > 0 && page.next_cursor === previous);
}

export class Marks {
  constructor({ api, instanceId, authority, doc = globalThis.document, win = globalThis, cancelOpen = () => false,
    recorded = () => {}, id = () => crypto.randomUUID(), openingPage = null }) {
    if (!instanceId || typeof authority !== 'function') throw Error('Marks need a confirmed instance and its authority.');
    Object.assign(this, { api, instanceId, authority, doc, win, cancelOpen, recorded, id });
    this.known = new Map(); this.envelopes = new Map(); this.sending = new Map(); this.loads = new Map();
    this.openingPage = openingPage;
    this.listeners = new Set(); this.epoch = 0; this.deferred = null; this.authorityKey = null;
    const resume = () => this.resume();
    doc?.addEventListener?.('visibilitychange', resume); win?.addEventListener?.('focus', resume);
  }
  listen(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit() { for (const listener of [...this.listeners]) listener(); }

  // What the page knows of one message: its highest revision, or null.
  state(messageId) {
    const known = this.known.get(messageId);
    return known ? { marked: known.revision % 2 === 1, mark_revision: known.revision } : null;
  }
  busy(messageId) { return (this.sending.get(messageId) ?? 0) > 0; }
  isMarkedIn(topicId, messageId) {
    const known = this.known.get(messageId);
    return known !== undefined && known.topicId === topicId && known.revision % 2 === 1;
  }
  // The person's marked messages in a topic, oldest first.
  marked(topicId) {
    return [...this.known].filter(([, k]) => k.topicId === topicId && k.revision % 2 === 1)
      .map(([messageId, k]) => ({ messageId, seq: k.seq, revision: k.revision })).sort((a, b) => a.seq - b.seq);
  }
  learn(messageId, value, { topicId = null, seq = null } = {}, quiet = false) {
    if (typeof messageId !== 'string' || !messageId || !revision(value)) throw Error('A mark names a message and its revision.');
    const known = this.known.get(messageId);
    if (known && known.revision >= value) {
      known.topicId ??= topicId; known.seq ??= seq; return false;
    }
    this.known.set(messageId, { revision: value, topicId: known?.topicId ?? topicId, seq: known?.seq ?? seq, epoch: this.epoch });
    if (!quiet) this.emit();
    return true;
  }

  // Reads every page of the person's marks in a topic. A mark the page knew
  // before the read began and the read no longer lists has been cleared since,
  // so it is at least one revision on; one learned while the read ran is left
  // as it is. A load asked for while one runs runs once more after it.
  // Settles true when the marks were read, false when they were not.
  load(topicId, read, initial = false) {
    // Even a refresh that beats the first draw retires the snapshot. An
    // older empty page must never clear a mark already learned here.
    const opening = this.openingPage;
    this.openingPage = null;
    const running = this.loads.get(topicId);
    if (running) { running.again = true; return running.done; }
    const load = { again: false };
    load.done = (async () => {
      let read_ = false;
      let first = initial && !this.known.size ? opening?.() : null;
      do {
        load.again = false;
        read_ = await this.readAll(topicId, read, first).then(() => true, () => false);
        first = null;
      } while (load.again);
      return read_;
    })().finally(() => this.loads.delete(topicId));
    this.loads.set(topicId, load);
    return load.done;
  }
  async readAll(topicId, read, first) {
    const start = ++this.epoch, listed = new Map();
    let cursor = null;
    do {
      // Match the ordinary read's asynchronous delivery. The dossier must
      // take its landing position before the marks strip changes the layout.
      let page = cursor === null && first ? await first : null;
      if (!validPage(page, this.instanceId, topicId, cursor) || page.items.length > PAGE) {
        page = await read({ topic_id: topicId, limit: PAGE, ...(cursor === null ? {} : { cursor }) });
        if (!validPage(page, this.instanceId, topicId, cursor)) throw Error('The marks page could not be confirmed.');
      }
      for (const item of page.items) listed.set(item.message_id, item);
      cursor = page.next_cursor;
    } while (cursor !== null);
    let changed = false;
    for (const item of listed.values()) changed = this.learn(item.message_id, item.mark_revision, { topicId, seq: item.seq }, true) || changed;
    for (const [messageId, known] of this.known) {
      if (known.topicId === topicId && known.revision % 2 === 1 && known.epoch < start && !listed.has(messageId)) {
        changed = this.learn(messageId, known.revision + 1, {}, true) || changed;
      }
    }
    if (changed) this.emit();
  }

  // One envelope per message, state and revision, made once and sent again as
  // it is until Core records an answer to it. One made under another authority
  // is dropped: it can only be refused.
  envelope(messageId, marked, at) {
    const authority = pairOf(this.authority()), key = JSON.stringify(authority);
    if (this.authorityKey !== key) { this.envelopes.clear(); this.authorityKey = key; }
    const name = `${messageId}:${marked}:${at}`;
    if (!this.envelopes.has(name)) {
      this.envelopes.set(name, { v: 1, instance_id: this.instanceId, operation_id: this.id(), kind: 'message.mark',
        target: { message_id: messageId }, expected: { mark_revision: at, authority }, args: { marked } });
    }
    return { name, envelope: structuredClone(this.envelopes.get(name)) };
  }
  async send(messageId, marked, at) {
    if (typeof marked !== 'boolean' || !revision(at)) throw Error('A mark is sent with its state and the revision it was seen at.');
    const { name, envelope } = this.envelope(messageId, marked, at);
    const accept = receipt => {
      if (receipt?.recorded !== true || receipt.operation_id !== envelope.operation_id) return receipt;
      if (this.envelopes.get(name)?.operation_id !== envelope.operation_id) return receipt;
      this.envelopes.delete(name);
      const result = receipt.result;
      if (receipt.status === 'committed' && result?.message_id === messageId) {
        this.learn(messageId, result.mark_revision, { topicId: result.topic_id, seq: result.seq }, true);
      }
      const current = receipt.error?.current_versions?.mark_revision;
      if (receipt.error?.code === 'REVISION_CONFLICT' && revision(current)) this.learn(messageId, current, {}, true);
      this.recorded(receipt);
      return receipt;
    };
    this.sending.set(messageId, (this.sending.get(messageId) ?? 0) + 1); this.emit();
    try {
      return accept(await this.api.command(envelope, { onChecked: receipt => { accept(receipt); this.emit(); } }));
    } finally {
      const left = this.sending.get(messageId) - 1;
      if (left) this.sending.set(messageId, left); else this.sending.delete(messageId);
      this.emit();
    }
  }

  // The person's act of reading one message: the revision it may clear.
  capture(messageId) {
    const known = this.known.get(messageId);
    return known && known.revision % 2 === 1 ? { messageId, revision: known.revision } : null;
  }
  // An open, and for a reading open, the clear it earns.
  async open(registry, ref, options, act = null) {
    const presentation = await registry.open(ref, options);
    if (act) this.settle(presentation, act, registry);
    return presentation;
  }
  settle(presentation, act, registry) {
    // Only the open now shown decides the waiting clear: a superseded open's
    // late answer leaves the current one's clear alone.
    if (!presentation || !registry.isSourceCurrent(presentation)) return;
    this.deferred = null;
    if (presentation.sourceUnavailable || presentation.mark?.marked !== true) return;
    this.read(act, () => registry.isSourceCurrent(presentation));
  }
  // An explicit reading act earns a clear only while its message is still
  // shown. The Reader and an unread landing supply their own lifetime check.
  read(act, current) {
    if (!current()) return;
    this.deferred = null;
    if (!act) return;
    const attempt = () => {
      if (!current()) return;
      if (!this.shown()) { this.deferred = attempt; return; }
      this.send(act.messageId, false, act.revision).catch(() => {});
    };
    attempt();
  }
  shown() { return this.doc?.visibilityState === 'visible' && this.doc.hasFocus?.() === true; }
  resume() {
    const attempt = this.deferred;
    if (!attempt || !this.shown()) return;
    this.deferred = null; attempt();
  }
  // The page is leaving: an open under way is cancelled and a waiting clear
  // is dropped.
  leave() { this.deferred = null; this.cancelOpen(); }
}

// The Reader's toggle for one message, or hidden where it cannot be marked.
export function paintMarkButton(button, state) {
  button.hidden = !state;
  if (!state) return;
  button.textContent = state.marked ? 'Marked unread' : 'Mark unread';
  button.setAttribute('aria-pressed', String(state.marked));
  if (state.busy) button.setAttribute('aria-disabled', 'true'); else button.removeAttribute('aria-disabled');
}

export const marksWords = count => `${count} message${count === 1 ? '' : 's'} marked unread`;

// What a card's message carries that the person may want to know at a glance
// (item 127, docs/topic-reading.md): how many images it has, and whether the
// person has a private note on it or a reply saved from it and not sent. Core
// says the two for the reader alone (`yours`), so another's never shows.
export function carriesOf(item) {
  const attachments = Array.isArray(item?.attachments) ? item.attachments : [];
  return { images: attachments.filter(attachment => /^image\//.test(attachment?.content_type ?? '')).length,
    note: item?.yours?.note === true, reply: item?.yours?.reply === true };
}
// Each mark's words: its accessible name and its tooltip.
export const carryWords = { image: count => (count === 1 ? 'Has an image' : `Has ${count} images`),
  note: 'Your private note, which only you can see', reply: 'Your reply, saved and not sent' };
const carryMarks = carries => (carries ? [carries.images > 0 && ['image', carryWords.image(carries.images)],
  carries.note && ['note', carryWords.note], carries.reply && ['reply', carryWords.reply]].filter(Boolean) : []);
// The marks as one group of glyphs, each named and titled in its words, or null when there are none. A stack's head
// row, which stands for its first message while that message's card is folded into it, shows them too (reply-stacks.mjs).
export function carriesNode(doc, carries, marks = carryMarks(carries)) {
  if (!marks.length) return null;
  const held = doc.createElement('span');
  held.className = 'card-carries';
  for (const [kind, words] of marks) {
    const mark = doc.createElement('span');
    mark.className = `carry carry-${kind}`; mark.setAttribute('role', 'img'); mark.setAttribute('aria-label', words);
    held.append(mark);
  }
  return held;
}

// A card's author line keeps the name in one pill. Unread and the time can
// move together to the next line. sent is when the message was sent, or null
// for one from before times were kept. carries
// (carriesOf): beside the time, a small glyph for each thing the message
// carries, a mark and not a control, named and titled in words. edited: its
// words were changed after it was sent (docs/message-edit.md), said last.
export function paintAuthor(author, name, sent, marked, edited = false, carries = null, changes = null, principal = null) {
  const marks = carryMarks(carries);
  const revisedAt = cardRevisionTime(changes?.item);
  // A previous revision already has its own time and history. Leave a
  // changes toggle at its natural width so its press target stays intact.
  const reserve = !edited && Boolean(changes?.reserveRevision);
  if (reserve) author.dataset.editReservation = 'first';
  else if (changes?.reserveRevision && !changes.struck) {
    // An older edit without a timestamp has no Changes button yet.
    author.dataset.editReservation = revisedAt === null ? 'untimed' : 'revised';
  } else if (author.dataset.editReservation) delete author.dataset.editReservation;
  const shows = JSON.stringify([marks, name, principal, sent, sent === null ? null : shownTime(sent),
    marked, edited, changes?.struck, changes?.shown(), revisedAt, reserve]);
  if (author.dataset.shows === shows) {
    paintCardEditHistory(author, changes?.item, changes?.read);
    return;
  }
  author.dataset.shows = shows;
  const children = [...author.children];
  const details = new Map(children.filter(child => ['message-retracted', 'whisper-label', 'whisper-wait', 'asks-you'].some(name => child.classList.contains(name)))
    .map(child => [['message-retracted', 'whisper-label', 'whisper-wait', 'asks-you'].find(name => child.classList.contains(name)), child]));
  const content = document.createElement('span');
  const named = document.createElement('span');
  named.className = 'author-name'; named.append(name);
  content.append(named);
  if (principal) {
    author.dataset.delegated = 'true';
    // Keep the named principal intact when this card moves in and out of Chat.
    const forYou = document.createElement('span');
    forYou.className = 'chat-for-you';
    forYou.textContent = 'for you';
    content.append(delegatePill(document, principal), forYou);
  } else if (author.dataset.delegated) {
    delete author.dataset.delegated;
  }
  const unread = [];
  if (marked) {
    const pill = document.createElement('span'), spoken = document.createElement('span');
    pill.className = 'unread-mark'; pill.textContent = 'Unread'; pill.setAttribute('aria-hidden', 'true');
    spoken.className = 'sr-only'; spoken.textContent = ', marked unread';
    unread.push(pill, spoken);
  }
  // The marks are joined to the time, so a line that wraps keeps them beside it.
  const held = carriesNode(document, carries, marks);
  if (sent !== null) {
    const at = document.createElement('span'), time = timeNode(sent, document);
    at.className = 'message-time';
    // Chat can hide the outgoing name and its separator without replacing
    // the timestamp or the marks that share this line.
    const separator = document.createElement('span');
    separator.className = 'message-time-separator';
    separator.textContent = ' · ';
    at.append(...unread, separator);
    if (held) { const together = document.createElement('span'); together.className = 'together'; together.append(time, held); at.append(together); }
    else at.append(time);
    content.append(at);
  } else {
    content.append(...unread);
    if (held) content.append(held);
  }
  const edit = editChangeMark(document, edited, { ...changes, revisedAt }, '·\u00a0');
  if (edit) content.append(edit);
  else if (reserve) {
    // Give paintStar the same unbreakable group as the eventual revision,
    // even when this message has no sent time. No text or control is saved.
    const space = document.createElement('span');
    space.className = 'message-edit-revision-space';
    space.setAttribute('aria-hidden', 'true');
    content.append(space);
  }
  // Keep the live press target when a floating header repaints during a press.
  const pills = children.filter(child => child.dataset?.windowAgentTrigger !== undefined);
  const core = [...content.children].map(child => pills.find(pill => pill.className === child.className &&
    pill.textContent === child.textContent && pill.getAttribute('aria-label') === child.getAttribute('aria-label')) ?? child);
  const at = core.findIndex(child => child.classList.contains('message-time'));
  const kept = names => names.flatMap(name => details.has(name) ? [details.get(name)] : []);
  const desired = at < 0 ? [...core, ...kept(['message-retracted', 'whisper-label', 'whisper-wait', 'asks-you'])]
    : [...core.slice(0, at), ...kept(['whisper-label', 'asks-you']), ...core.slice(at), ...kept(['message-retracted', 'whisper-wait'])];
  const historyControl = children.find(child => child.classList.contains('message-edit-history-button'));
  if (historyControl) desired.push(historyControl);
  // Time and revision updates can repaint a byline between Chat layouts.
  const chatPin = children.find(child => child.classList.contains('chat-pin'));
  if (chatPin) desired.push(chatPin);
  const windowNew = children.find(child => child.classList.contains('cover-window-new-label'));
  if (windowNew) desired.push(windowNew);
  const windowControls = children.find(child => child.classList.contains('message-window-controls'));
  if (windowControls) desired.push(windowControls);
  detailChildren(author, desired);
  paintCardEditHistory(author, changes?.item, changes?.read);
}

// Item 649: a shortcut on the drawn card to the reader's own private note.
// Use a span button, as the card's star does: the card itself is a button.
export function paintNoteCorner(card, item, open, doc = document) {
  let corner = card.querySelector(':scope > .note-corner');
  if (item?.yours?.note !== true) { corner?.remove(); return; }
  const reply = card.querySelector(':scope > .card-reply-composer');
  if (corner) {
    if (corner.nextElementSibling !== reply) card.insertBefore(corner, reply);
    return;
  }
  corner = doc.createElement('span'); corner.className = 'note-corner';
  corner.setAttribute('role', 'button'); corner.tabIndex = 0;
  corner.setAttribute('aria-label', 'Open your private note');
  const ink = doc.createElement('span'); ink.className = 'note-corner-glyph carry-note';
  ink.setAttribute('aria-hidden', 'true'); corner.append(ink);
  const press = () => open(item.id, corner);
  corner.onclick = event => { event.preventDefault(); event.stopPropagation(); press(); };
  corner.onkeydown = event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); press(); }
  };
  card.insertBefore(corner, reply);
}
