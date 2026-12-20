import { actorId, actorName, paintActorChoice } from './actor-names.mjs';
import { arrange } from './topic-navigation.mjs';

const agent = row => row.kind !== 'person' && row.kind !== 'human';
export const topicWorker = row => agent(row) && row.enabled !== false && !row.retired && !row.seat_ended && row.seat_state !== 'ended';

export class TopicAgentRoster {
  constructor(page) {
    Object.assign(this, { page, doc: page.doc, ...page.topicAgents.roster });
    this.sectionHeader = this.node('header', 'topic-roster-heading');
    this.backHost = page.back.parentElement;
    this.backLabel = page.back.textContent;
    this.heading = this.node('h2', '', 'In this topic');
    this.hint = this.node('span', '', 'The agents in this topic · they get its messages');
    this.sectionHeader.append(this.heading, this.hint);
    this.firstButton = this.button('', 'topic-first-message');
    this.firstButton.hidden = true;
    this.firstButton.setAttribute('aria-haspopup', 'dialog');
    this.firstDestination = this.node('span', 'first-message-destination');
    const title = this.node('span', 'first-message-title');
    title.append('“', this.firstDestination, '”');
    this.firstHint = this.node('span', 'first-message-hint');
    this.firstHint.append('Starts a dossier in ', title,
      this.node('span', 'first-message-hint-tail', ' · their replies land there'));
    this.firstButton.append(this.node('span', '', 'Write the first message…'), this.firstHint);
    this.firstButton.onclick = () => {
      const addressees = this.firstAddressees();
      if (addressees.length && this.firstMessage?.available()) this.firstMessage.open(this.firstButton, addressees);
    };
    this.line = this.node('div', 'topic-roster-add');
    this.label = this.node('span', 'topic-roster-label');
    this.outcome = this.node('strong');
    this.label.append('Add from ', this.outcome, ':');
    this.team = this.node('span', 'topic-roster-choices');
    this.other = this.button('Other agents ›', 'topic-roster-other');
    this.other.setAttribute('aria-expanded', 'false');
    this.other.onclick = () => { void this.showOther(!this.expanded); };
    this.others = this.node('span', 'topic-roster-choices topic-roster-outside');
    this.error = this.node('p', 'team-note');
    this.error.setAttribute('role', 'status');
    this.none = this.node('em', 'topic-roster-none', 'everyone on the team is here');
    this.line.append(this.label, this.team, this.none, this.other, this.others);
    if (page.management) {
      const create = page.management.add;
      create.textContent = 'New agent…';
      create.classList.add('topic-roster-create');
      this.line.append(create);
    }
    this.host = this.node('section', 'topic-agent-roster');
    this.host.append(this.sectionHeader, this.line, this.error, this.firstButton);
    this.buttons = new Map();
    this.short = new Map();
    this.arrivals = new Set();
  }

  node(tag, className = '', words) {
    const element = this.doc.createElement(tag);
    if (className) element.className = className;
    if (words !== undefined) element.textContent = words;
    return element;
  }

  button(words, className) {
    const button = this.node('button', className, words);
    button.type = 'button';
    return button;
  }

  rows(team) {
    const byId = new Map(team.map(row => [row.actor_id, row]));
    const created = this.creationMember(byId);
    return this.state().people.filter(agent).map(person =>
      byId.get(person.actor_id) ?? (person.actor_id === created?.id
        ? { ...person, name: created.name, kind: created.runtime, seat_state: created.seat_state }
        : { ...person, topicOnly: true }));
  }

  // Topic participation may arrive before the Team snapshot. The creation
  // receipt already confirms this member, and the snapshot takes over once read.
  creationMember(byId) {
    const { workspace, draft, arrival } = this.page;
    const receipts = draft?.creation.record?.receipts;
    const created = receipts?.agent?.result;
    const teamCommitted = created?.workspace_id === workspace || receipts?.['team:' + workspace]?.result?.present === true;
    const recent = created && teamCommitted ? {
      ...created.agent, runtime: created.seat ? 'hosted' : 'mac', seat_state: created.seat?.state,
    } : arrival?.onTeam ? arrival.agent : null;
    if (!recent) return null;
    if (byId.has(recent.id)) this.seenCreation = recent.id;
    return recent.id === this.seenCreation ? null : recent;
  }

