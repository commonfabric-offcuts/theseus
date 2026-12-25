import { wikiFactParts } from './wiki-fact-words.mjs';
import { attemptOf } from './api.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { followPlainLink, routeHref } from './topic-navigation.mjs';
import { readPlacedProposals } from './wiki-inline-offers.mjs';
import { newPageCount, newPageSuffix } from './wiki-proposal-count.mjs';
import { WikiSuggestions } from './wiki-suggestions.mjs';
import { attachmentTitle } from './message-preview.mjs';

const LIMIT = 25;
const focusedGroupKey = Symbol();
const amount = (count, word) => count.toLocaleString() + ' ' + word + (count === 1 ? '' : 's');
const selection = fact => ({ fact_id: fact.fact_id, fact_revision: fact.fact_revision });
const recorded = result => (result?.facts?.length ?? 0) + (result?.moved?.length ?? 0);
const total = counts => counts.reduce((sum, count) => sum + count, 0);
const queueState = () => ({ groups: new Map(), drawn: new Map(), count: null, cursor: null, loadedPages: 0, requestedPages: 1,
  loadingMore: false });

// Proposed does not expose cardinality or record sections. Treat every offer
// to a page field as a possible competitor, even across sections and dossiers.
function fieldKey(place) {
  if (!place?.field) return null;
  const page = place.page_id ?? (place.new_page && [place.new_page.name_key, place.new_page.kind]);
  if (!page) return null;
  const field = place.field.normalize('NFD').toLowerCase().toUpperCase().normalize('NFC');
  return JSON.stringify([page, field]);
}

function recordBatches(facts) {
  if (facts.length <= LIMIT) return [facts];

  // A move can connect its destination to both another move of the
  // original fact and an offer replacing the field it would vacate.
  const parent = new Map();
  function root(fact) {
    while (parent.has(fact)) {
      const next = parent.get(fact);
      if (parent.has(next)) parent.set(fact, parent.get(next));
      fact = next;
    }
    return fact;
  }
  function join(a, b) {
    if (!a) return;
    const left = root(a), right = root(b);
    if (left !== right) parent.set(left, right);
  }
  const fields = new Map(), moves = new Map();
  for (const fact of facts) {
    const field = fieldKey(fact);
    if (field) {
      join(fields.get(field), fact);
      fields.set(field, fact);
    }
    if (fact.move) {
      join(moves.get(fact.move.fact_id), fact);
      moves.set(fact.move.fact_id, fact);
    }
  }
  for (const fact of facts) {
    if (fact.move) join(fields.get(fieldKey(fact.move.from)), fact);
    // Recording an answer can itself change the question being moved.
    if (fact.answers) join(moves.get(fact.answers.fact_id), fact);
  }

  const groups = new Map();
  for (const fact of facts) {
    const key = root(fact);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(fact);
  }
  const batches = [];
  let batch = [];
  for (const group of groups.values()) {
    if (batch.length && batch.length + group.length > LIMIT) {
      batches.push(batch);
      batch = [];
    }
    if (group.length > LIMIT) {
      // Two identical placements in the first request prove that this
      // field accepts many values if Core commits it. Otherwise stop
      // before writing anything, including unrelated earlier batches.
      const first = group[0];
      if (group.some(fact => fact.move || fact.field !== first.field) ||
          !group.slice(1, LIMIT).some(fact => fact.section === first.section && fact.subject === first.subject)) return null;
    }
    for (const fact of group) {
      if (batch.length === LIMIT) {
        batches.push(batch);
        batch = [];
      }
      batch.push(fact);
    }
  }
  return [...batches, batch];
}

export function proposalWords(fact, value = fact.words) {
  if (fact.kind === 'question') return 'Question · ' + value;
  if (fact.kind === 'move') {
    const from = [fact.move?.from?.page_title, fact.move?.from?.section].filter(Boolean).join(' › ');
    return (from ? 'Move from ' + from + ' · ' : 'Move · ') + value;
  }
  return value;
}

export function proposalNotebookHref({ source, topic_id: topicId }) {
  if (source?.kind !== 'page' || !source.revision) return null;
  return routeHref({ kind: 'topic', id: topicId, page: source.ref, revision: String(source.revision) });
}

