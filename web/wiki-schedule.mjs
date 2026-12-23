const presets = [
  ['morning', 'Every morning'], ['nightly', 'Nightly'], ['weekdays', 'Weekdays'],
  ['weekly', 'Weekly'], ['custom', 'Custom days…'], ['on_request', 'When I ask'],
];
const weekdays = [1, 2, 3, 4, 5];
const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const scheduled = preset => Boolean(preset) && preset !== 'on_request' && preset !== 'paused';

function initialWeekday(wiki, timezone) {
  // Older weekly plans can have a deadline but no explicit day list.
  if (wiki?.cadence === 'weekly' && Number.isFinite(wiki.next_due_ms)) {
    try {
      const day = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: timezone });
      return dayNames.indexOf(day.format(wiki.next_due_ms)) + 1;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return new Date(wiki.next_due_ms).getUTCDay() || 7;
    }
  }
  return new Date().getDay() || 7;
}

function savedPreset(cadence, schedule) {
  if (!scheduled(cadence)) return cadence ?? '';
  const days = schedule?.days;
  if (days?.length === 1) return 'weekly';
  if (days?.length) return days.join() === weekdays.join() ? 'weekdays' : 'custom';
  if (cadence === 'weekly') return 'weekly';
  // A daily plan stores the clock time, independently of its start or ready aim.
  if (!schedule || schedule.at < '05:00' || schedule.at >= '18:00') return 'nightly';
  return schedule.at < '12:00' ? 'morning' : 'daily';
}

function fields({ preset, at, aim, timezone, days }) {
  if (!scheduled(preset)) return { cadence: preset || null };
  const schedule = { at, aim, timezone };
  if (preset === 'weekdays') schedule.days = weekdays;
  if (preset === 'weekly' || preset === 'custom') schedule.days = days;
  return { cadence: schedule.days ? 'weekly' : 'daily', schedule };
}

// Keep an untouched plan in Core, including legacy weekly anchors and CLI time zones.
// The draft holds only serializable values, never form elements or a pending command.
export function wikiSchedulePicker(doc, { wiki, draft, edited } = {}) {
  const source = wiki ?? draft;
  const saved = source.schedule;
  const timezone = saved?.timezone ?? localZone();
  const state = {
    preset: draft?.preset ?? savedPreset(source.cadence, saved),
    at: saved?.at ?? '03:00', aim: saved?.aim ?? 'start', timezone,
    days: saved?.days ?? [initialWeekday(wiki, timezone)],
  };
  const original = JSON.stringify(fields(state));
  const changed = () => {
    if (draft) {
      Object.assign(draft, fields(state), { preset: state.preset });
      if (!scheduled(state.preset)) delete draft.schedule;
      edited();
    }
  };
  const daily = state.preset === 'daily' ? [['daily', 'Daily']] : [];
  const options = wiki ? [['', 'Unscheduled'], ...daily, ...presets, ['paused', 'Paused']] : presets;
  const root = scheduleControls(doc, { state, options, changed, wiki });
  return { root, args() {
    const args = fields(state);
    return wiki && JSON.stringify(args) === original ? { cadence: wiki.cadence } : args;
  } };
}

