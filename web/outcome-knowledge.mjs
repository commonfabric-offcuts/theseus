import { OutcomeTags } from './outcome-tags.mjs';
import { readFailure } from './freshness.mjs';
import { replaceChanged } from './replace-changed.mjs';

const PREVIEW_ROWS = 7;
const PAGE_ROWS = 20;
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

export class OutcomeKnowledgeSections {
  constructor(owner, { makePage, openPage, openTag }) {
    Object.assign(this, { owner, openPage });
    this.workspace = owner.topic.workspace_id;
    this.pages = owner.node('section', 'outcome-knowledge-pages');
    this.pages.setAttribute('aria-labelledby', 'outcome-knowledge-pages-heading');
    const heading = owner.node('h2', 'knowledge-small-caps', 'Pages');
    heading.id = 'outcome-knowledge-pages-heading';
    this.count = owner.node('span', 'knowledge-section-count');
    heading.append(' ', this.count);
    const header = owner.node('header', 'rail-heading');
    this.back = owner.button('‹ Knowledge', () => {
      this.showAll(false);
      const next = !this.all.hidden ? this.all : this.create.available ? this.create.button : owner.homeSearch.input;
      next.focus();
    });
    this.back.hidden = true;
    header.append(this.back, heading);
    this.status = owner.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.list = owner.node('ul', 'outcome-knowledge-page-rows');
    this.all = owner.button('', () => this.showAll(true), 'knowledge-link');
    this.more = owner.button('More pages', () => this.loadPages(true), 'knowledge-link');
    this.retry = owner.button('Try again', () => this.loadPages(this.retryMore), 'knowledge-link');
    this.all.hidden = this.more.hidden = true;
    this.retry.hidden = true;
    this.pages.append(header, this.status, this.list, this.all, this.more, this.retry);
    this.create = makePage(this.pages, { kind: 'workspace', id: this.workspace });
    this.create.setAvailable(false);
    owner.home.append(this.pages);
    if (openTag) this.tags = new OutcomeTags({
      host: owner.home, anchor: null, id: 'outcome-knowledge-tags', open: openTag, current: () => owner.active(),
      read: async cursor => {
        const answer = await owner.view('dossier_tag_names', { workspace_id: this.workspace, ...(cursor ? { cursor } : {}) });
        if (answer.workspace_id !== this.workspace || !Array.isArray(answer.items))
          throw Error('The outcome tags could not be read.');
        return answer;
      },
    });
    this.items = [];
    this.total = 0;
    this.cursor = null;
  }

  showAll(open) {
    if (Boolean(this.showingAll) === open) return;
    this.showingAll = open;
    this.owner.home.toggleAttribute('data-all-pages', open);
    this.back.hidden = !open;
    this.paint();
    if (open) {
      this.back.focus();
      if (this.items.length <= PREVIEW_ROWS && this.cursor) return this.loadPages(true);
    }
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
      button.append(owner.node('span', 'outcome-knowledge-page-title', page.title || 'Notebook page'),
        owner.node('span', 'outcome-knowledge-page-edit', [
          owner.actorName(page.author), page.edited_ms == null ? null : 'edited ' + date.format(page.edited_ms),
        ].filter(Boolean).join(' · ')));
      row.append(button);
      return row;
    }));
    if (changed && focused) [...this.list.children].find(row => row.firstElementChild.dataset.pageId === focused)
      ?.firstElementChild.focus({ preventScroll: true });
    this.all.hidden = this.showingAll || this.total <= PREVIEW_ROWS;
    this.all.textContent = 'All ' + this.total.toLocaleString() + ' pages ›';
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
    const wanted = more ? start + PAGE_ROWS : Math.max(PREVIEW_ROWS, this.items.length);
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
      Object.assign(this, { items, cursor, total, recent });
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
