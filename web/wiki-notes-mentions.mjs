import { actorChoice, actorId, actorName } from './actor-names.mjs';
import { MentionPick } from './mention-pick.mjs';
import { formatWords, labelFormattedText, markSourceDecoration, sliceFormattedText, sourcePosition } from './message-format.mjs';
import { NotebookPage } from './notebook-page.mjs';
import { readMembers } from './people.mjs';
import { timeNode } from './times.mjs';
import { routeHref } from './topic-navigation.mjs';
import { wikiReceipt } from './wiki-receipt.mjs';

// Notes uses the Notebook's normal editing and undo path for a picked name.
export class WikiNotesEditor extends NotebookPage {
  constructor(options) {
    super(options);
    this.wikiPageId = options.wikiPageId;
    this.wikiEnvelope = options.wikiEnvelope;
    this.textMentions = this.pickMentions(this.text, this.textInput);
  }

  pickMentions(field, input) {
    const picker = new MentionPick({
      field, members: () => this.mentionMembers?.() ?? [], allowOpaqueId: true,
      admits: () => !this.detached && !this.readOnly && !input.readOnly(),
      insert: text => input.insertText(text),
    });
    const update = event => { if (!event.isComposing) picker.update(); };
    field.addEventListener('input', update);
    return {
      update: () => { if (field === this.doc.activeElement) picker.update(); },
      close: () => picker.close(),
      dispose: () => {
        field.removeEventListener('input', update);
        picker.dispose();
      },
    };
  }

  open(editing) {
    super.open(editing);
    if (!this.editing) return;
    const { field, input } = this.editing;
    field.id ||= this.text.id + '-card';
    this.cardMentions = this.pickMentions(field, input);
  }

  finish(options) {
    this.cardMentions?.dispose();
    this.cardMentions = null;
    return super.finish(options);
  }

  switchView(mode) {
    this.textMentions?.close();
    super.switchView(mode);
  }

  refreshMentionChoices() {
    this.textMentions.update();
    this.cardMentions?.update();
  }

  writingChanged() {
    super.writingChanged();
    const source = this.writing?.base?.source;
    const revision = source?.source_ref.revision;
    if (revision && revision !== this.wikiRevision) {
      if (this.wikiRevision && this.wikiBody !== source.body && this.writing.base.own &&
          !source.draft && this.bootstrap.actor_kind === 'human') this.pauseWikiNotes(revision);
      this.wikiRevision = revision;
      this.wikiBody = source.body;
    }
    this.noteChanged?.();
  }

  pauseWikiNotes(revision) {
    const win = this.doc.defaultView;
    win.clearTimeout(this.wikiPause);
    this.wikiPause = win.setTimeout(async () => {
      const note = this.writing;
      if (note.closed || note.dirty || note.pending || note.base.revision !== revision) return;
      const request = this.wikiEnvelope({
        operation_id: win.crypto.randomUUID(), kind: 'knowledge.page_notes_pause',
        target: { page_id: this.wikiPageId }, expected: { item_revision: revision }, args: {},
      });
      const result = await wikiReceipt(command => this.api.command(command), request).catch(() => null);
      if (!note.closed && note.base.revision === revision) this.notePaused?.(result);
    }, 1200);
  }

  close() {
    this.doc.defaultView.clearTimeout(this.wikiPause);
    this.textMentions.dispose();
    this.cardMentions?.dispose();
    return super.close();
  }
}

// Core's paragraph offsets count Unicode code points, while Ranges use UTF-16.
function paragraphOffsets(body, rows) {
  const wanted = new Set(rows.flatMap(({ paragraph }) => paragraph ? [paragraph.start, paragraph.end] : []));
  const offsets = new Map();
  let point = 0, unit = 0;
  for (const letter of body) {
    if (wanted.delete(point)) offsets.set(point, unit);
    if (!wanted.size) break;
    point++;
    unit += letter.length;
  }
  if (wanted.has(point)) offsets.set(point, unit);
  return offsets;
}

function textOffset(node, offset) {
  let start = 0, end = node.length;
  while (start < end) {
    const at = (start + end) >> 1;
    if (sourcePosition(node, at, false, false) < offset) start = at + 1;
    else end = at;
  }
  return start;
}

