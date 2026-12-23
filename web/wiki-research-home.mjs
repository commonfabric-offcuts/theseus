import { nextWikiRun } from './wiki-schedule.mjs';
import { finishPaint } from './action-timing.mjs';
import { NOT_TAKEN, notTaken } from './api.mjs';
import { linkNode } from './links.mjs';
import { ResearchHomeSections } from './wiki-research-sections.mjs';
import { findWikiPictureRow, markWikiPictureDestination } from './wiki-picture.mjs';
import { headlineOf } from './wiki-research-headline.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { wikiSettingReceipt } from './wiki-reading-mode.mjs';

const sections = [
  ['open_questions', 'Open questions', 'No open questions yet.'],
  ['concepts', 'What we know', 'No concepts recorded yet.'],
  ['reading_list', 'Reading list', 'No sources listed yet.'],
  ['frontier', 'Frontier', 'No new questions to review.'],
];
const defaultRunWindow = 2 * 60 * 60 * 1000;
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const keeperTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const pauseDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const scheduleWeekday = new Intl.DateTimeFormat(undefined, { weekday: 'long', timeZone: 'America/Los_Angeles' });
const day = 24 * 60 * 60 * 1000;
const week = 7 * 24 * 60 * 60 * 1000;
const clockSkewAllowance = 5 * 60 * 1000;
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
    openSource, openPage, openHomePage, openFact, keeper, refreshContents, discussions, canPaint, frame, renderers, picture }) {
    Object.assign(this, { host, wikiId, workspaceId, read, current, envelope, send, pendingActions,
      openSource, openPage, openHomePage, openFact, keeper, refreshContents, discussions, canPaint });
    this.doc = host.ownerDocument;
    const binding = envelope({ expected: {} });
    this.pendingKey = JSON.stringify(['research-home', binding.instance_id, binding.expected.authority, wikiId]);
    this.keeperPendingKey = this.pendingKey + ':keeper';
    this.abort = new AbortController();
    this.opening = this.node('div', 'research-home-opening');
    this.hero = this.node('div', 'research-home-lead');
    this.leadQuestion = this.node('p', 'research-home-lead-question');
    this.headline = this.node('h2', 'research-home-headline');
    this.headline.tabIndex = -1;
    this.openAnswer = this.factControl('opening-answer');
    this.answerPreview = this.factControl('opening-answer-preview');
    this.answerPreview.classList.add('research-home-answer-preview');
    this.answerSources = this.node('span');
    this.openingDetails = this.node('div', 'research-home-opening-details');
    this.picture = picture({
      current: () => this.active(), refresh: () => this.load(),
      fallback: () => this.headline.hidden ? frame.pageBody.querySelector('.wiki-page-title') : this.headline,
      visit: target => frame.visitPicture(target, this),
    });
    this.hero.append(this.leadQuestion, this.headline, this.picture.root, this.openingDetails);
    this.header = this.node('div', 'research-home-meta');
    this.keeperState = this.node('span', 'research-home-keeper-state');
    this.nextRun = this.node('span', 'research-home-next-run');
    this.keeperAction = this.button('', () => this.changeKeeperStatus(this.keeperRequest), 'keeper-action');
    this.policyText = this.node('span', 'research-home-recording-policy');
    this.policyButton = this.button('', () => this.openKeeperPolicy(), 'keeper-policy');
    this.policyButton.setAttribute('aria-haspopup', 'menu');
    this.keeperFeedback = this.node('span', 'knowledge-status');
    this.keeperFeedback.setAttribute('role', 'status');
    this.digest = this.node('span');
    this.changed = this.node('span', 'research-home-recent');
    const statusWords = this.node('div', 'research-home-status-words');
    const keeperRun = this.node('div', 'research-home-keeper-run');
    keeperRun.append(keeper.root, this.keeperState);
    statusWords.append(keeperRun, this.keeperAction, this.digest, this.changed,
      this.policyText, this.policyButton, this.keeperFeedback, this.nextRun);
    this.header.append(statusWords);
    this.opening.append(this.hero, this.header);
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
    this.host.replaceChildren(this.opening, this.feedback, this.loadStatus);
    for (const [key, name, empty] of sections) {
      const panel = this.node('section', 'research-home-section');
      const heading = this.node('h3', 'knowledge-small-caps', name);
      const rows = this.node('ul', 'research-home-rows');
      const more = this.button('More ' + name.toLowerCase(), () => this.more(key), 'more:' + key);
      panel.append(heading, rows, more);
      panel.hidden = true;
      this.host.append(panel);
      if (key === 'open_questions') this.host.append(this.homeSections.host, this.homePage);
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

  factControl(key, answerId) {
    const control = this.node('span', 'research-home-headline-button');
    control.tabIndex = 0;
    control.setAttribute('role', 'button');
    control.dataset.researchFocus = key;
    const open = () => this.openFact(answerId ?? this.openingAnswerId, control);
    control.onclick = () => {
      if (this.doc.getSelection()?.isCollapsed !== false) open();
    };
    control.onkeydown = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (!event.repeat) open();
    };
    return control;
  }

  active() {
    return !this.abort.signal.aborted && this.current();
  }

  async view(args, read, timing) {
    const response = await (read ? read('knowledge_research', args) :
      this.read('knowledge_research', args, this.abort.signal, () => this.active(), undefined, timing));
    if (response.wiki_id !== this.wikiId) throw Error('This Research Home belongs to another wiki.');
    return response;
  }

  async load(read = null, timing) {
    if (this.loading) {
      await this.loading.catch(() => {});
      if (!this.active()) return;
      return this.load(read, timing);
    }
    const job = this.loading = this.loadHome(read, timing);
    try { await job; }
    finally { if (this.loading === job) this.loading = null; }
  }

  async loadHome(read, timing) {
    if (!this.snapshot) this.loadStatus.textContent = 'Loading Research Home…';
    const request = this.request = Symbol();
    const current = () => this.active() && request === this.request;
    const countedAt = this.discussions?.nextCountRead();
    try {
      const result = await this.view({ wiki_id: this.wikiId }, read, timing);
      if (!current()) return;
      const opening = result.opening_question;
      const questions = this.groups.get('open_questions');
      const questionMissing = () => {
        const active = this.discussions?.active;
        return active && questions.rows.contains(active.host) &&
          active.subject.ref !== opening?.id &&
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
      const movesDiscussion = () => {
        const active = this.discussions?.active;
        return active && (this.opening.contains(active.host)
          ? active.subject.ref !== opening?.id : questions.rows.contains(active.host) && active.subject.ref === opening?.id);
      };
      while ((result.next_cursor.open_questions && questionMissing()) || movesDiscussion()) {
        if (!await this.discussions.fold(false) || !current()) return;
      }
      questions.pages = pages;
      this.loadStatus.textContent = '';
      if (snapshot === this.snapshot) {
        this.paintKeeperStatus();
        finishPaint(timing, 'wiki_content_dom');
        await Promise.all([
          this.picture.update(result, result.home_page_id, current), this.homeSections.load(result.home_page_id, read),
        ]);
        return;
      }
      this.snapshot = snapshot;
      this.homePageId = result.home_page_id;
      this.homePage.hidden = !this.homePageId;
      this.hasResearcher = Boolean(result.header?.research_agent_id);
      this.preserveFocus(() => {
        this.paintOpening(opening, result.header, countedAt);
        for (const [key, group] of this.groups) {
          group.items = new Map(result[key].filter(row => key !== 'open_questions' || row.id !== opening?.id)
            .map(row => [row.id, row]));
          group.cursor = result.next_cursor[key];
          this.paintGroup(key, group, countedAt);
        }
      });
      this.paintAction();
      finishPaint(timing, 'wiki_content_dom');
      await Promise.all([
        this.picture.update(result, result.home_page_id, current), this.homeSections.load(result.home_page_id, read),
      ]);
    } catch (error) {
      if (!this.active() || request !== this.request) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        this.discussions?.closeIn(this.host, true);
        this.homeSections.clear();
        await this.picture.update({}, null, current);
        this.paintOpening(null, null, countedAt);
        this.opening.hidden = true;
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

  paintOpening(item, header, countedAt) {
    this.opening.hidden = false;
    this.paintHeader(header);
    const id = item?.id;
    const question = item?.words || item?.subject;
    if (this.openingSubject?.ref !== id) {
      this.openingDiscussion?.remove();
      this.openingSubject = item && { kind: 'fact', ref: id, topicId: item.topic_id, label: question,
        count: item.message_count ?? item.thread_count, unread: item.unread_count };
      this.openingDiscussion = item && this.discussions?.attach(this.opening, this.openingSubject);
      if (this.openingDiscussion) {
        this.openingDiscussion.dataset.researchFocus = 'question-discussion:' + id;
        this.header.append(this.openingDiscussion);
      }
    }
    this.openingQuestion = item;
    if (item) {
      this.opening.dataset.questionId = this.opening.dataset.factRow = id;
      this.opening.dataset.questionLabel = question;
      this.headline.dataset.wikiPictureRow = item.subject;
      if (this.openingDiscussion) {
        this.openingSubject.label = question;
        this.discussions.paintCount(this.openingDiscussion, item.message_count ?? item.thread_count,
          question, countedAt, item.unread_count);
      }
    } else {
      delete this.opening.dataset.questionId;
      delete this.opening.dataset.factRow;
      delete this.opening.dataset.questionLabel;
      delete this.headline.dataset.wikiPictureRow;
    }
    const answer = item?.answer;
    const now = Date.now();
    const recorded = answer?.recorded_ms;
    const age = now - recorded;
    const sameDay = new Date(recorded).toDateString() === new Date(now).toDateString();
    this.changed.textContent = age >= -clockSkewAllowance && age < week
      ? 'Changed ' + (sameDay ? 'today' : weekday.format(recorded)) : '';

    const drawn = JSON.stringify([id, question, answer, item?.find_out, item?.status, this.hasResearcher, this.unanswered]);
    if (drawn === this.openingDrawn) return;
    this.openingDrawn = drawn;
    const lead = answer && headlineOf(answer.words);
    this.openingAnswerId = answer?.id ?? null;
    // The lead answer is part of the count, even when it takes the headline.
    this.leadQuestion.textContent = lead ? question : '';
    this.headline.hidden = !item;
    this.openingDetails.replaceChildren();
    if (!lead) this.headline.textContent = question ?? '';
    if (!item) return;
    if (lead) {
      this.openAnswer.textContent = lead.headline;
      this.answerSources.replaceChildren();
      this.appendSources(this.answerSources, answer);
      if (this.openAnswer.parentElement !== this.headline) {
        this.headline.replaceChildren(this.openAnswer, this.answerSources);
      }
      if (lead.details) this.openingDetails.append(this.node('p', 'research-home-details', lead.details));
    } else if (answer) {
      const paragraph = this.node('p', 'research-home-details');
      this.answerPreview.textContent = answer.words.trim().split(/\r?\n|\r/u, 1)[0];
      paragraph.append(this.answerPreview);
      this.appendSources(paragraph, answer);
      this.openingDetails.append(paragraph);
    } else this.openingDetails.append(this.node('p', 'research-home-details', this.unanswered ?? 'No answer yet.'));
    if (item.status === 'contested') {
      this.openingDetails.append(this.node('p', 'research-home-recent', 'Sources disagree'));
    }
    if (item.find_out) this.openingDetails.append(this.dossier('Find out dossier ↗', item.find_out));
    else if (item.status === 'open' && this.hasResearcher) {
      this.openingDetails.append(this.actionButton('Find out', 'find', item));
    }
  }

  paintHeader(header) {
    this.keeperHeader = header;
    this.unanswered = Number.isFinite(header?.last_run_ms)
      ? 'Not answered in the ' + keeperTime.format(header.last_run_ms) + ' run' : null;
    this.paintKeeperStatus();
    const drawn = JSON.stringify(header);
    if (this.headerDrawn === drawn) return;
    this.headerDrawn = drawn;
    this.keeper.setResearchOverview(true, header?.keeper_id ? null : header?.research_agent_name);
    this.digest.replaceChildren();
    if (header?.digest) this.digest.append(this.dossier('Digest ›', header.digest));
  }

  paintKeeperStatus() {
    const header = this.keeperHeader;
    const { keeper } = this;
    const canManage = keeper.canManage && keeper.writing?.bootstrap.actor_kind === 'human';
    const name = header?.research_agent_name || keeper.wiki.keeper_name;
    const id = header?.research_agent_id;
    const change = (kind, args, label) => ({ kind, args, label });
    const tell = name && id && change('wiki.tell_keeper', { keeper_id: id }, 'Tell ' + name);
    const ask = name && id && change('wiki.tell_keeper', { keeper_id: id, ask_again: true }, 'Ask ' + name);
    const next = header?.next_due_ms;
    const lastRun = header?.last_run_ms;
    const receipt = header?.keeper_tell;
    clearTimeout(this.runTimer);
    const told = receipt?.told_ms;
    const finished = Number.isFinite(lastRun) && (!Number.isFinite(told) || lastRun >= told);
    const due = Number.isFinite(next) && Date.now() - next >= day;
    let words = '', request = null, overdue = false;
    if (this.waitingTell && (receipt?.message_id !== this.waitingTell || receipt.read || finished || !canManage)) {
      this.waitingTell = null;
      this.keeperFeedback.textContent = '';
    }
    if (header?.cadence === 'paused') {
      words = header.paused_ms == null ? 'Paused' : 'Paused since ' + pauseDate.format(header.paused_ms);
      if (Object.hasOwn(header, 'paused_ms')) request = change('wiki.update', { resume_cadence: true }, 'Start again');
    } else if (Number.isFinite(told) && !finished) {
      // Schedule fields can already point to tomorrow. Only the outgoing Tell
      // knows this run's deadline. Older and manual Tells get two hours.
      const deadline = Number.isFinite(receipt.deadline_ms) ? receipt.deadline_ms : told + defaultRunWindow;
      const remaining = deadline - Date.now();
      if (remaining > 0) {
        words = 'is looking into this · started ' + keeperTime.format(told);
        this.runTimer = setTimeout(() => {
          if (this.active()) this.paintKeeperStatus();
        }, Math.min(remaining, 2_147_483_647));
      } else {
        overdue = true;
        request = ask && { ...ask, label: 'Ask again' };
        words = "didn't finish" + (canManage && request ? ' ·' : '');
      }
    } else if (finished) {
      const counts = header.question_counts;
      words = 'Updated ' + keeperTime.format(lastRun);
      if (counts) {
        const noun = counts.total === 1 ? 'question' : 'questions';
        words += ` · ${counts.answered}\u00a0of\u00a0${counts.total} ${noun} answered`;
      }
      if (header.cadence === 'on_request' || due) request = ask;
    } else if (due) {
      overdue = true;
      words = 'Was due ' + scheduleWeekday.format(next);
      request = ask;
    } else if (header?.cadence === 'on_request') {
      words = 'Looks when you ask';
      request = ask;
    } else if (header && name) {
      words = name + ' hasn’t been told yet';
      request = tell;
    }
    let nextRun = '';
    if (!overdue && header?.schedule) nextRun = nextWikiRun(header);
    else if (finished && !due && Number.isFinite(next) && header.cadence !== 'paused') {
      nextRun = 'Next ' + scheduleWeekday.format(next);
    }
    if (this.nextRun.textContent !== nextRun) this.nextRun.textContent = nextRun;
    const pending = this.pendingActions.get(this.keeperPendingKey);
    const policy = header?.approve_first ? 'Asks before recording' : 'Records by itself';
    const interactive = Boolean(header && canManage);
    if (!interactive) this.keeperPolicy?.close(false);
    this.keeperRequest = request;
    this.keeperState.classList.toggle('research-home-keeper-overdue', overdue);
    // Keep the separator attached to the preceding word across line breaks.
    words = words.replace(' ·', '\u00a0·');
    if (this.keeperState.textContent !== words) this.keeperState.textContent = words;
    this.keeperAction.hidden = !(interactive && (request || pending));
    const actionLabel = pending ? (this.keeperSaving ? 'Saving…' : 'Retry ' + pending.label) : request?.label ?? '';
    if (this.keeperAction.textContent !== actionLabel) this.keeperAction.textContent = actionLabel;
    this.keeperAction.disabled = Boolean(this.keeperSaving);
    this.policyText.hidden = !header || interactive;
    if (this.policyText.textContent !== policy) this.policyText.textContent = policy;
    this.policyButton.hidden = !interactive;
    const policyLabel = policy + ' ⌄';
    if (this.policyButton.textContent !== policyLabel) this.policyButton.textContent = policyLabel;
    this.policyButton.disabled = Boolean(pending);
  }

  openKeeperPolicy() {
    if (!this.active() || this.policyButton.hidden || this.policyButton.disabled) return;
    if (this.keeperPolicy?.root.isConnected) return this.keeperPolicy.close(true);
    const choices = [
      [true, 'Ask before recording', 'Facts wait in Proposed until you record them'],
      [false, 'Record by itself', 'Facts go straight on the page'],
    ];
    this.keeperPolicy = openMessageMenu({
      anchor: this.policyButton, label: 'Wiki recording policy', fit: true, selectRow: false,
      sheet: this.doc.defaultView.matchMedia('(max-width: 760px), (pointer: coarse)').matches,
      doc: this.doc, win: this.doc.defaultView,
      items: choices.map(([approve_first, label, description]) => ({
        label, description, checked: approve_first === this.keeperHeader.approve_first,
        glyph: approve_first === this.keeperHeader.approve_first ? 'seat-done' : approve_first ? 'waits' : 'pencil',
        act: () => approve_first !== this.keeperHeader.approve_first && this.changeKeeperStatus({
          kind: 'wiki.update', args: { approve_first }, label: 'recording policy',
        }),
      })),
    });
  }

  async changeKeeperStatus(action) {
    if (!this.active() || this.keeperSaving || this.policyButton.hidden) return;
    const key = this.keeperPendingKey;
    let attempt = this.pendingActions.get(key);
    if (!attempt) {
      if (!action) return;
      const { kind, args, label } = action;
      const expected = kind === 'wiki.update' ? { topic_revision: this.keeper.revision } : {};
      attempt = { label, request: this.envelope({
        operation_id: crypto.randomUUID(), kind, target: { wiki_id: this.wikiId }, args, expected,
      }) };
      this.pendingActions.set(key, attempt);
    }
    this.keeperSaving = true;
    this.waitingTell = null;
    this.keeperFeedback.textContent = '';
    this.paintKeeperStatus();
    try {
      const result = await wikiSettingReceipt(request => this.send(request), attempt.request);
      if (result?.wiki_id !== this.wikiId) throw Error('Couldn’t confirm the Wiki change.');
      this.pendingActions.delete(key);
      if (attempt.request.args.ask_again && result.changed === false && result.keeper_tell?.message_id) {
        this.waitingTell = result.keeper_tell.message_id;
        this.keeperFeedback.textContent = 'The previous request is still unread.';
      }
      if (this.active()) await Promise.all([this.load(), this.refreshContents()]);
    } catch (error) {
      if (error.recorded) this.pendingActions.delete(key);
      if (this.active()) {
        this.keeperFeedback.textContent = error.message;
        if (error.code === 'FORBIDDEN' || error.code === 'REVISION_CONFLICT') {
          await Promise.all([this.load(), this.refreshContents()]);
        }
      }
    } finally {
      this.keeperSaving = false;
      if (this.active()) this.paintKeeperStatus();
    }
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

  paintGroup(key, group, countedAt) {
    // An unchanged row stays in the page: rebuilding it under a press would lose the press.
    const drawn = group.drawn;
    group.drawn = new Map([...group.items.values()].map(item => {
      const kept = drawn?.get(item.id);
      if (key === 'open_questions') return [item.id, this.drawQuestion(item, kept, countedAt)];
      const words = JSON.stringify([item, this.hasResearcher]);
      return [item.id, kept?.words === words ? kept : { words, row: this.item(key, item) }];
    }));
    const rows = [...group.drawn.values()].map(entry => entry.row);
    const empty = !rows.length && !group.cursor;
    group.panel.hidden = Boolean(empty && key === 'open_questions' && this.openingQuestion);
    if (empty && !group.panel.hidden) rows.push(this.node('li', 'research-home-empty', group.empty));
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
    const words = JSON.stringify([card, this.hasResearcher, this.unanswered]);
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
      entry.row.dataset.wikiPictureRow = item.subject;
      entry.subject.label = label;
      if (entry.button) this.discussions.paintCount(entry.button, count, label, countedAt, unread_count);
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
    if (item.answer) content.append(this.answerParagraph(item.answer));
    else if (this.unanswered) content.append(this.node('p', 'research-home-answer', this.unanswered));
    if (item.find_out) {
      content.append(this.dossier('Find out dossier ↗', item.find_out));
    } else if (item.status === 'open' && this.hasResearcher) {
      content.append(this.actionButton('Find out', 'find', item));
    }
    return content;
  }

  answerParagraph(answer) {
    const paragraph = this.node('p', 'research-home-answer');
    const link = this.factControl('question-answer:' + answer.id, answer.id);
    link.textContent = headlineOf(answer.words)?.headline ?? answer.words.trim().split(/\r?\n|\r/u, 1)[0];
    paragraph.append(link);
    this.appendSources(paragraph, answer);
    return paragraph;
  }

  appendSources(node, answer) {
    for (const source of answer.sources) node.append(this.sourceNumber(source));
    const others = answer.source_count - answer.sources.length;
    if (others > 0) node.append(this.node('sup', 'research-home-source', '+' + others));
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
      for (const row of next[key]) {
        if (key !== 'open_questions' || row.id !== this.openingQuestion?.id) group.items.set(row.id, row);
      }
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
    const findQuestion = () => {
      const opening = this.openingQuestion;
      if (opening && (questionId ? questionId === opening.id : opening.status === 'contested')) return opening;
      return questionId ? group.items.get(questionId) : [...group.items.values()].find(item => item.status === 'contested');
    };
    let item = findQuestion();
    while (!item && group.cursor && active()) {
      const cursor = group.cursor;
      if (!await this.more('open_questions') || cursor === group.cursor) return null;
      item = findQuestion();
    }
    if (!active()) return null;
    if (item?.status !== 'contested') return false;
    const heading = item.id === this.openingQuestion?.id ? this.headline
      : group.drawn.get(item.id)?.row.querySelector('.research-home-question');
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

  async findPictureRow(section, row, current) {
    const questions = section === 'Open questions' ? this.groups.get('open_questions') : null;
    const panel = questions ?? this.homeSections.panels.get(section);
    if (!panel) return false;
    let previous;
    for (let index = 0; current() && this.active(); index += 1) {
      const destination = questions
        ? findWikiPictureRow(this.hero, row) ?? findWikiPictureRow(questions.rows, row)
        : findWikiPictureRow(panel.body, row);
      if (destination) {
        markWikiPictureDestination(destination);
        return true;
      }
      const cursor = JSON.stringify(panel.cursor);
      if (index === 12 || !panel.cursor || panel.more.disabled || cursor === previous) break;
      previous = cursor;
      if (questions) await this.more('open_questions');
      else await this.homeSections.moreFacts(panel);
    }
    return false;
  }

  dispose() {
    clearTimeout(this.runTimer);
    this.keeperPolicy?.close(false);
    this.abort.abort();
    this.picture.dispose();
    this.homeSections.clear();
  }
}
