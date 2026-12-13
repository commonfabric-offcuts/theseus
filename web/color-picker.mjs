// The small picker that changes an agent's color for the reader: the
// palette's colors as swatches and the agent's own color, opened from the
// agent's name (docs/reading-colors.md, "Choosing an agent's color"). It is a
// non-modal popover: every swatch is a button reached by Tab or the arrow
// keys, Escape closes it and gives the focus back to the name, and a press
// outside it or a scroll of the page under it closes it. One is open at a time.
let open = null;

const element = (doc, tag, props = {}) => Object.assign(doc.createElement(tag), props);

function colorSwatch(doc, name, own, resetLabel) {
  if (name === null) return element(doc, 'button', {
    type: 'button', className: `swatch-default${own ? ' agent-' + own : ''}`, textContent: resetLabel,
  });
  const button = element(doc, 'button', { type: 'button', className: `swatch agent-${name}`, title: name });
  button.setAttribute('aria-label', name);
  button.append(element(doc, 'span', { className: 'swatch-tag' }), element(doc, 'span', { className: 'swatch-name', textContent: name }));
  return button;
}

async function saveColor(choose, color) {
  try { return await choose(color); }
  catch {
    return { error: { message: 'Connection interrupted; whether the color was saved is unknown. Press again to send the same request.' } };
  }
}

const colorRefused = receipt => receipt?.error?.message ?? 'The color was not confirmed. Press again to send the same request.';

// The menu's single keyboard stop is its checked radio, or the radio being
// explored. Left and Right move the focus; the button's native click chooses.
export function menuColorSwatches({ palette, chosen, own, resetLabel, choose, load, listen }, doc, canPress) {
  const root = element(doc, 'div', { className: 'menu-colour' });
  const group = element(doc, 'div', { className: 'menu-colour-swatches' });
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', 'Colour');
  const notice = element(doc, 'p', { className: 'menu-colour-notice', hidden: true });
  notice.setAttribute('role', 'status');
  root.append(group, notice);

  const buttons = new Map();
  let busy = false, closed = false;
  const focusTarget = () => group.contains(doc.activeElement) ? doc.activeElement : buttons.get(chosen());
  const paint = () => {
    const selected = chosen(), target = focusTarget();
    for (const [color, button] of buttons) {
      button.setAttribute('aria-checked', String(color === selected));
      button.tabIndex = button === target ? 0 : -1;
    }
  };
  const report = words => { Object.assign(notice, { textContent: words, hidden: !words }); };
  const fill = names => {
    if (closed) return;
    for (const name of [...names, null]) {
      const button = colorSwatch(doc, name, own, resetLabel);
      if (name === null) {
        button.replaceChildren(element(doc, 'span', { className: 'swatch-tag' }));
        button.title = resetLabel;
        button.setAttribute('aria-label', resetLabel);
      }
      button.setAttribute('role', 'radio');
      button.onclick = async event => {
        if (busy || closed || !canPress(button, event)) return;
        busy = true;
        report('');
        const receipt = await saveColor(choose, name);
        busy = false;
        if (closed) return;
        paint();
        if (receipt?.status !== 'committed') report(colorRefused(receipt));
      };
      buttons.set(name, button);
      group.append(button);
    }
    report('');
    paint();
  };
  group.addEventListener('focusin', paint);
  group.addEventListener('keydown', event => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const radios = [...buttons.values()], at = radios.indexOf(doc.activeElement);
    if (at < 0) return;
    event.preventDefault();
    event.stopPropagation();
    radios[(at + step + radios.length) % radios.length].focus({ preventScroll: true });
  });

  const forget = listen(paint);
  const names = palette();
  if (names) fill(names);
  else {
    report('Loading colours…');
    load().then(() => fill(palette() ?? []), () => {
      if (!closed) report('The colours could not be read. Reopen the menu to try again.');
    });
  }
  return { root, focusTarget, close() { closed = true; forget(); } };
}

