import { pendingPayload } from '../../web/dossier-waits.mjs';
import { askFor } from './feed-ask.mjs';
import { threadList } from './thread-list.mjs';
import { gather, ordered, stackCover, stackName } from '../../web/stack-order.mjs';
import { parseBlocks, inlineWords } from '../../web/message-format.mjs';
import { messagePreview } from '../../web/message-preview.mjs';
import { messageWriter } from '../../web/message-attribution.mjs';

const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const text = (node, words) => { if (node.textContent !== words) node.textContent = words; };

// Interpret the original block structure once. A written link label can
// itself begin with list, heading or quote punctuation. It is still text.
function firstLine(blocks) {
  let quote;
  for (const block of blocks) {
    if (block.kind === 'quote') {
      quote ??= block;
      continue;
    }
    const rows = block.kind === 'list' ? block.items.map(item => item.words.text) :
      block.kind === 'table' ? [block.head, ...block.rows].map(row =>
        row.cells.map(cell => cell.text).filter(Boolean).join(' | ')) : [block.words?.text];
    for (const row of rows) {
      const line = row?.split('\n').find(part => part.trim());
      if (line) return block.kind === 'code' ? line : inlineWords(line);
    }
  }
  if (!quote) return '';
  const line = quote.blocks ? firstLine(quote.blocks) : inlineWords(quote.words.text.split('\n')[0]);
  return line ? '“' + line + '”' : '';
}

function openerTitle(item) {
  if (!item.body?.includes('](')) return messagePreview(item);
  const title = firstLine(parseBlocks(item.body, { partial: !!item.preview })).replace(/\s+/g, ' ').trim();
  if (!title) return messagePreview(item);
  if (title.length <= 200) return title;
  const letters = Array.from(title);
  if (letters.length <= 200) return title;
  const end = letters.lastIndexOf(' ', 199);
  return letters.slice(0, end > 120 ? end : 199).join('').trimEnd() + '…';
}

// The open thread and the reader's saved order are separate. A reply can
// open a thread without promoting it above its neighbours.
export function threadsOf(views) {
  const groups = gather([...views.messages.values()], { viewer: views.reader });
  return ordered(groups).map(group => {
    const { head, replies, dossier, newest } = group;
    const messages = [head, ...replies];
    const name = stackName(group)?.text || head.stack_position?.name?.text;
    const excerpt = name || head.removal || head.withheld || head.id !== dossier ? '' :
      openerTitle(head);
    const fresh = messages.filter(item => item.unread === true && !item.removal && !item.withheld && item.author_id !== views.reader);
    const first = messages.indexOf(fresh[0]);
    return { id: dossier, messages, newest, title: name || excerpt || 'Thread',
      get cover() { return stackCover(group, { alone: true, provenance: true }); },
      newAt: fresh[0]?.id, count: fresh.length, readTo: messages[first - 1]?.sent_ms };
  });
}

export function canFinish(thread, topic) {
  const root = thread?.messages[0];
  return !!root && root.id === thread.id && root.stack_position?.root_id === thread.id &&
    topic.kind !== 'conversation' && !root.removal && !root.withheld && !root.withdrawal &&
    !root.acts?.trashed && activeThread(thread);
}

export function readyToFinish(cover, messages, size) {
  const owner = cover?.owner;
  // An unseen reply can still be waiting on the owner. Never suggest
  // completion from an incomplete preview.
  if (!owner || !pendingPayload(cover.payload) || cover.payload.done_by ||
      !cover.birth?.done_when?.trim() || messages.length < size) return false;
  return !cover.waiting?.some(wait => !wait.met && (wait.actor_id || owner) === owner) &&
    !messages.some(({ question, removal, withdrawal, withheld }) => !removal && !withdrawal && !withheld &&
      question?.state === 'waiting' && !question.archived && question.waiting_on?.includes(owner));
}

function activeThread(group) {
  const position = group.messages[0].stack_position;
  return !position?.trashed && (!position?.below || !!position.aside_keep);
}

export function chooseThread(groups, target, active) {
  if (target) return groups.find(g => g.messages.some(item => item.id === target));
  // undefined is the first visit. null is an intentional empty selection.
  if (active === null) return null;
  return (active && groups.find(g => g.id === active)) ??
    groups.reduce((recent, g) => activeThread(g) && (!recent || recent.newest < g.newest) ? g : recent, null);
}

export function publicTarget(thread, preferred) {
  const entries = thread.messages.filter(item => !item.whisper && !item.withheld && !item.removal);
  return entries.find(item => item.id === preferred)?.id ??
    entries.reduce((recent, item) => !recent || item.seq > recent.seq ? item : recent, null)?.id;
}

export function drawLine(line, count, through, wait = '') {
  if (!line.firstChild) line.append(line.ownerDocument.createElement('span'), line.ownerDocument.createElement('small'));
  text(line.firstChild, count ? count + ' new' : 'Nothing new');
  text(line.lastChild, [through == null ? '' : 'you read to ' + time.format(through), wait].filter(Boolean).join(', '));
}