function orderChildren(host, rows) {
  const kept = new Set(rows);
  for (const row of [...host.children]) {
    if (!kept.has(row)) row.remove();
  }
  let next = host.firstElementChild;
  for (const row of rows) {
    if (row === next) next = next.nextElementSibling;
    else host.insertBefore(row, next);
  }
}

export class WikiProposed {
  constructor(options) {
    Object.assign(this, options);
    this.doc = this.host.ownerDocument;
    this.selected = new Map();
    this.proposed = queueState();
    this.aside = queueState();
    // Scheduled runs advance last_run_ms past the proposals they just made.
    // The completion Ask counts all pending proposals, including those rows.
    this.tonight = options.tonight !== false && !options.showSetAside && !options.offerPage && !options.table && !options.focus;
    this.focusPending = Boolean(options.focus);
    this.asideOpen = Boolean(options.showSetAside);

    this.status = this.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.list = this.node('div', 'wiki-proposal-list');
    this.more = this.button('More proposals', () => this.load(this.proposed, false, true));
    this.retryRead = this.button('Retry proposals', () => this.load(this.proposed));
    this.retry = this.button('Retry same change', () => this.save());
    if (this.table) {
      this.tablePanel = options.tablePanel({
        host: this.host, status: this.status, list: this.list, more: this.more,
        retryRead: this.retryRead, retry: this.retry, limit: LIMIT,
        add: (facts, title) => this.start('record', facts.map(selection), title),
      });
      this.updateControls();
      return;
    }

    const heading = this.heading = this.offerPage
      ? this.node('h3', 'knowledge-small-caps', this.keeperName ? this.keeperName + '’s offer' : 'Wiki offer')
      : this.node('h2', 'wiki-page-title', 'Proposed');
    heading.tabIndex = -1;
    this.filters = [this.button('Tonight', () => this.filter(true)), this.button('All', () => this.filter(false))];
    const filter = this.node('div', 'wiki-proposal-filters');
    filter.setAttribute('role', 'group');
    filter.setAttribute('aria-label', 'Proposal time');
    filter.append(...this.filters);
    this.record = this.button('Record selected', () => this.start('record'));
    this.dismiss = this.button('Dismiss', () => this.start('dismiss'));
    const actions = this.actionBar = this.node('div', 'wiki-proposal-actions');
    if (this.offerPage) {
      this.defer = this.button('Not now', this.notNow);
      this.record.classList.add('wiki-offer-record');
      this.offered = new Set();
      actions.append(this.defer, this.record, this.retry);
    } else {
      this.selectable = new Map();
      this.selectAll = this.button('Select all', () => this.toggleSelection());
      this.recordAll = this.button('Record all', () => this.recordQueue());
      actions.append(this.selectAll, this.record, this.dismiss, this.retry);
    }

    this.asideToggle = this.button('', () => this.toggleAside(), 'wiki-proposal-aside-toggle');
    this.asideToggle.setAttribute('aria-expanded', 'false');
    this.asidePanel = this.node('section', 'wiki-proposal-aside');
    this.asidePanel.hidden = true;
    this.asideList = this.node('div', 'wiki-proposal-list');
    this.asideStatus = this.node('p', 'knowledge-status');
    this.asideStatus.setAttribute('role', 'status');
    this.moreAside = this.button('More set-aside facts', () => this.load(this.aside, true, true));
    this.retryAside = this.button('Retry set-aside facts', () => this.load(this.aside, true));
    this.asidePanel.append(this.asideStatus, this.asideList, this.moreAside, this.retryAside);
    const root = this.node('section', this.offerPage ? 'wiki-page-offer' : 'wiki-proposal-queue');
    if (this.offerPage) root.append(heading, this.status, this.list, this.more, this.retryRead, actions);
    else {
      this.intro = this.node('p', 'wiki-proposal-intro');
      this.suggestions = new WikiSuggestions(this);
      const scope = this.node('div', 'wiki-proposal-scope');
      scope.append(filter, this.recordAll);
      root.append(this.node('p', 'knowledge-small-caps', 'Wiki'), heading, this.intro, this.suggestions.root,
        scope, this.status, this.list, this.more, this.retryRead, this.asideToggle, this.asidePanel, actions);
    }
    this.host.replaceChildren(root);
    this.updateControls();
    if (!this.offerPage) heading.focus({ preventScroll: true });
  }

  node(tag, classes = '', text = '') {
    const element = this.doc.createElement(tag);
    element.className = classes;
    element.textContent = text;
    return element;
  }

