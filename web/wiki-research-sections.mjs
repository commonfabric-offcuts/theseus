import { WikiCommentDeadline } from './wiki-comment-deadline.mjs';
import { appendWikiSentences } from './wiki-section-facts.mjs';

const firstSections = 4;
const nextSections = 20;

export class ResearchHomeSections {
  constructor(home, frame, renderers) {
    Object.assign(this, { home, frame, renderers });
    this.host = home.node('div', 'research-home-sections');
    this.host.hidden = true;
    this.list = home.node('div');
    this.status = home.node('p', 'knowledge-status research-home-load');
    this.status.setAttribute('role', 'status');
    this.more = home.button('', () => this.expand(), 'more:home-sections');
    this.more.hidden = true;
    this.host.append(this.list, this.status, this.more);
    this.notes = home.button('Notes ›', () => {
      if (this.page && home.active()) frame.openPage(this.page.id, true, null, 'Notes', true);
    }, 'home-notes');
    this.notes.hidden = true;
    this.panels = new Map();
    this.requested = firstSections;
    this.expansionFocus = null;
  }

  current(request) {
    return this.home.active() && this.request === request;
  }

  clear(unavailable = false) {
    this.request = null;
    this.page = null;
    if (this.list.contains(this.frame.card.cardOpener)) {
      if (unavailable) this.frame.card.detail?.closeDiscussion?.(true);
      this.frame.card.closeCard(false);
    }
    for (const panel of this.panels.values()) {
      panel.sentences?.dispose();
      panel.deadline.clear();
    }
    this.panels.clear();
    this.requested = firstSections;
    this.expansionFocus = null;
    this.total = 0;
    this.list.replaceChildren();
    this.more.hidden = true;
    this.notes.hidden = true;
    this.status.textContent = '';
    this.host.hidden = true;
  }

