import { actorName } from './actor-names.mjs';
import { arrange } from './topic-navigation.mjs';
const node = (doc, tag, cls, text) => {
  const element = doc.createElement(tag);
  if (cls) element.className = cls;
  if (text !== undefined) element.textContent = text;
  return element;
};

// The directory already names agents across the instance. Outside cards only
// use those names, and never read the agents' scopes, holds or prompt state.
export class TeamAdditions {
  constructor({ host, workspace, read, reload, add, current, focusMember, exclude = () => false }) {
    Object.assign(this, { workspace, read, reload, add, current, focusMember, exclude, doc: host.ownerDocument });
    this.attempts = new Map();
    this.pending = new Set();
    this.confirmed = new Map();
    this.section = node(this.doc, 'section', 'team-additions');
    this.section.hidden = true;
    this.heading = node(this.doc, 'h2', 'team-outside-heading', 'Outside this team');
    this.heading.tabIndex = -1;
    this.grid = node(this.doc, 'div', 'team-grid team-candidates');
    this.note = node(this.doc, 'p', 'team-note');
    this.note.setAttribute('role', 'status');
    this.more = node(this.doc, 'button', 'quiet', 'More agents');
    this.more.type = 'button';
    this.more.hidden = true;
    this.more.addEventListener('click', () => void this.next());
    this.section.append(this.heading, this.grid, this.note, this.more);
    this.notice = node(this.doc, 'p', 'team-add-notice');
    this.notice.setAttribute('role', 'status');
    host.append(this.section, this.notice);
  }

  focus() {
    if (this.section.hidden) return;
    this.heading.focus({ preventScroll: true });
    this.heading.scrollIntoView({ block: 'start' });
  }

  paint(snapshot) {
    const changed = this.snapshot?.directory_agents !== snapshot?.directory_agents;
    this.snapshot = Number.isSafeInteger(snapshot?.workspace_revision) ? snapshot : null;
    this.section.hidden = !this.snapshot;
    if (!this.snapshot || changed) {
      // Discard any in-flight page along with its cursor. Ordinary team
      // updates keep the directory pages the reader has already opened.
      this.directory = null;
      this.grid.replaceChildren();
      this.note.textContent = '';
      this.more.hidden = true;
    }
    if (!this.snapshot) {
      this.heading.textContent = this.notice.textContent = '';
      return;
    }
    const current = snapshot.items.filter(row => row.kind !== 'person' && row.enabled !== false && row.seat_state !== 'ended').length;
    const count = Number.isSafeInteger(snapshot.directory_agents) ? Math.max(0, snapshot.directory_agents - current) : null;
    const label = snapshot.title ? `Not on ${snapshot.title}'s team` : 'Outside this team';
    this.heading.textContent = count === null ? label : `${label} · ${count}`;
    for (const [id, version] of this.confirmed) if (snapshot.workspace_revision >= version) this.confirmed.delete(id);
    for (const row of snapshot.items) this.attempts.delete(row.actor_id);
    if (this.directory) this.paintCards();
    else {
      this.directory = { rows: new Map(), cards: new WeakMap(), next: null };
      void this.next();
    }
  }

  async next() {
    const directory = this.directory;
    if (!directory || !this.snapshot || directory.pending || !this.current()) return;
    const cursor = directory.next;
    directory.pending = true;
    directory.failed = false;
    this.more.setAttribute('aria-disabled', 'true');
    this.note.textContent = 'Reading agents…';
    try {
      const answer = await this.read('actors', { kind: 'agent', with_runtime: true, ...(cursor === null ? {} : { cursor }) });
      if (this.directory !== directory || !this.snapshot || !this.current()) return;
      if (!Array.isArray(answer.items) || (answer.next_cursor !== null &&
          (typeof answer.next_cursor !== 'string' || !answer.items.length || answer.next_cursor === cursor))) {
        throw Error('The agent directory could not be confirmed.');
      }
      const added = new Set();
      for (const row of answer.items) {
        if (row.kind === 'agent' && typeof row.id === 'string' && !row.seat_ended) {
          if (!directory.rows.has(row.id)) added.add(row.id);
          directory.rows.set(row.id, row);
        }
      }
      directory.next = answer.next_cursor;
      directory.pending = false;
      this.paintCards();
      this.more.textContent = 'More agents';
      if (this.doc.activeElement === this.more) {
        const first = [...this.grid.querySelectorAll('[data-outside-actor]')].find(card => added.has(card.dataset.outsideActor));
        (first?.querySelector('button:not([hidden])') ?? first ?? (directory.next === null ? this.heading : this.more))?.focus();
      }
      this.more.hidden = directory.next === null;
    } catch (error) {
      if (this.directory !== directory || !this.snapshot || !this.current()) return;
      directory.failed = true;
      this.note.textContent = error?.message || 'Agents could not be read.';
      this.more.textContent = 'Retry agents';
      this.more.hidden = false;
    } finally {
      directory.pending = false;
      if (this.directory === directory) this.more.removeAttribute('aria-disabled');
    }
  }

