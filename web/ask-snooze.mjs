import { closeOnOutsideClick } from './dismiss.mjs';
import { glyph } from './glyphs.mjs';
import { clock, dayStart } from './times.mjs';
import { samePin } from './upload-state.mjs';
import { DOSSIER_UNDO_MS, showDossierUndo } from './dossier-undo-notice.mjs';

const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const time = (ms, minutes = false) => new Date(ms).toLocaleTimeString('en-US', {
  hour: 'numeric', ...(minutes || new Date(ms).getMinutes() ? { minute: '2-digit' } : {}),
});
const dateLabel = (ms, full = false) => new Date(ms).toLocaleDateString('en-US', {
  weekday: 'short', ...(full ? { month: 'short', day: 'numeric' } : {}),
}).replace(',', '');
// Only the transient Undo notice shortens today's time. Persistent labels
// retain the weekday across midnight.
export function snoozeTime(ms, now = null) {
  return now != null && dayStart(ms) === dayStart(now) ? time(ms) : dateLabel(ms) + ' ' + time(ms);
}
export const wakeWords = snooze => snooze?.woke_ms ? 'Snoozed until ' + time(snooze.until_ms) + ' · back now' : '';
export const canSnooze = (question, viewer) => question?.state === 'waiting' && !question.archived &&
  question.waiting_on?.includes(viewer);

export function presets(now) {
  const date = new Date(now), weekday = date.getDay();
  const at = (offset, hours) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, hours).getTime();
  const evening = date.getHours() < 17;
  const monday = at((8 - weekday) % 7 || 7, 9);
  return [
    ['In 1 hour', now + hour, time(now + hour)],
    evening ? ['This evening', at(0, 18), time(at(0, 18))] : ['Tomorrow evening', at(1, 18), snoozeTime(at(1, 18))],
    ['Tomorrow', at(1, 9), snoozeTime(at(1, 9))],
    [weekday >= 5 || !weekday ? 'Monday' : 'Next Monday', monday, dateLabel(monday, true) + ', ' + time(monday)],
  ];
}

const pad = value => String(value).padStart(2, '0');
const localDate = d => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
const localTime = d => pad(d.getHours()) + ':' + pad(d.getMinutes());

export function pickTime(date, at, now) {
  const selected = new Date(date + 'T' + at);
  // A spring-forward gap or impossible calendar day would silently roll over.
  if (localDate(selected) !== date || localTime(selected) !== at) return { error: 'Choose a valid date and time.' };
  const until = selected.getTime(), delta = until - now;
  if (delta <= 0) return { error: 'Choose a time in the future.' };
  if (delta > 365 * day) return { error: 'Choose a time within 365 days.' };
  const parts = [];
  let remaining = Math.ceil(delta / minute) * minute;
  for (const [unit, size] of [['day', day], ['hour', hour], ['minute', minute]]) {
    const count = Math.floor(remaining / size);
    if (count) parts.push(count + ' ' + unit + (count === 1 ? '' : 's'));
    remaining %= size;
  }
  return { until, preview: dateLabel(until, true) + ', ' + time(until, true) + ' · in ' + parts.slice(0, 2).join(', ') };
}

function node(doc, tag, classes, words) {
  const el = doc.createElement(tag);
  el.className = classes;
  if (tag === 'button') el.type = 'button';
  if (words) el.textContent = words;
  return el;
}

// The request key keeps retries identical. Core compares the deadline in the
// same transaction that clears the timer, even before a tab sees a replacement.
export function sendTimer(owner, id, until, wake = false) {
  const kind = wake ? 'ask.unsnooze' : 'ask.snooze';
  const args = wake ? { if_until_ms: until } : { until_ms: until };
  return owner.review(JSON.stringify([kind, id, until]), kind, { message_id: id }, args,
    undefined, receipt => receipt.recorded === true && receipt.kind === kind && receipt.result?.message_id === id &&
      (wake || receipt.result.until_ms === until));
}

const notices = new WeakMap();

