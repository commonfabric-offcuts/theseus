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
