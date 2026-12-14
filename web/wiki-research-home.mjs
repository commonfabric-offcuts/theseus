import { NOT_TAKEN, notTaken } from './api.mjs';
import { linkNode } from './links.mjs';
import { ResearchHomeSections } from './wiki-research-sections.mjs';

const sections = [
  ['open_questions', 'Open questions', 'No open questions yet.'],
  ['concepts', 'What we know', 'No concepts recorded yet.'],
  ['reading_list', 'Reading list', 'No sources listed yet.'],
  ['frontier', 'Frontier', 'No new questions to review.'],
];
const cadences = { nightly: 'nightly', weekly: 'weekly', on_request: 'on request' };
const date = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
const styles = new WeakMap();

export function loadResearchHomeStyle(doc) {
  if (styles.has(doc)) return styles.get(doc);
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('./wiki-research-home.css', import.meta.url).href;
  const ready = new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = () => {
      styles.delete(doc);
      link.remove();
      reject(Error('Couldn’t load Research Home.'));
    };
  });
  styles.set(doc, ready);
  doc.head.append(link);
  return ready;
}

export class ResearchHome {
  constructor({ host, wikiId, workspaceId, read, current, envelope, send, pendingActions,
    openSource, openPage, openHomePage, refreshContents, discussions, canPaint, frame, renderers }) {
    Object.assign(this, { host, wikiId, workspaceId, read, current, envelope, send, pendingActions,
      openSource, openPage, openHomePage, refreshContents, discussions, canPaint });
    this.doc = host.ownerDocument;
    const binding = envelope({ expected: {} });
    this.pendingKey = JSON.stringify(['research-home', binding.instance_id, binding.expected.authority, wikiId]);
    this.abort = new AbortController();
    this.header = this.node('div', 'research-home-meta');
    this.homePage = this.button('All facts and notes on this page ›', () => {
      if (this.active() && this.homePageId) this.openHomePage(this.homePageId);
    }, 'home-page');
    this.homePage.hidden = true;
    this.status = this.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.loadStatus = this.node('p', 'knowledge-status research-home-load');
    this.loadStatus.setAttribute('role', 'status');
    this.retry = this.button('Retry', () => this.retryAction(), 'feedback:retry');
    this.retry.hidden = true;
    this.feedback = this.node('div', 'research-home-feedback');
    this.feedback.append(this.status, this.retry);
    this.groups = new Map();
    this.homeSections = new ResearchHomeSections(this, frame, renderers);
    this.host.replaceChildren(this.node('p', 'research-home-intro',
      'Learns a subject: it starts from questions, and every answer carries its sources'),
      this.header, this.feedback, this.loadStatus, this.homeSections.host, this.homePage);
    for (const [key, name, empty] of sections) {
      const panel = this.node('section', 'research-home-section');
      const heading = this.node('h3', 'knowledge-small-caps', name);
      const rows = this.node('ul', 'research-home-rows');
      const more = this.button('More ' + name.toLowerCase(), () => this.more(key), 'more:' + key);
      panel.append(heading, rows, more);
      panel.hidden = true;
      this.host.append(panel);
      this.groups.set(key, { panel, rows, more, empty, items: new Map(), cursor: null, pages: 1 });
    }
    this.host.append(this.homeSections.notes);
    const attempt = this.pendingActions.get(this.pendingKey);
    if (attempt?.promise) {
      this.status.textContent = attempt.action === 'drop' ? 'Dropping question…' : 'Starting research…';
      void this.observe(attempt.promise);
    } else if (attempt) this.status.textContent = attempt.index ? 'Question kept. Retry starting its dossier.'
      : 'The change is unconfirmed. Retry the same action.';
    this.paintAction();
  }

  node(tag, classes = '', text = '') {
    const element = this.doc.createElement(tag);
    element.className = classes;
    element.textContent = text;
    return element;
  }

  button(label, action, key, classes = 'wiki-control') {
    const button = this.node('button', classes, label);
    button.type = 'button';
    button.onclick = action;
    if (key !== undefined) button.dataset.researchFocus = key;
    return button;
  }

