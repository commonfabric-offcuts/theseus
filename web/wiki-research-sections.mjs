import { createSentences } from './wiki-view-sentences.mjs';
import { WikiCommentDeadline } from './wiki-comment-deadline.mjs';
import { appendWikiSentences, resetWikiProse } from './wiki-section-facts.mjs';

const firstSections = 4;
const nextSections = 20;

const questionSection = 'Open questions';
const linkBatch = 4;

// The Research view projects only the newest answer, and can page questions.
// One page read normally covers every link. Only questions with several
// answers need the older IDs. Never classify a partial result as unlinked.
export async function readHomeLinks(read, args, current, budget) {
  const answers = new Set(), facts = [];
  const pending = [{ section: questionSection }];
  while (pending.length && current()) {
    if (budget <= 0) return null;
    budget--;
    const query = pending.shift();
    const view = query.fact_id ? 'knowledge_question_answers' : 'knowledge_page';
    const page = await read(view, { ...args, ...query, limit: 100 });
    if (!current()) return null;
    if (query.fact_id ? page.fact_id !== query.fact_id : page.page.id !== args.page_id) {
      throw Error('The answers belong to another question or page.');
    }
    for (const item of page.items) {
      if (query.fact_id) answers.add(item.fact_id);
      else if (item.kind !== 'question') facts.push(item);
      else if (item.answer) {
        answers.add(item.answer.fact_id);
        if (item.answer.count > 1) pending.push({ fact_id: item.fact_id });
      }
    }
    if (page.next_cursor) pending.push({ ...query, cursor: page.next_cursor });
  }
  return { answers, facts };
}

