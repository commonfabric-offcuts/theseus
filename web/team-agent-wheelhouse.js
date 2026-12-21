import { actorName } from './actor-names.mjs';
import { arrange } from './topic-navigation.mjs';
import { cardAttribute, cardText } from './team-card-fields.js';

const OUTPUT_LIMIT = 6;
const RECENT_WORK = 10 * 60_000;

function words(count, one, many = one + 's') {
  return `${count} ${count === 1 ? one : many}`;
}

function node(doc, tag, className, text = '') {
  const value = doc.createElement(tag);
  value.className = className;
  value.textContent = text;
  return value;
}

export function wheelhouseActivity(agents, activityOf) {
  let axis = [];
  const readings = agents.map(agent => {
    const hours = activityOf(agent.actor_id)?.hours ?? [];
    if (hours.length && (!axis.length || hours.at(-1).start_ms > axis.at(-1).start_ms)) axis = hours;
    return { agent, hours };
  });
  const starts = axis.map(hour => hour.start_ms);
  let peak = 1, total = 0;
  const rows = readings.map(({ agent, hours }) => {
    const counts = new Map(hours.map(hour => [hour.start_ms, hour.act_count]));
    const shares = starts.map(start => counts.get(start));
    const loaded = shares.length > 0 && shares.every(count => count !== undefined);
    const acts = loaded ? shares.reduce((sum, count) => sum + count, 0) : 0;
    if (loaded) peak = Math.max(peak, ...shares);
    total += acts;
    return { agent, hours: shares, total: acts, loaded };
  });
  rows.sort((left, right) => right.total - left.total);
  return { starts, rows, peak, total };
}

export function wheelhouseOutputs(authors, readOf) {
  // Equal timestamps retain team order and each agent's Core preview order.
  return authors.flatMap(author => (readOf(author.actor)?.outputs ?? []).slice(0, OUTPUT_LIMIT)
    .map(output => ({ author, output })))
    .sort((left, right) => (right.output.recorded_ms ?? -Infinity) - (left.output.recorded_ms ?? -Infinity))
    .slice(0, OUTPUT_LIMIT);
}

export class AgentWheelhouse {
  constructor(doc, calendar, outputs) {
    Object.assign(this, { calendar, outputs, doc, members: [], mounted: new Map() });
    const root = this.root = node(doc, 'section', 'agent-wheelhouse');
    root.setAttribute('aria-label', 'Team activity and outputs');
    root.hidden = true;
    const summary = node(doc, 'div', 'agent-wheelhouse-summary');
    const team = node(doc, 'span', 'agent-card-label', 'Team');
    this.summary = node(doc, 'span', 'agent-wheelhouse-counts');
    this.waits = node(doc, 'span', 'agent-wheelhouse-waits');
    summary.append(team, this.summary, this.waits);
    this.hoursNote = node(doc, 'span', 'agent-wheelhouse-note');
    this.retryHours = this.retryButton('activity', () => calendar.retryTeam());
    const hours = this.heading('12 hours', this.hoursNote, this.retryHours);
    this.rows = node(doc, 'ul', 'agent-wheelhouse-rows');
    this.rows.setAttribute('role', 'list');
    this.axis = node(doc, 'li', 'agent-wheelhouse-axis');
    this.axis.setAttribute('aria-hidden', 'true');
    this.axisHours = node(doc, 'div', 'agent-wheelhouse-axis-hours');
    this.axis.append(this.axisHours);
    this.outputsNote = node(doc, 'span', 'agent-wheelhouse-note');
    this.retryOutputs = this.retryButton('outputs', () => outputs.retryTeam());
    const outputHeading = this.heading('Outputs', this.outputsNote, this.retryOutputs);
    this.tiles = node(doc, 'div', 'agent-output-grid agent-wheelhouse-outputs');
    this.emptyOutputs = node(doc, 'p', 'agent-wheelhouse-note', 'No outputs in the last two weeks');
    this.emptyOutputs.hidden = true;
    this.outputStatus = node(doc, 'p', 'agent-card-empty');
    this.outputStatus.setAttribute('role', 'status');
    this.outputStatus.hidden = true;
    this.tip = node(doc, 'div', 'agent-wheelhouse-tip');
    this.tip.setAttribute('aria-hidden', 'true');
    this.tipCount = node(doc, 'strong', '');
    this.tipTime = doc.createTextNode('');
    this.tip.append(this.tipCount, this.tipTime);
    this.tip.hidden = true;
    this.spoken = node(doc, 'div', 'sr-only');
    this.spoken.setAttribute('role', 'status');
    root.append(summary, hours, this.rows, outputHeading, this.tiles, this.emptyOutputs, this.outputStatus, this.tip, this.spoken);
    this.clock = new Intl.DateTimeFormat('en-US', { timeZone: calendar.zone, hour: 'numeric', minute: '2-digit' });
    this.zone = new Intl.DateTimeFormat('en-US', { timeZone: calendar.zone, timeZoneName: 'short' });
    this.resize = new doc.defaultView.ResizeObserver(() => this.placeTip());
    this.resize.observe(root);
  }

