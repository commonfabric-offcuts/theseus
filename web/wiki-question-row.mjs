import { factGroup, factLabel, wikiFactControl, wikiFactParts } from './wiki-fact-words.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { wikiReceipt } from './wiki-receipt.mjs';

const answerLink = question => ({ rel: 'answers', target_kind: 'fact', target_id: question });
const emptyField = 'No facts in this field yet';
const undoDuration = 6000;

export class WikiQuestionRow {
  constructor(frame, question, timeline = false, page = frame.page) {
    this.frame = frame;
    this.page = page;
    this.timeline = timeline;
    this.doc = frame.doc;
    this.key = JSON.stringify([frame.proposalKey, question.fact_id, 'question-action']);
    this.scope = { wiki: frame.wiki.id, page: page?.id ?? frame.pageId };
    this.pending = frame.proposals?.pendingActions ?? new Map();
    this.root = frame.node('div', 'wiki-question-controls');
    this.bar = frame.node('div', 'wiki-question-tools');
    this.status = frame.node('p', 'knowledge-status');
    this.status.setAttribute('role', 'status');
    this.root.append(this.bar, this.status);
    this.update(question, false);
  }

  get hasWriting() { return Boolean(this.editor?.value || this.dateField?.value || this.pending.has(this.key)); }

  update(question, unlisted = this.unlisted, timeline = this.timeline) {
    this.question = question;
    this.unlisted = unlisted;
    this.timeline = timeline;
    const { keeper, workspace_id } = this.frame.wiki;
    const available = keeper && keeper.id !== this.frame.writing?.bootstrap.actor;
    const canAsk = available && workspace_id === this.page?.workspace_id;
    const pending = this.pending.get(this.key);
    const snapshot = JSON.stringify([question.fact_revision, question.answer_options, question.answer, keeper?.id, keeper?.name, canAsk, unlisted,
      timeline, pending?.request.operation_id, pending?.sending]);
    if (snapshot === this.snapshot) return;
    this.snapshot = snapshot;
    this.menu?.close(false);
    this.menu = null;
    const nodes = timeline && !unlisted ? []
      : [this.frame.node('span', 'wiki-question-unknown', unlisted ? 'Answer for ' : 'Not known yet')];
    if (unlisted) nodes[0].append(...wikiFactParts(this.doc, question.words));
    if (pending) {
      if (pending.result) {
        this.bar.replaceChildren(...nodes);
        queueMicrotask(() => {
          if (this.frame.active() && this.root.isConnected) void this.confirmed(pending);
        });
        return;
      }
      const retry = this.frame.button(pending.sending ? 'Working…' : pending.retry, () => this.run(pending));
      retry.disabled = Boolean(pending.sending);
      nodes.push(retry);
      this.setEditorLocked(true);
      this.bar.replaceChildren(...nodes);
      if (pending.sending && pending.owner !== this && this.observed !== pending.completion) {
        this.observed = pending.completion;
        void pending.completion.then(() => {
          if (!this.frame.active() || !this.root.isConnected) return;
          this.status.textContent = pending.message ?? '';
          this.update(this.question);
          if (pending.result) void this.confirmed(pending);
        });
      }
      return;
    }
    if (unlisted) {
      this.bar.replaceChildren(...nodes);
      this.setEditorLocked(false);
      return;
    }
    if (question.answer) {
      const expanded = this.refreshPicker && question.answer.count > 1;
      if (!this.editor && !expanded) this.closePanel();
      const answer = this.answerButton(question.answer);
      const controls = [answer];
      if (question.answer.count > 1) {
        const more = expanded ? this.pickerOpener : this.frame.button('', () => {
          if (this.pickerOpener === more) this.closePanel();
          else this.openPicker(more);
        });
        more.textContent = '+' + (question.answer.count - 1) + ' more';
        more.setAttribute('aria-expanded', String(Boolean(expanded)));
        controls.push(more);
      }
      this.bar.replaceChildren(...controls);
      this.setEditorLocked(false);
      return;
    }
    if (this.pickerOpener) this.closePanel();
    const { inline, existing } = question.answer_options;
    const answer = this.frame.button(inline ? 'Answer' : 'Answered by…', () =>
      inline ? this.openEditor() : this.openPicker());
    if (!inline && !existing) {
      answer.disabled = true;
    }
    this.ask = this.frame.button(keeper ? 'Ask ' + keeper.name : 'Ask keeper',
      canAsk ? () => this.askKeeper(keeper) : null);
    if (!available) this.ask.setAttribute('aria-description', 'This Wiki has no available keeper');
    else if (!canAsk) this.ask.setAttribute('aria-description', 'Ask is available in the question’s own outcome');
    const more = this.frame.button('⋯', () => this.openMenu(more));
    more.setAttribute('aria-label', 'Question actions');
    more.setAttribute('aria-haspopup', 'menu');
    const dot = () => {
      const separator = this.frame.node('span', 'wiki-question-unknown', '·');
      separator.setAttribute('aria-hidden', 'true');
      return separator;
    };
    if (nodes.length) nodes.push(dot());
    this.bar.replaceChildren(...nodes, answer, dot(), this.ask, more);
    this.setEditorLocked(false);
  }