  async showOther(expanded) {
    this.expanded = this.page.outside = expanded;
    this.paint(this.page.answer);
    if (!expanded || this.readingDirectory) return;
    this.readingDirectory = true;
    this.directoryError = '';
    try {
      await this.readDirectory();
    } catch (error) {
      this.directoryError = error.message || 'Other agents could not be read.';
    } finally {
      this.readingDirectory = false;
      if (this.page.current()) this.paint(this.page.answer);
    }
  }

  focus() {
    (this.other.hidden ? this.page.backTarget() : this.other).focus({ preventScroll: true });
  }

  focusChoice(member) {
    const choice = this.buttons.get(member);
    if (!choice) return false;
    lightRosterTarget(choice);
    return true;
  }

  paint(answer) {
    this.host.hidden = !answer;
    if (!answer) { this.paintFirst(); return; }
    const { people, busy, mayAdd, error } = this.state();
    const here = people.filter(agent);
    const joined = new Set(here.map(actorId));
    const teamIds = new Set(answer.items.map(actorId));
    const team = answer.items.filter(topicWorker);
    const addable = team.filter(row => !joined.has(actorId(row)));
    const otherCount = Number.isSafeInteger(answer.directory_agents) ? Math.max(0, answer.directory_agents -
      team.length - here.filter(row => topicWorker(row) && !teamIds.has(actorId(row))).length) : null;
    const picking = Boolean(this.firstMessage?.empty());
    this.heading.textContent = picking ? 'Pick who works here' : `In this topic · ${here.length}`;
    this.hint.textContent = picking ? "Agents you add here get this topic's messages." :
      'The agents in this topic · they get its messages';
    const back = this.page.back;
    if (picking !== this.sectionHeader.hasAttribute('data-pick-topic-agents')) {
      const focus = this.doc.activeElement === back;
      this.sectionHeader.toggleAttribute('data-pick-topic-agents', picking);
      back.textContent = picking ? 'Go to the feed ›' : this.backLabel;
      (picking ? this.sectionHeader : this.backHost).append(back);
      if (focus) back.focus({ preventScroll: true });
    }
    this.outcome.textContent = `${answer.title} team`;
    this.line.hidden = !mayAdd && this.page.management?.add.hidden !== false;
    this.label.hidden = !mayAdd;
    this.none.hidden = !mayAdd || addable.length > 0;
    this.other.hidden = !mayAdd || (!this.expanded && otherCount === 0);
    this.other.textContent = this.expanded ? 'Other agents ⌄' :
      `Other agents${otherCount === null ? '' : ` · ${otherCount}`} ›`;
    this.other.setAttribute('aria-expanded', String(Boolean(this.expanded)));
    this.others.hidden = !mayAdd || !this.expanded;
    const otherRows = this.expanded && mayAdd ? this.directory().filter(row =>
      topicWorker(row) && !teamIds.has(actorId(row)) && !joined.has(actorId(row))) : [];
    const active = this.doc.activeElement;
    const choices = (rows, outside) => rows.map(row => this.choice(row, busy, outside));
    const onTeam = choices(mayAdd ? addable : [], false);
    const outside = choices(otherRows, true);
    arrange(this.team, onTeam, this.team.contains(active) ? active : null);
    arrange(this.others, outside, this.others.contains(active) ? active : null);
    const shown = new Set([...onTeam, ...outside]);
    for (const [id, button] of this.buttons) if (!shown.has(button)) this.buttons.delete(id);
    this.error.textContent = error || (this.expanded ? this.directoryError : '') || '';
    this.error.hidden = !this.error.textContent;
    this.paintFirst();
  }

  firstAddressees() {
    return this.page.answer ? this.state().people.filter(topicWorker).map(actorId) : [];
  }