  heading(label, note, retry) {
    const heading = node(this.doc, 'h2', 'agent-wheelhouse-heading');
    note.tabIndex = -1;
    heading.append(node(this.doc, 'span', 'agent-card-label', label), note, retry);
    return heading;
  }

  retryButton(section, action) {
    const retry = node(this.doc, 'button', 'agent-wheelhouse-retry', 'Retry');
    retry.type = 'button';
    retry.hidden = true;
    retry.setAttribute('aria-label', 'Retry reading team ' + section);
    retry.onclick = action;
    return retry;
  }

  coverage(note, retry, words, failed) {
    cardText(note, words);
    if (!failed && this.doc.activeElement === retry) note.focus({ preventScroll: true });
    retry.hidden = !failed;
  }

  setTeam(members, waitingByAgent, page) {
    Object.assign(this, { members, waitingByAgent, page });
    this.root.hidden = !members.length;
    this.paint();
  }

  paint() {
    if (!this.members.length) {
      this.clearTip();
      arrange(this.rows, []);
      this.mounted.clear();
      if (this.outputKey) this.paintOutputs([]);
      return;
    }
    const now = Date.now();
    const count = this.members.length;
    const busy = this.members.filter(agent => agent.now?.state === 'working' ||
      (now - (agent.last_recorded_act?.recorded_ms ?? -Infinity)) < RECENT_WORK).length;
    const waiting = this.members.filter(agent => this.waitingByAgent?.[agent.actor_id]?.count > 0).length;
    cardText(this.summary, words(count, 'agent') + (busy ? ` · ${busy} working` : ''));
    this.waits.hidden = !waiting;
    cardText(this.waits, waiting ? `${waiting} waiting on you` : '');

    const hoursFailed = actor => this.calendar.teamRange(actor)?.failed;
    const layout = wheelhouseActivity(this.members, actor => hoursFailed(actor) ? null : this.calendar.team.get(actor)?.activity);
    const { starts, total } = layout;
    this.starts = starts;
    const hoursRead = layout.rows.filter(row => row.loaded).length;
    this.coverage(this.hoursNote, this.retryHours, hoursRead === count ? words(total, 'act') + ' · one scale for everyone'
      : `${hoursRead} of ${count} agents`, this.members.some(agent => hoursFailed(agent.actor_id)));
    const next = new Map();
    const authors = new Map();
    for (const row of layout.rows) {
      const actor = row.agent.actor_id;
      const view = this.mounted.get(actor) ?? this.mountRow(actor);
      const author = { actor, name: actorName(row.agent), color: this.page.color(actor, 'agent') };
      authors.set(actor, author);
      this.paintRow(view, row, author, layout);
      next.set(actor, view);
    }
    this.mounted = next;
    const active = this.touchRow ?? this.doc.activeElement?.closest('.agent-wheelhouse-row');
    const nodes = [...next.values()].map(view => view.row);
    if (starts.length) nodes.push(this.axis);
    arrange(this.rows, nodes, active);
    for (let i = 0; i < starts.length; i++) {
      const at = starts[i];
      const label = this.axisHours.children[i] ?? this.axisHours.appendChild(node(this.doc, 'span', ''));
      const current = i === starts.length - 1;
      label.toggleAttribute('data-now', current);
      cardText(label, current ? 'now' : this.clock.formatToParts(at).find(part => part.type === 'hour').value);
    }
    while (this.axisHours.children.length > starts.length) this.axisHours.lastElementChild.remove();
    if (this.tipSlot && this.root.contains(this.tipSlot) && !this.tipSlot.hasAttribute('data-unread-hour')) this.readTip();
    else this.clearTip();
    const outputAuthors = this.members.map(agent => authors.get(agent.actor_id))
      .filter(author => !this.outputs.teamReadFailed(author.actor) && this.outputs.cache.has(author.actor));
    this.coverage(this.outputsNote, this.retryOutputs, outputAuthors.length === count ? 'newest 6 across the team'
      : `newest from ${outputAuthors.length} of ${count} agents`, this.members.some(agent => this.outputs.teamReadFailed(agent.actor_id)));
    this.paintOutputs(wheelhouseOutputs(outputAuthors, actor => this.outputs.cache.get(actor)), outputAuthors.length === count, now);
  }

