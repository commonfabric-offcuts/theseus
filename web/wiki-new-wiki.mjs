import { wikiSchedulePicker } from './wiki-schedule.mjs';
import { wikiKeeperChoices } from './wiki-keeper.mjs';
import { authorityPair } from './creation.mjs';
import { notebookStore } from './notebook-writing.mjs';
import { openWikiDraft, closeWikiDraft, sendWikiDraft } from './wiki-draft-requests.mjs';
import { offerMove } from './draft-move.mjs';
import { offerWikiDraftUndo } from './wiki-draft-undo.mjs';

const styles = new WeakMap();
const maxQuestions = 100;
const defaults = () => ({ name: '', purpose: 'keeps', keeps: '', instructions: '', questions: [''],
  cadence: 'weekly', approveFirst: false });
const validForm = form => form && ['keeps', 'learns'].includes(form.purpose) &&
  Array.isArray(form.questions) && form.questions.length <= maxQuestions &&
  [...form.questions, form.name, form.keeps, form.instructions].every(words => typeof words === 'string');

const validSource = source => source && typeof source.wiki_id === 'string' && Boolean(source.wiki_id) &&
  typeof source.suggestion_id === 'string' && Boolean(source.suggestion_id);
const sameSource = (first, second) => (first?.wiki_id ?? null) === (second?.wiki_id ?? null) &&
  (first?.suggestion_id ?? null) === (second?.suggestion_id ?? null);

export function loadNewWikiStyle(doc) {
  if (styles.has(doc)) return styles.get(doc);
  const link = Object.assign(doc.createElement('link'), {
    rel: 'stylesheet', href: new URL('./wiki-new-wiki.css', import.meta.url).href,
  });
  const ready = new Promise((resolve, reject) => {
    link.onload = resolve;
    link.onerror = () => {
      link.remove();
      styles.delete(doc);
      reject(Error('Couldn’t load the New wiki sheet.'));
    };
  });
  styles.set(doc, ready);
  doc.head.append(link);
  return ready;
}

export class NewWikiSheet {
  constructor({ host, opener, topic, bootstrap, read, send, envelope, current, openWiki, reopen, closed, suggestion = null, restoreFocus = () => opener.focus() }) {
    Object.assign(this, { host, opener, topic, bootstrap, read, send, envelope, current, openWiki, reopen, closed, restoreFocus });
    this.doc = host.ownerDocument;
    this.binding = { instance_id: bootstrap.instance_id, actor_id: bootstrap.actor, kind: 'wiki-create', topic_id: topic.id };
    this.requestedSuggestion = suggestion && { wiki_id: suggestion.wikiId, suggestion_id: suggestion.id };
    this.editKey = 'theseus-wiki-draft:' + JSON.stringify(this.binding);
    this.editor = crypto.randomUUID();
    this.editSequence = 0;
    const form = defaults();
    if (suggestion) form.name = suggestion.name;
    this.row = { v: 1, form, fromSuggestion: this.requestedSuggestion, create: null, wiki: null, questions: null, images: [] };
    this.writes = Promise.resolve();
    this.lifetime = new AbortController();
  }

  active() { return !this.disposed && this.current(); }

  node(tag, classes, words = '') {
    return Object.assign(this.doc.createElement(tag), { className: classes, textContent: words });
  }

  button(words, act, classes = '') {
    return Object.assign(this.node('button', classes, words), { type: 'button', onclick: act });
  }

  field(tag, label, value = '') {
    const element = this.node(tag, '');
    element.value = value;
    const host = this.node('label', 'new-wiki-field');
    host.append(this.node('span', '', label), element);
    return { element, host };
  }

  command(kind, target, args) {
    return this.envelope({ kind, target, args, expected: {}, operation_id: crypto.randomUUID() });
  }

