import { scheduledHero, scheduleGroup } from './scheduled-asks.mjs';
import { isPictureAttachment, readMessage } from './api.mjs';
import { noticeTarget, upcomingCommands } from './coming-up.mjs';
import { swipeLanding } from './after-paint.mjs';
import { moveTearGhost, outsideTearBounds, tearPoint } from './window-tear.mjs';
import { answerFeedback, instantAnswer, learnReopenedWait, watchAnswerFeedback } from './answer-feedback.mjs';
import { askCheckTier, askSinceMs, checkDayLimit, checkFreshLimit } from './ask-check-age.mjs';
import { snoozeOwner, choiceControls, isDismissOnlyChat, noResponseChip } from './ask-choice-controls.mjs';
import { retireReplacedTimers, snoozeChip, wakeWords } from './ask-snooze.mjs';
import { holdPressedWake, paintSnoozed, timerPage } from './for-you-snoozed.mjs';
import { AGENT_PALETTE } from './author-colors.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { closeOnOutsideClick } from './dismiss.mjs';
import { calendarHeadings, makeCalendarHeading } from './dossier-calendar.mjs';
import { DOSSIER_UNDO_MS } from './dossier-undo-notice.mjs';
import { clamp, FloatingWindow, windowDrag } from './floating-window.mjs';
import { ForYouArrivals } from './for-you-arrivals.mjs';
import { forYouPayloadLink, forYouRow, forYouSourceLinks, forYouWords } from './for-you-row.mjs';
import { resizeForYouSheet } from './for-you-sheet.mjs';
import { glyph } from './glyphs.mjs';
import { readFailure } from './freshness.mjs';
import { holdInteraction, interactionTarget, watchReadingIntent } from './interaction-anchor.mjs';
import { refreshesContent, refreshesReading, reloader } from './live.mjs';
import { askPreview, fillAskOpening } from './ask-preview.mjs';
import { wireCodeWords, withoutInlineEmphasis } from './message-format.mjs';
import { attachmentTitle } from './message-preview.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { legacyReplyHeading, replyWords } from './reply-basis.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';
import { timeNode } from './times.mjs';

const desktop = '(min-width: 761px) and (pointer: fine)';
const phone = '(max-width: 760px), (pointer: coarse)';
const refreshDelay = 180;
const maxOutcomeIds = 64; // for_you.workspace_ids
const initialTopicPages = 2;
const settleTime = 220;
const emptyTime = 600;
const entranceDistance = 12;
const askerCharacters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
import { appendOutside, outsideMark } from './outside-agent.mjs';

const dockMargin = 12;
const dockTop = 16 - dockMargin; // Keep the current bottom inset at full height.
const openingHeight = 300;
const composerGap = 8;
const dockMinimumWidth = 280;
const dockWidth = 344;
const scopedMinimumHeight = 220;
const waitSource = item => item.wait.ask_id ?? item.wait.message_id;
const answerKey = item => 'answer:' + item.message_id + ':' + item.revision;
const isNotice = item => Boolean(item?.release || item?.wiki_deadline || item?.action_notice);
const deadlineDate = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', timeZone: 'UTC' });
const deadlineTimeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';

function optionChipsOf(element) {
  return [...element.querySelectorAll('.ask-choice-group button.ask-choice-chip')]
    .filter(chip => !chip.classList.contains('ask-choice-other') && !chip.classList.contains('for-you-still-needed'));
}

function sameAskWait(previous, next) {
  return Boolean(previous?.wait?.ask_id &&
    previous.wait.ask_id === next?.wait?.ask_id &&
    previous.wait.revision === next?.wait?.revision);
}

function sameWaitTarget(previous, next) {
  if (!previous || !next) return false;
  if (previous.release || next.release) {
    return Boolean(previous.release && next.release &&
      previous.release.item === next.release.item &&
      previous.release.number === next.release.number);
  }
  if (previous.wait?.ask_id || next.wait?.ask_id) {
    return sameAskWait(previous, next);
  }
  return previous.cover_revision === next.cover_revision &&
    previous.wait?.kind === next.wait?.kind &&
    previous.wait?.message_id === next.wait?.message_id &&
    previous.wait?.revision === next.wait?.revision;
}
const rowId = item => item.action_notice ? `action:${item.action_notice.reply_id}` : item.wiki_deadline ? `deadline:${item.wiki_deadline.id}` : item.release
  ? `release:${item.release.item}`
  : item.root_id;
const plainClick = event => !event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

function noticeHeading({ release, wiki_deadline, action_notice, wait }) {
  if (action_notice) return wait.text;
  if (wiki_deadline) return 'You can comment until ' + deadlineDate.format(wiki_deadline.date_ms);
  if (release.items) return wait.text;
  return release.title ? `Live: ${release.title} (${release.item})` : `Live: item ${release.item}`;
}

function dossierTarget(item) {
  const ask = item.wait.ask_id;
  return { ...topicTarget(item.topic_id, ask ?? item.root_id), land: ask ? 'question' : 'dossier' };
}

// A confirmation or a snooze ending can move a wait ahead of its message.
function waitArrival(wait, unavailable = 0) {
  const sent = wait.confirmed_ms ?? wait.sent_ms, woke = wait.snooze?.woke_ms;
  return woke == null ? sent ?? unavailable : Math.max(sent ?? 0, woke);
}

// Core's release-aware cursor is [descending time, kind, descending sequence].
function beforeCursor(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  const index = left.findIndex((value, index) => value !== right[index]);
  return index !== -1 && left[index] < right[index];
}

function node(doc, tag, className, words = '') {
  const element = doc.createElement(tag);
  element.className = className;
  element.textContent = words;
  if (tag === 'button') element.type = 'button';
  return element;
}

const countSuffix = count => count && count !== '0' ? ' · ' + count : '';
const countLabel = count => 'For you' + countSuffix(count);

function forYouTitle(heading, count) {
  let tally = heading.querySelector('.for-you-arrival-count');
  if (!tally) {
    tally = node(heading.ownerDocument, 'span', 'for-you-arrival-count');
    heading.textContent = '';
    heading.append('For you', tally);
  }
  const suffix = countSuffix(count);
  if (tally.textContent !== suffix) tally.textContent = suffix;
  return tally;
}

function matchesWaitSource(item, source) {
  const { wait } = item;
  return source?.source_ref?.kind === 'message' && source.source_ref.id === wait.message_id &&
    source.topic_id === item.topic_id && !source.withheld && !source.removal && !source.withdrawal &&
    Number.isSafeInteger(source.revision) && typeof source.body === 'string';
}

// The list projects waits, not the author's kind or whether a record owns
// the answer. Use the same visible source read as the card's links and files.
function canFinishAsk(item, source, reader) {
  const { wait } = item;
  if (!matchesWaitSource(item, source) || wait.kind !== 'ask' || wait.ask_id !== wait.message_id ||
      !wait.can_thumb || wait.actor_id !== reader || wait.go_ahead || wait.options?.length ||
      source.author_kind !== 'human' || source.author !== wait.author_id || source.author === reader ||
      source.intent !== 'ask' || source.go_ahead || !source.addressees?.includes(reader) ||
      source.revision !== (wait.revision ?? wait.ask_context?.revision ?? source.revision) ||
      (source.edited_ms ?? null) !== (wait.edited_ms ?? null)) return false;
  const question = source.question;
  return question?.state === 'waiting' && !question.archived && question.can_answer_by_reply === true &&
    question.waiting_on?.includes(reader) && !question.choice_rows?.some(row => row.actor_id === reader && row.options?.length);
}

function projectedLinks(doc, wait, heading, opening, summary, preview) {
  const links = [];
  const payload = forYouPayloadLink(doc, wait.link);
  if (payload) links.push(payload);
  for (const part of [heading, opening, summary]) {
    for (const link of part?.querySelectorAll('.for-you-link') ?? []) {
      const label = link.firstChild;
      if (label?.querySelector('.md-code')) {
        const text = label.textContent;
        link.replaceWith(...label.childNodes);
        label.textContent = text;
      } else link.replaceWith(link.textContent);
      // An edited Ask's heading can contain the stored quote prefix. Only
      // the projected context and the full, unquoted source are linkable.
      if (part === heading && wait.ask_id && wait.edited_ms != null && !preview) continue;
      links.push(link);
    }
  }
  return links;
}

function forYouContext(doc, context, title) {
  if (!context?.body.trim()) return null;
  const summary = node(doc, 'p', 'for-you-context');
  summary.append(...forYouWords(doc, context.body.trim(), { partial: context.truncated }));
  return summary.textContent.trim() === title && !summary.querySelector('a, .md-code, .md-fence') ? null : summary;
}

