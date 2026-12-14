import { actorChoice, actorId, actorName } from './actor-names.mjs';
import { MentionPick } from './mention-pick.mjs';
import { formatWords, labelFormattedText, markSourceDecoration, sliceFormattedText } from './message-format.mjs';
import { NotebookPage } from './notebook-page.mjs';
import { readMembers } from './people.mjs';
import { routeHref } from './topic-navigation.mjs';

// Notes uses the Notebook's normal editing and undo path for a picked name.
export class WikiNotesEditor extends NotebookPage {
  constructor(options) {
    super(options);
    this.mentionMembers = options.mentionMembers;
    this.textMentions = this.pickMentions(this.text, this.textInput);
  }

  pickMentions(field, input) {
    const picker = new MentionPick({
      field, members: this.mentionMembers, allowOpaqueId: true,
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

  close() {
    this.textMentions.dispose();
    this.cardMentions?.dispose();
    super.close();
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

function markMention(range, name) {
  const node = range.startContainer;
  if (node !== range.endContainer || node.nodeType !== 3 ||
      node.parentElement.closest('.wiki-notes-agent-pill, .wiki-notes-person-name, pre, code')) return null;
  const { startOffset, endOffset } = range;
  const original = sliceFormattedText(node.ownerDocument, node, startOffset, endOffset);
  if (!original) return null;
  const pill = node.ownerDocument.createElement('span');
  pill.className = name ? 'wiki-notes-person-name' : 'wiki-notes-agent-pill';
  pill.append(name ? labelFormattedText(node.ownerDocument, original, name) : original);
  node.replaceWith(...[
    sliceFormattedText(node.ownerDocument, node, 0, startOffset),
    pill,
    sliceFormattedText(node.ownerDocument, node, endOffset, node.length),
  ].filter(piece => piece?.nodeType === 1 || piece?.length));
  return { pill, original };
}

export class WikiNoteMentions {
  constructor({ host, page, read, active, source, locate, anchored, updateChoices, repaint, reader, instance }) {
    Object.assign(this, { page, read, active, source, locate, anchored, updateChoices, repaint, reader, instance });
    this.doc = host.ownerDocument;
    this.rows = [];
    this.pageCount = 1;
    this.people = new Map();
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
    if (this.messageTimer || this.doc.visibilityState === 'hidden' || !this.observesMessages()) return;
    this.messageTimer = this.doc.defaultView.setTimeout(() => {
      this.messageTimer = null;
      void this.messageChanged(this.read);
    }, 250);
  }

  limited() { this.status.textContent = 'Use fewer mentions in one edit to notify everyone.'; }

  card(row) {
    const name = actorName(this.people.get(row.recipient) ?? { id: row.recipient });
    const card = this.node(row.answer ? 'details' : 'article', 'wiki-notes-mention');
    const sent = Number.isFinite(row.sent_ms) && new Date(row.sent_ms);
    const heading = this.node(row.answer ? 'summary' : 'div', 'wiki-notes-mention-by',
      row.answer ? `↳ ${name} answered` : name);
    if (sent) {
      const time = this.node('time', 'wiki-notes-mention-time', sent.toLocaleString());
      time.dateTime = sent.toISOString();
      heading.append(' ', time);
    }
    card.append(heading);
    if (row.earlier) card.append(this.node('p', 'wiki-notes-mention-excerpt', row.excerpt));
    if (row.answer) {
      card.open = this.expanded.get(row.message_id) ?? true;
      const words = this.node('div', 'wiki-notes-mention-answer');
      formatWords(words, row.answer.body);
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

  pillsFor(row, body, start, end) {
    const person = this.people.get(row.recipient);
    const names = [row.recipient, person?.name].filter(Boolean).map(name => name.toLowerCase());
    const plain = row.recipient_kind === 'human' ? actorName(person ?? { id: row.recipient }) : null;
    for (const match of body.slice(start, end).matchAll(/(?:^|[\s([{,:;!?])(@[A-Za-z0-9_.-]+)(?=$|[\s,;:!?)}\]])/g)) {
      const token = match[1].replace(/\.+$/, '');
      if (!names.includes(token.slice(1).toLowerCase())) continue;
      const at = start + match.index + match[0].length - match[1].length;
      const range = this.locate(at, at + token.length)?.range;
      const pill = range && markMention(range, plain);
      if (pill) this.pills.push(pill);
      return;
    }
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
      if (row.recipient_kind !== 'agent') {
        if (start < end) this.pillsFor(row, source.body, start, end);
        continue;
      }
      const card = this.card(row);
      if (row.earlier) {
        this.history.append(card);
        continue;
      }
      const block = start < end && this.locate(start, end)?.block;
      if (block) {
        this.place(block, card);
        this.pillsFor(row, source.body, start, end);
      } else this.loose.append(card);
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
