import { mixedWaitWords } from './dossier-waits.mjs';
import { choiceControls } from './ask-choice-controls.mjs';
import { drawChoiceMessage } from './choice-message.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { askNodes, wireCodeWords } from './message-format.mjs';
import { cardActivity, cardDuration } from './team-agent-cards.js';
import { routeHref, topicTarget } from './topic-navigation.mjs';
import { AgentDayReplies } from './agent-day-replies.mjs';

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const sections = { with_you: 'With you', waiting: 'Waiting on you', working: 'Working in' };
const OPENING_PAGE_SIZE = 3;
const OPENING_PREVIEW_CHARS = 1024;
const emptyOpenings = () => ({ items: [], count: 0, next_cursor: null, through_seq: 0 });

function element(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function link(doc, title, topic, root) {
  const node = element(doc, 'a', '', title);
  node.href = routeHref(topicTarget(topic, root, root ? null : 'latest'));
  return node;
}

function turnWords(row, now) {
  const { label, since, busy } = cardActivity(row);
  if (busy && Number.isFinite(since)) return `In a turn now · ${cardDuration(since, now)}`;
  if (label === 'Idle' && Number.isFinite(since)) return `Idle since ${clock.format(since)}`;
  if (label === 'Last wrote') return Number.isFinite(since) ? `Wrote ${cardDuration(since, now)} ago` : 'No recorded writes yet';
  return label;
}

export class TeamAgentDay {
  constructor({ host, actor, current, read, navigate, openWindow, back, backLabel, feedBack, backFocus, composer, reply, inside, cover, viewer, nameOf, colorOf, side, onFirstRead }) {
    Object.assign(this, { actor, current, read, navigate, openWindow, composer, reply, inside, cover, viewer, nameOf, colorOf, side, onFirstRead, backFocus });
    this.doc = host.ownerDocument;
    this.host = element(this.doc, 'article', 'team-agent-day');
    this.host.dataset.agentView = actor;
    this.control = (label, act, cls = 'agent-day-button') => {
      const button = element(this.doc, 'button', cls, label);
      button.type = 'button';
      button.onclick = act;
      return button;
    };
    this.back = this.control(backLabel, back);
    if (feedBack) this.back.dataset.topicFeedBack = '';
    this.pill = element(this.doc, 'h2', 'person-pill agent-pill agent-day-pill');
    this.turn = element(this.doc, 'p', 'agent-day-turn');
    this.location = element(this.doc, 'p', 'agent-day-location');
    this.gear = this.control('⚙', () => this.setup(!this.setupOpen), 'agent-day-button agent-day-gear');
    this.gear.setAttribute('aria-label', 'Agent setup');
    this.gear.setAttribute('aria-expanded', 'false');
    this.nav = element(this.doc, 'header', 'agent-day-header');
    this.nav.append(this.back, this.pill, this.gear, this.location, this.turn);
    this.message = element(this.doc, 'div', 'agent-day-compose');
    this.composerHost = element(this.doc, 'dialog', 'composer-home agent-day-composer-home');
    this.composerHost.setAttribute('aria-labelledby', 'inline-writing-title');
    this.openWriting = this.control('Open New message', composer.open);
    this.openWriting.hidden = true;
    this.message.append(this.composerHost, this.openWriting);
    this.feedback = element(this.doc, 'p', 'agent-day-feedback', 'Loading dossiers…');
    this.feedback.setAttribute('role', 'status');
    this.with_you = this.group('with_you');
    this.openings = emptyOpenings();
    this.sentOpenings = new Map();
    this.waiting = this.group('waiting');
    this.working = this.group('working');
    this.other = element(this.doc, 'div', 'agent-day-other');
    this.topicGroups = [
      this.topicGroup('written', 'Other topics:'),
      this.topicGroup('joined', 'Added, not yet active:'),
    ];
    const main = element(this.doc, 'div', 'agent-day-main');
    main.append(this.feedback, this.with_you.host, this.waiting.host, this.working.host, this.other);

    this.activity = element(this.doc, 'aside', 'agent-day-activity');
    this.now = element(this.doc, 'section', 'agent-day-panel');
    this.now.append(element(this.doc, 'h3', 'agent-day-label', 'Now'));
    this.nowWords = element(this.doc, 'div', 'agent-day-now');
    this.now.append(this.nowWords);
    this.outgoing = element(this.doc, 'section', 'agent-day-panel');
    this.outgoing.append(element(this.doc, 'h3', 'agent-day-label', 'Waiting on others'));
    this.outgoingWords = element(this.doc, 'ul', 'agent-day-waits');
    this.outgoing.append(this.outgoingWords);
    this.activity.append(this.now, this.outgoing);
    this.setupPanel = element(this.doc, 'aside', 'agent-day-setup');
    this.setupPanel.hidden = true;
    const columns = element(this.doc, 'div', 'agent-day-columns');
    columns.append(main, this.activity, this.setupPanel);
    this.host.append(this.nav, this.message, columns);
    host.append(this.host);
    this.readEvents = new AbortController();
    const { signal } = this.readEvents;
    this.openingReading = () => this.scheduleOpeningReading();
    for (const type of ['scroll', 'focus', 'resize'])
      this.doc.defaultView.addEventListener(type, this.openingReading, { signal, passive: true });
    this.doc.addEventListener('visibilitychange', this.openingReading, { signal });
    this.backTarget().focus({ preventScroll: true });
    this.tick = this.doc.defaultView.setInterval(() => this.paintTurn(), 60_000);
  }

  backTarget() {
    return this.backFocus?.() ?? this.back;
  }

  paintComposer() {
    if (!this.row || !this.current()) return;
    const shown = this.composer.mount(this.composerHost, this.row.name || this.actor);
    this.composerHost.hidden = !shown;
    this.openWriting.hidden = shown;
  }

  group(section) {
    const host = element(this.doc, 'section', 'agent-day-group');
    host.dataset.agentDaySection = section;
    const heading = element(this.doc, 'h3', 'agent-day-label', sections[section]);
    heading.tabIndex = -1;
    const items = element(this.doc, 'div', 'agent-day-covers');
    const empty = element(this.doc, 'p', 'agent-day-empty',
      section === 'waiting' ? 'Nothing waiting on you.' :
        section === 'with_you' ? 'No open dossiers with you.' : 'No open dossiers here.');
    empty.hidden = true;
    const more = this.control('More covers', () => void this.more(section));
    more.hidden = true;
    host.append(heading, items, empty, more);
    return { host, heading, items, empty, more, count: 0, pages: 1, cursor: null, rows: new Map(), cards: new Map() };
  }

  paintTurn() {
    if (!this.row) return;
    const runtime = this.row.kind === 'mac' ? "On Tony’s Mac" : 'Hosted';
    const words = `${turnWords(this.row, Date.now())} · ${runtime}`.replaceAll(' · ', '\u00a0·\u00a0');
    if (this.turn.textContent !== words) this.turn.textContent = words;
    this.turn.toggleAttribute('data-working', Boolean(cardActivity(this.row).busy));
  }

  paintIdentity(row) {
    this.row = row;
    this.inlineSetup?.updateRow(row);
    this.pill.textContent = row.name || row.actor_id;
    const color = this.colorOf(this.actor);
    this.host.className = `team-agent-day${color ? ` agent-${color}` : ''}`;
    this.paintComposer();
    this.paintTurn();
    this.paintLocation();


    this.nowWords.replaceChildren();
    const task = Number.isSafeInteger(row.now?.item_number) ? `Building item ${row.now.item_number}` :
      turnWords(row, Date.now());
    this.nowWords.append(element(this.doc, 'p', '', task));
    const queue = ['deliveries', 'asks', 'pieces'].filter(kind => row.holds?.[kind]?.count);
    const labels = { deliveries: 'message', asks: 'ask', pieces: 'Build item' };
    if (queue.length) {
      const text = element(this.doc, 'p', '', 'Its queue: ');
      queue.forEach((kind, index) => {
        if (index) text.append(' · ');
        const count = row.holds[kind].count;
        text.append(this.control(`${count} ${labels[kind]}${count === 1 ? '' : 's'}`,
          event => this.side.openQueue(row, kind, event.currentTarget), 'agent-day-link'));
      });
      this.nowWords.append(text);
    }
    const teams = row.holds?.teams?.preview ?? [];
    if (teams.length) this.nowWords.append(element(this.doc, 'p', '', `On: ${teams.join(', ')}`));
    if (!this.panelsMounted) {
      this.side.mount(this.activity, row);
      this.panelsMounted = true;
    }
    this.gear.hidden = !this.side.canSetup(row);
  }

  paintLocation() {
    const active = this.row.now?.where, where = active ?? this.recentTopic;
    this.location.replaceChildren();
    this.location.hidden = !where;
    if (where) {
      const topic = link(this.doc, where.title, where.topic_id);
      topic.replaceChildren(element(this.doc, 'span', 'agent-day-location-title', where.title));
      this.location.append(active ? 'Working in ' : 'Last wrote in ', topic);
    }
  }

  setup(on) {
    if (!on) {
      this.inlineSetup?.leave();
      return;
    }
    this.setupOpen = true;
    this.gear.setAttribute('aria-expanded', 'true');
    this.activity.hidden = true;
    this.setupPanel.hidden = false;
    const host = element(this.doc, 'section', 'team-inline-setup');
    this.setupPanel.replaceChildren(host);
    const opened = this.inlineSetup = this.side.setup(this.row, host, () => {
      this.setupOpen = false;
      this.inlineSetup = null;
      this.retirementPending = false;
      this.gear.setAttribute('aria-expanded', 'false');
      if (!this.row) { this.unavailable(); this.backTarget().focus({ preventScroll: true }); return; }
      this.activity.hidden = false;
      this.setupPanel.hidden = true;
      host.remove();
      this.gear.focus({ preventScroll: true });
    });
    void opened.loading.then(() => {
      if (this.inlineSetup !== opened || !this.current() || !host.contains(this.doc.activeElement)) return;
      const { top, bottom } = opened.done.getBoundingClientRect();
      if (top < 0 || bottom > this.doc.defaultView.innerHeight - 48) {
        this.setupPanel.scrollIntoView({ block: 'start', behavior: 'instant' });
      }
    });
  }

  waitCard(item) {
    const { wait, root_id: root, topic_id: topic } = item;
    const source = wait.ask_id ?? wait.message_id;
    const card = element(this.doc, 'article', 'agent-day-cover agent-day-question');
    card.dataset.dossier = root;
    card.dataset.waitSource = source;
    const heading = element(this.doc, 'h4', 'agent-day-cover-heading');
    heading.append(...askNodes(wait.text, { doc: this.doc }));
    wireCodeWords(heading, { doc: this.doc });
    card.append(heading);
    if (wait.ask_context?.body && wait.ask_context.body.trim() !== wait.text)
      drawChoiceMessage(this.doc, card, wait.ask_context, topic, source, { ask: true });

    const context = { viewer: this.viewer, topicId: topic, nameOf: this.nameOf, replyAfterEdit: true,
      current: () => this.current() && card.isConnected };
    const choices = choiceControls(this.doc, wait, context);
    const answers = coverAnswers(this.doc, wait, context);
    if (choices) card.append(choices);
    if (answers) card.append(answers);

    const title = this.cover.title(item);
    const destination = link(this.doc, `in ${title} ›`, topic, source);
    destination.href = routeHref({ ...topicTarget(topic, source), land: 'question' });
    destination.className = 'agent-day-question-link';
    destination.onclick = event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      this.navigate(topic, source, destination, 'question');
    };
    const footer = element(this.doc, 'div', 'agent-day-question-footer');
    if (wait.kind === 'preview') {
      const status = element(this.doc, 'span', 'cover-answer-status');
      status.setAttribute('role', 'status');
      const button = this.control('Accept', async () => {
        button.disabled = true;
        status.textContent = '';
        try { await this.cover.accept(source, topic, button); }
        catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
      }, 'cover-answer cover-accept');
      footer.append(button, status);
    } else if (!choices && !answers) {
      footer.append(this.control('Reply', event => this.reply(topic, source, event.currentTarget)));
    }
    footer.append(destination);
    card.append(footer);
    return card;
  }

  openingCard(item, prior) {
    const card = prior?.card ?? element(this.doc, 'article', 'agent-day-cover agent-day-own-opening');
    card.dataset.dossier = item.root_id;
    const opening = prior?.opening ?? element(this.doc, 'div', 'agent-day-opening');
    opening.replaceChildren(element(this.doc, 'p', 'agent-day-opening-author', this.nameOf(this.viewer)));
    if (item.opening?.body) drawChoiceMessage(this.doc, opening, item.opening, item.topic_id, item.root_id);
    const destination = link(this.doc, 'Open in topic ›', item.topic_id, item.root_id);
    destination.onclick = event => {
      if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.altKey) {
        if (this.openWindow?.(item.topic_id, item.root_id, destination)) event.preventDefault();
        return;
      }
      event.preventDefault();
      this.navigate(item.topic_id, item.root_id, destination);
    };
    const footer = element(this.doc, 'p', 'agent-day-cover-topic', `In ${item.topic_title} · `);
    footer.append(destination);
    opening.append(footer);
    if (!prior) card.append(opening);
    const replies = prior?.replies ?? new AgentDayReplies(card, item, this);
    return { card, opening, replies };
  }

  // Preserve the position of an existing card when content grows above it.
  holdOpeningPlace(paint) {
    const win = this.doc.defaultView;
    if (win.scrollY === 0) return paint();
    const anchors = [...this.host.querySelectorAll('.agent-day-opening, [data-agent-day-reply], .agent-day-label')];
    const visible = anchors.flatMap(node => {
      const box = node.getBoundingClientRect();
      return box.height > 0 && box.bottom > 0 && box.top < win.innerHeight ? [{ node, top: box.top }] : [];
    });
    paint();
    const anchor = visible.find(({ node }) => node.isConnected);
    if (anchor) {
      const delta = anchor.node.getBoundingClientRect().top - anchor.top;
      if (Math.abs(delta) >= 1) win.scrollBy({ top: delta, behavior: 'instant' });
    }
  }

  scheduleOpeningReading() {
    if (this.readFrame || !this.current()) return;
    this.readFrame = this.doc.defaultView.requestAnimationFrame(() => {
      this.readFrame = 0;
      if (!this.current() || !this.inside.canRead()) return;
      for (const { replies } of this.with_you.cards.values()) replies.readShown();
    });
  }

  refreshOpeningReplies(id) {
    return Promise.all([...this.with_you.cards.values()]
      .filter(({ replies }) => id === undefined || replies.rows.has(id))
      .map(({ replies }) => replies.load()));
  }

  forEachOpeningReply(id, visit) {
    for (const { replies } of this.with_you.cards.values()) {
      const row = replies.rows.get(id);
      if (row?.current()) visit(this.openingReplySurface(row.card));
    }
  }

  containsOpeningReply(id) {
    return [...this.with_you.cards.values()].some(({ replies }) => replies.rows.has(id));
  }

  openingReplySurface(card) {
    const root = card.closest('.agent-day-own-opening')?.dataset.dossier;
    const row = this.with_you.cards.get(root)?.replies.rows.get(card.dataset.id);
    if (row?.card !== card) return null;
    return { card, current: row.current, get item() { return row.item; },
      acceptEdit: fields => {
        if (row.current() && (row.item.revision ?? 1) < fields.revision) {
          Object.assign(row.item, fields);
          row.paint();
        }
      },
      hold: paint => this.holdOpeningPlace(paint) };
  }

  sent(topic, receipt, body) {
    const { message_id: root_id, seq } = receipt;
    if (!this.current() || !root_id || !Number.isSafeInteger(seq) || seq <= this.openings.through_seq ||
        this.sentOpenings.has(root_id)) return;
    const chars = Array.from(body);
    this.sentOpenings.set(root_id, {
      root_id, seq, topic_id: topic.id, topic_title: topic.title,
      opening: { body: chars.slice(0, OPENING_PREVIEW_CHARS).join(''), truncated: chars.length > OPENING_PREVIEW_CHARS },
    });
    this.paintOpenings(this.openings);
  }

  paintOpenings(page) {
    this.openings = page;
    for (const [id, item] of this.sentOpenings) {
      if (item.seq <= page.through_seq) this.sentOpenings.delete(id);
    }
    const sent = [...this.sentOpenings.values()].sort((left, right) => right.seq - left.seq);
    const items = [...sent, ...page.items];
    const shown = items.slice(0, this.with_you.pages * OPENING_PAGE_SIZE);
    const cursor = shown.length < items.length ? [0, -shown.at(-1).seq] : page.next_cursor;
    this.holdOpeningPlace(() =>
      this.paintGroup('with_you', { items: shown, count: page.count + sent.length, next_cursor: cursor }));
  }

  paintGroup(section, page, append = false) {
    const group = this[section], previous = group.rows, rows = append ? new Map(previous) : new Map();
    for (const item of page.items) rows.set(item.wait?.message_id ?? item.root_id, item);
    const seen = new Map();
    for (const [id, item] of rows) {
      const prior = group.cards.get(id), key = JSON.stringify(item);
      if (prior?.key === key) { seen.set(id, prior); continue; }
      if (section === 'with_you') {
        const stable = prior?.replies.opening.topic_id === item.topic_id ? prior : null;
        seen.set(id, { ...this.openingCard(item, stable), key });
        continue;
      }
      if (item.wait) {
        seen.set(id, { card: this.waitCard(item), key });
        continue;
      }
      const root = item.root_id;
      const card = element(this.doc, 'article', 'agent-day-cover');
      card.dataset.dossier = root;
      const title = this.cover.title(item);
      const titleLink = link(this.doc, title, item.topic_id, root);
      titleLink.onclick = event => {
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        this.navigate(item.topic_id, root, titleLink);
      };
      titleLink.replaceChildren(element(this.doc, 'span', 'agent-day-cover-title', title));
      const heading = element(this.doc, 'h4', 'agent-day-cover-heading');
      heading.append(titleLink);
      card.append(heading);
      if (item.topic_title) card.append(element(this.doc, 'span', 'agent-day-cover-topic', item.topic_title));
      const drawing = this.cover.draw(item, prior?.drawing);
      if (drawing) card.append(drawing);
      if (item.open_full_cover) card.append(element(this.doc, 'p', 'agent-day-empty', 'Open the dossier to read its full cover.'));
      if (section === 'waiting') {
        const target = this.cover.replyTarget(item, this.actor);
        card.append(this.control('Reply', event => this.reply(item.topic_id, target, event.currentTarget), 'agent-day-button'));
      }
      seen.set(id, { card, key, drawing });
    }
    let lostFocus = false;
    for (const [id, old] of group.cards) if (old.card !== seen.get(id)?.card) {
      lostFocus ||= old.card.contains(this.doc.activeElement);
      old.replies?.dispose();
      old.card.remove();
    }
    let after = group.items.firstChild;
    for (const { card } of seen.values()) {
      if (card !== after) group.items.insertBefore(card, after);
      after = card.nextSibling;
    }
    group.rows = rows;
    group.cards = seen;
    group.count = page.count;
    group.cursor = page.next_cursor;
    const split = section === 'waiting' && mixedWaitWords(page.wait_counts);
    group.heading.textContent = `${sections[section]} · ${split || page.count}`;
    group.empty.hidden = Boolean(page.count);
    group.more.hidden = page.next_cursor == null;
    if (section === 'with_you') group.more.textContent = `+${Math.max(0, page.count - rows.size)} more`;
    group.more.disabled = Boolean(group.loadingMore);
    if (lostFocus) group.heading.focus({ preventScroll: true });
  }

  repaintPictureTitles() {
    for (const group of [this.waiting, this.working]) {
      for (const [id, item] of group.rows) {
        if (!item.title_from) continue;
        const card = group.cards.get(id)?.card;
        const destination = card?.querySelector('.agent-day-question-link, .agent-day-cover-heading a');
        if (!destination) continue;
        const title = this.cover.title(item);
        if (item.wait) destination.textContent = `in ${title} ›`;
        else destination.querySelector('.agent-day-cover-title').textContent = title;
      }
    }
  }

  topicGroup(name, label) {
    const line = element(this.doc, 'p', 'agent-day-topic-group');
    line.hidden = true;
    const items = element(this.doc, 'span', 'agent-day-topic-items');
    items.id = `agent-day-${this.actor}-${name}-topics`;
    const notice = element(this.doc, 'span', 'agent-day-topic-notice');
    notice.setAttribute('role', 'status');
    const group = { name, line, items, notice, first: [], extra: [], links: new Map(), more: 0, open: false, request: 0 };
    group.button = this.control('', () => {
      if (group.open) {
        group.request++;
        group.open = false;
        group.loading = false;
        group.refresh = false;
        group.extra = [];
        group.snapshot = null;
        group.notice.textContent = '';
        this.paintTopicGroup(group);
      } else void this.expandTopics(group);
    }, 'agent-day-link agent-day-topic-more');
    group.button.setAttribute('aria-controls', items.id);
    group.button.hidden = true;
    const caption = element(this.doc, 'span', 'agent-day-topic-label', label);
    caption.id = items.id + '-label';
    group.button.setAttribute('aria-describedby', caption.id);
    items.append(group.button, group.notice);
    line.append(caption, items);
    this.other.append(line);
    return group;
  }

  paintTopicGroup(group) {
    const focused = this.doc.activeElement;
    const hadFocus = group.items.contains(focused);
    group.line.hidden = group.first.length === 0;
    const links = new Map();
    let after = group.items.firstChild;
    const items = [...group.first, ...group.extra.filter(item => !this.visibleTopics.has(item.topic_id))];
    for (const [index, item] of items.entries()) {
      if (links.has(item.topic_id)) continue;
      let entry = group.links.get(item.topic_id);
      if (!entry) {
        const row = element(this.doc, 'span', 'agent-day-topic-item');
        const dot = element(this.doc, 'span', '', '·');
        dot.setAttribute('aria-hidden', 'true');
        const anchor = link(this.doc, item.title, item.topic_id);
        row.append(anchor, dot);
        entry = { row, dot, anchor };
      }
      if (entry.anchor.textContent !== item.title) entry.anchor.textContent = item.title;
      entry.dot.hidden = index === items.length - 1 && group.more === 0;
      links.set(item.topic_id, entry);
      if (entry.row !== after) group.items.insertBefore(entry.row, after);
      after = entry.row.nextSibling;
    }
    for (const [id, entry] of group.links) if (!links.has(id)) entry.row.remove();
    group.links = links;
    group.button.hidden = group.more === 0;
    group.button.setAttribute('aria-expanded', String(group.open));
    group.button.textContent = group.open ? 'Show fewer' : `+${group.more} more`;
    if (hadFocus) {
      const available = !group.line.hidden && group.items.contains(focused) && !focused.hidden;
      const target = available ? focused : !group.button.hidden ? group.button : links.values().next().value?.anchor ?? this.backTarget();
      if (this.doc.activeElement !== target) target.focus({ preventScroll: true });
    }
  }

  async expandTopics(group) {
    if (group.loading) {
      group.refresh = true;
      return;
    }
    const request = ++group.request;
    const isCurrent = () => this.current() && request === group.request;
    group.open = true;
    group.loading = true;
    if (!group.extra.length) group.notice.textContent = 'Loading…';
    this.paintTopicGroup(group);
    const extra = [];
    let cursor = { offset: 0, snapshot: group.snapshot ?? null };
    let snapshot = group.snapshot, restarted = false;
    try {
      do {
        const answer = await this.read(group.name + '_topics', cursor);
        if (!isCurrent()) return;
        if (answer.unchanged) break;
        if (answer.changed) {
          if (restarted) throw Error('The topics changed while reading.');
          restarted = true;
          extra.length = 0;
          cursor = { offset: 0, snapshot: null };
          continue;
        }
        snapshot = answer.snapshot;
        extra.push(...answer.other_topics);
        cursor = answer.next_cursor;
      } while (cursor !== null);
      if (snapshot !== group.snapshot) {
        group.extra = extra;
        group.snapshot = snapshot;
      }
      group.notice.textContent = '';
    } catch {
      if (!isCurrent()) return;
      group.open = false;
      group.extra = [];
      group.snapshot = null;
      group.notice.textContent = 'Could not load more topics.';
    }
    group.loading = false;
    this.paintTopicGroup(group);
    const refresh = group.refresh && group.open;
    group.refresh = false;
    if (refresh) void this.expandTopics(group);
  }

  paintOther(answer) {
    this.visibleTopics = new Set(answer.other_topics.map(item => item.topic_id));
    for (const group of this.topicGroups) {
      group.first = answer.other_topics.filter(item => Boolean(item.joined) === (group.name === 'joined'));
      group.more = answer.other_topics_more_by_group?.[group.name] ?? 0;
      if (group.open && group.more) {
        this.paintTopicGroup(group);
        void this.expandTopics(group);
      }
      else {
        group.request++;
        group.loading = false;
        group.refresh = false;
        group.extra = [];
        group.snapshot = null;
        group.notice.textContent = '';
        group.open = false;
        this.paintTopicGroup(group);
      }
    }
  }

  invalidateJoinedTopics(group) {
    // A read started before the write must not put its old membership back.
    this.revision = (this.revision ?? 0) + 1;
    group.request++;
    group.loading = group.refresh = false;
    group.snapshot = null;
    group.notice.textContent = '';
  }

  removeJoinedTopic(topicId) {
    const group = this.topicGroups.find(group => group.name === 'joined');
    const first = group.first.findIndex(item => item.topic_id === topicId);
    const extra = group.extra.findIndex(item => item.topic_id === topicId);
    this.invalidateJoinedTopics(group);
    const item = first >= 0 ? group.first.splice(first, 1)[0] : group.extra[extra];
    if (extra >= 0) {
      group.extra.splice(extra, 1);
      group.more = Math.max(0, group.more - 1);
    }
    this.paintTopicGroup(group);
    return item && { item, index: first >= 0 ? first : extra, extra: first < 0 };
  }

  restoreJoinedTopic(joined) {
    if (!joined) return;
    const { item, index, extra } = joined;
    const group = this.topicGroups.find(group => group.name === 'joined');
    if ([...group.first, ...group.extra].some(entry => entry.topic_id === item.topic_id)) return;
    this.invalidateJoinedTopics(group);
    if (extra) {
      group.more++;
      if (group.open) group.extra.splice(index, 0, item);
    } else group.first.splice(index, 0, item);
    this.paintTopicGroup(group);
  }

  paintOutgoing(waits) {
    const rows = waits.map(wait => {
      const row = element(this.doc, 'li');
      row.append(this.nameOf(wait.actor_id), ' · ', link(this.doc, wait.text, wait.topic_id, wait.root_id));
      return row;
    });
    this.outgoingWords.replaceChildren(...(rows.length ? rows : [element(this.doc, 'li', 'agent-day-empty', 'Nothing waiting.')]));
  }

  unavailable() {
    this.row = null;
    this.composer.unmount(this.composerHost);
    this.recentTopic = null;
    this.openings = emptyOpenings();
    this.sentOpenings.clear();
    for (const group of [this.with_you, this.waiting, this.working]) {
      for (const { replies } of group.cards.values()) replies?.dispose();
      group.items.replaceChildren();
      group.rows.clear();
      group.cards.clear();
      group.pages = 1;
      group.cursor = null;
    }
    this.paintOther({ other_topics: [] });
    this.setupPanel.replaceChildren();
    this.nowWords.replaceChildren();
    this.outgoingWords.replaceChildren();
    this.feedback.textContent = 'This agent is unavailable.';
    this.turn.replaceChildren();
    this.location.replaceChildren();
    this.message.hidden = this.with_you.host.hidden = this.waiting.host.hidden = this.working.host.hidden = this.activity.hidden =
      this.setupPanel.hidden = this.other.hidden = this.gear.hidden = true;
    this.setupOpen = false;
    this.inlineSetup = null;
  }

  async load(row, teamReadable = true) {
    const revision = this.revision = (this.revision ?? 0) + 1;
    if (!row) {
      if (teamReadable && this.retirementPending && this.inlineSetup) {
        this.row = null;
        this.composer.unmount(this.composerHost);
        this.message.hidden = this.with_you.host.hidden = this.waiting.host.hidden = this.working.host.hidden =
          this.other.hidden = this.gear.hidden = true;
        this.turn.replaceChildren();
        this.location.replaceChildren();
        return true;
      }
      this.unavailable();
      return false;
    }
    this.message.hidden = this.with_you.host.hidden = this.waiting.host.hidden = this.working.host.hidden = this.other.hidden = false;
    this.activity.hidden = Boolean(this.setupOpen);
    this.gear.setAttribute('aria-expanded', String(Boolean(this.setupOpen)));
    this.paintIdentity(row);
    try {
      const answer = await this.read();
      if (!this.current() || revision !== this.revision) return false;
      const pages = await Promise.all(Object.keys(sections).map(async section => {
        const page = answer[section] ?? emptyOpenings();
        for (let i = 1; i < this[section].pages && page.next_cursor != null; i++) {
          const more = await this.read(section, page.next_cursor);
          if (!this.current() || revision !== this.revision) return;
          page.items.push(...more[section].items);
          page.next_cursor = more[section].next_cursor;
        }
        return page;
      }));
      if (!this.current() || revision !== this.revision) return false;
      this.feedback.textContent = '';
      this.recentTopic = answer.recent_topic;
      this.paintLocation();
      this.paintOpenings(pages[0]);
      this.paintGroup('waiting', pages[1]);
      this.paintGroup('working', pages[2]);
      this.paintOther(answer);
      this.paintOutgoing(answer.waiting_on_others);
      const onFirstRead = this.onFirstRead;
      this.onFirstRead = null;
      onFirstRead?.();
      await this.refreshOpeningReplies();
      return this.current() && revision === this.revision;
    } catch (error) {
      if (this.current() && revision === this.revision) {
        const code = error?.details?.error?.code ?? error?.code;
        if (['FORBIDDEN', 'NOT_FOUND', 'INVALID_ACTOR'].includes(code)) this.unavailable();
        else {
          this.feedback.textContent = 'The agent’s dossiers could not be read.';
          for (const section of Object.keys(sections)) {
            this[section].more.disabled = Boolean(this[section].loadingMore);
          }
        }
      }
      return false;
    }
  }

  async more(section) {
    const group = this[section], revision = this.revision, cursor = group.cursor;
    if (cursor == null || group.loadingMore) return;
    group.loadingMore = group.more.disabled = true;
    group.pages++;
    try {
      let answer;
      if (section !== 'with_you' || !this.sentOpenings.size) {
        answer = await this.read(section, cursor);
        if (!this.current() || revision !== this.revision) return;
      }
      if (section === 'with_you') {
        if (this.sentOpenings.size) {
          const load = this.load(this.row);
          const ownedRevision = this.revision;
          if (!await load && this.current() && this.revision === ownedRevision) {
            group.pages = Math.max(1, group.pages - 1);
          }
          return;
        }
        const page = answer[section];
        this.paintOpenings({
          ...page, through_seq: this.openings.through_seq,
          items: [...this.openings.items, ...page.items],
        });
        await this.refreshOpeningReplies();
      } else this.paintGroup(section, answer[section], true);
      if (group.more.hidden && this.doc.activeElement === group.more) group.heading.focus();
    } catch {
      if (this.current() && revision === this.revision) {
        group.pages--;
        this.feedback.textContent = 'More dossiers could not be read. Try again.';
      }
    } finally {
      group.loadingMore = group.more.disabled = false;
    }
  }

  landWaiting(rootId, { exact = false } = {}) {
    let card = [...this.waiting.cards.values()].find(({ card }) => card.dataset.dossier === rootId)?.card;
    if (!card && exact) this.feedback.textContent = 'This dossier is no longer waiting for you.';
    if (!card && !exact) card = this.waiting.cards.values().next().value?.card;
    const target = card ?? this.waiting.heading;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
    return card;
  }

  dispose() {
    this.doc.defaultView.clearInterval(this.tick);
    this.readEvents.abort();
    this.doc.defaultView.cancelAnimationFrame(this.readFrame);
    this.row = null;
    for (const { replies } of this.with_you.cards.values()) replies.dispose();
    this.composer.unmount(this.composerHost);
    this.side.dispose();
    this.host.remove();
  }
}