function uniqueNames(people, keyOf) {
  const byKey = new Map();
  for (const person of people) {
    const key = keyOf(person)?.toLowerCase();
    if (key) byKey.set(key, byKey.has(key) ? null : person.id);
  }
  return byKey;
}

// Walk the paragraph's formatted text once. Repeated mentions in one text
// node are decorated together without re-reading the paragraph for each one.
function decorateMentions(location, tokens, name) {
  const { range, container } = location;
  const last = range.endContainer;
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, 4);
  walker.currentNode = range.startContainer;
  const pills = [];
  let token = 0;
  for (let node = walker.currentNode; node && token < tokens.length;) {
    const next = node === last ? null : walker.nextNode();
    const start = sourcePosition(node, 0, false, false);
    const end = sourcePosition(node, node.length, true, false);
    if (start !== null && end > start && !node.parentElement.closest(
      '.wiki-notes-agent-pill, .wiki-notes-person-name, pre, code'
    )) {
      while (tokens[token]?.start < start) token++;
      const pieces = [];
      let written = 0;
      while (token < tokens.length && tokens[token].end <= end) {
        const { start, end, text } = tokens[token++];
        const from = textOffset(node, start), to = textOffset(node, end);
        if (node.data.slice(from, to) !== text) continue;
        const original = sliceFormattedText(doc, node, from, to);
        if (!original) continue;
        if (from > written) pieces.push(sliceFormattedText(doc, node, written, from));
        const pill = doc.createElement('span');
        pill.className = name ? 'wiki-notes-person-name' : 'wiki-notes-agent-pill';
        pill.append(name ? labelFormattedText(doc, original, name) : original);
        pieces.push(pill);
        pills.push({ pill, original });
        written = to;
      }
      if (pieces.length) {
        if (written < node.length) pieces.push(sliceFormattedText(doc, node, written, node.length));
        node.replaceWith(...pieces);
      }
    }
    node = next;
  }
  return pills;
}

export class WikiNoteMentions {
  constructor({ host, page, read, active, source, locate, anchored, updateChoices, repaint, editorFocused, reader, instance }) {
    Object.assign(this, { page, read, active, source, locate, anchored, updateChoices, repaint, editorFocused, reader, instance });
    this.doc = host.ownerDocument;
    this.rows = [];
    this.pageCount = 1;
    this.people = new Map();
    this.peopleById = new Map();
    this.peopleByName = new Map();
    this.groups = new Map();
    this.pills = [];
    this.cards = new Map();
    this.expanded = new Map();
    this.loose = this.node('div', 'wiki-notes-mention-list');
    this.earlier = this.node('details', 'wiki-notes-earlier-mentions');
    this.earlier.hidden = true;
    this.summary = this.node('summary', 'wiki-notes-mention-summary');
    this.history = this.node('div', 'wiki-notes-mention-list');
    this.earlier.append(this.summary, this.history);
    this.status = this.node('p', 'knowledge-status wiki-notes-mention-status');
    this.status.setAttribute('role', 'status');
    this.more = this.node('button', 'wiki-control', 'More mentions');
    this.more.type = 'button';
    this.more.hidden = true;
    this.more.onclick = () => this.load(this.read, this.cursor);
    host.append(this.loose, this.earlier, this.more, this.status);
  }

  node(tag, className, text = '') {
    const node = this.doc.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  }

  members() {
    return [...this.people.values()].filter(person => person.id !== this.reader &&
      person.enabled !== false && !person.seat_ended);
  }

  async loadTeam(refresh = false) {
    const scope = this.source()?.owner_scope;
    if (!this.active() || scope?.kind !== 'workspace' || !refresh && this.teamScope === scope.id) return;
    this.teamScope = scope.id;
    const request = this.teamRequest = Symbol();
    try {
      const members = await readMembers({ view: (name, args) => this.read(name, args) }, this.instance, scope.id);
      if (!this.active() || this.teamRequest !== request) return;
      this.people = new Map(members.map(person => {
        const id = actorId(person);
        const name = person.kind === 'human' ? actorChoice(person, members) : null;
        return [id, { ...person, id, preferName: person.kind === 'human',
          choiceLabel: name ? () => name : undefined }];
      }));
      const listed = [...this.people.values()];
      this.peopleById = uniqueNames(listed, person => person.id);
      this.peopleByName = uniqueNames(listed.filter(person => person.enabled !== false), person => person.name);
      this.updateChoices();
      this.repaint();
    } catch {
      if (this.teamRequest === request) this.teamScope = null;
    }
  }