  paintOutputs(entries, complete = false, now = Date.now()) {
    this.emptyOutputs.hidden = Boolean(entries.length) || !complete;
    const key = JSON.stringify(entries);
    if (key !== this.outputKey) {
      this.outputs.paintTeam(this.tiles, entries, this.outputStatus, this.mounted.values().next().value?.row);
      this.outputKey = key;
    }
    this.outputs.refreshTeamDates(this.tiles, now);
  }

  mountRow(actor) {
    const { doc } = this;
    const row = node(doc, 'li', 'agent-wheelhouse-row');
    row.dataset.wheelhouseActor = actor;
    row.tabIndex = 0;
    row.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Enter');
    const pill = node(doc, 'button', 'person-pill agent-pill');
    pill.type = 'button';
    pill.tabIndex = -1;
    const name = node(doc, 'span', 'pill-name');
    pill.append(name);
    const bars = node(doc, 'div', 'agent-wheelhouse-bars');
    bars.setAttribute('aria-hidden', 'true');
    const total = node(doc, 'span', 'agent-wheelhouse-total');
    total.setAttribute('aria-hidden', 'true');
    row.append(pill, bars, total);
    const view = { row, name, pill, bars, total, slots: new Map() };
    const visit = () => { this.clearTip(); this.page.revealWheelhouseAgent(actor); };
    pill.onclick = visit;
    row.addEventListener('focus', () => {
      if (this.touch == null && !row.contains(this.tipSlot ?? null)) {
        this.inspect([...view.slots.values()].at(-1), true);
      }
    });
    row.addEventListener('focusout', event => {
      if (!row.contains(event.relatedTarget) && row.contains(this.tipSlot ?? null) && this.touch == null) this.clearTip();
    });
    row.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.target !== row || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        visit();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const slots = [...view.slots.values()];
        const from = slots.indexOf(this.tipSlot);
        const to = Math.max(0, Math.min(slots.length - 1, (from < 0 ? slots.length - 1 : from) +
          (event.key === 'ArrowLeft' ? -1 : 1)));
        this.inspect(slots[to], true);
      } else if (event.key === 'Escape' && this.tipSlot) {
        event.preventDefault();
        this.clearTip();
      }
    });
    const touchHour = event => {
      const box = bars.getBoundingClientRect(), slots = [...view.slots.values()];
      const index = Math.floor((event.clientX - box.left) / box.width * slots.length);
      this.inspect(slots[Math.max(0, Math.min(slots.length - 1, index))]);
    };
    const pointerHour = event => {
      const slot = event.target.closest('[data-wheelhouse-hour]');
      if (slot) this.inspect(slot);
    };
    bars.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch') {
        pointerHour(event);
        return;
      }
      if (!event.isPrimary) return;
      this.touch = event.pointerId;
      this.touchRow = row;
      bars.setPointerCapture(event.pointerId);
      touchHour(event);
    });
    bars.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') {
        if (event.pointerId === this.touch) touchHour(event);
      } else pointerHour(event);
    });
    bars.addEventListener('pointerleave', event => {
      if (event.pointerType !== 'touch') this.clearTip();
    });
    bars.addEventListener('pointerup', event => {
      if (event.pointerId !== this.touch) return;
      this.touch = null;
      this.touchRow = null;
      this.dismiss = setTimeout(() => this.clearTip(), 1600);
    });
    bars.addEventListener('pointercancel', event => {
      if (event.pointerId !== this.touch) return;
      this.touch = null;
      this.touchRow = null;
      this.clearTip();
    });
    return view;
  }

  paintRow(view, row, author, { starts, peak }) {
    const { doc } = this;
    const { name, color } = author;
    if (view.color !== color) {
      if (view.color) view.row.classList.remove('agent-' + view.color);
      if (color) view.row.classList.add('agent-' + color);
      view.color = color;
    }
    const { loaded } = row;
    const total = row.total ? words(row.total, 'act') : loaded ? 'idle' : '—';
    cardText(view.name, name);
    cardAttribute(view.pill, 'title', name);
    cardAttribute(view.pill, 'aria-label', name);
    cardAttribute(view.row, 'aria-label', name + ' · ' + (loaded ? total : 'Activity unavailable'));
    cardText(view.total, total);
    view.bars.toggleAttribute('data-unread', !loaded);
    const slots = new Map();
    for (const [index, start] of starts.entries()) {
      const count = loaded ? row.hours[index] : undefined;
      let slot = view.slots.get(start);
      if (!slot) {
        slot = node(doc, 'span', 'agent-wheelhouse-hour');
        slot.dataset.wheelhouseHour = start;
        slot.append(node(doc, 'span', 'agent-wheelhouse-bar'));
      }
      const share = String((count ?? 0) / peak);
      if (slot.style.getPropertyValue('--share') !== share) slot.style.setProperty('--share', share);
      slot.toggleAttribute('data-zero', !count);
      slot.toggleAttribute('data-now', index === starts.length - 1);
      slot.toggleAttribute('data-unread-hour', count === undefined);
      if (count !== undefined) slot.dataset.count = count;
      slots.set(start, slot);
    }
    view.slots = slots;
    arrange(view.bars, [...slots.values()]);
  }

  hourWords(start, end) {
    const parts = stamp => {
      const values = Object.fromEntries(this.clock.formatToParts(stamp).map(part => [part.type, part.value]));
      return { time: values.hour + (values.minute === '00' ? '' : ':' + values.minute), period: values.dayPeriod };
    };
    const first = parts(start);
    if (end === undefined) return `${first.time} ${first.period}–now`;
    const last = parts(end);
    if (first.time === last.time && first.period === last.period) {
      const zoneName = stamp => this.zone.formatToParts(stamp).find(part => part.type === 'timeZoneName')?.value;
      return `${first.time} ${first.period} ${zoneName(start)}–${last.time} ${last.period} ${zoneName(end)}`;
    }
    return `${first.time}${last.period !== first.period ? ' ' + first.period : ''}–${last.time} ${last.period}`;
  }

  inspect(slot, announce = false) {
    if (!slot || slot.hasAttribute('data-unread-hour')) {
      this.clearTip();
      return;
    }
    clearTimeout(this.dismiss);
    if (this.tipSlot !== slot) {
      this.tipSlot?.removeAttribute('data-active');
      this.tipSlot = slot;
      slot.setAttribute('data-active', '');
    }
    this.readTip(announce);
  }

  readTip(announce = false) {
    const slot = this.tipSlot;
    const start = Number(slot.dataset.wheelhouseHour);
    const end = this.starts[this.starts.indexOf(start) + 1];
    const count = words(Number(slot.dataset.count), 'act');
    const range = ' · ' + this.hourWords(start, end);
    cardText(this.tipCount, count);
    if (this.tipTime.data !== range) this.tipTime.data = range;
    this.tip.hidden = false;
    this.placeTip();
    if (announce) cardText(this.spoken, count + range);
  }

  placeTip() {
    if (!this.tipSlot || this.tip.hidden || !this.root.contains(this.tipSlot)) return;
    const root = this.root.getBoundingClientRect();
    const hour = this.tipSlot.getBoundingClientRect();
    const half = this.tip.offsetWidth / 2;
    const center = hour.left - root.left + hour.width / 2;
    this.tip.style.left = `${Math.max(half, Math.min(center, root.width - half))}px`;
    this.tip.style.top = `${hour.top - root.top - 5}px`;
  }

  clearTip() {
    clearTimeout(this.dismiss);
    this.tipSlot?.removeAttribute('data-active');
    this.tipSlot = null;
    this.tip.hidden = true;
    cardText(this.spoken, '');
  }

  dispose() {
    this.clearTip();
    this.resize.disconnect();
    this.root.remove();
  }
}
