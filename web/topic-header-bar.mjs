import { closeOnOutsidePress } from './dismiss.mjs';
import { waitTotal, waitWords } from './dossier-waits.mjs';
import { glyph } from './glyphs.mjs';
import { arrange } from './topic-navigation.mjs';

const GAP = 6;
const count = (waiting, id) => waiting[id]?.count ?? 0;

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

export class TopicHeaderBar {
  constructor({ header, title, people, team, reader, feed, agents, refresh, jump, done, sourceTime }) {
    Object.assign(this, { header, title, people, team, reader, feed, agents, refresh, jump, done, sourceTime });
    this.doc = title.ownerDocument;
    this.win = this.doc.defaultView;
    this.query = this.win.matchMedia('(max-width: 760px), (pointer: coarse)');
    this.active = false;
    this.available = true;
    this.selected = false;
    this.order = [];
    this.pending = new Set();
    this.attention = null;
    this.coverWaits = [];
    this.pills = new Map();
    this.moreWidths = new Map();
    this.observedWidth = null;
    this.hasLaidOut = false;
    this.needsLayout = false;
    this.measuredFont = '';
    this.switchMedia = () => {
      this.mount(true);
      this.refresh();
      this.layoutSoon();
    };
    this.query.addEventListener('change', this.switchMedia);
    this.build();
    this.mount(true);
  }

