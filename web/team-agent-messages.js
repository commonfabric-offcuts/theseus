import { answerFeedback, watchAnswerFeedback } from './answer-feedback.mjs';
import { choiceControls, hasChoiceOptions } from './ask-choice-controls.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { linkNode } from './links.mjs';
import { withoutInlineEmphasis } from './message-format.mjs';
import { topicTarget } from './topic-navigation.mjs';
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
        time.textContent = latestAge(Number(time.dataset.agentCardLatestTime), now);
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
      .find(node => node.dataset.agentCardFocus === key && !node.disabled);
    const askId = previous.closest('[data-agent-card-ask]')?.dataset.agentCardAsk;
    const sameAsk = askId && [...host.querySelectorAll('[data-agent-card-ask]')]
      .find(node => node.dataset.agentCardAsk === askId);
    return exact || sameAsk?.querySelector('a') || host.querySelector('h3[tabindex]');
  }

  paint(entry, value) {
    const { doc, options, reader } = this;
    const { page, row, host } = entry;
    const key = JSON.stringify(value ?? null);
    if (key === entry.key) return;
    entry.key = key;
    const active = doc.activeElement;
    const focused = host.contains(active);
    const current = () => this.current() && host.isConnected && entry.key === key;
    const cardNow = () => this.invalidate(row.actor_id);
    const sections = [];
    if (value?.asks_you?.count) {
      const asks = element(doc, 'section', 'agent-card-message-section');
      asks.setAttribute('aria-label', 'Asks you');
      asks.dataset.agentCardAsks = '';
      const heading = element(doc, 'h3', 'agent-card-label', `Asks you · ${value.asks_you.count}`);
      heading.tabIndex = -1;
      asks.append(heading);
      for (const item of value.asks_you.items) {
        const { wait } = item;
        if (wait.actor_id !== reader) continue;
        const article = element(doc, 'article', 'agent-card-ask');
        article.dataset.agentCardAsk = wait.ask_id;
        const meta = element(doc, 'p', 'agent-card-message-meta');
        const where = messageLink(doc, item, '', item.topic_title, true);
        where.dataset.agentCardFocus = 'ask:' + wait.ask_id;
        meta.append('in ', where, ' · ', shownTime(item.sent_ms));
        const words = element(doc, 'p', 'agent-card-ask-words',
          hasChoiceOptions(wait) ? withoutInlineEmphasis(wait.text) : wait.text);
        const actions = element(doc, 'div', 'agent-card-ask-actions');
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
        asks.append(article);
      }
      const more = value.more_for_you ?? value.asks_you.count - value.asks_you.items.length;
      if (more > 0) {
        const link = button(doc, 'agent-card-message-more', `+${more} more in For you ›`, opener => {
          if (current()) return options.openForYou(opener);
        });
        link.dataset.agentCardFocus = 'asks-more';
        asks.append(link);
      }
      const summary = cardDisclosure(asks, 'asks', 'Asks you', heading);
      const newest = value.asks_you.items[0];
      summary.textContent = newest ? `newest ${shownTime(newest.sent_ms)}` : 'No recent asks';
      sections.push(asks);

      // For you can answer the same Ask while this card stays open. Request
      // fresh rows once the shared receipt has displayed its saved cue.
      let settled = false;
      watchAnswerFeedback(host, () => {
        if (settled || !current()) return;
        settled = value.asks_you.items.some(({ wait }) => {
          const feedback = answerFeedback(doc, wait.ask_id, reader, wait.revision);
          return feedback?.phase === 'saved' && !feedback.showingSaved;
        });
        if (settled) cardNow();
      });
    } else if (host.dataset.answerFeedback === '') delete host.dataset.answerFeedback;

    if (value?.latest) {
      const latest = element(doc, 'section', 'agent-card-message-section');
      latest.setAttribute('aria-label', 'Latest');
      const heading = element(doc, 'h3', 'agent-card-label', 'Latest');
      heading.tabIndex = -1;
      latest.append(heading);
      const extra = [];
      for (const [index, item] of value.latest.slice(0, MAX_LATEST).entries()) {
        const link = messageLink(doc, item, 'agent-card-latest-message');
        link.dataset.agentCardFocus = 'latest:' + item.message_id;
        const meta = element(doc, 'span', 'agent-card-message-meta');
        meta.append(latestTime(doc, item.sent_ms, 'agent-card-latest-time'), ' · ', item.topic_title);
        link.append(meta, element(doc, 'span', 'agent-card-latest-words', item.excerpt));
        if (index >= VISIBLE_LATEST) extra.push(link);
        latest.append(link);
      }
      if (extra.length) {
        const paintMore = () => {
          more.textContent = entry.moreLatest ? 'Less ‹' : 'More ›';
          more.setAttribute('aria-expanded', String(entry.moreLatest));
          for (const link of extra) link.hidden = !entry.moreLatest;
        };
        const more = button(doc, 'agent-card-message-more', '', () => {
          entry.moreLatest = !entry.moreLatest;
          paintMore();
        });
        more.dataset.agentCardFocus = 'latest-more';
        latest.append(more);
        paintMore();
      }
      const summary = cardDisclosure(latest, 'latest', 'Latest', heading);
      const newest = value.latest[0];
      if (newest) summary.append('newest ', latestTime(doc, newest.sent_ms));
      else {
        summary.textContent = 'No recent messages';
        latest.append(element(doc, 'p', 'agent-card-empty', 'No recent messages'));
      }
      sections.push(latest);
    }
    host.replaceChildren(...sections);
    host.hidden = !sections.length;
    if (focused) {
      (this.focusTarget(host, active) || page.buttons.get(row.actor_id)?.get('agent'))?.focus({ preventScroll: true });
    } else {
      const oldWaits = active?.closest('.agent-card-waits');
      if (oldWaits && oldWaits === host.nextElementSibling && !oldWaits.getClientRects().length) {
        host.querySelector('[data-agent-card-asks] h3')?.focus({ preventScroll: true });
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.frame != null) this.win.cancelAnimationFrame(this.frame);
    this.entries.clear();
    this.cache.clear();
  }
}
