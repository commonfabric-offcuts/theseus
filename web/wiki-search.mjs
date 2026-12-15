import { on, repaint } from './repaint.mjs';
import { followPlainLink, routeHref, topicWikiTarget } from './topic-navigation.mjs';

const title = all => all ? 'Search all wikis' : 'Search this wiki';

export class WikiSearch {
  constructor(frame) {
    this.frame = frame;
    this.fields = frame.node('div', 'wiki-search-fields');
    this.fields.hidden = true;
    this.input = frame.node('input', 'wiki-search-input');
    this.input.type = 'search';
    this.scope = frame.node('select', 'wiki-search-scope');
    this.scope.setAttribute('aria-label', 'Search scope');
    this.all = frame.node('option', '', 'All Knowledge');
    this.all.value = 'all';
    const local = frame.node('option', '', 'This wiki');
    local.value = 'wiki';
    this.scope.append(local, this.all);
    this.fields.append(this.input, this.scope);
    this.toggleButton = frame.button('', () => this.toggle(), 'wiki-search');
    this.toggleButton.disabled = true;
    this.toggleButton.setAttribute('aria-label', 'Search this wiki');
    this.toggleButton.setAttribute('aria-expanded', 'false');
    this.toggleButton.append(frame.node('span', 'wiki-search-glyph'));
    this.more = frame.button('More results', () => this.request({ more: true }));
    this.more.hidden = true;
    this.input.addEventListener('input', () => {
      this.cancelOpen();
      this.request({ typing: true });
    });
    this.scope.addEventListener('change', () => {
      this.cancelOpen();
      this.labelInput();
      this.request();
    });
    this.labelInput();
  }

  get query() { return this.input.value.trim(); }
  get total() { return this.state?.total ?? null; }
  get across() { return this.scope.value === 'all'; }

  labelInput() {
    this.input.placeholder = title(this.across);
    this.input.setAttribute('aria-label', this.input.placeholder);
  }

  toggle() {
    if (this.fields.hidden) {
      this.frame.setContentsOpen(true);
      this.fields.hidden = false;
      this.toggleButton.setAttribute('aria-expanded', 'true');
      this.readCount();
      this.input.focus();
    } else {
      this.close();
      if (!this.frame.compactContents()) this.frame.setContentsOpen(false);
      this.frame.paintContents();
    }
  }

  close() {
    this.dispose();
    this.state = null;
    this.fields.hidden = this.more.hidden = true;
    this.input.value = '';
    this.scope.value = 'wiki';
    this.labelInput();
    this.paintCount(null);
    this.frame.paintCaption();
    this.frame.contentsStatus.textContent = '';
    this.toggleButton.setAttribute('aria-expanded', 'false');
  }

  dispose() {
    this.cancelOpen();
    this.pending?.abort();
    this.countRead?.abort();
    clearTimeout(this.timer);
  }

  cancelOpen() { this.opening?.abort(); }

  paintCount(count) {
    const words = count == null ? 'All Knowledge' :
      `All Knowledge (${count.toLocaleString()} ${count === 1 ? 'wiki' : 'wikis'})`;
    if (this.all.textContent !== words) this.all.textContent = words;
  }

  async readCount() {
    if (this.fields.hidden || !this.frame.active()) return;
    this.countRead?.abort();
    const controller = this.countRead = new AbortController();
    const current = () => this.frame.active() && !controller.signal.aborted;
    try {
      const answer = await this.frame.view('search', { query: '', all_wikis: true }, controller.signal, current);
      if (current()) this.paintCount(answer.wiki_count);
    } catch {
      if (current()) this.paintCount(null);
    }
  }

  refresh() {
    if (this.fields.hidden) return;
    if (this.query) this.request();
    if (!this.query || !this.across) this.readCount();
  }

  request({ typing = false, more = false } = {}) {
    this.pending?.abort();
    clearTimeout(this.timer);
    const frame = this.frame, query = this.query, across = this.across;
    if (!query) {
      this.state = null;
      this.more.hidden = true;
      frame.paintCaption();
      frame.contentsStatus.textContent = '';
      frame.paintContents();
      this.readCount();
      return;
    }
    if (query !== this.state?.query || across !== this.state.across) {
      this.state = { query, across, rows: new Map(), depth: 0, requestedDepth: 1, cursor: null };
      frame.contentsList.replaceChildren();
      this.more.hidden = true;
    }
    frame.paintCaption();
    frame.paintMoreContents();
    if ([...query].length < 2) {
      frame.contentsStatus.textContent = 'Enter at least two letters.';
      return;
    }
    const controller = this.pending = new AbortController();
    const state = this.state;
    if (more && state.cursor) state.requestedDepth = state.depth + 1;
    this.more.disabled = true;
    if (!state.rows.size) frame.contentsStatus.textContent = 'Searching…';
    const load = () => this.load(state, controller, more && Boolean(state.cursor));
    if (typing) this.timer = setTimeout(load, 150);
    else void load();
  }

