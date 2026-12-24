// Only the brand and modal Reader reserve header space for the button.
// Other dialogs keep their own controls and local feedback.
import { observeProblems } from './api.mjs';
import { activeToastScope } from './toast-tray.mjs';

const localTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const at = time => localTime.format(time);
const interval = ({ start, end }) => Math.floor(start / 60000) === Math.floor(end / 60000)
  ? at(start) : at(start) + '–' + at(end);
const elapsed = ms => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
const phone = '(max-width: 760px)';

export class ConnectionPanel {
  constructor(doc, retry) {
    this.doc = doc;
    this.retry = retry;
    this.stopProblems = observeProblems(problem => {
      this.lastProblem = problem;
      if (this.opened) { this.paintProblem(); this.position(); }
    });
    this.dot = this.button('connection-dot', '', () => this.opened ? this.close() : this.open());
    this.dot.setAttribute('aria-haspopup', 'dialog');
    this.dot.setAttribute('aria-expanded', 'false');
    this.dot.append(this.node('span', 'connection-core'));
    this.dot.onanimationend = () => delete this.dot.dataset.pulse;
    this.place();
    this.dialogChanged = event => {
      if (event.target.tagName === 'DIALOG') this.place();
    };
    doc.addEventListener?.('close', this.dialogChanged, true);
    doc.addEventListener?.('toggle', this.dialogChanged, true);
  }

  node(tag, name, text) {
    const el = this.doc.createElement(tag);
    el.className = name;
    if (text) el.textContent = text;
    return el;
  }

  button(name, label, click) {
    const button = this.node('button', name, label);
    button.type = 'button';
    button.onclick = click;
    return button;
  }

  place() {
    const home = this.doc.querySelector?.('.connection-brand');
    if (!home) return;
    // In-place navigation clones the brand. Keep the original button with
    // its handlers, never an inert copy in the new shell.
    const clone = home.querySelector('.connection-dot');
    if (clone && clone !== this.dot) clone.remove();
    const reader = this.doc.querySelector('#reader:modal');
    const parent = reader?.querySelector('.reader-title-row') ?? home;
    if (this.dot.parentElement === parent) return;
    this.close(false);
    this.removal?.disconnect();
    this.removal = null;
    parent.append(this.dot);
    // close() queues the event. If the Reader is removed in the same turn,
    // document capture will never see that event.
    if (parent !== home) {
      this.removal = new this.doc.defaultView.MutationObserver(() => {
        if (!this.dot.isConnected || !reader.open) this.place();
      });
      // Watch this path only. New messages in the feed do not affect it.
      for (let node = parent; node; node = node.parentElement)
        this.removal.observe(node, { childList: true });
    }
  }

