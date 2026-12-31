import { styleUrl } from './page-modules.mjs';
import { replaceChanged } from './replace-changed.mjs';
import { finishPaint, finishUnpainted, loadTimedModule, timingCall } from './action-timing.mjs';
import { WikiHeaderActions } from './wiki-header-actions.mjs';
import { discussionMark, paintDiscussionMark, readDiscussionMarks, receiveDiscussionMarks } from './discussion-mark.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { dismissPopoverOnPress } from './dismiss.mjs';
import { WikiKeeper } from './wiki-keeper.mjs';
import { WikiPicture, findWikiPictureRow, markWikiPictureDestination } from './wiki-picture.mjs';
import { WikiCommentDeadline } from './wiki-comment-deadline.mjs';
import { WikiPageFooter } from './wiki-page-footer.mjs';
import { WikiPageAttachments } from './wiki-page-attachments.mjs';
import { WikiPageDocuments } from './wiki-page-documents.mjs';
import { photosSection, WikiPagePhotos } from './wiki-page-photos.mjs';
import { wikiInitials } from './wiki-page-name.mjs';
import { showWikiKeeps } from './wiki-keeps.mjs';
import { WikiQuestionRow } from './wiki-question-row.mjs';
import { placeWikiInlineOffers, refreshWikiInlineOffers } from './wiki-inline-offers.mjs';
import { wikiReceipt } from './wiki-receipt.mjs';
import { WikiSearch } from './wiki-search.mjs';
import { linkNode } from './links.mjs';
import { followPlainLink, routeHref, topicWikiTarget } from './topic-navigation.mjs';
import { paintWikiLinkNotice, readWikiLink } from './wiki-links.mjs';
import {
  appendWikiSectionFacts, appendWikiSentences, loadWikiPinnedFacts, resetWikiSectionFacts, revealWikiFieldFact,
  wikiFactNames,
} from './wiki-section-facts.mjs';

import { WikiFactCard } from './wiki-fact-card.mjs';
import { WikiDiscussions } from './wiki-discussions.mjs';
import { WikiFields } from './wiki-fields.mjs';
import { WikiFirstTabPreviews } from './wiki-first-tab-previews.mjs';

const firstKinds = ['people', 'pets', 'places', 'things', 'projects', 'organizations', 'money'];
const kinds = {
  person: 'people', pet: 'pets', place: 'places', thing: 'things', project: 'projects',
  organization: 'organizations', organisation: 'organizations', organisations: 'organizations',
};
const day = 24 * 60 * 60 * 1000;
const styles = new WeakMap();
const narrowContentsMedia = '(max-width: 760px)';
const compactContentsMedia = narrowContentsMedia + ', (pointer: coarse)';
const sharedPageTellHint = 'Tell is unavailable for pages from another topic.';
const viewRenderers = {
  checklist: () => import('./wiki-checklist-view.mjs'),
  timeline: () => import('./wiki-timeline-view.mjs'),
  table: () => import('./wiki-table-view.mjs'),
  chart: () => import('./wiki-chart-view.mjs'),
};

