import { arrange, bindPencilLink, isPencilClick, hasPlacement, paintMarks } from './topic-navigation.mjs';
import { menuDoor } from './menu-door.mjs';
import { datedTime, timeNode } from './times.mjs';
import { revealSelection } from './reveal.mjs';
import { waitsOn, stateLabel } from './topic-state.mjs';
import { defaultColor, messageColor } from './author-colors.mjs';
import { retiredName } from './retired-actors.mjs';
import { paintByline } from './message-attribution.mjs';

// No read function or rail DOM: TopicRail.presentation() supplies values and
// acts from the outcome's list owner.
export class OutcomeTopicCards {
  constructor({ host, doc = host.ownerDocument, color = defaultColor, named = id => id, painted = () => {}, selectTopic }) {
    Object.assign(this, { host, doc, color, named, painted, selectTopic });
    this.sections = new Map(); this.cards = new Map();
    this.items = new Map(); this.filterActor = null;
    if (selectTopic) this.installTouchSelection();
  }
  installTouchSelection() {
    const locate = target => target.closest?.('a[data-folder-selectable]');
    const phone = this.doc.defaultView?.matchMedia?.('(max-width: 760px)');
    const section = this.host.parentElement;
    let held = false;
    section.addEventListener('pointerdown', event => {
      held = false;
      this.touchCard = phone?.matches && event.isPrimary && event.pointerType === 'touch' ? locate(event.target) : null;
    }, true);
    section.addEventListener('click', event => {
      // The bar can appear under the finger. Its buttons require a new tap.
      if (!held || event.detail === 0) return;
      held = false;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    this.host.addEventListener('contextmenu', event => {
      if (this.touchCard && this.touchCard === locate(event.target)) event.preventDefault();
    });
    menuDoor(this.host, locate, card => {
      held = this.selectTopic(this.items.get(card.dataset.topicId), card, null, { hold: true });
    }, { context: false, keyboard: false, touchHold: () => phone?.matches });
  }
  node(tag, className, text) {
    const node = this.doc.createElement(tag); node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  stops() { return [...this.host.querySelectorAll('a.outcome-topic-card')]; }
  ownsKeys(at) { return this.stops().includes(at); }
  reach(card, navigate = () => {}) {
    if (!card) return false;
    card.focus({ preventScroll: true });
    if (this.doc.activeElement !== card) return false;
    this.lastTopicId = card.dataset.topicId;
    revealSelection(card); navigate(); return true;
  }
  focus({ first = false } = {}, navigate) {
    const rows = this.stops();
    return this.reach((!first && rows.find(row => row.dataset.topicId === this.lastTopicId)) || rows[0], navigate);
  }
  key(action, navigate) {
    if (!['up', 'down', 'left', 'right', 'first', 'last'].includes(action)) return false;
    const cards = this.stops(), at = this.doc.activeElement;
    if (action === 'first' || action === 'last' || !cards.includes(at)) {
      return this.reach(action === 'last' ? cards.at(-1) : cards[0], navigate);
    }
    // CSS grid rows share their top edge. Read geometry for every press, so
    // resizing, filtering and a changed order never leave a cached column count.
    const tolerance = .5, from = at.getBoundingClientRect(), center = box => (box.left + box.right) / 2;
    const boxes = cards.filter(card => card !== at).map(card => ({ card, box: card.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0);
    const horizontal = action === 'left' || action === 'right', sign = action === 'right' || action === 'down' ? 1 : -1;
    const ahead = boxes.filter(({ box }) => horizontal
      ? Math.abs(box.top - from.top) <= tolerance && sign * (center(box) - center(from)) > tolerance
      : sign * (box.top - from.top) > tolerance);
    const rowDistance = horizontal ? 0 : Math.min(...ahead.map(({ box }) => Math.abs(box.top - from.top)));
    const next = ahead.filter(({ box }) => horizontal || Math.abs(Math.abs(box.top - from.top) - rowDistance) <= tolerance)
      .sort((a, b) => Math.abs(center(a.box) - center(from)) - Math.abs(center(b.box) - center(from)) || a.box.left - b.box.left)[0]?.card;
    // At an edge the card still owns the arrow; neither a rail nor the
    // page-wide fallback may take it. No movement notification is sent.
    return next ? this.reach(next, navigate) : true;
  }
  paint(presentation) {
    this.presentation = presentation; this.items.clear();
    const sections = [], ids = new Set();
    for (const list of presentation?.groups ?? []) {
      let section = this.sections.get(list.name);
      if (!section) {
        const host = this.node('section', 'outcome-topic-group');
        const toggle = this.node('button', 'outcome-topic-toggle'); toggle.type = 'button';
        const grid = this.node('div', 'outcome-topic-grid');
        const more = this.node('button', 'outcome-topic-more', 'More topics'); more.type = 'button';
        host.append(toggle, grid, more); section = { host, toggle, grid, more }; this.sections.set(list.name, section);
      }
      const { host, toggle, grid, more } = section;
      toggle.hidden = !list.toggle;
      if (list.toggle) {
        toggle.textContent = list.label;
        toggle.setAttribute('aria-expanded', String(list.opened));
        toggle.onclick = list.toggle;
      }
      const rows = list.rows.map(({ href, activate, compose, canCompose, item }) => {
        ids.add(item.id);
        this.items.set(item.id, item);
        let card = this.cards.get(item.id);
        if (!card) {
          card = this.node('a', 'outcome-topic-card');
          card.dataset.topicId = item.id;
          card.draggable = false;
          this.cards.set(item.id, card);
        }
        card.toggleAttribute('data-folder-selectable', Boolean(this.selectTopic) && hasPlacement(item));
        card.href = href;
        bindPencilLink(card, compose, canCompose);
        card.onclick = event => {
          const touch = event?.detail > 0 && this.touchCard === card;
          this.touchCard = null;
          if ((compose && isPencilClick(event)) || !this.selectTopic?.(item, card, event, { touch })) return activate(event);
        };
        card.onfocus = () => { this.lastTopicId = item.id; };
        const latest = item.latest_message;
        const color = latest ? messageColor(latest, presentation.reader, this.color) : null;
        const writerName = latest?.writer_id ? this.named(latest.writer_id) : null;
        const waiting = waitsOn(item);
        const stateWords = item.state && item.state !== 'active' || waiting.length ? stateLabel(item, presentation.reader, this.named) : '';
        const signature = JSON.stringify([item, href, color, latest ? this.named(latest.author_id) : null, writerName, stateWords]);
        if (card.drawn !== signature) {
          const title = this.node('span', 'outcome-topic-title', item.title);
          const unread = paintMarks(title, item, presentation.reader);
          card.toggleAttribute('data-unread', Boolean(unread));
          if (item.aliases_truncated && hasPlacement(item)) {
            const more = 'Also in more folders than shown';
            title.append(this.node('span', 'sr-only', ' · ' + more));
          }
          const meta = this.node('span', 'outcome-topic-meta');
          const n = Number.isSafeInteger(item.message_count) ? item.message_count : 0;
          card.dataset.sheets = String(n >= 10 ? 2 : n >= 2 ? 1 : 0);
          meta.append(this.node('span', '', `${n} message${n === 1 ? '' : 's'}`));
          if (Number.isSafeInteger(item.activity_ms) && item.activity_ms > 0) {
            const time = timeNode(item.activity_ms, this.doc); time.setAttribute('aria-label', `Last activity: ${datedTime(item.activity_ms)}`); meta.append(time);
          }
          const line = this.node('span', 'outcome-topic-latest');
          if (latest?.opening && !latest.withheld && !latest.removed) {
            const person = latest.author_history;
            const who = this.node('b', 'who', latest.author_id === presentation.reader ? 'You'
              : person?.retired && person.actor_id === latest.author_id ? retiredName(person) : this.named(latest.author_id));
            if (latest.writer_id) paintByline(who, latest, id => this.named(id));
            if (color) line.classList.add(`agent-${color}`);
            else line.classList.add('person');
            line.append(who, this.doc.createTextNode(' ' + latest.opening));
          } else line.hidden = true;
          const footer = this.node('span', 'outcome-topic-footer');
          const state = this.node('span', 'outcome-topic-state', stateWords);
          state.classList.toggle('mine', waiting.includes(presentation.reader));
          footer.append(state);
          if (Number.isSafeInteger(latest?.sent_ms) && latest.sent_ms > 0) footer.append(timeNode(latest.sent_ms, this.doc));
          card.replaceChildren(title, line, meta, footer); card.drawn = signature;
        }
        return card;
      });
      arrange(grid, rows, this.doc.activeElement);
      more.hidden = !list.more;
      more.onclick = async () => {
        const before = new Set(this.cards.keys());
        await list.more?.();
        if (this.doc.activeElement === more && more.hidden) {
          ([...this.cards].find(([id]) => !before.has(id))?.[1] ?? grid.children[0])?.focus();
        }
      };
      more.setAttribute('aria-disabled', String(presentation.busy));
      sections.push(host);
    }
    for (const [id] of this.cards) if (!ids.has(id)) this.cards.delete(id);
    this.notice ??= this.node('p', 'notice'); this.notice.setAttribute('role', 'status');
    this.notice.hidden = !presentation?.message;
    this.notice.textContent = presentation?.message ?? '';
    this.retry ??= this.node('button', '', 'Retry topics'); this.retry.type = 'button';
    this.retry.hidden = !presentation?.retry; this.retry.onclick = presentation?.retry;
    this.empty ??= this.node('p', 'empty'); this.empty.hidden = !presentation || ids.size > 0 || !this.notice.hidden;
    this.empty.textContent = presentation && !presentation.started ? 'Loading topics…' : 'No topics in this list.';
    arrange(this.host, [...sections, this.notice, this.retry, this.empty]);
    this.filter(this.filterActor); this.painted(presentation);
  }

  filter(actor) {
    this.filterActor = actor;
    for (const [id, card] of this.cards) card.classList.toggle('outcome-topic-dim', Boolean(actor) && !waitsOn(this.items.get(id)).includes(actor));
  }

  repaint() { this.paint(this.presentation); }
}