// The list is bounded. Only a visible replacement proves the deadline changed.
export function retireReplacedTimers(owner, items) {
  const active = notices.get(owner);
  if (!active?.size) return;
  for (const item of items ?? []) {
    const previous = active.get(item.message_id);
    if (previous?.actionable && previous.until !== item.until_ms) previous.dismiss();
  }
}

// In-place navigation retires the tray and its command owner. Carry only
// the remaining Undo offer, never the old topic's selection or command.
const inTransit = new WeakMap();
export function keepSnoozeUndos(doc, owner) {
  const entries = notices.get(owner);
  if (!entries?.size) return;
  const { instanceId, viewer } = owner;
  const offers = [];
  for (const [id, { until, expires }] of entries) {
    if (expires > clock.now()) offers.push({ id, until, expires });
  }
  if (offers.length) inTransit.set(doc, { instanceId, viewer, authority: owner.authority(), offers });
}

export function resumeSnoozeUndos(doc, owner) {
  const prior = inTransit.get(doc);
  inTransit.delete(doc);
  if (!prior || !owner.human || owner.viewer !== prior.viewer || owner.instanceId !== prior.instanceId ||
      !samePin(owner.authority(), prior.authority)) return;
  for (const { id, until, expires } of prior.offers) {
    if (Math.min(until, expires) > clock.now()) snoozeUndo(doc, owner, id, until, undefined, expires);
  }
}

function snoozeUndo(doc, owner, id, until, restore, expires = clock.now() + DOSSIER_UNDO_MS) {
  timerNotice(doc, owner, id, until, 'Snoozed until ' + snoozeTime(until, clock.now()) + ' ·', 'Undo', 'done', restore, expires);
}

function timerNotice(doc, owner, id, until, words, label, tone, restore, expires) {
  if (!doc?.body) return;
  if (!notices.has(owner)) notices.set(owner, new Map());
  const active = notices.get(owner);
  active.get(id)?.dismiss();
  const entry = { until, expires, actionable: Boolean(label) };
  active.set(id, entry);
  const action = label ? () => wakeAsk(doc, owner, id, until, restore) : null;
  entry.dismiss = showDossierUndo(doc, words, action, undefined, label, {
    tone, duration: expires && Math.max(0, expires - clock.now()),
    removed: () => { if (active.get(id) === entry) active.delete(id); },
  });
}

export async function wakeAsk(doc, owner, id, until, restore) {
  try {
    if (await sendTimer(owner, id, until, true)) {
      const notice = notices.get(owner)?.get(id);
      if (notice?.until === until) notice.dismiss();
      owner.woke?.(id);
      restore?.();
    }
  } catch (error) {
    if (!owner.current()) return;
    const notice = notices.get(owner)?.get(id);
    if (notice && notice.until !== until) return;
    timerNotice(doc, owner, id, until, error.message, error.recorded ? null : 'Retry', 'trouble', restore);
    if (error.recorded) await owner.refresh();
  }
}

export function snoozeChip(doc, id, owner, current, rootId) {
  const chip = node(doc, 'button', 'ask-choice-chip ask-choice-other ask-snooze', 'Snooze');
  chip.prepend(glyph('clock', doc, 15));
  chip.setAttribute('aria-haspopup', 'dialog');
  chip.onclick = event => {
    event.stopPropagation();
    if (current()) openSnooze(chip, id, owner, current, rootId);
  };
  return chip;
}