  active() {
    return !this.abort.signal.aborted && this.current();
  }

  async view(args, read) {
    const response = await (read ? read('knowledge_research', args) :
      this.read('knowledge_research', args, this.abort.signal, () => this.active()));
    if (response.wiki_id !== this.wikiId) throw Error('This Research Home belongs to another wiki.');
    return response;
  }

  async load(read = null) {
    if (this.loading) {
      await this.loading.catch(() => {});
      if (!this.active()) return;
      return this.load(read);
    }
    const job = this.loading = this.loadHome(read);
    try { await job; }
    finally { if (this.loading === job) this.loading = null; }
  }

  async loadHome(read) {
    if (!this.snapshot) this.loadStatus.textContent = 'Loading Research Home…';
    const request = this.request = Symbol();
    const current = () => this.active() && request === this.request;
    const countedAt = this.discussions?.nextCountRead();
    try {
      const result = await this.view({ wiki_id: this.wikiId }, read);
      if (!current()) return;
      const questions = this.groups.get('open_questions');
      const questionMissing = () => {
        const active = this.discussions?.active;
        return active && questions.rows.contains(active.host) &&
          !result.open_questions.some(question => question.id === active.subject.ref);
      };
      let pages = 1;
      while (result.next_cursor.open_questions && (pages < questions.pages ||
          (pages === questions.pages && questionMissing()))) {
        const cursor = result.next_cursor.open_questions;
        const next = await this.view({ wiki_id: this.wikiId, section: 'open_questions', cursor }, read);
        if (!current()) return;
        result.open_questions.push(...next.open_questions);
        const returned = next.next_cursor.open_questions;
        result.next_cursor.open_questions = JSON.stringify(returned) === JSON.stringify(cursor) ? null : returned;
        pages++;
      }
      const snapshot = JSON.stringify(result);
      if (snapshot !== this.snapshot && !await this.canPaint(this.host, current)) return;
      while (result.next_cursor.open_questions && questionMissing()) {
        if (!await this.discussions.fold(false) || !current()) return;
      }
      questions.pages = pages;
      this.loadStatus.textContent = '';
      if (snapshot === this.snapshot) return this.homeSections.load(result.home_page_id, read);
      this.snapshot = snapshot;
      this.homePageId = result.home_page_id;
      this.homePage.hidden = !this.homePageId;
      this.hasResearcher = Boolean(result.header?.research_agent_id);
      this.preserveFocus(() => {
        this.paintHeader(result.header);
        for (const [key, group] of this.groups) {
          group.items = new Map(result[key].map(row => [row.id, row]));
          group.cursor = result.next_cursor[key];
          this.paintGroup(key, group, countedAt);
        }
      });
      this.paintAction();
      await this.homeSections.load(result.home_page_id, read);
    } catch (error) {
      if (!this.active() || request !== this.request) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        this.discussions?.closeIn(this.host, true);
        this.homeSections.clear();
        this.header.replaceChildren();
        this.headerDrawn = null;
        this.snapshot = null;
        this.homePageId = null;
        this.homePage.hidden = true;
        for (const group of this.groups.values()) {
          group.items.clear();
          group.drawn = null;
          group.pages = 1;
          group.rows.replaceChildren();
          group.panel.hidden = true;
        }
        this.retry.hidden = true;
        this.status.textContent = '';
        this.loadStatus.textContent = 'This Research Home is no longer available.';
        return;
      }
      if (read) throw error;
      this.loadStatus.replaceChildren(this.button('Retry Research Home', () => this.load(), 'feedback:load'));
    }
  }

  paintHeader(header) {
    const drawn = JSON.stringify(header);
    if (this.headerDrawn === drawn) return;
    this.headerDrawn = drawn;
    const name = header?.research_agent_name;
    const cadence = cadences[header?.cadence];
    const words = name ? [`Researched${cadence ? ' ' + cadence : ''} by ${name}`] : ['Research agent unavailable'];
    if (header?.cadence === 'paused') words.push('Paused');
    if (header?.last_run_ms) words.push('last run ' + date.format(header.last_run_ms));
    if (Number.isInteger(header?.recorded_last_week)) {
      const count = header.recorded_last_week;
      words.push(`${count.toLocaleString()} ${count === 1 ? 'fact' : 'facts'} this week`);
    }
    this.header.textContent = words.join(' · ');
    if (header?.digest) this.header.append(this.doc.createTextNode(' · '), this.dossier('Digest ›', header.digest));
  }

  preserveFocus(paint) {
    const prior = this.doc.activeElement;
    const key = this.host.contains(prior) ? prior.dataset.researchFocus : undefined;
    paint();
    if (!key || prior.isConnected) return;
    const next = [...this.host.querySelectorAll('[data-research-focus]')]
      .find(control => control.dataset.researchFocus === key);
    next?.focus({ preventScroll: true });
  }

  dossier(label, ref) {
    const route = { kind: 'topic', id: ref.topic_id, message: ref.id };
    const link = { route, written: true, writtenQuery: true };
    const node = linkNode(this.doc, label, link);
    node.dataset.researchFocus = 'dossier:' + ref.id;
    return node;
  }

  get discussionRows() { return this.groups.get('open_questions').rows; }

  paintGroup(key, group, countedAt) {
    group.panel.hidden = false;
    // An unchanged row stays in the page: rebuilding it under a press would lose the press.
    const drawn = group.drawn;
    group.drawn = new Map([...group.items.values()].map(item => {
      const kept = drawn?.get(item.id);
      if (key === 'open_questions') return [item.id, this.drawQuestion(item, kept, countedAt)];
      const words = JSON.stringify([item, this.hasResearcher]);
      return [item.id, kept?.words === words ? kept : { words, row: this.item(key, item) }];
    }));
    const rows = [...group.drawn.values()].map(entry => entry.row);
    if (!rows.length && !group.cursor) rows.push(this.node('li', 'research-home-empty', group.empty));
    const remaining = new Set(rows);
    for (const row of [...group.rows.children]) {
      if (remaining.has(row)) continue;
      this.discussions?.closeIn(row, true);
      row.remove();
    }
    rows.forEach((row, index) => {
      if (group.rows.children[index] !== row) group.rows.insertBefore(row, group.rows.children[index] ?? null);
    });
    group.more.hidden = !group.cursor;
    group.more.disabled = false;
    const more = 'More ' + sections.find(section => section[0] === key)[1].toLowerCase();
    if (group.more.textContent !== more) group.more.textContent = more;
  }

  item(key, item) {
    const row = this.node('li', 'research-home-row');
    const words = item.words || item.subject;
    if (key === 'concepts' || key === 'reading_list') {
      const title = item.year ? `${item.name} · ${item.year}` : item.name;
      const open = this.button(title, () => this.openPage(item.id), key + ':' + item.id, 'research-home-page');
      row.classList.add('research-home-link');
      row.append(open);
      if (item.summary) row.append(this.node('p', 'research-home-description', item.summary));
      return row;
    }
    row.dataset.questionId = item.id;
    const head = this.node('div', 'research-home-question-head');
    head.append(this.node('h4', 'research-home-question', words));
    row.append(head);
    row.classList.add('research-home-frontier');
    if (item.why) head.append(this.node('p', 'research-home-description', item.why));
    const actions = this.node('div', 'research-home-actions');
    actions.append(this.actionButton('Drop', 'drop', item), this.actionButton('Keep', 'keep', item));
    row.append(actions);
    return row;
  }

  drawQuestion(item, kept, countedAt) {
    const { thread_count, message_count, unread_count, ...card } = item;
    const words = JSON.stringify([card, this.hasResearcher]);
    const label = item.words || item.subject;
    const count = message_count ?? thread_count ?? 0;
    const entry = kept ?? { row: this.node('li', 'research-home-row'), content: null };
    if (!kept) {
      entry.row.dataset.questionId = entry.row.dataset.factRow = item.id;
      entry.subject = {
        kind: 'fact', ref: item.id, topicId: item.topic_id, label, count, unread: unread_count,
      };
      entry.button = this.discussions?.attach(entry.row, entry.subject);
      if (entry.button) entry.button.dataset.researchFocus = 'question-discussion:' + item.id;
    }
    if (entry.item !== item) {
      entry.subject.label = label;
      if (entry.button) this.discussions.paintCount(entry.button, count, label, countedAt);
      entry.item = item;
    }
    if (entry.words !== words) {
      const content = this.questionContent(item, label, entry.button);
      if (entry.content) entry.content.replaceWith(content);
      else entry.row.prepend(content);
      entry.content = content;
      entry.words = words;
    }
    return entry;
  }

  questionContent(item, words, discussion) {
    const content = this.node('div', 'research-home-open-card');
    const head = this.node('div', 'research-home-question-head');
    head.append(this.node('h4', 'research-home-question', words));
    content.append(head);
    const count = item.answer?.source_count;
    const answered = Number.isInteger(count)
      ? `Answered · ${count.toLocaleString()} ${count === 1 ? 'source' : 'sources'}` : 'Answered';
    const status = { answered, contested: 'Contested', in_progress: 'In progress', open: 'Open' }[item.status];
    const chip = this.node('span', 'research-home-chip', status);
    chip.dataset.status = item.status;
    const actions = this.node('div', 'research-home-question-status');
    actions.append(chip);
    if (discussion) actions.append(discussion);
    head.append(actions);
    if (item.answer) {
      const answer = this.node('p', 'research-home-answer', item.answer.words);
      for (const source of item.answer.sources) answer.append(this.sourceNumber(source));
      const others = count - item.answer.sources.length;
      if (others > 0) answer.append(this.node('sup', 'research-home-source', '+' + others));
      content.append(answer);
    }
    if (item.find_out) {
      content.append(this.dossier('Find out dossier ↗', item.find_out));
    } else if (item.status === 'open' && this.hasResearcher) {
      content.append(this.actionButton('Find out', 'find', item));
    }
    return content;
  }

  sourceNumber(source) {
    const marker = this.node('sup', 'research-home-source');
    const number = String(source.number);
    const label = 'Source ' + number + (source.label ? ', ' + source.label : '');
    let control;
    if (source.kind === 'url') {
      try {
        const url = new URL(source.ref);
        if (url.protocol === 'http:' || url.protocol === 'https:') {
          control = this.node('a', '', number);
          control.href = url.href;
          control.target = '_blank';
          control.rel = 'noopener noreferrer';
        }
      } catch { /* A malformed URL has no navigation. */ }
    } else if (source.kind !== 'path') {
      control = this.button(number, () => this.openSource(source, control), undefined, 'research-home-source-button');
    }
    if (!control) control = this.node('span', '', number);
    control.setAttribute('aria-label', label);
    marker.append(control);
    return marker;
  }

  async more(key) {
    const group = this.groups.get(key);
    const cursor = group.cursor;
    if (!cursor || group.more.disabled) return;
    group.more.disabled = true;
    const snapshot = this.snapshot;
    const countedAt = this.discussions?.nextCountRead();
    try {
      const next = await this.view({ wiki_id: this.wikiId, section: key, cursor });
      if (!this.active() || snapshot !== this.snapshot) return;
      for (const row of next[key]) group.items.set(row.id, row);
      group.pages++;
      const returned = next.next_cursor[key];
      group.cursor = JSON.stringify(returned) === JSON.stringify(cursor) ? null : returned;
      this.preserveFocus(() => this.paintGroup(key, group, countedAt));
      this.paintAction();
      return true;
    } catch (error) {
      if (!this.active() || snapshot !== this.snapshot) return;
      if (error.details?.error?.code === 'FORBIDDEN') { await this.load(); return; }
      group.more.disabled = false;
      group.more.textContent = 'Retry';
    }
  }

  async reviewContested(questionId, current) {
    const group = this.groups.get('open_questions');
    const active = () => this.active() && current();
    if (!active() || !this.snapshot || this.loadStatus.textContent) return null;
    const contested = () => questionId ? group.items.get(questionId) :
      [...group.items.values()].find(item => item.status === 'contested');
    let item = contested();
    while (!item && group.cursor && active()) {
      const cursor = group.cursor;
      if (!await this.more('open_questions') || cursor === group.cursor) return null;
      item = contested();
    }
    if (!active()) return null;
    if (item?.status !== 'contested') return false;
    const heading = group.drawn.get(item.id)?.row.querySelector('.research-home-question');
    if (!heading?.isConnected) return null;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'center' });
    return true;
  }

  command(kind, target, args, expected = {}) {
    return this.envelope({
      kind: 'knowledge.' + kind, target, args, expected,
      operation_id: this.doc.defaultView.crypto.randomUUID(),
    });
  }

  actionButton(label, action, item) {
    const control = this.button(label, () => this.start(action, item), action + ':' + item.id);
    control.dataset.researchAction = action;
    return control;
  }

  start(action, item) {
    if (!this.active() || this.pendingActions.has(this.pendingKey)) return;
    const research = () => this.command('research', { workspace_id: this.workspaceId }, { question_id: item.id });
    const wiki = { wiki_id: this.wikiId };
    const steps = action === 'keep' ? [
      this.command('record_proposed', wiki, { facts: [{ fact_id: item.id, fact_revision: item.revision }] }), research(),
    ] : action === 'drop' ? [
      this.command('dismiss_proposed', { ...wiki, fact_id: item.id }, { reason: 'dismissed' }, { fact_revision: item.revision }),
    ] : [research()];
    const attempt = { action, itemId: item.id, steps, index: 0 };
    this.pendingActions.set(this.pendingKey, attempt);
    this.run(attempt);
  }

  retryAction() {
    const attempt = this.pendingActions.get(this.pendingKey);
    if (attempt && !attempt.promise) this.run(attempt);
  }

  run(attempt) {
    if (!this.active()) return;
    attempt.promise = this.perform(attempt).then(result => {
      attempt.promise = null;
      if (!result.retry) this.pendingActions.delete(this.pendingKey);
      return result;
    });
    this.status.textContent = attempt.action === 'drop' ? 'Dropping question…' : 'Starting research…';
    this.paintAction();
    void this.observe(attempt.promise);
  }

  paintAction() {
    const attempt = this.pendingActions.get(this.pendingKey);
    this.retry.hidden = !attempt || Boolean(attempt.promise);
    for (const control of this.host.querySelectorAll('[data-research-action]')) control.disabled = Boolean(attempt);
  }

  async perform(attempt) {
    while (attempt.index < attempt.steps.length) {
      const step = attempt.steps[attempt.index];
      let receipt, error;
      try { receipt = await this.send(step); }
      catch (failure) { error = failure; }
      if (receipt && (receipt.instance_id !== step.instance_id || receipt.kind !== step.kind ||
          receipt.operation_id !== step.operation_id)) receipt = null;
      if (receipt?.status === 'committed' && receipt.recorded === true) {
        if (step.kind === 'knowledge.record_proposed' && !receipt.result?.facts?.some(fact => fact.fact_id === attempt.itemId)) {
          return { retry: false, message: 'The saved proposal did not return this question.' };
        }
        attempt.index += 1;
        continue;
      }
      if (receipt && !['rejected', 'retryable'].includes(receipt.status)) receipt = null;
      const { kind, why } = notTaken({ error, receipt });
      const retry = ['unconfirmed', 'unreached', 'restarted', 'busy'].includes(kind);
      const prefix = attempt.index ? 'Question kept. ' : '';
      const message = prefix + (why || NOT_TAKEN[kind] || 'Connection interrupted') +
        (retry ? '. Retry the same action.' : '.');
      return { retry, message };
    }
    return { retry: false, message: attempt.action === 'drop' ? 'Question dropped.' : 'Find out dossier ready.' };
  }

  async observe(promise) {
    const result = await promise;
    if (this.active()) {
      this.status.textContent = result.message;
      this.paintAction();
      await this.load();
    }
    await this.refreshContents();
  }

  dispose() {
    this.abort.abort();
    this.homeSections.clear();
  }
}
