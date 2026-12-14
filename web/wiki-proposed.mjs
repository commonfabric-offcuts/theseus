import { attemptOf } from './api.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { routeHref } from './topic-navigation.mjs';

const LIMIT = 25;
const amount = (count, word) => count.toLocaleString() + ' ' + word + (count === 1 ? '' : 's');
const selection = fact => ({ fact_id: fact.fact_id, fact_revision: fact.fact_revision });
const queueState = () => ({ groups: new Map(), count: null, cursor: null });

export class WikiProposed {
  constructor(options) {
    Object.assign(this, options);
    this.doc = this.host.ownerDocument;
    this.selected = new Map();
    this.proposed = queueState();
    this.aside = queueState();
    this.tonight = !options.showSetAside;
    const binding = this.envelope({ expected: {} });
    this.pendingKey = JSON.stringify(['wiki-proposed', binding.instance_id, binding.expected.authority, this.wikiId]);

    const heading = this.node('h2', 'wiki-page-title', 'Proposed');
    heading.tabIndex = -1;
    this.filters = [this.button('Tonight', () => this.filter(true)), this.button('All', () => this.filter(false))];
    const filter = this.node('div', 'wiki-proposal-filters');
    filter.setAttribute('role', 'group');
    filter.setAttribute('aria-label', 'Proposal time');
    filter.append(...this.filters);
    this.status = this.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.list = this.node('div', 'wiki-proposal-list');
    this.more = this.button('More proposals', () => this.load(this.proposed, false, true));
    this.retryRead = this.button('Retry proposals', () => this.load(this.proposed));
    this.record = this.button('Record selected', () => this.start('record'));
    this.dismiss = this.button('Dismiss', () => this.askReason([...this.selected.values()]));
    this.retry = this.button('Retry same change', () => this.save());
    const actions = this.node('div', 'wiki-proposal-actions');
    actions.append(this.record, this.dismiss, this.retry);

    this.dismissForm = this.node('form', 'wiki-proposal-dismiss');
    this.reason = this.node('input');
    this.reason.type = 'text';
    this.reason.required = true;
    const label = this.node('label', '', 'Reason for setting aside');
    label.append(this.reason);
    const confirm = this.node('button', 'wiki-control', 'Set aside');
    confirm.type = 'submit';
    this.dismissForm.append(label, confirm, this.button('Cancel', () => this.cancelReason(true)));
    this.dismissForm.addEventListener('submit', event => {
      event.preventDefault();
      const reason = this.reason.value.trim();
      if (!reason) return this.reason.focus();
      this.start('dismiss', this.dismissal, reason);
    });
    this.dismissForm.hidden = true;

    this.asideToggle = this.button('', () => this.toggleAside());
    this.asideToggle.setAttribute('aria-expanded', 'false');
    this.asidePanel = this.node('section', 'wiki-proposal-aside');
    this.asidePanel.hidden = true;
    this.asideList = this.node('div', 'wiki-proposal-list');
    this.asideStatus = this.node('p', 'knowledge-status');
    this.asideStatus.setAttribute('role', 'status');
    this.moreAside = this.button('More set-aside facts', () => this.load(this.aside, true, true));
    this.retryAside = this.button('Retry set-aside facts', () => this.load(this.aside, true));
    this.asidePanel.append(this.asideStatus, this.asideList, this.moreAside, this.retryAside);
    const root = this.node('section', 'wiki-proposal-queue');
    root.append(this.node('p', 'knowledge-small-caps', 'Wiki'), heading,
      this.node('p', 'wiki-proposal-intro',
        'Facts archivist found in dossiers and in topics it follows. Nothing joins a page until you tick it.'),
      filter, this.status, this.list, this.more, this.retryRead, actions, this.dismissForm, this.asideToggle, this.asidePanel);
    this.host.replaceChildren(root);
    this.updateControls();
    heading.focus({ preventScroll: true });
  }

  node(tag, classes = '', text = '') {
    const element = this.doc.createElement(tag);
    element.className = classes;
    element.textContent = text;
    return element;
  }

  button(label, use, classes = 'wiki-control') {
    const button = this.node('button', classes, label);
    button.type = 'button';
    button.onclick = use;
    return button;
  }

  dispose() {
    this.proposed.controller?.abort();
    this.aside.controller?.abort();
  }