export function openSnooze(opener, id, owner, current = () => true, rootId) {
  const doc = opener.ownerDocument, win = doc.defaultView;
  const dialog = node(doc, 'dialog', 'message-menu-list ask-snooze-menu');
  dialog.setAttribute('aria-label', 'Snooze until');
  const heading = node(doc, 'div', 'snooze-heading', 'Snooze until');
  const notice = node(doc, 'div', 'snooze-notice');
  notice.setAttribute('role', 'status');
  const button = (label, act, classes = '') => {
    const control = node(doc, 'button', classes, label);
    control.onclick = act;
    return control;
  };
  const cancel = button('Cancel', () => dialog.close(), 'snooze-cancel');
  const phone = win.matchMedia('(max-width: 760px)');
  function position() {
    if (!dialog.open) return;
    if (phone.matches) {
      dialog.style.left = dialog.style.top = '';
      return;
    }
    const box = opener.getBoundingClientRect();
    const { width, height } = dialog.getBoundingClientRect();
    const below = box.bottom + 6;
    const top = below + height <= win.innerHeight - 8 ? below : box.top - 6 - height;
    dialog.style.top = Math.max(8, top) + 'px';
    dialog.style.left = Math.max(8, Math.min(box.left, win.innerWidth - width - 8)) + 'px';
  }
  let saving = false;
  async function save(until) {
    if (saving) return;
    if (!current() || !owner.current()) {
      notice.textContent = 'This Ask changed. Close this menu and open it again.';
      notice.setAttribute('data-invalid', '');
      position();
      return;
    }
    saving = true;
    dialog.setAttribute('aria-busy', 'true');
    try {
      const committed = owner.prepareSnooze?.(id, rootId);
      const saved = await sendTimer(owner, id, until);
      if (saved && owner.current()) {
        dialog.close();
        const restore = committed?.();
        snoozeUndo(doc, owner, id, until, restore);
      }
    } catch (error) {
      if (dialog.open) {
        notice.textContent = error.message;
        notice.setAttribute('data-invalid', '');
        position();
      } else if (owner.current()) {
        showDossierUndo(doc, error.message, null, undefined, undefined, { tone: 'trouble' });
      }
    } finally {
      saving = false;
      dialog.removeAttribute('aria-busy');
    }
  }
  function custom() {
    if (saving) return;
    const fields = node(doc, 'div', 'snooze-fields');
    const input = (label, type, value) => {
      const wrap = node(doc, 'label', '', label), field = node(doc, 'input', '');
      field.type = type;
      field.value = value;
      wrap.append(field);
      fields.append(wrap);
      return field;
    };
    const tomorrow = new Date(presets(clock.now())[2][1]);
    const date = input('Date', 'date', localDate(tomorrow)), at = input('Time', 'time', '09:00');
    const update = () => {
      const { preview, error, until } = pickTime(date.value, at.value, clock.now());
      notice.textContent = error || preview;
      notice.toggleAttribute('data-invalid', Boolean(error));
      position();
      return until;
    };
    date.oninput = at.oninput = update;
    const actions = node(doc, 'div', 'snooze-actions');
    actions.append(button('‹ Back', () => menu(true)), button('Snooze', () => {
      const until = update();
      if (until) void save(until);
    }, 'snooze-submit'));
    dialog.replaceChildren(heading, fields, notice, actions, cancel);
    update();
    date.focus();
  }
  function menu(back = false) {
    if (saving) return;
    notice.textContent = '';
    notice.removeAttribute('data-invalid');
    const choices = presets(clock.now()).map(([label, until, when]) => {
      const row = button(label, () => save(until));
      row.append(node(doc, 'span', 'menu-keys', when));
      return row;
    });
    const pick = button('Pick a time…', custom, 'snooze-pick');
    dialog.replaceChildren(heading, ...choices, pick, notice, cancel);
    if (!dialog.open) dialog.showModal();
    position();
    (back ? pick : choices[0]).focus({ preventScroll: true });
  }
  dialog.onkeydown = event => {
    event.stopPropagation();
    if (event.target.tagName !== 'BUTTON' || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...dialog.querySelectorAll('button')].filter(el => el.getClientRects().length);
    const index = buttons.indexOf(event.target);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next].focus();
  };
  const stopOutside = closeOnOutsideClick(dialog, () => dialog.close(), win);
  dialog.onclose = () => {
    stopOutside();
    win.removeEventListener('resize', position);
    dialog.remove();
    opener.setAttribute('aria-expanded', 'false');
    if (opener.isConnected && doc.activeElement === doc.body) opener.focus({ preventScroll: true });
  };
  doc.body.append(dialog);
  opener.setAttribute('aria-expanded', 'true');
  win.addEventListener('resize', position);
  menu();
}
