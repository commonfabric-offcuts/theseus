// Loaded with message actions, after the first card paints. FeedPassages
// owns document listeners and observers, so reuse it across visits.
import { FeedPassages } from '../../web/feed-passages.mjs';
import { drawnText } from '../../web/message-format.mjs';

const pages = new WeakMap();
const inputs = 'input,textarea,select,[contenteditable],[role=textbox]';
const controls = inputs + ',button,a,[role=menu]';
function shared(doc) {
  if (!pages.has(doc)) {
    const state = {};
    state.light = new FeedPassages({
      doc, host: doc.body, lights: () => !!state.visit?.enabled(),
      entryOf: target => state.visit?.entry(target), wordsOf: words => words,
    });
    pages.set(doc, state);
  }
  return pages.get(doc);
}

export function sentenceLight(page, signal, room, current) {
  const doc = page.ownerDocument, root = doc.documentElement;
  const state = shared(doc), { light } = state;
  const enabled = () => current() && !root.hasAttribute('data-unlit') &&
    !doc.activeElement?.closest(inputs) && !page.hasAttribute('data-new-thread');
  function entry(target) {
    const words = target.closest?.('.message-words[data-designed-words]');
    if (!words || target.closest(controls + ',.message-picture,[hidden],[inert]')) return null;
    if (words.classList.contains('room-words')) return room().readerPassage?.words === words ? words : null;
    return !room().readerPassage && page.contains(words) && words.closest('#messages .message-card') ? words : null;
  }
  const visit = state.visit = { enabled, entry };
  const clear = () => { if (light.lit || light.pointer) light.clear(); };
  signal.addEventListener('abort', () => {
    if (state.visit !== visit) return;
    clear();
    delete state.visit;
  }, { once: true });
  root.addEventListener('readingchoice', clear, { signal });
  doc.addEventListener('close', clear, { capture: true, signal });
  doc.addEventListener('focusin', clear, { signal });
  function point(event) {
    if (event.buttons || event.pointerType === 'touch') return;
    const words = entry(event.target);
    if (!words) return clear();
    light.follow(words);
    light.point(event, words);
  }
  doc.addEventListener('pointermove', point, { signal });
  doc.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch' || !event.shiftKey) clear();
  }, { signal, capture: true });
  doc.addEventListener('pointerleave', clear, { signal });
  // Native selections and text fields keep their own Copy and Return.
  function chosen() {
    const lit = light.lit;
    if (!lit || !enabled() || !lit.words.isConnected || entry(lit.words) !== lit.words ||
        doc.getSelection()?.isCollapsed === false || drawnText(lit.words) !== lit.text) return;
    return lit.words;
  }
  doc.addEventListener('copy', event => {
    if (event.defaultPrevented || !event.clipboardData) return;
    const text = light.copied(chosen());
    if (!text) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
  }, { signal });
  doc.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.target.closest?.(controls) || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.repeat) return;
    const words = chosen(), excerpt = light.chosen(words)?.text.trimEnd();
    if (!excerpt) return;
    const view = room(), reader = view.readerPassage;
    const id = reader?.id ?? words.closest('.message-card').dataset.id;
    const item = view.messages()?.get(id);
    if (!item || item.whisper || item.withheld || item.removal || item.withdrawal ||
        item.revision !== Number(words.dataset.revision)) return;
    event.preventDefault();
    clear();
    if (reader) reader.quote(excerpt);
    else view.quote(item, excerpt);
  }, { signal, capture: true });
  return { clear, point };
}
