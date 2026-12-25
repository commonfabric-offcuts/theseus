// Action schedules are owned by the person setting them. Never infer a future
// run from the background poll or send projection fields back to Core.
import { approvalLine, approvalNote, needsRoutes, selectedRoutes } from './cover-approval.mjs';
import { calendarPresets, scheduleControls } from './wiki-schedule.mjs';
import { clock } from './times.mjs';
import { glyph } from './glyphs.mjs';
import { closeOnOutsideClick } from './dismiss.mjs';

const presets = [...calendarPresets, ['every_hours', 'Every N hours'],
  ['after_activity', 'After new activity'], ['once', 'Once']];
const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
function localParts(ms, timeZone) {
  const options = { timeZone, weekday: 'short', year: 'numeric',
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  let format;
  try { format = new Intl.DateTimeFormat('en-US', options); }
  catch (error) {
    // A browser can trail Core's zone database. Label the fallback and keep
    // the stored IANA zone on the wire, including on a checkbox-only edit.
    if (!(error instanceof RangeError)) throw error;
    options.timeZone = 'UTC';
    format = new Intl.DateTimeFormat('en-US', options);
  }
  const parts = Object.fromEntries(format.formatToParts(ms).map(p => [p.type, p.value]));
  return { date: [parts.year, parts.month, parts.day].join('-'), at: parts.hour + ':' + parts.minute,
    day: parts.weekday, zone: options.timeZone, suffix: options.timeZone === timeZone ? '' : ' UTC' };
}

function instant(date, at, zone, original) {
  // Use the setter's zone even while travelling. Preserve a repeated fall-back
  // hour on edits, and reject nonexistent spring-forward wall times.
  const wall = (day, time) => Date.parse(day + 'T' + time + ':00Z');
  const target = wall(date, at);
  if (Number.isFinite(target)) {
    let ms = original ?? target;
    for (let i = 0; i < 4; ++i) {
      const local = localParts(ms, zone);
      if (local.date === date && local.at === at) return ms;
      ms = Math.trunc(ms / 60000) * 60000 + target - wall(local.date, local.at);
    }
  }
  throw new RangeError('Choose a valid date and time in ' + zone.replaceAll('_', ' ') + '.');
}

function time(at) {
  const [hour, minute] = at.split(':');
  return (hour % 12 || 12) + ':' + minute + (hour < 12 ? ' AM' : ' PM');
}

function label(plan) {
  const ready = plan.aim === 'ready' ? 'ready by ' : '';
  if (plan.kind === 'every_hours') return 'Every ' + plan.every_hours + ' h';
  if (plan.kind === 'after_activity') return 'After activity · at most every ' + plan.min_gap_hours + ' h';
  if (plan.kind === 'once') {
    const local = localParts(plan.once_at, plan.tz);
    const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: local.zone });
    return 'Once · ' + date.format(plan.once_at) + ' ' + ready + time(local.at) + local.suffix;
  }
  const name = plan.kind === 'weekly' || plan.kind === 'custom'
    ? plan.days.map(day => days[day - 1]).join(', ')
    : calendarPresets.find(([kind]) => kind === plan.kind)?.[1];
  return name + ' ' + ready + time(plan.time);
}

export function scheduleWords({ schedule: plan, waiting_on, ask_id, confirmation_slot_ms }, viewer) {
  const waiting = ask_id && viewer && waiting_on === viewer;
  if (!plan) {
    if (!waiting) return [];
    // Core consumes a one-time plan before the person answers. The Ask can
    // arrive early or late, so use only the confirmed slot, in the reader's zone.
    const slot = Number.isFinite(confirmation_slot_ms) ? ' · ' + time(localParts(confirmation_slot_ms).at) : '';
    return ['Once' + slot, 'waiting on you'];
  }
  const words = label(plan);
  if (waiting) return [words, 'waiting on you'];
  if (plan.paused) return ['Paused', words];
  if (!Number.isFinite(plan.next_ms)) return [words];
  const slot = localParts(plan.slot_ms ?? plan.next_ms, plan.tz);
  return [words, 'next ' + slot.day + slot.suffix];
}

