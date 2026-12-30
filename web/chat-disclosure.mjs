// Only CSS limits the words. One observer per document reports new and
// resized previews together, without a scroll listener or a layout read
// during classification. Keep the choice on the visible card alone.
import { revealSelection } from './reveal.mjs';

const observers = new WeakMap();
const previews = new WeakMap();
let serial = 0;

function show(entry, expanded) {
  const { card, button } = entry;
  card.dataset.chatCap = expanded ? 'open' : 'closed';
  button.textContent = expanded ? 'Show less' : 'Show more';
  button.setAttribute('aria-expanded', String(expanded));
}

// The message menu and keyboard navigation can also request the full text.
export function expandChatWords(card) {
  const entry = previews.get(card);
  // New may reveal a previously hidden reply and open it in the same draw.
  if (entry && card.dataset.chatCap === 'measuring') card.dataset.chatCap = 'open';
  if (entry?.button && card.dataset.chatCap === 'closed') show(entry, true);
}

function present(entry, clipped) {
  const { card, words } = entry;
  if (!clipped) {
    if (entry.button && entry.button === card.ownerDocument.activeElement) card.focus({ preventScroll: true });
    entry.button?.remove();
    entry.button = null;
    if (card.dataset.chatCap !== 'fit') card.dataset.chatCap = 'fit';
    return;
  }
  if (entry.button) return;
  const button = entry.button = card.ownerDocument.createElement('button');
  button.type = 'button';
  button.className = 'chat-more';
  words.id ||= `chat-words-${++serial}`;
  button.setAttribute('aria-controls', words.id);
  button.onclick = event => {
    event.stopPropagation();
    show(entry, card.dataset.chatCap !== 'open');
  };
  show(entry, card.dataset.chatCap === 'open');
  card.insertBefore(button, words.nextSibling);
}

function measure(changes) {
  const results = [];
  for (const { target, contentRect } of changes) {
    const entry = previews.get(target.parentElement);
    if (entry?.words !== target || !contentRect.width) continue;
    // An already open bubble may fit after the reader widens the pane.
    const clipped = entry.card.dataset.chatCap === 'open'
      ? contentRect.height > Math.ceil(12 * parseFloat(target.ownerDocument.defaultView.getComputedStyle(target).lineHeight))
      : target.scrollHeight > Math.ceil(contentRect.height);
    results.push([entry, clipped]);
  }
  for (const [entry, clipped] of results) present(entry, clipped);
}

function revealFocus(event) {
  // Tab can move directly to an otherwise invisible link below the cut.
  const card = event.currentTarget.parentElement;
  if (card.dataset.chatCap !== 'fit' && event.target.matches(':focus-visible')) {
    expandChatWords(card);
    revealSelection(event.target);
  }
}

// A change to display rules or deleted text can change overflow without
// changing the size of the capped box. Rejoin the next batch in that case.
export function refreshChatWords(words) {
  const entry = previews.get(words.parentElement);
  if (entry?.words !== words) return;
  entry.observer.unobserve(words);
  entry.observer.observe(words);
}

export function watchChatWords(card, item) {
  const old = previews.get(card);
  if (old && item && old.words.parentElement === card && old.body === item.body) return;
  if (old) {
    old.observer.unobserve(old.words);
    old.words.removeEventListener('focusin', revealFocus);
    old.button?.remove();
    delete card.dataset.chatCap;
    previews.delete(card);
  }
  const doc = card.ownerDocument, Resize = doc.defaultView?.ResizeObserver;
  if (!item || !Resize) return;
  const words = card.querySelector(':scope > .message-preview');
  if (!words) return;
  let observer = observers.get(doc);
  if (!observer) {
    observer = new Resize(measure);
    observers.set(doc, observer);
  }
  previews.set(card, { card, words, observer, body: item.body });
  card.dataset.chatCap = 'measuring';
  words.addEventListener('focusin', revealFocus);
  observer.observe(words);
}
