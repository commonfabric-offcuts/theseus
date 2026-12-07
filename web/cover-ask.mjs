import { Editor, editorKey } from './editor.mjs';

export function drawCoverAsk(doc, row) {
  const fieldBox = doc.createElement('div');
  fieldBox.className = 'cover-ask-box';
  const field = doc.createElement('textarea');
  field.className = 'cover-ask-field'; field.rows = 1; field.disabled = true;
  const mirror = doc.createElement('span');
  mirror.className = 'cover-ask-size'; mirror.setAttribute('aria-hidden', 'true');
  fieldBox.append(mirror, field);
  const ask = doc.createElement('button');
  ask.type = 'button'; ask.className = 'cover-answer'; ask.disabled = true; ask.textContent = 'Ask';
  const shortcut = doc.createElement('span');
  shortcut.className = 'cover-ask-shortcut'; shortcut.setAttribute('aria-hidden', 'true'); shortcut.textContent = '⌘↵';
  ask.append(' ', shortcut);
  const composer = doc.createElement('button');
  composer.type = 'button'; composer.className = 'cover-ask-composer'; composer.hidden = true;
  composer.textContent = 'Open in composer ↗';
  const recoveryBox = doc.createElement('div');
  recoveryBox.className = 'review-chips cover-ask-recovery'; recoveryBox.hidden = true;
  const recovery = doc.createElement('button');
  recovery.type = 'button'; recovery.className = 'recovery-link'; recovery.textContent = 'Check recovery';
  recoveryBox.append(recovery);
  const status = doc.createElement('span');
  status.className = 'cover-answer-status'; status.setAttribute('role', 'status');
  const reply = doc.createElement('button');
  reply.type = 'button'; reply.className = 'cover-ask-reply'; reply.hidden = true;
  reply.textContent = 'Reply below';
  row.append(fieldBox, ask, composer, recoveryBox, status, reply);
  row.onclick = event => event.stopPropagation();
  row.onkeydown = event => event.stopPropagation();
  return { row, fieldBox, field, mirror, ask, composer, recoveryBox, recovery, status, reply };
}

// The field owns only this cover's unsent words. The journal protects them
// until the normal reply editor has durably taken the exact writing.
export class CoverAsks {
  constructor({ instanceId, actor, nameOf, available, eligible, replyBelow, transfer, review }) {
    Object.assign(this, { instanceId, actor, nameOf, available, eligible, replyBelow, transfer, review });
    this.drafts = new Map();
  }

  mount(controls, { id, topicId, keeper, quote }) {
    const context = { instanceId: this.instanceId, actor: this.actor, kind: 'reply', topicId, sourceRef: { kind: 'cover', id } };
    const key = editorKey(context);
    if (!this.drafts.has(key)) this.drafts.set(key, { id, topicId, context, key, controls: new Set(), writing: null, ready: false });
    const entry = this.drafts.get(key);
    for (const other of entry.controls) if (other !== controls && !other.row.isConnected) entry.controls.delete(other);
    entry.controls.add(controls);
    controls.target = { keeper, quote };
    controls.field.oninput = () => {
      const target = this.target(entry, controls);
      if (!this.canWrite(entry) || !controls.row.isConnected || !target) {
        this.paint(entry);
        return;
      }
      const body = controls.field.value;
      entry.writing = body ? { ...target, body } : null;
      this.save(entry);
    };
    const submit = (event, direct) => {
      event.preventDefault?.();
      event.stopPropagation();
      if (controls.row.isConnected) return this.submit(entry, controls.field, direct);
    };
    controls.field.onkeydown = event => {
      event.stopPropagation();
      if (event.key === 'Enter' && event.metaKey && !event.isComposing && event.keyCode !== 229 && !event.repeat) submit(event, true);
    };
    controls.ask.onclick = event => submit(event, true);
    controls.composer.onclick = event => submit(event, false);
    controls.reply.onclick = event => {
      event.stopPropagation();
      if (!controls.row.isConnected || !this.available(topicId)) return;
      if (entry.writing?.body.trim() && entry.writing.quote)
        return this.submit(entry, controls.reply, false);
      return this.replyBelow(id, topicId, controls.reply);
    };
    controls.recovery.onclick = () => this.review({
      opener: controls.recovery, field: controls.field,
      current: () => controls.row.isConnected && this.available(entry.topicId),
      currentWords: () => entry.writing?.body ?? '',
      copies: cursor => this.copies(entry, cursor),
      canRecover: () => this.canRecover(entry),
      recover: (candidate, current) => this.adopt(entry, candidate, current),
    });
    this.paint(entry);
    this.recover(entry);
  }

  useJournal(journal) {
    this.journal = journal;
    for (const entry of this.drafts.values()) {
      this.paint(entry);
      this.recover(entry);
    }
  }

  canWrite(entry) {
    return entry.ready && !entry.busy && !entry.adopting && this.available(entry.topicId);
  }

  get unprotected() {
    return [...this.drafts.values()].some(entry => entry.saving || entry.saveFailed);
  }

  target(entry, controls) {
    const target = entry.writing ?? controls.target;
    const { keeper, quote } = target;
    if (keeper && quote && keeper !== this.actor && this.eligible(keeper, entry.topicId)) return target;
    return null;
  }

  paintRecipients(topicId) {
    for (const entry of this.drafts.values()) {
      if (entry.topicId === topicId) this.paint(entry);
    }
  }

