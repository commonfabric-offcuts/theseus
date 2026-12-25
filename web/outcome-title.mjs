// The title line keeps the revision it opened on, even as newer reads arrive.
export class OutcomeTitle {
  constructor({ host, title, pencil, menuButton, save, changed, current }) {
    Object.assign(this, { host, title, pencil, menuButton, save, changed, current });
    const doc = title.ownerDocument ?? document;
    this.input = Object.assign(doc.createElement('input'), {
      id: 'outcome-title-input', type: 'text', autocomplete: 'off', className: 'rename-line',
    });
    this.input.setAttribute('aria-label', 'Outcome title');
    this.input.setAttribute('enterkeyhint', 'done');
    this.notice = Object.assign(doc.createElement('p'), { className: 'notice', hidden: true });
    this.notice.setAttribute('role', 'status');
    host.replaceChildren(this.input, this.notice);
    if (pencil) {
      pencil.setAttribute('aria-label', 'Rename outcome');
      pencil.classList.add('outcome-title-pencil');
      pencil.onclick = () => this.edit();
      this.touch = doc.defaultView?.matchMedia?.('(hover:none)');
      this.updateTitleControl = () => {
        const canTap = Boolean(this.mayRename && this.touch?.matches);
        title.classList.toggle('renamable', canTap);
        title.tabIndex = canTap ? 0 : -1;
      };
      this.touch?.addEventListener?.('change', this.updateTitleControl);
      title.onclick = () => { if (this.touch?.matches) this.edit(); };
      title.onkeydown = event => {
        if (!this.touch?.matches || !this.mayRename || event.isComposing || event.key !== 'Enter') return;
        event.preventDefault();
        this.edit();
      };
    }
    this.input.oninput = () => this.show('');
    this.input.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229 || !['Enter', 'Escape'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || this.busy) return;
      if (event.key === 'Escape') this.close(true);
      else this.commit();
    };
  }

  paint(workspace, mayRename) {
    if (workspace && this.workspace?.version > workspace.version) return;
    this.workspace = workspace;
    this.mayRename = mayRename;
    this.updateTitleControl?.();
    if (workspace) this.title.textContent = workspace.title;
    if (!mayRename) this.close(false);
    else if (this.pencil) this.pencil.hidden = Boolean(this.editing);
  }

  edit() {
    if (!this.current() || !this.mayRename) return false;
    if (this.editing) { this.input.focus(); return true; }
    if (this.busy) return false;
    this.editing = this.workspace;
    this.input.value = this.workspace.title;
    this.show('');
    this.title.hidden = true;
    if (this.pencil) this.pencil.hidden = true;
    this.host.hidden = false;
    this.input.focus();
    this.input.select();
    return true;
  }

  get hasUnprotectedWriting() {
    return Boolean(this.busy || (this.editing && this.input.value !== this.editing.title));
  }

  close(restoreFocus) {
    this.editing = null;
    this.input.value = '';
    this.show('');
    this.host.hidden = true;
    this.title.hidden = false;
    if (this.pencil) this.pencil.hidden = !this.mayRename;
    if (restoreFocus && this.mayRename) (this.menuButton ?? (this.touch?.matches ? this.title : this.pencil)).focus();
  }

  dispose() { this.touch?.removeEventListener?.('change', this.updateTitleControl); }

  show(text) {
    this.notice.textContent = text;
    this.notice.hidden = !text;
  }

  async commit() {
    const start = this.editing;
    if (!start || this.busy || !this.current()) return;
    const words = this.input.value;
    if (words === start.title) { this.close(true); return; }
    this.busy = this.input.readOnly = true;
    this.input.setAttribute('aria-busy', 'true');
    this.show('Saving…');
    try {
      const receipt = await this.save(words, start);
      if (this.editing !== start || !this.current()) return;
      if (receipt?.status !== 'committed') {
        if (receipt?.error?.code === 'REVISION_CONFLICT') {
          this.changed();
          throw Error('The outcome changed while you were editing. Press Escape to see its current title.');
        }
        throw Error(receipt?.error?.message ?? 'The title save was not confirmed.');
      }
      const saved = receipt.result;
      if (saved?.workspace_id === start.id && typeof saved.title === 'string' && Number.isInteger(saved.version)) {
        this.paint({ ...this.workspace, title: saved.title, version: saved.version }, this.mayRename);
      }
      this.close(true);
      this.changed();
    } catch (error) {
      if (this.editing === start && this.current()) {
        this.show(error.message);
        this.input.focus();
      }
    } finally {
      this.busy = this.input.readOnly = false;
      this.input.removeAttribute('aria-busy');
    }
  }
}
