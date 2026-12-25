import { HARNESSES, COPY_REFUSED_PROMPT } from './agent-invite.mjs';
import { AGENT_PALETTE } from './author-colors.mjs';
import { ROLE_LABELS } from './role-chips.mjs';
import { seatEfforts, seatModels } from './seat-journal.mjs';
import { seatWords } from './headless-seat.mjs';
import { flashAttention, revealSelection } from './reveal.mjs';
import { agentCreationRecord, confirmedAgent } from './agent-creation-record.mjs';

const programs = [['hosted', 'Theseus'], ...HARNESSES];
const isHosted = value => value === 'hosted';
const hasNameMarkup = name => /[`*_~\[\]<>]/.test(name);
const nameMarkupWords = 'Use a plain name without Markdown formatting.';
const roleName = id => ROLE_LABELS[id] ?? id;
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const bytes = new TextEncoder();
const errorCode = error => error?.details?.error?.code ?? error?.code;
const el = (doc, tag, cls, words) => {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (words !== undefined) node.textContent = words;
  return node;
};
const button = (doc, words, action, cls) => {
  const node = el(doc, 'button', cls, words);
  node.type = 'button';
  node.onclick = action;
  return node;
};

const selectionChip = (doc, label, action) => {
  const chip = button(doc, '', action, 'agent-setup-chip');
  const mark = el(doc, 'span', 'agent-creation-check', '✓ ');
  mark.setAttribute('aria-hidden', 'true');
  chip.append(mark, label);
  return chip;
};

export function availableFamilies(used) {
  return [...AGENT_PALETTE].sort((a, b) => Number(used.has(a)) - Number(used.has(b)));
}

export function roleWarnings(team, roles, resolvedRoles) {
  const eligible = team.items.filter(row => row.enabled && ['mac', 'hosted'].includes(row.kind) &&
    (row.seat_state === null || row.seat_state === 'ready'));
  return roles.filter(role => resolvedRoles.includes(role)).flatMap(role => {
    const people = eligible.filter(row => row.roles?.includes(role)).map(row => row.name || row.actor_id);
    if (!people.length) return [];
    const names = new Intl.ListFormat().format(people);
    return [`⚠ ${team.title} already has ${names} on ${roleName(role)}. With two or more, Core can't pick one.`];
  });
}

// Keep the entire active envelope before sending. The next acknowledged
// step replaces it in the same storage write as its receipt. Reloading the
// tab or returning to the grid can resume an exact, partially applied draft.
export class AgentCreation {
  constructor({ api, bootstrap, read, workspace, colors, topicId = null, storage = sessionStorage, id = () => crypto.randomUUID() }) {
    Object.assign(this, { api, read, storage, id, workspace, colors, principal: bootstrap.actor_kind },
      agentCreationRecord(bootstrap, workspace, topicId, storage));
    this.topicId = this.record?.topicId ?? topicId;
    // A configured draft can skip create() and paint before the colors read succeeds.
    const choice = this.savedColor;
    if (choice) {
      colors?.remember(choice.actor_id, choice);
      this.keepLatestColor();
    }
  }

  get savedColor() {
    const id = confirmedAgent(this.record)?.agent?.id;
    const initial = this.record?.receipts?.color?.result;
    if (!id || initial?.actor_id !== id) return;
    const latest = this.record.latestColor;
    if (latest?.actor_id === id && Number.isSafeInteger(latest.color_revision) &&
        latest.color_revision > initial.color_revision && (latest.color === null || AGENT_PALETTE.includes(latest.color))) return latest;
    if (AGENT_PALETTE.includes(initial.color)) return initial;
  }

  // Settings may change while a seat is pending. Preserve the original
  // creation receipt and keep any later confirmed choice alongside it.
  keepLatestColor() {
    const saved = this.savedColor;
    if (!saved) return;
    const latestColor = this.colors?.snapshot(saved.actor_id);
    if (latestColor?.color_revision > saved.color_revision) {
      try { this.save({ ...this.record, latestColor }); }
      catch { /* A full tab store must not turn a committed picker change into a failure. */ }
    }
  }

  save(record) {
    if (record) this.storage.setItem(this.key, JSON.stringify(record));
    else this.storage.removeItem(this.key);
    this.record = record;
  }

  begin(form) {
    if (!this.record) this.save({ form, pending: null, receipts: {} });
  }

