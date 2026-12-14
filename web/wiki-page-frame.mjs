import { showDossierUndo } from './dossier-undo-notice.mjs';
import { dismissPopoverOnPress } from './dismiss.mjs';
import { WikiKeeper } from './wiki-keeper.mjs';
import { wikiInitials } from './wiki-page-name.mjs';
import { showWikiKeeps } from './wiki-keeps.mjs';
import { WikiQuestionRow } from './wiki-question-row.mjs';
import { wikiReceipt } from './wiki-receipt.mjs';

import { WikiFactCard } from './wiki-fact-card.mjs';
import { WikiDiscussions } from './wiki-discussions.mjs';

const firstKinds = ['people', 'pets', 'places', 'things', 'projects', 'organizations', 'money'];
const kinds = {
  person: 'people', pet: 'pets', place: 'places', thing: 'things', project: 'projects',
  organization: 'organizations', organisation: 'organizations', organisations: 'organizations',
};
const day = 24 * 60 * 60 * 1000;
const styles = new WeakMap();
const sharedPageTellHint = 'Tell is unavailable for pages from another topic.';
const viewRenderers = {
  checklist: () => import('./wiki-checklist-view.mjs'),
  timeline: () => import('./wiki-timeline-view.mjs'),
};
const escapePattern = words => words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

