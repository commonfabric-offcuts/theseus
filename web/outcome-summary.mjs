import { showLine } from './lines.mjs';
import { readFailure } from './freshness.mjs';

const sections = {
  waiting: { heading: 'Waiting on you', label: count => count === 1 ? '1 waits on you' : `${count} wait on you` },
  building: { heading: 'Being built', label: count => `${count} being built` },
  new: { heading: 'New in its topics', label: count => `${count} new in its topics` },
};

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
    this.rowKeys = new Set();
    this.dialog.showModal();
    this.closeButton.focus();
    await this.page(section, ++this.generation);
  }

  async page(section, generation, cursor = null) {
    const current = () => generation === this.generation && this.current() && this.dialog.open;
    this.more.hidden = true;
    showLine(this.notice, 'Opening…');
    try {
      const page = await this.read({ section, ...(cursor === null ? {} : { cursor }), limit: 20 });
      if (!current()) return;
      for (const item of page.items) {
        const key = item.message_id ?? item.topic_id ?? item.number;
        if (this.rowKeys.has(key)) continue;
        this.rowKeys.add(key);
        this.list.append(this.row(section, item, current));
      }
      showLine(this.notice, this.list.childElementCount ? '' : 'Nothing to show.');
      if (page.next_cursor !== null) {
        this.more.hidden = false;
        this.more.textContent = 'More';
        this.more.onclick = () => void this.page(section, generation, page.next_cursor);
      }
    } catch (error) {
      if (!current()) return;
      if (['forbidden', 'authority'].includes(readFailure(error).kind)) return this.fence();
      showLine(this.notice, error);
      this.more.hidden = false;
      this.more.textContent = 'Retry';
      this.more.onclick = () => void this.page(section, generation, cursor);
    }
  }

  row(section, item, current) {
    const row = this.make('li');
    const label = section === 'building' ? `${item.number} · ${item.title}`
      : section === 'new' ? `${item.title} · ${item.unread} new` : item.title;
    const open = this.make('button', label);
    open.type = 'button';
    open.className = 'link-button';
    open.onclick = async () => {
      if (current() && await this.close() && this.current()) this.navigate(section, item, this.opener);
    };
    row.append(open);
    if (section !== 'waiting' || !item.message_id || item.question === undefined) return row;
    const question = this.make('p', item.question);
    if (item.by) question.prepend(this.make('strong', `${this.named(item.by)} · `));
    const answer = this.make('button', 'Answer');
    answer.type = 'button';
    const replyHost = this.make('div');
    answer.onclick = async () => {
      if (!current() || answer.disabled) return;
      const opening = this.beginAnswer(answer);
      const ownsReply = () => current() && this.answerOpening === opening;
      try {
        if (this.openReply && this.openReply !== item.message_id && !await this.keepReply(this.openReply)) return;
        if (!ownsReply()) return;
        this.openReply = item.message_id;
        const settle = () => {
          if (!current()) return;
          const focus = row.contains(row.ownerDocument.activeElement);
          row.remove();
          if (this.openReply === item.message_id) this.openReply = null;
          if (focus) this.closeButton.focus();
          if (!this.list.childElementCount) showLine(this.notice, 'Nothing to show.');
          void this.update();
        };
        if (await this.reply(item, replyHost, answer, ownsReply, settle) === false && ownsReply()) settle();
      } catch (error) {
        if (!ownsReply()) return;
        if (['forbidden', 'authority'].includes(readFailure(error).kind)) return this.fence();
        showLine(this.notice, error);
      } finally {
        if (ownsReply()) answer.disabled = false;
      }
    };
    row.append(question, answer, replyHost);
    return row;
  }
}