export function scheduleNext(plan) {
  if (!plan) return '';
  if (plan.paused) return 'Paused';
  if (plan.kind === 'after_activity') return 'After new activity';
  if (!Number.isFinite(plan.next_ms)) return '';
  const start = localParts(plan.next_ms, plan.tz);
  let result = 'Next: starts ' + time(start.at) + ' ' + start.day;
  if (Number.isFinite(plan.ready_by_ms)) {
    const ready = localParts(plan.ready_by_ms, plan.tz);
    result += ' · ready by ' + time(ready.at) + (ready.day === start.day ? '' : ' ' + ready.day);
  }
  return result + start.suffix;
}

export function scheduleSkip(plan) {
  if (plan.paused || !Number.isFinite(plan.next_ms) || plan.skip_next_ms) return null;
  const slot = localParts(plan.slot_ms ?? plan.next_ms, plan.tz);
  return 'Skip ' + slot.day + ' ' + time(slot.at) + slot.suffix;
}

export function scheduleDraft(action) {
  const { schedule, risky } = action;
  const plan = schedule ?? {};
  const timezone = plan.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const once = localParts(plan.once_at ?? clock.now() + 86400000, timezone);
  return { preset: plan.kind ?? 'weekdays', timezone, at: plan.kind === 'once' ? once.at : plan.time ?? '07:00',
    aim: plan.aim === 'ready' ? 'ready' : 'start', days: plan.days?.slice() ?? [1, 2, 3, 4, 5],
    date: once.date, original: plan.once_at, onceZone: once.zone,
    savedOnceTime: plan.kind === 'once' ? once.at : undefined, hours: plan.every_hours ?? 4, gap: plan.min_gap_hours ?? 2,
    routes: selectedRoutes(action), hasApproval: !!plan.standing,
    approvalRevision: plan.approval_revision ?? action.approval_revision,
    tell: plan.tell_when_done ?? true, confirm: plan.confirm_first ?? !!risky };
}

export function scheduleArgs(state) {
  const kind = state.preset;
  const args = { kind, tz: state.timezone, aim: state.aim === 'ready' ? 'ready' : 'starts',
    tell_when_done: state.tell, confirm_first: state.confirm };
  if (needsRoutes(state) && (state.hasApproval || state.routes.length)) {
    if (!state.routes.length) throw new RangeError('Choose an approved destination or select Ask again.');
    args.scope = state.routes.map(({ channel, to }) => ({ channel, to }));
    if (state.approvalRevision) args.approval_revision = state.approvalRevision;
  }
  if (kind === 'every_hours') args.every_hours = state.hours;
  else if (kind === 'after_activity') {
    args.min_gap_hours = state.gap;
    args.aim = 'starts';
  } else if (kind === 'once') args.once_at = instant(state.date, state.at, state.timezone, state.original);
  else {
    args.time = state.at;
    if (kind === 'custom' || kind === 'weekly') args.days = state.days.slice();
  }
  return args;
}

export function scheduleFields(doc, state, changed = () => {}) {
  return scheduleControls(doc, { state, changed, options: presets, fieldClass: 'cover-schedule-field',
    savedTime: () => state.preset === 'once' ? state.savedOnceTime : undefined,
    zoneLabel: () => state.preset === 'once' && state.onceZone !== state.timezone
      ? 'Date and time shown in UTC · saved zone ' + state.timezone.replaceAll('_', ' ')
      : state.timezone.replaceAll('_', ' '),
    extra({ node, details, field, select }) {
      if (state.preset === 'once') {
        const date = node('input');
        date.type = 'date';
        date.value = state.date;
        date.required = true;
        date.oninput = () => { state.date = date.value; changed(); };
        field(details, 'Date', date);
        return false;
      }
      const every = state.preset === 'every_hours';
      if (!every && state.preset !== 'after_activity') return false;
      const name = every ? 'hours' : 'gap';
      const count = node('input');
      count.type = 'number';
      count.min = '1';
      if (every) count.max = '24';
      count.required = true;
      count.value = String(state[name]);
      count.oninput = () => { state[name] = Number(count.value); changed(); };
      field(details, every ? 'Every (hours)' : 'At most every (hours)', count);
      if (every) select(details, 'Timing', [['start', 'Starts at'], ['ready', 'Ready by']], state.aim,
        value => { state.aim = value; });
      return true;
    } });
}