  paint(entry) {
    const text = entry.writing?.body ?? '', typed = Boolean(text.trim());
    for (const controls of entry.controls) {
      const { fieldBox, field, mirror, ask, composer, status, reply } = controls;
      const keeper = this.target(entry, controls)?.keeper;
      const hasTarget = Boolean(keeper);
      const mayReply = this.available(entry.topicId);
      const available = entry.ready && mayReply && hasTarget;
      fieldBox.hidden = ask.hidden = !hasTarget;
      reply.hidden = hasTarget || !mayReply;
      const prompt = keeper ? `Ask ${this.nameOf(keeper)} about this…` : 'Ask about this…';
      if (field.placeholder !== prompt) {
        field.placeholder = prompt;
        field.setAttribute('aria-label', prompt);
      }
      if (field.value !== text) field.value = text;
      mirror.textContent = text + '\u200b';
      field.disabled = !available;
      const busy = Boolean(entry.busy || entry.adopting);
      reply.disabled = busy;
      field.readOnly = busy;
      ask.disabled = !available || busy || !typed;
      composer.disabled = !available || busy;
      composer.hidden = !hasTarget || !typed;
      status.textContent = entry.notice ?? '';
      controls.recoveryBox.hidden = !entry.hasCopies;
      controls.recovery.disabled = !this.available(entry.topicId) || Boolean(entry.loading || busy);
    }
  }

  async copies(entry, cursor = null) {
    const page = await this.journal.candidates(entry.key, { cursor, limit: 10 });
    return { ...page, items: page.items.filter(copy => copy.availability !== 'available' || copy.snapshot?.draft?.body) };
  }

  mayReplace(entry) {
    return !entry.writing && !entry.saving && !entry.saveFailed && !entry.busy && this.available(entry.topicId);
  }

  canRecover(entry) {
    return !entry.adopting && this.mayReplace(entry);
  }

  take(entry, row) {
    const draft = row?.snapshot.draft;
    entry.writing = draft?.body ? { body: draft.body, quote: draft.quotes[0], keeper: draft.addressees[0] } : null;
    entry.stamp = row?.stamp;
    entry.notice = '';
    entry.ready = true;
  }

  async adopt(entry, candidate, current) {
    if (!current() || !this.canRecover(entry)) throw Error('The current writing changed. Review it before recovering.');
    entry.adopting = true;
    this.paint(entry);
    const owns = () => current() && this.mayReplace(entry);
    try {
      const row = await this.journal.adopt(entry.key, candidate, owns, { replaceEmpty: entry.stamp ?? null });
      this.take(entry, row);
    } finally {
      entry.adopting = false;
      this.paint(entry);
    }
  }

  recover(entry) {
    if (!this.journal || entry.loading || entry.ready) return;
    const journal = this.journal;
    let own, inspected = false;
    entry.loading = (async () => {
      own = await journal.own(entry.key);
      inspected = true;
      let row = own;
      const page = await this.copies(entry);
      let candidate;
      if (!row) {
        const previousId = journal.previousWriter && journal.previousWriter !== journal.writerId
          ? JSON.stringify([entry.key, journal.previousWriter]) : null;
        const [previous] = previousId ? await journal.current(entry.key, [previousId]) : [];
        const available = page.items.filter(copy => copy.availability === 'available');
        if (previous?.availability === 'available') candidate = previous;
        else if (!previous && !page.nextCursor && available.length === 1) [candidate] = available;
        entry.hasCopies = Boolean(page.nextCursor || page.items.some(copy => copy.id !== candidate?.id) || previous && !candidate);
        if (candidate) {
          entry.hasCopies = true;
          row = await journal.adopt(entry.key, candidate, () => this.canRecover(entry));
          entry.hasCopies = Boolean(page.nextCursor || page.items.some(copy => copy.id !== candidate.id));
        }
      } else entry.hasCopies = Boolean(page.nextCursor || page.items.length);
      this.take(entry, row);
    })().catch(error => {
      if (inspected) this.take(entry, own);
      entry.notice = error.message;
    }).finally(() => {
      entry.loading = null;
      this.paint(entry);
    });
  }

  save(entry) {
    const { body = '', quote, keeper } = entry.writing ?? {};
    const editor = new Editor(entry.context, { body, quotes: quote ? [quote] : [], addressees: keeper ? [keeper] : [] });
    const saving = this.journal.save(editor.snapshot()).then(stamp => {
      entry.stamp = stamp;
      if (entry.saving === saving) { entry.notice = ''; entry.saveFailed = false; }
    }, () => {
      if (entry.saving === saving) {
        entry.notice = 'Could not keep this Ask on this device. Edit it or try again to save it.';
        entry.saveFailed = true;
      }
    }).finally(() => {
      if (entry.saving === saving) { entry.saving = null; this.paint(entry); }
    });
    entry.saving = saving;
    this.paint(entry);
    return saving;
  }

  async submit(entry, opener, direct) {
    if (!this.canWrite(entry) || !entry.writing?.body.trim()) return;
    entry.busy = true;
    entry.notice = '';
    this.paint(entry);
    try {
      await entry.saving;
      if (entry.saveFailed) await this.save(entry);
      if (entry.saveFailed || !this.available(entry.topicId)) return;
      const moved = await this.transfer({ ...entry.writing, id: entry.id, topicId: entry.topicId, opener, direct });
      if (!moved) return;
      if (!await this.journal.removeExact(entry.key, entry.stamp, moved.current))
        throw Error('The Ask draft is still on the cover. Review both drafts before sending.');
      entry.writing = null; entry.stamp = null;
      this.paint(entry);
      await moved.finish();
    } catch (error) {
      entry.notice = error.message;
    } finally {
      entry.busy = false;
      this.paint(entry);
    }
  }
}
