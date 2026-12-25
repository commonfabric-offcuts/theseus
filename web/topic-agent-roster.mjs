import { actorId, actorName, paintActorChoice } from './actor-names.mjs';
import { arrange } from './topic-navigation.mjs';
import { glyph } from './glyphs.mjs';
import { glideShelf, unfoldMotion } from './fold-motion.mjs';

const peopleFirst = (a, b) => Number(agent(a)) - Number(agent(b));
const participant = (row, id = actorId(row)) => ({ ...row, actor_id: id, kind: agent(row) ? 'agent' : 'human' });
const svgNS = 'http://www.w3.org/2000/svg';

function rosterPicture(doc, isAgent) {
  const svg = doc.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const outline = doc.createElementNS(svgNS, 'path');
  outline.setAttribute('d', isAgent
    ? 'M2.5 10.5 7.6 13.6 12 3.5l4.4 10.1 5.1-3.1-3.7 9.5H6.2Z M7.6 13.6h8.8'
    : 'M12 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7 M5.5 20v-1.2c0-2.9 2.8-5.3 6.5-5.3s6.5 2.4 6.5 5.3V20');
  outline.setAttribute('stroke', 'currentColor');
  outline.setAttribute('stroke-width', '1.7');
  outline.setAttribute('stroke-linecap', 'round');
  outline.setAttribute('stroke-linejoin', 'round');
  outline.setAttribute('fill', 'none');
  if (isAgent) {
    const sail = doc.createElementNS(svgNS, 'path');
    sail.setAttribute('d', 'M12 3.5l4.4 10.1H12Z');
    sail.setAttribute('fill', 'currentColor');
    sail.setAttribute('fill-opacity', '.55');
    svg.append(sail);
  }
  svg.append(outline);
  return svg;
}

const words = (node, value) => { if (node.textContent !== value) node.textContent = value; };

const agent = row => row.kind !== 'person' && row.kind !== 'human';
export const topicWorker = row => agent(row) && row.enabled !== false && !row.retired && !row.seat_ended && row.seat_state !== 'ended';

// A closed or archived dossier need not have a message in the loaded Feed window.
export function topicHasNoDossiers(views) {
  const counts = views.dossierPaging?.counts;
  return views.messageTarget === null && !views.messages.size && !(counts?.open_dossiers ?? counts?.open) && !counts?.archived;
}