export function loadWikiFrameStyle(doc) {
  if (styles.has(doc)) return styles.get(doc);
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = styleUrl(doc, './wiki-page-frame.css', import.meta.url);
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

function projectPercentage(words) {
  // Keep grouped digits and ranges together so a trailing number cannot become a percentage on its own.
  const number = String.raw`[+−-]?(?:\d[\d.,]*(?:\p{Zs}+\d{3}[\d.,]*)*|\.\d+)`;
  const expression = new RegExp(
    String.raw`(?<![\d.,])(?:(${number})\s*(?:[‐‑‒–—−…-]|\b(?:to|through)\b)\s*)?(${number})\s*%`, 'giu',
  );
  const percentages = [...words.matchAll(expression)];
  if (percentages.length !== 1) return null;
  const [, rangeStart, amount] = percentages[0];
  if (rangeStart !== undefined) return null;
  const value = Number(amount.replace(/\p{Zs}/gu, '').replace('−', '-'));
  return value >= 0 && value <= 100 ? value : null;
}

export class WikiPageFrame {
  constructor({ host, wiki, read, current, back, factCard, writing, openWiki, proposals, discussion, research,
    beginTiming, openingTiming, beginWikiChoice, rememberPage, parentCurrent, onArchive, onRestore, initialOverview = true }) {
    Object.assign(this, { host, wiki, read, current, back, writing, openWiki, proposals, research, beginTiming,
      beginWikiChoice, rememberPage, parentCurrent, onArchive, onRestore });
    this.doc = host.ownerDocument;
    this.contents = new Map();
    this.frontContentsClosed = false;
    this.awaitingWikiDestination = !initialOverview;
    this.openingRecordsFront = initialOverview && wiki.purpose === 'keeps' &&
      this.doc.defaultView.matchMedia(narrowContentsMedia).matches;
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
    const contentsPanel = this.node('div', 'wiki-contents-panel');
    contentsPanel.id = 'wiki-contents-' + crypto.randomUUID();
    this.contentsCount = this.node('span', 'wiki-contents-count');
    this.contentsToggleCount = this.node('span', 'wiki-contents-toggle-count');
    this.contentsStatus = this.node('p', 'knowledge-status');
    this.contentsStatus.setAttribute('role', 'status');
    this.moreContents = this.button('More pages', () => this.loadContents(this.contentsCursor));
    this.moreContents.hidden = true;
    this.search = new WikiSearch(this);
    this.proposed = this.button('✦ Proposed', () => this.openProposed(), 'wiki-proposed');
    this.proposed.hidden = true;
    const newPage = this.button('＋', writing && (() => this.newPage()), 'wiki-control wiki-contents-new');
    // On a phone only ＋ shows. The words stay for a screen reader.
    newPage.append(this.node('span', 'wiki-contents-clipped', ' New page'));
    newPage.setAttribute('aria-label', 'New page');
    this.newPageButton = newPage;
    this.contentsToggle = this.button('', () => {
      const open = !this.rail.hasAttribute('data-contents-open');
      if (this.isRecordsOverview()) this.frontContentsClosed = !open;
      this.setContentsOpen(open);
    }, 'wiki-control wiki-contents-toggle');
    this.contentsToggle.setAttribute('aria-expanded', 'false');
    this.contentsToggle.setAttribute('aria-controls', contentsPanel.id);
    const caret = this.node('span', 'wiki-contents-caret', '⌄');
    caret.setAttribute('aria-hidden', 'true');
    this.contentsToggleProposed = this.node('span', 'wiki-contents-toggle-proposed');
    this.contentsToggleProposed.setAttribute('aria-hidden', 'true');
    this.contentsToggleProposed.hidden = true;
    this.contentsToggleProposedWords = this.node('span', 'wiki-contents-clipped');
    this.contentsToggleUnread = discussionMark(this.doc);
    this.contentsToggleUnread.classList.add('wiki-contents-toggle-unread');
    const contentsLabel = this.node('span', 'wiki-contents-toggle-label', 'Contents');
    contentsLabel.append(this.contentsToggleCount, caret);
    const contentsMarks = this.node('span', 'wiki-contents-toggle-marks');
    contentsMarks.append(this.contentsToggleProposed, this.contentsToggleProposedWords, this.contentsToggleUnread);
    this.contentsToggle.append(contentsLabel, ' ', contentsMarks);
    const top = this.node('div', 'wiki-contents-top');
    top.append(this.button('‹ Wikis', back, 'wiki-control wiki-contents-back'),
      this.contentsToggle, this.search.toggleButton);
    const actions = this.node('div', 'wiki-contents-actions');
    actions.append(newPage, this.proposed);
    const caption = this.node('div', 'wiki-contents-caption');
    this.contentsTitle = this.node('h2', 'knowledge-small-caps', 'Contents');
    caption.append(this.contentsTitle, this.contentsCount);
    contentsPanel.append(this.contentsList, this.moreContents, this.search.more);
    this.rail.append(top, this.search.fields, actions, caption, this.contentsStatus, contentsPanel);
    this.pageBody = this.node('div', 'wiki-page-body');
    this.firstTabPreviews = new WikiFirstTabPreviews(this, viewRenderers);
    this.keeper = new WikiKeeper({
      doc: this.doc, writing, wiki,
      readSetup: () => this.view('knowledge_wiki_setup', { topic_id: this.wiki.topic_id }),
      readKeeper: () => this.view('knowledge_wiki', { wiki_id: this.wiki.id }),
      current: () => this.active(), refresh: () => this.loadContents(),
    });
    this.headerActions = new WikiHeaderActions(this);
    const cardHost = this.node('dialog', 'wiki-fact-card-host');
    cardHost.setAttribute('aria-label', 'Fact card');
    this.discussions = discussion ? new WikiDiscussions(this, discussion) : null;
    const layout = new WikiFactCard(cardHost, this.pageBody, restore => this.card.closeCard(restore));
    this.card = factCard(cardHost, () => this.active(), layout);
    this.article.append(this.pageBody, cardHost);
    host.replaceChildren(this.article, this.rail);
    if (this.openingRecordsFront) {
      const opening = this.node('p', 'knowledge-status', 'Opening wiki…');
      opening.setAttribute('role', 'status');
      this.pageBody.append(opening);
    } else this.showOverview(openingTiming);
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

  get keeperName() { return this.wiki.keeper?.name ?? this.wiki.keeper_name; }

  view(name, args, signal = this.abort.signal, current = () => this.active(), readClass, timing) {
    return this.read(name, args, signal, current, readClass, timing);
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
        keeperName: this.keeperName,
        read: this.view.bind(this), openExisting: page => this.openExistingPage(page),
        reopen: async () => {
          const frame = this.active() ? this : await this.openWiki?.(this.wiki);
          await frame?.newPage();
          return frame?.newPageSheet?.dialog.open;
        },
        current: () => this.active() && this.newPageSheet === sheet,
        closed: () => { if (this.newPageSheet === sheet) this.newPageSheet = null; },
        made: (page, operation) => this.pageMade(page, operation, wikiReceipt),
      });
      this.newPageSheet = sheet;
      this.newPageButton.disabled = false;
      await sheet.show(name);
    } catch (error) {
      this.newPageSheet?.dispose();
      if (this.active()) this.paintContentsStatus(error.message || 'Couldn’t open the New page sheet.', true);
    } finally {
      this.openingNewPage = false;
      if (this.active()) this.newPageButton.disabled = false;
    }
  }

  async openExistingPage(page, { signal, current = () => this.active() } = {}) {
    try {
      if (page.wiki_id === this.wiki.id) return await this.openPage(page.id, true);
      if (!page.wiki_id && page.notes_page_id) {
        return await this.card.openSource({ kind: 'page', ref: page.notes_page_id }, this.newPageButton);
      }
      const result = await this.view('knowledge_wiki', { wiki_id: page.wiki_id }, signal, current);
      if (current()) await this.openWiki(result.wiki, page.id, current);
    } catch (error) {
      if (current()) this.paintContentsStatus(error.message || 'Couldn’t open the existing page.', true);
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
    const noticeOptions = { duration: 6000 };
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
        const message = error.code === 'REVISION_CONFLICT' && request.kind === 'knowledge.wiki_page_create_undo'
          ? 'This page is already in use, so it was kept.'
          : error.message;
        if (this.undoOperation !== operation) {
          this.paintContentsStatus(error.code === 'REVISION_CONFLICT' ? message
            : 'Undo for “' + page.name + '” could not be confirmed. ' + message, true);
          return;
        }
        this.undoNotice = showDossierUndo(this.doc, message, error.recorded ? null : undo,
          undefined, 'Check Undo', { ...noticeOptions, tone: 'trouble' });
      }
    };
    this.undoNotice?.();
    this.undoNotice = showDossierUndo(this.doc, words, undo, page.name, 'Undo', noticeOptions);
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

  async loadContents(cursor = null, read = null, timing) {
    this.contentsAbort?.abort();
    const controller = this.contentsAbort = new AbortController();
    const current = () => this.active() && !controller.signal.aborted;
    const args = { wiki_id: this.wiki.id, ...(cursor ? { cursor } : {}) };
    this.moreContents.disabled = true;
    if (!read && !this.search.query) this.paintContentsStatus('Loading Contents…');
    try {
      const result = await (read ? read('knowledge_wiki_contents', args)
        : this.view('knowledge_wiki_contents', args, controller.signal, current, undefined, timing));
      if (!current()) return;
      if (result.wiki.id !== this.wiki.id) throw Error('Contents belong to a different wiki.');
      if (!await this.canPaintContents(current)) return;
      const previous = this.wiki;
      this.wiki = result.wiki;
      this.keeper.update(result.wiki, result.topic_revision, result.can_manage);
      this.headerActions.manage(result.can_manage, result.topic_revision);
      this.discussions?.updateRecipient();
      this.researchHome?.paintKeeperStatus();
      this.newPageSheet?.setKeeperName(this.keeperName);
      this.notesTab?.setKeeperName(this.keeperName);
      this.paintTell();
      this.paintOverviewTell();
      if (previous.keeper?.id !== this.wiki.keeper?.id || previous.keeper?.name !== this.wiki.keeper?.name) {
        const view = this.sectionView;
        const home = this.researchHome;
        const timelineHost = view?.beforePaint ? view.host : home?.homeSections.host;
        if (timelineHost && this.questionRows.size) {
          if (view?.beforePaint) await view.beforePaint(this.doc);
          if (!await this.canPaintWikiList(timelineHost, current)) return;
          const sameSurface = this.sectionView === view && this.researchHome === home;
          if (sameSurface) for (const row of this.questionRows.values()) {
            if (row.timeline && timelineHost.contains(row.root)) row.update(row.question);
          }
        }
      }
      if (!cursor) this.contents.clear();
      for (const page of result.items) this.contents.set(page.id, page);
      this.contentsCursor = result.next_cursor;
      this.contentsUnread = receiveDiscussionMarks(this.contentsUnread, result,
        [...result.items.map(page => page.id), result.wiki.home_page_id]);
      this.paintDiscussionMarksAfterPress(this.rail, current, () => this.paintContentsToggleUnread());
      const includesHome = [...this.contents.values()].some(page => this.isResearchHomePage(page));
      const pageCount = result.page_count - Number(includesHome);
      this.pageCount = pageCount;
      this.paintCaption();
      this.hasSuggestions = result.has_suggestions === true;
      if (this.proposalQueue) {
        this.proposalQueue.hasSuggestions = this.hasSuggestions;
        this.proposalQueue.keeperName = result.wiki.keeper_name;
        this.proposalQueue.wikiName = result.wiki.name;
      }
      this.setProposedCount(result.proposed_count, result.has_set_aside);
      this.paintOverviewKeeper?.(this.wiki.keeper?.name);
      if (!this.pageId && !this.showingRun && !this.proposalOpening && !this.pageBody.querySelector('.wiki-keeps[data-editing=true]') &&
          (!this.overviewDrawn || previous.name !== this.wiki.name ||
            this.overviewKeeps !== (this.wiki.keeps ?? '')) &&
          await this.canPaintWikiList(this.pageBody, current) && !this.pageId && !this.showingRun && !this.proposalOpening &&
          !this.pageBody.querySelector('.wiki-keeps[data-editing=true]')) {
        if (this.researchOpening || this.headerActions.form) {
          const heading = this.pageBody.querySelector('.wiki-page-title');
          if (heading.textContent !== this.wiki.name) heading.textContent = this.wiki.name;
          this.overviewKeeps = this.wiki.keeps ?? '';
        } else this.showOverview();
      }
      if (!current()) return;
      this.search.toggleButton.disabled = false;
      if (!this.search.query) {
        this.paintContentsStatus(pageCount ? '' : 'No pages in this wiki yet.');
        this.paintContents();
      }
      if (!cursor && this.smallRecordsOverview() && !this.frontContentsClosed) this.setContentsOpen(true);
      this.finishOpeningRecordsFront();
      this.search.refresh();
      return true;
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        this.search.close();
        this.search.toggleButton.disabled = true;
        this.contents.clear();
        this.contentsCursor = null;
        this.contentsList.replaceChildren();
        this.contentsUnread = null;
        this.paintContentsToggleUnread();
        this.pageCount = null;
        this.paintCaption();
        this.closePage();
        this.setProposedCount(0, false);
        this.proposed.hidden = true;
        this.pageBody.replaceChildren();
        this.paintContentsStatus('This wiki is no longer available.', true);
      } else if (read) throw error;
      else {
        this.finishOpeningRecordsFront();
        this.paintContentsStatus(this.button('Retry Contents', () => this.loadContents(cursor)), true);
      }
    } finally {
      if (current()) this.paintMoreContents();
    }
  }

  compactContents() { return this.doc.defaultView.matchMedia(compactContentsMedia).matches; }

  isRecordsOverview() {
    return !this.awaitingWikiDestination && this.wiki.purpose === 'keeps' &&
      (this.openingRecordsFront || Boolean(this.pageBody.querySelector('.wiki-overview-header')));
  }

  smallRecordsOverview() {
    return this.isRecordsOverview() && this.pageCount != null && this.pageCount <= 8 &&
      this.doc.defaultView.matchMedia(narrowContentsMedia).matches;
  }

  finishOpeningRecordsFront() {
    if (!this.openingRecordsFront) return;
    this.openingRecordsFront = false;
    if (!this.overviewDrawn) this.showOverview();
    if (!this.newPageSheet) this.pageBody.querySelector('.wiki-page-title')?.focus({ preventScroll: true });
  }

  paintContentsStatus(content, recovery = false) {
    this.contentsStatus.toggleAttribute('data-recovery', recovery);
    this.contentsStatus.replaceChildren(content);
  }

  setContentsOpen(open) {
    this.rail.toggleAttribute('data-contents-open', open);
    this.contentsToggle.setAttribute('aria-expanded', String(open));
    if (!open && !this.search.fields.hidden) {
      this.search.close();
      this.paintContents();
    }
  }

  closePhoneContents() {
    if (!this.compactContents() || !this.rail.hasAttribute('data-contents-open')) return;
    this.contentsToggle.focus({ preventScroll: true });
    this.setContentsOpen(false);
  }

  async canPaintContents(current) {
    const pressHold = this.proposals?.pressHold;
    while (current() && pressHold) {
      const compact = this.compactContents();
      // A compact rail can move a pressed control in the rail or the page below it.
      const rail = compact ? this.rail : this.contentsList;
      if (!pressHold.within(rail) && !(compact && pressHold.within(this.pageBody))) break;
      await pressHold.over();
    }
    return current();
  }

  paintContentsToggleUnread() {
    const refs = new Set([...this.contents.keys(), this.wiki.home_page_id]);
    let unread = 0;
    for (const ref of refs) unread += this.contentsUnread?.counts[ref] ?? 0;
    paintDiscussionMark(this.contentsToggleUnread, unread);
  }

  // The list under this heading holds the Wiki's pages, or what a search found.
  paintCaption() {
    const searching = Boolean(this.search.query);
    const count = searching ? this.search.total : this.pageCount;
    this.contentsTitle.textContent = searching ? 'Results' : 'Contents';
    this.contentsTitle.parentElement.toggleAttribute('data-results', searching);
    this.contentsCount.textContent = count == null ? '' : count.toLocaleString();
    const contentsCount = this.pageCount == null ? '' : ' · ' + this.pageCount.toLocaleString();
    if (this.contentsToggleCount.textContent !== contentsCount) this.contentsToggleCount.textContent = contentsCount;
  }

  paintMoreContents() {
    this.moreContents.disabled = false;
    this.moreContents.hidden = !this.contentsCursor || Boolean(this.search.query);
  }

  contentsButton(page, discussion = true) {
    const active = !this.proposalOpening && (this.pageId === (page?.id ?? null) || !page && Boolean(this.homeAsPage));
    const button = this.node('a', 'wiki-contents-row');
    button.href = routeHref(topicWikiTarget(this.wiki.topic_id, this.wiki.id, page?.id));
    button.onclick = event => followPlainLink(event, () => page ? this.openPage(page.id, true) : this.openOverview());
    const name = page?.name ?? this.wiki.name;
    const icon = this.node('span', 'wiki-avatar', wikiInitials(name));
    icon.setAttribute('aria-hidden', 'true');
    const label = this.node('span', 'wiki-contents-name', name);
    button.dataset.pageKey = page?.id ?? '';
    button.append(icon, label);
    if (active) button.setAttribute('aria-current', 'page');
    if (page?.created_ms > Date.now() - day) button.append(this.node('span', 'wiki-new', 'New'));
    if (discussion && (page || this.wiki.purpose === 'learns')) {
      button.append(discussionMark(this.doc));
      this.paintContentsMark(button, page?.id ?? this.wiki.home_page_id);
    }
    if (page?.done_ms != null && categoryOf(page.kind) === 'projects') {
      button.append(this.node('span', 'wiki-done', '✓ done'));
    }
    return button;
  }

  paintContentsMark(button, id) {
    const mark = button.querySelector('.discussion-unread');
    if (!mark) return;
    const words = paintDiscussionMark(mark, this.contentsUnread?.counts[id]);
    const fresh = button.querySelector('.wiki-new');
    if (fresh) fresh.hidden = Boolean(words);
  }

  paintContents() {
    const groups = new Map();
    for (const page of this.contents.values()) {
      if (this.isResearchHomePage(page)) continue;
      const kind = categoryOf(page.kind);
      if (!groups.has(kind)) groups.set(kind, []);
      groups.get(kind).push(page);
    }
    const order = [...firstKinds.filter(kind => groups.has(kind)),
      ...[...groups.keys()].filter(kind => !firstKinds.includes(kind))];
    const rows = [this.contentsButton(null)];
    for (const kind of order) {
      const group = this.node('section', 'wiki-kind-group');
      group.setAttribute('aria-label', kind);
      group.append(this.node('h3', 'knowledge-small-caps', kind));
      for (const page of groups.get(kind)) group.append(this.contentsButton(page));
      rows.push(group);
    }
    this.paintContentsRows(rows);
    this.paintMoreContents();
  }

  paintContentsRows(rows) {
    const focused = this.doc.activeElement;
    const key = this.contentsList.contains(focused) ? focused.dataset.pageKey : undefined;
    if (replaceChanged(this.contentsList, rows) && key !== undefined) {
      [...this.contentsList.querySelectorAll('[data-page-key]')]
        .find(element => element.dataset.pageKey === key)?.focus({ preventScroll: true });
    }
  }

  closePage() {
    this.showingRun = false;
    this.openingRecordsFront = false;
    this.firstTabPreviews.clear();
    this.headerActions.reset();
    this.closeResearchHome();
    this.keeper.closeMenu();
    this.closeProposed();
    this.pageOffer?.dispose();
    this.pageOffer = null;
    this.pagePicture?.dispose();
    this.pagePicture = null;
    this.pagePhotos?.dispose();
    this.pagePhotos = null;
    this.attachments = null;
    this.offerHost = null;
    this.offerDismissed = false;
    this.offerOpening = null;
    this.tellButton = null;
    this.tellHint = null;
    this.tellAction = null;
    this.projectStatus = null;
    this.projectStatusRow = null;
    this.pageAbort?.abort();
    this.sectionAbort?.abort();
    this.clearSectionView();
    this.fieldTable?.dispose();
    this.fieldTable = null;
    this.commentDeadline?.clear();
    this.commentDeadline = null;
    this.footer = null;
    this.documents = null;
    this.notesTab?.dispose();
    this.notesTab = null;
    this.discussions?.close();
    this.closeFact();
    this.clearQuestionRows();
    this.pageId = null;
    this.deletedLink = null;
    this.concept = null;
    this.homeAsPage = null;
    this.pageOpening = null;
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
    const total = count ? count.toLocaleString() : '';
    const waiting = total ? '✦ ' + total : '';
    this.contentsToggleProposed.hidden = !waiting;
    if (this.contentsToggleProposed.textContent !== waiting) {
      this.contentsToggleProposed.textContent = waiting;
      this.contentsToggleProposedWords.textContent = total ? ' ' + total + ' proposed' : '';
    }
  }

  closeProposed() {
    if (!this.proposalOpening) return;
    this.proposalOpening = null;
    this.proposalQueue?.dispose();
    this.proposalQueue = null;
    this.proposed.removeAttribute('aria-current');
    this.setProposedCount(this.proposedCount);
  }

  async showRun(run, current) {
    if (this.discussions && !await this.discussions.fold(false)) return false;
    if (!this.active() || !current()) return false;
    this.search.cancelOpen();
    this.closePhoneContents();
    this.closePage();
    this.showingRun = true;
    this.search.close();
    this.paintContents();
    const heading = this.node('h2', 'wiki-page-title', this.wiki.name + ' · What changed');
    heading.tabIndex = -1;
    const when = new Date(run.at_ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    const totals = [run.page_count === 1 ? '1 page' : run.page_count + ' pages',
      run.facts === 1 ? '1 fact' : run.facts + ' facts', run.proposed + ' proposed'];
    this.pageBody.replaceChildren(heading, this.node('p', 'wiki-run-detail', when + ' · ' + totals.join(' · ')));
    if (run.pages?.length) {
      const list = this.node('ul', 'wiki-run-pages');
      for (const page of run.pages) {
        const entry = this.node('li');
        const link = this.node('a', 'words-link', page.name);
        link.href = routeHref(topicWikiTarget(this.wiki.topic_id, this.wiki.id, page.id));
        link.onclick = event => followPlainLink(event, () => this.openPage(page.id, true));
        entry.append(link, page.added ? ' · New page' : page.additions === 1 ? ' · 1 new fact' : ' · ' + page.additions + ' new facts');
        list.append(entry);
      }
      this.pageBody.append(list);
      if (run.more) this.pageBody.append(this.node('p', 'wiki-run-detail', 'Showing the first 50 pages.'));
    } else {
      this.pageBody.append(this.node('p', 'wiki-run-detail', run.pages
        ? 'No new pages or facts from this run are visible.' : 'This earlier review saved totals only.'));
    }
    const actions = this.node('div', 'wiki-run-actions');
    if (run.proposed && this.proposals) {
      actions.append(this.button('Review proposals', () => this.openProposed({ tonight: false })));
    }
    actions.append(this.button('Open the wiki', () => this.openOverview()));
    this.pageBody.append(actions);
    heading.focus();
    return true;
  }

  async openProposed({ tonight, focus = null } = {}) {
    this.search.cancelOpen();
    if (this.proposalOpening) {
      if (tonight != null) this.proposalQueue?.filter(tonight);
      return;
    }
    if (!this.proposals) return;
    const page = this.pageAbort;
    if (this.discussions && !await this.discussions.fold(false)) return;
    if (!this.active() || this.pageAbort !== page || this.proposalOpening) return;
    const showSetAside = tonight == null && !this.proposedCount && !this.hasSuggestions && this.hasSetAside;
    this.closePhoneContents();
    this.closePage();
    const opening = this.proposalOpening = {};
    const current = () => this.active() && this.proposalOpening === opening;
    this.proposed.setAttribute('aria-current', 'page');
    this.search.close();
    this.paintContents();
    const status = this.node('p', 'knowledge-status', 'Opening Proposed…');
    status.setAttribute('role', 'status');
    this.pageBody.replaceChildren(status);
    try {
      const { WikiProposed } = await import('./wiki-proposed.mjs');
      if (!current()) return;
      this.proposalQueue = new WikiProposed({
        ...this.proposals, host: this.pageBody, wikiId: this.wiki.id, current, showSetAside, tonight,
        topicId: this.wiki.topic_id, pendingKey: this.proposalKey, suggestionKey: this.suggestionKey,
        read: this.read, wikiCurrent: () => this.active(), focus,
        hasSuggestions: this.hasSuggestions, keeperName: this.wiki.keeper_name, wikiName: this.wiki.name,
        startWiki: this.proposals.startWiki && ((suggestion, opener) =>
          this.proposals.startWiki({ wikiId: this.wiki.id, topicId: this.wiki.topic_id,
            workspaceId: this.wiki.workspace_id, suggestion, opener, current,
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
              showDossierUndo(this.doc, 'Created “' + wiki.name + '”', () => this.openWiki(wiki), undefined, 'Open', { tone: 'done' });
            } })),
        countChanged: count => this.setProposedCount(count),
        changed: () => this.refreshAfterProposalChange(),
      });
      await this.proposalQueue.open();
    } catch (error) {
      if (!current()) return;
      this.closeProposed();
      status.textContent = error.message || 'Couldn’t open Proposed.';
      this.pageBody.replaceChildren(status, this.button('Retry Proposed', () => this.openProposed({ tonight, focus })));
    }
  }

  async refreshAfterProposalChange() {
    if (!this.active()) return;
    try {
      await this.refresh();
    } catch {
      if (this.active()) {
        this.paintContentsStatus(this.button('Retry Wiki update', () => this.refreshAfterProposalChange()), true);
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

  async openOverview(request = null, timing) {
    const explicit = request?.explicit ?? !request;
    const requested = request?.current ?? this.beginWikiChoice?.() ?? (() => true);
    if (!request?.retry) this.search.cancelOpen();
    if (this.discussions && !await this.discussions.fold(false)) return;
    if (!this.active() || !requested()) return false;
    this.closePage();
    this.awaitingWikiDestination = false;
    this.showOverview(timing);
    if (!request?.retry) {
      if (this.smallRecordsOverview() && !this.frontContentsClosed) {
        if (!this.search.fields.hidden) this.search.close();
        this.setContentsOpen(true);
      } else this.closePhoneContents();
    }
    if (!this.search.query) this.paintContents();
    this.pageBody.querySelector('.wiki-page-title')?.focus({ preventScroll: true });
    this.rememberPage?.(undefined, explicit);
    return true;
  }

  async showLinkNotice(pageId, requested) {
    if (this.discussions && !await this.discussions.fold(false)) return false;
    if (!this.active() || !requested()) return false;
    if (this.smallRecordsOverview()) this.closePhoneContents();
    this.closePage();
    this.page = null;
    this.pageId = this.deletedLink = pageId;
    this.overviewDrawn = false;
    if (!this.search.query) this.paintContents();
    paintWikiLinkNotice(this.pageBody, this.wiki.name, () => this.openOverview());
    return true;
  }

  paintOverviewTell() {
    const button = this.overviewTell, keeper = this.wiki.keeper;
    if (!button) return;
    button.hidden = !keeper || keeper.id === this.writing.bootstrap.actor ||
      this.writing.topicId !== this.wiki.topic_id;
    const words = keeper ? '✦ Tell ' + keeper.name + '…' : '';
    if (button.textContent !== words) button.textContent = words;
  }

  showOverview(timing) {
    this.overviewDrawn = true;
    this.overviewKeeps = this.wiki.keeps ?? '';
    this.paintOverviewKeeper = null;
    const learnerHome = this.wiki.purpose === 'learns' && this.research;
    const heading = this.node(learnerHome ? 'p' : 'h2', 'wiki-page-title', this.wiki.name);
    heading.tabIndex = -1;
    const purpose = this.node('p', 'knowledge-small-caps', this.wiki.purpose === 'learns' ? 'Research wiki' : 'Wiki');
    const header = this.node('header', 'wiki-overview-header');
    header.append(heading);
    if (this.writing?.tell) {
      this.overviewTell = this.button('', () => this.writing.tell(this.wiki, null, { opener: this.overviewTell }),
        'wiki-control wiki-tell wiki-overview-tell');
      header.append(this.overviewTell);
      this.paintOverviewTell();
    }
    this.pageBody.replaceChildren(purpose, header);
    this.headerActions.mount(header, header);
    this.closeResearchHome();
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
    if (learnerHome) {
      this.pageBody.dataset.researchOverview = '';
      this.keeper.setResearchOverview(true);
      this.openResearchHome(timing);
    } else this.pageBody.append(this.keeper.root);
  }

  closeResearchHome() {
    delete this.pageBody.dataset.researchOverview;
    this.keeper.setResearchOverview(false);
    this.researchOpening = null;
    if (this.researchHome) this.discussions?.closeIn(this.researchHome.host, true);
    this.researchHome?.dispose();
    this.researchHome = null;
  }

  openResearchHome(timing) {
    const host = this.node('div', 'research-home');
    const opening = this.researchOpening = {};
    const current = () => this.active() && this.researchOpening === opening;
    const status = this.node('p', 'knowledge-status', 'Opening Research Home…');
    status.setAttribute('role', 'status');
    this.pageBody.append(host);
    host.append(status);
    opening.ready = this.mountResearchHome(host, status, current, timing);
  }

  async mountResearchHome(host, status, current, timing) {
    try {
      const { ResearchHome } = await loadTimedModule(timing, async () => {
        const loaded = await import('./wiki-research-home.mjs');
        if (current()) await loaded.loadResearchHomeStyle(this.doc);
        return loaded;
      });
      if (!current()) return;
      this.researchHome = new ResearchHome({
        ...this.research, host, wikiId: this.wiki.id, read: this.read, current,
        keeper: this.keeper,
        openFact: (id, opener) => this.card.showCard(id, opener),
        discussions: this.discussions,
        canPaint: this.canPaintWikiList.bind(this),
        frame: this, renderers: viewRenderers,
        picture: options => new WikiPicture(this, options),
        openPage: id => this.openPage(id, true),
        openHomePage: id => this.openPage(id, true, null, null, true),
        refreshContents: () => this.active() ? this.loadContents() : null,
      });
      await this.researchHome.load(null, timing);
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

  async focusResearchOverview(focus, read, request, timing) {
    const alreadyOpening = Boolean(this.researchOpening);
    if (!alreadyOpening && !await this.openOverview(request, timing)) return;
    if (!request.current()) return;
    const opening = this.researchOpening;
    if (!opening) return;
    const current = () => request.current() && this.active() && this.researchOpening === opening;
    await opening?.ready;
    if (!current()) return;
    if (alreadyOpening) await this.researchHome?.load(read, timing);
    if (current() && focus) this.pageBody.querySelector('h2')?.focus({ preventScroll: true });
  }

  async reviewContested(questionId, current) {
    await this.focusResearchOverview(false, null, { current, explicit: false });
    if (!current()) return null;
    return this.researchHome?.reviewContested(questionId, current) ?? null;
  }

  // Research Home lists only its own groups. Its ordinary page holds the other facts and Notes.
  async openPage(id, focus = false, read = null, initialSection = null, asPage = this.homeAsPage === id, request = null, openingTiming) {
    const timing = openingTiming === undefined && !read ? timingCall(this, 'beginTiming', 'wiki_open') : openingTiming;
    try {
      return await this.openPageContent(id, focus, read, initialSection, asPage, request, timing);
    } finally { finishUnpainted(timing, 'wiki_content_dom'); }
  }

  async openPageContent(id, focus, read, initialSection, asPage, request, timing) {
    const explicit = request?.explicit ?? (!request && focus);
    const requested = request?.current ?? (explicit ? this.beginWikiChoice?.() : null) ?? (() => true);
    const choosingPage = focus && !request?.retry;
    if (choosingPage) this.search.cancelOpen();
    if (this.discussions && !await this.discussions.fold(false)) return;
    if (!this.active() || !requested()) return false;
    if (choosingPage) this.closePhoneContents();
    if (initialSection === null && !asPage &&
        (this.isResearchHomePage(this.contents.get(id)) || this.researchHome?.homePageId === id)) {
      return this.focusResearchOverview(focus, read, { current: requested, explicit, retry: request?.retry }, timing);
    }
    this.closePage();
    this.page = null;
    this.pageId = id;
    this.homeAsPage = asPage ? id : null;
    this.pageOpening = { focus, initialSection, asPage, request: { current: requested, explicit } };
    this.fieldMode = false;
    this.aboutLineOnly = false;
    this.sections = [];
    this.sectionUnread = null;
    this.sectionCursor = null;
    this.sectionPages = 1;
    const controller = this.pageAbort = new AbortController();
    const current = () => this.active() && !controller.signal.aborted;
    const opening = () => current() && requested();
    if (!this.search.query) this.paintContents();
    const status = this.node('p', 'knowledge-status', 'Opening page…');
    status.setAttribute('role', 'status');
    this.pageBody.replaceChildren(status);
    try {
      const args = {
        wiki_id: this.wiki.id, page_id: id, disputed: true, proposed: Boolean(this.proposals),
        preview_kinds: Object.keys(viewRenderers),
      };
      const answer = await (read ? read('knowledge_wiki_sections', args)
        : this.view('knowledge_wiki_sections', args, controller.signal, opening, undefined, timing));
      if (!opening()) return false;
      if (answer.page.id !== id) throw Error('The page belongs to a different selection.');
      if (initialSection === null && !asPage && this.research && this.wiki.purpose === 'learns' &&
          answer.page.kind === 'home' && !this.contents.has(id)) {
        const home = await (read ? read('knowledge_research', { wiki_id: this.wiki.id })
          : this.view('knowledge_research', { wiki_id: this.wiki.id }, controller.signal, opening, undefined, timing));
        if (!opening()) return false;
        if (home.wiki_id === this.wiki.id && home.home_page_id === id) {
          return this.focusResearchOverview(focus, read, { current: requested, explicit, retry: request?.retry }, timing);
        }
      }
      if (this.wiki.purpose === 'learns' && answer.page.kind === 'concept') {
        const concept = await import('./wiki-concept.mjs');
        if (!opening()) return false;
        this.concept = concept;
      }
      this.homeAsPage = asPage && this.isResearchHomePage(answer.page) ? id : null;
      this.page = answer.page;
      this.projectStatus = answer.project_status ?? null;
      this.sectionDetails = answer.items;
      this.sections = answer.items.map(section => section.name);
      this.aboutLineOnly = Boolean(answer.about_line_only);
      this.sectionUnread = receiveDiscussionMarks(this.sectionUnread, answer,
        [...this.sections, 'Notes', ...(this.aboutLineOnly ? ['About'] : [])]);
      this.sectionCursor = answer.next_cursor;
      if (initialSection && !this.sections.includes(initialSection)) this.sections.push(initialSection);
      this.section = initialSection ?? this.concept?.conceptSection('What it is', this.sections) ?? this.defaultSection();
      this.pagePicture = new WikiPicture(this, {
        current, fallback: () => this.pageBody.querySelector('h2'),
        refresh: () => this.refresh(), visit: target => this.visitPicture(target),
      });
      if (this.writing) this.attachments = new WikiPageAttachments(this, current, controller.signal);
      this.pagePhotos = new WikiPagePhotos(this, current, controller.signal);
      this.paintPage();
      this.pageOpening = null;
      this.rememberPage?.(id, explicit);
      if (focus) this.pageBody.querySelector('h2').focus({ preventScroll: true });
      await Promise.all([
        this.pagePicture.update(answer, id, current), this.loadSection(null, read, timing), this.refreshOffer(), this.footer.read(read),
        this.documents.read(read), this.pagePhotos.read(read),
      ]);
      return opening();
    } catch (error) {
      if (!opening()) return false;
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
    const keepSection = this.sectionList?.parentElement === this.pageBody &&
      (this.section !== 'Notes' || this.notesTab?.page.notes_page_id === page.notes_page_id);
    // A renderer's rows and paging control stay with the section list during refresh.
    if (!keepSection) {
      this.closeNameIn(this.pageBody);
      this.clearSectionView();
      this.sectionSnapshot = null;
    } else if (this.sectionView) this.sectionView.page = page;
    const header = this.node('header', 'wiki-page-header');
    header.toggleAttribute('data-long-title', [...page.name].length > 48);
    const avatar = this.node('span', 'wiki-avatar wiki-page-avatar', wikiInitials(page.name));
    avatar.setAttribute('aria-hidden', 'true');
    const title = this.node('h2', 'wiki-page-title', page.name);
    title.tabIndex = -1;
    const kind = this.node('p', 'knowledge-small-caps', page.kind);
    const words = this.node('div', 'wiki-page-name');
    words.append(kind, title);
    if (page.kind.trim().toLowerCase() === 'project') {
      const status = this.node('div', 'wiki-project-status');
      const button = this.button('', () => {
        if (this.projectStatus) this.card.showCard(this.projectStatus.fact_id, button);
      }, 'wiki-project-status-button');
      button.append(this.node('strong'), this.node('span'));
      const bar = this.node('div', 'wiki-project-progress');
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-label', 'Project progress');
      bar.append(this.node('span'));
      status.append(button, bar);
      this.projectStatusRow = status;
      this.paintProjectStatus();
    } else this.projectStatusRow = null;
    const headline = this.node('div', 'wiki-page-headline');
    headline.append(avatar, words);
    header.append(headline);
    const actions = this.node('div', 'wiki-page-actions');
    this.tellButton = this.button('', () => this.tellArchivist(page, { opener: this.tellButton }), 'knowledge-outline wiki-tell');
    this.tellHint = this.node('small', 'wiki-keeper-hint', 'No one keeps this wiki yet');
    this.tellHint.id = 'wiki-keeper-hint';
    this.tellAction = this.node('div', 'wiki-tell-action');
    this.paintTell();
    actions.append(this.tellAction);
    this.readMode = this.button('Read', () => this.setFields(false));
    this.fieldsMode = this.button('Fields', () => this.setFields(true));
    const modes = this.node('div', 'wiki-reading-modes');
    modes.setAttribute('role', 'group');
    modes.setAttribute('aria-label', 'Page view');
    modes.append(this.readMode, this.fieldsMode);
    actions.append(modes);
    header.append(actions);
    const editing = this.headerActions.form?.contains(this.doc.activeElement) ? this.doc.activeElement : null;
    const selection = editing?.selectionStart == null ? null : [editing.selectionStart, editing.selectionEnd];
    this.headerActions.mount(header, words, page);
    if (this.projectStatusRow) words.append(this.projectStatusRow);
    this.tabs = this.node('div', 'wiki-section-tabs');
    this.tabs.setAttribute('role', 'tablist');
    this.tabs.setAttribute('aria-label', 'Page sections');
    if (!keepSection) this.sectionList = this.node('section', 'wiki-section-facts');
    this.sectionList.id = 'wiki-section-facts';
    this.sectionList.setAttribute('role', 'tabpanel');
    this.offerHost ??= this.node('div', 'wiki-page-offers');
    if (!this.pageOffer) this.offerHost.hidden = true;
    if (!this.footer) {
      const signal = this.pageAbort.signal;
      this.footer = new WikiPageFooter(this, page, () => this.active() && !signal.aborted, signal);
      this.documents = new WikiPageDocuments(this, page, () => this.active() && !signal.aborted, signal);
    }
    if (!this.commentDeadline && this.wiki.purpose === 'learns') {
      const signal = this.pageAbort.signal;
      this.commentDeadline = new WikiCommentDeadline(this, {
        current: () => this.active() && !signal.aborted,
        pressHost: () => this.pageBody,
        fallback: () => this.tabs.querySelector('[aria-selected=true]'),
      });
    }
    const picture = this.pagePicture.root;
    const photos = this.pagePhotos;
    photos.mountHero(page, avatar, Boolean(page.photo_ref) &&
      ['places', 'things', 'projects'].includes(categoryOf(page.kind)));
    if (keepSection) {
      this.sectionList.previousElementSibling.replaceWith(this.tabs);
      this.pageBody.querySelector(':scope > .wiki-page-header').replaceWith(header);
    } else {
      // Keep the picture and its press in place when page metadata changes.
      for (const node of [...this.pageBody.children]) {
        if (node !== picture && node !== photos.banner && node !== photos.root) node.remove();
      }
      if (picture.parentElement !== this.pageBody) this.pageBody.append(picture);
      this.pageBody.append(photos.banner, header, this.offerHost, this.tabs, this.sectionList, photos.root);
      if (this.commentDeadline) this.pageBody.append(this.commentDeadline.root);
      this.pageBody.append(this.documents.root, this.footer.root);
    }
    if (editing?.isConnected) {
      editing.focus({ preventScroll: true });
      if (selection) editing.setSelectionRange(...selection);
    }
    if (page.id === this.wiki.home_page_id) header.after(this.keeper.root);
    this.setFields(this.fieldMode);
    this.paintTabs();
  }

  paintProjectStatus() {
    const row = this.projectStatusRow;
    if (!row) return;
    const status = this.projectStatus;
    row.hidden = !status?.words;
    if (row.hidden) return;
    const [button, bar] = row.children;
    button.dataset.factId = status.fact_id;
    const separator = status.words.indexOf(' · ');
    const [label, details] = button.children;
    label.textContent = separator < 0 ? status.words : status.words.slice(0, separator);
    details.textContent = separator < 0 ? '' : status.words.slice(separator);
    const percent = projectPercentage(status.words);
    bar.hidden = percent === null;
    if (percent !== null) {
      bar.setAttribute('aria-valuenow', String(percent));
      bar.setAttribute('aria-valuetext', 'About ' + percent + '% done');
      bar.firstElementChild.style.width = percent + '%';
    }
  }

  canTellArchivist(page = this.page) {
    const keeper = this.wiki.keeper;
    return Boolean(page?.topic_id === this.wiki.topic_id && keeper &&
      (this.writing?.topicId ?? this.wiki.topic_id) === this.wiki.topic_id &&
      this.writing?.tell && keeper.id !== this.writing.bootstrap.actor);
  }

  paintTell() {
    const available = this.canTellArchivist();
    this.sectionView?.setTellAvailable(available, this.wiki.keeper?.name);
    if (!this.tellButton || !this.page) return;
    const keeper = this.wiki.keeper;
    const button = this.tellButton;
    const shared = this.page.topic_id !== this.wiki.topic_id;
    const away = this.writing?.topicId && this.writing.topicId !== this.wiki.topic_id;
    if (away && !shared && keeper && this.writing.tell && keeper.id !== this.writing.bootstrap.actor) {
      const words = `Tell ${keeper.name} in this wiki's topic ›`;
      const route = topicWikiTarget(this.wiki.topic_id, this.wiki.id, this.page.id);
      const link = this.tellAction.firstElementChild;
      if (link?.textContent !== words || link.getAttribute('href') !== routeHref(route)) {
        this.tellAction.replaceChildren(linkNode(this.doc, words, { route, written: true }));
      }
      return;
    }
    if (this.tellAction.firstElementChild !== button) this.tellAction.replaceChildren(button, this.tellHint);
    const label = '✦ Tell ' + (keeper?.name ?? 'keeper') + ' about ' + this.page.name + '…';
    // Rewriting the words under a held press loses it in Safari.
    if (button.textContent !== label) button.textContent = label;
    const hint = shared ? sharedPageTellHint : !keeper ? 'No one keeps this wiki yet' :
      away ? 'Tell the keeper from this wiki’s topic.' : '';
    button.disabled = !available;
    if (this.tellHint.textContent !== hint) this.tellHint.textContent = hint;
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
      if (!await this.canPaintWikiList(this.pageBody, current)) return;
      const keeper = this.wiki.keeper;
      const offer = new WikiProposed({
        ...this.proposals, host, wikiId: this.wiki.id, topicId: this.wiki.topic_id, current,
        pressRegion: this.pageBody, offerPage: pageId, keeperName: keeper?.name,
        pendingKey,
        read: this.read, wikiCurrent: () => this.active(),
        countChanged: () => {},
        changed: () => this.refreshAfterProposalChange(),
        notNow: () => {
          this.offerDismissed = true;
          host.hidden = true;
          this.pageOffer?.dispose();
          this.pageOffer = null;
          this.tellAction?.firstElementChild?.focus({ preventScroll: true });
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

  firstContentSection(skip) {
    return this.sections.find(name => name !== 'Notes' && name !== skip && !(name === 'About' && this.aboutLineOnly));
  }

  defaultSection() {
    return this.firstContentSection(this.homeAsPage ? 'Open questions' : null) ?? this.firstContentSection() ?? 'Notes';
  }

  showsLineOnlyAbout() {
    return this.aboutLineOnly &&
      (this.fieldMode || this.section === 'About' || this.sectionUnread?.counts?.About > 0);
  }

  paintTabs(focus = false) {
    const showAbout = this.showsLineOnlyAbout();
    const visible = this.sections.filter(name => name !== 'Notes' && (name !== 'About' || !this.aboutLineOnly || showAbout));
    if (showAbout && !visible.includes('About')) visible.push('About');
    const names = this.concept?.conceptTabs(visible) ?? [...visible, 'Notes'];
    if (this.pagePhotos.available && !names.includes(photosSection)) names.splice(names.indexOf('Notes'), 0, photosSection);
    const sectionOf = name => this.concept?.conceptSection(name, this.sections) ?? name;
    this.tabs.replaceChildren();
    const tabs = names.map((name, index) => {
      const section = sectionOf(name);
      const tab = this.button('', () => this.chooseSection(section), 'wiki-section-tab');
      tab.dataset.sectionName = section;
      tab.append(this.node('span', 'wiki-section-tab-label', name), discussionMark(this.doc));
      tab.id = 'wiki-section-tab-' + index;
      tab.setAttribute('role', 'tab');
      const panel = this.sectionPanel(section);
      tab.setAttribute('aria-controls', panel.id);
      const selected = this.section === section;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) panel.setAttribute('aria-labelledby', tab.id);
      tab.onkeydown = event => {
        const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!direction) return;
        event.preventDefault();
        this.chooseSection(sectionOf(names[(index + direction + names.length) % names.length]), true);
      };
      return tab;
    });
    if (this.sectionCursor) tabs.splice(-1, 0, this.button('More sections', () => this.moreSections()));
    this.tabs.append(...tabs);
    this.pagePhotos.sync();
    this.paintSectionDiscussionMarks();
    if (focus) this.tabs.querySelector('[aria-selected=true]')?.focus({ preventScroll: true });
  }

  sectionPanel(name) {
    return name === photosSection && this.pagePhotos.available && !this.sections.includes(name)
      ? this.pagePhotos.root : this.sectionList;
  }

  paintSectionDiscussionMarks() {
    for (const tab of this.tabs.querySelectorAll('[data-section-name]')) {
      const name = tab.dataset.sectionName;
      const words = paintDiscussionMark(tab.querySelector('.discussion-unread'), this.sectionUnread?.counts[name]);
      if (words) tab.setAttribute('aria-label', tab.querySelector('.wiki-section-tab-label').textContent + ', ' + words);
      else tab.removeAttribute('aria-label');
    }
  }

  async moreSections() {
    const button = [...this.tabs.querySelectorAll('button')].find(node => node.textContent === 'More sections');
    button.disabled = true;
    const controller = this.pageAbort;
    const current = () => this.active() && !controller.signal.aborted;
    try {
      const data = await this.view('knowledge_wiki_sections', {
        wiki_id: this.wiki.id, page_id: this.pageId, disputed: true, proposed: Boolean(this.proposals),
        cursor: this.sectionCursor,
      }, controller.signal, current);
      if (!current()) return;
      const galleryOnly = this.sectionPanel(this.section) === this.pagePhotos.root;
      this.sectionDetails = [...this.sectionDetails, ...data.items];
      this.sections = [...new Set([...this.sections, ...data.items.map(section => section.name)])];
      this.sectionUnread = receiveDiscussionMarks(this.sectionUnread, data, [...data.items.map(item => item.name), 'Notes']);
      this.sectionCursor = data.next_cursor;
      this.sectionPages += 1;
      this.paintTabs(true);
      if (galleryOnly && this.sectionPanel(this.section) === this.sectionList) await this.loadSection();
    } catch {
      if (current()) button.disabled = false;
    }
  }

  async chooseSection(name, focus) {
    let loading;
    if (name !== this.section) {
      if (this.discussions && !await this.discussions.fold(false)) return;
      if (!this.active()) return;
      const showedAbout = this.showsLineOnlyAbout();
      this.firstTabPreviews.clear();
      this.section = name;
      if (showedAbout !== this.showsLineOnlyAbout()) {
        focus ||= this.tabs.contains(this.doc.activeElement);
        this.paintTabs();
      }
      loading = this.loadSection();
      void this.documents?.read();
      this.pagePhotos.sync();
      if (name === photosSection) void this.pagePhotos.read();
    }
    for (const tab of this.tabs.querySelectorAll('[role=tab]')) {
      const selected = tab.dataset.sectionName === name;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) {
        this.sectionPanel(name).setAttribute('aria-labelledby', tab.id);
        if (focus) tab.focus({ preventScroll: true });
      }
    }
    await loading;
  }

  setFields(fields) {
    const changed = this.fieldMode !== fields;
    if (changed && this.discussions?.canLeave() === false) return;
    const showedAbout = this.showsLineOnlyAbout();
    this.fieldMode = fields;
    this.attachments?.sync();
    this.documents.sync();
    if (changed && this.page.can_attach) void this.pagePhotos.read();
    this.readMode.setAttribute('aria-pressed', String(!fields));
    this.fieldsMode.setAttribute('aria-pressed', String(fields));
    this.sectionList.toggleAttribute('data-fields', fields);
    placeWikiInlineOffers(this, this.factList());
    if (!changed) return;
    if (showedAbout !== this.showsLineOnlyAbout()) this.paintTabs();
    if (this.concept && this.section === 'Sources') return;
    this.discussions?.closeIn(this.sectionList);
    const mode = fields ? 'fields' : 'read';
    for (const host of this.sectionList.querySelectorAll('[data-question-mode="' + mode + '"]')) {
      const action = this.questionRows.get(host.dataset.questionFact)?.root;
      if (action && !host.contains(action)) host.append(action);
    }
    this.closeFact();
    // Fields has its own ordering and continuation. Keep active question editors
    // when switching the view of the same section.
    return this.loadSection(null, null, undefined, { keepQuestionRows: true });
  }

  clearSectionView() {
    this.sectionView?.dispose();
    this.sectionView = null;
  }

  async readSectionView(read, args, current) {
    try {
      return await read('knowledge_page_view', args);
    } catch (error) {
      const refusal = error.details?.error;
      if (refusal?.code !== 'CHART_VALUE_INVALID' || !current()) throw error;
      const { readChartRefusal } = await viewRenderers.chart();
      if (!current()) throw error;
      return readChartRefusal(read, args, refusal, current);
    }
  }

  async readChart(readPage, current, wantedPages, cursor) {
    const { chartPageSize, readWholeChart } = await viewRenderers.chart();
    if (!current()) return null;
    const read = next => readPage(next, chartPageSize);
    const first = await read(cursor);
    if (!current() || cursor || first.view?.kind !== 'chart' || first.chartProblem) return first;
    return readWholeChart(first, read, current, wantedPages);
  }

  openPlacedOffer(pageId, section, factId) {
    return this.openProposed({ focus: { placement: { page_id: pageId, section }, factId } });
  }

  async readMoreSectionRows(first, name, args, depth, read, current, check) {
    if (depth === 1 || !first.next_cursor) return first;
    const items = [...first.items];
    let cursor = first.next_cursor;
    const seen = new Set();
    for (let page = 1; cursor && page < depth; page += 1) {
      const key = JSON.stringify(cursor);
      if (seen.has(key)) break;
      seen.add(key);
      const next = await read(name, { ...args, cursor });
      if (!current()) return null;
      check(next);
      items.push(...next.items);
      cursor = next.next_cursor;
    }
    if (cursor && seen.has(JSON.stringify(cursor))) cursor = null;
    return { ...first, items, next_cursor: cursor };
  }

  async loadConfiguredSection({ page, scope, list, cursor, depth, read, backgroundRead, current, status, timing }) {
    const { section } = scope;
    const now = new Date();
    const today = (cursor ? this.sectionView?.timelineDay : null) ??
      Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const args = { ...scope, timeline_day_ms: today };
    const readPage = async (next, limit) => {
      const response = await this.readSectionView(read, { ...args, ...(next ? { cursor: next } : {}),
        ...(limit ? { limit } : {}) }, current);
      if (current() && (response.page_id !== page.id || response.section !== section)) {
        throw Error('The view belongs to a different section.');
      }
      return response;
    };
    const lineOnlyAbout = section === 'About' && this.aboutLineOnly;
    const useChart = !this.fieldMode && !lineOnlyAbout;
    const existing = this.sectionView;
    const mountedChart = useChart && existing?.view?.kind === 'chart';
    let first = mountedChart ? await this.readChart(readPage, current, depth, cursor)
      : await readPage(cursor);
    if (!current()) return true;
    if (useChart && !mountedChart && first.view?.kind === 'chart' && first.next_cursor) {
      first = await this.readChart(readPage, current, 1, null);
      if (!current()) return true;
    }
    const renderer = lineOnlyAbout ? null : viewRenderers[first.view?.kind];
    if (!renderer || this.fieldMode) {
      if (this.sectionView) {
        if (!await this.canPaintWikiList(list, current) || !current()) return true;
        this.clearSectionView();
        this.sectionSnapshot = null;
      }
      if (cursor) {
        await this.loadSection();
        return true;
      }
      return false;
    }
    const depthToRead = existing?.view?.kind === first.view.kind ? depth : 1;
    const answer = first.view.kind === 'chart' ? first
      : await this.readMoreSectionRows(first, 'knowledge_page_view', args, depthToRead, read, current, next => {
        if (next.page_id !== page.id || next.section !== section) throw Error('The view belongs to a different section.');
        if (next.view?.view_revision !== first.view.view_revision) throw Error('The view settings changed while reading rows.');
      });
    if (!answer || !current()) return true;
    const needsRenderer = !existing || existing.page.id !== page.id || existing.section !== section ||
      existing.host !== list || existing.view?.kind !== answer.view.kind;
    const modules = needsRenderer ? await loadTimedModule(timing,
      () => Promise.all([import('./wiki-section-view.mjs'), renderer()])) : null;
    // A mounted Table can read offers during a press. Its renderer and offer
    // controls each defer their own paints until the press ends.
    if ((needsRenderer || answer.view.kind !== 'table') && !await this.canPaintWikiList(list, current)) return true;
    if (!current()) return true;
    const opener = list.contains(this.card.cardOpener) ? this.card.cardOpener : null;
    if (modules) {
      if (this.discussions?.closeIn(list) === false) return true;
      this.closeNameIn(list);
      const [{ WikiSectionView }, { renderView, createControls, createSentences, beforeViewPaint }] = modules;
      this.clearSectionView();
      this.sectionSnapshot = null;
      this.sectionView = new WikiSectionView({
        host: list, render: renderView, beforePaint: beforeViewPaint, page, section, card: this.card,
        ...(answer.view.kind === 'timeline' && {
          questionControls: fact => this.questionAction(fact, true),
          recoverQuestions: host => this.recoverQuestionActions(host, true),
        }),
        tellArchivist: this.tellArchivist.bind(this), canTellArchivist: this.canTellArchivist(page),
        keeperName: this.wiki.keeper?.name,
        tellUnavailable: page.topic_id !== this.wiki.topic_id ? sharedPageTellHint : null,
        more: next => this.loadSection(next), openPage: id => this.openPage(id, true),
        openOffer: id => this.openPlacedOffer(page.id, section, id),
        refresh: () => this.loadSection(null, this.view.bind(this)),
        pressHold: answer.view.kind === 'table' ? this.proposals?.pressHold : null,
        sentences: createSentences && (host => createSentences({
          host, page, section, wiki: this.wiki, pressHold: this.proposals?.pressHold,
          renderSentences: (prose, facts) => appendWikiSentences(this, prose, facts),
          closeNames: () => this.closeNameIn(host),
          readPage: (args, current) => this.view('knowledge_page', args, this.pageAbort.signal, current),
          unavailable: () => this.pageUnavailable(),
        })),
        controls: answer.view.kind === 'checklist' ? ({ after }) => createControls({
          host: after, page, section, actorName: this.card.actorName, writing: this.writing, ...this.proposals,
          current: () => this.active() && after.isConnected,
          refresh: () => this.refreshAfterProposalChange(),
        }) : createControls && this.proposals && (slots => createControls({
          ...this.proposals, ...slots, wiki: this.wiki, page, section, writing: this.writing,
          read: this.read,
          pendingKey: JSON.stringify([this.proposalKey, answer.view.kind, page.id, section]),
          current: () => this.active() && slots.after.isConnected,
          wikiCurrent: () => this.active(),
          changed: () => this.refreshAfterProposalChange(),
        })),
      });
    }
    const view = this.sectionView;
    if (view.beforePaint) await view.beforePaint(this.doc);
    if (!current() || this.sectionView !== view) return true;
    // A section update above the deadline can move its held button.
    if (this.commentDeadline && !await this.canPaintWikiList(this.commentDeadline.root, current)) return true;
    status.remove();
    view.page = this.page;
    const sectionFacts = view.update(answer, Boolean(cursor), current, backgroundRead, today);
    if (!cursor) void this.commentDeadline?.load(scope, sectionFacts);
    await sectionFacts;
    if (current()) {
      if (cursor) this.sectionRowPages += 1;
      this.restoreFactOpener(list, opener);
      finishPaint(timing, 'wiki_content_dom');
    }
    return true;
  }

  async canPaintWikiList(list, current, unaffected = null) {
    const press = this.proposals?.pressHold;
    const deadline = this.sectionList?.contains(list) ? this.commentDeadline?.root : null;
    const aboveDocuments = list === this.pagePicture?.root || this.sectionList?.contains(list);
    const documents = aboveDocuments ? this.documents?.root : null;
    // A repaint above the deadline or Documents can move a held control.
    const held = () => (press?.within(list) && !(unaffected && press.within(unaffected))) ||
      (deadline && press?.within(deadline)) || (documents && press?.within(documents));
    while (current() && held()) await press.over();
    return current();
  }

  async followFactName(name, opener) {
    const home = this.pageId ? null : this.researchHome;
    const from = this.pageId ?? home?.homePageId;
    if (!from) return;
    const request = this.nameDestination = {};
    const signal = home ? home.abort.signal : this.pageAbort.signal;
    const section = this.section;
    const current = () => this.active() && !signal.aborted && this.nameDestination === request &&
      (home ? this.researchHome === home && home.homePageId === from : this.pageId === from && this.section === section);
    try {
      const { page } = await this.view('knowledge_page_destination', {
        wiki_id: this.wiki.id, from_page_id: from, page_id: name.page_id,
      }, signal, current);
      if (!current()) return;
      if (page.wiki_id === this.wiki.id) return await this.openPage(page.id, true);
      if (page.wiki_id) {
        const { wiki } = await this.view('knowledge_wiki', { wiki_id: page.wiki_id }, signal, current);
        if (current() && await this.discussions?.fold(false) !== false && current()) await this.openWiki(wiki, page.id);
      } else if (await this.discussions?.fold(false) !== false && current()) {
        const list = home ? home.homeSections.host : this.factList();
        const anchor = opener.isConnected ? opener : list.querySelector(
          `[data-named-page="${CSS.escape(name.page_id)}"]`);
        if (anchor) await this.card.openSource({ kind: 'page', ref: page.notes_page_id }, anchor);
      }
    } catch (error) {
      if (current()) this.contentsStatus.textContent = error.message || 'Couldn’t open the linked page.';
    }
  }

  restoreFactOpener(list, opener) {
    if (!opener || opener.isConnected || !list) return;
    const ref = CSS.escape(opener.dataset.factId ?? '');
    const visible = [...list.querySelectorAll(`[data-fact-id="${ref}"]`)]
      .filter(control => control.getClientRects().length);
    const replacement = visible.find(control => control.tagName === opener.tagName) ?? visible[0];
    if (replacement) this.card.reanchorWikiFact(opener, replacement);
  }

  factWords(fact, className, makeControl, end = false) {
    const button = makeControl ? makeControl() : this.card.factOpener(fact);
    button.classList.add(className);
    return wikiFactNames(this, fact, button, { className, end, prose: Boolean(makeControl) });
  }

  closeNameIn(host) {
    if (this.closeName && host.querySelector('.wiki-fact-name-popover')) this.closeName();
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

  async loadSection(cursor = null, read = null, timing, { keepQuestionRows = false } = {}) {
    const refresh = Boolean(read);
    if (refresh && this.discussions?.unprotected) return;
    const cancelledMore = this.sectionPaging;
    this.sectionAbort?.abort();
    if (!refresh) this.closeFact();
    const controller = this.sectionAbort = new AbortController();
    this.sectionPaging = Boolean(cursor);
    const section = this.section, host = this.sectionList, fieldMode = this.fieldMode;
    const deadlineScope = { wiki_id: this.wiki.id, page_id: this.page.id, section };
    if (!cursor && this.commentDeadline?.key !== JSON.stringify(deadlineScope)) this.commentDeadline?.clear();
    const current = () => this.active() && !controller.signal.aborted &&
      this.section === section && this.sectionList === host && this.fieldMode === fieldMode;
    let list = host;
    let placed = null;
    if (section === 'Notes') {
      if (!cursor) await this.loadNotes(list, read, current, timing);
      if (!current() || !this.notesTab) return;
      placed = this.notesTab.placed;
      list = this.notesTab.placedList;
    } else {
      this.notesTab?.dispose();
      this.notesTab = null;
    }
    const page = this.page;
    const gallery = this.sectionPanel(section) === this.pagePhotos.root;
    const useFields = fieldMode && !gallery && !this.concept?.hasConceptView(section, fieldMode);
    if (!useFields || this.fieldTable?.page.id !== page.id || this.fieldTable?.section !== section) {
      this.fieldTable?.dispose();
      this.fieldTable = useFields ? new WikiFields(this, list, page, section) : null;
    } else {
      this.fieldTable.page = page;
      this.fieldTable.list = list;
      if (this.fieldTable.root.parentElement !== list) list.append(this.fieldTable.root);
    }
    const table = this.fieldTable;
    const clear = () => {
      this.discussions?.close();
      this.closeName?.();
      for (const child of [...list.children]) if (child !== table?.root) child.remove();
    };
    if (!cursor && !refresh) {
      this.sectionFactCursor = null;
      this.clearSectionView();
      this.sectionSnapshot = null;
      this.sectionRowPages = 1;
      if (!keepQuestionRows) this.clearQuestionRows();
      clear();
    }
    if (gallery) return;
    this.sectionRowPages ??= 1;
    const depth = refresh && !cursor ? this.sectionRowPages : 1;
    const discussionRefresh = this.discussionRefresh;
    const countedAt = this.discussions?.nextCountRead();
    const status = this.node('p', 'knowledge-status', 'Loading facts…');
    status.setAttribute('role', 'status');
    if (!refresh) {
      list.append(status);
      controller.signal.addEventListener('abort', () => status.remove(), { once: true });
    }
    try {
      const readSection = read ?? ((name, args) => this.view(name, args, controller.signal, current, undefined, timing));
      const canPaint = () => current() && !(refresh && this.discussions?.unprotected);
      if (this.concept?.hasConceptView(section, this.fieldMode)) {
        const painted = await this.concept.loadConceptView(this,
          { page, section, list, cursor, read: readSection, current: canPaint, status });
        if (canPaint() && painted) finishPaint(timing, 'wiki_content_dom');
        if (canPaint() && refresh && this.card.cardSnapshot) await this.card.rereadCard(read);
        return;
      }
      if (!fieldMode && (!cursor || this.sectionView) &&
          await this.loadConfiguredSection({
            page, scope: deadlineScope, list, cursor, depth, read: readSection, backgroundRead: read, current: canPaint, status, timing,
          })) {
        if (canPaint()) {
          if (placed) placed.hidden = false;
          if (refresh && this.card.cardSnapshot) await this.card.rereadCard(read);
        }
        return;
      }
      if (!current()) return;
      const args = { wiki_id: this.wiki.id, page_id: page.id, section, disputed: true,
        ...(table ? { fields: table.query, sources: true } : {}),
        discussions: Boolean(this.discussions), ...(cursor ? { cursor } : {}) };
      const check = answer => {
        if (answer.page.id !== page.id) throw Error('The facts belong to a different page.');
      };
      const first = await readSection('knowledge_page', args);
      if (!current()) return;
      check(first);
      const answer = await this.readMoreSectionRows(first, 'knowledge_page', args, depth, readSection, current, check);
      if (!answer || !await this.canPaintWikiList(list, current)) return;
      if (!cursor) void this.commentDeadline?.load(deadlineScope, answer);
      const refreshSectionExtras = async () => {
        let pinsRead = false;
        if (!fieldMode && (answer.items.length || section !== 'Notes' || list.querySelector('.wiki-pinned-facts'))) {
          const pinTiming = timingCall(timing, 'hasEndpoint', 'wiki_content_dom') ? null : timing;
          pinsRead = await loadWikiPinnedFacts(this, list, args, read, null, pinTiming);
        }
        if (!canPaint()) return;
        const hasPins = list.querySelector('.wiki-pinned-facts')?.hidden === false;
        if (!placed && hasPins && pinsRead) finishPaint(timing, 'wiki_content_dom');
        const readOffers = timingCall(timing, 'hasEndpoint', 'wiki_content_dom') && !read
          ? (name, args) => this.view(name, args, controller.signal, current) : readSection;
        await refreshWikiInlineOffers(this, list, { page_id: page.id, section }, readOffers, canPaint);
        if (!canPaint()) return;
        const hasOtherFacts = answer.items.length || answer.next_cursor
          || list.querySelector('.wiki-question-controls, .wiki-inline-offers');
        const hasFacts = hasOtherFacts || hasPins;
        if (table) {
          if (placed) placed.hidden = false;
        } else if (placed) {
          placed.hidden = !hasFacts;
        } else {
          const empty = list.querySelector(':scope > .wiki-section-empty');
          if (hasFacts) empty?.remove();
          else if (!empty) list.append(this.node('p', 'knowledge-status wiki-section-empty', 'No facts in this section.'));
        }
        if (hasOtherFacts || !hasPins || pinsRead) finishPaint(timing, 'wiki_content_dom');
      };
      if (cursor && list.querySelector('.wiki-inline-offers') && !await this.canPaintWikiList(list, canPaint)) return;
      if (table) {
        if (!canPaint()) return;
        if (cursor) this.sectionRowPages += 1;
        const opener = this.card.cardOpener;
        status.remove();
        table.paint(answer, Boolean(cursor), countedAt);
        this.sectionFactCursor = answer.next_cursor;
        list.querySelector(':scope > .wiki-section-more-facts')?.remove();
        if (answer.next_cursor) list.append(this.button('More facts', () => this.moreSectionFacts(),
          'wiki-control wiki-section-more-facts'));
        placeWikiInlineOffers(this, list);
        this.recoverQuestionActions(list);
        this.restoreFactOpener(table.root, opener);
        if (placed) placed.hidden = false;
        finishPaint(timing, 'wiki_content_dom');
        if (!cursor) await refreshSectionExtras();
        if (this.discussions && discussionRefresh !== this.discussionRefresh && answer.items.length) {
          this.discussions.controls.refreshCounts?.();
        }
        if (refresh && current()) {
          await this.refreshQuestionChoices(read, current);
          if (current() && this.card.cardSnapshot) await this.card.rereadCard(read);
        }
        return;
      }
      let questionFocus, opener, openerList, retained;
      if (!cursor) {
        if (refresh && !await this.canPaintWikiList(list, current)) return;
        const snapshot = JSON.stringify([answer.items.map(({ thread_count, message_count, unread_count, ...fact }) => fact),
          answer.next_cursor, section === 'About' && this.aboutLineOnly]);
        if (refresh && !cancelledMore && snapshot === this.sectionSnapshot) {
          for (const fact of answer.items) {
            this.updateFactDiscussion(fact, countedAt);
            if (fact.answer || fact.answer_options) this.questionRows.get(fact.fact_id)?.update(fact, false);
          }
          await refreshSectionExtras();
          await this.refreshQuestionChoices(read, current);
          if (current() && this.card.cardSnapshot) await this.card.rereadCard(read);
          return;
        }
        if (refresh && this.discussions?.unprotected) return;
        this.sectionSnapshot = snapshot;
        if (refresh) {
          const focus = this.doc.activeElement;
          if (focus?.closest('.wiki-question-controls') && list.contains(focus)) questionFocus = focus;
          opener = this.card.cardOpener;
          if (list.contains(opener)) openerList = opener.closest('.wiki-section-prose, .wiki-section-fields');
          retained = resetWikiSectionFacts(this, list, section, answer.items, answer.next_cursor);
        }
      } else {
        this.sectionRowPages += 1;
        this.sectionSnapshot = null;
      }
      status.remove();
      if (answer.items.length) appendWikiSectionFacts(this, list, section, answer.items, countedAt, retained);
      placeWikiInlineOffers(this, list);
      this.recoverQuestionActions(list);
      this.restoreFactOpener(openerList, opener);
      if (placed && !cursor && answer.items.length) placed.hidden = false;
      if (questionFocus?.isConnected) questionFocus.focus({ preventScroll: true });
      this.sectionFactCursor = answer.next_cursor;
      if (answer.next_cursor) {
        const more = this.button('More facts', () => this.moreSectionFacts(), 'wiki-control wiki-section-more-facts');
        list.append(more);
      }
      if (answer.items.length || answer.next_cursor) finishPaint(timing, 'wiki_content_dom');
      if (!cursor) await refreshSectionExtras();
      if (this.discussions && discussionRefresh !== this.discussionRefresh && answer.items.length) {
        // A topic update can arrive before these rows are appended.
        this.discussions.controls.refreshCounts?.();
      }
      if (refresh) {
        await this.refreshQuestionChoices(read, current);
        if (current() && this.card.cardSnapshot) await this.card.rereadCard(read);
      }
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
      if (current()) {
        this.sectionPaging = false;
        if (!cursor) void this.firstTabPreviews.load(section, read);
      }
    }
  }

  moreSectionFacts() {
    if (!this.sectionFactCursor || this.sectionPaging) return;
    this.factList()?.querySelector(':scope > .wiki-section-more-facts')?.remove();
    return this.loadSection(this.sectionFactCursor);
  }

  async visitPicture(target, home = null) {
    const visit = this.pictureVisit = {};
    const current = () => this.active() && this.pictureVisit === visit;
    if (target.page_id) {
      if (this.pageId !== target.page_id && home?.homePageId !== target.page_id) {
        await this.openPage(target.page_id);
      }
      if (!current() || (this.pageId !== target.page_id && this.researchHome?.homePageId !== target.page_id)) return false;
      const heading = this.pageBody.querySelector('h2:not([hidden])') ?? this.pageBody.querySelector('.wiki-page-title');
      if (!heading) return false;
      markWikiPictureDestination(heading);
      return true;
    }

    const { section, row } = target;
    const inOrigin = () => current() && (!home || this.researchHome === home);
    if (home && await home.findPictureRow(section, row, inOrigin)) return inOrigin();
    if (!inOrigin()) return false;
    const pageId = home?.homePageId ?? this.pageId;
    if (!pageId) return false;
    if (home || !this.sections.includes(section)) await this.openPage(pageId, false, null, section, Boolean(home) || undefined);
    else await this.chooseSection(section);
    const pending = this.pageAbort;
    const inSection = () => current() && this.pageAbort === pending && !pending?.signal.aborted &&
      this.pageId === pageId && this.section === section;
    if (!inSection()) return false;
    // Continue with the selected view's own cursors. The press only starts a bounded number of reads.
    let previous;
    for (let index = 0; inSection(); index += 1) {
      const destination = findWikiPictureRow(this.factList(), row);
      if (destination) {
        markWikiPictureDestination(destination);
        return true;
      }
      const cursor = JSON.stringify([this.fieldMode, this.sectionView?.cursor ?? this.sectionFactCursor]);
      if (index === 12 || cursor === previous) break;
      previous = cursor;
      if (this.sectionView?.cursor) await this.sectionView.loadMore();
      else if (this.sectionFactCursor) await this.moreSectionFacts();
      else if (this.sectionView && !this.fieldMode) await this.setFields(true);
      else break;
    }
    return false;
  }

  async refreshQuestionChoices(read, current) {
    for (const row of this.questionRows.values()) {
      if (!current()) return;
      if (row.root.isConnected) await row.refreshPicker?.(read);
    }
  }

  async loadNotes(list, read, current, timing) {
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
    this.closeNameIn(list);
    list.replaceChildren(status);
    const pending = this.pageAbort;
    try {
      const { WikiNotesTab } = await loadTimedModule(timing, () => import('./wiki-notes-tab.mjs'));
      if (!current()) return;
      const active = () => this.active() && !pending.signal.aborted && this.section === 'Notes' && this.sectionList === list;
      let initialTiming = timing;
      const created = this.createdPage?.id === page.id ? this.createdPage : null;
      const notes = new WikiNotesTab({
        host: list, page, wiki: this.wiki, writing: this.writing, current: active,
        keeperName: this.keeperName,
        read: (name, args) => this.view(name, args, pending.signal, active, undefined, initialTiming), refresh: () => this.refresh(),
        createLinks: created?.links, draftRevision: created?.draftRevision,
      });
      this.notesTab = notes;
      try { await notes.open(); }
      finally { initialTiming = null; }
    } catch (error) {
      if (!current()) return;
      status.textContent = error.message || 'Couldn’t open Notes.';
      list.replaceChildren(status, this.button('Retry Notes', () => this.loadSection()));
    }
  }

  questionAction(fact, timeline = false, page = this.page) {
    if (!fact.answer && !(fact.answer_options && this.proposals)) return null;
    let row = this.questionRows.get(fact.fact_id);
    if (!row) {
      row = new WikiQuestionRow(this, fact, timeline, page);
      this.questionRows.set(fact.fact_id, row);
    } else {
      row.page = page;
      row.update(fact, false, timeline);
    }
    return row.root;
  }

  fieldQuestionControls(fact) {
    if (!fact || fact.state !== 'current' || (!fact.answer_options && fact.kind !== 'unknown')) {
      this.releaseFieldQuestion();
      return null;
    }
    const question = fact.kind === 'unknown' ? { ...fact, answer_options: { inline: true, existing: false } } : fact;
    const controls = this.questionAction(question);
    if (controls) this.fieldQuestionId = fact.fact_id;
    return controls;
  }

  releaseFieldQuestion() {
    const id = this.fieldQuestionId;
    if (!id) return;
    this.fieldQuestionId = null;
    const controls = this.questionRows.get(id)?.root;
    if (!controls) return;
    const host = this.fieldTable?.rows.querySelector(`[data-question-fact="${CSS.escape(id)}"]`);
    if (host) host.append(controls);
    else controls.remove();
  }

  recoverQuestionActions(list, timeline = false, page = this.page, section = this.section) {
    const pageId = page?.id ?? this.pageId;
    for (const { question, scope } of this.proposals?.pendingActions.values() ?? []) {
      if (scope?.wiki !== this.wiki.id || scope.page !== pageId ||
          (timeline && question.section !== section)) continue;
      if (!this.questionRows.has(question.fact_id)) {
        this.questionRows.set(question.fact_id, new WikiQuestionRow(this, question, timeline, page));
      }
    }
    for (const [id, row] of this.questionRows) {
      if (id === this.fieldQuestionId || list.contains(row.root) || (timeline && row.question.section !== section)) continue;
      if (row.hasWriting) {
        row.update(row.question, true);
        list.append(row.root);
      } else {
        row.dispose();
        this.questionRows.delete(id);
      }
    }
  }

  // A fact's card doesn't carry its count, and in a Timeline the card is the only way to its messages.
  attachCardDiscussion(row, fact) {
    const button = this.attachFactDiscussion(row, fact);
    if (button) void this.discussions.readCount(button);
    return button;
  }

  attachFactDiscussion(row, fact) {
    return this.discussions?.attach(row, {
      kind: 'fact', ref: fact.fact_id, topicId: fact.topic_id, label: fact.field ?? fact.subject,
      count: fact.message_count ?? fact.thread_count, unread: fact.unread_count,
      workspaceId: this.page?.workspace_id,
    });
  }

  updateFactDiscussion(fact, countedAt) {
    if (!this.discussions) return;
    const buttons = this.factList().querySelectorAll(`[data-subject="fact:${CSS.escape(fact.fact_id)}"]`);
    for (const button of buttons) {
      this.discussions.paintCount(
        button, fact.message_count ?? fact.thread_count, fact.field ?? fact.subject, countedAt, fact.unread_count,
      );
    }
  }

  factList() {
    return this.notesTab?.placedList ?? this.sectionList;
  }

  async visitDiscussion(destination, subject, requested) {
    if (!await this.openPage(destination.page_id, false, null, destination.section, undefined,
      { current: requested, explicit: true })) return false;
    const pending = this.pageAbort;
    let cardRequest;
    const current = () => requested() && this.active() && this.pageAbort === pending && pending && !pending.signal.aborted &&
      this.pageId === destination.page_id && this.section === destination.section &&
      (!cardRequest || (this.card.cardRequest === cardRequest && this.card.cardId === destination.fact_id));
    if (!current() || !this.page || !this.discussions) return false;
    const ref = CSS.escape(destination.fact_id);
    let list = this.factList();
    const fieldRow = () => list.querySelector(`.wiki-field-row[data-fact-row="${ref}"]`);
    let row = !this.fieldMode && list.querySelector(`.wiki-pinned-row[data-fact-row="${ref}"]`);
    if (!row) {
      await this.setFields(true);
      if (!current() || !this.fieldMode) return false;
      list = this.factList();
      row = fieldRow();
    }
    if (!row) {
      const { items } = await this.view('knowledge_page', {
        wiki_id: this.wiki.id, page_id: destination.page_id, section: destination.section,
        discussions: true, disputed: true, fact_id: destination.fact_id, limit: 1,
        ...(this.fieldTable ? { fields: {}, sources: true } : {}),
      }, pending.signal, current);
      if (!current() || !this.fieldMode || items[0]?.fact_id !== destination.fact_id) return false;
      list = this.factList();
      row = fieldRow() ?? this.fieldTable?.reveal(items[0]) ?? revealWikiFieldFact(this, list, destination.section, items[0]);
      if (this.notesTab) this.notesTab.placed.hidden = false;
    }
    const host = subject.kind === 'file' ? this.card.card : row;
    if (subject.kind === 'file') {
      const value = row.querySelector(`[data-fact-id="${ref}"]`);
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
    const discussionHost = subject.kind === 'file' ? button.parentElement : row.lastElementChild;
    await this.discussions.open(discussionHost, button, subject);
    if (!current() || !button.isConnected || this.discussions.active?.button !== button) return false;
    if (subject.messageId) return this.discussions.focusMessage(subject.messageId);
    button.scrollIntoView({ block: 'nearest' });
    button.focus({ preventScroll: true });
    return true;
  }

  pageUnavailable() {
    this.closePage();
    this.page = null;
    this.pageBody.replaceChildren(this.node('p', 'knowledge-status', 'This page is no longer available.'));
    if (!this.search.query) this.paintContents();
  }

  async refresh(read = this.view.bind(this)) {
    const contents = this.loadContents(null, read);
    if (this.sectionView?.view?.kind === 'table') {
      // A press on a stacked Contents layout can defer its paint. The mounted
      // Table still reads offers while held and protects its own paint.
      await Promise.all([contents, this.refreshPage(read)]);
      return;
    }
    await contents;
    return this.refreshPage(read);
  }

  async refreshPage(read) {
    if (this.proposalQueue) return this.proposalQueue.refresh();
    if (this.deletedLink) {
      const page = this.deletedLink;
      const route = topicWikiTarget(this.wiki.topic_id, this.wiki.id, page);
      const state = await readWikiLink(route, read);
      if (this.active() && this.deletedLink === page && state === 'current') {
        return this.openPage(page, false, read, null, true);
      }
      return;
    }
    if (!this.pageId) return this.researchHome?.load(read);
    if (!this.page || this.page.id !== this.pageId) {
      const { focus = false, initialSection = null, asPage, request = null } = this.pageOpening ?? {};
      // A refresh may retry the same choice, but must not supersede a newer one.
      if (request && !request.current()) return false;
      return this.openPage(this.pageId, focus, read, initialSection, asPage, { ...request, retry: true });
    }
    const pending = this.pageAbort;
    const request = this.pageRefresh = Symbol();
    const section = this.section;
    const current = () => this.active() && !pending.signal.aborted && this.pageRefresh === request;
    try {
      const args = {
        wiki_id: this.wiki.id, page_id: this.pageId, disputed: true, proposed: Boolean(this.proposals),
        preview_kinds: Object.keys(viewRenderers),
      };
      const first = await read('knowledge_wiki_sections', args);
      if (!current() || this.discussions?.unprotected) return;
      const pages = [first];
      const sections = first.items.map(item => item.name);
      const aboutLineOnly = Boolean(first.about_line_only);
      let cursor = first.next_cursor;
      for (let index = 1; cursor && index < this.sectionPages; index += 1) {
        const next = await read('knowledge_wiki_sections', { ...args, cursor });
        if (!current() || this.discussions?.unprotected) return;
        pages.push(next);
        for (const item of next.items) if (!sections.includes(item.name)) sections.push(item.name);
        cursor = next.next_cursor;
      }
      this.sectionDetails = pages.flatMap(answer => answer.items);
      const visibleSections = name => cursor && name !== 'Notes' &&
        !(name === photosSection && this.pagePhotos.available)
        && !sections.includes(name)
        ? [...sections, name] : sections;
      const receivedMarks = () => pages.reduce((previous, answer) => receiveDiscussionMarks(
        previous, answer, [...answer.items.map(item => item.name), 'Notes',
          ...(answer === first && aboutLineOnly ? ['About'] : [])]), this.sectionUnread);
      const differentTabs = (names, marks) => JSON.stringify(names) !== JSON.stringify(this.sections)
        || Boolean(cursor) !== Boolean(this.sectionCursor) || aboutLineOnly !== Boolean(this.aboutLineOnly)
        || (aboutLineOnly && Boolean(marks.counts.About) !== Boolean(this.sectionUnread?.counts?.About));
      await this.pagePicture?.update(first, this.pageId, current);
      if (!current() || this.discussions?.unprotected) return;
      const changed = JSON.stringify(first.page) !== JSON.stringify(this.page);
      const projectStatus = first.project_status ?? null;
      const statusChanged = projectStatus?.fact_id !== this.projectStatus?.fact_id ||
        projectStatus?.words !== this.projectStatus?.words;
      let marks = receivedMarks();
      if (changed || statusChanged || differentTabs(visibleSections(this.section), marks)) {
        if (this.sectionView?.beforePaint) await this.sectionView.beforePaint(this.doc);
        if (!await this.canPaintWikiList(this.pageBody, current)) return;
        marks = receivedMarks();
      }
      if (!current() || this.discussions?.unprotected) return;
      const selected = this.section;
      const shown = visibleSections(selected);
      const tabsChanged = differentTabs(shown, marks);
      this.page = first.page;
      this.projectStatus = projectStatus;
      this.sections = shown;
      this.aboutLineOnly = aboutLineOnly;
      this.sectionUnread = marks;
      this.sectionCursor = cursor;
      if (!shown.includes(this.section) && this.section !== 'Notes' &&
          !(this.section === photosSection && this.pagePhotos.available)) {
        this.commentDeadline?.clear();
        if (this.concept && (selected === 'About' || selected === 'What it is')) {
          this.section = this.concept.conceptSection('What it is', shown);
        } else if (!this.concept?.hasConceptView(selected, false)) {
          this.section = this.defaultSection();
        }
      }
      if (changed) {
        const oldList = this.sectionList;
        this.paintPage();
        if (oldList !== this.sectionList) this.discussions?.closeIn(oldList);
      } else {
        if (statusChanged) this.paintProjectStatus();
        if (tabsChanged) this.paintTabs(this.tabs.contains(this.doc.activeElement));
        else this.paintDiscussionMarksAfterPress(this.tabs, current, () => {
          this.paintSectionDiscussionMarks();
        });
      }
      if (!current()) return;
      const adjacent = [this.refreshOffer(), this.footer.read(read), this.documents?.read(read),
        this.pagePhotos.read(read, current)];
      if (changed || this.section !== selected || this.section === section) {
        if (this.section !== selected) {
          this.sectionSnapshot = null;
          this.sectionRowPages = 1;
          this.closeFact();
        }
        adjacent.push(this.loadSection(null, read));
      }
      await Promise.all(adjacent);
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code !== 'FORBIDDEN') throw error;
      this.pageUnavailable();
    }
  }

  paintDiscussionMarksAfterPress(host, current, paint) {
    const press = this.proposals?.pressHold;
    const apply = () => {
      if (!current()) return;
      const inPage = this.pageBody.contains(host);
      const deadline = inPage ? this.commentDeadline?.root : null;
      const documents = inPage ? this.documents?.root : null;
      // A live mark can resize a Documents card or move rows below it.
      const held = press && (press.within(host) ||
        (deadline && press.within(deadline)) || (documents && press.within(documents)));
      if (held) void press.over().then(apply);
      else paint();
    };
    apply();
  }

  async refreshDiscussions(read, { sectionsOnly = false } = {}) {
    read ??= this.view.bind(this);
    if (sectionsOnly) return this.refreshDiscussionButtons(read, { sectionsOnly });
    if (!this.active() || !this.discussions) return;
    const wikiId = this.wiki.id;
    const pageId = this.pageId;
    const pageRequest = this.pageAbort;
    const currentPage = () => this.active() && this.pageAbort === pageRequest && this.page?.id === pageId;
    const batch = this.discussions.countBatchSize;
    const refreshContents = async () => {
      const refs = [...this.contents.keys(), this.wiki.home_page_id];
      try {
        for await (const marks of readDiscussionMarks(read, 'knowledge_wiki_contents', { wiki_id: wikiId }, refs, batch)) {
          if (!this.active() || marks.answer.wiki.id !== wikiId) return;
          // The closed phone row can grow when an unread mark wraps above the page.
          const host = this.compactContents() ? this.host : this.contentsList;
          this.paintDiscussionMarksAfterPress(host, () => this.active(), () => {
            this.contentsUnread = receiveDiscussionMarks(this.contentsUnread, marks.answer, marks.refs);
            this.paintContentsToggleUnread();
            for (const row of this.contentsList.querySelectorAll('[data-page-key]')) {
              this.paintContentsMark(row, row.dataset.pageKey || marks.answer.wiki.home_page_id);
            }
          });
        }
      } catch (error) {
        if (!this.active()) return;
        if (error.details?.error?.code !== 'FORBIDDEN') throw error;
        await this.loadContents(null, read);
      }
    };
    const refreshSections = async () => {
      const args = { wiki_id: wikiId, page_id: pageId };
      try {
        const refs = [...this.sections, 'Notes', ...(this.aboutLineOnly ? ['About'] : [])];
        for await (const marks of readDiscussionMarks(read, 'knowledge_wiki_sections', args, refs, batch)) {
          if (!currentPage() || marks.answer.page.id !== pageId) return;
          this.paintDiscussionMarksAfterPress(this.tabs, currentPage, () => {
            const showedAbout = this.showsLineOnlyAbout();
            this.sectionUnread = receiveDiscussionMarks(this.sectionUnread, marks.answer, marks.refs);
            if (showedAbout !== this.showsLineOnlyAbout()) this.paintTabs(this.tabs.contains(this.doc.activeElement));
            else this.paintSectionDiscussionMarks();
          });
        }
      } catch (error) {
        if (!currentPage()) return;
        if (error.details?.error?.code !== 'FORBIDDEN') throw error;
        this.pageUnavailable();
      }
    };
    // Appending a verified reply keeps existing cards mounted. Keep that
    // read moving while controls around the thread wait for a held press.
    await Promise.all([
      refreshContents(), pageId && currentPage() && refreshSections(), this.refreshDiscussionButtons(read),
      this.discussions.refreshFileCounts(), this.discussions.refresh(),
    ]);
  }

  async refreshDiscussionButtons(read, { sectionsOnly = false } = {}) {
    const home = this.researchHome;
    if (sectionsOnly && !home?.homePageId) return;
    if (home && !home.homePageId) await home.loading;
    if (!this.active() || this.researchHome !== home) return;
    const { page, section, pageAbort } = this;
    const pageId = home ? home.homePageId : page?.id;
    const discussions = this.discussions;
    if (!pageId || !discussions) return;
    const homeSections = home?.homeSections;
    const list = home ? (sectionsOnly ? homeSections.host : home.host) : this.factList();
    const refreshKey = sectionsOnly ? 'homeSectionDiscussionRefresh' : 'discussionRefresh';
    const request = this[refreshKey] = Symbol();
    const current = () => this.active() && this.page === page && this.section === section &&
      this.pageAbort === pageAbort && this.researchHome === home && this[refreshKey] === request &&
      (home ? home.homePageId === pageId : this.factList() === list);
    const sectionLabels = homeSections?.discussionLabels();
    const refs = new Set(sectionLabels?.keys());
    const buttonsByRef = new Map();
    for (const button of list.querySelectorAll('.wiki-discussion-button[data-subject^="fact:"]')) {
      const subject = discussions.subjectOf(button);
      if (!subject) continue;
      refs.add(subject.ref);
      if (!buttonsByRef.has(subject.ref)) buttonsByRef.set(subject.ref, []);
      buttonsByRef.get(subject.ref).push(button);
    }
    const cardButton = !sectionsOnly && this.card.card?.querySelector('.wiki-discussion-button[data-subject^="fact:"]');
    if (cardButton) {
      const subject = discussions.subjectOf(cardButton);
      if (subject && refs.has(subject.ref)) {
        if (!buttonsByRef.has(subject.ref)) buttonsByRef.set(subject.ref, []);
        buttonsByRef.get(subject.ref).push(cardButton);
      } else {
        void discussions.readCount(cardButton);
      }
    }
    const batchRefs = [...refs];
    if (!batchRefs.length) return true;
    const batchSize = discussions.countBatchSize;
    try {
      for (let start = 0; start < batchRefs.length; start += batchSize) {
        const countedAt = discussions.nextCountRead();
        const answer = await read('knowledge_page_discussion_counts', {
          wiki_id: this.wiki.id, page_id: pageId, refs: batchRefs.slice(start, start + batchSize),
          ...(!home && { disputed: true }),
        });
        if (answer.page_id !== pageId || !current()) return;
        for (const [ref, count] of Object.entries(answer.message_counts ?? answer.counts)) {
          const unread = answer.unread_counts?.[ref];
          if (sectionLabels?.has(ref)) homeSections.rememberDiscussionCount(ref, count, countedAt, unread);
          for (const button of buttonsByRef.get(ref) ?? []) {
            this.paintDiscussionMarksAfterPress(button === cardButton ? button.parentElement : list,
              () => current() && button.isConnected, () => {
                discussions.paintCount(button, count, discussions.subjectOf(button).label, countedAt, unread);
              });
          }
        }
      }
      return current();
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
    this.closePage();
    this.contentsAbort?.abort();
    this.search.dispose();
    this.pageAbort?.abort();
    this.sectionAbort?.abort();
    this.discussions?.dispose();
    this.closeFact();
    this.card.dispose();
    delete this.doc.body.dataset.topicWiki;
    this.host.replaceChildren();
  }
}