  setEditorLocked(locked) {
    if (!this.editor) return;
    this.editor.readOnly = locked;
    if (this.dateField) this.dateField.readOnly = locked;
    const stale = this.editorBasis.fact_revision !== this.question.fact_revision;
    const editable = this.question.answer_options?.inline;
    this.save.disabled = locked || stale || this.unlisted || !editable;
    this.cancel.disabled = locked;
    if (stale || this.unlisted || !editable) {
      this.status.textContent = 'This question changed. Copy your answer before closing the editor.';
    }
  }

  closePanel() {
    this.pickerOpener?.setAttribute('aria-expanded', 'false');
    this.pickerOpener = this.refreshPicker = null;
    this.panel?.remove();
    this.panel = this.editor = this.dateField = this.editorBasis = this.save = this.cancel = null;
  }

  openEditor() {
    if (this.editor) return this.editor.focus();
    this.closePanel();
    const form = this.panel = this.frame.node('form', 'wiki-question-edit');
    const input = this.editor = this.frame.node('input');
    input.required = true;
    input.maxLength = 500;
    input.setAttribute('aria-label', 'Answer value');
    input.placeholder = 'Answer value';
    this.cancel = this.frame.button('Cancel', () => {
      this.closePanel();
      if (this.unlisted) this.root.remove();
      this.bar.querySelector('button')?.focus();
    });
    this.save = this.frame.button('Save answer');
    this.save.disabled = false;
    this.save.type = 'submit';
    const actions = this.frame.node('div', 'wiki-question-save');
    actions.append(this.cancel, this.save);
    form.append(input);
    if (this.timeline) {
      const label = this.frame.node('label', 'wiki-question-date', 'Date');
      const date = this.dateField = this.frame.node('input');
      date.type = 'date';
      date.min = '1970-01-01';
      label.append(date);
      form.append(label);
    }
    form.append(actions);
    this.root.append(form);
    const basis = this.editorBasis = this.question;
    form.onsubmit = event => {
      event.preventDefault();
      const words = input.value.trim();
      if (!words || this.save.disabled) return;
      const date = this.dateField?.value;
      const args = { kind: 'fact', subject: basis.subject, words, sources: [],
        ...(date && { date_ms: Date.parse(date) }) };
      const undo = basis.kind === 'unknown' ? null : 'retire';
      this.start(this.frame.card.command('supersede', basis, args), 'Retry answer', undo);
    };
    input.focus();
  }

  openMenu(anchor) {
    const available = this.question.answer_options.existing;
    this.menu = openMessageMenu({
      anchor, label: 'Question actions', fit: true, selectRow: false,
      sheet: this.doc.defaultView.matchMedia('(max-width: 760px)').matches,
      doc: this.doc, win: this.doc.defaultView,
      items: [{ label: 'Answered by…', glyph: 'link', disabled: !available,
        ...(!available && { description: emptyField, tooltip: emptyField }),
        act: () => this.openPicker() }],
    });
  }

  answerButton(fact, previous = null) {
    // The picker restores focus to this exact button after a dispute or an
    // edit. Keep it even when links change the surrounding markup.
    const grouped = previous?.tagName === 'SPAN';
    let button = grouped ? previous.firstChild : previous;
    if (!button) {
      button = this.frame.button('', () => this.frame.card.showCard(fact.fact_id, button));
      button.dataset.factId = fact.fact_id;
    }
    const disputed = fact.validation_status === 'disputed';
    const label = disputed ? 'Contested' : 'Answered';
    const text = fact.value?.trim() ? fact.value : fact.words;
    const parts = wikiFactParts(this.doc, text);
    const title = this.frame.node('strong', '', label);
    if (parts.some(part => typeof part !== 'string')) {
      const row = grouped ? previous : factGroup(this.doc, this.frame.node('span', 'wiki-question-answer'), button);
      button.className = 'wiki-control';
      button.setAttribute('aria-label', label + ' · ' + factLabel(parts));
      button.replaceChildren(title);
      if (row.dataset.answerKey !== text) {
        row.replaceChildren(button, ' · ', ...parts);
        row.dataset.answerKey = text;
      }
      row.toggleAttribute('data-contested', disputed);
      return row;
    }
    button.className = 'wiki-control wiki-question-answer';
    button.removeAttribute('aria-label');
    if (!previous || grouped) button.replaceChildren(this.frame.node('span', 'wiki-question-answer-words'));
    const words = button.firstChild;
    if (words.textContent !== label + ' · ' + text) words.replaceChildren(title, ' · ' + text);
    button.toggleAttribute('data-contested', disputed);
    return button;
  }