export class TopicAgentRoster {
  constructor(page, activity) {
    Object.assign(this, { page, activity, doc: page.doc, ...page.topicAgents.roster });
    this.sectionHeader = this.node('header', 'knowledge-materials-head topic-roster-heading');
    this.backHost = page.back.parentElement;
    this.backLabel = page.back.textContent;
    this.hint = this.node('span', 'knowledge-resource-count');
    const heading = this.node('h2');
    const arrow = this.node('span', 'topic-roster-chevron', '›');
    arrow.setAttribute('aria-hidden', 'true');
    this.toggle = this.button('', 'topic-roster-toggle');
    this.toggle.append(arrow, this.node('span', 'knowledge-small-caps', 'Agents and people'), this.hint);
    heading.append(this.toggle);
    this.sectionHeader.append(heading);
    this.foldKey = 'theseus-topic-roster:' + JSON.stringify([this.instanceId, this.reader, page.topicAgents.topicId]);
    try {
      const saved = this.doc.defaultView.localStorage.getItem(this.foldKey);
      if (saved === 'open' || saved === 'closed') this.choice = saved === 'open';
    } catch { /* Device storage is optional. */ }
    this.toggle.onclick = () => {
      this.choice = !this.shelfOpen;
      this.showShelf(this.choice, true);
      try { this.doc.defaultView.localStorage.setItem(this.foldKey, this.choice ? 'open' : 'closed'); }
      catch { /* Keep the choice for this visit. */ }
    };

    this.firstButton = this.button('', 'topic-first-message');
    this.firstButton.hidden = true;
    this.firstButton.setAttribute('aria-haspopup', 'dialog');
    this.firstHint = this.node('span', 'first-message-hint');
    this.firstButton.append(glyph('pencil', this.doc, 16),
      this.node('span', '', 'Write the first message…'), this.firstHint);
    this.firstButton.onclick = () => {
      const addressees = this.firstAddressees().map(actorId);
      if (addressees.length && this.firstMessage?.available()) this.firstMessage.open(this.firstButton, addressees);
    };
    this.hereHeading = this.node('h3');
    this.teamHeading = this.node('h3');
    this.here = this.node('section', 'knowledge-resource-group topic-roster-here');
    this.team = this.node('section', 'knowledge-resource-group topic-roster-team');
    this.other = this.button('', 'topic-roster-other');
    this.other.setAttribute('aria-expanded', 'false');
    this.otherLabel = this.node('span', 'knowledge-small-caps');
    this.chevron = this.node('span', 'topic-roster-chevron', '›');
    this.chevron.setAttribute('aria-hidden', 'true');
    this.preview = this.node('span', 'topic-roster-preview');
    this.other.append(this.otherLabel, this.chevron);
    this.other.onclick = () => { void this.showOther(!this.expanded); };
    const directoryTitle = this.node('h3');
    directoryTitle.append(this.other);
    this.otherHeading = this.node('div', 'topic-roster-disclosure');
    this.otherHeading.append(directoryTitle, this.preview);
    this.chips = new Map();
    this.more = this.button('', 'topic-roster-more');
    this.more.onclick = () => {
      this.other.focus({ preventScroll: true });
      void this.showOther(true);
    };
    this.others = this.node('section', 'knowledge-resource-group topic-roster-outside');
    this.none = this.node('p', 'knowledge-empty topic-roster-none', 'Everyone on the team is here');
    this.error = this.node('p', 'team-note');
    this.error.setAttribute('role', 'status');
    this.grid = this.node('div', 'knowledge-grid');
    this.grid.append(this.here, this.team, this.others);
    const shelf = this.node('div', 'knowledge-shelf');
    shelf.append(this.grid);
    this.fold = this.node('div', 'topic-roster-fold');
    this.fold.append(shelf);
    this.host = this.node('section', 'topic-agent-roster');
    this.host.append(this.sectionHeader, this.fold, this.error, this.firstButton);
    if (page.management) this.newAgent = this.addTile('New agent…', 'topic-roster-create team-add-agent', page.management.add);
    this.newPerson = this.addTile('Add person…', 'topic-roster-person-add');
    this.newPerson.firstElementChild.onclick = () => this.openPeople(this.newPerson.firstElementChild);
    this.summary = this.node('div', 'topic-roster-summary');
    this.faces = this.node('span', 'topic-roster-faces');
    this.faces.setAttribute('aria-hidden', 'true');
    this.addAgent = this.shortcut('New agent', 'agent', this.newAgent);
    this.addPerson = this.shortcut('Add person', 'person', this.newPerson);
    this.summary.append(this.faces, this.addAgent, this.addPerson);
    this.sectionHeader.append(this.summary);
    this.tiles = new Map();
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

  addTile(label, className, button = this.button('')) {
    const line = this.node('div', 'topic-pin-line topic-roster-add-tile');
    button.className = `topic-pin-open ${className}`;
    button.replaceChildren(this.node('span', 'topic-pin-icon', '+'), this.node('span', 'topic-pin-name', label));
    button.firstElementChild.setAttribute('aria-hidden', 'true');
    line.append(button);
    return line;
  }

  shortcut(label, kind, tile) {
    const action = this.button('', 'topic-roster-shortcut');
    action.dataset.add = kind;
    action.title = label;
    action.setAttribute('aria-label', label);
    action.append(this.node('span', '', '+'));
    action.onclick = () => {
      if (!this.page.current() || !tile || action.hidden || action.disabled) return;
      // Reveal temporarily, just like a link into the shelf. The tile owns the action.
      this.reveal();
      tile.firstElementChild.click();
    };
    return action;
  }

  paintSummary(here, creation, mayAdd) {
    const faces = here.slice(0, 6).map(row => {
      const tile = this.tiles.get(actorId(row));
      if (!tile.face) {
        tile.face = this.node('span');
        tile.face.append(rosterPicture(this.doc, agent(row)));
      }
      tile.face.className = 'topic-roster-picture ' + this.color(participant(row));
      tile.face.toggleAttribute('data-person', !agent(row));
      tile.face.title = tile.button.title;
      return tile.face;
    });
    arrange(this.faces, faces);
    this.addAgent.hidden = !creation;
    this.addAgent.disabled = !creation || this.newAgent.firstElementChild.disabled;
    this.addPerson.hidden = !mayAdd;
    this.faces.toggleAttribute('data-divider', Boolean(faces.length && (creation || mayAdd)));
  }

  paintPreview(rows, count, expanded, busy) {
    const sample = expanded ? [] : rows.slice(0, 4);
    const chips = sample.map(row => {
      const id = actorId(row);
      let chip = this.chips.get(id);
      if (!chip) {
        chip = this.button('', 'topic-roster-chip');
        chip.dataset.quickAgent = id;
        chip.append(this.node('span', 'topic-roster-cross', '+'), this.node('span', 'topic-roster-name'));
        this.chips.set(id, chip);
      }
      const label = this.page.personChoice(row, rows);
      words(chip.children[1], label);
      chip.title = 'Add ' + label;
      chip.setAttribute('aria-label', chip.title);
      chip.setAttribute('aria-disabled', String(Boolean(busy)));
      chip.onclick = () => {
        if (!busy && this.chips.get(id) === chip && this.page.current()) return this.change(participant(row), true);
      };
      return chip;
    });
    for (const [id, chip] of this.chips) if (!chips.includes(chip)) this.chips.delete(id);
    const more = count - chips.length;
    if (chips.length && more > 0) {
      words(this.more, `and ${more} more ›`);
      chips.push(this.more);
    }
    this.preview.hidden = !chips.length;
    arrange(this.preview, chips, this.doc.activeElement);
  }

  showShelf(open, animate = false) {
    const { fold, toggle } = this;
    const glide = animate && fold.animate && !this.doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = glide && fold.getBoundingClientRect().height;
    this.folding?.cancel();
    this.folding = null;
    this.shelfOpen = open;
    this.summary.hidden = open;
    this.paintCount();
    toggle.setAttribute('aria-expanded', String(open));
    if (!open && fold.contains(this.doc.activeElement)) toggle.focus({ preventScroll: true });
    fold.inert = !open;
    fold.hidden = !open && !glide;
    if (!glide) return;
    const to = open ? fold.getBoundingClientRect().height : 0;
    const motion = this.folding = fold.animate([{ height: from + 'px', overflow: 'clip' },
      { height: to + 'px', overflow: 'clip' }], unfoldMotion);
    motion.onfinish = () => {
      if (this.folding !== motion) return;
      fold.hidden = !open;
      this.folding = null;
    };
  }

  // A link reveals its destination immediately, without changing the reader's preference.
  reveal() {
    if (!this.shelfOpen || this.folding) this.showShelf(true);
  }

  async showOther(expanded) {
    if (expanded) this.reveal();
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
    this.reveal();
    (this.others.hidden ? this.page.backTarget() : this.other).focus({ preventScroll: true });
  }

  focusChoice(member) {
    const choice = this.tiles.get(member)?.button;
    if (!choice) return false;
    this.reveal();
    lightRosterTarget(choice);
    return true;
  }

  paint(answer) {
    this.host.hidden = !answer;
    if (!answer) { this.paintFirst(); return; }
    const { people, busy, mayAdd, manage, error } = this.state();
    const here = [...people].sort(peopleFirst);
    const joined = new Set(here.map(actorId));
    const byId = new Map(answer.items.map(row => [actorId(row), row]));
    const team = answer.items.filter(row => row.enabled !== false && !joined.has(actorId(row)) &&
      (!agent(row) || topicWorker(row))).sort(peopleFirst);
    const otherRows = this.directory().filter(row => topicWorker(row) && !byId.has(actorId(row)) && !joined.has(actorId(row)));
    const counted = Number.isSafeInteger(answer.directory_agents) ? Math.max(0, answer.directory_agents -
      answer.items.filter(topicWorker).length -
      here.filter(row => topicWorker(row) && !byId.has(actorId(row))).length) : 0;
    const otherCount = Math.max(counted, otherRows.length);
    const otherVisible = Boolean(mayAdd && (otherCount || this.expanded));
    const expanded = otherVisible && Boolean(this.expanded);
    const outside = expanded ? otherRows : [];
    const creation = this.newAgent && !this.newAgent.firstElementChild.hidden;
    const layout = JSON.stringify([here.map(actorId), team.map(actorId), outside.map(actorId), otherVisible, expanded, creation, mayAdd]);
    const active = this.doc.activeElement;
    const held = this.grid.contains(active);
    const focusedAgent = active?.dataset.quickAgent;
    const paint = () => {
      const inTopic = here.map(row => this.tile(row, byId.get(actorId(row)), { here: true, busy, mayAdd, manage }));
      const invite = { busy, mayAdd };
      const fromTeam = team.map(row => this.tile(row, row, invite));
      const fromDirectory = outside.map(row => this.tile(row, null, { ...invite, outside: true }));
      const shown = new Set([...here, ...team, ...otherRows].map(actorId));
      for (const id of this.tiles.keys()) if (!shown.has(id)) this.tiles.delete(id);

      this.here.hidden = !inTopic.length;
      words(this.hereHeading, `In this topic · ${here.length}`);
      words(this.teamHeading, `${answer.title || 'Outcome'} team · ${team.length}`);
      this.others.hidden = !otherVisible;
      this.other.setAttribute('aria-expanded', String(expanded));
      words(this.otherLabel, `Other agents · ${otherCount}`);
      this.paintSummary(here, creation, mayAdd);
      this.paintPreview(otherVisible ? otherRows : [], otherCount, expanded, busy);
      arrange(this.here, [this.hereHeading, ...inTopic], active?.closest('.topic-pin-line'));
      arrange(this.team, [this.teamHeading, ...(team.length ? fromTeam : [this.none]),
        ...(creation && !expanded ? [this.newAgent] : []), ...(mayAdd ? [this.newPerson] : [])],
      active?.closest('.topic-pin-line'));
      arrange(this.others, [this.otherHeading, ...(creation && expanded ? [this.newAgent] : []), ...fromDirectory],
        active?.closest('.topic-pin-line'));
      if (held && this.doc.activeElement === this.doc.body) {
        const tile = active?.closest('.topic-pin-line');
        const target = focusedAgent && joined.has(focusedAgent) ? this.tiles.get(focusedAgent).button :
          active.isConnected && !active.closest('[hidden]') ? active :
          tile?.isConnected ? tile.firstElementChild : otherVisible ? this.other : this.page.backTarget();
        target?.focus({ preventScroll: true });
      }
    };
    if (this.layout && this.layout !== layout) this.moveTiles(paint);
    else paint();
    this.layout = layout;

    this.hereCount = here.length;
    this.paintCount();
    words(this.error, error || (expanded ? this.directoryError : '') || '');
    this.error.hidden = !this.error.textContent;
    this.paintFirst();
  }

  paintCount() {
    words(this.hint, `· ${this.hereCount ?? 0} here` + (this.shelfOpen ? " · they get this topic's messages" : ''));
  }

  firstAddressees() {
    return this.page.answer
      ? this.state().people.filter(person => topicWorker(person) && person.receiving !== false) : [];
  }

  paintFirst() {
    const empty = this.empty();
    if (this.wasEmpty !== empty) {
      // A live first post must leave the balloon available for the open pencil's Cancel.
      if (!this.fold.contains(this.pencilOpener?.())) {
        this.showShelf(this.choice ?? empty, this.wasEmpty !== undefined && this.choice === undefined);
      }
      this.wasEmpty = empty;
    }
    const picking = Boolean(this.firstMessage?.empty());
    const back = this.page.back;
    if (picking !== this.sectionHeader.hasAttribute('data-pick-topic-agents')) {
      const focus = this.doc.activeElement === back;
      this.sectionHeader.toggleAttribute('data-pick-topic-agents', picking);
      back.textContent = picking ? 'Go to the feed ›' : this.backLabel;
      (picking ? this.sectionHeader : this.backHost).append(back);
      if (focus) back.focus({ preventScroll: true });
    }
    const first = this.firstMessage, people = this.firstAddressees();
    this.firstButton.hidden = !first?.available() || !people.length;
    if (!this.firstButton.hidden) {
      const recipients = people.map(row => this.page.personChoice(row, people)).join(', ');
      const hint = `to ${recipients} · starts a dossier in “${first.title().trim()}” · their replies land there`;
      words(this.firstHint, hint);
      this.firstHint.title = hint;
    }
  }

  tile(row, member, { here = false, outside = false, busy, mayAdd, manage }) {
    const id = actorId(row), isAgent = agent(row);
    let tile = this.tiles.get(id);
    if (!tile) {
      const line = this.node('div', 'topic-pin-line');
      const button = this.button('', 'topic-pin-open');
      const icon = this.node('span', 'topic-pin-icon');
      const picture = this.node('span', 'topic-roster-picture');
      const plus = this.node('span', 'topic-roster-plus', '+');
      const name = this.node('span', 'topic-pin-name');
      const state = this.node('span', 'topic-roster-state');
      icon.setAttribute('aria-hidden', 'true');
      picture.append(rosterPicture(this.doc, isAgent));
      icon.append(picture, plus);
      button.append(icon, name, state);
      const talk = this.button('', 'topic-roster-action topic-roster-talk');
      talk.append(glyph('conversation', this.doc, 14));
      const remove = this.button('×', 'topic-roster-action topic-roster-remove');
      line.append(button, talk, remove);
      tile = { line, button, name, state, picture, plus, talk, remove };
      this.tiles.set(id, tile);
    }
    const { line, button, name, state, picture, plus, talk, remove } = tile;
    const person = participant(row, id), self = id === this.reader;
    const canRemove = here && !self && manage && (person.outside !== true || person.invited_by === this.reader);
    const label = this.page.personChoice(row, this.page.answer.items);
    const wait = here && isAgent ? this.page.waitSummary(id) : null;
    const activity = isAgent && !outside ? this.activity(member ?? row) : null;
    line.dataset.rosterActor = id;
    line.className = ['topic-pin-line', 'topic-roster-tile', this.color(person)].filter(Boolean).join(' ');
    line.toggleAttribute('data-here', here);
    line.toggleAttribute('data-outside', outside);
    line.toggleAttribute('data-person', !isAgent);
    line.toggleAttribute('data-you', self);
    picture.toggleAttribute('data-busy', Boolean(activity?.busy));
    plus.hidden = here || !mayAdd;
    words(name, label);
    const status = self && !isAgent ? 'you' : outside ? '' : wait?.count ? `${wait.count} waiting on you`
      : isAgent && !member ? 'not on the team' : activity?.text ?? '';
    words(state, status);
    state.hidden = !status;
    state.toggleAttribute('data-wait', Boolean(wait?.count));
    state.title = status;
    button.classList.toggle('topic-roster-choice', !here);
    button.title = label;
    button.setAttribute('aria-label', here ? label : `Add ${label}`);
    if (status) button.setAttribute('aria-description', status);
    else button.removeAttribute('aria-description');
    if (here && !isAgent) button.setAttribute('aria-haspopup', 'menu');
    else button.removeAttribute('aria-haspopup');
    button.setAttribute('aria-disabled', String(Boolean(!here && (busy || !mayAdd))));
    button.onclick = () => {
      if (!this.page.current()) return;
      if (here) {
        if (isAgent) this.page.focusAgent(id);
        else this.personMenu(person, label, Boolean(member), button);
      } else if (!busy && mayAdd) return this.change(person, true);
    };
    talk.hidden = !here || self || row.enabled === false || row.seat_ended || row.receiving === false;
    talk.title = `Write to ${label}…`;
    talk.setAttribute('aria-label', talk.title);
    talk.setAttribute('aria-haspopup', 'dialog');
    talk.onclick = () => this.address(person, talk);
    remove.hidden = !canRemove;
    remove.title = 'Remove from topic';
    remove.setAttribute('aria-label', `Remove ${label} from topic`);
    remove.setAttribute('aria-disabled', String(Boolean(busy)));
    remove.onclick = () => {
      if (canRemove && !busy && this.page.current()) return this.change(person, false, {
        undo: { duration: 6000, words: `Removed ${label} from this topic` },
      });
    };
    return line;
  }

  moveTiles(change) {
    const { grid } = this, view = this.doc.defaultView;
    if (!grid.getClientRects().length || !grid.animate || view.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      for (const motion of this.motions ?? []) motion.cancel();
      return change();
    }
    const before = grid.getBoundingClientRect();
    const visible = () => [...grid.querySelectorAll('.topic-pin-line:not([data-departing])')]
      .filter(line => line.getClientRects().length);
    const old = new Map(), fading = new Map();
    for (const [line, tile] of [...visible().map(line => [line, line]), ...(this.departed ?? [])]) {
      old.set(line, tile.getBoundingClientRect());
      fading.set(line, { tile, opacity: Number(view.getComputedStyle(tile).opacity) });
    }
    for (const motion of this.motions ?? []) motion.cancel();
    this.departed = new Map();
    change();
    const after = grid.getBoundingClientRect(), current = new Set(visible());
    const motions = this.motions = glideShelf(grid, before, after, old, current);
    for (const line of current) {
      const opacity = fading.get(line)?.opacity ?? 0;
      if (opacity < 1) motions.push(line.animate([{ opacity }, { opacity: 1 }], unfoldMotion));
    }
    for (const [line, rect] of old) {
      if (current.has(line)) continue;
      const { tile, opacity } = fading.get(line);
      const ghost = tile.cloneNode(true);
      ghost.dataset.departing = '';
      ghost.inert = true;
      ghost.setAttribute('aria-hidden', 'true');
      Object.assign(ghost.style, { position: 'absolute', left: `${rect.left - after.left}px`,
        top: `${rect.top - after.top}px`, width: `${rect.width}px` });
      grid.append(ghost);
      this.departed.set(line, ghost);
      const fade = ghost.animate([{ opacity }, { opacity: 0 }], unfoldMotion);
      const settled = () => {
        ghost.remove();
        if (this.departed.get(line) === ghost) this.departed.delete(line);
      };
      fade.onfinish = fade.oncancel = settled;
      motions.push(fade);
    }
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