export function unlinkedFindings(items, answers) {
  if (!answers.size) return items;
  const keep = fact => !answers.has(fact.fact_id);
  return items.flatMap(item => {
    if (!item.cells) return keep(item) ? [item] : [];
    const cells = item.cells.map(cell => ({ ...cell, values: cell.values.filter(keep) }));
    const first = cells.find(cell => cell.values.length)?.values[0];
    if (!first && (!keep(item) || item.cells.some(cell => cell.values.length))) return [];
    return [{ ...item, cells, ...(!keep(item) && { fact_id: first.fact_id }),
      ...(item.disputed && { disputed: item.disputed.filter(keep) }) }];
  });
}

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
    this.heading = home.node('h3', 'knowledge-small-caps', 'Also found');
    this.host.append(this.heading, this.list, this.status, this.more);
    this.linkBudget = linkBatch;
    this.notes = home.button('Notes ›', () => {
      if (this.page && home.active()) frame.openPage(this.page.id, true, null, 'Notes', true);
    }, 'home-notes');
    this.notes.hidden = true;
    this.panels = new Map();
    this.discussionCounts = new Map();
    this.requested = firstSections;
    this.expansionFocus = null;
  }

  current(request) {
    return this.home.active() && this.request === request;
  }

  clear(unavailable = false) {
    this.frame.discussions?.closeIn(this.host, true);
    this.frame.closeNameIn(this.host);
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
    this.discussionCounts.clear();
    this.pendingDiscussionCounts = this.countRead = null;
    this.requested = firstSections;
    this.expansionFocus = null;
    this.total = 0;
    this.links = null;
    this.linkBudget = linkBatch;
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
    const previous = expanding ? new Set([...this.panels.values()].filter(panel => panel.snapshot !== undefined)) : null;
    try {
      const [first, links] = await Promise.all([
        read('knowledge_wiki_sections', { ...args, overview: true, limit: firstSections }),
        readHomeLinks(read, args, current, this.linkBudget),
      ]);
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
      this.notes.hidden = !first.has_notes;
      if (!links) {
        this.host.hidden = false;
        this.more.hidden = true;
        this.list.hidden = true;
        this.status.replaceChildren(this.home.button('Continue checking answer links', () => {
          this.linkBudget += linkBatch;
          return this.load(id);
        }, 'home-sections:links'));
        return;
      }
      // A keeper can also file a non-question inside Open questions, which
      // the overview catalog deliberately leaves out.
      if (links.facts.length) items.set(questionSection, { kind: 'sentences' });
      if (first.has_notes) items.set('Notes', { kind: 'sentences' });
      this.total = first.total_sections;
      if (previous) {
        if (!this.links || links.answers.size !== this.links.answers.size ||
            [...links.answers].some(id => !this.links.answers.has(id))) previous.clear();
        // The links read already returned fresh facts filed alongside the questions.
        previous.delete(this.panels.get(questionSection));
      }
      this.links = links;
      this.list.hidden = false;
      this.status.textContent = '';
      const active = this.frame.discussions?.active;
      const held = cursor && active && [...this.panels.values()].find(panel =>
        !items.has(panel.name) && panel.root.contains(active.host));
      if (held) items.set(held.name, held);
      if (!this.syncPanels(items)) {
        this.more.disabled = false;
        return;
      }
      this.paintMore();
      const prior = this.expansionFocus;
      this.expansionFocus = null;
      const focused = this.home.doc.activeElement;
      if (prior && this.more.hidden && (focused === this.more || focused === this.home.doc.body)) {
        [...this.panels].find(([name]) => !prior.has(name))?.[1].root.focus({ preventScroll: true });
      }
      const added = [...this.panels.values()].filter(panel => !previous?.has(panel));
      for (let index = 0; current() && index < added.length; index += firstSections) {
        await Promise.all(added.slice(index, index + firstSections).map(panel => this.loadPanel(panel, read)));
      }
      if (!current()) {
        // Expansion can finish while a previously mounted panel is still painting.
        if (this.page?.id === id) await this.loadDiscussionCounts();
        return;
      }
      if (held && !held.items.length && !held.status.textContent &&
          !held.root.contains(this.frame.discussions?.active?.host ?? null)) {
        this.frame.closeNameIn(held.root);
        held.sentences?.dispose();
        held.deadline.clear();
        this.panels.delete(held.name);
        held.root.remove();
        this.paintMore();
      }
      if (this.frame.discussions && !expanding) this.pendingDiscussionCounts ??= Symbol();
      await this.loadDiscussionCounts(read);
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

  paintMore() {
    const remaining = Math.min(this.total - this.catalogSize(), nextSections);
    this.more.hidden = remaining <= 0;
    if (remaining > 0) {
      const label = `Show ${remaining} more ${remaining === 1 ? 'section' : 'sections'}`;
      if (this.more.textContent !== label) this.more.textContent = label;
    }
    this.more.disabled = false;
    this.paintVisibility();
  }

  paintVisibility() {
    this.host.hidden = this.more.hidden && !this.status.textContent &&
      ![...this.panels.values()].some(panel => !panel.root.hidden);
  }

  catalogSize() {
    return this.panels.size - Number(this.panels.has(questionSection)) - Number(this.panels.has('Notes'));
  }

  expand() {
    if (this.more.hidden || this.more.disabled || !this.page) return;
    this.expansionFocus = this.home.doc.activeElement === this.more ? new Set(this.panels.keys()) : null;
    this.more.disabled = true;
    this.requested = Math.min(this.total, this.catalogSize() + nextSections);
    return this.load(this.page.id, null, true);
  }

  syncPanels(items) {
    const focused = this.home.doc.activeElement;
    const restoreFocus = this.list.contains(focused);
    const changing = [...this.panels].filter(([name, panel]) => items.get(name)?.kind !== panel.kind);
    if (changing.some(([, panel]) => this.frame.discussions?.closeIn(panel.root) === false)) return false;
    for (const [name, panel] of changing) {
      if (panel.root.contains(this.frame.card.cardOpener)) this.frame.card.closeCard(false);
      this.frame.closeNameIn(panel.root);
      panel.sentences?.dispose();
      panel.deadline.clear();
      panel.root.remove();
      this.panels.delete(name);
    }
    const panels = new Map();
    for (const [name, { kind }] of items) {
      let panel = this.panels.get(name);
      if (!panel) {
        const root = this.home.node('section', 'research-home-section');
        root.dataset.section = name;
        root.tabIndex = -1;
        const body = this.home.node('div');
        const status = this.home.node('p', 'knowledge-status research-home-load', 'Loading facts…');
        status.setAttribute('role', 'status');
        const more = this.home.button('More facts', () => this.moreFacts(panel));
        more.hidden = true;
        const deadline = new WikiCommentDeadline(this.frame, {
          home: true,
          current: () => this.home.active() && this.panels.get(name) === panel,
          pressHost: () => this.home.host,
          fallback: () => root,
        });
        root.append(body, status, more, deadline.root);
        panel = { name, kind, root, body, status, more, deadline, items: [], pages: 1 };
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
    return true;
  }

  discussionLabels() {
    const labels = new Map();
    for (const panel of this.panels.values()) {
      if (!panel.body.classList.contains('wiki-section-prose')) continue;
      for (const fact of panel.items) labels.set(fact.fact_id, fact.field ?? fact.subject);
    }
    return labels;
  }

  rememberDiscussionCount(ref, count, countedAt, unread) {
    const previous = this.discussionCounts.get(ref);
    if (!previous || countedAt >= previous.countedAt) this.discussionCounts.set(ref, { count, countedAt, unread });
  }

  async loadDiscussionCounts(read = null) {
    const pending = this.pendingDiscussionCounts;
    if (!pending || !this.home.active()) return;
    const reading = this.countRead = Symbol();
    const current = () => this.home.active() && reading === this.countRead && pending === this.pendingDiscussionCounts;
    try {
      const counted = await this.frame.refreshDiscussions(read, { sectionsOnly: true });
      if (current() && counted) {
        this.pendingDiscussionCounts = null;
        this.status.querySelector('[data-research-focus="home-sections:discussion-retry"]')?.remove();
      }
    } catch {
      if (current()) this.status.replaceChildren(this.home.button('Retry discussion counts',
        () => this.loadDiscussionCounts(), 'home-sections:discussion-retry'));
    }
  }

  paintPanelVisibility(panel) {
    const empty = !panel.items.length && !panel.chartProblem && !panel.controls?.snapshot?.().length;
    // Standalone prose can keep a structured section visible. Omit its empty
    // placeholder and idle Add task action without hiding a draft or retry.
    const input = panel.taskHost?.querySelector('.wiki-task-input');
    const editing = input && !input.hidden;
    if (panel.sentences) panel.body.hidden = empty;
    if (panel.taskHost) panel.taskHost.hidden = empty && !editing;
    panel.root.hidden = empty && !editing && !panel.cursor && !panel.hasSentences && !panel.status.textContent &&
      !panel.root.contains(this.frame.discussions?.active?.host ?? null);
    this.paintVisibility();
  }

  viewSentences(panel, current) {
    if (panel.sentences) return panel.sentences;
    const host = this.home.node('div', 'wiki-table-prose');
    panel.root.insertBefore(host, panel.body);
    panel.sentences = createSentences({
      host, page: this.page, section: panel.name, wiki: { id: this.home.wikiId },
      pressHold: this.frame.proposals?.pressHold,
      renderSentences: (prose, facts) => appendWikiSentences(this.frame, prose, facts),
      closeNames: () => this.frame.closeNameIn(host),
      visibilityChanged: visible => {
        if (!current()) return;
        panel.hasSentences = visible;
        this.paintPanelVisibility(panel);
      },
      selectFacts: facts => {
        const shown = new Set(this.links.answers);
        for (const row of panel.items) {
          // A record's identity can come from a field outside the visible columns.
          if (!row.cells) shown.add(row.fact_id);
          for (const cell of row.cells ?? []) for (const value of cell.values) shown.add(value.fact_id);
          for (const value of row.disputed ?? []) shown.add(value.fact_id);
        }
        return facts.filter(({ fact_id }) => {
          if (shown.has(fact_id)) return false;
          shown.add(fact_id);
          return true;
        });
      },
      readPage: (args, allowed) => this.frame.view('knowledge_page', args,
        this.home.abort.signal, () => current() && allowed(), 'background'),
      unavailable: () => this.clear(true),
    });
    return panel.sentences;
  }

  checklistControls(panel, renderer) {
    if (panel.controls || !renderer?.createControls || !this.frame.writing) return panel.controls;
    const host = this.home.node('div');
    panel.root.append(host);
    panel.taskHost = host;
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
    await this.loadPanelAndCounts(panel, panel.cursor);
  }

  async loadPanelAndCounts(panel, cursor) {
    await this.loadPanel(panel, null, cursor);
    await this.loadDiscussionCounts();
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
    const now = new Date();
    const today = !sentences && panel.kind === 'timeline'
      ? ((cursor ? panel.timelineDay : null) ?? Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) : null;
    const kindArgs = today !== null ? { timeline_day_ms: today }
      : !sentences && panel.kind === 'table' ? { prefer_list: true } : {};
    let settingChanged = false;
    const readPage = async (next, limit) => {
      const query = { ...args, ...kindArgs, ...(next ? { cursor: next } : {}), ...(limit ? { limit } : {}) };
      if (panel.name === questionSection) return { page: this.page, items: this.links.facts, next_cursor: null };
      const response = sentences ? await run('knowledge_page', query)
        : await this.frame.readSectionView(run, query, current);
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
      const chart = panel.kind === 'chart';
      const response = chart ? await this.frame.readChart(readPage, current, panel.pages, cursor) : await readPage(cursor);
      if (!current()) return;
      let items = cursor && !response.chartProblem ? [...panel.items, ...response.items] : response.items;
      let next = response.next_cursor;
      let pages = response.chartPages ?? (cursor ? panel.pages + 1 : 1);
      while (!chart && !cursor && next && pages < panel.pages) {
        const later = await readPage(next);
        if (!current()) return;
        items.push(...later.items);
        next = later.next_cursor;
        pages += 1;
      }
      items = unlinkedFindings(items, this.links.answers);
      const renderer = sentences ? null : await this.renderers[panel.kind]();
      if (current() && renderer?.beforeViewPaint) await renderer.beforeViewPaint(this.home.doc);
      if (!current() || !await this.frame.canPaintWikiList(this.home.host, current)) return;
      const controls = renderer && panel.kind === 'checklist' ? this.checklistControls(panel, renderer) : null;
      if (controls?.holding()) {
        panel.more.disabled = false;
        return;
      }
      const view = response.view;
      const snapshot = JSON.stringify([view, items, next, today, controls?.snapshot?.(), response.chartProblem]);
      const changed = snapshot !== panel.snapshot;
      if (changed) {
        const opener = panel.root.contains(this.frame.card.cardOpener) ? this.frame.card.cardOpener : null;
        const focused = this.home.doc.activeElement;
        const { factId, pageId, recordSubject } = panel.body.contains(focused) ? focused.dataset : {};
        if (renderer) renderer.renderView({
          host: panel.body, view, items, today, hasMore: Boolean(next), chartProblem: response.chartProblem,
          ...controls?.renderProps,
          openFact: (id, button, fields) => this.frame.card.showCard(id, button, false, null, { recordFields: fields }),
          openSource: (source, button) => this.frame.card.openSource(source, button),
          openPage: id => this.home.openPage(id),
          openOffer: id => this.frame.openPlacedOffer(args.page_id, panel.name, id),
          actorName: id => this.frame.card.actorName(id),
          addSources: (host, sources) => this.frame.card.addSources(host, sources),
          questionControls: today !== null ? fact => this.frame.questionAction(fact, true, this.page) : null,
        });
        else {
          if (!resetWikiProse(this.frame, panel.body, items, next, true)) {
            panel.more.disabled = false;
            return false;
          }
          panel.body.classList.add('wiki-section-prose');
          const facts = items.map(fact => {
            const discussion = this.discussionCounts.get(fact.fact_id);
            return { ...fact, message_count: discussion?.count, unread_count: discussion?.unread };
          });
          appendWikiSentences(this.frame, panel.body, facts, { inlineDiscussions: Boolean(this.frame.discussions) });
          if (this.frame.discussions) this.pendingDiscussionCounts = Symbol();
        }
        if (today !== null) this.frame.recoverQuestionActions(panel.body, true, this.page, panel.name);
        panel.snapshot = snapshot;
        if (opener?.dataset.recordSubject && !opener.isConnected) this.frame.card.closeCard(false);
        if (focused?.isConnected && panel.body.contains(focused) && this.home.doc.activeElement !== focused) {
          focused.focus({ preventScroll: true });
        } else if (factId || pageId || recordSubject) {
          const candidates = panel.body.querySelectorAll('[data-fact-id], [data-page-id], [data-record-subject]');
          [...candidates].find(control => control.dataset.factId === factId && control.dataset.pageId === pageId &&
            control.dataset.recordSubject === recordSubject && control.tagName === focused.tagName)
            ?.focus({ preventScroll: true });
        }
        this.frame.restoreFactOpener(panel.root, opener);
      }
      panel.pages = pages;
      panel.items = items;
      panel.cursor = next;
      panel.timelineDay = today;
      panel.status.textContent = '';
      panel.more.hidden = !panel.cursor;
      panel.more.disabled = false;
      panel.more.textContent = sentences ? 'More facts' : 'More rows';
      const prose = renderer && this.viewSentences(panel, mounted);
      const opener = prose && panel.root.contains(this.frame.card.cardOpener) ? this.frame.card.cardOpener : null;
      panel.chartProblem = response.chartProblem;
      const sectionFacts = prose?.update(response, Boolean(cursor), read);
      if (!cursor) void panel.deadline.load(args, sentences ? response : sectionFacts);
      if (prose) {
        await sectionFacts;
        if (!current()) return;
        this.frame.restoreFactOpener(panel.root, opener);
      }
      this.paintPanelVisibility(panel);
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
      panel.root.hidden = false;
      this.paintVisibility();
      panel.status.replaceChildren(this.home.button('Retry section', () => settingChanged
        ? this.load(this.page.id) : this.loadPanelAndCounts(panel, cursor)));
    }
  }
}
