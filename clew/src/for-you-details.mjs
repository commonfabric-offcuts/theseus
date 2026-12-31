import { formatWords } from '../../web/message-format.mjs';
import { editMark, messageDetails } from './message-details.mjs';

// For you returns short text, and a delivery can describe an older edit.
// Never join the details of a different revision onto its question.
export function joinDetails(row, item) {
  return item?.id === row.id && item.topic_id === row.topic && item.revision === row.revision &&
    !item.removal && !item.withheld && !item.withdrawal && !item.whisper && !item.acts?.trashed;
}

function show(entry, item, session) {
  const { node } = entry;
  const doc = node.ownerDocument;
  const where = node.querySelector('.for-you-actions, .for-you-feedback');
  const details = doc.createElement('div');
  details.className = 'for-you-details';
  messageDetails(details, item, session);
  if (details.childElementCount) where.before(details);
  const stamp = node.querySelector('.for-you-meta time');
  const changes = doc.createElement('div');
  changes.className = 'for-you-changes';
  const excerpt = node.querySelector('.for-you-snippet');
  const edited = editMark(stamp, item, shown => {
    if (excerpt) excerpt.hidden = shown;
    if (shown) {
      formatWords(changes, item.body, { struck: item.struck, partial: item.preview });
      (details.isConnected ? details : where).before(changes);
    } else changes.remove();
  });
  return () => {
    if (excerpt) excerpt.hidden = false;
    changes.remove();
    edited?.remove();
    details.remove();
  };
}

// Only the open panel can schedule these reads. Limit work across scrolling,
// live refreshes and scope changes. Every row already links to the message.
export function visibleDetails({ overlay, signal, loaded, session, read, usable }) {
  const entries = new Map(), waiting = new Set();
  let batchLife = new AbortController();
  let active = 0, reads = 0, remaining = 32;
  const live = task => !signal.aborted && !task.entry.signal.aborted && entries.get(task.entry.node) === task &&
    overlay.open && usable() && !task.entry.node.closest('[inert]');
  const observer = new IntersectionObserver(changes => {
    for (const { target, isIntersecting } of changes) {
      const task = entries.get(target);
      if (!task || task.started) continue;
      if (isIntersecting && live(task)) waiting.add(task);
      else waiting.delete(task);
    }
    drain();
  });
  signal.addEventListener('abort', () => { observer.disconnect(); waiting.clear(); }, { once: true });

  function drain() {
    const groups = new Map();
    for (const task of waiting) {
      const { entry, row } = task;
      if (!live(task)) { waiting.delete(task); continue; }
      const item = loaded?.(row.id);
      if (item && item.topic_id === row.topic && item.revision >= row.revision) {
        finish(task, item);
        continue;
      }
      if (!groups.has(row.topic)) groups.set(row.topic, []);
      groups.get(row.topic).push(task);
    }
    for (const [topic, tasks] of groups) {
      if (active >= 2 || reads >= 12 || !remaining) return;
      const batch = tasks.slice(0, remaining);
      remaining -= batch.length;
      for (const task of batch) {
        task.started = true;
        waiting.delete(task);
        observer.unobserve(task.entry.node);
      }
      reads++;
      active++;
      void fetchGroup(topic, batch).finally(() => { active--; drain(); });
    }
  }

  function finish(task, item) {
    waiting.delete(task);
    if (!live(task)) return;
    observer.unobserve(task.entry.node);
    task.started = true;
    if (joinDetails(task.row, item)) task.clear = show(task.entry, item, session);
  }

  async function fetchGroup(topic, tasks) {
    let items;
    try {
      const page = await read('topic_messages', { topic_id: topic,
        message_ids: [...new Set(tasks.map(task => task.row.id))] }, AbortSignal.any([signal, batchLife.signal]));
      if (Array.isArray(page.items) && (page.topic_id == null || page.topic_id === topic)) items = page.items;
    } catch { /* On refusal leave only the original message link and preview. */ }
    for (const task of tasks) finish(task, items?.find(item => item.id === task.row.id));
  }

  function observe(row, entry) {
    if (row.kind === 'upcoming' || !Number.isSafeInteger(row.revision)) return;
    const task = { row, entry };
    entries.set(entry.node, task);
    observer.observe(entry.node);
    entry.retireDetails = () => {
      entry.signal.removeEventListener('abort', entry.retireDetails);
      entry.retireDetails = null;
      entries.delete(entry.node);
      waiting.delete(task);
      observer.unobserve(entry.node);
      task.clear?.();
      task.clear = null;
    };
    entry.signal.addEventListener('abort', entry.retireDetails, { once: true });
  }

  // Access and attachment availability can change without a text revision.
  // Discard both the displayed controls and any answers in flight before
  // starting a replacement read. Reuse the panel's remaining budget.
  function invalidate() {
    batchLife.abort();
    batchLife = new AbortController();
    for (const { entry } of entries.values()) entry.retireDetails();
  }
  return { observe, invalidate };
}
