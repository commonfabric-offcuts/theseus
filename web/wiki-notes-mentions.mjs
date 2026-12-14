import { actorId, actorName } from './actor-names.mjs';
import { MentionPick } from './mention-pick.mjs';
import { formatWords, sliceFormattedText } from './message-format.mjs';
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
      field, members: this.mentionMembers,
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

function markMention(range) {
  const node = range.startContainer;
  if (node !== range.endContainer || node.nodeType !== 3 ||
      node.parentElement.closest('.wiki-notes-agent-pill, pre, code')) return null;
  const { startOffset, endOffset } = range;
  const label = sliceFormattedText(node.ownerDocument, node, startOffset, endOffset);
  if (!label) return null;
  const pill = node.ownerDocument.createElement('span');
  pill.className = 'wiki-notes-agent-pill';
  pill.append(label);
  node.replaceWith(...[
    sliceFormattedText(node.ownerDocument, node, 0, startOffset),
    pill,
    sliceFormattedText(node.ownerDocument, node, endOffset, node.length),
  ].filter(piece => piece?.nodeType === 1 || piece?.length));
  return pill;
}

export class WikiNoteMentions {
  constructor({ host, page, read, active, source, locate, anchored, updateChoices, repaint, reader, instance }) {
    Object.assign(this, { page, read, active, source, locate, anchored, updateChoices, repaint, reader, instance });
    this.doc = host.ownerDocument;
    this.rows = [];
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

  async loadTeam() {
    const scope = this.source()?.owner_scope;
    if (scope?.kind !== 'workspace' || this.teamScope === scope.id) return;
    this.teamScope = scope.id;
    try {
      const members = await readMembers({ view: (name, args) => this.read(name, args) }, this.instance, scope.id);
      if (!this.active() || this.teamScope !== scope.id) return;
      this.people = new Map(members.map(person => {
        const id = actorId(person);
        return [id, { ...person, id, preferName: person.kind === 'human' }];
      }));
      this.updateChoices();
      this.repaint();
    } catch {
      if (this.teamScope === scope.id) this.teamScope = null;
    }
  }

  async load(view = this.read, cursor = null) {
    const source = this.source();
    if (!source || !this.active() || cursor && this.more.disabled) return;
    const request = this.request = Symbol();
    const current = () => this.active() && this.request === request &&
      this.source()?.source_ref?.revision === source.source_ref.revision;
    this.more.disabled = true;
    try {
      const answer = await view('knowledge_page_note_mentions', {
        page_id: this.page.id, limit: 25, ...(cursor ? { cursor } : {}),
      });
      if (!current()) return;
      if (answer.page_id !== this.page.id || answer.note_revision !== source.source_ref.revision) {
        if (!source.draft) throw Error('Mentions could not be confirmed for this revision.');
        return;
      }
      this.revision = answer.note_revision;
      this.rows = [...new Map([
        ...(cursor ? this.rows : []), ...answer.items.filter(row => row.recipient_kind === 'agent'),
      ].map(row => [row.message_id, row])).values()];
      this.cursor = answer.next_cursor;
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
      if (this.request === request) this.more.disabled = false;
    }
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
      const line = this.node('div', 'wiki-notes-mention-row');
      const cards = this.node('div', 'wiki-notes-mention-list');
      block.before(line);
      line.append(block, cards);
      group = { line, cards };
      this.groups.set(block, group);
    }
    group.cards.append(card);
  }

  pillsFor(row, body, start, end) {
    const person = this.people.get(row.recipient);
    const names = [row.recipient, person?.name].filter(Boolean).map(name => name.toLowerCase());
    for (const match of body.slice(start, end).matchAll(/(?:^|[\s([{,:;!?])(@[A-Za-z0-9_.-]+)(?=$|[\s,;:!?)}\]])/g)) {
      const token = match[1].replace(/\.+$/, '');
      if (!names.includes(token.slice(1).toLowerCase())) continue;
      const at = start + match.index + match[0].length - match[1].length;
      const range = this.locate(at, at + token.length)?.range;
      const pill = range && markMention(range);
      if (pill) this.pills.push(pill);
    }
  }

  clearAnchors() {
    for (const pill of this.pills) pill.replaceWith(...pill.childNodes);
    this.pills = [];
    for (const [block, { line }] of this.groups) {
      if (line.contains(block)) line.replaceWith(block);
    }
    this.groups.clear();
  }

  paint() {
    const source = this.source(), anchored = this.anchored(), before = this.painted;
    const rows = source && this.revision === source.source_ref.revision ? this.rows : null;
    if (before?.rows === rows && before.source === source && before.anchored === anchored &&
        before.people === this.people && (!anchored || !this.loose.childElementCount) &&
        [...this.groups.values()].every(({ line }) => line.isConnected) &&
        this.pills.every(pill => pill.isConnected)) return;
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
      const card = this.card(row);
      if (row.earlier) {
        this.history.append(card);
        continue;
      }
      const start = offsets.get(row.paragraph?.start), end = offsets.get(row.paragraph?.end);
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

  dispose() { this.clearAnchors(); }
}
