import { actorId, actorName, nameForId } from '../../web/actor-names.mjs';
import { messageWriter, paintByline } from '../../web/message-attribution.mjs';
import { drawPassages } from '../../web/message-format.mjs';
import { dayStart, nextDayStart, watchDays } from '../../web/times.mjs';

const hours = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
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

export function separation(sent, previous, now) {
  const start = dayStart(sent);
  if (previous != null && dayStart(previous) === start) {
    return { day: '', pause: sent - previous >= 10 * 60000 };
  }
  const today = dayStart(now);
  const day = start === today ? 'Today' : nextDayStart(sent) === today ? 'Yesterday' : date.format(sent);
  return { day, pause: false };
}

function row(doc, id, topic) {
  const make = (tag, name) => {
    const node = doc.createElement(tag);
    node.className = name;
    return node;
  };
  const card = make('article', 'message-card');
  card.dataset.id = id;
  const day = make('div', 'message-day'), meta = make('header', 'message-meta');
  const link = make('a', 'message-link'), time = doc.createElement('time');
  link.href = '/clew/?' + new URLSearchParams({ topic, message: id });
  link.append(time);
  const face = make('span', 'message-face'), name = make('span', 'message-name');
  face.setAttribute('aria-hidden', 'true');
  const words = make('div', 'message-words');
  meta.append(link, face, name);
  card.append(day, meta, words);
  return { card, day, link, time, face, name, words };
}

function paintRow(entry, item, reader, nameOf, gap) {
  const { card, day, link, time, face, name, words } = entry;
  const own = item.author_id === reader;
  const unread = !own && item.unread === true;
  card.classList.toggle('own', own);
  card.classList.toggle('unread', unread);
  card.classList.toggle('pause', gap.pause);
  if (day.textContent !== gap.day) day.textContent = gap.day;
  if (entry.sent !== item.sent_ms) {
    entry.sent = item.sent_ms;
    time.dateTime = new Date(entry.sent).toISOString();
    time.textContent = hours.format(entry.sent);
    link.title = date.format(entry.sent) + ' · ' + time.textContent;
  }
  const writer = messageWriter(item);
  const credit = JSON.stringify([own, item.author_id, writer, nameOf(writer), nameOf(item.author_id), item.writer_id,
    item.outside, item.outside_owner, item.whisper]);
  if (entry.credit !== credit) {
    entry.credit = credit;
    face.hidden = own;
    name.hidden = own && !item.writer_id && !item.whisper && !item.outside;
    card.classList.toggle('credited', own && !name.hidden);
    if (!own) {
      face.textContent = initials(nameOf(writer));
      face.dataset.tone = faceTone(writer);
    }
    if (!name.hidden) {
      paintByline(name, item, nameOf);
      if (item.whisper) name.append(' · Whisper');
    } else name.replaceChildren();
    card.setAttribute('aria-label', name.hidden ? 'You' : name.textContent);
  }
  const style = JSON.stringify([item.revision, item.author_kind, item.withheld, item.removal, item.withdrawal, item.reply_basis]);
  if (entry.style === style && entry.body === item.body) return;
  entry.style = style;
  entry.body = item.body;
  if (item.removal || item.withheld) {
    words.textContent = item.withheld ? 'Message unavailable' :
      item.removal.kind === 'retracted' ? 'Message retracted' : 'Message removed';
  } else {
    drawPassages(words, item.body, card.ownerDocument, { replyBasis: item.reply_basis, agentReply: item.author_kind === 'agent' });
    if (item.withdrawal) words.append('\n', item.withdrawal.note || 'Question withdrawn');
  }
}

// One direct child per message. A live read can change the day boundary or
// the byline without replacing selected text, a focused link or a code block.
export function mountCards(host, signal) {
  const cards = new Map();
  const doc = host.ownerDocument;
  signal.addEventListener('abort', watchDays({ doc, win: doc.defaultView, repaint() {
    const now = Date.now();
    for (const { day, sent } of cards.values()) {
      if (day.textContent) day.textContent = separation(sent, null, now).day;
    }
  } }), { once: true });
  return (views, target) => {
    const items = [...views.messages.values()].sort((a, b) => a.seq - b.seq);
    const names = new Map(views.participants.map(person => [actorId(person), actorName(person)]));
    const nameOf = id => names.get(id) || nameForId(id);
    for (const [id, entry] of cards) if (!views.messages.has(id)) {
      entry.card.remove();
      cards.delete(id);
    }
    const now = Date.now();
    let before = host.firstElementChild, previous;
    for (const item of items) {
      let entry = cards.get(item.id);
      if (!entry) {
        entry = row(doc, item.id, views.topic.id);
        cards.set(item.id, entry);
      }
      paintRow(entry, item, views.reader, nameOf, separation(item.sent_ms, previous, now));
      if (entry.card !== before) host.insertBefore(entry.card, before);
      before = entry.card.nextElementSibling;
      previous = item.sent_ms;
    }
    if (target) cards.get(target)?.card.scrollIntoView({ block: 'center' });
  };
}
