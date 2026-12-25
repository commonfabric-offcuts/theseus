import { ROLE_COLORS, ROLE_DETAILS, ROLE_GUIDE, ROLE_LABELS } from './role-chips.mjs';

const stamp = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const savedText = prompt => (prompt.prompt?.body ?? '').replace(/\r\n?/g, '\n');
const validatedRefusals = new Set(['INVALID_ARGUMENT', 'PROMPT_TOO_LARGE']);
const seatFileRefusals = new Set([
  'FORBIDDEN', 'REVISION_CONFLICT', 'SEAT_PROMPT_ALREADY_IMPORTED', 'SEAT_PROMPT_UNAVAILABLE',
]);
const el = (doc, tag, text = '') => {
  const node = doc.createElement(tag);
  node.textContent = text;
  return node;
};
const status = doc => {
  const node = el(doc, 'p');
  node.className = 'team-editor-status muted';
  node.setAttribute('role', 'status');
  return node;
};
const button = (doc, label, click) => {
  const node = el(doc, 'button', label);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
};
const message = (error, fallback) => error?.message || fallback;

export class TeamAgentEditor {
  constructor({ host, actor, name, workspace, hosted, attempts, read, send, current, cancel, updated, inline = false, setBusy = null }) {
    Object.assign(this, { host, actor, name, workspace, hosted, attempts, read, send, current, updated, inline, setBusy });
    this.doc = host.ownerDocument;
    this.roleWrite = { key: 'roles', note: status(this.doc), busy: false };
    this.promptWrite = { key: 'prompt', note: status(this.doc), busy: false };
    this.teamReadNote = status(this.doc);
    this.loadNote = status(this.doc);
    this.loadNote.textContent = 'Opening roles and prompt…';
    this.historyOpen = !inline;
    this.inlineId = inline ? crypto.randomUUID() : null;
    host.append(this.teamReadNote, this.loadNote);
    this.footer = el(this.doc, 'footer');
    this.footer.className = 'team-editor-footer';
    this.cancelButton = button(this.doc, 'Cancel', cancel);
    this.saveButton = button(this.doc, 'Save roles', () => void this.saveChanges());
    this.saveButton.disabled = true;
    this.footer.append(this.roleWrite.note, this.promptWrite.note, this.cancelButton, this.saveButton);
    if (this.inline) {
      this.savePromptButton = button(this.doc, 'Save prompt', () => void this.savePrompt({ body: this.promptBody() }));
      this.saveRoleButton = button(this.doc, 'Save roles', () => void this.saveRoles());
    }
  }

  async load() {
    try {
      const [roles, { prompt, history }] = await Promise.all([
        this.read('agent_roles', { actor_id: this.actor }), this.readPromptVersions(),
      ]);
      if (!this.current()) return;
      this.instanceId = roles.instance_id;
      this.confirm(roles, prompt, history);
      this.roleRevision = roles.role_revision;
      this.savedRoles = new Set(roles.roles);
      this.roles = new Set(this.attempts.roles?.args.roles ?? roles.roles);
      this.roleButtons = new Map();
      this.prompt = prompt;
      this.history = history.items;
      this.historyCursor = history.next_cursor;
      this.promptReady = true;
      const rolesSection = this.roleSection(roles.catalog, roles.resolved_roles);
      const promptSection = this.promptSection();
      const historySection = this.historySection();
      if (this.inline) {
        this.advanced = el(this.doc, 'details');
        this.advanced.className = 'agent-setup-advanced';
        const summary = el(this.doc, 'summary', 'Advanced');
        summary.className = 'agent-setup-heading';
        this.advanced.append(summary, rolesSection);
        this.host.replaceChildren(this.teamReadNote, promptSection, historySection, this.advanced);
      } else this.host.replaceChildren(this.teamReadNote, rolesSection, promptSection, historySection);
      for (const section of [this.roleWrite, this.promptWrite]) {
        if (this.attempts[section.key]) section.note.textContent = 'Confirmation is unknown. Retry this save.';
      }
      this.controls();
    } catch (error) {
      if (this.current()) this.loadNote.textContent = message(error, 'The roles and prompt could not be read.');
    }
  }

