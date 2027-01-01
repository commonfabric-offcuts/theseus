import { actorId, actorName, nameForId } from '../../web/actor-names.mjs';
import { delegationLabel, messageWriter } from '../../web/message-attribution.mjs';
import { outsideOwner } from '../../web/outside-agent.mjs';
import { compareReplyPositions } from '../../web/stack-order.mjs';
import { askFor, showAsk } from './feed-ask.mjs';
import { drawLine, messageTime, mountThreads, movedReply } from './threads.mjs';
import { observeReading } from './reading.mjs';
import { mountCover } from './cover.mjs';
import { drawWords } from './words.mjs';
import { dayStart, nextDayStart, watchDays } from '../../web/times.mjs';

const hours = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
let shortDate;
const dayFormat = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });
const tones = ['sa', 'th', 't', 'r', 'b', 'y'];

export function initials(name) {
  const parts = name.trim().split(/\s+/);
  const first = word => graphemes.segment(word).containing(0)?.segment ?? '';
  const start = first(parts[0]);
  const pair = start + first(parts.length > 1 ? parts.at(-1) : parts[0].slice(start.length));
  return pair.toUpperCase() || '?';
}

// Keep the same face on a rename and when the participant list changes.
export function faceTone(id) {
  let value = 2166136261;
  for (const char of id) value = Math.imul(value ^ char.codePointAt(0), 16777619);
  return tones[(value >>> 0) % tones.length];
}

function calendarDay(sent, now) {
  const today = dayStart(now);
  if (dayStart(sent) === today) return 'Today';
  if (nextDayStart(sent) === today) return 'Yesterday';
  const year = new Date(sent).getFullYear();
  return dayFormat.format(sent).replace(',', '') + (year === new Date(now).getFullYear() ? '' : ' ' + year);
}

function editTime(ms, columnTime) {
  const time = hours.format(ms);
  if (dayStart(ms) === dayStart(columnTime)) return time;
  shortDate ??= new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
  const format = new Date(ms).getFullYear() === new Date(columnTime).getFullYear() ? shortDate : date;
  return format.format(ms) + ', ' + time;
}

function editCaption(item, placement) {
  const columnTime = placement?.at_ms ?? item.sent_ms;
  const latest = item.edited_ms;
  let label = latest && latest !== placement?.at_ms ? 'Edited ' + editTime(latest, columnTime) : 'Edited';
  if (placement) label += ', first sent ' + editTime(item.sent_ms, columnTime);
  return label;
}

export function bylineDetail(item, nameOf) {
  const details = [];
  if (item.outside) {
    details.push('outside');
    if (item.outside_owner) details.push(outsideOwner(item));
  }
  const principal = delegationLabel(item, nameOf);
  if (principal) details.push('for ' + principal);
  if (item.whisper) details.push('whisper');
  return details.join(', ');
}

export function separation(item, previous, now, root) {
  const sent = messageTime(item, root), prior = messageTime(previous, root);
  const day = !previous || dayStart(sent) !== dayStart(prior) ? calendarDay(sent, now) : '';
  const minutes = previous ? Math.max(0, Math.floor((sent - prior) / 60000)) : 0;
  const wait = minutes < 60 ? '' : Math.floor(minutes / 60) + ' hr' +
    (minutes % 60 ? ' ' + minutes % 60 + ' min' : '') + ' later';
  // Separate changes in attribution or privacy even for the same writer.
  const run = !day && !wait && !item.removal && !previous.removal &&
    item.author_id === previous.author_id && messageWriter(item) === messageWriter(previous) &&
    Boolean(item.whisper) === Boolean(previous.whisper) && item.outside === previous.outside &&
    item.outside_owner === previous.outside_owner;
  const sameMinute = run && Math.floor(sent / 60000) === Math.floor(prior / 60000);
  const space = !previous ? 6 : day || wait ? 58 : minutes < 2 ? (run ? 5 : 12)
    : minutes < 10 ? 22 : minutes < 30 ? 34 : 48;
  return { day, wait, run, sameMinute, space };
}