  async show() {
    const setup = await this.read('knowledge_wiki_setup', { topic_id: this.topic.id });
    if (!this.active()) return;
    if (setup.topic_id !== this.topic.id || setup.can_create !== true) {
      throw Error('Only a topic manager can create a Wiki here.');
    }
    this.setup = setup;
    const store = await openWikiDraft(this.binding, this.doc.defaultView);
    if (!this.active()) { await store.close(); return; }
    this.store = store;
    const saved = await store.get();
    if (!this.active()) return;
    const flush = () => { if (this.editTimer != null) void this.save().catch(() => {}); };
    this.doc.defaultView.addEventListener('pagehide', flush, { signal: this.lifetime.signal });
    this.doc.addEventListener('visibilitychange', () => { if (this.doc.hidden) flush(); }, { signal: this.lifetime.signal });
    if (saved) this.restore(saved);
    this.restoreEdits();
    if (!this.row.wiki) {
      const previous = this.row.fromSuggestion;
      const moving = !this.row.create && this.requestedSuggestion && !sameSource(this.requestedSuggestion, previous);
      if (moving) {
        // Only the suggestion changes. Core accepts either purpose, including
        // a saved Learns draft with questions, instructions and a researcher.
        this.row.fromSuggestion = this.requestedSuggestion;
        this.row.error = null;
        this.edited();
      }
      this.showDialog();
      if (moving && previous) offerMove(this, ['Previous Wiki suggestion'], () => {
        if (!this.active() || this.busy || this.row.create) return;
        this.row.fromSuggestion = previous;
        this.edited();
        return true;
      });
    }
    else if (this.row.tell) this.showDialog();
    else if (this.row.wiki.purpose === 'learns' && (this.row.questions || this.row.error)) await this.showQuestionRetry();
    else await this.run(() => this.saveQuestions());
  }

  restore(saved) {
    const { create, wiki, questions, form, fromSuggestion, tell, home } = saved;
    const requestFor = (request, kind, target, id) => request?.kind === kind &&
      request.instance_id === this.binding.instance_id && request.target?.[target] === id &&
      typeof request.operation_id === 'string' && request.operation_id.length > 0;
    if (saved.v !== 1 || !validForm(form) ||
        (fromSuggestion != null && !validSource(fromSuggestion)) ||
        (create && (!requestFor(create, 'wiki.create', 'topic_id', this.topic.id) ||
          !sameSource(create.args?.from_suggestion, fromSuggestion))) ||
        (wiki && (!create || typeof wiki.id !== 'string' || wiki.topic_id !== this.topic.id ||
          wiki.purpose !== create.args?.purpose || wiki.name !== create.args?.name)) ||
        (questions && (!wiki || !requestFor(questions, 'knowledge.wiki_questions', 'wiki_id', wiki.id))) ||
        (home != null && (!questions || typeof home !== 'string' || !home)) ||
        (tell && (wiki?.purpose !== 'learns' || !requestFor(tell, 'wiki.tell_keeper', 'wiki_id', wiki.id)))) {
      throw Error('The saved Wiki request could not be verified. The saved copy was kept.');
    }
    this.row = saved;
  }

