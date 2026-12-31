import { AGENT_PALETTE } from './author-colors.mjs';
import { ROLE_LABELS } from './role-chips.mjs';
import { seatModels } from './seat-journal.mjs';
import { TeamAgentEditor } from './team-agent-editor.mjs';

const SAVE_WARNING = 'Wait for Setup to finish saving.';

function element(doc, tag, words, cls) {
  const node = doc.createElement(tag);
  if (words !== undefined) node.textContent = words;
  if (cls) node.className = cls;
  return node;
}

export class TeamInlineSetup {
  constructor({ host, page, row, close, colors, allowColor, retainRetirement, showName = true }) {
    Object.assign(this, { host, page, row, close, colors, allowColor, retainRetirement });
    this.doc = host.ownerDocument;
    this.actor = row.actor_id;
    this.name = row.name || this.actor;
    this.pending = page.setupAttempts.get(this.actor) ?? new Map();
    page.setupAttempts.set(this.actor, this.pending);
    this.current = () => host.isConnected && !host.hidden && page.current() && !this.closed;
    const header = this.el('header', undefined, 'agent-setup-header');
    if (showName) {
      const pill = this.pill = this.el('h2', this.name, 'person-pill');
      pill.dataset.teamIdentity = this.actor;
      header.append(pill);
    }
    this.done = this.button('Done', () => this.leave());
    header.append(this.el('span', 'Setup', 'agent-setup-tag'), this.done);
    this.notice = this.el('p', undefined, 'agent-setup-status');
    this.notice.setAttribute('role', 'status');
    this.body = this.el('div', undefined, 'agent-setup-body');
    this.stage = this.el('div');
    this.retry = this.button('Retry previous change', () => void this.retryChange());
    this.retry.hidden = !this.pending.size;
    this.host.append(header, this.body, this.stage, this.notice, this.retry);
  }

  el(tag, words, cls) { return element(this.doc, tag, words, cls); }

  button(label, action, cls) {
    const button = this.el('button', label, cls);
    button.type = 'button';
    button.onclick = action;
    return button;
  }

  section(title) {
    const section = this.el('section', undefined, 'agent-setup-section');
    section.append(this.el('h3', title, 'agent-setup-heading'));
    return section;
  }

  async load(initialSetup) {
    this.page.paintIdentityColors();
    this.done.focus({ preventScroll: true });
    this.notice.textContent = 'Opening setup…';
    try {
      const setup = initialSetup ?? await this.read();
      if (!setup) return;
      this.facts = setup;
      this.notice.textContent = '';
      this.body.replaceChildren();
      if (this.allowColor && this.colors) this.body.append(this.colorSection());
      this.harnessHost = this.el('div');
      this.harnessHost.append(this.harness());
      this.outcomeHost = this.el('div');
      this.runtimeHost = this.el('div');
      this.paintSettings(setup);
      this.body.append(this.harnessHost, this.outcomeHost);
      if (this.row.kind === 'hosted') this.body.append(this.runtimeHost);
      this.editorHost = this.el('div');
      this.body.append(this.editorHost);
      if (setup.can_edit_roles) {
        const attempts = this.page.editAttempts.get(this.actor) ?? {};
        this.page.editAttempts.set(this.actor, attempts);
        this.editor = new TeamAgentEditor({
          host: this.editorHost, actor: this.actor, name: this.name, workspace: this.page.workspace,
          hosted: this.row.kind === 'hosted', attempts, read: this.page.read, send: this.page.send,
          current: this.current, cancel: () => this.leave(), updated: () => this.page.reload(), inline: true,
          setBusy: busy => {
            this.done.disabled = this.writing || busy;
            if (!busy) this.clearSaveWarning();
          },
        });
        await this.editor.load();
        if (this.current() && this.editor.advanced) this.editor.advanced.append(this.connections());
      } else this.editorHost.append(this.readOnlyEditor(setup));
      if (this.current() && this.page.changeAgentTopic) {
        const topics = this.button('Topics…', event => {
          if (this.current() && !this.writing && !this.editor?.saving)
            void this.page.cards.openTopics(this.actor, this.name, event.currentTarget, this.page);
        }, 'quiet agent-setup-topics-button');
        topics.setAttribute('aria-haspopup', 'dialog');
        this.body.append(topics);
      }
      if (this.current()) this.paintRetire();
    } catch (error) {
      if (this.current()) this.notice.textContent = error.message;
    }
  }

  paintSettings(setup) {
    this.outcomeHost.replaceChildren(this.outcomes(setup));
    if (this.row.kind === 'hosted') this.runtimeHost.replaceChildren(this.runtime(setup.runtime));
  }

