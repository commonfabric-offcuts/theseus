import { fileSize } from './file-tile.mjs';
import { replaceChanged } from './replace-changed.mjs';

const overviewLimit = 6;
const documentPageSize = 24;
const factPageSize = 12;
const sourceKey = source => JSON.stringify([source.kind, source.ref]);
const factsLabel = count => count.toLocaleString() + (count === 1 ? ' fact' : ' facts');

function fileTile(source) {
  if (source.content_type?.startsWith('image/')) return 'IMG';
  if (source.content_type === 'application/pdf') return 'PDF';
  return /\.([a-z0-9]{1,4})$/i.exec(source.name)?.[1].toUpperCase() ?? 'FILE';
}

function attachmentSource(message, attachment) {
  return {
    ...attachment, kind: 'file', ref: attachment.media_id, label: attachment.name,
    topic_id: message.topic_id, source_ref: message.source_ref,
  };
}

function documentFiles(source) {
  const files = (source.attachments ?? []).map(attachment => attachmentSource(source, attachment));
  const singleFile = files.length === 1 ? files[0] : source;
  return { files, singleFile, signature: JSON.stringify([singleFile.topic_id, singleFile.ref, files]) };
}

function putText(node, words) {
  if (node.textContent !== words) node.textContent = words;
}

export class WikiPageDocuments {
  constructor(frame, page, current, signal) {
    Object.assign(this, { frame, page, current, signal });
    this.entries = new Map();
    this.pages = 1;
    this.expanded = false;
    this.root = frame.node('section', 'wiki-page-documents');
    this.root.hidden = true;
    this.root.setAttribute('aria-label', 'Documents');
    this.cards = frame.node('div', 'wiki-documents-list');
    this.status = frame.node('div', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.more = frame.button('', () => {
      if (this.expanded) this.pages += 1;
      else this.expanded = true;
      void this.read();
    }, 'knowledge-link wiki-documents-more');
    this.more.hidden = true;
    this.root.append(frame.node('h3', 'knowledge-small-caps', 'Documents'), this.cards, this.more, this.status);
    frame.attachments?.mount('file', this.root, this.root);
  }

  sync() {
    // Keep the list out of view until its first response. An empty list
    // is a place to add a file only once we know it really is empty.
    this.root.hidden = !this.visible() || (!this.entries.size && !(this.loaded && this.frame.attachments?.enabled));
  }

  visible() {
    const { frame } = this;
    return this.current() && frame.section === (frame.firstContentSection() ?? 'Notes');
  }

  async read(read = null) {
    const visible = this.visible();
    this.sync();
    if (!visible) return;
    const request = this.request = Symbol();
    const current = () => this.visible() && this.request === request;
    const { frame } = this;
    const items = [];
    let result, cursor;
    try {
      for (let page = 0; page < this.pages && current(); page += 1) {
        const args = { page_id: this.page.id, documents: true, limit: this.expanded ? documentPageSize : overviewLimit,
          ...(cursor && { cursor }) };
        result = await (read ? read('knowledge_page_sources', args)
          : frame.view('knowledge_page_sources', args, this.signal, current));
        if (!current()) return;
        if (result.page_id !== this.page.id || !Number.isSafeInteger(result.document_count))
          throw Error('The documents could not be confirmed for this page.');
        items.push(...result.items);
        cursor = result.next_cursor;
        if (!cursor) break;
      }
      if (!current() || !await frame.canPaintWikiList(this.root, current)) return;
      if (!await this.paint(items, current) || !current()) return;
      this.loaded = true;
      this.sync();
      this.more.hidden = !cursor;
      putText(this.more, this.expanded ? 'More documents' : 'All ' + result.document_count.toLocaleString() + ' documents ›');
      putText(this.status, '');
      await Promise.all([...this.entries.values()].filter(entry => !entry.support.hidden)
        .map(entry => this.readFacts(entry, read)));
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        frame.pageUnavailable();
        return;
      }
      this.root.hidden = false;
      this.status.replaceChildren(frame.button('Retry documents', () => this.read(), 'knowledge-link'));
    }
  }