// Both pickers use the same calendar presets, weekday selection, quarter-hour
// validation and zone line. Each owns its wire format and additional choices.
export function scheduleControls(doc, { state, options, changed, wiki, extra, fieldClass,
  savedTime = () => wiki?.schedule?.at, zoneLabel = () => state.timezone.replaceAll('_', ' ') }) {
  const node = (tag, className = '', textContent = '') => Object.assign(doc.createElement(tag), { className, textContent });
  const root = node('div', 'wiki-schedule');
  const details = node('div', 'wiki-schedule-details');
  const field = (parent, name, input) => {
    const label = node('label', fieldClass ?? (wiki ? 'wiki-header-field' : 'new-wiki-field'));
    label.append(node('span', '', name), input);
    parent.append(label);
  };
  const select = (parent, name, options, value, update) => {
    const input = node('select');
    for (const [key, label] of options) input.append(Object.assign(node('option', '', label), { value: key }));
    input.value = value;
    input.onchange = () => { update(input.value); changed(); };
    field(parent, name, input);
  };

  function pickDays() {
    const group = node('div', 'wiki-schedule-days');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Days to run');
    const sync = () => buttons.forEach((button, i) => {
      const selected = state.days.includes(i + 1);
      button.setAttribute('aria-pressed', String(selected));
      button.setAttribute('aria-disabled', String(selected && state.days.length === 1));
    });
    const buttons = dayNames.map((name, i) => {
      const day = i + 1;
      const button = node('button', '', name[0]);
      button.type = 'button';
      button.title = name;
      button.setAttribute('aria-label', name);
      button.onclick = () => {
        if (state.days.includes(day)) {
          if (state.days.length === 1) return;
          state.days = state.days.filter(d => d !== day);
        } else state.days = [...state.days, day].sort((a, b) => a - b);
        sync();
        changed();
      };
      return button;
    });
    sync();
    group.append(...buttons);
    details.append(group);
  }

  function paint() {
    details.replaceChildren();
    if (!scheduled(state.preset)) return;
    if (extra?.({ node, details, field, select })) {
      details.append(node('span', 'wiki-schedule-zone', state.timezone.replaceAll('_', ' ')));
      return;
    }
    // A saved weekly cover action can have several days. Keep its kind
    // and expose every selection without reducing the plan to the first day.
    if (state.preset === 'custom' || (state.preset === 'weekly' && state.days.length > 1)) pickDays();
    else if (state.preset === 'weekly') {
      select(details, 'Day', dayNames.map((name, i) => [String(i + 1), name]),
        String(state.days[0]), value => { state.days = [Number(value)]; });
    }
    const row = node('div', 'wiki-schedule-time');
    select(row, 'Timing', [['start', 'Starts at'], ['ready', 'Ready by']], state.aim, value => { state.aim = value; });
    const time = node('input');
    time.type = 'time';
    time.required = true;
    time.value = state.at;
    const update = () => {
      // A saved CLI time can be off the quarter hour. Don't invalidate an unrelated edit.
      const offStep = Number(time.value.slice(3)) % 15 !== 0;
      const unchanged = time.value === savedTime();
      time.step = unchanged && offStep ? '60' : '900';
      time.setCustomValidity?.(offStep && !unchanged ? 'Choose a time in 15-minute steps.' : '');
    };
    update();
    time.oninput = () => { state.at = time.value; update(); changed(); };
    field(row, 'Time', time);
    details.append(row, node('span', 'wiki-schedule-zone', zoneLabel()));
  }

  select(root, 'How often', options, state.preset, value => {
    if (value === 'morning') Object.assign(state, { aim: 'ready', at: '07:00' });
    if (value === 'nightly') Object.assign(state, { aim: 'start', at: '03:00' });
    if (value === 'weekly') state.days = [state.days[0]];
    if (value === 'weekdays') state.days = weekdays;
    state.preset = value;
    paint();
  });
  root.append(details);
  paint();
  return root;
}

export const calendarPresets = presets.filter(([key]) => scheduled(key));

export function nextWikiRun(header) {
  if (!Number.isFinite(header?.next_due_ms) || !scheduled(header.cadence)) return '';
  const { schedule, next_due_ms: start, ready_by_ms: ready } = header;
  const local = localZone();
  let timeZone = schedule?.timezone ?? local;
  const clock = () => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone });
  let time;
  try { time = clock(); }
  catch (error) {
    // Core may already know an IANA zone the reader's browser does not support.
    if (!(error instanceof RangeError)) throw error;
    timeZone = 'UTC';
    time = clock();
  }
  const day = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone });
  const by = schedule?.aim === 'ready' && Number.isFinite(ready);
  const crossesDay = by && day.format(start) !== day.format(ready);
  let text = 'Next: starts ' + time.format(start);
  if (schedule?.days || crossesDay) text += ' ' + day.format(start);
  if (by) text += ' · ready by ' + time.format(ready) + (crossesDay ? ' ' + day.format(ready) : '');
  return text + (timeZone === local ? '' : ' · ' + timeZone.replaceAll('_', ' '));
}