function row(doc, id, topic) {
  const make = (tag, name) => {
    const node = doc.createElement(tag);
    node.className = name;
    return node;
  };
  const card = make('article', 'message-card');
  card.dataset.id = id;
  const divider = make('div', 'message-divider'), day = make('span', 'message-day');
  const wait = make('span', 'message-wait'), meta = make('header', 'message-meta');
  divider.append(day, wait);
  const link = make('a', 'message-link'), time = doc.createElement('time');
  link.href = '/clew/?' + new URLSearchParams({ topic, message: id });
  link.append(time);
  const face = make('span', 'message-face'), name = make('span', 'message-name');
  face.setAttribute('aria-hidden', 'true');
  const words = make('div', 'message-words');
  meta.append(link, face, name);
  card.append(divider, meta, words);
  return { card, divider, day, wait, meta, link, time, face, name, words };
}

// A continuation loses its attribution when folding hides the previous
// row. Restore its author and minute without redrawing the words.
const runs = new WeakMap();
export function restoreByline(card, afterHidden, previous) {
  const run = runs.get(card);
  const key = afterHidden ? previous?.id ?? null : false;
  if (!run || run.key === key) return;
  run.key = key;
  run.paint(afterHidden, previous);
}

function paintRow(entry, item, reader, nameOf, gap, session, onExpanded, handlers) {
  const { card, divider, day, wait, meta, link, time, face, name, words } = entry;
  const own = item.author_id === reader;
  const writer = messageWriter(item);
  const ask = item.question && handlers ? askFor(item, reader, nameOf(writer)) : null;
  // Show the author on a moved reply even if its new neighbours share a byline.
  if ((ask || entry.placement) && gap.run) gap = { ...gap, run: false, sameMinute: false };
  // Paint the same visit membership as the divider. Receipt eligibility
  // still comes from the original record, never from this presentation.
  const unread = !own && !item.removal && !item.withheld && entry.counted;
  card.classList.toggle('own', own);
  card.classList.toggle('unread', unread);
  card.classList.toggle('continued', gap.run);
  card.classList.toggle('taken', Boolean(item.removal));
  if (entry.space !== gap.space) {
    entry.space = gap.space;
    card.dataset.space = String(gap.space);
  }
  const hideDivider = !gap.day && !gap.wait;
  const revised = !item.removal && !item.withheld && Boolean(item.edited_ms || item.struck || item.revision > 1);
  const hideMeta = gap.sameMinute && !revised;
  meta.classList.toggle('was-edited', revised);
  if (divider.hidden !== hideDivider) divider.hidden = hideDivider;
  if (meta.hidden !== hideMeta) meta.hidden = hideMeta;
  if (wait.textContent !== gap.wait) wait.textContent = gap.wait;
  if (day.textContent !== gap.day) day.textContent = gap.day;
  const sent = entry.placement?.at_ms ?? item.sent_ms;
  if (entry.sent !== sent) {
    entry.sent = sent;
    time.dateTime = new Date(entry.sent).toISOString();
    time.textContent = hours.format(entry.sent);
    link.title = date.format(entry.sent) + ' · ' + time.textContent;
  }
  const credit = JSON.stringify([own, gap.run, Boolean(item.removal), item.author_id, writer, nameOf(writer), nameOf(item.author_id), item.writer_id,
    item.outside, item.outside_owner, item.whisper]);
  if (entry.credit !== credit) {
    entry.credit = credit;
    face.hidden = own || gap.run || Boolean(item.removal);
    name.hidden = gap.run || Boolean(item.removal) || (own && !item.writer_id && !item.whisper && !item.outside);
    card.classList.toggle('credited', own && !name.hidden);
    if (!face.hidden) {
      face.textContent = initials(nameOf(writer));
      face.dataset.tone = faceTone(writer);
    }
    const detail = bylineDetail(item, nameOf);
    const who = own && !item.writer_id ? 'You' : nameOf(writer);
    if (!name.hidden) {
      name.textContent = who;
      if (detail) {
        const tail = card.ownerDocument.createElement('span');
        tail.className = 'message-detail';
        tail.textContent = ' ' + detail;
        name.append(tail);
      }
    } else name.replaceChildren();
    card.setAttribute('aria-label', detail ? who + ' ' + detail : who);
  }
  // A receipt outlives the question controls. File access
  // can still change on this revision, so keep its lifetime separate.
  const keepReceipt = entry.answered && entry.answered.revision === item.revision &&
    !item.removal && !item.withdrawal && !item.withheld &&
    (entry.answered.until ? ask?.snoozed === entry.answered.until && Date.now() < ask.snoozed :
     item.question?.state === 'answered');
  const askStyle = ask && JSON.stringify(ask);
  const style = JSON.stringify([item.revision, item.author_kind, item.withheld, item.removal, item.withdrawal, item.reply_basis,
    item.removal && nameOf(writer), item.edited_ms, item.struck, item.attachments, item.unavailable_file_ids, item.preview,
    entry.placement?.at_ms ?? null]);
  if (entry.style === style && entry.body === item.body &&
      (keepReceipt || !entry.answered && entry.askStyle === askStyle)) return;
  if (!keepReceipt) {
    entry.releaseAsk?.();
    entry.releaseAsk = entry.answered = null;
    entry.askStyle = askStyle;
  }
  entry.style = style;
  entry.body = item.body;
  if (entry.retire) {
    entry.retire();
    entry.retire = null;
    // A pending Copy release must never repaint an old revision or a removed message.
    entry.words = words.cloneNode(false);
    words.replaceWith(entry.words);
  }
  if (item.removal || item.withheld) {
    entry.words.textContent = item.withheld ? 'Message unavailable' : item.removal.kind === 'retracted'
      ? (own ? 'You' : nameOf(writer)) + ' took a message back' : 'Message removed';
  } else {
    entry.retire = drawWords(entry.words, item, session, onExpanded, name,
      revised ? editCaption(item, entry.placement) : undefined);
    if (ask && !keepReceipt) entry.releaseAsk = showAsk(entry, ask, session, handlers);
  }
}