  async load(view = this.read, cursor = null) {
    const source = this.source();
    if (!source || !this.active()) return;
    if (this.more.disabled) {
      if (!cursor) this.followup = view;
      return;
    }
    const current = () => this.active() && this.source()?.source_ref?.revision === source.source_ref.revision;
    this.more.disabled = true;
    try {
      const rows = cursor ? [...this.rows] : [];
      let next = cursor;
      for (let page = 0; page < (cursor ? 1 : this.pageCount); page++) {
        const answer = await view('knowledge_page_note_mentions', {
          page_id: this.page.id, limit: 25, ...(next ? { cursor: next } : {}),
        });
        if (!current()) return;
        if (answer.page_id !== this.page.id) throw Error('Mentions could not be confirmed for this page.');
        if (answer.note_revision !== source.source_ref.revision) return;
        rows.push(...answer.items);
        next = answer.next_cursor;
        if (!next) break;
      }
      if (cursor) this.pageCount++;
      this.revision = source.source_ref.revision;
      this.rows = [...new Map(rows.map(row => [row.message_id, row])).values()];
      this.cursor = next;
      this.more.hidden = !this.cursor;
      this.status.replaceChildren();
      this.repaint();
    } catch {
      if (!current()) return;
      const retry = this.node('button', 'wiki-control', 'Retry mentions');
      retry.type = 'button';
      retry.onclick = () => this.load(view, cursor);
      this.status.replaceChildren(this.doc.createTextNode('Couldn’t load mentions. '), retry);
    } finally {
      this.more.disabled = false;
      const followup = this.followup;
      this.followup = null;
      if (followup) void this.load(followup);
    }
  }

  messageChanged(read, id) {
    const cards = this.rows.filter(row => row.recipient_kind === 'agent');
    if (id ? cards.some(row => row.message_id === id || row.answer?.message_id === id) : this.observesMessages()) {
      return this.load(read);
    }
  }

  observesMessages() {
    return this.rows.some(row => row.recipient_kind === 'agent') || this.source()?.body.includes('@');
  }

  queueMessageChange() {
    if (this.messageTimer || this.doc.visibilityState === 'hidden' ||
        !this.observesMessages() && !this.editorFocused()) return;
    this.messageTimer = this.doc.defaultView.setTimeout(() => {
      this.messageTimer = null;
      if (this.editorFocused()) void this.loadTeam(true);
      void this.messageChanged(this.read);
    }, 250);
  }

  limited() { this.status.textContent = 'Use fewer mentions in one edit to notify everyone.'; }

  card(row) {
    const name = actorName(this.people.get(row.recipient) ?? { id: row.recipient });
    const card = this.node(row.answer ? 'details' : 'article', 'wiki-notes-mention');
    card.dataset.deckReadControl = '';
    const heading = this.node(row.answer ? 'summary' : 'div', 'wiki-notes-mention-by',
      row.answer ? `↳ ${name} answered` : name);
    if (Number.isFinite(row.sent_ms)) {
      const time = timeNode(row.sent_ms, this.doc);
      time.className = 'wiki-notes-mention-time';
      heading.append(' ', time);
    }
    card.append(heading);
    if (row.earlier) card.append(this.node('p', 'wiki-notes-mention-excerpt', row.excerpt));
    if (row.answer) {
      card.open = this.expanded.get(row.message_id) ?? true;
      const words = this.node('div', 'wiki-notes-mention-answer');
      formatWords(words, row.answer.body, { copyFences: true });
      const text = this.doc.createTreeWalker(words, 4);
      for (let node = text.nextNode(); node; node = text.nextNode()) markSourceDecoration(node);
      card.append(words);
    } else {
      card.append(this.node('p', 'wiki-notes-mention-working', 'working…'));
    }
    const link = this.node('a', 'wiki-notes-mention-link', 'Open thread ›');
    link.href = routeHref({ kind: 'topic', id: this.page.topic_id, message: row.message_id, land: true });
    card.append(link);
    this.cards.set(row.message_id, card);
    return card;
  }

