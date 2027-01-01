import { pencilShortcut } from '../../web/pencil-keys.mjs';

// This entry belongs to the existing visit. Never replace the journal,
// reader, scroll surface or an open thread list just to show preferences.
export function settingsPage(page, signal, session, outline, dismiss, restoreTab, cancelPendingSearch) {
  const doc = page.ownerDocument, win = doc.defaultView, history = win.history;
  const button = doc.getElementById('you'), host = doc.getElementById('settings');
  const phone = doc.querySelector('#phone-nav [aria-controls=topic-panel]');
  const list = doc.getElementById('all-threads'), forYou = doc.getElementById('for-you');
  let active, behind, restore, next, uncovered;
  function hide() {
    if (!active) return;
    cancelPendingSearch();
    active.stop?.();
    active = null;
    outline.close();
    doc.documentElement.classList.remove('show-settings');
    host.hidden = true;
    for (const node of uncovered) node.inert = true;
    host.replaceChildren();
    button.setAttribute('aria-expanded', 'false');
    button.removeAttribute('aria-busy');
    for (const node of behind) node.inert = false;
    const resume = next;
    next = null;
    if (!signal.aborted) {
      // On reload the covered tab was never mounted. Restore its history
      // entry before replaying a click in the thread column.
      restoreTab();
      if (Boolean(history.state?.clewThreads) !== !list.hidden) {
        list.dispatchEvent(new Event('restore'));
      } else {
        // The writer reveals its box on focus, even with preventScroll.
        // When the reader has moved away, return to the visible opener.
        const box = restore?.closest('.reply-box')?.getBoundingClientRect();
        const viewport = win.visualViewport, top = viewport?.offsetTop ?? 0;
        const fits = box?.height && box.top >= top && box.bottom <= top + (viewport?.height ?? win.innerHeight);
        const held = doc.querySelector('.held-back');
        const opener = button.getClientRects().length ? button : held?.getClientRects().length ? held : phone;
        (fits ? restore : opener).focus({ preventScroll: true });
      }
      resume?.();
    }
  }
  function close(then) {
    if (!active || next) return;
    next = then ?? (() => {});
    if (history.state?.clewSettings) history.back();
    else hide();
  }
  async function show(push) {
    if (active || signal.aborted || session.api.peopleChecking || page.hidden) return;
    cancelPendingSearch();
    dismiss();
    outline.close();
    const opening = active = {};
    if (push) {
      try { history.pushState({ ...history.state, clewSettings: true }, ''); }
      catch { /* The topic button and Escape still close the page. */ }
    }
    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-busy', 'true');
    uncovered = [host, forYou].filter(node => node.inert);
    for (const node of uncovered) node.inert = false;
    behind = [...page.children].filter(node => node.tagName !== 'HEADER' && node !== host &&
      !['phone-nav', 'for-you'].includes(node.id) && !node.inert);
    for (const node of behind) node.inert = true;
    try {
      const module = await import('./settings.mjs');
      if (active !== opening) return;
      await module.loadStyle();
      if (active !== opening) return;
      button.removeAttribute('aria-busy');
      doc.documentElement.classList.add('show-settings');
      opening.stop = module.renderSettings(host, session, () => close());
    } catch {
      if (active === opening) close(() => {
        doc.getElementById('reader-status').textContent = 'Couldn’t open Settings. Try again.';
      });
    }
  }
  // Capture the field before either the phone drawer or You takes focus.
  page.addEventListener('pointerdown', event => {
    if (!active && event.target.closest('#you, [aria-controls=topic-panel], .held-back')) {
      const field = doc.activeElement;
      if (!page.dataset.panel) restore = field.closest('#reply') ? field : null;
    }
  }, { capture: true, signal });
  button.addEventListener('click', () => active ? close() : show(true), { signal });
  page.addEventListener('click', event => {
    if (!active) return;
    const control = event.target.closest('[data-pins=large], .pin-row, #thread-heading button, #phone-nav [aria-controls=all-threads]');
    if (!control) return;
    event.preventDefault();
    event.stopPropagation();
    close(() => control.click());
  }, { capture: true, signal });
  doc.addEventListener('keydown', event => {
    if (!active || event.defaultPrevented || event.isComposing || page.dataset.panel ||
        doc.querySelector('dialog[open], .fold-menu:not([hidden])')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (pencilShortcut(event) === 'message' && !doc.getElementById('new-thread').hidden) {
      event.preventDefault();
      if (!event.repeat) close(() => doc.getElementById('new-thread').click());
    }
  }, { capture: true, signal });
  signal.addEventListener('abort', hide, { once: true });
  return () => {
    if (history.state?.clewSettings) void show(false);
    else if (active) hide();
    else return false;
    return true;
  };
}