  showDialog() {
    const { form } = this.row;
    const dialog = this.dialog = this.node('dialog', 'new-wiki');
    dialog.setAttribute('aria-label', 'New wiki');
    const sheet = this.node('form', 'new-wiki-form');
    sheet.onsubmit = event => { event.preventDefault(); this.run(() => this.createWiki()); };
    const content = this.dialogContent = this.node('div', 'new-wiki-body');
    const name = this.field('input', 'Name', form.name);
    this.name = name.element;
    this.name.required = true;
    this.name.autofocus = true;
    this.name.oninput = () => { form.name = this.name.value; this.edited(); };
    const modes = this.node('fieldset', 'new-wiki-modes');
    modes.disabled = Boolean(this.row.fromSuggestion);
    modes.append(this.node('legend', '', 'What is it for?'));
    this.purposeInputs = [];
    for (const [id, title, description] of [
      ['keeps', 'Keeps records', 'List what this Wiki keeps.'],
      ['learns', 'Learns a subject', 'List questions for an agent to research.'],
    ]) {
      const card = this.node('label', 'new-wiki-mode');
      const choice = Object.assign(this.node('input', ''), { type: 'radio', name: 'wiki-purpose', value: id, checked: form.purpose === id });
      choice.onchange = () => { form.purpose = id; this.paintMode(); this.edited(); };
      this.purposeInputs.push(choice);
      card.append(choice, this.node('strong', '', title), this.node('span', '', description));
      modes.append(card);
    }
    this.modeFields = this.node('div', 'new-wiki-mode-fields');
    this.dialogStatus = this.node('p', 'new-wiki-status');
    this.dialogStatus.setAttribute('role', 'status');
    this.dialogStatus.textContent = this.row.error ?? (this.row.create ? 'The original Create is saved. Try again to check it.' : '');
    content.append(this.node('h2', 'new-wiki-title', 'New wiki'), name.host, modes, this.modeFields);
    const footer = this.node('footer', 'new-wiki-actions');
    this.closeButton = this.button(this.row.create ? 'Close' : 'Cancel', () => this.closeDialog());
    this.setAsideCreate = this.button(this.row.tell ? 'Open the wiki anyway' : 'Set aside saved Create',
      () => this.run(() => this.setAside()));
    this.createButton = this.node('button', 'new-wiki-primary', this.row.create ? 'Try Create again' : 'Create wiki');
    this.createButton.type = 'submit';
    footer.append(this.closeButton, this.setAsideCreate, this.createButton);
    sheet.append(content, this.dialogStatus, footer);
    dialog.append(sheet);
    dialog.oncancel = event => { event.preventDefault(); this.closeDialog(); };
    this.paintMode();
    this.paintBusy();
    this.host.append(dialog);
    dialog.showModal();
    (this.row.create ? this.createButton : this.name).focus();
  }

  paintMode() {
    const { form } = this.row;
    const learns = form.purpose === 'learns';
    this.modeFields.replaceChildren();
    const keepers = this.setup.keepers ?? [];
    const team = this.setup.researchers ?? [];
    const researcher = this.setup.research_agent;
    const key = learns ? 'researcher' : 'keeper';
    const preferred = learns ? researcher?.id ?? (team.length === 1 ? team[0].id : null) : keepers[0]?.id;
    const choices = this.field('select', learns ? 'Who researches' : 'Who keeps it');
    const mayBeEmpty = !learns || !researcher;
    const options = wikiKeeperChoices(this.setup, learns);
    if (mayBeEmpty) choices.element.append(Object.assign(this.node('option', '', 'No one yet'), { value: '' }));
    for (const [id, name] of options) {
      choices.element.append(Object.assign(this.node('option', '', name), { value: id }));
    }
    const selected = form[key];
    if (!options.has(selected) && (selected !== '' || !mayBeEmpty)) form[key] = preferred ?? '';
    choices.element.value = form[key];
    choices.element.onchange = () => {
      form[key] = choices.element.value;
      if (learns) hint.textContent = instructionLabel();
      this.edited();
    };
    if (!learns) {
      const keeps = this.field('textarea', 'Keeps', form.keeps);
      keeps.element.placeholder = 'people, health, home, cars…';
      keeps.element.oninput = () => { form.keeps = keeps.element.value; this.edited(); };
      this.modeFields.append(keeps.host, choices.host);
      return;
    }
    this.modeFields.append(this.questionFields(form.questions), choices.host);
    this.schedule = wikiSchedulePicker(this.doc, { draft: form, edited: () => this.edited() });
    this.modeFields.append(
      this.schedule.root,
      this.select('Recording', [['record', 'Record with sources, weekly digest'], ['ask', 'Ask before recording']],
        form.approveFirst ? 'ask' : 'record', value => { form.approveFirst = value === 'ask'; }),
    );
    const instructionLabel = () => {
      const researcher = options.get(form.researcher) ?? this.setup.research_agent?.name ?? 'the researcher';
      return 'Tell ' + researcher + ' what to look into (optional)';
    };
    const instruct = this.field('textarea', instructionLabel(), form.instructions);
    const hint = instruct.host.firstElementChild;
    instruct.element.oninput = () => { form.instructions = instruct.element.value; this.edited(); };
    this.modeFields.append(instruct.host);
  }