  async paint(items, current) {
    const { frame } = this;
    const next = new Map(items.map(source => [sourceKey(source), { source, ...documentFiles(source) }]));
    for (const [key, entry] of this.entries) {
      const document = next.get(key);
      if (document?.signature === entry.filesSignature) continue;
      const hosts = document ? [entry.discussions, entry.files] : [entry.root];
      if (hosts.every(host => frame.discussions?.closeIn(host) !== false)) continue;
      if (!await frame.discussions.fold(false) || !await frame.canPaintWikiList(this.root, current)) return false;
    }
    const focus = frame.doc.activeElement;
    const restoreFocus = this.cards.contains(focus);
    for (const [key, entry] of this.entries) {
      if (next.has(key)) continue;
      entry.root.remove();
      this.entries.delete(key);
    }
    [...next].forEach(([key, document], index) => {
      let entry = this.entries.get(key);
      if (!entry) {
        entry = this.card(document.source);
        this.entries.set(key, entry);
      }
      this.update(entry, document);
      if (this.cards.children[index] !== entry.root)
        this.cards.insertBefore(entry.root, this.cards.children[index] ?? null);
    });
    if (restoreFocus && focus.isConnected && frame.doc.activeElement === frame.doc.body) {
      focus.focus({ preventScroll: true });
    }
    return true;
  }

  card(source) {
    const { frame } = this;
    const root = frame.node('article', 'wiki-document-card');
    const main = frame.node('div', 'wiki-document-main');
    const tile = frame.node('span', 'wiki-document-kind');
    tile.setAttribute('aria-hidden', 'true');
    const name = frame.node('span', 'wiki-document-name');
    const open = frame.button('', () => this.open(entry), 'wiki-document-open');
    open.append(tile, name);
    const size = frame.node('span', 'wiki-document-size');
    const facts = frame.button('', () => {
      entry.support.hidden = !entry.support.hidden;
      facts.setAttribute('aria-expanded', String(!entry.support.hidden));
      if (!entry.support.hidden) void this.readFacts(entry);
      else entry.factPages = 1;
    }, 'knowledge-link wiki-document-facts-toggle');
    facts.setAttribute('aria-expanded', 'false');
    const details = frame.node('div', 'wiki-document-details');
    details.append(size, facts);
    main.append(open, details);
    const discussions = frame.node('div', 'wiki-document-discussions');
    const files = frame.node('div', 'wiki-document-files');
    const support = frame.node('div', 'wiki-document-support');
    files.hidden = support.hidden = true;
    const factList = frame.node('ul', 'wiki-document-facts');
    const factsStatus = frame.node('div', 'knowledge-status');
    const moreFacts = frame.button('More facts', () => {
      entry.factPages += 1;
      void this.readFacts(entry);
    }, 'knowledge-link');
    moreFacts.hidden = true;
    support.append(factList, moreFacts, factsStatus);
    root.append(main, discussions, files, support);
    const entry = { root, open, tile, name, size, facts, files, support, factList, factsStatus, moreFacts,
      discussions, source, factPages: 1 };
    return entry;
  }