function paintMoveMarker(entry, name, jump) {
  const { item, card, placement } = entry;
  if (!placement) {
    entry.marker?.remove();
    entry.marker = null;
    return;
  }
  if (!entry.marker) {
    const doc = card.ownerDocument;
    const marker = doc.createElement('div');
    marker.className = 'message-moved';
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = 'Go to it';
    button.onclick = () => {
      if (!card.isConnected) return;
      jump?.(item.id);
      card.tabIndex = -1;
      card.focus({ preventScroll: true });
      card.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    };
    marker.append(doc.createElement('time'), doc.createElement('span'), button);
    entry.marker = marker;
  }
  const [time, text] = entry.marker.children;
  const old = new Date(placement.previous_ms).toISOString();
  if (time.dateTime !== old) {
    time.dateTime = old;
    time.textContent = hours.format(placement.previous_ms);
  }
  const caption = name + ' edited this message. It’s now at ' + hours.format(placement.at_ms);
  if (text.textContent !== caption) text.textContent = caption;
}

function placeMoveMarkers(host, items, moved, cards) {
  if (!moved.length) return;
  // Paint backwards so multiple markers in the same interval can keep
  // their order and their existing focused controls across refreshes.
  moved.sort((a, b) => compareReplyPositions(b.placement.previous, a.placement.previous));
  let index = items.length - 1, lastCard, lastMarker;
  for (const { marker, placement } of moved) {
    while (index >= 0) {
      const item = items[index];
      const current = cards.get(item.id).placement?.position ?? [item.seq, 0];
      if (compareReplyPositions(placement.previous, current) >= 0) break;
      index--;
    }
    const card = cards.get(items[index + 1]?.id)?.card ?? null;
    const before = card === lastCard ? lastMarker : card;
    if (marker.parentElement !== host || marker.nextElementSibling !== before) host.insertBefore(marker, before);
    lastCard = card;
    lastMarker = marker;
  }
}

