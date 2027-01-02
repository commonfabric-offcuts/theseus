import { afterPaint } from '../../web/after-paint.mjs';
import { restoreByline } from './cards.mjs';
import { readMessageWords } from './words.mjs';
import { dividerCount, historyGaps, unreadBreaks } from './history-gaps.mjs';
import { checkedView, readFailure } from '../../web/freshness.mjs';
import { TOPIC_RECORD_BUDGET } from '../../web/topic-working-set.mjs';
import { refreshQueue } from './refresh.mjs';
import { refusedHint } from './opening-retry.mjs';

// Each dossier page is sparse in topic order. Never advance the topic's
// own cursor, or classify omitted records as seen.
export function admitHistory(views, page, root, cursor) {
  if (page.items.some(item => item.stack_position?.root_id !== root || item.id === root || item.seq >= cursor) ||
      page.next_cursor != null && (!Number.isSafeInteger(page.next_cursor) ||
        page.next_cursor < 1 || page.next_cursor >= cursor || page.next_cursor !== page.items[0]?.seq)) {
    throw Error('Unexpected thread history.');
  }
  // An attention preview and the ordinary page can overlap. Do not
  // replace a short opening preview with different text at that revision.
  const items = page.items.filter(item => !views.messages.has(item.id));
  if (!views.messagesPage({ ...page, items }, { sparse: true, anchored: true, cursor, draw: false })) {
    throw Error('This history is out of date.');
  }
  return page.next_cursor;
}

// The ordinary preview (unlike the attention cards) is contiguous
// from message_cursor onward. Require its overlap with the held tail.
// Sequence numbers alone cannot establish adjacency within a thread.
export function directArrival(current, views, root, through, row) {
  if (!row || !root || row.root_id !== root || current.instanceId !== views.instanceId ||
      current.reader !== views.reader || current.topicId !== views.topicId ||
      current.membershipRevision !== views.membershipRevision || views.newest <= current.newest ||
      current.messages.size >= TOPIC_RECORD_BUDGET || !Number.isSafeInteger(through) ||
      row.message_cursor !== null && (!Number.isSafeInteger(row.message_cursor) || row.message_cursor > through)) return;
  const here = item => item.stack_position?.root_id === root;
  const previous = [...views.messages.values()].find(item => here(item) && item.seq === through);
  if (!previous || current.messages.get(previous.id)?.seq !== through) return;
  const tail = [...views.messages.values()].filter(item => item.seq > through && here(item));
  if (tail.length !== 1 || tail[0].seq !== views.newest || current.messages.has(tail[0].id) ||
      tail[0].removal || tail[0].withheld || tail[0].author_id === views.reader) return;
  // Without a held card to confirm, the regular paint is already imminent.
  if ([...current.messages.values()].some(item => here(item) && !views.messages.has(item.id))) return tail[0];
}

// The history count can include own and retracted replies. It is never
// the count of new messages. Give the entire failure row one touch target.
function showArrival(button, retry) {
  if (button.textContent === (retry ? 'Messages didn’t load Retry' : 'Loading messages')) return;
  button.textContent = retry ? 'Messages didn’t load ' : 'Loading messages';
  if (retry) {
    const action = button.ownerDocument.createElement('strong');
    action.textContent = 'Retry';
    button.append(action);
  }
}