  button(label, use, classes = 'wiki-control') {
    const button = this.node('button', classes, label);
    button.type = 'button';
    button.onclick = use;
    return button;
  }

  dispose() {
    this.suggestions?.dispose();
    this.collecting?.abort();
    this.proposed.controller?.abort();
    this.aside.controller?.abort();
  }

  async open() {
    const attempt = this.pendingActions.get(this.pendingKey);
    if (attempt?.flight || attempt?.terminal) void this.save();
    const suggestion = this.suggestions && this.pendingActions.get(this.suggestions.id);
    if (suggestion?.flight) void this.suggestions.save(suggestion);
    await this.refresh();
  }

  refresh() {
    if (this.offerPage || this.table) return this.load(this.proposed);
    const words = (this.keeperName ? 'Facts ' + this.keeperName + ' found in dossiers and in topics they follow. '
      : 'Facts offered for this Wiki. ') + 'Record all or tick the facts you want to record.';
    if (this.intro.textContent !== words) this.intro.textContent = words;
    return Promise.all([this.load(this.proposed), this.load(this.aside, true), this.suggestions.load()]);
  }

  filter(tonight) {
    if (tonight === this.tonight || this.collecting || this.pendingActions.has(this.pendingKey)) return;
    this.feedback = '';
    this.selectable.clear();
    this.proposed.requestedPages = 1;
    this.proposed.cursor = null;
    this.proposed.count = null;
    this.tonight = tonight;
    this.focus = this.focusedGroup = null;
    this.focusPending = false;
    this.selected.clear();
    this.proposed.groups.clear();
    this.paint(false);
    void this.load(this.proposed);
  }

  async readPage(cursor, setAside, signal, current) {
    const answer = await this.read('knowledge_proposed', {
      wiki_id: this.wikiId, include_labels: true, limit: LIMIT,
      ...(this.table ? { table: this.table } : this.offerPage ? { request_page_id: this.offerPage } :
        setAside ? { set_aside: true } : { tonight: this.tonight }),
      ...(cursor ? { cursor } : {}),
    }, signal, current);
    if (answer.wiki_id !== this.wikiId || answer.partial || this.offerPage && answer.request_page_id !== this.offerPage ||
        this.table && (answer.table?.page_id !== this.table.page_id || answer.table.section !== this.table.section)) {
      throw Error('Couldn’t read the Wiki proposals.');
    }
    return answer;
  }

  pressing() { return this.pressHold?.within(this.pressRegion ?? this.host); }

  paintAfterPress(current, paint, duringPress) {
    if (!current()) return;
    // Keep held controls in place while later freshness reads continue.
    if (this.pressing() && !duringPress?.()) {
      void this.pressHold.over().then(() => this.paintAfterPress(current, paint, duringPress));
    } else paint();
  }

  async load(queue, setAside = false, more = false) {
    queue.controller?.abort();
    const controller = queue.controller = new AbortController();
    const current = () => this.current() && !controller.signal.aborted;
    const requested = more ? queue.cursor : null;
    // A held More press can reach us during a refresh. Keep its requested depth
    // and replay from the first page so a replaced proposal cannot leave a gap.
    const retainPages = this.table || (!setAside && this.selectable);
    const cursor = retainPages && (queue.loading || queue.error) ? null : requested;
    let pages = cursor ? queue.loadedPages + 1 : 1;
    if (retainPages && requested) queue.requestedPages = Math.max(queue.requestedPages, queue.loadedPages + 1);
    queue.loading = true;
    if (retainPages) queue.loadingMore ||= more;
    queue.error = null;
    if (!this.pressing()) this.updateControls();
    let answer, failure, focusedGroup;
    const groups = [];
    try {
      answer = await this.readPage(cursor, setAside, controller.signal, current);
      if (!current()) return;
      groups.push(...answer.groups);
      if (!setAside && !cursor && this.focus) {
        const { placement, factId } = this.focus;
        if (!groups.some(group => group.facts.some(fact => fact.fact_id === factId))) {
          const exact = await readPlacedProposals((name, args) => this.read(name, args, controller.signal, current),
            this.wikiId, placement, { fact_id: factId, include_labels: true, limit: 1 });
          if (!current()) return;
          focusedGroup = exact.groups[0];
        }
      }
      while (retainPages && !cursor && pages < queue.requestedPages && answer.next_cursor) {
        answer = await this.readPage(answer.next_cursor, setAside, controller.signal, current);
        if (!current()) return;
        groups.push(...answer.groups);
        pages += 1;
      }
    } catch (error) {
      failure = error;
    }
    if (!current()) return;

    this.paintAfterPress(current, () => {
      if (failure) {
        queue.error = failure.message || 'Couldn’t read the Wiki proposals.';
        if (failure.details?.error?.code === 'FORBIDDEN') {
          queue.groups.clear();
          queue.loadedPages = 0;
          queue.requestedPages = 1;
          queue.cursor = null;
          if (!setAside) {
            this.selected.clear();
            this.selectable?.clear();
            this.focusedGroup = null;
          }
          this.paint(setAside);
        }
      } else {
        queue.loadedPages = pages;
        if (!setAside && !cursor) this.focusedGroup = focusedGroup;
        this.applyRead(queue, setAside, cursor, { ...answer, groups });
        if (!setAside && this.focusPending) {
          this.focusPending = false;
          const target = this.list.querySelector(`[data-proposal-id="${CSS.escape(this.focus.factId)}"]`);
          if (target) target.focus();
          else this.feedback = 'That fact is no longer proposed.';
        }
      }
      queue.loading = false;
      queue.loadingMore = false;
      this.updateControls();
    }, () => failure?.details?.error?.code === 'FORBIDDEN');
  }