  async readPromptVersions() {
    const target = { actor_id: this.actor };
    const prompt = await this.read('agent_prompt', target);
    const history = this.historyOpen !== false ? await this.read('agent_prompt_history',
      { ...target, cursor: prompt.current_version + 1, limit: 8 }) : { ...prompt, items: [], next_cursor: null };
    return { prompt, history };
  }

  showTeamRead(words) {
    this.teamReadNote.textContent = words;
  }

  confirm(...views) {
    if (views.some(view => view.actor_id !== this.actor || view.instance_id !== this.instanceId)) {
      throw Error('The agent could not be confirmed.');
    }
  }

  roleSection(catalog, resolved = []) {
    const section = el(this.doc, 'section');
    section.className = 'team-editor-section';
    const choices = el(this.doc, 'div');
    choices.className = 'team-editor-role-choices';
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'Roles');
    const roleGroups = this.inline ? [el(this.doc, 'div'), el(this.doc, 'div')] : [choices];
    if (this.inline) {
      for (const [index, label] of ['Core uses these roles', 'Labels'].entries()) {
        roleGroups[index].className = 'agent-setup-role-group';
        roleGroups[index].append(el(this.doc, 'span', label));
        choices.append(roleGroups[index]);
      }
    }
    for (const role of catalog) {
      const choice = button(this.doc, ROLE_LABELS[role] ?? role, () => {
        if (this.roles.has(role)) this.roles.delete(role);
        else this.roles.add(role);
        this.controls();
      });
      choice.className = `team-editor-role-toggle agent-${ROLE_COLORS[role]}`;
      if (Object.hasOwn(ROLE_DETAILS, role)) choice.setAttribute('aria-description', ROLE_DETAILS[role]);
      this.roleButtons.set(role, choice);
      roleGroups[this.inline && !resolved.includes(role) ? 1 : 0].append(choice);
    }
    const hint = el(this.doc, 'p', 'An agent can hold any number of roles.');
    hint.className = 'muted';
    const guide = el(this.doc, 'p', ROLE_GUIDE);
    guide.className = 'muted';
    this.refreshRolesButton = button(this.doc, 'Read current roles', () => void this.refreshRoles());
    const title = el(this.doc, 'h3', 'Roles');
    if (this.inline) title.className = 'agent-setup-heading';
    section.append(title, choices);
    if (this.inline) section.append(this.refreshRolesButton, this.saveRoleButton, this.roleWrite.note);
    else section.append(guide, hint, this.refreshRolesButton);
    return section;
  }

  promptBody() {
    return this.restoredBody ?? this.text.value;
  }

  async restorePrompt(version) {
    if (this.saving || this.restoring || this.refreshing || !this.promptReady || this.attempts.prompt || this.attempts.roles) return;
    if (this.changes().prompt && !this.doc.defaultView.confirm('Replace your unsaved prompt?')) return;
    this.restoring = true;
    this.controls();
    try {
      const saved = await this.read('agent_prompt', { actor_id: this.actor, version });
      if (!this.current()) return;
      this.confirm(saved);
      if (saved.prompt?.version !== version || saved.current_version !== this.prompt.current_version) throw Error('The prompt version could not be confirmed.');
      this.restoredBody = saved.prompt.body;
      this.text.value = this.restoredBody;
      this.promptWrite.note.textContent = this.changes().prompt
        ? `Prompt from v${version} loaded. Save to restore it.` : 'The saved prompt already matches.';
      this.text.focus();
    } catch (error) {
      if (this.current()) this.promptWrite.note.textContent = message(error, 'The prompt could not be read.');
    } finally {
      this.restoring = false;
      if (this.current()) this.controls();
    }
  }

  promptSection() {
    const section = el(this.doc, 'section');
    section.className = 'team-editor-section';
    const label = el(this.doc, 'label');
    this.text = el(this.doc, 'textarea');
    this.text.rows = this.inline ? 6 : 7;
    this.text.value = this.attempts.prompt?.args.body ?? this.prompt.prompt?.body ?? '';
    this.text.addEventListener('input', () => {
      this.restoredBody = null;
      this.controls();
    });
    this.promptVersion = el(this.doc, 'span');
    this.promptVersion.className = 'agent-setup-version';
    const title = el(this.doc, 'strong', 'Prompt');
    if (this.inline) {
      title.className = 'agent-setup-heading';
      title.append(this.promptVersion);
    }
    label.append(title, this.text);
    const action = el(this.doc, 'div');
    action.className = 'team-editor-actions';
    this.importSeatButton = button(this.doc, 'Bring in the seat file', () => void this.savePrompt({ seat_file: true }));
    this.refreshPromptButton = button(this.doc, 'Read saved prompt', () => void this.refreshPrompt(this.keepPromptDraft));
    action.append(this.importSeatButton, this.refreshPromptButton);
    const hint = el(this.doc, 'p', 'Applies from its next delivery that starts a fresh turn.');
    hint.className = 'muted';
    this.notebook = el(this.doc, 'details');
    this.notebookChoices = el(this.doc, 'div');
    this.notebookChoices.className = 'team-editor-notebook';
    this.notebookNote = status(this.doc);
    this.notebook.append(el(this.doc, 'summary', 'Bring in from this Notebook'), this.notebookChoices, this.notebookNote);
    this.notebook.addEventListener('toggle', () => {
      if (this.notebook.open && !this.notebookLoaded) void this.loadNotebook();
    });
    if (this.inline) {
      const macHint = el(this.doc, 'p', 'A Mac agent reads it only when it’s pasted in.');
      macHint.className = 'muted';
      section.append(label, this.hosted ? hint : macHint, this.savePromptButton, this.refreshPromptButton, this.promptWrite.note);
      if (!this.hosted) {
        this.copyPrompt = button(this.doc, 'Copy prompt', async () => {
          try { await this.doc.defaultView.navigator.clipboard.writeText(savedText(this.prompt)); }
          catch (error) { if (this.current()) this.promptWrite.note.textContent = error.message; return; }
          if (this.current()) this.promptWrite.note.textContent = 'Saved prompt copied.';
        });
        section.append(this.copyPrompt);
      }
    } else section.append(label, ...(this.hosted ? [hint] : []), action, this.notebook);
    return section;
  }

  historySection() {
    const section = el(this.doc, this.inline ? 'details' : 'section');
    section.className = 'team-editor-section';
    this.historyList = el(this.doc, 'ul');
    this.historyList.className = 'team-editor-history';
    this.historyList.setAttribute('role', 'list');
    this.historyMore = button(this.doc, 'More versions', () => void this.moreHistory());
    this.comparison = el(this.doc, 'div');
    this.comparison.setAttribute('aria-live', 'polite');
    this.comparison.className = 'team-prompt-compare';
    this.comparison.id = this.inline ? `team-prompt-comparison-${this.inlineId}` : 'team-prompt-comparison';
    if (this.inline) {
      this.historySummary = el(this.doc, 'summary');
      this.historySummary.className = 'agent-setup-heading';
      section.append(this.historySummary, this.historyList, this.historyMore, this.comparison,
        this.importSeatButton, this.seatFileNote(), this.notebook);
      section.addEventListener('toggle', () => {
        if (section.open && !this.historyOpen) {
          this.historyOpen = true;
          this.historyCursor = this.prompt.current_version + 1;
          void this.moreHistory();
        }
      });
    } else section.append(el(this.doc, 'h3', 'Prompt history'), this.historyList, this.historyMore, this.comparison);
    this.paintHistory();
    return section;
  }

  seatFileNote() {
    this.importSeatNote = el(this.doc, 'p', 'Once per agent. Saves the seat file as a new version.');
    this.importSeatNote.className = 'muted';
    return this.importSeatNote;
  }

  historyLabel(row) {
    return [
      `v${row.version}`, row.editor_name || row.editor_id,
      this.inline ? time.format(row.recorded_ms) : stamp.format(row.recorded_ms),
      row.version === this.prompt.applied_version ? 'in use' : null,
    ].filter(Boolean).join(' · ');
  }

  versionSource(row, comparison = false) {
    const label = comparison ? `v${row.version} · ${row.editor_name || row.editor_id}` : this.historyLabel(row);
    const source = el(this.doc, 'span', label);
    source.className = 'team-history-source';
    if (row.because_topic_id && row.because_message_id) {
      const author = row.because_author_name?.trim() || 'Owner';
      const link = el(this.doc, 'a', `${author}’s message`);
      link.href = '?' + new URLSearchParams({ topic: row.because_topic_id, message: row.because_message_id });
      // Keep the prompt draft and any unresolved operation mounted while checking the request.
      link.target = '_blank';
      link.rel = 'noopener';
      link.setAttribute('aria-label', `${link.textContent} for v${row.version} (opens in a new tab)`);
      source.append(' ', link);
    }
    return source;
  }

  paintHistory() {
    if (this.historySummary) {
      const count = this.prompt.current_version;
      this.historySummary.textContent = `Versions and sources · ${count} version${count === 1 ? '' : 's'}`;
    }
    const rows = this.history.map(row => {
      const item = el(this.doc, 'li');
      item.append(this.versionSource(row));
      if (row.version !== this.prompt.current_version) {
        const compare = el(this.doc, 'a', 'Compare');
        compare.href = '#' + this.comparison.id;
        compare.setAttribute('aria-label', `Compare v${row.version} with the saved prompt`);
        compare.addEventListener('click', event => {
          event.preventDefault();
          void this.compare(row.version);
        });
        const restore = button(this.doc, 'Restore', () => void this.restorePrompt(row.version));
        restore.className = 'link-button';
        restore.setAttribute('aria-label', `Restore prompt v${row.version}`);
        const actions = el(this.doc, 'span');
        actions.className = 'team-history-actions';
        actions.append(compare, restore);
        item.append(actions);
      }
      return item;
    });
    this.historyList.replaceChildren(...(rows.length ? rows : [el(this.doc, 'li', 'No saved versions yet')]));
    this.historyMore.hidden = this.historyCursor == null;
  }

  async moreHistory() {
    const cursor = this.historyCursor;
    const saved = this.prompt.current_version;
    this.historyMore.disabled = true;
    try {
      const page = await this.read('agent_prompt_history', { actor_id: this.actor, cursor, limit: 8 });
      if (!this.current() || this.historyCursor !== cursor || this.prompt.current_version !== saved) return;
      this.confirm(page);
      this.history.push(...page.items);
      this.historyCursor = page.next_cursor;
      this.paintHistory();
      this.controls();
    } catch (error) {
      if (this.current()) this.promptWrite.note.textContent = message(error, 'More versions could not be read.');
    } finally {
      this.historyMore.disabled = false;
    }
  }

  showUpdates(row) {
    this.lastRow = row;
    // Changes can arrive while a read or a two-field save is in flight.
    if (!this.prompt || this.saving || this.refreshing || this.refreshingRoles || this.restoring) {
      this.pendingRow = row;
      return;
    }
    if (row.prompt) this.showApplied(row.prompt.applied_version);
    if (this.attempts.roles || this.attempts.prompt) return;
    const pending = this.changes();
    if (row.prompt?.version > this.prompt.current_version && this.promptReady && !this.refreshing) {
      if (pending.prompt) {
        this.promptReady = false;
        this.keepPromptDraft = true;
        this.promptWrite.note.textContent = 'Prompt changed elsewhere. Read the latest version before saving.';
        this.controls();
      } else void this.refreshPrompt();
    }
  }

  showApplied(version) {
    if (!this.prompt || this.prompt.applied_version === version) return;
    const previous = this.prompt.applied_version;
    this.prompt.applied_version = version;
    // Keep the Compare links mounted so a live update does not move keyboard focus.
    this.history.forEach((row, index) => {
      if (row.version === previous || row.version === version) {
        this.historyList.children[index].firstChild.firstChild.nodeValue = this.historyLabel(row);
      }
    });
  }

  async compare(version) {
    const serial = this.compareSerial = (this.compareSerial ?? 0) + 1;
    const latest = this.prompt.current_version;
    this.comparison.textContent = 'Reading versions…';
    try {
      const versions = await Promise.all([version, latest].map(version =>
        this.read('agent_prompt', { actor_id: this.actor, version })));
      if (!this.current() || serial !== this.compareSerial) return;
      this.confirm(...versions);
      this.comparison.replaceChildren(...versions.map(({ prompt }) => {
        const column = el(this.doc, 'section');
        const title = el(this.doc, 'h4');
        title.append(this.versionSource(prompt, true));
        column.append(title, el(this.doc, 'pre', prompt.body));
        return column;
      }));
      this.comparison.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (this.current() && serial === this.compareSerial) {
        this.comparison.textContent = message(error, 'The versions could not be read.');
      }
    }
  }

  async loadNotebook(cursor) {
    this.notebookLoaded = true;
    const more = this.notebookMore;
    if (more) more.disabled = true;
    this.notebookNote.textContent = 'Reading pages…';
    try {
      const page = await this.read('memory_items', {
        owner_scope: { kind: 'workspace', id: this.workspace }, limit: 12, ...(cursor == null ? {} : { cursor }),
      });
      if (!this.current()) return;
      more?.remove();
      for (const note of page.items) {
        if (note.withheld) continue;
        const label = el(this.doc, 'label');
        const choice = el(this.doc, 'input');
        choice.type = 'radio';
        choice.name = this.inline ? `team-prompt-notebook-${this.inlineId}` : 'team-prompt-notebook';
        choice.addEventListener('change', () => {
          this.notebookPage = { item_id: note.id, revision: note.revision };
          this.controls();
        });
        label.append(choice, ` ${note.title || 'Untitled page'} · v${note.revision}`);
        const excerpt = (note.body ?? '').replace(/\s+/g, ' ').trim();
        if (excerpt) {
          const brief = el(this.doc, 'small', excerpt.length > 96 ? excerpt.slice(0, 96) + '…' : excerpt);
          brief.className = 'team-notebook-excerpt muted';
          label.append(' ', brief);
        }
        this.notebookChoices.append(label);
      }
      if (page.next_cursor != null) {
        this.notebookMore = button(this.doc, 'More pages', () => void this.loadNotebook(page.next_cursor));
        this.notebookChoices.append(this.notebookMore);
      }
      if (!this.importNotebookButton) {
        this.importNotebookButton = button(this.doc, 'Bring in and save', () => void this.savePrompt({ notebook: this.notebookPage }));
        this.notebook.append(this.importNotebookButton);
      }
      this.notebookNote.textContent = this.notebookChoices.childElementCount ? '' : 'No readable pages.';
      this.controls();
    } catch (error) {
      if (!this.current()) return;
      if (more) more.disabled = false;
      else this.notebookLoaded = false;
      this.notebookNote.textContent = message(error, 'The Notebook could not be read.');
    }
  }

  changes() {
    // A retry settles its captured command before sending any later edits.
    if (this.attempts.roles) return { roles: true, prompt: false };
    if (this.attempts.prompt) return { roles: false, prompt: true };
    const roles = this.savedRoles.size !== this.roles.size || [...this.roles].some(role => !this.savedRoles.has(role));
    return { roles, prompt: this.restoredBody != null
      ? this.restoredBody !== this.prompt.prompt?.body : this.text.value !== savedText(this.prompt) };
  }

  get saving() {
    return Boolean(this.savingChanges || this.roleWrite.busy || this.promptWrite.busy);
  }

  controls() {
    const busy = Boolean(this.saving || this.refreshing || this.restoring);
    if (!busy && this.pendingRow) {
      const row = this.pendingRow;
      this.pendingRow = null;
      // Let write() apply its receipt before following a concurrent Team change.
      setTimeout(() => {
        if (this.current() && this.lastRow === row) this.showUpdates(row);
      }, 0);
    }
    this.setBusy?.(busy);
    this.cancelButton.disabled = busy;
    for (const [role, choice] of this.roleButtons) {
      choice.setAttribute('aria-pressed', String(this.roles.has(role)));
      choice.disabled = Boolean(busy || this.attempts.roles);
    }
    this.refreshRolesButton.hidden = !this.roleConflict;
    this.refreshRolesButton.disabled = busy || this.refreshingRoles;

    const locked = busy || Boolean(this.attempts.prompt) || !this.promptReady;
    this.text.readOnly = locked;
    for (const restore of this.historyList.querySelectorAll('button')) {
      restore.disabled = locked || Boolean(this.attempts.roles);
    }
    this.importSeatButton.hidden = this.prompt.seat_file_imported;
    if (this.importSeatNote) this.importSeatNote.hidden = this.importSeatButton.hidden;
    this.importSeatButton.disabled = locked;
    this.refreshPromptButton.hidden = this.promptReady;
    this.refreshPromptButton.disabled = busy || this.refreshing;
    if (this.importNotebookButton) this.importNotebookButton.disabled = locked || !this.notebookPage;

    const pending = this.changes();
    const retryRole = Boolean(this.attempts.roles);
    const retryPrompt = Boolean(this.attempts.prompt);
    if (retryRole) this.saveButton.textContent = 'Retry saving roles';
    else if (retryPrompt) this.saveButton.textContent = 'Retry saving prompt';
    else this.saveButton.textContent = pending.prompt ? `Save as v${this.prompt.current_version + 1}` : 'Save roles';

    const promptInvalid = pending.prompt && (!this.promptReady || (!retryPrompt && !this.text.value.trim()));
    this.saveButton.disabled = Boolean(busy || (pending.roles && this.roleConflict) || promptInvalid ||
      (!pending.roles && !pending.prompt));
    if (this.inline) {
      this.promptVersion.textContent = this.prompt.current_version ? ` · v${this.prompt.current_version} saved` : '';
      this.text.rows = Math.max(6, Math.min(22, this.text.value.split('\n').length));
      this.savePromptButton.hidden = !pending.prompt;
      this.savePromptButton.disabled = busy || Boolean(promptInvalid);
      this.savePromptButton.textContent = retryPrompt ? 'Retry saving prompt' : `Save as v${this.prompt.current_version + 1}`;
      this.saveRoleButton.hidden = !pending.roles;
      this.saveRoleButton.disabled = busy || Boolean(this.roleConflict);
      this.saveRoleButton.textContent = retryRole ? 'Retry saving roles' : 'Save roles';
      if (this.copyPrompt) this.copyPrompt.disabled = !this.prompt.current_version;
    }
  }

  async saveChanges() {
    if (!this.current() || this.saveButton.disabled) return;
    const pending = this.changes();
    this.savingChanges = true;
    this.controls();
    try {
      if (pending.roles && !(await this.saveRoles())) return;
      if (pending.prompt && this.current()) await this.savePrompt({ body: this.promptBody() });
    } finally {
      this.savingChanges = false;
      if (this.current()) this.controls();
    }
  }

  async write(section, kind, args, expected) {
    if (!this.current() || section.busy) return null;
    const intent = this.attempts[section.key] ??= { args, expected, id: crypto.randomUUID() };
    section.busy = true;
    section.note.textContent = 'Saving…';
    this.controls();
    try {
      const receipt = await this.send(kind, { actor_id: this.actor }, intent.args, intent.expected, intent.id);
      if (!this.current()) return null;
      if (receipt?.instance_id !== this.instanceId || receipt.operation_id !== intent.id || receipt.kind !== kind) {
        throw Error('The receipt did not match the save.');
      }
      if (receipt.status === 'committed' && receipt.recorded && receipt.result?.actor_id === this.actor) {
        delete this.attempts[section.key];
        return receipt.result;
      }
      const code = receipt.error?.code;
      const knownRefusal = validatedRefusals.has(code) || (intent.args.seat_file === true && seatFileRefusals.has(code));
      if (receipt.status !== 'rejected' || (!receipt.recorded && !knownRefusal)) {
        throw Error('The save outcome is unknown.');
      }
      delete this.attempts[section.key];
      if (code === 'REVISION_CONFLICT') {
        if (section === this.roleWrite) this.roleConflict = true;
        else {
          this.promptReady = false;
          this.keepPromptDraft = true;
        }
        section.note.textContent = 'This changed elsewhere. Read the latest version before saving.';
      } else section.note.textContent = receipt.error?.message || 'The change was refused.';
      return null;
    } catch (error) {
      if (this.current()) {
        if (error?.status === 413 && error.details?.error?.code === 'ENVELOPE_TOO_LARGE') {
          delete this.attempts[section.key];
          section.note.textContent = error.message;
        } else section.note.textContent = 'Confirmation is unknown. Retry this save.';
      }
      return null;
    } finally {
      section.busy = false;
      if (this.current()) this.controls();
    }
  }

  async refreshRoles() {
    if (this.refreshingRoles || !this.current()) return;
    this.refreshingRoles = true;
    this.controls();
    try {
      const saved = await this.read('agent_roles', { actor_id: this.actor });
      if (!this.current()) return;
      this.confirm(saved);
      this.roleRevision = saved.role_revision;
      this.savedRoles = new Set(saved.roles);
      this.roleConflict = false;
      const words = saved.roles.map(role => ROLE_LABELS[role]).join(', ') || 'none';
      this.roleWrite.note.textContent = `Current roles are ${words}. Review your selections before saving.`;
    } catch (error) {
      if (this.current()) this.roleWrite.note.textContent = message(error, 'Roles could not be read.');
    } finally {
      this.refreshingRoles = false;
      if (this.current()) this.controls();
    }
  }

  async saveRoles() {
    const result = await this.write(this.roleWrite, 'agent_roles.set', { roles: [...this.roles] },
      { role_revision: this.roleRevision });
    if (!result || !this.current()) return false;
    this.roleRevision = result.role_revision;
    this.savedRoles = new Set(result.roles);
    this.roleWrite.note.textContent = 'Roles saved.';
    this.controls();
    void this.updated();
    return true;
  }

  async savePrompt(args) {
    const result = await this.write(this.promptWrite, 'agent_prompt.save', args, { prompt_revision: this.prompt.current_version });
    if (!result || !this.current()) return;
    this.promptReady = false;
    this.promptWrite.note.textContent = this.inline
      ? `Saved as v${result.version}.${this.hosted ? ' It applies from its next fresh turn.' : ''}`
      : `Saved v${result.version}.`;
    this.controls();
    await this.refreshPrompt(false, result.version);
    if (this.current()) void this.updated();
  }

  async refreshPrompt(keepDraft = false, justSaved = null) {
    if (this.refreshing || !this.current()) return;
    this.refreshing = true;
    this.controls();
    try {
      const { prompt, history } = await this.readPromptVersions();
      if (!this.current()) return;
      this.confirm(prompt, history);
      this.prompt = prompt;
      if (!keepDraft) {
        if (prompt.current_version !== justSaved) this.promptWrite.note.textContent = '';
        this.restoredBody = null;
        this.text.value = prompt.prompt?.body ?? '';
      }
      this.history = history.items;
      this.historyCursor = history.next_cursor;
      this.promptReady = true;
      this.compareSerial = (this.compareSerial ?? 0) + 1;
      this.comparison.replaceChildren();
      this.paintHistory();
      if (keepDraft) {
        this.keepPromptDraft = false;
        this.promptWrite.note.textContent = `Read v${prompt.current_version}. Your draft is still in the editor.`;
        this.comparison.append(el(this.doc, 'h4', `Saved v${prompt.current_version}`),
          el(this.doc, 'pre', prompt.prompt?.body ?? ''));
      }
    } catch (error) {
      if (this.current()) {
        this.promptReady = false;
        this.promptWrite.note.textContent = message(error, 'The saved prompt could not be read.');
      }
    } finally {
      this.refreshing = false;
      if (this.current()) this.controls();
    }
  }
}
