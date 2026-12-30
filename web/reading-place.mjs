import { onLayout } from './after-paint.mjs';

// Per browser entry. Persist only identifiers and geometry, never text, DOM
// paths, selections or drafts. The existing topic preference owns ordinary
// visits through the outline, which can have the very same URL as a return.
const message = id => typeof id === 'string' && /^m-[a-f0-9]{32}$/.test(id);
const neighbors = ids => Array.isArray(ids) && ids.length <= 2 && ids.every(message);

export function savedReading(state, scope) {
  const ref = state?.aimReading;
  if (!ref || ref.topic !== scope.topic || ref.instance !== scope.instance || ref.actor !== scope.actor ||
      ref.single !== scope.single || typeof ref.followLatest !== 'boolean') return null;
  if (!message(ref.root) || !message(ref.id) || !Number.isFinite(ref.offset) ||
      !(ref.text === null || Number.isSafeInteger(ref.text) && ref.text >= 0) ||
      !neighbors(ref.after) || !neighbors(ref.before) || !neighbors(ref.adjacent)) return null;
  return ref;
}

const rootOf = section => section.dataset.dossier || section.dataset.stack;
const visible = node => node && node.getClientRects().length && node.getBoundingClientRect().height > 0;

// One character in the preview's text stream survives wrapping, nested markup
// and replacement of its text nodes. Reading a Range never changes Selection.
function lineAt(preview, at, y) {
  if (!preview) return null;
  const doc = preview.ownerDocument, walker = doc.createTreeWalker(preview, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let offset = 0, last = null;
  for (let node; (node = walker.nextNode()); offset += node.length) {
    if (at != null && offset + node.length <= at) continue;
    if (at != null && at < offset) return null;
    range.selectNodeContents(node);
    const rects = range.getClientRects();
    if (!rects.length) continue;
    let char = at == null ? 0 : at - offset;
    if (at == null) {
      if (!node.data.trim()) continue;
      last = { text: offset + node.length - 1, offset: rects[rects.length - 1].top };
      if (rects[rects.length - 1].bottom < y) continue;
      // Find the line crossing the reading point without scanning characters.
      let end = node.length - 1;
      while (char < end) {
        const mid = (char + end) >>> 1;
        range.setStart(node, mid);
        range.setEnd(node, mid + 1);
        if (range.getBoundingClientRect().bottom < y) char = mid + 1;
        else end = mid;
      }
    }
    range.setStart(node, char);
    range.setEnd(node, char + 1);
    const rect = range.getClientRects()[0];
    if (rect?.height) return { text: offset + char, offset: rect.top };
    break;
  }
  return last;
}

function nearest(nodes, top, bottom) {
  const middle = (top + bottom) / 2;
  let best, distance = Infinity;
  for (const node of nodes) {
    const box = node.getBoundingClientRect();
    if (!box.height || box.bottom <= top || box.top >= bottom) continue;
    const gap = Math.max(box.top - middle, middle - box.bottom, 0);
    if (gap < distance) { best = node; distance = gap; }
    if (!distance) break;
  }
  return best;
}

const cardsOf = section => [...section.querySelectorAll('.message-card[data-id]')]
  .filter(card => card.closest('.reply-stack') === section);
const previewOf = card => card.querySelector(':scope > .message-preview');

export function captureReading(list, scope, top, bottom, followLatest, target = null) {
  const sections = [...list.querySelectorAll(':scope > .reply-stack[data-stack]')];
  const section = target?.closest('.reply-stack') ?? nearest(sections, top, bottom);
  if (!section) return null;
  const cards = cardsOf(section);
  const card = target ?? nearest(cards, top, bottom);
  const root = rootOf(section), index = cards.indexOf(card), n = sections.indexOf(section);
  if (!message(root) || index < 0 || n < 0 || !visible(card)) return null;
  const preview = previewOf(card);
  const point = lineAt(preview, null, (top + bottom) / 2);
  const ids = rows => rows.map(node => node.dataset.id).filter(message);
  return { ...scope, root, id: card.dataset.id, followLatest,
    ...(point ?? { text: null, offset: card.getBoundingClientRect().top }),
    after: ids(cards.slice(index + 1, index + 3)), before: ids(cards.slice(Math.max(0, index - 2), index).reverse()),
    adjacent: [sections[n + 1], sections[n - 1]].filter(Boolean).map(rootOf).filter(message) };
}

// A folded message stays folded. A removed one yields to the nearest
// surviving successor, then predecessor, in the saved order. Never infer a
// message from a wait count, label, or the current ordinal of a card.
export async function readingDestination(ref, { current, section, lookup, load }) {
  if (!current()) return null;
  if (!section(ref.root)) await load(ref.root);
  if (!current()) return null;
  const dossier = section(ref.root);
  if (dossier) {
    for (const id of [ref.id, ...ref.after, ...ref.before]) {
      if (!lookup(id)) await load(ref.root, id);
      if (!current()) return null;
      const item = lookup(id);
      if (item?.stack_position?.root_id === ref.root && item.topic_id === ref.topic &&
          !item.withheld && !item.removal && !item.withdrawal) return { root: ref.root, id };
    }
    return { root: ref.root };
  }
  for (const root of ref.adjacent) {
    if (!section(root)) await load(root);
    if (!current()) return null;
    if (section(root)) return { root };
  }
  return null;
}

export function readingLine(section, ref, id, top, bottom) {
  if (!section) return null;
  const card = id && cardsOf(section).find(node => node.dataset.id === id);
  const heading = section.querySelector('.stack-head');
  const anchor = visible(card) && card.dataset.folded !== 'true' ? card : visible(heading) ? heading : section;
  const point = anchor === card && id === ref.id && ref.text != null && lineAt(previewOf(card), ref.text);
  const position = point ? point.offset : anchor.getBoundingClientRect().top;
  const desired = Math.max(top, Math.min(ref.offset, bottom - 24));
  return { anchor, top: desired - (position - anchor.getBoundingClientRect().top) };
}

// A refill can finish in a background tab. Keep just the resolved target,
// never a second request. A page exit or a new gesture retires this return.
export async function placeReading(win, current, prepare, land) {
  const doc = win.document;
  while (current()) {
    if (doc.visibilityState !== 'visible') {
      const resumed = await new Promise(resolve => {
        const done = event => {
          doc.removeEventListener('visibilitychange', done);
          win.removeEventListener('pagehide', done);
          resolve(event.type === 'visibilitychange');
        };
        doc.addEventListener('visibilitychange', done);
        win.addEventListener('pagehide', done);
      });
      if (!resumed) return;
      continue;
    }
    prepare();
    await new Promise(resolve => onLayout(win, resolve));
    // Visibility can change again between preparing Chat and layout.
    if (doc.visibilityState !== 'visible') continue;
    if (current()) land();
    return;
  }
}

// Replacing state on every scroll can exhaust the browser's history write
// budget. Flush a pending measurement before a click, key or document exit.
// In-place navigation pushes/pops *before* retiring the old page.
export function trackReading(win, capture) {
  const { history } = win;
  let timer, entry, moved = false;
  const flush = event => {
    if (!timer) return;
    win.clearTimeout(timer);
    timer = null;
    // Revealing a phone drawer control can move the document to the
    // header before the press. It is not a new reading position.
    if (history.state?.aimPlace !== entry || event?.target?.closest?.('#rail-open, [data-opens-rail]')) return;
    const ref = capture();
    if (ref === undefined) return;
    try { history.replaceState({ ...history.state, aimReading: ref }, ''); }
    catch { /* Retain ordinary topic navigation if history is unavailable. */ }
  };
  const later = () => {
    moved = true;
    // The same app can serve several history entries through tab changes.
    entry = history.state?.aimPlace;
    win.clearTimeout(timer);
    timer = win.setTimeout(flush, 90);
  };
  win.addEventListener('scroll', later, { passive: true });
  for (const type of ['pointerdown', 'keydown']) win.addEventListener(type, flush, true);
  win.addEventListener('pagehide', () => {
    flush();
    win.removeEventListener('scroll', later);
    for (const type of ['pointerdown', 'keydown']) win.removeEventListener(type, flush, true);
  }, { once: true });
  return () => moved;
}