  open() {
    this.place();
    const doc = this.doc, win = doc.defaultView;
    const host = this.host = this.node('div', 'connection-overlay');
    host.setAttribute('popover', 'manual');
    const panel = this.panel = this.node('div', 'connection-panel');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Connection');
    const heading = this.node('h2', '', 'Connection');
    this.dismiss = this.button('connection-close', '✕', () => this.close());
    this.dismiss.setAttribute('aria-label', 'Close connection details');
    heading.append(this.dismiss);
    this.state = this.node('div', 'connection-state');
    this.title = this.node('b', '');
    this.detail = this.node('small', '');
    const words = this.node('div', '');
    words.append(this.title, this.detail);
    this.tryNow = this.button('connection-try', 'Try now', () => this.retry());
    this.state.append(this.node('i', ''), words, this.tryNow);
    this.list = this.node('ul', 'connection-rows');
    this.empty = this.node('p', 'connection-empty', 'No warnings.');
    this.problem = this.node('small', 'connection-problem');
    panel.append(heading, this.state, this.problem, this.list, this.empty);
    this.paintProblem();
    host.append(panel);
    this.opened = true;
    this.dot.setAttribute('aria-expanded', 'true');
    activeToastScope(doc).append(host);
    host.showPopover?.();
    this.render();
    this.dismiss.focus({ preventScroll: true });
    const controller = this.listeners = new AbortController();
    const options = { signal: controller.signal, capture: true };
    doc.addEventListener?.('click', event => {
      if (panel.contains(event.target) || this.dot.contains(event.target)) return;
      if (host === event.target) event.preventDefault();
      this.close();
    }, options);
    doc.addEventListener?.('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.close();
      } else if (event.key === 'Tab') {
        const controls = Array.from(panel.querySelectorAll('button:not([hidden]), a[href]'));
        if (doc.activeElement === (event.shiftKey ? controls[0] : controls.at(-1))) {
          event.preventDefault();
          (event.shiftKey ? controls.at(-1) : controls[0]).focus();
        }
      }
    }, options);
    const move = () => this.position();
    win?.addEventListener?.('resize', move, options);
    win?.addEventListener?.('scroll', move, options);
  }

  position() {
    const win = this.doc.defaultView;
    if (!win?.matchMedia || win.matchMedia(phone).matches) return;
    const r = this.dot.getBoundingClientRect(), host = this.host;
    host.style.left = Math.max(8, Math.min(r.left - 8, win.innerWidth - host.offsetWidth - 8)) + 'px';
    host.style.top = Math.max(8, Math.min(r.bottom + 6, win.innerHeight - host.offsetHeight - 8)) + 'px';
  }

  close(restore = true) {
    if (!this.opened) return;
    this.opened = false;
    this.listeners.abort();
    this.host.remove();
    this.list.replaceChildren();
    this.dot.setAttribute('aria-expanded', 'false');
    if (restore) this.dot.focus({ preventScroll: true });
  }

  paintProblem() {
    this.problem.hidden = !this.lastProblem;
    if (this.lastProblem) this.problem.textContent = 'Last problem · ' + at(this.lastProblem.time) + ' · ' + this.lastProblem.reason;
  }

  dispose() {
    this.stopProblems();
    this.close(false);
    this.doc.removeEventListener?.('close', this.dialogChanged, true);
    this.doc.removeEventListener?.('toggle', this.dialogChanged, true);
    this.removal?.disconnect();
    this.dot.remove();
  }

  row(words, began, actions, info = false) {
    const item = this.node('li', '');
    const time = this.node('time', '', at(began));
    time.dateTime = new Date(began).toISOString();
    item.append(this.node('span', '', words));
    if (info) {
      item.dataset.kind = 'info';
      const links = this.node('div', 'connection-actions');
      links.append(...actions);
      item.append(time, links);
    } else item.append(...actions, time);
    return item;
  }

  paint({ tone, title, began, held, last, now, reload, rows, refreshOnly, slow, live }) {
    const label = tone === 'red' ? 'can’t reach Theseus' : tone === 'warn'
      ? (slow ? 'slow request' : refreshOnly ? 'refresh failed' : 'reconnecting') + ' · ' + elapsed(now - began)
      : reload ? 'all good · Theseus updated' : 'all good';
    const dot = this.dot;
    if (dot.dataset.state !== tone) {
      dot.dataset.state = tone;
      delete dot.dataset.pulse;
      if (tone !== 'good') dot.dataset.pulse = '';
    }
    const name = 'Connection: ' + label;
    if (dot.title !== name) {
      dot.title = name;
      dot.setAttribute('aria-label', name);
    }
    const view = this.view;
    if (view && tone === view.tone && title === view.title && began === view.began &&
        held === view.held && live === view.live && last === view.last && rows.length === view.rows.length &&
        rows.every((row, i) => row === view.rows[i])) return;
    this.view = { tone, title, began, held, last, rows, refreshOnly, live };
    if (this.opened) this.render();
  }

  render() {
    const { tone, title, began, held, last, rows, refreshOnly, live } = this.view;
    this.state.dataset.state = tone;
    this.title.textContent = title;
    this.detail.textContent = tone === 'good'
      ? last ? 'Last interruption ' + interval(last) : ''
      : refreshOnly ? 'Since ' + at(began) + (live ? '. Live updates are on.' : '.')
      : 'Since ' + at(began) + '. ' + (held ? 'Trying again by itself; your writing is kept.'
        : 'Live updates are paused; you can still send.');
    this.tryNow.hidden = tone !== 'red';
    const focused = this.doc.activeElement;
    const inside = this.panel.contains(focused);
    for (const child of [...this.list.children]) if (!rows.includes(child)) child.remove();
    rows.forEach((row, i) => {
      if (this.list.children[i] !== row) this.list.insertBefore(row, this.list.children[i] ?? null);
    });
    this.empty.hidden = rows.length !== 0;
    if (inside && (focused.hidden || !this.panel.contains(focused))) this.dismiss.focus({ preventScroll: true });
    this.position();
  }
}
