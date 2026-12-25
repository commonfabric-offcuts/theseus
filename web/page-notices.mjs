import { mountToast } from './toast-tray.mjs';

// A dismissal belongs to this page's notice node, including later paints of it.
// The shell replaces page nodes on navigation; moving the same host keeps it.
const notices = new WeakMap();

// Keep native script diagnostics in the console. Transport and Core
// refusals carry their own error objects and still reach the notice.
export function reportScriptFault(error) {
  if (!(error instanceof TypeError || error instanceof ReferenceError || error instanceof RangeError ||
      error instanceof SyntaxError || error instanceof URIError || error instanceof EvalError)) return false;
  console.error(error);
  return true;
}

export function finishPageNotice(notice, onClose) {
  if (!['page-notices', 'reader-updates'].includes(notice?.parentElement?.id)) return;
  let state = notices.get(notice);
  if (!state) { state = { closed: false }; notices.set(notice, state); }
  if (onClose) state.onClose = onClose;
  if (state.closed) { notice.hidden = true; return; }
  if (notice.hidden) return;
  if (!state.button) {
    const doc = notice.ownerDocument, button = doc.createElement('button');
    button.type = 'button'; button.className = 'page-notice-close';
    button.textContent = '×'; button.setAttribute('aria-label', 'Close notice');
    button.setAttribute('aria-label', 'Close notice');
    button.onclick = () => {
      const focused = doc.activeElement === button;
      state.closed = true; notice.hidden = true; state.onClose?.();
      const destination = notice.parentElement?.id === 'reader-updates' ? 'source-body' : 'main';
      if (focused) doc.getElementById(destination)?.focus({ preventScroll: true });
    };
    state.button = button;
  }
  if (!Array.from(notice.children).includes(state.button)) notice.append(state.button);
}

// Refusals keep their full, selectable words until dismissed. A retry can
// settle its own notice without claiming an unrelated failure or the banner.
export class PageToasts {
  constructor(doc) {
    this.doc = doc;
    this.rows = new Map();
  }
  textFor(owner) {
    return this.rows.get(owner)?.text;
  }
  show(words, { tone = 'trouble', owner = words } = {}) {
    this.rows.get(owner)?.dismiss();
    if (!words) return;
    const notice = this.doc.createElement('div'), text = this.doc.createElement('span');
    notice.className = 'release-toast page-toast';
    notice.setAttribute('role', 'status');
    text.textContent = words;
    notice.append(text);
    const row = { text };
    this.rows.set(owner, row);
    if (tone === 'trouble') {
      const close = this.doc.createElement('button');
      close.type = 'button';
      close.setAttribute('aria-label', 'Dismiss notice');
      close.textContent = '×';
      close.onclick = () => row.dismiss();
      notice.append(close);
    }
    row.dismiss = mountToast(this.doc, notice, {
      tone, duration: tone === 'trouble' ? undefined : 3500,
      removed: () => this.rows.delete(owner),
    }).dismiss;
  }
  dispose() {
    for (const row of this.rows.values()) row.dismiss();
  }
}
