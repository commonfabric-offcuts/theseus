import { handOf } from './thread-hands.mjs';
import { askFor } from './feed-ask.mjs';
import { threadList } from './thread-list.mjs';
import { editPlacement, gather, ordered, stackCover, stackName } from '../../web/stack-order.mjs';
import { parseBlocks, inlineWords } from '../../web/message-format.mjs';
import { messagePreview } from '../../web/message-preview.mjs';
import { messageWriter } from '../../web/message-attribution.mjs';

const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const text = (node, words) => { if (node.textContent !== words) node.textContent = words; };

export function movedReply(item, root) {
  return item && item.id !== root ? editPlacement(item, root) : null;
}

export function messageTime(item, root) {
  return movedReply(item, root)?.at_ms ?? item?.sent_ms;
}

// Interpret the original block structure once. A written link label can
// itself begin with list, heading or quote punctuation. It is still text.
function firstLine(blocks, reader, cut) {
  const quotes = [];
  for (const block of blocks) {
    if (block.kind === 'quote') {
      quotes.push(block);
      continue;
    }
    if (block.kind === 'table') {
      for (const row of [block.head, ...block.rows]) {
        const cells = row.cells.map(cell => cell.text).filter(Boolean);
        if (cells.length) return reader ? cells.map(inlineWords).join(' ') : inlineWords(cells.join(' | '));
      }
      continue;
    }
    const rows = block.kind === 'list' ? block.items.map(item => item.words) : [block.words];
    for (const row of rows) {
      if (!row) continue;
      // Emphasis and link labels can continue on the following line.
      const plain = reader && block.kind !== 'code' ? inlineWords(row) : row.text;
      const line = plain.split('\n').find(part => part.trim());
      if (!line) continue;
      if (block.kind === 'code') return line;
      if (!reader) return inlineWords(line);
      // Only hide a clipped destination if closing it changes how the
      // parser reads this line. Literal code and earlier lines stay put.
      if (row.end() >= cut && line.includes('](') && plain.endsWith(line) &&
          inlineWords(row.text + ')') !== plain + ')') return '…';
      return line;
    }
  }
  for (const quote of quotes) {
    const line = quote.blocks ? firstLine(quote.blocks, reader, cut) : inlineWords(quote.words.text.split('\n')[0]);
    if (!reader) return line ? '“' + line + '”' : '';
    if (line) return line;
  }
  return '';
}

// Reader needs the words alone, even when a thread preview would add
// quotation marks or table dividers. Leave literal punctuation intact.
export function openerTitle(item, { reader = false } = {}) {
  if (!reader && !item.body?.includes('](')) return messagePreview(item);
  const blocks = parseBlocks(item.body ?? '', { partial: !!item.preview });
  const cut = reader && item.preview ? item.body?.trimEnd().length : Infinity;
  const title = firstLine(blocks, reader, cut).replace(/\s+/g, ' ').trim();
  if (!reader && !title) return messagePreview(item);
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
      newAt: fresh[0]?.id, count: fresh.length, readTo: messageTime(messages[first - 1], dossier) };
  });
}

