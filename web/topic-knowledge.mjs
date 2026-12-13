import { notTaken, NOT_TAKEN } from './api.mjs';
import { messageOf } from './links.mjs';
import { AGENT_PALETTE } from './author-colors.mjs';
import { searchExcerpt } from './search-excerpt.mjs';

const count = value => value.toLocaleString();
const pluralFacts = value => count(value) + (value === 1 ? ' fact' : ' facts');
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const states = { current: 'Current', superseded: 'Replaced', retired: 'Retired', wrong: 'Disputed' };

function httpUrl(words) {
  try {
    const url = new URL(words);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
  } catch { /* The source picker explains an incomplete URL on submit. */ }
  return null;
}

const messageReference = words => /^m-[a-zA-Z0-9_-]+$/.test(words) ? words : messageOf(words)?.messageId;

export class TopicKnowledge {
  constructor({ host, topic, read, envelope, send, current, updateCount, openSource, actorName, pendingActions, detail }) {
    Object.assign(this, { host, topic, read, envelope, send, current, updateCount, openSource, actorName, pendingActions, detail });
    this.doc = host.ownerDocument;
    this.groups = new Map();
    this.cursors = new Set();
    this.abort = new AbortController();
    this.cursor = null;
    this.card = this.node('aside', 'knowledge-card');
    this.card.id = detail ? 'pencil-fact-card' : 'knowledge-fact-card';
    this.card.setAttribute('aria-label', 'Fact card');
    this.card.hidden = true;
    if (detail) {
      host.replaceChildren(this.card);
      return;
    }
    this.summary = this.node('p', 'knowledge-summary');
    this.sectionCount = this.node('span', 'knowledge-section-count');
    this.status = this.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.list = this.node('div', 'knowledge-groups');
    this.list.id = 'knowledge-groups';
    this.more = this.button('More facts', () => this.load({ reset: this.retryReset }), 'knowledge-more');
    this.more.hidden = true;
    this.cardSheet = this.node('dialog', 'knowledge-card-sheet');
    this.cardSheet.setAttribute('aria-label', 'Fact details');
    this.cardSheet.addEventListener('cancel', event => {
      event.preventDefault();
      this.closeCard();
    });
    this.add = this.button('＋ Add a fact', () => this.edit(), 'knowledge-outline');
    this.add.hidden = true;
    const section = this.node('section', 'knowledge-facts');
    section.setAttribute('aria-labelledby', 'knowledge-all-facts');
    const heading = this.node('h2', 'knowledge-small-caps', 'All facts');
    heading.id = 'knowledge-all-facts';
    const head = this.node('div', 'knowledge-section-head');
    head.append(heading, this.sectionCount, this.add);
    this.columns = this.node('div', 'knowledge-columns');
    this.columns.append(this.list, this.card);
    section.append(head, this.status, this.columns, this.more);
    const eyebrow = this.node('p', 'knowledge-small-caps knowledge-eyebrow', 'Knowledge');
    host.replaceChildren(eyebrow, this.summary, section, this.cardSheet);
    this.phone = this.doc.defaultView.matchMedia('(max-width: 760px), (pointer: coarse)');
    this.syncCardPlacement = () => this.placeCard();
    this.phone.addEventListener('change', this.syncCardPlacement);
    host.hidden = false;
  }

  node(tag, classes, text = '') {
    const node = this.doc.createElement(tag);
    node.className = classes;
    node.textContent = text;
    return node;
  }

  button(text, action, classes = 'knowledge-link') {
    const button = this.node('button', classes, text);
    button.type = 'button';
    button.onclick = action;
    return button;
  }

  active() { return !this.abort.signal.aborted && this.current(); }

  async view(name, args) {
    return this.read(name, args, this.abort.signal, () => this.active());
  }

  load({ reset = false, read = null } = {}) {
    if (this.detail) return this.detail.refresh();
    if (this.loading) {
      return reset ? this.loading.catch(() => {}).then(() => {
        if (this.active()) return this.load({ reset, read });
      }) : this.loading;
    }
    this.loading = this.loadPage(reset, read).finally(() => {
      this.loading = null;
      this.more.disabled = false;
    });
    return this.loading;
  }