  select(label, options, value, change) {
    const field = this.field('select', label);
    field.element.append(...options.map(([id, text]) => Object.assign(this.node('option', '', text), { value: id })));
    field.element.value = value;
    field.element.onchange = () => { change(field.element.value); this.edited(); };
    return field.host;
  }

  questionFields(values) {
    const group = this.node('fieldset', 'new-wiki-questions');
    const fields = this.node('div', 'new-wiki-question-list');
    const paint = () => {
      fields.replaceChildren(...values.map((value, index) => {
        const question = this.field('input', 'Question ' + (index + 1), value);
        question.element.oninput = () => { values[index] = question.element.value; this.edited(); };
        question.host.firstElementChild.className = 'new-wiki-hidden-label';
        question.element.placeholder = 'Ask a question';
        const row = this.node('div', 'new-wiki-question');
        row.append(question.host, this.button('✕', () => {
          values.splice(index, 1);
          paint();
          this.edited();
          (fields.querySelectorAll('input')[Math.min(index, values.length - 1)] ?? add).focus();
        }, 'new-wiki-remove'));
        row.lastElementChild.setAttribute('aria-label', 'Remove question ' + (index + 1));
        return row;
      }));
      add.disabled = values.length >= maxQuestions;
    };
    const add = this.button('＋ Add', () => {
      values.push('');
      paint();
      this.edited();
      fields.lastElementChild.querySelector('input').focus();
    });
    group.append(this.node('legend', '', 'Questions to start with'), fields, add);
    paint();
    return group;
  }

  paintBusy() {
    if (this.dialog?.isConnected || this.dialogContent) {
      const frozen = Boolean(this.row.create) || this.busy;
      for (const control of this.dialogContent.querySelectorAll('input, select, textarea, button')) {
        control.disabled = Boolean(frozen) || control.textContent === '＋ Add' && this.row.form.questions.length >= maxQuestions;
      }
      this.closeButton.textContent = this.row.create || this.busy ? 'Close' : 'Cancel';
      this.setAsideCreate.textContent = this.row.tell ? 'Open the wiki anyway' : 'Set aside saved Create';
      this.setAsideCreate.hidden = !this.unresolved;
      this.setAsideCreate.disabled = Boolean(this.busy);
      this.createButton.disabled = Boolean(this.busy);
      this.createButton.textContent = this.row.tellRejected ? 'Open the wiki anyway' :
        this.row.tell ? 'Tell ' + this.tellKeeperName() + ' again' :
          this.row.create ? 'Try Create again' : 'Create wiki';
    }
    if (this.retryPanel) {
      this.retryFields.disabled = Boolean(this.busy || this.row.questions);
      this.retryButton.disabled = Boolean(this.busy);
      this.setAsideQuestions.hidden = !this.unresolved;
      this.setAsideQuestions.disabled = Boolean(this.busy);
    }
  }

  run(action) {
    if (this.busy || !this.active()) return;
    this.dismissMove?.();
    this.busy = true;
    this.paintBusy();
    this.running = Promise.resolve().then(() => this.active() && action()).catch(error => {
      if (this.active()) this.showStatus(error.message);
    }).finally(() => {
      this.busy = false;
      this.running = null;
      if (this.active()) this.paintBusy();
    });
    return this.running;
  }

  showStatus(message) {
    const target = this.retryStatus ?? this.dialogStatus;
    if (target) target.textContent = message;
    else {
      const status = this.node('p', 'new-wiki-status', message);
      status.setAttribute('role', 'status');
      this.opener.parentElement?.append(status);
    }
  }

  restoreEdits() {
    try {
      const edit = JSON.parse(this.doc.defaultView.sessionStorage.getItem(this.editKey));
      const { wiki, questions, tell, create, editRevision, fromSuggestion } = this.row;
      if (!edit) return;
      const sameWriter = editRevision && editRevision.editor === edit.revision?.editor &&
        edit.revision.sequence > editRevision.sequence;
      const sameBase = (editRevision?.id ?? null) === edit.base;
      if ((!sameWriter && !sameBase) || edit.wikiId !== (wiki?.id ?? null) ||
          questions || tell || (create && !wiki) || !validForm(edit.form) ||
          (edit.fromSuggestion != null && !validSource(edit.fromSuggestion)) ||
          (wiki && !sameSource(edit.fromSuggestion, fromSuggestion))) {
        this.clearEdit();
        return;
      }
      this.row.form = edit.form;
      this.row.fromSuggestion = edit.fromSuggestion ?? null;
      this.edited();
    } catch { /* The device journal still holds the most recent saved draft. */ }
  }

