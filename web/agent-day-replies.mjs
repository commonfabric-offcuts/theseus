import { paintCardColor } from './author-colors.mjs';
import { readFailure } from './freshness.mjs';
import { paintByline } from './message-attribution.mjs';
import { cardWordOptions, paintCardWords } from './message-card-content.mjs';
import { revisionOf } from './message-edit-writing.mjs';
import { insideMessageAvailable, insideReplyActions } from './message-windows.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';
import { timeNode } from './times.mjs';
import { paintWhisperAuthor } from './whisper-choice.mjs';

export class AgentDayReplies {
  constructor(host, opening, day) {
    Object.assign(this, { host, opening, day });
    this.rows = new Map();
    this.doc = host.ownerDocument;
    this.stream = this.doc.createElement('div');
    this.stream.className = 'cover-window-messages';
    this.more = day.control('Earlier replies', () => void this.load(true));
    this.more.hidden = true;
    this.notice = this.doc.createElement('p');
    this.notice.className = 'agent-day-feedback';
    this.notice.setAttribute('role', 'status');
    host.append(this.more, this.stream, this.notice);
  }

  async load(earlier = false) {
    if (this.readingEarlier) {
      if (!earlier) this.queuedRefresh = true;
      return;
    }
    if (earlier && (this.more.disabled || this.cursor == null)) return;
    const { day, opening } = this;
    const current = () => this.request === request && this.host.isConnected && Boolean(day.row) && day.current();
    const request = this.request = {};
    this.readingEarlier = earlier;
    this.more.disabled = true;
    try {
      const items = [];
      const oldest = this.floor;
      let cursor = earlier ? this.cursor : null;
      do {
        const page = await day.inside.read(opening, cursor, current);
        if (!current()) return;
        items.push(...page.items.filter(item => this.includeOpening || item.id !== opening.root_id));
        cursor = page.next_cursor;
      } while (!earlier && oldest !== undefined && cursor != null && cursor > oldest);
      const admitted = earlier || oldest === undefined ? items : items.filter(item => item.seq >= oldest);
      this.cursor = admitted.length < items.length ? oldest : cursor;
      const replies = earlier ? [...admitted, ...[...this.rows.values()].map(row => row.item)] : admitted;
      if (admitted.length) {
        const floor = admitted.reduce((seq, item) => Math.min(seq, item.seq), Infinity);
        this.floor = Math.min(oldest ?? Infinity, floor);
      }
      day.holdOpeningPlace(() => {
        this.notice.textContent = '';
        this.more.hidden = this.cursor == null;
        this.paint(replies);
      });
    } catch (error) {
      if (!current()) return;
      const { kind, code } = readFailure(error);
      if (kind === 'superseded') return;
      day.holdOpeningPlace(() => {
        if (['forbidden', 'authority', 'reconnect'].includes(kind) || ['NOT_FOUND', 'INVALID_ARGUMENT'].includes(code)) {
          this.paint([]);
          this.floor = this.cursor = undefined;
          this.more.hidden = true;
        }
        this.notice.textContent = 'Replies could not be read.';
      });
    } finally {
      if (current()) {
        this.readingEarlier = this.more.disabled = false;
        if (this.queuedRefresh) {
          this.queuedRefresh = false;
          void this.load();
        }
      }
    }
  }

