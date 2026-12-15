const amount = (count, one, many) => count.toLocaleString() + ' ' + (count === 1 ? one : many);

export class WikiSuggestions {
  constructor(queue) {
    this.queue = queue;
    this.id = queue.suggestionKey;
    this.root = queue.node('section', 'wiki-suggestions');
    this.root.setAttribute('aria-label', 'Possible new wikis');
    this.root.hidden = true;
    this.items = [];
    this.count = 0;
    this.selected = null;
  }

  dispose() { this.reading?.abort(); }

  currentSuggestion() {
    return this.items.find(item => item.id === this.selected) ?? this.items[0];
  }

  bannerKey(suggestion) {
    const queue = this.queue;
    const locked = Boolean(queue.pendingActions.get(this.id) || this.refreshing);
    return suggestion && JSON.stringify([suggestion, queue.wikiName, this.canCreate, this.canDismiss, locked]);
  }

  async load(more = false) {
    const queue = this.queue;
    const cursor = more ? this.cursor : null;
    if (more && (!cursor || this.loading)) return;
    this.dispose();
    const reading = this.reading = new AbortController();
    const current = () => queue.current() && !reading.signal.aborted;
    const canPaint = async (keepBanner = true) => {
      const keepsPressedBanner = () => keepBanner && this.banner && queue.pressHold?.within(this.banner) &&
        this.bannerKey(this.currentSuggestion()) === this.drawn;
      while (current() && queue.pressing() && !keepsPressedBanner()) await queue.pressHold.over();
      return current();
    };
    if (!queue.hasSuggestions) {
      if (!await canPaint(false)) return;
      this.items = [];
      this.count = 0;
      this.selected = this.cursor = null;
      this.error = null;
      this.loading = false;
      this.paint();
      return;
    }
    this.loading = true;
    try {
      const answer = await queue.read('knowledge_wiki_suggestions', {
        wiki_id: queue.wikiId, ...(cursor ? { cursor } : {}),
      }, reading.signal, current);
      if (!current()) return;
      if (answer.wiki_id !== queue.wikiId) throw Error('These suggestions belong to a different Wiki.');
      if (!cursor) this.items = [];
      const entries = new Map(this.items.map(item => [item.id, item]));
      for (const item of answer.items) entries.set(item.id, item);
      this.items = [...entries.values()];
      this.selected = entries.has(this.selected) ? this.selected : null;
      this.count = answer.count;
      this.cursor = answer.next_cursor;
      this.canCreate = answer.can_create === true;
      this.canDismiss = answer.can_dismiss === true;
      this.error = null;
    } catch (error) {
      if (current()) this.error = error.message || 'Couldn’t read possible wikis.';
    } finally {
      if (await canPaint()) {
        this.loading = false;
        this.paint();
      }
    }
  }

  paint() {
    const queue = this.queue;
    const pending = queue.pendingActions.get(this.id);
    const suggestion = this.currentSuggestion();
    const snapshot = JSON.stringify([this.items, this.selected, this.count, this.expanded, this.cursor,
      queue.wikiName, this.canCreate, this.canDismiss, this.error, this.loading, Boolean(pending), Boolean(pending?.flight), Boolean(this.refreshing)]);
    if (snapshot === this.snapshot) return;
    this.snapshot = snapshot;
    this.root.hidden = !suggestion && !pending && !this.error;
    const locked = Boolean(pending || this.refreshing);
    const drawn = this.bannerKey(suggestion);
    // An unchanged banner stays in the page: rebuilding it under a press would lose the press.
    if (drawn !== this.drawn) this.banner = null;
    this.drawn = drawn;
    for (const child of [...this.root.children]) if (child !== this.banner) child.remove();
    if (suggestion && !this.banner) {
      const banner = this.banner = queue.node('div', 'wiki-suggestion-banner');
      const heading = queue.node('h3', 'wiki-suggestion-name', suggestion.name);
      heading.tabIndex = -1;
      const words = queue.node('div', 'wiki-suggestion-words');
      const keeps = queue.wikiName + (/s$/i.test(queue.wikiName) ? '’' : '’s') + ' Keeps';
      words.append(queue.node('p', 'knowledge-small-caps', 'Possible new wiki'), heading,
        queue.node('p', 'wiki-suggestion-count',
          amount(suggestion.count, 'fact doesn’t fit', 'facts don’t fit') + ' ' + keeps));
      banner.append(words);
      const actions = queue.node('div', 'wiki-suggestion-actions');
      if (this.canDismiss) {
        const later = queue.button('Not now', () => this.dismiss(suggestion));
        later.disabled = locked;
        actions.append(later);
      }
      if (this.canCreate && queue.startWiki) {
        const start = queue.button('Start a wiki…', () => queue.startWiki(suggestion, start));
        start.classList.add('wiki-suggestion-start');
        start.disabled = locked;
        actions.append(start);
      }
      if (actions.childElementCount) banner.append(actions);
      this.root.append(banner);
      this.heading = heading;
    }
    if (suggestion) this.paintOthers(suggestion);
    if (pending || this.error) {
      const status = queue.node('p', 'knowledge-status', pending ?
        (pending.flight ? 'Saving…' : 'The decision was not confirmed.') : this.error);
      status.setAttribute('role', 'status');
      this.root.append(status);
      if (pending && !pending.flight) this.root.append(queue.button('Retry same decision', () => this.save(pending)));
      if (!pending && this.error) this.root.append(queue.button('Retry possible wikis', () => this.load()));
    }
  }