  applyRead(queue, setAside, cursor, answer) {
    if (!cursor) queue.groups.clear();
    for (const group of answer.groups) {
      const key = group.notebook ? JSON.stringify([group.notebook.ref, group.notebook.revision]) : group.dossier_id;
      const previous = queue.groups.get(key)?.facts ?? [];
      const facts = new Map(previous.map(fact => [fact.fact_id, fact]));
      for (const fact of group.facts) facts.set(fact.fact_id, fact);
      queue.groups.set(key, { ...group, facts: [...facts.values()] });
    }
    queue.count = answer.count;
    queue.newPageCount = answer.new_page_count;
    queue.cursor = answer.next_cursor;
    if (setAside && queue.count === 0) this.asideOpen = false;
    if (!setAside) {
      const visible = new Map([...queue.groups.values()].flatMap(group => group.facts.map(fact => [fact.fact_id, fact])));
      if (this.focusedGroup) {
        const fact = this.focusedGroup.facts[0];
        if (visible.has(fact.fact_id)) this.focusedGroup = null;
        else visible.set(fact.fact_id, fact);
      }
      for (const [id, kept] of this.selected) {
        if (visible.get(id)?.fact_revision !== kept.fact_revision || visible.get(id)?.available === false) this.selected.delete(id);
        else this.selected.set(id, visible.get(id));
      }
      if (this.selectable) {
        this.selectable.clear();
        for (const fact of visible.values()) {
          if (fact.available !== false) this.selectable.set(fact.fact_id, fact);
        }
      }
      if (!this.tonight) this.countChanged(queue.count);
    }
    // Previously unticked page offers stay unticked during refresh.
    if (this.offerPage) for (const group of queue.groups.values()) for (const fact of group.facts) {
      if (this.offered.has(fact.fact_id) || fact.available === false || this.selected.size >= LIMIT) continue;
      this.offered.add(fact.fact_id);
      this.selected.set(fact.fact_id, selection(fact));
    }
    this.paint(setAside);
  }

