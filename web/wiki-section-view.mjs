import { notTaken, NOT_TAKEN } from './api.mjs';

const viewKinds = { timeline: 'Timeline', table: 'Table', checklist: 'Checklist', chart: 'Chart' };
const orders = { date: 'Earliest first', reverse_date: 'Latest first', position: 'Page order',
  name: 'Page name', due: 'Due date', recent: 'Most recent' };
const day = 86_400_000;
const dateInput = value => {
  const timestamp = new Date(value);
  return value != null && Number.isFinite(timestamp.getTime()) ? timestamp.toISOString().split('T')[0] : '';
};

export class WikiSectionView {
  constructor({ host, render, beforePaint, questionControls, recoverQuestions, more, page, section, card,
    tellArchivist, canTellArchivist, keeperName, tellUnavailable, refresh, controls, sentences, openPage, openOffer, pressHold }) {
    Object.assign(this, { host, render, beforePaint, questionControls, recoverQuestions, more, page, section,
      card, tellArchivist, refresh, openPage, openOffer, pressHold });
    const bar = this.node('div', 'wiki-view-bar');
    this.heading = this.node('h3', 'knowledge-small-caps', section);
    this.gear = this.node('div', 'wiki-view-gear');
    this.gearButton = this.button('⚙', () => this.setGearOpen(this.popover.hidden));
    this.gearButton.setAttribute('aria-label', 'View settings');
    this.popover = this.node('div', 'wiki-view-popover');
    this.setGearOpen(false);
    this.gear.append(this.gearButton);
    this.title = this.node('p', 'wiki-view-popover-title');
    this.details = this.node('dl', 'wiki-view-details');
    this.edit = this.button('Edit view…', () => this.editSettings());
    this.ask = this.button('', () => {
      this.setGearOpen(false);
      this.tellArchivist(this.page, { prefill: 'Change the ' + this.section + ' view: ', opener: this.gearButton });
    });
    this.setTellAvailable(canTellArchivist, keeperName);
    this.actions = this.node('div', 'wiki-view-actions');
    this.actions.append(this.edit, this.ask);
    this.popover.append(this.title, this.details, this.actions);
    if (tellUnavailable) this.popover.append(this.node('p', 'knowledge-status', tellUnavailable));
    this.gear.append(this.popover);
    bar.append(this.heading);
    bar.append(this.gear);
    this.body = this.node('div', 'wiki-view-body');
    this.status = this.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.moreButton = this.button('More rows', () => this.loadMore());
    const children = [bar, this.body, this.status, this.moreButton];
    if (sentences) {
      const prose = this.node('div', 'wiki-table-prose');
      children.splice(1, 0, prose);
      this.sentences = sentences(prose);
    }
    if (controls) {
      const before = this.node('div'), after = this.node('div');
      children.splice(1, 0, before);
      children.push(after);
      this.controls = controls({ before, after });
    }
    this.host.replaceChildren(...children);
    this.gear.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || this.popover.hidden) return;
      event.stopPropagation();
      this.setGearOpen(false);
      this.gearButton.focus();
    });
    this.dismissal = new AbortController();
    host.ownerDocument.addEventListener('pointerdown', event => {
      if (!this.popover.hidden && !this.gear.contains(event.target)) this.setGearOpen(false);
    }, { signal: this.dismissal.signal });
  }

  setTellAvailable(available, keeper) {
    const label = 'Ask ' + (keeper ?? 'the keeper') + ' to change it…';
    if (this.ask.textContent !== label) this.ask.textContent = label;
    this.ask.disabled = !available;
  }

  setGearOpen(open) {
    this.popover.hidden = !open;
    this.gearButton.setAttribute('aria-expanded', String(open));
  }

  node(tag, classes = '', text = '') {
    const element = this.host.ownerDocument.createElement(tag);
    element.className = classes;
    element.textContent = text;
    return element;
  }

  button(text, action) {
    const button = this.node('button', 'wiki-control', text);
    button.type = 'button';
    button.onclick = action;
    return button;
  }

  update(answer, append, current, backgroundRead, day) {
    if (this.controls?.holding?.()) return;
    const paint = () => {
      if (this.pendingPaint !== paint || this.dismissal.signal.aborted || !current()) return;
      if (this.pressHold?.within(this.host)) void this.pressHold.over().then(paint);
      else this.paint(answer, append, day);
    };
    this.pendingPaint = paint;
    paint();
    this.controls?.update?.(answer, append);
    return this.sentences?.update(answer, append, backgroundRead);
  }

  paint(answer, append, day) {
    const { view, items, next_cursor, chartProblem } = answer;
    const changed = this.view?.view_revision !== view.view_revision;
    const rows = append && !chartProblem ? [...this.items, ...items] : items;
    this.timelineDay = view.kind === 'timeline' ? day : null;
    const now = view.kind === 'checklist' ? new Date() : null;
    const today = now ? Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) : this.timelineDay;
    const snapshot = JSON.stringify([view, rows, next_cursor, today, chartProblem, this.controls?.snapshot?.()]);
    if (snapshot !== this.snapshot) {
      this.snapshot = snapshot;
      this.view = view;
      this.items = rows;
      this.cursor = next_cursor;
      const active = this.host.ownerDocument.activeElement;
      const cardOpener = this.card.cardOpener;
      const recordCard = this.body.contains(cardOpener) && cardOpener.dataset.recordSubject;
      const focused = this.body.contains(active) ? active : null;
      const { factId, pageId, recordSubject } = focused?.dataset ?? {};
      this.render({
        host: this.body, view, items: rows, hasMore: Boolean(next_cursor), today, now: now?.getTime(), chartProblem,
        ...this.controls?.renderProps,
        openFact: (id, opener, recordFields) => this.card.showCard(id, opener, false, null, { recordFields }),
        openPage: this.openPage,
        openOffer: this.openOffer,
        openSource: (source, opener) => this.card.openSource(source, opener),
        addSources: (host, sources) => this.card.addSources(host, sources),
        questionControls: this.questionControls,
      });
      if (recordCard && !cardOpener.isConnected) this.card.closeCard();
      this.recoverQuestions?.(this.body);
      if (focused?.isConnected) focused.focus({ preventScroll: true });
      else if (factId || pageId || recordSubject) {
        const controls = this.body.querySelectorAll('[data-fact-id], [data-page-id], [data-record-subject]');
        [...controls].find(({ dataset, tagName }) => dataset.factId === factId && dataset.pageId === pageId
          && dataset.recordSubject === recordSubject && tagName === focused.tagName)?.focus({ preventScroll: true });
      }
      const heading = this.controls?.heading?.(rows, Boolean(next_cursor));
      if (heading && this.heading.textContent !== heading) this.heading.textContent = heading;
    }
    if (changed) this.showSettings();
    this.moreButton.hidden = !next_cursor;
    this.moreButton.disabled = false;
    this.status.textContent = '';
  }

  showSettings() {
    const view = this.view;
    const setter = view.set_by && this.card.actorName(view.set_by);
    this.title.textContent = viewKinds[view.kind] + ' view' + (setter ? ' · set up by ' + setter : '');
    const filter = view.filter;
    const dates = [filter.from_ms == null ? '' : 'from ' + dateInput(filter.from_ms),
      filter.through_ms == null ? '' : 'through ' + dateInput(filter.through_ms)].filter(Boolean).join(' ');
    const shows = { timeline: 'Dated facts, tasks, and open questions', chart: 'Dated values' };
    const summary = [shows[view.kind] ?? 'All rows', filter.field, filter.page_kind, dates].filter(Boolean).join(' · ');
    const details = [['Shows', summary], ['Order', orders[view.order]]];
    if (view.kind === 'chart') details.push(['Unit', view.expected_unit || 'No unit']);
    else details.push(['Columns', view.columns.join(', ') || '—']);
    if (view.kind === 'table') details.push(['Layout', view.layout === 'list' ? 'List' : 'Table']);
    this.details.replaceChildren(...details.flatMap(([label, value]) =>
      [this.node('dt', '', label + ':'), this.node('dd', '', value)]));
    this.edit.disabled = !['timeline', 'table', 'chart'].includes(view.kind);
  }

  async loadMore() {
    if (!this.cursor) return;
    this.moreButton.disabled = true;
    this.status.textContent = 'Loading more rows…';
    await this.more(this.cursor);
  }

  editSettings() {
    if (this.form) {
      (this.form.elements.layout ?? this.form.elements.order).focus();
      return;
    }
    const view = this.view;
    const key = JSON.stringify(['wiki-view-settings', this.page.id, this.section]);
    const pending = this.card.pendingActions.get(key);
    const draft = pending?.command.args ?? view;
    const form = this.form = this.node('form', 'wiki-view-edit');
    const table = view.kind === 'table';
    const filter = draft.filter;
    const sort = this.node('select');
    const fieldName = table ? 'Layout' : 'Order';
    sort.name = table ? 'layout' : 'order';
    sort.setAttribute('aria-label', fieldName);
    const choices = table ? [['table', 'Table'], ['list', 'List']]
      : ['date', 'reverse_date'].map(value => [value, orders[value]]);
    for (const [value, label] of choices) {
      const option = this.node('option', '', label);
      option.value = value;
      sort.append(option);
    }
    sort.value = table ? draft.layout ?? 'table' : draft.order;
    const orderLabel = this.node('label', '', fieldName);
    orderLabel.append(sort);
    form.append(orderLabel);
    const dateFields = [
      ['field', 'Field', filter.field ?? '', 'text'],
      ['from', 'From', dateInput(filter.from_ms), 'date'],
      ['through', 'Through', dateInput(filter.through_ms), 'date'],
    ];
    if (view.kind === 'chart') dateFields.push(['unit', 'Expected unit', draft.expected_unit, 'text']);
    for (const [name, label, value, type] of table ? [] : dateFields) {
      const input = this.node('input');
      Object.assign(input, { name, type, value });
      const field = this.node('label', '', label);
      field.append(input);
      form.append(field);
    }
    const status = this.node('p', 'knowledge-status');
    status.setAttribute('role', 'status');
    const save = this.node('button', 'wiki-control', 'Save view');
    save.type = 'submit';
    const close = () => {
      form.remove();
      this.form = null;
      this.actions.hidden = false;
      this.edit.focus();
    };
    const cancel = this.button('Cancel', close);
    const actions = this.node('div', 'wiki-view-actions');
    actions.append(cancel, save);
    form.append(status, actions);
    this.actions.after(form);
    this.actions.hidden = true;
    sort.focus();
    const lock = () => {
      for (const field of form.elements) field.disabled = true;
      status.textContent = 'Saving…';
    };
    const showResult = result => {
      if (!form.isConnected) return;
      if (result.kind === 'saved') {
        close();
        void this.refreshSettings();
        return;
      }
      status.textContent = (result.why || NOT_TAKEN[result.kind] || 'Couldn’t save the view') + '.';
      if (result.kind === 'conflict') {
        cancel.disabled = false;
        cancel.textContent = 'Close';
        cancel.onclick = () => { close(); void this.refreshSettings(); };
        return;
      }
      for (const field of form.elements) {
        field.disabled = result.retry && field !== save && field !== cancel;
      }
      save.textContent = result.retry ? 'Retry save' : 'Save view';
    };
    form.onsubmit = async event => {
      event.preventDefault();
      let attempt = this.card.pendingActions.get(key);
      if (!attempt) {
        const fields = form.elements;
        const args = { section: this.section, kind: view.kind };
        if (table) {
          Object.assign(args, { order: view.order, filter: view.filter, columns: view.columns, layout: fields.layout.value });
          if (view.rows) args.rows = view.rows;
        } else {
          const filter = {};
          if (fields.field.value.trim()) filter.field = fields.field.value.trim();
          if (fields.from.value) {
            filter.from_ms = fields.from.value === dateInput(view.filter.from_ms)
              ? view.filter.from_ms : Date.parse(fields.from.value);
          }
          if (fields.through.value) {
            filter.through_ms = fields.through.value === dateInput(view.filter.through_ms)
              ? view.filter.through_ms : Date.parse(fields.through.value) + day - 1;
          }
          if (filter.from_ms > filter.through_ms) {
            status.textContent = 'The last date must follow the first date.';
            return;
          }
          Object.assign(args, { order: fields.order.value, filter });
          if (view.kind === 'chart') args.expected_unit = fields.unit.value.trim();
        }
        attempt = { command: this.card.envelope({
          kind: 'knowledge.page_view_set',
          target: { page_id: this.page.id },
          args,
          expected: { view_revision: view.view_revision },
          operation_id: this.host.ownerDocument.defaultView.crypto.randomUUID(),
        }) };
        this.card.pendingActions.set(key, attempt);
      }
      lock();
      attempt.completion ??= this.sendSettings(key, attempt);
      showResult(await attempt.completion);
    };
    if (pending) {
      lock();
      if (pending.completion) void pending.completion.then(showResult);
      else showResult(pending.result);
    }
  }

  async sendSettings(key, attempt) {
    let receipt, error;
    try {
      receipt = await Promise.resolve().then(() => this.card.send(attempt.command));
    } catch (failure) { error = failure; }
    const outcome = receipt?.status === 'committed'
      ? { kind: receipt.operation_id === attempt.command.operation_id ? 'saved' : 'unconfirmed' }
      : notTaken({ receipt, error });
    const result = { ...outcome, retry: ['busy', 'restarted', 'unconfirmed', 'unreached'].includes(outcome.kind) };
    if (result.retry) {
      attempt.result = result;
      attempt.completion = null;
    } else this.card.pendingActions.delete(key);
    return result;
  }

  async refreshSettings() {
    this.status.textContent = 'Reading view…';
    try {
      await this.refresh();
    } catch {
      if (this.status.isConnected) {
        this.status.replaceChildren(this.button('Retry reading view', () => this.refreshSettings()));
      }
    }
  }

  dispose() {
    this.dismissal.abort();
    this.controls?.dispose?.();
    this.sentences?.dispose();
  }
}