  paintOthers(suggestion) {
    if (this.count < 2) return;
    const queue = this.queue;
    const toggle = queue.button(amount(this.count - 1, 'more possible wiki', 'more possible wikis') +
      (this.expanded ? ' · hide' : ' · show'), () => {
      this.expanded = !this.expanded;
      this.paint();
      this.moreToggle.focus({ preventScroll: true });
    }, 'knowledge-link wiki-suggestion-more');
    toggle.setAttribute('aria-expanded', String(Boolean(this.expanded)));
    this.root.append(toggle);
    this.moreToggle = toggle;
    if (!this.expanded) return;
    const list = queue.node('ul', 'wiki-suggestion-other');
    for (const item of this.items.filter(item => item.id !== suggestion.id)) {
      const row = queue.node('li', '');
      row.append(queue.button(item.name + ' · ' + amount(item.count, 'fact', 'facts'), () => {
        this.selected = item.id;
        this.expanded = false;
        this.paint();
        this.heading.focus({ preventScroll: true });
      }, 'knowledge-link'));
      list.append(row);
    }
    this.root.append(list);
    if (this.cursor) this.root.append(queue.button('More possible wikis', () => this.load(true), 'knowledge-link'));
  }

  command(kind, target, args = {}) {
    const queue = this.queue;
    return queue.envelope({
      kind, target: { wiki_id: queue.wikiId, ...target }, args, expected: {},
      operation_id: queue.doc.defaultView.crypto.randomUUID(),
    });
  }

  dismiss(suggestion) {
    const queue = this.queue;
    if (!queue.current() || !this.canDismiss || this.refreshing || queue.pendingActions.has(this.id)) return;
    const request = this.command('knowledge.dismiss_wiki_suggestion',
      { suggestion_id: suggestion.id }, { open_facts: suggestion.open_facts });
    const attempt = { name: suggestion.name, request };
    queue.pendingActions.set(this.id, attempt);
    return this.save(attempt);
  }

  async undo(name, request) {
    const queue = this.queue;
    const receipt = await queue.receipt(request);
    if (queue.wikiCurrent()) await queue.changed();
    if (receipt?.status === 'committed') {
      queue.notice('Restored “' + name + '”');
    } else if (receipt) {
      queue.notice(receipt.error?.message || 'Theseus refused to undo the Wiki decision.');
    } else {
      queue.notice('Undo was not confirmed.', () => this.undo(name, request), 'Retry Undo');
    }
  }

  async save(attempt) {
    const queue = this.queue;
    if (attempt.observer === this && attempt.flight) return;
    attempt.observer = this;
    attempt.flight ??= queue.receipt(attempt.request);
    this.paint();
    const receipt = await attempt.flight;
    if (attempt.observer !== this || queue.pendingActions.get(this.id) !== attempt) return;
    attempt.flight = null;
    if (!receipt) {
      if (queue.current()) this.paint();
      else if (queue.wikiCurrent()) queue.notice('The decision was not confirmed.', () => this.save(attempt), 'Retry');
      return;
    }
    queue.pendingActions.delete(this.id);
    if (!queue.wikiCurrent()) return;

    this.refreshing = true;
    if (receipt.status === 'committed') {
      this.selected = null;
      this.expanded = false;
      const undo = this.command('knowledge.undo_wiki_suggestion_dismiss', { operation_id: attempt.request.operation_id });
      queue.notice('Set aside “' + attempt.name + '”', () => this.undo(attempt.name, undo));
    } else {
      queue.notice(receipt.error?.message || 'Theseus refused the Wiki decision.');
    }
    if (queue.current()) this.paint();
    try {
      await queue.changed();
    } finally {
      this.refreshing = false;
      if (queue.current()) this.paint();
    }
  }
}
