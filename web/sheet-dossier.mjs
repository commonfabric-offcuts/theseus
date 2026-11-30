import { checkedView } from './freshness.mjs';
import { cardWordOptions, paintCardWords } from './message-card-content.mjs';
import { ReadThrough } from './read-through.mjs';
import { timeNode } from './times.mjs';

export function conversationReadThrough(api, bootstrap) {
  return new ReadThrough({ send: (topicId, from, seq) => {
    const { authority_id, authority_epoch } = bootstrap.authority;
    return api.command({ v: 1, instance_id: bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'topic.read_through',
      target: { topic_id: topicId }, expected: { authority: { authority_id, authority_epoch } }, args: { from_seq: from, seq } });
  } });
}

// The confirmed post owns this snapshot. Opening and closing the sheet
// changes visibility, while New question discards the snapshot.
export class SheetDossier {
  constructor({ host, api, bootstrap, current, seen, actorName, displayRules }) {
    Object.assign(this, { host, api, bootstrap, current, seen, actorName, displayRules });
    this.document = host.ownerDocument;
    this.window = this.document.defaultView;
    this.status = host.querySelector('[role=status]');
    this.scroll = host.querySelector('[data-dossier-scroll]');
    this.cards = host.querySelector('[data-dossier-cards]');
    this.more = host.querySelector('button');
    this.observe = () => this.noteRead();
    this.half = new this.window.IntersectionObserver(this.observe, { root: this.scroll, threshold: [0, 0.5] });
    this.resize = new this.window.ResizeObserver(this.observe);
    this.resize.observe(this.scroll);
    this.scroll.addEventListener('scroll', this.observe, { passive: true });
    this.document.addEventListener('visibilitychange', this.observe);
    this.window.addEventListener('focus', this.observe);
    this.depart = () => this.dispose();
    this.window.addEventListener('pagehide', this.depart, { once: true });
    this.more.addEventListener('click', () => this.read(this.cursor));
    this.entries = new Map();
  }

  show(posted, active) {
    if (this.posted !== posted) {
      this.posted = posted;
      this.cursor = this.flight = null;
      this.cards.replaceChildren();
      this.entries.clear();
      this.status.textContent = '';
      this.more.hidden = true;
      this.half.disconnect();
    }
    this.host.hidden = !posted || !active;
    if (this.host.hidden) return;
    if (!this.entries.size && !this.flight && !this.status.textContent) this.read();
    this.noteRead();
  }

  async read(cursor = null) {
    if (!this.posted || this.flight || this.host.hidden || !this.current()) return;
    const posted = this.posted, flight = this.flight = {};
    const { topicId, rootId } = posted;
    this.more.disabled = true;
    this.status.textContent = 'Reading dossier…';
    try {
      const page = checkedView(await this.api.view('topic_messages', {
        topic_id: topicId, dossier_id: rootId, limit: 12, ...(cursor !== null && { cursor }),
      }), this.bootstrap.instance_id);
      if (this.flight !== flight) return;
      if (!Array.isArray(page.items) || cursor === null && !page.items.some(item => item.id === rootId) ||
          page.items.some(item => item.topic_id !== topicId || item.stack_position?.root_id !== rootId))
        throw Error('The dossier identity could not be confirmed.');
      this.add(page.items, rootId);
      this.cursor = page.next_cursor ?? null;
      this.more.hidden = this.cursor === null;
      this.more.textContent = 'Earlier replies';
      this.status.textContent = '';
      this.noteRead();
    } catch {
      if (this.flight !== flight) return;
      this.status.textContent = 'The dossier could not be read.';
      this.more.textContent = 'Try again';
      this.more.hidden = false;
    } finally {
      if (this.flight === flight) {
        this.flight = null;
        this.more.disabled = false;
      }
    }
  }

  add(items, rootId) {
    const height = this.scroll.scrollHeight, top = this.scroll.scrollTop;
    for (const item of items) {
      if (this.entries.has(item.id)) continue;
      const card = this.document.createElement('article');
      const author = this.document.createElement('p');
      author.className = 'sheet-dossier-author';
      author.textContent = this.actorName?.(item.author_id) ?? item.author_id;
      if (Number.isSafeInteger(item.sent_ms)) author.append(' · ', timeNode(item.sent_ms, this.document));
      card.append(author);
      if (item.withheld || item.removal) {
        const notice = this.document.createElement('p');
        notice.textContent = item.withheld ? 'Message being edited.' : item.removal.kind === 'unsent' ? 'Message unsent.' : 'Message retracted.';
        card.append(notice);
      } else {
        paintCardWords(card, item, cardWordOptions(item, { revision: item.revision, displayRules: this.displayRules?.() }));
      }
      this.entries.set(item.id, { item, card });
      if (this.isReply(item, rootId)) {
        this.half.observe(card);
      }
    }
    const sorted = [...this.entries.values()].sort((a, b) => a.item.seq - b.item.seq);
    const oldRoot = this.cards.firstElementChild;
    this.cards.replaceChildren(...sorted.map(entry => entry.card));
    if (oldRoot && top > 0) this.scroll.scrollTop = top + this.scroll.scrollHeight - height;
  }

  isReply(item, rootId) {
    return item.id !== rootId && item.reply_to && item.author_id !== this.bootstrap.actor && !item.withheld && !item.removal;
  }

  noteRead() {
    if (this.host.hidden || !this.posted || !this.current() ||
        this.document.visibilityState !== 'visible' || !this.document.hasFocus()) return;
    const root = this.scroll.getBoundingClientRect();
    const top = Math.max(0, root.top), bottom = Math.min(this.window.innerHeight, root.bottom);
    const middle = (top + bottom) / 2;
    for (const { item, card } of this.entries.values()) {
      if (!this.isReply(item, this.posted.rootId)) continue;
      const box = card.getBoundingClientRect();
      const shown = Math.min(box.bottom, bottom) - Math.max(box.top, top);
      if (shown > 0 && (shown >= box.height / 2 || box.top <= middle && box.bottom >= middle))
        this.seen(this.posted.topicId, item.seq);
    }
  }

  dispose() {
    this.posted = this.flight = null;
    this.half.disconnect();
    this.resize.disconnect();
    this.document.removeEventListener('visibilitychange', this.observe);
    this.window.removeEventListener('focus', this.observe);
    this.window.removeEventListener('pagehide', this.depart);
    this.scroll.removeEventListener('scroll', this.observe);
  }
}
