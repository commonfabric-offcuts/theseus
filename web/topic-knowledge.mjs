import { checkPendingChange } from './pending-change.mjs';
import { wikiFactControl, wikiFactParts } from './wiki-fact-words.mjs';
import { finishPaint, finishUnpainted, loadTimedModule, timingCall } from './action-timing.mjs';
import { discussionMark, paintDiscussionMark, readDiscussionMarks, receiveDiscussionMarks } from './discussion-mark.mjs';
import { notTaken, NOT_TAKEN } from './api.mjs';
import { AGENT_PALETTE } from './author-colors.mjs';
import { messageOf } from './links.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { KnowledgeShelf } from './knowledge-shelf.mjs';
import { pinTile } from './pin-tile.mjs';
import { searchExcerpt } from './search-excerpt.mjs';
import { WikiDiscussions } from './wiki-discussions.mjs';
import { WikiTileMenu } from './wiki-tile-menu.mjs';
import { OutcomeKnowledgeSections } from './outcome-knowledge.mjs';
export { KnowledgePaste } from './knowledge-paste.mjs';

const count = value => value.toLocaleString();
const pluralFacts = value => count(value) + (value === 1 ? ' fact' : ' facts');
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const states = { current: 'Current', superseded: 'Replaced', retired: 'Retired', wrong: 'Disputed' };
const sourceLabels = { message: 'Message', page: 'Notebook page', file: 'File' };