export function threadInfo(group, sizes) {
  const { messages, id, count } = group;
  const latest = messages.reduce((a, b) => a.seq > b.seq ? a : b);
  const partial = messages.length < (sizes?.get(id) ?? Infinity);
  const arrivals = count ? '\n' + count + (partial ? '+' : '') + ' new' : '';
  return time.format(latest.sent_ms) + arrivals;
}

function threadRow(group, sizes, reader) {
  const waiting = group.messages.some(item => {
    const ask = item.question && askFor(item, reader);
    return ask && !(ask.snoozed > Date.now());
  });
  const [time, arrivals] = threadInfo(group, sizes).split('\n');
  const latest = group.messages.reduce((a, b) => a.seq > b.seq ? a : b);
  const preview = group.count && !latest.withheld && !latest.removal ? openerTitle(latest) : '';
  return { id: group.id, title: group.title, newest: group.newest, waiting, count: group.count, time, arrivals, ms: latest.sent_ms, preview };
}

// Only keep display fields from additional pages. They never join the
// reader's working set or advance its sparse message cursors.
function previewRows(page, reader) {
  const sizes = new Map(page.dossiers.map(row => [row.root_id,
    row.message_cursor == null ? 0 : (row.reply_total ?? Infinity) + 1]));
  const groups = threadsOf({ reader, messages: page.items });
  return groups.filter(group => sizes.has(group.id)).map(group => threadRow(group, sizes, reader));
}

// Freeze the opening line and timestamp. Receipts cannot shrink the
// visit's count, and later pages may contain replies first skipped by a
// sparse opening. Count each other writer's visible message just once.
export function visitBoundary(thread, reader, boundary) {
  boundary ??= { through: thread.newest, ids: new Set(), later: new Set() };
  const { through, ids, later } = boundary;
  for (const item of thread.messages) {
    if (item.removal || item.withheld || item.author_id === reader) continue;
    if (item.seq > through) later.add(item.id);
    else if (item.unread) ids.add(item.id);
  }
  const first = thread.messages.findIndex(item => ids.has(item.id) || later.has(item.id));
  if (first >= 0) {
    const item = thread.messages[first];
    if (!boundary.newAt) {
      boundary.newAt = item.id;
      boundary.start = item.seq;
      boundary.readTo = thread.messages[first - 1]?.sent_ms;
    } else if (item.seq > through && item.seq < boundary.start) {
      // The first live preview may have skipped the start of the run.
      // Keep New immediately after the old reading position as it fills.
      boundary.newAt = item.id;
      boundary.start = item.seq;
    }
  }
  thread.newAt = boundary.newAt;
  thread.readTo = boundary.readTo;
  thread.count = ids.size + later.size;
  thread.boundary = boundary;
  return boundary;
}

export function mountThreads(host, signal, session) {
  const doc = host.ownerDocument;
  const title = doc.getElementById('thread-title');
  const people = doc.getElementById('thread-people'), end = doc.getElementById('thread-end');
  const list = threadList(doc, signal, session, previewRows);
  const finish = doc.getElementById('finish-thread'), done = doc.getElementById('mark-done');
  let active = session.topicOnly ? null : undefined, boundary;
  signal.addEventListener('abort', () => {
    title.textContent = people.textContent = '';
    title.hidden = people.hidden = end.hidden = true;
    end.replaceChildren();
    finish.hidden = true;
    finish.firstElementChild.textContent = '';
    delete host.dataset.threadId;
  }, { once: true });
  return (views, target, nameOf) => {
    const groups = threadsOf(views);
    const thread = chooseThread(groups, target, active);
    if (!thread || active !== thread.id) boundary = null;
    active = thread?.id ?? null;
    host.dataset.threadId = active ?? '';
    title.hidden = people.hidden = !thread;
    if (thread) boundary = visitBoundary(thread, views.reader, boundary);
    const showCount = list(views, groups.filter(activeThread).map(group => threadRow(group, views.threadSizes, views.reader)), active);
    end.hidden = !thread || !!thread.count;
    finish.hidden = !canFinish(thread, views.topic);
    session.completion.thread = null;
    session.completion.conversation = views.topic.kind === 'conversation';
    if (!finish.hidden) {
      const cover = thread.cover, size = views.threadSizes?.get(active) ?? Infinity;
      text(finish.firstElementChild, cover?.payload?.text ?? '');
      done.classList.toggle('ready', readyToFinish(cover, thread.messages, size));
      session.completion.thread = { thread, cover, size, nameOf, reader: views.reader };
    }
    if (!thread) return null;
    thread.showCount = showCount;
    text(title, thread.title);
    const writers = new Set(thread.messages.filter(item => !item.removal && !item.withheld).map(messageWriter));
    const position = thread.messages[0].stack_position;
    const state = position?.below && !position.aside_keep ? position.aside_done ? 'Done · ' : 'Archived · ' : '';
    text(people, state + Array.from(writers, id => id === views.reader ? 'you' : nameOf(id)).join(', '));
    if (!thread.count) drawLine(end, 0, thread.messages.at(-1).sent_ms);
    return thread;
  };
}