  paint(setAside) {
    const queue = setAside ? this.aside : this.proposed;
    const list = setAside ? this.asideList : this.list;
    const shown = [...queue.groups.values()];
    if (!setAside && this.focusedGroup) shown.unshift(this.focusedGroup);
    const snapshot = JSON.stringify(shown);
    if (queue.snapshot === snapshot) return;
    queue.snapshot = snapshot;
    if (this.tablePanel) {
      this.tablePanel.paint(queue.groups);
      return;
    }
    const focusKey = list.contains(this.doc.activeElement) && this.doc.activeElement.dataset.proposalFocus;
    const drawn = new Map();
    const entries = [...queue.groups];
    if (!setAside && this.focusedGroup) entries.unshift([focusedGroupKey, this.focusedGroup]);
    const groups = entries.flatMap(([key, group]) => {
      const previous = queue.drawn.get(key);
      const section = previous?.section ?? this.node('section', 'wiki-proposal-group');
      let header = this.node('header', 'wiki-proposal-group-head');
      const label = attachmentTitle(group) || group.dossier_title || group.notebook?.title;
      const title = label ? 'From ' + label : 'Proposals';
      const counts = ' · ' + group.facts.length.toLocaleString() + newPageSuffix(newPageCount(group.facts));
      const heading = this.node('h3', this.offerPage ? 'wiki-offer-source' : 'knowledge-small-caps',
        this.offerPage ? title : title + counts);
      header.append(heading);
      if (group.dossier_id && group.topic_id) {
        const link = this.node('a', 'knowledge-link', 'open dossier ↗');
        link.href = routeHref({ kind: 'topic', id: group.topic_id, message: group.dossier_id });
        header.append(link);
      }
      if (previous && header.isEqualNode(previous.header)) header = previous.header;
      const facts = new Map();
      for (const fact of group.facts) {
        const key = JSON.stringify(fact);
        const row = previous?.facts.get(key) ?? this.factRow(fact, setAside);
        facts.set(key, row);
      }
      orderChildren(section, [...facts.values()]);
      drawn.set(key, { header, section, facts });
      return [header, section];
    });
    orderChildren(list, groups);
    queue.drawn = drawn;
    if (focusKey && this.doc.activeElement?.dataset.proposalFocus !== focusKey) {
      [...list.querySelectorAll('[data-proposal-focus]')]
        .find(element => element.dataset.proposalFocus === focusKey)?.focus({ preventScroll: true });
    }
  }

  factRow(fact, setAside) {
    const row = this.node('div', 'wiki-proposal-row');
    row.dataset.proposalId = fact.fact_id;
    row.tabIndex = -1;
    row.dataset.proposalFocus = 'row-' + fact.fact_id;
    const copy = this.node('div', 'wiki-proposal-copy');
    const newPage = fact.page_id == null ? fact.new_page : null;
    const pageName = newPage ? 'New page · ' + newPage.name : fact.page_title || 'No page yet';
    const destination = [pageName, fact.section].filter(Boolean).join(' › ');
    const words = this.node('span', 'wiki-proposal-words');
    const text = this.offerPage && fact.kind === 'fact' ? fact.value ?? fact.words : proposalWords(fact);
    words.append(...wikiFactParts(this.doc, text));
    if (this.offerPage) {
      const page = fact.page_title || fact.new_page?.name || 'No page yet';
      const place = [page, fact.field].filter(Boolean).join(' · ');
      if (fact.section) words.append(' → ' + fact.section);
      copy.append(this.node('span', 'knowledge-small-caps wiki-proposal-destination', place), ' ', words);
      if (!fact.page_id && fact.new_page) copy.append(this.node('span', 'knowledge-small-caps', ' · new page'));
    } else copy.append(this.node('span', 'knowledge-small-caps wiki-proposal-destination', destination), ' ', words);
    if (fact.answers?.words) {
      const answer = this.node('span', 'wiki-proposal-answer', 'Answers: ');
      answer.append(...wikiFactParts(this.doc, fact.answers.words));
      copy.append(answer);
    }
    const evidence = this.node('div', 'wiki-proposal-evidence');
    const why = setAside ? fact.aside_reason : fact.why;
    if (why) evidence.append(this.node('span', 'wiki-proposal-why', why));
    const notebookHref = proposalNotebookHref(fact);
    if (notebookHref) {
      const source = this.node('a', 'knowledge-link', 'from this page ↗');
      source.href = notebookHref;
      source.onclick = event => followPlainLink(event, () => this.openSource(fact.source, source));
      evidence.append(source);
    } else if (fact.source?.kind === 'message') {
      if (fact.topic_id === this.topicId) {
        const source = this.button('from this message ↗', () => this.openSource(fact.source, source), 'knowledge-link');
        evidence.append(source);
      } else {
        const source = this.node('a', 'knowledge-link', 'from this message ↗');
        source.href = routeHref({ kind: 'topic', id: fact.topic_id, message: fact.source.ref });
        evidence.append(source);
      }
    }
    if (setAside) {
      const keep = this.button('Keep this', () => this.start('keep', [selection(fact)]));
      keep.dataset.proposalAction = keep.dataset.proposalFocus = 'keep-' + fact.fact_id;
      evidence.append(keep);
    } else if (fact.available === false) {
      const dismiss = this.button('Dismiss', () => this.start('dismiss', [selection(fact)]));
      dismiss.dataset.proposalAction = dismiss.dataset.proposalFocus = 'dismiss-' + fact.fact_id;
      evidence.append(dismiss);
    } else {
      const checkbox = this.node('input');
      checkbox.type = 'checkbox';
      checkbox.value = fact.fact_id;
      checkbox.setAttribute('aria-label', 'Select ' + words.textContent);
      checkbox.dataset.proposalFocus = 'select-' + fact.fact_id;
      checkbox.onchange = () => {
        if (checkbox.checked) this.selected.set(fact.fact_id, fact);
        else this.selected.delete(fact.fact_id);
        this.updateControls();
      };
      row.append(checkbox);
    }
    row.append(copy, evidence);
    return row;
  }

