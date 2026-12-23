import { messagePreview } from './message-preview.mjs';
import { showLine } from './lines.mjs';
import { readFailure } from './freshness.mjs';

const sections = {
  waiting: { heading: 'Waiting on you', label: count => count === 1 ? '1 waits on you' : `${count} wait on you` },
  building: { heading: 'Being built', label: count => `${count} being built` },
  new: { heading: 'New in its topics', label: count => `${count} new in its topics` },
};

const canAnswer = (section, item) => section === 'waiting' && Boolean(item.message_id) && item.question !== undefined;

export class OutcomeSummary {
  constructor(host, dialog, { read, current, navigate, reply, keepReply, named }) {
    this.host = host;
    this.dialog = dialog;
    this.read = read;
    this.current = current;
    this.navigate = navigate;
    this.reply = reply;
    this.keepReply = keepReply;
    this.named = named;
    this.heading = dialog.querySelector('h2');
    this.list = dialog.querySelector('ul');
    this.notice = dialog.querySelector('[role="status"]');
    this.closeButton = dialog.querySelector('[data-close]');
    this.more = dialog.querySelector('[data-more]');
    this.generation = 0;
    this.countRead = 0;
    this.pageRead = 0;
    this.buttons = new Map();
    this.separators = new Map();
    this.closeButton.onclick = () => void this.close();
    dialog.addEventListener('cancel', this.cancel = event => {
      event.preventDefault();
      void this.close();
    });
    for (const name of Object.keys(sections)) {
      const button = this.make('button');
      button.type = 'button';
      button.hidden = true;
      button.dataset.section = name;
      button.setAttribute('aria-haspopup', 'dialog');
      button.setAttribute('aria-controls', dialog.id);
      button.onclick = () => void this.show(name, button);
      this.buttons.set(name, button);
      if (host.childElementCount) {
        const separator = this.make('span', '·');
        separator.setAttribute('aria-hidden', 'true');
        separator.hidden = true;
        this.separators.set(name, separator);
        host.append(separator);
      }
      host.append(button);
    }
  }

  make(tag, words) {
    const element = this.host.ownerDocument.createElement(tag);
    if (words !== undefined) element.textContent = words;
    return element;
  }

  paint(counts = {}) {
    let shown = false;
    for (const [name, button] of this.buttons) {
      const count = counts[name], separator = this.separators.get(name);
      button.hidden = !Number.isSafeInteger(count) || count < 1;
      if (separator) separator.hidden = !shown || button.hidden;
      if (!button.hidden) {
        button.textContent = sections[name].label(count);
        shown = true;
      }
    }
    this.host.hidden = !shown;
  }

  async update() {
    const request = ++this.countRead;
    try {
      const { counts } = await this.read({});
      if (request === this.countRead && this.current()) this.paint(counts);
    } catch (error) {
      if (request === this.countRead &&
          (!this.current() || ['forbidden', 'authority'].includes(readFailure(error).kind))) this.fence();
    }
  }

  async close() {
    const closing = this.beginAnswer();
    if (this.openReply && !await this.keepReply(this.openReply)) return false;
    if (this.answerOpening !== closing) return false;
    this.generation += 1;
    this.openReply = null;
    this.dialog.close();
    if (this.opener?.isConnected && !this.opener.hidden) this.opener.focus();
    else this.host.querySelector('button:not([hidden])')?.focus();
    return true;
  }

  beginAnswer(button = null) {
    if (this.answerOpening?.button) this.answerOpening.button.disabled = false;
    const opening = this.answerOpening = { button };
    if (button) button.disabled = true;
    return opening;
  }

  fence() {
    this.beginAnswer();
    this.generation += 1;
    this.countRead += 1;
    this.dialog.close();
    this.list.replaceChildren();
    this.rows?.clear();
    this.openReply = null;
    this.paint();
  }

  dispose() {
    this.fence();
    this.dialog.removeEventListener('cancel', this.cancel);
    this.host.replaceChildren();
  }

  async show(section, opener) {
    if (!this.current() || this.dialog.open) return;
    this.opener = opener;
    this.heading.textContent = sections[section].heading;
    this.list.replaceChildren();
    this.rows = new Map();
    this.more.hidden = true;
    showLine(this.notice, 'Opening…');
    this.dialog.showModal();
    this.closeButton.focus();
    await this.page(section, ++this.generation);
  }

  reconcile(items, section, current) {
    // A move keeps the message ID. Apply the latest target and preview
    // together, only after the entire refresh has succeeded.
    const rows = new Map();
    for (const [key, item] of items) {
      const prior = this.rows.get(key);
      if (prior && prior.answerable === canAnswer(section, item)) {
        prior.update(item);
        rows.set(key, prior);
      } else rows.set(key, this.row(section, item, current));
    }
    // Remaining waits keep their sequence order. Insert only
    // new siblings, leaving a focused editor connected even mid-refresh.
    for (const [key, entry] of this.rows) {
      if (rows.get(key) === entry) continue;
      if (key === this.openReply) rows.set(key, entry);
      else entry.node.remove();
    }
    let before = null;
    for (const { node } of [...rows.values()].reverse()) {
      if (!this.list.contains(node)) this.list.insertBefore(node, before);
      before = node;
    }
    this.rows = rows;
  }

