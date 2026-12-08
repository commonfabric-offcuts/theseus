const node = (doc, tag, cls, text) => {
  const element = doc.createElement(tag);
  if (cls) element.className = cls;
  if (text !== undefined) element.textContent = text;
  return element;
};

// The directory already names agents across the instance. Outside cards only
// use those names, and never read the agents' scopes, holds or prompt state.
export class TeamAdditions {
  constructor({ host, workspace, read, reload, add, current, color, focusMember, exclude = () => false }) {
    Object.assign(this, { workspace, read, reload, add, current, color, focusMember, exclude, doc: host.ownerDocument });
    this.attempts = new Map();
    this.pending = new Set();
    this.confirmed = new Map();
    this.details = node(this.doc, 'details', 'team-additions');
    this.details.hidden = true;
    this.summary = node(this.doc, 'summary', '', 'Agents outside this team');
    this.grid = node(this.doc, 'div', 'team-grid team-candidates');
    this.note = node(this.doc, 'p', 'team-note');
    this.note.setAttribute('role', 'status');
    this.more = node(this.doc, 'button', 'quiet', 'More agents');
    this.more.type = 'button';
    this.more.hidden = true;
    this.more.addEventListener('click', () => void this.next());
    this.details.append(this.summary, this.grid, this.note, this.more);
    this.notice = node(this.doc, 'p', 'team-add-notice');
    this.notice.setAttribute('role', 'status');
    host.append(this.details, this.notice);
    this.details.addEventListener('toggle', () => {
      this.directory = this.details.open ? { rows: new Map(), next: null } : null;
      this.grid.replaceChildren();
      this.note.textContent = '';
      this.more.hidden = true;
      if (this.directory) void this.next();
    });
  }

  paint(snapshot) {
    this.snapshot = snapshot?.may_add_members === true && Number.isSafeInteger(snapshot.workspace_revision) ? snapshot : null;
    this.details.hidden = !this.snapshot;
    if (!this.snapshot) {
      this.details.open = false;
      this.directory = null;
      this.grid.replaceChildren();
      this.notice.textContent = '';
      return;
    }
    for (const [id, version] of this.confirmed) if (snapshot.workspace_revision >= version) this.confirmed.delete(id);
    for (const row of snapshot.items) this.attempts.delete(row.actor_id);
    this.paintCards();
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
      const answer = await this.read('actors', { kind: 'agent', ...(cursor === null ? {} : { cursor }) });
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
        const first = [...this.grid.querySelectorAll('[data-add-actor]')].find(button => added.has(button.dataset.addActor));
        (first ?? (directory.next === null ? this.summary : this.more)).focus();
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
    if (!this.directory || !this.snapshot || !this.details.open) return;
    const members = new Set(this.snapshot.items.map(row => row.actor_id));
    const active = this.doc.activeElement;
    const focused = this.grid.contains(active) ? active.dataset.addActor : null;
    const remaining = [...this.directory.rows.values()].filter(row => !members.has(row.id) && !this.confirmed.has(row.id) && !this.exclude(row.id));
    const cards = remaining.map(row => this.card(row));
    this.grid.replaceChildren(...cards.map(card => card.element));
    if (focused) {
      const button = cards.find(card => card.button.dataset.addActor === focused)?.button;
      if (button) button.focus({ preventScroll: true });
      else (this.focusMember(focused) ?? this.summary).focus();
    }
    if (!this.directory.pending && !this.directory.failed) {
      this.note.textContent = cards.length || this.directory.next !== null ? '' : 'No other agents to add.';
    }
  }

  card(row) {
    const { doc } = this;
    const name = row.name || row.id;
    const element = node(doc, 'article', 'team-card team-outside-card');
    const heading = node(doc, 'header', 'team-card-heading');
    const dot = node(doc, 'span', `team-identity-dot agent-${this.color(row.id)}`);
    dot.setAttribute('aria-hidden', 'true');
    dot.dataset.teamAgent = row.id;
    heading.append(dot, node(doc, 'h3', 'team-card-name', name));
    const line = node(doc, 'div', 'team-membership');
    line.append(node(doc, 'span', '', `Not on ${this.snapshot?.title || 'this outcome'}’s team`));
    const button = node(doc, 'button', 'team-link', 'Add to team');
    button.type = 'button';
    button.dataset.addActor = row.id;
    button.setAttribute('aria-label', `Add ${name} to team`);
    if (this.pending.has(row.id)) button.setAttribute('aria-disabled', 'true');
    button.addEventListener('click', () => void this.join(row));
    line.append(button);
    element.append(heading, line);
    return { element, button };
  }

  async join(row) {
    if (!this.snapshot || !this.current() || this.pending.has(row.id) || this.confirmed.has(row.id) ||
        this.snapshot.items.some(member => member.actor_id === row.id)) return;
    const name = row.name || row.id;
    const make = revision => ({ revision, id: crypto.randomUUID() });
    let attempt = this.attempts.get(row.id) ?? make(this.snapshot.workspace_revision);
    this.attempts.set(row.id, attempt);
    this.pending.add(row.id);
    this.notice.textContent = `Adding ${name}…`;
    this.paintCards();
    try {
      let receipt = await this.add(row.id, attempt.revision, attempt.id);
      const revision = receipt?.error?.current_versions?.workspace_revision;
      if (this.snapshot && this.current() && receipt?.operation_id === attempt.id && receipt.recorded === true &&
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