  toggleSelection() {
    if (!this.current() || this.collecting || this.pendingActions.has(this.pendingKey)) return;
    this.selected = this.selected.size === this.selectable.size ? new Map() : new Map(this.selectable);
    this.updateControls();
  }

  async recordQueue() {
    const { count, cursor, groups } = this.proposed;
    if (!this.current() || !count || this.collecting || this.pendingActions.has(this.pendingKey)) return;
    // Snapshot the loaded revisions and read the entire tail before the first
    // write. Recording a page changes the queue and invalidates its count.
    const controller = this.collecting = new AbortController();
    const current = () => this.current() && !controller.signal.aborted;
    this.feedback = '';
    this.updateControls();
    const facts = new Map();
    const add = rows => {
      for (const group of rows) for (const fact of group.facts) facts.set(fact.fact_id, fact);
    };
    add(groups.values());
    const changed = 'Proposals changed. Review the list and try again.';
    try {
      let next = cursor;
      while (next) {
        const before = facts.size;
        const page = await this.readPage(next, false, controller.signal, current);
        if (!current()) return;
        add(page.groups);
        if (page.count !== count || facts.size === before || facts.size > count) throw Error(changed);
        next = page.next_cursor;
      }
      if (facts.size !== count) throw Error(changed);
    } catch (error) {
      if (current()) {
        this.feedback = error.message || 'Couldn’t read all proposals.';
        void this.load(this.proposed);
      }
      return;
    } finally {
      this.collecting = null;
      if (current()) this.updateControls();
    }
    const ready = [...facts.values()].filter(fact => fact.available !== false);
    if (ready.length) this.start('record', ready);
    else {
      this.feedback = 'No proposals are ready to record.';
      this.updateControls();
    }
  }

  toggleAside() {
    this.asideOpen = !this.asideOpen;
    this.updateControls();
  }

