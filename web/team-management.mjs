import { actorName } from './actor-names.mjs';
const node = (doc, tag, classname, words) => {
  const el = doc.createElement(tag);
  if (classname) el.className = classname;
  if (words !== undefined) el.textContent = words;
  return el;
};

export class TeamManagement {
  constructor({host, workspace, read, send, reload, current, undoCurrent = current, createAgent}) {
    Object.assign(this, {host, workspace, read, send, reload, current, undoCurrent, createAgent, doc: host.ownerDocument});
    const {doc} = this;
    this.serial = 0;
    this.undoControls = new Map();
    this.add = node(doc, 'button', 'quiet team-add-agent', '+ New agent');
    this.add.type = 'button';
    this.add.hidden = true;

    this.toast = node(doc, 'div', 'team-retirement-toast');
    this.toast.setAttribute('role', 'status');
    this.toast.hidden = true;
    this.sheet = node(doc, 'dialog', 'team-sheet team-management-sheet');
    this.sheet.setAttribute('aria-labelledby', 'team-management-title');
    const header = node(doc, 'header', 'team-sheet-header');
    this.title = node(doc, 'h2');
    this.title.id = 'team-management-title';
    this.close = node(doc, 'button', 'quiet', 'Cancel');
    this.close.type = 'button';
    this.close.onclick = () => this.sheet.close();
    header.append(this.title);
    this.body = node(doc, 'div', 'team-sheet-content');
    this.status = node(doc, 'p', 'team-note');
    this.status.setAttribute('role', 'status');
    this.footer = node(doc, 'footer', 'team-management-footer');
    this.footer.append(this.status, this.close);
    this.sheet.append(header, this.body, this.footer);
    this.sheet.addEventListener('cancel', event => { if (this.sending) event.preventDefault(); });
    this.sheet.addEventListener('close', () => {
      if (this.sheet.open) return;
      this.serial++;
      this.pending = null;
      this.opener?.focus({preventScroll: true});
    });
    host.append(this.add, this.toast, this.sheet);
  }

  paint(answer) {
    this.answer = answer;
    this.add.hidden = !answer;
    this.add.disabled = !this.createAgent || answer?.can_add_agent !== true;
    this.add.setAttribute('aria-description', this.add.disabled && answer ? "You can't add an agent here" : '');
    if (!answer && this.sheet.open && !this.sending && !this.pending && this.close.textContent !== 'Done')
      this.sheet.close();
    for (const [identity, control] of this.undoControls) {
      if (!answer?.items.some(item => item.actor_id === control.actor) || control.pending()) continue;
      void this.read('retirement', {retirement_id: identity}).then(status => {
        if (this.undoControls.get(identity) === control && status.state === 'undone')
          control.finish(`${control.name} restored.`);
      }).catch(() => {});
    }
  }

  begin(title, opener) {
    if (!this.current()) return null;
    this.opener = opener;
    this.title.textContent = title;
    this.close.textContent = 'Cancel';
    this.body.replaceChildren();
    this.footer.replaceChildren(this.status, this.close);
    this.status.textContent = '';
    if (!this.sheet.open) this.sheet.showModal();
    return ++this.serial;
  }

  isCurrent(serial) {
    return this.current() && this.sheet.open && this.serial === serial;
  }

  async issue(request) {
    const result = await this.send(request.kind, request.target, request.args, request.expected, request.operation);
    if (result?.operation_id !== request.operation || result.kind !== request.kind || typeof result.recorded !== 'boolean') {
      throw Error('Theseus could not confirm this request. Retry the same request.');
    }
    if (result.status === 'committed' && result.recorded) return result;
    const error = Error(result.error?.message || 'Theseus could not confirm this request.');
    error.definitive = result.status === 'rejected' && result.error?.retryable === false;
    throw error;
  }

