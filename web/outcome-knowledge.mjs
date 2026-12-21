import { OutcomeTags } from './outcome-tags.mjs';
import { readFailure } from './freshness.mjs';

export class OutcomeKnowledgeSections {
  constructor(owner, { makePage, openPage, openTag }) {
    Object.assign(this, { owner, openPage });
    this.workspace = owner.topic.workspace_id;
    const heading = owner.node('div', 'rail-heading');
    heading.hidden = true;
    owner.resources.append(heading);
    this.create = makePage(owner.resources, { kind: 'workspace', id: this.workspace });
    this.create.setAvailable(false);
    this.status = owner.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.retry = owner.button('Try again', () => this.loadPages(), 'knowledge-link');
    this.retry.hidden = true;
    owner.resourceStatus.append(this.status, this.retry);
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
  }

  createdPage() { return this.loadPages(); }

  invalidatePages() {
    this.epoch = (this.epoch ?? 0) + 1;
    this.items = [];
    this.create.setAvailable(false);
  }

  loadPages() {
    if (this.loading) return this.queued ??= this.loading.then(() => {
      this.queued = null;
      return this.loadPages();
    });
    return this.loading = this.readPages().finally(() => { this.loading = null; });
  }

  async readPages() {
    const epoch = this.epoch;
    const current = () => this.epoch === epoch && this.owner.active();
    const items = [];
    let cursor = null, mayWrite = true;
    try {
      // The Notebook cursor walks creation sequence. A recently edited page
      // may be on any page, so only publish a complete, still-current read.
      do {
        const answer = await this.owner.view('outcome_knowledge_pages', {
          workspace_id: this.workspace, limit: 100, ...(cursor !== null && { cursor }),
        });
        if (!current()) return false;
        const next = answer.next_cursor;
        if (answer.workspace_id !== this.workspace || !Array.isArray(answer.items) ||
            !(next === null || Number.isSafeInteger(next) && next > (cursor ?? 0) && answer.items.at(-1)?.seq === next))
          throw Error('These pages could not be confirmed.');
        mayWrite &&= answer.reader_may_write === true;
        items.push(...answer.items);
        cursor = next;
      } while (cursor !== null);
      this.items = items;
      this.create.setAvailable(mayWrite);
      this.status.textContent = '';
      this.retry.hidden = true;
      this.owner.shelf?.updatePages(items);
      return true;
    } catch (error) {
      if (!current()) return;
      this.create.setAvailable(false);
      const denied = readFailure(error).kind === 'forbidden';
      if (denied) this.items = [];
      this.owner.shelf?.updatePages(this.items);
      this.retry.hidden = denied;
      this.status.textContent = 'Couldn’t read the outcome’s pages.';
      return false;
    }
  }

  dispose() {
    this.stopWatching?.();
    this.tags?.clear();
  }
}