  async step(key, kind, target, args, expected, matches, extra = {}) {
    if (Object.hasOwn(this.record.receipts, key)) return this.record.receipts[key];
    const newRequest = at => ({
      v: 1, instance_id: this.scope.instance, operation_id: this.id(), kind, target,
      expected: { ...at, authority: this.scope.authority }, args,
    });
    const kept = this.record.pending;
    if (kept && kept.key !== key) throw Error('Check the saved creation request first.');
    let request = kept?.request ?? newRequest(expected);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.current && !this.current()) throw Error('Open the saved draft to continue creation.');
      this.save({ ...this.record, pending: { key, request } });
      const receipt = await this.api.command(structuredClone(request));
      if (receipt?.instance_id !== request.instance_id || receipt.operation_id !== request.operation_id || receipt.kind !== kind)
        throw Error('Theseus could not confirm this request. Retry the saved request.');
      if (receipt.recorded === true && receipt.status === 'committed' && matches(receipt.result)) {
        if (kind === 'workspace.agent_invite' &&
            (receipt.sign_in?.written !== true || typeof receipt.sign_in.prompt !== 'string')) {
          this.save({ ...this.record, invitation: receipt.result });
          throw Error(receipt.sign_in?.message || 'The agent was added. Retry the saved request to write its sign-in file.');
        }
        const value = { result: receipt.result, ...extra.take?.(receipt) };
        this.save({ ...this.record, pending: null, receipts: { ...this.record.receipts, [key]: value } });
        return value;
      }
      if (receipt.status === 'rejected' && (receipt.recorded === true || receipt.error?.retryable === false)) {
        const { code, message, current_versions } = receipt.error ?? {};
        const field = extra.workspaceRetry ? 'workspace_revision' : extra.topicRetry ? 'topic_revision' : null;
        const revision = field && current_versions?.[field];
        if (!attempt && receipt.recorded && code === 'REVISION_CONFLICT' &&
            Number.isSafeInteger(revision) && revision !== request.expected[field]) {
          request = newRequest({ ...request.expected, [field]: revision });
          continue;
        }
        // An invitation file refused on replay may still have a recorded agent.
        const settled = !(code === 'SIGN_IN_TAKEN' && kept);
        if (settled) this.save({ ...this.record, pending: null });
        throw Object.assign(Error(message || 'Core refused this request.'), { code, settled });
      }
      throw Error(receipt.error?.message || 'Theseus could not confirm this request. Retry the saved request.');
    }
  }

  skipRefusedOutcome() {
    if (!this.record) return null;
    const { form, pending, refusedOutcome } = this.record;
    if (pending || !refusedOutcome || (this.topicId && refusedOutcome.id === this.workspace)) return null;
    this.save({ ...this.record, refusedOutcome: null,
      form: { ...form, outcomes: form.outcomes.filter(row => row.id !== refusedOutcome.id) } });
    return refusedOutcome;
  }

  async create(confirmed) {
    if (this.topicId && !this.record.topicId) this.save({ ...this.record, topicId: this.topicId });
    if (this.topicId && !this.record.form.outcomes.some(row => row.id === this.workspace)) {
      const { workspace } = await this.read('workspace', { workspace_id: this.workspace });
      if (this.current && !this.current()) throw Error('Open the saved draft to continue creation.');
      if (workspace?.id !== this.workspace || !Number.isSafeInteger(workspace.version))
        throw Error('The topic’s outcome could not be read.');
      const form = this.record.form;
      const { id, title, version } = workspace;
      this.save({ ...this.record, form: { ...form, outcomes: [...form.outcomes, { id, title, version }] } });
    }
    if (this.record.refusedOutcome) this.save({ ...this.record, refusedOutcome: null });
    const form = this.record.form;
    const { primary, outcomes, program, name, roles, prompt, color, template, model, effort } = form;
    const hosted = isHosted(program);
    const target = { workspace_id: primary.id };
    const role = [roles.length ? `Roles: ${roles.map(roleName).join(', ')}.` : '', prompt].filter(part => part.trim()).join('\n\n');
    const args = hosted ? {
      name, role: role || 'Introduce yourself and take work in this outcome.', create_only: true,
      ...(template && { template_id: template }), ...(model && { model }), ...(effort && { reasoning_effort: effort }),
    } : { name, harness: program, setup: { roles, prompt } };
    const { result } = await this.step('agent', hosted ? 'workspace.hosted_seat_add' : 'workspace.agent_invite',
      target, args, { workspace_revision: primary.version }, result => result?.workspace_id === primary.id &&
        typeof result.agent?.id === 'string' && typeof result.agent.name === 'string' &&
        (hosted ? result.seat?.id === result.seat_request_id && result.seat?.agent_id === result.agent.id &&
          result.seat.role === args.role : result.harness === program),
      { workspaceRetry: true, take: receipt => ({ signIn: receipt.sign_in }) });
    const agent = result.agent;
    confirmed?.();
    const actor = { actor_id: agent.id };
    if (roles.length && !this.record.receipts.roles) {
      const at = this.record.pending?.key === 'roles' ? null : await this.read('agent_roles', actor);
      if (at?.role_revision > 0) throw Error('This agent already has saved roles. Its current roles have been kept.');

      await this.step('roles', 'agent_roles.set', actor, { roles }, { role_revision: 0 },
        value => value?.actor_id === agent.id && roles.length === value.roles?.length && roles.every(role => value.roles.includes(role)));
    }
    // Core records the hosted seat's role as its first prompt in the create command.
    if (!hosted && prompt.trim() && this.principal === 'human' && !this.record.receipts.prompt) {
      const at = this.record.pending?.key === 'prompt' ? null : await this.read('agent_prompt', actor);
      if (at?.current_version > 0) throw Error('This agent already has a saved prompt. Its current prompt has been kept.');
      await this.step('prompt', 'agent_prompt.save', actor, { body: prompt }, { prompt_revision: 0 },
        value => value?.actor_id === agent.id && Number.isSafeInteger(value.version));
    }
    const choice = await this.step('color', 'color.set', actor, { color }, { color_revision: 0 },
      value => value?.actor_id === agent.id && value.color === color);
    if (!this.current || this.current()) this.colors?.remember(agent.id, choice.result);
    let seat = result.seat;
    // An outcome draft can already have a seat setup retry recorded.
    const setup = this.record.pending;
    if (seat && setup?.key.startsWith('seat-retry:')) {
      const { target, args, expected } = setup.request;
      const retried = await this.step(setup.key, 'workspace.hosted_seat_retry', target, args, expected,
        value => value?.seat?.id === seat.id && value.seat?.agent_id === agent.id);
      seat = retried.result.seat;
    }
    for (const outcome of outcomes) {
      if (outcome.id === primary.id) continue;
      try {
        await this.step('team:' + outcome.id, 'workspace.member_set', { workspace_id: outcome.id },
          { actor_id: agent.id, present: true }, { workspace_revision: outcome.version },
          value => value?.workspace_id === outcome.id && value.actor_id === agent.id && value.present === true,
          { workspaceRetry: true });
      } catch (error) {
        const message = `${outcome.title}: ${error.message}`;
        if (error.settled) {
          const reason = error.code === 'FORBIDDEN' ? 'no permission there.' : error.message;
          this.save({ ...this.record, refusedOutcome: { id: outcome.id, title: outcome.title, reason } });
        }
        throw Error(message, { cause: error });
      }
    }
    if (this.topicId && !this.record.receipts.topic) {
      const topic = this.record.pending?.key === 'topic' ? null :
        (await this.read('topic', { topic_id: this.topicId })).topic;
      await this.step('topic', 'participation.set', { topic_id: this.topicId },
        { actor_id: agent.id, present: true }, { topic_revision: topic?.version },
        value => value?.topic_id === this.topicId && value.actor_id === agent.id && value.present === true,
        { topicRetry: true });
    }
    return { agent, seat };
  }
}

