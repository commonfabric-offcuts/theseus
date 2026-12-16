import { OutlineMenus } from './outline-menus.mjs';
import { PAGE, paintChanged, changedSince } from './topic-navigation.mjs';
import { notebookDocument } from './notebook-view.mjs';

export function pageOpening(body, title) {
  let text = String(body ?? '').split(/\n+/).map(line => line.replace(/^#+\s*|[*_`>]/g, '').trim()).filter(Boolean).join(' ');
  const heading = String(title ?? '').trim();
  if (heading && text.toLowerCase().startsWith(heading.toLowerCase()) && (text.length === heading.length || /^[\s:.\u2014-]/.test(text.slice(heading.length)))) text = text.slice(heading.length).replace(/^[\s:.\u2014-]+/, '');
  return text.slice(0, 220);
}

// The outcome's own Notebook pages, first on the outcome's own page:
// what every topic in the outcome stands on, such as its architecture,
// ways of working and guidelines. Each page is a labeled document icon,
// and opens in the composer over the page. The side rail lists none; a topic
// and a Conversation list them on the right rail (things-rail.mjs). A page the reader read before and that was revised
// since carries the count of its new revisions until they open it again. A reader outside the outcome cannot list its Notebook
// and sees nothing; a read that fails says so and keeps what was last shown.
// The topic's changes do not cover the outcome's Notebook, so each read tells
// the Reader the revisions it saw.
export class OutcomeReferences {
  constructor({ scope, host, list, more, message, read, currentPage, open, denied, seen = () => {}, painted = () => {}, create = null, pageMax = PAGE, viewPreference = null, menuHandles = null }) {
    Object.assign(this, { scope, host, list, more, message, read, currentPage, open, isDenied: denied, seen, painted, pageMax, viewPreference });
    this.creation = create?.(); this.creation?.setAvailable(false);
    this.created = new Map(); this.newRows = new Set();
    this.items = []; this.next = null; this.loading = null; this.queued = null;
    more.onclick = () => this.load(true);
    viewPreference?.listen(() => this.paint());
    if (menuHandles) {
      this.menus = new OutlineMenus({
        doc: list.ownerDocument, list, message,
        get handles() { return menuHandles(); },
      });
    }
  }
  dispose() {
    this.disposed = true;
    this.more.removeAttribute('aria-disabled');
    this.menus?.dispose();
    this.creation?.remove();
  }
  createdNotebookPage(id) {
    this.created.set(id, null);
    this.newRows.add(id);
    if (this.created.size > PAGE) {
      const oldest = this.created.keys().next().value;
      this.created.delete(oldest);
      this.newRows.delete(oldest);
    }
    return this.load();
  }
  async readCreated(items, next) {
    for (const id of this.created.keys()) {
      const listed = items.find(item => item.id === id);
      if (listed || next === null) { this.created.set(id, listed ?? null); continue; }
      try {
        const source = await this.currentPage(id);
        if (!source.deleted && source.source_ref?.kind === 'memory' && source.source_ref.id === id &&
          source.owner_scope?.kind === 'workspace' && source.owner_scope.id === this.scope)
          this.created.set(id, { ...source, id, revision: source.source_ref.revision });
        else this.created.set(id, null);
      } catch (error) { if (!this.isDenied(error)) throw error; this.created.set(id, null); }
    }
  }
  paint() {
    if (this.disposed) return;
    const recent = [...this.created.values()].filter(Boolean).reverse();
    const recentIds = new Set(recent.map(item => item.id));
    const drawn = [...recent, ...this.items.filter(item => !recentIds.has(item.id))];
    const ids = new Set(drawn.map(item => item.id));
    for (const row of [...this.list.children]) if (!ids.has(row.dataset.id)) row.remove();
    drawn.forEach((item, index) => {
      let row = [...this.list.children].find(child => child.dataset.id === item.id);
      if (!row) {
        row = document.createElement('button'); row.type = 'button'; row.className = 'nav-item reference'; row.dataset.id = item.id;row.draggable=true;
        row.dataset.pageId = item.id;
        row.notebookScope = { kind: 'workspace', id: this.scope };
        row.pageTarget = { ...row.notebookScope, page: item.id };
        this.list.append(row);
      }
      row.textContent = item.title || 'Notebook item';
      if (this.viewPreference) {
        const mode = this.viewPreference.get(item.id), label = document.createElement('span'), line = document.createElement('span');
        label.className = 'notebook-document-title'; label.textContent = item.title || 'Notebook item'; label.title = label.textContent;
        line.className = 'notebook-document-label'; line.append(label); paintChanged(line, item);
        const opening = pageOpening(item.body, item.title);
        if (opening) {
          const excerpt = document.createElement('span'); excerpt.className = 'outcome-page-opening'; excerpt.textContent = opening; line.append(excerpt);
        }
        row.replaceChildren(notebookDocument(mode), line);
        const since = changedSince(item);
        row.setAttribute('aria-label', `${label.textContent}, ${mode === 'text' ? 'Text' : 'Cards'}${since ? `, ${since} new revisions` : ''}${item.draft ? ', draft' : ''}`);
        row.dataset.mode = mode;
      }
      else paintChanged(row, item);
      row.onclick = () => this.open(item.source_ref, row);
      if (this.newRows.delete(item.id)) {
        row.classList.add('notebook-row-new');
        row.addEventListener('animationend', () => row.classList.remove('notebook-row-new'), { once: true });
      }
      if (this.list.children[index] !== row) this.list.insertBefore(row, this.list.children[index] ?? null);
    });
    this.more.hidden = this.next === null;
    this.host.hidden = drawn.length === 0 && this.message.hidden && !this.creation?.available;
    this.painted({ count: drawn.length, more: this.next !== null, shown: !this.host.hidden });
  }
  // As the rails: a More shares a running read, a reload asked for while one
  // runs follows it, and a reload reads again, from the start, every item the
  // reader had, so it never folds the list back to its first page.
  load(more = false) {
    if (this.disposed) return Promise.resolve(false);
    if (this.loading) {
      if (more) return this.loading;
      this.queued ??= this.loading.then(() => { this.queued = null; return this.load(); });
      return this.queued;
    }
    if (more && this.next === null) return Promise.resolve(true);
    const prior = new Set(this.items.map(item => item.id));
    this.more.setAttribute('aria-disabled', 'true');
    this.loading = (more ? this.page(this.next, PAGE, this.items).then(answer => ({ items: [...this.items, ...answer.items], next: answer.next_cursor, mayWrite: answer.reader_may_write }))
      : this.reread()).then(async ({ items, next, mayWrite }) => {
      if (this.disposed) return false;
      await this.readCreated(items, next);
      if (this.disposed) return false;
      const focused = document.activeElement;
      this.items = items; this.next = next;
      // The pencil shows only to someone Core lets write this Notebook (reader_may_write).
      this.creation?.setAvailable(mayWrite === true);
      this.message.hidden = true; this.paint(); this.seen(items);
      // More, once it has nothing left to bring, hands focus to what it brought.
      if (focused === this.more && this.more.hidden) [...this.list.children].find(row => !prior.has(row.dataset.id))?.focus();
      return true;
    }).catch(error => {
      if (this.disposed) return false;
      // Someone outside the outcome cannot list its Notebook: an answer, not a failure.
      const denied = this.isDenied(error);
      if (denied) { this.creation?.setAvailable(false); this.created.clear(); this.newRows.clear(); this.items = []; this.next = null; this.message.hidden = true; }
      else { this.message.textContent = `${error.message} The outcome references could not be read.`; this.message.hidden = false; }
      this.paint();
      return denied;
    }).finally(() => { this.loading = null; if (!this.disposed) this.more.removeAttribute('aria-disabled'); });
    return this.loading;
  }
  // A page follows its cursor and the items before it: each item is the
  // outcome's own, names its exact current revision, and comes later than
  // the last; a continuation moves forward.
  async page(cursor, limit, before) {
    const answer = await this.read({ limit, ...(cursor === null ? {} : { cursor }) });
    const ids = new Set(before.map(item => item.id));
    let previous = cursor ?? 0;
    for (const item of Array.isArray(answer?.items) ? answer.items : [null]) {
      if (typeof item?.id !== 'string' || ids.has(item.id) || !Number.isSafeInteger(item.seq) || item.seq <= previous ||
          !Number.isSafeInteger(item.revision) || item.revision < 1 || item.owner_scope?.kind !== 'workspace' || item.owner_scope.id !== this.scope ||
          item.source_ref?.kind !== 'memory' || item.source_ref.id !== item.id || item.source_ref.revision !== item.revision ||
          item.read_revision !== undefined && !(Number.isSafeInteger(item.read_revision) && item.read_revision >= 0 && item.read_revision <= item.revision)) {
        throw Error('The outcome references are malformed.');
      }
      ids.add(item.id); previous = item.seq;
    }
    if (!(answer.next_cursor === null || Number.isSafeInteger(answer.next_cursor) && answer.next_cursor >= previous && answer.next_cursor > (cursor ?? 0))) {
      throw Error('The outcome references are malformed.');
    }
    return answer;
  }
  async reread() {
    const last = this.items.at(-1)?.seq ?? null, items = [];
    let next = null, mayWrite;
    do {
      const answer = await this.page(next, Math.min(this.pageMax, Math.max(PAGE, this.items.length)), items);
      items.push(...answer.items); next = answer.next_cursor; mayWrite ??= answer.reader_may_write;
    } while (next !== null && last !== null && next < last);
    return { items, next, mayWrite };
  }
}