  handle(form, button, request, completed, serial) {
    const controls = new Map([...form.querySelectorAll('input, select, textarea, button[aria-pressed]')].map(control => [control, control.disabled]));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (this.sending || !this.isCurrent(serial)) return;
      this.status.textContent = '';
      try {
        this.pending ??= {...request(), operation: crypto.randomUUID()};
      } catch (error) {
        this.status.textContent = error.message;
        return;
      }
      this.sending = true;
      this.close.disabled = true;
      button.disabled = true;
      try {
        const result = await this.issue(this.pending);
        if (!this.isCurrent(serial)) return;
        await completed(result);
        this.pending = null;
      } catch (error) {
        if (!this.isCurrent(serial)) return;
        if (error.definitive) this.pending = null;
        this.status.textContent = error.message;
        button.textContent = this.pending ? 'Retry the same request' : button.dataset.label;
        for (const [control, disabled] of controls) control.disabled = disabled || Boolean(this.pending);
      } finally {
        this.sending = false;
        this.close.disabled = false;
        button.disabled = false;
      }
    });
  }

  submit(form, label, danger = false) {
    const button = node(this.doc, 'button', danger ? 'team-retire-confirm' : 'primary', label);
    button.type = 'submit';
    button.dataset.label = label;
    form.id = 'team-management-inputs';
    button.setAttribute('form', form.id);
    this.footer.append(button);
    return button;
  }

  async openRetire(row, opener) {
    const name = actorName(row);
    const serial = this.begin(`Retire ${name}`, opener);
    if (serial === null) return;
    this.status.textContent = 'Checking what closes with this retirement…';
    let preview;
    try {
      preview = await this.read('agent_retirement_preview', {workspace_id: this.workspace, actor_id: row.actor_id});
      if (!this.isCurrent(serial)) return;
      if (preview.actor_id !== row.actor_id || preview.workspace_id !== this.workspace || !Array.isArray(preview.successors))
        throw Error('The retirement preview could not be confirmed.');
    } catch (error) {
      if (this.isCurrent(serial)) this.status.textContent = error.message;
      return;
    }
    this.status.textContent = '';
    const {doc} = this;
    const form = node(doc, 'form', 'team-management-form');
    const explanation = node(doc, 'p', '', `${name} stops getting work and leaves Health, team chips and @. Past messages show “${name} (retired)”. You can undo for one minute. The name becomes available after that minute.`);
    const handling = node(doc, 'fieldset', 'team-handling');
    const waiting = row.holds?.deliveries?.count ?? 0;
    handling.append(node(doc, 'legend', '', `Its ${waiting} waiting message${waiting === 1 ? '' : 's'}`));
    const handoff = node(doc, 'input');
    Object.assign(handoff, {type: 'radio', name: 'handling', value: 'hand', disabled: !preview.successors.length});
    const closed = node(doc, 'input');
    Object.assign(closed, {type: 'radio', name: 'handling', value: 'close', checked: !preview.successors.length});
    handoff.checked = preview.successors.length > 0;
    const handoffLabel = node(doc, 'label');
    handoffLabel.append(handoff, waiting === 1 ? 'Hand it to' : 'Hand them to');
    const successor = node(doc, 'select');
    successor.setAttribute('aria-label', 'Successor');
    successor.append(Object.assign(node(doc, 'option', '', 'Choose an agent'), {value: ''}));
    for (const candidate of preview.successors) {
      successor.append(Object.assign(node(doc, 'option', '', actorName(candidate)), {value: candidate.actor_id}));
    }
    successor.disabled = !preview.successors.length;
    handling.append(handoffLabel, successor);
    const closedLabel = node(doc, 'label');
    closedLabel.append(closed, waiting === 1 ? 'Close it' : 'Close them');
    handling.append(closedLabel);
    successor.onchange = () => { if (successor.value) handoff.checked = true; };
    form.append(explanation, handling);
    const closes = preview.requests_and_answers;
    if (closes) form.append(node(doc, 'p', '', closes === 1
      ? '1 request or answer closes either way.' : `${closes} requests and answers close either way.`));
    const button = this.submit(form, `Retire ${name}`, true);
    this.body.append(form);
    this.handle(form, button, () => {
      if (handoff.checked && !successor.value) throw Error(waiting === 1 ? 'Choose an agent to take the work, or choose Close it.'
        : 'Choose an agent to take the work, or choose Close them.');
      return {kind: 'agent.retire', target: {actor_id: row.actor_id},
        args: handoff.checked ? {workspace_id: this.workspace, handoff_to: successor.value} : {workspace_id: this.workspace}, expected: {}};
    }, async receipt => {
      const {retirement_id: identity, undo_until_ms: deadline} = receipt.result ?? {};
      if (!identity || !Number.isSafeInteger(deadline)) throw Error('The retirement receipt could not be confirmed.');
      this.sheet.close();
      let status;
      try { status = await this.read('retirement', {retirement_id: identity}); } catch {}
      if (this.current()) {
        if (status?.state === 'undone') {
          this.toast.append(node(doc, 'p', '', `${name} restored.`));
          this.toast.hidden = false;
        } else {
          this.showUndo(name, identity, status?.remaining_ms, row.actor_id);
        }
      }
      await this.reload();
    }, serial);
  }

  keepUndo(identity) {
    const control = this.undoControls.get(identity);
    if (!control) return;
    if (!this.toast.isConnected) this.host.append(this.toast);
    this.toast.append(control.row);
    this.toast.hidden = false;
  }

  pinUndoBefore(anchor) {
    if (![...this.undoControls.values()].some(({ row }) => this.toast.contains(row))) return;
    anchor.before(this.toast);
    this.toast.dataset.agentUndoPin = '';
  }

  showUndo(name, identity, remaining, actor, act = false, inline = null) {
    const existing = this.undoControls.get(identity);
    if (existing) {
      if (act && existing.button.isConnected) void existing.button.onclick();
      return;
    }
    const {doc} = this;
    const row = node(doc, 'p', 'team-undo-line');
    const undo = node(doc, 'button', 'quiet', 'Undo');
    undo.type = 'button';
    row.append(`${name} retired. `, undo);
    const holder = inline?.host ?? this.toast;
    if (holder === this.toast && !holder.isConnected) this.host.append(holder);
    holder.append(row);
    holder.hidden = false;
    const focusPinnedReceipt = () => {
      if (!this.toast.hasAttribute('data-agent-undo-pin') || doc.activeElement !== undo) return;
      row.tabIndex = -1;
      row.focus({ preventScroll: true });
    };
    const finish = text => {
      clearTimeout(timer);
      this.undoControls.delete(identity);
      focusPinnedReceipt();
      row.replaceChildren(text);
      inline?.finished?.(text);
    };
    const request = {kind: 'agent.retire_undo', target: {retirement_id: identity}, args: {}, expected: {}, operation: crypto.randomUUID()};
    let sent = false;
    const expire = () => { if (!sent && undo.isConnected) finish(`${name} retired.`); };
    const timer = Number.isSafeInteger(remaining) ? setTimeout(expire, Math.max(0, remaining)) : null;
    this.undoControls.set(identity, {actor, name, row, button: undo, finish, pending: () => sent});
    if (remaining === 0) expire();
    undo.onclick = async () => {
      if (!this.undoCurrent() || undo.disabled) return;
      sent = true;
      focusPinnedReceipt();
      undo.disabled = true;
      try {
        await this.issue(request);
        clearTimeout(timer);
        finish(`${name} restored.`);
        await this.reload();
      } catch (error) {
        let status;
        if (error.definitive) {
          try { status = await this.read('retirement', {retirement_id: identity}); } catch {}
        }
        if (status?.state === 'undone') finish(`${name} restored.`);
        else if (status?.remaining_ms === 0) finish(error.message);
        else if (undo.isConnected) {
          row.firstChild.textContent = `${error.message} `;
          undo.disabled = false;
          undo.textContent = 'Retry Undo';
        }
      }
    };
    if (act && undo.isConnected) void undo.onclick();
  }

}
