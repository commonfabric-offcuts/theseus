import { duration } from './pipeline-words.mjs';
import { cardDisclosure } from './team-agent-disclosure.js';

const DAY = 86_400_000;
const MINUTE = 60_000;
const DAYS = 14;
const BATCH = 8;
const RECORDS_BEGIN = '2026-11-26';
const shortDate = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric' });
const longDate = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
const shortWeekday = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'narrow' });
const isoDay = (day, offset = 0) => new Date(Date.parse(day) + offset * DAY).toISOString().slice(0, 10);

function todayIn(zone) {
  const fields = new Intl.DateTimeFormat('en', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(Date.now());
  const byType = Object.fromEntries(fields.map(({ type, value }) => [type, value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

export function currentCalendarStart(today) {
  return isoDay(today, -7 - new Date(today).getUTCDay());
}
function calendarStart(today, bars) {
  return bars ? isoDay(today, -7 - (new Date(today).getUTCDay() + 6) % 7) : currentCalendarStart(today);
}

function element(doc, tag, className, text = '') {
  const node = doc.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(doc, label, text, action) {
  const node = element(doc, 'button', 'agent-calendar-button', text);
  node.type = 'button';
  node.setAttribute('aria-label', label);
  node.addEventListener('click', event => {
    if (node.getAttribute('aria-disabled') !== 'true') action(event);
  });
  return node;
}

function dotSize(count) {
  if (count >= 8) return '8';
  if (count >= 4) return '4';
  if (count >= 2) return '2';
  return count === 1 ? '1' : '';
}

export class TeamCardCalendar {
  constructor({ host, workspace, read, visible, renderTopic, renderOutputs }) {
    this.host = host;
    this.doc = host.ownerDocument;
    this.workspace = workspace;
    this.read = read;
    this.visible = visible;
    this.renderTopic = renderTopic;
    this.renderOutputs = renderOutputs;
    this.zone = new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    this.today = todayIn(this.zone);
    this.hour = new Intl.DateTimeFormat('en-US', { timeZone: this.zone, hour: 'numeric' });
    this.hourAndMinute = new Intl.DateTimeFormat('en-US', {
      timeZone: this.zone, hour: 'numeric', minute: '2-digit',
    });
    this.recordsBegin = RECORDS_BEGIN;
    this.cards = new Map();
  }

  mount(card, row, { bars = false, activityAfter = null } = {}) {
    const state = this.cards.get(row.actor_id) ?? { start: calendarStart(this.today, bars), ranges: new Map(), bars };
    const { doc } = this;
    const section = element(doc, 'section', 'agent-calendar');
    section.classList.toggle('agent-calendar-bars', bars);
    section.tabIndex = -1;
    const header = element(doc, 'header', 'agent-calendar-header');
    const label = element(doc, 'h3', 'agent-card-label', bars ? 'Two weeks' : 'Calendar');
    const range = element(doc, 'span', 'agent-calendar-range');
    const controls = element(doc, 'div', 'agent-calendar-controls');
    const back = button(doc, 'Previous two weeks', '‹', () => this.navigate(state, isoDay(state.start, -DAYS)));
    const today = button(doc, 'Today', 'Today', () => this.navigate(state, calendarStart(this.today, bars)));
    const forward = button(doc, 'Next two weeks', '›', () => {
      const next = isoDay(state.start, DAYS);
      const current = calendarStart(this.today, bars);
      this.navigate(state, next < current ? next : current);
    });
    back.dataset.agentCardFocus = 'calendar:previous';
    today.dataset.agentCardFocus = 'calendar:today';
    forward.dataset.agentCardFocus = 'calendar:next';
    controls.append(back, today, forward);
    header.append(label, range, controls);
    const grid = element(doc, 'div', 'agent-calendar-days');
    const status = element(doc, 'p', 'agent-card-empty agent-calendar-status');
    section.append(header, grid, status);
    card.append(section);
    state.summary = activityAfter ? cardDisclosure(section, 'calendar', 'Two weeks', label, header) : null;
    state.activityView = activityAfter ? this.mountActivity(activityAfter) : null;
    Object.assign(state, { actor: row.actor_id, name: row.name || row.actor_id, card, section, range, back, today, forward, grid,
      status, buttons: new Map() });
    this.cards.set(row.actor_id, state);
    this.paint(state);
    this.paintActivity(state);
  }

  mountActivity(after) {
    const { doc } = this;
    const section = element(doc, 'section', 'agent-calendar agent-calendar-bars agent-card-hours');
    const heading = element(doc, 'header', 'agent-calendar-header');
    const range = element(doc, 'span', 'agent-calendar-range');
    const grid = element(doc, 'ul', 'agent-calendar-days');
    grid.setAttribute('role', 'list');
    const label = element(doc, 'h3', 'agent-card-label', '12 hours');
    heading.append(label, range);
    section.hidden = true;
    section.append(heading, grid);
    after.after(section);
    const summary = cardDisclosure(section, 'activity', '12 hours', label, heading);
    return { section, range, grid, summary };
  }

  paintActivity(state) {
    const { activity, activityView } = state;
    if (!activityView || !activity?.hours?.length) return;
    const { doc } = this;
    const { section, range, grid, summary } = activityView;
    const peak = Math.max(1, ...activity.hours.map(hour => hour.act_count));
    range.textContent = activity.act_count
      ? `${activity.act_count} ${activity.act_count === 1 ? 'act' : 'acts'} · active ${duration(activity.work_ms)}`
      : 'nothing in 12 h';
    summary.textContent = range.textContent;
    grid.replaceChildren(...activity.hours.map(({ start_ms, act_count }, index) => {
      const currentHour = index === activity.hours.length - 1;
      const hour = element(doc, 'li', 'agent-calendar-day');
      const label = currentHour ? 'now' : this.hour.formatToParts(start_ms).find(part => part.type === 'hour').value;
      hour.setAttribute('aria-label',
        `${currentHour ? 'Now, ' : ''}${this.hourAndMinute.format(start_ms)}, ${act_count} ${act_count === 1 ? 'act' : 'acts'}`);
      hour.toggleAttribute('data-today', currentHour);
      hour.toggleAttribute('data-posts', act_count > 0);
      hour.style.setProperty('--post-share', String(act_count / peak));
      const bar = element(doc, 'span', 'agent-calendar-bar');
      const words = element(doc, 'span', 'agent-calendar-day-label', label);
      bar.setAttribute('aria-hidden', 'true');
      words.setAttribute('aria-hidden', 'true');
      hour.append(bar, words);
      return hour;
    }));
    section.hidden = false;
  }

  retain(grid) {
    for (const [actor, state] of this.cards) if (!grid.contains(state.card)) this.cards.delete(actor);
  }

  navigate(state, start) {
    if (state.start === start) return;
    state.start = start;
    this.paint(state);
    void this.refresh();
  }

  paint(state) {
    const { doc } = this;
    state.range.textContent = `${shortDate.format(Date.parse(state.start))}–${shortDate.format(Date.parse(isoDay(state.start, 13)))}`;
    const atStart = state.start <= this.recordsBegin;
    state.back.setAttribute('aria-disabled', String(atStart));
    state.back.setAttribute('aria-description', atStart ? `Records begin ${shortDate.format(Date.parse(this.recordsBegin))}` : '');
    const current = calendarStart(this.today, state.bars);
    state.forward.setAttribute('aria-disabled', String(state.start >= current));
    state.today.setAttribute('aria-disabled', String(state.start === current));
    const focusedDay = [...state.buttons].find(([, day]) => day === doc.activeElement)?.[0];
    const renderedStart = state.buttons.keys().next().value;
    if (renderedStart !== state.start) {
      state.grid.replaceChildren();
      state.buttons.clear();
      for (let offset = 0; offset < DAYS; offset += 1) {
        const date = isoDay(state.start, offset);
        const day = button(doc, longDate.format(Date.parse(date)), String(Number(date.slice(-2))),
          event => void this.openDay(state, date, event.currentTarget));
        if (state.bars) {
          const weekday = shortWeekday.format(Date.parse(date));
          day.replaceChildren(element(doc, 'span', 'agent-calendar-bar'),
            element(doc, 'span', 'agent-calendar-day-label', weekday[0]),
            element(doc, 'span', 'agent-calendar-day-label', String(Number(date.slice(-2)))));
        }
        day.classList.add('agent-calendar-day');
        day.dataset.calendarDate = date;
        day.dataset.agentCardFocus = 'calendar:day:' + date;
        state.buttons.set(date, day);
        state.grid.append(day);
      }
    }
    const value = state.ranges.get(state.start)?.days;
    state.grid.setAttribute('aria-busy', String(!value));
    const counts = new Map(value?.map(row => [row.date, row]) ?? []);
    const peak = state.bars ? Math.max(1, ...[...counts.values()].map(row => row.post_count)) : 1;
    for (const [date, day] of state.buttons) {
      const { post_count: posts = 0, output_count: outputs = 0 } = counts.get(date) ?? {};
      const outside = date < this.recordsBegin || date > this.today;
      day.disabled = outside || !(posts || outputs);
      day.toggleAttribute('data-today', date === this.today);
      day.toggleAttribute('data-outside', outside);
      day.toggleAttribute('data-output-only', !posts && outputs > 0);
      day.dataset.dot = dotSize(posts);
      if (state.bars) {
        day.style.setProperty('--post-share', String(outside ? 0 : posts / peak));
        day.toggleAttribute('data-posts', !outside && posts > 0);
      }
      const name = [longDate.format(Date.parse(date))];
      if (posts) name.push(`${posts} ${posts === 1 ? 'post' : 'posts'}`);
      if (outputs) name.push(`${outputs} ${outputs === 1 ? 'output' : 'outputs'}`);
      day.setAttribute('aria-label', name.join(', '));
    }
    if (focusedDay && (state.buttons.get(focusedDay) !== doc.activeElement || doc.activeElement?.disabled)) {
      const sameDay = state.buttons.get(focusedDay);
      (sameDay && !sameDay.disabled ? sameDay : state.today).focus({ preventScroll: true });
    }
    if (state.summary) {
      let total = 0;
      let busiest = null;
      for (const day of value ?? []) {
        total += day.post_count;
        if (day.post_count > (busiest?.post_count ?? 0)) busiest = day;
      }
      const when = busiest?.date === this.today ? 'today' : busiest && shortDate.format(Date.parse(busiest.date));
      state.summary.textContent = busiest ? `${total} ${total === 1 ? 'act' : 'acts'} · busiest ${when}`
        : value ? 'No posts in these two weeks' : 'Reading Two weeks…';
    }
    state.status.textContent = value && !value.some(row => row.post_count || row.output_count)
      ? 'No posts or outputs in these two weeks'
      : '';
  }

  async refresh() {
    if (this.disposed || this.reading || this.doc.visibilityState !== 'visible') return;
    const now = Date.now();
    const today = todayIn(this.zone);
    if (today !== this.today) {
      const previous = this.today;
      this.today = today;
      for (const state of this.cards.values()) {
        const current = calendarStart(today, state.bars);
        if (state.start === calendarStart(previous, state.bars) && state.start !== current) {
          state.start = current;
        }
        this.paint(state);
      }
    }
    const due = [...this.visible].map(actor => this.cards.get(actor))
      .filter(state => state && now - (state.ranges.get(state.start)?.started ?? -Infinity) >= MINUTE);
    if (!due.length) return;
    const start = due[0].start;
    const requested = due.filter(state => state.start === start).slice(0, BATCH);
    const actor_ids = requested.map(state => state.actor);
    for (const state of requested) state.ranges.set(start, { ...state.ranges.get(start), started: now });
    this.reading = true;
    try {
      const answer = await this.read('workspace_team_card_calendar', {
        workspace_id: this.workspace, actor_ids, start_date: start, time_zone: this.zone, allow_missing: true,
      });
      if (this.disposed || answer.start_date !== start) return;
      this.recordsBegin = answer.records_begin;
      for (const item of answer.items) {
        const state = this.cards.get(item.actor_id);
        if (!state || !actor_ids.includes(item.actor_id) || !state.ranges.has(start)) continue;
        state.ranges.get(start).days = item.days;
        state.activity = item.activity;
        this.paintActivity(state);
        if (state.start === start) this.paint(state);
      }
    } catch {
      // The next visibility refresh can retry without disturbing the card.
    } finally {
      this.reading = false;
      // Recheck the local date after a response, which may have crossed midnight.
      void this.refresh();
    }
  }

  async openDay(state, date, opener) {
    if (this.dialog || this.disposed) return;
    const { doc } = this;
    const dialog = element(doc, 'dialog', 'team-sheet agent-calendar-dialog');
    this.dialog = dialog;
    const header = element(doc, 'header', 'team-sheet-header');
    const title = element(doc, 'h2', '', `${state.name} · ${longDate.format(Date.parse(date))}`);
    title.id = 'team-calendar-dialog-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const close = button(doc, 'Close day summary', '✕', () => dialog.close());
    const content = element(doc, 'div', 'team-sheet-content');
    const status = element(doc, 'p', 'agent-calendar-summary-count', 'Reading day…');
    status.setAttribute('role', 'status');
    header.append(title, close);
    content.append(status);
    dialog.append(header, content);
    this.host.append(dialog);
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (this.dialog === dialog) this.dialog = null;
      const current = this.cards.get(state.actor);
      const target = current?.buttons.get(date) ?? opener;
      if (target.isConnected && !target.disabled) target.focus();
      else if (current?.section.isConnected) current.section.focus();
    });
    dialog.showModal();
    close.focus();
    try {
      const answer = await this.read('workspace_team_card_day', {
        workspace_id: this.workspace, actor_id: state.actor, date, time_zone: this.zone,
      });
      if (!dialog.open || this.disposed) return;
      status.textContent = `${answer.post_count} ${answer.post_count === 1 ? 'post' : 'posts'}`;
      const topics = element(doc, 'ul', 'agent-card-topic-list');
      topics.append(...answer.topics.map(item => this.renderTopic(item)));
      const outputs = element(doc, 'div', 'agent-calendar-outputs');
      if (answer.topics.length) content.append(element(doc, 'h3', 'agent-card-label', 'Topics'), topics);
      content.append(element(doc, 'h3', 'agent-card-label', 'Outputs'), outputs);
      try {
        await this.renderOutputs(outputs, answer);
      } catch {
        if (dialog.open) outputs.textContent = 'Day outputs could not be read.';
      }
    } catch {
      if (dialog.open) status.textContent = 'The day summary could not be read.';
    }
  }

  dispose() {
    this.disposed = true;
    this.dialog?.close();
  }
}