  async open() {
    await this.refresh();
    if (this.showSetAside && this.current() && this.aside.count && this.asidePanel.hidden) this.toggleAside();
  }

  refresh() {
    return Promise.all([this.load(this.proposed), this.load(this.aside, true)]);
  }

  filter(tonight) {
    if (tonight === this.tonight || this.pendingActions.has(this.pendingKey)) return;
    this.tonight = tonight;
    this.selected.clear();
    this.cancelReason();
    this.proposed.groups.clear();
    this.paint(false);
    void this.load(this.proposed);
  }

  async load(queue, setAside = false, more = false) {
    queue.controller?.abort();
    const controller = queue.controller = new AbortController();
    const current = () => this.current() && !controller.signal.aborted;
    const cursor = more ? queue.cursor : null;
    queue.loading = true;
    queue.error = null;
    this.updateControls();
    try {
      const answer = await this.read('knowledge_proposed', {
        wiki_id: this.wikiId, include_labels: true, limit: LIMIT,
        ...(setAside ? { set_aside: true } : { tonight: this.tonight }),
        ...(cursor ? { cursor } : {}),
      }, controller.signal, current);
      if (!current()) return;
      if (answer.wiki_id !== this.wikiId || answer.partial) throw Error('Couldn’t read the Wiki proposals.');
      if (!cursor) queue.groups.clear();
      for (const group of answer.groups) {
        const previous = queue.groups.get(group.dossier_id)?.facts ?? [];
        const facts = new Map(previous.map(fact => [fact.fact_id, fact]));
        for (const fact of group.facts) facts.set(fact.fact_id, fact);
        queue.groups.set(group.dossier_id, { ...group, facts: [...facts.values()] });
      }
      queue.count = answer.count;
      queue.cursor = answer.next_cursor;
      if (!setAside) {
        const visible = new Map([...queue.groups.values()].flatMap(group => group.facts.map(fact => [fact.fact_id, fact])));
        for (const [id, kept] of this.selected) {
          if (visible.get(id)?.fact_revision !== kept.fact_revision || visible.get(id)?.available === false) this.selected.delete(id);
        }
        if (!this.tonight) this.countChanged(queue.count);
      }
      this.paint(setAside);
    } catch (error) {
      if (!current()) return;
      queue.error = error.message || 'Couldn’t read the Wiki proposals.';
      if (error.details?.error?.code === 'FORBIDDEN') {
        queue.groups.clear();
        queue.cursor = null;
        if (!setAside) this.selected.clear();
        this.paint(setAside);
      }
    } finally {
      if (current()) {
        queue.loading = false;
        this.updateControls();
      }
    }
  }

  paint(setAside) {
    const queue = setAside ? this.aside : this.proposed;
    const list = setAside ? this.asideList : this.list;
    const focusKey = list.contains(this.doc.activeElement) && this.doc.activeElement.dataset.proposalFocus;
    const groups = [...queue.groups.values()].map(group => {
      const section = this.node('section', 'wiki-proposal-group');
      const header = this.node('header', 'wiki-proposal-group-head');
      const title = group.dossier_title ? 'From ' + group.dossier_title : 'Proposals';
      header.append(this.node('h3', 'knowledge-small-caps', title + ' · ' + group.facts.length.toLocaleString()));
      if (group.dossier_id && group.topic_id) {
        const link = this.node('a', 'knowledge-link', 'open dossier ↗');
        link.href = routeHref({ kind: 'topic', id: group.topic_id, message: group.dossier_id });
        header.append(link);
      }
      section.append(header, ...group.facts.map(fact => this.factRow(fact, setAside)));
      return section;
    });
    list.replaceChildren(...groups);
    if (focusKey) [...list.querySelectorAll('[data-proposal-focus]')]
      .find(element => element.dataset.proposalFocus === focusKey)?.focus({ preventScroll: true });
  }

