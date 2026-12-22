import { snoozeOwner } from './ask-choice-controls.mjs';
import { snoozeTime, wakeAsk } from './ask-snooze.mjs';
import { glyph } from './glyphs.mjs';
import { holdInteraction } from './interaction-anchor.mjs';
import { withoutInlineEmphasis } from './message-format.mjs';

const rendered = new WeakMap();

// A wait leaving above Snoozed can move the pressed button even if the
// fold itself never moves a row. Anchor it only for the life of this press.
export function holdPressedWake(host, port) {
  const press = rendered.get(host)?.press;
  if (!press || !port?.contains(press.button)) return null;
  const { button, controller } = press;
  if (!press.anchored) {
    press.anchored = true;
    const sheet = button.closest('.for-you-sheet');
    const before = sheet?.style.blockSize;
    if (sheet) sheet.style.blockSize = sheet.getBoundingClientRect().height + 'px';
    controller.signal.addEventListener('abort', () => {
      if (sheet) sheet.style.blockSize = before;
      holdInteraction(port, null); // Release any temporary scroll padding.
    });
  }
  const restore = holdInteraction(port, { node: button, writing: false });
  return () => !controller.signal.aborted && restore();
}

function mount(host, key) {
  const doc = host.ownerDocument;
  const heading = doc.createElement('h3'), toggle = doc.createElement('button');
  heading.className = 'for-you-group';
  toggle.type = 'button';
  heading.append(toggle);
  const list = doc.createElement('div');
  function fold(folded) {
    list.hidden = folded;
    toggle.setAttribute('aria-expanded', String(!folded));
  }
  let folded = false;
  try { folded = doc.defaultView.localStorage.getItem(key) === 'folded'; } catch { /* Storage is optional. */ }
  fold(folded);
  toggle.onclick = () => {
    fold(!list.hidden);
    try { doc.defaultView.localStorage.setItem(key, list.hidden ? 'folded' : 'open'); } catch { /* Keep this visit. */ }
  };
  host.replaceChildren(heading, list);
  const view = { host, key, toggle, list, rows: new Map() };
  rendered.set(host, view);
  return view;
}

// A refresh may insert a shorter timer ahead of a pressed button. Append new
// rows for now and apply the latest order once the gestures and commands settle.
function reconcile(view) {
  const { host, list, rows, order, toggle } = view;
  if (rendered.get(host) !== view) return;
  // Even removing a sibling above the target can move it before pointerup.
  if (view.press) return;
  const focus = host.ownerDocument.activeElement;
  const focused = list.contains(focus);
  let held = false;
  for (const [id, entry] of rows) {
    if (entry.button.disabled) held = true;
    else if (!order.has(id)) {
      entry.row.remove();
      rows.delete(id);
    }
  }
  if (!held) {
    let next = list.firstElementChild;
    for (const id of order) {
      const { row } = rows.get(id);
      if (row === next) next = next.nextElementSibling;
      else if (list.moveBefore) list.moveBefore(row, next);
      else list.insertBefore(row, next);
    }
  }
  if (focused && !list.contains(focus)) toggle.focus({ preventScroll: true });
  else if (focused && host.ownerDocument.activeElement !== focus) focus.focus({ preventScroll: true });
}

function makeRow(view, id) {
  const doc = view.host.ownerDocument;
  const row = doc.createElement('div'), copy = doc.createElement('div');
  row.className = 'snoozed-row';
  const title = doc.createElement('strong'), detail = doc.createElement('span');
  copy.append(title, detail);
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Wake now';
  button.dataset.wake = id;
  row.append(glyph('clock', doc, 15), copy, button);
  const entry = { row, title, detail, button };
  let ignoreLateClick = false;
  button.onpointerdown = event => {
    if (event.button !== 0 || event.isPrimary === false || button.disabled) return;
    view.press?.controller.abort();
    ignoreLateClick = false;
    const controller = new AbortController();
    view.press = { id, button, controller, until: entry.until };
    const options = { capture: true, signal: controller.signal };
    // Another press can supersede this one before its click arrives.
    controller.signal.addEventListener('abort', () => { ignoreLateClick = true; }, { once: true });
    const abandon = () => {
      if (controller.signal.aborted) return;
      controller.abort();
      view.press = null;
      reconcile(view);
    };
    doc.addEventListener('pointerup', up => {
      if (up.pointerId !== event.pointerId) return;
      // Touch can implicitly capture a release outside the button.
      if (!button.contains(up.target)) return abandon();
      if (event.pointerType === 'touch' || button.hasPointerCapture?.(up.pointerId)) {
        const box = button.getBoundingClientRect();
        if (up.clientX < box.left || up.clientX >= box.right ||
            up.clientY < box.top || up.clientY >= box.bottom) return abandon();
      }
      // A trimmed row must stay attached until the native click, even if
      // touch dispatches it in a later task. Bound the hold if no click comes.
      const timeout = setTimeout(abandon, 600);
      controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
    }, options);
    doc.addEventListener('pointercancel', cancel => {
      if (cancel.pointerId === event.pointerId) abandon();
    }, options);
    doc.defaultView.addEventListener('blur', abandon, { signal: controller.signal });
  };
  button.onclick = async event => {
    const owner = snoozeOwner();
    if (button.disabled || !owner || rendered.get(view.host) !== view || !view.current()) return;
    if (view.rows.get(id) !== entry) return;
    const press = view.press?.button === button ? view.press : null;
    if (press) {
      press.controller.abort();
      view.press = null;
      if (press.cancelled) {
        reconcile(view);
        return;
      }
    } else {
      if (!view.order.has(id)) return;
      // Keyboard activation (detail 0) uses the row as it reads now.
      if (ignoreLateClick && event?.detail > 0) return;
    }
    button.disabled = true;
    try { await wakeAsk(doc, owner, id, press?.until ?? entry.until); }
    finally { button.disabled = false; reconcile(view); }
  };
  view.rows.set(id, entry);
  view.list.append(row);
  return entry;
}

export function paintSnoozed(host, result, nameOf, key, current) {
  let view = rendered.get(host);
  host.hidden = !result?.count;
  if (host.hidden || !view || view.key !== key) {
    view?.press?.controller.abort();
    rendered.delete(host);
    if (host.hidden) {
      if (host.firstChild) host.replaceChildren();
      return;
    }
    view = mount(host, key);
  }
  view.current = current;
  const labels = result.items.map(item => nameOf(item.asked_by));
  const signature = JSON.stringify([result, labels]);
  if (signature === view.signature) return;
  view.signature = signature;
  view.toggle.textContent = 'Snoozed · ' + result.count;
  view.order = new Set();
  result.items.forEach((item, index) => {
    const id = item.message_id;
    view.order.add(id);
    const entry = view.rows.get(id) ?? makeRow(view, id);
    entry.until = item.until_ms;
    const title = labels[index] + ': ' + withoutInlineEmphasis(item.line);
    const detail = item.topic_title + ' · until ' + snoozeTime(item.until_ms);
    if (entry.title.textContent !== title) entry.title.textContent = title;
    if (entry.detail.textContent !== detail) entry.detail.textContent = detail;
  });
  // A full list can confirm removal. A bounded preview may simply have
  // dropped the last row. Keep its original deadline for Core to verify.
  const { press } = view;
  if (press && (view.order.has(press.id)
    ? view.rows.get(press.id).until !== press.until
    : result.items.length === result.count)) press.cancelled = true;
  reconcile(view);
}