  paintFirst() {
    const first = this.firstMessage;
    this.firstButton.hidden = !first?.available() || !this.firstAddressees().length;
    if (!this.firstButton.hidden) {
      const title = first.title().trim();
      this.firstDestination.textContent = title;
      this.firstHint.setAttribute('aria-description', title);
    }
  }

  choice(row, busy, outside) {
    const id = actorId(row);
    let button = this.buttons.get(id);
    if (!button) {
      button = this.button('', 'topic-roster-choice');
      this.buttons.set(id, button);
    }
    const label = this.page.personChoice(row, this.page.answer.items);
    const arrival = button.classList.contains('team-card-arrival') ? 'team-card-arrival' : '';
    button.className = ['topic-roster-choice', this.color({ ...row, actor_id: id }), arrival].filter(Boolean).join(' ');
    button.textContent = `+ ${label}`;
    button.setAttribute('aria-label', `Add ${label}`);
    button.setAttribute('aria-disabled', String(busy));
    button.toggleAttribute('data-outside', outside);
    button.onclick = async () => {
      if (!this.page.current() || button.getAttribute('aria-disabled') === 'true') return;
      const focused = this.doc.activeElement === button;
      if (await this.change({ ...row, actor_id: id, kind: 'agent' }, true) && focused &&
          this.page.current() && this.doc.activeElement === this.doc.body) {
        const group = outside ? this.others : this.team;
        (group.firstElementChild ?? (!this.other.hidden ? this.other : this.page.backTarget())).focus();
      }
    };
    return button;
  }

  shortCard(row) {
    const id = row.actor_id;
    let entry = this.short.get(id);
    if (!entry) {
      const card = this.node('article', 'team-card team-agent-card topic-only-agent');
      card.dataset.teamActor = id;
      card.dataset.cardLook = 'agent';
      card.dataset.teamIdentity = id;
      card.dataset.teamIdentityKind = 'agent';
      const head = this.node('header', 'agent-card-header');
      const title = this.node('h2', 'person-pill');
      const name = this.node('span', 'pill-name');
      title.append(name);
      head.append(title);
      const membership = this.node('p', 'topic-only-membership');
      const waiting = this.button('', 'topic-only-wait');
      card.append(head, membership, waiting);
      entry = { card, name, membership, waiting };
      this.short.set(id, entry);
    }
    const family = this.page.color(id);
    if (entry.family && entry.family !== family) entry.card.classList.remove(`agent-${entry.family}`);
    if (family && !entry.card.classList.contains(`agent-${family}`)) entry.card.classList.add(`agent-${family}`);
    entry.family = family;
    paintActorChoice(entry.name, id, actorName(row));
    const membership = `In this topic only · not on ${this.page.answer.title}'s team`;
    if (entry.membership.textContent !== membership) entry.membership.textContent = membership;
    const wait = this.page.topicAgents.waiting?.(id);
    const first = wait?.first_message_id ?? wait?.first;
    const hidden = !wait?.count || !first;
    if (entry.waiting.hidden !== hidden) entry.waiting.hidden = hidden;
    const words = `${wait?.count ?? 0} waiting on you here ›`;
    if (entry.waiting.textContent !== words) entry.waiting.textContent = words;
    entry.waiting.onclick = () => this.openWait(wait);
    this.page.buttons.set(id, new Map([['topic-waiting', entry.waiting]]));
    return entry.card;
  }

  painted(rows, cards) {
    const present = new Set(rows.map(row => row.actor_id));
    for (const id of this.short.keys()) if (!present.has(id)) this.short.delete(id);
    for (const card of cards) if (this.arrivals.delete(card.dataset.teamActor)) card.classList.add('team-card-arrival');
  }
}

export function lightRosterTarget(target) {
  if (target.classList.contains('team-card-arrival')) {
    target.classList.remove('team-card-arrival');
    // Restart the same arrival light on a second press of the same name.
    void target.offsetWidth;
  }
  target.classList.add('team-card-arrival');
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'center' });
}