  openPicker(opener = null) {
    if (this.editor?.value || this.dateField?.value) {
      this.status.textContent = 'Finish or cancel your answer first.';
      return;
    }
    this.closePanel();
    this.pickerOpener = opener;
    opener?.setAttribute('aria-expanded', 'true');
    const linked = Boolean(this.question.answer);
    const panel = this.panel = this.frame.node('div', 'wiki-question-picker');
    const heading = this.frame.node('strong', '', linked ? 'Answers' : 'Answered by…');
    if (linked) {
      panel.setAttribute('role', 'group');
      panel.setAttribute('aria-label', 'Linked answers');
    }
    const values = this.frame.node('div', 'wiki-question-choices');
    const status = this.frame.node('p', 'knowledge-status');
    status.setAttribute('role', 'status');
    panel.append(heading, this.frame.button('Close choices', () => {
      this.closePanel();
      (opener ?? this.bar.querySelector('[aria-label="Question actions"]'))?.focus();
    }), values, status);
    this.root.append(panel);
    const args = { wiki_id: this.frame.wiki.id, page_id: this.scope.page, fact_id: this.question.fact_id };
    let loadedPages = 0, wantedPages = 1, nextCursor, loading;
    const more = this.frame.button('More facts', () => {
      wantedPages = loadedPages + 1;
      if (!loading) void load(nextCursor);
    });
    const load = async (cursor, refresh = null) => {
      const request = loading = Symbol();
      const current = () => loading === request && this.panel === panel && this.root.isConnected;
      if (!refresh && !cursor) status.textContent = 'Loading facts…';
      const read = refresh ?? this.frame.view.bind(this.frame);
      try {
        const items = new Map();
        let next = cursor, readPages = 0;
        do {
          const answer = await read('knowledge_question_answers', { ...args, ...(next && { cursor: next }) });
          if (!current()) return;
          for (const fact of answer.items) items.set(fact.fact_id, fact);
          next = answer.next_cursor;
          readPages += 1;
        } while (next && refresh && readPages < wantedPages);
        if (refresh) {
          const focused = values.contains(this.doc.activeElement) ? this.doc.activeElement : null;
          const oldButtons = new Map([...values.children].map(row =>
            [row.dataset.factId ?? row.firstChild.dataset.factId, row]));
          const buttons = [...items.values()].map(fact => this.answerButton(fact, oldButtons.get(fact.fact_id)));
          if (buttons.length !== values.children.length || buttons.some((button, index) => button !== values.children[index])) {
            values.replaceChildren(...buttons);
            if (focused) (focused.isConnected ? focused : panel.querySelector('button'))?.focus({ preventScroll: true });
          }
        } else {
          for (const fact of items.values()) {
            if (linked) values.append(this.answerButton(fact));
            else {
              const text = fact.value ?? fact.words;
              const parts = wikiFactParts(this.doc, text);
              const select = this.frame.button(text, () => this.start(
                this.frame.card.command('link', fact, answerLink(args.fact_id)), 'Retry answer link', 'unlink'));
              values.append(wikiFactControl(this.doc, select, parts, 'wiki-question-answer', factLabel(parts), 'Select answer'));
            }
          }
        }
        loadedPages = refresh ? readPages : loadedPages + readPages;
        wantedPages = loadedPages;
        nextCursor = next;
        if (next) {
          if (more.parentNode !== status) status.replaceChildren(more);
        } else {
          if (this.doc.activeElement === more) panel.querySelector('button').focus({ preventScroll: true });
          status.textContent = cursor || items.size ? '' : linked ? 'No linked answers' : emptyField;
        }
      } catch (error) {
        if (!current()) return;
        if (refresh) throw error;
        status.textContent = error.message;
        status.append(this.frame.button('Retry choices', () => load(cursor)));
      } finally {
        if (loading === request) loading = null;
      }
    };
    if (linked) this.refreshPicker = read => load(null, read);
    void load(null);
    panel.querySelector('button').focus();
  }

