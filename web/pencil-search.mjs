import { omitTitle, searchExcerpt } from './search-excerpt.mjs';

// The pencil owns its query and can render only the bounded search answer.
const GROUP_LABELS = {
  dossier: 'Dossiers',
  page: 'Notebook',
  file: 'Files',
  person: 'People',
  link: 'Links',
  topic: 'Topics',
};
const KINDS = Object.keys(GROUP_LABELS);
const LIMIT = 5;
const MORE_LIMIT = 30;
const PAUSE = 150;
const PARTIAL = 'Showing first matches; keep typing to narrow';

export class PencilSearch {
  constructor({ panel, input, list, status, scope, read, open, current, tab, scopeName }) {
    Object.assign(this, { panel, input, list, status, scope, read, open, current, tab, scopeName });
    this.active = false;
    this.everywhere = false;
    this.groups = [];
    this.rows = [];
    this.options = [];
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

  changed(delay = PAUSE) {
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
    }, delay);
  }

  async run(query) {
    if (!this.ready || this.flight || !this.active || !this.current() || query !== this.input.value.trim()) return;
    this.ready = false;
    const version = this.version;
    const current = () => this.active && this.version === version && this.current();
    this.flight = true;
    try {
      const answer = await this.read(query, KINDS, LIMIT, current, null, this.everywhere);
      if (!current()) return;
      const byKind = new Map(answer.groups.map(group => [group.kind, group]));
      const groups = KINDS.flatMap(kind => {
        const group = byKind.get(kind);
        return group?.results.length ? [{ ...group, results: group.results.slice(0, LIMIT) }] : [];
      });
      const scope = this.everywhere ? '' : ` in ${this.scopeName()}`;
      const tag = this.tagPresentation(answer);
      const empty = tag?.empty ?? `Nothing${scope} matches "${query}".`;
      this.paint(groups, { partial: answer.partial, words: groups.length ? '' : empty,
        scopeLine: groups.length ? tag?.scopeLine : '', offerScope: !tag });
    } catch (error) {
      if (!current()) return;
      const words = error.details?.error?.code === 'INVALID_ARGUMENT' ? error.message : 'Search is unavailable. Edit your query to try again.';
      this.paint([], { words: words === 'Close the quoted search phrase' ? 'Keep typing to close the quote.' : words,
        offerScope: this.everywhere && words === 'Choose an outcome or topic to search your tags' });
    } finally {
      this.flight = false;
      if (this.ready) this.run(this.input.value.trim());
    }
  }

  async more(group, selectedIndex) {
    if (this.flight || !group.more) return;
    const query = this.input.value.trim(), version = this.version;
    const current = () => this.active && this.version === version && this.current();
    this.flight = true;
    this.status.textContent = 'Loading more matches…';
    try {
      const answer = await this.read(query, KINDS, MORE_LIMIT, current, group.more, this.everywhere);
      if (!current()) return;
      const next = answer.groups.find(value => value.kind === group.kind);
      if (!next) throw Error('The next search page has a different kind.');
      const existing = new Set(group.results.map(row => row.id));
      const results = [...group.results, ...next.results.slice(0, MORE_LIMIT).filter(row => !existing.has(row.id))];
      const groups = this.groups.map(value => value === group ? { ...next, results, expanded: true } : value);
      const selected = this.rows[this.index];
      this.paint(groups, { partial: answer.partial, selectedIndex, selected: selected?.more === group ? null : selected,
        scopeLine: this.tagPresentation(answer)?.scopeLine, offerScope: typeof answer.tag !== 'string' });
    } catch {
      if (current()) this.status.textContent = 'Couldn’t load more matches. Try again.';
    } finally {
      this.flight = false;
      if (this.ready) this.run(this.input.value.trim());
    }
  }

  tagPresentation(answer) {
    if (typeof answer.tag !== 'string') return null;
    const place = this.scopeName();
    const tag = `“${answer.tag}”`;
    const words = answer.tag_words && `“${answer.tag_words}”`;
    return {
      scopeLine: `In ${place} · tagged ${tag}` + (words ? ` · matching ${words}` : ''),
      empty: words ? `Nothing tagged ${tag} in ${place} matches ${words}.` : `Nothing in ${place} is tagged ${tag}.`,
    };
  }

  paint(groups, { words = '', partial = false, selectedIndex = 0, selected = null, offerScope = false, scopeLine = '' } = {}) {
    this.groups = groups;
    this.rows = []; this.options = []; this.index = -1;
    const nodes = groups.map(group => this.group(group, partial));
    if (offerScope) {
      const row = { scope: true, title: this.everywhere ? 'Search this outcome' : 'Search everywhere' };
      const option = this.option(row, this.rows.length);
      this.rows.push(row);
      this.options.push(option);
      nodes.push(option);
    }
    this.input.removeAttribute('aria-activedescendant');
    this.input.setAttribute('aria-expanded', String(this.rows.length > 0));
    this.list.hidden = !this.rows.length;
    this.list.replaceChildren(...nodes);
    this.scope.textContent = scopeLine || 'Everywhere';
    this.scope.hidden = !scopeLine && !this.everywhere;
    this.status.textContent = partial ? PARTIAL : words;
    if (this.rows.length) {
      const retained = selected ? this.rows.findIndex(row => {
        if (selected.scope) return row.scope === true;
        if (selected.more) return row.more?.kind === selected.more.kind;
        return row.kind === selected.kind && row.id === selected.id;
      }) : -1;
      const index = retained >= 0 ? retained : Math.min(selectedIndex, this.rows.length - 1);
      this.select(index, index > 0);
    }
  }

  group(group, partial) {
    const doc = this.list.ownerDocument;
    const section = doc.createElement('div');
    const heading = doc.createElement('h3');
    heading.id = `${this.list.id}-${group.kind}-heading`;
    heading.textContent = GROUP_LABELS[group.kind];
    if (!partial && Number.isSafeInteger(group.total)) {
      const count = doc.createElement('span');
      count.textContent = ' ' + group.total;
      heading.append(count);
    }
    section.setAttribute('role', 'group');
    section.setAttribute('aria-labelledby', heading.id);
    section.append(heading);
    const rows = group.results.map(row => ({ ...row, kind: group.kind }));
    if (!partial && group.more && Number.isSafeInteger(group.total)) {
      rows.push({ more: group, title: group.expanded ? 'Show more' : `Show all ${group.total}` });
    }
    for (const row of rows) {
      const option = this.option(row, this.rows.length);
      this.rows.push(row);
      this.options.push(option);
      section.append(option);
    }
    return section;
  }

  option(row, index) {
    const doc = this.list.ownerDocument;
    const option = doc.createElement('div');
    option.id = this.list.id + '-' + index;
    option.dataset.index = index;
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');

    const title = doc.createElement('strong');
    if (row.more || row.scope) {
      option.className = row.scope ? 'pencil-search-scope' : 'pencil-search-more';
      title.textContent = row.title;
      option.append(title);
      return option;
    }
    const parts = searchExcerpt(doc, row);
    const card = row.kind === 'page' && row.match.field === 'card';
    const presentation = omitTitle(parts, row.title, card);
    const nameMatch = row.kind === 'person' && row.excerpt?.startsWith(row.title + ' ') &&
      row.match.end <= [...row.title].length;
    this.markMatch(title, presentation.title);
    option.append(title);

    const dossier = row.kind === 'dossier';
    if (row.kind === 'page') {
      const kind = doc.createElement('small');
      kind.textContent = card ? 'Notebook card' : 'Notebook page';
      option.append(kind);
    }
    if (this.everywhere && !dossier) {
      const location = row.kind === 'person' ? row.teamTitle || 'People directory' : row.path?.[0];
      if (location) {
        const outcome = doc.createElement('span');
        outcome.textContent = location;
        option.append(outcome);
      }
    }
    const lead = dossier ? (this.everywhere ? row.path?.join(' › ') : row.path?.at(-1)) : card ? row.pageTitle : '';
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
    this.options[this.index]?.setAttribute('aria-selected', 'false');
    this.index = index;
    const option = this.options[index];
    option.setAttribute('aria-selected', 'true');
    this.input.setAttribute('aria-activedescendant', option.id);
    if (scroll) option.scrollIntoView({ block: 'nearest' });
  }

  key(event) {
    if (!this.active || this.composing || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.shiftKey || event.metaKey && event.key !== 'Enter') return;
    if (event.key === 'ArrowUp' && !this.rows.length) {
      this.tab.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!this.rows.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      this.select((this.index + step + this.rows.length) % this.rows.length, true);
    } else if (event.key === 'Enter') {
      if (!event.repeat) this.choose(this.index, event.metaKey);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  choose(index, newTab = false) {
    const row = this.rows[index];
    if (!row || !this.active || !this.current()) return;
    if (row.more) {
      this.select(index);
      return this.more(row.more, index);
    }
    if (row.scope) {
      this.everywhere = !this.everywhere;
      this.input.setAttribute('aria-label', row.title);
      this.input.placeholder = row.title + '…';
      this.changed(0);
      return;
    }
    if (!newTab) this.setActive(false);
    this.open(row, { newTab });
  }
}
