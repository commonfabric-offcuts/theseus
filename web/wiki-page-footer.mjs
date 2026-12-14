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
    const group = { label, view, noun, details, summary, list, status, loaded: false };
    details.ontoggle = () => {
      if (!details.open) group.loaded = false;
      else if (!group.loaded && !group.pending) this.load(group);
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
    const request = group.pending = {};
    const current = () => this.current() && group.pending === request;
    const { frame, page } = this;
    const args = { page_id: page.id, limit, ...(cursor !== null && { cursor }) };
    group.status.textContent = 'Loading ' + group.noun + '…';
    try {
      const result = await (read ? read(group.view, args) : frame.view(group.view, args, this.signal, current));
      if (!current()) return;
      if (result.page_id !== page.id || result.partial || (cursor !== null && result.next_cursor === cursor)) {
        throw Error('The complete list could not be read.');
      }
      if (cursor === null) group.list.replaceChildren();
      if (group === this.dossiers && cursor === null) {
        const count = result.dossier_count;
        if (!Number.isSafeInteger(count) || count < 0) throw Error('The dossier count is not available.');
        group.summary.textContent = group.label + ' (' + count.toLocaleString() + (count === 1 ? ' dossier' : ' dossiers') + ' ↗)';
      }
      group.loaded = true;
      for (const entry of result.items) group.list.append(this.row(group, entry));
      group.status.replaceChildren();
      if (result.next_cursor !== null) {
        group.status.append(frame.button('More ' + group.noun, () => this.load(group, result.next_cursor), 'knowledge-link'));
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