  clearEdit() {
    this.edit = null;
    try { this.doc.defaultView.sessionStorage.removeItem(this.editKey); }
    catch { /* This tab might have session storage disabled. */ }
  }

  edited() {
    // A reload can end the IndexedDB transaction. Keep typed words in this
    // tab until the journal has caught up. Only overlay the draft it started
    // from or an earlier save by this editor.
    const revision = { id: crypto.randomUUID(), editor: this.editor, sequence: ++this.editSequence };
    const base = this.edit ? this.edit.base : this.row.editRevision?.id ?? null;
    this.edit = { wikiId: this.row.wiki?.id ?? null, form: this.row.form,
      fromSuggestion: this.row.fromSuggestion, revision, base };
    this.row.editRevision = revision;
    try { this.doc.defaultView.sessionStorage.setItem(this.editKey, JSON.stringify(this.edit)); }
    catch { /* The regular journal save can still succeed. */ }
    clearTimeout(this.editTimer);
    this.editTimer = setTimeout(() => this.save().catch(error => {
      if (this.active()) this.showStatus(error.message);
    }), 120);
  }

  save() {
    clearTimeout(this.editTimer);
    this.editTimer = null;
    const row = structuredClone(this.row), edit = this.edit;
    this.writes = this.writes.catch(() => {}).then(() => this.store.put(row)).then(() => {
      if (edit && edit === this.edit) this.clearEdit();
    });
    return this.writes;
  }

  async clear() {
    clearTimeout(this.editTimer);
    this.editTimer = null;
    await this.writes.catch(() => {});
    if (!this.active()) return;
    await this.store.delete();
    if (this.active()) this.clearEdit();
  }

  async receipt(request) {
    this.unresolved = null;
    await this.save();
    if (!this.active()) throw Error('The request is saved. Reopen the sheet to check it.');
    const from = authorityPair(request.expected.authority);
    const now = authorityPair(this.bootstrap.authority);
    const sameAuthority = from.authority_id === now.authority_id && from.authority_epoch === now.authority_epoch;
    let answer;
    try {
      answer = sameAuthority
        ? await sendWikiDraft(this.bootstrap, request, command => this.send(command), () => this.active())
        : await this.read('operation', { operation_id: request.operation_id });
    } catch (error) {
      if (error.details?.recorded !== true) throw error;
      answer = error.details;
    }
    if (!sameAuthority && answer?.instance_id === request.instance_id &&
        answer?.operation_id === request.operation_id && answer.status === 'unknown' && answer.recorded === false) {
      this.unresolved = answer;
      throw Error('Theseus cannot confirm this request from before the restore. You can set it aside and keep its saved draft.');
    }
    if (answer?.instance_id !== request.instance_id || answer?.operation_id !== request.operation_id ||
        answer?.kind !== request.kind || answer?.recorded !== true || !['committed', 'rejected'].includes(answer.status)) {
      throw Error(answer?.error?.message ?? 'Theseus couldn’t confirm the original request. Try again to check it.');
    }
    return answer;
  }