  async loadPage(reset, read) {
    const cursor = reset ? null : this.cursor;
    this.more.disabled = true;
    if (!read) this.status.textContent = 'Loading facts…';
    try {
      const args = { topic_id: this.topic.id, ...(cursor ? { cursor } : {}) };
      const answer = await (read ? read('knowledge', args) : this.view('knowledge', args));
      if (!this.active()) return;
      if (answer.topic_id !== this.topic.id || answer.outcome.id !== this.topic.workspace_id)
        throw Error('The facts belong to a different topic.');
      if (!cursor) {
        this.groups.clear();
        this.cursors.clear();
        this.list.replaceChildren();
      }
      for (const group of answer.groups) this.appendGroup(group);
      this.summary.textContent = answer.outcome.title + ' · ' + pluralFacts(answer.current_count);
      this.sectionCount.textContent = count(answer.current_count) + ' · by subject';
      this.updateCount(answer.current_count);
      this.add.hidden = false;
      this.cursor = this.cursors.has(answer.next_cursor) ? null : answer.next_cursor;
      this.cursors.add(this.cursor);
      this.retryReset = false;
      this.more.textContent = 'More facts';
      this.more.hidden = !this.cursor;
      this.status.textContent = this.groups.size ? '' : 'No facts in this topic yet.';
      this.restoreCardFocus();
    } catch (error) {
      if (!this.active()) return;
      if (error.details?.error?.code === 'FORBIDDEN') {
        this.cursor = null;
        this.cursors.clear();
        this.groups.clear();
        this.list.replaceChildren();
        this.dialog?.close();
        this.closeCard();
        this.add.hidden = true;
        this.summary.textContent = this.sectionCount.textContent = '';
        this.updateCount(null);
        this.more.hidden = true;
        this.status.textContent = 'Knowledge is available to outcome members.';
        return;
      }
      if (read) throw error;
      this.retryReset = reset;
      this.status.textContent = error.message || 'Couldn’t open Knowledge.';
      this.more.textContent = 'Retry';
      this.more.hidden = false;
    }
  }

  async reread(read) {
    await this.load({ reset: true, read });
    this.invalidated = false;
    await this.rereadCard(read);
  }

  async rereadCard(read) {
    if (this.active() && this.cardId) await this.showCard(this.cardId, this.cardOpener, false, read);
  }

  appendGroup({ subject, current_count: currentCount, facts }) {
    let group = this.groups.get(subject);
    if (!group) {
      const section = this.node('section', 'knowledge-group');
      const heading = this.node('h3', 'knowledge-small-caps');
      const list = this.node('ul', 'knowledge-rows');
      section.append(heading, list);
      this.list.append(section);
      group = { heading, list, seen: new Set() };
      this.groups.set(subject, group);
    }
    group.heading.replaceChildren(this.node('span', '', subject),
      this.node('span', 'knowledge-group-count', count(currentCount)));
    for (const fact of facts) {
      if (group.seen.has(fact.fact_id)) continue;
      group.seen.add(fact.fact_id);
      const row = this.node('li', 'knowledge-row');
      const line = this.node('div', 'knowledge-fact-line');
      const words = this.factButton(fact);
      line.append(words);
      if (fact.in_context) line.append(this.contextMark());
      if (fact.state === 'wrong') line.append(this.node('span', 'knowledge-disputed', 'Disputed'));
      const actions = this.button('⋯', () => this.showCard(fact.fact_id, actions, true), 'knowledge-fact-actions');
      actions.setAttribute('aria-label', 'Actions for ' + fact.words);
      actions.setAttribute('aria-controls', 'knowledge-fact-card');
      line.append(actions);
      const meta = this.node('div', 'knowledge-fact-meta');
      this.addSources(meta, fact.sources, true);
      if (meta.childElementCount) this.addSourceSeparator(meta);
      meta.append(this.node('span', '', this.actorName(fact.author_id) + ' · ' + date.format(fact.created_ms)));
      row.append(line, meta);
      if (fact.supersedes) this.appendHistory(row, fact.supersedes, fact.created_ms);
      group.list.append(row);
    }
  }

