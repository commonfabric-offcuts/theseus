// The private transcript owns order and paging presentation. TopicViews still
// owns admission, live revisions, unread state and the bounded working set.
import { ownWithdrawnQuestion } from './question-withdrawal.mjs';

const minute = 60000;
const sameDay = (a, b) => a.toDateString() === b.toDateString();
const time = new Intl.DateTimeFormat('en-US', {hour:'numeric', minute:'2-digit'});
const calendar = new Intl.DateTimeFormat('en-US', {weekday:'short', month:'short', day:'numeric'});
const exact = new Intl.DateTimeFormat(undefined, {dateStyle:'full', timeStyle:'long'});

const unavailable = item => Boolean(item?.removal || item?.withheld || item?.withdrawal);
const graphemes = new Intl.Segmenter(undefined, { granularity:'grapheme' });

// Inspect the source, not the rendered text of a link, code span or emphasis.
export function bigEmoji(item) {
  if (!item.body || item.preview || item.attachments?.length || unavailable(item)) return false;
  let count = 0;
  for (const {segment} of graphemes.segment(item.body.trim())) {
    if (segment === ' ') continue;
    if (++count > 3 || !/[\p{Emoji_Presentation}\uFE0F]|^[0-9#*]\u20E3$/u.test(segment)) return false;
  }
  return count > 0;
}

export function bubbleRows(items, viewer, unread, today = new Date(), gaps = new Map(), groupSender) {
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const rows = [];
  // Only count visible rows. A topic's sequence numbers include unrelated work.
  const seen = new Map();
  let interval, start = 0;
  for (const item of [...items].sort((a,b) => a.seq - b.seq)) {
    // A hidden ask can still be the boundary of a range we need to load.
    interval = gaps.get(item.seq) ?? interval;
    if (ownWithdrawnQuestion(item, viewer)) {
      // A withdrawal can arrive before updated excerpts on the replies.
      seen.set(item.id, {item, index:-1});
      continue;
    }
    const status = item.removal?.kind === 'retracted' ? 'Retracted · ' + time.format(item.removal.at_ms)
      : item.withdrawal ? item.withdrawal.note ?? 'Question withdrawn' : null;
    const date = new Date(item.sent_ms);
    const previous = rows.at(-1);
    const gap = previous ? item.sent_ms - previous.item.sent_ms : Infinity;
    const same = previous && sameDay(date, previous.date);
    if (interval) start = rows.length;
    let parent;
    if (item.reply_to && !unavailable(item)) {
      const original = seen.get(item.reply_to);
      const source = original?.item;
      const disabled = Boolean(parentHidden(item, source));
      if (!original || original.index < start || rows.length - original.index >= 3 ||
          !sameDay(date, original.row.date)) {
        parent = {text:parentExcerpt(item, source), mine:(source?.author_id ?? item.reply_to_author) === viewer, disabled};
      }
      if (original?.row && !disabled) {
        (original.replies ??= []).push(item);
        // A nearby exchange needs no controls. Once a reply reaches back,
        // include its nearby siblings too, in the same chronological order.
        if (parent) original.row.thread = original.replies;
      }
    }
    const day = same && gap < 60 * minute ? null : sameDay(date,today) ? 'Today'
      : sameDay(date,yesterday) ? 'Yesterday' : calendar.format(date);
    const row = {item, date, day, mine: item.author_id === viewer,
      unread: item.id === unread, status, interval, parent};
    seen.set(item.id, {index:rows.length, item, row});
    rows.push(row);
    interval = null;
  }
  // A later reply may put a count between two bubbles. Decide the corners
  // and the sender marks together, after all such breaks are known.
  let joined = false, sender;
  for (const [index, row] of rows.entries()) {
    const next = rows[index + 1];
    const continues = next && !row.thread && !row.status && !next.day && !next.unread &&
      !next.parent && !next.interval && row.item.author_id === next.item.author_id &&
      next.item.sent_ms >= row.item.sent_ms && next.item.sent_ms - row.item.sent_ms <= 10 * minute;
    row.group = joined ? (continues ? 'middle' : 'last') : (continues ? 'first' : 'single');
    if (groupSender && !row.mine) {
      if (!joined) {
        sender = groupSender(row.item.author_id);
        row.name = sender.name;
      }
      if (!continues) row.face = sender.face;
    }
    joined = continues;
  }
  return rows;
}

export function paintBubbleTime(stamp, day, date) {
  const clock = time.format(date);
  if (!stamp.firstElementChild || stamp.textContent !== day + ' ' + clock)
    stamp.replaceChildren(element(stamp.ownerDocument, 'strong', '', day), ' ' + clock);
  stamp.dateTime = date.toISOString();
}

export function directAddress(peer, draft) {
  return { addressees:[peer], intent:draft.intent === 'ask' ? 'ask' : 'tell', whisper:false };
}

const parentHidden = (item, parent) => item.reply_to_removal || item.reply_to_withheld ||
  item.reply_to_withdrawn || unavailable(parent);

export function parentExcerpt(item, parent) {
  if (parentHidden(item, parent)) return 'Message unavailable';
  const words = parent?.body ?? item.reply_to_excerpt;
  return words ? excerpt(words) : 'Earlier message';
}

// At most two UTF-16 units per code point. Don't copy an entire long message.
const excerpt = words => Array.from(words.slice(0,120)).slice(0,60).join('').replace(/\s+/g,' ');

function element(doc, tag, className, text) {
  const el = doc.createElement(tag);
  el.className = className;
  if (tag === 'button') el.type = 'button';
  if (text) el.textContent = text;
  return el;
}

export class DirectMessages {
  constructor({ list, viewer, entries, create, remove, current, older, connect, locate, lookup, reply, edit, more, open, failed, groupSender }) {
    Object.assign(this, { list, viewer, entries, create, remove, current, older, connect, locate, lookup, reply, edit, more, open, failed });
    const doc = this.doc = list.ownerDocument, win = this.win = doc.defaultView;
    this.groupSender = groupSender;
    list.toggleAttribute('data-dm-group', Boolean(groupSender));
    this.before = element(doc, 'button', 'dm-before', 'Earlier messages');
    this.before.onclick = () => this.load();
    this.bottom = element(doc, 'div', 'dm-dock');
    list.prepend(this.before);
    list.append(this.bottom);
    this.lines = new Map();
    this.navigation = 0;
    this.events = new win.AbortController();
    const on = (type, handler) => win.addEventListener(type, handler, {passive:true, signal:this.events.signal});
    const phoneField = target => target?.id === 'inline-writing-body' && this.bottom.contains(target) &&
      win.matchMedia('(max-width:760px)').matches;
    // Let new lines take space from the offscreen start of the transcript.
    // Measure around the field's fitter, before the browser clamps scrollY.
    this.draftOffset = 0;
    let beforeEdit;
    on('beforeinput', ({target}) => {
      beforeEdit = this.pinned && phoneField(target) ? list.getBoundingClientRect().height : null;
    });
    on('input', ({target}) => {
      if (beforeEdit == null || !this.pinned || !phoneField(target)) return;
      const {height, top} = list.getBoundingClientRect();
      const added = Math.min(height - beforeEdit, Math.max(0, -top));
      beforeEdit = null;
      if (!added) return;
      // A deletion can only return space this draft actually borrowed.
      this.draftOffset = Math.max(0, this.draftOffset + added);
      list.style.marginBlockStart = this.draftOffset ? -this.draftOffset + 'px' : '';
    });
    // Keep the same baseline through keyboard dismissal and refocus.
    // WebKit can deliver an old scroll offset after the person header grows.
    // During opening, only a reader gesture or a targeted jump releases the end.
    const release = () => {
      if (!this.visible()) return;
      this.opening = this.pinned = false;
      this.restoreStart();
    };
    on('wheel', event => { if (event.deltaY && !event.ctrlKey) release(); });
    on('touchmove', release);
    on('pointerdown', event => {
      if (event.target === doc.documentElement || event.target.closest?.('.dm-bubble,.dm-before,.dm-parent,.dm-thread')) release();
    });
    on('focusin', event => { if (event.target.closest?.('.dm-bubble,.dm-thread')) release(); });
    on('keydown', event => {
      if (event.key === 'Tab' || (!event.defaultPrevented &&
          !event.target.closest?.('input,textarea,select,[contenteditable]') &&
          ['Home','End','PageUp','PageDown','ArrowUp','ArrowDown',' '].includes(event.key))) release();
    });
    // A resizing layout viewport may leave the transcript's size unchanged.
    on('resize', () => {
      const field = doc.activeElement;
      if (!this.pinned || !phoneField(field)) return;
      // An overflowing draft is capped by the viewport, not its line count.
      if (field.scrollHeight > field.clientHeight) this.restoreStart(false);
      this.latest();
    });
    on('scroll', () => {
      if (!this.visible()) return;
      // Follow growth in ResizeObserver, never counteract scrollIntoView
      // for controls such as the Shared tab or a focused message editor.
      if (this.opening) return;
      if (win.scrollY !== this.lastY)
        this.pinned = doc.scrollingElement.scrollHeight - win.scrollY - win.innerHeight < 32;
      const near = this.before.getBoundingClientRect().bottom;
      if (near > 0 && win.scrollY < this.lastY) this.load();
      else if (win.scrollY !== this.lastY && !this.fetching) {
        for (const button of list.querySelectorAll('.dm-gap')) {
          const box = button.getBoundingClientRect();
          if (box.bottom > 0 && box.top < win.innerHeight - this.bottom.offsetHeight) {
            this.load(button, win.scrollY > this.lastY);
            break;
          }
        }
      }
      this.lastY = win.scrollY;
    });
    // The person header, images and a growing draft can change the bottom
    // after the opening paint. Follow only while reading the newest row.
    this.resize = new win.ResizeObserver(changes => {
      // Keep the status outside the colored bubble but no wider than it.
      for (const {target, borderBoxSize} of changes) {
        const label = target.nextElementSibling;
        if (label?.classList.contains('dm-status'))
          label.style.maxWidth = (borderBoxSize?.[0]?.inlineSize ?? target.offsetWidth) + 'px';
      }
      if (this.pinned && this.visible()) this.latest();
    });
    this.resize.observe(doc.body);
    this.resize.observe(list);
  }
  visible() { return this.current() && this.doc.body.dataset.personTab === 'messages' && this.list.isConnected; }
  restoreStart(keepPosition = true) {
    if (!this.draftOffset) return;
    // Give history its full extent back without moving the row under the finger.
    this.list.style.marginBlockStart = '';
    if (keepPosition && this.visible()) this.win.scrollBy({top:this.draftOffset, behavior:'instant'});
    this.draftOffset = 0;
  }
  dispose() {
    this.restoreStart(false);
    this.events.abort();
    this.resize.disconnect();
  }
  async load(button = this.before, forward = false) {
    if (this.fetching) return this.fetching;
    if (button.hidden || !this.visible()) return;
    button.setAttribute('aria-busy','true');
    this.fetching = Promise.resolve().then(() => this.visible() && button.isConnected &&
      (button === this.before ? this.older() : this.connect(button.gap, forward))).catch(error => {
      if (this.current()) this.failed(error);
    }).finally(() => {
      this.fetching = null;
      button.removeAttribute('aria-busy');
    });
    return this.fetching;
  }
  latest() {
    if (!this.visible()) return;
    this.pinned = true;
    this.win.scrollTo({ top:this.doc.scrollingElement.scrollHeight, behavior:'instant' });
    this.lastY = this.win.scrollY;
  }
  show() {
    this.restoreStart(false);
    const navigation = ++this.navigation;
    this.opening = this.pinned = true;
    this.win.requestAnimationFrame(() => {
      if (this.opening && navigation === this.navigation) this.latest();
    });
  }
  async jump(id, current = () => true) {
    const navigation = ++this.navigation;
    this.opening = this.pinned = false;
    this.restoreStart();
    const active = () => navigation === this.navigation && current() && this.visible();
    // Resolve even an evicted parent by identity, without walking the history.
    if (!this.entries.has(id) && active()) {
      try { await this.locate(id, active); }
      catch (error) { if (active()) this.failed(error); return false; }
    }
    if (!active()) return false;
    const card = this.entries.get(id);
    if (!card) { this.failed(Error('The earlier message is unavailable.')); return false; }
    card.scrollIntoView({block:'center',behavior:'instant'});
    card.focus({preventScroll:true});
    card.animate([{outline:'3px solid var(--ink)'},{outline:'3px solid transparent'}], {duration:1200});
    return true;
  }
  available(id, card) {
    const current = this.lookup(id);
    return this.visible() && this.entries.get(id) === card && current && !unavailable(current);
  }
  attach(card, item) {
    const { doc } = this;
    card.classList.add('dm-bubble');
    card.title = exact.format(item.sent_ms);
    card.tabIndex = 0;
    card.setAttribute('role','group');
    card.setAttribute('aria-label', (item.author_id === this.viewer ? 'You, ' : 'Received, ') + card.title);
    const actions = element(doc, 'span', 'dm-actions');
    const reply = element(doc, 'button', 'dm-reply', 'Reply');
    const more = element(doc, 'button', 'dm-more', '⋯');
    more.setAttribute('aria-label','Message actions');
    more.setAttribute('aria-haspopup','menu');
    const id = item.id;
    reply.onclick = () => this.available(id, card) && this.reply(id, card, reply);
    more.onclick = () => this.available(id, card) && this.more(id, more);
    actions.append(reply, more);
    card.append(actions);
    const cancel = () => { this.press = null; };
    card.addEventListener('pointerdown', event => {
      cancel();
      if (event.pointerType !== 'touch' || !event.isPrimary ||
          event.target.closest('button,a,input,textarea,video,summary,[contenteditable],.message-edit-in-card')) return;
      this.press = { x:event.clientX, y:event.clientY, at:event.timeStamp };
    });
    card.addEventListener('pointermove', event => {
      if (this.press && Math.hypot(event.clientX-this.press.x, event.clientY-this.press.y) > 8) cancel();
    });
    card.addEventListener('pointercancel', cancel);
    card.addEventListener('pointerup', event => {
      if (!this.press || event.pointerType !== 'touch') return;
      const held = event.timeStamp - this.press.at >= 400;
      cancel();
      if (held) { this.tap = null; return; }
      const first = this.tap;
      this.tap = {card, at:event.timeStamp, x:event.clientX, y:event.clientY};
      if (first?.card === card && event.timeStamp-first.at < 400 && this.available(id, card) &&
          Math.hypot(event.clientX-first.x, event.clientY-first.y) < 28) {
        this.tap = null;
        this.edit(id);
      }
    });
  }
  paintThread(details, replies) {
    if (!details.firstElementChild) {
      const toggle = element(this.doc, 'summary', 'dm-count');
      details.append(toggle);
      details.onkeydown = event => {
        if (event.key === 'Escape' && details.open) {
          details.open = false;
          toggle.focus();
        }
      };
    }
    const summary = details.firstElementChild;
    const count = replies.length + (replies.length === 1 ? ' reply' : ' replies');
    if (summary.textContent !== count) summary.textContent = count;
    // Keep the disclosure and its focused choice stable during live updates.
    const old = new Map([...details.querySelectorAll('button')].map(button => [button.dataset.reply, button]));
    let previous = summary;
    for (const reply of replies) {
      let button = old.get(reply.id);
      if (!button) {
        button = element(this.doc, 'button', 'dm-jump');
        button.dataset.reply = reply.id;
        button.onclick = () => {
          details.open = false;
          this.jump(reply.id);
        };
      }
      const text = excerpt(reply.body || 'Attachment');
      if (button.textContent !== text) button.textContent = text;
      if (previous.nextElementSibling !== button) previous.after(button);
      previous = button;
      old.delete(reply.id);
    }
    for (const button of old.values()) button.remove();
  }
  paint(messages, unread, hasEarlier, intervals = []) {
    const { list, doc, entries, win } = this;
    const visible = this.visible();
    const follow = visible && this.first && this.pinned && (this.opening || win.scrollY === this.lastY);
    const anchor = visible && !follow && [...list.querySelectorAll('.dm-bubble')].find(card => card.getBoundingClientRect().bottom > 0);
    const top = anchor && anchor.getBoundingClientRect().top;
    this.before.hidden = !hasEarlier;
    const gaps = new Map(intervals.map(gap => [gap.before, gap]));
    const rows = bubbleRows(messages.values(), this.viewer, unread, new Date(), gaps, this.groupSender);
    const retained = new Set(rows.map(row => row.item.id));
    for (const [id, card] of entries) if (!retained.has(id)) {
      this.resize.unobserve(card);
      this.remove(card);
      entries.delete(id);
    }
    this.first = rows[0]?.item.id;
    this.lastBubble = rows.at(-1)?.item;
    let cursor = this.before;
    const place = el => {
      if (cursor.nextElementSibling !== el) cursor.after(el);
      cursor = el;
    };
    const old = this.lines;
    this.lines = new Map();
    const line = (key, tag, cls, text) => {
      const el = old.get(key) ?? element(doc, tag, cls);
      old.delete(key);
      if (text !== undefined && el.textContent !== text) el.textContent = text;
      this.lines.set(key, el);
      place(el);
      return el;
    };
    for (const {item, mine, date, day, group, unread, status, interval, name, face, parent, thread} of rows) {
      if (interval) {
        const button = line('gap'+item.id,'button','dm-before dm-gap','More messages');
        button.gap = interval;
        button.onclick = () => this.load(button, true);
      }
      if (day) {
        const stamp = line('time'+item.id, 'time', 'dm-time', day + ' ' + time.format(date));
        paintBubbleTime(stamp, day, date);
      }
      if (unread) line('new', 'div', 'dm-unread', 'New messages');
      if (name) line('name'+item.id, 'div', 'dm-name', name);
      if (parent) {
        const copy = line('reply'+item.id, 'button', 'dm-parent', parent.text);
        copy.classList.toggle('dm-mine', mine);
        copy.classList.toggle('dm-own-parent', parent.mine);
        copy.disabled = parent.disabled;
        copy.setAttribute('aria-label', parent.disabled ? parent.text : 'Go to original message, ' + parent.text);
        copy.onclick = () => this.jump(item.reply_to);
      }
      let card = entries.get(item.id);
      if (!card) {
        card = this.create(item);
        this.attach(card, item);
        entries.set(item.id, card);
      }
      if (card.dataset.group !== group) card.dataset.group = group;
      if (face) card.dataset.dmFace = face;
      else delete card.dataset.dmFace;
      card.toggleAttribute('data-dm-unavailable', unavailable(item));
      card.toggleAttribute('data-dm-emoji', bigEmoji(item));
      const cue = item.preview && card.querySelector(':scope > span.message-preview-cue');
      if (cue) {
        const open = element(doc, 'button', cue.className, cue.textContent);
        const id = item.id;
        open.onclick = () => this.available(id, card) && this.open(id, card);
        cue.replaceWith(open);
      }
      place(card);
      if (thread) {
        const details = line('thread'+item.id, 'details', 'dm-thread');
        details.classList.toggle('dm-mine', mine);
        this.paintThread(details, thread);
      }
      if (status) {
        card.classList.toggle('retracted-message', item.removal?.kind === 'retracted');
        const label = line('status'+item.id, 'div', 'dm-status', status);
        label.classList.toggle('dm-mine', mine);
        if (!label.id) {
          label.id = 'dm-status-' + item.id;
          card.setAttribute('aria-describedby',label.id);
          this.resize.observe(card);
        }
      }
    }
    for (const el of old.values()) el.remove();
    if (follow) this.latest();
    else if (anchor?.isConnected) win.scrollBy({top:anchor.getBoundingClientRect().top-top, behavior:'instant'});
  }
}
