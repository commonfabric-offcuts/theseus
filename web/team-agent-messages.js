import { answerFeedback, watchAnswerFeedback } from './answer-feedback.mjs';
import { choiceControls } from './ask-choice-controls.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';
import { shownTime } from './times.mjs';

const MAX_BATCH = 32;
const MAX_AGE = 60_000;

function element(doc, tag, classes, words = '') {
  const node = doc.createElement(tag);
  node.className = classes;
  node.textContent = words;
  return node;
}

function button(doc, classes, words, act) {
  const node = element(doc, 'button', classes, words);
  node.type = 'button';
  node.onclick = () => act(node);
  return node;
}

function messageLink(doc, row, classes, words, question = false) {
  const link = element(doc, 'a', classes, words);
  const target = topicTarget(row.topic_id, row.message_id);
  if (question) target.land = 'question';
  link.href = routeHref(target);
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
    const entry = { page, row, host };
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
        workspace_id: this.workspace, actor_ids: ids, allow_missing: true,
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

  paint(entry, value) {
    const { doc, options, reader } = this;
    const { page, row, host } = entry;
    const key = JSON.stringify(value ?? null);
    if (key === entry.key) return;
    entry.key = key;
    const active = doc.activeElement;
    const focused = host.contains(active);
    const activeKey = focused ? active.closest('[data-agent-card-focus]')?.dataset.agentCardFocus : null;
    const askRow = focused ? active.closest('[data-agent-card-ask]') : null;
    const current = () => this.current() && host.isConnected && entry.key === key;
    const cardNow = () => this.invalidate(row.actor_id);
    const sections = [];
    if (value?.asks_you?.count) {
      const asks = element(doc, 'section', 'agent-card-message-section');
      asks.setAttribute('aria-label', 'Asks you');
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
        const words = element(doc, 'p', 'agent-card-ask-words', wait.text);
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
        article.append(meta, words, actions);
        asks.append(article);
      }
      const more = value.asks_you.count - value.asks_you.items.length;
      if (more > 0) {
        const link = button(doc, 'agent-card-message-more', `+${more} more in For you ›`, opener => {
          if (current()) return options.openForYou(opener);
        });
        link.dataset.agentCardFocus = 'asks-more';
        asks.append(link);
      }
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

    if (value?.latest?.length) {
      const latest = element(doc, 'section', 'agent-card-message-section');
      latest.setAttribute('aria-label', 'Latest');
      latest.append(element(doc, 'h3', 'agent-card-label', 'Latest'));
      for (const item of value.latest) {
        const link = messageLink(doc, item, 'agent-card-latest-message');
        link.dataset.agentCardFocus = 'latest:' + item.message_id;
        link.append(element(doc, 'span', 'agent-card-message-meta', `${shownTime(item.sent_ms)} · ${item.topic_title}`),
          element(doc, 'span', 'agent-card-latest-words', item.excerpt));
        latest.append(link);
      }
      const openAgent = page.topicAgents?.openAgent ?? page.openAgentDay;
      if (openAgent) {
        const all = button(doc, 'agent-card-message-more', 'All its messages ›', opener => {
          if (current()) return openAgent(row, { opener });
        });
        all.dataset.agentCardFocus = 'latest-more';
        latest.append(all);
      }
      sections.push(latest);
    }
    host.replaceChildren(...sections);
    host.hidden = !sections.length;
    if (focused) {
      const exact = [...host.querySelectorAll('[data-agent-card-focus]')].find(node => node.dataset.agentCardFocus === activeKey);
      const sameAsk = askRow && [...host.querySelectorAll('[data-agent-card-ask]')]
        .find(node => node.dataset.agentCardAsk === askRow.dataset.agentCardAsk);
      (exact || sameAsk?.querySelector('a') || host.querySelector('h3[tabindex]') ||
        page.buttons.get(row.actor_id)?.get('agent'))?.focus({ preventScroll: true });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.frame != null) this.win.cancelAnimationFrame(this.frame);
    this.entries.clear();
    this.cache.clear();
  }
}