  add(item) {
    const { day, doc } = this;
    const card = doc.createElement('article');
    card.className = 'message-card';
    card.dataset.id = item.id;
    card.dataset.coverWindowEntry = '';
    card.dataset.agentDayReply = '';
    const author = doc.createElement('header');
    author.className = 'message-author';
    const fresh = doc.createElement('span');
    fresh.className = 'cover-window-new-label';
    fresh.textContent = 'new';
    const footer = doc.createElement('div');
    footer.className = 'cover-window-message-footer';
    const current = () => day.current() && Boolean(day.row) && card.isConnected && this.rows.get(item.id) === row;
    const { footerActions, thumbs, reply } = insideReplyActions(doc, item.author_id === day.viewer, {
      thumb: () => {
        if (current()) day.inside.thumb(row.item, current, row.paint);
      },
      reply: opener => {
        if (current()) day.inside.reply(row.item, card, opener, current);
      },
    });
    if (!day.inside.reply) reply.hidden = true;
    footer.append(footerActions);
    const row = { card, author, fresh, footer, thumbs, item, current, paint: () => this.paintRow(row) };
    const words = doc.createElement('span');
    words.className = 'message-preview';
    card.append(author, words, footer);
    const edit = event => {
      const words = card.querySelector(':scope > .message-preview');
      if (!current() || card.tabIndex !== 0 || card.hasAttribute('data-card-edit') ||
          doc.getSelection()?.isCollapsed === false ||
          event.type === 'click' && !words?.contains(event.target) ||
          event.type === 'keydown' && (event.key !== 'Enter' || event.target !== card || event.isComposing ||
            event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) return;
      if (event.type === 'keydown') {
        event.preventDefault();
        event.stopPropagation();
      }
      day.inside.edit(card, event);
    };
    card.addEventListener('click', edit);
    card.addEventListener('keydown', edit);
    return row;
  }

  paintRow({ card, author, fresh, footer, thumbs, item, seen }) {
    const { day, doc } = this;
    const revision = revisionOf(item);
    paintCardColor(card, item, day.viewer, day.colorOf);
    card.tabIndex = item.author_id === day.viewer && day.inside.edit ? 0 : -1;
    const byline = JSON.stringify([item.author_id, item.writer_id, item.sent_ms, day.nameOf(item.writer_id ?? item.author_id)]);
    if (author.dataset.byline !== byline) {
      paintByline(author, item, day.nameOf);
      if (Number.isSafeInteger(item.sent_ms)) {
        const time = doc.createElement('span');
        time.className = 'message-time';
        time.append(' · ', timeNode(item.sent_ms, doc));
        author.append(time);
      }
      author.append(fresh);
      author.dataset.byline = byline;
    }
    if (item.whisper) paintWhisperAuthor(author, item, day.viewer, doc, day.nameOf);
    // The cards stay in the stream after reading. Only the red cue changes.
    const unread = item.author_id !== day.viewer && (day.inside.marked(item) ||
      item.unread === true && seen !== revision);
    card.toggleAttribute('data-cover-window-new', unread);
    fresh.hidden = !unread;
    paintCardWords(card, item, cardWordOptions(item, {
      revision, copyFences: true, editableCode: card.tabIndex === 0, displayRules: day.inside.displayRules(),
    }));
    let source = card.querySelector(':scope > .agent-day-full-reply');
    if (item.preview || item.attachments?.length) {
      if (!source) {
        source = doc.createElement('a');
        source.className = 'agent-day-full-reply';
        source.textContent = 'Open message in topic ›';
        footer.before(source);
      }
      source.href = routeHref(topicTarget(item.topic_id, item.id));
    } else source?.remove();
    day.inside.paintThumb(thumbs, item);
    day.inside.editDrawn?.(item.id, card);
  }

  paint(items) {
    const previous = this.rows;
    this.rows = new Map();
    let next = this.stream.firstElementChild;
    for (const item of items.sort((a, b) => a.seq - b.seq)) {
      if (this.rows.has(item.id) || !insideMessageAvailable(item)) continue;
      const row = previous.get(item.id) ?? this.add(item);
      if (item.removal || item.withheld || revisionOf(item) >= revisionOf(row.item)) row.item = item;
      this.rows.set(item.id, row);
      row.paint();
      if (row.card !== next) this.stream.insertBefore(row.card, next);
      this.day.inside.editMounted?.(row.card);
      next = row.card.nextElementSibling;
    }
    for (const [id, row] of previous) if (!this.rows.has(id)) {
      this.day.inside.retire(id, row.card);
      row.card.remove();
    }
    this.day.scheduleOpeningReading();
  }

  readShown() {
    for (const row of this.rows.values()) {
      const { item, card } = row, revision = revisionOf(item);
      if (row.reading || !card.hasAttribute('data-cover-window-new') || this.day.inside.marked(item) ||
          !this.day.inside.onScreen(card)) continue;
      row.reading = true;
      void this.day.inside.seen(item).then(receipt => {
        if (!row.current() || receipt?.status !== 'committed' ||
            receipt.result?.seen_revisions?.[item.id] !== revision) return;
        row.seen = revision;
        this.day.holdOpeningPlace(row.paint);
      }).finally(() => { row.reading = false; });
    }
  }

  dispose() {
    this.request = null;
    for (const [id, row] of this.rows) this.day.inside.retire(id, row.card);
    this.rows.clear();
  }
}