export class ForYouWindow {
  constructor({ layer, workspace, phoneChip, phoneAvailabilityChanged, headerChanged, upcoming, read, live, reader, heightKey, nameOf, colorOf, outsidePerson, current, boundary, navigate, accept, acknowledge, acknowledgeDeadline, checkAsk = null, uncheckAsk = null, now = () => Date.now(),
    reply, keepReply, popOut = null, isPoppedOut = () => false, raisePoppedOut = () => false, isAnswered = () => false, changed, dismissed, dismissalChanged, notice,
    readSource, watchSourceChanges, paintAttachments, thumbAsk, dismissedAnswers = new Map(), openAnswer, thumbAnswer,
    replyToAnswer, keepAnswerReply, answerDismissed }) {
    Object.assign(this, { layer, workspace, phoneAvailabilityChanged, headerChanged, read, reader, heightKey, nameOf, colorOf, outsidePerson, current, boundary, navigate, accept, acknowledge, acknowledgeDeadline, checkAsk, uncheckAsk, now,
      reply, keepReply, popOut, isPoppedOut, raisePoppedOut, isAnswered, changed, dismissed, dismissalChanged, notice, readSource, paintAttachments, thumbAsk });
    Object.assign(this, { dismissedAnswers, openAnswer, thumbAnswer, replyToAnswer, keepAnswerReply, answerDismissed });
    this.upcoming = upcoming;
    if (upcoming) this.sendUpcoming = upcomingCommands(upcoming);
    this.answers = new Map();
    this.answerPages = 1;
    this.chip = phoneChip;
    this.doc = layer.ownerDocument;
    watchReadingIntent(this.doc);
    this.win = this.doc.defaultView;
    this.desktop = this.win.matchMedia(desktop);
    this.phone = this.win.matchMedia(phoneChip ? phone : 'not all');
    this.motion = this.win.matchMedia('(prefers-reduced-motion: reduce)');
    this.arrivals = new ForYouArrivals(this.doc, this.motion, reader, () => this.paint());
    this.listeners = new AbortController();
    this.rows = new Map();
    this.checkingRows = new Map();
    this.checkingCount = 0;
    this.hasHeaderItems = false;
    this.checkingPages = 1;
    this.sourceReads = new Map();
    this.thumbAnswers = new Map();
    this.actionEpoch = 0;
    this.contentEpoch = 0;
    this.readEpoch = 0;
    this.readRows = new Map();
    this.count = 0;
    this.elsewhere = 0;
    this.elsewhereReleases = 0;
    this.elsewhereDeadlines = 0;
    this.deadlineCount = 0;
    this.everywhere = false;
    this.pages = 1;
    this.serial = 0;
    this.reload = reloader(async () => {
      this.readingList = true;
      this.cancelEmptyTimer();
      try {
        if (this.wantsMore) {
          this.wantsMore = false;
          if (this.cursor != null) await this.load(this.cursor, true);
        }
        if (this.refreshPending) {
          this.refreshPending = false;
          const read = this.activeRefresh = { version: live?.forYouVersion };
          try {
            if (!await this.load(null, false, null, read) && read.joined && this.refreshTimer == null && !this.refreshPending && !this.fenced)
              this.refresh();
          } finally {
            this.activeRefresh = null;
          }
        }
        if (this.wantsCheckingMore) {
          this.wantsCheckingMore = false;
          await this.loadMoreChecking();
        }
        while (this.needsTopicPage() && this.refreshTimer == null) {
          const cursor = this.cursor;
          --this.scope.searchPages;
          if (!await this.load(cursor) || JSON.stringify(cursor) === JSON.stringify(this.cursor)) break;
        }
      } finally {
        this.readingList = false;
        this.updateEmptyTimer();
      }
    });
    const options = { signal: this.listeners.signal };
    const switchSurface = () => this.switchSurface();
    this.desktop.addEventListener('change', switchSurface, options);
    this.phone.addEventListener('change', switchSurface, options);
    this.win.addEventListener('resize', () => this.place(), options);
    this.win.addEventListener('scroll', () => this.schedulePlace(), { ...options, passive: true });
    this.doc.addEventListener('visibilitychange', () => {
      if (this.doc.visibilityState === 'visible') {
        this.redrawAgedRows();
        this.refresh();
      } else this.arrivals.stop();
    }, options);
    this.motion.addEventListener('change', () => this.arrivals.stop(), options);
    this.doc.addEventListener('pointermove', event => this.moveTear(event), options);
    for (const kind of ['pointerup', 'pointercancel']) {
      this.doc.addEventListener(kind, event => this.endTear(event), options);
    }
    this.layer.addEventListener('lostpointercapture', event => {
      if (this.tear?.pointerId === event.pointerId) this.cancelTear();
    }, options);
    this.win.addEventListener('blur', () => this.cancelTear(), options);
    this.doc.addEventListener('click', event => {
      if (!this.suppressTearClick) return;
      this.suppressTearClick = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { ...options, capture: true });
    this.stopSourceChanges = watchSourceChanges?.(
      id => this.sourceChanged(id), topic => this.sourceChanged(null, topic));
    this.stop = live?.listen(event => {
      if (event.kind === 'refused') return this.fence();
      // A read on another device can settle a linked Tell, including
      // one outside the current scope or in a page still loading.
      const maySettle = this.count || this.elsewhere || this.readingList || this.answerCount || this.hasActionNotices;
      if ((refreshesContent(event) && (event.forYouChanged !== false || this.readFailed || !this.loaded)) ||
          (maySettle && refreshesReading(event))) {
        // While the first page is loading even an unrelated commit can
        // request a refresh. Keep its retry only if this same read fails.
        const read = this.activeRefresh;
        if (read?.version && read.version === live.forYouVersion && read.serial === this.serial) {
          read.joined = true;
          return;
        }
        // A burst must not push back the first refresh or an immediate
        // local action. The pending read will use the latest scope.
        if (this.refreshTimer != null || this.refreshPending) ++this.contentEpoch;
        else this.refresh();
      }
    });
  }

  switchSurface() {
    const focused = this.doc.activeElement;
    const writing = Boolean(this.list?.querySelector('.card-reply-composer:not([hidden])'));
    const scoped = Boolean((this.scope || this.outcomeOpener) &&
      (this.sheet?.open || (this.frame && !this.frame.panel.hidden)));
    if (this.workspace) this.resetPages();
    else this.refresh();
    if (this.phone.matches) {
      const keepWriting = writing && this.frame && !this.frame.panel.hidden && !this.frame.state.folded;
      this.hideWindow();
      this.paint();
      if (scoped || keepWriting) this.openSheet(focused, true);
    } else {
      const keepWriting = writing && this.sheet?.open && this.desktop.matches;
      this.hideSheet();
      if (keepWriting) this.closed = null;
      if (this.desktop.matches) this.paint(scoped || keepWriting);
      else this.hideWindow();
      if ((scoped || keepWriting) && this.frame && !this.frame.panel.hidden && this.list.contains(focused)) {
        focused.focus({ preventScroll: true });
      }
    }
  }

  refreshNow({ openingRail } = {}) {
    this.win.clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    if (!this.available()) {
      // Fencing a reached outcome cleared resumeRail. Only the current
      // drawer can request a foreground read before openRail takes over.
      if (openingRail && this.fenced) return this.load(null, true, openingRail);
      return;
    }
    this.refreshPending = true;
    return this.reload();
  }

  refresh(delay = refreshDelay, { railOnly = false } = {}) {
    // Live and rail changes share a timer. Replacing that timer must not
    // erase a pending content update, even when the totals stay the same.
    if (!railOnly) ++this.contentEpoch;
    if (!this.available()) return;
    this.cancelEmptyTimer();
    this.win.clearTimeout(this.refreshTimer);
    this.refreshTimer = this.win.setTimeout(() => this.refreshNow()?.catch(() => {}), delay);
  }

  refreshAtDeadline(delay) {
    this.win?.clearTimeout?.(this.deadlineTimer);
    this.deadlineTimer = null;
    if (Number.isFinite(delay)) {
      this.deadlineTimer = this.win.setTimeout(() => {
        this.deadlineTimer = null;
        this.refresh(0);
      }, Math.min(2 ** 31 - 1, Math.max(1, delay)));
    }
  }

  available({ railAction = false } = {}) {
    return !this.listeners.signal.aborted && (this.phone.matches || this.desktop.matches) &&
      this.current({ railAction }) && this.doc.visibilityState === 'visible';
  }

  async followLink(target, title, opener, currentRow) {
    if (!this.available() || this.fenced || !currentRow()) return;
    // Closing clears resumeRail. On a kept outcome only this navigation
    // can outlive that sheet. Background reads must stay stopped.
    const railAction = Boolean(this.resumeRail);
    if (this.sheet?.open && !await this.closeSheet()) return;
    if (this.available({ railAction }) && !this.fenced && currentRow()) this.navigate(target, title, opener);
  }

  answerTopic() {
    return this.scope && !this.scope.everywhere ? this.topic.id : null;
  }

  readArgs(cursor, { workspace = this.readWorkspace(), releases = true } = {}) {
    const answerTopic = this.answerTopic();
    const filter = Array.isArray(workspace) ? { workspace_ids: workspace } : workspace ? { workspace_id: workspace } : {};
    return { window: true, releases, ...filter,
      ...(releases ? { wiki_deadlines: true, deadline_time_zone: deadlineTimeZone } : {}),
      ...(this.dismissed.size ? { dismissed: Object.fromEntries(this.dismissed) } : {}),
      ...(answerTopic ? { answer_topic_id: answerTopic } : {}),
      ...(this.dismissedAnswers?.size ? { dismissed_answers: Object.fromEntries(this.dismissedAnswers) } : {}),
      ...(cursor != null ? { cursor } : {}) };
  }

  onDesktopOutcome() {
    return Boolean(this.workspace && this.desktop.matches && !this.phone.matches);
  }

  setOutcomes(items) {
    if (!this.workspace) return;
    // Display order belongs to the rail. Keep the sorted request array stable
    // across reorders and renames: in-flight pages use it as their scope key.
    const outcomes = new Map([[this.workspace, 'This outcome']]);
    for (const { id, title } of items) outcomes.set(id, title);
    const before = this.readWorkspace();
    const prior = this.outcomes;
    const order = [...outcomes.keys()];
    if (prior?.size === order.length && order.every(id => prior.has(id))) {
      const previous = [...prior.keys()];
      if (order.every((id, i) => previous[i] === id && prior.get(id) === outcomes.get(id))) return;
      this.outcomes = outcomes;
      if (Array.isArray(before) && this.loadedWorkspace === before) {
        const restore = this.holdReadingRow();
        this.paint();
        restore?.();
      }
      return;
    }
    this.outcomes = outcomes;
    this.workspaceIds = outcomes.size > 1 && outcomes.size <= maxOutcomeIds ? order.sort() : null;
    if (outcomes.size > maxOutcomeIds && (prior?.size ?? 0) <= maxOutcomeIds && this.onDesktopOutcome() && !this.everywhere) {
      this.notice?.(`For you is showing this outcome. Fold outcomes until ${maxOutcomeIds} or fewer are open to see them together.`);
    }
    if (before !== this.readWorkspace()) this.resetPages({ keepPosition: true });
    else if (this.everywhere && this.onDesktopOutcome() && this.outcomeScopeButton) {
      // The list stays global, but its return destination follows the rail.
      this.paintOutcomeButton(this.outcomeScope([], 0).label);
    }
  }

  readWorkspace() {
    if (this.everywhere) return null;
    return this.workspaceIds && this.onDesktopOutcome() ? this.workspaceIds : this.workspace ?? null;
  }

  resetPages({ keepPosition = false } = {}) {
    ++this.serial;
    this.retryRead = null;
    this.readFailed = false;
    this.pages = 1;
    this.cursor = this.openedThrough = null;
    this.groupCursors?.clear();
    this.answerCursor = this.checkingCursor = null;
    this.refreshPending = this.wantsCheckingMore = false;
    this.allPagesOpen = this.wantsMore = false;
    this.checkingPages = 1;
    this.answerPages = 1;
    this.elsewhere = this.elsewhereReleases = this.elsewhereDeadlines = this.deadlineCount = 0;
    this.syncHeaderItems();
    this.refreshAtDeadline();
    this.loaded = false;
    this.refreshingRail = keepPosition;
    if (!keepPosition && this.list?.parentElement) this.list.parentElement.scrollTop = 0;
    this.refresh(keepPosition ? refreshDelay : 0, { railOnly: keepPosition });
  }

  noteThumb(result, messageRevision = null) {
    const id = result?.message_id;
    if (!id || !Number.isSafeInteger(result.thumb_revision)) return;
    const prior = this.thumbAnswers.get(id);
    if (prior && prior.thumbRevision > result.thumb_revision) return;
    const existing = [...this.rows.values()].find(row => waitSource(row.item) === id)?.item;
    const thumbed = result.thumbed === true;
    this.thumbAnswers.set(id, {
      thumbRevision: result.thumb_revision,
      messageRevision: Number.isSafeInteger(messageRevision) ? messageRevision : prior?.messageRevision ?? existing?.wait?.revision ?? null,
      staleGeneration: existing?.wait?.stale_generation ?? prior?.staleGeneration ?? null,
      thumbed,
      answered: thumbed && result.answered === true,
      epoch: ++this.actionEpoch,
    });
    this.syncPoppedOut();
    this.refresh(0);
  }

  thumbState(item) {
    const id = waitSource(item), thumb = this.thumbAnswers.get(id);
    if (!thumb) return null;
    if ((thumb.messageRevision !== null && item.wait.revision > thumb.messageRevision) ||
        (thumb.staleGeneration !== null && (item.wait.stale_generation ?? null) > thumb.staleGeneration)) {
      this.thumbAnswers.delete(id);
      return null;
    }
    if (thumb.messageRevision !== null && item.wait.revision !== thumb.messageRevision) return null;
    return thumb;
  }

  answeredRow(item) {
    if (isNotice(item)) return false;
    const id = waitSource(item);
    const feedback = answerFeedback(this.doc, id, this.reader, item.wait.revision);
    if (item.wait?.group_chat && this.rows.get(rowId(item))?.checking) return false;
    if (this.showingAnswer(item, feedback)) return false;
    if (feedback?.phase === 'saved' || instantAnswer(feedback) && feedback.phase === 'sending') return true;
    const thumb = this.thumbState(item);
    if (thumb?.thumbed && (item.wait.ask_id ? thumb.answered : true)) return true;
    // Undo invalidates the cached thumb, while a separate answer still stands.
    const ignoreThumb = thumb?.thumbed === false;
    const listReadPending = ignoreThumb && thumb.epoch > this.readEpoch;
    return Boolean(this.isAnswered(item, { ignoreThumb, listReadPending }));
  }

  showingAnswer(item, feedback) {
    if (isNotice(item) || !item.wait) return false;
    feedback ??= answerFeedback(this.doc, waitSource(item), this.reader, item.wait.revision);
    if (instantAnswer(feedback)) return false;
    const origin = feedback?.origin?.deref();
    return Boolean(origin && (feedback.phase === 'sending' || feedback.showingSaved) &&
      this.rows.get(rowId(item))?.element.contains(origin));
  }

  openRow(item) {
    return !isNotice(item) && item.root_id === this.root;
  }

  poppedRow(item) {
    return !isNotice(item) && this.isPoppedOut(item);
  }

  keepRowReply(row) {
    // A reply for the same Ask can be hosted in the feed or a popped-out dossier.
    return !row.element.querySelector('.card-reply-composer:not([hidden])')
      || this.keepReply(row.item);
  }

  syncPoppedOut() {
    if (!this.fenced && this.available()) this.paint();
  }

  setCurrent(root) {
    if (root === this.root) return;
    this.root = root;
    this.syncPoppedOut();
  }

  setTopic(id, title, count, answers = 0) {
    if (this.topic?.id === id && this.topic.title === title && this.topic.count === count && this.topic.answers === answers) return;
    if (this.scope && this.topic?.id !== id) {
      this.finishScope();
      this.hideSheet();
      this.hideWindow();
    }
    this.topic = { id, title, count, answers };
    if (this.scope || Array.isArray(this.readWorkspace())) this.paint();
  }

  // Topic grouping and the workspace filter are independent. The drawer
  // starts with both widened, even on a page without a current topic.
  openRail(opener, resume) {
    if (!this.phone.matches || this.fenced || this.sheet?.open) return false;
    this.comingFocus = null;
    this.resumeRail = resume;
    if (!this.available()) { this.resumeRail = null; return false; }
    this.finishScope();
    this.finishOutcome();
    if (this.topic) this.scope = { opener, everywhere: true, searchPages: initialTopicPages };
    else this.outcomeOpener = opener;
    this.everywhere = true;
    this.closed = null;
    this.resetEmpty();
    this.resetPages();
    opener.setAttribute('aria-expanded', 'true');
    return this.openSheet(null, true);
  }

  openComingUp(opener, keyboard) {
    if (!this.openOutcome(opener)) return;
    // openOutcome also opens a topic's everywhere view. For a cold window,
    // wait for that view's first paint without stealing a later user focus.
    const request = { opener, keyboard, active: this.doc.activeElement };
    this.comingFocus = null;
    if (!this.focusComingUp(request)) {
      this.comingFocus = request;
      this.refresh(0);
    }
  }

  focusComingUp(request) {
    if (!request || this.fenced || request.active !== this.doc.activeElement ||
        request.opener !== (this.scope?.opener ?? this.outcomeOpener)) return true;
    const toggle = this.snoozedSection?.querySelector('h3.for-you-group button');
    if (!toggle || !this.hasSnoozed) return false;
    if (toggle.getAttribute('aria-expanded') === 'false') toggle.click();
    toggle.focus({ preventScroll: true, focusVisible: request.keyboard });
    toggle.scrollIntoView({ block: 'start', behavior: 'instant' });
    return true;
  }

  openOutcome(opener) {
    if (this.topic) return this.openTopic(opener, true);
    if (!this.available() || !this.workspace || this.fenced) return false;
    this.finishOutcome();
    this.outcomeOpener = opener;
    opener.setAttribute('aria-expanded', 'true');
    this.closed = null;
    this.resetEmpty();
    if (this.everywhere) {
      this.everywhere = false;
      this.resetPages();
    }
    if (!this.loaded) {
      this.readFailed = false;
      this.refresh(0);
    }
    if (this.phone.matches) {
      const opened = this.openSheet(null, true);
      if (!opened) this.finishOutcome();
      return opened;
    }
    const frame = this.frame ?? this.create();
    this.paint(true);
    if (frame.panel.hidden) { this.finishOutcome(); return false; }
    frame.raise();
    frame.title.focus({ preventScroll: true });
    return true;
  }

  finishOutcome(restoreFocus = false) {
    const opener = this.outcomeOpener;
    if (!opener) return false;
    this.outcomeOpener = null;
    this.comingFocus = null;
    opener.setAttribute('aria-expanded', 'false');
    if (!restoreFocus || !opener.isConnected || !opener.getClientRects().length) return false;
    opener.focus({ preventScroll: true });
    return true;
  }

  openTopic(opener, everywhere = false) {
    if (!this.available() || !this.topic || this.fenced) return false;
    this.finishScope();
    this.scope = { opener, everywhere, searchPages: initialTopicPages };
    if (this.onDesktopOutcome() || this.everywhere) {
      this.everywhere = false;
      this.resetPages();
    }
    this.closed = null;
    opener.setAttribute('aria-expanded', 'true');
    this.resetEmpty();
    if (this.phone.matches) {
      if (this.sheet?.open) this.paint();
      else this.openSheet(null, true);
    } else {
      const frame = this.frame ?? this.create();
      frame.state.folded = false;
      this.paint();
      if (!frame.panel.hidden) {
        frame.raise();
        frame.title.focus({ preventScroll: true });
      }
    }
    const opened = this.phone.matches ? Boolean(this.sheet?.open) : !this.frame.panel.hidden;
    if (opened) {
      this.seekTopicPage();
      if (this.answerCount || this.topic.answers) this.refresh(0);
    }
    else this.finishScope();
    return opened;
  }

  finishScope(restoreFocus = false) {
    if (!this.scope) return false;
    const { opener } = this.scope;
    this.scope = null;
    this.comingFocus = null;
    if (this.answerCount || this.topic?.answers) this.refresh(0);
    opener.setAttribute('aria-expanded', 'false');
    if (!restoreFocus || !opener.isConnected || !opener.getClientRects().length) return false;
    opener.focus({ preventScroll: true });
    return true;
  }

  showScope(everywhere) {
    if (!this.scope || this.scope.everywhere === everywhere) return;
    this.comingFocus = null;
    this.scope.everywhere = everywhere;
    this.resetEmpty();
    this.paint();
    this.list.parentElement.scrollTop = 0;
    if (this.answerCount || this.topic?.answers) this.refresh(0);
    this.seekTopicPage();
  }

  changeOutcomeScope() {
    this.comingFocus = null;
    if (this.scope && !this.scope.everywhere) this.scope.everywhere = true;
    else this.everywhere = !this.everywhere;
    this.closed = null;
    this.resetEmpty();
    // A scope change can arrive empty without ever showing a row. A manual open stays open.
    this.emptyArmed = this.onDesktopOutcome();
    this.resetPages();
  }

  needsTopicPage() {
    return Boolean(this.scope?.searchPages && !this.scope.everywhere && this.cursor != null && this.topic.count &&
      ![...this.rows.values()].some(row => !row.result && !isNotice(row.item) && !this.answeredRow(row.item) && this.readRows.get(rowId(row.item)) === this.topic.id));
  }

  seekTopicPage() {
    if (!this.needsTopicPage() || this.refreshTimer != null) return;
    this.reload().catch(() => {});
  }

  scopeCounts(visible, shownCount = this.count) {
    const topics = visible.filter(row => !isNotice(row.item)).map(row => this.readRows.get(rowId(row.item)))
      .filter(topic => topic !== undefined);
    const here = topics.filter(topic => topic === this.topic.id).length;
    const complete = this.loaded && (this.cursor == null || topics.length >= shownCount);
    // A partial list shows how many rows it knows about until it can place the rest.
    return { here: complete ? String(here) : `${here}+`,
      elsewhere: complete ? String(Math.max(0, shownCount - here)) : `${topics.length - here}+` };
  }

  replyChanged(id) {
    if (this.emptySince != null && this.list?.parentElement?.querySelector('.card-reply-composer:not([hidden])'))
      this.resetEmpty();
    const answer = this.answers?.get(id);
    if (answer?.superseded && !answer.host.querySelector('.card-reply-composer:not([hidden])')) {
      this.answers.delete(id);
      this.paint();
    }
    this.redrawAgedRows();
    if (id && [...this.rows.values()].some(row => row.superseded && waitSource(row.item) === id)) this.refresh();
    this.updateEmptyTimer();
  }

  // A rail change resets the combined cursor, but waits the reader already
  // opened can still belong to the new selection, beyond its first page.
  openedWaits(items, workspace, answer) {
    const totals = Array.isArray(workspace) ? answer.counts : { [workspace]: answer.count };
    const previous = Array.isArray(this.loadedWorkspace) ? this.outcomeCounts : { [this.loadedWorkspace]: this.count };
    const seen = new Set(), loaded = new Map();
    for (const item of items) {
      if (isNotice(item)) continue;
      seen.add(rowId(item));
      loaded.set(item.workspace_id, (loaded.get(item.workspace_id) ?? 0) + 1);
    }
    const opened = new Map();
    for (const [key, row] of this.rows) {
      const id = row.listWorkspace;
      if (!this.refreshingRail && !this.groupCursors?.has(id)) continue;
      if (seen.has(key) || !this.readRows.has(key) || isNotice(row.item) ||
          row.restoring || row.result || row.superseded || this.answeredRow(row.item)) continue;
      const remaining = (totals?.[id] ?? 0) - (loaded.get(id) ?? 0);
      if (!(remaining > 0)) continue;
      if (!opened.has(id)) opened.set(id, {
        waits: new Map(), remaining, unchanged: totals[id] === previous?.[id], oldest: Infinity,
      });
      const group = opened.get(id);
      group.waits.set(key, row.item);
      group.oldest = Math.min(group.oldest, waitArrival(row.item.wait));
    }
    return opened;
  }

  async load(cursor = null, foreground = false, openingRail = null, refresh = null) {
    const available = () => (!openingRail || openingRail()) && this.available({ railAction: Boolean(openingRail) });
    if (!available()) return;
    const serial = ++this.serial, startedEpoch = this.actionEpoch, contentEpoch = this.contentEpoch;
    if (refresh) refresh.serial = serial;
    const workspace = this.readWorkspace(), answerTopic = this.answerTopic();
    const items = [], refreshing = cursor === null;
    let answer, checking, after = cursor, pages = 0;
    // A committed thumb can change the total while earlier pages still contain the answered wait.
    const same = () => serial === this.serial && available() &&
      workspace === this.readWorkspace() && answerTopic === this.answerTopic() &&
      (pages === 0 || startedEpoch === this.actionEpoch);
    const listFailure = (error, retry) => {
      if (!same()) return;
      if (error && ['forbidden', 'authority', 'reconnect'].includes(readFailure(error).kind)) return this.fence();
      if (!refreshing || (retry && !this.sheet?.open)) return;
      this.comingFocus = null;
      this.retryRead = retry;
      this.readFailed = true;
      if (this.phone.matches) this.phoneAvailabilityChanged?.();
      if (this.sheet?.open || this.outcomeOpener || this.resumeRail) this.paint();
    };
    do {
      if (!same()) return;
      try {
        answer = await this.read(this.readArgs(after), this.listeners.signal, foreground, same,
          retry => listFailure(null, retry));
      } catch (error) {
        return listFailure(error);
      }
      if (!same()) return;
      this.retryRead = null;
      if (!Number.isSafeInteger(answer?.count) || answer.count < 0 || !Array.isArray(answer.items)) return listFailure();
      for (const item of answer.items) learnReopenedWait(this.doc, item.wait);
      if (!pages && refreshing) checking = answer;
      items.push(...answer.items);
      if (after != null && answer.next_cursor != null && !beforeCursor(after, answer.next_cursor)) return listFailure();
      after = answer.next_cursor;
      pages++;
      // A refresh covers the old extent, including a displaced last row.
      // More can meet entire pages already visible after Show or a rail
      // change. Advance past them within the same click.
    } while (after != null && (refreshing
      ? this.allPagesOpen || pages < this.pages || beforeCursor(after, this.openedThrough)
      : this.groupCursors?.size && answer.items.every(item => this.rows.has(rowId(item)))));

    const groupCursors = new Map();
    if (refreshing && after != null && workspace && this.loadedWorkspace && !this.fenced &&
        (this.refreshingRail || this.groupCursors?.size)) {
      const opened = this.openedWaits(items, workspace, answer);
      for (const [id, group] of opened) {
        // A changed count can reach us before its live notification. Never
        // guess which wait survived by taking a prefix of the old rows.
        if (this.refreshingRail && this.loadedContentEpoch === this.contentEpoch &&
            group.unchanged && group.waits.size <= group.remaining) {
          items.push(...group.waits.values());
          groupCursors.set(id, null);
          opened.delete(id);
        }
      }
      if (opened.size) {
        // Live updates must revalidate those rows, including direct Show
        // results. The arrival order is global. Resume at the fresh page
        // boundary for only the groups that still need rows, in one batch.
        let edge = after;
        while (opened.size && edge != null) {
          const ids = [...opened.keys()].sort();
          const args = this.readArgs(edge, { workspace: ids.length === 1 ? ids[0] : ids });
          let page;
          try {
            page = await this.read(args, this.listeners.signal, foreground, same);
          } catch (error) {
            return listFailure(error);
          }
          if (!same()) return;
          if (!Array.isArray(page?.items) || (page.next_cursor != null && !beforeCursor(edge, page.next_cursor))) {
            return listFailure();
          }
          for (const item of page.items) {
            const id = item.workspace_id;
            const group = opened.get(id);
            if (isNotice(item) || !group) continue;
            // New arrivals can displace the entire old page without a net
            // change in count. Stop at the old extent, even if a wait closed.
            if (waitArrival(item.wait) < group.oldest) {
              opened.delete(id);
              continue;
            }
            learnReopenedWait(this.doc, item.wait);
            items.push(item);
            groupCursors.set(id, null);
            group.waits.delete(rowId(item));
            group.remaining--;
            if (!group.waits.size || !group.remaining) opened.delete(id);
          }
          edge = page.next_cursor;
        }
      }
    }

    if (!refreshing) {
      // Topic scope can also discover pages the reader is now looking at.
      this.pages += pages;
    } else {
      this.pages = Math.max(this.pages, pages);
    }
    if (this.pages > 1) {
      // A refresh can expose another page in order to keep the old tail.
      // Those rows are now just as much a part of the reader's open list.
      this.openedThrough = after;
      this.allPagesOpen = after == null;
    }
    let checkingPages = 1;
    if (Array.isArray(checking?.checking)) {
      if (this.checking?.open && this.hasChecking && this.checkingPages > 1) {
        const rows = [...checking.checking];
        let next = checking.checking_next_cursor;
        while (next && checkingPages < this.checkingPages && this.checking.open) {
          const page = await this.readChecking(next, false, same);
          if (!same()) return;
          if (!page) break;
          rows.push(...page.checking);
          next = page.checking_next_cursor;
          checkingPages++;
        }
        checking = { ...checking, checking: rows, checking_next_cursor: next };
      }
      this.applyChecking(checking, false);
      this.checkingPages = checkingPages;
    }
    if (Array.isArray(checking?.answers)) {
      const rows = [...checking.answers];
      let cursor = checking.next_answer_cursor;
      let pages = 1;
      if (this.loadedAnswerWorkspace === workspace && this.loadedAnswerTopic === answerTopic) {
        while (cursor != null && pages < this.answerPages) {
          const page = await this.readAnswers(cursor, false, same);
          if (!same()) return;
          if (!page) break;
          rows.push(...page.answers);
          cursor = page.next_answer_cursor;
          pages++;
        }
      }
      this.answerPages = pages;
      this.applyAnswers({ ...checking, answers: rows, next_answer_cursor: cursor }, workspace, answerTopic);
    }
    const now = (this.now ?? Date.now)();
    const held = refreshing || Array.isArray(workspace) ? this.holdReadingRow() : null;
    const focused = this.doc?.activeElement;
    const hadRowFocus = focused && this.list?.contains(focused);
    // Notices have no wait or paging cursor. Keep them out of arrival
    // animation, gold totals and the page boundary, just like releases.
    const notices = (checking?.action_notices ?? []).map(result => {
      const text = result.outcome === 'failed' ? result.text + ' failed · Show why'
        : result.text + ' is done · ' + this.nameOf(result.owner);
      return { topic_id: result.topic_id, workspace_id: result.workspace_id, action_notice: result,
        wait: { kind: 'release', text } };
    });
    const next = refreshing ? new Map() : new Map(this.rows);
    const readRows = refreshing ? new Map() : new Map(this.readRows);
    let restoredFocus = null;
    for (const item of [...notices, ...items]) {
      const id = rowId(item);
      // Core scoped release rows by their shipping outcome. The row's
      // workspace still belongs to the source topic.
      const listWorkspace = item.release ? workspace : item.workspace_id;
      readRows.set(id, item.topic_id);
      const prior = this.rows.get(id);
      const old = refreshing && prior?.restoring ? null : prior;
      if (old) {
        old.listTopic = item.topic_id;
        old.listWorkspace = listWorkspace;
      }
      if (old?.result || old?.checking || (old && this.showingAnswer(old.item))) {
        // The saved mark holds this row in place until the next refresh.
        // A new ask in that same dossier is already waiting behind it.
        old.replacedWait = !sameWaitTarget(old.item, item);
        next.set(id, old);
        continue;
      }
      const tier = askCheckTier(item, now);
      const itemSame = old && JSON.stringify(old.item) === JSON.stringify(item);
      const unchanged = itemSame && old.checkTier === tier;
      // The destination and its team can still be loading. Keep that host
      // only for the same wait, never for a replacement in the same dossier.
      if (!unchanged && old?.openingReply && sameWaitTarget(old.item, item) &&
          old.item.topic_id === item.topic_id && old.item.workspace_id === item.workspace_id) {
        old.openingReply.redraw = true;
        next.set(id, old);
        continue;
      }
      if (unchanged || old?.element.querySelector('.card-reply-composer:not([hidden])')) {
        this.keepRow(old, !itemSame, item);
        next.set(id, old);
      } else {
        const savedFocus = this.captureRowFocus(old);
        const row = this.drawRow(item, tier);
        if (old?.checkOperation && sameAskWait(old.item, item)) {
          row.checkOperation = old.checkOperation;
          if (itemSame && old.status?.textContent) row.status.textContent = old.status.textContent;
        }
        row.listTopic = item.topic_id;
        row.listWorkspace = listWorkspace;
        next.set(id, row);
        if (savedFocus) restoredFocus = [row, savedFocus];
      }
    }
    for (const [id, row] of this.rows) {
      if (next.has(id) || (refreshing && row.restoring)) continue;
      if (row.result || row.checking || this.showingAnswer(row.item)) next.set(id, row);
      else if (row.element.querySelector('.card-reply-composer:not([hidden])')) {
        this.keepRow(row, true);
        next.set(id, row);
      }
    }
    if (cursor === null) {
      this.readEpoch = startedEpoch;
      for (const [id, thumb] of this.thumbAnswers) {
        if (thumb.epoch > startedEpoch) continue;
        if (thumb.thumbed || ![...next.values()].some(row => waitSource(row.item) === id && this.isAnswered(row.item))) {
          this.thumbAnswers.delete(id);
        }
      }
    }
    // Show more can append rows after a thumb. Keep the total for the old first
    // pages until the queued refresh replaces both the rows and the total.
    if (refreshing || this.readEpoch === this.actionEpoch) {
      this.count = answer.count;
      this.scheduledCount = answer.scheduled_count ?? 0;
      this.scheduledTopic = this.answerTopic();
      this.scheduledTopicCount = answer.scheduled_topic_count ?? 0;
      this.outcomeCounts = answer.counts;
      this.elsewhere = answer.elsewhere ?? 0;
      this.elsewhereReleases = answer.elsewhere_releases ?? 0;
      this.elsewhereDeadlines = answer.elsewhere_deadlines ?? 0;
      this.deadlineCount = answer.wiki_deadline_count ?? 0;
      this.refreshAtDeadline(answer.wiki_deadline_refresh_in_ms);
    }
    if (refreshing && this.arrivals) {
      const changedWorkspace = this.loadedWorkspace !== workspace;
      if (changedWorkspace) this.arrivals.reset();
      this.arrivals.observe(items, this.readRows, {
        baseline: this.fenced || changedWorkspace,
        complete: after == null,
        phone: this.phone.matches,
      });
    }
    if (refreshing) {
      this.loadedContentEpoch = contentEpoch;
      this.groupCursors = groupCursors;
      this.hasActionNotices = notices.length > 0;
      // A wider window can also list results from other open outcomes.
      this.hasLocalActionNotices = Boolean(this.workspace) && notices.some(item => item.workspace_id === this.workspace);
      retireReplacedTimers(snoozeOwner(), checking?.snoozed?.items);
      if (!this.upcoming) this.snoozed = timerPage(checking?.snoozed, this.nameOf);
    }
    this.loadedWorkspace = workspace;
    this.refreshingRail = false;
    this.readRows = readRows;
    this.cursor = after;
    this.rows = next;
    if (refreshing) {
      for (const { sourcePreview } of next.values()) {
        if (sourcePreview) sourcePreview.refreshing = false;
      }
    }
    this.retrySourceReads();
    if (this.sourceReads?.size) {
      const sources = new Set([...next.values()].filter(row => row.sourcePreview).map(row => row.item.wait.message_id));
      for (const id of this.sourceReads.keys()) if (!sources.has(id)) this.sourceReads.delete(id);
    }
    this.fenced = false;
    this.readFailed = false;
    this.loaded = true;
    this.syncHeaderItems();
    this.paint();
    if (restoredFocus) this.restoreRowFocus(restoredFocus[0], restoredFocus[1]);
    if (hadRowFocus && this.doc.activeElement === this.doc.body && !this.frame?.panel.hidden) {
      this.frame?.title.focus({ preventScroll: true });
    }
    this.scheduleAgeRefresh();
    held?.();
    // The first For you paint need not wait for the independent reader page.
    if (refreshing && this.upcoming) void this.readUpcoming(checking?.snoozed);
    return true;
  }

  async readUpcoming(fallback) {
    const ticket = this.upcomingTicket = {};
    const current = () => this.upcomingTicket === ticket && this.available() && !this.fenced;
    let page;
    try {
      page = await this.upcoming.read('coming_up', { scope: 'reader', limit: 50 }, current, this.listeners.signal);
      if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.total)) throw Error('Invalid Coming up response');
    } catch (error) {
      if (!current()) return;
      if (['forbidden', 'authority', 'reconnect'].includes(readFailure(error).kind)) return this.fence();
      page = timerPage(fallback, this.nameOf);
    }
    if (!current()) return;
    const held = this.holdReadingRow();
    this.snoozed = page;
    this.paint();
    held?.();
    // Recompute local weekday labels and hide elapsed slots even if a
    // sleeping tab missed a clock boundary without a matching commit.
    this.win.clearTimeout(this.upcomingTimer);
    if (page?.total) {
      const now = this.now(), midnight = new Date(now).setHours(24, 0, 0, 0);
      const edge = Math.min(midnight, ...page.items.filter(i => !i.waiting && i.next_ms > now).map(i => i.next_ms));
      this.upcomingTimer = this.win.setTimeout(() => this.refresh(0), edge - now + 1);
    }
  }

  applyAnswers(result, workspace, topic, append = false) {
    if (!Array.isArray(result.answers)) return;
    const previous = this.answers;
    const next = append ? new Map(previous) : new Map();
    for (const item of result.answers) {
      if (this.dismissedAnswers.get(item.message_id) === item.revision) continue;
      const old = previous.get(item.message_id);
      if (old && (JSON.stringify(old.item) === JSON.stringify(item) ||
          old.host.querySelector('.card-reply-composer:not([hidden])'))) {
        old.item = item;
        old.superseded = false;
        this.paintAnswerWords(old);
        next.set(item.message_id, old);
      } else next.set(item.message_id, this.drawAnswer(item));
    }
    for (const [id, row] of previous) {
      if (row.host.querySelector('.card-reply-composer:not([hidden])') && !next.has(id)) {
        row.superseded = true;
        this.paintAnswerWords(row);
        next.set(id, row);
      }
    }
    this.answers = next;
    this.answerCount = result.answer_count;
    this.answerCursor = result.next_answer_cursor;
    this.loadedAnswerTopic = topic;
    this.loadedAnswerWorkspace = workspace;
  }

  visibleAnswers() {
    if (this.loadedAnswerWorkspace !== this.readWorkspace() || this.loadedAnswerTopic !== this.answerTopic()) return [];
    return [...this.answers.values()];
  }

  paintAnswerWords(entry) {
    const { item, superseded, meta, question, words, actions, footer, sourceLabel, dismiss } = entry;
    for (const element of [question, words, actions, footer, dismiss]) element.hidden = Boolean(superseded);
    const fields = [
      [meta, superseded ? 'This answer is no longer in For you.' : this.nameOf(item.author_id) + ' · ' + item.topic_title],
      [question, superseded ? '' : 'You asked: ' + withoutInlineEmphasis(item.question)],
      [words, superseded ? '' : withoutInlineEmphasis(item.excerpt)],
      [sourceLabel, superseded ? '' : item.label],
    ];
    for (const [element, text] of fields) if (element.textContent !== text) element.textContent = text;
    const outside = superseded ? null : item.outside === true ? item : this.outsidePerson?.(item.author_id);
    const mark = outsideMark(this.doc, outside);
    if (mark) meta.replaceChildren(this.nameOf(item.author_id), mark, ' · ' + item.topic_title);
  }

  drawAnswer(item) {
    const doc = this.doc;
    const row = node(doc, 'article', 'for-you-answer');
    row.dataset.answerMessage = item.message_id;
    const meta = node(doc, 'p', 'for-you-answer-meta');
    const question = node(doc, 'p', 'for-you-answer-question');
    const words = node(doc, 'strong', 'for-you-answer-words');
    const actions = node(doc, 'div', 'for-you-answer-actions');
    const host = node(doc, 'div', 'for-you-reply');
    const feedback = node(doc, 'p', 'for-you-result');
    feedback.setAttribute('role', 'status');
    const button = (label, action, name = label) => {
      const control = node(doc, 'button', '', label);
      control.type = 'button';
      control.setAttribute('aria-label', name);
      control.onclick = async () => {
        control.disabled = true;
        feedback.textContent = '';
        try { await action(control); }
        catch (error) { feedback.textContent = error.message; }
        finally { control.disabled = false; }
      };
      return control;
    };
    actions.append(button('Open', opener => this.openAnswer(entry.item, opener)), button('👍', async () => {
      if (!await this.thumbAnswer(entry.item)) throw Error('The thumbs-up could not be saved.');
      this.refresh(0);
    }, 'Give a thumbs-up'), button('Reply…', opener => this.replyToAnswer(entry.item, host, opener)));
    const dismiss = button('✕', async () => {
      const shown = entry.item;
      if (this.keepAnswerReply && !await this.keepAnswerReply(shown)) return;
      if (entry.item !== shown || entry.superseded || !row.isConnected) return;
      this.dismissedAnswers.set(shown.message_id, shown.revision);
      ++this.serial;
      this.answers.delete(shown.message_id);
      this.answerDismissed?.();
      if (row.contains(doc.activeElement)) (this.sheet?.open ? this.sheetTitle : this.frame?.title)?.focus();
      row.remove();
      this.paint();
      this.refresh(0);
    }, 'Dismiss answer from For you');
    dismiss.className = 'for-you-answer-dismiss';
    const footer = node(doc, 'footer', 'for-you-answer-source');
    const sourceLabel = node(doc, 'span', '');
    footer.append(glyph('knowledge', doc, 15), sourceLabel);
    row.append(meta, question, words, actions, host, feedback, footer, dismiss);
    const entry = { item, row, host, meta, question, words, actions, footer, sourceLabel, dismiss };
    this.paintAnswerWords(entry);
    return entry;
  }

  async readAnswers(cursor, foreground, owns) {
    try {
      const result = await this.read({ ...this.readArgs(null), answer_cursor: cursor }, this.listeners.signal, foreground, owns);
      if (owns() && Array.isArray(result.answers) &&
          (result.next_answer_cursor == null || result.next_answer_cursor < cursor)) return result;
    } catch (error) {
      if (owns() && ['forbidden', 'authority', 'reconnect'].includes(readFailure(error).kind)) this.fence();
      else if (owns() && foreground) this.notice?.(error.message);
    }
  }

  async moreAnswers() {
    const cursor = this.answerCursor, topic = this.answerTopic(), workspace = this.readWorkspace(), serial = this.serial;
    if (cursor == null || this.answerMore.disabled) return;
    const owns = () => this.available() && this.serial === serial && this.answerTopic() === topic &&
      this.readWorkspace() === workspace && this.answerCursor === cursor;
    this.answerMore.disabled = true;
    try {
      const result = await this.readAnswers(cursor, true, owns);
      if (owns() && result) {
        this.answerPages++;
        this.applyAnswers(result, workspace, topic, true);
        this.paint();
      }
    } finally {
      this.answerMore.disabled = false;
      this.updateEmptyTimer();
    }
  }

  paintAnswers() {
    if (!this.answerList) return false;
    const rows = this.visibleAnswers().map(entry => entry.row);
    const wanted = new Set(rows);
    for (const child of [...this.answerList.children]) if (!wanted.has(child)) child.remove();
    for (const [index, row] of rows.entries()) {
      if (this.answerList.children[index] !== row && !row.contains(this.doc.activeElement))
        this.answerList.insertBefore(row, this.answerList.children[index] ?? null);
    }
    this.answerSection.hidden = !rows.length;
    this.answerMore.hidden = this.answerCursor == null;
    return rows.length > 0;
  }

  // A reader page may arrive separately from the first For you paint.
  // Consume a jump on the next page, including an empty result, and let
  // that paint restore its reading position before moving focus.
  get snoozed() { return this.snoozedPage; }
  set snoozed(page) {
    this.snoozedPage = page;
    const request = this.comingFocus;
    if (request) queueMicrotask(() => {
      if (this.comingFocus !== request) return;
      this.comingFocus = null;
      this.focusComingUp(request);
    });
  }

  get hasSnoozed() {
    return this.snoozed?.total > 0;
  }

  // Wait and answer counts come from the topic. Coming up belongs to the
  // reader and must never keep a topic header visible on its own.
  syncHeaderItems() {
    const localAction = this.hasLocalActionNotices && this.loadedWorkspace === this.readWorkspace();
    const visible = !this.fenced && Boolean(this.hasChecking || this.hasDeadlines || localAction);
    if (this.hasHeaderItems === visible) return;
    this.hasHeaderItems = visible;
    this.headerChanged?.();
  }

  get hasChecking() {
    return this.checkingCount > 0 && this.loadedWorkspace === this.readWorkspace();
  }

  get hasDeadlines() {
    return this.deadlineCount > 0 || this.elsewhereDeadlines > 0;
  }

  applyChecking(answer, append = false) {
    if (!Array.isArray(answer.checking) || !Number.isSafeInteger(answer.checking_count)) return;
    const rows = append ? new Map(this.checkingRows) : new Map();
    for (const item of answer.checking) {
      const old = this.checkingRows.get(item.question_id);
      const row = old ?? this.drawChecking(item);
      if (!old || old.item.text !== item.text || old.item.sent_ms !== item.sent_ms) {
        const mark = outsideMark(this.doc, item);
        const author = mark ? [this.nameOf(item.author_id), mark, ' · '] : [];
        row.words.replaceChildren(...author, ...forYouWords(this.doc, item.text, { partial: true }));
        wireCodeWords(row.words, { doc: this.doc });
        if (Number.isFinite(item.sent_ms)) row.words.append(' · asked ', timeNode(item.sent_ms, this.doc));
      }
      row.item = item;
      rows.set(item.question_id, row);
    }
    this.checkingRows = rows;
    this.checkingCount = answer.checking_count;
    this.checkingCursor = answer.checking_next_cursor;
  }

  async readChecking(cursor, foreground, same) {
    try {
      const answer = await this.read({ ...this.readArgs(null), checking_cursor: cursor },
        this.listeners.signal, foreground, same);
      if (same() && Array.isArray(answer.checking) &&
          (answer.checking_next_cursor == null || beforeCursor(answer.checking_next_cursor, cursor))) return answer;
    } catch (error) {
      if (same() && ['forbidden', 'authority', 'reconnect'].includes(readFailure(error).kind)) this.fence();
      else if (same() && foreground) this.notice(error);
    }
  }

  async loadMoreChecking() {
    if (!this.hasChecking || !this.checking?.open || !this.checkingCursor || !this.available() || this.fenced) return;
    const serial = this.serial;
    const same = () => serial === this.serial && this.available() && !this.fenced && this.checking.open;
    const answer = await this.readChecking(this.checkingCursor, true, same);
    if (!answer || !same()) return;
    this.applyChecking(answer, true);
    this.syncHeaderItems();
    this.checkingPages++;
    this.paint();
  }

  drawChecking(item) {
    const { doc } = this;
    const element = node(doc, 'li', 'for-you-checking-row');
    const words = node(doc, 'div', 'for-you-checking-words');
    const pullBack = node(doc, 'button', 'ask-choice-chip', 'Pull back');
    const status = node(doc, 'span', 'cover-answer-status');
    status.setAttribute('role', 'status');
    element.append(words, pullBack, status);
    let operation;
    pullBack.onclick = async () => {
      if (!this.available() || this.fenced || !this.hasChecking || pullBack.disabled ||
          this.checkingRows.get(item.question_id)?.element !== element) return;
      const hadFocus = this.doc.activeElement === pullBack;
      pullBack.disabled = true;
      status.textContent = '';
      try {
        await this.uncheckAsk(item.ask_id, item.question_id, operation ??= crypto.randomUUID());
        if (hadFocus && doc.activeElement === doc.body && pullBack.isConnected)
          this.checkingLabel.focus({ preventScroll: true });
        this.win.clearTimeout(this.refreshTimer);
        this.refreshTimer = null;
        this.refreshPending = true;
        await this.reload();
      } catch (error) {
        if (error?.recorded) operation = null;
        if (element.isConnected) status.textContent = error.message;
      } finally {
        pullBack.disabled = false;
        if (hadFocus && doc.activeElement === doc.body && pullBack.isConnected)
          pullBack.focus({ preventScroll: true });
      }
    };
    return { item, element, words };
  }

  paintChecking(footer, heading) {
    if (!this.checking && !this.hasChecking) return;
    const { doc } = this;
    if (!this.checking) {
      this.checking = node(doc, 'details', 'for-you-checking');
      this.checking.addEventListener('toggle', () => this.schedulePlace(), { signal: this.listeners.signal });
      this.checkingLabel = node(doc, 'summary', 'for-you-checking-label');
      this.checkingList = node(doc, 'ul', 'for-you-checking-list');
      this.checkingMore = node(doc, 'button', 'for-you-more', 'Show more checking');
      this.checkingMore.onclick = async () => {
        const hadFocus = this.checkingMore === doc.activeElement;
        this.checkingMore.disabled = true;
        this.wantsCheckingMore = true;
        try { await this.reload(); }
        finally {
          this.checkingMore.disabled = false;
          if (hadFocus && (doc.activeElement === doc.body ||
              (this.checkingMore.hidden && doc.activeElement === this.checkingMore)))
            (this.hasChecking ? this.checkingLabel : this.checkingHeading)?.focus({ preventScroll: true });
        }
      };
      this.checking.append(this.checkingLabel, this.checkingList, this.checkingMore);
    }
    this.checkingHeading = heading;
    const focused = this.checking.contains(doc.activeElement);
    if (!this.hasChecking) {
      this.checking.hidden = true;
      this.checking.open = false;
      if (focused) heading.focus({ preventScroll: true });
      return;
    }
    if (this.checking.parentNode !== footer) footer.append(this.checking);
    this.checking.hidden = false;
    const label = `Checking · ${this.checkingCount}`;
    if (this.checkingLabel.textContent !== label) this.checkingLabel.textContent = label;
    const rows = [...this.checkingRows.values()].map(row => row.element);
    for (const [index, row] of rows.entries()) {
      const before = this.checkingList.children[index];
      if (row !== before) this.checkingList.insertBefore(row, before ?? null);
    }
    while (this.checkingList.children.length > rows.length) this.checkingList.lastElementChild.remove();
    this.checkingMore.hidden = this.checkingCursor == null;
    if (focused && !this.checking.contains(doc.activeElement)) this.checkingLabel.focus({ preventScroll: true });
  }

  captureRowFocus(row) {
    const active = this.doc?.activeElement;
    if (!active || !row?.element.contains(active)) return null;
    if (active === row.checkControl) return { kind: 'check', item: row.item };
    if (active === row.doneButton) return { kind: 'done', item: row.item };
    if (active === row.replyButton) return { kind: 'reply', item: row.item };
    if (active === row.poppedOut) return { kind: 'popped-out', item: row.item };
    if (active.classList?.contains('cover-answer') && active.dataset?.answer)
      return { kind: 'cover-answer', answer: active.dataset.answer, item: row.item };
    const choices = optionChipsOf(row.element);
    const choiceIndex = choices.indexOf(active);
    if (choiceIndex >= 0) return { kind: 'choice', index: choiceIndex, option: active.dataset.option, item: row.item };
    for (const cls of [
      'cover-accept', 'cover-answer-retry', 'ask-choice-retry', 'ask-choice-close',
      'ask-choice-reopen', 'ask-snooze', 'for-you-dismiss',
    ]) {
      if (active.classList?.contains(cls)) return { kind: 'committing-class', cls, item: row.item };
    }
    if (active.classList?.contains('for-you-dossier')) return { kind: 'dossier', item: row.item };
    if (active.classList?.contains('for-you-pop')) return { kind: 'pop', item: row.item };
    if (active.localName === 'a' || active.tagName === 'A') {
      const href = active.getAttribute?.('href') || active.href;
      return href ? { kind: 'link', href, item: row.item } : { kind: 'dossier', item: row.item };
    }
    return { kind: 'dossier', item: row.item };
  }

  restoreRowFocus(row, saved) {
    if (!row || !saved) return;
    const sameWait = sameWaitTarget(saved.item, row.item);
    let target = null;
    if (sameWait) {
      if (saved.kind === 'check') {
        target = row.checkControl;
      } else if (saved.kind === 'done') {
        target = row.doneButton ?? row.replyButton;
      } else if (saved.kind === 'reply') {
        target = row.replyButton;
      } else if (saved.kind === 'popped-out' && row.poppedOut && !row.poppedOut.hidden) {
        target = row.poppedOut;
      } else if (saved.kind === 'cover-answer') {
        target = [...row.element.querySelectorAll('button.cover-answer')]
          .find(btn => btn.dataset?.answer === saved.answer) ?? null;
      } else if (saved.kind === 'choice') {
        const choices = optionChipsOf(row.element);
        const exact = choices[saved.index];
        target = exact && exact.dataset.option === saved.option
          ? exact
          : choices.find(chip => chip.dataset.option === saved.option) ?? null;
      } else if (saved.kind === 'committing-class') {
        target = row.element.querySelector('.' + saved.cls);
      }
    }
    if (saved.kind === 'dossier') {
      target = row.element.querySelector('.for-you-dossier');
    } else if (saved.kind === 'pop' && sameWait) {
      target = row.element.querySelector('.for-you-pop');
    } else if (saved.kind === 'link' && saved.href) {
      target = [...row.element.querySelectorAll('a')]
        .find(el => !el.classList?.contains('for-you-dossier') &&
          (el.getAttribute?.('href') || el.href) === saved.href) ?? null;
    }
    if (target?.disabled) target = null;
    (target ?? row.element.querySelector('.for-you-dossier') ??
      (this.sheet?.open ? this.sheetTitle : this.frame?.title))?.focus({ preventScroll: true });
  }

  scheduleAgeRefresh() {
    this.win?.clearTimeout?.(this.ageTimer);
    this.ageTimer = null;
    if (!this.win?.setTimeout || this.fenced || !this.available()) return;
    const now = (this.now ?? Date.now)();
    let earliest = Infinity;
    for (const row of this.rows.values()) {
      if (row.result || row.item.release || !row.item.wait?.ask_id) continue;
      const since = askSinceMs(row.item.wait);
      if (!Number.isFinite(since)) continue;
      const nextEdge = now < since + checkFreshLimit ? since + checkFreshLimit
        : now < since + checkDayLimit ? since + checkDayLimit : Infinity;
      if (nextEdge < earliest) earliest = nextEdge;
    }
    if (Number.isFinite(earliest)) {
      this.ageTimer = this.win.setTimeout(() => {
        this.ageTimer = null;
        this.redrawAgedRows();
      }, Math.min(0x7fffffff, Math.max(16, earliest - now)));
    }
  }

  redrawAgedRows() {
    if (this.fenced || !this.available()) return;
    const now = (this.now ?? Date.now)();
    let held = null, restoredFocus = null;
    for (const [id, row] of this.rows) {
      if (row.result || row.checking || row.superseded || row.openingReply || this.tear?.entry === row ||
          row.item.release || !row.item.wait?.ask_id || this.showingAnswer(row.item)) continue;
      if (row.element.querySelector('.card-reply-composer:not([hidden])')) continue;
      const tier = askCheckTier(row.item, now);
      if (tier === row.checkTier) continue;
      held ??= this.holdReadingRow() ?? (() => {});
      const savedFocus = this.captureRowFocus(row);
      const next = this.drawRow(row.item, tier);
      if (row.checkOperation) {
        next.checkOperation = row.checkOperation;
        if (row.status?.textContent) next.status.textContent = row.status.textContent;
      }
      next.listTopic = row.listTopic;
      next.listWorkspace = row.listWorkspace;
      this.rows.set(id, next);
      if (savedFocus) restoredFocus = [next, savedFocus];
    }
    if (held) {
      this.paint();
      held();
      if (restoredFocus) this.restoreRowFocus(restoredFocus[0], restoredFocus[1]);
    }
    this.scheduleAgeRefresh();
  }

  holdReadingRow() {
    const body = this.list?.parentElement;
    const wake = holdPressedWake(this.snoozedSection, body);
    if (wake) return wake;
    const interaction = interactionTarget(body);
    const restore = holdInteraction(body, interaction);
    if (!restore && !body?.scrollTop) return null;
    const bounds = body.getBoundingClientRect(), visible = [];
    const idOf = element => element.dataset.noticeId ?? (element.dataset.releaseItem ? `release:${element.dataset.releaseItem}` : element.dataset.dossier);
    // A changed wait can replace the selected row. Use its stable ID before
    // falling back to another row that survived the refresh.
    const selected = interaction?.node.closest('.for-you-list-row');
    if (selected) visible.push([idOf(selected), selected.getBoundingClientRect().top - bounds.top]);
    for (const element of this.list.children) {
      if (element === selected || !element.matches('.for-you-list-row') || element.hidden || element.classList.contains('for-you-settled')) continue;
      const id = idOf(element);
      const row = this.rows.get(id);
      if (row?.result && !row.restoring) continue;
      const box = element.getBoundingClientRect();
      if (box.top >= bounds.bottom) break;
      if (box.bottom > bounds.top) visible.push([id, box.top - bounds.top]);
    }
    return () => {
      if (this.list.parentElement !== body || restore?.()) return;
      for (const [id, offset] of visible) {
        const entry = this.rows.get(id)?.element;
        if (!entry || entry.hidden) continue;
        const moved = entry.getBoundingClientRect().top - body.getBoundingClientRect().top - offset;
        if (Math.abs(moved) >= 0.5) body.scrollTop += moved;
        break;
      }
    };
  }

  keepRow(row, superseded, current) {
    // The editor stays bound to the old Ask. Only the latest read can
    // tell whether this dossier still contributes a scheduled wait.
    row.scheduledWaitGone = Boolean(row.item.wait?.scheduled && !current?.wait?.scheduled);
    if (Boolean(row.superseded) === superseded) return;
    row.superseded = superseded;
    row.actions.inert = superseded;
    if (row.sourcePreview) {
      // A draft can keep an obsolete row mounted after its wait changed.
      row.sourcePreview.strip.inert = superseded;
      if (superseded) row.sourcePreview.attempt = null;
    }
    if (row.corner) row.corner.disabled = superseded;
    row.status.textContent = superseded ? 'Close this reply to update the wait.' : '';
  }

  loadHeight() {
    this.windowHeight = openingHeight;
    this.restoreHeight = null;
    if (this.heightKey) {
      try {
        const height = Number(this.win.localStorage.getItem(this.heightKey));
        if (!Number.isFinite(height) || height < 44) return;
        this.windowHeight = height;
        const restore = Number(this.win.localStorage.getItem(this.heightKey + ':restore'));
        if (restore >= 44 && restore < height) this.restoreHeight = restore;
      } catch { /* Device storage is optional. */ }
    }
  }

  create() {
    this.loadHeight();
    const frame = this.frame = new FloatingWindow({
      layer: this.layer, label: 'For you', saved: { width: dockWidth, height: this.windowHeight, folded: true },
      margin: dockMargin, topMargin: dockTop, minimumWidth: dockMinimumWidth,
      // Keep the list usable below the sticky scope controls.
      minimumHeight: () => this.scope ? scopedMinimumHeight : 0,
      onResize: height => this.saveHeight(height),
      wholeHeader: true, onMore: anchor => this.more(anchor),
      onClose: () => frame.state.folded ? this.close().catch(this.notice) : this.minimize(true),
      changed: () => {
        this.place();
        this.scheduleSourceReads();
        if (frame.state.folded !== this.wasFolded) this.paint();
      },
    });
    frame.panel.classList.add('for-you-window');
    this.addTopGrip(frame);
    // Answer controls stop key events before they reach the window.
    // Leave Escape in editors and menus to those controls.
    frame.body.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || frame.state.folded ||
          !event.target.closest('.agent-card-wait-actions button') ||
          this.doc.querySelector('.message-menu-list')) return;
      event.preventDefault();
      event.stopPropagation();
      this.minimize(true);
    }, { capture: true, signal: this.listeners.signal });
    frame.body.addEventListener('scroll', () => this.scheduleSourceReads(), { passive: true, signal: this.listeners.signal });
    frame.footer.hidden = true;
    frame.newBadge = node(this.doc, 'span', 'message-window-new for-you-new-badge');
    frame.newBadge.setAttribute('aria-hidden', 'true');
    frame.title.after(frame.newBadge);
    frame.more.setAttribute('aria-label', 'For you window actions');
    frame.undock = () => { this.docked = false; this.dock = null; };
    frame.dockedPosition = (width, height) => this.docked && this.dock ? this.dockPosition(width, height) : null;
    this.docked = true;
    this.mountRows(frame.body);
    this.layer.append(frame.panel);
    if (this.win.ResizeObserver) {
      this.sizes = new this.win.ResizeObserver(() => this.schedulePlace());
      for (const element of this.boundary().observe) this.sizes.observe(element);
    }
    return frame;
  }

  saveHeight(height, restore = null) {
    this.windowHeight = height;
    this.restoreHeight = restore;
    if (this.heightKey) {
      try {
        const storage = this.win.localStorage;
        storage.setItem(this.heightKey, String(height));
        // A normal resize from either grip supersedes the last full-height toggle.
        if (restore === null) storage.removeItem(this.heightKey + ':restore');
        else storage.setItem(this.heightKey + ':restore', String(restore));
      } catch { /* Keep both heights in memory if storage is unavailable. */ }
    }
  }

  topBounds() {
    const frame = this.frame;
    const { height, y } = frame.state;
    // Use display order across all sections. Folded groups can leave rows
    // mounted under a hidden ancestor, in which case they have no layout box.
    const rows = frame.body.querySelectorAll(
      '.for-you-list-row:not([hidden]):not(.for-you-settled), .for-you-answer, .snoozed-row, .for-you-schedule-summary');
    let content = 44;
    for (const row of rows) {
      const box = row.getBoundingClientRect();
      if (!box.height) continue;
      // Include the scope controls and any headings, regardless of scroll.
      content = Math.ceil(box.bottom - frame.body.getBoundingClientRect().top + frame.body.scrollTop);
      break;
    }
    // y is measured from the top inset. A window moved higher has less room.
    const max = y + height;
    const fullRow = frame.chromeHeight() + content;
    // An oversized row must scroll. A row that fits exactly stays intact.
    const minimum = Math.max(frame.minimumHeight(), fullRow <= max ? fullRow : openingHeight);
    // A compact corner-grip size below one row must not grow on ArrowDown.
    return { min: Math.min(minimum, height), max, height };
  }

  addTopGrip(frame) {
    const grip = frame.topGrip = node(this.doc, 'div', 'for-you-top-grip');
    grip.tabIndex = 0;
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'horizontal');
    grip.setAttribute('aria-label', 'For you height');
    grip.title = 'Drag or use ↑ and ↓ to resize. Double-click for full height or to restore.';
    frame.panel.prepend(grip);
    let drag;
    frame.layout = () => {
      if (frame.state.folded) return;
      const { min, max } = drag ?? this.topBounds();
      const height = frame.state.height;
      for (const [name, value] of [['min', min], ['max', max], ['now', height]]) {
        const key = 'aria-value' + name;
        if (grip.getAttribute(key) !== String(value)) grip.setAttribute(key, value);
      }
    };
    const commit = ({ height, max }) => {
      if (frame.state.height === height) return;
      this.saveHeight(frame.state.height, frame.state.height === max ? height : null);
    };
    const resize = (bounds, target) => {
      const next = clamp(target, bounds.min, bounds.max);
      if (frame.state.height === next) return;
      // A narrow dock may have chosen the space above or below the composer.
      // Keep that choice until its surroundings change.
      if (this.docked) this.dock.anchor = bounds.max + dockTop;
      frame.state.y = bounds.max - next;
      frame.state.height = next;
      if (!drag) commit(bounds);
      frame.changed(false);
    };
    windowDrag(grip, event => {
      if (frame.state.folded || frame.resizing) return false;
      event.preventDefault(); // Keep the current editor and selection during a pointer resize.
      return true;
    }, {
      start: () => {
        drag = this.topBounds();
        frame.resizing = true;
        grip.dataset.dragging = '';
      },
      move: (_, dy) => resize(drag, drag.height - dy),
      end: () => {
        commit(drag);
        drag = null;
        delete grip.dataset.dragging;
        frame.resizing = false;
        frame.changed();
      },
    });
    grip.addEventListener('keydown', event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      event.stopPropagation();
      if (frame.resizing || frame.state.folded) return;
      const bounds = this.topBounds();
      resize(bounds, bounds.height + (event.key === 'ArrowUp' ? 24 : -24));
    });
    grip.addEventListener('dblclick', () => {
      if (frame.resizing || frame.state.folded) return;
      const bounds = this.topBounds();
      if (bounds.height < bounds.max) return resize(bounds, bounds.max);
      // Only an actual saved size may restore below the one-row minimum.
      if (this.restoreHeight && this.restoreHeight < bounds.max) {
        resize({ ...bounds, min: frame.minimumHeight() }, this.restoreHeight);
      } else resize(bounds, openingHeight);
    });
  }

  mountRows(body) {
    if (!this.list) {
      this.scopeBar = node(this.doc, 'div', 'for-you-scope');
      this.scopeBar.setAttribute('role', 'group');
      this.scopeBar.setAttribute('aria-label', 'Show For you');
      this.topicButton = node(this.doc, 'button', '');
      this.topicButton.onclick = () => this.showScope(false);
      this.topicName = node(this.doc, 'span', 'for-you-scope-topic');
      this.topicTally = node(this.doc, 'span', '');
      this.topicButton.append(this.topicName, this.topicTally);
      this.everywhereButton = node(this.doc, 'button', '');
      this.everywhereButton.onclick = () => this.showScope(true);
      this.scopeBar.append(this.topicButton, this.everywhereButton);
      this.topicHeading = node(this.doc, 'h3', 'for-you-group');
      this.elsewhereHeading = node(this.doc, 'h3', 'for-you-group');
      this.list = node(this.doc, 'div', 'for-you-list');
      this.list.addEventListener('pointerdown', event => this.startTear(event), { signal: this.listeners.signal });
      this.empty = node(this.doc, 'p', 'for-you-empty', 'Nothing needs you');
      this.empty.setAttribute('role', 'status');
      this.snoozedSection = node(this.doc, 'section', 'for-you-snoozed');
      this.answerSection = node(this.doc, 'section', 'for-you-answers');
      this.answerList = node(this.doc, 'div', 'for-you-answer-list');
      this.answerMore = node(this.doc, 'button', 'for-you-more', 'Show more answers');
      this.answerMore.type = 'button';
      this.answerMore.onclick = () => this.moreAnswers();
      this.answerSection.append(node(this.doc, 'h3', 'for-you-group', 'ANSWERS TO YOU'), this.answerList, this.answerMore);
      this.moreRows = node(this.doc, 'button', 'for-you-more', 'Show more');
      this.moreRows.onclick = async () => {
        if (this.cursor == null || this.moreRows.disabled) return;
        const hadFocus = this.doc.activeElement === this.moreRows;
        this.moreRows.disabled = true;
        try {
          if (this.refreshTimer != null) {
            this.win.clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
            this.refreshPending = true;
            await this.reload();
          }
          if (!this.available() || this.cursor == null) return;
          this.wantsMore = true;
          await this.reload();
        } finally {
          this.moreRows.disabled = false;
          if (hadFocus && this.doc.activeElement === this.doc.body) {
            const heading = this.sheet?.open ? this.sheetTitle : this.frame?.title;
            (this.moreRows.hidden ? heading : this.moreRows)?.focus({ preventScroll: true });
          }
        }
      };
    }
    if (this.workspace && this.frame && !this.outcomeScopeButton) {
      this.outcomeScopeButton = node(this.doc, 'button', 'for-you-scope-link');
      this.outcomeScopeButton.onclick = () => this.changeOutcomeScope();
      this.frame.footer.append(this.outcomeScopeButton);
    }
    if (this.list.parentNode !== body) body.append(this.scopeBar, this.list, this.moreRows, this.answerSection, this.snoozedSection, this.empty);
  }

  makeSheet() {
    const sheet = node(this.doc, 'dialog', 'for-you-sheet');
    sheet.id = 'for-you-sheet';
    sheet.setAttribute('aria-labelledby', 'for-you-sheet-title');
    const header = node(this.doc, 'header', 'for-you-sheet-head');
    this.sheetTitle = node(this.doc, 'h2', '');
    this.sheetTitle.id = 'for-you-sheet-title';
    this.sheetTitle.tabIndex = -1;
    this.sheetMore = node(this.doc, 'button', 'for-you-sheet-more', '⋯');
    this.sheetMore.setAttribute('aria-label', 'For you sheet actions');
    this.sheetMore.setAttribute('aria-haspopup', 'menu');
    this.sheetMore.onclick = () => this.more(this.sheetMore);
    const closer = node(this.doc, 'button', 'for-you-sheet-close', '✕');
    closer.setAttribute('aria-label', 'Close For you');
    const close = () => this.closeSheet(true).catch(this.notice);
    closer.onclick = close;
    sheet.addEventListener('cancel', event => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      close();
    });
    this.stopOutsideSheet = closeOnOutsideClick(sheet, close, this.win);
    const handle = node(this.doc, 'button', 'for-you-sheet-handle');
    header.append(handle, this.sheetTitle, this.sheetMore, closer);
    this.sheetResize = resizeForYouSheet(sheet, header, handle, close, this.motion, this.listeners.signal);
    this.sheetBody = node(this.doc, 'div', 'for-you-sheet-body');
    this.sheetBody.addEventListener('scroll', () => this.scheduleSourceReads(), { passive: true, signal: this.listeners.signal });
    this.sheetFooter = node(this.doc, 'footer', 'for-you-sheet-footer');
    this.sheetEmptyLead = node(this.doc, 'span', '', 'Nothing here needs you');
    this.sheetScopeButton = node(this.doc, 'button', 'for-you-scope-link');
    this.sheetFeedback = node(this.doc, 'div', 'for-you-sheet-feedback');
    this.sheetFeedback.setAttribute('role', 'status');
    this.sheetError = node(this.doc, 'span', '');
    this.sheetRetry = node(this.doc, 'button', '', 'Retry');
    this.sheetRetry.onclick = () => {
      if (!this.available()) return this.fence();
      if (this.retryRead) return this.retryRead();
      this.refresh(0);
    };
    this.sheetFeedback.append(this.sheetError, this.sheetRetry);
    this.sheetFooter.append(this.sheetFeedback, this.sheetEmptyLead, this.sheetScopeButton);
    sheet.append(header, this.sheetBody, this.sheetFooter);
    this.doc.body.append(sheet);
    return sheet;
  }

  openSheet(focused = null, keepWriting = false) {
    if (!this.available() || this.fenced || !this.phone.matches || !this.chip || (!keepWriting && this.chip.hidden)) return false;
    if (this.sheet?.open) return true;
    this.sheet ??= this.makeSheet();
    this.mountRows(this.sheetBody);
    this.sheetSession = {};
    this.sheet.showModal();
    this.chip.setAttribute('aria-controls', this.sheet.id);
    this.chip.setAttribute('aria-expanded', 'true');
    this.paint();
    (this.list.contains(focused) ? focused : this.sheetTitle).focus({ preventScroll: true });
    this.changed();
    return true;
  }

  async closeSheet(returnToRail = false) {
    for (const row of this.rows.values()) {
      if (!await this.keepRowReply(row)) return;
    }
    for (const row of this.answers.values()) {
      if (this.keepAnswerReply && !await this.keepAnswerReply(row.item)) return;
    }
    if (!this.sheet?.open) return false;
    return this.finishSheet(returnToRail);
  }

  finishSheet(returnToRail = true) {
    const resume = returnToRail && this.resumeRail;
    this.hideSheet();
    const restored = this.finishScope(!resume) || this.finishOutcome(!resume);
    if (this.everywhere) {
      this.everywhere = false;
      this.resetPages();
    }
    if (resume) resume();
    else if (!restored && !this.chip.hidden) this.chip.focus({ preventScroll: true });
    else if (!restored) {
      const title = this.chip.closest('.topic-header')?.querySelector('#topic-title');
      if (title) {
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
      }
    }
    this.changed();
    return true;
  }

  hideSheet() {
    if (!this.sheet?.open) return;
    this.comingFocus = null;
    this.arrivals?.stop();
    this.resetEmpty();
    this.sheetResize?.reset();
    this.sheet.close();
    this.sheetSession = null;
    this.resumeRail = null;
    this.releaseRailStep?.();
    this.releaseRailStep = null;
    this.sourceViewport = null;
    this.chip.setAttribute('aria-expanded', 'false');
    this.menu?.close(false);
    this.phoneAvailabilityChanged?.();
  }

  paintPhone(first, visible, count, shownCount) {
    this.phoneAvailabilityChanged?.();
    if (!this.sheet?.open) return;
    this.sheet.toggleAttribute('data-topic-scope', Boolean(this.scope));
    this.sheetMore.hidden = !this.topic?.count && !this.topic?.answers;
    const tally = forYouTitle(this.sheetTitle, count);
    const emptyHere = !first && !this.hasSnoozed && !this.visibleAnswers().length && this.loaded && this.cursor == null && !this.everywhere;
    const topicNarrowed = this.scope && !this.scope.everywhere;
    const otherOutcomes = this.elsewhere || this.elsewhereReleases || this.elsewhereDeadlines;
    const widenTopic = topicNarrowed && (!otherOutcomes || this.scopeCounts(visible, shownCount).elsewhere !== '0' ||
      visible.some(row => (row.item.wiki_deadline || row.item.action_notice) && !this.inTopic(row)));
    const footer = this.outcomeScope(visible, shownCount, { skipTopic: !widenTopic, empty: emptyHere }).label;
    this.sheetScopeButton.onclick = () => {
      if (this.everywhere || widenTopic) {
        this.showPhoneOutcome();
      } else {
        if (this.scope) this.scope.everywhere = true;
        this.changeOutcomeScope();
        this.paint();
      }
    };
    this.sheetEmptyLead.hidden = !emptyHere;
    if (this.sheetScopeButton.textContent !== footer) this.sheetScopeButton.textContent = footer;
    if (!footer && this.doc.activeElement === this.sheetScopeButton) this.sheetTitle.focus({ preventScroll: true });
    this.sheetScopeButton.hidden = !footer;
    this.paintChecking(this.sheetFooter, this.sheetTitle);
    const problem = this.readFailed ? readMessage('for_you') : this.sheetSession.replyError;
    if (!this.readFailed && this.doc.activeElement === this.sheetRetry) this.sheetTitle.focus({ preventScroll: true });
    this.sheetFeedback.hidden = !problem;
    if (this.sheetError.textContent !== (problem || '')) this.sheetError.textContent = problem || '';
    this.sheetRetry.hidden = !this.readFailed;
    this.sheetFooter.hidden = !footer && !this.hasChecking && !problem;
    this.paintRows(first, visible, shownCount);
    this.playTitleArrival(tally, count);
    const compactEmpty = emptyHere && Boolean(footer || this.hasChecking) && !this.empty.hidden;
    this.sheet.toggleAttribute('data-empty-outcome', compactEmpty);
    const empty = !this.empty.hidden;
    if (compactEmpty) this.empty.hidden = true;
    this.sheetResize.setEmpty(empty);
    this.updateEmptyTimer();
  }

  playTitleArrival(tally, count) {
    const { topic, scope, arrivals } = this;
    const partial = typeof count === 'string' && count.endsWith('+');
    if (!partial) arrivals?.paint(tally, Number(count), {
      topic: scope && !scope.everywhere ? topic.id : null, format: value => ' · ' + value,
    });
  }

  paintChipArrival(tally, count) {
    if (this.phone.matches && this.topic && !this.sheet?.open && !this.chip.hidden) {
      this.arrivals.paint(tally, count, { topic: this.topic.id, chip: true });
    }
  }

  dockBounds() {
    const { composerRight, composerTop, composerBottom, below } = this.boundary();
    const right = this.win.innerWidth - dockMargin;
    const room = right - dockMargin - composerRight;
    const beside = room >= dockMinimumWidth;
    const width = beside ? Math.min(dockWidth, room) : dockWidth;
    const bottom = this.win.innerHeight - dockMargin;
    // Keep the below-feed jump clickable when it shares the window's column.
    const overlaps = below && right > below.left && right - width < below.right;
    return { right, width, bottom: overlaps ? Math.min(bottom, below.top - dockMargin) : bottom,
      composerTop: beside ? null : composerTop, composerBottom };
  }

  dockPosition(width, height) {
    const { right, bottom, composerTop, composerBottom, anchor } = this.dock;
    if (anchor != null) return { x: right - width - dockMargin, y: anchor - height - dockTop };
    const corner = bottom - height;
    const above = composerTop == null ? corner : Math.min(corner, composerTop - composerGap - height);
    // If the composer is too high to fit above it, stay in the corner when that clears Send.
    const top = above < dockTop && composerBottom + composerGap <= corner ? corner : above;
    return { x: right - width - dockMargin, y: top - dockTop };
  }

  place() {
    const frame = this.frame;
    if (!frame?.panel.isConnected || frame.panel.hidden) return;
    // Both a live repaint and a resize can measure the composer. Wait
    // for the moving center once, then use the current window and bounds.
    const landing = this.docked && swipeLanding(this.win);
    if (landing) {
      this.afterFlight ??= landing.then(() => { this.afterFlight = null; this.schedulePlace(); });
      return;
    }
    if (this.docked) {
      const bounds = this.dockBounds();
      if (!this.dock || Object.keys(bounds).some(key => bounds[key] !== this.dock[key])) this.dock = bounds;
    }
    const height = frame.resizing ? frame.state.height : this.windowHeight;
    frame.place({ width: this.docked ? this.dock.width : frame.state.width, height });
    this.changed();
  }

  schedulePlace() {
    if (this.placement) return;
    this.placement = this.win.requestAnimationFrame(() => {
      this.placement = 0;
      this.place();
    });
  }

  paint(expand = false) {
    if (this.fenced || !this.available()) return;
    const workspace = this.readWorkspace();
    const activeRows = [...this.rows.values()].filter(row =>
      !row.result && this.inWorkspace(row, workspace));
    const visible = activeRows.filter(row => !this.answeredRow(row.item));
    // The Core total already dropped a draft that the latest read omitted.
    const excludedCount = activeRows.filter(row => this.readRows.has(rowId(row.item)) && this.answeredRow(row.item)).length;
    const settling = [...this.rows.values()].some(row => row.result);
    const shownCount = this.workspace && (this.loadedWorkspace ?? null) !== workspace
      ? visible.filter(row => !isNotice(row.item)).length : Math.max(0, this.count - excludedCount);
    const here = row => this.inTopic(row);
    const shown = this.scope ? visible.find(here) ?? (this.scope.everywhere ? visible[0] : null) : visible[0];
    const first = shown?.item;
    const count = this.scope && !this.scope.everywhere ? this.scopeCounts(visible, shownCount).here : shownCount;
    const more = shownCount > 0 && this.cursor != null;
    if (this.phone.matches) {
      this.paintPhone(first, visible, count, shownCount);
      return;
    }
    const elsewhere = this.onDesktopOutcome() && !this.everywhere &&
      (this.elsewhere > 0 || this.elsewhereReleases > 0 || this.elsewhereDeadlines > 0);
    const checking = this.hasChecking;
    const answerRows = this.visibleAnswers();
    const answers = answerRows.length > 0 || this.hasSnoozed;
    // A topic's header opens its closed list. Elsewhere, the existing
    // automatic window still gives arrivals somewhere to be read.
    if (!this.scope && this.topic && (!this.frame || this.frame.panel.hidden) &&
        this.arrivals?.rootsFor(this.topic.id).length) return;
    if (this.closed && ((!visible.length && !more && !elsewhere && !checking && !answers) ||
        visible.some(row => !this.closed.has(this.key(row.item))) ||
        (!this.topic && answerRows.some(row => !this.closed.has(answerKey(row.item)))) ||
        (checking && [...this.checkingRows.keys()].some(id => !this.closed.has(id))))) this.closed = null;
    if ((first || elsewhere || checking || answers) && this.closed) return;
    if (!this.scope && !first && !settling && excludedCount > 0 && more && !this.autoPaging) {
      this.autoPaging = true;
      this.wantsMore = true;
      this.reload().catch(() => {}).finally(() => { this.autoPaging = false; });
    }
    const opensForAnswers = answers && !this.topic;
    if ((!this.frame || this.frame.panel.hidden) && !first && !expand && !this.scope &&
        !elsewhere && !checking && !opensForAnswers) return;
    const frame = this.frame ?? this.create();
    if (expand) frame.state.folded = false;
    const folded = frame.state.folded;
    if (this.wasFolded !== folded) {
      frame.closeButton.textContent = folded ? '✕' : '−';
      frame.closeButton.setAttribute('aria-label', folded ? 'Close window' : 'Minimize');
      this.arrivals?.stop();
      this.foldedArrivals = new Set();
    }
    this.wasFolded = folded;
    const role = this.scope ? 'dialog' : 'group';
    if (frame.panel.getAttribute('role') !== role) frame.panel.setAttribute('role', role);
    const wasHidden = frame.panel.hidden;
    frame.panel.hidden = false;
    if (wasHidden || !this.shown) {
      this.shown = true;
      if (!this.motion.matches) frame.panel.animate([{ translate: `0 ${entranceDistance}px`, opacity: 0 }, { translate: '0 0', opacity: 1 }], 180);
    }
    const outcomeStarting = this.outcomeOpener && !this.loaded;
    // A topic tally can be "0" or "0+" while the rest of the outcome still has work.
    const emptyOutcome = (elsewhere || Array.isArray(workspace)) && this.loaded && this.cursor == null &&
      shownCount === 0 && !visible.length && !answers;
    const titleCount = first || this.scope || elsewhere || checking ? count : more ? shownCount : 0;
    frame.byline.classList.toggle('for-you-empty-byline', emptyOutcome);
    if (outcomeStarting) {
      frame.byline.textContent = this.readFailed ? ' — Could not read For you' : ' — Loading…';
    } else if (folded && emptyOutcome && elsewhere) {
      const parts = this.elsewhereCounts().map(({ count, question, short }) =>
        ` ${count} ${question ? 'elsewhere' : short}`);
      parts.unshift(' — Nothing here');
      // Keep separators on the preceding line when the caption wraps.
      const groups = parts.map((text, index) => index + 1 < parts.length ? text + ' ·' : text);
      if (frame.byline.textContent !== groups.join('')) {
        frame.byline.replaceChildren(...groups.map(text => node(this.doc, 'span', '', text)));
      }
    } else if (Array.isArray(workspace)) {
      frame.byline.textContent = emptyOutcome ? ' — Nothing here needs you' : this.elsewhere ? ` · ${this.elsewhere} elsewhere` : '';
    } else if (first || (this.scope && !folded) || elsewhere || checking || answers) {
      const peek = isNotice(first) ? noticeHeading(first)
        : first ? `${this.nameOf(first.wait.author_id)}: ${withoutInlineEmphasis(first.wait.text)}` : '';
      const byline = peek ? ` — ${peek}` : (emptyOutcome ? ' — Nothing here needs you' : '');
      if (first?.wait?.outside === true) {
        const mark = outsideMark(this.doc, first.wait);
        // In the folded preview a long name can push a trailing warning past the ellipsis.
        if (folded) frame.byline.replaceChildren(mark, node(this.doc, 'span', 'for-you-preview', ' ' + peek));
        else frame.byline.replaceChildren(' — ', this.nameOf(first.wait.author_id), mark,
          ': ' + withoutInlineEmphasis(first.wait.text));
      } else if (frame.byline.textContent !== byline) frame.byline.textContent = byline;
    } else if (more) {
      frame.byline.textContent = '';
    } else {
      frame.byline.textContent = ' — Nothing needs you';
    }
    this.mountRows(frame.body);
    this.paintRows(first || (!this.scope && more), visible, shownCount);
    this.paintChecking(frame.footer, frame.title);
    frame.footer.hidden = !checking && (!this.outcomeScopeButton || this.outcomeScopeButton.hidden);
    const tally = forYouTitle(frame.name, titleCount);
    const title = countLabel(titleCount);
    if (frame.panel.getAttribute('aria-label') !== title) frame.panel.setAttribute('aria-label', title);
    const scopeTopic = this.scope && !this.scope.everywhere ? this.topic.id : null;
    const total = Number.parseInt(titleCount, 10);
    if (folded) {
      for (const root of this.arrivals?.rootsFor(scopeTopic) ?? []) this.foldedArrivals.add(root);
      if (this.cursor == null) {
        const active = new Set(visible.map(row => rowId(row.item)));
        for (const root of this.foldedArrivals) if (!active.has(root)) this.foldedArrivals.delete(root);
      }
    }
    const foldedCount = folded ? Math.min(total, this.foldedArrivals.size) : 0;
    const badge = foldedCount ? foldedCount + ' new' : '';
    if (frame.newBadge.textContent !== badge) frame.newBadge.textContent = badge;
    this.place();
    if (badge) {
      this.arrivals?.paint(frame.newBadge, foldedCount, {
        topic: scopeTopic, format: value => value + ' new', folded: true,
      });
    } else this.playTitleArrival(tally, titleCount);
    this.updateEmptyTimer();
  }

  minimize(manual = false) {
    const frame = this.frame;
    const focus = manual || frame.panel.contains(this.doc.activeElement);
    if (manual) this.win.getSelection()?.removeAllRanges();
    frame.state.folded = true;
    this.paint();
    this.scheduleSourceReads();
    if (focus) frame.title.focus({ preventScroll: true });
  }

  cancelEmptyTimer() {
    if (this.emptyTimer != null) this.win.clearTimeout(this.emptyTimer);
    this.emptyTimer = null;
  }

  resetEmpty() {
    this.cancelEmptyTimer();
    this.emptyArmed = false;
    this.emptySince = null;
  }

  canMinimizeEmpty() {
    const surface = this.phone.matches ? this.sheet?.open && this.sheet :
      this.desktop.matches && !this.frame?.panel.hidden && !this.frame?.state.folded && this.frame?.panel;
    return this.emptyArmed && this.emptySince != null && surface?.isConnected &&
      !this.listeners.signal.aborted && this.available() && !this.fenced &&
      this.loaded && !this.readFailed && !this.readingList && this.refreshTimer == null && !this.refreshPending &&
      !this.wantsMore && !this.wantsCheckingMore && !this.answerMore?.disabled &&
      ![...this.rows.values()].some(row => row.donePosition != null && this.showsRow(row)) &&
      !surface.querySelector('.card-reply-composer:not([hidden])');
  }

  updateEmptyTimer() {
    if (!this.canMinimizeEmpty()) {
      this.cancelEmptyTimer();
      return;
    }
    if (this.emptyTimer != null) return;
    // Keep the original deadline through concurrent refreshes. A chip's
    // saved-answer confirmation has already used most or all of this time.
    this.emptyTimer = this.win.setTimeout(() => {
      this.emptyTimer = null;
      if (!this.canMinimizeEmpty()) return;
      if (this.phone.matches) this.finishSheet();
      else this.minimize();
    }, Math.max(0, this.emptySince + emptyTime - this.now()));
  }

  inTopic(row) {
    // An editor can outlive the wait in the list, but keeps its original destination.
    const topic = row.listTopic ?? row.item.topic_id;
    return topic === this.topic?.id;
  }

  inWorkspace(row, workspace) {
    // Release rows carry the request key, not the source topic's outcome.
    // Keep them while the rail settles, until the next result replaces them.
    if (this.refreshingRail && row.item?.release && row.listWorkspace === this.loadedWorkspace) return true;
    return !workspace || row.listWorkspace === workspace || (Array.isArray(workspace) && this.outcomes.has(row.listWorkspace));
  }

  showsRow(row) {
    const matchesScope = !this.scope || this.scope.everywhere || this.inTopic(row);
    const keepsDraft = row.superseded && row.item.root_id !== this.root &&
      row.element.querySelector('.card-reply-composer:not([hidden])');
    return matchesScope && this.inWorkspace(row, this.readWorkspace()) &&
      (row.result || row.collapsing || row.donePosition != null || keepsDraft || !this.answeredRow(row.item));
  }

  // Show reads an individual outcome on demand. Its
  // first waits are a prefix of that outcome in the combined stream. Keep
  // the combined cursor and counts intact; More reuses these rows by ID.
  async showGroup(id, heading, button) {
    const workspace = this.readWorkspace(), serial = this.serial, epoch = this.actionEpoch;
    const rows = this.rows;
    if (!Array.isArray(workspace) || workspace !== this.loadedWorkspace || this.groupReads?.has(id)) return;
    const current = () => this.available() && !this.fenced && button.isConnected && rows === this.rows &&
      serial === this.serial && epoch === this.actionEpoch && workspace === this.readWorkspace();
    if (!current()) return;
    this.groupReads ??= new Set();
    this.groupReads.add(id);
    button.setAttribute('aria-busy', 'true');
    try {
      const cursor = this.groupCursors?.get(id) ?? null;
      const result = await this.read(this.readArgs(cursor, { workspace: id }), this.listeners.signal, true, current);
      if (!current()) return;
      if (!Array.isArray(result?.items) || (cursor && result.next_cursor && !beforeCursor(cursor, result.next_cursor))) {
        throw Error('Could not load this group.');
      }
      const focused = this.doc.activeElement === button;
      const now = (this.now ?? Date.now)();
      for (const item of result.items) {
        if (isNotice(item) || item.workspace_id !== id || this.rows.has(rowId(item))) continue;
        learnReopenedWait(this.doc, item.wait);
        const row = this.drawRow(item, askCheckTier(item, now));
        row.listTopic = item.topic_id;
        row.listWorkspace = id;
        this.readRows.set(rowId(item), item.topic_id);
        this.rows.set(rowId(item), row);
      }
      this.groupCursors ??= new Map();
      this.groupCursors.set(id, result.next_cursor);
      this.paint();
      this.scheduleAgeRefresh();
      if (focused && !button.isConnected) {
        let first = heading.nextElementSibling;
        if (first?.classList.contains('dossier-calendar-heading')) first = first.nextElementSibling;
        (first?.querySelector('.for-you-dossier') ?? this.frame.title).focus({ preventScroll: true });
      }
      if (button.isConnected && result.next_cursor == null) this.refresh();
    } catch (error) {
      if (!current()) return;
      if (['forbidden', 'authority', 'reconnect'].includes(readFailure(error).kind)) this.fence();
      else this.notice(error);
    } finally {
      this.groupReads.delete(id);
      button.removeAttribute('aria-busy');
    }
  }

  groupOutcomes(rows, visible) {
    // The scope buttons include every wait. A separate outcome heading
    // should only offer Show for rows that still belong under it.
    const counts = { ...this.outcomeCounts };
    let here = this.topic?.count ?? 0;
    for (const row of visible) {
      if (!row.item.wait?.scheduled || row.scheduledWaitGone) continue;
      if (counts[row.listWorkspace]) counts[row.listWorkspace]--;
      if (this.topic && this.inTopic(row)) here--;
    }
    const topic = [], notices = [], groups = new Map(), ordered = [];
    for (const id of this.outcomes.keys()) groups.set(id, []);
    for (const row of rows) {
      // A release's source outcome can differ from the one that shipped it.
      // Notices are outside the question totals and need no outcome heading.
      if (isNotice(row.item)) notices.push(row.element);
      else if (this.topic && this.inTopic(row)) topic.push(row.element);
      else (groups.get(row.listWorkspace) ?? notices).push(row.element);
    }
    // The current topic can be entirely on a later page. Its header already
    // has the full tally, while the window knows only the loaded portion.
    const localCount = counts[this.workspace] ?? 0;
    const loadedHere = this.topic ? visible.filter(row =>
      !isNotice(row.item) && !row.item.wait?.scheduled && this.inTopic(row)).length : 0;
    const topicCount = this.cursor != null
      ? Math.min(localCount, Math.max(here, loadedHere)) : loadedHere;
    const addHeading = (heading, id, title, count, pending) => {
      const text = `${title} · ${count}`;
      if (heading.textContent !== text) heading.textContent = text;
      ordered.push(heading);
      if (!pending || this.cursor == null) return;
      this.groupButtons ??= new WeakMap();
      let button = this.groupButtons.get(heading);
      if (!button) {
        button = node(this.doc, 'button', 'for-you-more for-you-group-show');
        button.onclick = () => this.showGroup(id, heading, button);
        this.groupButtons.set(heading, button);
      }
      button.textContent = `Show ${pending} ›`;
      button.setAttribute('aria-label', `Show ${pending} in ${title}`);
      ordered.push(button);
    };
    if (topic.length || topicCount) {
      addHeading(this.topicHeading, this.workspace, this.topic.title, topicCount, topic.length ? 0 : topicCount);
      ordered.push(...topic);
    }
    ordered.push(...notices);
    const headings = new Map();
    for (const [id, elements] of groups) {
      const count = counts[id];
      const remaining = id === this.workspace ? count - topicCount : count;
      if (count > 0 && (remaining > 0 || elements.length)) {
        const heading = this.outcomeHeadings?.get(id) ?? node(this.doc, 'h3', 'for-you-group');
        addHeading(heading, id, this.outcomes.get(id), count, elements.length ? 0 : remaining);
        headings.set(id, heading);
      }
      ordered.push(...elements);
    }
    this.outcomeHeadings = headings;
    return ordered;
  }

  paintRows(first, visible, shownCount) {
    const { scope } = this;
    const rows = [...this.rows.values()];
    const here = row => this.inTopic(row);
    // The refresh triggered by a thumb omits its wait. Keep the local
    // receipt in that slot while Undo is available, even on a long list.
    for (const row of rows.filter(row => row.donePosition != null)) {
      rows.splice(rows.indexOf(row), 1);
      rows.splice(row.donePosition, 0, row);
    }
    const scheduled = row => row.item.wait?.scheduled || row.item.action_notice;
    const ordinary = rows.filter(row => !scheduled(row));
    let ordered = ordinary.map(row => row.element);
    const desktopOutcome = this.onDesktopOutcome();
    this.scopeBar.hidden = !scope || desktopOutcome || Boolean(this.sheet?.open);
    const workspace = this.readWorkspace();
    if (Array.isArray(workspace) && workspace === this.loadedWorkspace && (!scope || scope.everywhere)) {
      ordered = this.groupOutcomes(ordinary, visible);
    } else if (scope) {
      const { here: count, elsewhere } = this.scopeCounts(visible, shownCount);
      const headings = [[this.topicName, this.topic.title], [this.topicTally, ` · ${count}`],
        [this.everywhereButton, `Everywhere · ${shownCount}`],
        [this.topicHeading, `${this.topic.title} · ${count}`],
        [this.elsewhereHeading, `Elsewhere · ${elsewhere}`]];
      for (const [label, words] of headings) {
        if (label.textContent !== words) label.textContent = words;
      }
      this.setScopePressed(this.topicButton, !scope.everywhere);
      this.setScopePressed(this.everywhereButton, scope.everywhere);
      if (scope.everywhere) ordered = [this.topicHeading, ...ordinary.filter(here).map(row => row.element),
        this.elsewhereHeading, ...ordinary.filter(row => !here(row)).map(row => row.element)];
    }
    const folded = scheduleGroup(this, rows, ordered);
    const sheetOpen = this.sheet?.open;
    const visibleReply = rows.some(row => (row.result || (sheetOpen && row.superseded &&
      row.element.querySelector('.card-reply-composer:not([hidden])'))) && this.showsRow(row));
    const answersShown = this.paintAnswers() || this.hasSnoozed;
    if (this.snoozedSection) paintSnoozed(this.snoozedSection, this.hasSnoozed && this.snoozed, this.nameOf,
      this.heightKey + ':snoozed', () => this.available() && !this.fenced && this.hasSnoozed && (!this.phone.matches || this.sheet?.open), {
        now: this.now, reader: this.reader,
        open: (target, item, link, current) => this.followLink(target, item.topic_title, link, current).catch(this.notice),
        act: async (op, item, current) => {
          const session = this.sheetSession;
          try { return await this.sendUpcoming(op, item, () => session === this.sheetSession && current()); }
          finally { if (this.available() && !this.fenced) this.refresh(0); }
        },
      });
    // A result row is confirmation, not another outstanding wait. Opening
    // an already empty surface must never start the countdown.
    if ((!sheetOpen && this.frame.state.folded) || rows.some(row => row.result && row.replacedWait)) this.resetEmpty();
    else if (first || answersShown || this.hasChecking || this.cursor != null) {
      this.resetEmpty();
      this.emptyArmed = sheetOpen ? Boolean(first?.wait?.ask_id) : Boolean(first || answersShown || this.hasChecking);
    } else if (this.emptyArmed) {
      // An answer elsewhere can supersede a draft before the list empties.
      // Closing that draft later must not resume an expired countdown.
      if (this.list.parentElement.querySelector('.card-reply-composer:not([hidden])')) this.resetEmpty();
      else this.emptySince ??= this.now();
    }
    const sheetStarting = (this.outcomeOpener || this.resumeRail) && !this.loaded;
    this.empty.hidden = sheetStarting ? !sheetOpen || this.readFailed || Boolean(first)
      : Boolean(first || answersShown || ((scope || sheetOpen) && (!this.loaded || this.cursor != null)) || visibleReply);
    const emptyWords = sheetStarting && sheetOpen ? 'Loading…'
      : desktopOutcome && !this.everywhere ? 'Nothing here needs you' : 'Nothing needs you';
    if (this.empty.textContent !== emptyWords) this.empty.textContent = emptyWords;
    if (this.outcomeScopeButton) {
      const { label, counts } = desktopOutcome ? this.outcomeScope(visible, shownCount) : { label: '' };
      this.paintOutcomeButton(label, counts);
      if (!label && this.doc.activeElement === this.outcomeScopeButton) this.frame.title.focus({ preventScroll: true });
      this.outcomeScopeButton.hidden = !label;
    }
    if (this.cursor == null && this.doc.activeElement === this.moreRows)
      (this.sheet?.open ? this.sheetTitle : this.frame?.title)?.focus({ preventScroll: true });
    this.moreRows.hidden = this.cursor == null;
    for (const row of rows) {
      const hidden = !this.showsRow(row) || Boolean(folded && scheduled(row));
      if (row.element.hidden !== hidden) row.element.hidden = hidden;
      const popped = !row.result && this.poppedRow(row.item);
      const open = !popped && !row.result && this.openRow(row.item);
      if (row.element.hasAttribute('data-open-now') !== open) row.element.toggleAttribute('data-open-now', open);
      if (row.element.hasAttribute('data-popped-out') !== popped) row.element.toggleAttribute('data-popped-out', popped);
      if (row.poppedOut) row.poppedOut.hidden = !popped;
    }
    this.placeRows(ordered);
    this.scheduleSourceReads();
  }

  // Both surfaces mount this same list. Keep Core's arrival order and the
  // existing topic/outcome boundaries, even while a reply or Undo holds a slot.
  placeRows(elements) {
    const rows = new Map();
    for (const row of this.rows.values()) rows.set(row.element, row);
    const heading = calendarHeadings((this.now ?? Date.now)());
    const headings = [], ordered = [];
    let current;
    for (const element of elements) {
      const row = rows.get(element);
      if (!row) current = null; // Scope heading or Show button.
      else if (!element.hidden && !row.result && !row.superseded) {
        const { wait, action_notice } = row.item;
        const arrival = action_notice ? action_notice.at_ms : waitArrival(wait, null);
        const { group } = heading(arrival);
        if (group !== current?.group) {
          const prior = this.dayHeadings?.[headings.length];
          current = prior?.group === group ? prior : makeCalendarHeading(this.doc, 'div', group);
          current.count = 0;
          headings.push(current);
          ordered.push(current.element);
        }
        current.count++;
      }
      ordered.push(element);
    }
    this.dayHeadings = headings;
    for (const { badge, count } of headings) {
      if (badge.textContent !== String(count)) badge.textContent = String(count);
    }
    const focused = this.doc.activeElement;
    const retained = new Set(ordered);
    for (const element of [...this.list.children]) {
      if (!retained.has(element)) element.remove();
    }
    let next = this.list.firstElementChild;
    for (const element of ordered) {
      // Moving a live editor can end a composition even if focus is restored.
      // Reorder the surrounding rows around it instead.
      if (element !== next && !(focused && element.contains(focused))) this.list.insertBefore(element, next);
      next = element.nextElementSibling;
    }
  }

  sourceReadBody() {
    if (!this.available() || this.fenced || this.listeners.signal.aborted) return null;
    if (this.sheet?.open) return this.sheetBody;
    return this.frame && !this.frame.panel.hidden && !this.frame.state.folded ? this.frame.body : null;
  }

  retrySourceReads() {
    for (const { sourcePreview } of this.rows.values()) {
      if (sourcePreview?.attempt?.retry) sourcePreview.attempt = null;
    }
  }

  sourceRowVisible(row, body, bounds = body?.getBoundingClientRect()) {
    if (!body || row.element.hidden || !body.contains(row.element)) return false;
    const box = row.element.getBoundingClientRect();
    return box.bottom > bounds.top && box.top < bounds.bottom && box.right > bounds.left && box.left < bounds.right;
  }

  scheduleSourceReads() {
    if (!this.readSource) return;
    const body = this.sourceReadBody();
    if (body !== this.sourceViewport) {
      this.sourceViewport = body;
      if (body) this.retrySourceReads();
    }
    if (!body || this.sourceFrame != null || this.sourceTimer != null) return;
    // Render the card before scheduling any source reads.
    this.sourceFrame = this.win.requestAnimationFrame(() => {
      this.sourceFrame = null;
      this.sourceTimer = this.win.setTimeout(() => {
        this.sourceTimer = null;
        const viewport = this.sourceReadBody();
        if (!viewport) return;
        const bounds = viewport.getBoundingClientRect();
        for (const row of this.rows.values()) {
          const preview = row.sourcePreview;
          if (!preview || preview.attempt || preview.refreshing || row.result || row.superseded ||
              !this.sourceRowVisible(row, viewport, bounds)) continue;
          this.readRowSource(row, preview.attempt = {});
        }
      }, 0);
    });
  }

  async readRowSource(row, attempt) {
    const { item, sourcePreview: preview } = row;
    const { message_id: id, message_revision, revision, edited_ms: edited } = item.wait;
    const current = () => this.current() && !this.fenced && !this.listeners.signal.aborted &&
      this.rows.get(rowId(item)) === row && !row.result && !row.superseded && !row.element.hidden &&
      preview.attempt === attempt && row.element.isConnected;
    const onSurface = () => current() && this.sourceReadBody()?.contains(row.element);
    const key = JSON.stringify([item.topic_id, message_revision ?? revision, edited]);
    try {
      let read = this.sourceReads.get(id);
      if (read?.key !== key) {
        read = { key };
        this.sourceReads.set(id, read);
        const owns = () => onSurface() && this.sourceReads.get(id) === read &&
          this.sourceRowVisible(row, this.sourceReadBody());
        read.result = this.readSource(id, this.listeners.signal, owns).then(source => {
          const result = matchesWaitSource(item, source) ? source : null;
          read.hasFiles = result?.attachments?.some(file => file && !file.removal) ?? false;
          return result;
        }, error => {
          if (!['retry', 'defer', 'superseded', 'reconnect', 'authority'].includes(readFailure(error).kind)) return null;
          if (this.sourceReads.get(id) === read) this.sourceReads.delete(id);
          return undefined;
        });
      }
      const source = await read.result;
      if (!onSurface()) return;
      if (source === undefined) attempt.retry = true;
      if (this.sourceReads.get(id) !== read || !source) return;
      if (!this.sourceRowVisible(row, this.sourceReadBody())) {
        preview.attempt = null;
        return;
      }
      // Go-ahead revisions stay at one after edits. Their projected edit
      // time identifies the words shown. Other waits identify the message
      // separately from the cover caption, which can be entirely different.
      if (item.wait.ask_id && (source.edited_ms ?? null) !== (edited ?? null)) return;
      if (message_revision != null && source.revision !== message_revision) return;
      const body = replyWords(source.body, source.reply_basis, source.author_kind === 'agent' && Boolean(source.reply_to));
      const links = forYouSourceLinks(this.doc, body);
      const held = this.holdReadingRow();
      this.paintResources(row, item.wait.ask_id ? links : [...preview.links, ...links], source, current);
      held?.();
      this.schedulePlace();
    } finally {
      if (preview.attempt === attempt && !this.sourceRowVisible(row, this.sourceReadBody())) preview.attempt = null;
    }
  }

  paintResources(row, candidates, source, current) {
    row.updateDone?.(source);
    const preview = row.sourcePreview, { strip } = preview;
    const active = this.doc.activeElement;
    const focused = strip.contains(active);
    const scroll = strip.scrollLeft;
    const links = [];
    for (const link of candidates) {
      if (!links.some(other => other.href === link.href)) links.push(link);
      if (links.length === 3) break;
    }
    strip.replaceChildren(...links);
    const pictures = [], files = [];
    for (const file of source?.attachments ?? []) {
      if (!file || file.removal) continue;
      (isPictureAttachment(file) ? pictures : files).push(file);
    }
    const overflow = pictures.length - 3;
    strip.hidden = !links.length && !pictures.length && !files.length;
    if (pictures.length) this.paintAttachments?.(strip, pictures.slice(0, 3), source, current, row.status);
    if (overflow > 0) {
      const more = node(this.doc, 'span', 'for-you-more-pictures', `+${overflow}`);
      more.setAttribute('aria-label', `${overflow} more pictures`);
      strip.append(more);
    }
    if (files.length) this.paintAttachments?.(strip, files, source, current, row.status);
    strip.scrollLeft = scroll;
    if (focused) {
      const target = links.find(link => link.href === active.href) ?? row.element.querySelector('.for-you-dossier');
      target?.focus({ preventScroll: true });
    }
  }

  sourceChanged(id, topic = null) {
    if (id == null && topic == null) this.sourceReads.clear();
    else if (id != null) this.sourceReads.delete(id);
    let held, refresh = false;
    for (const row of this.rows.values()) {
      const { item, sourcePreview: preview } = row;
      if (!preview || (id != null && item.wait.message_id !== id) ||
          (topic != null && item.topic_id !== topic)) continue;
      const cached = this.sourceReads.get(item.wait.message_id);
      if (topic != null && (!cached || cached.hasFiles === false)) continue;
      if (!refresh) held = this.holdReadingRow();
      this.sourceReads.delete(item.wait.message_id);
      preview.attempt = null;
      // A file-only change leaves links intact. On a message edit keep
      // only links authored separately on the cover until the reread.
      preview.refreshing = true;
      const links = topic == null ? (item.wait.ask_id ? [] : preview.links) : [...preview.strip.querySelectorAll('.for-you-link')];
      this.paintResources(row, links);
      refresh = true;
    }
    held?.();
    if (refresh && !this.fenced) this.refresh(0);
  }

  outcomeScope(visible, shownCount, { skipTopic = false, empty = false } = {}) {
    if (!skipTopic && this.scope && !this.scope.everywhere) {
      if (Array.isArray(this.readWorkspace())) return { label: 'Show open outcomes ›' };
      const { elsewhere } = this.scopeCounts(visible, shownCount);
      return { label: elsewhere === '0' || (this.sheet?.open && elsewhere === '0+')
        ? 'Show this outcome ›' : `${elsewhere} more in this outcome ›` };
    }
    if (this.everywhere) return { label: this.workspaceIds && this.onDesktopOutcome() ? 'Show open outcomes ›' : 'Only this outcome ›' };
    const counts = this.elsewhereCounts();
    // The phone sheet keeps its existing text link.
    const links = counts.map(part => part.question ? `${part.count}${empty ? '' : ' more'} in other outcomes` : part.words);
    return { label: links.length ? links.join(' · ') + ' ›' : '', counts };
  }

  elsewhereCounts() {
    const counts = [];
    if (this.elsewhere) counts.push({ count: this.elsewhere, question: true, short: 'other outcomes',
      words: `${this.elsewhere} waiting on you in other outcomes` });
    if (this.elsewhereReleases) counts.push({ count: this.elsewhereReleases,
      short: this.elsewhereReleases === 1 ? 'release' : 'releases',
      words: `${this.elsewhereReleases} release ${this.elsewhereReleases === 1 ? 'notice' : 'notices'} elsewhere` });
    if (this.elsewhereDeadlines) {
      const short = this.elsewhereDeadlines === 1 ? 'deadline' : 'deadlines';
      counts.push({ count: this.elsewhereDeadlines, short, words: `${this.elsewhereDeadlines} comment ${short} elsewhere` });
    }
    return counts;
  }

  paintOutcomeButton(label, counts) {
    const button = this.outcomeScopeButton;
    if (!counts?.length) {
      button.removeAttribute('aria-label');
      if (button.textContent !== label) button.textContent = label;
      return;
    }
    const name = counts.map(part => part.words).join(', ') + '. Show every outcome';
    if (button.getAttribute('aria-label') === name) return;
    button.setAttribute('aria-label', name);
    const groups = node(this.doc, 'span', 'for-you-counts');
    for (const { count, question, short } of counts) {
      const group = node(this.doc, 'span', 'for-you-count');
      const badge = node(this.doc, 'span', question ? 'for-you-waiting' : 'unread-count', String(count));
      if (question) badge.append(node(this.doc, 'span', 'for-you-question-mark', '?'));
      group.append(badge, node(this.doc, 'span', 'for-you-count-label', short));
      groups.append(group);
    }
    button.replaceChildren(groups, node(this.doc, 'span', 'for-you-scope-arrow', '›'));
  }

  setScopePressed(button, pressed) {
    const value = String(pressed);
    if (button.getAttribute('aria-pressed') !== value) button.setAttribute('aria-pressed', value);
  }

  key(item) {
    return isNotice(item) ? rowId(item)
      : JSON.stringify([item.root_id, item.cover_revision, waitSource(item), item.wait.revision, item.wait.confirmed_ms ?? null, item.wait.snooze?.woke_ms ?? null]);
  }

  repaintDay() {
    const restore = this.holdReadingRow();
    if (this.dayHeadings?.length) {
      this.placeRows([...this.list.children].filter(el => !el.classList.contains('dossier-calendar-heading')));
    }
    for (const row of this.rows.values()) {
      if (!row.item.title_from) continue;
      const link = row.element.querySelector('.agent-card-wait-dossier');
      if (!link) continue;
      link.textContent = attachmentTitle(row.item);
    }
    restore?.();
  }

  drawRow(item, checkTier = askCheckTier(item, (this.now ?? Date.now)())) {
    if (item.action_notice) return this.drawActionNotice(item);
    if (item.wiki_deadline) return this.drawDeadline(item);
    const { doc, reader, nameOf } = this, { wait, release, topic_id: topic } = item;
    const title = attachmentTitle(item) || item.title;
    const place = node(doc, 'span', 'for-you-place');
    const pill = release ? node(doc, 'span', 'for-you-agent for-you-release-badge', `Release ${release.number}`)
      : node(doc, 'span', 'for-you-agent', nameOf(wait.author_id));
    if (wait.outside === true) {
      appendOutside(pill, wait);
    } else if (!release) {
      const color = this.colorOf(wait.author_id);
      if (AGENT_PALETTE.includes(color)) pill.classList.add('agent-' + color);
    }
    const dot = node(doc, 'span', 'for-you-dot');
    dot.setAttribute('aria-hidden', 'true');
    if (AGENT_PALETTE.includes(item.outcome_color)) dot.classList.add('agent-' + item.outcome_color);
    place.append(pill, dot, node(doc, 'span', 'for-you-topic', item.topic_title));
    const target = dossierTarget(item);
    const href = routeHref(target);
    const dossierName = node(doc, 'a', 'agent-card-wait-dossier', title);
    dossierName.href = href;
    const body = wait.ask_context?.body;
    // An edit can replace the question with a folded prefix of the message,
    // including a stored reply quote absent from the reader's context.
    const edited = wait.edited_ms != null;
    const excerpt = (edited && (wait.text.startsWith('> ') || wait.text.startsWith(legacyReplyHeading.trimEnd() + ' > '))) ||
      ((edited || (!wait.options?.length && !wait.go_ahead)) && body && body !== wait.text &&
       body.trim().replace(/\s+/gu, ' ').startsWith(wait.text));
    const preview = !wait.group_chat && askPreview(doc, wait.ask_context, excerpt ? null : wait.text);
    const card = forYouRow(doc, { ...wait, dossier_title: title, text: release ? noticeHeading(item) : preview?.caption ?? wait.text },
      null, place, dossierName, preview && !wait.ask_context.truncated);
    const element = node(doc, 'div', 'for-you-list-row');
    element.dataset.dossier = item.root_id;
    if (release) element.dataset.releaseItem = String(release.item);
    element.append(card);
    if (!release && wait.outside !== true) {
      // Keep fourteen visible characters separate from the ellipsized tail.
      const asker = pill.textContent;
      let length = 0;
      for (const { index } of askerCharacters.segment(asker)) {
        if (length++ < 14) continue;
        pill.textContent = asker.slice(0, index);
        pill.append(node(doc, 'span', 'for-you-agent-tail', asker.slice(index)));
        break;
      }
    }
    const entry = { item, element, result: false, checkTier };
    const currentRow = () => element.isConnected && !entry.result && !entry.superseded && this.rows.get(rowId(item)) === entry;
    const context = { viewer: reader, topicId: topic, nameOf, replyAfterEdit: true,
      current: () => this.available() && currentRow(), otherReply: (_row, opener) => openReply(opener),
      committing: () => () => this.settle(entry, '', 'chip'),
      answering: () => receipt => {
        if (receipt?.status === 'committed') this.settle(entry, '', 'chip');
      },
    };
    const heading = card.querySelector('.agent-card-wait-source');
    if (wait.scheduled) heading.before(scheduledHero(doc, wait.scheduled, (route, anchor) =>
      this.followLink(route, wait.scheduled.source_title, anchor, currentRow).catch(this.notice)));
    if (wait.snooze?.woke_ms) {
      element.classList.add('for-you-woken');
      heading.before(node(doc, 'span', 'ask-snooze-line', wakeWords(wait.snooze)));
    }
    if (Number.isFinite(wait.confirmed_ms)) {
      const confirmed = node(doc, 'span', 'for-you-confirmed', 'Still needed · confirmed ');
      confirmed.append(timeNode(wait.confirmed_ms, doc));
      heading.before(confirmed);
    }
    const opening = preview?.opening ? node(doc, 'strong', 'ask-opening') : null;
    if (opening) {
      fillAskOpening(doc, opening, preview, forYouWords(doc, preview.opening));
      heading.before(opening);
      heading.classList.add('ask-prompt');
    } else if (preview) heading.classList.add(excerpt || !wait.text ? 'ask-opening' : 'ask-prompt');
    const summary = forYouContext(doc, preview?.rest, title);
    if (wait.group_chat) {
      context.chatCard = { heading, hold: value => { entry.checking = value; },
        finish: () => this.settle(entry, '', 'chip') };
    }
    const status = node(doc, 'span', 'cover-answer-status');
    status.setAttribute('role', 'status');
    entry.status = status;
    if (summary) card.append(summary);
    if (!release && wait.message_id && this.readSource) {
      const strip = node(doc, 'div', 'for-you-link-strip for-you-question-resources');
      const links = projectedLinks(doc, wait, heading, opening, summary, preview);
      entry.sourcePreview = { strip, links };
      this.paintResources(entry, links);
      card.append(strip);
    }
    wireCodeWords(heading, { doc });
    if (opening) wireCodeWords(opening, { doc });
    if (opening) heading.hidden = preview.repeated;
    if (summary) wireCodeWords(summary, { doc });
    const host = node(doc, 'div', 'for-you-reply');
    host.tabIndex = -1;
    const openReply = async opener => {
      if (!context.current()) {
        if (this.sheet?.open && !this.current()) this.fence();
        else status.textContent = 'Couldn’t open the reply. Reopen For you and try again.';
        return;
      }
      const session = this.sheetSession;
      if (session && entry.openingReply?.session === session) return;
      const attempt = entry.openingReply = { session };
      if (session?.replyError) { session.replyError = ''; this.paint(); }
      const canOpen = () => this.sheetSession === session && entry.openingReply === attempt &&
        context.current() && !element.hidden;
      const opening = 'Opening reply…';
      const tryAgain = 'Couldn’t open the reply. Tap Reply to try again.';
      status.textContent = opening;
      let failure = '';
      try {
        const opened = await this.reply(item, host, opener, session ? canOpen : undefined);
        if (opened === false || (session && session === this.sheetSession && !host.querySelector('.card-reply-composer:not([hidden])')))
          failure = tryAgain;
      } catch (error) {
        failure = error.message || tryAgain;
      } finally {
        if (entry.openingReply === attempt) {
          entry.openingReply = null;
          if (status.textContent === opening) status.textContent = session === this.sheetSession ? failure : '';
          if (session && session === this.sheetSession && (!currentRow() || (attempt.redraw && failure))) {
            session.replyError = currentRow() ? failure : 'This request changed. Check For you before replying.';
            this.paint();
          }
          if (attempt.redraw) this.refresh(0);
        }
      }
    };
    const actions = node(doc, 'div', 'agent-card-wait-actions');
    Object.assign(entry, { actions, status });
    const owner = snoozeOwner();
    const timerId = wait.kind === 'preview' ? wait.message_id : wait.ask_id;
    const allowSnooze = Boolean(owner && timerId && !release && wait.payload_kind !== 'release');
    if (release || wait.kind === 'preview') {
      const landing = release || wait.payload_kind === 'release';
      const words = landing ? 'OK' : this.accept ? '👍 Accept' : 'Open to accept';
      const button = node(doc, 'button', 'cover-answer cover-accept', words);
      button.onclick = async () => {
        if (!context.current() || button.disabled) return;
        if (!release && !this.accept) return openReply(button);
        button.disabled = true;
        status.textContent = '';
        try {
          const accepted = release
            ? await this.acknowledge(release, entry.operation ??= crypto.randomUUID())
            : await this.accept(item, button);
          if (accepted) this.settle(entry, landing ? 'OK' : 'Accepted');
        }
        catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
      };
      actions.append(button);
    } else {
      const answers = wait.go_ahead && !wait.go_ahead_changed
        ? coverAnswers(doc, wait, context)
        : choiceControls(doc, { ...wait, can_close_stale: false }, { ...context, snooze: allowSnooze });
      if (answers) actions.append(answers);
    }
    const runAction = (button, doneRevision = null) => async () => {
      const done = doneRevision !== null;
      if (!context.current() || button.disabled || entry.checking || (!done && !this.checkAsk)) return;
      const feedback = answerFeedback(doc, wait.ask_id, reader, wait.revision);
      if (feedback && feedback.phase !== 'refused') return;
      const hadFocus = element.contains(doc.activeElement);
      entry.checking = true;
      element.toggleAttribute('data-checking', true);
      button.disabled = true;
      actions.inert = true;
      if (entry.pop) entry.pop.disabled = true;
      status.textContent = '';
      let settled = false;
      try {
        if (!await this.keepRowReply(entry) || !context.current()) return;
        if (done) {
          // Recheck the question and take the reader's current thumb revision.
          // Both revisions fence the write if another device acts in between.
          const source = await this.readSource(wait.ask_id, this.listeners.signal, context.current, true);
          if (!context.current()) return;
          if (source?.revision !== doneRevision || !canFinishAsk(item, source, reader)) {
            this.sourceChanged(wait.ask_id);
            throw Error('This ask changed. Check the updated card.');
          }
          entry.donePosition = [...this.rows.values()].indexOf(entry);
          const result = await this.thumbAsk(wait.ask_id, doneRevision, source.reactions.thumb_revision, true);
          if (!result?.thumbed || !result.answered || !result.changed) {
            this.refresh(0);
            throw Error('Could not confirm this answer. Check the updated card.');
          }
          settled = true;
          await this.settle(entry, `Done · 👍 on ${nameOf(wait.author_id)}'s message · `, 'done', async () => {
            // A later thumb belongs to its own action. Never remove it.
            const undone = await this.thumbAsk(wait.ask_id, doneRevision, result.thumb_revision, false);
            if (undone?.thumbed !== false) throw Error('Could not undo this thumbs-up.');
            this.sourceReads.delete(wait.ask_id);
          });
          if (hadFocus && doc.activeElement === doc.body)
            element.querySelector('.for-you-undo')?.focus({ preventScroll: true });
        } else if (await this.checkAsk(wait.ask_id, entry.checkOperation ??= crypto.randomUUID())) {
          settled = true;
          if (hadFocus && doc.activeElement === doc.body) {
            (this.sheet?.open ? this.sheetTitle : this.frame?.title)?.focus({ preventScroll: true });
          }
          await this.settle(entry, `Asked ${nameOf(wait.author_id)} if it's still needed`);
        }
      } catch (error) {
        if (!done && error?.recorded) entry.checkOperation = null;
        if (element.isConnected) status.textContent = error.message;
        if (!this.readRows.has(rowId(item))) this.refresh(0);
      } finally {
        entry.checking = false;
        element.removeAttribute('data-checking');
        if (!entry.result) {
          delete entry.donePosition;
          const activeFeedback = answerFeedback(doc, wait.ask_id, reader, wait.revision);
          const lockedByAnswer = Boolean(activeFeedback && activeFeedback.phase !== 'refused');
          button.disabled = Boolean(entry.superseded || lockedByAnswer);
          actions.inert = Boolean(entry.superseded);
          if (entry.pop) entry.pop.disabled = false;
          if (!settled && hadFocus && !entry.superseded && !lockedByAnswer && button.isConnected &&
              this.available() && !this.fenced && (doc.activeElement === doc.body || doc.activeElement === button)) {
            button.focus({ preventScroll: true });
          }
        }
      }
    };
    let checkControl = null;
    const dismissOnly = isDismissOnlyChat(wait);
    if (!dismissOnly && checkTier === 'fresh') {
      const corner = node(doc, 'button', 'for-you-check-corner');
      corner.append(glyph('still-needed', doc, 14));
      corner.setAttribute('aria-label', 'Ask if still needed');
      corner.onclick = runAction(corner);
      card.querySelector('.agent-card-wait-meta')?.after(corner);
      entry.corner = corner;
      checkControl = corner;
    }
    let reply = actions.querySelector('.ask-choice-other');
    if (!release && !reply && !wait.group_chat) {
      reply = node(doc, 'button', 'ask-choice-chip', 'Reply…');
      reply.onclick = () => openReply(reply);
      actions.append(reply);
    }
    entry.replyButton = reply;
    let snooze = actions.querySelector('.ask-snooze');
    if (reply && allowSnooze && !snooze) {
      snooze = snoozeChip(doc, timerId, owner, context.current, item.root_id);
      reply.after(snooze);
    }
    if (snooze && wait.can_close_no_response) {
      snooze.after(noResponseChip(doc, wait, owner, context.current));
    }
    if (reply && wait.ask_id && this.thumbAsk) {
      entry.updateDone = source => {
        if (!canFinishAsk(item, source, reader)) {
          entry.doneButton?.remove();
          entry.doneButton = null;
          return;
        }
        if (!entry.doneButton) {
          entry.doneButton = node(doc, 'button', 'ask-choice-chip for-you-done', '✓ Done');
          reply.after(entry.doneButton);
        }
        entry.doneButton.onclick = runAction(entry.doneButton, source.revision);
      };
    }
    if (!dismissOnly && (checkTier === 'outlined' || checkTier === 'yellow')) {
      const classes = checkTier === 'yellow'
        ? 'ask-choice-chip for-you-still-needed for-you-still-needed-aged'
        : 'ask-choice-chip for-you-still-needed';
      const check = node(doc, 'button', classes, 'Still needed?');
      check.onclick = runAction(check);
      if (reply) (snooze ?? reply).after(check);
      else actions.append(check);
      checkControl = check;
      const choiceGroup = check.closest('.ask-choice-group');
      if (choiceGroup) {
        const groupChips = [...choiceGroup.querySelectorAll('button.ask-choice-chip')];
        for (const chip of groupChips) {
          chip.onkeydown = event => {
            event.stopPropagation();
            const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
            if (!direction) return;
            event.preventDefault();
            const enabled = groupChips.filter(each => !each.disabled);
            const cursor = enabled.indexOf(chip);
            if (cursor >= 0) enabled[(cursor + direction + enabled.length) % enabled.length].focus();
          };
        }
      }
    }
    entry.checkControl = checkControl;
    if (wait.ask_id) {
      watchAnswerFeedback(checkControl ?? element, () => {
        const fb = answerFeedback(doc, wait.ask_id, reader, wait.revision);
        // Keep the row available for rollback. A stale list read may
        // replace the node, but cannot reintroduce a sending choice.
        const clearing = instantAnswer(fb) && (fb.phase === 'sending' || fb.phase === 'saved');
        if (entry.clearing !== clearing && !entry.result) {
          const initial = entry.clearing === undefined;
          entry.clearing = clearing;
          element.classList.toggle('for-you-settled', clearing);
          element.inert = clearing;
          if (!initial && currentRow()) {
            if (clearing && element.contains(doc.activeElement))
              (this.sheet?.open ? this.sheetTitle : this.frame?.title)?.focus({ preventScroll: true });
            if (entry.collapsing) this.win.clearTimeout(entry.collapsing);
            entry.collapsing = clearing && !this.motion.matches && this.win.setTimeout(() => {
              entry.collapsing = null;
              if (currentRow()) this.paint();
            }, settleTime);
            this.paint();
          }
        }
        if (fb?.phase === 'saved' && this.showingAnswer(item, fb)) entry.savedAt ??= this.now();
        const answering = Boolean(fb && fb.phase !== 'refused');
        if (snooze) snooze.disabled = Boolean(entry.checking || entry.superseded || answering);
        if (!checkControl) return;
        if (checkControl.classList.contains('for-you-still-needed')) {
          if (answering) checkControl.dataset.result = 'other';
          else delete checkControl.dataset.result;
        }
        checkControl.disabled = Boolean(entry.checking || entry.superseded || answering);
      });
    }
    const footer = node(doc, 'footer', 'for-you-footer');
    const link = node(doc, 'a', 'for-you-dossier');
    link.setAttribute('aria-label', `in ${title}`);
    const cue = node(doc, 'span', 'for-you-dossier-cue', '›');
    cue.setAttribute('aria-hidden', 'true');
    link.append(glyph('dossier', doc, 15), node(doc, 'span', 'for-you-dossier-name', title), cue);
    link.href = href;
    const followDossier = opener => this.followLink(target, title, opener, currentRow).catch(error => this.notice(error));
    link.onclick = dossierName.onclick = event => {
      if (!plainClick(event)) return;
      event.preventDefault();
      return followDossier(event.currentTarget);
    };
    footer.append(link);
    if (!release) {
      footer.append(node(doc, 'span', 'for-you-open-now', 'open now'));
      const popped = node(doc, 'button', 'for-you-popped-out', 'popped out');
      popped.hidden = true;
      popped.setAttribute('aria-label', `popped out · Bring ${title} forward`);
      const raisePoppedOut = async () => {
        if (!context.current() || !this.poppedRow(item)) return;
        try {
          if (this.sheet?.open && !await this.closeSheet()) return;
          if (context.current() && this.poppedRow(item)) this.raisePoppedOut(item);
        } catch (error) {
          this.notice(error);
        }
      };
      popped.onclick = raisePoppedOut;
      entry.poppedOut = popped;
      footer.append(popped);
      card.onclick = event => {
        if (!plainClick(event) || event.defaultPrevented ||
            event.target.closest('a, button, input, textarea, select, [contenteditable]') ||
            doc.defaultView.getSelection()?.toString()) return;
        if (this.poppedRow(item)) return raisePoppedOut();
        if (this.openRow(item)) return followDossier(link);
      };
      if (this.popOut) {
        const pop = node(doc, 'button', 'for-you-pop', '⧉');
        pop.setAttribute('aria-description', 'You can also drag the header');
        pop.setAttribute('aria-label', 'Pop out message');
        pop.onclick = () => {
          if (!context.current() || pop.disabled || entry.checking) return;
          pop.disabled = true;
          status.textContent = '';
          this.peel(entry, { opener: pop })
            .catch(error => { if (element.isConnected) status.textContent = error.message; })
            .finally(() => { pop.disabled = false; });
        };
        entry.pop = pop;
        footer.append(pop);
      }
      if (!wait.ask_id) {
        const dismiss = node(doc, 'button', 'for-you-dismiss', '✕');
        dismiss.setAttribute('aria-label', 'Hide this dossier until its cover changes');
        dismiss.onclick = () => {
          if (context.current()) return this.settle(entry, '', 'dismissal');
        };
        footer.append(dismiss);
      }
    }
    card.append(actions, status, host, footer);
    return entry;
  }

  drawActionNotice(item) {
    const result = item.action_notice, id = rowId(item);
    const element = node(this.doc, 'div', 'for-you-list-row for-you-action-notice');
    element.dataset.noticeId = id;
    const target = noticeTarget(result);
    const link = node(this.doc, 'a', 'upcoming-place', item.wait.text);
    link.href = routeHref(target);
    const status = node(this.doc, 'span', 'cover-answer-status');
    status.setAttribute('role', 'status');
    element.append(link, status);
    const entry = { item, element, status, result: false, checkTier: null };
    const current = () => this.available() && !this.fenced && this.rows.get(id) === entry && element.isConnected;
    link.onclick = async event => {
      if (!plainClick(event)) return;
      event.preventDefault();
      if (!current() || entry.opening) return;
      entry.opening = true;
      const session = this.sheetSession;
      status.textContent = '';
      try {
        await this.sendUpcoming('seen', result, current);
        // The acknowledgement itself can remove this row before navigation.
        // A person may also have closed the sheet while the write was in flight.
        if (session === this.sheetSession && (!this.phone.matches || this.sheet?.open)) {
          await this.followLink(target, result.text, link, () => true);
        }
        if (this.available() && !this.fenced) this.refresh(0);
      } catch (error) {
        if (current()) status.textContent = error.message;
      } finally { entry.opening = false; }
    };
    return entry;
  }

  drawDeadline(item) {
    const { doc } = this;
    const deadline = item.wiki_deadline;
    const id = rowId(item);
    const element = node(doc, 'div', 'for-you-list-row for-you-deadline');
    element.dataset.noticeId = id;
    const target = deadline.wiki_id
      ? { kind: 'topic', id: item.topic_id, act: 'wiki-page', choice: `${deadline.wiki_id}:${deadline.page_id}` }
      : { kind: 'topic', id: item.topic_id, act: 'wiki-deadline-fact', choice: deadline.fact_id };
    const link = node(doc, 'a', 'cover-answer', 'Open');
    link.href = routeHref(target);
    const place = node(doc, 'span', 'for-you-place');
    place.append(node(doc, 'span', 'for-you-agent for-you-release-badge', 'Comment deadline'),
      node(doc, 'span', 'for-you-topic', item.title));
    const card = forYouRow(doc, { kind: 'release', text: noticeHeading(item) }, null, place);
    const words = deadline.words?.trim();
    if (words) card.append(node(doc, 'p', 'for-you-context for-you-deadline-words', words));
    const actions = node(doc, 'div', 'agent-card-wait-actions');
    const thumb = node(doc, 'button', 'cover-answer cover-accept', '👍');
    thumb.setAttribute('aria-label', 'Acknowledge comment deadline');
    const status = node(doc, 'span', 'cover-answer-status');
    status.setAttribute('role', 'status');
    const entry = { item, element, actions, status, result: false, checkTier: null };
    const currentRow = () => element.isConnected && !entry.result && !entry.superseded && this.rows.get(id) === entry;
    const current = () => this.available() && !this.fenced && currentRow();
    link.onclick = event => {
      if (!plainClick(event)) return;
      event.preventDefault();
      return this.followLink(target, item.title, link, currentRow).catch(error => this.notice(error));
    };
    thumb.onclick = async () => {
      if (!current() || thumb.disabled) return;
      thumb.disabled = true;
      status.textContent = '';
      try {
        await this.acknowledgeDeadline(deadline.id, deadlineTimeZone, entry.operation ??= crypto.randomUUID());
        await this.settle(entry, 'Acknowledged');
      } catch (error) {
        status.textContent = error.message;
      } finally {
        thumb.disabled = false;
      }
    };
    actions.append(link, thumb);
    card.append(actions, status);
    element.append(card);
    return entry;
  }

  async peel(entry, { point = null, opener = null } = {}) {
    const { item, element } = entry;
    if (this.phone.matches || !this.available() || !element.isConnected || entry.result || entry.checking ||
        entry.superseded || this.poppedRow(item) || !this.popOut) return false;
    const rect = element.getBoundingClientRect();
    const fromPanel = this.frame && !this.frame.panel.hidden ? this.frame.panel.getBoundingClientRect() : null;
    return this.popOut(item, { point, rect, fromPanel, opener: opener ?? element });
  }

  startTear(event) {
    this.suppressTearClick = false;
    if (this.tear || !this.popOut || this.phone.matches || event.button !== 0 || event.pointerType === 'touch' || !this.available()) return;
    const meta = event.target.closest('.agent-card-wait-meta');
    if (!meta || !this.list?.contains(meta) || event.target.closest('a, button, input, textarea, [contenteditable]')) return;
    const rowElement = meta.closest('.for-you-list-row');
    const entry = rowElement && this.rows.get(rowElement.dataset.dossier);
    if (!entry || isNotice(entry.item) || this.openRow(entry.item) || this.poppedRow(entry.item) ||
        entry.element !== rowElement || entry.result || entry.checking || entry.superseded || rowElement.hidden) return;
    const box = rowElement.getBoundingClientRect();
    this.tear = {
      pointerId: event.pointerId,
      entry,
      row: rowElement,
      startX: event.clientX,
      startY: event.clientY,
      grabX: event.clientX - box.left,
      grabY: event.clientY - box.top,
      width: box.width,
      active: false,
      out: false,
      ghost: null,
    };
    event.preventDefault();
  }

  moveTear(event) {
    const tear = this.tear;
    if (!tear || tear.pointerId !== event.pointerId) return;
    if (!this.available() || !tear.row.isConnected || tear.entry.result || tear.entry.checking || tear.entry.superseded ||
        !this.frame || this.frame.panel.hidden) {
      this.cancelTear();
      return;
    }
    const dx = event.clientX - tear.startX, dy = event.clientY - tear.startY;
    if (!tear.active) {
      if (Math.hypot(dx, dy) <= 6) return;
      tear.active = true;
      this.menu?.close(false);
      this.win.getSelection()?.removeAllRanges();
      const ghost = tear.row.cloneNode(true);
      ghost.className = 'for-you-drag-ghost';
      ghost.removeAttribute('data-dossier');
      ghost.setAttribute('aria-hidden', 'true');
      for (const descendant of ghost.querySelectorAll('[id]')) descendant.removeAttribute('id');
      ghost.style.width = `${Math.round(tear.width)}px`;
      this.layer.append(ghost);
      tear.ghost = ghost;
      tear.row.classList.add('for-you-tearing');
      if (this.layer.setPointerCapture) {
        try {
          this.layer.setPointerCapture(event.pointerId);
          tear.captured = true;
        } catch {}
      }
    }
    const point = tearPoint(event, tear);
    tear.out = outsideTearBounds(this.frame.panel.getBoundingClientRect(), point, 6);
    tear.ghost.toggleAttribute('data-out', tear.out);
    moveTearGhost(this.layer, tear.ghost, point);
    event.preventDefault();
  }

  cancelTear() {
    const tear = this.tear;
    if (!tear) return;
    this.tear = null;
    if (tear.captured) {
      try { this.layer.releasePointerCapture?.(tear.pointerId); } catch {}
    }
    tear.ghost?.remove();
    tear.row.classList.remove('for-you-tearing');
  }

  endTear(event) {
    const tear = this.tear;
    if (!tear || tear.pointerId !== event.pointerId) return;
    const { active, out, entry } = tear;
    this.cancelTear();
    if (!active) return;
    this.suppressTearClick = true;
    this.win.setTimeout(() => { this.suppressTearClick = false; }, 0);
    if (out && event.type === 'pointerup') {
      Promise.resolve(this.peel(entry, {
        point: tearPoint(event, tear),
      })).catch(error => {
        if (entry.status && entry.element.isConnected) entry.status.textContent = error.message;
        else this.notice?.(error);
      });
    }
  }

  async settle(row, words, receipt = 'row', undo = null) {
    const dismissing = receipt === 'dismissal';
    const current = () => row.element.isConnected && !row.result && !this.fenced &&
      (!dismissing || this.available() && !row.superseded && this.rows.get(rowId(row.item)) === row);
    if (!current()) return;
    try {
      if (!await this.keepRowReply(row)) return;
    } catch (error) {
      this.notice(error);
      return;
    }
    if (!current()) return;
    row.result = true;
    if (this.emptyArmed) this.emptySince = row.savedAt ?? this.now();
    if (dismissing) {
      this.dismissed.set(row.item.root_id, row.item.cover_revision);
      // A read started without this dismissal cannot restore its row or count.
      ++this.serial;
    }
    if (!isNotice(row.item) && this.readRows.has(rowId(row.item))) this.count = Math.max(0, this.count - 1);
    if (row.item.wiki_deadline) {
      this.deadlineCount = Math.max(0, this.deadlineCount - 1);
      this.syncHeaderItems();
    }
    const focus = row.element.contains(this.doc.activeElement);
    let undoButton;
    if (receipt !== 'chip') {
      const status = node(this.doc, 'p', 'for-you-result', undo ? words : words ? `✓ ${words}` : '');
      if (undo) {
        undoButton = node(this.doc, 'button', 'quiet for-you-undo', 'Undo');
        status.append(undoButton);
      }
      status.setAttribute('role', 'status');
      row.element.replaceChildren(status);
    }
    if (focus) (undoButton ?? (this.sheet?.open ? this.sheetTitle : this.frame?.title))?.focus({ preventScroll: true });
    this.paint();
    if (dismissing) this.dismissalChanged?.(row.item);
    const collapse = () => {
      row.element.classList.add('for-you-settled');
      this.win.setTimeout(() => {
        const id = rowId(row.item);
        if (this.rows.get(id) === row) this.rows.delete(id);
        row.element.remove();
        if (!this.listeners.signal.aborted) this.paint();
        this.refresh(0);
      }, this.motion.matches ? 0 : settleTime);
    };
    if (!undo) {
      this.win.setTimeout(collapse, receipt === 'row' ? 650 : 0);
      return;
    }
    let timeout = this.win.setTimeout(collapse, DOSSIER_UNDO_MS);
    undoButton.onclick = async () => {
      if (undoButton.disabled || !row.element.isConnected || this.fenced || !this.available() ||
          row.element.classList.contains('for-you-settled') ||
          this.rows.get(rowId(row.item)) !== row) return;
      this.win.clearTimeout(timeout);
      const focused = this.doc.activeElement === undoButton;
      undoButton.disabled = true;
      try {
        await undo();
        if (focused && this.doc.activeElement === this.doc.body)
          (this.sheet?.open ? this.sheetTitle : this.frame?.title)?.focus({ preventScroll: true });
        // Keep this slot until a fresh list replaces it. Collapsing first
        // would anchor the pointer to the next card and scroll past this one.
        // A direct reply since Done leaves no wait to restore.
        row.restoring = true;
        undoButton.parentElement.textContent = 'Thumb removed';
        ++this.serial;
        this.refresh(0);
      } catch (error) {
        if (!row.element.isConnected) return;
        this.notice(error);
        undoButton.disabled = false;
        timeout = this.win.setTimeout(collapse, DOSSIER_UNDO_MS);
      }
    };
  }

  showPhoneOutcome() {
    const topicScope = this.answerTopic();
    if (this.scope) this.scope.everywhere = true;
    if (this.everywhere) {
      this.everywhere = false;
      this.resetPages();
    } else if (topicScope && (this.answerCount || this.topic?.answers)) this.refresh(0);
    this.paint();
  }

  more(anchor) {
    const inTopic = this.scope && !this.scope.everywhere;
    const items = this.sheet?.open
      ? [{ label: 'Show this topic', glyph: 'feed', disabled: inTopic, act: () => this.openTopic(this.chip) },
        { label: 'Show this outcome', glyph: 'all', disabled: !inTopic && !this.everywhere, act: () => this.showPhoneOutcome() }]
      : [{ label: 'Snap back', glyph: 'down', disabled: this.docked, act: () => { this.docked = true; this.place(); } }];
    this.menu = openMessageMenu({ anchor, label: 'For you', selectRow: false, items });
  }

  async close() {
    for (const row of this.rows.values()) {
      if (!await this.keepRowReply(row)) return false;
    }
    for (const row of this.answers.values()) {
      if (this.keepAnswerReply && !await this.keepAnswerReply(row.item)) return false;
    }
    this.finishWindow();
    return true;
  }

  finishWindow() {
    this.closed = new Set([...this.rows.values()].filter(row => !row.result).map(row => this.key(row.item)));
    for (const id of this.checkingRows.keys()) this.closed.add(id);
    for (const row of this.answers.values()) this.closed.add(answerKey(row.item));
    this.hideWindow();
    this.finishScope(true);
    this.finishOutcome(true);
  }

  hideWindow() {
    this.comingFocus = null;
    this.resetEmpty();
    this.arrivals?.stop();
    this.cancelTear();
    this.menu?.close(false);
    if (this.frame) this.frame.panel.hidden = true;
    this.sourceViewport = null;
    this.changed();
  }

  fence() {
    this.fenced = true;
    this.snoozed = null;
    this.upcomingTicket = null;
    this.win?.clearTimeout?.(this.upcomingTimer);
    this.hasActionNotices = false;
    this.hasLocalActionNotices = false;
    if (this.snoozedSection) paintSnoozed(this.snoozedSection, null);
    this.syncHeaderItems();
    this.answers.clear();
    this.answerCount = 0;
    this.answerCursor = null;
    this.refreshAtDeadline();
    this.arrivals?.reset();
    ++this.serial;
    this.win?.clearTimeout?.(this.ageTimer);
    this.ageTimer = null;
    this.thumbAnswers.clear();
    this.sourceChanged(null);
    this.finishScope();
    this.finishOutcome();
    this.hideSheet();
    if (this.phone.matches) this.phoneAvailabilityChanged?.();
    this.hideWindow();
  }

  dispose() {
    this.comingFocus = null;
    this.win?.clearTimeout?.(this.upcomingTimer);
    this.arrivals?.dispose();
    this.cancelTear();
    this.listeners.abort();
    this.win.cancelAnimationFrame(this.sourceFrame);
    this.win.clearTimeout(this.sourceTimer);
    this.finishScope();
    this.finishOutcome();
    this.stop?.();
    this.stopSourceChanges?.();
    this.win.clearTimeout(this.refreshTimer);
    this.refreshAtDeadline();
    this.cancelEmptyTimer();
    this.win.clearTimeout(this.ageTimer);
    if (this.placement) this.win.cancelAnimationFrame(this.placement);
    this.sizes?.disconnect();
    this.releaseRailStep?.();
    this.stopOutsideSheet?.();
    this.menu?.close(false);
    this.frame?.panel.remove();
    this.sheetResize?.reset();
    this.sheet?.remove();
    this.thumbAnswers.clear();
    this.sourceReads.clear();
    this.rows.clear();
  }
}
