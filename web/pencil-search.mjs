import { omitTitle, searchExcerpt } from './search-excerpt.mjs';
import { tagMark } from './glyphs.mjs';
import { AGENT_PALETTE } from './author-colors.mjs';

const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

// The pencil owns its query and can render only the bounded search answer.
const GROUP_LABELS = {
  knowledge: 'Knowledge',
  dossier: 'Dossiers',
  page: 'Notebook',
  file: 'Files',
  person: 'People',
  link: 'Links',
  topic: 'Topics',
  trash: 'Trash',
};
const GROUPS = Object.keys(GROUP_LABELS);
const KINDS = GROUPS.filter(kind => kind !== 'trash');
const LIMIT = 5;
const MORE_LIMIT = 30;
const PAUSE = 150;
const PARTIAL = 'Showing first matches; keep typing to narrow';

export class PencilSearch {
  constructor({ panel, input, list, status, scope, read, open, current, tab, scopeName, outcomes, factCard, modeTab, actorName, outcomeColor, research }) {
    Object.assign(this, { panel, input, list, status, scope, read, open, current, tab, scopeName, outcomes, factCard, modeTab, actorName, outcomeColor, research });
    this.active = false;
    this.everywhere = true;
    this.groups = [];
    this.rows = [];
    this.options = [];
    this.index = -1;
    this.version = 0;
    this.domReady = false;
  }