  contextMark() {
    const mark = this.node('span', 'knowledge-in-context');
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', 'In agents’ work context');
    mark.title = 'In agents’ work context';
    return mark;
  }

  factButton(fact, classes = 'knowledge-fact-words') {
    const words = this.button(fact.words, () => this.showCard(fact.fact_id, words), classes);
    words.dataset.factId = fact.fact_id;
    words.setAttribute('aria-controls', this.card.id);
    return words;
  }

  appendHistory(row, earlier, replacedMs) {
    const line = this.node('div', 'knowledge-history');
    line.append(this.factButton(earlier, 'knowledge-history-words'),
      this.node('span', '', 'replaced ' + date.format(replacedMs)));
    row.append(line);
    const more = this.button('Earlier versions ›', async () => {
      more.disabled = true;
      try {
        const fact = await this.readFact(earlier.fact_id);
        if (!this.active() || !row.isConnected) return;
        more.remove();
        if (fact.supersedes) {
          this.appendHistory(row, fact.supersedes, fact.created_ms);
          row.lastElementChild.focus();
        } else {
          line.firstElementChild.focus();
        }
      } catch {
        if (this.active()) more.textContent = 'Retry earlier versions';
      } finally { more.disabled = false; }
    }, 'knowledge-earlier');
    row.append(more);
  }

  addSourceSeparator(host) {
    const separator = this.node('span', '', '·');
    separator.setAttribute('aria-hidden', 'true');
    host.append(separator);
  }

  addSources(host, sources = [], inline = false) {
    for (const source of sources) {
      if (inline && host.childElementCount) this.addSourceSeparator(host);
      const label = source.label || source.ref;
      const url = source.kind === 'url' && httpUrl(source.ref);
      let chip;
      if (url) {
        chip = this.node('a', 'knowledge-source', label);
        chip.href = url;
        chip.target = '_blank';
        chip.rel = 'noopener noreferrer';
      } else if (['message', 'page', 'file'].includes(source.kind)) {
        chip = this.button(label, () => this.openSource(source, chip), 'knowledge-source');
      } else {
        chip = this.node('span', 'knowledge-source', label);
      }
      chip.title = label;
      host.append(chip);
    }
  }

  async readFact(id, offset, read = null) {
    const args = { fact_id: id, ...(offset === undefined ? {} : { source_offset: offset }) };
    const { fact } = await (read ? read('knowledge_fact', args) : this.view('knowledge_fact', args));
    if (fact?.fact_id !== id) throw Error('The fact card has a different identity.');
    return fact;
  }

