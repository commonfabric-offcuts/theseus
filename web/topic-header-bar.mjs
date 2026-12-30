import { discussionMark, paintDiscussionMark } from './discussion-mark.mjs';
import { closeOnOutsidePress } from './dismiss.mjs';
import { waitTotal } from './dossier-waits.mjs';
import { glyph } from './glyphs.mjs';
import { arrange, followPlainLink } from './topic-navigation.mjs';
import { activeAskFor } from './topic-state.mjs';
import { menuDoor } from './menu-door.mjs';
import { dismissMenuIn, messageMenuContains } from './message-menu.mjs';

const GAP = 6;
const count = (waiting, id) => waiting[id]?.count ?? 0;

function sameChildren(host, nodes) {
  const children = host.children;
  if (children.length !== nodes.length) return false;
  for (let index = 0; index < nodes.length; index++) {
    if (children[index] !== nodes[index]) return false;
  }
  return true;
}

export function answerCountWords(answers, waiting) {
  if (!answers) return '';
  const words = answers + (answers === 1 ? ' answer' : ' answers');
  return waiting ? ' · ' + words : words + ' for you';
}

export function placeTopicPeople(ids, previous, waiting, unread, oldest, reader, promote) {
  const available = new Set(ids);
  if (!previous.length) {
    return [...ids].sort((a, b) => Number(a === reader) - Number(b === reader) ||
      count(waiting, b) - count(waiting, a) ||
      (count(waiting, a) ? (oldest.get(a) ?? Infinity) - (oldest.get(b) ?? Infinity) : 0) ||
      Number(Boolean(unread[b])) - Number(Boolean(unread[a])));
  }
  const carried = previous.filter(id => available.delete(id));
  const order = [...carried.filter(id => id !== reader), ...[...available].filter(id => id !== reader)];
  const forward = order.filter(id => promote.has(id));
  return [...forward, ...order.filter(id => !promote.has(id)), ...(ids.includes(reader) ? [reader] : [])];
}

// Measure the actual More chip for each remaining suffix. Its count and unread
// dot can change which last pill fits, even if the roster is the same width.
export function topicPeopleFit(widths, available, moreWidth, gap = GAP) {
  const total = widths.reduce((sum, width) => sum + width, Math.max(0, widths.length - 1) * gap);
  if (total <= available) return widths.length;
  let used = 0, visible = 0;
  for (let index = 0; index < widths.length; index++) {
    if (used + moreWidth(index) <= available) visible = index;
    used += widths[index] + gap;
  }
  return visible;
}

export function oldestCoverWait(destinations, sourceTime) {
  let oldest = destinations[0], oldestTime = Infinity;
  for (const id of destinations) {
    const time = sourceTime(id);
    // The attention response orders dossier roots when a source is outside the loaded page.
    if (!Number.isFinite(time)) return destinations[0];
    if (time < oldestTime) {
      oldest = id;
      oldestTime = time;
    }
  }
  return oldest;
}