function showPicker(doc, anchor, action, current, submit) {
  const node = (tag, className = '', textContent = '') => Object.assign(doc.createElement(tag), { className, textContent });
  const button = (text, click) => Object.assign(node('button', '', text), { type: 'button', onclick: click });
  const plan = action.schedule, state = scheduleDraft(action);
  const win = doc.defaultView, dialog = node('dialog', 'cover-schedule-picker');
  const heading = node('div', 'cover-schedule-heading');
  heading.append(node('strong', '', 'Schedule'), ' ' + action.text);
  dialog.setAttribute('aria-label', 'Schedule ' + action.text);
  const form = node('form'), fields = node('fieldset');
  const error = node('div', 'cover-schedule-error');
  error.setAttribute('role', 'status');
  const note = node('div', 'cover-schedule-note');
  note.setAttribute('role', 'status');
  const destinations = node('div', 'cover-send-list');
  const owner = submit.owner;
  const save = node('button', 'cover-schedule-save', plan ? 'Save' : 'Schedule');
  const incomplete = () => state.hasApproval && needsRoutes(state) && !state.routes.length;
  function askAgain() {
    confirm.checked = state.confirm = true;
    updateNote();
    send({ confirm_first: true });
  }
  function updateNote() {
    approvalNote({ action, state, note, destinations, node, button, owner, askAgain, changed: updateNote });
    save.disabled = !!owner || incomplete();
  }
  let confirm;
  const check = (name, key) => {
    const label = node('label', 'cover-schedule-check');
    const input = Object.assign(node('input'), { type: 'checkbox', checked: state[key] });
    if (key === 'confirm') confirm = input;
    input.onchange = () => {
      if (key === 'confirm' && input.checked && plan?.standing) return askAgain();
      state[key] = input.checked;
      if (key === 'confirm') updateNote();
    };
    label.append(input, name);
    return label;
  };
  const options = node('div', 'cover-schedule-options');
  options.append(check("Tell me when it's done", 'tell'), check('Ask me before it runs', 'confirm'), note, destinations);
  updateNote();
  fields.append(scheduleFields(doc, state, updateNote), options);
  fields.disabled = !!owner;
  const actions = node('div', 'cover-schedule-buttons');
  save.type = 'submit';
  const cancel = button('Cancel', close);
  if (!owner) actions.append(save);
  actions.append(cancel);
  form.append(fields, error, actions);
  const controls = node('fieldset', 'cover-schedule-manage');
  if (plan && !owner) {
    const skip = scheduleSkip(plan);
    const skipButton = button(skip ?? 'Skip', () => send({ skip_next_ms: plan.slot_ms ?? plan.next_ms }));
    skipButton.disabled = !skip;
    controls.append(button(plan.paused ? 'Resume' : 'Pause', () => send({ paused: !plan.paused })), skipButton);
    const line = node('div');
    line.append(button('Remove schedule', () => send(null)));
    controls.append(line);
    form.append(controls);
  }
  dialog.append(heading);
  if (plan) dialog.append(node('div', 'cover-schedule-next', scheduleNext(plan)));
  dialog.append(form);

  let busy = false, pending;
  function lock(value) {
    fields.disabled = value;
    controls.disabled = value;
    save.disabled = busy || (!pending && incomplete());
    save.textContent = busy ? 'Saving…' : pending ? 'Retry' : plan ? 'Save' : 'Schedule';
  }
  async function send(value) {
    if (owner || busy || !dialog.open) return;
    if (!current()) { close(); return; }
    const request = pending ??= submit.request(value);
    busy = true;
    lock(true);
    error.textContent = '';
    try {
      await submit.send(request, receipt => {
        if (request !== pending || !dialog.open) return;
        pending = null;
        if (receipt.status === 'committed') { close(); return; }
        busy = false;
        if (plan?.standing && state.confirm) {
          confirm.checked = state.confirm = false;
          updateNote();
        }
        lock(false);
        error.textContent = receipt.error?.message ?? 'Couldn’t change the schedule.';
      });
    } catch {
      if (pending !== request || !dialog.open) return;
      busy = false;
      lock(true);
      error.textContent = 'Change unconfirmed. Retry sends the same request.';
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    try { send(pending ? undefined : scheduleArgs(state)); }
    catch (fault) { error.textContent = fault.message; }
  };

  function position() {
    if (win.matchMedia('(max-width: 500px)').matches) {
      dialog.style.removeProperty('top');
      dialog.style.removeProperty('left');
      return;
    }
    const box = anchor.getBoundingClientRect(), gap = 8;
    const width = dialog.offsetWidth, height = dialog.offsetHeight;
    const below = box.bottom + gap;
    const top = below + height <= win.innerHeight - gap ? below : box.top - height - gap;
    dialog.style.left = Math.max(gap, Math.min(box.right - width, win.innerWidth - width - gap)) + 'px';
    dialog.style.top = Math.max(gap, Math.min(top, win.innerHeight - height - gap)) + 'px';
  }
  function close() {
    if (!dialog.open) return;
    stopOutside();
    size.disconnect();
    mounted.disconnect();
    win.removeEventListener('resize', position);
    dialog.close();
    dialog.remove();
    submit.closed();
    anchor.setAttribute('aria-expanded', 'false');
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
  }
  const size = new win.ResizeObserver(position);
  const mounted = new win.MutationObserver(() => { if (!anchor.isConnected) close(); });
  const stopOutside = closeOnOutsideClick(dialog, close, win);
  dialog.oncancel = event => { event.preventDefault(); close(); };
  doc.body.append(dialog);
  anchor.setAttribute('aria-expanded', 'true');
  dialog.showModal();
  position();
  size.observe(dialog);
  mounted.observe(doc.body, { childList: true, subtree: true });
  win.addEventListener('resize', position);
  return close;
}

function pickerPlan(plan) {
  if (plan?.kind !== 'after_activity') return plan;
  // Empty polls move both the due time and any pending skip. Only a change
  // in whether a skip is pending matters to the open activity picker.
  return { ...plan, next_due_ms: undefined, skip_next_ms: Boolean(plan.skip_next_ms) };
}

export function scheduleControl(doc, row) {
  const showApproval = approvalLine(doc, row);
  const chip = doc.createElement('button');
  chip.type = 'button';
  chip.setAttribute('aria-haspopup', 'dialog');
  chip.setAttribute('aria-expanded', 'false');
  let key, close;
  return function update(action, ctx, services, revision, canWrite, controls, run) {
    const writable = () => canWrite() && services?.schedule && !ctx.privateRoot &&
      services.canSchedule() && ctx.current?.() !== false;
    showApproval(action, ctx, services, revision, writable);
    const plan = action.schedule;
    const owner = plan?.set_by && plan.set_by !== ctx.viewer && (action.risky || plan.standing || plan.owner_only)
      ? ctx.nameOf(plan.set_by) : null;
    const next = writable() && JSON.stringify([owner, action.approval_revision, action.send_destinations, action.last_destinations, ctx.viewer, ctx.rootId, ctx.topicId, revision, action.id,
      action.text, action.risky, action.owner, pickerPlan(action.schedule), action.waiting_on, action.ask_id, action.confirmation_slot_ms]);
    if (key !== next) {
      close?.();
      key = next;
      if (!key) { chip.remove(); return; }
      const words = scheduleWords(action, ctx.viewer);
      chip.dataset.scheduleAction = action.id;
      chip.className = 'cover-action-schedule' + (words.length ? ' has-schedule' : '') +
        (words[0] === 'Paused' ? ' is-paused' : '') + (words[1] === 'waiting on you' ? ' is-waiting' : '');
      chip.setAttribute('aria-label', 'Schedule ' + action.text + (words.length ? ' · ' + words.join(' · ') : '…'));
      chip.replaceChildren(glyph('clock', doc, 14));
      if (words.length) {
        const label = doc.createElement('span');
        label.append(words[0]);
        if (words[1]) {
          const suffix = doc.createElement('span');
          suffix.className = 'cover-schedule-suffix';
          suffix.textContent = words[1];
          label.append(suffix);
        }
        chip.append(label);
      }
    }
    if (!key) return;
    if (!controls.contains(chip)) controls.insertBefore(chip, run);
    chip.onclick = event => {
      event.stopPropagation();
      const current = () => key === next && chip.isConnected && writable();
      if (!current() || chip.getAttribute('aria-expanded') === 'true') return;
      close = showPicker(doc, chip, action, current, {
        owner, request: value => services.schedule(ctx.rootId, action.id, revision, value),
        send: services.send, closed() { close = null; },
      });
    };
  };
}
