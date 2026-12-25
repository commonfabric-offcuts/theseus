import { canRunUpcoming, upcomingTarget, upcomingTime } from './coming-up.mjs';
import { followPlainLink, routeHref } from './topic-navigation.mjs';
import { choiceControls, snoozeOwner } from './ask-choice-controls.mjs';
import { wakeAsk } from './ask-snooze.mjs';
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
    if (entry.busy || entry.button?.disabled) held = true;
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

function addWake(view, entry, id) {
  const { row } = entry, doc = row.ownerDocument;
  const button = entry.button = doc.createElement('button');
  button.type = 'button';
  button.textContent = 'Wake now';
  button.dataset.wake = id;
  row.append(button);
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
}

function addControls(view, entry) {
  const { row } = entry, doc = row.ownerDocument, item = entry.item;
  const current = () => entry.present() && view.current();
  if (item.waiting) {
    // Core retires this generated Ask on edit. Use the same choice owner,
    // pending operation and feedback as its copies in For you and the cover.
    const { reader, choices } = view.options;
    const group = choiceControls(doc, { ask_id: item.ask_id, actor_id: reader, revision: 1,
      can_choose: true, text: item.what, options: ['Run', 'Skip'], default: 'Skip' },
    { viewer: reader, choices, current, optionsOnly: true });
    row.append(group);
    return;
  }
  const status = doc.createElement('div');
  status.className = 'upcoming-status';
  status.setAttribute('role', 'status');
  function control(host, op, label) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'upcoming-' + op;
    button.textContent = label;
    button.onclick = async event => {
      if (entry.busy || !current() || event?.detail > 1) return;
      status.textContent = '';
      entry.busy = true;
      for (const el of row.querySelectorAll('button')) el.disabled = true;
      try {
        const destination = await view.options.act(op, entry.item, current);
        if (destination && current()) await view.options.open(destination, entry.item, button, entry.present);
        else if (current()) {
          entry.closeMenu?.();
          status.textContent = op === 'run' ? 'Run requested' : op === 'pause' ? 'Paused' : 'Saved';
        }
      } catch (error) {
        if (current()) status.textContent = error.message;
      } finally {
        entry.busy = false;
        for (const el of row.querySelectorAll('button')) el.disabled = false;
        reconcile(view);
      }
    };
    host.append(button);
    return button;
  }
  if (canRunUpcoming(item)) control(row, 'run', 'Run now');
  if (item.can_skip || item.can_pause) {
    const more = doc.createElement('button'), menu = doc.createElement('div');
    more.type = 'button';
    more.className = 'upcoming-more';
    more.textContent = '⋯';
    more.setAttribute('aria-label', 'Schedule options for ' + item.what);
    menu.className = 'upcoming-menu';
    const show = open => {
      more.setAttribute('aria-expanded', String(open));
      menu.hidden = !open;
    };
    entry.closeMenu = () => show(false);
    more.onclick = () => {
      if (!current() || entry.busy) return;
      const open = menu.hidden;
      for (const other of view.rows.values()) other.closeMenu?.();
      show(open);
      if (open) menu.scrollIntoView?.({ block: 'nearest' });
    };
    row.onkeydown = event => {
      if (event.key !== 'Escape' || menu.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      show(false);
      more.focus({ preventScroll: true });
    };
    show(false);
    if (item.can_skip) entry.skip = control(menu, 'skip', '');
    if (item.can_pause) control(menu, 'pause', 'Pause');
    row.append(more, menu);
  }
  row.append(status);
}

function makeRow(view, id, item) {
  const doc = view.host.ownerDocument;
  const row = doc.createElement('div'), copy = doc.createElement('a');
  row.className = 'snoozed-row';
  copy.className = 'upcoming-place';
  const title = doc.createElement('strong'), detail = doc.createElement('span'), time = doc.createElement('time');
  const place = doc.createElement('span');
  detail.append(time, place);
  if (item.waiting) {
    const waiting = doc.createElement('span');
    waiting.className = 'upcoming-wait';
    waiting.textContent = 'waiting on you';
    detail.append(' · ', waiting);
  }
  copy.append(title, detail);
  row.append(glyph('clock', doc, 15), copy);
  const entry = { row, title, copy, time, place, item };
  // followLink owns the viewport check across closing a phone sheet. Once
  // the sheet releases the rail, only the identity of this row must survive.
  entry.present = () => rendered.get(view.host) === view && view.rows.get(id) === entry && view.order.has(id);
  copy.onclick = event => followPlainLink(event, () => {
    if (entry.present() && view.current()) return view.options.open(upcomingTarget(entry.item), entry.item, copy, entry.present);
  });
  if (item.kind === 'snooze') addWake(view, entry, id);
  else addControls(view, entry);
  view.rows.set(id, entry);
  view.list.append(row);
  return entry;
}

// Older For you responses still supply a bounded timer page. Use it if
// the separate reader projection is temporarily unavailable.
export function timerPage(result, nameOf) {
  if (!result?.count) return null;
  return { total: result.count, items: result.items.map(item => ({
    ...item, kind: 'snooze', what: nameOf(item.asked_by) + ': ' + item.line, next_ms: item.until_ms,
    target: { message_id: item.message_id, until_ms: item.until_ms, snooze_kind: item.kind ?? 'ask' },
  })) };
}

export function paintSnoozed(host, result, nameOf, key, current, options = {}) {
  let view = rendered.get(host);
  if (result?.count != null) result = timerPage(result, nameOf);
  host.hidden = !result?.total;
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
  view.options = options;
  const now = options.now?.() ?? Date.now();
  const signature = JSON.stringify([result, new Date(now).toDateString()]);
  if (signature === view.signature) return;
  view.signature = signature;
  view.toggle.textContent = 'Coming up · ' + result.total;
  view.order = new Set();
  for (const item of result.items) {
    const wake = item.kind === 'snooze';
    // A choice belongs to one Ask. A schedule control belongs to one
    // occurrence. Never retarget an in-progress gesture to a new slot.
    const id = wake ? item.target.message_id : JSON.stringify([item.kind, item.target,
      item.waiting, item.ask_id ?? item.next_ms, item.risky, item.can_run, item.can_ask_again,
      item.can_skip, item.can_pause, item.what, item.topic_id]);
    view.order.add(id);
    const entry = view.rows.get(id) ?? makeRow(view, id, item);
    entry.item = item;
    entry.until = item.target.until_ms;
    if (item.topic_id) entry.copy.href = routeHref(upcomingTarget(item));
    const title = withoutInlineEmphasis(item.what);
    const when = upcomingTime(item.next_ms, now);
    const place = ' · ' + [item.topic_title, item.workspace_title].filter(Boolean).join(' · ');
    if (entry.title.textContent !== title) entry.title.textContent = title;
    if (entry.place.textContent !== place) entry.place.textContent = place;
    if (entry.time.textContent !== when) entry.time.textContent = when;
    if (entry.skip) entry.skip.textContent = 'Skip ' + when;
  }
  // A full list can confirm removal. A bounded preview may simply have
  // dropped the last row. Keep its original deadline for Core to verify.
  const { press } = view;
  if (press && (view.order.has(press.id)
    ? view.rows.get(press.id).until !== press.until
    : result.items.length === result.total)) press.cancelled = true;
  reconcile(view);
}
