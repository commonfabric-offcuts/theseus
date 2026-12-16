import { feedFence, pairFeedFence } from './feed-fence-copy.mjs';
// Reading controls have no DOM text: native selection, Reader quotations and
// Notebook click-to-edit mapping must see only the author's words.
import { listen, shell } from './in-place-navigation.mjs';
import { typingField } from './writing-input.mjs';

const documents = new WeakMap();
const COPY = 'M8 8h12v12H8z M16 8V4H4v12h4';
const DONE = 'M5 12l4 4L19 6';
const FAILED = 'M12 4v10 M12 18v2';

function chipCaret(doc, code, { clientX, clientY }) {
  const caret = doc.caretPositionFromPoint?.(clientX, clientY);
  const range = caret ? null : doc.caretRangeFromPoint?.(clientX, clientY);
  const node = caret?.offsetNode ?? range?.startContainer;
  const offset = caret?.offset ?? range?.startOffset;
  return node?.nodeType === 3 && code.contains(node) ? { node, offset } : null;
}

function stateOf(doc) {
  let state = documents.get(doc);
  if (state) return state;
  state = { held: null, paints: new Map(), serial: 0, release: 0 };
  documents.set(doc, state);
  const clearNotice = () => {
    state.feedback?.remove(); state.feedback = null; state.feedbackFence = null;
    state.moveBadge = null;
    if (!state.notice) return;
    state.notice.classList.add('sr-only');
    state.notice.textContent = '';
    state.notice = null;
  };
  state.clearNotice = clearNotice;
  const dismissAfterTouch = () => {
    if (state.dismissAfterTouch && state.notice === state.dismissAfterTouch) clearNotice();
    state.dismissAfterTouch = null;
  };
  const flush = () => {
    state.held = null;
    const paints = [...state.paints]; state.paints.clear();
    for (const [host, paint] of paints) if (host.isConnected) paint();
  };
  const add = (target, name, fn, options) => {
    if (typeof EventTarget === 'function' && target instanceof EventTarget) listen(target, name, fn, options);
  };
  shell.follow({ begin() { ++state.release; state.held = null; state.inlinePress = null; state.paints.clear(); ++state.serial; clearNotice(); } });
  const release = afterClick => {
    if (!state.held) return;
    const revision = ++state.release;
    if (!afterClick) { flush(); return; }
    // pointerup/keyup's native click runs before the next message task.
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close(); channel.port2.close();
      if (state.release === revision) flush();
    };
    channel.port2.postMessage(null);
  };
  add(doc, 'pointerdown', event => {
    state.dismissAfterTouch = null;
    const button = event.target.closest?.('.fence-copy, .inline-code-copy');
    const code = !button && event.target.closest?.('.inline-code-click');
    if (event.isPrimary) {
      const linkedMouse = event.pointerType === 'mouse' && code && code.closest('a[href]') &&
        !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      state.inlinePress = code && event.button === 0 ? { code, id: event.pointerId, x: event.clientX, y: event.clientY,
        dragged: false, anchor: linkedMouse ? chipCaret(doc, code, event) : null } : null;
    }
    // Removing an inline message here would move the words under a finger
    // before the browser selects them on a long press.
    if (!button && !state.feedbackFence?.contains(event.target)) {
      const card = state.feedbackFence?.closest('.message-card');
      if (card?.contains(event.target) && event.pointerType === 'touch') {
        // Let the native click or context menu choose its target before the
        // inline notice is removed and the words move.
        state.dismissAfterTouch = state.notice;
      } else clearNotice();
    }
    if (button && event.isPrimary && event.button === 0) {
      ++state.release; state.held = { button, pointer: event.pointerId };
    }
  }, true);
  const inlineTravel = event => {
    const press = state.inlinePress;
    if (!press || press.id !== event.pointerId || Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 4) return;
    press.dragged = true;
    // WebKit may leave a drag from inside an active link unselected.
    if (!press.anchor?.node.isConnected || event.buttons !== 1) return;
    const selection = doc.getSelection();
    if (!selection?.setBaseAndExtent || (!selection.isCollapsed && !press.selecting)) return;
    const focus = chipCaret(doc, press.code, event);
    if (!focus) return;
    press.selecting = true;
    selection.setBaseAndExtent(press.anchor.node, press.anchor.offset, focus.node, focus.offset);
  };
  add(doc, 'pointermove', inlineTravel, { capture: true, passive: true });
  add(doc, 'pointerup', event => {
    inlineTravel(event);
    if (state.held?.pointer === event.pointerId) release(true);
  }, true);
  add(doc, 'pointercancel', event => {
    if (state.inlinePress?.id === event.pointerId) state.inlinePress.dragged = true;
    if (state.held?.pointer === event.pointerId) release(false);
  }, true);
  add(doc, 'keydown', event => {
    const button = event.target.closest?.('.fence-copy, .inline-code-copy');
    if (button && event.key === ' ' && !event.repeat) {
      ++state.release; state.held = { button, space: true };
    }
  }, true);
  add(doc, 'keyup', event => { if (state.held?.space && event.key === ' ') release(true); }, true);
  add(doc, 'focusout', event => { if (state.held?.space && event.target === state.held.button) release(false); }, true);
  add(doc, 'input', event => { if (state.notice && typingField(event.target)) clearNotice(); }, true);
  add(doc, 'click', dismissAfterTouch);
  add(doc, 'contextmenu', () => release(false), true);
  add(doc, 'contextmenu', dismissAfterTouch);
  add(doc, 'scroll', () => state.moveBadge?.(), { capture: true, passive: true });
  add(doc.defaultView, 'resize', () => state.moveBadge?.());
  add(doc.defaultView, 'blur', () => release(false));
  return state;
}