// One direct child per message. A live read can change the day boundary or
// the byline without replacing selected text, a focused link or a code block.
export function mountCards(host, signal, session, onRead, handlers) {
  const cards = new Map();
  const choose = mountThreads(host, signal, session);
  const cover = mountCover(host.ownerDocument, signal, session);
  const doc = host.ownerDocument;
  const reading = observeReading(host, signal, session, cards, onRead);
  function retire(entry) {
    entry.releaseAsk?.();
    entry.retire?.();
    entry.marker?.remove();
  }
  signal.addEventListener('abort', () => {
    for (const entry of cards.values()) retire(entry);
    cards.clear();
  }, { once: true });
  signal.addEventListener('abort', watchDays({ doc, win: doc.defaultView, repaint() {
    const now = Date.now();
    for (const { day, sent } of cards.values()) {
      if (day.textContent) day.textContent = calendarDay(sent, now);
    }
  } }), { once: true });
  return (views, target) => {
    const names = new Map(views.participants.map(person => [actorId(person), actorName(person)]));
    const nameOf = id => names.get(id) || nameForId(id);
    const thread = choose(views, target, nameOf);
    cover(thread, views.topic.title, nameOf);
    const items = thread?.messages ?? [];
    const visible = new Set(items.map(item => item.id));
    for (const [id, entry] of cards) if (!visible.has(id)) {
      retire(entry);
      entry.card.remove();
      cards.delete(id);
    }
    const now = Date.now();
    const moved = [];
    let before = host.querySelector('.message-card'), previous;
    for (const item of items) {
      let entry = cards.get(item.id);
      if (!entry) {
        entry = row(doc, item.id, views.topic.id);
        cards.set(item.id, entry);
      }
      entry.item = item;
      entry.placement = movedReply(item, thread.id);
      entry.counted = thread.boundary.ids.has(item.id) || thread.boundary.later.has(item.id);
      const gap = separation(item, previous, now, thread.id);
      if (thread.newAt === item.id) {
        if (!entry.line) {
          entry.line = doc.createElement('div');
          entry.line.className = 'new-line';
          entry.meta.before(entry.line);
        }
        // History can distinguish a complete run from sparse previews.
        const wait = gap.wait;
        thread.drawNew = count => {
          drawLine(entry.line, count, thread.readTo, wait, thread.editedOnly && count === thread.count);
          thread.showCount(count);
        };
        if (!gap.day) gap.space = 34;
        gap.wait = '';
      } else if (entry.line) {
        entry.line.remove();
        entry.line = null;
      }
      const paint = (separate, prior) => paintRow(entry, item, views.reader, nameOf,
        separate ? { ...separation(item, prior, Date.now(), thread.id), run: false, sameMinute: false, space: 12 } : gap,
        session, reading.schedule, handlers);
      runs.set(entry.card, { paint, key: false });
      paint(false);
      if (entry.placement || entry.marker) {
        paintMoveMarker(entry, item.author_id === views.reader ? 'You' : nameOf(messageWriter(item)), handlers?.revealMoved);
        if (entry.marker) moved.push(entry);
      }

      if (entry.card !== before) host.insertBefore(entry.card, before);
      before = entry.card.nextElementSibling;
      while (before && !before.matches('.message-card')) before = before.nextElementSibling;
      previous = item;
    }
    placeMoveMarkers(host, items, moved, cards);
    // Preserve focused controls when a newer Ask arrives or history fills in.
    const questions = doc.getElementById('thread-asks');
    let next = questions.firstElementChild;
    for (let i = items.length - 1; i >= 0; i--) {
      const host = cards.get(items[i].id).askHost;
      if (!host) continue;
      if (next !== host) questions.insertBefore(host, next);
      next = host.nextElementSibling;
    }
    reading.painted(views.topic.id, thread?.id);
    return thread;
  };
}