  async load(state, controller, more) {
    const frame = this.frame;
    const current = () => frame.active() && !controller.signal.aborted;
    const args = { query: state.query, ...(state.across ? { all_wikis: true } :
      { wiki_id: frame.wiki.id, kinds: ['knowledge_page'] }) };
    const rows = new Map(more ? state.rows : []);
    const depth = state.requestedDepth;
    let cursor = more ? state.cursor : null, partial = false, count = null, total = null;
    let page = more ? state.depth : 0;
    try {
      do {
        const answer = await frame.view('search', cursor ? { ...args, more: cursor } : args, controller.signal, current);
        if (!current()) return;
        const group = answer.groups.find(group => group.kind === 'knowledge_page');
        for (const entry of group?.results ?? []) rows.set(entry.id, entry);
        cursor = group?.more ?? null;
        partial = Boolean(answer.partial);
        total = partial ? null : (group?.total ?? 0);
        count = answer.wiki_count;
      } while (++page < depth && cursor && !partial);
      if (frame.compactContents() && !await frame.canPaintCompactContents(current)) return;
      // Keep mouse and touch presses on the same row if a refresh reorders matches.
      const press = frame.proposals?.pressHold;
      while (current() && press?.within(frame.contentsList)) await press.over();
      if (!current()) return;
      Object.assign(state, { rows, depth: page, requestedDepth: page, cursor: partial ? null : cursor, total });
      frame.paintCaption();
      if (state.across) {
        this.countRead?.abort();
        this.paintCount(count);
      }
      repaint(frame.contentsList, [...rows.values()].map(entry => this.row(entry)));
      this.more.hidden = !state.cursor;
      frame.contentsStatus.textContent = partial ? 'Narrow the search to see more matches.' :
        rows.size ? '' : 'No matching pages.';
    } catch (error) {
      if (!current()) return;
      const code = error.details?.error?.code;
      if (code === 'FORBIDDEN') {
        this.countRead?.abort();
        frame.contentsList.replaceChildren();
        Object.assign(state, { rows: new Map(), depth: 0, requestedDepth: 1, cursor: null, total: null });
        frame.paintCaption();
        this.more.hidden = true;
        this.paintCount(null);
      }
      if (code === 'INVALID_ARGUMENT') frame.contentsStatus.textContent = error.message;
      else frame.contentsStatus.replaceChildren(frame.button('Retry search', () => this.request({ more })));
    } finally {
      if (current()) this.more.disabled = false;
    }
  }

  row(page) {
    const frame = this.frame;
    const row = frame.contentsButton({ id: page.id, name: page.title, kind: 'pages' }, false);
    const wiki = page.wiki, elsewhere = wiki && wiki.id !== frame.wiki.id;
    row.classList.add('wiki-search-result');
    if (elsewhere) row.href = routeHref(topicWikiTarget(wiki.topic_id, wiki.id, page.id));
    on(row, 'onclick', event => followPlainLink(event, () => this.open(page)));
    row.dataset.key = page.id;
    const matches = page.matches?.filter(match => match.kind === 'knowledge') ?? [];
    if (elsewhere || matches.length) {
      const label = row.querySelector('.wiki-contents-name');
      const copy = frame.node('span', 'wiki-search-result-copy');
      label.replaceWith(copy);
      copy.append(label);
      if (elsewhere) copy.append(frame.node('span', 'wiki-search-result-wiki', wiki.name));
      for (const match of matches) copy.append(frame.node('span', 'wiki-search-result-match', match.excerpt));
    }
    return row;
  }

  open(page) {
    const frame = this.frame;
    this.cancelOpen();
    if (!page.wiki || page.wiki.id === frame.wiki.id) return frame.openPage(page.id, true);
    const controller = this.opening = new AbortController();
    const current = () => frame.active() && !controller.signal.aborted;
    return frame.openExistingPage({ id: page.id, wiki_id: page.wiki.id }, { signal: controller.signal, current });
  }
}