// Destructive redraws wait only when they would remove a pressed Copy control.
// Latest paint per host wins. This never defers the clipboard call itself.
export function deferFencePaint(host, paint) {
  const state = documents.get(host.ownerDocument);
  if (!state?.held || !host.contains?.(feedFence(state.held.button) ?? state.held.button)) return false;
  state.paints.set(host, paint);
  return true;
}

function copyButton(doc, className) {
  const button = doc.createElement('button');
  button.type = 'button'; button.className = className;
  button.setAttribute('aria-label', 'Copy');
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', COPY); svg.append(path); button.append(svg);
  button.addEventListener('pointerdown', event => event.stopPropagation());
  // Keep native text selection and a phone's writing focus. Cancelling
  // pointerdown instead would suppress WebKit's tap-generated click.
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('keydown', event => {
    if (!['Enter', ' '].includes(event.key) || event.metaKey || event.ctrlKey || event.altKey) return;
    event.stopPropagation();
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  });
  button.addEventListener('keyup', event => { if (['Enter', ' '].includes(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) event.stopPropagation(); });
  return { button, path };
}

function writeCode(doc, text) {
  // Keep the native clipboard call inside the gesture.
  try { return Promise.resolve(doc.defaultView.navigator.clipboard.writeText(text)); }
  catch (failure) { return Promise.reject(failure); }
}

function copyNotice(doc, target, state) {
  const root = target.closest('.reading-pane, dialog') ?? doc.body;
  let notice = root.querySelector(':scope > .fence-copy-announcement');
  if (!notice) {
    notice = doc.createElement('span'); notice.className = 'sr-only fence-copy-announcement';
    notice.setAttribute('role', 'status'); notice.setAttribute('aria-live', 'polite');
    root.append(notice);
  }
  state.clearNotice();
  state.notice = notice;
  return notice;
}

function inlineBadge(code, notice, state) {
  const doc = code.ownerDocument, win = doc.defaultView;
  const badge = doc.createElement('span');
  badge.className = 'inline-code-badge';
  badge.setAttribute('aria-hidden', 'true');
  badge.textContent = '✓ Copied';
  notice.parentElement.append(badge);
  state.feedback = badge;
  state.moveBadge = () => {
    const preview = code.closest('.message-preview');
    const clip = preview && win.getComputedStyle(preview).overflowY !== 'visible' ? preview.getBoundingClientRect() : null;
    const top = Math.max(0, clip?.top ?? 0), bottom = Math.min(win.innerHeight, clip?.bottom ?? win.innerHeight);
    const chip = [...code.getClientRects()].find(rect => rect.bottom > top && rect.top < bottom);
    badge.hidden = !chip;
    if (!chip) return;
    badge.style.left = Math.max(0, Math.min(chip.left, win.innerWidth - badge.offsetWidth)) + 'px';
    badge.style.top = Math.max(badge.offsetHeight, chip.top - 3) + 'px';
  };
  state.moveBadge();
  return badge;
}

export function fenceCopyButton(doc, text) {
  const state = stateOf(doc), { button, path } = copyButton(doc, 'fence-copy');
  button.dataset.label = 'Copy';
  let attempt = 0;
  button.addEventListener('click', event => {
    event.preventDefault(); event.stopPropagation();
    if (button.isContentEditable) return;
    const current = ++attempt, serial = ++state.serial;
    const writing = writeCode(doc, text);
    button.dataset.label = 'Copying…'; path.setAttribute('d', COPY);
    const pane = button.closest('.reading-pane');
    const anchor = feedFence(button);
    (anchor ?? button).dispatchEvent(new CustomEvent('code-copy', { bubbles: true }));
    const fence = !pane && (anchor ?? button.closest('.md-fence'));
    const notice = copyNotice(doc, button, state);
    // The status is mounted empty before a result arrives; a fresh result is
    // announced even when the previous press also succeeded.

    const finish = copied => {
      if (attempt !== current || !button.isConnected) return;
      let words = 'Copied fenced text.';
      if (!copied) words = anchor
        ? 'Could not copy. Open the message, select the text, and use Copy.'
        : 'Could not copy. Select the text and use Copy.';
      button.dataset.label = copied ? 'Copied' : 'Copy failed';
      path.setAttribute('d', copied ? DONE : FAILED);
      if (state.serial !== serial || state.notice !== notice) return;
      notice.classList.toggle('sr-only', copied || Boolean(fence));
      notice.textContent = words;
      if (!copied && fence) {
        // The live region carries the accessible words. Its visible counterpart
        // has no text nodes, so authored text and Notebook caret offsets stay exact.
        const feedback = doc.createElement('span');
        feedback.className = 'fence-copy-announcement';
        feedback.setAttribute('aria-hidden', 'true');
        feedback.dataset.feedback = words;
        state.feedback = feedback;
        state.feedbackFence = fence;
        fence.append(feedback);
        feedback.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      }
    };
    writing.then(() => finish(true), () => finish(false));
  });
  return button;
}

export function wireInlineCode(doc, code, { editable, external }) {
  const text = code.textContent;
  if (!text) return;
  const state = stateOf(doc);
  let timer;
  const copy = () => {
    const serial = ++state.serial, writing = writeCode(doc, text);
    code.dispatchEvent(new CustomEvent('code-copy', { bubbles: true }));
    const notice = copyNotice(doc, code, state);
    delete code.dataset.copied;
    writing.then(() => {
      if (state.serial !== serial || state.notice !== notice || !code.isConnected) return;
      code.dataset.copied = '';
      notice.textContent = 'Copied';
      const badge = inlineBadge(code, notice, state);
      doc.defaultView.clearTimeout(timer);
      timer = doc.defaultView.setTimeout(() => {
        delete code.dataset.copied;
        badge.remove();
        if (state.feedback === badge) { state.feedback = null; state.moveBadge = null; }
      }, 1200);
    }, () => {
      if (state.serial === serial && state.notice === notice) {
        notice.classList.remove('sr-only');
        notice.textContent = 'Could not copy. Select the text and use Copy.';
      }
    });
  };
  if (!editable) {
    code.classList.add('inline-code-click');
    code.addEventListener('click', event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const press = state.inlinePress;
      event.preventDefault();
      event.stopPropagation();
      if ((press?.code === code && press.dragged) || doc.getSelection()?.isCollapsed === false) return;
      copy();
    });
  }
  const { button } = copyButton(doc, 'inline-code-copy');
  code.classList.toggle('inline-code-editable', editable);
  if (editable) button.dataset.editable = '';
  button.addEventListener('click', event => {
    event.preventDefault();
    event.stopPropagation();
    copy();
  });
  if (external) pairFeedFence(code, button);
  else return button;
}
