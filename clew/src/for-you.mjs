import { visibleDetails } from './for-you-details.mjs';
import { passiveRead } from './passive-read.mjs';
import { askWords, laterMenu, mountAsk } from './ask.mjs';
import { inlineWords, listLineParts, quoteLinePrefix } from '../../web/message-format.mjs';

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { weekday: 'short' });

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

function time(parent, ms) {
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 8.64e15) return;
  const date = new Date(ms);
  const when = date.toDateString() === new Date().toDateString() ? '' : day.format(date) + ' ';
  const node = element(parent, 'time', '', when + clock.format(date));
  node.dateTime = date.toISOString();
}

export function waitRow(item) {
  const wait = item?.wait, id = wait?.message_id;
  if (!id || typeof item.topic_id !== 'string') return;
  const kind = wait.kind === 'preview' ? 'ready' : ['ask', 'go-ahead', 'message'].includes(wait.kind) ? 'ask' : null;
  if (!kind || kind === 'ask' && wait.kind !== 'message' && wait.ask_id !== id) return;
  const revision = wait.ask_id ? wait.revision ?? wait.ask_context?.revision : wait.message_revision;
  return { kind, id, revision, topic: item.topic_id, outcome: item.workspace_id, title: item.topic_title,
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

export async function openForYou({ requested, parent, opener, session, workspace, visit, navigate, replyTo, usable, panelRead, answered, loaded, snoozed }) {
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
  const filters = element(head, 'div', 'for-you-scope');
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', 'Scope');
  const all = action(filters, 'Everywhere', () => select(false));
  const here = action(filters, 'This outcome', () => select(true));
  here.hidden = !workspace;
  const dismiss = action(head, '×', () => void close(), 'for-you-close');
  dismiss.setAttribute('aria-label', 'Close For you');
  const panel = element(overlay, 'div', 'for-you-content');
  const asks = group(panel, 'Asks you');
  const ready = group(panel, 'Ready for you');
  const arrivals = group(panel, 'New for you');
  const upcoming = group(panel, 'Coming up');
  const more = action(panel, 'Show more', () => void load(false));
  const notice = element(panel, 'p', 'for-you-line');
  notice.setAttribute('role', 'status');
  const retry = action(panel, 'Retry', () => void load(true));
  retry.hidden = more.hidden = true;
  const groups = new Map([['ask', asks], ['ready', ready], ['new', arrivals], ['upcoming', upcoming]]);
  const details = visibleDetails({ overlay, signal, loaded, session, read, usable });
  const rows = new Map(), removed = new Map();
  let displayedScope = false, scope = false, reading, cursors, pages = 1, busy = 0, writing = false, closing = false;
  let reply, concealedFocus, refreshPending = false, pageFailed = false;
  // A panel already on its way when the row leaves can carry an older
  // version with a different title. Only a later request can restore it.
  const removedDuringRead = new Set();
  all.setAttribute('aria-pressed', 'true');
  here.setAttribute('aria-pressed', 'false');
  const key = row => row.kind + ':' + (row.delivery ?? row.id);
  const stamp = row => JSON.stringify(row);
  const working = entry => entry.pending || entry.check || entry.node.querySelector('[aria-busy=true], .clew-ask-pressed');
  const waitArgs = () => ({ window: true, ...(scope && { workspace_id: workspace }) });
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
    for (const { section, list } of groups.values()) {
      section.hidden = !list.childElementCount;
      section.inert = displayedScope !== scope;
    }
    markAll.hidden = arrivals.section.hidden;
    more.hidden = displayedScope !== scope || !cursors || cursors.wait == null && cursors.delivery == null;
    markAll.textContent = cursors?.delivery != null ? 'Mark shown seen' : 'Mark all seen';
  }

  function remove(row, entry) {
    const focused = entry.node.contains(doc.activeElement);
    const next = entry.node.nextElementSibling || entry.node.previousElementSibling;
    removed.set(key(row), stamp(row));
    if (reading) removedDuringRead.add(key(row));
    rows.delete(key(row));
    entry.life.abort();
    entry.node.remove();
    updateGroups();
    if (focused) (next?.querySelector('button, a') ?? dismiss).focus({ preventScroll: true });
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
    async function checkSource(timing, answered) {
      const item = await source(row, entry.signal, timing);
      const question = item.question;
      // Only this writer's confirmed answer allows a follow-up. Recheck
      // the same source and refuse a closed, edited or reopened question.
      const available = answered?.id === row.id
        ? ['answered', 'waiting'].includes(question?.state) && Array.isArray(question.waiting_on) &&
          !question.waiting_on.includes(bootstrap.actor)
        : question?.state === 'waiting' && question.waiting_on?.includes(bootstrap.actor) &&
          question.can_answer_by_reply === true;
      if (item.revision !== row.revision || row.wait.ask_id && !available) {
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
    const retire = () => {
      actions.inert = false;
      controller.abort();
      host.remove();
      if (reply?.retire === retire) reply = null;
    };
    try {
      const keep = await replyTo(host, item, writerSignal, result => {
        if (writerSignal.aborted) return;
        retire();
        done?.(result);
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
      if (entry.pending || entry.signal.aborted || displayedScope !== scope || entry.check && entry.check !== save) return;
      if (reply?.entry === entry) {
        if (!await reply.keep()) return;
        reply.retire();
      }
      entry.pending = true;
      busy++;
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
        remove(row, entry);
        if (request.kind === 'ask.snooze') snoozed();
      } catch (error) {
        if (!entry.signal.aborted) entry.status.textContent = error.message || 'Couldn’t save this update.';
      } finally {
        entry.pending = false;
        busy--;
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

  function mount(row, lane) {
    const list = groups.get(row.kind).list;
    const node = element(list, 'article', 'for-you-' + (row.kind === 'new' ? 'new-row' : row.kind));
    node.dataset.message = row.id;
    const controller = new AbortController();
    const entry = { node, stamp: stamp(row), life: controller, signal: AbortSignal.any([signal, controller.signal]) };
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
          remove(row, entry);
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
    rows.set(key(row), entry);
    details.observe(row, entry, lane);
    return entry;
  }

  const markAll = action(arrivals.heading, 'Mark all seen', async () => {
    markAll.disabled = true;
    try {
      for (const entry of [...rows.values()]) {
        if (entry.seen && !entry.signal.aborted) await entry.seen();
      }
    } finally { markAll.disabled = false; }
  });

  function reconcile(items, replace, lane) {
    let firstNew;
    const keep = new Set(), previous = new Map();
    for (const row of items) {
      const id = key(row);
      keep.add(id);
      if (removedDuringRead.has(id) || removed.get(id) === stamp(row)) continue;
      const entry = rows.get(id);
      if (entry && entry.stamp !== stamp(row)) entry.retireDetails?.();
      if (!entry) {
        const fresh = mount(row, lane);
        firstNew ??= fresh.node;
        if (replace) {
          // Insert arrivals in server order without moving a surviving
          // node. Moving a focused link or an open editor blurs it.
          const prior = previous.get(row.kind);
          if (prior) prior.after(fresh.node);
          else groups.get(row.kind).list.prepend(fresh.node);
        }
      } else if (entry.stamp === stamp(row)) {
        if (replace || !entry.retireDetails) details.observe(row, entry, lane);
      } else if (reply?.entry === entry) {
        entry.status.textContent = 'This message changed. Your draft is kept.';
      } else if (!working(entry)) {
        const fresh = mount(row, lane);
        const controls = [...entry.node.querySelectorAll('a, button:not([hidden])')];
        const focus = controls.indexOf(doc.activeElement);
        entry.node.before(fresh.node);
        entry.life.abort();
        entry.node.remove();
        if (focus >= 0) (fresh.node.querySelectorAll('a, button:not([hidden])')[focus] ?? dismiss)
          .focus({ preventScroll: true });
      }
      if (replace) previous.set(row.kind, rows.get(id).node);
    }
    if (replace) {
      for (const [id, entry] of rows) {
        if (keep.has(id)) continue;
        entry.retireDetails?.();
        if (working(entry) || reply?.entry === entry) continue;
        if (entry.node.contains(doc.activeElement)) dismiss.focus({ preventScroll: true });
        entry.life.abort();
        entry.node.remove();
        rows.delete(id);
      }
      for (const id of removed.keys()) if (!keep.has(id)) removed.delete(id);
    }
    const paging = doc.activeElement === more;
    updateGroups();
    if (paging && (!replace && firstNew || more.hidden)) {
      (firstNew?.querySelector('a[href], button:not([hidden], :disabled)') ?? dismiss).focus();
    }
  }

  let displayedWaitCount;

  // A refresh replays the raw pages already fetched, including any that
  // disappeared after filtering. A null cursor on either stream means done.
  async function batch(page, start, depth) {
    async function walk(name, args, cursor) {
      const items = [];
      let count;
      if (start && cursor == null) return { items, next_cursor: null };
      // A burst of arrivals can push the page just opened past its old
      // boundary. Follow only this stream until the displayed rows have
      // been rechecked. Never splice saved content into a fresh result.
      const pending = new Set();
      if (!start && scope === displayedScope) {
        const sections = name === 'for_you' ? [asks, ready] : [arrivals];
        for (const { list } of sections) {
          for (const node of list.children) pending.add(node.dataset.message);
        }
      }
      // Allow for known growth ahead of us, then stop after three
      // unmatched extra pages. A withdrawn row may never recur. Don't
      // commit a speculative page unless it reaches a previously seen row.
      let accepted = 0, next = null, misses = 0, growth = 0;
      for (let index = 0; index < depth || (pending.size && misses < 3); index++) {
        const part = await page(name, { ...args, ...(cursor != null && { cursor }) });
        const before = pending.size;
        for (const item of part.items) pending.delete(item.wait?.message_id ?? item.message?.id);
        items.push(...part.items);
        count = part.count;
        if (index === 0 && name === 'for_you' && count > displayedWaitCount) {
          growth = count - displayedWaitCount;
        }
        cursor = part.next_cursor ?? null;
        if (index < depth || pending.size < before) {
          accepted = items.length;
          next = cursor;
          misses = 0;
        } else if (!part.items.length || items.length > growth) misses++;
        if (cursor == null) break;
      }
      items.length = accepted;
      return { items, next_cursor: next, count };
    }
    const [waiting, news, schedule] = await Promise.all([
      walk('for_you', waitArgs(), start?.wait),
      walk('deliveries', { limit: limits }, start?.delivery),
      !start ? page('coming_up', { scope: scope ? { kind: 'workspace', id: workspace } : 'reader', limit: limits }) : null,
    ]);
    const immediate = waiting.items.map(waitRow).filter(Boolean);
    const pending = news.items.map(deliveryRow).filter(Boolean);
    const timerIds = new Set((schedule?.items ?? []).map(item => item.target?.message_id));
    const waits = new Set([...immediate.map(row => row.id), ...timerIds,
      ...[...rows.values()].filter(entry => entry.node.matches('.for-you-ask,.for-you-ready')).map(entry => entry.node.dataset.message)]);
    let fresh = pending.filter(row => !waits.has(row.id)).sort((a, b) => b.seq - a.seq);
    if (scope) {
      const local = new Set();
      for (const id of new Set(fresh.map(row => row.topic))) {
        try {
          const { topic } = await page('topic', { topic_id: id });
          if (topic?.id !== id || typeof topic.workspace_id !== 'string') throw Error('Couldn’t confirm this topic.');
          if (topic.workspace_id === workspace) local.add(id);
        } catch (error) {
          if (error.details?.error?.code !== 'FORBIDDEN') throw error;
        }
      }
      fresh = fresh.filter(row => local.has(row.topic));
    }
    const later = (schedule?.items ?? []).filter(item => item.topic_id && item.target).map(item => ({
      kind: 'upcoming', id: JSON.stringify(item.target), message: item.target.message_id ?? item.target.root_id,
      title: item.topic_title, topic: item.topic_id, words: item.what, when: item.next_ms,
    }));
    return { items: [...immediate, ...fresh, ...later], count: waiting.count,
      next: { wait: waiting.next_cursor, delivery: news.next_cursor } };
  }

  // Don't advance either cursor until every read for this press succeeds.
  // Count empty raw pages too, so a live replay covers the same window.
  async function readWindow(page, start, depth) {
    const result = await batch(page, start, depth);
    while (depth < 3 &&
        (result.next.wait != null || result.next.delivery != null) &&
        !result.items.some(row => (!start || !rows.has(key(row))) && removed.get(key(row)) !== stamp(row))) {
      const next = await batch(page, result.next, 1);
      result.items.push(...next.items);
      result.next = next.next;
      depth++;
    }
    return { ...result, depth };
  }

  function paint(items, replace, lane) {
    // Keep the visible focused row still, even if an earlier group
    // didn't move. Fall back to the first visible row that survives.
    let anchor, before;
    if (replace && (overlay.scrollTop > 0 || pages > 1 || panel.contains(doc.activeElement))) {
      const top = head.getBoundingClientRect().bottom, bottom = overlay.getBoundingClientRect().bottom;
      const focused = doc.activeElement?.closest('article[data-message]');
      for (const row of items) {
        const node = rows.get(key(row))?.node;
        if (!node || (anchor && node !== focused)) continue;
        const rect = node.getBoundingClientRect();
        if (rect.bottom > top && rect.top < bottom) {
          anchor = key(row);
          before = rect.top;
          if (!focused || node === focused) break;
        }
      }
    }
    details.hold(() => reconcile(items, replace, lane));
    const after = anchor && rows.get(anchor);
    if (after) overlay.scrollTop += after.node.getBoundingClientRect().top - before;
    notice.textContent = rows.size || !more.hidden ? '' : 'You’re caught up.';
  }

  async function load(replace, quiet = false) {
    if (quiet && reading) {
      refreshPending = true;
      return;
    }
    // A second press must not cancel paging or interrupt a permission check.
    if (!replace && (more.hidden || more.hasAttribute('aria-disabled'))) return;
    more.setAttribute('aria-disabled', 'true');
    let rechecking = replace || pageFailed;
    if (rechecking) details.pause();
    refreshPending = false;
    removedDuringRead.clear();
    const updateWaitCount = panelRead();
    reading?.abort();
    const request = reading = new AbortController();
    const requestSignal = AbortSignal.any([signal, request.signal]);
    const lane = quiet ? 'background' : 'foreground';
    const page = (name, args) => read(name, args, requestSignal, lane);
    panel.setAttribute('aria-busy', 'true');
    if (!replace) more.textContent = 'Loading…';
    else if (!quiet) notice.textContent = 'Loading…';
    if (!quiet) retry.hidden = true;
    try {
      // Retry from fresh cursors. A stale page may have lost permission
      // to display one of the existing rows while the request was out.
      if (rechecking) {
        const result = await readWindow(page, null, pages);
        requestSignal.throwIfAborted();
        displayedWaitCount = result.count;
        if (!scope) updateWaitCount(result.count);
        cursors = result.next;
        pages = result.depth;
        displayedScope = scope;
        all.setAttribute('aria-pressed', String(!scope));
        here.setAttribute('aria-pressed', String(scope));
        retry.hidden = true;
        paint(result.items, true, lane);
        rechecking = false;
      }
      if (!replace && !more.hidden) {
        const result = await readWindow(page, cursors, 1);
        requestSignal.throwIfAborted();
        cursors = result.next;
        pages += result.depth;
        paint(result.items, false, lane);
      }
      if (!replace || more.hidden) pageFailed = false;
    } catch {
      if (!requestSignal.aborted) {
        if (rechecking) details.invalidate();
        if (!replace) pageFailed = true;
        else if (!quiet) {
          notice.textContent = 'Couldn’t refresh For you.';
          retry.hidden = false;
        }
      }
    } finally {
      if (reading === request) {
        const replay = refreshPending && !requestSignal.aborted;
        reading = null;
        // A failed page can leave its siblings in busy backoff.
        request.abort();
        more.textContent = pageFailed ? 'Couldn’t load more. Try again' : 'Show more';
        more.removeAttribute('aria-disabled');
        panel.removeAttribute('aria-busy');
        if (replay) void load(true, true);
      }
    }
  }

  async function select(local) {
    if (scope === local || busy || writing || closing || [...rows.values()].some(working)) return;
    if (reply) {
      if (!await reply.keep()) return;
      reply.retire();
    }
    scope = local;
    pageFailed = false;
    cursors = null;
    pages = 1;
    updateGroups();
    overlay.scrollTop = 0;
    await load(true);
  }

  const outside = event => {
    if (event.target !== overlay) return false;
    const { left, right, top, bottom } = overlay.getBoundingClientRect();
    return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
  };
  let pointerBeganOutside = false;
  overlay.addEventListener('pointerdown', event => { pointerBeganOutside = outside(event); }, { signal });
  overlay.addEventListener('click', event => {
    if (pointerBeganOutside && outside(event)) void close();
    pointerBeganOutside = false;
  }, { signal });
  overlay.addEventListener('cancel', event => { event.preventDefault(); void close(); }, { signal });
  signal.addEventListener('abort', () => {
    reading?.abort();
    overlay.remove();
    opener.setAttribute('aria-expanded', 'false');
  }, { once: true });
  opener.setAttribute('aria-expanded', 'true');
  overlay.showModal();
  title.focus({ preventScroll: true });
  updateGroups();
  if (workspace) void read('workspace', { workspace_id: workspace }).then(({ workspace: value }) => {
    if (value?.id === workspace && value.title) here.textContent = value.title;
  }).catch(() => {});
  void load(true);
  return {
    keep: () => !signal.aborted && reply ? reply.keep() : Promise.resolve(true),
    refresh: () => {
      if (!overlay.open || signal.aborted) return false;
      void load(true, true);
      return !scope;
    },
    conceal: () => {
      if (!overlay.open || signal.aborted) return;
      concealedFocus = overlay.contains(doc.activeElement) ? doc.activeElement : dismiss;
      doc.querySelector('dialog.clew-ask-later[open]')?.close();
      details.invalidate();
      overlay.close();
      opener.setAttribute('aria-expanded', 'false');
      reading?.abort();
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