export class AgentDraft {
  constructor({ doc, workspace, answer, outside, color, creation, read, current, dismiss, finished, refresh, repaint }) {
    Object.assign(this, { doc, workspace, answer, outside, creation, read, current, dismiss, finished, refresh, repaint });
    const kept = creation.record?.form;
    this.program = kept?.program ?? (answer.can_add_hosted ? 'hosted' : HARNESSES[0][0]);
    this.chosen = new Set(kept?.outcomes.map(row => row.id) ?? (outside ? [] : [workspace]));
    if (creation.topicId) this.chosen.add(workspace);
    this.roles = new Set(kept?.roles ?? []);
    this.teams = new Map([[workspace, answer]]);
    this.families = availableFamilies(new Set(answer.items.filter(row => ['hosted', 'mac'].includes(row.kind)).map(row => color(row.actor_id))));
    this.color = kept?.color ?? this.families[0];
    const make = (tag, cls, words) => el(doc, tag, cls, words);
    this.card = make('article', 'team-card team-agent-card agent-creation-card');
    this.card.dataset.agentDraft = '';
    this.form = make('form', 'agent-creation-form');
    this.fields = make('fieldset', 'agent-creation-fields');
    this.fields.setAttribute('aria-label', 'New agent details');
    this.name = make('input', 'agent-creation-name');
    Object.assign(this.name, { placeholder: 'name it', value: kept?.name ?? '', autocomplete: 'off', spellcheck: false });
    this.name.setAttribute('aria-label', 'Agent name');
    this.name.setAttribute('aria-describedby', 'agent-creation-name-note');
    this.name.oninput = () => this.nameChanged();
    this.nameNote = make('p', 'agent-creation-note');
    this.nameNote.id = 'agent-creation-name-note';
    this.nameNote.setAttribute('role', 'status');
    this.cancel = button(doc, '×', () => this.close(), 'agent-creation-cancel');
    this.cancel.setAttribute('aria-label', 'Cancel new agent');
    const head = make('div', 'agent-creation-head');
    head.append(this.name, make('span', 'agent-creation-tag', 'New agent'), this.cancel);
    const colors = this.group('Color');
    for (const family of this.families) {
      const choice = button(doc, '', () => { this.color = family; this.paint(); }, 'agent-creation-swatch agent-' + family);
      choice.dataset.family = family;
      choice.setAttribute('aria-label', family);
      colors.append(choice);
    }
    this.programs = this.group('Harness');
    this.programs.classList.add('agent-creation-segments');
    for (const [id, label] of programs) {
      const choice = button(doc, label, () => {
        this.program = id;
        this.nameChanged();
        void this.loadTemplates();
      }, 'agent-creation-segment');
      choice.dataset.program = id;
      this.programs.append(choice);
    }
    this.harnessNote = make('p', 'agent-creation-note');
    this.fields.append(this.harnessNote);
    this.outcomeChips = this.group('Outcomes', 'Choose at least one.');
    this.outcomeNote = make('p', 'agent-creation-note', outside ? '' : `Starts on ${answer.title}, this team's outcome.`);
    this.fields.append(this.outcomeNote);
    this.runtime = this.section('Runtime');
    this.template = this.select('Template', []);
    this.template.label.classList.add('agent-creation-template');
    this.model = this.select('Model', [...seatModels]);
    this.effort = this.select('Reasoning effort', seatEfforts.map(effort => [effort, effort]));
    this.runtime.append(this.template.label, this.model.label, this.effort.label);
    this.model.input.value = kept?.model ?? '';
    this.effort.input.value = kept?.effort ?? '';
    const writing = this.section('Kickoff prompt', 'read once, when it starts', 'label');
    this.prompt = make('textarea', 'agent-creation-writing');
    Object.assign(this.prompt, { rows: 6, placeholder: 'What it does first, and for whom.', value: kept?.prompt ?? '' });
    this.prompt.oninput = () => this.sizePrompt();
    writing.append(this.prompt);
    this.advanced = make('details', 'agent-creation-advanced');
    this.summary = make('summary', 'agent-setup-heading');
    this.advanced.append(this.summary);
    this.fields.append(this.advanced);
    this.roleSection = this.section('Roles', 'optional · same on every outcome', 'section', this.advanced);
    this.warnings = make('div', 'agent-creation-warnings');
    this.warnings.setAttribute('role', 'status');
    this.advanced.append(this.warnings);
    const connection = this.section('Connections', '', 'section', this.advanced);
    const gmail = make('a', 'team-link', 'Gmail inbox: operator setup today ›');
    gmail.href = 'https://github.com/commonfabric-offcuts/theseus/blob/release/first-01/docs/mail-watcher.md';
    gmail.target = '_blank';
    gmail.rel = 'noopener';
    connection.append(gmail, make('p', 'agent-creation-note',
      'Signal: nothing to set. When it asks a person or waits on one, Core sends them a Signal notice through their own sender.'));
    this.submit = make('button', 'choice-chip agent-creation-submit');
    this.submit.type = 'submit';
    this.submit.disabled = true;
    this.state = make('p', 'agent-creation-state');
    this.state.setAttribute('role', 'status');
    this.paste = make('textarea', 'agent-creation-paste');
    Object.assign(this.paste, { readOnly: true, rows: 6 });
    this.paste.setAttribute('aria-label', 'Sign-in prompt');
    this.copyWords = make('p', 'agent-creation-note');
    this.copyWords.setAttribute('role', 'status');
    this.signIn = make('div', 'agent-creation-sign-in');
    this.signIn.hidden = true;
    this.signIn.append(this.paste, button(doc, 'Copy', () => void this.copy(), 'choice-chip'), this.copyWords);
    this.skipOutcome = button(doc, '', () => {
      if (this.busy || !this.current()) return;
      const skipped = this.creation.skipRefusedOutcome();
      if (!skipped) return;
      this.chosen.delete(skipped.id);
      void this.submitDraft();
    }, 'choice-chip agent-creation-skip-outcome');
    this.done = button(doc, 'Done', () => this.finish(), 'choice-chip');
    this.done.hidden = true;
    const actions = make('div', 'agent-creation-actions');
    actions.append(this.submit, this.skipOutcome, this.done);
    const foot = this.footer = make('footer', 'agent-creation-footer');
    foot.append(actions, this.state, this.signIn);
    this.form.append(head, this.nameNote, this.fields, foot);
    this.form.onsubmit = event => { event.preventDefault(); void this.submitDraft(); };
    this.card.append(this.form);
    this.card.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.isComposing && !this.cancel.disabled && !this.fields.disabled) {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      }
    });
    this.paint();
  }

  section(label, hint, tag = 'section', parent = this.fields) {
    const section = el(this.doc, tag, 'agent-creation-section');
    section.append(el(this.doc, 'span', 'agent-creation-heading', label));
    if (hint) section.append(el(this.doc, 'span', 'agent-creation-note', hint));
    parent.append(section);
    return section;
  }

  group(label, hint) {
    const section = this.section(label, hint);
    const group = el(this.doc, 'div', 'agent-creation-chips');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    section.append(group);
    return group;
  }

  select(label, options) {
    const wrapper = el(this.doc, 'label', '', label);
    const input = el(this.doc, 'select');
    for (const [id, title] of [['', 'Template default'], ...options]) input.add(new Option(title, id));
    input.onchange = () => this.paint();
    wrapper.append(input);
    return { label: wrapper, input };
  }

  reveal() {
    const card = this.setupCard ?? this.card;
    if (!this.setupCard) card.scrollTop = 0;
    revealSelection(card);
    (this.setupCard ?? this.name).focus({ preventScroll: true });
    flashAttention(card, 'agent-draft', 600);
  }

  get confirmed() { return confirmedAgent(this.creation.record); }

  get setupColor() {
    if (!this.creation.record?.receipts.color) return this.color;
    return this.creation.colors?.color(this.confirmed.agent.id) ?? this.color;
  }

  paintSetupGear() {
    // Initial roles, prompt and color are fenced at revision zero. A second
    // editor must not write any of them ahead of the saved creation steps.
    const gear = this.setupCard?.querySelector('[data-team-action=more]');
    if (gear) gear.disabled = !this.creation.record.receipts.color;
  }

  // Team can hear about a join before the Create receipt reaches this tab.
  // Delay only new rows until we can identify the agent without guessing by name.
  pendingMember(id) {
    return Boolean(this.beforeCreate && !this.confirmed && !this.beforeCreate.has(id));
  }

  // The receipt can beat the roster, or belong to another outcome entirely.
  // Until the real card is available show only the confirmed identity and
  // saved choices. Never synthesize Team membership or editing rights.
  setupPlaceholder() {
    if (!this.card.hasAttribute('data-agent-draft')) return this.card;
    const { agent, seat } = this.confirmed;
    const head = el(this.doc, 'header', 'agent-card-header');
    const title = el(this.doc, 'h2', 'person-pill');
    title.append(el(this.doc, 'span', 'pill-name', agent.name));
    const gear = button(this.doc, '⚙', () => {
      this.fields.hidden = !this.fields.hidden;
      gear.setAttribute('aria-expanded', String(!this.fields.hidden));
    }, 'agent-card-gear');
    gear.setAttribute('aria-label', 'Setup for ' + agent.name);
    gear.setAttribute('aria-expanded', 'false');
    this.fields.hidden = true;
    head.append(title, el(this.doc, 'span', 'agent-card-label', seat ? 'Setting up seat' : 'Invitation'), gear);
    delete this.card.dataset.agentDraft;
    this.card.dataset.teamActor = agent.id;
    this.card.dataset.cardLook = 'agent';
    this.card.replaceChildren(head, this.fields);
    return this.card;
  }

  mountSetup(card = this.setupPlaceholder()) {
    this.setupCard = card;
    this.paintSetupGear();
    card.tabIndex = -1;
    card.dataset.creationSetup = '';
    const color = this.setupColor;
    for (const family of AGENT_PALETTE) card.classList.toggle('agent-' + family, family === color);
    if (this.footer.parentElement !== card) {
      this.submit.type = 'button';
      this.submit.onclick = () => void this.submitDraft();
      card.firstElementChild.after(this.footer);
    }
    return card;
  }

  async open() {
    if (this.confirmed) {
      const saved = this.creation.record;
      if (saved.configured && !saved.pending && (!this.creation.topicId || saved.receipts.topic)) {
        this.created = { agent: this.confirmed.agent, seat: this.confirmed.seat };
        this.state.dataset.phase = 'working';
        this.state.textContent = this.created.seat ? 'Preparing the seat…' : 'Waiting for it to sign in…';
        void this.observe(this.answer);
      } else this.state.textContent = 'Continue to check the saved creation.';
      this.paint();
      return;
    }
    this.sizePrompt();
    this.name.focus({ preventScroll: true });
    revealSelection(this.card);
    if (this.creation.record) {
      this.state.textContent = 'Creation is saved here. Continue to check its result.';
      this.submit.textContent = 'Continue creation';
    } else this.state.textContent = 'Reading outcomes and roles…';
    await this.loadChoices();
    // The outcome list can make the card taller. Never pull the reader back
    // after they have moved away while the choices loaded.
    if (this.current() && this.doc.activeElement === this.name) revealSelection(this.card);
  }

  async loadChoices() {
    try {
      const [catalog, rows] = await Promise.all([this.read('agent_roles', {}), this.readOutcomes()]);
      if (!this.current()) return;
      if (!Array.isArray(catalog.catalog) || !Array.isArray(catalog.resolved_roles)) throw Error('The role catalog could not be read.');
      this.catalog = catalog;
      this.outcomes = rows;
      this.drawRoles();
      this.drawOutcomes();
      this.state.textContent = this.creation.record ? 'Continue to check the saved creation.' : '';
      await this.loadTemplates();
      this.paint();
    } catch (error) {
      if (!this.current()) return;
      this.choicesFailed = true;
      this.state.textContent = error.message;
      this.paint();
    }
  }

  async readOutcomes() {
    const rows = new Map();
    let cursor = null;
    do {
      const answer = await this.read('workspaces', { limit: 100, ...(cursor === null ? {} : { cursor }) });
      if (!Array.isArray(answer.items) || answer.next_cursor === cursor && cursor !== null) throw Error('The outcomes could not be read.');
      for (const row of answer.items) rows.set(row.id, row);
      cursor = answer.next_cursor;
    } while (cursor !== null && this.current());
    if (!rows.has(this.workspace)) rows.set(this.workspace, {
      id: this.workspace, title: this.answer.title, version: this.answer.workspace_revision,
      owner_id: this.answer.owner_id, coordinator_id: this.answer.coordinator_id,
    });
    return [...rows.values()];
  }

  drawOutcomes() {
    this.outcomeChips.replaceChildren(...this.outcomes.map(row => {
      const choice = selectionChip(this.doc, row.title || row.id, () => {
        if (this.chosen.has(row.id)) this.chosen.delete(row.id);
        else this.chosen.add(row.id);
        this.paint();
        void this.loadTemplates();
        void this.warn();
      });
      choice.dataset.outcome = row.id;
      return choice;
    }));
  }

  drawRoles() {
    const { catalog, resolved_roles: resolved } = this.catalog;
    this.roleSection.querySelectorAll('.agent-creation-role-row').forEach(row => row.remove());
    for (const [label, roles] of [
      ['Core sends it this work', catalog.filter(id => resolved.includes(id))],
      ['Labels only', catalog.filter(id => !resolved.includes(id))],
    ]) {
      if (!roles.length) continue;
      const row = el(this.doc, 'div', 'agent-creation-role-row');
      row.append(el(this.doc, 'p', 'agent-creation-note', label));
      const chips = el(this.doc, 'div', 'agent-creation-chips');
      for (const id of roles) {
        const toggle = selectionChip(this.doc, roleName(id), () => {
          if (this.roles.has(id)) this.roles.delete(id);
          else this.roles.add(id);
          this.paint();
          void this.warn();
        });
        toggle.dataset.role = id;
        toggle.disabled = this.creation.principal !== 'human';
        chips.append(toggle);
      }
      row.append(chips);
      this.roleSection.append(row);
    }
  }

  eligible(row) {
    const actor = this.creation.scope.actor;
    return row.owner_id === actor || row.coordinator_id === actor;
  }

  selected() { return (this.outcomes ?? []).filter(row => this.chosen.has(row.id)); }

  primary() {
    const rows = this.selected().filter(row => this.eligible(row) &&
      (!isHosted(this.program) || row.owner_id === this.creation.scope.actor));
    return rows.find(row => row.id === this.workspace) ?? rows[0];
  }

  async warn() {
    const sequence = this.warningRead = (this.warningRead ?? 0) + 1;
    const roles = [...this.roles];
    if (!roles.some(role => this.catalog.resolved_roles.includes(role))) {
      this.warnings.replaceChildren();
      return;
    }
    const rows = await Promise.all(this.selected().map(async row => {
      if (this.teams.has(row.id)) return this.teams.get(row.id);
      try {
        const team = await this.read('workspace_team', { workspace_id: row.id });
        if (team.workspace_id !== row.id || !Array.isArray(team.items)) return null;
        this.teams.set(row.id, team);
        return team;
      } catch { return null; }
    }));
    if (!this.current() || this.warningRead !== sequence) return;
    this.warnings.replaceChildren(...rows.filter(Boolean).flatMap(team => roleWarnings(team, roles, this.catalog.resolved_roles))
      .map(words => el(this.doc, 'p', 'agent-creation-note', words)));
  }

  async loadTemplates() {
    const outcome = this.primary();
    const workspace = outcome && isHosted(this.program) && outcome.id;
    const ticket = this.templateRead = (this.templateRead ?? 0) + 1;
    this.templates = null;
    this.paint();
    if (!workspace || this.creation.record) return;
    try {
      const answer = await this.read('hosted_seat_templates', { workspace_id: workspace });
      if (!this.current() || this.templateRead !== ticket) return;
      if (typeof answer.available !== 'boolean' || !Array.isArray(answer.items)) throw Error('Host templates could not be read.');
      this.templates = answer;
      const previous = this.template.input.value;
      this.template.input.replaceChildren(new Option('Choose a template', ''),
        ...answer.items.map(item => new Option(item.name, item.id)));
      if (answer.items.some(item => item.id === previous)) this.template.input.value = previous;
      else if (answer.items.length === 1) this.template.input.value = answer.items[0].id;
      this.templateError = answer.available ? '' : 'Host templates are unavailable.';
    } catch (error) {
      if (!this.current() || this.templateRead !== ticket) return;
      this.templateError = error.message;
    }
    this.paint();
  }

  nameChanged() {
    this.name.removeAttribute('aria-invalid');
    this.formError = '';
    this.nameNote.textContent = '';
    const typed = this.name.value;
    this.paint();
    clearTimeout(this.retiredTimer);
    if (isHosted(this.program) && hasNameMarkup(typed)) {
      this.name.setAttribute('aria-invalid', 'true');
      this.nameNote.textContent = nameMarkupWords;
      return;
    }
    if (!typed.trim()) return;
    this.retiredTimer = setTimeout(async () => {
      try {
        const workspace_id = this.primary()?.id ?? this.workspace;
        const value = await this.read('workspace_retired_name', { workspace_id, name: typed });
        if (this.current() && this.name.value === typed && !this.name.hasAttribute('aria-invalid') &&
            !this.creation.record && Number.isFinite(value.retired_ms))
          this.nameNote.textContent = `This name is available again. The previous agent retired on ${date.format(value.retired_ms)}.`;
      } catch { /* Core will check the name when the draft is sent. */ }
    }, 240);
  }

  sizePrompt() {
    const view = this.doc.defaultView;
    const line = parseFloat(view.getComputedStyle(this.prompt).lineHeight);
    this.prompt.style.height = '';
    if (Number.isFinite(line) && this.prompt.scrollHeight > this.prompt.clientHeight) {
      this.prompt.style.height = Math.min(this.prompt.scrollHeight + 2, line * 22 + 16) + 'px';
    }
  }

  paint() {
    const hosted = isHosted(this.program), kept = this.creation.record;
    this.paintSetupGear();
    const color = this.setupColor;
    for (const family of AGENT_PALETTE) this.card.classList.toggle('agent-' + family, family === color);
    for (const toggle of this.card.querySelectorAll('[data-family], [data-program], [data-outcome], [data-role]')) {
      const { family, program, outcome, role } = toggle.dataset;
      const on = family ? family === this.color : program ? program === this.program :
        outcome ? this.chosen.has(outcome) : this.roles.has(role);
      toggle.setAttribute('aria-pressed', String(on));
      if (outcome) {
        const row = this.outcomes.find(row => row.id === outcome);
        const required = Boolean(this.creation.topicId && outcome === this.workspace);
        toggle.disabled = required || !this.eligible(row);
        if (required) toggle.setAttribute('aria-description', 'The agent starts on this topic’s outcome.');
        else if (toggle.disabled) toggle.setAttribute('aria-description', 'Only an outcome owner or coordinator can add agents to its team.');
      }
    }
    const label = programs.find(([id]) => id === this.program)[1];
    this.harnessNote.textContent = hosted ? "Theseus hosts it on Tony's Mac. Runtime: Codex, the only one today."
      : `You start a ${label} session; it signs in with a profile Theseus writes. Core records it as a Mac agent.`;
    this.runtime.hidden = !hosted;
    this.template.label.hidden = (this.templates?.items.length ?? 0) < 2;
    this.summary.textContent = `Advanced · Roles: ${[...this.roles].map(roleName).join(', ') || 'none'} · Gmail: not set`;
    this.fields.disabled = Boolean(this.busy || kept);
    // A saved request stays fixed, while its name can still receive focus.
    this.name.readOnly = this.fields.disabled;
    this.cancel.disabled = this.fields.disabled;
    const refused = kept?.refusedOutcome;
    this.skipOutcome.hidden = !refused || Boolean(kept.pending) || (this.creation.topicId && refused.id === this.workspace);
    this.skipOutcome.disabled = Boolean(this.busy);
    if (refused && !this.busy) {
      this.skipOutcome.textContent = `Continue without ${refused.title}`;
      this.state.dataset.phase = 'error';
      const agentName = kept.receipts.agent.result.agent.name;
      this.state.textContent = `${agentName} is created. ${refused.title} refused it: ${refused.reason}`;
    }
    const savedPrompt = kept?.receipts.agent?.signIn?.prompt;
    this.signIn.hidden = !savedPrompt;
    if (savedPrompt && this.paste.value !== savedPrompt) this.paste.value = savedPrompt;
    this.submit.hidden = this.busy && Boolean(this.confirmed) || Boolean(this.created) && !this.retrySeat;
    this.submit.textContent = this.choicesFailed ? 'Retry reading choices' : this.retrySeat ? 'Retry setup' :
      refused ? `Try ${refused.title} again` : kept ? 'Continue creation' : hosted ? 'Create and start' : 'Create';
    this.submit.disabled = Boolean(this.busy) || !this.choicesFailed && !kept &&
      (!this.catalog || !this.name.value.trim() || !this.primary() ||
        hosted && (hasNameMarkup(this.name.value) || !this.templates?.available ||
          this.templates.items.length > 1 && !this.template.input.value));
    if (!this.busy && !kept && this.outcomes && !this.choicesFailed) {
      const unavailable = this.chosen.size && !this.primary();
      this.state.textContent = unavailable ? 'Choose an outcome you own to host this agent.' :
        this.formError || (hosted && this.templateError ? this.templateError : '');
    }
  }

  foldConfirmed() {
    if (!this.current() || this.setupCard) return;
    this.paint();
    this.repaint();
    this.reveal();
  }

  async submitDraft() {
    if (this.busy || !this.current()) return;
    if (this.choicesFailed) {
      this.choicesFailed = false;
      this.paint();
      await this.loadChoices();
      return;
    }
    const name = this.name.value.trim(), prompt = this.prompt.value;
    const kept = this.creation.record;
    if (!kept && this.submit.disabled) return;
    if (!kept && (bytes.encode(prompt).length > 16 * 1024 || prompt.includes('\0'))) {
      this.formError = this.state.textContent = 'Use up to 16 KiB of prompt text with no null characters.';
      this.prompt.focus();
      return;
    }
    this.busy = true;
    if (!this.confirmed) this.beforeCreate = new Set(this.teams.get(this.workspace).items.map(row => row.actor_id));
    this.paint();
    this.state.dataset.phase = 'working';
    this.state.textContent = isHosted(this.program) ? 'Preparing the seat…' : 'Creating the invitation…';
    try {
      if (this.retrySeat) await this.retryHosted();
      else {
        this.creation.begin({ name, prompt, outside: this.outside, primary: this.primary(), outcomes: this.selected(),
          program: this.program, color: this.color, roles: [...this.roles], template: this.template.input.value,
          model: this.model.input.value, effort: this.effort.input.value });
        this.created = await this.creation.create(() => this.foldConfirmed());
        this.creation.save({ ...this.creation.record, configured: true });
      }
      if (!this.current()) return;
      this.paint();
      this.state.textContent = this.created.seat ? 'Preparing the seat…' : 'Waiting for it to sign in…';
      await this.refresh();
    } catch (error) {
      if (!this.current()) return;
      this.state.dataset.phase = 'error';
      const code = errorCode(error);
      const record = this.creation.record;
      if (this.retrySeat) this.done.hidden = Boolean(record.pending);
      if (this.confirmed) this.foldConfirmed();
      else if (record && !record.pending) this.creation.save(null);
      if (['NAME_TAKEN', 'NAME_MARKUP', 'SEAT_NAME_RESERVED'].includes(code)) {
        this.name.setAttribute('aria-invalid', 'true');
        this.nameNote.textContent = code === 'NAME_TAKEN' ? `“${name}” is taken. Pick another name.` : error.message;
        this.state.textContent = '';
      } else this.formError = this.state.textContent = error.message;
    } finally {
      this.busy = false;
      this.beforeCreate = null;
      if (this.current()) {
        if (!this.confirmed) this.repaint();
        this.paint();
        if (this.settled) this.finish();
        if (this.name.hasAttribute('aria-invalid')) { this.name.focus(); this.name.select(); }
      }
    }
  }

  async observe(answer) {
    if (answer.workspace_id === this.workspace) this.teams.set(this.workspace, answer);
    // The roster may see a retry commit before its response reaches us.
    // Keep Retry available until we have confirmed the saved request.
    if (!this.created || this.settled || !this.current() || this.creation.record.pending) return;
    if (this.observing) {
      this.observeAgain = true;
      return;
    }
    this.observing = true;
    try {
      const { agent, seat } = this.created, primary = this.creation.record.form.primary.id;
      if (seat) {
        const value = await this.read('hosted_seat', { workspace_id: primary, seat_request_id: seat.id });
        if (!this.current() || this.creation.record.pending || value.seat?.id !== seat.id || value.seat?.agent_id !== agent.id) return;
        if (value.seat.version < this.created.seat.version) return;
        this.created.seat = value.seat;
        if (value.seat.state === 'ready') {
          // The seat read may already see Ready while the roster that
          // triggered it still says "Setting up seat". Catch the header up
          // before replacing progress with the final receipt.
          const member = this.teams.get(this.workspace).items?.find(row => row.actor_id === agent.id);
          if (member && ['pending', 'preparing', 'refused'].includes(member.seat_state)) {
            if (await this.refresh() === false) return; // Hidden or failed. Keep the saved setup for the next Team read.
          }
          if (this.current() && !this.creation.record.pending) this.ready('Ready · first task in Conversation');
        } else if (value.seat.state === 'refused') {
          this.state.dataset.phase = 'error';
          this.state.textContent = seatWords(value.seat);
          this.retrySeat = value.seat.retryable ? value.seat : null;
          this.done.hidden = false;
        } else {
          this.retrySeat = null;
          this.done.hidden = true;
          this.state.dataset.phase = 'working';
          this.state.textContent = seatWords(value.seat);
        }
      } else {
        const value = await this.read('agent_invitation', { workspace_id: primary, actor_id: agent.id });
        if (!this.current() || value.actor_id !== agent.id || value.workspace_id !== primary) return;
        if (Number.isFinite(value.signed_in_ms)) this.ready('Signed in just now');
      }
    } catch (error) {
      if (this.current() && !this.creation.record.pending) {
        this.state.textContent = error.message;
        this.done.hidden = false;
      }
    } finally {
      this.observing = false;
      if (this.current()) {
        this.paint();
        if (this.observeAgain) {
          this.observeAgain = false;
          void this.observe(this.teams.get(this.workspace));
        }
      }
    }
  }

  async retryHosted() {
    this.done.hidden = true;
    const seat = this.retrySeat;
    const { primary } = this.creation.record.form;
    const { result } = await this.creation.step('seat-retry:' + seat.version, 'workspace.hosted_seat_retry',
      { workspace_id: primary.id, seat_request_id: seat.id }, {}, { seat_revision: seat.version },
      value => value?.seat?.id === seat.id && value.seat?.agent_id === seat.agent_id);
    this.created.seat = result.seat;
    this.retrySeat = null;
    this.done.hidden = true;
  }

  ready(words) {
    this.settled = true;
    this.state.dataset.phase = 'ready';
    this.state.textContent = words;
    this.finish();
  }

  async copy() {
    try {
      await this.doc.defaultView.navigator.clipboard.writeText(this.paste.value);
      this.copyWords.textContent = 'Copied.';
    } catch {
      this.paste.focus();
      this.paste.select();
      this.copyWords.textContent = COPY_REFUSED_PROMPT;
    }
  }

  close() {
    if (this.busy || this.creation.record) return;
    clearTimeout(this.retiredTimer);
    this.dismiss();
  }

  finish() {
    if (!this.created || this.busy || this.creation.record?.pending) return;
    const onTeam = this.creation.record.form.outcomes.some(row => row.id === this.workspace);
    this.creation.save(null);
    this.footer.remove();
    delete this.setupCard.dataset.creationSetup;
    const runtime = this.created.seat ? 'hosted' : 'mac';
    this.finished({ ...this.created.agent, runtime, seat_state: this.created.seat?.state }, this.state.textContent, this.color, onTeam);
  }
}
