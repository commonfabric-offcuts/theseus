import { WikiNoteMentions, WikiNotesEditor } from './wiki-notes-mentions.mjs';
import { notebookSourceSpan } from './notebook-passages.mjs';
import { drawnText, rangeOf } from './message-format.mjs';
import { openWikiFiling, pendingNotesFiling } from './wiki-filing.mjs';
import { wikiReceipt } from './wiki-receipt.mjs';
import { routeHref } from './topic-navigation.mjs';

const recorded = 'wiki-notes-recorded';
const currentLine = 'wiki-notes-current-line';
const proposalArgs = (wiki, page) => ({ wiki_id: wiki.id, notes_page_id: page.id, task: false });
const textCount = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

// Core says where the cited line is in the current Notes, or nothing when an edit leaves it unsure.
function passageStart(body, fact, ref) {
  const source = fact.source, now = source?.now;
  if (!ref || fact.earlier || !fact.excerpt || source?.kind !== 'page' || source.ref !== ref.id ||
      now?.revision !== ref.revision || !Number.isSafeInteger(now.line_start) || now.line_start < 1) return -1;
  const line = [...body.matchAll(/\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/gu)][now.line_start - 2];
  const start = now.line_start === 1 ? 0 : line && line.index + line[0].length;
  return Number.isInteger(start) && body.startsWith(fact.excerpt, start) ? start : -1;
}

export class WikiNotesTab {
  constructor({ host, page, wiki, keeperName, writing, read, refresh, current, createLinks, draftRevision }) {
    Object.assign(this, { host, page, wiki, writing, read, refresh, current, draftRevision });
    this.doc = host.ownerDocument;
    this.abort = new AbortController();
    this.passages = new WeakMap();
    this.facts = [];
    this.meta = this.node('p', 'wiki-notes-meta');
    this.editor = this.node('div', 'deck-page wiki-notes-editor');
    this.status = this.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.offer = this.button('✦ Offer records', () => this.showOffers());
    this.offer.hidden = true;
    this.taskOffer = this.button('', () => this.showOffers(true));
    this.taskOffer.hidden = true;
    this.moreMarks = this.button('More recorded lines', () => this.moreRecorded());
    this.moreMarks.hidden = true;
    this.savedMarks = this.node('div', 'wiki-notes-saved');
    this.intro = this.node('p', 'wiki-notes-intro');
    this.setKeeperName(keeperName);
    this.intro.hidden = true;
    this.strip = this.button('Drop or paste images, links and files · they upload', () => this.note?.addImage.click());
    this.strip.classList.add('wiki-notes-drop');
    this.strip.hidden = true;
    this.strip.addEventListener('dragover', event => {
      if (!this.note?.readOnly) event.preventDefault();
    });
    this.strip.addEventListener('drop', event => {
      event.preventDefault();
      this.addDrop(event.dataTransfer);
    });
    this.strip.addEventListener('paste', event => {
      event.preventDefault();
      this.addDrop(event.clipboardData);
    });
    this.placed = this.node('section', 'wiki-notes-placed');
    this.placed.hidden = true;
    this.placed.append(this.node('h3', 'knowledge-small-caps', 'Facts in Notes'));
    this.placedList = this.node('div', 'wiki-notes-placed-list');
    this.placed.append(this.placedList);
    host.replaceChildren(this.meta, this.intro, this.offer, this.taskOffer, this.strip, this.status, this.editor, this.moreMarks,
      this.savedMarks, this.placed);
    if (createLinks) this.meta.after(createLinks);
    this.mentions = new WikiNoteMentions({
      host, page, read, active: () => this.active(), source: () => this.source,
      locate: (start, end) => this.rangeAt(start, end),
      anchored: () => this.note?.mode === 'cards' && !this.note.editing && !this.note.asking,
      updateChoices: () => this.note?.refreshMentionChoices(),
      repaint: () => this.paintNote(),
      editorFocused: () => this.doc.activeElement === this.note?.text ||
        this.doc.activeElement === this.note?.editing?.field,
      reader: writing?.bootstrap.actor, instance: writing?.bootstrap.instance_id,
    });
    this.stopMentionChanges = writing?.watchNoteTopic?.(page.topic_id, () => this.mentions.queueMessageChange());
  }

