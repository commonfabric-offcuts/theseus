import { waitPages, groupWaits } from './for-you-list.mjs';
import { visibleDetails } from './for-you-details.mjs';
import { passiveRead } from './passive-read.mjs';
import { askWords, laterMenu, mountAsk } from './ask.mjs';
import { inlineWords, listLineParts, quoteLinePrefix } from '../../web/message-format.mjs';

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });

function style(name) {
  const href = new URL(name, import.meta.url).href;
  const existing = [...document.styleSheets].find(sheet => sheet.href === href);
  if (existing) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onload = resolve;
    link.onerror = () => { link.remove(); reject(Error('Couldn’t load For you.')); };
    document.head.append(link);
  });
}

function element(parent, tag, className, text = '') {
  const node = parent.ownerDocument.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  if (tag === 'button') node.type = 'button';
  parent.append(node);
  return node;
}

function action(parent, label, click, className = '') {
  const button = element(parent, 'button', 'for-you-button ' + className, label);
  button.onclick = click;
  return button;
}

function time(parent, ms, compact = false) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 8.64e15) return;
  const date = new Date(ms);
  const today = new Date();
  let text = clock.format(date);
  if (date.toDateString() !== today.toDateString()) {
    // Count local dates even when a daylight saving change shifts midnight.
    const earliest = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6);
    text = compact ? (date < earliest ? monthDay : day).format(date) : day.format(date) + ' ' + text;
  }
  const node = element(parent, 'time', '', text);
  node.dateTime = date.toISOString();
}

export function waitRow(item) {
  const wait = item?.wait, id = wait?.message_id;
  if (!id || typeof item.topic_id !== 'string') return;
  const kind = wait.kind === 'preview' ? 'ready' : ['ask', 'go-ahead', 'message'].includes(wait.kind) ? 'ask' : null;
  if (!kind || kind === 'ask' && wait.kind !== 'message' && wait.ask_id !== id) return;
  const revision = wait.ask_id ? wait.revision ?? wait.ask_context?.revision : wait.message_revision;
  return { kind, id, root: item.root_id ?? id, revision, topic: item.topic_id, outcome: item.workspace_id, title: item.topic_title,
    when: wait.sent_ms, headline: item.title, words: wait.text, wait };
}

export function deliveryRow(item) {
  const message = item?.message;
  if (item?.state !== 'pending' || !item.reasons?.includes('addressed') || !item.id || !message?.id || !item.topic?.id ||
      item.topic.id !== message.topic_id || message.question?.waiting_on?.includes(item.recipient_id) ||
      message.withheld || message.removal || message.withdrawal) return;
  return { kind: 'new', id: message.id, delivery: item.id, topic: item.topic.id, title: item.topic.title,
    when: message.sent_ms, seq: message.seq, author: message.author_id, words: message.body, revision: message.revision };
}

function group(host, title) {
  const section = element(host, 'section', 'for-you-group');
  const heading = element(section, 'div', 'for-you-heading');
  element(heading, 'h3', '', title);
  return { section, heading, list: element(section, 'div') };
}