  place(block, card) {
    let group = this.groups.get(block);
    if (!group) {
      const words = this.node('span', 'wiki-notes-mention-words');
      const cards = this.node('div', 'wiki-notes-mention-list');
      // Keep the formatter's own block in place. Replacing a deck's first
      // words block would make the Notebook apply that card's offset again.
      words.append(...block.childNodes);
      block.append(words, cards);
      block.classList.add('wiki-notes-mention-row');
      group = { words, cards };
      this.groups.set(block, group);
    }
    group.cards.append(card);
  }

  pillsFor(row, body, start, end, location) {
    const person = this.people.get(row.recipient);
    const plain = row.recipient_kind === 'human' ? actorName(person ?? { id: row.recipient }) : null;
    const tokens = [];
    for (const match of body.slice(start, end).matchAll(/(?:^|[\s([{,:;!?])(@[A-Za-z0-9_.-]+)(?=$|[\s,;:!?)}\]])/g)) {
      const token = match[1].replace(/\.+$/, '');
      const spelling = token.slice(1), folded = spelling.toLowerCase();
      const recipient = spelling === row.recipient || this.people.has(spelling) ? spelling
        : this.peopleById.has(folded) ? this.peopleById.get(folded)
        : this.peopleByName.get(folded);
      if (recipient !== row.recipient) continue;
      const at = location.offset + match.index + match[0].length - match[1].length;
      tokens.push({ start: at, end: at + token.length, text: token });
    }
    this.pills.push(...decorateMentions(location, tokens, plain));
  }

  clearAnchors() {
    for (const { pill, original } of this.pills) pill.replaceWith(original);
    this.pills = [];
    for (const [block, { words, cards }] of this.groups) {
      if (block.contains(words)) words.replaceWith(...words.childNodes);
      cards.remove();
      block.classList.remove('wiki-notes-mention-row');
    }
    this.groups.clear();
  }

  paint() {
    const source = this.source(), anchored = this.anchored(), before = this.painted;
    const rows = source && this.revision === source.source_ref.revision ? this.rows : null;
    if (before?.rows === rows && before.source === source && before.anchored === anchored &&
        before.people === this.people && (!anchored || !this.loose.childElementCount) &&
        [...this.groups.values()].every(({ words }) => words.isConnected) &&
        this.pills.every(({ pill }) => pill.isConnected)) return;
    this.painted = { rows, source, anchored, people: this.people };
    const focused = this.doc.activeElement;
    let restore;
    for (const [id, card] of this.cards) {
      if (card.tagName === 'DETAILS') this.expanded.set(id, card.open);
      if (card.contains(focused)) restore = [id, focused.tagName === 'SUMMARY' ? 'summary' : 'a'];
    }
    this.clearAnchors();
    this.cards.clear();
    this.loose.replaceChildren();
    this.history.replaceChildren();
    const offsets = anchored && rows ? paragraphOffsets(source.body, rows) : new Map();
    for (const row of rows ?? []) {
      const start = offsets.get(row.paragraph?.start), end = offsets.get(row.paragraph?.end);
      const location = start < end ? this.locate(start, end) : null;
      if (location) this.pillsFor(row, source.body, start, end, location);
      if (row.recipient_kind !== 'agent') continue;
      const card = this.card(row);
      if (row.earlier) {
        this.history.append(card);
        continue;
      }
      if (location?.block) this.place(location.block, card);
      else this.loose.append(card);
    }
    const earlier = this.history.childElementCount;
    this.earlier.hidden = !earlier;
    this.summary.textContent = `Earlier mentions · ${earlier}`;
    if (restore) this.cards.get(restore[0])?.querySelector(restore[1])?.focus({ preventScroll: true });
  }

  dispose() {
    this.doc.defaultView.clearTimeout(this.messageTimer);
    this.clearAnchors();
  }
}
