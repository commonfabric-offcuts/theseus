import { checkedView, readFailure } from '../../web/freshness.mjs';
import { TOPIC_RECORD_BUDGET } from '../../web/topic-working-set.mjs';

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

export function threadHistory({ api, bootstrap, signal, topicId, messageId, place, host, paint, failed }) {
  const doc = host.ownerDocument, button = doc.getElementById('earlier');
  const reply = doc.getElementById('reply');
  let current, root, cursor, expanded = false, loading = false, epoch = 0;
  const read = async (args, readClass = 'foreground') => {
    const page = checkedView(await api.view('topic_messages', { topic_id: topicId, ...args },
      { signal, readClass }), bootstrap.instance_id);
    signal.throwIfAborted();
    return page;
  };
  const pins = () => {
    const focused = doc.activeElement?.closest('.message-card')?.dataset.id;
    const selected = doc.getSelection()?.anchorNode?.parentElement?.closest('.message-card')?.dataset.id;
    const anchor = place.visible()?.id;
    return { maxRuns: TOPIC_RECORD_BUDGET, anchor, pins: [anchor, selected, focused,
      reply.dataset.replyTarget, root, messageId].filter(Boolean) };
  };
  async function addNamed(views, ids, readClass) {
    const missing = [...new Set(ids.filter(id => id && !views.messages.has(id)))];
    let limit = 50;
    while (missing.length) {
      const batch = missing.splice(0, limit);
      let page;
      try {
        page = await read({ message_ids: batch }, readClass);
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
  async function prepare(views, initial) {
    views.windowOptions = pins;
    if (initial && !messageId && !place.resume && views.newest &&
        ![...views.messages.values()].some(item => item.seq === views.newest)) {
      const page = await read({ direction: 'before', limit: 1 });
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
    if (prior) for (const item of prior.messages.values()) {
      if (item.stack_position?.root_id === root) ids.push(item.id);
    }
    await addNamed(views, ids, initial ? 'foreground' : 'background');
    const requested = views.messages.get(target || messageId);
    const opener = requested?.stack_position?.root_id;
    if (opener && !views.messages.has(opener)) await addNamed(views, [opener], 'foreground');
  }
  function update(views, opening, initial) {
    const target = initial ? place.resume?.id || messageId || place.replyId : null;
    return place.paint(() => {
      const thread = paint(views, target);
      const row = opening.feed.dossiers.find(d => d.root_id === thread?.id);
      if (initial || root !== thread?.id || !expanded) {
        expanded = false;
        cursor = row ? row.message_cursor : thread ? thread.newest + 1 : null;
      }
      current = views;
      root = thread?.id;
      ++epoch;
      button.hidden = !cursor && !expanded;
      button.disabled = !cursor || loading;
      button.textContent = !cursor ? 'Start of thread' : 'Load earlier messages';
      return thread;
    }, initial, target);
  }
  async function earlier() {
    if (loading || !cursor || signal.aborted) return;
    loading = button.disabled = true;
    button.textContent = 'Loading earlier messages…';
    try {
      for (;;) {
        const before = epoch;
        if (!cursor) return;
        const page = await read({ dossier_id: root, cursor,
          limit: Math.min(40, bootstrap.limits.page_max) });
        // The opening won this race. Continue only from its current frontier.
        if (before !== epoch) continue;
        const next = admitHistory(current, page, root, cursor);
        expanded = true;
        cursor = next;
        place.paint(() => {
          button.textContent = cursor ? 'Load earlier messages' : 'Start of thread';
          paint(current);
        });
        return;
      }
    } catch (error) {
      if (!signal.aborted) {
        button.textContent = 'Retry earlier messages';
        failed(error);
      }
    } finally {
      loading = false;
      if (!signal.aborted) button.disabled = !cursor;
    }
  }
  button.addEventListener('click', earlier, { signal });
  signal.addEventListener('abort', () => { button.hidden = true; }, { once: true });
  return { prepare, update, earlier };
}