function excerptWords(words = '') {
  const lines = (words ?? '').trim().split(/\r?\n/u);
  let start = 0;
  while (start < lines.length && (!lines[start].trim() || quoteLinePrefix(lines[start]))) start++;
  return lines.slice(start).map(line => {
    const list = listLineParts(line);
    return inlineWords(list ? line.slice(list.content) : line.replace(/^ {0,3}#{1,6}\s+/u, '')).trim();
  }).filter(Boolean).slice(0, 3).join(' ');
}

export async function openForYou({ requested, parent, opener, session, workspace, waitingRail, showWaits, visit, navigate, replyTo, usable, panelRead, answered, loaded, snoozed }) {
  await Promise.all([style('./for-you.css'), style('./ask.css')]);
  visit.throwIfAborted();
  if (!requested() || !usable()) return;
  const { api, bootstrap } = session;
  const life = new AbortController();
  const signal = AbortSignal.any([visit, life.signal]);
  const read = async (name, args, requestSignal = signal, readClass = 'foreground', timing) => {
    const options = readClass === 'background' ? passiveRead(requestSignal) : { signal: requestSignal, readClass };
    if (timing) options.timing = timing;
    const page = await api.view(name, args, options);
    requestSignal.throwIfAborted();
    if (page?.error) throw Object.assign(Error('Couldn’t confirm this view.'), { details: page });
    if (page?.instance_id !== bootstrap.instance_id) throw Error('Couldn’t confirm this view.');
    return page;
  };
  const doc = opener.ownerDocument;
  const overlay = element(parent, 'dialog');
  overlay.id = 'for-you-dialog';
  overlay.setAttribute('aria-labelledby', 'for-you-title');
  const head = element(overlay, 'header', 'for-you-header');
  const title = element(head, 'h2', '', 'For you');
  title.id = 'for-you-title';
  title.tabIndex = -1;
  title.autofocus = true;
  const total = element(title, 'span', 'for-you-total');
  const dismiss = action(head, '×', () => void close(), 'for-you-close');
  dismiss.setAttribute('aria-label', 'Close For you');
  const panel = element(overlay, 'div', 'for-you-content');
  const waiting = element(panel, 'div', 'for-you-waiting');
  const empty = element(panel, 'p', 'for-you-empty', 'Nothing waiting for you');
  empty.hidden = true;
  const arrivals = group(panel, 'New for you');
  const upcoming = group(panel, 'Coming up');
  const more = action(panel, 'Show older messages', () => void load(false));
  upcoming.section.before(more);
  const notice = element(panel, 'p', 'for-you-line');
  notice.setAttribute('role', 'status');
  const retry = action(panel, 'Retry', () => void load(true));
  arrivals.section.before(notice, retry);
  retry.hidden = more.hidden = true;
  const groups = new Map([['new', arrivals], ['upcoming', upcoming]]);
  const outcomes = new Map();
  const details = visibleDetails({ overlay, signal, loaded, session, read, usable });
  const rows = new Map(), seenDuringRead = new Set();
  let reading, cursor, pages = 1, writing = false, closing = false;
  let pressedSlot, reply, concealedFocus, expanded, placeOnLift;
  let recheckOnLift = false, fallbackPending = false;
  let refreshPending = false, pageFailed = false, loadedWaits = false;
  let count, counts = new Map(), pendingRows = [], schedule = [], news = [];
  // Core counts one waiting thread even when a different Ask or Ready
  // becomes its representative. Receipts still belong to a specific act.
  const key = row => row.root ? 'wait:' + row.root : row.kind + ':' + (row.delivery ?? row.id);
  const successor = row => pendingRows.find(item => item.root === row.root &&
    (item.id !== row.id || item.kind !== row.kind));
  const stamp = row => JSON.stringify(row);
  const working = entry => entry.pending || entry.check || entry.node.querySelector('[aria-busy=true], .clew-ask-pressed');
  const limits = Math.min(20, bootstrap.limits.page_max);

  async function close() {
    if (closing || signal.aborted) return;
    closing = true;
    try {
      const active = reply;
      if (active && !await active.keep()) return;
      active?.retire();
      life.abort();
      if (!visit.aborted && opener.isConnected) opener.focus({ preventScroll: true });
    } finally {
      closing = false;
    }
  }

  function updateGroups() {
    for (const { section, list } of groups.values()) section.hidden = !list.childElementCount;
    markAll.hidden = arrivals.section.hidden;
    more.hidden = cursor == null;
    markAll.textContent = cursor != null ? 'Mark shown seen' : 'Mark all seen';
  }

  function publish(updateWaitCount) {
    total.textContent = count ? ' ' + count : '';
    empty.hidden = count !== 0;
    updateWaitCount(count);
    showWaits(counts, pendingRows.length === count);
    for (const [id, group] of outcomes) group.count.textContent = String(counts.get(id) ?? 0);
  }

  // Opening replaces a button under the pointer. Do not let the rest of
  // the gesture navigate, choose an answer or open a different line.
  let openingPress, heldReturn = false;
  overlay.addEventListener('click', event => {
    const prior = openingPress;
    if (!prior) return;
    // Touch clicks can both report detail 1. Keep quick taps at the same
    // position together without delaying a press on another control.
    if (!event.detail || (event.detail === 1 && event.timeStamp - prior.at > 500) ||
        Math.hypot(event.clientX - prior.x, event.clientY - prior.y) > 16) {
      openingPress = null;
      return;
    }
    prior.at = event.timeStamp;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true, signal });
  overlay.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    if (!event.repeat) heldReturn = Boolean(event.target.closest('.for-you-line-button'));
    else if (heldReturn) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, { capture: true, signal });
  overlay.addEventListener('keyup', event => {
    if (event.key === 'Enter') heldReturn = false;
  }, { signal });

  // Keep the line in place unless the actions would be below the edge.
  // A card too tall to fit starts just below the sticky header.
  function placeCard(node, top) {
    const card = node.getBoundingClientRect();
    const header = head.getBoundingClientRect().bottom;
    // Match the space at the end of the list, including the phone safe area.
    const gap = parseFloat(getComputedStyle(panel).paddingBottom);
    const bottom = overlay.getBoundingClientRect().top + overlay.clientTop + overlay.clientHeight - gap;
    overlay.scrollTop += card.top - Math.max(header, Math.min(top, bottom - card.height));
  }

  function expand(entry, press) {
    if (expanded === entry || writing || closing || entry.signal.aborted) return;
    const top = press && entry.line.getBoundingClientRect().top;
    if (expanded) {
      expanded.line.hidden = false;
      expanded.node.hidden = true;
      expanded.retireDetails?.();
    }
    expanded = entry;
    entry.line.hidden = true;
    entry.node.hidden = false;
    if (!entry.status) fill(entry.row, entry);
    details.observe(entry.row, entry, entry.lane);
    if (press) {
      if (press.detail) openingPress = { at: press.timeStamp, x: press.clientX, y: press.clientY };
      const field = reply?.entry === entry && reply.keep.field;
      (field || entry.node.querySelector('button:not([hidden]), a[href]') || entry.node).focus({ preventScroll: true });
      placeCard(entry.node, top);
      // Files can arrive after the card opens. Don't undo a reader's scroll.
      const position = overlay.scrollTop;
      const fit = () => {
        if (overlay.scrollTop === position && entry.node.contains(doc.activeElement))
          placeCard(entry.node, top);
      };
      entry.afterDetails = () => {
        if (pressedSlot) placeOnLift = fit;
        else fit();
      };
    }
  }

  function remove(row, entry, result) {
    const focused = entry.slot.contains(doc.activeElement);
    const next = entry.node.nextElementSibling || entry.node.previousElementSibling;
    if (entry.seen) {
      seenDuringRead.add(key(row));
      news = news.filter(item => key(item) !== key(row));
    }
    rows.delete(key(row));
    entry.life.abort();
    entry.node.remove();
    if (entry.line) {
      // A newer wait may already be known. Show it beside the receipt
      // even if the next read is delayed, and include it in focus order.
      const replacement = successor(row);
      if (replacement) entry.slot.after(mount(replacement, entry.slot.parentElement, entry.lane).slot);
      const lines = [...waiting.querySelectorAll('.for-you-line-button')];
      const index = lines.indexOf(entry.line);
      const adjacent = lines[index + 1] ?? lines[index - 1];
      const status = result?.until_ms != null ? 'Later' : row.kind === 'ready' ? 'Accepted' : 'Answered';
      const receipt = element(entry.slot, 'div', 'for-you-done');
      receipt.setAttribute('role', 'status');
      receipt.append(entry.line.firstChild);
      element(receipt, 'strong', '', status);
      entry.line.remove();
      // The action may have detached its button. If the reader moved to
      // another control while the answer was saving, leave it focused.
      const wasOpen = expanded === entry;
      if (wasOpen) expanded = null;
      // A WebKit tap can focus the dialog itself instead of the button.
      if (focused || (wasOpen && [doc.body, overlay, title].includes(doc.activeElement))) {
        // The reader may already have opened the adjacent card.
        const target = (expanded && adjacent === expanded.line ? controls(expanded)[0] : adjacent) ?? dismiss;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'nearest' });
      }
      // A live read can see this save before its receipt arrives. Never
      // subtract again or take a second Ask in the same thread with it.
      const indexInRead = pendingRows.findIndex(item => item.kind === row.kind && item.id === row.id);
      if (indexInRead >= 0) {
        pendingRows.splice(indexInRead, 1);
        counts = new Map(counts);
        counts.set(row.outcome, counts.get(row.outcome) - 1);
        count--;
        publish(panelRead());
      }
      // Another question may now be first in this very same thread.
      // Only a refresh can restore an old Ask. An older-message request
      // must finish its page before the background refresh replays it.
      void load(true, { quiet: true, supersede: reading?.replace });
    } else {
      updateGroups();
      if (focused) (next?.querySelector('button, a') ?? dismiss).focus({ preventScroll: true });
    }
  }

  function link(parent, row) {
    const anchor = element(parent, 'a', '', row.title || 'Open topic');
    const destination = { topic: row.topic };
    if (row.kind !== 'upcoming' || row.message) destination.message = row.message ?? row.id;
    const href = '/clew/?' + new URLSearchParams(destination);
    anchor.href = href;
    anchor.onclick = event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void navigate(href);
    };
    time(parent, row.when);
  }

  async function source(row, rowSignal, timing) {
    const item = await read('source', { source_ref: { kind: 'message', id: row.id } }, rowSignal, 'foreground', timing);
    if (item.source_ref?.kind !== 'message' || item.source_ref.id !== row.id || item.topic_id !== row.topic ||
        item.withheld || item.removal || item.withdrawal || item.whisper || !Number.isSafeInteger(item.revision) ||
        typeof item.body !== 'string') throw Error('This message is no longer available.');
    return item;
  }

  async function write(row, entry, done) {
    if (writing || closing || entry.signal.aborted) return;
    writing = true;
    try {
      await openReply(row, entry, done);
    } finally {
      writing = false;
    }
  }

  async function openReply(row, entry, done) {
    const active = reply;
    if (active && !await active.keep()) throw Error('Couldn’t keep your current reply.');
    entry.signal.throwIfAborted();
    if (closing) return;
    active?.retire();
    async function checkSource(timing) {
      const item = await source(row, entry.signal, timing);
      if (item.revision !== row.revision || row.wait.ask_id && (item.question?.state !== 'waiting' ||
          !item.question.waiting_on?.includes(bootstrap.actor) || item.question.can_answer_by_reply !== true)) {
        entry.status.textContent = 'This message changed. Your draft is kept.';
        void load(true);
        throw Error('This message changed. Close the reply and read the new message before sending.');
      }
      return item;
    }
    const item = await checkSource();
    if (closing) return;
    const root = item.stack_position?.root_id ?? item.dossier?.root_id ?? item.source_ref.id;
    if (session.windows?.away(item.topic_id, root)) {
      entry.status.textContent = 'This thread is open in another window.';
      return;
    }
    const host = element(entry.node, 'div', 'for-you-write');
    const controller = new AbortController();
    const writerSignal = AbortSignal.any([controller.signal, entry.signal]);
    const actions = entry.node.querySelector('.clew-ask, .for-you-actions');
    const retire = result => {
      const focused = host.contains(doc.activeElement);
      actions.inert = false;
      controller.abort();
      host.remove();
      if (reply?.retire !== retire) return;
      reply = null;
      if (result) done?.(result);
      if (closing || entry.signal.aborted) return;
      // A confirmed answer already left a receipt. Otherwise the writer
      // has finished its action and a known successor can appear now,
      // without waiting for pointerup cleanup or a second network read.
      const next = successor(row);
      if (next) paint(() => replaceRow(entry, next, entry.lane, focused ? 0 : undefined));
    };
    try {
      const keep = await replyTo(host, item, writerSignal, result => {
        if (writerSignal.aborted) return;
        retire(result);
      }, async () => {
        const active = reply;
        if (active?.retire === retire && await active.keep()) { retire(); void load(true); }
      }, checkSource);
      writerSignal.throwIfAborted();
      actions.inert = true;
      reply = { keep, retire, entry };
    } catch (error) {
      retire();
      throw error;
    }
  }

  function mutation(row, entry, command, matches) {
    return async function save() {
      if (entry.pending || entry.signal.aborted || entry.check && entry.check !== save) return;
      if (reply?.entry === entry) {
        if (!await reply.keep()) return;
        reply.retire();
      }
      entry.pending = true;
      const buttons = [...entry.node.querySelectorAll('button')];
      for (const button of buttons) button.disabled = true;
      entry.status.textContent = '';
      try {
        const request = entry.request ??= await command();
        entry.check = save;
        const check = async () => read('operation', { operation_id: request.operation_id }, entry.signal).catch(() => null);
        const valid = receipt => receipt?.instance_id === request.instance_id &&
          receipt.kind === request.kind && receipt.operation_id === request.operation_id && receipt.recorded === true;
        let receipt = entry.attempted ? await check() : null;
        entry.attempted = true;
        if (!valid(receipt)) {
          try { receipt = await api.command(request, { signal: entry.signal }); }
          catch (error) { receipt = error.details; }
          if (!valid(receipt)) receipt = await check();
        }
        entry.signal.throwIfAborted();
        if (!valid(receipt)) throw Error('Couldn’t confirm this update. Try again to check it.');
        if (receipt.status === 'rejected') {
          entry.request = entry.check = undefined;
          entry.attempted = false;
          void load(true);
          throw Error('Couldn’t save this update. Try again.');
        }
        if (receipt.status !== 'committed' || receipt.error || !matches(receipt.result))
          throw Error('Couldn’t confirm this update. Try again to check it.');
        remove(row, entry, receipt.result);
        if (request.kind === 'ask.snooze') snoozed();
      } catch (error) {
        if (!entry.signal.aborted) entry.status.textContent = error.message || 'Couldn’t save this update.';
      } finally {
        entry.pending = false;
        for (const button of buttons) button.disabled = Boolean(entry.check);
        entry.retry.hidden = !entry.check;
        entry.retry.disabled = false;
      }
    };
  }

  function envelope(kind, target, args = {}, expected = {}) {
    const { authority_id, authority_epoch } = bootstrap.authority;
    return { v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } } };
  }

  function mount(row, list, lane) {
    const isWait = row.kind === 'ask' || row.kind === 'ready';
    const slot = isWait ? element(list, 'div', 'for-you-slot') : list;
    const node = element(slot, 'article', 'for-you-' + (row.kind === 'new' ? 'new-row' : row.kind));
    node.dataset.message = row.id;
    const controller = new AbortController();
    const entry = { row, node, slot: isWait ? slot : node, lane, stamp: stamp(row),
      life: controller, signal: AbortSignal.any([signal, controller.signal]) };
    rows.set(key(row), entry);
    if (isWait) {
      slot.dataset.root = row.root;
      node.hidden = true;
      const line = entry.line = element(slot, 'button', 'for-you-line-button');
      const ask = row.kind === 'ask';
      const words = ask ? askWords(row.wait.ask_context?.body, row.words, bootstrap.actor).question : row.headline;
      element(line, 'span', 'for-you-words', excerptWords(words) || row.words || row.title);
      element(line, 'span', ask ? 'for-you-label ask' : 'for-you-label', ask ? 'Ask' : 'Ready');
      time(line, row.when, true);
      line.onclick = event => expand(entry, event);
    } else {
      fill(row, entry);
      details.observe(row, entry, lane);
    }
    return entry;
  }

  function fill(row, entry) {
    const { node } = entry;
    const meta = element(node, 'div', 'for-you-meta');
    link(meta, row);
    if (row.kind === 'ask') {
      const wait = row.wait;
      const goAhead = wait.kind === 'go-ahead';
      const options = wait.can_choose && Array.isArray(wait.options) ? wait.options : [];
      const body = element(node, 'div');
      const ask = { ...askWords(wait.ask_context?.body, row.words, bootstrap.actor), id: row.id, author: wait.author_id, revision: row.revision,
        goAhead: goAhead && !wait.go_ahead_changed ? { yes: 'Go ahead', no: 'Skip' } : null,
        answerRevision: wait.answer_revision, options, compactDefault: wait.default,
        canChoose: goAhead && !wait.go_ahead_changed || options.length > 0, canWrite: !goAhead, canSnooze: Boolean(wait.ask_id), snoozeWithoutChoices: true };
      mountAsk(body, { ask, api, instanceId: bootstrap.instance_id, authority: () => bootstrap.authority,
        signal: entry.signal, openReply: (_, done) => write(row, entry, done),
        settled(result) {
          remove(row, entry, result);
          // The writer owns the refresh for written answers, including
          // the case where a saved copy stays open until Done.
          if (result.until_ms !== undefined) snoozed();
          else if (!result.answered_ask) answered();
        },
        refreshAsk: () => void load(true) });
    } else if (row.kind === 'ready') {
      element(node, 'h4', '', row.headline);
      element(node, 'p', 'for-you-description for-you-snippet', excerptWords(row.words));
      const actions = element(node, 'div', 'for-you-actions');
      action(actions, 'Accept', mutation(row, entry, async () => {
        const item = await source(row, entry.signal);
        if (item.revision !== row.wait.message_revision || !Number.isSafeInteger(item.reactions?.thumb_revision))
          throw Error('This preview changed. Reopen For you to review it.');
        return envelope('message.thumb', { message_id: row.id }, { thumbed: true },
          { message_revision: item.revision, thumb_revision: item.reactions.thumb_revision });
      }, result => result?.message_id === row.id && result.topic_id === row.topic && result.thumbed === true), 'for-you-accept');
      const later = action(actions, 'Later', () => laterMenu(later, Date.now(), until => {
        void mutation(row, entry, () => envelope('ask.snooze', { message_id: row.id }, { until_ms: until }),
          result => result?.message_id === row.id && result.until_ms === until)();
      }, entry.signal));
      later.setAttribute('aria-haspopup', 'dialog');
      later.setAttribute('aria-expanded', 'false');
      action(actions, 'Reply', () => void write(row, entry).catch(error => { entry.status.textContent = error.message; }));
      actions.insertBefore(actions.lastElementChild, later);
    } else if (row.kind === 'new') {
      const line = element(node, 'div', 'for-you-excerpt');
      const excerpt = element(line, 'p', 'for-you-snippet');
      element(excerpt, 'strong', '', row.author);
      excerpt.append(excerptWords(row.words));
      entry.seen = mutation(row, entry, () => envelope('delivery.ack', { delivery_id: row.delivery }),
        result => result?.delivery_id === row.delivery && result.acknowledged === true);
      action(line, 'Seen', entry.seen);
    } else {
      element(node, 'p', 'for-you-description', row.words);
    }
    entry.status = element(node, 'p', 'for-you-line for-you-feedback');
    entry.status.setAttribute('role', 'status');
    entry.retry = action(node, 'Check and retry', () => void entry.check?.());
    entry.retry.hidden = true;
  }

  const markAll = action(arrivals.heading, 'Mark all seen', async () => {
    markAll.disabled = true;
    try {
      for (const entry of [...rows.values()]) {
        if (entry.seen && !entry.signal.aborted) await entry.seen();
      }
    } finally { markAll.disabled = false; }
  });

  function controls(entry) {
    // A collapsed line can still have a hidden card from an earlier visit.
    if (entry.line && !entry.line.hidden) return [entry.line];
    return [...entry.node.querySelectorAll('a, button:not([hidden])')];
  }

  function replaceRow(entry, row, lane, focus = controls(entry).indexOf(doc.activeElement)) {
    const fresh = mount(row, entry.slot.parentElement, lane);
    entry.slot.before(fresh.slot);
    entry.life.abort();
    entry.slot.remove();
    if (expanded === entry) expand(fresh);
    if (focus >= 0) (controls(fresh)[focus] ?? dismiss).focus({ preventScroll: true });
    return fresh;
  }

  // Insert only new lines. In particular, appending the global results must
  // never detach the local editor or the button under a finger.
  function reconcile(list, items, lane) {
    let previous, firstNew;
    for (const row of items) {
      const id = key(row);
      let entry = rows.get(id);
      if (!entry) {
        entry = mount(row, list, lane);
        firstNew ??= entry.node;
        if (previous) previous.after(entry.slot);
        else if (entry.line) list.querySelector('.for-you-line-button')?.parentElement.before(entry.slot);
        else list.prepend(entry.slot);
      } else if (entry.stamp === stamp(row)) {
        entry.lane = lane;
        if (!entry.node.hidden) details.observe(row, entry, lane);
      } else if (entry.slot === pressedSlot) {
        recheckOnLift = true;
      } else {
        entry.retireDetails?.();
        if (reply?.entry === entry) {
          if (entry.row.id === row.id) entry.status.textContent = 'This message changed. Your draft is kept.';
        } else if (!working(entry)) {
          entry = replaceRow(entry, row, lane);
        }
      }
      previous = entry.slot;
    }
    return firstNew;
  }

  function prune(items, include) {
    const keep = new Set(items.map(key));
    for (const [id, entry] of rows) {
      if (!include(entry) || keep.has(id)) continue;
      if (entry.slot === pressedSlot) {
        recheckOnLift = true;
        continue;
      }
      entry.retireDetails?.();
      if (working(entry) || reply?.entry === entry) continue;
      if (entry.slot.contains(doc.activeElement)) dismiss.focus({ preventScroll: true });
      if (expanded === entry) expanded = null;
      entry.life.abort();
      entry.slot.remove();
      rows.delete(id);
    }
  }

  // Directory names and order can arrive after the panel opens. Move
  // siblings around the reader's active section without detaching it.
  function alignRail(rail) {
    const fixed = (pressedSlot ?? doc.activeElement)?.closest('[data-outcome-id]');
    const ordered = [];
    for (const id of new Set([workspace, ...rail.keys(), ...outcomes.keys()])) {
      const group = outcomes.get(id);
      if (!group) continue;
      group.heading.firstChild.textContent = rail.get(id) ?? id;
      ordered.push(group.section);
    }
    let next = null;
    for (const section of ordered.reverse()) {
      if (section !== fixed && section.nextSibling !== next) waiting.insertBefore(section, next);
      next = section;
    }
  }
  waitingRail(() => paint(() => {
    const rail = waitingRail();
    alignRail(rail);
    // Global rows may have painted before the sidebar chose the first
    // outcome. Correct only the untouched automatic choice.
    if (!fallbackPending || !rail.size) return;
    fallbackPending = false;
    const { first } = groupWaits(pendingRows, workspace, rail.keys());
    if (first && !reply && !writing && doc.activeElement === title) expand(rows.get(key(first)));
  }), signal);
  panel.addEventListener('focusin', () => { fallbackPending = false; }, { signal });

  function paintWaits(result, local, lane, updateWaitCount) {
    const items = result.items.map(waitRow);
    if (items.some(row => !row)) throw Error('Unknown waiting item.');
    const rail = waitingRail();
    const { groups, first } = groupWaits(items, workspace, rail.keys());
    pendingRows = items;
    count = result.total;
    counts = new Map();
    if (local) counts.set(workspace, 0);
    let previous;
    for (const [id, rows] of groups) {
      let section = outcomes.get(id);
      if (!section) {
        section = group(waiting, rail.get(id) ?? id);
        outcomes.set(id, section);
        section.section.dataset.outcomeId = id;
        section.count = element(section.heading, 'span', 'for-you-count');
        if (previous) previous.after(section.section);
        else waiting.prepend(section.section);
      }
      section.heading.firstChild.textContent = rail.get(id) ?? id;
      previous = section.section;
      reconcile(section.list, rows, lane);
      counts.set(id, rows.length);
    }
    prune(items, entry => entry.line && (!local || entry.row.outcome === workspace));
    for (const [id, section] of outcomes) {
      if (!section.list.childElementCount) {
        section.section.remove();
        outcomes.delete(id);
      }
    }
    alignRail(rail);
    if (!loadedWaits && first) {
      fallbackPending = !rail.size && !groups.has(workspace);
      expand(rows.get(key(first)));
      loadedWaits = true;
    }
    publish(updateWaitCount);
  }

  function coveredMessages() {
    const covered = new Set([...pendingRows.map(row => row.id), ...schedule.map(row => row.message)]);
    // A retained preview can still have its own addressed delivery.
    for (const entry of rows.values()) if (entry.line) covered.add(entry.row.id);
    return covered;
  }

  function paintBelow(lane, replace) {
    const visible = coveredMessages();
    // A failed delivery read must never uncover an old hidden excerpt.
    news = news.filter(row => !visible.has(row.id) && !seenDuringRead.has(key(row))).sort((a, b) => b.seq - a.seq);
    const paging = doc.activeElement === more;
    const first = reconcile(arrivals.list, news, lane);
    reconcile(upcoming.list, schedule, lane);
    prune([...news, ...schedule], entry => !entry.line);
    updateGroups();
    if (paging && ((!replace && first) || more.hidden)) (first?.querySelector('a, button') ?? dismiss).focus();
  }

  function paint(task) {
    const top = head.getBoundingClientRect().bottom, bottom = overlay.getBoundingClientRect().bottom;
    const focused = doc.activeElement?.closest('.for-you-slot, article[data-message]');
    let anchor, before;
    if (overlay.scrollTop > 0 || pages > 1 || panel.contains(doc.activeElement)) {
      for (const entry of rows.values()) {
        const node = entry.slot;
        if (anchor && node !== focused && entry.node !== focused) continue;
        const rect = node.getBoundingClientRect();
        if (rect.bottom > top && rect.top < bottom) {
          anchor = node;
          before = rect.top;
          if (!focused || node === focused || entry.node === focused) break;
        }
      }
    }
    details.hold(task);
    if (anchor?.isConnected) overlay.scrollTop += anchor.getBoundingClientRect().top - before;
  }

  async function readNews(page, replace) {
    // Retry an older page from fresh cursors. A burst of new arrivals
    // may have displaced a displayed row past the previous boundary.
    const replay = replace || pageFailed;
    const pending = new Set(replay ? news.map(row => row.id) : []);
    const items = [];
    let next = replay ? null : cursor, accepted = 0, misses = 0, resume = next;
    if (replay) {
      for (let i = 0; i < pages || pending.size && misses < 3; i++) {
        const part = await page('deliveries', { limit: limits, ...(next != null && { cursor: next }) });
        const before = pending.size;
        for (const item of part.items) pending.delete(item.message?.id);
        items.push(...part.items);
        next = part.next_cursor ?? null;
        if (i < pages || pending.size < before) {
          accepted = items.length;
          resume = next;
          misses = 0;
        } else misses++;
        if (next == null) break;
      }
      items.length = accepted;
      next = resume;
    }
    const found = new Map(replay ? [] : news.map(row => [key(row), row]));
    const add = item => {
      const row = deliveryRow(item);
      if (row) found.set(key(row), row);
    };
    items.forEach(add);
    // An older page can contain only duplicates or withdrawn messages.
    // Bound the work for a press, and replay the same depth next time.
    let depth = 0;
    if (!replace) {
      const hidden = coveredMessages();
      while (next != null && depth < 3) {
        const part = await page('deliveries', { limit: limits, cursor: next });
        depth++;
        part.items.forEach(add);
        next = part.next_cursor ?? null;
        if ([...found].some(([id, row]) => !rows.has(id) && !hidden.has(row.id))) break;
      }
    }
    return { items: [...found.values()], next, depth };
  }

  async function load(replace, { quiet = false, supersede = false } = {}) {
    if (quiet && reading && !supersede) {
      refreshPending = true;
      return;
    }
    if (!replace && (more.hidden || more.hasAttribute('aria-disabled'))) return;
    more.setAttribute('aria-disabled', 'true');
    if (replace || pageFailed) details.pause();
    seenDuringRead.clear();
    refreshPending = false;
    reading?.controller.abort();
    const request = reading = { controller: new AbortController(), replace };
    const requestSignal = AbortSignal.any([signal, request.controller.signal]);
    const lane = quiet ? 'background' : 'foreground';
    const page = (name, args) => read(name, args, requestSignal, lane);
    panel.setAttribute('aria-busy', 'true');
    if (!replace) more.textContent = 'Loading…';
    else if (!quiet) notice.textContent = 'Loading…';
    if (replace && !quiet) retry.hidden = true;

    async function waits() {
      if (!replace) return;
      if (!loadedWaits && workspace) {
        // A failed local read must not hide the results of a successful global walk.
        const publishLocal = panelRead();
        const local = await waitPages(page, workspace).catch(() => null);
        requestSignal.throwIfAborted();
        if (local) {
          const complete = local.total === local.items.length;
          paint(() => paintWaits(local, !complete, lane, publishLocal));
          if (complete) return;
        }
      }
      const publishAll = panelRead();
      const full = await waitPages(page);
      requestSignal.throwIfAborted();
      paint(() => paintWaits(full, false, lane, publishAll));
    }

    try {
      const [waitingResult, deliveries, timers] = await Promise.allSettled([
        waits(), readNews(page, replace),
        replace ? page('coming_up', { scope: 'reader', limit: limits }) : null,
      ]);
      requestSignal.throwIfAborted();
      if (timers.value) schedule = timers.value.items.filter(item => item.topic_id && item.target).map(item => ({
        kind: 'upcoming', id: JSON.stringify(item.target), message: item.target.message_id ?? item.target.root_id,
        title: item.topic_title, topic: item.topic_id, words: item.what, when: item.next_ms,
      }));
      if (deliveries.value) {
        news = deliveries.value.items;
        cursor = deliveries.value.next;
        pages += deliveries.value.depth;
      }
      paint(() => paintBelow(lane, replace));
      if ([waitingResult, deliveries, timers].some(value => value.status === 'rejected'))
        throw Error('Incomplete For you read.');
      if (replace) {
        retry.hidden = true;
        notice.textContent = '';
      }
      if (!replace || more.hidden) pageFailed = false;
    } catch {
      if (!requestSignal.aborted) {
        if (replace || pageFailed) details.invalidate();
        if (replace) {
          notice.textContent = 'Couldn’t refresh For you.';
          retry.hidden = false;
        } else pageFailed = true;
      }
    } finally {
      if (reading === request) {
        const replay = refreshPending && !requestSignal.aborted;
        reading = null;
        request.controller.abort();
        more.textContent = pageFailed ? 'Couldn’t load older messages. Retry' : 'Show older messages';
        more.removeAttribute('aria-disabled');
        panel.removeAttribute('aria-busy');
        if (replay) void load(true, { quiet: true });
      }
    }
  }

  const outside = event => {
    if (event.target !== overlay) return false;
    const { left, right, top, bottom } = overlay.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  };
  // A refresh arriving between pointerdown and click must leave the
  // pressed control mounted through the browser's activation event.
  const lift = () => {
    const slot = pressedSlot;
    if (!slot) return;
    setTimeout(() => {
      if (slot === pressedSlot) pressedSlot = null;
      if (!pressedSlot && placeOnLift) {
        placeOnLift();
        placeOnLift = null;
      }
      if (!recheckOnLift || pressedSlot || signal.aborted || !overlay.open) return;
      recheckOnLift = false;
      void load(true, { quiet: true });
    }, 0);
  };
  doc.addEventListener('pointerup', lift, { signal });
  doc.addEventListener('pointercancel', lift, { signal });
  let pointerBeganOutside = false;
  overlay.addEventListener('pointerdown', event => {
    fallbackPending = false;
    pressedSlot = event.target.closest('.for-you-slot');
    pointerBeganOutside = outside(event);
  }, { signal });
  overlay.addEventListener('click', event => {
    if (pointerBeganOutside && outside(event)) void close();
    pointerBeganOutside = false;
  }, { signal });
  overlay.addEventListener('cancel', event => { event.preventDefault(); void close(); }, { signal });
  signal.addEventListener('abort', () => {
    reading?.controller.abort();
    overlay.remove();
    opener.setAttribute('aria-expanded', 'false');
  }, { once: true });
  opener.setAttribute('aria-expanded', 'true');
  overlay.showModal();
  title.focus({ preventScroll: true });
  updateGroups();
  void load(true);
  return {
    keep: () => !signal.aborted && reply ? reply.keep() : Promise.resolve(true),
    refresh: () => {
      if (!overlay.open || signal.aborted) return false;
      void load(true, { quiet: true });
      return true;
    },
    conceal: () => {
      if (!overlay.open || signal.aborted) return;
      concealedFocus = overlay.contains(doc.activeElement) ? doc.activeElement : dismiss;
      doc.querySelector('dialog.clew-ask-later[open]')?.close();
      details.invalidate();
      overlay.close();
      opener.setAttribute('aria-expanded', 'false');
      reading?.controller.abort();
    },
    reveal: () => {
      if (!concealedFocus || signal.aborted || !usable()) return;
      overlay.showModal();
      opener.setAttribute('aria-expanded', 'true');
      (overlay.contains(concealedFocus) ? concealedFocus : dismiss).focus({ preventScroll: true });
      concealedFocus = null;
      void load(true);
    },
  };
}