  async load(id, refresh = null, expanding = false) {
    if (!id || this.page && this.page.id !== id) this.clear();
    if (!id) return;
    const request = this.request = {};
    const current = () => this.current(request);
    const read = refresh ?? ((view, args) => this.frame.view(view, args, this.home.abort.signal, current));
    const args = { wiki_id: this.home.wikiId, page_id: id };
    const shown = this.requested;
    const previous = expanding ? new Set(this.panels.values()) : null;
    try {
      const first = await read('knowledge_wiki_sections', { ...args, overview: true, limit: firstSections });
      if (!current()) return;
      if (first.page.id !== id) throw Error('The sections belong to another page.');
      const items = new Map(first.items.map(item => [item.name, item]));
      let cursor = first.next_cursor;
      while (cursor && items.size < shown) {
        const limit = Math.min(nextSections, shown - items.size);
        const next = await read('knowledge_wiki_sections', { ...args, overview: true, cursor, limit });
        if (!current()) return;
        for (const item of next.items) items.set(item.name, item);
        cursor = next.next_cursor;
      }
      if (!await this.frame.canPaintWikiList(this.home.host, current)) return;
      this.page = first.page;
      this.total = first.total_sections;
      this.notes.hidden = !first.has_notes;
      this.status.textContent = '';
      this.syncPanels(items);
      const remaining = Math.min(this.total - items.size, nextSections);
      this.more.hidden = remaining <= 0;
      if (remaining > 0) {
        const label = `Show ${remaining} more ${remaining === 1 ? 'section' : 'sections'}`;
        if (this.more.textContent !== label) this.more.textContent = label;
      }
      this.more.disabled = false;
      this.host.hidden = !items.size && this.more.hidden;
      const prior = this.expansionFocus;
      this.expansionFocus = null;
      const focused = this.home.doc.activeElement;
      if (prior && this.more.hidden && (focused === this.more || focused === this.home.doc.body)) {
        [...this.panels].find(([name]) => !prior.has(name))?.[1].heading.focus({ preventScroll: true });
      }
      const added = [...this.panels.values()].filter(panel => !previous?.has(panel));
      for (let index = 0; current() && index < added.length; index += firstSections) {
        await Promise.all(added.slice(index, index + firstSections).map(panel => this.loadPanel(panel, read)));
      }
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        this.clear(true);
        return;
      }
      this.host.hidden = false;
      this.more.disabled = false;
      this.status.replaceChildren(this.home.button('Retry Home sections', () => this.load(id), 'home-sections:retry'));
    }
  }

  expand() {
    if (this.more.hidden || this.more.disabled || !this.page) return;
    this.expansionFocus = this.home.doc.activeElement === this.more ? new Set(this.panels.keys()) : null;
    this.more.disabled = true;
    this.requested = Math.min(this.total, this.panels.size + nextSections);
    return this.load(this.page.id, null, true);
  }

  syncPanels(items) {
    const focused = this.home.doc.activeElement;
    const restoreFocus = this.list.contains(focused);
    for (const [name, panel] of this.panels) {
      if (items.get(name)?.kind !== panel.kind) {
        if (panel.root.contains(this.frame.card.cardOpener)) this.frame.card.closeCard(false);
        panel.sentences?.dispose();
        panel.deadline.clear();
        panel.root.remove();
        this.panels.delete(name);
      }
    }
    const panels = new Map();
    for (const [name, { kind }] of items) {
      let panel = this.panels.get(name);
      if (!panel) {
        const root = this.home.node('section', 'research-home-section');
        root.dataset.section = name;
        const heading = this.home.node('h3', 'knowledge-small-caps', name);
        heading.tabIndex = -1;
        const body = this.home.node('div');
        const status = this.home.node('p', 'knowledge-status research-home-load', 'Loading facts…');
        status.setAttribute('role', 'status');
        const more = this.home.button('More facts', () => this.moreFacts(panel));
        more.hidden = true;
        const deadline = new WikiCommentDeadline(this.frame, {
          home: true,
          current: () => this.home.active() && this.panels.get(name) === panel,
          pressHost: () => this.home.host,
          fallback: () => heading,
        });
        root.append(heading, body, status, more, deadline.root);
        panel = { name, kind, root, heading, body, status, more, deadline, items: [], pages: 1 };
      }
      if (this.list.children[panels.size] !== panel.root) {
        this.list.insertBefore(panel.root, this.list.children[panels.size] ?? null);
      }
      panels.set(name, panel);
    }
    this.panels = panels;
    if (restoreFocus && focused.isConnected && this.home.doc.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  }

  tableSentences(panel, createSentences, current) {
    if (panel.sentences) return panel.sentences;
    const host = this.home.node('div', 'wiki-table-prose');
    panel.root.insertBefore(host, panel.body);
    panel.sentences = createSentences({
      host, page: this.page, section: panel.name, wiki: { id: this.home.wikiId },
      pressHold: this.frame.proposals?.pressHold,
      renderSentences: (prose, facts) => appendWikiSentences(this.frame, prose, facts),
      readPage: (args, allowed) => this.frame.view('knowledge_page', args, this.home.abort.signal,
        () => current() && allowed()),
      unavailable: () => this.clear(true),
    });
    return panel.sentences;
  }

  checklistControls(panel, renderer) {
    if (panel.controls || !renderer?.createControls || !this.frame.writing) return panel.controls;
    const host = this.home.node('div');
    panel.root.append(host);
    panel.controls = renderer.createControls({
      host, page: this.page, section: panel.name, writing: this.frame.writing,
      envelope: this.home.envelope, send: this.home.send, pendingActions: this.home.pendingActions,
      current: () => this.home.active() && this.panels.get(panel.name) === panel,
      refresh: () => this.loadPanel(panel),
      actorName: id => this.frame.card.actorName(id),
    });
    return panel.controls;
  }

  async moreFacts(panel) {
    if (panel.more.disabled || !panel.cursor) return;
    panel.more.disabled = true;
    await this.loadPanel(panel, null, panel.cursor);
  }

  async loadPanel(panel, read = null, cursor = null) {
    const mounted = () => this.home.active() && this.panels.get(panel.name) === panel;
    if (!mounted()) return;
    const reading = panel.reading = {};
    const current = () => mounted() && panel.reading === reading;
    const run = read ?? ((view, args) => this.frame.view(view, args, this.home.abort.signal, current));
    // A view this release can't draw yet shows as sentences, as the page itself does.
    const sentences = panel.kind === 'sentences' || !this.renderers[panel.kind];
    const args = { wiki_id: this.home.wikiId, page_id: this.page.id, section: panel.name };
    let settingChanged = false;
    const readPage = async next => {
      const response = await run(sentences ? 'knowledge_page' : 'knowledge_page_view',
        next ? { ...args, cursor: next } : args);
      const isSection = sentences ? response.page.id === args.page_id :
        response.page_id === args.page_id && response.section === panel.name;
      if (!isSection) throw Error('The facts belong to another section.');
      if (!sentences && response.view?.kind !== panel.kind) {
        settingChanged = true;
        throw Error('The section view changed.');
      }
      return response;
    };
    try {
      const response = await readPage(cursor);
      if (!current()) return;
      const items = cursor ? [...panel.items, ...response.items] : response.items;
      let next = response.next_cursor;
      let pages = cursor ? panel.pages + 1 : 1;
      while (!cursor && next && pages < panel.pages) {
        const later = await readPage(next);
        if (!current()) return;
        items.push(...later.items);
        next = later.next_cursor;
        pages += 1;
      }
      const renderer = sentences ? null : await this.renderers[panel.kind]();
      if (!current() || !await this.frame.canPaintWikiList(this.home.host, current)) return;
      const controls = renderer && panel.kind === 'checklist' ? this.checklistControls(panel, renderer) : null;
      if (controls?.holding()) {
        panel.more.disabled = false;
        return;
      }
      panel.pages = pages;
      panel.items = items;
      panel.cursor = next;
      const view = response.view;
      const now = new Date();
      const today = view?.kind === 'timeline' ? Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) : null;
      const snapshot = JSON.stringify([view, items, panel.cursor, today, controls?.snapshot?.()]);
      if (snapshot !== panel.snapshot) {
        const opener = panel.root.contains(this.frame.card.cardOpener) ? this.frame.card.cardOpener : null;
        const focused = this.home.doc.activeElement;
        const { factId, pageId, recordSubject } = panel.body.contains(focused) ? focused.dataset : {};
        if (renderer) renderer.renderView({
          host: panel.body, view, items, today, hasMore: Boolean(panel.cursor),
          ...controls?.renderProps,
          openFact: (id, button, fields) => this.frame.card.showCard(id, button, false, null, { recordFields: fields }),
          openSource: (source, button) => this.frame.card.openSource(source, button),
          openPage: id => this.home.openPage(id),
          actorName: id => this.frame.card.actorName(id),
          addSources: (host, sources) => this.frame.card.addSources(host, sources),
        });
        else {
          panel.body.classList.add('wiki-section-prose');
          panel.body.replaceChildren();
          appendWikiSentences(this.frame, panel.body, items);
        }
        panel.snapshot = snapshot;
        if (opener?.dataset.recordSubject && !opener.isConnected) this.frame.card.closeCard(false);
        if (factId || pageId || recordSubject) {
          const candidates = panel.body.querySelectorAll('[data-fact-id], [data-page-id], [data-record-subject]');
          [...candidates].find(control => control.dataset.factId === factId && control.dataset.pageId === pageId &&
            control.dataset.recordSubject === recordSubject && control.tagName === focused.tagName)
            ?.focus({ preventScroll: true });
        }
        this.frame.restoreFactOpener(panel.root, opener);
      }
      panel.status.textContent = '';
      panel.more.hidden = !panel.cursor;
      panel.more.disabled = false;
      panel.more.textContent = sentences ? 'More facts' : 'More rows';
      if (!cursor) void panel.deadline.load(args, sentences ? response : null);
      if (renderer?.createSentences) {
        const opener = panel.root.contains(this.frame.card.cardOpener) ? this.frame.card.cardOpener : null;
        await this.tableSentences(panel, renderer.createSentences, mounted).update(response, Boolean(cursor), read);
        if (current()) this.frame.restoreFactOpener(panel.root, opener);
      }
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        this.clear(true);
        return;
      }
      if (cursor && error.details?.error?.code === 'REVISION_CONFLICT') {
        return this.load(this.page.id);
      }
      panel.more.disabled = false;
      panel.status.replaceChildren(this.home.button('Retry section', () => settingChanged
        ? this.load(this.page.id) : this.loadPanel(panel, null, cursor)));
    }
  }
}