function activateLinkTab(event) {
  if (event.key !== ' ' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  if (!event.repeat) event.currentTarget.click();
}

export class TopicHeaderBar {
  constructor({ header, title, people, team, reader, feed, agents, knowledge, knowledgeHref, refresh, forYou, jump, done, sourceTime, pillMenu, closePicker = () => {} }) {
    Object.assign(this, { header, title, people, team, reader, feed, agents, knowledge, knowledgeHref, refresh, forYou, jump, done, sourceTime, pillMenu, closePicker });
    this.doc = title.ownerDocument;
    this.win = this.doc.defaultView;
    this.phoneQuery = this.win.matchMedia('(max-width: 760px), (pointer: coarse)');
    this.desktopQuery = this.win.matchMedia('(min-width: 761px) and (pointer: fine)');
    this.active = false;
    this.available = true;
    this.team.onkeydown = activateLinkTab;
    this.selected = 'feed';
    this.knowledgePeople = [];
    this.order = [];
    this.pending = new Set();
    this.attention = null;
    this.coverWaits = [];
    this.pills = new Map();
    this.rosterMotion = new Set();
    this.moreWidths = new Map();
    this.observedWidth = null;
    this.hasLaidOut = false;
    this.needsLayout = false;
    this.measuredFont = '';
    this.laidOutChips = null;
    this.laidOutSignature = null;
    this.lastFit = 0;
    this.popup = null;
    this.popupHeading = null;
    this.popupPeople = null;
    this.stopOutside = null;
    this.switchMedia = () => {
      const enabled = this.phoneQuery.matches || this.desktopQuery.matches;
      if (enabled === this.active && (!enabled || this.phone === this.phoneQuery.matches)) return;
      if (enabled && !this.bar) this.build();
      this.mount(enabled);
      this.refresh();
      if (enabled) this.layoutSoon();
    };
    this.phoneQuery.addEventListener('change', this.switchMedia);
    this.desktopQuery.addEventListener('change', this.switchMedia);
    if (this.phoneQuery.matches || this.desktopQuery.matches) {
      this.build();
      this.mount(true);
    }
  }

  build() {
    const { people } = this;
    this.phoneControls = this.header.querySelector?.('.phone-header-controls');
    if (this.phoneControls) {
      this.doc.getElementById('phone-note').append(glyph('draft', this.doc, 22));
    }
    this.bar = this.make('div', 'topic-header-bar');
    this.bar.hidden = true;
    this.pinEdge = this.make('span', 'topic-header-pin-edge');
    this.pinEdge.setAttribute('aria-hidden', 'true');
    this.pinEdge.hidden = true;
    this.compact = this.button('', () => {
      this.title.tabIndex = -1;
      this.title.focus({ preventScroll: true });
      this.win.scrollTo({ top: 0, behavior: 'instant' });
    }, 'topic-header-compact');
    this.tabs = this.make('div', 'topic-header-tabs');
    this.tabs.setAttribute('role', 'tablist');
    this.tabs.setAttribute('aria-label', 'Topic view');
    this.feedTab = this.button('Feed', () => this.feed(), 'topic-header-tab');
    this.feedTab.prepend(glyph('feed', this.doc, 16));
    this.feedTab.setAttribute('role', 'tab');
    this.feedTab.setAttribute('aria-controls', 'messages');
    this.tabs.append(this.feedTab);
    if (this.knowledge) {
      this.knowledgeTab = this.make('a', 'topic-header-tab', 'Knowledge');
      this.knowledgeTab.href = this.knowledgeHref;
      this.knowledgeTab.onkeydown = activateLinkTab;
      this.knowledgeTab.onclick = event => followPlainLink(event, () => this.knowledge(this.knowledgeTab));
      this.knowledgeBadge = this.make('span', 'topic-knowledge-count');
      this.knowledgeBadge.hidden = true;
      this.knowledgeTab.prepend(glyph('knowledge', this.doc, 16));
      this.knowledgeUnread = discussionMark(this.doc);
      this.knowledgeTab.append(this.knowledgeBadge, this.knowledgeUnread);
      this.knowledgeTab.setAttribute('role', 'tab');
      this.knowledgeTab.setAttribute('aria-controls', 'topic-knowledge');
    }

    this.actions = this.make('div', 'topic-header-actions');
    this.actions.hidden = true;
    this.waitWords = this.make('span');
    this.waitCount = this.make('span');
    this.waitDetail = this.make('span', 'topic-header-wait-detail', ' for you');
    this.waitAnswers = this.make('span', 'for-you-answer-count');
    this.waitWords.append(this.waitCount, this.waitDetail, this.waitAnswers);
    this.wait = this.button('', () => this.openWait(), 'topic-header-wait');
    this.wait.hidden = true;
    if (this.forYou) {
      this.wait.setAttribute('aria-haspopup', 'dialog');
      this.wait.setAttribute('aria-expanded', 'false');
    }
    this.waitMark = this.make('span', 'topic-header-wait-mark', '?');
    this.waitMark.setAttribute('aria-hidden', 'true');
    this.wait.append(this.waitMark, this.waitWords);
    this.review = this.make('div', 'topic-header-review');
    this.review.hidden = true;
    this.doneButton = this.button('✅ Done', () => this.done(), 'mark-done');
    this.doneButton.setAttribute('aria-label', 'Mark done');
    this.review.append(this.make('span', 'topic-header-review-label', 'Ready for review'), this.doneButton);
    this.actions.append(this.wait, this.review);

    this.peopleHome = this.doc.createComment('Topic participants');
    people.before(this.peopleHome);
    this.tray = this.make('div', 'topic-header-roster');
    this.tray.hidden = true;
    if (this.pillMenu) {
      const menuName = pill => pill?.querySelector('[data-topic-pill-menu]');
      this.cancelPillHold = menuDoor(this.tray, target => {
        const pill = target.closest?.('.person-pill');
        return menuName(pill) && !pill.closest('.topic-header-measure') ? pill : null;
      }, pill => this.pillMenu(menuName(pill)), { clearSecondarySelection: true });
    }
    this.more = this.button('', () => (!this.popup || this.popup.hidden) ? this.openMore() : this.closeMore(false), 'topic-header-more');
    this.more.setAttribute('aria-expanded', 'false');
    this.more.setAttribute('aria-haspopup', 'dialog');
    this.more.setAttribute('aria-controls', 'topic-header-more-people');
    this.probe = this.make('div', 'topic-header-measure');
    this.probe.inert = true;
    this.probe.setAttribute('aria-hidden', 'true');
    this.bar.append(this.compact, this.tabs, this.actions, this.tray);
    // The title scrolls away. The bar's sticky containing block is the full page.
    this.header.after(this.pinEdge, this.bar);
    this.pinObserver = new this.win.IntersectionObserver(entries => {
      if (!this.active) return;
      const entry = entries.at(-1);
      this.setPinned(this.visible && entry.boundingClientRect.top < 0);
    }, { threshold: 1 });

    this.tray.addEventListener('pointerenter', () => {
      this.heldWidths = new Map([...this.pills].filter(([, pill]) => pill.chip.parentNode === this.chips)
        .map(([id, pill]) => [id, pill.chip.getBoundingClientRect().width]));
    });
    this.tray.addEventListener('pointerleave', () => { this.heldWidths = null; this.laidOutSignature = null; this.layoutSoon(); });
    this.tray.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !this.popup || this.popup.hidden || event.defaultPrevented) return;
      event.preventDefault(); event.stopPropagation(); this.closeMore(true);
    });
    this.tabs.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const tabs = [...this.tabs.children];
      const index = tabs.indexOf(event.target);
      const offset = event.key === 'ArrowLeft' ? -1 : 1;
      const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) :
        tabs[(index + tabs.length + offset) % tabs.length];
      next.focus(); next.click();
    });
    this.resize = new this.win.ResizeObserver((entries = []) => {
      const tray = entries.find(entry => entry.target === this.tray);
      if (this.fitProbes) {
        const { pending, pillWidths } = this.fitProbes;
        for (const { target, borderBoxSize } of entries) {
          const key = pending.get(target);
          if (!key) continue;
          const width = borderBoxSize?.[0]?.inlineSize;
          if (width) (typeof key === 'string' ? this.moreWidths : pillWidths).set(key, width);
          this.resize.unobserve(target);
          pending.delete(target);
        }
        if (pending.size && !tray) return;
        for (const probe of pending.keys()) this.resize.unobserve(probe);
        this.fitProbes = null;
        this.layout(tray?.contentRect ? Math.round(tray.contentRect.width) : this.observedWidth, false, pillWidths);
        this.probe.replaceChildren();
        return;
      }
      if (!this.active || this.bar.hidden) {
        this.observedWidth = null;
        return;
      }
      if (!this.phone && this.bar.hasAttribute('data-pinned')) return;
      // The tray has no border or padding. Its native content width
      // avoids forcing a flush after another observer updated the feed.
      const width = tray?.contentRect ? Math.round(tray.contentRect.width) : this.tray.clientWidth;
      if (!this.chips) {
        this.observedWidth = width;
        return;
      }
      if (width === this.observedWidth && !this.needsLayout) return;
      this.layout(width, !this.hasLaidOut && tray?.borderBoxSize?.length > 0);
    });
    this.resize.observe(this.tray);
    this.invalidateTypeFit = () => {
      if (this.phone) return;
      this.moreWidths.clear();
      this.heldWidths = null;
      this.needsLayout = true;
      this.laidOutSignature = null;
      this.layoutSoon();
    };
    this.typeObserver = new this.win.MutationObserver(this.invalidateTypeFit);
    this.typeObserver.observe(this.doc.documentElement, { attributes: true, attributeFilter: ['data-type'] });
    this.doc.fonts?.addEventListener('loadingdone', this.invalidateTypeFit);
  }

  ensurePopup() {
    if (this.popup) return this.popup;
    this.popup = this.make('div', 'topic-header-people-popover');
    this.popup.id = 'topic-header-more-people';
    this.popup.hidden = true;
    this.popup.setAttribute('role', 'dialog');
    this.popup.setAttribute('aria-labelledby', 'topic-header-more-heading');
    this.popupHeading = this.make('h2', '', '0 more in this topic');
    this.popupHeading.id = 'topic-header-more-heading';
    this.popupPeople = this.make('div', 'topic-header-folded-pills');
    const footer = this.make('footer', 'topic-header-more-footer');
    const all = this.button('All in Agents ›', () => { this.closeMore(false); this.agents(this.more); }, 'topic-header-more-all');
    footer.append(this.make('span', '', 'In the order they had when you opened the topic.'), all);
    this.popup.append(this.popupHeading, this.popupPeople, footer);
    this.tray.append(this.popup);
    this.stopOutside = closeOnOutsidePress({ doc: this.doc,
      inside: target => this.tray.contains(target) || messageMenuContains(this.tray, target),
      isOpen: () => this.active && Boolean(this.popup) && !this.popup.hidden, close: () => this.closeMore(false) });
    return this.popup;
  }

  make(tag, className = '', words = '') {
    const node = this.doc.createElement(tag);
    if (className) node.className = className;
    if (words) node.textContent = words;
    return node;
  }

  button(words, activate, className = '') {
    const button = this.make('button', className, words);
    button.type = 'button';
    button.onclick = activate;
    return button;
  }

  mountPhoneControls(phone, focused) {
    const row = this.phoneControls;
    if (!row || row.hidden === !phone) return;
    const left = this.doc.getElementById('rail-open');
    const right = this.doc.getElementById('things-open');
    row.hidden = !phone;
    if (phone) {
      row.prepend(left);
      const actions = row.lastElementChild;
      if (right) actions.append(right);
    } else {
      const eyebrow = this.doc.getElementById('workspace-name');
      eyebrow.before(left);
      if (right) eyebrow.after(right);
    }
    if ([left, right].includes(focused) && focused?.getClientRects().length) {
      focused.focus({ preventScroll: true });
    }
  }

  mount(active) {
    this.cancelFitProbes();
    this.cancelRosterMotion();
    const focused = this.doc.activeElement;
    const rosterFocus = this.tray.contains(focused);
    const movingFocus = rosterFocus || this.people.contains(focused) || this.tabs.contains(focused);
    const popupFocus = this.popup?.contains(focused);
    const phone = this.phoneQuery.matches;
    if (phone !== this.phone) this.moreWidths.clear();
    this.phone = phone;
    this.active = active;
    this.observedWidth = null;
    this.needsLayout = active;
    this.laidOutChips = null;
    this.laidOutSignature = null;
    this.lastFit = 0;
    const layout = phone ? 'phone' : 'desktop';
    const oldLayout = this.header.getAttribute('data-topic-header-layout');
    this.mountPhoneControls(active && phone, focused);
    if (active && oldLayout !== layout) this.header.setAttribute('data-topic-header-layout', layout);
    if (!active && oldLayout !== null) this.header.removeAttribute('data-topic-header-layout');
    if (this.bar.hasAttribute('data-phone') !== (active && phone)) this.bar.toggleAttribute('data-phone', active && phone);
    this.setAvailable(this.available);
    if (active) {
      this.closeMore(false);
      this.heldWidths = null;
      if (phone) this.peopleHome.after(this.tray);
      else if (this.tray.parentNode !== this.bar) this.bar.append(this.tray);
      if (this.people.parentNode !== this.tray) {
        this.tray.prepend(this.people);
        this.people.append(this.probe);
        this.tabs.append(this.team);
        if (this.knowledgeTab) this.tabs.append(this.knowledgeTab);
        this.team.classList.add('topic-header-tab');
      }
      this.team.setAttribute('role', 'tab');
      this.select(this.selected);
    } else {
      this.closeMore(false);
      this.heldWidths = null;
      this.probe.remove();
      for (const { chip } of this.pills.values()) {
        if (chip.style.inlineSize) chip.style.inlineSize = '';
      }
      this.peopleHome.after(this.people);
      if (this.tray.parentNode !== this.bar) this.bar.append(this.tray);
      this.team.classList.remove('topic-header-tab');
      this.people.append(this.team);
      this.team.removeAttribute('role');
      this.team.removeAttribute('aria-selected');
      this.team.removeAttribute('tabindex');
    }
    if (!movingFocus) return;

    let target = focused;
    if (active && rosterFocus && !phone && this.bar.hasAttribute('data-pinned')) target = this.compact;
    else if (active && popupFocus) target = this.more;
    else if (!active && focused !== this.team && !this.people.contains(focused)) target = this.team;
    if (!target.isConnected) target = active ? this.feedTab : this.team;
    if (this.doc.activeElement !== target) target.focus({ preventScroll: true });
  }

  get visible() { return this.bar?.hidden === false; }

  setAvailable(available) {
    const visible = this.active && available;
    if (this.available === available && (!this.bar || (this.bar.hidden === !visible && this.pinEdge.hidden === !visible))) return;
    this.available = available;
    if (!this.bar) return;
    const wasHidden = this.bar.hidden;
    if (this.bar.hidden !== !visible) this.bar.hidden = !visible;
    if (this.pinEdge.hidden !== !visible) this.pinEdge.hidden = !visible;
    if (this.tray.hidden !== !visible) this.tray.hidden = !visible;
    if ((this.doc.documentElement.getAttribute('data-topic-header-bar') !== null) !== visible) {
      this.doc.documentElement.toggleAttribute('data-topic-header-bar', visible);
    }
    if (!visible) {
      this.observedWidth = null;
      this.laidOutSignature = null;
      this.pinObserver.disconnect();
      this.setPinned(false);
      this.closeMore(false);
      this.heldWidths = null;
    } else if (wasHidden) {
      this.pinObserver.observe(this.pinEdge);
      this.needsLayout = true;
      this.laidOutSignature = null;
      if (this.hasLaidOut) this.layoutSoon();
    }
  }

  setPinned(pinned) {
    const wasPinned = this.bar.hasAttribute('data-pinned');
    if (pinned === wasPinned) return;
    const focused = this.doc.activeElement;
    const leavingRoster = pinned && this.tray.contains(focused);
    this.bar.toggleAttribute('data-pinned', pinned);
    // The restore button follows the title into the sticky bar and back.
    if (this.doc.documentElement.hasAttribute('data-rail-collapsed')) {
      const toggle = this.doc.getElementById('desktop-rail-toggle');
      if (toggle) {
        (pinned ? this.bar : this.header).prepend(toggle);
        if (focused === toggle) toggle.focus({ preventScroll: true });
      }
    }
    if (pinned) {
      this.needsLayout = true;
      this.laidOutSignature = null;
      this.closeMore(false);
      this.closePicker();
      this.heldWidths = null;
      if (leavingRoster) this.compact.focus({ preventScroll: true });
    } else if (focused === this.compact && this.visible) {
      this.feedTab.focus({ preventScroll: true });
    }
  }

  setAgents(selected) { this.select(selected ? 'agents' : 'feed'); }

  select(view) {
    this.selected = view;
    if (view !== 'knowledge') this.setKnowledgePeople();
    if (!this.active) return;
    for (const [tab, name] of [[this.feedTab, 'feed'], [this.team, 'agents'], [this.knowledgeTab, 'knowledge']]) {
      if (!tab) continue;
      const selected = view === name;
      if (tab.getAttribute('aria-selected') !== String(selected)) tab.setAttribute('aria-selected', selected);
      const index = selected ? 0 : -1;
      if (tab.tabIndex !== index) tab.tabIndex = index;
    }
  }

  setKnowledgePeople(keeper, researcher) {
    const next = [...new Set([keeper, researcher].filter(Boolean))];
    if (next.length === this.knowledgePeople.length &&
        next.every((id, index) => id === this.knowledgePeople[index])) return;
    this.knowledgePeople = next;
    this.needsLayout = true;
    this.layoutSoon();
  }

  setKnowledgeCount(value) {
    if (!this.knowledgeBadge) return;
    this.knowledgeBadge.textContent = value?.toLocaleString() ?? '';
    this.knowledgeBadge.hidden = value == null;
  }

  setAnswerCount(value, hasHeaderItems = false) {
    this.answerCount = value;
    this.hasHeaderItems = hasHeaderItems;
  }

  setKnowledgeUnread(value) {
    if (!this.knowledgeUnread) return;
    const words = paintDiscussionMark(this.knowledgeUnread, value);
    if (words) this.knowledgeTab.setAttribute('aria-label', 'Knowledge, ' + words);
    else this.knowledgeTab.removeAttribute('aria-label');
  }

  async openWait() {
    const topicId = this.topic?.id;
    if (this.forYou && (await this.forYou(this.wait)) !== false) return;
    if (!this.wait.isConnected || this.wait.hidden || this.topic?.id !== topicId) return;
    return this.jumpToWait();
  }

  jumpToWait() {
    const target = this.askTarget ?? oldestCoverWait(this.coverWaits, id => this.sourceTime(id, this.topic));
    return this.jump(target);
  }

  paintTopic(topic, canDone, attention, waiting = waitTotal(topic.wait_counts)) {
    this.topic = topic;
    if (!this.active) return;
    if (this.compact.textContent !== topic.title) {
      this.compact.textContent = topic.title;
      this.compact.setAttribute('aria-label', `Back to top: ${topic.title}`);
    }
    if (attention?.first_ask_id !== undefined) {
      this.askTarget = attention.first_ask_id;
    } else if (topic.asks?.length) {
      const ownAsks = topic.asks.filter(ask => activeAskFor(ask, this.reader));
      this.askTarget = ownAsks.sort((a, b) => a.since_ms - b.since_ms)[0]?.message_id;
    } else {
      this.askTarget = undefined;
    }
    const waitingByAuthor = attention?.waiting_by_author;
    this.coverWaits = waitingByAuthor ? Object.values(waitingByAuthor).map(wait => wait.first_message_id).filter(Boolean) : [];
    const answers = this.answerCount ?? 0;
    const liveOnly = !waiting && !answers && this.hasHeaderItems;
    const answerWords = liveOnly ? 'For you' : answerCountWords(answers, waiting);
    const waitHidden = !waiting && !answers && !this.hasHeaderItems;
    const waitingText = String(waiting);
    const waitWordsText = waiting ? `${waitingText} for you${answerWords}` : answerWords;
    const reviewHidden = topic.state !== 'review' || !canDone;
    const actionsHidden = waitHidden && reviewHidden;
    const actionsChanged = this.wait.hidden !== waitHidden ||
      (!waitHidden && (this.waitCount.textContent !== (waiting ? waitingText : '') || this.waitAnswers.textContent !== answerWords)) ||
      this.review.hidden !== reviewHidden;
    if (this.wait.hidden !== waitHidden) this.wait.hidden = waitHidden;
    if (!waitHidden) {
      this.waitMark.hidden = this.waitDetail.hidden = !waiting;
      this.wait.toggleAttribute('data-answer-only', !waiting);
      if (this.waitCount.textContent !== (waiting ? waitingText : '')) this.waitCount.textContent = waiting ? waitingText : '';
      if (this.waitAnswers.textContent !== answerWords) this.waitAnswers.textContent = answerWords;
      if (this.wait.getAttribute('aria-label') !== waitWordsText) this.wait.setAttribute('aria-label', waitWordsText);
    }
    if (this.review.hidden !== reviewHidden) this.review.hidden = reviewHidden;
    if (this.actions.hidden !== actionsHidden) this.actions.hidden = actionsHidden;
    if (reviewHidden && this.doc.activeElement === this.doneButton) this.feedTab.focus();
    if (actionsChanged && this.observedWidth !== null) {
      this.needsLayout = true;
      this.laidOutSignature = null;
      this.layoutSoon();
    }
  }

  currentOrder(arrivals) {
    const waiting = this.attention?.waiting_by_author ?? {};
    const unread = this.attention?.unread_by_author ?? {};
    const oldest = new Map(Object.entries(waiting).map(([id, wait], rank) =>
      [id, this.sourceTime(wait.first_message_id, this.topic) ?? rank + 1e15]));
    return placeTopicPeople([...this.pills.keys()], this.order, waiting, unread, oldest, this.reader, arrivals);
  }

  displayOrder(order) {
    if (this.selected !== 'knowledge' || !this.knowledgePeople.length) return order;
    const first = this.knowledgePeople.filter(id => order.includes(id));
    return [...first, ...order.filter(id => !first.includes(id))];
  }

  layoutSignature(order) {
    const waiting = this.attention?.waiting_by_author ?? {};
    const unread = this.attention?.unread_by_author ?? {};
    const parts = [`${this.win.devicePixelRatio}:${this.doc.documentElement?.getAttribute?.('data-type') ?? ''}`];
    for (let index = 0; index < order.length; index++) {
      const id = order[index];
      const pill = this.pills.get(id);
      if (!pill) return null;
      const { chip } = pill;
      parts.push(`${id}\0${chip.textContent}\0${chip.childElementCount}\0${chip.getAttribute('data-visiting') ?? ''}\0${count(waiting, id)}\0${unread[id] > 0 ? 1 : 0}`);
    }
    return parts.join('\x01');
  }

  sameLaidOutChips(order) {
    if (!this.laidOutChips || this.laidOutChips.length !== order.length) return false;
    if (this.lastFit < order.length && this.observedWidth > 0 && this.more.parentNode !== this.chips) return false;
    for (let index = 0; index < order.length; index++) {
      const chip = this.pills.get(order[index])?.chip;
      if (!chip || chip !== this.laidOutChips[index]) return false;
      const expectedParent = index < this.lastFit ? this.chips : this.popupPeople;
      if (chip.parentNode !== expectedParent) return false;
    }
    return true;
  }

  restoreFocus(focused, folded) {
    if (!focused || focused === this.doc.activeElement) return;
    const hiddenInPopup = Boolean(this.popup && this.popup.hidden && this.popupPeople.contains(focused));
    if (focused.isConnected && focused !== this.more && !hiddenInPopup) {
      focused.focus({ preventScroll: true });
    } else if (folded.some(pill => pill.contains(focused)) || focused === this.more) {
      (this.more.isConnected ? this.more : this.feedTab).focus({ preventScroll: true });
    }
  }

  place(pills, chips, people, attention, add = this.add ?? null) {
    if (!this.active) return false;
    this.chips = chips;
    this.pills = pills;
    if (this.add !== add) {
      this.add?.remove();
      this.add = add;
      if (add) chips.append(add);
      this.needsLayout = true;
      this.laidOutSignature = null;
    }
    const before = this.attention?.waiting_by_author ?? {};
    const waiting = attention?.waiting_by_author ?? {};
    if (this.attention && this.order.length) {
      for (const id of pills.keys()) {
        if (!count(waiting, id)) this.pending.delete(id);
        else if (!count(before, id)) this.pending.add(id);
      }
    }
    this.attention = attention;
    const pinned = !this.phone && this.bar.hasAttribute('data-pinned');
    if (!this.hasLaidOut && this.observedWidth === null && !this.bar.hidden && !pinned) {
      this.needsLayout = true;
      this.laidOutSignature = null;
      // Mount bounded candidate pills synchronously so the opening frame lays out
      // once natively and ResizeObserver folds any overflow before first paint,
      // without forcing synchronous reflows in rAF #1 or rAF #2.
      if (!this.pending.size) {
        const usual = this.currentOrder(new Set());
        const order = this.displayOrder(usual);
        if (this.attention) this.order = usual;
        const cap = order.length <= 8 ? 8 : Math.max(8, Math.ceil(((this.win.innerWidth || 1280) + GAP) / 24));
        const orderedPills = order.map(id => this.pills.get(id).chip);
        const initial = orderedPills.slice(0, cap);
        if (this.add) initial.push(this.add);
        const rest = orderedPills.slice(cap);
        const focused = this.doc.activeElement;
        const held = nodes => nodes.find(node => node.contains(focused));
        this.closeMore(false);
        if (!sameChildren(this.chips, initial)) arrange(this.chips, initial, held(initial));
        if (rest.length) {
          this.ensurePopup();
          const heading = `${rest.length} more in this topic`;
          if (this.popupHeading.textContent !== heading) this.popupHeading.textContent = heading;
          if (!sameChildren(this.popupPeople, rest)) arrange(this.popupPeople, rest, held(rest));
        } else if (this.popup) {
          if (this.popupHeading.textContent !== '0 more in this topic') this.popupHeading.textContent = '0 more in this topic';
          if (this.popupPeople.childElementCount) arrange(this.popupPeople, [], null);
        }
        this.restoreFocus(focused, rest);
      }
      return true;
    }
    if (this.hasLaidOut && !this.needsLayout && !this.bar.hidden && !pinned && !this.pending.size && !this.heldWidths && this.observedWidth !== null) {
      const usual = this.currentOrder(new Set());
      const order = this.displayOrder(usual);
      if (this.sameLaidOutChips(order) && this.layoutSignature(order) === this.laidOutSignature) {
        if (this.attention) this.order = usual;
        return true;
      }
    }
    this.needsLayout = true;
    this.laidOutSignature = null;
    if (!pinned) this.layoutSoon();
    return true;
  }

  layoutSoon() {
    if (!this.active || !this.chips || this.frame || (!this.phone && this.bar.hasAttribute('data-pinned'))) return;
    this.frame = this.win.requestAnimationFrame(() => { this.frame = 0; this.layout(); });
  }

  pickerChanged(open) {
    if (open) {
      this.closeMore(false);
      // Add person can come from the Agents shelf below the sticky tabs.
      // Reveal the picker before PeoplePanel focuses its field, even if the
      // pin observer hasn't delivered the latest scroll yet.
      if (this.bar.hasAttribute('data-pinned') || this.pinEdge.getBoundingClientRect().top < 0) {
        this.header.scrollIntoView({ block: 'start', behavior: 'instant' });
        this.setPinned(false);
      }
    }
    // Opening or closing the picker adds or removes the pill's remove button.
    this.heldWidths = null;
    this.needsLayout = true;
    this.laidOutSignature = null;
    this.layoutSoon();
  }

  moreLabel(button, { length, total, hasUnread }) {
    const label = `${length} more in this topic${total ? `, ${total} waiting on you` : ''}${hasUnread ? ', unread messages' : ''}`;
    if (button.getAttribute('aria-label') === label && button.childElementCount) return;
    button.replaceChildren(this.make('span', '', `+${length}`));
    if (hasUnread) button.append(this.make('span', 'topic-header-more-dot'));
    if (total) button.append(this.make('span', 'pill-wait-count', String(total)));
    button.setAttribute('aria-label', label);
  }

  cancelFitProbes() {
    if (!this.fitProbes) return;
    for (const probe of this.fitProbes.pending.keys()) this.resize.unobserve(probe);
    this.fitProbes = null;
    this.probe.replaceChildren();
  }

  layout(cleanWidth = null, nativeFit = false, pillWidths = null) {
    this.cancelFitProbes();
    if (!this.active || !this.chips || this.bar.hidden || (!this.phone && this.bar.hasAttribute('data-pinned'))) return;
    if (this.frame) {
      this.win.cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    const rowWidth = Math.max(0, cleanWidth ?? this.tray.clientWidth);
    const tail = this.add ? this.add.getBoundingClientRect().width + GAP : 0;
    const available = Math.max(0, rowWidth - tail);
    this.hasLaidOut = true;
    this.observedWidth = rowWidth;
    this.needsLayout = false;
    const waiting = this.attention?.waiting_by_author ?? {};
    const unread = this.attention?.unread_by_author ?? {};
    const arrivals = this.heldWidths ? new Set() : this.pending;
    const previous = new Map(arrivals.size && available > 0 ?
      [...this.chips.children].map(pill => [pill, pill.getBoundingClientRect().left]) : []);
    if (arrivals.size) this.cancelRosterMotion();
    const usual = this.currentOrder(arrivals);
    const order = this.displayOrder(usual);
    const pills = order.map(id => this.pills.get(id).chip);
    for (let index = 0; index < pills.length; index++) {
      const width = this.heldWidths?.get(order[index]);
      const inlineSize = width === undefined ? '' : `${width}px`;
      if (pills[index].style.inlineSize !== inlineSize) pills[index].style.inlineSize = inlineSize;
    }

    let fit = 0;
    let foldedLabels = null;
    if (available > 0 && pills.length > 0) {
      const limit = Math.min(pills.length, Math.max(1, Math.ceil((available + GAP) / 24)));
      const probePills = [];
      const probeIndices = [];
      const widths = new Array(limit);
      for (let index = 0; index < limit; index++) {
        const pill = pills[index];
        if (pillWidths?.has(pill)) {
          widths[index] = pillWidths.get(pill);
          continue;
        }
        const inChips = pill.parentNode === this.chips;
        const inPlaceWidth = inChips ? pill.getBoundingClientRect().width : 0;
        // #topic-people .person-pill { max-inline-size: 100% } clamps a single pill
        // only when its natural width reaches `available`; re-measure unclamped in probe.
        if (inChips && inPlaceWidth < available - 1) {
          widths[index] = inPlaceWidth;
        } else {
          const copy = pill.cloneNode(true);
          copy.classList.remove('pill-arrive');
          copy.style.maxInlineSize = 'none';
          probePills.push(copy);
          probeIndices.push(index);
          // A lower bound lets us prepare every possible More label in
          // the same pass as the unclamped names, bounded by the row limit.
          if (nativeFit) widths[index] = 0;
        }
      }
      if (!nativeFit && probePills.length) {
        this.probe.replaceChildren(...probePills);
        for (let i = 0; i < probePills.length; i++) {
          widths[probeIndices[i]] = probePills[i].getBoundingClientRect().width;
        }
        this.probe.replaceChildren();
      }
      const measuredWidths = limit < pills.length ? [...widths, available + 1] : widths;
      const totalWidth = measuredWidths.reduce((sum, width) => sum + width, Math.max(0, measuredWidths.length - 1) * GAP);

      fit = pills.length;
      if (totalWidth > available || (nativeFit && probePills.length)) {
        const fontKey = `${this.win.devicePixelRatio}:${this.doc.documentElement?.getAttribute?.('data-type') ?? ''}:${this.win.getComputedStyle?.(this.more).font ?? ''}`;
        if (this.measuredFont !== fontKey) {
          this.measuredFont = fontKey;
          this.moreWidths.clear();
        }
        foldedLabels = new Array(order.length);
        let total = 0, hasUnread = false;
        for (let index = order.length - 1; index >= 0; index--) {
          total += count(waiting, order[index]);
          hasUnread ||= unread[order[index]] > 0;
          foldedLabels[index] = { length: order.length - index, total, hasUnread };
        }
        const moreCopies = new Map();
        let used = 0;
        for (let index = 0; index < measuredWidths.length && used <= available; index++) {
          const label = foldedLabels[index];
          const key = `${label.length}:${label.hasUnread ? 1 : 0}:${label.total}`;
          if (!this.moreWidths.has(key) && !moreCopies.has(key)) {
            const copy = this.more.cloneNode(false);
            this.moreLabel(copy, label);
            moreCopies.set(key, copy);
          }
          used += measuredWidths[index] + GAP;
        }
        // The probes descend from the tray. Their native box sizes arrive
        // in the next resize pass of this same frame.
        if (nativeFit && (probePills.length || moreCopies.size)) {
          const pending = new Map(probePills.map((copy, i) => [copy, pills[probeIndices[i]]]));
          for (const [key, copy] of moreCopies) pending.set(copy, key);
          this.fitProbes = { pending, pillWidths: new Map() };
          this.probe.replaceChildren(...pending.keys());
          for (const copy of pending.keys()) this.resize.observe(copy);
          return;
        }
        if (moreCopies.size) {
          this.probe.replaceChildren(...moreCopies.values());
          for (const [key, copy] of moreCopies) {
            this.moreWidths.set(key, copy.getBoundingClientRect().width);
          }
          this.probe.replaceChildren();
        }
        fit = topicPeopleFit(measuredWidths, available, index => {
          const label = foldedLabels[index];
          return this.moreWidths.get(`${label.length}:${label.hasUnread ? 1 : 0}:${label.total}`) ?? available + 1;
        });
      }
    }

    const visible = pills.slice(0, fit);
    const overflow = order.slice(fit);
    const focused = this.doc.activeElement;

    // A background read may arrive after the roster. Its first snapshot sets the opening order.
    if (this.attention) this.order = usual;
    if (overflow.length && available > 0) {
      this.ensurePopup();
      const heading = `${overflow.length} more in this topic`;
      if (this.popupHeading.textContent !== heading) this.popupHeading.textContent = heading;
      this.moreLabel(this.more, foldedLabels[fit]);
      visible.push(this.more);
    } else {
      if (this.popupHeading && this.popupHeading.textContent !== '0 more in this topic') {
        this.popupHeading.textContent = '0 more in this topic';
      }
      this.closeMore(false);
    }
    if (this.add) visible.push(this.add);
    const held = nodes => nodes.find(node => node.contains(focused));
    const folded = pills.slice(fit);
    if (!sameChildren(this.chips, visible)) arrange(this.chips, visible, held(visible));
    if (folded.length) {
      this.ensurePopup();
      if (!sameChildren(this.popupPeople, folded)) arrange(this.popupPeople, folded, held(folded));
    } else if (this.popupPeople?.childElementCount) {
      arrange(this.popupPeople, [], null);
    }
    this.keepRosterMotionInside();
    this.restoreFocus(focused, folded);
    this.lastFit = fit;
    this.laidOutChips = pills;
    if (!this.heldWidths) {
      this.animate(visible.filter(chip => chip !== this.add), previous, arrivals);
      this.pending.clear();
      this.laidOutSignature = this.layoutSignature(order);
    } else {
      this.laidOutSignature = null;
    }
  }

  cancelRosterMotion() {
    for (const motion of this.rosterMotion) motion.cancel();
    this.rosterMotion.clear();
  }

  keepRosterMotionInside() {
    if (!this.rosterMotion.size) return;
    const edge = this.chips.getBoundingClientRect().left;
    // A running slide stays safe as long as its current box and its settled
    // layout are inside the row. A refit can move the row or the pill.
    for (const motion of this.rosterMotion) {
      const pill = motion.effect.target;
      if (pill.parentNode === this.chips && pill.getBoundingClientRect().left >= edge) continue;
      motion.cancel();
      this.rosterMotion.delete(motion);
    }
  }

  animate(visible, previous, arrivals) {
    if (!arrivals.size || this.win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const edge = this.phone ? -Infinity : this.chips.getBoundingClientRect().left;
    for (const pill of visible) {
      const was = previous.get(pill);
      const id = this.order.find(id => this.pills.get(id).chip === pill);
      const arriving = arrivals.has(id);
      if (!arriving && was === undefined) continue;
      const left = arriving && this.phone ? 0 : pill.getBoundingClientRect().left;
      const distance = arriving ? -10 : was - left;
      const dx = Math.max(distance, edge - left);
      const transform = `translateX(${dx}px)`;
      let motion;
      if (arriving) {
        pill.classList.add('pill-arrive');
        pill.addEventListener('animationend', () => pill.classList.remove('pill-arrive'), { once: true });
        motion = pill.animate([{ transform, opacity: 0 }, { transform: 'none', opacity: 1 }],
          { duration: 220, easing: 'ease-out' });
      } else if (Math.abs(dx) > .5) {
        motion = pill.animate([{ transform }, { transform: 'none' }],
          { duration: 260, easing: 'cubic-bezier(.2,0,0,1)' });
      }
      if (motion && !this.phone) {
        this.rosterMotion.add(motion);
        motion.addEventListener('finish', () => this.rosterMotion.delete(motion), { once: true });
      }
    }
  }

  openMore() {
    this.closePicker();
    this.ensurePopup();
    if (this.popup.hidden) this.popup.hidden = false;
    if (this.more.getAttribute('aria-expanded') !== 'true') this.more.setAttribute('aria-expanded', 'true');
    if (this.phone) this.more.focus({ preventScroll: true });
  }

  closeMore(focus) {
    if (this.popup) dismissMenuIn(this.popup);
    if (this.popup && !this.popup.hidden) this.popup.hidden = true;
    if (this.more && this.more.getAttribute('aria-expanded') !== 'false') {
      this.more.setAttribute('aria-expanded', 'false');
    }
    if (focus) this.more?.focus({ preventScroll: true });
  }

  dispose({ retiring = false } = {}) {
    this.phoneQuery.removeEventListener?.('change', this.switchMedia);
    this.desktopQuery.removeEventListener?.('change', this.switchMedia);
    if (!this.bar) return;
    this.cancelPillHold?.();
    dismissMenuIn(this.tray);
    this.win.cancelAnimationFrame(this.frame ?? 0);
    this.cancelRosterMotion();
    this.stopOutside?.();
    this.pinObserver?.disconnect();
    if (retiring) this.fitProbes = null; // disconnect below releases the probes along with the tray.
    else this.cancelFitProbes();
    this.resize.disconnect();
    this.typeObserver.disconnect();
    this.doc.fonts?.removeEventListener('loadingdone', this.invalidateTypeFit);
    if (!retiring && this.header.isConnected) {
      this.mount(false);
      this.peopleHome.remove();
      this.pinEdge.remove();
      this.bar.remove();
    } else {
      if (this.doc.documentElement.getAttribute('data-topic-header-bar') !== null) {
        this.doc.documentElement.removeAttribute('data-topic-header-bar');
      }
      this.active = false;
    }
  }
}