  node(tag, classes, words = '') {
    const node = this.doc.createElement(tag);
    node.className = classes;
    node.textContent = words;
    return node;
  }

  button(words, action) {
    const button = this.node('button', 'wiki-control', words);
    button.type = 'button';
    button.onclick = action;
    return button;
  }

  active() { return this.current() && !this.abort.signal.aborted; }

  setKeeperName(keeperName) {
    if (this.keeperName === keeperName && this.intro.textContent) return;
    this.keeperName = keeperName;
    this.intro.textContent = `${keeperName || 'The agent'} will offer records as you write`;
  }

  async open() {
    if (!this.writing) {
      this.status.textContent = 'Notes are unavailable.';
      return;
    }
    if (!this.page.notes_page_id) {
      this.meta.textContent = 'Notebook page';
      this.status.replaceChildren(this.button('Start Notes', () => this.startNotes()));
      return;
    }
    this.status.textContent = 'Opening Notes…';
    const { api, bootstrap } = this.writing;
    this.note = new WikiNotesEditor({
      host: this.editor, doc: this.doc, item: this.page.notes_page_id, api, bootstrap,
      header: { eyebrow: this.node('span', ''), title: this.node('span', ''), description: this.node('span', '') },
      read: this.read,
      send: (kind, target, args, expected, operation_id) => api.command(
        this.writing.envelope({ kind, target, args, expected, operation_id })),
      place: async () => ({ href: '', title: '' }), askIn: async () => null,
      idSuffix: '-wiki-notes', shortKeys: true, mode: 'cards', attachFiles: true,
      mentionMembers: () => this.mentions.members(),
      viewPreference: { get: () => 'cards', set: () => {} },
      passages: { bind: (entry, state) => {
        this.passages.set(entry, state);
        this.paintSoon();
      } },
      revisionShown: () => this.paintNote(),
    });
    this.note.inNotebookSheet = true;
    await this.update(null, true);
    if (!this.active() || !this.note.source || this.note.source.body.trim() || this.note.readOnly) return;
    // An empty page opens ready to write, without taking the keyboard from its tab.
    const focused = this.doc.activeElement;
    this.note.switchView('text');
    if (focused && focused !== this.doc.body && focused.isConnected) focused.focus({ preventScroll: true });
  }

  async startNotes() {
    const start = this.status.querySelector('button');
    start.disabled = true;
    const request = this.openRequest ??= this.writing.envelope({
      operation_id: this.doc.defaultView.crypto.randomUUID(), kind: 'knowledge.page_notes_open',
      target: { page_id: this.page.id }, expected: {}, args: {},
    });
    try {
      const note = await wikiReceipt(command => this.writing.api.command(command), request);
      if (!this.active()) return;
      if (note.page_id !== this.page.id || !note.item_id) throw Error('The Notebook does not belong to this Wiki page.');
      await this.refresh();
    } catch (error) {
      if (error.recorded) this.openRequest = null;
      if (this.active()) {
        start.textContent = 'Retry starting Notes';
        this.status.replaceChildren(this.node('span', '', error.message), start);
      }
    } finally {
      start.disabled = false;
    }
  }

  async update(read, first = false) {
    if (!this.note) return;
    const epoch = this.epoch = Symbol();
    const current = () => this.active() && this.epoch === epoch;
    const view = read ?? this.read;
    try {
      const [loaded, offers, facts] = await Promise.all([this.note.load(), ...this.readRecords(view)]);
      if (!current()) return;
      if (!loaded) throw Error('Notes could not be confirmed.');
      this.showRecords(offers, facts);
      await Promise.all([
        this.mentions.loadTeam(),
        this.mentions.load(view),
        this.writing.bootstrap.actor_kind === 'human' ? this.showTaskOffer(offers.task_count, view, current) : null,
      ]);
    } catch (error) {
      if (!current()) return;
      if (first) this.status.replaceChildren(this.node('span', '', error.message), this.button('Retry Notes', () => this.update()));
      else if (read) throw error;
      else this.status.textContent = error.message;
    }
  }

  readRecords(view) {
    return [
      view('knowledge_proposed', { ...proposalArgs(this.wiki, this.page), limit: 1 }),
      view('knowledge_page_note_facts', { page_id: this.page.id, limit: 25, include_source: true }),
    ];
  }