  async showCard(id, opener, actions = false, read = null, searchHit = null) {
    let request = this.cardRequest;
    const close = this.button('Close', () => this.closeCard(), 'knowledge-outline');
    const status = this.node('p', 'knowledge-status', 'Opening fact…');
    status.setAttribute('role', 'status');
    if (!read) {
      request = this.cardRequest = Symbol();
      this.cardId = id;
      this.cardTopicId = null;
      this.cardSnapshot = null;
      if (!this.card.contains(opener)) this.cardOpener = opener;
      this.card.hidden = false;
      this.card.replaceChildren(close, status);
      this.placeCard();
      close.focus({ preventScroll: true });
      this.card.scrollIntoView({ block: 'nearest' });
    }
    const current = () => this.active() && this.cardRequest === request;
    try {
      const fact = await this.readFact(id, undefined, read);
      if (!current()) return;
      if (searchHit && (fact.state !== 'current' || fact.fact_revision !== searchHit.revision)) {
        this.cardId = null;
        status.textContent = 'This fact changed after the search. Choose a current result.';
        this.detail.refresh();
        return;
      }
      const snapshot = JSON.stringify(fact);
      if (read && this.cardSnapshot === snapshot) return;
      this.cardSnapshot = snapshot;
      this.cardTopicId = fact.topic_id;
      if (read) {
        const focused = this.card.contains(this.doc.activeElement);
        request = this.cardRequest = Symbol();
        this.card.replaceChildren(close, status);
        if (focused) close.focus({ preventScroll: true });
      }
      status.textContent = '';
      const meta = this.node('div', 'knowledge-card-meta');
      const outcome = this.node('span', 'knowledge-outcome', fact.outcome.title);
      if (AGENT_PALETTE.includes(fact.outcome.color)) outcome.dataset.color = fact.outcome.color;
      const state = this.node('span', 'knowledge-state', states[fact.state] ?? fact.state);
      state.dataset.state = fact.state;
      meta.append(outcome, state);
      if (fact.in_context) meta.append(this.contextMark());
      const sourceList = this.node('div', 'knowledge-source-list');
      this.addSources(sourceList, fact.sources);
      this.moreSources(sourceList, fact, current, status);
      const content = this.detail ? this.node('div', 'knowledge-card-content') : this.card;
      if (this.detail) this.card.append(content);
      content.append(meta, this.node('p', 'knowledge-card-words', fact.words));
      this.cardField(content, 'Sources', sourceList);
      this.cardField(content, 'Added', (fact.added_by?.name ?? fact.author_id) + ' · ' + date.format(fact.created_ms));
      if (fact.used_by.length) this.cardField(content, 'Used by', fact.used_by.map(use => use.actor?.name ?? use.user_id).join(', '));
      if (fact.replaced_by) this.cardField(content, 'Replaced by', this.factButton(fact.replaced_by));
      if (fact.supersedes) this.cardField(content, 'Earlier version', this.factButton(fact.supersedes, 'knowledge-history-words'));
      if (fact.related.length) {
        const related = this.node('div', 'knowledge-related');
        for (const other of fact.related) related.append(this.factButton(other));
        this.cardField(content, 'Related', related);
      }
      this.cardField(content, 'Who reads', fact.who_reads);
      if (fact.unchecked) this.cardField(content, 'Unchecked', fact.unchecked);
      if ((this.detail || fact.topic_id === this.topic.id) && ['current', 'wrong'].includes(fact.state)) {
        const bar = this.node('div', 'knowledge-card-actions');
        if (fact.state === 'current') bar.append(this.actionButton(fact, 'pin', fact.pinned ? 'Unpin' : 'Pin', status));
        bar.append(this.button('Correct…', () => this.edit(fact), 'knowledge-outline'),
          this.actionButton(fact, 'retire', 'Retire', status));
        if (this.detail && fact.state === 'current')
          bar.append(this.button('Link into…', () => this.link(fact), 'knowledge-outline'));
        this.card.append(bar);
        if (actions) bar.firstElementChild.focus({ preventScroll: true });
      }
      if (this.detail && !read) this.card.scrollIntoView({ block: 'nearest' });
    } catch (error) {
      if (!current()) return;
      if (read && error.details?.error?.code !== 'FORBIDDEN') throw error;
      if (error.details?.error?.code === 'FORBIDDEN') this.cardId = this.cardTopicId = null;
      this.cardSnapshot = null;
      this.card.replaceChildren(close, status);
      status.textContent = error.message || 'Couldn’t open the fact.';
    }
  }

  moreSources(host, fact, current, status) {
    if (fact.next_source_offset == null) return;
    const more = this.button('More sources', async () => {
      more.disabled = true;
      try {
        const page = await this.readFact(fact.fact_id, fact.next_source_offset);
        if (!current()) return;
        more.remove();
        this.addSources(host, page.sources);
        if (page.next_source_offset > fact.next_source_offset) this.moreSources(host, page, current, status);
      } catch (error) {
        if (current()) status.textContent = error.message;
      } finally { more.disabled = false; }
    });
    host.append(more);
  }

  cardField(host, label, content) {
    const field = this.node('div', 'knowledge-card-field');
    field.append(this.node('span', 'knowledge-small-caps', label),
      typeof content === 'string' ? this.node('span', '', content) : content);
    host.append(field);
  }

