import { omitTitle, searchExcerpt } from './search-excerpt.mjs';

// The pencil owns its query and can render only the bounded search answer.
const KIND_LABELS = {
  dossier: 'Dossier',
  page: 'Notebook page',
  file: 'File',
  person: 'Person',
  link: 'Link',
  topic: 'Topic',
};
const KINDS = Object.keys(KIND_LABELS);
const LIMIT = 5;
const PAUSE = 150;

export class PencilSearch {
  constructor({ panel, input, list, status, read, open, current, tab, scopeName }) {
    Object.assign(this, { panel, input, list, status, read, open, current, tab, scopeName });
    this.active = false;
    this.rows = [];
    this.index = -1;
    this.version = 0;
    input.addEventListener('input', event => { if (!event.isComposing) this.changed(); });
    input.addEventListener('compositionstart', () => {
      this.composing = true;
      this.changed();
    });
    input.addEventListener('compositionend', () => {
      this.composing = false;
      this.changed();
    });
    input.addEventListener('keydown', event => this.key(event));
    list.addEventListener('mousedown', event => { if (event.target.closest('[role=option]')) event.preventDefault(); });
    list.addEventListener('click', event => {
      const option = event.target.closest('[role=option]');
      if (option && list.contains(option)) this.choose(Number(option.dataset.index));
    });
  }

  setActive(active) {
    if (this.active === active) return;
    this.active = active;
    this.panel.hidden = !active;
    if (!active) this.composing = false;
    this.changed();
  }

  changed() {
    clearTimeout(this.timer);
    this.timer = null;
    this.version++;
    this.ready = false;
    this.paint([]);
    const query = this.input.value.trim();
    if (!this.active || this.composing || [...query].length < 2) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.ready = true;
      this.run(query);
    }, PAUSE);
  }

  async run(query) {
    if (!this.ready || this.flight || !this.active || !this.current() || query !== this.input.value.trim()) return;
    this.ready = false;
    const version = this.version;
    const current = () => this.active && this.version === version && this.current();
    this.flight = true;
    try {
      const answer = await this.read(query, KINDS, LIMIT, current);
      if (!current()) return;
      const rows = KINDS.flatMap(kind =>
        (answer.groups.find(group => group.kind === kind)?.results ?? []).slice(0, LIMIT).map(row => ({ ...row, kind })));
      const empty = answer.partial ? 'Search couldn’t finish. Try a narrower search.' : `Nothing in ${this.scopeName()} matches "${query}".`;
      this.paint(rows, rows.length ? '' : empty);
    } catch (error) {
      if (!current()) return;
      const words = error.details?.error?.code === 'INVALID_ARGUMENT' ? error.message : 'Search is unavailable. Edit your query to try again.';
      this.paint([], words === 'Close the quoted search phrase' ? 'Keep typing to close the quote.' : words);
    } finally {
      this.flight = false;
      if (this.ready) this.run(this.input.value.trim());
    }
  }

  paint(rows, words = '') {
    this.rows = rows;
    this.index = -1;
    this.input.removeAttribute('aria-activedescendant');
    this.input.setAttribute('aria-expanded', String(rows.length > 0));
    this.list.hidden = !rows.length;
    this.list.replaceChildren(...rows.map((row, index) => this.option(row, index)));
    this.status.textContent = words;
    if (rows.length) this.select(0);
  }

  option(row, index) {
    const doc = this.list.ownerDocument;
    const option = doc.createElement('div');
    option.id = this.list.id + '-' + index;
    option.dataset.index = index;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');

    const title = doc.createElement('strong');
    const parts = searchExcerpt(doc, row);
    const card = row.kind === 'page' && row.match.field === 'card';
    const presentation = omitTitle(parts, row.title, card);
    const nameMatch = row.kind === 'person' && row.excerpt?.startsWith(row.title + ' ') &&
      row.match.end <= [...row.title].length;
    this.markMatch(title, presentation.title);
    option.append(title);

    const dossier = row.kind === 'dossier';
    if (!dossier) {
      const kind = doc.createElement('small');
      kind.textContent = card ? 'Notebook card' : KIND_LABELS[row.kind];
      option.append(kind);
    }
    const lead = dossier ? row.path?.at(-1) : card ? row.pageTitle : '';
    const excerpt = doc.createElement('span');
    if (row.kind === 'link') excerpt.textContent = new URL(row.match.address).host;
    else {
      if (lead) excerpt.append(lead + (presentation.excerpt.some(Boolean) ? ' · ' : ''));
      if (!nameMatch) this.markMatch(excerpt, presentation.excerpt);
    }
    if (excerpt.textContent) option.append(excerpt);
    return option;
  }

  markMatch(host, [before, hit, after]) {
    if (!hit) { host.append(before, after); return; }
    const mark = host.ownerDocument.createElement('mark');
    mark.textContent = hit;
    host.append(before, mark, after);
  }

  select(index, scroll = false) {
    this.list.children[this.index]?.setAttribute('aria-selected', 'false');
    this.index = index;
    const option = this.list.children[index];
    option.setAttribute('aria-selected', 'true');
    this.input.setAttribute('aria-activedescendant', option.id);
    if (scroll) option.scrollIntoView({ block: 'nearest' });
  }

  key(event) {
    if (!this.active || this.composing || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowUp' && !this.rows.length) {
      this.tab.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!this.rows.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      this.select((this.index + step + this.rows.length) % this.rows.length, true);
    } else if (event.key === 'Enter') {
      if (!event.repeat) this.choose(this.index);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  choose(index) {
    const row = this.rows[index];
    if (!row || !this.active || !this.current()) return;
    this.setActive(false);
    this.open(row);
  }
}
