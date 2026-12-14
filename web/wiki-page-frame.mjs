const firstKinds = ['people', 'pets', 'places', 'things', 'projects', 'organizations', 'money'];
const kinds = {
  person: 'people', pet: 'pets', place: 'places', thing: 'things', project: 'projects',
  organization: 'organizations', organisation: 'organizations', organisations: 'organizations',
};
const day = 24 * 60 * 60 * 1000;
const styles = new WeakMap();
const viewRenderers = {
  timeline: () => import('./wiki-timeline-view.mjs'),
};

export function loadWikiFrameStyle(doc) {
  if (styles.has(doc)) return styles.get(doc);
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./wiki-page-frame.css', import.meta.url).href;
  const ready = new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = () => {
      link.remove();
      styles.delete(doc);
      reject(Error('Couldn’t load the Wiki layout.'));
    };
  });
  styles.set(doc, ready);
  doc.head.append(link);
  return ready;
}

const categoryOf = kind => {
  const key = kind.trim().toLowerCase();
  return Object.hasOwn(kinds, key) ? kinds[key] : key || 'pages';
};

const initialsOf = name => name.trim().split(/\s+/u).slice(0, 2)
  .map(part => Array.from(part)[0]).join('').toLocaleUpperCase();

export class WikiPageFrame {
  constructor({ host, wiki, read, current, back, factCard }) {
    Object.assign(this, { host, wiki, read, current, back });
    this.doc = host.ownerDocument;
    this.contents = new Map();
    this.abort = new AbortController();
    this.article = this.node('section', 'wiki-page');
    this.rail = this.node('aside', 'wiki-contents');
    this.rail.setAttribute('aria-label', 'Wiki Contents');
    this.contentsList = this.node('div', 'wiki-contents-list');
    this.contentsCount = this.node('span', 'wiki-contents-count');
    this.contentsStatus = this.node('p', 'knowledge-status');
    this.contentsStatus.setAttribute('role', 'status');
    this.moreContents = this.button('More pages', () => this.loadContents(this.contentsCursor));
    this.moreContents.hidden = true;
    this.searchBox = this.node('input', 'wiki-search-input');
    this.searchBox.type = 'search';
    this.searchBox.placeholder = 'Search this wiki';
    this.searchBox.setAttribute('aria-label', 'Search this wiki');
    this.searchBox.hidden = true;
    this.searchBox.addEventListener('input', () => this.search());
    this.proposed = this.button('✦ Proposed', null, 'wiki-proposed');
    this.proposed.hidden = true;
    const newPage = this.button('＋ New page');
    const search = this.button('', () => this.toggleSearch(), 'wiki-search');
    search.setAttribute('aria-label', 'Search this wiki');
    search.setAttribute('aria-expanded', 'false');
    search.append(this.node('span', 'wiki-search-glyph'));
    this.searchButton = search;
    const top = this.node('div', 'wiki-contents-top');
    top.append(this.button('‹ Wikis', back), search);
    const actions = this.node('div', 'wiki-contents-actions');
    actions.append(newPage, this.proposed);
    const caption = this.node('div', 'wiki-contents-caption');
    caption.append(this.node('h2', 'knowledge-small-caps', 'Contents'), this.contentsCount);
    this.rail.append(top, this.searchBox, actions, caption, this.contentsStatus, this.contentsList, this.moreContents);
    this.pageBody = this.node('div', 'wiki-page-body');
    const cardHost = this.node('div', 'wiki-fact-card-host');
    this.card = factCard(cardHost, () => this.active());
    this.article.append(this.pageBody, cardHost);
    host.replaceChildren(this.article, this.rail);
    this.showOverview();
    this.doc.body.dataset.topicWiki = '';
  }

  node(tag, classes = '', text = '') {
    const node = this.doc.createElement(tag);
    node.className = classes;
    node.textContent = text;
    return node;
  }

  button(text, act, classes = 'wiki-control') {
    const button = this.node('button', classes, text);
    button.type = 'button';
    if (act) button.onclick = act;
    else button.disabled = true;
    return button;
  }

  active() { return !this.abort.signal.aborted && this.current(); }

  view(name, args, signal = this.abort.signal, current = () => this.active()) {
    return this.read(name, args, signal, current);
  }