  factRow(fact, setAside) {
    const row = this.node('div', 'wiki-proposal-row');
    const copy = this.node('div', 'wiki-proposal-copy');
    const destination = [fact.page_title || fact.new_page?.name || 'No page yet', fact.section].filter(Boolean).join(' › ');
    const words = this.node('p', 'wiki-proposal-words', fact.words);
    if (fact.kind === 'question') words.prepend('Question · ');
    if (fact.kind === 'move') {
      const from = [fact.move?.from?.page_title, fact.move?.from?.section].filter(Boolean).join(' › ');
      words.prepend(from ? 'Move from ' + from + ' · ' : 'Move · ');
    }
    copy.append(this.node('p', 'knowledge-small-caps', destination), words);
    const evidence = this.node('div', 'wiki-proposal-evidence');
    const why = setAside ? fact.aside_reason : fact.why;
    if (why) evidence.append(this.node('span', 'wiki-proposal-why', why));
    if (fact.source?.kind === 'page' && fact.source.revision) {
      const source = this.node('a', 'knowledge-link', 'from this page ↗');
      source.href = routeHref({ kind: 'topic', id: fact.topic_id, page: fact.source.ref, revision: String(fact.source.revision) });
      evidence.append(source);
    } else if (fact.source?.kind === 'message') {
      const source = this.button('from this message ↗', () => this.openSource(fact.source, source), 'knowledge-link');
      evidence.append(source);
    }
    if (setAside) {
      const keep = this.button('Keep this', () => this.start('keep', [selection(fact)]));
      keep.dataset.proposalAction = keep.dataset.proposalFocus = 'keep-' + fact.fact_id;
      evidence.append(keep);
    } else if (fact.available === false) {
      const dismiss = this.button('Dismiss', () => this.askReason([selection(fact)]));
      dismiss.dataset.proposalAction = dismiss.dataset.proposalFocus = 'dismiss-' + fact.fact_id;
      evidence.append(dismiss);
    } else {
      const checkbox = this.node('input');
      checkbox.type = 'checkbox';
      checkbox.checked = this.selected.has(fact.fact_id);
      checkbox.setAttribute('aria-label', 'Select ' + fact.words);
      checkbox.dataset.proposalFocus = 'select-' + fact.fact_id;
      checkbox.onchange = () => {
        if (checkbox.checked) this.selected.set(fact.fact_id, selection(fact));
        else this.selected.delete(fact.fact_id);
        this.updateControls();
      };
      row.append(checkbox);
    }
    copy.append(evidence);
    row.append(copy);
    return row;
  }

  toggleAside() {
    this.asidePanel.hidden = !this.asidePanel.hidden;
    this.asideToggle.setAttribute('aria-expanded', String(!this.asidePanel.hidden));
    this.updateControls();
  }

  askReason(facts) {
    if (!facts.length) return;
    this.dismissal = facts;
    this.reasonOpener = this.doc.activeElement;
    this.dismissForm.hidden = false;
    this.reason.focus();
  }

  cancelReason(focus = false) {
    const opener = this.reasonOpener;
    this.dismissForm.hidden = true;
    this.dismissal = null;
    this.reasonOpener = null;
    this.reason.value = '';
    if (focus && opener?.isConnected) opener.focus();
  }

  updateControls() {
    const selected = this.selected.size;
    const pending = this.pendingActions.get(this.pendingKey);
    const locked = Boolean(pending);
    this.filters.forEach((button, index) => {
      button.setAttribute('aria-pressed', String((index === 0) === this.tonight));
      button.disabled = locked;
    });
    this.record.disabled = this.dismiss.disabled = locked || this.proposed.loading || !selected;
    this.more.hidden = !this.proposed.cursor;
    this.more.disabled = this.proposed.loading;
    this.moreAside.hidden = !this.aside.cursor;
    this.moreAside.disabled = this.aside.loading;
    this.retryRead.hidden = !this.proposed.error;
    this.retryAside.hidden = !this.aside.error;
    this.retry.hidden = !pending || this.saving;
    const setAside = this.aside.count;
    this.asideToggle.hidden = !setAside && !this.aside.error;
    if (this.asideToggle.hidden) {
      this.asidePanel.hidden = true;
      this.asideToggle.setAttribute('aria-expanded', 'false');
    }
    this.asideToggle.textContent = setAside
      ? setAside.toLocaleString() + ' set aside · ' + (this.asidePanel.hidden ? 'show' : 'hide')
      : 'Set-aside facts';
    this.asideStatus.textContent = this.aside.error || (this.aside.loading ? 'Reading set-aside facts…' : '');
    this.status.textContent = pending ? (this.saving ? 'Saving…' : 'The change was not confirmed. Retry the same request.')
      : this.feedback || this.proposed.error || (this.proposed.loading ? 'Reading proposals…'
        : this.proposed.count === 0 ? 'No proposals in this view.' : '');
    for (const checkbox of this.list.querySelectorAll('input')) {
      checkbox.disabled = locked || this.proposed.loading || (selected >= LIMIT && !checkbox.checked);
    }
    for (const button of this.host.querySelectorAll('[data-proposal-action]')) button.disabled = locked;
  }