function httpUrl(words) {
  try {
    const url = new URL(words);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch { /* The source picker explains an incomplete URL on submit. */ }
  return null;
}

function pathReference(words) {
  const split = words.lastIndexOf(':');
  if (split < 1 || !words.slice(0, split).trim() || !/^0*[1-9][0-9]*$/.test(words.slice(split + 1))) return null;
  return words;
}

const messageReference = words => /^m-[a-zA-Z0-9_-]+$/.test(words) ? words : messageOf(words)?.messageId;

// Keep ordinary search syntax intact. For a longer excerpt, use literal
// words so cutting the query cannot leave half a quoted phrase. Core counts
// Unicode code points and L/N/M/Co word runs (aim_next/search_query.py).
function messageSearchQuery(text) {
  const maxCharacters = 256, maxWords = 24;
  // A code point occupies at most two UTF-16 units. Only copy the prefix.
  const prefix = Array.from(text.slice(0, 2 * maxCharacters)).slice(0, maxCharacters).join('');
  const words = prefix.match(/[\p{L}\p{N}\p{M}\p{Co}]+/gu) ?? [];
  if (prefix === text && words.length <= maxWords) return text;
  return words.slice(0, maxWords).join(' ');
}

// Searches this topic's wiki pages and facts from the Knowledge home.
class KnowledgeSearch {
  constructor(owner) {
    this.owner = owner;
    this.root = owner.node('div', 'knowledge-home-search');
    const field = owner.node('label', 'knowledge-search-field');
    const glyph = owner.node('span', 'wiki-search-glyph');
    glyph.setAttribute('aria-hidden', 'true');
    this.input = owner.node('input');
    this.input.type = 'search';
    this.input.placeholder = 'Search facts and pages';
    this.input.setAttribute('aria-label', 'Search facts and pages');
    this.results = owner.node('div', 'knowledge-search-results');
    this.results.setAttribute('role', 'status');
    this.results.hidden = true;
    field.append(glyph, this.input);
    this.root.append(field, this.results);
    this.input.addEventListener('input', () => {
      clearTimeout(this.timer);
      this.request = null;
      this.results.hidden = true;
      this.results.replaceChildren();
      this.timer = setTimeout(() => this.run(), 150);
    });
  }

  async run() {
    const { owner } = this, query = this.input.value.trim(), request = this.request = Symbol();
    if ([...query].length < 2) {
      this.results.textContent = query ? 'Enter at least two letters.' : '';
      this.results.hidden = !query;
      return;
    }
    try {
      const { groups, partial } = await owner.view('search', {
        query,
        ...(owner.outcome ? { workspace_id: owner.topic.workspace_id, outcome_knowledge: true }
          : { topic_id: owner.topic.id, kinds: ['knowledge_page', 'knowledge'] }),
      });
      if (!owner.active() || this.request !== request) return;
      const row = (words, kind, open) => {
        const button = owner.button('', () => open(button), 'knowledge-search-row');
        button.append(owner.node('b', '', words), owner.node('span', '', kind));
        return button;
      };
      const rows = groups.flatMap(({ kind, results }) => results.map(result => {
        if (kind === 'knowledge_page') {
          const wiki = { id: result.match.wiki_id, name: result.match.wiki_name,
            topic_id: result.match.wiki_topic_id ?? owner.topic.id };
          return row(result.title, result.match.wiki_name, () => owner.openWiki(wiki, result.id));
        }
        if (kind === 'page') return row(result.title, 'Notebook page',
          opener => owner.outcomeSections.openPage(result.id, opener));
        const button = row(result.words ?? result.title, 'Fact', button => owner.showCard(result.id, button));
        if (result.linked_from) button.dataset.linkedFact = result.id;
        return button;
      }));
      if (partial) rows.push(owner.node('p', 'knowledge-status', 'Search was partial. Try more specific words.'));
      this.results.replaceChildren(...(rows.length ? rows : ['No matching facts or pages.']));
    } catch (error) {
      if (owner.active() && this.request === request) this.results.textContent = error.message || 'Couldn’t search.';
    } finally {
      if (owner.active() && this.request === request) this.results.hidden = false;
    }
  }
}

export class TopicKnowledge {
  constructor({ host, topic, pressHold, read, envelope, send, current, beginTiming, updateCount, updateKeeper, openSource, actorName, pendingActions, editorActions, detail, destinations, wikiWriting, discussion, discussResource, beginWikiChoice, rememberWiki, outcome }) {
    Object.assign(this, { host, topic, pressHold, read, envelope, send, current, beginTiming, updateCount, updateKeeper, openSource, actorName, pendingActions, editorActions, detail, wikiWriting, beginWikiChoice, rememberWiki });
    this.doc = host.ownerDocument;
    this.destinations = destinations ?? detail?.destinations;
    this.discussion = discussion;
    this.discussResource = discussResource;
    this.outcome = Boolean(outcome);
    this.groups = new Map();
    this.cursors = new Set();
    this.abort = new AbortController();
    this.cursor = null;
    this.card = this.node('aside', 'knowledge-card');
    this.card.id = detail ? 'pencil-fact-card' : 'knowledge-fact-card';
    this.card.setAttribute('aria-label', 'Fact card');
    this.card.hidden = true;
    if (detail) {
      host.replaceChildren(this.card);
      return;
    }
    this.summary = this.node('p', 'knowledge-summary');
    this.sectionCount = this.node('span', 'knowledge-section-count');
    this.status = this.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.list = this.node('div', 'knowledge-groups');
    this.list.id = 'knowledge-groups';
    this.more = this.button('More facts', () => this.load({ reset: this.retryReset }), 'knowledge-more');
    this.more.hidden = true;
    this.card.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      this.closeCard();
    });
    this.add = this.button('＋ Add a fact', () => this.edit(), 'knowledge-outline');
    this.add.hidden = true;
    const section = this.factsSection = this.node('section', 'knowledge-facts');
    section.setAttribute('aria-labelledby', 'knowledge-all-facts');
    const heading = this.node('h2', 'knowledge-small-caps', 'All facts');
    heading.id = 'knowledge-all-facts';
    const head = this.node('div', 'knowledge-section-head');
    this.factsBack = this.button('‹ Knowledge', () => this.showFacts(false), 'knowledge-link knowledge-facts-back');
    head.append(this.factsBack, heading, this.sectionCount, this.add);
    this.columns = this.node('div', 'knowledge-columns');
    this.columns.append(this.list, this.card);
    section.append(head, this.status, this.columns, this.more);
    const eyebrow = this.node('p', 'knowledge-small-caps knowledge-eyebrow', 'Knowledge');
    this.home = this.node('div', 'topic-knowledge-home');
    if (this.outcome) this.home.dataset.outcomeKnowledge = '';
    this.wikis = this.node('nav', 'topic-wikis');
    this.wikis.setAttribute('aria-label', 'Wikis');
    this.wikis.hidden = true;
    this.wikiRows = this.node('div', 'topic-wiki-rows');
    this.wikiTileMenu = new WikiTileMenu(this);
    this.wikiSlots = Infinity;
    this.wikiMore = this.button('More wikis', () => this.moreWikis(), 'knowledge-more');
    this.newWikiButton = this.button('', () => this.newWiki(), 'knowledge-new-wiki');
    const add = pinTile(this.doc, this.newWikiButton);
    add.icon.textContent = '+';
    add.title.textContent = 'New wiki';
    this.newWikiButton.title = 'New wiki';
    this.newWikiButton.hidden = true;
    const wikiGrid = this.node('div', 'topic-wiki-grid');
    wikiGrid.append(this.wikiRows, this.newWikiButton);
    this.wikis.append(wikiGrid, this.wikiMore);
    // The strip can narrow when the Notebook docks, even without a window resize.
    const Observer = this.doc.defaultView?.ResizeObserver;
    if (Observer) {
      this.shelfObserver = new Observer(([entry]) => {
        if (!entry.contentRect.width || this.wikisExpanded) return;
        const style = this.doc.defaultView.getComputedStyle(wikiGrid);
        const columns = style.gridTemplateColumns.trim().split(/\s+/).filter(Boolean);
        const slots = columns.length * Number(style.getPropertyValue('--wiki-rows'));
        if (!Number.isFinite(slots) || slots < 1 || this.wikiSlots === slots) return;
        this.wikiSlots = slots;
        this.fitWikis();
      });
      this.shelfObserver.observe(wikiGrid);
    }
    this.tell = this.button('', () => {
      if (this.singleWiki) this.wikiWriting.tell(this.singleWiki, null, { opener: this.tell });
      else this.wikiWriting.tellTopicKeeper(this.keeper, this.tell);
    }, 'knowledge-outline knowledge-tell');
    this.tell.hidden = true;
    const homeHead = this.node('header', 'knowledge-home-head');
    homeHead.append(eyebrow, this.summary, this.tell);
    this.homeSearch = new KnowledgeSearch(this);
    this.allFacts = this.button('', () => this.showFacts(true), 'knowledge-all-facts');
    this.allCount = this.node('span');
    this.allFacts.append(this.node('b', '', 'All facts'), this.allCount);
    this.home.append(homeHead, this.homeSearch.root, this.wikis);
    const materials = this.node('section', 'knowledge-materials');
    const materialsHead = this.materialsHead = this.node('div', 'knowledge-materials-head');
    const materialsTitle = this.node('h2', 'knowledge-small-caps', 'Notes, files and links');
    materialsTitle.id = 'knowledge-materials-title';
    materials.setAttribute('aria-labelledby', materialsTitle.id);
    materialsHead.append(materialsTitle);
    this.resources = this.node('div', 'knowledge-resources');
    this.resourceStatus = this.node('div', 'knowledge-resource-status');
    materials.append(materialsHead, this.resources, this.resourceStatus);
    this.home.append(materials, this.allFacts);
    if (outcome) this.outcomeSections = new OutcomeKnowledgeSections(this, outcome);
    this.home.append(section);
    this.paintHomeView();
    host.replaceChildren(this.home);
    this.phone = this.doc.defaultView.matchMedia('(max-width: 760px), (pointer: coarse)');
    host.hidden = false;
  }

  node(tag, classes, text = '') {
    const node = this.doc.createElement(tag);
    node.className = classes;
    node.textContent = text;
    return node;
  }

  button(text, action, classes = 'knowledge-link') {
    const button = this.node('button', classes, text);
    button.type = 'button';
    button.onclick = action;
    return button;
  }

  active() { return !this.abort.signal.aborted && !this.wikiWriting?.api?.signedOut && this.current(); }

  async view(name, args, current = () => this.active()) {
    return this.read(name, args, this.abort.signal, current);
  }

  scope() {
    return this.outcome ? { workspace_id: this.topic.workspace_id } : { topic_id: this.topic.id };
  }

  load({ reset = false, read = null } = {}) {
    if (this.detail) return this.detail.refresh();
    if (this.loading) {
      return reset ? this.loading.catch(() => {}).then(() => {
        if (this.active()) return this.load({ reset, read });
      }) : this.loading;
    }
    this.loading = this.loadPage(reset, read).finally(() => {
      this.loading = null;
      this.more.disabled = false;
    });
    return this.loading;
  }

  async loadPage(reset, read) {
    const cursor = reset ? null : this.cursor;
    this.more.disabled = true;
    if (!read) this.status.textContent = 'Loading facts…';
    try {
      const args = { ...this.scope(), ...(cursor ? { cursor } : {}) };
      const name = this.outcome ? 'outcome_knowledge_facts' : 'knowledge';
      const answer = await (read ? read(name, args) : this.view(name, args));
      if (!this.active()) return;
      if ((!this.outcome && answer.topic_id !== this.topic.id) || answer.outcome.id !== this.topic.workspace_id)
        throw Error('The facts belong to a different topic.');
      const empty = this.outcome ? 'No facts in this outcome yet.' : 'No facts in this topic yet.';
      const firstPage = cursor ? null : JSON.stringify(answer);
      if (firstPage && firstPage === this.firstPage && this.cursors.size === 1 && !this.retryReset) {
        this.status.textContent = this.groups.size ? '' : empty;
        return;
      }
      const menuAnchor = !cursor && this.factMenu?.root.contains(this.doc.activeElement) ? this.factMenu.anchor : null;
      if (!cursor) {
        this.firstPage = firstPage;
        this.factMenu?.close(false);
        this.groups.clear();
        this.cursors.clear();
        this.list.replaceChildren();
      }
      if (this.outcome) this.appendNewestFacts(answer.items);
      else for (const group of answer.groups) this.appendGroup(group);
      this.factCount = answer.current_count ?? this.factCount;
      if (!cursor) this.unplaced = answer.unplaced_count;
      this.paintSummary();
      this.sectionCount.textContent = this.outcome ? 'Newest first' : count(this.factCount) + ' · by subject';
      this.updateCount(this.factCount);
      this.add.hidden = this.outcome;
      this.cursor = this.cursors.has(answer.next_cursor) ? null : answer.next_cursor;
      this.cursors.add(this.cursor);
      this.retryReset = false;
      this.more.textContent = 'More facts';
      this.more.hidden = !this.cursor;
      this.status.textContent = this.groups.size ? '' : empty;
      this.restoreCardFocus();
      if (menuAnchor) this.replacementButton(menuAnchor).focus({ preventScroll: true });
    } catch (error) {
      if (!this.active()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        this.cursor = this.firstPage = null;
        this.cursors.clear();
        this.factMenu?.close(false);
        this.groups.clear();
        this.list.replaceChildren();
        this.dialog?.close();
        this.closeCard();
        this.add.hidden = true;
        this.summary.textContent = this.sectionCount.textContent = '';
        this.updateCount(null);
        this.more.hidden = true;
        this.status.textContent = 'Knowledge is available to outcome members.';
        return;
      }
      if (read) throw error;
      this.retryReset = reset;
      this.status.textContent = error.message || 'Couldn’t open Knowledge.';
      this.more.textContent = 'Retry';
      this.more.hidden = false;
    }
  }

  // Every home starts on the shelves. A direct fact link can still open the list.
  showFacts(open, focus = true) {
    if (open) this.wikiTileMenu.close();
    this.factsOpen = open;
    this.paintHomeView();
    if (focus) (open ? this.factsBack : this.allFacts).focus({ preventScroll: true });
    if (focus) this.home.scrollIntoView({ block: 'nearest' });
  }

  paintHomeView() {
    this.home.dataset.view = this.factsOpen ? 'facts' : 'cards';
  }

  paintTell(answer) {
    this.keeper = answer.shared_keeper ?? null;
    if (!this.wikiFrame) this.updateKeeper?.(this.keeper?.id);
    this.singleWiki = answer.wiki_count === 1 && answer.items.length === 1
      ? { ...answer.items[0], topic_id: answer.topic_id } : null;
    const canTell = this.singleWiki ? this.wikiWriting?.tell : this.wikiWriting?.tellTopicKeeper;
    this.tell.hidden = !this.keeper || !canTell || this.keeper.id === this.wikiWriting?.bootstrap?.actor;
    const words = this.keeper ? '✦ Tell ' + this.keeper.name + '…' : '';
    if (this.tell.textContent !== words) this.tell.textContent = words;
  }

  mountShelf(rail, expanded) {
    return this.shelf = new KnowledgeShelf(this, rail, expanded);
  }

  wikiCard(open, wiki, mark) {
    const { icon, title } = pinTile(this.doc, open);
    const book = this.node('span', 'topic-wiki-book');
    const learns = wiki.purpose === 'learns';
    book.dataset.initials = wiki.name.trim().split(/\s+/u, 2).map(word => [...word][0]).join('').toUpperCase();
    if (learns) book.dataset.learns = '';
    if (wiki.fact_count === 0) book.dataset.empty = '';
    icon.append(book);
    title.classList.add('topic-wiki-label');
    title.textContent = wiki.name;
    open.title = wiki.name;
    const meta = this.node('span', 'topic-wiki-meta');
    const byline = this.node('span', 'topic-wiki-keeper');
    if (learns) byline.append(this.node('span', 'topic-wiki-purpose', 'Learns'), ' · ');
    byline.append(wiki.keeper?.name ?? 'no keeper yet');
    const credit = this.node('span', 'topic-wiki-credit');
    credit.append(byline);
    meta.append(credit);
    if (wiki.fact_count != null) {
      credit.append(' ·');
      meta.append(this.node('span', 'topic-wiki-count', ' ' + pluralFacts(wiki.fact_count)));
    }
    meta.id = 'topic-wiki-meta-' + wiki.id;
    open.setAttribute('aria-label', wiki.name + (learns ? ' Learns' : ''));
    open.setAttribute('aria-describedby', meta.id);
    open.append(meta, mark);
  }

  // Reserve a place for New wiki. Concealed entries stay out of the Tab order
  // and can be revealed without another read before fetching the next page.
  fitWikis() {
    const rows = [...this.wikiRows.children];
    const limit = Math.max(1, this.wikiSlots - (this.newWikiButton.hidden ? 0 : 1));
    const focus = this.wikiTileMenu.focusedControl();
    if (rows.findIndex(row => row.contains(focus)) >= limit) this.wikisExpanded = true;
    rows.forEach((row, index) => {
      row.hidden = row.querySelector('.topic-wiki-choice').hidden = !this.wikisExpanded && index >= limit;
    });
    this.wikiMore.hidden = !this.wikiRetry && !this.wikiCursor && !rows.some(row => row.hidden);
  }

  moreWikis() {
    const first = [...this.wikiRows.children].find(row => row.hidden);
    if (!first || this.wikiRetry) return this.loadWikis(this.wikiCursor);
    this.wikisExpanded = true;
    this.fitWikis();
    first.querySelector('.topic-wiki-choice').focus();
  }

  async loadWikis(cursor = null, read = null) {
    if (this.loadingWikis) {
      return read ? this.loadingWikis.then(() => this.active() && this.loadWikis(cursor, read)) : this.loadingWikis;
    }
    const moreFocused = this.doc.activeElement === this.wikiMore;
    this.wikiMore.disabled = true;
    const work = async () => {
      try {
        const args = { ...this.scope(), ...(cursor ? { cursor } : {}) };
        const name = this.outcome ? 'outcome_knowledge_wikis' : 'knowledge_wikis';
        const answer = await (read ? read(name, args) : this.view(name, args));
        if (!this.active()) return;
        if (this.outcome ? answer.workspace_id !== this.topic.workspace_id : answer.topic_id !== this.topic.id)
          throw Error('These wikis belong to a different place.');
        while (this.active() && this.pressHold?.within(this.wikiRows)) await this.pressHold.over();
        if (!this.active()) return;
        const focus = this.wikiTileMenu.focusedControl();
        const focused = this.wikiRows.contains(focus) ? focus.closest('.topic-wiki-tile')?.wiki.id : undefined;
        const focusSelector = focus?.classList?.contains('topic-wiki-menu') ? '.topic-wiki-menu' : '.topic-wiki-choice';
        const refs = answer.items.map(wiki => wiki.id);
        if (!this.outcome) this.wikiUnread = receiveDiscussionMarks(this.wikiUnread, answer, refs);
        const rows = answer.items.map((wiki, index) => {
          const target = { ...wiki, topic_id: wiki.topic_id ?? answer.topic_id };
          const open = this.button('', () => this.openWiki(target), 'topic-wiki-choice');
          open.dataset.wikiId = wiki.id;
          const mark = discussionMark(this.doc);
          paintDiscussionMark(mark, this.wikiUnread?.counts[wiki.id]);
          this.wikiCard(open, wiki, mark);
          // Preserve an unchanged fold, but allow focus to follow a reordered wiki
          // into the overflow. fitWikis then keeps that focused tile visible.
          const tile = this.wikiTileMenu.tile(open, target, answer.can_create === true);
          if (!cursor && wiki.id !== focused && this.wikiRows.children[index]?.hidden) tile.hidden = open.hidden = true;
          return tile;
        });
        if (cursor) {
          // A full first page may have fit without a local fold. Show the
          // requested page immediately even in that case.
          this.wikisExpanded = true;
          this.wikiRows.append(...rows);
        } else if (this.wikiTileMenu.replaceRows(rows)) {
          rows.find(row => row.wiki.id === focused)?.querySelector(focusSelector).focus({ preventScroll: true });
        }
        this.wikiCursor = answer.next_cursor;
        this.wikiRetry = false;
        this.wikiMore.textContent = 'More wikis';
        if (!cursor || !this.outcome) this.newWikiButton.hidden = answer.can_create !== true || !this.wikiWriting?.bootstrap;
        this.wikis.hidden = this.newWikiButton.hidden && !this.wikiRows.childElementCount;
        this.fitWikis();
        this.wikiCount = answer.wiki_count ?? (this.outcome ? this.wikiCount : this.wikiRows.childElementCount);
        if (!this.outcome) this.paintTell(answer);
        this.paintSummary();
        this.paintHomeView();
        // Disabling More during the read may have returned focus to the body.
        if (cursor && moreFocused && this.wikiMore.hidden &&
            (this.doc.activeElement === this.wikiMore || this.doc.activeElement === this.doc.body)) rows[0]?.querySelector('.topic-wiki-choice').focus();
      } catch (error) {
        if (!this.active()) return;
        if (error.details?.error?.code === 'FORBIDDEN') {
          this.closeWiki(false, true);
          this.keeper = null;
          this.updateKeeper?.();
          this.wikiTileMenu.close();
          this.wikiRows.replaceChildren();
          this.newWikiButton.hidden = true;
          this.wikis.hidden = this.tell.hidden = true;
          this.wikiCount = 0;
          this.paintSummary();
          this.paintHomeView();
        } else if (read) throw error;
        else {
          this.wikis.hidden = false;
          this.wikiMore.hidden = false;
          this.wikiRetry = true;
          this.wikiMore.textContent = 'Retry wikis';
          this.paintHomeView();
        }
      }
    };
    this.loadingWikis = work().finally(() => {
      this.loadingWikis = null;
      this.wikiMore.disabled = false;
    });
    return this.loadingWikis;
  }

  paintSummary() {
    if (this.factCount == null) return;
    this.summary.textContent = pluralFacts(this.factCount) + (this.wikiCount == null ? '' :
      ' · ' + count(this.wikiCount) + (this.wikiCount === 1 ? ' wiki' : ' wikis'));
    this.allCount.textContent = '· ' + count(this.factCount) + (this.outcome || !this.factCount && !this.wikiCount ? '' : ' · by subject') +
      (this.unplaced && (this.outcome || this.wikiCount) ? ' · ' + count(this.unplaced) + ' not in a wiki yet' : '') + ' ›';
  }

  async newWiki(from = null, { restoring = false } = {}) {
    if (!this.active() || this.openingNewWiki || this.newWikiSheet || !this.wikiWriting?.bootstrap ||
        (from ? !from.current() : this.newWikiButton.hidden)) return;
    const opener = from?.opener ?? this.newWikiButton;
    this.openingNewWiki = true;
    opener.disabled = true;
    try {
      const { NewWikiSheet, loadNewWikiStyle } = await import('./wiki-new-wiki.mjs');
      if (!this.active()) return;
      await loadNewWikiStyle(this.doc);
      if (!this.active() || (from && !from.current())) return;
      const sheet = new NewWikiSheet({
        host: this.host, opener, topic: from ? { id: from.topicId } : this.topic, bootstrap: this.wikiWriting.bootstrap,
        // Undo of a discard reopens the restored draft exactly as it was,
        // even when the previous destination change was itself undone.
        suggestion: from && !restoring ? { wikiId: from.wikiId, id: from.suggestion.id, name: from.suggestion.name } : null,
        read: this.view.bind(this), envelope: this.envelope, send: this.send, restoreFocus: from?.restoreFocus,
        current: () => this.active() && this.newWikiSheet === sheet && (!from || from.current()),
        openWiki: (wiki, pageId, source, requested) => {
          const destination = from?.workspaceId ? { ...wiki, workspace_id: from.workspaceId } : wiki;
          if (from && source?.wiki_id === from.wikiId && source.suggestion_id === from.suggestion.id) {
            return from.created(destination);
          }
          return this.openWiki(destination, pageId, Boolean(pageId), requested);
        },
        reopen: async () => {
          const activeSource = from?.current();
          if (from && !activeSource && from.topicId !== this.topic.id) return false;
          const reopened = await this.newWiki(activeSource ? from : null, { restoring: true });
          return Boolean(reopened?.dialog?.open);
        },
        closed: () => { if (this.newWikiSheet === sheet) this.newWikiSheet = null; },
      });
      this.newWikiSheet = sheet;
      await sheet.show();
      return sheet;
    } catch (error) {
      this.newWikiSheet?.dispose();
      if (from) {
        if (from.current()) from.failed(error.message || 'Couldn’t open the New wiki sheet.');
      } else if (this.active()) {
        this.wikis.querySelector('[role=status]')?.remove();
        const status = this.node('p', 'knowledge-status', error.message || 'Couldn’t open the New wiki sheet.');
        status.setAttribute('role', 'status');
        this.wikis.append(status);
      }
    } finally {
      this.openingNewWiki = false;
      if (this.active()) opener.disabled = false;
    }
  }

  async openWiki(wiki, pageId = null, refreshContents = false, requested = () => true, remember = true,
    { initialOverview = !pageId } = {}) {
    if (!this.active() || !requested()) return;
    this.wikiTileMenu?.close();
    if (this.wikiOpening?.id === wiki.id && this.wikiOpening.pageId === pageId &&
        this.wikiOpening.initialOverview === initialOverview && this.wikiOpening.requested()) return;
    const selected = remember && this.beginWikiChoice?.();
    let replaced = false;
    if (selected) {
      const still = requested;
      // The caller's check can belong to the frame this opening closes.
      requested = () => (replaced || still()) && selected();
    }
    if (this.fileDiscussions) {
      if (!await this.closeFileDiscussion() || !this.active() || !requested()) return;
    }
    const existing = this.wikiFrame;
    if (existing?.wiki.id === wiki.id && existing.active()) {
      if (pageId) {
        if (refreshContents) await existing.loadContents();
        if (existing.active() && requested()) {
          await existing.openPage(pageId, true, null, null, undefined, { current: requested, explicit: remember });
        }
      }
      return existing;
    }
    const opening = this.wikiOpening = { id: wiki.id, pageId, requested, initialOverview };
    const timing = timingCall(this, 'beginTiming', 'wiki_open');
    let loadingFrame = false;
    const current = () => this.active() && this.wikiOpening === opening;
    const status = this.node('p', 'knowledge-status', 'Opening wiki…');
    status.setAttribute('role', 'status');
    this.wikis.querySelector('[role=status]')?.remove();
    this.wikis.append(status);
    try {
      const module = await loadTimedModule(timing, async () => {
        const loaded = await import('./wiki-page-frame.mjs');
        if (current() && requested()) await loaded.loadWikiFrameStyle(this.doc);
        return loaded;
      });
      const { WikiPageFrame } = module;
      if (!current() || !requested()) { status.remove(); return; }
      if (!this.closeWiki(false)) { status.remove(); return; }
      replaced = true;
      this.wikiOpening = opening;
      const host = this.node('div', 'wiki-page-frame');
      const workspaceId = wiki.workspace_id ?? this.topic.workspace_id;
      const frame = new WikiPageFrame({
        host, wiki, read: this.read, initialOverview, current: () => this.active() && this.wikiFrame === frame,
        beginTiming: this.beginTiming, openingTiming: pageId ? null : timing,
        writing: this.wikiWriting && { ...this.wikiWriting, workspaceId, topicId: this.topic.id,
          envelope: this.envelope, pendingActions: this.pendingActions },
        openWiki: (destination, id, requested) => this.openWiki(destination, id, false, requested),
        back: () => {
          if (!this.closeWiki()) return;
          this.beginWikiChoice?.();
          this.rememberWiki?.(undefined, undefined, true);
        },
        beginWikiChoice: this.beginWikiChoice,
        rememberPage: (id, explicit) => this.rememberWiki?.(wiki, id, explicit),
        discussion: this.discussion,
        parentCurrent: () => this.active(),
        onArchive: async () => {
          if (this.wikiFrame === frame && this.closeWiki(false, true)) {
            this.beginWikiChoice?.();
            this.rememberWiki?.(undefined, undefined, true);
          }
          if (this.active()) await this.loadWikis();
        },
        onRestore: async wiki => {
          if (!this.active()) return;
          await this.loadWikis();
          if (this.active()) await this.openWiki(wiki);
        },
        proposals: { pressHold: this.pressHold, envelope: this.envelope, send: this.send, openSource: this.openSource, pendingActions: this.pendingActions,
          startWiki: this.wikiWriting && (source => this.newWiki(source)) },
        research: {
          workspaceId, envelope: this.envelope, send: this.send,
          pendingActions: this.pendingActions, openSource: this.openSource,
        },
        factCard: (host, current, layout) => new TopicKnowledge({
          host, current, read: this.read, envelope: this.envelope, send: this.send,
          openSource: this.openSource, actorName: this.actorName, pendingActions: this.pendingActions,
          editorActions: this.editorActions,
          detail: { refresh: () => frame.refresh().catch(() => {}), focus: () => frame.pageBody.querySelector('h2')?.focus(),
            destinations: this.destinations, layout,
            fieldsFact: id => frame.fieldTable?.facts.get(id),
            fieldQuestion: fact => frame.fieldQuestionControls(fact),
            releaseFieldQuestion: () => frame.releaseFieldQuestion(),
            sourceDiscussion: (row, source, topicId) => frame.discussions?.attach(row, {
              kind: 'file', ref: source.ref, topicId: source.topic_id ?? topicId, label: source.label || source.ref,
            }),
            factDiscussion: (row, fact) => frame.attachCardDiscussion(row, fact),
            refreshFileDiscussions: () => frame.discussions?.refreshFileCounts(),
            closeDiscussion: force => frame.discussions?.closeIn(host, force),
          },
        }),
      });
      this.wikiFrame = frame;
      this.hideHome();
      this.host.append(host);
      frame.pageBody.querySelector('h2')?.focus({ preventScroll: true });
      status.remove();
      loadingFrame = true;
      const requestedFrame = () => current() && requested();
      await this.loadWikiFrame(frame, pageId, timing, requestedFrame, { current: requested, explicit: remember });
      if (requestedFrame()) {
        this.updateKeeper?.(frame.wiki.keeper_id ?? frame.wiki.keeper?.id);
        if (remember && !pageId) this.rememberWiki?.(wiki, undefined, true);
        return frame;
      }
    } catch (error) {
      if (current() && requested()) status.textContent = error.message || 'Couldn’t open this wiki.';
      else status.remove();
    } finally {
      if (!loadingFrame) finishUnpainted(timing, 'wiki_content_dom');
      if (this.wikiOpening === opening) this.wikiOpening = null;
      if (!this.active()) status.remove();
    }
  }

  async loadWikiFrame(frame, pageId, timing, current, request) {
    const home = !pageId && frame.researchOpening;
    const settle = () => finishUnpainted(timing, 'wiki_content_dom');
    // Research Home has its own asynchronous first paint. Keep the sample
    // with that paint while callers can continue using the opened frame.
    if (home && timing) void home.ready.then(settle, settle);
    try {
      const loaded = await frame.loadContents(null, null, timing);
      if (pageId && frame.active() && !frame.pageId && !frame.proposalOpening && current()) {
        await frame.openPage(pageId, true, null, null, undefined, request, timing);
      } else if (!pageId && !home && loaded && current()) finishPaint(timing, 'wiki_content_dom');
    } finally {
      if (!home) settle();
    }
  }

  get atOverview() { return !this.wikiFrame && !this.linkNotice && !this.fileDiscussions && !this.factsOpen; }

  get activeDiscussions() { return this.fileDiscussions ?? this.wikiFrame?.discussions; }

  canLeave() { return this.activeDiscussions?.canLeave() !== false; }

  hideHome() {
    this.wikiTileMenu.close();
    this.home.hidden = true;
  }

  async closeFileDiscussion() {
    const discussion = this.fileDiscussions;
    if (discussion && !await discussion.fold(false)) return false;
    if (this.fileDiscussions !== discussion) return !this.fileDiscussions;
    discussion?.dispose();
    this.fileDiscussions = null;
    this.fileDiscussionHost?.remove();
    this.fileDiscussionHost = null;
    if (this.home) this.home.hidden = Boolean(this.wikiFrame);
    return true;
  }

  async openFileDiscussion(subject, requested) {
    if (!this.active() || !requested() || !this.discussion || !this.closeWiki()) return false;
    if (!await this.closeFileDiscussion() || !requested()) return false;
    const { loadWikiFrameStyle } = await import('./wiki-page-frame.mjs');
    await loadWikiFrameStyle(this.doc);
    if (!this.active() || !requested()) return false;
    const host = this.fileDiscussionHost = this.node('section', 'knowledge-file-discussion');
    const title = this.node('h2', '', subject.label);
    const close = this.button('Back to Knowledge', async () => {
      if (await this.closeFileDiscussion()) this.wikis.querySelector('button')?.focus();
    }, 'knowledge-link');
    const row = this.node('div', 'wiki-source-file');
    host.append(close, title, row);
    this.home.before(host);
    this.hideHome();
    const frame = {
      doc: this.doc, host, active: () => this.active() && this.fileDiscussionHost === host,
      node: (...args) => this.node(...args), button: (...args) => this.button(...args),
      view: (name, args, signal, current) => this.read(name, args, signal, current),
      paintDiscussionMarksAfterPress: (_row, current, paint) => { if (current()) paint(); },
    };
    const discussions = this.fileDiscussions = new WikiDiscussions(frame, this.discussion);
    const button = discussions.attach(row, subject);
    await discussions.fileCountsReady();
    if (!frame.active() || !requested() || button.hidden) return false;
    await discussions.open(row, button, subject);
    if (!frame.active() || !requested()) return false;
    return subject.messageId ? discussions.focusMessage(subject.messageId) : Boolean(discussions.active);
  }

  async showClosedWikiAddress(paint, current) {
    if (!this.closeWiki(false)) return false;
    const notice = this.linkNotice = this.node('div', 'wiki-link-address');
    this.hideHome();
    this.host.append(notice);
    const attached = () => current() && this.linkNotice === notice;
    await paint(notice, attached);
    return attached();
  }

  closeWiki(restore = true, force = false) {
    const frame = this.wikiFrame;
    if (!force && frame?.discussions?.canLeave() === false) return false;
    this.wikiOpening = null;
    this.linkNotice?.remove();
    this.linkNotice = null;
    if (this.home) this.home.hidden = false;
    if (!frame) return true;
    this.wikiFrame = null;
    this.updateKeeper?.(this.keeper?.id);
    if (this.newWikiSheet?.frame === frame) this.newWikiSheet.dispose();
    frame.dispose();
    frame.host.remove();
    if (restore) [...this.wikiRows.children].find(tile => tile.wiki.id === frame.wiki.id)
      ?.querySelector('.topic-wiki-choice').focus({ preventScroll: true });
    return true;
  }

  paintWikiDiscussionMarks(answer, refs = answer.items.map(wiki => wiki.id)) {
    this.wikiUnread = receiveDiscussionMarks(this.wikiUnread, answer, refs);
    for (const row of this.wikiRows.children) {
      paintDiscussionMark(row.querySelector('.discussion-unread'), this.wikiUnread.counts[row.wiki.id]);
    }
  }

  async refreshDiscussions(read) {
    if (!this.active()) return;
    try {
      const wikiRows = async () => {
        if (this.outcome) return;
        const topicId = this.topic.id;
        const refs = [...this.wikiRows.children].map(row => row.wiki.id);
        for await (const marks of readDiscussionMarks(read, 'knowledge_wikis', { topic_id: topicId }, refs)) {
          if (!this.active() || marks.answer.topic_id !== topicId) return;
          const paint = () => {
            if (!this.active()) return;
            if (this.pressHold?.within(this.wikiRows)) void this.pressHold.over().then(paint);
            else this.paintWikiDiscussionMarks(marks.answer, marks.refs);
          };
          paint();
        }
      };
      await Promise.all([wikiRows(), this.wikiFrame?.refreshDiscussions(read), this.fileDiscussions?.refresh()]);
    } catch (error) {
      if (!this.active()) return;
      if (error.details?.error?.code !== 'FORBIDDEN') throw error;
      this.closeWiki(false, true);
      this.wikiTileMenu.close();
      this.wikiRows.replaceChildren();
      this.newWikiButton.hidden = true;
      this.wikis.hidden = true;
    }
  }

  async reread(read) {
    await this.loadWikis(null, read);
    await this.wikiFrame?.refresh(read);
    await this.load({ reset: true, read });
    this.invalidated = false;
    await this.rereadCard(read);
  }

  async rereadCard(read) {
    if (this.active() && this.cardId) await this.showCard(this.cardId, this.cardOpener, false, read);
  }

  rereadNoteMentions(read, messageId) {
    if (this.active()) return this.wikiFrame?.notesTab?.mentions.messageChanged(read, messageId);
  }

  rereadNotePeople() {
    if (this.active()) return this.wikiFrame?.notesTab?.mentions.loadTeam(true);
  }

  async refreshSearchCard(anchor) {
    if (!this.active() || !this.cardId) return;
    if (!this.cardSnapshot) {
      // The first read must finish its Search revision check before any content can paint.
      this.searchRecheck = { request: this.cardRequest, requireCurrent: this.cardId === anchor };
      return;
    }
    await this.showCard(this.cardId, this.cardOpener, false, this.view.bind(this), { requireCurrent: this.cardId === anchor });
  }

  appendGroup({ subject, current_count: currentCount, facts }) {
    let group = this.groups.get(subject);
    if (!group) {
      const section = this.node('section', 'knowledge-group');
      const heading = this.node('h3', 'knowledge-small-caps');
      const list = this.node('ul', 'knowledge-rows');
      section.append(heading, list);
      this.list.append(section);
      group = { heading, list, seen: new Set() };
      this.groups.set(subject, group);
    }
    group.heading.replaceChildren(this.node('span', '', subject),
      this.node('span', 'knowledge-group-count', count(currentCount)));
    this.appendFactRows(group, facts);
  }

  appendNewestFacts(facts) {
    if (!facts.length) return;
    let group = this.groups.get(null);
    if (!group) {
      group = { list: this.node('ul', 'knowledge-rows'), seen: new Set() };
      this.groups.set(null, group);
      this.list.append(group.list);
    }
    this.appendFactRows(group, facts);
  }

  appendFactRows(group, facts) {
    for (const fact of facts) {
      if (group.seen.has(fact.fact_id)) continue;
      group.seen.add(fact.fact_id);
      const row = this.node('li', 'knowledge-row');
      const line = this.node('div', 'knowledge-fact-line');
      const words = this.factButton(fact);
      line.append(words);
      if (fact.in_context) line.append(this.contextMark());
      if (fact.state === 'wrong') line.append(this.node('span', 'knowledge-disputed', 'Disputed'));
      const actions = this.button('⋯', () => this.showActions(fact, actions), 'knowledge-fact-actions');
      actions.setAttribute('aria-label', 'Actions for ' + words.textContent);
      actions.setAttribute('aria-haspopup', 'menu');
      actions.setAttribute('aria-expanded', 'false');
      actions.dataset.actionFactId = fact.fact_id;
      line.append(actions);
      const meta = this.node('div', 'knowledge-fact-meta');
      this.addSources(meta, fact.sources, true);
      if (meta.childElementCount) this.addSourceSeparator(meta);
      meta.append(this.node('span', '', this.actorName(fact.author_id) + ' · ' + date.format(fact.created_ms)));
      row.append(line);
      if (fact.linked_from) {
        const origin = fact.linked_from;
        actions.dataset.linkedFact = fact.fact_id;
        const source = this.node('div', 'knowledge-linked-from', '↗ from ');
        const chip = this.node('span', 'knowledge-outcome', origin.title);
        if (AGENT_PALETTE.includes(origin.color)) chip.dataset.color = origin.color;
        source.append(chip);
        row.append(source);
      }
      row.append(meta);
      if (fact.supersedes) this.appendHistory(row, fact.supersedes, fact.created_ms);
      group.list.append(row);
    }
  }

  factActions(fact) {
    const actions = [];
    if (fact.state === 'current') {
      actions.push({ key: 'pin', label: fact.pinned ? 'Unpin' : 'Pin', glyph: fact.pinned ? 'unpin' : 'star' });
    }
    actions.push({ key: 'correct', label: 'Correct…', glyph: 'pencil' },
      { key: 'retire', label: 'Retire', glyph: 'trash' });
    if (fact.state === 'current' && this.destinations) actions.push({ key: 'link', label: 'Link into…', glyph: 'link' });
    return actions;
  }

  showActions(fact, anchor) {
    const items = this.factActions(fact).map(action => ({ ...action, act: async () => {
      const opened = await this.showCard(fact.fact_id, anchor);
      if (!opened || !this.active() || this.cardId !== fact.fact_id ||
          this.cardOpener?.dataset.actionFactId !== fact.fact_id) return;
      if (opened.fact_revision !== fact.fact_revision) {
        this.card.querySelector('.knowledge-status').textContent = 'This fact changed. Review its actions and try again.';
        return;
      }
      this.card.querySelector(`[data-fact-action="${action.key}"]`)?.click();
    } }));
    this.factMenu = openMessageMenu({ anchor, items, label: 'Fact actions', sheet: this.phone?.matches, fit: true,
      selectRow: false, doc: this.doc, win: this.doc.defaultView });
  }

  contextMark() {
    const mark = this.node('span', 'knowledge-in-context');
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', 'In agents’ work context');
    return mark;
  }

  factButton(fact, classes = 'knowledge-fact-words') {
    const opener = this.factOpener(fact, classes);
    return wikiFactControl(this.doc, opener, wikiFactParts(this.doc, fact.words), classes);
  }

  factOpener(fact, classes = 'knowledge-fact-words') {
    const words = this.button(fact.words, () => this.showCard(fact.fact_id, words), classes);
    words.dataset.factId = fact.fact_id;
    if (fact.linked_from) words.dataset.linkedFact = fact.fact_id;
    words.setAttribute('aria-controls', this.card.id);
    return words;
  }

  appendHistory(row, earlier, replacedMs) {
    const line = this.node('div', 'knowledge-history');
    line.append(this.factButton(earlier, 'knowledge-history-words'),
      this.node('span', '', 'replaced ' + date.format(replacedMs)));
    row.append(line);
    const more = this.button('Earlier versions ›', async () => {
      more.disabled = true;
      try {
        const fact = await this.readFact(earlier.fact_id);
        if (!this.active() || !row.isConnected) return;
        more.remove();
        if (fact.supersedes) {
          this.appendHistory(row, fact.supersedes, fact.created_ms);
          row.lastElementChild.focus();
        } else {
          line.firstElementChild.focus();
        }
      } catch {
        if (this.active()) more.textContent = 'Retry earlier versions';
      } finally { more.disabled = false; }
    }, 'knowledge-earlier');
    row.append(more);
  }

  addSourceSeparator(host) {
    const separator = this.node('span', '', '·');
    separator.setAttribute('aria-hidden', 'true');
    host.append(separator);
  }

  sourceControl(source, label, className = 'knowledge-source') {
    const url = source.kind === 'url' && httpUrl(source.ref);
    let control;
    if (url) {
      control = this.node('a', className, label);
      control.href = url;
      control.target = '_blank';
      control.rel = 'noopener noreferrer';
    } else if (['message', 'page', 'file'].includes(source.kind)) {
      control = this.button(label, () => this.openSource(source, control), className);
    } else {
      control = this.node('span', className, label);
    }
    return control;
  }

  addSources(host, sources = [], inline = false, topicId = null) {
    for (const source of sources) {
      if (inline && host.childElementCount) this.addSourceSeparator(host);
      const label = source.label || sourceLabels[source.kind] || source.ref;
      const chip = this.sourceControl(source, label);
      if (source.kind === 'file' && this.detail?.sourceDiscussion) {
        const row = this.node('div', 'wiki-source-file');
        row.append(chip);
        this.detail.sourceDiscussion(row, source, topicId);
        host.append(row);
      } else host.append(chip);
    }
  }

  async readFact(id, offset, read = null) {
    const args = { fact_id: id, ...(offset === undefined ? {} : { source_offset: offset }) };
    const { fact } = await (read ? read('knowledge_fact', args) : this.view('knowledge_fact', args));
    if (fact?.fact_id !== id) throw Error('The fact card has a different identity.');
    return fact;
  }

  async showCard(id, opener, actions = false, read = null, { searchHit = null, requireCurrent = false, recordFields } = {}) {
    let request = this.cardRequest;
    const close = this.button('✕', () => this.closeCard(), 'knowledge-outline knowledge-card-close');
    close.setAttribute('aria-label', 'Close');
    const status = this.node('p', 'knowledge-status', 'Opening fact…');
    status.setAttribute('role', 'status');
    if (!read) {
      if (this.detail?.closeDiscussion?.() === false) return;
      if (id !== this.cardId) this.detail?.releaseFieldQuestion?.();
      request = this.cardRequest = Symbol();
      this.cardId = id;
      this.cardRecordFields = recordFields;
      this.cardTopicId = null;
      this.cardSnapshot = null;
      if (!this.card.contains(opener)) this.cardOpener = opener;
      this.card.hidden = false;
      if (!this.detail) this.showFacts(true, false);
      this.card.replaceChildren(close, status);
      if (this.detail) this.host.hidden = false;
      if (this.detail?.layout) this.detail.layout.show(this.cardOpener);
      else this.card.scrollIntoView({ block: 'nearest' });
      close.focus({ preventScroll: true });
    }
    const current = () => this.active() && this.cardRequest === request;
    try {
      let fact = await this.readFact(id, undefined, read);
      while (this.searchRecheck && current() && this.searchRecheck.request === request) {
        requireCurrent ||= this.searchRecheck.requireCurrent;
        this.searchRecheck = null;
        fact = await this.readFact(id, undefined, read);
      }
      if (!current()) return;
      if (searchHit && (fact.state !== 'current' || fact.fact_revision !== searchHit.revision)) {
        this.cardId = null;
        status.textContent = 'This fact changed after the search. Choose a current result.';
        this.detail.refresh();
        return;
      }
      if (requireCurrent && fact.state !== 'current') {
        this.dialog?.close();
        this.closeCard();
        return;
      }
      const snapshot = JSON.stringify(fact);
      if (read && this.cardSnapshot === snapshot) {
        await this.detail?.refreshFileDiscussions?.();
        return;
      }
      if (read) {
        const focused = this.card.contains(this.doc.activeElement);
        if (this.detail?.closeDiscussion?.() === false) return;
        request = this.cardRequest = Symbol();
        this.card.replaceChildren(close, status);
        if (focused) close.focus({ preventScroll: true });
      }
      this.cardSnapshot = snapshot;
      this.cardTopicId = fact.topic_id;
      status.textContent = '';
      const meta = this.node('div', 'knowledge-card-meta');
      const outcome = this.node('span', 'knowledge-outcome', fact.outcome.title);
      if (AGENT_PALETTE.includes(fact.outcome.color)) outcome.dataset.color = fact.outcome.color;
      const state = this.node('span', 'knowledge-state', states[fact.state] ?? fact.state);
      state.dataset.state = fact.state;
      meta.append(outcome, state);
      if (fact.in_context) meta.append(this.contextMark());
      const sourceList = this.node('div', 'knowledge-source-list');
      this.addSources(sourceList, fact.sources, false, fact.topic_id);
      this.moreSources(sourceList, fact, current, status);
      const content = this.detail ? this.node('div', 'knowledge-card-content') : this.card;
      if (this.detail) this.card.append(content);
      const words = this.node('p', 'knowledge-card-words');
      words.append(...wikiFactParts(this.doc, fact.words));
      content.append(meta, words);
      const fieldFact = this.detail?.fieldsFact?.(fact.fact_id);
      if (fieldFact?.value && fieldFact.value !== fact.words) {
        const value = this.node('span', '');
        value.append(...wikiFactParts(this.doc, fieldFact.value));
        this.cardField(content, 'Value', value);
      }
      const question = this.detail?.fieldQuestion?.(fieldFact);
      if (question) content.append(question);
      this.cardField(content, 'Sources', sourceList);
      if (fact.kind === 'task') this.taskHistory(content, fact.fact_id, current);
      this.cardField(content, 'Added', (fact.added_by?.name ?? fact.author_id) + ' · ' + date.format(fact.created_ms));
      if (fact.used_by.length) this.cardField(content, 'Used by', fact.used_by.map(use => use.actor?.name ?? use.user_id).join(', '));
      if (fact.replaced_by) this.cardField(content, 'Replaced by', this.factButton(fact.replaced_by));
      if (fact.supersedes) this.cardField(content, 'Earlier version', this.factButton(fact.supersedes, 'knowledge-history-words'));
      if (fact.related.length) {
        const related = this.node('div', 'knowledge-related');
        for (const other of fact.related) related.append(this.factButton(other));
        this.cardField(content, 'Related', related);
      }
      if (this.cardRecordFields) {
        const fields = this.node('div', 'knowledge-related');
        for (const { column, values } of this.cardRecordFields) {
          for (const value of values) {
            if (value.fact_id === fact.fact_id) continue;
            const button = this.button(column + ': ' + value.value, () => {
              this.showCard(value.fact_id, button, false, null, { recordFields: this.cardRecordFields });
            }, 'knowledge-fact-words');
            fields.append(wikiFactControl(this.doc, button, [column + ': ', ...wikiFactParts(this.doc, value.value)],
              'knowledge-fact-words'));
          }
        }
        if (fields.childElementCount) this.cardField(content, 'Record fields', fields);
      }
      this.cardField(content, 'Who reads', fact.who_reads);
      if (fact.unchecked) this.cardField(content, 'Unchecked', fact.unchecked);
      const isLinkedRow = this.cardOpener?.dataset.linkedFact === fact.fact_id;
      const isOutcomeFact = this.outcome && fact.workspace_id === this.topic.workspace_id;
      const allowsActions = this.detail || fact.topic_id === this.topic?.id || isLinkedRow || isOutcomeFact;
      if (allowsActions && ['current', 'wrong'].includes(fact.state)) {
        const bar = this.node('div', 'knowledge-card-actions');
        for (const { key, label } of this.factActions(fact)) {
          const button = key === 'correct' ? this.button(label, () => this.edit(fact), 'knowledge-outline')
            : key === 'link' ? this.button(label, () => this.link(fact), 'knowledge-outline')
            : this.actionButton(fact, key, label, status);
          button.dataset.factAction = key;
          bar.append(button);
        }
        const talk = this.node('div', 'knowledge-card-thread');
        const discuss = this.detail?.factDiscussion?.(talk, fact);
        this.card.append(bar);
        if (discuss) {
          discuss.classList.add('knowledge-outline');
          bar.prepend(discuss);
          this.card.append(talk);
        }
        if (actions) bar.firstElementChild.focus({ preventScroll: true });
      }
      if (this.detail?.layout) this.detail.layout.place();
      else if (this.detail && !read) this.card.scrollIntoView({ block: 'nearest' });
      return fact;
    } catch (error) {
      if (!current()) return;
      if (read && error.details?.error?.code !== 'FORBIDDEN') throw error;
      if (error.details?.error?.code === 'FORBIDDEN') {
        // An older response must not reopen a card after access is denied.
        this.cardRequest = this.searchRecheck = null;
        this.dialog?.close();
        if (this.detail && read) {
          this.detail.closeDiscussion?.(true);
          this.closeCard();
          return;
        }
        this.cardId = this.cardTopicId = null;
      }
      this.cardSnapshot = null;
      this.card.replaceChildren(close, status);
      status.textContent = error.message || 'Couldn’t open the fact.';
    }
  }

  taskHistory(content, factId, current) {
    const history = this.node('div', 'knowledge-task-history');
    const rows = this.node('ul', '');
    const status = this.node('p', 'knowledge-status');
    status.setAttribute('role', 'status');
    let cursor = null;
    const more = this.button('Show history', async () => {
      more.disabled = true;
      try {
        // One press may open the preceding wording without walking the whole edit history.
        for (let read = 0; factId && read < 2; read += 1) {
          const page = await this.view('knowledge_task_history', { fact_id: factId, ...(cursor ? { cursor } : {}) });
          if (!current()) return;
          if (page.fact_id !== factId || page.partial) throw Error('Task history could not be confirmed.');
          for (const entry of page.items) rows.append(this.node('li', '',
            (entry.act === 'task_checked' ? 'Checked' : 'Unchecked') + ' by ' + entry.name + ' · ' + date.format(entry.at_ms)));
          cursor = page.next_cursor;
          if (!cursor) factId = page.supersedes_fact_id;
          if (page.items.length || cursor) break;
        }
        more.hidden = !factId;
        more.textContent = cursor ? 'More history' : 'Earlier history';
        status.textContent = rows.children.length || factId ? '' : 'No completion changes yet.';
        if (more.hidden) {
          history.tabIndex = -1;
          history.focus({ preventScroll: true });
        }
      } catch (error) {
        if (current()) status.textContent = error.message || 'Couldn’t read task history.';
      } finally { more.disabled = false; }
    }, 'knowledge-outline');
    history.append(rows, status, more);
    this.cardField(content, 'History', history);
  }

  moreSources(host, fact, current, status) {
    if (fact.next_source_offset == null) return;
    const more = this.button('More sources', async () => {
      more.disabled = true;
      try {
        const page = await this.readFact(fact.fact_id, fact.next_source_offset);
        if (!current()) return;
        more.remove();
        this.addSources(host, page.sources, false, page.topic_id);
        if (page.next_source_offset > fact.next_source_offset) this.moreSources(host, page, current, status);
      } catch (error) {
        if (current()) status.textContent = error.message;
      } finally { more.disabled = false; }
    });
    host.append(more);
  }

  cardField(host, label, content) {
    const field = this.node('div', 'knowledge-card-field');
    field.append(this.node('span', 'knowledge-small-caps', label),
      typeof content === 'string' ? this.node('span', '', content) : content);
    host.append(field);
  }

  closeCard(restore = true) {
    if (this.detail?.closeDiscussion?.() === false) return;
    this.detail?.releaseFieldQuestion?.();
    this.cardRequest = null;
    this.cardId = this.cardTopicId = this.cardSnapshot = null;
    this.card.hidden = true;
    this.card.replaceChildren();
    if (this.detail) this.host.hidden = true;
    this.detail?.layout?.hide();
    const opener = this.cardOpener;
    if (restore) {
      if (this.homeSearch?.root.contains(opener)) this.showFacts(false, false);
      if (opener?.isConnected) opener.focus();
      else if (this.detail) this.detail.focus();
      else (this.outcome ? this.factsBack : this.add).focus();
    }
    this.cardOpener = null;
  }

  reanchorWikiFact(opener, replacement) {
    if (this.cardOpener !== opener || !this.cardId || opener.dataset.factId !== replacement.dataset.factId) return;
    this.cardOpener = replacement;
    this.detail?.layout?.reanchor(replacement);
  }

  restoreCardFocus() {
    if (!this.cardOpener || this.cardOpener.isConnected) return;
    this.cardOpener = this.replacementButton(this.cardOpener);
  }

  replacementButton(opener) {
    const { factId, actionFactId } = opener.dataset;
    const key = actionFactId ? 'actionFactId' : 'factId';
    const attribute = actionFactId ? 'data-action-fact-id' : 'data-fact-id';
    return Array.from(this.list.querySelectorAll(`[${attribute}]`)).find(button =>
      button.dataset[key] === (actionFactId ?? factId)) ?? (this.outcome ? this.factsBack : this.add);
  }

  actionButton(fact, kind, text, status) {
    const request = this.cardRequest;
    const key = fact.fact_id + ':' + kind;
    let pending = this.pendingActions.get(key);
    const control = this.button(pending ? 'Retry ' + kind : text, async () => {
      let attempt = this.pendingActions.get(key);
      if (attempt?.sending || (pending && attempt !== pending)) return;
      if (!attempt && kind === 'retire' && !this.doc.defaultView.confirm('Retire this fact?')) return;
      attempt ??= { command: this.command(kind, fact, kind === 'pin' ? { pinned: !fact.pinned } : {}) };
      attempt.sending = true;
      this.pendingActions.set(key, attempt);
      control.disabled = true;
      attempt.completion = this.write(attempt.command).then(result => {
        attempt.sending = false;
        if (!result.retry) this.pendingActions.delete(key);
        return result;
      });
      const result = await attempt.completion;
      if (!result.retry) pending = null;
      control.disabled = false;
      if (!this.active()) return;
      if (result.ok) {
        void this.load({ reset: true });
        if (this.cardId === fact.fact_id) {
          if (kind === 'retire') this.closeCard();
          else void this.showCard(fact.fact_id, this.cardOpener);
        }
      } else if (result.conflict) {
        void this.load({ reset: true });
        if (this.cardId === fact.fact_id) void this.showCard(fact.fact_id, this.cardOpener);
      } else if (request === this.cardRequest) {
        status.textContent = result.message;
        control.textContent = result.retry ? 'Retry ' + kind : text;
      } else if (this.cardId === fact.fact_id) {
        void this.showCard(fact.fact_id, this.cardOpener);
      }
    }, 'knowledge-outline');
    control.disabled = Boolean(pending?.sending);
    if (pending?.sending) void pending.completion.then(result => {
      if (!this.active() || !control.isConnected || request !== this.cardRequest) return;
      if (result.retry) {
        control.disabled = false;
        status.textContent = result.message;
      } else {
        void this.showCard(fact.fact_id, this.cardOpener);
      }
    });
    return control;
  }

  command(kind, fact, args) {
    return this.envelope({ kind: 'knowledge.' + kind,
      target: fact ? { fact_id: fact.fact_id } : { topic_id: this.topic.id },
      expected: fact ? { fact_revision: fact.fact_revision } : {}, args,
      operation_id: this.doc.defaultView.crypto.randomUUID() });
  }

  async write(operation) {
    let receipt, error;
    try {
      receipt = await this.send(operation);
      const exact = receipt?.instance_id === operation.instance_id && receipt?.kind === operation.kind &&
        receipt?.operation_id === operation.operation_id;
      if (exact && receipt.status === 'committed' && receipt.recorded === true &&
          receipt.result?.fact_id) return { ok: true };
      if (!exact || receipt.status === 'committed' || receipt.error?.code === 'REQUEST_UNCONFIRMED') receipt = null;
    } catch (failure) { error = failure; }
    const { kind, why } = notTaken({ error, receipt });
    const retry = ['unconfirmed', 'unreached', 'busy', 'restarted'].includes(kind);
    const message = why || NOT_TAKEN[kind] || 'Connection interrupted';
    return { retry, conflict: kind === 'conflict', message: message + (retry ? '. Retry the same change.' : '.') };
  }

  // Only fact editors survive a page run. Other card and Wiki actions keep
  // their existing lifetime within the current page.
  get pendingEditors() { return this.editorActions ?? this.pendingActions; }

  // A replacement editor offers an explicit check of a dismissed request.
  // It never submits a second command while the first answer is outstanding.
  async editorWrite(key, operation, current) {
    let attempt = this.pendingEditors.get(key);
    if (!attempt?.completion) {
      attempt = { command: operation, completion: this.write(operation) };
      this.pendingEditors.set(key, attempt);
    }
    const result = await attempt.completion;
    if (current() && this.pendingEditors.get(key) === attempt) {
      if (result.retry) attempt.completion = null;
      else this.pendingEditors.delete(key);
    }
    return result;
  }

  watchEditor(dialog, opener, dispose) {
    // Native close is queued. A new sheet can already own focus by then.
    dialog.addEventListener('close', () => {
      dispose?.();
      dialog.remove();
      if (this.dialog !== dialog) return;
      this.dialog = null;
      if (this.active() && opener?.isConnected && !this.doc.querySelector('dialog[open]'))
        opener.focus({ preventScroll: true });
    }, { once: true });
    return () => this.active() && this.dialog === dialog && dialog.open;
  }

  link(fact) {
    if (this.dialog?.open) return;
    const opener = this.doc.activeElement;
    const dialog = this.dialog = this.node('dialog', 'knowledge-editor');
    const form = this.node('form', 'knowledge-form');
    dialog.setAttribute('aria-label', 'Link fact into an outcome');
    const label = this.node('label', 'knowledge-input', 'Link into');
    const list = this.node('select', '');
    list.required = true;
    const placeholder = this.node('option', '', 'Choose an outcome');
    placeholder.value = '';
    list.append(placeholder);
    label.append(list);
    list.disabled = true;
    const status = this.node('p', 'knowledge-status', 'Loading outcomes…');
    status.setAttribute('role', 'status');
    const cancel = this.button('Cancel', () => dialog.close(), 'knowledge-outline');
    const save = this.node('button', 'knowledge-primary', 'Link fact');
    save.type = 'submit';
    save.disabled = true;
    const buttons = this.node('div', 'knowledge-editor-actions');
    buttons.append(cancel, save);
    form.append(label, status, buttons);
    dialog.append(form);
    this.host.append(dialog);
    const key = fact.fact_id + ':link';
    const pending = this.pendingEditors.get(key);
    let operation = pending?.command;
    const current = this.watchEditor(dialog, opener);
    if (operation) {
      save.textContent = 'Check link';
      status.textContent = checkPendingChange;
      placeholder.value = operation.args.target_id;
      placeholder.textContent = 'Original destination';
      save.disabled = false;
    }
    form.onsubmit = async event => {
      event.preventDefault();
      if (!current() || save.disabled || (!operation && !list.value)) return;
      operation ??= this.command('link', fact, { rel: 'linked_into', target_kind: 'workspace', target_id: list.value });
      list.disabled = save.disabled = true;
      status.textContent = 'Linking…';
      const result = await this.editorWrite(key, operation, current);
      if (!current()) return;
      if (result.ok || result.conflict) {
        dialog.close();
        void this.showCard(fact.fact_id, this.cardOpener);
        return;
      }
      status.textContent = result.retry ? checkPendingChange : result.message;
      if (!result.retry) {
        operation = null;
        placeholder.value = '';
        placeholder.textContent = 'Choose an outcome';
      }
      save.disabled = !operation && list.options.length === 1;
      list.disabled = Boolean(operation) || save.disabled;
      save.textContent = result.retry ? 'Check link' : 'Link fact';
    };
    dialog.showModal();
    void Promise.resolve().then(() => this.destinations()).then(outcomes => {
      if (!current()) return;
      for (const outcome of outcomes ?? []) {
        if (outcome.id === fact.outcome.id) continue;
        const choice = this.node('option', '', outcome.title);
        choice.value = outcome.id;
        list.append(choice);
      }
      if (operation) {
        placeholder.value = '';
        placeholder.textContent = 'Choose an outcome';
        list.value = operation.args.target_id;
        if (!list.value) {
          placeholder.value = operation.args.target_id;
          placeholder.textContent = 'Original destination';
          list.value = placeholder.value;
        }
        return;
      }
      list.disabled = save.disabled = list.options.length === 1;
      if (status.textContent === 'Loading outcomes…')
        status.textContent = save.disabled ? 'There is no other open outcome available.' : '';
    }).catch(error => {
      if (current() && !operation)
        status.textContent = error.message || 'Couldn’t load the outcomes.';
    });
  }

  edit(fact = null) {
    if (this.dialog?.open) return;
    const key = fact ? fact.fact_id + ':supersede' : this.topic.id + ':add';
    const pending = this.pendingEditors.get(key);
    let operation = pending?.command, basis = fact;
    const opener = this.doc.activeElement;
    const dialog = this.dialog = this.node('dialog', 'knowledge-editor');
    const form = this.node('form', 'knowledge-form');
    const title = this.node('h2', '', fact ? 'Correct fact' : 'Add a fact');
    title.id = 'knowledge-edit-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const field = (label, initial) => {
      const wrap = this.node('label', 'knowledge-input');
      const input = this.node('input', '');
      input.value = initial ?? '';
      input.required = true;
      input.maxLength = 500;
      wrap.append(label, input);
      return { wrap, input };
    };
    const subject = field('Subject', operation?.args.subject ?? fact?.subject);
    const words = field('Fact', operation?.args.words ?? fact?.words);
    const status = this.node('p', 'knowledge-status');
    status.setAttribute('role', 'status');
    const sources = this.sourcePicker(fact?.workspace_id ?? this.topic?.workspace_id, operation?.args.sources);
    const cancel = this.button('Cancel', () => dialog.close(), 'knowledge-outline');
    const save = this.node('button', 'knowledge-primary', fact ? 'Save correction' : 'Add fact');
    save.type = 'submit';
    const actions = this.node('div', 'knowledge-editor-actions');
    actions.append(cancel, save);
    form.append(title, subject.wrap, words.wrap, sources.host, status, actions);
    const missingFields = 'Enter a subject and a fact.';
    form.addEventListener('input', () => {
      if (status.textContent === missingFields && [subject.input, words.input].every(input => input.value.trim()))
        status.textContent = '';
    });
    dialog.append(form);
    this.host.append(dialog);
    const current = this.watchEditor(dialog, opener, sources.dispose);
    if (operation) {
      subject.input.disabled = words.input.disabled = sources.host.disabled = true;
      save.textContent = 'Check fact';
      status.textContent = checkPendingChange;
    }
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled || !current()) return;
      if (!operation) {
        const pointers = sources.value({ required: true });
        if (!pointers) return;
        if (!subject.input.value.trim() || !words.input.value.trim()) {
          status.textContent = missingFields;
          return;
        }
        const args = { subject: subject.input.value.trim(), words: words.input.value.trim(), sources: pointers };
        operation = this.command(basis ? 'supersede' : 'add', basis, args);
      }
      save.disabled = true;
      subject.input.disabled = words.input.disabled = sources.host.disabled = true;
      status.textContent = 'Saving…';
      const result = await this.editorWrite(key, operation, current);
      if (!current()) return;
      if (result.ok) {
        operation = null;
        dialog.close();
        if (fact) this.closeCard();
        void this.load({ reset: true });
        return;
      }
      status.textContent = result.retry ? checkPendingChange : result.message;
      save.disabled = false;
      if (result.retry) {
        save.textContent = 'Check fact';
      } else {
        operation = null;
        save.textContent = fact ? 'Save correction' : 'Add fact';
        subject.input.disabled = words.input.disabled = sources.host.disabled = false;
        if (result.conflict && basis) {
          save.disabled = true;
          try {
            const latest = await this.readFact(basis.fact_id);
            if (!current()) return;
            if (['current', 'wrong'].includes(latest.state)) {
              basis = latest;
              status.textContent = 'This fact changed. Review your correction and save again.';
              save.disabled = false;
            } else {
              status.textContent = 'This version has closed. Your correction is still here to copy.';
            }
          } catch {
            if (!current()) return;
            status.textContent = 'Couldn’t read the latest version. Try again.';
            save.disabled = false;
          }
        }
      }
    };
    dialog.showModal();
    (operation ? save : subject.input).focus();
  }

  sourcePicker(workspaceId, initial = []) {
    const host = this.node('fieldset', 'knowledge-picker');
    host.append(this.node('legend', '', 'Source'));
    const kind = this.node('select', '');
    kind.setAttribute('aria-label', 'Source type');
    for (const [value, words] of [['message', 'Message'], ['file', 'File'], ['path', 'File path'], ['url', 'URL']]) {
      const option = this.node('option', '', words);
      option.value = value;
      kind.append(option);
    }
    const input = this.node('input', '');
    const drafts = { path: '', url: '' };
    const manual = () => Object.hasOwn(drafts, kind.value);
    const reference = () => {
      const value = drafts[kind.value].trim();
      return kind.value === 'url' ? httpUrl(value) : pathReference(value);
    };
    const error = () => kind.value === 'path' ? 'Enter a file path and positive line number as path:line.'
      : 'Enter an HTTP or HTTPS address for the URL source.';
    const pointer = ref => ({ kind: kind.value, ref });
    const has = ref => selected.some(source => source.kind === kind.value && source.ref === ref);
    const keep = this.button('Use URL', () => {
      const ref = reference();
      if (!ref) { status.textContent = error(); return; }
      if (!has(ref)) selected.push(pointer(ref));
      drafts[kind.value] = input.value = '';
      search();
      paint();
      input.focus();
    }, 'knowledge-outline');
    const hint = this.node('small', 'knowledge-picker-hint');
    hint.id = 'knowledge-message-hint';
    const guidance = () => selected.length && !input.value.trim()
      ? 'Use × to remove a source, or search again to add another.'
      : 'Search existing messages with a short phrase, or use Copy link on a message and paste it here. Select a result to attach it.';
    const results = this.node('div', 'knowledge-picker-results');
    const status = this.node('p', 'knowledge-status');
    status.setAttribute('role', 'status');
    const kept = this.node('div', 'knowledge-picker-kept');
    let selected = [...initial];
    let timer, request = 0, searchAbort;
    const paint = () => {
      kept.replaceChildren();
      for (const pointer of selected) {
        const label = pointer.label || pointer.ref;
        const chip = this.button(label + ' ×', () => {
          selected = selected.filter(source => source !== pointer);
          if (!input.value.trim()) hint.textContent = guidance();
          paint();
        }, 'knowledge-source');
        chip.setAttribute('aria-label', 'Remove source ' + label);
        kept.append(chip);
      }
    };
    const showChoice = (type, ref, title, excerpt = '') => {
      const label = Array.from(title || ref).slice(0, 200).join('');
      const choice = this.button(label, () => {
        if (!selected.some(pointer => pointer.kind === type && pointer.ref === ref)) selected.push({ kind: type, ref, label });
        input.value = '';
        search();
        paint();
        input.focus();
      }, 'knowledge-pick-result');
      if (excerpt) choice.append(this.node('small', '', excerpt));
      results.append(choice);
    };
    const longEnough = query => /^.{2}/su.test(query);
    const search = () => {
      clearTimeout(timer);
      searchAbort?.abort();
      const serial = ++request, query = input.value.trim();
      results.replaceChildren();
      status.textContent = '';
      const type = kind.value;
      hint.hidden = type !== 'message';
      hint.textContent = guidance();
      if (type === 'message') input.setAttribute('aria-describedby', hint.id);
      else input.removeAttribute('aria-describedby');
      if (manual() || !longEnough(query)) return;
      timer = setTimeout(async () => {
        searchAbort = new AbortController();
        const current = () => this.active() && host.isConnected && serial === request;
        try {
          const exact = type === 'message' && messageReference(query);
          if (exact) {
            const answer = await this.read('source', { kind: 'message', id: exact }, searchAbort.signal, current);
            if (!current()) return;
            if (answer.source_ref?.id === exact && !answer.withheld) {
              showChoice(type, exact, answer.title || 'Message', Array.from(answer.body).slice(0, 160).join(''));
            } else status.textContent = 'This message is unavailable.';
            return;
          }
          const group = type === 'message' ? 'dossier' : 'file';
          const searchText = type === 'message' ? messageSearchQuery(query) : query;
          if (!searchText) {
            status.textContent = 'Enter a short phrase from the message or paste its link.';
            return;
          }
          if (searchText !== query) hint.textContent = 'Searching the start of your excerpt. Select a result to attach it.';
          const answer = await this.read('search', { workspace_id: workspaceId, query: searchText, kinds: [group], limit: 8 },
            searchAbort.signal, current);
          if (!current()) return;
          const rows = answer.groups.find(item => item.kind === group)?.results ?? [];
          for (const row of rows) {
            const ref = type === 'message' ? row.match.message_id : row.match.media_id;
            // Release 780 can reopen files carried in messages. A file found
            // only in a Notebook may have no readable Knowledge carrier.
            if (!ref || !row.match.message_id) continue;
            const excerpt = type === 'message' ? searchExcerpt(this.doc, row).join('') : '';
            showChoice(type, ref, row.title, excerpt);
          }
          if (!results.childElementCount) status.textContent = type === 'message'
            ? 'No matching messages. Try a shorter phrase or paste a message link.' : 'No matching sources.';
        } catch (error) {
          if (current()) status.textContent = type === 'message' && error.details?.error?.code === 'INVALID_ARGUMENT'
            ? 'Try a short phrase from the message or paste its link.' : error.message;
        }
      }, 200);
    };
    const typeChanged = () => {
      const labels = { url: 'Source URL', path: 'File path with line number',
        message: 'Find a message or paste its link', file: 'Find a file' };
      const placeholders = { url: 'https://…', path: 'path/to/file:42' };
      const type = kind.value;
      input.placeholder = placeholders[type] ?? labels[type];
      input.setAttribute('aria-label', labels[type]);
      input.type = type === 'url' ? 'url' : type === 'path' ? 'text' : 'search';
      input.value = drafts[type] ?? '';
      keep.textContent = type === 'path' ? 'Use path' : 'Use URL';
      keep.hidden = !manual();
      search();
    };
    input.addEventListener('input', () => {
      if (manual()) drafts[kind.value] = input.value;
      search();
    });
    kind.addEventListener('change', typeChanged);
    host.append(kind, input, keep, hint, status, results, kept);
    typeChanged();
    paint();
    return {
      host,
      value: ({ required = false } = {}) => {
        if (manual() && drafts[kind.value].trim()) {
          const ref = reference();
          if (!ref) { status.textContent = error(); return null; }
          return has(ref) ? selected : [...selected, pointer(ref)];
        }
        if (kind.value === 'message' && input.value.trim()) {
          hint.hidden = true;
          if (!status.textContent) status.textContent = !longEnough(input.value.trim())
            ? 'Enter at least two characters to find a message.'
            : 'Select the matching message to use it as a source.';
          input.focus();
          return null;
        }
        if (required && !selected.length) {
          status.textContent = kind.value === 'message' ? 'Find and select a message, or choose another source type.'
            : manual() ? error() : 'Find and select a file to use as a source.';
          input.focus();
          return null;
        }
        return selected;
      },
      dispose: () => { ++request; clearTimeout(timer); searchAbort?.abort(); },
    };
  }

  dispose() {
    this.wikiTileMenu?.close();
    this.shelfObserver?.disconnect();
    this.outcomeSections?.dispose();
    this.fileDiscussions?.dispose();
    this.newWikiSheet?.dispose();
    this.closeWiki(false, true);
    this.abort.abort();
    this.factMenu?.close(false);
    this.dialog?.close();
    this.host.hidden = true;
    this.host.replaceChildren();
  }
}
