import { answerFeedback, watchAnswerFeedback } from './answer-feedback.mjs';
import { choiceControls, hasChoiceOptions } from './ask-choice-controls.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { linkNode } from './links.mjs';
import { literalWords, withoutInlineEmphasis } from './message-format.mjs';
import { cardText, cardAttribute } from './team-card-fields.js';
import { arrange, topicTarget } from './topic-navigation.mjs';
import { shownTime } from './times.mjs';
import { cardDisclosure } from './team-agent-disclosure.js';

const MAX_BATCH = 32;
const MAX_AGE = 60_000;
const VISIBLE_LATEST = 5;
const MAX_LATEST = 10;

function latestAge(sent, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - sent) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.floor(minutes / 1440);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

function element(doc, tag, classes, words = '') {
  const node = doc.createElement(tag);
  node.className = classes;
  node.textContent = words;
  return node;
}

function latestTime(doc, sent, classes = '') {
  const time = element(doc, 'time', classes, latestAge(sent));
  time.dateTime = new Date(sent).toISOString();
  time.dataset.agentCardLatestTime = String(sent);
  return time;
}

function button(doc, classes, words, act) {
  const node = element(doc, 'button', classes, words);
  node.type = 'button';
  node.onclick = () => act(node);
  return node;
}

function messageLink(doc, row, classes, words, question = false) {
  const route = { ...topicTarget(row.topic_id, row.message_id), land: question ? 'question' : true };
  const link = linkNode(doc, words, { route, written: true });
  link.className = classes;
  return link;
}

export class TeamCardMessages {
  constructor({ doc, host, workspace, reader, read, visible, options }) {
    Object.assign(this, { doc, host, workspace, reader, read, visible, options });
    this.win = doc.defaultView;
    this.entries = new Map();
    this.cache = new Map();
  }

  mount(page, row) {
    const host = element(this.doc, 'div', 'agent-card-messages');
    host.hidden = true;
    const entry = { page, row, host, moreLatest: this.entries.get(row.actor_id)?.moreLatest ?? false };
    this.entries.set(row.actor_id, entry);
    this.paint(entry, this.cache.get(row.actor_id)?.value);
    return host;
  }

  retain(grid) {
    for (const [actor, entry] of this.entries) {
      if (grid.contains(entry.host)) continue;
      this.entries.delete(actor);
      this.cache.delete(actor);
    }
  }

  current() {
    return !this.disposed && this.options.current();
  }