  showRecords(offers, facts) {
    if (offers.notes_page_id !== this.page.id || offers.wiki_id !== this.wiki.id ||
        offers.partial || facts.page_id !== this.page.id) throw Error('Notes could not be confirmed.');
    this.renderOffers(offers.count - offers.task_count);
    this.facts = facts.items;
    this.noteRevision = facts.note_revision;
    this.noteEdited = facts.note_edited_ms;
    this.cursor = facts.next_cursor;
    this.moreMarks.hidden = !this.cursor;
    this.status.replaceChildren();
    this.paintNote();
  }

  renderOffers(count) {
    const fromDescription = this.draftRevision != null && this.source?.source_ref.revision === this.draftRevision;
    const label = fromDescription ? (this.keeperName || 'The keeper') + ' drafted ' + textCount(count, 'fact') + ' from your description · Review'
      : `✦ Offer records (${count})`;
    if (this.offer.textContent !== label) this.offer.textContent = label;
    this.offer.hidden = count === 0 || this.writing.bootstrap.actor_kind !== 'human';
    this.intro.hidden = count !== 0 || Boolean(this.note?.source?.body?.trim());
  }

  get filingBinding() {
    const { instance_id: instanceId, actor: actorId, authority } = this.writing.bootstrap;
    return { instanceId, actorId, authority };
  }

  async showTaskOffer(count, view, current) {
    const pending = pendingNotesFiling(this.filingBinding, { wikiId: this.wiki.id, pageId: this.page.id, task: true });
    this.taskOffer.hidden = !count && !pending;
    if (pending) {
      this.taskOffer.textContent = 'Retry adding tasks';
      return;
    }
    const review = textCount(count, 'task') + ' found · Review';
    if (count !== 1 || !this.taskProposal) this.taskProposal = null;
    if (!this.taskProposal && this.taskOffer.textContent !== review) this.taskOffer.textContent = review;
    if (count !== 1) return;
    try {
      const proposal = await view('knowledge_proposed', { ...proposalArgs(this.wiki, this.page), task: true, include_labels: true, limit: 1 });
      if (!current() || proposal.notes_page_id !== this.page.id || proposal.wiki_id !== this.wiki.id ||
          proposal.partial || proposal.task_count !== 1) return;
      const fact = proposal.groups.flatMap(group => group.facts)[0];
      this.taskProposal = fact?.section && fact.available !== false ? fact : null;
      const label = this.taskProposal ? '1 task found · Add to ' + [
        fact.page_id !== this.page.id && (fact.page_title || fact.new_page?.name), fact.section,
      ].filter(Boolean).join(' › ') : review;
      if (this.taskOffer.textContent !== label) this.taskOffer.textContent = label;
    } catch {
      // The Review button can retry a read without affecting the saved Notes.
    }
  }

  showOffers(task = false) {
    if (this.sheet?.open || !this.active()) return;
    const { api } = this.writing;
    this.sheet = openWikiFiling({
      title: this.page.name, anchor: task ? this.taskOffer : this.offer, doc: this.doc,
      notes: {
        wikiId: this.wiki.id, pageId: this.page.id, task, direct: task ? this.taskProposal : null,
        keeperName: () => this.keeperName,
        currentSource: fact => this.currentSource(fact),
        savedSource: fact => this.savedSource(fact),
        highlight: fact => this.highlight(fact),
      },
      binding: this.filingBinding,
      current: () => this.active(), read: this.read, send: command => api.command(command),
      changed: () => void this.refresh().catch(() => {}),
    });
  }

  async moreRecorded() {
    const cursor = this.cursor, epoch = this.epoch;
    this.moreMarks.disabled = true;
    try {
      const facts = await this.read('knowledge_page_note_facts', { page_id: this.page.id, cursor, limit: 25, include_source: true });
      if (!this.active() || this.epoch !== epoch || facts.page_id !== this.page.id) return;
      this.facts.push(...facts.items);
      this.cursor = facts.next_cursor;
      this.moreMarks.hidden = !this.cursor;
      this.paintMarks();
    } catch (error) {
      if (this.active()) this.status.textContent = error.message;
    } finally {
      this.moreMarks.disabled = false;
    }
  }