  async read(cursor = null) {
    const answer = await this.page.read('workspace_team_agent_setup', {
      workspace_id: this.page.workspace, actor_id: this.actor, limit: 12, ...(cursor && { cursor }),
    });
    if (!this.current()) return null;
    if (answer.actor_id !== this.actor || answer.workspace_id !== this.page.workspace || !Array.isArray(answer.items))
      throw Error('The agent’s setup could not be confirmed.');
    return answer;
  }

  holdsRetirement() {
    return this.current() && this.pending.has('retire');
  }

  reportRetirementReadFailure() {
    if (!this.holdsRetirement()) return false;
    this.notice.textContent = 'The Team could not be refreshed. Confirm the retirement result here.';
    return true;
  }

  clearSaveWarning() {
    if (!this.warningPaint && !this.writing && !this.editor?.saving && this.notice.textContent === SAVE_WARNING)
      this.notice.textContent = '';
  }

  showSaveResult(words) {
    // Keep the refused frame even if a save succeeds immediately. Errors still take priority.
    if (this.warningPaint && this.notice.textContent === SAVE_WARNING) this.warningPaint.result = words;
    else this.notice.textContent = words;
  }

  prepareToLeave() {
    if (!this.current()) return true;
    if (this.writing || this.editor?.saving) {
      this.notice.textContent = SAVE_WARNING;
      this.notice.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      // A receipt may arrive before the refused press paints. Never hold up a retry.
      const win = this.doc.defaultView;
      const pending = this.warningPaint = {};
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
        if (this.warningPaint !== pending) return;
        this.warningPaint = null;
        if (pending.result && this.notice.textContent === SAVE_WARNING) this.notice.textContent = pending.result;
        else this.clearSaveWarning();
      }));
      return false;
    }
    if (this.holdsRetirement()) {
      this.notice.textContent = 'Retry retirement to confirm the result before leaving.';
      this.retry.focus({ preventScroll: true });
      return false;
    }
    if (this.retirement) this.page.management?.keepUndo(this.retirement);
    return true;
  }

  leave() {
    if (!this.prepareToLeave()) return;
    this.closed = true;
    this.close();
  }

  colorSection() {
    const section = this.section('Color');
    const chips = this.el('div', undefined, 'agent-setup-colors');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Agent color');
    const paint = () => {
      for (const chip of chips.children) chip.setAttribute('aria-pressed',
        String(chip.dataset.color === this.page.color(this.actor)));
      this.page.paintIdentityColors();
    };
    for (const color of this.colors.palette ?? AGENT_PALETTE) {
      const chip = this.button(color, async () => {
        if (!this.current() || this.writing) return;
        try {
          this.writing = true;
          const receipt = await this.colors.choose(this.actor, color);
          if (this.current() && receipt?.status === 'committed') paint();
          else if (this.current()) this.notice.textContent = receipt?.error?.message ?? 'The color could not be saved.';
        } catch (error) {
          if (this.current()) this.notice.textContent = error.message;
        } finally {
          this.writing = false;
          this.clearSaveWarning();
        }
      }, `agent-${color} agent-setup-swatch`);
      chip.dataset.color = color;
      chip.setAttribute('aria-label', color);
      chips.append(chip);
    }
    section.append(chips);
    paint();
    return section;
  }

  harness() {
    const section = this.section('Harness');
    const hosted = this.row.kind === 'hosted';
    section.append(this.el('p', hosted ? 'Theseus · Codex' : 'On Tony’s Mac'));
    section.append(this.el('p', hosted
      ? `A seat Theseus hosts. ${this.row.seat_state === 'ready' ? 'Seat: ready.' : 'No ready seat on record.'}`
      : 'A session started by hand. Core records it as a Mac agent.', 'muted'));
    return section;
  }

  outcomes(setup) {
    const section = this.section('Outcomes');
    const chips = this.el('div', undefined, 'agent-setup-outcomes');
    const note = this.el('p', undefined, 'muted');
    note.setAttribute('role', 'status');
    const more = this.button('More outcomes', () => void addPage());
    const place = entries => {
      for (const item of entries) {
        const check = this.el('span', '✓ ');
        check.setAttribute('aria-hidden', 'true');
        const paint = () => {
          chip.setAttribute('aria-pressed', String(item.present));
          check.hidden = !item.present;
        };
        const chip = this.button(undefined, async () => {
          const present = !item.present;
          const result = await this.send(chip, item.workspace_id, 'workspace.member_set',
            { workspace_id: item.workspace_id }, { actor_id: this.actor, present },
            { workspace_revision: item.workspace_revision });
          if (!result) return;
          item.present = result.present;
          item.workspace_revision = result.version;
          paint();
          const saved = `${item.present ? 'Added to' : 'Taken off'} ${item.title}. Saved.`;
          if (this.facts.runtime?.workspace_id === item.workspace_id) await this.readSettings(saved);
          else note.textContent = saved;
          void this.page.reload();
        }, 'agent-setup-chip');
        chip.append(check, item.title);
        paint();
        chip.disabled = !item.may_edit;
        chips.append(chip);
      }
    };
    let cursor = setup.next_cursor;
    const addPage = async () => {
      more.disabled = true;
      try {
        const answer = await this.read(cursor);
        if (!answer) return;
        cursor = answer.next_cursor;
        place(answer.items);
        more.hidden = cursor == null;
      } catch (error) {
        if (this.current()) this.notice.textContent = error.message;
      } finally { more.disabled = false; }
    };
    place(setup.items);
    more.hidden = cursor == null;
    section.append(chips, more, note);
    return section;
  }

  runtime(runtime) {
    const section = this.section('Runtime');
    if (!runtime) {
      section.append(this.el('p', 'Runtime settings are managed by the host.', 'muted'));
      return section;
    }
    const selectors = this.el('div', undefined, 'agent-setup-runtime');
    for (const [field, title, options] of [
      ['model', 'Model', runtime.models], ['reasoning_effort', 'Reasoning effort', runtime.efforts],
    ]) {
      const label = this.el('label', title);
      const select = this.el('select');
      select.setAttribute('aria-label', title);
      const option = value => Object.assign(this.el('option', seatModels.get(value) ?? (value || 'Host default')),
        { value, disabled: !options.includes(value) });
      const current = runtime[field] ?? '';
      for (const value of new Set([current, ...options])) select.append(option(value));
      select.value = current;
      select.disabled = !runtime.may_edit;
      select.onchange = async () => {
        const selected = select.value;
        const result = await this.seatWrite(select, runtime, 'workspace.hosted_seat_runtime_set', { [field]: selected });
        if (result) {
          runtime[field] = result.seat[field];
          this.showSaveResult('Saved. Applies from the next fresh turn.');
        }
        select.value = runtime[field] ?? '';
      };
      label.append(select);
      selectors.append(label);
    }
    section.append(selectors);
    if (runtime.can_end) {
      const controls = this.el('div');
      const confirm = this.el('div');
      confirm.hidden = true;
      const end = this.button('Confirm end seat', async () => {
        const result = await this.seatWrite(end, runtime, 'workspace.hosted_seat_end', {});
        if (!result) return;
        for (const control of selectors.querySelectorAll('select')) control.disabled = true;
        controls.remove();
        this.showSaveResult('The seat is ending.');
        this.done.focus({ preventScroll: true });
        void this.page.reload();
      }, 'agent-setup-danger');
      const opener = this.button('End seat…', () => {
        opener.hidden = true;
        confirm.hidden = false;
        cancel.focus();
      });
      const cancel = this.button('Cancel', () => {
        if (this.writing) return;
        confirm.hidden = true;
        opener.hidden = false;
        opener.focus();
      });
      confirm.append(this.el('p', `End the hosted seat for ${this.name}?`), cancel, end);
      controls.append(opener, confirm);
      section.append(controls);
    }
    return section;
  }

  async seatWrite(control, runtime, kind, args) {
    const result = await this.send(control, kind, kind,
      { workspace_id: runtime.workspace_id, seat_request_id: runtime.seat_request_id },
      args, { seat_revision: runtime.seat_revision });
    if (result) runtime.seat_revision = result.seat.version;
    return result;
  }

  readOnlyEditor(setup) {
    const section = this.el('div');
    const prompt = this.section('Prompt');
    prompt.append(this.el('p', 'The agent’s owner manages its prompt.', 'muted'));
    const advanced = this.el('details');
    advanced.append(this.el('summary', 'Advanced', 'agent-setup-heading'));
    const roles = this.section('Roles');
    for (const [label, resolved] of [['Core uses these roles', true], ['Labels', false]]) {
      const group = this.el('div', undefined, 'agent-setup-role-group');
      group.append(this.el('span', label));
      for (const role of setup.catalog.filter(role => setup.resolved_roles.includes(role) === resolved)) {
        const selected = setup.roles.includes(role);
        group.append(this.el('span', `${selected ? '✓ ' : ''}${ROLE_LABELS[role] ?? role}`, 'agent-setup-role'));
      }
      roles.append(group);
    }
    advanced.append(roles, this.connections());
    section.append(prompt, advanced);
    return section;
  }

  connections() {
    const section = this.section('Connections');
    const gmail = this.el('a', 'Gmail inbox: operator setup today ›');
    gmail.href = 'https://github.com/commonfabric-offcuts/theseus/blob/release/first-01/docs/mail-watcher.md';
    section.append(gmail, this.el('p', 'Signal uses the recipient’s sender when the agent asks them or waits on them.', 'muted'));
    return section;
  }

  updateRow(row) {
    const seatChanged = this.row.seat_state !== row.seat_state;
    this.row = row;
    this.name = row.name || this.actor;
    if (this.pill && this.pill.textContent !== this.name) this.pill.textContent = this.name;
    this.editor?.showUpdates(row);
    if (seatChanged && this.harnessHost) {
      this.harnessHost.replaceChildren(this.harness());
      void this.readSettings();
    }
    if (this.facts) this.paintRetire();
  }

  paintRetire() {
    if (this.retirement || this.writing || this.pending.has('retire')) return;
    if (!this.row.can_retire) this.stage.replaceChildren();
    else if (!this.stage.firstChild) this.stage.append(this.button('Retire…', () => void this.previewRetirement()));
  }

  async previewRetirement() {
    if (!this.current() || this.writing || this.editor?.saving || this.warningPaint) return;
    const opener = this.stage.firstElementChild;
    opener.disabled = true;
    const checking = 'Checking what closes with this retirement…';
    this.notice.textContent = checking;
    // A newer status, including a refused switch, supersedes this preview and its focus.
    const previewCurrent = () => this.current() && this.notice.textContent === checking;
    try {
      const preview = await this.page.read('agent_retirement_preview', { workspace_id: this.page.workspace, actor_id: this.actor });
      if (!previewCurrent()) return;
      if (preview.actor_id !== this.actor || preview.workspace_id !== this.page.workspace) throw Error('The retirement preview could not be confirmed.');
      const form = this.el('section', undefined, 'agent-setup-retire');
      const select = this.el('select');
      select.setAttribute('aria-label', 'What happens to its open work');
      for (const other of preview.successors) select.append(Object.assign(this.el('option', `Hand it to ${other.name}`), { value: other.actor_id }));
      select.append(Object.assign(this.el('option', 'Close it'), { value: '' }));
      select.value = '';
      const counts = this.el('p');
      const describe = (asks, deliveries) => `${asks} ask${asks === 1 ? '' : 's'} and ${deliveries} deliver${deliveries === 1 ? 'y' : 'ies'}`;
      counts.textContent = preview.requests_and_answers
        ? `${preview.requests_and_answers} requests and answers close.` : '';
      let previewRequest = 0;
      select.onchange = async () => {
        const request = ++previewRequest;
        const successor = select.value;
        confirm.disabled = Boolean(successor);
        if (!successor) {
          counts.textContent = preview.requests_and_answers
            ? `${preview.requests_and_answers} requests and answers close.` : '';
          return;
        }
        counts.textContent = checking;
        try {
          const answer = await this.page.read('agent_retirement_preview',
            { workspace_id: this.page.workspace, actor_id: this.actor, handoff_to: successor });
          if (!this.current() || request !== previewRequest) return;
          if (answer.actor_id !== this.actor || answer.workspace_id !== this.page.workspace || answer.handoff?.actor_id !== successor)
            throw Error('The handoff preview could not be confirmed.');
          counts.textContent = `${describe(answer.handoff.asks, answer.handoff.deliveries)} go to ${select.selectedOptions[0].textContent.replace('Hand it to ', '')}.`;
          confirm.disabled = false;
        } catch (error) {
          if (this.current() && request === previewRequest) counts.textContent = error.message;
        }
      };
      const confirm = this.button('Retire', async () => {
        const result = await this.send(confirm, 'retire', 'agent.retire',
          { actor_id: this.actor }, { workspace_id: this.page.workspace, ...(select.value && { handoff_to: select.value }) },
          {});
        if (result) this.showRetired(result);
      }, 'agent-setup-danger');
      form.append(this.el('h3', `Retire ${this.name}. Its open work:`), select, counts, confirm, this.button('Cancel', () => {
        if (this.writing || this.pending.has('retire')) return;
        this.stage.replaceChildren(opener);
        opener.focus();
      }));
      this.stage.replaceChildren(form);
      this.notice.textContent = '';
      select.focus();
    } catch (error) {
      if (previewCurrent()) this.notice.textContent = error.message;
    } finally { opener.disabled = false; }
  }

  showRetired(result) {
    this.retirement = result.retirement_id;
    this.body.hidden = true;
    this.host.dataset.retired = '';
    this.stage.replaceChildren(this.el('p', 'Retired just now. Undo stays on its receipt until its deadline.'));
    this.page.management?.showUndo(this.name, result.retirement_id,
      Math.max(0, result.undo_until_ms - Date.now()), this.actor, false, {
        host: this.stage, finished: () => { if (this.current()) this.leave(); },
      });
    void this.page.reload();
  }

  matches(attempt, result) {
    if (!result) return false;
    const { kind, target, args } = attempt;
    if (kind === 'workspace.member_set') return result.actor_id === this.actor &&
      result.workspace_id === target.workspace_id && result.present === args.present && Number.isSafeInteger(result.version);
    if (kind === 'agent.retire') return result.actor_id === this.actor && result.handoff_to === (args.handoff_to ?? null) &&
      typeof result.retirement_id === 'string' && Number.isSafeInteger(result.undo_until_ms);
    if (result.workspace_id !== target.workspace_id || result.seat_request_id !== target.seat_request_id ||
        result.seat?.agent_id !== this.actor || !Number.isSafeInteger(result.seat.version)) return false;
    if (kind === 'workspace.hosted_seat_end') return ['ending', 'ended'].includes(result.seat.state);
    return Object.entries(args).every(([field, value]) => result.seat[field] === value);
  }

  async retryChange() {
    const [saved] = this.pending;
    if (!saved) return;
    const [key, attempt] = saved;
    const result = await this.sendAttempt(this.retry, key, attempt);
    if (!result) return;
    if (attempt.kind === 'agent.retire') {
      this.showRetired(result);
      return;
    }
    await this.readSettings('The previous change was confirmed.');
    if (this.current()) this.done.focus({ preventScroll: true });
    void this.page.reload();
  }

  async readSettings(words) {
    const request = this.settingsRead = Symbol();
    try {
      const setup = await this.read();
      if (!setup || this.settingsRead !== request) return;
      this.facts = setup;
      this.paintSettings(setup);
      if (words) this.showSaveResult(words);
    } catch (error) {
      if (this.current() && this.settingsRead === request) this.notice.textContent = error.message;
    }
  }

  async send(control, key, kind, target, args, expected) {
    if (!this.current() || this.writing || this.editor?.saving || !this.page.send) return null;
    if (this.pending.size) {
      this.notice.textContent = 'Retry the previous change before saving another.';
      this.retry.focus({ preventScroll: true });
      return null;
    }
    const attempt = { operation: crypto.randomUUID(), kind, target, args, expected };
    this.pending.set(key, attempt);
    if (kind === 'agent.retire') this.retainRetirement?.(true);
    return this.sendAttempt(control, key, attempt);
  }

  async sendAttempt(control, key, attempt) {
    if (!this.current() || this.writing || this.editor?.saving || !this.page.send || !this.facts) return null;
    this.writing = this.done.disabled = control.disabled = this.retry.disabled = true;
    this.showSaveResult('');
    try {
      const receipt = await this.page.send(attempt.kind, attempt.target, attempt.args, attempt.expected, attempt.operation);
      if (receipt?.operation_id !== attempt.operation || receipt.kind !== attempt.kind || receipt.instance_id !== this.facts.instance_id)
        throw Error('The result could not be confirmed. Retry the previous change.');
      if (receipt.status === 'committed' && receipt.recorded && this.matches(attempt, receipt.result)) {
        this.pending.delete(key);
        return this.current() ? receipt.result : null;
      }
      if (receipt.status === 'rejected' && (receipt.recorded || receipt.error?.retryable === false)) {
        this.pending.delete(key);
        if (attempt.kind === 'agent.retire') this.retainRetirement?.(false);
      }
      if (!this.current()) return null;
      if (['REVISION_CONFLICT', 'SEAT_UNAVAILABLE'].includes(receipt.error?.code)) {
        await this.readSettings('This changed elsewhere. The current settings are shown.');
        this.done.focus({ preventScroll: true });
      } else this.notice.textContent = receipt.error?.message ?? 'The result is unknown. Retry the previous change.';
      return null;
    } catch (error) {
      if (this.current()) this.notice.textContent = error.message;
      return null;
    } finally {
      this.writing = control.disabled = this.retry.disabled = false;
      this.clearSaveWarning();
      this.done.disabled = Boolean(this.editor?.saving);
      this.retry.hidden = !this.pending.size;
    }
  }
}