export function threadHistory({ fold, api, bootstrap, signal, topicId, messageId, topicOnly, place, host, paint, failed,
  refreshes = refreshQueue(api) }) {
  const doc = host.ownerDocument, gaps = historyGaps();
  const reply = doc.getElementById('reply');
  const buttons = new Map(), copiedThrough = new WeakMap();
  let current, source, root, loading, holes = [], epoch = 0, fill;
  let arrival, retry = false, delayed = false, lastCursor, membership, editDivider, checkingEdits;
  // A burst can leave a hole after the topic itself has refreshed. Keep
  // one deadline through all its pages and wake only that hole on Retry.
  const arrivalSignal = AbortSignal.any([signal]);
  const arrivals = refreshes.owner(arrivalSignal, () => {
    delayed = true;
    place.paint(() => layout(paint(current)));
  });
  const win = doc.defaultView;
  const read = async (args, options) => {
    options.signal.throwIfAborted();
    const page = checkedView(await api.view('topic_messages', { topic_id: topicId, ...args },
      options), bootstrap.instance_id);
    options.signal.throwIfAborted();
    return page;
  };
  const pins = () => {
    const focused = doc.activeElement?.closest('.message-card')?.dataset.id;
    const selected = doc.getSelection()?.anchorNode?.parentElement?.closest('.message-card')?.dataset.id;
    const anchor = place.visible()?.id;
    return { maxRuns: TOPIC_RECORD_BUDGET, anchor, pins: [anchor, selected, focused,
      reply.dataset.replyTarget, root, messageId, loading?.left, loading?.right].filter(Boolean) };
  };
  async function addNamed(views, ids, options) {
    const missing = [...new Set(ids.filter(id => id && !views.messages.has(id)))];
    let limit = 50;
    while (missing.length) {
      const batch = missing.splice(0, limit);
      let page;
      try {
        page = await read({ message_ids: batch }, options);
      } catch (error) {
        // Named reads can refuse a byte-heavy batch as a whole.
        if (batch.length < 2 || readFailure(error).code !== 'VIEW_TOO_LARGE') throw error;
        limit = Math.floor(batch.length / 2);
        missing.unshift(...batch);
        continue;
      }
      if (!page.items.length || new Set(page.items.map(item => item.id)).size !== page.items.length ||
          page.items.some(item => !batch.includes(item.id)) ||
          !views.messagesPage(page, { anchored: true, sparse: true, cursor: Number.MAX_SAFE_INTEGER, draw: false })) {
        throw Error('This message is unavailable.');
      }
      // Bound a byte-limited reply without reissuing the whole batch.
      if (page.items.length < batch.length) missing.unshift(...batch.filter(id => !page.items.some(item => item.id === id)));
    }
  }
  async function prepare(views, initial, options = { signal, readClass: initial ? 'foreground' : 'background' }) {
    views.windowOptions = pins;
    // No thread is being read. Don't fetch the archived tail or carry a
    // prior reply back into the sparse set on this or a later refresh.
    if (topicOnly || !initial && !root || initial && !messageId && views.threadCounts?.open === 0) return;
    if (initial && !messageId && !place.resume && views.newest &&
        ![...views.messages.values()].some(item => item.seq === views.newest)) {
      const page = await read({ direction: 'before', limit: 1 }, options);
      if (page.items.length !== 1 || page.items[0].seq !== views.newest ||
          !views.messagesPage(page, { anchored: true, sparse: true, cursor: Number.MAX_SAFE_INTEGER, draw: false })) {
        throw Error('The newest message changed.');
      }
    }
    const target = initial ? place.resume?.id : place.visible()?.id;
    const ids = [target, root, reply.dataset.replyTarget, initial && !messageId && place.replyId];
    // Confirm the held window against the new reader snapshot before
    // painting. Never transplant old text or private fields into it.
    const prior = current;
    // A live page can finish while these named reads are pending. Only
    // the IDs copied at this point can carry its proof to the new view.
    if (prior) copiedThrough.set(views, gaps.through);
    if (prior) for (const item of prior.messages.values()) {
      if (item.stack_position?.root_id === root) ids.push(item.id);
    }
    try {
      await addNamed(views, ids, options);
      const opener = views.messages.get(target || messageId)?.stack_position?.root_id;
      if (opener && !views.messages.has(opener)) await addNamed(views, [opener], options);
    } catch (error) {
      // Only the first named restoration can be stale. Keep the normal
      // refusal for a link, the newest page and every subsequent refresh.
      if (!target || !refusedHint(error, initial, messageId)) throw error;
      return { refusedPlace: true };
    }
  }
  function touchesNew({ left, right }) {
    return [left, right].some(id => {
      const item = current.messages.get(id);
      return item?.unread && !item.removal && item.author_id !== current.reader;
    });
  }
  function unresolvedEdits() {
    const { thread, count } = editDivider ?? {};
    const boundary = thread?.boundary;
    if (boundary?.editPreviews?.size && thread.count === count &&
        boundary.edited.size + boundary.editPreviews.size === count) return boundary;
  }

  function confirmEdit(source) {
    if (signal.aborted || !editDivider) return;
    const { thread, count } = editDivider, { boundary } = thread;
    const { revision, source_ref: { id } } = source;
    const item = current.messages.get(id);
    if (boundary.editPreviews.get(id) !== revision || item?.revision !== revision ||
        item.removal || item.withheld) return;
    boundary.editPreviews.delete(id);
    if (source.struck) boundary.edited.add(id);
    thread.editProofPending = Boolean(unresolvedEdits());
    thread.editedOnly = boundary.edited.size === thread.count;
    if (!thread.editProofPending) thread.drawNew?.(count);
  }

  // Wait until after the first cards paint. The full read can distinguish
  // a clipped change from a message whose first revision was never seen.
  async function checkEditPreviews() {
    try {
      let boundary;
      while (!signal.aborted && (boundary = unresolvedEdits())) {
        const next = [...boundary.editPreviews].find(([id]) => !boundary.checkedEdits?.has(id));
        if (!next) break;
        const [id, revision] = next;
        (boundary.checkedEdits ??= new Set()).add(id);
        const item = current.messages.get(id);
        if (item?.revision !== revision || item.removal || item.withheld) continue;
        try {
          const source = await readMessageWords(item, { api, bootstrap }, signal, 'background');
          if (boundary === editDivider?.thread.boundary) confirmEdit(source);
        } catch (error) {
          if (!signal.aborted) failed(error);
        }
      }
    } finally {
      checkingEdits = false;
    }
  }

  function layout(thread, target, restart = false) {
    const breaks = thread ? gaps.breaks(thread.messages) : [];
    const preview = source.rows.get(root);
    const gapAfter = new Set(breaks.map(row => row.left));
    // A live opening can jump over several pages. Walk backwards from
    // the last break until it overlaps the thread we had already read.
    const fresh = thread ? gaps.arrivals(thread, breaks) : [];
    const arriving = new Set(fresh.map(row => row.left));
    const latest = fresh.at(-1);
    const count = thread ? dividerCount(thread, preview, gapAfter, !!latest) : 0;
    editDivider = thread?.boundary.editPreviews?.size ? { thread, count } : null;
    const pendingEdit = unresolvedEdits();
    if (pendingEdit) thread.editProofPending = true;
    thread?.drawNew?.(count);
    if (!checkingEdits && pendingEdit && [...pendingEdit.editPreviews.keys()].some(id => !pendingEdit.checkedEdits?.has(id))) {
      checkingEdits = true;
      afterPaint(win, () => { void checkEditPreviews(); });
    }
    if (!latest) retry = false;
    if (latest && !arrival && !retry) {
      if (lastCursor != null && latest.cursor >= lastCursor) retry = true;
      else void catchUp(latest);
    }
    if (!latest || retry) {
      arrivals.finish();
      delayed = false;
    }
    if (!latest && !fill && breaks.length && preview?.message_cursor && preview.reply_total !== thread.messages.length - 1 &&
        (restart || breaks.some(touchesNew))) {
      fill = 'pending';
      const before = epoch;
      // Let both frames of the first-card measurement finish. This
      // optional read never gates the writer or an explicit page request.
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
        win.setTimeout(() => fillUnread(before, preview.message_cursor), 0);
      }));
    }
    const cards = new Map([...host.querySelectorAll('.message-card')].map(card => [card.dataset.id, card]));
    const rows = unreadBreaks(breaks.filter(gap => !arriving.has(gap.left)), current.messages, current.reader, fill,
      id => cards.get(id)?.classList.contains('unread'));
    if (latest) rows.push(latest);
    holes = rows;
    const keep = new Set();
    for (const [index, gap] of rows.entries()) {
      let button = buttons.get(gap.left);
      if (!button) {
        button = doc.createElement('button');
        button.type = 'button';
        button.className = 'history-gap';
        buttons.set(gap.left, button);
      }
      button.id = index ? '' : 'earlier';
      button.dataset.after = gap.left;
      button.disabled = !!loading || gap === latest && !retry && !delayed;
      if (gap === latest) {
        button.setAttribute('aria-live', 'polite');
        showArrival(button, retry || delayed);
      } else {
        button.removeAttribute('aria-live');
        button.textContent = 'Load more messages';
      }
      button.onclick = () => earlier(gap);
      const left = cards.get(gap.left);
      if (left.nextElementSibling !== button) left.after(button);
      if (gap.right) restoreByline(cards.get(gap.right), true, current.messages.get(gap.left));
      keep.add(gap.left);
    }
    for (const [id, button] of buttons) if (!keep.has(id)) {
      button.remove();
      buttons.delete(id);
    }
    fold(current, source, target, { buttons, gaps: gapAfter, breaks, arriving,
      newAt: thread?.newAt, hasArrivals: !!thread?.boundary.later.size,
      open: () => rows.length && earlier(rows[0], true) });
  }
  function preview(views, opening) {
    if (!current || signal.aborted || doc.hidden || host.dataset.threadId !== root ||
        arrival || loading || retry || fill === 'pending') return;
    const row = opening.feed.dossiers.find(item => item.root_id === root);
    const item = directArrival(current, views, root, gaps.through, row);
    if (!item) return;
    // Only extend the old view. The incoming view still has to re-read
    // every missing card, even when the new reply is already on screen.
    if (!current.messagesPage({ ...opening.feed, items: [structuredClone(item)], next_cursor: null },
      { anchored: true, sparse: true, cursor: Number.MAX_SAFE_INTEGER, draw: false })) return;
    current.newest = item.seq;
    place.paint(() => {
      const thread = paint(current);
      gaps.opening(thread, row, current.membershipRevision);
      layout(thread);
    });
  }
  function update(views, opening, initial) {
    const target = initial && !topicOnly && (messageId || views.threadCounts?.open !== 0)
      ? place.resume?.id || messageId || place.replyId : null;
    return place.paint(() => {
      const thread = paint(views, target);
      const row = opening.feed.dossiers.find(d => d.root_id === thread?.id);
      current = views;
      // The opening can also contain a draft and full messages. Keep only
      // the count evidence when paging has evicted those records.
      source = { commit: opening.commit, rows: new Map(opening.feed.dossiers.map(
        ({ root_id, message_cursor, reply_total, unread }) => [root_id, { message_cursor, reply_total, unread }])) };
      // A receipt can clear the preview flags while the omitted replies
      // are still missing. Retire the old request, then use the new cursor.
      const restart = fill === 'pending' && root === thread?.id;
      if (fill === 'pending') fill = undefined;
      if (root !== thread?.id || membership !== views.membershipRevision) retry = false;
      membership = views.membershipRevision;
      lastCursor = undefined;
      root = thread?.id;
      ++epoch;
      if (thread) gaps.opening(thread, row, membership, copiedThrough.get(views), views.newest);
      layout(thread, target, restart);
      return thread;
    }, initial, target);
  }
  const pageAt = (cursor, options) => read({ dossier_id: root, cursor,
    limit: Math.min(40, bootstrap.limits.page_max) }, options);
  function admit(page, cursor) {
    const next = admitHistory(current, page, root, cursor);
    gaps.loaded(cursor, page.items, next != null);
  }
  async function catchUp(gap) {
    const before = epoch;
    arrival = gap;
    try {
      const page = await pageAt(gap.cursor, { ...arrivals.options, whileBusy: () => before === epoch && !signal.aborted });
      if (before !== epoch || signal.aborted) return;
      admit(page, gap.cursor);
      lastCursor = gap.cursor;
      fill = 'loaded';
    } catch (error) {
      if (before !== epoch || signal.aborted) return;
      retry = true;
      failed(error);
    } finally {
      // Keep one page read in flight, even as several openings replace
      // each other. Drop stale bytes and resume from the current break.
      arrival = undefined;
      if (!signal.aborted) place.paint(() => layout(paint(current)));
    }
  }
  async function fillUnread(before, cursor) {
    const active = () => !signal.aborted && before === epoch && fill === 'pending';
    if (!active()) return;
    // This optional preview uses the same backoff. At the deadline give
    // control back to the ordinary Load more button, as on other failures.
    const fillRequest = new AbortController();
    const owner = refreshes.owner(AbortSignal.any([signal, fillRequest.signal]), () => fillRequest.abort());
    try {
      const page = await pageAt(cursor, { ...owner.options, whileBusy: active });
      if (!active()) return;
      admit(page, cursor);
      fill = 'loaded';
    } catch (error) {
      if (!active()) return;
      fill = 'failed';
      failed(error);
    } finally { fillRequest.abort(); }
    if (!signal.aborted) place.paint(() => layout(paint(current)));
  }
  async function earlier(gap, fromFold = false) {
    if (loading || signal.aborted) return;
    if (arrival && gap === holes.at(-1)) {
      if (delayed) refreshes.retry(arrivalSignal);
      return;
    }
    if (retry && gap === holes.at(-1)) {
      retry = false;
      lastCursor = undefined;
      place.paint(() => layout(paint(current)));
      return;
    }
    const before = epoch, button = buttons.get(gap.left);
    if (fill === 'pending') {
      fill = 'superseded';
      place.paint(() => layout(paint(current)));
    }
    loading = gap;
    for (const node of buttons.values()) node.disabled = true;
    button.textContent = 'Loading messages…';
    try {
      const page = await pageAt(gap.cursor, { signal, readClass: 'foreground' });
      // A new opening supplies fresh gap locations and its own controls.
      if (before !== epoch) return;
      admit(page, gap.cursor);
      place.paint(() => layout(paint(current)), false, null, fromFold ? null : undefined);
    } catch (error) {
      if (!signal.aborted && before === epoch) {
        button.textContent = 'Retry loading messages';
        failed(error);
      }
    } finally {
      loading = null;
      if (!signal.aborted) for (const node of buttons.values()) {
        node.disabled = !retry && !delayed && node.hasAttribute('aria-live');
      }
    }
  }
  return {
    prepare, preview, update, confirmEdit,
    gap: (id, direction) => holes.find(row => (direction < 0 ? row.right : row.left) === id),
    load: gap => earlier(gap, true),
    get sparse() { return holes.length !== 0; },
  };
}
