import { replaceChanged } from './replace-changed.mjs';
import { routeHref } from './topic-navigation.mjs';

const limit = 12;

export class WikiPageFooter {
  constructor(frame, page, current, signal) {
    Object.assign(this, { frame, page, current, signal });
    this.root = frame.node('footer', 'wiki-page-footer');
    this.root.setAttribute('aria-label', 'Wiki page references');
    this.links = this.disclosure('Linked from', 'knowledge_page_linked_from', 'linked facts');
    this.mentions = this.disclosure('Mentioned in', 'knowledge_page_mentions_in', 'mentions');
    this.dossiers = this.disclosure('Work on this', 'knowledge_page_dossiers', 'dossiers');
  }

  disclosure(label, view, noun) {
    const { frame } = this;
    const details = frame.node('details', 'wiki-footer-group');
    const summary = frame.node('summary', 'wiki-footer-summary', label);
    const list = frame.node('ul', 'wiki-footer-items');
    const status = frame.node('div', 'wiki-footer-status');
    status.setAttribute('role', 'status');
    details.append(summary, list, status);
    const group = { label, view, noun, details, summary, list, status, loaded: false, pages: 1, wantedPages: 1 };
    details.ontoggle = () => {
      if (!details.open) {
        group.loaded = false;
        group.pages = group.wantedPages = 1;
        if (group !== this.dossiers || group.pending?.cursor != null) group.pending = null;
      } else if (!group.loaded && !group.pending) this.load(group);
    };
    this.root.append(details);
    return group;
  }

  read(read = null) {
    const lists = [this.links, this.mentions].filter(group => group.details.open);
    return Promise.all([this.dossiers, ...lists].map(group => this.load(group, null, read)));
  }

  async load(group, cursor = null, read = null) {
    if (!this.current()) return;
    const request = group.pending = { cursor };
    const current = () => this.current() && group.pending === request;
    const { frame, page } = this;
    const args = { page_id: page.id, limit, ...(cursor !== null && { cursor }) };
    // A refresh can interrupt this read, so ask for the next page before waiting.
    if (cursor !== null) group.wantedPages = group.pages + 1;
    if (!read) group.status.textContent = 'Loading ' + group.noun + '…';
    try {
      const readPage = async at => {
        const input = { ...args, ...(at && { cursor: at }) };
        const answer = await (read ? read(group.view, input) : frame.view(group.view, input, this.signal, current));
        if (current() && (answer.page_id !== page.id || answer.partial || (at && answer.next_cursor === at))) {
          throw Error('The complete list could not be read.');
        }
        return answer;
      };
      let result = await readPage(cursor);
      const items = [...result.items];
      let pages = cursor === null ? 1 : group.wantedPages;
      for (; cursor === null && pages < group.wantedPages && result.next_cursor && current(); pages += 1) {
        result = { ...result, ...await readPage(result.next_cursor) };
        items.push(...result.items);
      }
      if (!current()) return;
      if (read && !await frame.canPaintWikiList(group.details, current)) return;
      group.pages = pages;
      if (group === this.dossiers && cursor === null) {
        const count = result.dossier_count;
        if (!Number.isSafeInteger(count) || count < 0) throw Error('The dossier count is not available.');
        const label = group.label + ' (' + count.toLocaleString() + (count === 1 ? ' dossier' : ' dossiers') + ' ↗)';
        if (group.summary.textContent !== label) group.summary.textContent = label;
      }
      group.loaded = true;
      const rows = items.map(entry => this.row(group, entry));
      if (cursor !== null) group.list.append(...rows);
      else {
        const opener = frame.card.cardOpener;
        replaceChanged(group.list, rows);
        frame.restoreFactOpener(group.list, opener);
      }
      if (read && group.more?.isConnected && JSON.stringify(group.next) === JSON.stringify(result.next_cursor)) return;
      group.status.replaceChildren();
      group.more = null;
      group.next = result.next_cursor;
      if (result.next_cursor !== null) {
        group.more = frame.button('More ' + group.noun, () => this.load(group, result.next_cursor), 'knowledge-link');
        group.status.append(group.more);
      } else if (!group.list.childElementCount) {
        group.status.textContent = 'No ' + group.noun + '.';
      }
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        frame.pageUnavailable();
        return;
      }
      if (cursor === null) {
        group.loaded = false;
        group.list.replaceChildren();
        group.summary.textContent = group.label;
      }
      group.status.replaceChildren(frame.button('Retry ' + group.noun, () => this.load(group, cursor), 'knowledge-link'));
    } finally {
      if (current()) group.pending = null;
    }
  }

  row(group, entry) {
    const { frame } = this;
    const row = frame.node('li');
    if (group === this.links) {
      row.append(frame.card.factButton(entry));
      if (entry.original_page) row.append(frame.node('span', 'wiki-footer-original', entry.original_page.name));
      return row;
    }
    const mention = group === this.mentions;
    const link = frame.node('a', 'knowledge-link', mention ? entry.title : entry.dossier_name || entry.topic_title);
    link.href = routeHref(mention
      ? { ...entry.owner_scope, page: entry.source.id, revision: String(entry.source.revision) }
      : { kind: 'topic', id: entry.topic_id, message: entry.message_id, land: 'dossier' });
    row.append(link);
    return row;
  }
}