  async page(section, generation, cursor = null, depth = 1) {
    const current = () => generation === this.generation && this.current() && this.dialog.open;
    const request = ++this.pageRead;
    if (!this.more.hidden) {
      this.more.disabled = true;
      this.more.textContent = 'Loading…';
    }
    try {
      // A dossier can have more than one Ask. Settling its representative
      // can move it to an older page, so refresh through the loaded depth.
      const items = new Map();
      let next = cursor, loaded = 0;
      do {
        const page = await this.read({ section, ...(next === null ? {} : { cursor: next }), limit: 20 });
        if (!current() || request !== this.pageRead) return;
        for (const item of page.items) {
          const key = item.message_id ?? item.topic_id ?? item.number;
          if (!items.has(key)) items.set(key, item);
        }
        next = page.next_cursor;
        loaded += 1;
      } while (next !== null && loaded < depth);

      if (cursor === null) this.reconcile(items, section, current);
      else for (const [key, item] of items) {
        if (this.rows.has(key)) continue;
        const entry = this.row(section, item, current);
        this.rows.set(key, entry);
        this.list.append(entry.node);
      }
      this.loadedPages = cursor === null ? loaded : this.loadedPages + loaded;
      showLine(this.notice, this.list.childElementCount ? '' : 'Nothing to show.');
      this.more.hidden = next === null;
      if (next !== null) {
        this.more.textContent = 'More';
        this.more.onclick = () => this.page(section, generation, next);
      }
    } catch (error) {
      if (!current() || request !== this.pageRead) return;
      if (['forbidden', 'authority'].includes(readFailure(error).kind)) return this.fence();
      for (const [key, { node }] of this.rows) {
        if (!node.inert) continue;
        node.remove();
        this.rows.delete(key);
      }
      showLine(this.notice, error);
      this.more.hidden = false;
      this.more.textContent = 'Retry';
      this.more.onclick = () => this.page(section, generation, cursor, depth);
    } finally {
      if (current() && request === this.pageRead) this.more.disabled = false;
    }
  }

  row(section, item, current) {
    const row = this.make('li');
    const open = this.make('button');
    open.type = 'button';
    open.className = 'link-button';
    open.onclick = async () => {
      if (current() && await this.close() && this.current()) this.navigate(section, item, this.opener);
    };
    row.append(open);
    const answerable = canAnswer(section, item);
    const question = answerable && this.make('p');
    const answer = answerable && this.make('button', 'Answer');
    const update = next => {
      item = next;
      open.textContent = section === 'building' ? `${item.number} · ${item.title}`
        : section === 'new' ? `${item.title} · ${item.unread} new` : item.title;
      if (!answerable) return;
      const preview = messagePreview({ body: item.question });
      if (item.by) question.replaceChildren(this.make('strong', `${this.named(item.by)} · `), preview);
      else question.replaceChildren(preview);
      if (row.inert) {
        answer.textContent = 'Answer';
        answer.disabled = false;
        row.inert = false;
      }
    };
    const entry = { node: row, answerable, update };
    update(item);
    if (!answerable) return entry;
    answer.type = 'button';
    answer.dataset.answer = '';
    const replyHost = this.make('div');
    answer.onclick = async () => {
      if (!current() || answer.disabled) return;
      const opening = this.beginAnswer(answer);
      const ownsReply = () => current() && this.answerOpening === opening;
      try {
        if (this.openReply && this.openReply !== item.message_id && !await this.keepReply(this.openReply)) return;
        if (!ownsReply()) return;
        this.openReply = item.message_id;
        const settle = sent => {
          if (!current()) return;
          const focus = row.contains(row.ownerDocument.activeElement);
          // Keep the slot until its replacement arrives so the next Answer
          // button stays under the pointer. Do not accept a second send.
          if (ownsReply()) this.beginAnswer();
          row.inert = true;
          answer.disabled = true;
          if (sent) answer.textContent = 'Sent';
          if (this.openReply === item.message_id) this.openReply = null;
          if (focus) this.closeButton.focus();
          void this.update();
          return this.page(section, this.generation, null, this.loadedPages);
        };
        const opened = await this.reply(item, replyHost, answer, ownsReply, () => settle(true));
        if (opened === false && ownsReply()) await settle(false);
      } catch (error) {
        if (!ownsReply()) return;
        if (['forbidden', 'authority'].includes(readFailure(error).kind)) return this.fence();
        showLine(this.notice, error);
      } finally {
        if (ownsReply()) answer.disabled = false;
      }
    };
    row.append(question, answer, replyHost);
    return entry;
  }
}