  placeCard() {
    if (this.detail) {
      this.host.hidden = this.card.hidden;
      return;
    }
    if (!this.card.hidden && this.phone.matches) {
      if (!this.cardSheet.open) {
        this.cardSheet.append(this.card);
        this.cardSheet.showModal();
      }
    } else if (this.cardSheet.open) {
      this.cardSheet.close();
      this.columns.append(this.card);
    }
  }

  closeCard() {
    this.cardRequest = null;
    this.cardId = this.cardTopicId = this.cardSnapshot = null;
    this.card.hidden = true;
    this.card.replaceChildren();
    this.placeCard();
    const opener = this.cardOpener;
    if (opener?.isConnected) opener.focus();
    else if (this.detail) this.detail.focus();
    else this.add.focus();
    this.cardOpener = null;
  }

  restoreCardFocus() {
    if (this.cardOpener?.isConnected || !this.cardOpener?.dataset.factId) return;
    this.cardOpener = Array.from(this.list.querySelectorAll('[data-fact-id]'))
      .find(button => button.dataset.factId === this.cardOpener.dataset.factId) ?? this.add;
  }

  actionButton(fact, kind, text, status) {
    const request = this.cardRequest;
    const key = fact.fact_id + ':' + kind;
    let pending = this.pendingActions.get(key);
    const control = this.button(pending ? 'Retry ' + kind : text, async () => {
      let attempt = this.pendingActions.get(key);
      if (attempt?.sending || (pending && attempt !== pending)) return;
      if (!attempt && kind === 'retire' && !this.doc.defaultView.confirm('Retire this fact?')) return;
      attempt ??= { command: this.command(kind, fact, kind === 'pin' ? { pinned: !fact.pinned } : {}) };
      attempt.sending = true;
      this.pendingActions.set(key, attempt);
      control.disabled = true;
      attempt.completion = this.write(attempt.command).then(result => {
        attempt.sending = false;
        if (!result.retry) this.pendingActions.delete(key);
        return result;
      });
      const result = await attempt.completion;
      if (!result.retry) pending = null;
      control.disabled = false;
      if (!this.active()) return;
      if (result.ok) {
        void this.load({ reset: true });
        if (this.cardId === fact.fact_id) {
          if (kind === 'retire') this.closeCard();
          else void this.showCard(fact.fact_id, this.cardOpener);
        }
      } else if (result.conflict) {
        void this.load({ reset: true });
        if (this.cardId === fact.fact_id) void this.showCard(fact.fact_id, this.cardOpener);
      } else if (request === this.cardRequest) {
        status.textContent = result.message;
        control.textContent = result.retry ? 'Retry ' + kind : text;
      } else if (this.cardId === fact.fact_id) {
        void this.showCard(fact.fact_id, this.cardOpener);
      }
    }, 'knowledge-outline');
    control.disabled = Boolean(pending?.sending);
    if (pending?.sending) void pending.completion.then(result => {
      if (!this.active() || !control.isConnected || request !== this.cardRequest) return;
      if (result.retry) {
        control.disabled = false;
        status.textContent = result.message;
      } else {
        void this.showCard(fact.fact_id, this.cardOpener);
      }
    });
    return control;
  }

  command(kind, fact, args) {
    return this.envelope({ kind: 'knowledge.' + kind,
      target: fact ? { fact_id: fact.fact_id } : { topic_id: this.topic.id },
      expected: fact ? { fact_revision: fact.fact_revision } : {}, args,
      operation_id: this.doc.defaultView.crypto.randomUUID() });
  }

  async write(operation) {
    let receipt, error;
    try {
      receipt = await this.send(operation);
      if (receipt.status === 'committed' && receipt.operation_id === operation.operation_id &&
          receipt.result?.fact_id) return { ok: true };
      if (receipt.status === 'committed') receipt = null;
    } catch (failure) { error = failure; }
    const { kind, why } = notTaken({ error, receipt });
    const retry = ['unconfirmed', 'unreached', 'busy', 'restarted'].includes(kind);
    const message = why || NOT_TAKEN[kind] || 'Connection interrupted';
    return { retry, conflict: kind === 'conflict', message: message + (retry ? '. Retry the same change.' : '.') };
  }

