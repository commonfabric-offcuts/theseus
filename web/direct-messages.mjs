// The private transcript owns order and paging presentation. TopicViews still
// owns admission, live revisions, unread state and the bounded working set.
const minute = 60000;
const sameDay = (a, b) => a.toDateString() === b.toDateString();
const time = new Intl.DateTimeFormat('en-US', {hour:'numeric', minute:'2-digit'});
const calendar = new Intl.DateTimeFormat('en-US', {weekday:'short', month:'short', day:'numeric'});
const exact = new Intl.DateTimeFormat(undefined, {dateStyle:'full', timeStyle:'long'});

export function bubbleRows(items, viewer, unread, today = new Date()) {
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const rows = [];
  for (const item of [...items].sort((a,b) => a.seq - b.seq)) {
    const date = new Date(item.sent_ms);
    const previous = rows.at(-1);
    const gap = previous ? item.sent_ms - previous.item.sent_ms : Infinity;
    const same = previous && sameDay(date, previous.date);
    const joined = same && gap >= 0 && gap <= 10 * minute && previous.item.author_id === item.author_id;
    if (joined) previous.group = previous.group === 'last' ? 'middle' : 'first';
    const day = same && gap < 60 * minute ? null : sameDay(date,today) ? 'Today'
      : sameDay(date,yesterday) ? 'Yesterday' : calendar.format(date);
    rows.push({item, date, day, mine: item.author_id === viewer, group: joined ? 'last' : 'single',
      unread: item.id === unread});
  }
  return rows;
}

export function directAddress(peer, draft) {
  return { addressees:[peer], intent:draft.intent === 'ask' ? 'ask' : 'tell', whisper:false };
}

export function parentExcerpt(item, parent) {
  if (parent?.removal || parent?.withheld || parent?.withdrawal) return 'Message unavailable';
  const words = parent?.body ?? item.reply_to_excerpt;
  return words ? Array.from(words).slice(0,60).join('').replace(/\s+/g,' ') : 'Earlier message';
}

function element(doc, tag, className, text) {
  const el = doc.createElement(tag);
  el.className = className;
  if (tag === 'button') el.type = 'button';
  if (text) el.textContent = text;
  return el;
}

export class DirectMessages {
  constructor({ list, viewer, entries, create, remove, current, older, reply, edit, more, failed }) {
    Object.assign(this, { list, viewer, entries, create, remove, current, older, reply, edit, more, failed });
    const doc = this.doc = list.ownerDocument, win = this.win = doc.defaultView;
    list.dataset.direct = '';
    this.before = element(doc, 'button', 'dm-before', 'Earlier messages');
    this.before.onclick = () => this.load();
    this.bottom = element(doc, 'div', 'dm-dock');
    list.prepend(this.before);
    list.append(this.bottom);
    this.lines = new Map();
    this.scroll = () => {
      if (!this.visible()) return;
      // The scroll event from latest() can arrive after the header grows.
      // Only a change of position can release that bottom anchor.
      if (win.scrollY !== this.lastY)
        this.pinned = doc.scrollingElement.scrollHeight - win.scrollY - win.innerHeight < 32;
      const near = this.before.getBoundingClientRect().bottom;
      if (near > 0 && win.scrollY < this.lastY) this.load();
      this.lastY = win.scrollY;
    };
    win.addEventListener('scroll', this.scroll, { passive:true });
    // The person header, images and a growing draft can change the bottom
    // after the opening paint. Follow only while reading the newest row.
    this.resize = new win.ResizeObserver(() => {
      if (this.pinned && this.visible()) this.latest();
    });
    this.resize.observe(doc.body);
    this.resize.observe(list);
  }
  visible() { return this.current() && this.doc.body.dataset.personTab === 'messages' && this.list.isConnected; }
  dispose() {
    this.win.removeEventListener('scroll', this.scroll);
    this.resize.disconnect();
  }
  async load() {
    if (this.fetching || this.before.hidden || !this.visible()) return;
    this.fetching = true;
    this.before.setAttribute('aria-busy','true');
    try { await this.older(); }
    catch (error) { if (this.current()) this.failed(error); }
    finally {
      this.fetching = false;
      this.before.removeAttribute('aria-busy');
    }
  }
  latest() {
    if (!this.visible()) return;
    this.pinned = true;
    this.win.scrollTo({ top:this.doc.scrollingElement.scrollHeight, behavior:'instant' });
    this.lastY = this.win.scrollY;
  }
  show() {
    this.win.requestAnimationFrame(() => this.latest());
  }
  async jump(id) {
    // Resolve an unloaded parent through the same contiguous page reader.
    while (!this.entries.has(id) && this.visible() && !this.before.hidden) {
      const first = this.first;
      await this.load();
      if (first === this.first) break;
    }
    if (!this.visible()) return;
    const card = this.entries.get(id);
    if (!card) return this.failed(Error('The earlier message is unavailable.'));
    card.scrollIntoView({block:'center'});
    card.focus({preventScroll:true});
    card.animate([{outline:'3px solid var(--ink)'},{outline:'3px solid transparent'}], {duration:1200});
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
    reply.onclick = () => this.reply(item.id, card, reply);
    more.onclick = () => this.more(item.id, more);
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
      if (item.author_id === this.viewer && first?.card === card && event.timeStamp-first.at < 400 &&
          Math.hypot(event.clientX-first.x, event.clientY-first.y) < 28) {
        this.tap = null;
        this.edit(item.id);
      }
    });
  }
  paint(messages, unread, hasEarlier) {
    const { list, doc, entries, win } = this;
    const visible = this.visible();
    const follow = visible && this.first && ((this.pinned && win.scrollY === this.lastY) ||
      doc.scrollingElement.scrollHeight - win.scrollY - win.innerHeight < 32);
    const anchor = visible && !follow && [...list.querySelectorAll('.dm-bubble')].find(card => card.getBoundingClientRect().bottom > 0);
    const top = anchor && anchor.getBoundingClientRect().top;
    this.before.hidden = !hasEarlier;
    for (const [id, card] of entries) if (!messages.has(id)) {
      this.remove(card);
      entries.delete(id);
    }
    const rows = bubbleRows(messages.values(), this.viewer, unread);
    this.first = rows[0]?.item.id;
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
      if (el.textContent !== text) el.textContent = text;
      this.lines.set(key, el);
      place(el);
      return el;
    };
    for (const {item, mine, date, day, group, unread} of rows) {
      if (day) {
        const stamp = line('time'+item.id, 'time', 'dm-time', day + ' ' + time.format(date));
        if (!stamp.firstElementChild) stamp.replaceChildren(element(doc,'strong','',day), ' ' + time.format(date));
        stamp.dateTime = date.toISOString();
      }
      if (unread) line('new', 'div', 'dm-unread', 'New messages');
      if (item.reply_to && !item.removal && !item.withheld && !item.withdrawal) {
        const parent = line('reply'+item.id, 'button', 'dm-parent', '↩ ' + parentExcerpt(item, messages.get(item.reply_to)));
        parent.classList.toggle('dm-mine', mine);
        parent.onclick = () => this.jump(item.reply_to);
      }
      let card = entries.get(item.id);
      if (!card) {
        card = this.create(item);
        this.attach(card, item);
        entries.set(item.id, card);
      }
      if (card.dataset.group !== group) card.dataset.group = group;
      place(card);
    }
    for (const el of old.values()) el.remove();
    if (follow) this.latest();
    else if (anchor?.isConnected) win.scrollBy({top:anchor.getBoundingClientRect().top-top, behavior:'instant'});
  }
}
