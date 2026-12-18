import { OutcomeTags } from './outcome-tags.mjs';
import { readFailure } from './freshness.mjs';
import { replaceChanged } from './replace-changed.mjs';
import { spokenNode } from './times.mjs';

const PREVIEW_ROWS = 3;
const PAGE_ROWS = 20;

export class OutcomeKnowledgeSections {
  constructor(owner, { makePage, openPage, openTag, position }) {
    Object.assign(this, { owner, openPage });
    this.workspace = owner.topic.workspace_id;
    this.restoreRows = position?.expandedRows ?? 0;
    this.showingAll = this.restoreRows > 0;
    this.recentId = position?.recentId;
    this.pages = owner.node('section', 'things-sec outcome-knowledge-pages');
    this.pages.dataset.key = 'notebook';
    this.pages.setAttribute('aria-labelledby', 'outcome-knowledge-pages-heading');
    const heading = owner.node('h2', 'things-section-name', 'Pages');
    heading.id = 'outcome-knowledge-pages-heading';
    this.count = owner.node('span', 'sum');
    const header = owner.node('header', 'rail-heading');
    header.append(heading, this.count);
    this.status = owner.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.list = owner.node('ul', 'outcome-knowledge-page-rows');
    this.list.id = 'outcome-knowledge-page-rows';
    this.all = owner.button('', () => this.showAll(!this.showingAll), 'things-more knowledge-resource-more');
    this.all.setAttribute('aria-controls', this.list.id);
    this.more = owner.button('More pages', () => this.loadPages(true), 'knowledge-link');
    this.retry = owner.button('Try again', () => this.loadPages(this.retryMore), 'knowledge-link');
    this.all.hidden = this.more.hidden = true;
    this.retry.hidden = true;
    this.pages.append(header, this.status, this.list, this.more, this.retry, this.all);
    this.create = makePage(this.pages, { kind: 'workspace', id: this.workspace });
    this.create.setAvailable(false);
    owner.resources.append(this.pages);
    if (openTag) this.tags = new OutcomeTags({
      host: owner.home, anchor: null, id: 'outcome-knowledge-tags', open: openTag, current: () => owner.active(),
      read: async (cursor, current) => {
        const answer = await owner.view('dossier_tag_names', { workspace_id: this.workspace, ...(cursor ? { cursor } : {}) }, current);
        if (answer.workspace_id !== this.workspace || !Array.isArray(answer.items))
          throw Error('The outcome tags could not be read.');
        return answer;
      },
    });
    this.items = [];
    this.total = 0;
    this.cursor = null;
  }

  // Restore the loaded range before the tab restores its scroll position.
  // Keep only the range and the new page ID, never rows or permissions.
  pagePosition() {
    const expandedRows = this.showingAll ? Math.max(this.items.length, this.restoreRows, PREVIEW_ROWS + PAGE_ROWS) : 0;
    return { expandedRows, recentId: this.recentId };
  }

  showAll(open) {
    if (this.showingAll === open) return;
    this.showingAll = open;
    this.paint();
    if (open && this.items.length <= PREVIEW_ROWS && this.cursor) return this.loadPages(true);
  }

  paint() {
    const { owner } = this;
    const focused = this.list.contains(owner.doc.activeElement) ? owner.doc.activeElement.dataset.pageId : null;
    let rows = this.items;
    if (this.showingAll) {
      if (this.recent && !rows.some(page => page.id === this.recent.id)) rows = [...rows, this.recent];
    } else {
      rows = rows.slice(0, PREVIEW_ROWS);
      if (this.recent && !rows.some(page => page.id === this.recent.id))
        rows = [this.recent, ...rows.slice(0, PREVIEW_ROWS - 1)];
    }
    const changed = replaceChanged(this.list, rows.map(page => {
      const row = owner.node('li');
      const button = owner.button('', () => this.openPage(page.id, button), 'outcome-knowledge-page-row');
      button.dataset.pageId = page.id;
      const author = owner.actorName(page.author);
      const edit = owner.node('span', 'outcome-knowledge-page-edit', author || '');
      if (page.edited_ms != null) edit.append(author ? ' · edited ' : 'edited ', spokenNode(page.edited_ms, 'editDay', owner.doc));
      button.append(owner.node('span', 'outcome-knowledge-page-title', page.title || 'Notebook page'), edit);
      row.append(button);
      return row;
    }));
    if (changed && focused) [...this.list.children].find(row => row.firstElementChild.dataset.pageId === focused)
      ?.firstElementChild.focus({ preventScroll: true });
    this.all.hidden = this.total <= PREVIEW_ROWS;
    this.all.setAttribute('aria-expanded', String(this.showingAll));
    this.all.textContent = this.showingAll ? 'Show fewer' : 'All ' + this.total.toLocaleString() + ' ›';
    this.count.textContent = this.total.toLocaleString();
    this.more.hidden = !this.showingAll || !this.cursor;
  }

  createdPage(id) {
    this.recentId = id;
    return this.loadPages();
  }

  loadPages(more = false) {
    if (this.loading) {
      if (more) return this.loading;
      return this.queued ??= this.loading.then(() => {
        this.queued = null;
        return this.loadPages();
      });
    }
    if (!this.owner.active() || (more && this.cursor === null)) return Promise.resolve(true);
    this.more.disabled = true;
    return this.loading = this.readPages(more).finally(() => {
      this.more.disabled = false;
      this.loading = null;
    });
  }

  async readPages(more) {
    const current = () => this.owner.active();
    const start = more ? this.items.length : 0;
    const items = more ? [...this.items] : [];
    const wanted = more ? start + PAGE_ROWS : Math.max(this.restoreRows, PREVIEW_ROWS, this.items.length);
    let cursor = more ? this.cursor : null;
    let total = this.total, recent = this.recent, mayWrite = this.create.available;
    try {
      do {
        const answer = await this.owner.view('outcome_knowledge_pages', {
          workspace_id: this.workspace, limit: Math.min(PAGE_ROWS, wanted - items.length),
          ...(cursor !== null ? { cursor } : this.recentId ? { recent_id: this.recentId } : {}),
        });
        if (!current()) return false;
        if (answer.workspace_id !== this.workspace || !Array.isArray(answer.items) ||
            !(answer.next_cursor === null || Number.isSafeInteger(answer.next_cursor) && answer.next_cursor > (cursor ?? 0)))
          throw Error('These pages could not be confirmed.');
        if (cursor === null) {
          total = answer.total;
          recent = answer.recent ?? null;
        }
        mayWrite = answer.reader_may_write === true;
        items.push(...answer.items);
        cursor = answer.next_cursor;
      } while (cursor !== null && items.length < wanted);
      const moreFocused = this.owner.doc.activeElement === this.more;
      Object.assign(this, { items, cursor, total, recent, restoreRows: 0 });
      this.create.setAvailable(mayWrite);
      this.status.textContent = this.items.length ? '' : 'No pages yet.';
      this.retry.hidden = true;
      this.paint();
      this.owner.paintSummary();
      if (moreFocused && this.more.hidden) this.list.children[start]?.firstElementChild.focus();
      return true;
    } catch (error) {
      if (!current()) return;
      if (readFailure(error).kind === 'forbidden') {
        this.create.setAvailable(false);
        this.items = [];
        this.total = 0;
        this.cursor = null;
        this.recent = null;
        this.paint();
        this.owner.paintSummary();
      } else {
        this.retryMore = more;
        this.retry.hidden = false;
      }
      this.status.textContent = 'Couldn’t read the outcome’s pages.';
      return false;
    }
  }

  dispose() {
    this.stopWatching?.();
    this.tags?.clear();
  }
}
