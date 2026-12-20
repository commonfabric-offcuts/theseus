import { linkNode } from './links.mjs';
import { sharedLinkAnchor, sharedLinkKey } from './topic-shared-links.mjs';
import { timeNode } from './times.mjs';

const make = (doc, tag, className, text) => Object.assign(doc.createElement(tag), { className, textContent: text });
const sections = new WeakMap();

export function coverCredit(doc, row, context) {
  if (!row.message_id) return null;
  const link = linkNode(doc, '', { route: { kind: 'topic', id: context.topicId, message: row.message_id }, written: true });
  link.classList.add('cover-src', 'cover-delivery-credit');
  link.setAttribute('aria-description', 'Open source message');
  if (!row.author_id || !Number.isSafeInteger(row.sent_ms)) {
    link.textContent = 'Source message';
    return link;
  }
  const author = make(doc, 'span', 'cover-delivery-author', row.author_id === context.viewer ? 'you' : context.nameOf(row.author_id));
  link.append(author, ' · ', timeNode(row.sent_ms, doc));
  return link;
}

export function displayedLinkTargets(section) {
  return sections.get(section)?.targets;
}

// Report arrivals from the same displayed links that get the arrival style.
// The topic snapshot distinguishes initial loading from a first link after an empty read.
export function drawCoverLinks(doc, section, items, context, { animateFirst = false, quiet, confirmedTargets } = {}) {
  const old = sections.get(section);
  const previous = confirmedTargets ?? old?.targets;
  const keyOfItems = JSON.stringify(items);
  if (old?.keyOfItems === keyOfItems) return false;
  const label = old?.label ?? make(doc, 'span', 'cover-label', '');
  const list = old?.list ?? make(doc, 'ul', 'cover-link-list', '');
  const more = old?.more ?? make(doc, 'button', 'cover-links-more', '');
  more.type = 'button';
  let expanded = old?.expanded && items.length > 3;
  const paintFold = () => {
    for (const [i, li] of [...list.children].entries()) li.hidden = i >= 3 && !expanded;
    more.hidden = items.length <= 3;
    more.textContent = expanded ? 'Show fewer' : ('+' + (items.length - 3) + ' more');
    more.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    sections.get(section).expanded = expanded;
  };
  label.textContent = 'Links · ' + items.length;
  const entries = new Map(), targets = new Set();
  let arrived = false;
  const oldFocus = list.contains(doc.activeElement) ? doc.activeElement : null;
  for (const [position, item] of items.entries()) {
    const key = JSON.stringify(item), target = sharedLinkKey(item);
    let li = old?.entries.get(key);
    if (!li) {
      const anchor = sharedLinkAnchor(doc, item);
      if (!anchor) continue;
      anchor.classList.add('cover-delivery-link');
      li = make(doc, 'li', 'cover-link-row cover-delivery-row', '');
      if (!quiet && (previous ? !previous.has(target) : animateFirst)) {
        li.classList.add('cover-link-arrived');
        arrived = true;
      }
      li.append(make(doc, 'span', 'cover-delivery-kind', item.kind), anchor, coverCredit(doc, item, context));
      if (item.whisper || item.title_whisper) li.append(make(doc, 'span', 'cover-delivery-whisper', 'Whisper'));
    }
    targets.add(target);
    entries.set(key, li);
    const before = list.children[position] ?? null;
    if (li !== before) list.insertBefore(li, before);
  }
  for (const [key, li] of old?.entries ?? []) if (!entries.has(key)) li.remove();
  if (!old) section.append(label, list, more);
  sections.set(section, { keyOfItems, label, list, more, expanded, entries, targets });
  more.onclick = event => {
    event.stopPropagation();
    expanded = !expanded;
    paintFold();
  };
  paintFold();
  if (oldFocus && (!oldFocus.isConnected || oldFocus.closest('[hidden]'))) {
    (more.hidden ? list.firstElementChild?.querySelector('a') : more)?.focus({ preventScroll: true });
  }
  return arrived;
}