  askKeeper(keeper) {
    const { id, topic_id, keeper: currentKeeper } = this.frame.wiki;
    if (currentKeeper?.id !== keeper.id) return;
    const { fact_id, words, topic_id: questionTopic } = this.question;
    const page = this.page;
    const pageContext = page.topic_id === topic_id ? ' for ' + page.name.replace(/\s+/g, ' ').trim() : '';
    // A question from this topic is asked in its own words. One from another topic is named by its ID alone.
    const ask = questionTopic === topic_id
      ? 'Please find the answer to “' + words.replace(/\s+/g, ' ').trim() + '” with a source' + pageContext + '. Wiki question `' + fact_id + '`.'
      : 'Please find a sourced answer for Wiki question `' + fact_id + '`.';
    this.start(this.frame.proposals.envelope({
      kind: 'message.post', operation_id: this.doc.defaultView.crypto.randomUUID(),
      target: { topic_id }, expected: {},
      args: { body: ask,
        intent: 'ask', addressees: [keeper.id], subjects: [{ kind: 'wiki', ref: id }] },
    }), 'Retry Ask', null, keeper.name);
  }

  start(request, retry, undo, keeperName = null) {
    if (this.pending.has(this.key)) return;
    return this.run({ request, retry, undo, keeperName, question: this.question, scope: this.scope });
  }

  async run(attempt) {
    if (attempt.sending || this.pending.get(this.key)?.sending) return;
    let settled;
    attempt.completion = new Promise(resolve => { settled = resolve; });
    attempt.owner = this;
    attempt.sending = true;
    attempt.message = null;
    this.pending.set(this.key, attempt);
    if (attempt.undo === 'unlink') this.closePanel();
    this.status.textContent = '';
    this.update(this.question);
    try {
      attempt.result = await wikiReceipt(this.frame.proposals.send, attempt.request);
      attempt.expires = Date.now() + undoDuration;
      this.doc.defaultView.setTimeout(() => {
        if (this.pending.get(this.key) === attempt) this.pending.delete(this.key);
      }, undoDuration);
      if (!attempt.keeperName) this.closePanel();
      if (this.frame.active()) await this.confirmed(attempt);
    } catch (error) {
      if (error.recorded) this.pending.delete(this.key);
      this.status.textContent = attempt.message = error.message;
      if (error.code === 'FIELD_OCCUPIED' || error.code === 'FACT_STATE' || error.code === 'REVISION_CONFLICT') {
        await this.frame.refreshQuestionChange();
      }
    } finally {
      attempt.sending = false;
      attempt.owner = null;
      this.update(this.question);
      settled();
    }
  }

  async confirmed(attempt) {
    if (attempt.noticed) return;
    attempt.noticed = true;
    if (this.pending.get(this.key) === attempt) this.pending.delete(this.key);
    if (!attempt.undo && attempt.keeperName) {
      this.status.textContent = 'Asked ' + attempt.keeperName + '.';
      this.update(this.question);
      return;
    }
    const result = attempt.result;
    const linkedNow = attempt.undo === 'unlink' && result.fact_revision !== attempt.request.expected.fact_revision;
    const remaining = attempt.expires - Date.now();
    if (remaining > 0 && result.changed && (attempt.undo === 'retire' || linkedNow)) {
      this.noticeUndo(attempt, result, remaining);
    } else showDossierUndo(this.doc, 'Answered', null, undefined, undefined, { tone: 'done' });
    await this.frame.refreshQuestionChange();
  }

  noticeUndo(attempt, result, remaining) {
    const kind = attempt.undo === 'retire' ? 'retire' : 'link';
    const args = kind === 'retire' ? {} : { ...attempt.request.args, linked: false };
    const operation = this.frame.card.command(kind, result, args);
    const options = { duration: undoDuration };
    const undo = async () => {
      try {
        await wikiReceipt(this.frame.proposals.send, operation);
        showDossierUndo(this.doc, kind === 'retire' ? 'Answer undone' : 'Answer link removed',
          null, undefined, undefined, options);
        await this.frame.refreshQuestionChange();
      } catch (error) {
        showDossierUndo(this.doc, error.message, error.recorded ? null : undo, undefined, 'Retry Undo', { ...options, tone: 'trouble' });
      }
    };
    showDossierUndo(this.doc, 'Answered', undo, undefined, 'Undo', { ...options, duration: remaining });
  }

  dispose() {
    this.menu?.close(false);
    this.closePanel();
  }
}