  updateControls() {
    const selected = this.selected.size;
    const pending = this.pendingActions.get(this.pendingKey);
    const saving = this.saving || Boolean(pending?.flight);
    if (this.tablePanel) {
      this.tablePanel.update(this.proposed, pending, saving, this.feedback);
      return;
    }
    const locked = Boolean(pending || this.collecting);
    if (this.selectAll) {
      const all = selected && selected === this.selectable.size;
      const label = all ? 'Clear selection' : 'Select all';
      if (this.selectAll.textContent !== label) this.selectAll.textContent = label;
      this.selectAll.disabled = locked || !this.selectable.size;
      this.recordAll.hidden = !this.proposed.count;
      this.recordAll.disabled = locked || Boolean(this.proposed.error) ||
        !(this.selectable.size || this.proposed.cursor);
      this.selectAll.hidden = this.record.hidden = this.dismiss.hidden = Boolean(pending && !saving);
    }
    if (this.offerPage) {
      this.host.hidden = !this.proposed.count && !this.proposed.error && !pending;
      const label = 'Record ' + selected;
      if (this.record.textContent !== label) this.record.textContent = label;
      this.defer.disabled = locked;
    }
    this.filters.forEach((button, index) => {
      button.setAttribute('aria-pressed', String((index === 0) === this.tonight));
      button.disabled = locked;
    });
    this.record.disabled = this.dismiss.disabled = locked || !selected;
    // With nothing to tick, the bar would only cover the page on a phone.
    if (!this.offerPage) this.actionBar.hidden = this.proposed.count === 0 && !locked;
    this.more.hidden = !this.proposed.cursor;
    this.more.disabled = this.offerPage ? this.proposed.loading : locked || this.proposed.loadingMore;
    this.moreAside.hidden = !this.aside.cursor;
    this.moreAside.disabled = this.aside.loading;
    this.retryRead.hidden = !this.proposed.error;
    this.retryAside.hidden = !this.aside.error;
    this.retry.hidden = !pending || saving;
    const setAside = this.aside.count;
    this.asideToggle.hidden = !setAside && !this.aside.error;
    this.asidePanel.hidden = this.asideToggle.hidden || !this.asideOpen;
    this.asideToggle.setAttribute('aria-expanded', String(!this.asidePanel.hidden));
    const asideLabel = setAside
      ? setAside.toLocaleString() + ' set aside · ' + (this.asidePanel.hidden ? 'show' : 'hide')
      : 'Set-aside facts';
    if (this.asideToggle.textContent !== asideLabel) this.asideToggle.textContent = asideLabel;
    this.asideStatus.textContent = this.aside.error || (this.aside.loading ? 'Reading set-aside facts…' : '');
    const unconfirmed = pending?.kind === 'dismiss' && pending.completed
      ? 'Dismissed ' + amount(pending.completed, 'fact') + '. The next dismissal was not confirmed.'
      : pending?.kind === 'record' && pending.completed
        ? 'Recorded ' + amount(total(pending.results.map(recorded)), 'fact') + '. Retry the unconfirmed batch.'
        : 'The change was not confirmed. Retry the same request.';
    this.status.textContent = pending ? (saving ? 'Saving…' : unconfirmed)
      : this.collecting ? 'Reading all proposals…' : this.feedback || this.proposed.error || (this.proposed.loading && this.proposed.count === null ? 'Reading proposals…'
        : this.proposed.count !== 0 ? ''
          : this.hasSuggestions ? (this.tonight ? 'No facts to review tonight.' : 'No facts to review.')
            : (this.tonight ? 'Nothing new tonight.' : 'No proposals.'));
    for (const checkbox of this.list.querySelectorAll('input')) {
      checkbox.checked = this.selected.has(checkbox.value);
      checkbox.disabled = locked || (this.offerPage && selected >= LIMIT && !checkbox.checked);
    }
    for (const button of this.host.querySelectorAll('[data-proposal-action]')) button.disabled = locked;
  }

  command(kind, args, fact, operationId) {
    return this.envelope({
      kind: 'knowledge.' + kind,
      target: { wiki_id: this.wikiId, ...(fact ? { fact_id: fact.fact_id } : {}), ...(operationId ? { operation_id: operationId } : {}) },
      expected: fact ? { fact_revision: fact.fact_revision } : {}, args,
      operation_id: this.doc.defaultView.crypto.randomUUID(),
    });
  }

  start(kind, facts = [...this.selected.values()], title) {
    if (!this.current() || !facts.length || this.pendingActions.has(this.pendingKey)) return;
    const requests = [];
    if (kind === 'record') {
      const batches = recordBatches(facts);
      if (!batches) {
        this.feedback = 'More than 25 proposals may affect the same field or fact. Select a smaller group to record.';
        this.dismissReturn?.();
        this.updateControls();
        this.status?.scrollIntoView({ block: 'center' });
        return;
      }
      for (const batch of batches) requests.push(this.command('record_proposed', { facts: batch.map(selection) }));
    } else {
      for (const fact of facts) requests.push(kind === 'dismiss'
        ? this.command('dismiss_proposed', { reason: 'dismissed' }, fact) : this.command('keep_set_aside', {}, fact));
    }
    this.pendingActions.set(this.pendingKey, { requests, kind, title, completed: 0, results: [] });
    void this.save();
  }

  async receipt(request) {
    let receipt;
    try { receipt = await this.send(request); }
    catch (error) { receipt = attemptOf(error)?.details; }
    if (receipt?.instance_id !== request.instance_id || receipt?.kind !== request.kind ||
        receipt?.operation_id !== request.operation_id) return null;
    if (receipt.status === 'committed' && receipt.recorded === true) return receipt;
    return receipt.status === 'rejected' && (receipt.recorded || receipt.error?.retryable === false) ? receipt : null;
  }