  ensureDom() {
    if (this.domReady) return;
    const { input, list, panel, scope } = this;
    const doc = list.ownerDocument;
    this.scopeRow = doc.createElement('div');
    this.scopeRow.className = 'pencil-search-scopes';
    this.scopeRow.setAttribute('role', 'group');
    this.scopeRow.setAttribute('aria-label', 'Search scope');
    const label = doc.createElement('span');
    label.textContent = 'In';
    const scopeButton = (everywhere) => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.onclick = () => {
        if (this.everywhere === everywhere) return;
        this.setEverywhere(everywhere);
        this.changed(0);
      };
      return button;
    };
    this.allButton = scopeButton(true);
    this.hereButton = scopeButton(false);
    this.scopeRow.append(label, this.allButton, this.hereButton);
    panel.insertBefore(this.scopeRow, scope);
    const layout = doc.createElement('div');
    layout.className = 'pencil-search-layout';
    this.detail = doc.createElement('div');
    this.detail.className = 'pencil-search-detail';
    this.detail.hidden = true;
    panel.insertBefore(layout, list);
    layout.append(list, this.detail);
    this.domReady = true;
    this.paintScopes();
    this.listeners = new AbortController();
    const options = { signal: this.listeners.signal };
    input.addEventListener('input', event => { if (!event.isComposing) this.changed(); }, options);
    input.addEventListener('compositionstart', () => {
      this.composing = true;
      this.changed();
    }, options);
    input.addEventListener('compositionend', () => {
      this.composing = false;
      this.changed();
    }, options);
    input.addEventListener('keydown', event => {
      this.key(event);
      this.modeTab(event);
    }, options);
    list.addEventListener('mousedown', event => { if (event.target.closest('[role=option]')) event.preventDefault(); }, options);
    list.addEventListener('click', event => {
      const option = event.target.closest('[role=option]');
      if (option && list.contains(option)) this.choose(Number(option.dataset.index));
    }, options);
  }

  setActive(active) {
    if (this.active === active) return;
    if (active) this.ensureDom();
    this.active = active;
    const activation = this.activation = Symbol();
    this.panel.hidden = !active;
    if (!active) {
      this.composing = false;
      this.outcomeList = null;
    }
    this.changed();
    if (active) {
      const current = () => this.activation === activation && this.active && this.panel.isConnected && this.current();
      void this.outcomes(current).then(answer => {
        if (!current() || !answer) return;
        this.outcomeList = answer;
        this.paintScopes();
        if (this.groups.length && !this.cardRequest) this.paint(this.groups, this.lastPaint);
      }).catch(() => {});
    }
  }

  changed(delay = PAUSE) {
    if (!this.domReady) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.version++;
    this.ready = false;
    this.cardRequest = null;
    this.card?.dispose();
    this.card = null;
    this.paintScopes();
    const query = this.input.value.trim();
    if (query.toLowerCase() === 'tag:' && this.everywhere) this.setEverywhere(false);
    this.paint([]);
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
      if (Array.isArray(answer.tag_suggestions)) {
        this.paint([], { suggestions: answer.tag_suggestions });
        return;
      }
      const byKind = new Map(answer.groups.map(group => [group.kind, group]));
      const groups = GROUPS.flatMap(kind => {
        const group = byKind.get(kind);
        return group?.results.length ? [{ ...group, results: group.results.slice(0, LIMIT) }] : [];
      });
      const scope = this.everywhere ? '' : ` in ${this.scopeName()}`;
      const tag = this.tagPresentation(answer);
      const empty = tag?.empty ?? `Nothing${scope} matches "${query}".`;
      this.paint(groups, { partial: answer.partial, tagged: Boolean(answer.tag && !answer.tag_place), words: groups.length ? '' : empty,
        scopeLine: groups.length ? tag?.scopeLine : '', offerScope: true, wordTag: answer.tag_suggestion,
        researchQuery: tag ? null : query });
    } catch (error) {
      if (!current()) return;
      const words = error.details?.error?.code === 'INVALID_ARGUMENT' ? error.message : 'Search is unavailable. Edit your query to try again.';
      this.paint([], { words: words === 'Close the quoted search phrase' ? 'Keep typing to close the quote.' : words });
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
      this.paint(groups, { partial: answer.partial, tagged: Boolean(answer.tag && !answer.tag_place), selectedIndex, selected: selected?.more === group ? null : selected,
        scopeLine: this.tagPresentation(answer)?.scopeLine, offerScope: true, wordTag: this.wordTag,
        researchQuery: this.lastPaint.researchQuery });
    } catch {
      if (current()) this.status.textContent = 'Couldn’t load more matches. Try again.';
    } finally {
      this.flight = false;
      if (this.ready) this.run(this.input.value.trim());
    }
  }

  tagPresentation(answer) {
    if (typeof answer.tag !== 'string') return null;
    const outcome = this.everywhere ? '' : this.scopeName();
    const scope = outcome ? `In ${outcome}` : 'Everywhere';
    const where = outcome ? ` in ${outcome}` : '';
    const tag = `“${answer.tag}”`;
    const words = answer.tag_words && `“${answer.tag_words}”`;
    if (answer.tag_place) {
      const state = answer.tag_place.toLowerCase();
      let empty = words ? `Nothing ${state}${where} matches ${words}.` : `Nothing${where} is ${state}.`;
      if (state === 'trash') {
        const trash = outcome ? `${outcome}'s Trash` : 'your Trash';
        empty = words ? `Nothing in ${trash} matches ${words}.` : outcome ? `${trash} is empty.` : 'Your Trash is empty.';
      }
      return { scopeLine: `${scope} · ${answer.tag_place}` + (words ? ` · matching ${words}` : ''), empty };
    }
    return {
      scopeLine: `${scope} · tagged ${tag}` + (words ? ` · matching ${words}` : ''),
      empty: words ? `Nothing tagged ${tag}${where} matches ${words}.` : `Nothing${where} is tagged ${tag}.`,
    };
  }

  paint(groups, options = {}) {
    const { words = '', partial = false, tagged = false, selectedIndex, selected = null,
      offerScope = false, scopeLine = '', suggestions = [], wordTag = null, researchQuery = null } = options;
    this.lastPaint = options;
    this.groups = groups;
    this.wordTag = wordTag;
    this.rows = []; this.options = []; this.index = -1;
    const nodes = [];
    if (wordTag) {
      const row = { suggestion: wordTag, wordTag: true, title: `tag: ${wordTag.name}` };
      const option = this.option(row, 0);
      this.rows.push(row);
      this.options.push(option);
      nodes.push(option);
    }
    nodes.push(...groups.map(group => this.group(group, partial, tagged)));
    const tags = suggestions.filter(suggestion => !suggestion.place);
    const places = suggestions.filter(suggestion => suggestion.place);
    if (tags.length) nodes.push(this.suggestions('tags', `Your tags in ${this.scopeName()}`, tags));
    if (places.length) nodes.push(this.suggestions('places', 'Places', places));
    if (offerScope) {
      const row = { scope: true, title: this.everywhere ? 'Search this outcome' : 'Search everywhere' };
      const option = this.option(row, this.rows.length);
      this.rows.push(row);
      this.options.push(option);
      nodes.push(option);
    }
    const pendingResearch = this.active && this.research?.recovery;
    const research = pendingResearch?.query || (this.research && researchQuery);
    if (research) {
      const action = pendingResearch ? (pendingResearch.confirmed ? 'Open Research' : 'Check Research') : '✦ Research';
      const title = action + ` “${research}”`;
      const row = { research, title };
      const option = this.option(row, this.rows.length);
      this.rows.push(row);
      this.options.push(option);
      nodes.push(option);
    }
    this.input.removeAttribute('aria-activedescendant');
    this.input.setAttribute('aria-expanded', String(this.rows.length > 0));
    this.list.hidden = !this.rows.length;
    this.list.replaceChildren(...nodes);
    this.scope.textContent = scopeLine;
    this.scope.hidden = !scopeLine;
    this.status.textContent = partial ? PARTIAL : words;
    if (this.rows.length) {
      const retained = selected ? this.rows.findIndex(row => {
        if (selected.scope) return row.scope === true;
        if (selected.more) return row.more?.kind === selected.more.kind;
        if (selected.research) return row.research === selected.research;
        return row.kind === selected.kind && row.id === selected.id;
      }) : -1;
      const first = wordTag && this.rows.length > 1 ? 1 : 0;
      const index = retained >= 0 ? retained : Math.min(selectedIndex ?? first, this.rows.length - 1);
      // A saved request is available for recovery, but typing a new search
      // must never select it implicitly, including during the debounce.
      if (retained >= 0 || selectedIndex !== undefined || !pendingResearch || !this.rows[index].research) {
        this.select(index, index > 0);
      }
    }
  }

  group(group, partial, tagged) {
    const doc = this.list.ownerDocument;
    const section = doc.createElement('div');
    const heading = doc.createElement('h3');
    heading.id = `${this.list.id}-${group.kind}-heading`;
    heading.textContent = tagged && group.kind === 'page' ? 'Notebook pages' : GROUP_LABELS[group.kind];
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

  suggestions(kind, title, items) {
    const doc = this.list.ownerDocument;
    const section = doc.createElement('div'), heading = doc.createElement('h3');
    heading.id = `${this.list.id}-${kind}-heading`;
    heading.textContent = title;
    section.setAttribute('role', 'group');
    section.setAttribute('aria-labelledby', heading.id);
    section.append(heading);
    for (const suggestion of items) {
      const row = { suggestion, title: suggestion.name };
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

    if (row.wordTag) {
      option.className = 'pencil-search-word-tag';
      const label = doc.createElement('span'), count = doc.createElement('small');
      label.textContent = row.title;
      count.textContent = ` · ${row.suggestion.count}${row.suggestion.count_more ? '+' : ''}`;
      option.append(tagMark(doc, { class: 'glyph', 'data-glyph': 'tag', 'aria-hidden': 'true' }), label, count);
      option.tabIndex = 0;
      option.addEventListener('focus', () => this.select(index));
      option.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) this.choose(index);
      });
      return option;
    }

    const title = doc.createElement('strong');
    if (row.research) {
      option.className = 'pencil-search-research';
      title.title = title.textContent = row.title;
      const detail = doc.createElement('span');
      const outcome = this.outcomeList?.rows.find(row => row.id === this.research.workspaceId);
      detail.textContent = `${outcome?.title ?? 'This outcome'} · Findings as facts and one Notebook page`;
      option.append(title, detail);
      return option;
    }
    if (row.suggestion) {
      title.textContent = row.title;
      option.append(title);
      if (Number.isSafeInteger(row.suggestion.count)) {
        const count = doc.createElement('small');
        count.textContent = `${row.suggestion.count}${row.suggestion.count_more ? '+' : ''}`;
        option.append(count);
      }
      return option;
    }
    if (row.more || row.scope) {
      option.className = row.scope ? 'pencil-search-scope' : 'pencil-search-more';
      title.textContent = row.title;
      option.append(title);
      return option;
    }
    if (row.kind === 'knowledge') {
      title.textContent = row.words ?? row.excerpt;
      title.title = title.textContent;
      const meta = doc.createElement('span');
      meta.className = 'pencil-fact-meta';
      const chip = doc.createElement('span');
      chip.className = 'knowledge-outcome';
      chip.textContent = row.outcome.title;
      const color = this.outcomeColor(row.outcome.id) ?? this.outcomeList?.rows.find(outcome => outcome.id === row.outcome.id)?.color;
      if (AGENT_PALETTE.includes(color)) chip.dataset.color = color;
      meta.append(chip);
      for (const source of (row.sources ?? []).slice(0, 2)) {
        const preview = doc.createElement('span');
        preview.className = 'knowledge-source';
        preview.title = preview.textContent = source.label || source.ref;
        meta.append(preview);
      }
      const added = doc.createElement('span');
      added.textContent = `· ${this.actorName(row.author)}, ${date.format(row.updated_at)}`;
      meta.append(added);
      option.append(title, meta);
      return option;
    }
    const parts = searchExcerpt(doc, row);
    const card = row.kind === 'page' && row.match.field === 'card';
    const presentation = omitTitle(parts, row.title, card);
    const nameMatch = row.kind === 'person' && row.excerpt?.startsWith(row.title + ' ') &&
      row.match.end <= [...row.title].length;
    this.markMatch(title, presentation.title);
    if (row.kind === 'dossier' && row.tags?.length) {
      const line = doc.createElement('div');
      line.className = 'pencil-search-tagged-title';
      const tags = doc.createElement('span');
      tags.className = 'pencil-search-tags';
      const labels = doc.createElement('span');
      labels.textContent = row.tags.join(', ');
      labels.title = labels.textContent;
      tags.append(tagMark(doc, { class: 'glyph', 'data-glyph': 'tag', 'aria-hidden': 'true' }), labels);
      if (row.more_tags > 0) {
        const more = doc.createElement('span');
        more.textContent = `+${row.more_tags}`;
        more.setAttribute('aria-label', `${row.more_tags} more ${row.more_tags === 1 ? 'tag' : 'tags'}`);
        tags.append(more);
      }
      line.append(title, tags);
      option.append(line);
    } else option.append(title);

    const dossier = row.kind === 'dossier' || row.kind === 'trash';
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
    if (this.index !== index && !this.card) this.cardRequest = null;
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
    if (event.key === 'Tab' && this.rows[0]?.wordTag && this.current()) {
      this.options[0].focus();
    } else if (event.key === 'ArrowUp' && !this.rows.length) {
      this.tab.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!this.rows.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const index = this.index < 0 ? (step < 0 ? this.rows.length - 1 : 0)
        : (this.index + step + this.rows.length) % this.rows.length;
      this.select(index, true);
    } else if (event.key === 'Enter') {
      if (!event.repeat) this.choose(this.index, event.metaKey);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  choose(index, newTab = false) {
    const row = this.rows[index];
    if (!row || !this.active || !this.current()) return;
    if (!this.card) this.cardRequest = null;
    if (row.more) {
      this.select(index);
      return this.more(row.more, index);
    }
    if (row.scope) {
      this.setEverywhere(!this.everywhere);
      this.changed(0);
      return;
    }
    if (row.research) return this.startResearch(row, index);
    if (row.suggestion) {
      const { name, place } = row.suggestion;
      return this.chooseTag(name, place);
    }
    if (row.kind === 'knowledge') {
      this.select(index);
      return this.showFact(row);
    }
    if (!newTab) this.setActive(false);
    this.open(row, { newTab });
  }

  async startResearch(row, index) {
    if (this.researching) return;
    const version = this.version;
    const current = () => this.active && this.current() && this.version === version;
    this.researching = true;
    this.select(index);
    this.status.textContent = 'Opening the Find out dossier…';
    try {
      const { topicId, dossierId, query } = await this.research.start(row.research);
      if (!current()) return;
      const url = '?' + new URLSearchParams({ topic: topicId, message: dossierId });
      this.setActive(false);
      return this.open({ kind: 'dossier', title: `Find out: ${query}`, url, match: { dossier_id: dossierId } }, { newTab: false });
    } catch (error) {
      if (!current()) return;
      this.paint(this.groups, { ...this.lastPaint, selected: row });
      this.status.textContent = error.message;
    } finally {
      this.researching = false;
    }
  }

  async showFact(row) {
    this.card?.dispose();
    this.card = null;
    const request = this.cardRequest = Symbol();
    const current = () => this.active && this.cardRequest === request && this.current();
    try {
      const createCard = await this.factCard();
      if (!current()) return;
      const card = this.card = createCard({
        host: this.detail, current, refresh: () => this.refreshFacts(), focus: () => this.input.focus(),
        destinations: () => this.outcomeList?.rows ?? [],
      });
      await card.showCard(row.id, this.input, false, null, row.match);
    } catch {
      if (!current()) return;
      this.card?.dispose();
      this.card = null;
      this.cardRequest = null;
      this.status.textContent = 'Couldn’t open the fact. Choose it again to retry.';
    }
  }

  chooseTag(name, place = false) {
    const value = place ? name.toLowerCase() : /[\s"]/.test(name) ? JSON.stringify(name) : name;
    this.input.value = 'tag:' + value;
    this.input.focus();
    this.changed(0);
  }

  refreshFacts() {
    this.version++;
    this.ready = true;
    this.run(this.input.value.trim());
  }

  paintScopes() {
    if (!this.domReady) return;
    this.allButton.textContent = this.outcomeList ? `All my outcomes (${this.outcomeList.total})` : 'All my outcomes';
    this.hereButton.textContent = this.scopeName() || 'This outcome';
    this.allButton.setAttribute('aria-pressed', String(this.everywhere));
    this.hereButton.setAttribute('aria-pressed', String(!this.everywhere));
    const name = this.everywhere ? 'Search everywhere' : 'Search this outcome';
    this.input.setAttribute('aria-label', name);
    this.input.placeholder = name + '…';
  }

  setEverywhere(everywhere) {
    this.everywhere = everywhere;
    this.paintScopes();
  }

  dispose() {
    if (!this.domReady) return;
    this.setActive(false);
    this.listeners.abort();
    this.scopeRow.remove();
    this.detail.parentElement.replaceWith(this.list);
    this.domReady = false;
  }
}
