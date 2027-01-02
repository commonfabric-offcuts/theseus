import { formatWords } from '../../web/message-format.mjs';
import { showEditWords } from './edit-words.mjs';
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
      formatWords(changes, item.body, { partial: item.preview });
      showEditWords(changes, item);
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

// Capture the row before changing the layout. A growing row above it
// should not move the link the reader was just about to press.
function hold(overlay, paint) {
  const row = overlay.querySelector?.('article[data-message]:hover') ??
    overlay.querySelector?.('article[data-message]:focus-within');
  const top = row?.getBoundingClientRect().top;
  paint();
  if (row?.isConnected) overlay.scrollTop += row.getBoundingClientRect().top - top;
}

function signature(item) {
  return JSON.stringify([item.edited_ms, item.struck, item.struck && item.body, item.preview,
    item.attachments, item.unavailable_file_ids]);
}

// Only the open panel can schedule these reads. Budget work over a rolling
// minute so an active panel can catch up without closing and reopening.
export function visibleDetails({ overlay, signal, loaded, session, read, usable, clock = globalThis }) {
  const entries = new Map(), waiting = new Set(), recent = [];
  let batchLife = new AbortController(), active = 0, timer;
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
  function pause() {
    clock.clearTimeout(timer);
    observer.disconnect();
    waiting.clear();
    batchLife.abort();
    batchLife = new AbortController();
    for (const task of entries.values()) task.started = true;
  }
  signal.addEventListener('abort', pause, { once: true });

  function drain() {
    const groups = new Map();
    for (const task of waiting) {
      const { row } = task;
      if (!live(task)) { waiting.delete(task); continue; }
      const item = loaded?.(row.id);
      if (item && item.topic_id === row.topic && item.revision >= row.revision) {
        finish(task, item);
        continue;
      }
      if (!groups.has(row.topic)) groups.set(row.topic, []);
      groups.get(row.topic).push(task);
    }
    clock.clearTimeout(timer);
    const now = clock.performance.now();
    while (recent.length && recent[0].until <= now) recent.shift();
    let remaining = 32 - recent.reduce((sum, batch) => sum + batch.count, 0);
    for (const [topic, tasks] of groups) {
      if (active >= 2) return;
      if (recent.length >= 12 || !remaining) {
        timer = clock.setTimeout(drain, Math.ceil(recent[0].until - now));
        return;
      }
      const batch = tasks.slice(0, remaining);
      remaining -= batch.length;
      for (const task of batch) {
        task.started = true;
        waiting.delete(task);
        observer.unobserve(task.entry.node);
      }
      recent.push({ until: now + 60000, count: batch.length });
      active++;
      void fetchGroup(topic, batch, batchLife.signal).finally(() => { active--; drain(); });
    }
  }

  function finish(task, item) {
    waiting.delete(task);
    if (!live(task)) return;
    observer.unobserve(task.entry.node);
    task.started = true;
    const next = joinDetails(task.row, item) ? signature(item) : null;
    const { afterDetails } = task.entry;
    task.entry.afterDetails = null;
    if (next === task.signature) return;
    hold(overlay, () => {
      task.clear?.();
      task.clear = next ? show(task.entry, item, session) : null;
      task.signature = next;
    });
    afterDetails?.();
  }

  async function fetchGroup(topic, tasks, request) {
    let items;
    try {
      const page = await read('topic_messages', { topic_id: topic,
        message_ids: [...new Set(tasks.map(task => task.row.id))] }, request, tasks.some(t => t.lane === 'foreground') ? 'foreground' : 'background');
      if (Array.isArray(page.items) && (page.topic_id == null || page.topic_id === topic)) items = page.items;
    } catch { /* A failed check revokes the old controls. */ }
    if (request.aborted) return;
    for (const task of tasks) finish(task, items?.find(item => item.id === task.row.id));
  }

  function observe(row, entry, lane = 'foreground') {
    if (row.kind === 'upcoming' || !Number.isSafeInteger(row.revision)) return;
    const current = entries.get(entry.node);
    if (current) {
      current.lane = lane;
      current.started = false;
      observer.observe(entry.node);
      return;
    }
    const task = { row, entry, lane, signature: null };
    entries.set(entry.node, task);
    observer.observe(entry.node);
    entry.retireDetails = () => {
      entry.signal.removeEventListener('abort', entry.retireDetails);
      entry.retireDetails = null;
      entry.afterDetails = null;
      entries.delete(entry.node);
      waiting.delete(task);
      observer.unobserve(entry.node);
      task.clear?.();
    };
    entry.signal.addEventListener('abort', entry.retireDetails, { once: true });
  }

  // Concealment and failed list reads cannot vouch for the old details.
  // A normal refresh keeps them mounted until the new result is known.
  function invalidate() {
    pause();
    hold(overlay, () => {
      for (const { entry } of entries.values()) entry.retireDetails();
    });
  }
  return { observe, pause, invalidate, hold: paint => hold(overlay, paint) };
}
