import { caretRect } from './notebook-caret.mjs';
import { typingField } from './writing-input.mjs';

const CARD = '.message-card, .dossier-cover, .for-you-list-row';
const REST_MS = 500;
const reading = new WeakMap();

// Pointer events synthesized when the page scrolls keep their coordinates.
// Only a real move restarts the clock or takes the keyboard's selection.
export function watchReadingIntent(doc) {
  if (reading.has(doc) || !doc?.defaultView || !doc.addEventListener) return;
  const state = { pointer: null, settledAt: 0, keyboard: null, revision: 0 };
  reading.set(doc, state);
  const now = () => doc.defaultView.performance?.now() ?? Date.now();
  doc.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return;
    if (state.pointer?.x === event.clientX && state.pointer?.y === event.clientY) return;
    state.pointer = { x: event.clientX, y: event.clientY };
    state.settledAt = now() + REST_MS;
    state.keyboard = false;
    state.revision++;
  }, { passive: true, capture: true });
  doc.addEventListener('pointerout', event => {
    if (!event.relatedTarget && state.pointer) {
      state.pointer = null;
      state.revision++;
    }
  }, { passive: true, capture: true });
  doc.addEventListener('pointerdown', event => {
    state.pointer = event.pointerType === 'touch' ? null : { x: event.clientX, y: event.clientY };
    state.settledAt = now() + REST_MS;
    state.keyboard = false;
    state.revision++;
  }, { passive: true, capture: true });
  doc.addEventListener('wheel', () => {
    state.settledAt = now() + REST_MS;
    state.revision++;
  }, { passive: true, capture: true });
  doc.addEventListener('keydown', event => {
    if (event.isComposing || ['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) return;
    state.keyboard = true;
    state.revision++;
  }, true);
}

export function interactionTarget(scope, { writesHere = node => scope.contains(node), port = scope, lit = null } = {}) {
  const doc = scope?.ownerDocument, win = doc?.defaultView;
  if (!win || !scope.isConnected || scope.hidden) return null;
  const visible = node => {
    if (!node?.getBoundingClientRect) return false;
    const rect = port === doc.scrollingElement ? null : port?.getBoundingClientRect();
    const visual = win.visualViewport, offset = visual?.offsetTop ?? 0;
    const top = Math.max(offset, rect?.top ?? 0);
    const bottom = Math.min(offset + (visual?.height ?? win.innerHeight), rect?.bottom ?? Infinity);
    const bounds = node.getBoundingClientRect();
    return bounds.height > 0 && bounds.top < bottom && bounds.bottom > top;
  };
  const at = doc.activeElement;
  if (typingField(at) && writesHere(at) && visible(at)) return { node: at, writing: true };
  const find = node => {
    const card = (node?.nodeType === 3 ? node.parentElement : node)?.closest?.(CARD);
    return card && scope.contains(card) && visible(card) ? card : null;
  };
  const selection = doc.getSelection?.();
  let card = selection?.isCollapsed === false ? find(selection.focusNode) : null;
  const state = reading.get(doc);
  if (!card && (state?.keyboard ?? at?.matches?.(':focus-visible'))) card = find(at) ?? find(lit);
  if (!card && state?.pointer && !state.keyboard && (win.performance?.now() ?? Date.now()) >= state.settledAt)
    card = find(doc.elementFromPoint?.(state.pointer.x, state.pointer.y));
  return card ? { node: card, writing: false } : null;
}

export function captureInteraction(target) {
  if (!target) return null;
  const { node, writing } = target, doc = node.ownerDocument;
  const intent = reading.get(doc), revision = intent?.revision;
  const { value, selectionStart, selectionEnd, selectionDirection } = node;
  const selection = writing && node.isContentEditable ? doc.getSelection() : null;
  const focus = selection?.focusNode, offset = selection?.focusOffset;
  // A later image resize can retain this hold. A subsequent reading gesture
  // or an edit owns its own position and must not restore the older line.
  const current = () => intent?.revision === revision && (!writing || (
    doc.activeElement === node && node.value === value && node.selectionStart === selectionStart &&
    node.selectionEnd === selectionEnd && node.selectionDirection === selectionDirection &&
    (!selection || selection.focusNode === focus && selection.focusOffset === offset)));
  const position = () => {
    const bounds = node.getBoundingClientRect();
    if (!writing) return bounds.top;
    if (node.tagName === 'TEXTAREA' && Number.isInteger(node.selectionEnd)) return caretRect(node)?.top ?? bounds.top;
    if (node.isContentEditable) {
      const selection = node.ownerDocument.getSelection();
      if (node.contains(selection?.focusNode)) {
        const range = node.ownerDocument.createRange();
        range.setStart(selection.focusNode, selection.focusOffset);
        range.collapse(true);
        return range.getClientRects()[0]?.top ?? bounds.top;
      }
    }
    return bounds.top;
  };
  return { node, top: position(), position, current };
}

export function holdInteraction(port, target = interactionTarget(port)) {
  const place = captureInteraction(target);
  if (!place) return null;
  return () => {
    if (!port.contains(place.node) || !place.node.getClientRects().length) return false;
    const delta = place.position() - place.top;
    if (Math.abs(delta) >= 0.5) port.scrollTop += delta;
    return true;
  };
}