  update(entry, { source, files, singleFile: file, signature }) {
    entry.source = source;
    const count = files.length;
    const notebook = source.kind === 'page';
    putText(entry.tile, notebook ? '✎' : count > 1 ? String(count) : fileTile(file));
    putText(entry.name, source.document_name);
    if (count > 1) entry.open.setAttribute('aria-expanded', String(!entry.files.hidden));
    else entry.open.removeAttribute('aria-expanded');
    putText(entry.size, notebook ? 'Notebook page' : count > 1 ? count.toLocaleString() + ' files' : fileSize(file.size_bytes));
    entry.facts.hidden = !source.count;
    if (!source.count && !entry.support.hidden) {
      entry.support.hidden = true;
      entry.facts.setAttribute('aria-expanded', 'false');
      entry.factList.replaceChildren();
      entry.factPages = 1;
    }
    putText(entry.facts, factsLabel(source.count));
    if (entry.filesSignature === signature) return;
    entry.filesSignature = signature;
    entry.discussions.replaceChildren();
    if (count > 1 && source.topic_id) {
      const button = this.frame.button('💬', () => this.open(entry), 'wiki-discussion-button');
      button.setAttribute('aria-label', 'Discuss files in ' + source.document_name);
      button.dataset.quiet = '';
      entry.discussions.append(button);
    } else if (file.kind === 'file' && file.topic_id) {
      this.fileDiscussion(entry.discussions, file);
    }
    entry.files.replaceChildren();
    if (!entry.files.hidden && count > 1) this.paintFiles(entry, files);
    else entry.files.hidden = true;
  }

  fileDiscussion(host, file) {
    this.frame.discussions?.attach(host, {
      kind: 'file', ref: file.ref, topicId: file.topic_id, label: file.name,
    });
  }

  open(entry) {
    const { source } = entry;
    if (source.attachment_count > 1) {
      if (!entry.files.hidden) {
        if (this.frame.discussions?.closeIn(entry.files) === false) return;
        entry.files.hidden = true;
        entry.open.setAttribute('aria-expanded', 'false');
        entry.files.replaceChildren();
        return;
      }
      this.paintFiles(entry, source.attachments.map(attachment => attachmentSource(source, attachment)));
      return;
    }
    const target = source.attachment_count === 1 ? attachmentSource(source, source.attachments[0]) : source;
    return this.frame.card.openSource(target, entry.open);
  }

  paintFiles(entry, files) {
    for (const file of files) {
      const row = this.frame.node('div', 'wiki-document-file');
      const button = this.frame.button(file.name, () => this.frame.card.openSource(file, button), 'knowledge-link');
      row.append(button);
      if (file.topic_id) this.fileDiscussion(row, file);
      entry.files.append(row);
    }
    entry.files.hidden = false;
    entry.open.setAttribute('aria-expanded', 'true');
  }

  async readFacts(entry, read = null) {
    const request = entry.request = Symbol();
    const { frame } = this;
    const source = entry.source;
    const current = () => this.visible() && entry.root.isConnected && !entry.support.hidden && entry.request === request;
    const items = [];
    let cursor;
    try {
      for (let pages = 0; pages < entry.factPages && current();) {
        const args = { page_id: this.page.id, kind: source.kind, ref: source.ref, limit: factPageSize,
          ...(cursor && { cursor }) };
        const answer = await (read ? read('knowledge_page_source_facts', args)
          : frame.view('knowledge_page_source_facts', args, this.signal, current));
        if (!current()) return;
        if (answer.page_id !== this.page.id ||
            (cursor && JSON.stringify(answer.next_cursor) === JSON.stringify(cursor))) {
          throw Error('The supporting facts could not be confirmed for this page.');
        }
        items.push(...answer.items);
        // Core can advance through an indexed window with no facts citing this source.
        if (answer.items.length) pages += 1;
        cursor = answer.next_cursor;
        if (!cursor) break;
      }
      if (!current() || !await frame.canPaintWikiList(entry.support, current)) return;
      const rows = items.map(fact => {
        const row = frame.node('li');
        row.append(frame.card.factButton(fact));
        return row;
      });
      const opener = frame.card.cardOpener;
      replaceChanged(entry.factList, rows);
      frame.restoreFactOpener(entry.factList, opener);
      entry.moreFacts.hidden = !cursor;
      putText(entry.factsStatus, '');
    } catch (error) {
      if (current()) entry.factsStatus.replaceChildren(frame.button('Retry facts', () => this.readFacts(entry), 'knowledge-link'));
    }
  }
}