  command(kind, args, fact, operationId) {
    return this.envelope({
      kind: 'knowledge.' + kind,
      target: { wiki_id: this.wikiId, ...(fact ? { fact_id: fact.fact_id } : {}), ...(operationId ? { operation_id: operationId } : {}) },
      expected: fact ? { fact_revision: fact.fact_revision } : {}, args,
      operation_id: this.doc.defaultView.crypto.randomUUID(),
    });
  }

  start(kind, facts = [...this.selected.values()], reason = '') {
    if (!this.current() || !facts.length || this.pendingActions.has(this.pendingKey)) return;
    const requests = kind === 'record' ? [this.command('record_proposed', { facts })] :
      facts.map(fact => kind === 'dismiss' ? this.command('dismiss_proposed', { reason }, fact)
        : this.command('keep_set_aside', {}, fact));
    this.pendingActions.set(this.pendingKey, { requests, kind, completed: 0 });
    this.cancelReason();
    void this.save();
  }

  async receipt(request) {
    let receipt;
    try { receipt = await this.send(request); }
    catch (error) { receipt = attemptOf(error)?.details; }
    if (receipt?.instance_id !== request.instance_id || receipt?.kind !== request.kind ||
        receipt?.operation_id !== request.operation_id) return null;
    if (receipt.status === 'committed' && receipt.recorded === true) return receipt;
    return receipt.status === 'rejected' && (receipt.recorded || receipt.error?.retryable === false) ? receipt : null;
  }

  async run(attempt) {
    while (attempt.completed < attempt.requests.length) {
      const receipt = await this.receipt(attempt.requests[attempt.completed]);
      if (receipt?.status !== 'committed') return receipt;
      attempt.completed += 1;
      attempt.result = receipt.result;
    }
    return { status: 'committed' };
  }

  async save() {
    const attempt = this.pendingActions.get(this.pendingKey);
    if (!attempt || this.saving || !this.current()) return;
    this.saving = true;
    this.feedback = '';
    this.updateControls();
    if (!attempt.terminal) {
      attempt.flight ??= this.run(attempt).then(receipt => {
        if (receipt) attempt.terminal = receipt;
        return receipt;
      }).finally(() => { attempt.flight = null; });
      await attempt.flight;
    }
    this.saving = false;
    if (!this.current() || this.pendingActions.get(this.pendingKey) !== attempt) return;
    if (attempt.terminal) {
      this.pendingActions.delete(this.pendingKey);
      this.selected.clear();
      if (attempt.terminal.status === 'rejected') {
        const done = attempt.completed ? 'Set aside ' + amount(attempt.completed, 'fact') + '. ' : '';
        this.feedback = done + (attempt.terminal.error?.message || 'Theseus refused the change.');
        if (attempt.kind === 'dismiss') this.reason.value = attempt.requests[attempt.completed].args.reason;
      } else if (attempt.kind === 'record') {
        const count = (attempt.result?.facts?.length ?? 0) + (attempt.result?.moved?.length ?? 0);
        this.recordNotice(count, attempt.requests[0].operation_id);
      } else {
        this.feedback = attempt.kind === 'keep' ? 'Returned to Proposed.' : 'Set aside ' + amount(attempt.completed, 'fact') + '.';
      }
      await Promise.all([this.refresh(), this.changed()]);
    }
    this.updateControls();
  }

  recordNotice(count, operationId) {
    const request = this.command('record_undo', {}, null, operationId);
    const undo = async () => {
      if (!this.wikiCurrent()) return;
      const receipt = await this.receipt(request);
      if (!this.wikiCurrent()) return;
      if (receipt?.status === 'committed') {
        showDossierUndo(this.doc, 'Returned ' + amount(count, 'fact') + ' to Proposed');
        if (this.current()) await this.refresh();
        await this.changed();
      } else if (receipt) {
        showDossierUndo(this.doc, receipt.error?.message || 'Recording could not be undone.');
      } else {
        showDossierUndo(this.doc, 'Undo was not confirmed.', undo, undefined, 'Retry Undo');
      }
    };
    showDossierUndo(this.doc, 'Recorded ' + amount(count, 'fact'), undo, undefined, 'Undo');
  }
}