  link(fact) {
    if (this.dialog) return;
    const opener = this.doc.activeElement;
    const dialog = this.dialog = this.node('dialog', 'knowledge-editor');
    const form = this.node('form', 'knowledge-form');
    dialog.setAttribute('aria-label', 'Link fact into an outcome');
    const label = this.node('label', 'knowledge-input', 'Link into');
    const list = this.node('select', '');
    list.required = true;
    const placeholder = this.node('option', '', 'Choose an outcome');
    placeholder.value = '';
    list.append(placeholder);
    for (const outcome of this.detail.destinations()) {
      if (outcome.id === fact.outcome.id) continue;
      const choice = this.node('option', '', outcome.title);
      choice.value = outcome.id;
      list.append(choice);
    }
    label.append(list);
    const status = this.node('p', 'knowledge-status');
    status.setAttribute('role', 'status');
    if (list.options.length === 1) status.textContent = 'There is no other open outcome available.';
    const cancel = this.button('Cancel', () => dialog.close(), 'knowledge-outline');
    const save = this.node('button', 'knowledge-primary', 'Link fact');
    save.type = 'submit';
    save.disabled = list.options.length === 1;
    const buttons = this.node('div', 'knowledge-editor-actions');
    buttons.append(cancel, save);
    form.append(label, status, buttons);
    dialog.append(form);
    this.host.append(dialog);
    let operation;
    const key = fact.fact_id + ':link';
    if (this.pendingActions.get(key)?.command) {
      operation = this.pendingActions.get(key).command;
      list.value = operation.args.target_id;
      list.disabled = true;
      save.textContent = 'Retry link';
    }
    dialog.addEventListener('cancel', event => { if (save.disabled && operation) event.preventDefault(); });
    dialog.addEventListener('close', () => {
      this.dialog = null;
      dialog.remove();
      if (this.active()) opener?.focus({ preventScroll: true });
    }, { once: true });
    form.onsubmit = async event => {
      event.preventDefault();
      if (!this.active() || save.disabled || (!operation && !list.value)) return;
      operation ??= this.command('link', fact, { rel: 'linked_into', target_kind: 'workspace', target_id: list.value });
      this.pendingActions.set(key, { command: operation });
      list.disabled = cancel.disabled = save.disabled = true;
      status.textContent = 'Linking…';
      const result = await this.write(operation);
      if (!result.retry) this.pendingActions.delete(key);
      if (!this.active() || this.dialog !== dialog) return;
      if (result.ok || result.conflict) {
        dialog.close();
        void this.showCard(fact.fact_id, this.cardOpener);
        return;
      }
      status.textContent = result.message;
      if (!result.retry) operation = null;
      list.disabled = Boolean(operation);
      cancel.disabled = save.disabled = false;
      save.textContent = result.retry ? 'Retry link' : 'Link fact';
    };
    dialog.showModal();
  }