  schedule() {
    if (!this.current() || this.frame != null || this.reading || this.doc.visibilityState !== 'visible') return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = null;
      void this.load();
    });
  }

  invalidate(actor) {
    const cached = this.cache.get(actor);
    if (cached) this.cache.set(actor, { value: cached.value });
    this.schedule();
  }

  async load() {
    if (!this.current() || this.doc.visibilityState !== 'visible' || !this.host.getClientRects().length) return;
    const now = Date.now();
    for (const { host } of this.entries.values()) {
      for (const time of host.querySelectorAll('[data-agent-card-latest-time]'))
        cardText(time, latestAge(Number(time.dataset.agentCardLatestTime), now));
    }
    const ids = [...this.visible].filter(id => this.entries.get(id)?.host.isConnected &&
      now - (this.cache.get(id)?.started ?? -Infinity) >= MAX_AGE).slice(0, MAX_BATCH);
    if (!ids.length) return;
    const requested = new Map();
    for (const id of ids) {
      const reading = { value: this.cache.get(id)?.value, started: now };
      this.cache.set(id, reading);
      requested.set(id, reading);
    }
    this.reading = true;
    try {
      const { items } = await this.read('workspace_team_card_messages', {
        workspace_id: this.workspace, actor_ids: ids, allow_missing: true, include_overflow: true, limit: MAX_LATEST,
        ...(this.options.topicId && { topic_id: this.options.topicId }),
      });
      if (!this.current()) return;
      const rows = new Map(items.map(item => [item.actor_id, item]));
      for (const [actor, reading] of requested) {
        if (this.cache.get(actor) !== reading) continue;
        reading.value = rows.get(actor);
        const entry = this.entries.get(actor);
        if (entry?.host.isConnected) this.paint(entry, reading.value);
      }
    } catch {
      // The next visibility interval can retry skipped or unavailable reads.
    } finally {
      this.reading = false;
      this.schedule();
    }
  }

  focusTarget(host, previous) {
    if (!host) return null;
    const key = previous.dataset.agentCardFocus;
    const exact = [...host.querySelectorAll('[data-agent-card-focus]')]
      .find(node => node.dataset.agentCardFocus === key && !node.disabled && !node.hidden);
    const askId = previous.closest('[data-agent-card-ask]')?.dataset.agentCardAsk;
    const sameAsk = askId && [...host.querySelectorAll('[data-agent-card-ask]')]
      .find(node => node.dataset.agentCardAsk === askId);
    return exact || sameAsk?.querySelector('a') || host.querySelector('h3[tabindex]');
  }

  paint(entry, value) {
    const { doc } = this;
    const { page, row, host } = entry;
    const asksKey = JSON.stringify([value?.asks_you, value?.more_for_you]);
    const latestKey = JSON.stringify(value?.latest);
    if (asksKey === entry.asksKey && latestKey === entry.latestKey) return;
    const active = doc.activeElement;
    const focused = host.contains(active);
    if (entry.asksKey !== asksKey) {
      entry.asksKey = asksKey;
      entry.asks = this.paintAsks(entry, value);
    }
    if (entry.latestKey !== latestKey) {
      entry.latestKey = latestKey;
      entry.latest = value?.latest && this.paintLatest(entry, value.latest);
    }
    const sections = [entry.asks, entry.latest].filter(Boolean);
    arrange(host, sections, sections.find(section => section.contains(doc.activeElement)));
    if (host.hidden !== !sections.length) host.hidden = !sections.length;
    if (focused && !host.contains(doc.activeElement)) {
      (this.focusTarget(host, active) || page.buttons.get(row.actor_id)?.get('agent'))?.focus({ preventScroll: true });
    } else {
      const oldWaits = active?.closest('.agent-card-waits');
      if (oldWaits && oldWaits === host.nextElementSibling && !oldWaits.getClientRects().length) {
        host.querySelector('[data-agent-card-asks] h3')?.focus({ preventScroll: true });
      }
    }
  }

  paintAsks(entry, value) {
    const { doc, options, reader } = this;
    const { row, host } = entry;
    const connected = () => this.current() && host.isConnected;
    const cardNow = () => this.invalidate(row.actor_id);
    if (value?.asks_you?.count) {
      let asks = entry.asks;
      if (!asks) {
        asks = element(doc, 'section', 'agent-card-message-section');
        asks.setAttribute('aria-label', 'Asks you');
        asks.dataset.agentCardAsks = '';
        entry.askHeading = element(doc, 'h3', 'agent-card-label');
        entry.askHeading.tabIndex = -1;
        asks.append(entry.askHeading);
        entry.askSummary = cardDisclosure(asks, 'asks', 'Asks you', entry.askHeading);
        entry.askRows = new Map();
      }
      cardText(entry.askHeading, `Asks you · ${value.asks_you.count}`);
      const children = [entry.askHeading.parentNode];
      const rows = new Map();
      for (const item of value.asks_you.items) {
        const { wait } = item;
        if (wait.actor_id !== reader) continue;
        const key = JSON.stringify(item);
        const previous = entry.askRows.get(key);
        if (previous) {
          children.push(previous);
          rows.set(key, previous);
          continue;
        }
        const article = element(doc, 'article', 'agent-card-ask');
        article.dataset.agentCardAsk = wait.ask_id;
        const meta = element(doc, 'p', 'agent-card-message-meta');
        const where = messageLink(doc, item, '', item.topic_title, true);
        where.dataset.agentCardFocus = 'ask:' + wait.ask_id;
        meta.append('in ', where, ' · ', shownTime(item.sent_ms));
        const words = element(doc, 'p', 'agent-card-ask-words');
        const title = hasChoiceOptions(wait) ? withoutInlineEmphasis(wait.text) : wait.text;
        literalWords(words, title, wait.revision, { inlineCode: true });
        const actions = element(doc, 'div', 'agent-card-ask-actions');
        // An overflow count or new Latest message does not invalidate
        // actions on a still-mounted question.
        const current = () => connected() && asks.contains(article);
        const reply = (_row, opener) => {
          if (current()) return options.reply(item, opener, cardNow);
        };
        const context = {
          viewer: reader, topicId: item.topic_id, current, replyAfterEdit: true,
          otherReply: reply, committing: () => cardNow,
          answering: () => receipt => { if (receipt?.status === 'committed') cardNow(); },
        };
        const controls = wait.go_ahead && !wait.go_ahead_changed ? coverAnswers(doc, wait, context)
          : choiceControls(doc, { ...wait, can_close_stale: false }, context);
        if (controls) actions.append(controls);
        if (!controls?.querySelector('.ask-choice-other')) {
          actions.append(button(doc, 'ask-choice-chip ask-choice-other', 'Reply…', opener => reply(wait, opener)));
        }
        for (const [ordinal, control] of [...actions.querySelectorAll('button')].entries()) {
          const action = control.classList.contains('ask-choice-other') ? 'reply' : control.dataset.answer ?? ordinal;
          control.dataset.agentCardFocus = `ask:${wait.ask_id}:${action}`;
        }
        article.append(meta, words, actions);
        children.push(article);
        rows.set(key, article);
      }
      entry.askRows = rows;
      const more = value.more_for_you ?? value.asks_you.count - value.asks_you.items.length;
      if (more > 0) {
        if (!entry.askMore) {
          entry.askMore = button(doc, 'agent-card-message-more', '', opener => {
            if (connected()) return options.openForYou(opener);
          });
          entry.askMore.dataset.agentCardFocus = 'asks-more';
        }
        cardText(entry.askMore, `+${more} more in For you ›`);
        children.push(entry.askMore);
      }
      const newest = value.asks_you.items[0];
      cardText(entry.askSummary, newest ? `newest ${shownTime(newest.sent_ms)}` : 'No recent asks');
      children.push(entry.askSummary);
      arrange(asks, children, children.find(child => child.contains(doc.activeElement)));

      // For you can answer the same Ask while this card stays open. Request
      // fresh rows once the shared receipt has displayed its saved cue.
      let settled = false;
      watchAnswerFeedback(host, () => {
        if (settled || !connected()) return;
        settled = value.asks_you.items.some(({ wait }) => {
          const feedback = answerFeedback(doc, wait.ask_id, reader, wait.revision);
          return feedback?.phase === 'saved' && !feedback.showingSaved;
        });
        if (settled) cardNow();
      });
      return asks;
    }
    entry.askRows = null;
    if (host.dataset.answerFeedback === '') delete host.dataset.answerFeedback;
    return null;
  }

  paintLatest(entry, items) {
    const { doc } = this;
    let latest = entry.latest;
    if (!latest) {
      latest = element(doc, 'section', 'agent-card-message-section');
      latest.setAttribute('aria-label', 'Latest');
      const heading = element(doc, 'h3', 'agent-card-label', 'Latest');
      heading.tabIndex = -1;
      latest.append(heading);
      entry.summary = cardDisclosure(latest, 'latest', 'Latest', heading);
      entry.heading = heading.parentNode;
      entry.links = new Map();
      entry.more = button(doc, 'agent-card-message-more', '', () => {
        entry.moreLatest = !entry.moreLatest;
        this.paintMore(entry);
      });
      entry.more.dataset.agentCardFocus = 'latest-more';
    }
    const links = new Map();
    for (const item of items.slice(0, MAX_LATEST)) {
      const key = item.message_id;
      let row = entry.links.get(key);
      if (!row || row.topic !== item.topic_id) {
        const link = messageLink(doc, item, 'agent-card-latest-message');
        link.dataset.agentCardFocus = 'latest:' + key;
        const meta = element(doc, 'span', 'agent-card-message-meta');
        const title = doc.createTextNode('');
        const excerpt = element(doc, 'span', 'agent-card-latest-words');
        meta.append(title);
        link.append(meta, excerpt);
        row = { link, meta, title, excerpt, topic: item.topic_id };
      }
      if (row.sent !== item.sent_ms) {
        row.time?.remove();
        row.sent = item.sent_ms;
        row.time = latestTime(doc, row.sent, 'agent-card-latest-time');
        row.meta.prepend(row.time);
      }
      const title = ' · ' + item.topic_title;
      if (row.title.data !== title) row.title.data = title;
      cardText(row.excerpt, item.excerpt);
      links.set(key, row);
    }
    entry.links = links;
    const children = [entry.heading, ...[...links.values()].map(row => row.link)];
    if (links.size > VISIBLE_LATEST) children.push(entry.more);
    // Hiding the fifth focused link can synchronously blur it. Keep the
    // original target so More can take focus before the outer fallback.
    const active = doc.activeElement;
    this.paintMore(entry);
    const newest = items[0];
    if (newest) {
      if (entry.summarySent !== newest.sent_ms) entry.summary.replaceChildren('newest ', latestTime(doc, newest.sent_ms));
    } else {
      cardText(entry.summary, 'No recent messages');
      children.push(entry.empty ??= element(doc, 'p', 'agent-card-empty', 'No recent messages'));
    }
    entry.summarySent = newest?.sent_ms;
    children.push(entry.summary);
    arrange(latest, children, children.find(child => child.contains(active)));
    if (active?.hidden && latest.contains(active)) entry.more.focus({ preventScroll: true });
    return latest;
  }

  paintMore({ links, more, moreLatest }) {
    cardText(more, moreLatest ? 'Less ‹' : 'More ›');
    cardAttribute(more, 'aria-expanded', moreLatest);
    let index = 0;
    for (const { link } of links.values()) {
      const hidden = index++ >= VISIBLE_LATEST && !moreLatest;
      if (link.hidden !== hidden) link.hidden = hidden;
    }
  }

  dispose() {
    this.disposed = true;
    if (this.frame != null) this.win.cancelAnimationFrame(this.frame);
    this.entries.clear();
    this.cache.clear();
  }
}
