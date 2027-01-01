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
  const submenus = new Map();
  function build(groups) {
    const panel = make('div', 'menu-panel');
    const buttons = [];
    function add(row, { key, text, shortcut, disabled, submenu, back }) {
      const button = make('button', '', text);
      button.type = 'button';
      if (key) button.dataset.command = key;
      if (submenu) {
        submenus.set(button, { text, submenu });
        button.setAttribute('aria-haspopup', 'menu');
        button.setAttribute('aria-expanded', 'false');
      }
      if (submenu || back) {
        const hint = make('span', 'menu-next', back || '▸');
        hint.setAttribute('aria-hidden', 'true');
        button.append(hint);
      }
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
      if (section.childElementCount) panel.append(section);
    }
    return { panel, buttons };
  }
  const main = build(groups);
  menu.append(header, main.panel);
  let { buttons } = main, parent;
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
    if (submenus.has(button)) return enter(button);
    if (parent && button === buttons[0]) return back();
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
  // Keep the original buttons alive offscreen. A late Pin confirmation
  // still belongs to this thread while its second level is open.
  function show(view, name, selected) {
    menu.setAttribute('aria-label', name);
    menu.replaceChildren(header, view.panel);
    buttons = view.buttons;
    menu.scrollTop = 0;
    position();
    focus(selected);
  }
  function enter(button) {
    const { text, submenu } = submenus.get(button);
    const view = build([[{ text: 'Back', back: text }], ...submenu]);
    parent = button;
    parent.setAttribute('aria-expanded', 'true');
    show(view, text, view.buttons[1]);
  }
  function back() {
    const button = parent;
    parent = null;
    button.setAttribute('aria-expanded', 'false');
    show(main, label, button);
  }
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
      return parent ? back() : close(true);
    }
    if (event.metaKey && key === 'Enter') {
      const reply = buttons.find(b => b.dataset.command === 'reply');
      if (reply && !event.repeat) { event.preventDefault(); activate(reply); }
      return;
    }
    if (event.metaKey || event.altKey || event.ctrlKey) return;
    if (parent && key === 'ArrowLeft') {
      event.preventDefault();
      return back();
    }
    if (key === 'ArrowRight' && submenus.has(enabled[at])) {
      event.preventDefault();
      return activate(enabled[at]);
    }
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
  doc.addEventListener('wheel', outside, { signal, passive: true });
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
  function confirm(key, text) {
    const { buttons } = main;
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
  return { close, confirm, get open() { return !signal.aborted; }, current };
}