  async run(attempt) {
    while (attempt.completed < attempt.requests.length) {
      const receipt = await this.receipt(attempt.requests[attempt.completed]);
      if (receipt?.status !== 'committed') return receipt;
      attempt.completed += 1;
      attempt.results.push(receipt.result);
    }
    return { status: 'committed' };
  }

  async save() {
    const attempt = this.pendingActions.get(this.pendingKey);
    if (!attempt || this.saving || !this.current()) return;
    this.saving = true;
    attempt.observer = this;
    this.feedback = '';
    this.updateControls();
    if (!attempt.terminal) {
      attempt.flight ??= this.run(attempt).then(receipt => {
        if (receipt) attempt.terminal = receipt;
        return receipt;
      }).finally(() => { attempt.flight = null; });
      await attempt.flight;
    }
    this.saving = false;
    if (attempt.observer !== this || this.pendingActions.get(this.pendingKey) !== attempt) return;
    if (attempt.terminal) {
      this.pendingActions.delete(this.pendingKey);
      if (this.selectable && attempt.completed) this.proposed.requestedPages = 1;
      this.selected.clear();
      if (attempt.terminal.status === 'rejected') {
        const error = attempt.terminal.error;
        this.feedback = this.table && error?.code === 'FIELD_OCCUPIED'
          ? 'Two values were offered for one field. Choose one in Proposed.'
          : error?.message || 'Theseus refused the change.';
        if (!this.current() && this.wikiCurrent() && !(attempt.kind === 'record' && attempt.completed)) {
          this.notice(this.feedback, null, undefined, undefined, 'trouble');
        }
      }
      if (attempt.completed && this.wikiCurrent()) {
        if (attempt.kind === 'record') {
          const counts = attempt.results.map(recorded).reverse();
          const undo = attempt.requests.slice(0, attempt.completed).reverse()
            .map(request => this.command('record_undo', {}, null, request.operation_id));
          this.undoNotice('Recorded', total(counts), undo, attempt.title, counts);
        } else if (attempt.kind === 'dismiss') {
          const requests = attempt.results.map(result => this.command('keep_set_aside', {}, result));
          this.undoNotice('Dismissed', attempt.completed, requests);
        } else {
          this.feedback = 'Returned to Proposed.';
        }
      }
      if (this.wikiCurrent()) await this.changed();
    }
    this.paintAfterPress(() => this.current(), () => {
      this.updateControls();
      if (this.selectable && attempt.kind === 'record' && attempt.terminal?.status === 'rejected') {
        this.status.scrollIntoView({ block: 'center' });
      }
    });
  }

  undoNotice(verb, count, requests, title, counts) {
    let words = verb + ' ' + amount(count, 'fact') + (title ? ' for “' + title + '”' : '');
    const partial = counts && this.feedback;
    if (partial) {
      words += '. ' + this.feedback;
      this.feedback = words;
    }
    const attempt = { requests, completed: 0, results: [] };
    const undo = async () => {
      const receipt = await this.run(attempt);
      if (partial && this.feedback === words) this.feedback = '';
      if (this.wikiCurrent()) await this.changed();
      if (receipt?.status === 'committed') {
        this.notice('Returned ' + amount(count, 'fact') + ' to Proposed', null, undefined, undefined, 'done');
      } else {
        const returned = counts ? total(counts.slice(0, attempt.completed)) : attempt.completed;
        const progress = returned ? 'Returned ' + amount(returned, 'fact') + ' to Proposed. ' : '';
        if (receipt) {
          this.notice(progress + (receipt.error?.message || 'Could not undo that change.'), null, undefined, undefined, 'trouble');
        } else {
          this.notice(progress + 'Undo was not confirmed.', undo, 'Retry Undo', undefined, 'trouble');
        }
      }
    };
    this.notice(words, undo, 'Undo', title, partial ? 'trouble' : undefined);
  }

  notice(words, undo, label = 'Undo', title, tone) {
    // Retire only this queue’s earlier return confirmation. Stacked confirmations
    // can cover More proposals on touch screens. Keep any live Undo or Retry.
    this.dismissReturn?.();
    this.dismissReturn = null;
    const dismiss = showDossierUndo(this.doc, words, undo, title, label, {
      ...(this.offerPage || this.table ? { duration: 6000 } : {}),
      tone, onNotice: notice => notice.classList.add('wiki-proposal-notice'),
    });
    if (this.selectable && !undo && tone === 'done') this.dismissReturn = dismiss;
  }
}
