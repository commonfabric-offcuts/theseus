// A card and Reader can show the same edit. Keep one recovery attempt per
// journaled Save, and never let an old presentation repaint the new one.
export class MessageEditRecovery {
  constructor({ authority, current, restore, repaint, highestKnownRevision, laggingCopies, refresh }) {
    Object.assign(this, { authority, current, restore, repaint, highestKnownRevision, laggingCopies, refresh });
    this.pending = new Map();
  }

  get size() { return this.pending.size; }
  has(id) { return this.pending.has(id); }
  saving(id) { return this.pending.get(id)?.state === 'saving'; }
  confirmed(id) {
    const edit = this.pending.get(id);
    return edit?.state === 'saved' ? edit : null;
  }

  load(rows) {
    if (!this.current()) return;
    this.pending = rows;
    for (const id of rows.keys()) this.repaint(id);
  }

  allows(edit) {
    const authority = this.authority();
    return this.current() && authority?.authority_id && authority?.authority_epoch &&
      edit.authority?.authority_id === authority.authority_id && edit.authority?.authority_epoch === authority.authority_epoch;
  }

  forget(id, operationId) {
    if (this.pending.get(id)?.operationId !== operationId) return;
    this.pending.delete(id);
    this.repaint(id);
  }

  show(id, revision, source, owns) {
    const edit = this.pending.get(id);
    if (!edit || !this.allows(edit)) return null;
    edit.highestShownRevision = Math.max(revision, edit.highestShownRevision ?? revision);
    if (edit.state === 'saved' && revision >= edit.revision) return null;
    if (edit.state === 'waiting' && owns()) {
      edit.state = 'saving';
      void this.resume(id, edit, source, owns);
    }
    if ((edit.state === 'saving' || edit.state === 'saved') && revision > edit.baseRevision) return null;
    return edit.state === 'waiting' ? null : edit;
  }

  async resume(id, edit, source, owns) {
    let result;
    try {
      result = await this.restore(id, source, edit,
        () => this.pending.get(id) === edit && this.allows(edit) && owns(),
        () => Math.max(edit.highestShownRevision, this.highestKnownRevision(id)) === edit.baseRevision);
    } catch {
      result = { state: 'failed' };
    }
    if (this.pending.get(id) !== edit) return;
    if (result.state === 'gone') { this.forget(id, edit.operationId); return; }
    // If the original surface went away, another visible surface can take
    // over. Confirmation only refreshes copies that still show older words.
    Object.assign(edit, result);
    if (!this.allows(edit)) return;
    if (result.state === 'saved') {
      const lagging = this.laggingCopies(id, result.revision);
      if (lagging.size) this.refresh(id, result.revision, lagging);
    }
    this.repaint(id);
  }
}