// anchor: the name that opened it; back: what takes the focus when it closes
// by Escape or a choice (the anchor, or the card a name sits in). choose(color)
// sends the choice (a palette name, or null for the agent's own) and answers
// the receipt; the picker closes when it is committed and says why when not.
export function openColorPicker({ anchor, back = anchor, agent, palette, chosen, own, choose, resetLabel = `Default (${own})`, doc = globalThis.document, win = globalThis }) {
  if (open?.anchor === anchor) { open.close(true); return null; }
  open?.close(false);
  const root = element(doc, 'div', { className: 'color-picker' });
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', `Color for ${agent}`);
  const title = element(doc, 'p', { className: 'color-picker-title', textContent: `Color for ${agent}` });
  const swatches = element(doc, 'div', { className: 'color-picker-swatches' });
  swatches.setAttribute('role', 'group'); swatches.setAttribute('aria-label', 'Colors');
  const notice = element(doc, 'p', { className: 'notice', hidden: true });
  notice.setAttribute('role', 'status');
  const buttons = [];
  const press = (button, color) => {
    button.onclick = async () => {
      if (picker.busy) return;
      picker.busy = true; notice.hidden = true;
      const receipt = await saveColor(choose, color);
      picker.busy = false;
      if (receipt?.status === 'committed') { picker.close(true); return; }
      Object.assign(notice, { textContent: colorRefused(receipt), hidden: false });
    };
    buttons.push(button);
  };
  for (const name of palette) {
    const swatch = colorSwatch(doc, name, own, resetLabel);
    swatch.setAttribute('aria-pressed', String(chosen === name));
    press(swatch, name); swatches.append(swatch);
  }
  const reset = colorSwatch(doc, null, own, resetLabel);
  reset.setAttribute('aria-pressed', String(chosen === null));
  press(reset, null);
  root.append(title, swatches, reset, notice);

  const keys = event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation?.(); picker.close(true); return; }
    const at = buttons.indexOf(doc.activeElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: -Infinity, End: Infinity }[event.key];
    const tab = event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : 0;
    if (step === undefined && !tab) return;
    // The picker keeps the focus while it is open: Tab and the arrows go round it.
    if (tab && at !== (tab > 0 ? buttons.length - 1 : 0) && at >= 0) return;
    event.preventDefault();
    const move = step ?? tab, next = move === -Infinity ? 0 : move === Infinity ? buttons.length - 1
      : ((at < 0 ? 0 : at) + move + buttons.length) % buttons.length;
    buttons[next].focus({ preventScroll: true });
  };
  const outside = event => { if (!root.contains(event.target) && !anchor.contains(event.target)) picker.close(false); };
  // It is placed once, fixed to the window: when a scroll moves its name away
  // (or the name is gone), it closes, giving the focus back if it held it. A
  // scroll that leaves the name where it was, such as the page holding its
  // place while a message arrives above, or one inside the picker, keeps it.
  const scrolled = event => {
    if (root.contains(event.target)) return;
    const now = anchor.isConnected === false ? null : anchor.getBoundingClientRect();
    // Holding a place scrolls by whole pixels, so the name can land a fraction off.
    if (now && Math.abs(now.top - box.top) < 1 && Math.abs(now.left - box.left) < 1) return;
    picker.close(root.contains(doc.activeElement));
  };
  root.addEventListener('keydown', keys);
  doc.addEventListener('pointerdown', outside, true);
  doc.addEventListener('scroll', scrolled, true);
  const picker = { anchor, root, busy: false, close(restore) {
    doc.removeEventListener('pointerdown', outside, true);
    doc.removeEventListener('scroll', scrolled, true);
    root.remove();
    if (open === picker) open = null;
    if (restore && back.isConnected !== false) back.focus();
  } };
  open = picker;
  // Inside the Reader's dialog it belongs to the dialog's layer; elsewhere, to the page.
  (anchor.closest?.('dialog[open]') ?? doc.body).append(root);
  // Just below the name, or above it when the window has no room below.
  const box = anchor.getBoundingClientRect(), width = root.offsetWidth || 0, height = root.offsetHeight || 0;
  const below = box.bottom + 4, above = box.top - 4 - height;
  const top = below + height + 8 <= (win.innerHeight ?? Infinity) || above < 8 ? below : above;
  Object.assign(root.style, { position: 'fixed', top: `${Math.round(top)}px`,
    left: `${Math.max(8, Math.min(Math.round(box.left), (win.innerWidth ?? 0) - width - 8))}px` });
  // Focusing it must not scroll the page, or it would close itself.
  (buttons.find(button => button.getAttribute('aria-pressed') === 'true') ?? buttons[0]).focus({ preventScroll: true });
  return picker;
}
