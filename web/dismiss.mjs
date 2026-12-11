// A modal pop-up closes when the person clicks or taps outside it, on its
// backdrop (docs/links.md, "Clicking outside a pop-up"). close is the same
// close its × and Escape use, so whatever that close keeps, waits for or
// refuses, an outside click keeps, waits for or refuses too.
//
// Only a press that starts and ends outside counts: a drag or selection that
// starts in the pop-up and is let go outside is not a click outside, nor is a
// press that starts outside and ends inside. A press that closes a smaller
// pop-up open inside it (an element with role="dialog") closes only that one.
// win is the page's window, where the press is seen first.
const outside = (dialog, event) => {
  const box = dialog.getBoundingClientRect();
  return event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom;
};

export function closeOnOutsideClick(dialog, close, win = globalThis) {
  let pressed = false;
  // Seen on the way down, before a smaller pop-up's own outside press removes it.
  const down = event => {
    pressed = dialog.open && event.target === dialog && event.button === 0 && event.isPrimary !== false &&
      outside(dialog, event) && !dialog.querySelector('[role="dialog"]:not([hidden])');
  };
  const click = event => {
    const started = pressed; pressed = false;
    if (started && dialog.open && event.target === dialog && outside(dialog, event)) close();
  };
  win.addEventListener('pointerdown', down, true);
  dialog.addEventListener('click', click);
  return () => {
    win.removeEventListener('pointerdown', down, true);
    dialog.removeEventListener('click', click);
  };
}

// A nonmodal field/popover closes only after both ends of a primary press
// are outside it. A drag's common-ancestor click and touch capture are not
// evidence of an outside release. Closing preserves the outside control.
export function closeOnOutsidePress({ doc, inside, isOpen, close }) {
  let press = null;
  const listeners = {
    pointerdown: event => {
      press = isOpen() && event.button === 0 && event.isPrimary !== false && !inside(event.target)
        ? { pointerId: event.pointerId, releasedOutside: false } : null;
    },
    pointerup: event => {
      if (press && event.pointerId === press.pointerId)
        press.releasedOutside = !inside(doc.elementFromPoint(event.clientX, event.clientY));
    },
    pointercancel: event => { if (event.pointerId === press?.pointerId) press = null; },
    click: event => {
      const outside = press?.releasedOutside === true; press = null;
      if (outside && isOpen() && !inside(event.target)) close();
    },
  };
  for (const [name, handler] of Object.entries(listeners)) doc.addEventListener(name, handler, true);
  return () => { for (const [name, handler] of Object.entries(listeners)) doc.removeEventListener(name, handler, true); };
}

// Menus and cards that own a dismissal consume the press and its native click.
// Keep the click guard after removal, since the browser may target the page
// that was underneath the popover. A new press starts a new interaction.
const popovers = new WeakMap();

// Prevent the browser from counting a consumed click toward a double-click
// on the page. The next physical click can still activate the control once.
function consumeDoubleClick(target) {
  const nextClick = event => {
    if (event.detail === 0) return;
    if (event.detail !== 2) clear();
    else {
      target.removeEventListener('click', nextClick, true);
      target.addEventListener('pointerdown', clear, true);
    }
  };
  const doubleClick = event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    clear();
  };
  function clear() {
    target.removeEventListener('click', nextClick, true);
    target.removeEventListener('pointerdown', clear, true);
    target.removeEventListener('dblclick', doubleClick, true);
  }
  target.addEventListener('click', nextClick, true);
  target.addEventListener('dblclick', doubleClick, true);
}

function consumeClick(doc, press) {
  const target = doc.defaultView?.addEventListener ? doc.defaultView : doc;
  const samePointer = event => event.pointerId == null || event.pointerId === press.pointerId;
  let context = false;
  const click = event => {
    if (!samePointer(event)) return;
    if (event.type === 'contextmenu') context = true;
    else {
      // WebKit can follow a context menu with a primary click from the same press.
      const followsContext = context && event.type === 'click' && event.button === 0;
      if (event.detail === 0 || event.button !== press.button && !followsContext) return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'click') {
      clear();
      if (event.button === 0) consumeDoubleClick(target);
    }
  };
  const canceled = event => { if (samePointer(event)) clear(); };
  const nextPress = event => { if (event.isPrimary !== false) clear(); };
  const blurred = event => { if (event.target === target) clear(); };
  const listeners = { click, auxclick: click, contextmenu: click, pointercancel: canceled, pointerdown: nextPress, blur: blurred };
  function clear() {
    for (const [name, handler] of Object.entries(listeners)) target.removeEventListener(name, handler, true);
  }
  for (const [name, handler] of Object.entries(listeners)) target.addEventListener(name, handler, true);
}

export function dismissPopoverOnPress(doc, root, inside, close, canEscape = () => true) {
  let stack = popovers.get(doc);
  if (!stack) popovers.set(doc, stack = []);
  const canDismiss = target => {
    if (stack.at(-1) !== outside) return false;
    const dialog = target?.closest?.('dialog[open]');
    if (dialog?.matches(':modal')) return dialog.contains(root);
    // Native dialogs can intercept the interaction even when focus fell back
    // to the document. A popover behind one must leave that dialog in control.
    return Array.from(doc.querySelectorAll('dialog:modal')).every(modal => modal.contains(root));
  };
  const outside = event => {
    if (event.isPrimary === false || inside(event.target) || !canDismiss(event.target)) return;
    consumeClick(doc, event);
    event.preventDefault();
    event.stopImmediatePropagation();
    close(false);
  };
  const escape = event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !canDismiss(event.target) || !canEscape(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close(true);
  };
  stack.push(outside);
  doc.addEventListener('pointerdown', outside, true);
  doc.addEventListener('keydown', escape, true);
  return () => {
    doc.removeEventListener('pointerdown', outside, true);
    doc.removeEventListener('keydown', escape, true);
    const index = stack.indexOf(outside);
    if (index !== -1) stack.splice(index, 1);
  };
}