  async createWiki() {
    if (this.row.wiki) return this.saveQuestions();
    const { form, fromSuggestion } = this.row;
    if (!this.row.create) {
      const name = form.name.trim();
      const learns = form.purpose === 'learns';
      const description = (learns ? form.instructions : form.keeps).trim();
      if (!name) throw Error('Give the Wiki a name.');
      if ([name, description].some(words => [...words].length > 500)) throw Error('Use up to 500 characters for the name or description.');
      this.row.create = this.command('wiki.create', { topic_id: this.topic.id }, {
        name, purpose: form.purpose, keeps: description,
        keeper_id: (learns ? form.researcher : form.keeper) || null,
        ...(learns ? this.schedule.args() : { cadence: 'nightly' }),
        approve_first: learns && form.approveFirst,
        ...(learns && form.questions.some(words => words.trim()) && { defer_keeper_tell: true }),
        ...(fromSuggestion ? { from_suggestion: fromSuggestion } : {}),
      });
    }
    const answer = await this.receipt(this.row.create);
    if (!this.active()) return;
    if (answer.status === 'rejected') {
      this.row.create = null;
      this.row.error = answer.error?.message ?? 'Theseus refused to create the Wiki.';
      await this.save();
      throw Error(this.row.error);
    }
    if (typeof answer.result?.wiki_id !== 'string' || !answer.result.wiki_id) throw Error('Theseus did not confirm which Wiki was created.');
    const { name, purpose, keeps } = this.row.create.args;
    this.row.wiki = { id: answer.result.wiki_id, topic_id: this.topic.id, name, purpose, keeps };
    this.row.error = null;
    await this.save();
    if (this.active()) await this.saveQuestions();
  }

  async saveQuestions() {
    const { wiki, form, home, tell } = this.row;
    const questions = form.questions.map(question => question.trim()).filter(Boolean);
    if (wiki.purpose !== 'learns') return this.finishWiki(wiki);
    if (home || tell || (!questions.length && !this.row.questions)) return this.tellKeeper();
    try {
      if (!this.row.questions) {
        if (questions.some(question => [...question].length > 500)) throw Error('Use up to 500 characters for each question.');
        this.row.questions = this.command('knowledge.wiki_questions', { wiki_id: wiki.id }, { questions });
      }
      const answer = await this.receipt(this.row.questions);
      if (!this.active()) return;
      if (answer.status === 'rejected') {
        this.row.questions = null;
        throw Error(answer.error?.message ?? 'Theseus refused the starting questions.');
      }
      if (answer.result?.wiki_id !== wiki.id || typeof answer.result?.home_page_id !== 'string' ||
          !Array.isArray(answer.result?.facts) || answer.result.facts.length !== this.row.questions.args.questions.length) {
        throw Error('Theseus did not confirm the starting questions.');
      }
      this.row.home = answer.result.home_page_id;
    } catch (error) {
      if (!this.active()) return;
      this.row.error = error.message;
      await this.save();
      if (this.active()) await this.showQuestionRetry();
      return;
    }
    await this.tellKeeper();
  }

  tellKeeperName() {
    return this.row.tellKeeperName ??
      wikiKeeperChoices(this.setup, true).get(this.row.create?.args.keeper_id) ?? 'the keeper';
  }

  async tellKeeper() {
    const { wiki, home, create, tellRejected } = this.row;
    const keeper = create.args.keeper_id;
    if (tellRejected || (!create.args.defer_keeper_tell && (!keeper || keeper === this.binding.actor_id))) {
      return this.finishWiki(wiki, home);
    }
    const args = create.args.defer_keeper_tell ? { finish_setup: true } : {};
    if (!this.row.tell) {
      this.row.tellKeeperName = this.tellKeeperName();
      this.row.tell = this.command('wiki.tell_keeper', { wiki_id: wiki.id }, args);
    }
    try {
      const answer = await this.receipt(this.row.tell);
      if (!this.active()) return;
      if (answer.status === 'rejected') {
        this.row.tellRejected = true;
        throw Error(answer.error?.message ?? 'Theseus refused to tell the keeper.');
      }
      const told = answer.result?.keeper_tell;
      if (answer.result?.wiki_id !== wiki.id ||
          (told !== null && (typeof told?.keeper_id !== 'string' || typeof told?.message_id !== 'string'))) {
        throw Error('Theseus did not confirm the keeper Tell.');
      }
    } catch (error) {
      if (!this.active()) return;
      const name = this.tellKeeperName();
      this.row.error = this.row.tellRejected ?
        "Your wiki is made, but " + name + " couldn't be told. " + error.message :
        "Your wiki is made. Theseus isn't sure " + name + " was told.";
      await this.save();
      if (!this.active()) return;
      this.retryPanel?.remove();
      this.retryPanel = this.retryStatus = null;
      if (!this.dialog) this.showDialog();
      this.showStatus(this.row.error);
      return;
    }
    await this.finishWiki(wiki, home);
  }