  async loadContents(cursor = null, read = null) {
    this.contentsAbort?.abort();
    const controller = this.contentsAbort = new AbortController();
    const current = () => this.active() && !controller.signal.aborted;
    const args = { wiki_id: this.wiki.id, ...(cursor ? { cursor } : {}) };
    this.moreContents.disabled = true;
    this.contentsStatus.textContent = 'Loading Contents…';
    try {
      const result = await (read ? read('knowledge_wiki_contents', args)
        : this.view('knowledge_wiki_contents', args, controller.signal, current));
      if (!current()) return;
      if (result.wiki.id !== this.wiki.id) throw Error('Contents belong to a different wiki.');
      const previousName = this.wiki.name;
      this.wiki = result.wiki;
      if (!cursor) this.contents.clear();
      for (const page of result.items) this.contents.set(page.id, page);
      this.contentsCursor = result.next_cursor;
      this.contentsCount.textContent = result.page_count.toLocaleString();
      this.proposed.hidden = !result.proposed_count;
      this.proposed.textContent = '✦ Proposed · ' + result.proposed_count.toLocaleString();
      if (!this.pageId && (!this.overviewDrawn || previousName !== this.wiki.name || this.overviewKeeps !== this.wiki.keeps)) {
        this.showOverview();
      }
      if (!this.searchBox.value.trim()) {
        this.contentsStatus.textContent = result.page_count ? '' : 'No pages in this wiki yet.';
        this.paintContents();
      } else this.search();
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        this.searchAbort?.abort();
        clearTimeout(this.searchTimer);
        this.contents.clear();
        this.contentsCursor = null;
        this.contentsList.replaceChildren();
        this.contentsCount.textContent = '';
        this.proposed.hidden = true;
        this.closePage();
        this.pageBody.replaceChildren();
        this.contentsStatus.textContent = 'This wiki is no longer available.';
      } else if (read) throw error;
      else {
        this.contentsStatus.replaceChildren(this.button('Retry Contents', () => this.loadContents(cursor)));
      }
    } finally {
      if (current()) this.paintMoreContents();
    }
  }

  paintMoreContents() {
    this.moreContents.disabled = false;
    this.moreContents.hidden = !this.contentsCursor || Boolean(this.searchBox.value.trim());
  }

  contentsButton(page) {
    const active = this.pageId === (page?.id ?? null);
    const button = this.button('', () => page ? this.openPage(page.id, true) : this.openOverview(), 'wiki-contents-row');
    const name = page?.name ?? this.wiki.name;
    const icon = this.node('span', 'wiki-avatar', initialsOf(name));
    icon.setAttribute('aria-hidden', 'true');
    const label = this.node('span', 'wiki-contents-name', name);
    button.title = name;
    button.append(icon, label);
    if (active) button.setAttribute('aria-current', 'page');
    if (page?.created_ms > Date.now() - day) button.append(this.node('span', 'wiki-new', 'New'));
    if (page?.done_ms != null && categoryOf(page.kind) === 'projects') {
      button.append(this.node('span', 'wiki-done', '✓ done'));
    }
    return button;
  }

  paintContents() {
    const focused = this.doc.activeElement;
    const key = this.contentsList.contains(focused) ? focused.dataset.pageKey : undefined;
    const groups = new Map();
    for (const page of this.contents.values()) {
      const kind = categoryOf(page.kind);
      if (!groups.has(kind)) groups.set(kind, []);
      groups.get(kind).push(page);
    }
    const order = [...firstKinds.filter(kind => groups.has(kind)),
      ...[...groups.keys()].filter(kind => !firstKinds.includes(kind))];
    const home = this.contentsButton(null);
    home.dataset.pageKey = '';
    this.contentsList.replaceChildren(home);
    for (const kind of order) {
      const group = this.node('section', 'wiki-kind-group');
      group.setAttribute('aria-label', kind);
      group.append(this.node('h3', 'knowledge-small-caps', kind));
      for (const page of groups.get(kind)) {
        const row = this.contentsButton(page);
        row.dataset.pageKey = page.id;
        group.append(row);
      }
      this.contentsList.append(group);
    }
    if (key !== undefined) [...this.contentsList.querySelectorAll('[data-page-key]')]
      .find(element => element.dataset.pageKey === key)?.focus({ preventScroll: true });
    this.paintMoreContents();
  }

  toggleSearch() {
    this.searchBox.hidden = !this.searchBox.hidden;
    this.searchButton.setAttribute('aria-expanded', String(!this.searchBox.hidden));
    if (this.searchBox.hidden) {
      this.searchBox.value = '';
      this.search();
    } else this.searchBox.focus();
  }

  search() {
    this.searchAbort?.abort();
    clearTimeout(this.searchTimer);
    const query = this.searchBox.value.trim();
    if (!query) {
      this.contentsStatus.textContent = '';
      this.paintContents();
      return;
    }
    this.contentsList.replaceChildren();
    this.paintMoreContents();
    if ([...query].length < 2) {
      this.contentsStatus.textContent = 'Enter at least two letters.';
      return;
    }
    const controller = this.searchAbort = new AbortController();
    const current = () => this.active() && !controller.signal.aborted;
    this.contentsStatus.textContent = 'Searching…';
    this.searchTimer = setTimeout(async () => {
      try {
        const answer = await this.view('search', { query, wiki_id: this.wiki.id, kinds: ['knowledge_page'] },
          controller.signal, current);
        if (!current()) return;
        const pages = answer.groups[0]?.results ?? [];
        this.contentsList.replaceChildren(...pages.map(page =>
          this.contentsButton({ id: page.id, name: page.title, kind: 'pages' })));
        this.contentsStatus.textContent = answer.partial ? 'Narrow the search to see more matches.' :
          pages.length ? '' : 'No matching pages.';
      } catch (error) {
        if (current()) this.contentsStatus.textContent = error.message || 'Couldn’t search this wiki.';
      }
    }, 150);
  }

  closePage() {
    this.pageAbort?.abort();
    this.sectionAbort?.abort();
    this.clearSectionView();
    this.closeFact();
    this.pageId = null;
  }

  closeFact() {
    this.card.dialog?.close();
    this.card.factMenu?.close(false);
    if (this.card.cardId) this.card.closeCard(false);
  }

  openOverview() {
    this.closePage();
    this.showOverview();
    this.paintContents();
    this.pageBody.querySelector('h2')?.focus({ preventScroll: true });
  }

  showOverview() {
    this.overviewDrawn = true;
    this.overviewKeeps = this.wiki.keeps;
    const heading = this.node('h2', 'wiki-page-title', this.wiki.name);
    heading.tabIndex = -1;
    const purpose = this.node('p', 'knowledge-small-caps', this.wiki.purpose === 'learns' ? 'Research wiki' : 'Wiki');
    this.pageBody.replaceChildren(purpose, heading);
    if (this.wiki.keeps) this.pageBody.append(this.node('p', 'wiki-page-subtitle', this.wiki.keeps));
  }

  async openPage(id, focus = false, read = null) {
    this.closePage();
    this.page = null;
    this.pageId = id;
    this.fieldMode = false;
    this.sectionsWithViews = new Set();
    this.sections = [];
    this.sectionCursor = null;
    this.sectionPages = 1;
    const controller = this.pageAbort = new AbortController();
    const current = () => this.active() && !controller.signal.aborted;
    if (!this.searchBox.value.trim()) this.paintContents();
    const status = this.node('p', 'knowledge-status', 'Opening page…');
    status.setAttribute('role', 'status');
    this.pageBody.replaceChildren(status);
    try {
      const args = { wiki_id: this.wiki.id, page_id: id };
      const answer = await (read ? read('knowledge_wiki_sections', args)
        : this.view('knowledge_wiki_sections', args, controller.signal, current));
      if (!current()) return;
      if (answer.page.id !== id) throw Error('The page belongs to a different selection.');
      this.page = answer.page;
      this.sections = answer.items.map(section => section.name);
      this.sectionCursor = answer.next_cursor;
      this.section = this.sections.find(name => name !== 'Notes') ?? 'Notes';
      this.paintPage();
      if (focus) this.pageBody.querySelector('h2').focus({ preventScroll: true });
      await this.loadSection(null, read);
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code === 'FORBIDDEN') this.pageUnavailable();
      else if (read) throw error;
      else {
        status.textContent = error.message || 'Couldn’t open this page.';
        this.pageBody.append(this.button('Retry page', () => this.openPage(id)));
      }
    }
  }

  paintPage() {
    this.clearSectionView();
    const page = this.page;
    const header = this.node('header', 'wiki-page-header');
    header.toggleAttribute('data-long-title', [...page.name].length > 48);
    const avatar = this.node('span', 'wiki-avatar wiki-page-avatar', initialsOf(page.name));
    avatar.setAttribute('aria-hidden', 'true');
    const title = this.node('h2', 'wiki-page-title', page.name);
    title.tabIndex = -1;
    const kind = this.node('p', 'knowledge-small-caps', page.kind);
    const words = this.node('div', 'wiki-page-name');
    words.append(kind, title);
    if (page.topic_title) words.append(this.node('p', 'wiki-page-subtitle', page.topic_title));
    header.append(avatar, words);
    const actions = this.node('div', 'wiki-page-actions');
    const tell = this.button('✦ Tell archivist about ' + page.name + '…', null, 'knowledge-outline wiki-tell');
    tell.title = tell.textContent;
    actions.append(tell);
    this.readMode = this.button('Read', () => this.setFields(false));
    this.fieldsMode = this.button('Fields', () => this.setFields(true));
    const modes = this.node('div', 'wiki-reading-modes');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Page view');
    modes.append(this.readMode, this.fieldsMode);
    actions.append(modes);
    header.append(actions);
    this.tabs = this.node('div', 'wiki-section-tabs');
    this.tabs.setAttribute('role', 'tablist');
    this.tabs.setAttribute('aria-label', 'Page sections');
    this.sectionList = this.node('section', 'wiki-section-facts');
    this.sectionList.id = 'wiki-section-facts';
    this.sectionList.setAttribute('role', 'tabpanel');
    this.pageBody.replaceChildren(header, this.tabs, this.sectionList);
    this.setFields(this.fieldMode);
    this.paintTabs();
  }

  paintTabs(focus = false) {
    const names = [...this.sections.filter(name => name !== 'Notes'), 'Notes'];
    this.tabs.replaceChildren();
    const tabs = names.map((name, index) => {
      const tab = this.button(name, () => this.chooseSection(name), 'wiki-section-tab');
      tab.id = 'wiki-section-tab-' + index;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', 'wiki-section-facts');
      const selected = this.section === name;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) this.sectionList.setAttribute('aria-labelledby', tab.id);
      tab.onkeydown = event => {
        const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!direction) return;
        event.preventDefault();
        this.chooseSection(names[(index + direction + names.length) % names.length], true);
      };
      return tab;
    });
    if (this.sectionCursor) tabs.splice(-1, 0, this.button('More sections', () => this.moreSections()));
    this.tabs.append(...tabs);
    if (focus) this.tabs.querySelector('[aria-selected=true]')?.focus({ preventScroll: true });
  }

  async moreSections() {
    const button = [...this.tabs.querySelectorAll('button')].find(node => node.textContent === 'More sections');
    button.disabled = true;
    const controller = this.pageAbort;
    const current = () => this.active() && !controller.signal.aborted;
    try {
      const data = await this.view('knowledge_wiki_sections', {
        wiki_id: this.wiki.id, page_id: this.pageId, cursor: this.sectionCursor,
      }, controller.signal, current);
      if (!current()) return;
      this.sections = [...new Set([...this.sections, ...data.items.map(section => section.name)])];
      this.sectionCursor = data.next_cursor;
      this.sectionPages += 1;
      this.paintTabs(true);
    } catch {
      if (current()) button.disabled = false;
    }
  }

  chooseSection(name, focus) {
    if (name !== this.section) {
      this.section = name;
      this.loadSection();
    }
    for (const tab of this.tabs.querySelectorAll('[role=tab]')) {
      const selected = tab.textContent === name;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) {
        this.sectionList.setAttribute('aria-labelledby', tab.id);
        if (focus) tab.focus({ preventScroll: true });
      }
    }
  }

  setFields(fields) {
    const changed = this.fieldMode !== fields;
    this.fieldMode = fields;
    this.readMode.setAttribute('aria-pressed', String(!fields));
    this.fieldsMode.setAttribute('aria-pressed', String(fields));
    this.sectionList.toggleAttribute('data-fields', fields);
    if (changed && this.sectionsWithViews.has(this.section)) this.loadSection();
  }

  clearSectionView() {
    this.sectionView?.dispose();
    this.sectionView = null;
  }

  async loadConfiguredSection({ page, section, cursor, read, current, status }) {
    const args = { wiki_id: this.wiki.id, page_id: page.id, section, ...(cursor ? { cursor } : {}) };
    const answer = await read('knowledge_page_view', args);
    if (!current()) return true;
    if (answer.page_id !== page.id || answer.section !== section) {
      throw Error('The view belongs to a different section.');
    }
    const renderer = viewRenderers[answer.view?.kind];
    if (renderer) this.sectionsWithViews.add(section);
    else this.sectionsWithViews.delete(section);
    if (!renderer || this.fieldMode) {
      if (this.sectionView) {
        this.clearSectionView();
        this.sectionSnapshot = null;
      }
      return false;
    }
    if (this.sectionView && (this.sectionView.page.id !== page.id ||
        this.sectionView.section !== section || this.sectionView.host !== this.sectionList ||
        this.sectionView.view?.kind !== answer.view.kind)) {
      this.clearSectionView();
    }
    if (!this.sectionView) {
      const [{ WikiSectionView }, { renderView }] = await Promise.all([import('./wiki-section-view.mjs'), renderer()]);
      if (!current()) return true;
      this.sectionSnapshot = null;
      this.sectionView = new WikiSectionView({
        host: this.sectionList, render: renderView, page, section, card: this.card,
        tellArchivist: this.tellArchivist?.bind(this),
        notes: this.notesLink(),
        more: next => this.loadSection(next),
        refresh: () => this.loadSection(null, this.view.bind(this)),
      });
    }
    status.remove();
    this.sectionView.update(answer, Boolean(cursor));
    return true;
  }

  notesLink() {
    if (this.section !== 'Notes' || !this.page.notes_page_id) return null;
    const pageId = this.page.notes_page_id;
    const open = this.button('Open Notes ›', () => this.card.openSource({ kind: 'page', ref: pageId }, open));
    return open;
  }

  async loadSection(cursor = null, read = null) {
    const refresh = Boolean(read);
    const cancelledMore = this.sectionPaging;
    this.sectionAbort?.abort();
    if (!refresh) this.closeFact();
    const controller = this.sectionAbort = new AbortController();
    this.sectionPaging = Boolean(cursor);
    const current = () => this.active() && !controller.signal.aborted;
    const list = this.sectionList;
    const clear = () => {
      list.replaceChildren();
      const notes = this.notesLink();
      if (notes) list.append(notes);
    };
    if (!cursor && !refresh) {
      this.clearSectionView();
      this.sectionSnapshot = null;
      this.sectionHasLaterPage = false;
      clear();
    }
    const page = this.page, section = this.section;
    const status = this.node('p', 'knowledge-status', 'Loading facts…');
    status.setAttribute('role', 'status');
    if (!refresh) list.append(status);
    try {
      const readSection = read ?? ((name, args) => this.view(name, args, controller.signal, current));
      if ((!cursor || this.sectionView) &&
          await this.loadConfiguredSection({ page, section, cursor, read: readSection, current, status })) {
        if (current() && refresh && this.card.cardSnapshot) await this.card.rereadCard(read);
        return;
      }
      if (!current()) return;
      const args = { wiki_id: this.wiki.id, page_id: page.id, section, ...(cursor ? { cursor } : {}) };
      const answer = await (read ? read('knowledge_page', args)
        : this.view('knowledge_page', args, controller.signal, current));
      if (!current()) return;
      if (answer.page.id !== page.id) throw Error('The facts belong to a different page.');
      if (!cursor) {
        const snapshot = JSON.stringify([answer.items, answer.next_cursor]);
        if (refresh && !cancelledMore && !this.sectionHasLaterPage && snapshot === this.sectionSnapshot) {
          if (this.card.cardSnapshot) await this.card.rereadCard(read);
          return;
        }
        this.sectionSnapshot = snapshot;
        this.sectionHasLaterPage = false;
        if (refresh) clear();
      } else this.sectionHasLaterPage = true;
      status.remove();
      for (const fact of answer.items) {
        const item = this.node('div', 'wiki-section-fact');
        const label = this.node('span', 'wiki-field-label knowledge-small-caps', fact.field ?? fact.subject);
        const button = this.card.factButton(fact);
        button.classList.add('wiki-reading-fact');
        const value = this.card.factButton({ ...fact, words: fact.value ?? fact.words });
        value.classList.add('wiki-field-value');
        item.append(label, button, value);
        list.append(item);
      }
      if (answer.next_cursor) {
        const more = this.button('More facts', () => { more.remove(); this.loadSection(answer.next_cursor); });
        list.append(more);
      } else if (!cursor && !answer.items.length && !list.childElementCount) {
        list.append(this.node('p', 'knowledge-status', section === 'Notes' ? 'No notes yet.' : 'No facts in this section.'));
      }
      if (refresh && this.card.cardSnapshot) await this.card.rereadCard(read);
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        this.pageUnavailable();
      } else if (cursor && this.sectionView) {
        status.remove();
        if (error.details?.error?.code === 'REVISION_CONFLICT') return this.loadSection();
        this.sectionView.status.textContent = 'Couldn’t load more rows.';
        this.sectionView.moreButton.disabled = false;
      } else if (refresh) {
        if (cancelledMore) this.sectionSnapshot = null;
        throw error;
      } else {
        status.replaceChildren(this.button('Retry facts', () => { status.remove(); this.loadSection(cursor); }));
      }
    } finally {
      if (current()) this.sectionPaging = false;
    }
  }

  pageUnavailable() {
    this.closePage();
    this.page = null;
    this.pageBody.replaceChildren(this.node('p', 'knowledge-status', 'This page is no longer available.'));
    if (!this.searchBox.value.trim()) this.paintContents();
  }

  async refresh(read = this.view.bind(this)) {
    await this.loadContents(null, read);
    if (!this.pageId) return;
    if (!this.page || this.page.id !== this.pageId) return this.openPage(this.pageId, false, read);
    const pending = this.pageAbort;
    const request = this.pageRefresh = Symbol();
    const section = this.section;
    const current = () => this.active() && !pending.signal.aborted && this.pageRefresh === request;
    try {
      const args = { wiki_id: this.wiki.id, page_id: this.pageId };
      const first = await read('knowledge_wiki_sections', args);
      if (!current()) return;
      const sections = first.items.map(item => item.name);
      let cursor = first.next_cursor;
      for (let index = 1; cursor && index < this.sectionPages; index += 1) {
        const next = await read('knowledge_wiki_sections', { ...args, cursor });
        if (!current()) return;
        for (const item of next.items) if (!sections.includes(item.name)) sections.push(item.name);
        cursor = next.next_cursor;
      }
      const changed = JSON.stringify(first.page) !== JSON.stringify(this.page);
      const tabsChanged = JSON.stringify(sections) !== JSON.stringify(this.sections)
        || Boolean(cursor) !== Boolean(this.sectionCursor);
      this.page = first.page;
      this.sections = sections;
      this.sectionCursor = cursor;
      const selected = this.section;
      if (!sections.includes(this.section) && this.section !== 'Notes') {
        this.section = sections.find(name => name !== 'Notes') ?? 'Notes';
      }
      if (changed) this.paintPage();
      else if (tabsChanged) this.paintTabs(this.tabs.contains(this.doc.activeElement));
      if (changed || this.section !== selected || this.section === section) {
        if (changed || this.section !== selected) {
          this.sectionSnapshot = null;
          this.closeFact();
        }
        await this.loadSection(null, read);
      }
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code !== 'FORBIDDEN') throw error;
      this.pageUnavailable();
    }
  }

  dispose() {
    this.abort.abort();
    this.contentsAbort?.abort();
    this.searchAbort?.abort();
    clearTimeout(this.searchTimer);
    this.pageAbort?.abort();
    this.sectionAbort?.abort();
    this.clearSectionView();
    this.card.dispose();
    delete this.doc.body.dataset.topicWiki;
    this.host.replaceChildren();
  }
}