  addDrop(data) {
    const note = this.note;
    if (!note?.images || note.readOnly || note.writing.reading) return;
    const files = [...(data?.files ?? [])];
    if (files.length) {
      void this.addFiles(note, files);
      return;
    }
    let url;
    try { url = new URL(data.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#')) || data.getData('text/plain')); }
    catch { return; }
    if (!['http:', 'https:'].includes(url.protocol)) return;
    note.switchView('text');
    note.text.focus();
    const target = url.href.replaceAll('(', '%28').replaceAll(')', '%29');
    note.text.setRangeText(`[${url.hostname}](${target})`, note.text.selectionStart, note.text.selectionEnd, 'end');
    note.text.dispatchEvent(new this.doc.defaultView.Event('input', { bubbles: true }));
  }

  async addFiles(note, files) {
    for (const file of files) {
      if (!this.active() || note.readOnly) return;
      await note.captureImage(file);
    }
  }

  // The saved Notes. In Text, the page keeps the source it opened with until its view changes.
  get source() { return this.note?.writing?.base?.source ?? this.note?.source; }

  // Changing view draws the lines afresh, without another save to say so.
  paintSoon() {
    if (this.painting) return;
    this.painting = true;
    queueMicrotask(() => {
      this.painting = false;
      this.paintNote();
    });
  }

  paintNote() {
    const { note, source } = this;
    if (!this.active() || !source) return;
    const revision = source.source_ref.revision;
    if (this.seenRevision !== revision) {
      const ownEdit = this.seenRevision && this.seenBody !== source.body && note.writing.base?.own &&
        !source.draft && this.writing.bootstrap.actor_kind === 'human';
      if (ownEdit) this.afterTyping(revision);
      this.seenRevision = revision;
      this.seenBody = source.body;
      if (this.noteRevision != null && revision !== this.noteRevision) this.readAgain(revision, !ownEdit);
    }
    const edited = revision === this.noteRevision && this.noteEdited;
    const minutes = edited && Math.max(0, Math.floor((Date.now() - edited) / 60000));
    const when = !edited ? '' : minutes === 0 ? ' · edited just now'
      : minutes < 60 ? ` · edited ${textCount(minutes, 'min')} ago`
      : ` · edited ${new Date(edited).toLocaleString()}`;
    const label = `Notebook page · ${textCount(revision, 'revision')}${when}`;
    if (this.meta.textContent !== label) this.meta.textContent = label;
    this.strip.hidden = note.readOnly || note.writing.reading;
    if (source.body.trim()) this.intro.hidden = true;
    this.mentions.paint();
    this.paintMarks();
  }

  // A saved edit can move the cited lines. Ask where they are once the writing pauses.
  readAgain(revision, readMentions) {
    const win = this.doc.defaultView;
    win.clearTimeout(this.readTimer);
    this.readTimer = win.setTimeout(async () => {
      const behind = () => this.active() && this.noteRevision !== revision &&
        this.source?.source_ref.revision === revision;
      if (!behind()) return;
      try {
        const [offers, facts] = await Promise.all(this.readRecords(this.read));
        if (behind()) this.showRecords(offers, facts);
      } catch { /* The next Wiki refresh asks again. */ }
      if (readMentions && this.active() && this.source?.source_ref.revision === revision) {
        await this.mentions.load();
      }
    }, 1200);
  }

  afterTyping(revision) {
    const win = this.doc.defaultView;
    win.clearTimeout(this.pauseTimer);
    this.pauseTimer = win.setTimeout(async () => {
      const note = this.note.writing;
      if (!this.active() || note.closed || note.dirty || note.pending || note.base.revision !== revision) return;
      const request = this.writing.envelope({
        operation_id: win.crypto.randomUUID(), kind: 'knowledge.page_notes_pause',
        target: { page_id: this.page.id }, expected: { item_revision: revision }, args: {},
      });
      const result = await wikiReceipt(command => this.writing.api.command(command), request).catch(() => null);
      if (!this.active() || this.source?.source_ref.revision !== revision) return;
      // A lost receipt can still have published the mention.
      await this.mentions.load();
      if (result?.mentions_limited && this.active() && this.source?.source_ref.revision === revision) {
        this.mentions.limited();
      }
    }, 1200);
  }

  currentSource(fact) {
    const { source } = this;
    if (!source) return -1;
    return passageStart(source.body, fact, source.source_ref);
  }

  savedSource(fact) {
    const source = fact.source;
    if (source?.kind !== 'page' || source.ref !== this.page.notes_page_id ||
        !Number.isSafeInteger(source.revision) || source.revision < 1) return null;
    const link = this.node('a', 'wiki-notes-source-link', `Notebook revision ${source.revision}`);
    link.href = routeHref({ kind: 'topic', id: this.page.topic_id, page: source.ref, revision: String(source.revision) });
    return link;
  }

  range(fact) {
    const start = this.currentSource(fact);
    return start < 0 ? null : this.rangeAt(start, start + fact.excerpt.length);
  }

  rangeAt(start, end) {
    const source = this.note?.source;
    if (!source || this.note.mode !== 'cards') return null;
    const words = source.body.slice(start, end);
    const candidates = [this.note.opening, ...this.note.list.querySelectorAll('.deck-card')];
    for (const node of candidates) {
      const state = this.passages.get(node), text = drawnText(node);
      if (!state?.current() || !text || start < state.bounds.start || end > state.bounds.end) continue;
      for (let at = text.indexOf(words); at >= 0; at = text.indexOf(words, at + 1)) {
        const excerpt = { text: words, start: at, end: at + words.length };
        if (notebookSourceSpan(source.body, text, excerpt, state.bounds).start === start) {
          const range = rangeOf(node, excerpt.start, excerpt.end, { includeDelimiters: false });
          if (range?.getClientRects().length) {
            const { endContainer } = range;
            const last = endContainer.nodeType === 3 ? endContainer.parentElement : endContainer;
            const line = last.closest('.md-block');
            const block = line && node.contains(line) ? line : null;
            return { node: block ?? node, range, block, container: node, offset: at };
          }
        }
      }
    }
    return null;
  }

  paintMarks() {
    const win = this.doc.defaultView;
    const ranges = [];
    const saved = this.doc.createDocumentFragment();
    for (const node of this.editor.querySelectorAll('[data-wiki-recorded]')) {
      node.removeAttribute('data-wiki-recorded');
      node.removeAttribute('title');
    }
    for (const fact of this.facts) {
      const match = this.range(fact);
      if (!match) {
        if (this.note.mode === 'cards' || this.currentSource(fact) < 0) {
          const link = this.savedSource(fact);
          if (link) {
            const row = this.node('p', '', fact.subject + ' · ');
            row.append(link);
            saved.append(row);
          }
        }
        continue;
      }
      match.node.dataset.wikiRecorded = '';
      match.node.title = 'Recorded as a fact';
      ranges.push(match.range);
    }
    this.savedMarks.replaceChildren(saved);
    if (win.CSS?.highlights) win.CSS.highlights.set(recorded, new win.Highlight(...ranges));
  }

  highlight(fact) {
    this.note?.switchView('cards');
    const hit = this.range(fact), win = this.doc.defaultView;
    this.clearHighlight();
    if (!hit) {
      const saved = this.savedSource(fact);
      this.status.textContent = 'This source line is from a saved revision.';
      if (saved) this.status.append(' ', saved);
      return;
    }
    this.lit = hit.node;
    hit.node.dataset.wikiSourceLine = '';
    hit.node.scrollIntoView({ block: 'nearest' });
    if (win.CSS?.highlights) win.CSS.highlights.set(currentLine, new win.Highlight(hit.range));
    this.lightTimer = win.setTimeout(() => this.clearHighlight(), 2000);
  }

  clearHighlight() {
    const win = this.doc.defaultView;
    win.clearTimeout(this.lightTimer);
    this.lit?.removeAttribute('data-wiki-source-line');
    this.lit = null;
    win.CSS?.highlights?.delete(currentLine);
  }

  dispose() {
    this.abort.abort();
    this.stopMentionChanges?.();
    this.sheet?.close();
    this.mentions.dispose();
    this.note?.close();
    this.clearHighlight();
    this.doc.defaultView.clearTimeout(this.pauseTimer);
    this.doc.defaultView.clearTimeout(this.readTimer);
    this.doc.defaultView.CSS?.highlights?.delete(recorded);
  }
}