  async finishWiki(wiki, home) {
    await this.clear();
    if (!this.active()) return;
    this.dispose();
    await this.openWiki(wiki, home, this.row.fromSuggestion);
  }

  async showQuestionRetry() {
    const frame = await this.openWiki(this.row.wiki, null, null, () => this.active());
    if (!this.active()) return;
    if (!frame?.active()) { this.dispose(); return; }
    this.frame = frame;
    this.dialog?.close();
    this.dialog?.remove();
    this.dialog = this.dialogContent = null;
    this.retryPanel?.remove();
    this.retryPanel = this.node('section', 'new-wiki-retry');
    this.retryPanel.setAttribute('aria-label', 'Unsaved starting questions');
    this.retryStatus = this.node('p', 'new-wiki-status', this.row.error ?? '');
    this.retryStatus.setAttribute('role', 'status');
    this.retryFields = this.questionFields(this.row.form.questions);
    const count = this.row.questions?.args.questions.length ??
      this.row.form.questions.filter(question => question.trim()).length;
    this.retryButton = this.button('Try again', () => this.run(() => this.saveQuestions()), 'new-wiki-primary');
    this.setAsideQuestions = this.button('Set aside saved questions', () => this.run(() => this.setAside()));
    const heading = this.row.questions ? 'The wiki is made. Check whether the questions saved.' :
      'The wiki is made. ' + count + (count === 1 ? ' question didn’t save' : ' questions didn’t save');
    this.retryPanel.append(this.node('h3', '', heading),
      this.retryFields, this.retryStatus, this.retryButton, this.setAsideQuestions);
    frame.article.append(this.retryPanel);
    this.paintBusy();
    this.retryStatus.tabIndex = -1;
    this.retryStatus.focus();
  }

  async setAside() {
    const request = this.row.tell ?? this.row.questions ?? this.row.create;
    if (!request || this.unresolved?.operation_id !== request.operation_id) return;
    const archive = await notebookStore({ ...this.binding, parked_operation_id: request.operation_id }, this.doc.defaultView);
    try {
      if (!this.active()) return;
      await archive.put({ ...this.row, readback: this.unresolved });
      if (!this.active()) return;
      if (this.row.tell) {
        await this.finishWiki(this.row.wiki, this.row.home);
      } else if (this.row.questions) {
        this.row.questions = null;
        this.row.error = 'The earlier question request is kept on this device. Try again to save these questions to this Wiki.';
        this.unresolved = null;
        await this.save();
        if (this.active()) this.showStatus(this.row.error);
      } else {
        await this.clear();
        if (!this.active()) return;
        const returnFocus = this.dialog?.open;
        this.dispose();
        if (returnFocus) this.restoreFocus();
      }
    } finally {
      await archive.close();
    }
  }

  closeDialog() {
    if (!this.active()) return this.dispose();
    if (this.busy || this.row.create) {
      this.dispose();
      this.restoreFocus();
      return;
    }
    this.run(async () => {
      const { form, images } = this.row;
      const written = images.length || [form.name, form.keeps, form.instructions, ...form.questions].some(words => words.trim());
      const draft = !this.row.create && this.row.editRevision && written ? structuredClone(this.row) : null;
      await this.clear();
      if (!this.active()) return;
      this.dispose();
      this.restoreFocus();
      if (draft) offerWikiDraftUndo(this.doc, this.binding, draft, this.reopen, undefined, 'Wiki draft discarded');
    });
  }

  dispose() {
    if (this.disposed) return;
    if (this.editTimer != null) void this.save().catch(() => {});
    this.dismissMove?.();
    this.disposed = true;
    this.lifetime.abort();
    this.dialog?.close();
    this.dialog?.remove();
    this.retryPanel?.remove();
    closeWikiDraft(this.binding, this.writes, this.store)?.catch(() => {});
    this.closed();
  }
}
