import { wikiReceipt } from './wiki-receipt.mjs';
import { updateWikiFieldRows } from './wiki-section-facts.mjs';

const columns = [
  ['field', 'Field · value', 'Field'],
  ['source', 'Source', 'Source'],
  ['status', 'Status', 'Status'],
  ['updated', 'Updated', 'Updated'],
];
const directions = [['asc', '↑', 'ascending'], ['desc', '↓', 'descending']];
const factsLabel = number => number === 1 ? 'fact' : 'facts';
const fieldsLabel = number => number === 1 ? 'field' : 'fields';

export class WikiFields {
  constructor(frame, list, page, section) {
    Object.assign(this, { frame, list, page, section });
    this.facts = new Map();
    this.query = { sort: 'field', direction: 'asc', filter: '' };
    this.scope = JSON.stringify(['wiki-field-add', page.id, section]);
    this.root = frame.node('div', 'wiki-fields');
    const toolbar = frame.node('div', 'wiki-fields-bar');
    const wording = 'Filter fields, values and sources';
    this.filter = frame.node('input', 'wiki-fields-filter');
    this.filter.type = 'search';
    this.filter.placeholder = wording;
    this.filter.setAttribute('aria-label', wording);
    this.filter.maxLength = 500;
    this.filter.addEventListener('input', event => {
      if (!event.isComposing) this.queueFilter();
    });
    this.filter.addEventListener('compositionend', () => this.queueFilter());
    this.filter.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !this.filter.value || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      this.clearFilter();
    });
    this.count = frame.node('span', 'wiki-fields-count');
    this.count.setAttribute('role', 'status');
    this.mobileSort = frame.node('select', 'wiki-control wiki-fields-mobile-sort');
    this.mobileSort.setAttribute('aria-label', 'Sort fields');
    const table = frame.node('div', 'wiki-section-fields wiki-fields-table');
    table.setAttribute('role', 'table');
    table.setAttribute('aria-label', section + ' fields');
    const heading = frame.node('div', 'wiki-fields-heading');
    heading.setAttribute('role', 'row');
    this.headings = new Map();
    for (const [key, label, short] of columns) {
      const cell = frame.node('div');
      cell.setAttribute('role', 'columnheader');
      const button = frame.button(label, () => {
        const direction = this.query.sort === key && this.query.direction === 'asc' ? 'desc' : 'asc';
        void this.change({ ...this.query, sort: key, direction, filter: this.filter.value.trim() });
      }, 'wiki-control wiki-fields-sort');
      const arrow = frame.node('span');
      arrow.setAttribute('aria-hidden', 'true');
      button.append(arrow);
      this.headings.set(key, { cell, arrow });
      cell.append(button);
      heading.append(cell);
      for (const [direction, glyph, description] of directions) {
        const option = frame.node('option', '', short + ' ' + glyph);
        option.value = key + '-' + direction;
        option.setAttribute('aria-label', short + ', ' + description);
        this.mobileSort.append(option);
      }
    }
    this.mobileSort.addEventListener('change', () => {
      const [sort, direction] = this.mobileSort.value.split('-');
      void this.change({ sort, direction, filter: this.filter.value.trim() });
    });
    this.rows = frame.node('div', 'wiki-fields-rows');
    this.rows.setAttribute('role', 'rowgroup');
    table.append(heading, this.rows);
    this.empty = frame.node('div', 'wiki-fields-empty');
    this.empty.hidden = true;
    this.emptyText = frame.node('span');
    this.clear = frame.button('Clear', () => {
      this.clearFilter();
      this.filter.focus();
    }, 'wiki-control wiki-fields-clear');
    this.empty.append(this.emptyText, this.clear);
    this.table = table;
    toolbar.append(this.filter, this.count, this.mobileSort);
    if (this.canAdd()) {
      this.add = frame.button('＋ Field', () => this.openEditor(this.add), 'wiki-control wiki-fields-add');
      toolbar.append(this.add);
    }
    this.root.append(toolbar, table, this.empty);
    list.append(this.root);
    this.syncSort();
  }

  active() {
    return this.root.isConnected && this.frame.active() && this.frame.fieldMode &&
      this.frame.page?.id === this.page.id && this.frame.section === this.section;
  }

  canAdd() {
    return this.frame.writing && this.page.can_edit !== false && this.page.state === 'current';
  }

  queueFilter() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.change({ ...this.query, filter: this.filter.value.trim() });
    }, 130);
  }

  clearFilter() {
    this.filter.value = '';
    void this.change({ ...this.query, filter: '' });
  }

  async change(query) {
    clearTimeout(this.timer);
    const request = this.changeRequest = {};
    const current = () => this.changeRequest === request && this.active();
    if (!await this.frame.canPaintWikiList(this.list, current)) return;
    if (this.frame.discussions?.canLeave() === false) {
      this.filter.value = this.query.filter;
      this.syncSort();
      return;
    }
    if (query.sort === this.query.sort && query.direction === this.query.direction &&
        query.filter === this.query.filter) return;
    this.query = query;
    this.syncSort();
    await this.frame.loadSection(null, null, undefined, { keepQuestionRows: true });
  }

  syncSort() {
    const { sort, direction } = this.query;
    this.mobileSort.value = sort + '-' + direction;
    const [, glyph, description] = directions.find(([key]) => key === direction);
    for (const [key, { cell, arrow }] of this.headings) {
      if (key === sort) cell.setAttribute('aria-sort', description);
      else cell.removeAttribute('aria-sort');
      arrow.textContent = key === sort ? ' ' + glyph : '';
    }
  }

  paint(answer, append, countedAt) {
    const { fact_count: count, total_fact_count: total = count, field_count: fields, items, next_cursor: cursor } = answer;
    const text = this.query.filter
      ? `${count} of ${total} ${factsLabel(total)}`
      : `${count} ${factsLabel(count)} in ${fields} ${fieldsLabel(fields)}`;
    if (this.count.textContent !== text) this.count.textContent = text;
    if (!append) this.facts.clear();
    for (const fact of items) this.facts.set(fact.fact_id, fact);
    updateWikiFieldRows(this.frame, this, items, { append, cursor, countedAt });
    this.table.hidden = this.rows.childElementCount === 0;
    this.empty.hidden = !this.table.hidden;
    if (this.empty.hidden) return;
    this.emptyText.textContent = this.query.filter ? 'No facts match “' + this.query.filter + '”' : 'No facts in this section.';
    this.clear.hidden = !this.query.filter;
  }

  reveal(fact) {
    this.facts.set(fact.fact_id, fact);
    const row = updateWikiFieldRows(this.frame, this, [fact], { prepend: true });
    this.table.hidden = false;
    this.empty.hidden = true;
    return row;
  }

  dispose() {
    clearTimeout(this.timer);
    this.editor?.close();
    this.root.remove();
  }

  openEditor(opener, fact) {
    if (!this.active() || !this.canAdd() || this.editor) return;
    const { frame, page, section } = this;
    const { pendingActions, envelope, api } = frame.writing;
    let attempt = pendingActions.get(this.scope);
    const stored = attempt?.command.args;
    const dialog = this.editor = frame.node('dialog', 'knowledge-editor wiki-fields-editor');
    const form = frame.node('form', 'knowledge-form');
    const title = frame.node('h2', '', fact && (!stored || fact.field === stored.field)
      ? 'Add another ' + fact.field : 'Add a field');
    title.id = 'wiki-field-add-title';
    dialog.setAttribute('aria-labelledby', title.id);
    const input = (label, tag = 'input', value = '') => {
      const wrap = frame.node('label', 'knowledge-input', label);
      const control = frame.node(tag);
      control.value = value;
      control.required = true;
      control.maxLength = 500;
      wrap.append(control);
      return { wrap, control };
    };
    const field = input('Field', 'input', stored?.field ?? fact?.field);
    const subject = input('Subject', 'input', stored?.subject ?? fact?.subject ?? page.name);
    const words = input('Value', 'textarea', stored?.words);
    words.control.rows = 3;
    const sources = frame.card.sourcePicker(page.workspace_id);
    const status = frame.node('p', 'knowledge-status');
    status.setAttribute('role', 'status');
    const submit = frame.node('button', 'knowledge-primary', 'Add');
    submit.type = 'submit';
    const cancel = frame.button('Cancel', () => dialog.close(), 'knowledge-outline');
    const edit = disabled => {
      field.control.readOnly = disabled || Boolean(fact?.field);
      subject.control.readOnly = disabled;
      words.control.readOnly = disabled;
      sources.host.disabled = disabled;
      cancel.disabled = disabled;
      submit.textContent = attempt ? 'Retry add' : 'Add';
    };
    const actions = frame.node('div', 'knowledge-editor-actions');
    actions.append(cancel, submit);
    form.append(title, field.wrap, subject.wrap, words.wrap, sources.host, status, actions);
    const missingFields = 'Enter a field, a subject and a value.';
    form.addEventListener('input', () => {
      if (status.textContent === missingFields && [field.control, subject.control, words.control].every(input => input.value.trim()))
        status.textContent = '';
    });
    dialog.append(form);
    frame.host.append(dialog);
    edit(Boolean(attempt));
    dialog.addEventListener('cancel', event => { if (attempt) event.preventDefault(); });
    dialog.addEventListener('close', () => {
      sources.dispose();
      dialog.remove();
      this.editor = null;
      if (opener.isConnected) opener.focus({ preventScroll: true });
    }, { once: true });
    form.onsubmit = async event => {
      event.preventDefault();
      if (!this.active() || attempt?.sending) return;
      if (!attempt) {
        const selected = sources.value();
        if (!selected) return;
        const args = { field: field.control.value.trim(), subject: subject.control.value.trim(),
          words: words.control.value.trim(), section, sources: selected };
        if (!(args.field && args.subject && args.words)) { status.textContent = missingFields; return; }
        const command = envelope({ operation_id: crypto.randomUUID(), kind: 'knowledge.field_add',
          target: { page_id: page.id }, args, expected: {} });
        attempt = { command };
        pendingActions.set(this.scope, attempt);
      }
      attempt.sending = true;
      submit.disabled = true;
      edit(true);
      status.textContent = 'Adding…';
      const sent = attempt;
      try {
        await wikiReceipt(command => api.command(command), sent.command);
        pendingActions.delete(this.scope);
        attempt = null;
        if (dialog.open) dialog.close();
        if (this.active()) await frame.refresh();
      } catch (error) {
        if (error.recorded || error.details?.recorded) {
          pendingActions.delete(this.scope);
          attempt = null;
        }
        status.textContent = error.message;
        if (error.code === 'FIELD_OCCUPIED' && error.refusal?.fact_id) {
          const id = error.refusal.fact_id;
          status.append(' ', frame.button('Open existing value', () => {
            dialog.close();
            void frame.card.showCard(id, opener);
          }, 'knowledge-link'));
        }
      } finally {
        sent.sending = false;
        submit.disabled = false;
        edit(Boolean(attempt));
      }
    };
    dialog.showModal();
    (fact?.field ? words.control : field.control).focus();
  }
}
