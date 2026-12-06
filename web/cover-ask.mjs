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
  const status = doc.createElement('span');
  status.className = 'cover-answer-status'; status.setAttribute('role', 'status');
  row.append(fieldBox, ask, composer, status);
  row.onclick = event => event.stopPropagation();
  row.onkeydown = event => event.stopPropagation();
  return { row, field, mirror, ask, composer, status };
}

// The field owns only this cover's unsent words. The journal protects them
// until the normal reply editor has durably taken the exact writing.
export class CoverAsks {
  constructor({ instanceId, actor, nameOf, available, transfer }) {
    Object.assign(this, { instanceId, actor, nameOf, available, transfer });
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
      const target = entry.writing ?? controls.target;
      if (!this.canWrite(entry) || !controls.row.isConnected || !target.quote || !target.keeper) {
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
    this.paint(entry);
    this.recover(entry);
  }

  useJournal(journal) {
    this.journal = journal;
    for (const entry of this.drafts.values()) this.recover(entry);
  }

  canWrite(entry) {
    return entry.ready && !entry.busy && this.available(entry.topicId);
  }

  get unprotected() {
    return [...this.drafts.values()].some(entry => entry.saving || entry.saveFailed);
  }

  paint(entry) {
    const text = entry.writing?.body ?? '', typed = Boolean(text.trim());
    for (const controls of entry.controls) {
      const { field, mirror, ask, composer, status, target } = controls;
      const keeper = entry.writing?.keeper ?? target.keeper;
      const available = entry.ready && this.available(entry.topicId) && Boolean(keeper && (entry.writing?.quote ?? target.quote));
      const prompt = keeper ? `Ask ${this.nameOf(keeper)} about this…` : 'Ask about this…';
      if (field.placeholder !== prompt) {
        field.placeholder = prompt;
        field.setAttribute('aria-label', prompt);
      }
      if (field.value !== text) field.value = text;
      mirror.textContent = text + '\u200b';
      field.disabled = !available;
      field.readOnly = entry.busy === true;
      ask.disabled = !available || entry.busy || !typed;
      composer.disabled = !available || entry.busy;
      composer.hidden = !typed;
      status.textContent = entry.notice ?? '';
      if (controls.recovery && controls.recoveryCopies !== entry.copies) {
        controls.recovery.remove();
        controls.recovery = null;
      }
      if (entry.copies && !controls.recovery) {
        const doc = field.ownerDocument;
        const recovery = doc.createElement('select');
        recovery.className = 'cover-ask-recovery';
        recovery.setAttribute('aria-label', 'Recover a saved Ask');
        recovery.add(new doc.defaultView.Option('Recover a saved Ask…', ''));
        for (const [index, copy] of entry.copies.entries()) {
          const excerpt = copy.snapshot.draft.body.trim().split('\n', 1)[0];
          const saved = new Date(copy.saved_ms).toLocaleString();
          recovery.add(new doc.defaultView.Option(`${excerpt.slice(0, 70)} · ${saved}`, String(index)));
        }
        recovery.onchange = () => {
          if (recovery.value !== '') this.recover(entry, entry.copies[Number(recovery.value)]);
          recovery.value = '';
        };
        controls.recovery = recovery;
        controls.recoveryCopies = entry.copies;
        controls.row.insertBefore(recovery, status);
      }
      if (controls.recovery) {
        controls.recovery.disabled = Boolean(entry.loading) || !this.available(entry.topicId);
      }
    }
  }

  recover(entry, selected = null, choosing = false) {
    if (!this.journal || entry.loading || entry.ready || entry.copies && !selected) return;
    const journal = this.journal;
    entry.loading = (async () => {
      let row = await journal.own(entry.key);
      if (!row) {
        const previousId = journal.previousWriter && journal.previousWriter !== journal.writerId
          ? JSON.stringify([entry.key, journal.previousWriter]) : null;
        const [previous] = previousId ? await journal.current(entry.key, [previousId]) : [];
        if (previous && previous.availability !== 'available')
          throw Error('The previous Ask draft is unavailable. Close any other tab holding it and reload.');
        let candidate = selected ?? previous;
        if (!candidate) {
          const available = [];
          let cursor = null;
          do {
            const copies = await journal.candidates(entry.key, { cursor });
            for (const copy of copies.items) if (copy.availability === 'available' && copy.snapshot.draft.body) available.push(copy);
            cursor = copies.nextCursor;
          } while (cursor);
          if (available.length > 1 || (choosing && available.length)) {
            entry.copies = available.sort((a, b) => b.saved_ms - a.saved_ms);
            return;
          }
          [candidate] = available;
        }
        if (candidate) row = await journal.adopt(entry.key, candidate, () => this.available(entry.topicId));
      }
      const draft = row?.snapshot.draft;
      entry.writing = draft?.body ? { body: draft.body, quote: draft.quotes[0], keeper: draft.addressees[0] } : null;
      entry.stamp = row?.stamp;
      entry.notice = '';
      entry.copies = null;
      entry.ready = true;
    })().catch(error => {
      entry.notice = error.message;
      if (selected) entry.copies = null;
    }).finally(() => {
      entry.loading = null;
      if (selected && !entry.ready) this.recover(entry, null, true);
      this.paint(entry);
    });
    if (selected) this.paint(entry);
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