  build() {
    const { title, people } = this;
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
    this.feedTab = this.button('Feed', () => this.feed());
    this.feedTab.prepend(glyph('feed', this.doc, 16));
    this.feedTab.setAttribute('role', 'tab');
    this.feedTab.setAttribute('aria-controls', 'messages');
    this.agentCount = this.make('span', 'topic-header-agent-count');
    this.tabs.append(this.feedTab);

    this.actions = this.make('div', 'topic-header-actions');
    this.waitWords = this.make('span');
    this.waitCount = this.make('span');
    this.waitWords.append(this.waitCount, this.make('span', 'topic-header-wait-detail', ' for you'));
    this.wait = this.button('', () => {
      const target = this.askTarget ?? oldestCoverWait(this.coverWaits, id => this.sourceTime(id, this.topic));
      this.jump(target);
    }, 'topic-header-wait');
    this.waitMark = this.make('span', 'topic-header-wait-mark', '?');
    this.waitMark.setAttribute('aria-hidden', 'true');
    this.wait.append(this.waitMark, this.waitWords);
    this.review = this.make('div', 'topic-header-review');
    this.doneButton = this.button('✅ Done', () => this.done(), 'mark-done');
    this.doneButton.setAttribute('aria-label', 'Mark done');
    this.review.append(this.make('span', 'topic-header-review-label', 'Ready for review'), this.doneButton);
    this.actions.append(this.wait, this.review);

    this.peopleHome = this.doc.createComment('Topic participants');
    people.before(this.peopleHome);
    this.tray = this.make('div', 'topic-header-roster');
    this.more = this.button('', () => this.popup.hidden ? this.openMore() : this.closeMore(false), 'topic-header-more');
    this.more.setAttribute('aria-expanded', 'false');
    this.more.setAttribute('aria-haspopup', 'dialog');
    this.more.setAttribute('aria-controls', 'topic-header-more-people');
    this.popup = this.make('div', 'topic-header-people-popover');
    this.popup.id = 'topic-header-more-people';
    this.popup.hidden = true;
    this.popup.setAttribute('role', 'dialog');
    this.popup.setAttribute('aria-labelledby', 'topic-header-more-heading');
    this.popupHeading = this.make('h2');
    this.popupHeading.id = 'topic-header-more-heading';
    this.popupPeople = this.make('div', 'topic-header-folded-pills');
    const footer = this.make('footer');
    const all = this.button('All in Agents ›', () => { this.closeMore(false); this.agents(this.more); });
    footer.append(this.make('span', '', 'In the order they had when you opened the topic.'), all);
    this.popup.append(this.popupHeading, this.popupPeople, footer);
    this.probe = this.make('div', 'topic-header-measure');
    this.probe.inert = true;
    this.probe.setAttribute('aria-hidden', 'true');
    this.tray.append(this.popup);
    this.bar.append(this.compact, this.tabs, this.actions, this.tray);
    // The title scrolls away. The bar's sticky containing block is the full page.
    this.header.after(this.pinEdge, this.bar);
    this.pinObserver = new this.win.IntersectionObserver(entries => {
      const entry = entries.at(-1);
      this.setPinned(this.visible && entry.boundingClientRect.top < 0);
    }, { threshold: 1 });

    this.tray.addEventListener('pointerenter', () => {
      this.heldWidths = new Map([...this.pills].filter(([, pill]) => pill.chip.parentNode === this.chips)
        .map(([id, pill]) => [id, pill.chip.getBoundingClientRect().width]));
    });
    this.tray.addEventListener('pointerleave', () => { this.heldWidths = null; this.layoutSoon(); });
    this.tray.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || this.popup.hidden || event.defaultPrevented) return;
      event.preventDefault(); event.stopPropagation(); this.closeMore(true);
    });
    this.tabs.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === 'Home' ? this.feedTab : event.key === 'End' ? this.team :
        event.target === this.team ? this.feedTab : this.team;
      next.focus(); next.click();
    });
    this.stopOutside = closeOnOutsidePress({ doc: this.doc, inside: target => this.tray.contains(target),
      isOpen: () => this.active && !this.popup.hidden, close: () => this.closeMore(false) });
    this.resize = new this.win.ResizeObserver(() => {
      if (!this.active || this.bar.hidden) {
        this.observedWidth = null;
        return;
      }
      if (!this.phone && this.bar.hasAttribute('data-pinned')) return;
      const width = this.tray.clientWidth;
      if (!this.chips) {
        this.observedWidth = width;
        return;
      }
      if (width === this.observedWidth && !this.needsLayout) return;
      this.layout(width);
    });
    this.resize.observe(this.tray);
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

  mount(active) {
    const focused = this.doc.activeElement;
    const rosterFocus = this.tray.contains(focused);
    const movingFocus = rosterFocus || this.tabs.contains(focused);
    const phone = this.query.matches;
    if (phone !== this.phone) this.moreWidths.clear();
    this.phone = phone;
    this.active = active;
    this.observedWidth = null;
    this.needsLayout = active;
    if (active) this.header.setAttribute('data-topic-header-layout', this.phone ? 'phone' : 'desktop');
    else this.header.removeAttribute('data-topic-header-layout');
    this.bar.toggleAttribute('data-phone', active && this.phone);
    this.setAvailable(this.available);
    if (active) {
      this.closeMore(false);
      this.heldWidths = null;
      if (this.phone) this.peopleHome.after(this.tray);
      else if (this.tray.parentNode !== this.bar) this.bar.append(this.tray);
      if (this.people.parentNode !== this.tray) {
        this.tray.prepend(this.people);
        this.people.append(this.probe);
        this.tabs.append(this.team);
        this.team.append(this.agentCount);
      }
      this.team.setAttribute('role', 'tab');
      this.setAgents(this.selected);
      if (movingFocus) {
        const obscured = rosterFocus && !phone && this.bar.hasAttribute('data-pinned');
        const previous = this.popup.contains(focused) ? this.more : focused;
        const target = obscured ? this.compact : previous;
        if (this.doc.activeElement !== target) (target.isConnected ? target : this.feedTab).focus({ preventScroll: true });
      }
    } else {
      this.closeMore(false);
      this.heldWidths = null;
      this.probe.remove();
      for (const { chip } of this.pills.values()) {
        if (chip.style.inlineSize) chip.style.inlineSize = '';
      }
      this.peopleHome.after(this.people);
      if (this.tray.parentNode !== this.bar) this.bar.append(this.tray);
      this.people.append(this.team);
      this.agentCount.remove();
      this.team.removeAttribute('role');
      this.team.removeAttribute('aria-selected');
      this.team.removeAttribute('tabindex');
      this.title.removeAttribute('title');
    }
  }

  get visible() { return this.bar?.hidden === false; }

  setAvailable(available) {
    this.available = available;
    if (!this.bar) return;
    const wasHidden = this.bar.hidden;
    const visible = this.active && available;
    this.bar.hidden = this.pinEdge.hidden = !visible;
    this.tray.hidden = !visible;
    this.doc.documentElement.toggleAttribute('data-topic-header-bar', visible);
    if (!visible) {
      this.observedWidth = null;
      this.pinObserver.disconnect();
      this.setPinned(false);
      this.closeMore(false);
      this.heldWidths = null;
    } else if (wasHidden) {
      this.pinObserver.observe(this.pinEdge);
      this.needsLayout = true;
      if (this.hasLaidOut) this.layoutSoon();
    }
  }

  setPinned(pinned) {
    const wasPinned = this.bar.hasAttribute('data-pinned');
    if (pinned === wasPinned) return;
    const focused = this.doc.activeElement;
    const leavingRoster = pinned && this.tray.contains(focused);
    this.bar.toggleAttribute('data-pinned', pinned);
    if (pinned) {
      this.needsLayout = true;
      this.closeMore(false);
      this.heldWidths = null;
      if (leavingRoster) this.compact.focus({ preventScroll: true });
    } else if (focused === this.compact && this.visible) {
      this.feedTab.focus({ preventScroll: true });
    }
  }

  setAgents(selected) {
    this.selected = selected;
    if (!this.active) return;
    this.feedTab.setAttribute('aria-selected', String(!selected));
    this.team.setAttribute('aria-selected', String(selected));
    this.feedTab.tabIndex = selected ? -1 : 0;
    this.team.tabIndex = selected ? 0 : -1;
  }

  paintTopic(topic, canDone, attention) {
    this.topic = topic;
    if (!this.active) return;
    this.title.title = topic.title;
    if (this.compact.textContent !== topic.title) {
      this.compact.textContent = topic.title;
      this.compact.setAttribute('aria-label', `Back to top: ${topic.title}`);
      this.compact.title = topic.title;
    }
    const waiting = waitTotal(topic.wait_counts);
    const ownAsks = (topic.asks ?? []).filter(ask => ask.actor_id === this.reader && ask.message_id && !ask.withheld);
    const first = ownAsks.sort((a, b) => a.since_ms - b.since_ms)[0];
    this.askTarget = attention?.first_ask_id === undefined ? first?.message_id : attention.first_ask_id;
    this.coverWaits = Object.values(attention?.waiting_by_author ?? {}).map(wait => wait.first_message_id).filter(Boolean);
    const waitHidden = !waiting;
    const waitWordsText = `${waiting} for you`;
    const reviewHidden = topic.state !== 'review' || !canDone;
    const actionsChanged = this.wait.hidden !== waitHidden ||
      (!waitHidden && this.waitCount.textContent !== String(waiting)) ||
      this.review.hidden !== reviewHidden;
    this.wait.hidden = waitHidden;
    this.waitCount.textContent = String(waiting);
    this.wait.setAttribute('aria-label', waitWordsText);
    this.wait.title = waitWords(topic.wait_counts);
    this.review.hidden = reviewHidden;
    if (this.review.hidden && this.doc.activeElement === this.doneButton) this.feedTab.focus();
    if (actionsChanged && this.observedWidth !== null) {
      this.needsLayout = true;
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

  restoreFocus(focused, folded) {
    if (focused === this.doc.activeElement) return;
    if (focused?.isConnected && focused !== this.more && (!this.popup.hidden || !this.popupPeople.contains(focused))) {
      focused.focus({ preventScroll: true });
    } else if (folded.some(pill => pill.contains(focused)) || focused === this.more) {
      (this.more.isConnected ? this.more : this.feedTab).focus({ preventScroll: true });
    }
  }

  place(pills, chips, people, attention) {
    if (!this.active) return false;
    this.chips = chips;
    this.pills = pills;
    const before = this.attention?.waiting_by_author ?? {};
    const waiting = attention?.waiting_by_author ?? {};
    if (this.attention && this.order.length) {
      for (const id of pills.keys()) {
        if (!count(waiting, id)) this.pending.delete(id);
        else if (!count(before, id)) this.pending.add(id);
      }
    }
    this.attention = attention;
    this.agentCount.textContent = String(people.filter(row => row.kind === 'agent').length);
    this.needsLayout = true;
    if (!this.hasLaidOut && this.observedWidth === null && !this.bar.hidden) {
      // Mount bounded candidate pills synchronously so the opening frame lays out
      // once natively and ResizeObserver folds any overflow before first paint,
      // without forcing synchronous reflows in rAF #1 or rAF #2.
      if (!this.pending.size) {
        const order = this.currentOrder(new Set());
        if (this.attention) this.order = order;
        const cap = Math.max(8, Math.ceil(((this.win.innerWidth || 1280) + GAP) / 24));
        const orderedPills = order.map(id => this.pills.get(id).chip);
        const initial = orderedPills.slice(0, cap);
        const rest = orderedPills.slice(cap);
        const focused = this.doc.activeElement;
        const held = nodes => nodes.find(node => node.contains(focused));
        this.closeMore(false);
        this.popupHeading.textContent = `${rest.length} more in this topic`;
        arrange(this.chips, initial, held(initial));
        arrange(this.popupPeople, rest, held(rest));
        this.restoreFocus(focused, rest);
      }
      return true;
    }
    this.layoutSoon();
    return true;
  }

  layoutSoon() {
    if (!this.active || !this.chips || this.frame) return;
    this.frame = this.win.requestAnimationFrame(() => { this.frame = 0; this.layout(); });
  }

  moreLabel(button, { length, total, hasUnread }) {
    const label = `${length} more in this topic${total ? `, ${total} waiting on you` : ''}${hasUnread ? ', unread messages' : ''}`;
    if (button.getAttribute('aria-label') === label && button.childElementCount) return;
    button.replaceChildren(this.make('span', '', `+${length}`));
    if (hasUnread) button.append(this.make('span', 'topic-header-more-dot'));
    if (total) button.append(this.make('span', 'pill-wait-count', String(total)));
    button.setAttribute('aria-label', label);
  }

  layout(cleanWidth = null) {
    if (!this.active || !this.chips || this.bar.hidden || !this.phone && this.bar.hasAttribute('data-pinned')) return;
    if (this.frame) {
      this.win.cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    const available = Math.max(0, cleanWidth ?? this.tray.clientWidth);
    this.hasLaidOut = true;
    this.observedWidth = available;
    this.needsLayout = false;
    const waiting = this.attention?.waiting_by_author ?? {};
    const unread = this.attention?.unread_by_author ?? {};
    const arrivals = this.heldWidths ? new Set() : this.pending;
    const previous = new Map(arrivals.size && available > 0 ?
      [...this.chips.children].map(pill => [pill, pill.getBoundingClientRect().left]) : []);
    const order = this.currentOrder(arrivals);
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
        }
      }
      if (probePills.length) {
        this.probe.replaceChildren(...probePills);
        for (let i = 0; i < probePills.length; i++) {
          widths[probeIndices[i]] = probePills[i].getBoundingClientRect().width;
        }
        this.probe.replaceChildren();
      }
      const measuredWidths = limit < pills.length ? [...widths, available + 1] : widths;
      const totalWidth = measuredWidths.reduce((sum, width) => sum + width, Math.max(0, measuredWidths.length - 1) * GAP);

      fit = pills.length;
      if (totalWidth > available) {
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
    if (this.attention) this.order = order;
    this.popupHeading.textContent = `${overflow.length} more in this topic`;
    if (overflow.length && available > 0) {
      this.moreLabel(this.more, foldedLabels[fit]);
      visible.push(this.more);
    } else this.closeMore(false);
    const held = nodes => nodes.find(node => node.contains(focused));
    const folded = pills.slice(fit);
    arrange(this.chips, visible, held(visible));
    arrange(this.popupPeople, folded, held(folded));
    this.restoreFocus(focused, folded);
    if (!this.heldWidths) {
      this.animate(visible, previous, arrivals);
      this.pending.clear();
    }
  }

  animate(visible, previous, arrivals) {
    if (!arrivals.size || this.win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const pill of visible) {
      const was = previous.get(pill);
      const id = this.order.find(id => this.pills.get(id).chip === pill);
      if (arrivals.has(id)) {
        pill.classList.add('pill-arrive');
        pill.addEventListener('animationend', () => pill.classList.remove('pill-arrive'), { once: true });
        pill.animate([{ transform: 'translateX(-10px)', opacity: 0 }, { transform: 'none', opacity: 1 }],
          { duration: 220, easing: 'ease-out' });
      } else if (was !== undefined) {
        const dx = was - pill.getBoundingClientRect().left;
        if (Math.abs(dx) > .5) pill.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }],
          { duration: 260, easing: 'cubic-bezier(.2,0,0,1)' });
      }
    }
  }

  openMore() {
    this.popup.hidden = false;
    this.more.setAttribute('aria-expanded', 'true');
    this.more.focus({ preventScroll: true });
  }

  closeMore(focus) {
    this.popup.hidden = true;
    this.more.setAttribute('aria-expanded', 'false');
    if (focus) this.more.focus({ preventScroll: true });
  }

  dispose() {
    this.query.removeEventListener?.('change', this.switchMedia);
    if (!this.bar) return;
    this.win.cancelAnimationFrame(this.frame ?? 0);
    this.stopOutside();
    this.resize.disconnect();
    this.mount(false);
    this.peopleHome.remove();
    this.pinEdge.remove();
    this.bar.remove();
  }
}