function activeThread(group) {
  const position = group.messages[0].stack_position;
  return !position?.trashed && (!position?.below || position.aside_keep);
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

export function drawLine(line, count, through, wait = '', editedOnly = false) {
  if (!line.firstChild) line.append(line.ownerDocument.createElement('span'), line.ownerDocument.createElement('small'));
  text(line.firstChild, count ? count + ' new' : 'Nothing new');
  const detail = editedOnly ? 'edited since you read it' : through == null ? '' : 'you read to ' + time.format(through);
  text(line.lastChild, [detail, wait].filter(Boolean).join(', '));
}

export function threadInfo(group, sizes) {
  const { messages, id, count } = group;
  const latest = messages.reduce((a, b) => a.seq > b.seq ? a : b);
  const partial = messages.length < (sizes?.get(id) ?? Infinity);
  const arrivals = count ? '\n' + count + (partial ? '+' : '') + ' new' : '';
  return time.format(latest.sent_ms) + arrivals;
}

function threadRow(group, sizes, reader, hand) {
  const waiting = group.messages.some(item => {
    const ask = item.question && askFor(item, reader);
    return ask && !(ask.snoozed > Date.now());
  });
  const [time, arrivals] = threadInfo(group, sizes).split('\n');
  const latest = group.messages.reduce((a, b) => a.seq > b.seq ? a : b);
  const preview = group.count && !latest.withheld && !latest.removal ? openerTitle(latest) : '';
  return { id: group.id, title: group.title, hand, newest: group.newest, waiting, count: group.count, time, arrivals, ms: latest.sent_ms, preview };
}

// Keep display fields and action boundaries from additional pages. They
// never join the reader's working set or advance its sparse cursors.
function previewRows(page, reader) {
  const sizes = new Map(page.dossiers.map(row => [row.root_id,
    row.message_cursor == null ? 0 : (row.reply_total ?? Infinity) + 1]));
  const hands = new Map(page.dossiers.map(row => [row.root_id, handOf(row)]));
  const groups = threadsOf({ reader, messages: page.items });
  return groups.filter(group => sizes.has(group.id)).map(group => {
    const root = group.messages.find(item => item.id === group.id);
    const through = Math.max(...group.messages.map(item => item.seq));
    // Day headings clone the row on every paint. Keep the action fields
    // independent of the display object, dates and unread counts.
    return { ...threadRow(group, sizes, reader, hands.get(group.id)), menuTarget: {
      id: group.id, through, revision: root?.revision, aside: root?.stack_position?.aside_revision,
      cover: root?.acts?.cover_revision, canMove: root?.stack_position?.can_move,
      blocked: !!(root?.removal || root?.withheld || root?.withdrawal || root?.acts?.trashed || root?.stack_position?.trashed),
    } };
  });
}

// Freeze the opening line and timestamp. Receipts cannot shrink the
// visit's count, and later pages may contain replies first skipped by a
// sparse opening. Count each other writer's visible message just once.
export function visitBoundary(thread, reader, boundary) {
  boundary ??= { through: thread.newest, ids: new Set(), later: new Set(), edited: new Set() };
  const { through, ids, later, edited } = boundary;
  for (const item of thread.messages) {
    if (item.removal || item.withheld || item.author_id === reader) continue;
    if (item.seq > through) later.add(item.id);
    else if (item.unread && !ids.has(item.id)) {
      ids.add(item.id);
      // The diff proves the person read an earlier revision. An edited
      // message they have never seen still counts as an ordinary arrival.
      if (item.struck) edited.add(item.id);
      else if (item.preview && item.revision > 1) {
        // The opening omits strike ranges beyond the displayed excerpt.
        (boundary.editPreviews ??= new Map()).set(item.id, item.revision);
      }
    } else if (item.revision > 1 && boundary.editPreviews?.get(item.id) === item.revision &&
               (item.struck || !item.preview)) {
      boundary.editPreviews.delete(item.id);
      if (item.struck) edited.add(item.id);
    }
  }
  const first = thread.messages.findIndex(item => ids.has(item.id) || later.has(item.id));
  if (first >= 0) {
    const item = thread.messages[first];
    if (!boundary.newAt) {
      boundary.newAt = item.id;
      boundary.start = item.seq;
      boundary.readTo = messageTime(thread.messages[first - 1], thread.id);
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
  thread.editedOnly = edited.size > 0 && edited.size === thread.count;
  thread.boundary = boundary;
  return boundary;
}

export function mountThreads(host, signal, session) {
  const doc = host.ownerDocument;
  const title = doc.getElementById('thread-title');
  const heading = title.parentElement;
  const actions = doc.getElementById('thread-more');
  const people = doc.getElementById('thread-people'), end = doc.getElementById('thread-end');
  const list = threadList(doc, signal, session, previewRows);
  let active = session.topicOnly ? null : undefined, boundary;
  signal.addEventListener('abort', () => {
    title.firstElementChild.textContent = people.textContent = '';
    heading.hidden = actions.hidden = people.hidden = end.hidden = true;
    end.replaceChildren();
    delete host.dataset.threadId;
  }, { once: true });
  return (views, target, nameOf) => {
    const groups = threadsOf(views);
    const thread = chooseThread(groups, target, active);
    if (!thread || active !== thread.id) boundary = null;
    active = thread?.id ?? null;
    host.dataset.threadId = active ?? '';
    heading.hidden = actions.hidden = people.hidden = !thread;
    if (thread) boundary = visitBoundary(thread, views.reader, boundary);
    const showCount = list(views, groups.filter(activeThread).map(group =>
      threadRow(group, views.threadSizes, views.reader, views.threadHands?.get(group.id))), active, nameOf);
    end.hidden = !thread || !!thread.count;
    if (!thread) return null;
    thread.showCount = showCount;
    text(title.firstElementChild, thread.title);
    const writers = new Set(thread.messages.filter(item => !item.removal && !item.withheld).map(messageWriter));
    const position = thread.messages[0].stack_position;
    const state = position?.below && !position.aside_keep ? position.aside_done ? 'Done · ' : 'Archived · ' : '';
    text(people, state + Array.from(writers, id => id === views.reader ? 'you' : nameOf(id)).join(', '));
    if (!thread.count) drawLine(end, 0, messageTime(thread.messages.at(-1), thread.id));
    return thread;
  };
}
