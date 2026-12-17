import { caretRect } from './notebook-caret.mjs';
import { checkedView } from './freshness.mjs';
import { revealSelection } from './reveal.mjs';

const wordStart = /(?:^|\s)#(\p{L}[\p{L}\p{M}\p{N}]*)$/u;
const wordPart = /^[\p{L}\p{M}\p{N}]*/u;

function queryAt(field) {
  const end = field.selectionEnd;
  if (end !== field.selectionStart) return null;
  const before = field.value.slice(0, end).match(wordStart)?.[1];
  if (!before) return null;
  const after = field.value.slice(end).match(wordPart)[0];
  const words = before + after;
  if (words.toLowerCase() === 'img' || words.startsWith('img') || [...words].length > 256) return null;
  return { start: end - before.length - 1, end: end + after.length, words };
}

function sameQuery(a, b) {
  return a?.start === b?.start && a?.end === b?.end && a?.words === b?.words;
}

export const destinationName = ({ outcome, topic }) => `${outcome} › ${topic}`;

export class PencilDestination {
  constructor({ field, api, instance, source, admits, choose }) {
    Object.assign(this, { field, api, instance, source, admits, choose });
    const doc = field.ownerDocument;
    this.list = doc.createElement('div');
    this.list.id = field.id + '-destinations';
    this.list.className = 'mention-pick pencil-post-options';
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', 'Topics and outcomes');
    this.list.hidden = true;
    this.list.addEventListener('mousedown', event => event.preventDefault());
    field.after(this.list);
    this.place = () => {
      if (this.list.hidden) return;
      const box = field.parentElement.getBoundingClientRect();
      const line = caretRect(field);
      if (!line || !box.height) return;
      const below = box.bottom - line.bottom - 5, above = line.top - box.top - 5;
      const flip = below < Math.min(this.list.scrollHeight, 13 * parseFloat(doc.defaultView.getComputedStyle(doc.documentElement).fontSize))
        && above > below;
      this.list.toggleAttribute('data-above', flip);
      this.list.style.top = (flip ? above : box.height - below) + 'px';
      this.list.style.setProperty('--picker-space', Math.max(0, flip ? above : below) + 'px');
    };
    this.resize = new ResizeObserver(this.place);
    field.addEventListener('scroll', this.place);
    field.addEventListener('blur', event => { if (!this.list.contains(event.relatedTarget)) this.close(); });
    field.addEventListener('click', () => this.update());
    field.addEventListener('keyup', event => {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) this.update();
    });
    field.addEventListener('compositionstart', () => { this.composing = true; this.close(); });
    field.addEventListener('compositionend', () => { this.composing = false; this.update(); });
  }

  close() {
    clearTimeout(this.timer);
    this.reading?.abort();
    this.reading = null;
    this.query = null;
    this.dismissed = null;
    if (this.list.hidden) return;
    this.resize.disconnect();
    this.list.hidden = true;
    this.list.replaceChildren();
    if (this.field.getAttribute('aria-controls') !== this.list.id) return;
    for (const attribute of ['aria-controls', 'aria-autocomplete', 'aria-activedescendant']) this.field.removeAttribute(attribute);
    this.field.setAttribute('aria-expanded', 'false');
  }

  update() {
    const query = this.admits() && !this.composing ? queryAt(this.field) : null;
    if (!query) { this.close(); return; }
    if (sameQuery(query, this.query) || sameQuery(query, this.dismissed)) return;
    this.close();
    this.query = query;
    this.rows = [];
    this.active = 0;
    this.paint('Finding destinations…');
    const reading = this.reading = new AbortController();
    const current = () => this.query === query && this.admits();
    this.timer = setTimeout(async () => {
      try {
        const topicId = this.source();
        const answer = checkedView(await this.api.view('search', { query: query.words, post_destinations: true,
          ...(topicId ? { current_topic_id: topicId } : {}),
        }, { readClass: 'foreground', whileBusy: current, signal: reading.signal }), this.instance);
        if (!current()) return;
        this.rows = answer.destinations;
        this.paint(this.rows.length ? '' : answer.partial ? 'Type more of the destination name.' : 'No matching destinations.');
      } catch {
        if (current()) this.paint('Destinations could not be read.');
      }
    }, 50);
  }

  paint(status) {
    const doc = this.field.ownerDocument;
    const nodes = this.rows.map((row, index) => {
      const button = doc.createElement('button');
      button.type = 'button'; button.tabIndex = -1;
      button.id = `${this.list.id}-${index}`;
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(index === this.active));
      button.setAttribute('aria-label', row.kind === 'topic' ? `${row.topic} in ${row.outcome}` : `${row.outcome}, Conversation`);
      const title = doc.createElement('span'), detail = doc.createElement('span');
      title.textContent = row.kind === 'topic' ? row.topic : row.outcome;
      detail.textContent = row.kind === 'topic' ? row.outcome : 'Conversation';
      detail.className = 'muted';
      button.append(title, detail);
      button.onclick = () => this.pick(row);
      return button;
    });
    if (status) {
      const notice = doc.createElement('p');
      notice.setAttribute('role', 'status');
      notice.textContent = status;
      nodes.push(notice);
    }
    this.list.replaceChildren(...nodes);
    this.list.hidden = false;
    this.resize.observe(this.field.parentElement);
    this.place();
    this.field.setAttribute('aria-controls', this.list.id);
    this.field.setAttribute('aria-expanded', 'true');
    this.field.setAttribute('aria-autocomplete', 'list');
    this.highlight();
  }

  highlight() {
    const selected = this.list.children[this.active];
    if (!selected?.id) { this.field.removeAttribute('aria-activedescendant'); return; }
    for (const option of this.list.children) option.setAttribute('aria-selected', String(option === selected));
    this.field.setAttribute('aria-activedescendant', selected.id);
    revealSelection(selected, { scroller: this.list });
  }

  key(event) {
    const { key } = event;
    if (this.list.hidden || event.isComposing || event.keyCode === 229 ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        !['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].includes(key)) return false;
    if (!this.rows.length && key !== 'Escape') return false;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'Escape') {
      const query = this.query;
      this.close();
      this.dismissed = query;
    } else if (key === 'Enter') this.pick(this.rows[this.active]);
    else {
      this.active = (this.active + (key === 'ArrowDown' ? 1 : -1) + this.rows.length) % this.rows.length;
      this.highlight();
    }
    return true;
  }

  pick(row) {
    const query = this.query;
    if (!query || !this.admits() || !sameQuery(queryAt(this.field), query)) return;
    this.close();
    this.field.focus({ preventScroll: true });
    this.choose(row, query);
  }

  dispose() {
    this.close();
    this.field.removeEventListener('scroll', this.place);
    this.list.remove();
  }
}