  edit(fact = null) {
    if (this.dialog) return;
    const opener = this.doc.activeElement;
    const dialog = this.dialog = this.node('dialog', 'knowledge-editor');
    const form = this.node('form', 'knowledge-form');
    const title = this.node('h2', '', fact ? 'Correct fact' : 'Add a fact');
    title.id = 'knowledge-edit-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const field = (label, initial) => {
      const wrap = this.node('label', 'knowledge-input');
      const input = this.node('input', '');
      input.value = initial ?? '';
      input.required = true;
      input.maxLength = 500;
      wrap.append(label, input);
      return { wrap, input };
    };
    const subject = field('Subject', fact?.subject);
    const words = field('Fact', fact?.words);
    const status = this.node('p', 'knowledge-status');
    status.setAttribute('role', 'status');
    const sources = this.sourcePicker(fact?.outcome.id ?? this.topic.workspace_id);
    const cancel = this.button('Cancel', () => dialog.close(), 'knowledge-outline');
    const save = this.node('button', 'knowledge-primary', fact ? 'Save correction' : 'Add fact');
    save.type = 'submit';
    const actions = this.node('div', 'knowledge-editor-actions');
    actions.append(cancel, save);
    form.append(title, subject.wrap, words.wrap, sources.host, status, actions);
    dialog.append(form);
    this.host.append(dialog);
    let operation = null, sending = false, basis = fact;
    dialog.addEventListener('cancel', event => { if (sending || operation) event.preventDefault(); });
    dialog.addEventListener('close', () => {
      this.dialog = null;
      sources.dispose();
      dialog.remove();
      if (this.active() && opener?.isConnected) opener.focus({ preventScroll: true });
    }, { once: true });
    form.onsubmit = async event => {
      event.preventDefault();
      if (sending || !this.active()) return;
      if (!operation) {
        const pointers = sources.value();
        if (!pointers) {
          status.textContent = 'Enter an HTTP or HTTPS address for the URL source.';
          return;
        }
        if (!subject.input.value.trim() || !words.input.value.trim() || !pointers.length) {
          status.textContent = 'Enter a subject, a fact and a source.';
          return;
        }
        const args = { subject: subject.input.value.trim(), words: words.input.value.trim(), sources: pointers };
        operation = this.command(basis ? 'supersede' : 'add', basis, args);
      }
      sending = true;
      save.disabled = true;
      cancel.disabled = true;
      subject.input.disabled = words.input.disabled = sources.host.disabled = true;
      status.textContent = 'Saving…';
      const result = await this.write(operation);
      if (!this.active() || this.dialog !== dialog) return;
      sending = false;
      if (result.ok) {
        operation = null;
        dialog.close();
        if (fact) this.closeCard();
        void this.load({ reset: true });
        return;
      }
      status.textContent = result.message;
      save.disabled = false;
      if (result.retry) {
        save.textContent = 'Retry save';
      } else {
        operation = null;
        cancel.disabled = false;
        subject.input.disabled = words.input.disabled = sources.host.disabled = false;
        if (result.conflict) {
          save.disabled = true;
          try {
            const latest = await this.readFact(basis.fact_id);
            if (!this.active() || this.dialog !== dialog) return;
            if (['current', 'wrong'].includes(latest.state)) {
              basis = latest;
              status.textContent = 'This fact changed. Review your correction and save again.';
              save.disabled = false;
            } else {
              status.textContent = 'This version has closed. Your correction is still here to copy.';
            }
          } catch {
            if (!this.active() || this.dialog !== dialog) return;
            status.textContent = 'Couldn’t read the latest version. Try again.';
            save.disabled = false;
          }
        }
      }
    };
    dialog.showModal();
    subject.input.focus();
  }

  sourcePicker(workspaceId) {
    const host = this.node('fieldset', 'knowledge-picker');
    host.append(this.node('legend', '', 'Source'));
    const kind = this.node('select', '');
    kind.setAttribute('aria-label', 'Source type');
    for (const [value, words] of [['message', 'Message'], ['file', 'File'], ['url', 'URL']]) {
      const option = this.node('option', '', words);
      option.value = value;
      kind.append(option);
    }
    const input = this.node('input', '');
    const useUrl = this.button('Use URL', () => {
      const address = httpUrl(draftUrl.trim());
      if (!address) { status.textContent = 'Enter an HTTP or HTTPS address.'; return; }
      if (!selected.some(pointer => pointer.kind === 'url' && pointer.ref === address))
        selected.push({ kind: 'url', ref: address });
      draftUrl = input.value = '';
      search();
      paint();
      input.focus();
    }, 'knowledge-outline');
    const results = this.node('div', 'knowledge-picker-results');
    const status = this.node('p', 'knowledge-status');
    status.setAttribute('role', 'status');
    const kept = this.node('div', 'knowledge-picker-kept');
    let selected = [];
    let timer, request = 0, searchAbort, draftUrl = '';
    const paint = () => {
      kept.replaceChildren();
      for (const pointer of selected) {
        const label = pointer.label || pointer.ref;
        const chip = this.button(label + ' ×', () => {
          selected = selected.filter(source => source !== pointer);
          paint();
        }, 'knowledge-source');
        chip.setAttribute('aria-label', 'Remove source ' + label);
        kept.append(chip);
      }
    };
    const showChoice = (type, ref, title, excerpt = '') => {
      const label = Array.from(title || ref).slice(0, 200).join('');
      const choice = this.button(label, () => {
        if (!selected.some(pointer => pointer.kind === type && pointer.ref === ref)) selected.push({ kind: type, ref, label });
        input.value = '';
        search();
        paint();
        input.focus();
      }, 'knowledge-pick-result');
      if (excerpt) choice.append(this.node('small', '', excerpt));
      results.append(choice);
    };
    const search = () => {
      clearTimeout(timer);
      searchAbort?.abort();
      const serial = ++request, query = input.value.trim();
      results.replaceChildren();
      status.textContent = '';
      if (kind.value === 'url' || Array.from(query).length < 2) return;
      const type = kind.value;
      timer = setTimeout(async () => {
        searchAbort = new AbortController();
        const current = () => this.active() && host.isConnected && serial === request;
        try {
          const exact = type === 'message' && messageReference(query);
          if (exact) {
            const answer = await this.read('source', { kind: 'message', id: exact }, searchAbort.signal, current);
            if (!current()) return;
            if (answer.source_ref?.id === exact && !answer.withheld) {
              showChoice(type, exact, answer.title || 'Message', Array.from(answer.body).slice(0, 160).join(''));
            } else status.textContent = 'This message is unavailable.';
            return;
          }
          const group = type === 'message' ? 'dossier' : 'file';
          const answer = await this.read('search', { workspace_id: workspaceId, query, kinds: [group], limit: 8 },
            searchAbort.signal, current);
          if (!current()) return;
          const rows = answer.groups.find(item => item.kind === group)?.results ?? [];
          for (const row of rows) {
            const ref = type === 'message' ? row.match.message_id : row.match.media_id;
            // Release 780 can reopen files carried in messages. A file found
            // only in a Notebook may have no readable Knowledge carrier.
            if (!ref || !row.match.message_id) continue;
            const excerpt = type === 'message' ? searchExcerpt(this.doc, row).join('') : '';
            showChoice(type, ref, row.title, excerpt);
          }
          if (!results.childElementCount) status.textContent = 'No matching sources.';
        } catch (error) { if (current()) status.textContent = error.message; }
      }, 200);
    };
    const typeChanged = () => {
      const label = kind.value === 'url' ? 'https://…' : kind.value === 'message' ? 'Find a message or paste its link' : 'Find a file';
      input.placeholder = label;
      input.setAttribute('aria-label', kind.value === 'url' ? 'Source URL' : label);
      input.type = kind.value === 'url' ? 'url' : 'search';
      input.value = kind.value === 'url' ? draftUrl : '';
      useUrl.hidden = kind.value !== 'url';
      search();
    };
    input.addEventListener('input', () => {
      if (kind.value === 'url') draftUrl = input.value;
      search();
    });
    kind.addEventListener('change', typeChanged);
    host.append(kind, input, useUrl, status, results, kept);
    typeChanged();
    paint();
    return {
      host,
      value: () => {
        const draft = kind.value === 'url' ? draftUrl.trim() : '';
        const url = draft && httpUrl(draft);
        if (draft && !url) return null;
        return url && !selected.some(pointer => pointer.kind === 'url' && pointer.ref === url)
          ? [...selected, { kind: 'url', ref: url }] : selected;
      },
      dispose: () => { ++request; clearTimeout(timer); searchAbort?.abort(); },
    };
  }

  dispose() {
    this.abort.abort();
    this.dialog?.close();
    this.cardSheet?.close();
    this.phone?.removeEventListener('change', this.syncCardPlacement);
    this.host.hidden = true;
    this.host.replaceChildren();
  }
}