  paintCards() {
    if (!this.directory || !this.snapshot) return;
    const members = new Set(this.snapshot.items.map(row => row.actor_id));
    const active = this.doc.activeElement;
    const focused = this.grid.contains(active) ? active.dataset.addActor ?? active.dataset.outsideActor : null;
    const remaining = [...this.directory.rows.values()].filter(row => !members.has(row.id) && !this.confirmed.has(row.id) && !this.exclude(row.id));
    // A team refresh can land between pointer-down and click. Keep each
    // unchanged directory row's button connected throughout the gesture.
    const cards = remaining.map(row => {
      const cached = this.directory.cards.get(row);
      if (cached) {
        this.updateButton(cached.button, row.id);
        return cached;
      }
      const card = this.card(row);
      this.directory.cards.set(row, card);
      return card;
    });
    arrange(this.grid, cards.map(card => card.element));
    if (focused) {
      const card = cards.find(card => card.element.dataset.outsideActor === focused);
      const target = card ? active.dataset.addActor && !card.button.hidden ? card.button : card.element
        : this.focusMember(focused) ?? this.heading;
      target?.focus({ preventScroll: Boolean(card) });
    }
    if (!this.directory.pending && !this.directory.failed) {
      this.note.textContent = cards.length || this.directory.next !== null ? '' : 'No agents outside this team.';
    }
  }

  updateButton(button, id) {
    button.hidden = this.snapshot?.may_add_members !== true;
    if (this.pending.has(id)) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }

  card(row) {
    const { doc } = this;
    const name = actorName(row);
    const element = node(doc, 'article', 'team-card team-outside-card');
    element.dataset.outsideActor = row.id;
    element.tabIndex = -1;
    const heading = node(doc, 'header', 'team-card-heading');
    heading.append(node(doc, 'h3', 'team-outside-name', name),
      node(doc, 'span', 'team-outside-runtime', row.runtime === 'hosted' ? 'Hosted' : "On Tony's Mac"));
    const button = node(doc, 'button', 'choice-chip team-outside-add', '+ Add to this team');
    button.type = 'button';
    button.dataset.addActor = row.id;
    button.setAttribute('aria-label', `Add ${name} to this team`);
    this.updateButton(button, row.id);
    button.addEventListener('click', () => void this.join(row));
    element.append(heading, button);
    return { element, button };
  }

  async join(row) {
    if (!this.snapshot?.may_add_members || !this.current() || this.pending.has(row.id) || this.confirmed.has(row.id) ||
        this.snapshot.items.some(member => member.actor_id === row.id)) return;
    const name = actorName(row);
    const make = revision => ({ revision, id: crypto.randomUUID() });
    let attempt = this.attempts.get(row.id) ?? make(this.snapshot.workspace_revision);
    this.attempts.set(row.id, attempt);
    this.pending.add(row.id);
    this.notice.textContent = `Adding ${name}…`;
    this.paintCards();
    try {
      let receipt = await this.add(row.id, attempt.revision, attempt.id);
      const revision = receipt?.error?.current_versions?.workspace_revision;
      if (this.snapshot?.may_add_members && this.current() && receipt?.operation_id === attempt.id && receipt.recorded === true &&
          receipt.error?.code === 'REVISION_CONFLICT' && Number.isSafeInteger(revision) && revision > attempt.revision) {
        attempt = make(revision);
        this.attempts.set(row.id, attempt);
        receipt = await this.add(row.id, attempt.revision, attempt.id);
      }
      if (!this.snapshot || !this.current()) return;
      const result = receipt?.result;
      if (receipt?.operation_id === attempt.id && receipt.recorded === true && receipt.status === 'committed' &&
          result?.actor_id === row.id && result.workspace_id === this.workspace && result.present === true && Number.isSafeInteger(result.version)) {
        this.attempts.delete(row.id);
        this.confirmed.set(row.id, result.version);
        this.notice.textContent = `${name} joined the team.`;
        await this.reload();
      } else {
        if (receipt?.operation_id === attempt.id && receipt.recorded === true && receipt.status === 'rejected') this.attempts.delete(row.id);
        if (receipt?.operation_id === attempt.id && receipt.error?.code === 'INVALID_RECIPIENT') this.directory?.rows.delete(row.id);
        this.notice.textContent = receipt?.error?.message || `Adding ${name} was not confirmed. Try again.`;
      }
    } catch {
      if (this.snapshot && this.current()) this.notice.textContent = `Adding ${name} was not confirmed. Try again.`;
    } finally {
      this.pending.delete(row.id);
      if (this.current()) this.paintCards();
    }
  }
}
