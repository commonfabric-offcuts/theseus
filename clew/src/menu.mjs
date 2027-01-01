import { rails } from './menu-targets.mjs';

// No menu nodes, per-row listeners, or menu data until the user opens one.
// Each invocation owns its listeners and the identity it was opened on.
export function presentMenu({ anchor, label, excerpt, groups, choose, current, point, closed, restoreTo = anchor }) {
  const doc = anchor.ownerDocument, win = doc.defaultView;
  const make = (tag, className, text = '') => {
    const node = doc.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  };
  const controller = new AbortController(), { signal } = controller;
  const menu = make('div', 'clew-menu');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', label);
  const header = make('div', 'menu-caption');
  header.append(make('strong', '', label), make('span', '', excerpt));
  menu.append(header);
  const buttons = [];
  function add(row, { key, text, shortcut, disabled }) {
    const button = make('button', '', text);
    button.type = 'button';
    button.dataset.command = key;
    button.setAttribute('role', 'menuitem');
    button.tabIndex = -1;
    if (disabled) button.setAttribute('aria-disabled', 'true');
    buttons.push(button);
    if (shortcut) {
      const hint = make('span', 'menu-hint', shortcut);
      hint.setAttribute('aria-hidden', 'true');
      button.append(hint);
    }
    row.append(button);
  }
  for (const group of groups) {
    const section = make('div', 'menu-section');
    for (const entry of group) {
      if (!entry) continue;
      const row = make('div', entry.key === 'fold' ? 'menu-row fold-menu' : 'menu-row');
      if (entry.options) {
        row.classList.add('menu-choices');
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', entry.label);
        if (entry.label) row.append(make('span', 'menu-label', entry.label));
        for (const option of entry.options) add(row, option);
      } else add(row, entry);
      section.append(row);
    }
    if (section.childElementCount) menu.append(section);
  }
  if (!buttons.length) return;
  const close = (restore = false) => {
    if (signal.aborted) return;
    controller.abort();
    menu.remove();
    closed();
    anchor.removeAttribute('aria-expanded');
    if (restore && restoreTo.isConnected) restoreTo.focus({ preventScroll: true });
  };
  const activate = button => {
    if (!buttons.includes(button) || !current()) return close();
    if (button.hasAttribute('aria-disabled')) return;
    close(true);
    choose(button.dataset.command);
  };
  const focus = button => {
    for (const node of buttons) node.tabIndex = node === button ? 0 : -1;
    button.focus({ preventScroll: true });
    const bounds = menu.getBoundingClientRect(), rect = button.getBoundingClientRect();
    if (rect.bottom > bounds.bottom) menu.scrollTop += rect.bottom - bounds.bottom + 4;
    if (rect.top < bounds.top) menu.scrollTop -= bounds.top - rect.top + 4;
  };
  menu.addEventListener('click', event => {
    const button = event.target.closest('button:enabled');
    if (button) activate(button);
  });
  menu.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const enabled = buttons;
    const at = enabled.indexOf(doc.activeElement);
    const key = event.key;
    if (key === 'Tab') return close(true);
    if (key === 'Escape') {
      event.preventDefault();
      return close(true);
    }
    if (event.metaKey && key === 'Enter') {
      const reply = buttons.find(b => b.dataset.command === 'reply');
      if (reply && !event.repeat) { event.preventDefault(); activate(reply); }
      return;
    }
    if (event.metaKey || event.altKey || event.ctrlKey) return;
    const index = { Home: 0, End: enabled.length - 1, ArrowLeft: at - 1, ArrowUp: at - 1,
      ArrowRight: at + 1, ArrowDown: at + 1 }[key];
    if (Number.isInteger(index)) {
      event.preventDefault();
      focus(enabled[(index + enabled.length) % enabled.length]);
    }
  });
  const outside = event => { if (!menu.contains(event.target)) close(); };
  doc.addEventListener('pointerdown', outside, { signal, capture: true });
  doc.addEventListener('focusin', outside, { signal });
  win.addEventListener('resize', () => close(true), { signal });
  if (anchor.matches(rails)) {
    // Ignore wheel momentum against a stationary topic or thread.
    const origin = anchor.getBoundingClientRect();
    doc.addEventListener('scroll', event => {
      if (!event.target.contains(anchor)) return;
      const rect = anchor.getBoundingClientRect();
      if (rect.left !== origin.left || rect.top !== origin.top) close();
    }, { signal, capture: true });
  } else {
    // A focused message menu keeps earlier history expanded while the
    // reader scrolls. Preserve explicit wheel dismissal outside the menu.
    doc.addEventListener('wheel', outside, { signal, passive: true });
  }
  anchor.setAttribute('aria-expanded', 'true');
  const dialog = anchor.closest('dialog[open]');
  (dialog ?? doc.body).append(menu);
  dialog?.addEventListener('close', () => close(), { once: true, signal });
  function position() {
    if (win.matchMedia('(max-width: 760px)').matches) return;
    const rect = anchor.getBoundingClientRect();
    const left = point?.x ?? rect.right - menu.offsetWidth;
    const top = point?.y ?? rect.bottom;
    menu.style.left = Math.max(8, Math.min(left, win.innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(top, win.innerHeight - menu.offsetHeight - 8)) + 'px';
  }
  position();
  focus(buttons[0]);
  function unverified() {
    const note = make('div', 'menu-notice', 'Couldn’t verify changes. Reopen the menu to try again.');
    note.setAttribute('role', 'status');
    menu.prepend(note);
    position();
    if (doc.activeElement?.hasAttribute('aria-disabled')) focus(buttons.find(b => !b.hasAttribute('aria-disabled')));
  }
  function confirm(key, text) {
    const button = buttons.find(b => b.dataset.command === key);
    if (signal.aborted || !button) return;
    if (!text) {
      const at = buttons.indexOf(button), active = doc.activeElement === button;
      buttons.splice(at, 1);
      button.parentElement.remove();
      if (active) focus(buttons[at] ?? buttons[0]);
      return;
    }
    button.textContent = text;
    button.removeAttribute('aria-disabled');
  }
  return { close, confirm, unverified, signal, topic: !!anchor.dataset.topicId, get open() { return !signal.aborted; }, current };
}