export class WikiPageFrame {
  constructor({ host, wiki, read, current, back, factCard, writing, openWiki, proposals, discussion, research }) {
    Object.assign(this, { host, wiki, read, current, back, writing, openWiki, proposals, research });
    this.doc = host.ownerDocument;
    this.contents = new Map();
    this.questionRows = new Map();
    this.pageId = null;
    this.abort = new AbortController();
    if (proposals) {
      const binding = proposals.envelope({ expected: {} });
      this.proposalKey = JSON.stringify(['wiki-proposed', binding.instance_id, binding.expected.authority, wiki.id]);
      this.suggestionKey = this.proposalKey + ':suggestion';
    }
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
    this.proposed = this.button('✦ Proposed', () => this.openProposed(), 'wiki-proposed');
    this.proposed.hidden = true;
    const newPage = this.button('＋ New page', writing && (() => this.newPage()));
    this.newPageButton = newPage;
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
    this.keeper = new WikiKeeper({
      doc: this.doc, writing, wiki,
      readSetup: () => this.view('knowledge_wiki_setup', { topic_id: this.wiki.topic_id }),
      readKeeper: () => this.view('knowledge_wiki', { wiki_id: this.wiki.id }),
      current: () => this.active(), refresh: () => this.loadContents(),
    });
    const cardHost = this.node('dialog', 'wiki-fact-card-host');
    cardHost.setAttribute('aria-label', 'Fact card');
    this.discussions = discussion ? new WikiDiscussions(this, discussion) : null;
    const layout = new WikiFactCard(cardHost, this.pageBody, restore => this.card.closeCard(restore));
    this.card = factCard(cardHost, () => this.active(), layout);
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

  async newPage(name = '', opener = this.newPageButton) {
    if (this.newPageSheet || this.openingNewPage || !this.active()) return;
    this.openingNewPage = true;
    this.newPageButton.disabled = true;
    try {
      const { WikiNewPage, loadWikiNewPageStyle } = await import('./wiki-new-page.mjs');
      if (!this.active()) return;
      await loadWikiNewPageStyle(this.doc);
      if (!this.active()) return;
      const sheet = new WikiNewPage({
        host: this.host, opener, fallbackOpener: this.newPageButton, wiki: this.wiki, ...this.writing,
        read: this.view.bind(this), openExisting: page => this.openExistingPage(page),
        closed: () => { this.newPageSheet = null; },
        made: (page, operation) => this.pageMade(page, operation, wikiReceipt),
      });
      this.newPageSheet = sheet;
      this.newPageButton.disabled = false;
      await sheet.show(name);
    } catch (error) {
      this.newPageSheet?.dispose();
      if (this.active()) this.contentsStatus.textContent = error.message || 'Couldn’t open the New page sheet.';
    } finally {
      this.openingNewPage = false;
      if (this.active()) this.newPageButton.disabled = false;
    }
  }

  async openExistingPage(page) {
    if (page.wiki_id === this.wiki.id) return this.openPage(page.id, true);
    if (!page.wiki_id && page.notes_page_id) {
      return this.card.openSource({ kind: 'page', ref: page.notes_page_id }, this.newPageButton);
    }
    try {
      const result = await this.view('knowledge_wiki', { wiki_id: page.wiki_id });
      if (this.active()) await this.openWiki(result.wiki, page.id);
    } catch (error) {
      if (this.active()) this.contentsStatus.textContent = error.message || 'Couldn’t open the existing page.';
    }
  }

  async pageMade(page, operation, confirm) {
    if (!this.active()) return;
    const { envelope } = this.writing;
    const request = envelope({ operation_id: crypto.randomUUID(), kind: 'knowledge.wiki_page_create_undo',
      target: { wiki_id: this.wiki.id, operation_id: operation }, expected: {}, args: {} });
    this.offerUndo('Made page “' + page.name + '”', page, request, confirm, async () => {
      if (this.pageId === page.page_id) this.openOverview();
      await this.loadContents();
    });
    const links = this.node('section', 'wiki-create-links');
    links.hidden = true;
    this.createdPage = { id: page.page_id, links, draftRevision: page.description_requested ? page.notes_revision : null };
    await Promise.all([this.openPage(page.page_id, true, null, 'Notes'), this.loadContents(),
      this.showCreateLinks(page, links, confirm)]);
  }

  offerUndo(words, page, request, confirm, refresh) {
    const operation = request.operation_id;
    this.undoOperation = operation;
    const { api } = this.writing;
    const undo = async () => {
      if (!this.active()) return;
      try {
        const result = await confirm(command => api.command(command), request);
        if (result?.page_id !== page.page_id ||
            (request.kind === 'knowledge.page_link_undo' &&
              (result.undo_of !== request.target.operation_id || result.linked !== false))) {
          throw Error('The undo could not be verified.');
        }
        if (!this.active()) return;
        await refresh();
      } catch (error) {
        if (!this.active()) return;
        if (this.undoOperation !== operation) {
          this.contentsStatus.textContent = 'Undo for “' + page.name + '” could not be confirmed. ' + error.message;
          return;
        }
        this.undoNotice = showDossierUndo(this.doc, error.message, error.recorded ? null : undo,
          undefined, 'Check Undo', { duration: 6000 });
      }
    };
    this.undoNotice?.();
    this.undoNotice = showDossierUndo(this.doc, words, undo, page.name, 'Undo', { duration: 6000 });
  }

  async showCreateLinks(page, host, confirm) {
    const { api, envelope, workspaceId } = this.writing;
    const active = () => this.active() && this.createdPage?.id === page.page_id;
    const status = this.node('p');
    status.setAttribute('role', 'status');
    const checkAgain = this.button('Check for mentions', () => this.showCreateLinks(page, host, confirm));
    try {
      const answer = await this.view('knowledge_page_duplicates', {
        workspace_id: workspaceId, wiki_id: this.wiki.id, name: page.name,
      }, this.abort.signal, active);
      if (!active()) return;
      const facts = answer.facts.map(({ fact_id, fact_revision }) => ({ fact_id, fact_revision }));
      host.hidden = !facts.length && !answer.partial;
      if (!facts.length) {
        status.textContent = 'The search for mentions could not finish.';
        host.replaceChildren(status, checkAgain);
        return;
      }
      const count = facts.length;
      const matches = count === 1 ? '1 fact that mentions ' : count + ' facts that mention ';
      const offer = 'Found ' + (answer.partial ? 'at least ' : '') + matches + page.name + '. Link ' +
        (count === 1 ? 'it' : 'them') + ' to this page?';
      const request = envelope({ operation_id: crypto.randomUUID(), kind: 'knowledge.page_link',
        target: { page_id: page.page_id }, expected: {}, args: { facts, linked: true } });
      const action = this.button('Link ' + count, async () => {
        if (!active()) return;
        action.disabled = true;
        status.textContent = 'Linking facts…';
        try {
          const result = await confirm(command => api.command(command), request);
          if (result?.page_id !== page.page_id || result.linked !== true || !Array.isArray(result.facts)) {
            throw Error('The links could not be verified.');
          }
          host.hidden = true;
          if (!this.active()) return;
          const changed = result.facts.length;
          if (!changed) return;
          const undo = envelope({ operation_id: crypto.randomUUID(), kind: 'knowledge.page_link_undo',
            target: { page_id: page.page_id, operation_id: request.operation_id }, expected: {}, args: {} });
          const label = 'Linked ' + changed + (changed === 1 ? ' fact to “' : ' facts to “') + page.name + '”';
          this.offerUndo(label, page, undo, confirm, () => this.refresh());
          await this.refresh();
        } catch (error) {
          if (!active()) return;
          status.textContent = ['REVISION_CONFLICT', 'FACT_STATE'].includes(error.code)
            ? 'Couldn’t link these facts because one of them changed.' : error.message;
          if (error.recorded) host.replaceChildren(status, checkAgain);
          else action.textContent = 'Check Link';
        } finally {
          action.disabled = false;
        }
      });
      status.textContent = offer;
      host.replaceChildren(status, action);
    } catch (error) {
      if (!active()) return;
      status.textContent = error.message || 'Couldn’t look for mentions.';
      host.hidden = false;
      host.replaceChildren(status, checkAgain);
    }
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
      const previous = this.wiki;
      this.wiki = result.wiki;
      this.keeper.update(result.wiki, result.topic_revision, result.can_manage);
      this.paintTell();
      if (!cursor) this.contents.clear();
      for (const page of result.items) this.contents.set(page.id, page);
      this.contentsCursor = result.next_cursor;
      const includesHome = [...this.contents.values()].some(page => this.isResearchHomePage(page));
      const pageCount = result.page_count - Number(includesHome);
      this.contentsCount.textContent = pageCount.toLocaleString();
      this.hasSuggestions = result.has_suggestions === true;
      if (this.proposalQueue) {
        this.proposalQueue.hasSuggestions = this.hasSuggestions;
        this.proposalQueue.keeperName = result.wiki.keeper_name;
        this.proposalQueue.wikiName = result.wiki.name;
      }
      this.setProposedCount(result.proposed_count, result.has_set_aside);
      this.paintOverviewKeeper?.(this.wiki.keeper?.name);
      if (!this.pageId && !this.proposalOpening && !this.pageBody.querySelector('.wiki-keeps[data-editing=true]') &&
          (!this.overviewDrawn || previous.name !== this.wiki.name ||
            this.overviewKeeps !== (this.wiki.keeps ?? ''))) {
        this.showOverview();
      }
      if (!this.searchBox.value.trim()) {
        this.contentsStatus.textContent = pageCount ? '' : 'No pages in this wiki yet.';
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
    const active = !this.proposalOpening && this.pageId === (page?.id ?? null);
    const button = this.button('', () => page ? this.openPage(page.id, true) : this.openOverview(), 'wiki-contents-row');
    const name = page?.name ?? this.wiki.name;
    const icon = this.node('span', 'wiki-avatar', wikiInitials(name));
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
      if (this.isResearchHomePage(page)) continue;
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
    this.closeResearchHome();
    this.keeper.closeMenu();
    this.closeProposed();
    this.pageOffer?.dispose();
    this.pageOffer = null;
    this.offerHost = null;
    this.offerDismissed = false;
    this.offerOpening = null;
    this.tellButton = null;
    this.tellHint = null;
    this.pageAbort?.abort();
    this.sectionAbort?.abort();
    this.clearSectionView();
    this.notesTab?.dispose();
    this.notesTab = null;
    this.discussions?.close();
    this.closeFact();
    this.clearQuestionRows();
    this.pageId = null;
  }

  clearQuestionRows() {
    for (const row of this.questionRows.values()) row.dispose();
    this.questionRows.clear();
  }

  setProposedCount(count, hasSetAside = this.hasSetAside) {
    this.proposedCount = count;
    this.hasSetAside = hasSetAside;
    const pending = this.proposals?.pendingActions;
    const pendingChange = pending?.has(this.proposalKey) || pending?.has(this.suggestionKey);
    this.proposed.hidden = !count && !hasSetAside && !this.hasSuggestions && !pendingChange && !this.proposalOpening;
    const label = count ? '✦ Proposed · ' + count.toLocaleString()
      : hasSetAside && !this.hasSuggestions ? 'Set-aside facts' : '✦ Proposed';
    if (this.proposed.textContent !== label) this.proposed.textContent = label;
  }

  closeProposed() {
    if (!this.proposalOpening) return;
    this.proposalOpening = null;
    this.proposalQueue?.dispose();
    this.proposalQueue = null;
    this.proposed.removeAttribute('aria-current');
    this.setProposedCount(this.proposedCount);
  }

  async openProposed({ tonight = false } = {}) {
    if (this.proposalOpening) {
      if (tonight) this.proposalQueue?.filter(true);
      return;
    }
    if (!this.proposals) return;
    const page = this.pageAbort;
    if (this.discussions && !await this.discussions.fold(false)) return;
    if (!this.active() || this.pageAbort !== page || this.proposalOpening) return;
    const showSetAside = !tonight && !this.proposedCount && !this.hasSuggestions && this.hasSetAside;
    this.closePage();
    const opening = this.proposalOpening = {};
    const current = () => this.active() && this.proposalOpening === opening;
    this.proposed.setAttribute('aria-current', 'page');
    this.paintContents();
    const status = this.node('p', 'knowledge-status', 'Opening Proposed…');
    status.setAttribute('role', 'status');
    this.pageBody.replaceChildren(status);
    try {
      const { WikiProposed } = await import('./wiki-proposed.mjs');
      if (!current()) return;
      this.proposalQueue = new WikiProposed({
        ...this.proposals, host: this.pageBody, wikiId: this.wiki.id, current, showSetAside,
        topicId: this.wiki.topic_id, pendingKey: this.proposalKey, suggestionKey: this.suggestionKey,
        read: this.read, wikiCurrent: () => this.active(),
        hasSuggestions: this.hasSuggestions, keeperName: this.wiki.keeper_name, wikiName: this.wiki.name,
        startWiki: this.proposals.startWiki && ((suggestion, opener) =>
          this.proposals.startWiki({ wikiId: this.wiki.id, suggestion, opener, current,
            failed: words => this.proposalQueue.notice(words),
            restoreFocus: () => {
              if (!current()) return;
              const focus = opener.isConnected && !opener.disabled ? opener : this.proposalQueue.heading;
              focus.focus({ preventScroll: true });
            },
            created: async wiki => {
              if (!current()) return;
              await this.refreshAfterProposalChange();
              if (!current()) return;
              showDossierUndo(this.doc, 'Created “' + wiki.name + '”', () => this.openWiki(wiki), undefined, 'Open');
            } })),
        countChanged: count => this.setProposedCount(count),
        changed: () => this.refreshAfterProposalChange(),
      });
      await this.proposalQueue.open();
    } catch (error) {
      if (!current()) return;
      this.closeProposed();
      status.textContent = error.message || 'Couldn’t open Proposed.';
      this.pageBody.replaceChildren(status, this.button('Retry Proposed', () => this.openProposed({ tonight })));
    }
  }

  async refreshAfterProposalChange() {
    if (!this.active()) return;
    try {
      await this.refresh();
    } catch {
      if (this.active()) {
        this.contentsStatus.replaceChildren(this.button('Retry Wiki update', () => this.refreshAfterProposalChange()));
      }
    }
  }

  refreshQuestionChange() {
    this.sectionSnapshot = null;
    return this.refreshAfterProposalChange();
  }

  closeFact() {
    this.closeName?.();
    this.card.dialog?.close();
    this.card.factMenu?.close(false);
    if (this.card.cardId) this.card.closeCard(false);
  }

  async openOverview() {
    if (this.discussions && !await this.discussions.fold(false)) return;
    if (!this.active()) return;
    this.closePage();
    this.showOverview();
    this.paintContents();
    this.pageBody.querySelector('h2')?.focus({ preventScroll: true });
  }

  showOverview() {
    this.overviewDrawn = true;
    this.overviewKeeps = this.wiki.keeps ?? '';
    this.paintOverviewKeeper = null;
    const heading = this.node('h2', 'wiki-page-title', this.wiki.name);
    heading.tabIndex = -1;
    const purpose = this.node('p', 'knowledge-small-caps', this.wiki.purpose === 'learns' ? 'Research wiki' : 'Wiki');
    this.pageBody.replaceChildren(purpose, heading);
    this.closeResearchHome();
    const learnerHome = this.wiki.purpose === 'learns' && this.research;
    if (this.wiki.purpose === 'keeps' && this.proposals) {
      const host = this.node('div', 'wiki-keeps');
      this.pageBody.append(host);
      queueMicrotask(() => {
        const current = () => this.active() && host.isConnected && !this.pageId && !this.proposalOpening;
        if (current()) {
          this.paintOverviewKeeper = showWikiKeeps(host, this.wiki, {
            ...this.proposals, read: this.view.bind(this), current,
            changed: keeps => { this.wiki.keeps = this.overviewKeeps = keeps; },
          });
        }
      });
    } else if (!learnerHome && this.wiki.keeps) this.pageBody.append(this.node('p', 'wiki-page-subtitle', this.wiki.keeps));
    this.pageBody.append(this.keeper.root);
    if (learnerHome) {
      this.pageBody.dataset.researchOverview = '';
      this.openResearchHome();
    }
  }

  closeResearchHome() {
    delete this.pageBody.dataset.researchOverview;
    this.researchOpening = null;
    this.researchHome?.dispose();
    this.researchHome = null;
  }

  openResearchHome() {
    const host = this.node('div', 'research-home');
    const opening = this.researchOpening = {};
    const current = () => this.active() && this.researchOpening === opening;
    const status = this.node('p', 'knowledge-status', 'Opening Research Home…');
    status.setAttribute('role', 'status');
    this.pageBody.append(host);
    host.append(status);
    opening.ready = this.mountResearchHome(host, status, current);
  }

  async mountResearchHome(host, status, current) {
    try {
      const { ResearchHome, loadResearchHomeStyle } = await import('./wiki-research-home.mjs');
      if (!current()) return;
      await loadResearchHomeStyle(this.doc);
      if (!current()) return;
      this.researchHome = new ResearchHome({
        ...this.research, host, wikiId: this.wiki.id, read: this.read, current,
        openPage: id => this.openPage(id, true),
        refreshContents: () => this.active() ? this.loadContents() : null,
      });
      await this.researchHome.load();
    } catch {
      if (current()) {
        const retry = this.button('Retry Research Home', () => {
          host.remove();
          this.openResearchHome();
        });
        status.replaceChildren(retry);
      }
    }
  }

  isResearchHomePage(page) {
    return this.research && this.wiki.purpose === 'learns' && page?.position === 0 && page.kind === 'home';
  }

  async focusResearchOverview(focus, read) {
    const alreadyOpening = Boolean(this.researchOpening);
    if (!alreadyOpening) await this.openOverview();
    const opening = this.researchOpening;
    if (!opening) return;
    const current = () => this.active() && this.researchOpening === opening;
    await opening?.ready;
    if (!current()) return;
    if (alreadyOpening) await this.researchHome?.load(read);
    if (current() && focus) this.pageBody.querySelector('h2')?.focus({ preventScroll: true });
  }

  async openPage(id, focus = false, read = null, initialSection = null) {
    if (this.discussions && !await this.discussions.fold(false)) return;
    if (!this.active()) return;
    if (initialSection === null &&
        (this.isResearchHomePage(this.contents.get(id)) || this.researchHome?.homePageId === id)) {
      return this.focusResearchOverview(focus, read);
    }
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
      if (initialSection === null && this.research && this.wiki.purpose === 'learns' &&
          answer.page.kind === 'home' && !this.contents.has(id)) {
        const home = await (read ? read('knowledge_research', { wiki_id: this.wiki.id })
          : this.view('knowledge_research', { wiki_id: this.wiki.id }, controller.signal, current));
        if (!current()) return;
        if (home.wiki_id === this.wiki.id && home.home_page_id === id) {
          return this.focusResearchOverview(focus, read);
        }
      }
      this.page = answer.page;
      this.sections = answer.items.map(section => section.name);
      this.sectionCursor = answer.next_cursor;
      if (initialSection && !this.sections.includes(initialSection)) this.sections.push(initialSection);
      this.section = initialSection ?? this.sections.find(name => name !== 'Notes') ?? 'Notes';
      this.paintPage();
      if (focus) this.pageBody.querySelector('h2').focus({ preventScroll: true });
      await Promise.all([this.loadSection(null, read), this.refreshOffer()]);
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
    const page = this.page;
    const keepNotes = this.section === 'Notes' && this.notesTab && this.notesTab.page.notes_page_id === page.notes_page_id;
    // Keep the Notes renderer with its retained rows and paging control during refresh.
    if (!keepNotes) this.clearSectionView();
    else if (this.sectionView) this.sectionView.page = page;
    const header = this.node('header', 'wiki-page-header');
    header.toggleAttribute('data-long-title', [...page.name].length > 48);
    const avatar = this.node('span', 'wiki-avatar wiki-page-avatar', wikiInitials(page.name));
    avatar.setAttribute('aria-hidden', 'true');
    const title = this.node('h2', 'wiki-page-title', page.name);
    title.tabIndex = -1;
    const kind = this.node('p', 'knowledge-small-caps', page.kind);
    const words = this.node('div', 'wiki-page-name');
    words.append(kind, title);
    if (page.topic_title) words.append(this.node('p', 'wiki-page-subtitle', page.topic_title));
    header.append(avatar, words);
    const actions = this.node('div', 'wiki-page-actions');
    this.tellButton = this.button('', () => this.tellArchivist(page, { opener: this.tellButton }), 'knowledge-outline wiki-tell');
    this.tellHint = this.node('small', 'wiki-keeper-hint', 'No one keeps this wiki yet');
    this.tellHint.id = 'wiki-keeper-hint';
    this.paintTell();
    const telling = this.node('div', 'wiki-tell-action');
    telling.append(this.tellButton, this.tellHint);
    actions.append(telling);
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
    if (!keepNotes) this.sectionList = this.node('section', 'wiki-section-facts');
    this.sectionList.id = 'wiki-section-facts';
    this.sectionList.setAttribute('role', 'tabpanel');
    this.offerHost ??= this.node('div', 'wiki-page-offers');
    if (!this.pageOffer) this.offerHost.hidden = true;
    if (keepNotes) {
      this.sectionList.previousElementSibling.replaceWith(this.tabs);
      this.pageBody.firstElementChild.replaceWith(header);
    } else this.pageBody.replaceChildren(header, this.offerHost, this.tabs, this.sectionList);
    if (page.id === this.wiki.home_page_id) header.after(this.keeper.root);
    this.setFields(this.fieldMode);
    this.paintTabs();
    void this.paintPhoto(page, avatar);
  }

  canTellArchivist(page = this.page) {
    const keeper = this.wiki.keeper;
    return Boolean(page?.topic_id === this.wiki.topic_id && keeper &&
      this.writing?.tell && keeper.id !== this.writing.bootstrap.actor);
  }

  paintTell() {
    const available = this.canTellArchivist();
    this.sectionView?.setTellAvailable(available, this.wiki.keeper?.name);
    if (!this.tellButton || !this.page) return;
    const keeper = this.wiki.keeper;
    const button = this.tellButton;
    const shared = this.page.topic_id !== this.wiki.topic_id;
    const label = '✦ Tell ' + (keeper?.name ?? 'keeper') + ' about ' + this.page.name + '…';
    // Rewriting the words under a held press loses it in Safari.
    if (button.textContent !== label) button.textContent = label;
    const hint = shared ? sharedPageTellHint : !keeper ? 'No one keeps this wiki yet' : '';
    button.disabled = !available;
    if (this.tellHint.textContent !== hint) this.tellHint.textContent = hint;
    button.title = hint || label;
    this.tellHint.hidden = !hint;
    if (!hint) button.removeAttribute('aria-describedby');
    else button.setAttribute('aria-describedby', this.tellHint.id);
  }

  tellArchivist(page, options = {}) {
    if (this.active() && this.pageId === page.id && this.canTellArchivist(page)) this.writing.tell(this.wiki, page, options);
  }

  async refreshOffer() {
    const host = this.offerHost, pageId = this.pageId;
    if (!this.proposals || !host || this.offerDismissed) return;
    if (this.pageOffer) return this.pageOffer.refresh();
    const pendingKey = JSON.stringify([this.proposalKey, pageId]);
    if ((!this.proposedCount && !this.proposals.pendingActions.has(pendingKey)) || this.offerOpening) return;
    const opening = this.offerOpening = {};
    const current = () => this.active() && this.offerHost === host && !this.offerDismissed;
    try {
      const { WikiProposed } = await import('./wiki-proposed.mjs');
      if (!current()) return;
      const keeper = this.wiki.keeper;
      const offer = new WikiProposed({
        ...this.proposals, host, wikiId: this.wiki.id, topicId: this.wiki.topic_id, current,
        offerPage: pageId, keeperName: keeper?.name,
        pendingKey,
        read: this.read, wikiCurrent: () => this.active(),
        countChanged: () => {},
        changed: () => this.refreshAfterProposalChange(),
        notNow: () => {
          this.offerDismissed = true;
          host.hidden = true;
          this.pageOffer?.dispose();
          this.pageOffer = null;
          this.tellButton?.focus({ preventScroll: true });
        },
      });
      this.pageOffer = offer;
      await offer.open();
    } catch {
      if (current()) this.contentsStatus.replaceChildren(this.button('Retry Wiki offer', () => this.refreshOffer()));
    } finally {
      if (this.offerOpening === opening) this.offerOpening = null;
    }
  }

  async paintPhoto(page, avatar) {
    if (!page.photo_ref || !page.notes_page_id || !this.writing) return;
    const signal = this.pageAbort.signal;
    const current = () => this.active() && !signal.aborted && avatar.isConnected;
    try {
      const source_ref = { kind: 'memory', id: page.notes_page_id, revision: 1 };
      const note = await this.view('source', { source_ref }, signal, current);
      const attachment = note.attachments?.find(entry => entry.id === page.photo_ref && entry.inline && !entry.removal);
      if (!current() || !attachment || note.source_ref?.id !== page.notes_page_id) return;
      const media = await this.writing.api.media(this.writing.bootstrap.instance_id, attachment, source_ref, { signal });
      if (!current()) return;
      if (this.photoUrl) URL.revokeObjectURL(this.photoUrl);
      this.photoUrl = URL.createObjectURL(media.blob);
      const picture = this.node('img');
      picture.src = this.photoUrl;
      picture.alt = '';
      avatar.replaceChildren(picture);
    } catch {
      // A removed or unavailable photo leaves the page's initials visible.
    }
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

  async chooseSection(name, focus) {
    if (name !== this.section) {
      if (this.discussions && !await this.discussions.fold(false)) return;
      if (!this.active()) return;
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
    if (this.discussions?.canLeave() === false) return;
    const changed = this.fieldMode !== fields;
    this.fieldMode = fields;
    this.readMode.setAttribute('aria-pressed', String(!fields));
    this.fieldsMode.setAttribute('aria-pressed', String(fields));
    this.sectionList.toggleAttribute('data-fields', fields);
    this.closeFact();
    if (changed && this.sectionsWithViews.has(this.section)) this.loadSection();
  }

  clearSectionView() {
    this.sectionView?.dispose();
    this.sectionView = null;
  }

  async loadConfiguredSection({ page, section, list, cursor, read, current, status }) {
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
        this.sectionView.section !== section || this.sectionView.host !== list ||
        this.sectionView.view?.kind !== answer.view.kind)) {
      this.clearSectionView();
    }
    if (!this.sectionView) {
      const [{ WikiSectionView }, { renderView, createControls }] = await Promise.all([import('./wiki-section-view.mjs'), renderer()]);
      if (!current() || this.discussions?.closeIn(list) === false) return true;
      this.sectionSnapshot = null;
      this.sectionView = new WikiSectionView({
        host: list, render: renderView, page, section, card: this.card,
        tellArchivist: this.tellArchivist.bind(this), canTellArchivist: this.canTellArchivist(page),
        keeperName: this.wiki.keeper?.name,
        tellUnavailable: page.topic_id !== this.wiki.topic_id ? sharedPageTellHint : null,
        more: next => this.loadSection(next),
        refresh: () => this.loadSection(null, this.view.bind(this)),
        controls: createControls && (host => createControls({
          host, page, section, actorName: this.card.actorName, writing: this.writing, ...this.proposals,
          current: () => this.active() && host.isConnected,
          refresh: () => this.refreshAfterProposalChange(),
        })),
      });
    }
    status.remove();
    this.sectionView.page = page;
    this.sectionView.update(answer, Boolean(cursor));
    return true;
  }

  factWords(fact, className) {
    const names = this.writing && fact.names?.filter(name => !name.page_id);
    const button = this.card.factButton(fact);
    button.classList.add(className);
    if (!names?.length) return button;
    const byName = new Map(names.map(({ name }) => [name.toLowerCase(), name]));
    const pattern = [...byName.keys()].sort((a, b) => b.length - a.length).map(escapePattern).join('|');
    const matches = [...fact.words.matchAll(new RegExp('(?<![\\p{L}\\p{M}\\p{N}])(?:' + pattern +
      ')(?![\\p{L}\\p{M}\\p{N}])', 'giu'))];
    if (!matches.length) return button;
    const line = this.node('span', 'wiki-fact-words ' + className);
    const parts = [];
    let start = 0;
    for (const match of matches) {
      parts.push(fact.words.slice(start, match.index));
      const name = byName.get(match[0].toLowerCase()) ?? match[0];
      const anchor = this.node('span', 'wiki-fact-name-anchor');
      const trigger = this.button(match[0], () => this.openName(name, anchor, trigger), 'wiki-fact-name');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-haspopup', 'dialog');
      anchor.append(trigger);
      parts.push(anchor);
      start = match.index + match[0].length;
    }
    parts.push(fact.words.slice(start));
    const factLabel = parts.findIndex(part => typeof part === 'string' && /[\p{L}\p{N}]/u.test(part));
    button.textContent = factLabel < 0 ? 'View fact' : parts[factLabel];
    button.setAttribute('aria-label', 'View fact: ' + fact.words);
    if (factLabel >= 0) parts[factLabel] = button;
    else parts.push(' ', button);
    line.append(...parts);
    line.onclick = event => {
      if (event.target === line) button.click();
    };
    return line;
  }

  async openName(name, anchor, trigger) {
    const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
    this.closeName?.();
    if (wasOpen) return;
    const popup = this.node('div', 'wiki-fact-name-popover');
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-label', name);
    const status = this.node('span', '', 'Looking for a page…');
    status.setAttribute('role', 'status');
    popup.append(status);
    anchor.append(popup);
    trigger.setAttribute('aria-expanded', 'true');
    const read = new AbortController();
    const dismiss = dismissPopoverOnPress(this.doc, popup, target => anchor.contains(target), focus => close(focus));
    const close = this.closeName = (focus = false) => {
      read.abort();
      dismiss();
      popup.remove();
      trigger.setAttribute('aria-expanded', 'false');
      this.closeName = null;
      if (focus) trigger.focus({ preventScroll: true });
    };
    const current = () => this.active() && !read.signal.aborted && trigger.isConnected;
    // A name near the right edge opens its offer leftwards.
    const fit = () => {
      popup.style.insetInlineStart = '';
      const past = popup.getBoundingClientRect().right - this.pageBody.getBoundingClientRect().right + 8;
      if (past > 0) popup.style.insetInlineStart = -past + 'px';
    };
    fit();
    try {
      const { pages } = await this.view('knowledge_page_duplicates', {
        workspace_id: this.writing.workspaceId, wiki_id: this.wiki.id, name, prefix: true,
      }, read.signal, current);
      if (!current()) return;
      if (pages.length) {
        status.textContent = pages.length === 1 ? pages[0].name + ' already has a page' : 'Matching pages already exist';
        for (const match of pages.slice(0, 4)) {
          if (match.wiki_id || match.notes_page_id) popup.append(' ', this.button(pages.length === 1 ? 'Open ›' : match.name + ' ›',
            () => { close(); void this.openExistingPage(match); }));
        }
      } else {
        status.textContent = 'No page yet';
        popup.append(' · ', this.button('Make a page for ' + name, () => { close(); void this.newPage(name, trigger); }));
      }
      if (this.doc.activeElement === trigger) popup.querySelector('button')?.focus({ preventScroll: true });
    } catch (error) {
      if (current()) status.textContent = error.message || 'Couldn’t look for a page.';
    }
    if (popup.isConnected) fit();
  }

  async loadSection(cursor = null, read = null) {
    const refresh = Boolean(read);
    if (refresh && this.discussions?.unprotected) return;
    const cancelledMore = this.sectionPaging;
    this.sectionAbort?.abort();
    if (!refresh) this.closeFact();
    const controller = this.sectionAbort = new AbortController();
    this.sectionPaging = Boolean(cursor);
    const current = () => this.active() && !controller.signal.aborted;
    let list = this.sectionList;
    let placed = null;
    if (this.section === 'Notes') {
      if (!cursor) await this.loadNotes(list, read, current);
      if (!current() || !this.notesTab) return;
      placed = this.notesTab.placed;
      list = this.notesTab.placedList;
    } else {
      this.notesTab?.dispose();
      this.notesTab = null;
    }
    const clear = () => {
      this.discussions?.close();
      this.closeName?.();
      list.replaceChildren();
    };
    if (!cursor && !refresh) {
      this.clearSectionView();
      this.sectionSnapshot = null;
      this.sectionHasLaterPage = false;
      this.clearQuestionRows();
      clear();
    }
    const page = this.page, section = this.section;
    const discussionRefresh = this.discussionRefresh;
    const countedAt = this.discussions?.nextCountRead();
    const status = this.node('p', 'knowledge-status', 'Loading facts…');
    status.setAttribute('role', 'status');
    if (!refresh) {
      list.append(status);
      controller.signal.addEventListener('abort', () => status.remove(), { once: true });
    }
    try {
      const readSection = read ?? ((name, args) => this.view(name, args, controller.signal, current));
      const canPaint = () => current() && !(refresh && this.discussions?.unprotected);
      if ((!cursor || this.sectionView) &&
          await this.loadConfiguredSection({ page, section, list, cursor, read: readSection, current: canPaint, status })) {
        if (canPaint()) {
          if (placed) placed.hidden = false;
          if (refresh && this.card.cardSnapshot) await this.card.rereadCard(read);
        }
        return;
      }
      if (!current()) return;
      const args = { wiki_id: this.wiki.id, page_id: page.id, section, discussions: Boolean(this.discussions), ...(cursor ? { cursor } : {}) };
      const answer = await (read ? read('knowledge_page', args)
        : this.view('knowledge_page', args, controller.signal, current));
      if (!current()) return;
      if (answer.page.id !== page.id) throw Error('The facts belong to a different page.');
      let questionFocus;
      if (!cursor) {
        const snapshot = JSON.stringify([answer.items.map(({ thread_count, ...fact }) => fact), answer.next_cursor]);
        if (refresh && !cancelledMore && !this.sectionHasLaterPage && snapshot === this.sectionSnapshot) {
          for (const fact of answer.items) {
            this.updateFactDiscussion(fact, countedAt);
            if (fact.answer_options) this.questionRows.get(fact.fact_id)?.update(fact, false);
          }
          if (this.card.cardSnapshot) await this.card.rereadCard(read);
          return;
        }
        if (refresh && this.discussions?.unprotected) return;
        this.sectionSnapshot = snapshot;
        this.sectionHasLaterPage = false;
        if (refresh) {
          const focus = this.doc.activeElement;
          if (focus?.closest('.wiki-question-controls') && list.contains(focus)) questionFocus = focus;
          clear();
        }
      } else this.sectionHasLaterPage = true;
      status.remove();
      for (const fact of answer.items) {
        const duplicate = list.querySelector(`[data-fact-row="${CSS.escape(fact.fact_id)}"]`);
        if (duplicate) this.updateFactDiscussion(fact, countedAt);
        else list.append(this.paintFactRow(fact));
      }
      this.recoverQuestionActions(list);
      if (placed && !cursor) placed.hidden = !list.childElementCount;
      if (questionFocus?.isConnected) questionFocus.focus({ preventScroll: true });
      if (answer.next_cursor) {
        const more = this.button('More facts', () => { more.remove(); this.loadSection(answer.next_cursor); });
        list.append(more);
      } else if (!placed && !cursor && !answer.items.length && !list.childElementCount) {
        list.append(this.node('p', 'knowledge-status', 'No facts in this section.'));
      }
      if (this.discussions && discussionRefresh !== this.discussionRefresh && answer.items.length) {
        // A topic update can arrive before these rows are appended.
        this.discussions.controls.refreshCounts?.();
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
        if (placed) placed.hidden = false;
        status.replaceChildren(this.button('Retry facts', () => { status.remove(); this.loadSection(cursor); }));
      }
    } finally {
      if (current()) this.sectionPaging = false;
    }
  }

  async loadNotes(list, read, current) {
    const page = this.page;
    if (this.notesTab && this.notesTab.page.notes_page_id === page.notes_page_id && this.notesTab.host === list) {
      this.notesTab.page = page;
      await this.notesTab.update(read);
      return;
    }
    this.notesTab?.dispose();
    this.notesTab = null;
    const status = this.node('p', 'knowledge-status', 'Opening Notes…');
    status.setAttribute('role', 'status');
    list.replaceChildren(status);
    const pending = this.pageAbort;
    try {
      const { WikiNotesTab } = await import('./wiki-notes-tab.mjs');
      if (!current()) return;
      const active = () => this.active() && !pending.signal.aborted && this.section === 'Notes' && this.sectionList === list;
      const created = this.createdPage?.id === page.id ? this.createdPage : null;
      const notes = new WikiNotesTab({
        host: list, page, wiki: this.wiki, writing: this.writing, current: active,
        read: (name, args) => this.view(name, args, pending.signal, active), refresh: () => this.refresh(),
        createLinks: created?.links, draftRevision: created?.draftRevision,
      });
      this.notesTab = notes;
      await notes.open();
    } catch (error) {
      if (!current()) return;
      status.textContent = error.message || 'Couldn’t open Notes.';
      list.replaceChildren(status, this.button('Retry Notes', () => this.loadSection()));
    }
  }

  paintFactRow(fact) {
    const item = this.node('div', 'wiki-section-fact');
    const label = this.node('span', 'wiki-field-label knowledge-small-caps', fact.field ?? fact.subject);
    const button = this.factWords(fact, 'wiki-reading-fact');
    const value = this.factWords({ ...fact, words: fact.value ?? fact.words }, 'wiki-field-value');
    item.dataset.factRow = fact.fact_id;
    item.append(label, button, value);
    this.discussions?.attach(item, {
      kind: 'fact', ref: fact.fact_id, topicId: fact.topic_id, label: fact.field ?? fact.subject, count: fact.thread_count,
    });
    if (fact.answer_options && this.proposals) {
      let row = this.questionRows.get(fact.fact_id);
      if (!row) {
        row = new WikiQuestionRow(this, fact);
        this.questionRows.set(fact.fact_id, row);
      } else row.update(fact, false);
      item.append(row.root);
    }
    return item;
  }

  updateFactDiscussion(fact, countedAt) {
    if (!this.discussions) return;
    const button = this.factList().querySelector(`[data-subject="fact:${CSS.escape(fact.fact_id)}"]`);
    if (button) this.discussions.paintCount(button, fact.thread_count, fact.field ?? fact.subject, countedAt);
  }

  factList() {
    return this.notesTab?.placedList ?? this.sectionList;
  }

  async visitDiscussion(destination, subject) {
    await this.openPage(destination.page_id, false, null, destination.section);
    const pending = this.pageAbort;
    let cardRequest;
    const current = () => this.active() && this.pageAbort === pending && pending && !pending.signal.aborted &&
      this.pageId === destination.page_id && this.section === destination.section &&
      (!cardRequest || (this.card.cardRequest === cardRequest && this.card.cardId === destination.fact_id));
    if (!current() || !this.page || !this.discussions) return false;
    const ref = CSS.escape(destination.fact_id);
    const list = this.factList();
    let row = list.querySelector(`[data-fact-row="${ref}"]`);
    if (!row) {
      const { items } = await this.view('knowledge_page', {
        wiki_id: this.wiki.id, page_id: destination.page_id, section: destination.section,
        discussions: true, fact_id: destination.fact_id, limit: 1,
      }, pending.signal, current);
      if (!current() || items[0]?.fact_id !== destination.fact_id) return false;
      row = this.paintFactRow(items[0]);
      if (this.notesTab) this.notesTab.placed.hidden = false;
      list.prepend(row);
    }
    const host = subject.kind === 'file' ? this.card.card : row;
    if (subject.kind === 'file') {
      const value = row.querySelector(this.fieldMode ? 'button.wiki-field-value' : 'button.wiki-reading-fact');
      value.scrollIntoView({ block: 'nearest' });
      const opening = this.card.showCard(destination.fact_id, value);
      cardRequest = this.card.cardRequest;
      const fact = await opening;
      if (!current() || fact?.fact_id !== destination.fact_id) return false;
      if (!host.querySelector(`[data-subject="file:${CSS.escape(subject.ref)}"]`)) {
        const file = this.node('div', 'wiki-source-file');
        host.append(file);
        this.discussions.attach(file, subject);
      }
      await this.discussions.fileCountsReady();
    }
    const button = host.querySelector(`[data-subject="${subject.kind}:${CSS.escape(subject.ref)}"]`);
    if (!current() || !button || button.hidden) return false;
    await this.discussions.open(button.parentElement, button, subject);
    if (!current() || !button.isConnected || this.discussions.active?.button !== button) return false;
    button.scrollIntoView({ block: 'nearest' });
    button.focus({ preventScroll: true });
    return true;
  }

  recoverQuestionActions(list) {
    for (const { question, scope } of this.proposals?.pendingActions.values() ?? []) {
      if (scope?.wiki !== this.wiki.id || scope.page !== this.pageId) continue;
      if (!this.questionRows.has(question.fact_id)) {
        this.questionRows.set(question.fact_id, new WikiQuestionRow(this, question));
      }
    }
    for (const [id, row] of this.questionRows) {
      if (list.contains(row.root)) continue;
      if (row.hasWriting) {
        row.update(row.question, true);
        list.append(row.root);
      } else {
        row.dispose();
        this.questionRows.delete(id);
      }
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
    if (this.proposalQueue) return this.proposalQueue.refresh();
    if (!this.pageId) return this.researchHome?.load(read);
    if (!this.page || this.page.id !== this.pageId) return this.openPage(this.pageId, false, read);
    const pending = this.pageAbort;
    const request = this.pageRefresh = Symbol();
    const section = this.section;
    const current = () => this.active() && !pending.signal.aborted && this.pageRefresh === request;
    try {
      const args = { wiki_id: this.wiki.id, page_id: this.pageId };
      const first = await read('knowledge_wiki_sections', args);
      if (!current() || this.discussions?.unprotected) return;
      const sections = first.items.map(item => item.name);
      let cursor = first.next_cursor;
      for (let index = 1; cursor && index < this.sectionPages; index += 1) {
        const next = await read('knowledge_wiki_sections', { ...args, cursor });
        if (!current() || this.discussions?.unprotected) return;
        for (const item of next.items) if (!sections.includes(item.name)) sections.push(item.name);
        cursor = next.next_cursor;
      }
      const selected = this.section;
      if (cursor && selected !== 'Notes' && !sections.includes(selected)) sections.push(selected);
      const changed = JSON.stringify(first.page) !== JSON.stringify(this.page);
      const tabsChanged = JSON.stringify(sections) !== JSON.stringify(this.sections)
        || Boolean(cursor) !== Boolean(this.sectionCursor);
      this.page = first.page;
      this.sections = sections;
      this.sectionCursor = cursor;
      if (!sections.includes(this.section) && this.section !== 'Notes') {
        this.section = sections.find(name => name !== 'Notes') ?? 'Notes';
      }
      if (changed) { this.discussions?.close(); this.paintPage(); }
      else if (tabsChanged) this.paintTabs(this.tabs.contains(this.doc.activeElement));
      await this.refreshOffer();
      if (!current()) return;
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

  async refreshDiscussions(read) {
    if (!this.active() || !this.page || !this.discussions) return;
    const { page, section } = this;
    const list = this.factList();
    const request = this.discussionRefresh = Symbol();
    const current = () => this.active() && this.page === page && this.section === section &&
      this.factList() === list && this.discussionRefresh === request;
    const rows = new Map([...list.querySelectorAll('[data-fact-row]')].map(row => [row.dataset.factRow, row]));
    const refs = [...rows.keys()];
    const batchSize = this.discussions.countBatchSize;
    try {
      for (let start = 0; start < Math.max(1, refs.length); start += batchSize) {
        const countedAt = this.discussions.nextCountRead();
        const answer = await read('knowledge_page_discussion_counts', {
          wiki_id: this.wiki.id, page_id: page.id, refs: refs.slice(start, start + batchSize),
        });
        if (!current() || answer.page_id !== page.id) return;
        for (const [ref, count] of Object.entries(answer.counts)) {
          const row = rows.get(ref);
          if (!row || !list.contains(row)) continue;
          const button = row.querySelector('.wiki-discussion-button');
          if (button) this.discussions.paintCount(
            button, count, row.querySelector('.wiki-field-label').textContent, countedAt,
          );
        }
      }
      await this.discussions.refreshFileCounts();
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code !== 'FORBIDDEN') throw error;
      this.pageUnavailable();
    }
  }

  dispose() {
    this.abort.abort();
    this.keeper.dispose();
    this.notesTab?.dispose();
    this.newPageSheet?.dispose();
    this.undoNotice?.();
    if (this.photoUrl) URL.revokeObjectURL(this.photoUrl);
    this.closePage();
    this.contentsAbort?.abort();
    this.searchAbort?.abort();
    clearTimeout(this.searchTimer);
    this.pageAbort?.abort();
    this.sectionAbort?.abort();
    this.clearSectionView();
    this.discussions?.dispose();
    this.closeFact();
    this.clearQuestionRows();
    this.card.dispose();
    delete this.doc.body.dataset.topicWiki;
    this.host.replaceChildren();
  }
}
