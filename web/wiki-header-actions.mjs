import { glyph } from './glyphs.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { wikiLinkTools } from './wiki-links.mjs';
import { wikiKeeperChoices } from './wiki-keeper.mjs';
import { wikiReceipt } from './wiki-receipt.mjs';

const noticeOptions = { duration: 6000, stack: 'wiki-undo-tray' };

export class WikiHeaderActions {
  constructor(frame) {
    this.frame = frame;
    this.doc = frame.doc;
    this.writing = frame.writing;
    this.pending = this.writing?.pendingActions ?? new Map();
    const authority = this.writing?.envelope({}).expected.authority;
    this.binding = [this.writing?.bootstrap.instance_id, authority];
    this.trigger = frame.button('⋯', () => this.open(), 'wiki-link-tool wiki-header-more');
    this.trigger.setAttribute('aria-haspopup', 'menu');
    this.trigger.setAttribute('aria-expanded', 'false');
    this.star = frame.button('', () => this.toggleStar(), 'wiki-link-tool wiki-page-star');
    this.line = frame.node('p', 'wiki-page-subtitle wiki-description');
    this.status = frame.node('p', 'knowledge-status wiki-header-status');
    this.status.setAttribute('role', 'status');
    this.prompt = frame.node('div', 'wiki-header-prompt');
    this.prompt.hidden = this.status.hidden = true;
  }

  get wiki() { return this.frame.wiki; }
  get canEdit() { return Boolean(this.writing && (this.page ? this.page.can_edit : this.canManage)); }

  get key() {
    return JSON.stringify([...this.binding, 'wiki-header', this.wiki.id, this.page?.id ?? null]);
  }

  mount(header, words, page = null) {
    this.page = page;
    const action = page ? 'Page actions' : 'Wiki actions';
    this.trigger.setAttribute('aria-label', action);
    const { tools, items, say } = wikiLinkTools(this.frame, this.trigger, page);
    this.linkItems = items;
    this.sayStar = say;
    const showStar = this.writing && page && page.id !== this.wiki.home_page_id &&
      typeof page.starred === 'boolean' && Number.isSafeInteger(page.star_revision);
    header.toggleAttribute('data-page-star', Boolean(showStar));
    if (showStar) {
      this.paintStar(page);
      tools.insertBefore(this.star, this.trigger);
    }
    header.firstElementChild.after(tools);
    header.append(this.status);
    if (page) {
      const wordsNow = page.description?.words ?? '';
      if (this.line.textContent !== wordsNow) this.line.textContent = wordsNow;
      this.line.hidden = !wordsNow || this.formKind === 'description';
      words.append(this.line);
    }
    this.promptHome = header;
    (this.formKind === 'description' ? words : header).append(this.prompt);
    if (this.form && this.form !== this.prompt.firstChild) this.prompt.replaceChildren(this.form);
    if (this.canEdit && this.pending.has(this.key) && this.status.hidden) this.retryStatus('There is a change to check.');
  }

  manage(canManage, revision) {
    this.canManage = canManage;
    this.wikiRevision = revision;
    if (!this.page && !canManage) this.reset();
  }

  reset() {
    this.menu?.close(false);
    this.closeForm(false);
    this.say('');
    this.sayStar?.('');
    this.starState = null;
    this.page = null;
  }

  say(words) {
    this.status.textContent = words;
    this.status.hidden = !words;
  }

  get starKey() { return JSON.stringify([this.key, 'star']); }

  paintStar({ starred, star_revision }) {
    const key = this.starKey;
    if (this.starState?.key !== key || this.starState.revision <= star_revision) {
      this.starState = { key, starred, revision: star_revision };
    }
    const pressed = this.starState.starred;
    const attempt = this.pending.get(key);
    const label = attempt?.needsCheck ? 'Check star change' : pressed ? 'Unstar this page' : 'Star this page';
    if (this.star.getAttribute('aria-pressed') !== String(pressed)) {
      this.star.setAttribute('aria-pressed', String(pressed));
      this.star.replaceChildren(glyph(pressed ? 'starred' : 'star', this.doc, 18));
    }
    this.star.setAttribute('aria-label', label);
    this.star.title = label;
    this.star.setAttribute('aria-disabled', String(Boolean(attempt?.sending)));
  }

  async refreshStar(read) {
    if (!this.frame.active() || !this.star.isConnected || !this.page) return;
    const key = this.starKey;
    const current = () => this.frame.active() && this.star.isConnected && this.starKey === key;
    try {
      const answer = await read('knowledge_wiki_sections', { wiki_id: this.wiki.id, page_id: this.page.id });
      if (current() && answer.page?.id === this.page.id && typeof answer.page.starred === 'boolean' &&
          Number.isSafeInteger(answer.page.star_revision)) this.paintStar(answer.page);
    } catch (error) {
      if (!current()) return;
      if (error.details?.error?.code !== 'FORBIDDEN') throw error;
      this.frame.pageUnavailable();
    }
  }

  async toggleStar() {
    if (!this.frame.active() || !this.star.isConnected) return;
    const key = this.starKey, state = this.starState;
    const active = () => this.frame.active() && this.star.isConnected && this.starKey === key;
    let attempt = this.pending.get(key);
    if (!attempt) {
      const target = { wiki_id: this.wiki.id, page_id: this.page.id };
      const request = this.request('knowledge.page_star', target, { starred: !state.starred }, { star_revision: state.revision });
      this.pending.set(key, attempt = { request });
    }
    if (attempt.sending) return;
    attempt.sending = true;
    this.star.setAttribute('aria-disabled', 'true');
    this.sayStar('');
    try {
      const { request } = attempt;
      const saved = await wikiReceipt(command => this.writing.api.command(command), request);
      if (saved?.wiki_id !== request.target.wiki_id || saved.page_id !== request.target.page_id ||
          saved.starred !== request.args.starred || !Number.isSafeInteger(saved.star_revision) ||
          saved.star_revision <= request.expected.star_revision) throw Error('The star could not be confirmed.');
      this.pending.delete(key);
      if (!active()) return;
      this.paintStar(saved);
      if (saved.starred && this.starState.revision === saved.star_revision) this.sayStar('Starred · it’s in your sidebar');
    } catch (error) {
      if (error.recorded) this.pending.delete(key);
      else attempt.needsCheck = true;
      if (!active()) return;
      if (error.code === 'REVISION_CONFLICT') {
        await this.refreshStar(this.frame.view.bind(this.frame)).catch(() => {});
        if (active()) this.sayStar('This star changed. Try again.');
      } else {
        this.sayStar(error.recorded ? 'Couldn’t change the star.' : 'Couldn’t confirm. Press again to check.');
      }
    } finally {
      attempt.sending = false;
      if (active()) this.paintStar({ starred: this.starState.starred, star_revision: this.starState.revision });
    }
  }

  retryStatus(words) {
    this.say(words);
    this.status.append(' ', this.frame.button('Check change', () => {
      const attempt = this.pending.get(this.key);
      if (attempt) void this.send(attempt);
    }));
  }

  open() {
    if (!this.frame.active() || !this.trigger.isConnected) return;
    if (this.menu?.root.isConnected) return this.menu.close(true);
    if (this.canEdit && this.pending.has(this.key)) return void this.send(this.pending.get(this.key));
    const item = (label, glyph, act) => ({ label, glyph, act });
    const page = this.page;
    const editItems = !this.canEdit ? [] : page ? [
      item(page.description ? 'Edit the line…' : 'Add a line…', 'pencil', () => this.editDescription(page)),
      item('Rename…', 'pencil', () => this.rename(page)),
      ...(page.kind.trim().toLowerCase() === 'project' ? [
        page.done_ms == null
          ? item('Mark done', 'seat-done', () => this.markDone(page))
          : item('Mark open', 'undo', () => this.markDone(page)),
      ] : []),
      item('Delete page…', 'trash', () => this.confirmDelete(page)),
    ] : [
      item('Rename…', 'pencil', () => this.rename()),
      item('Wiki settings…', 'settings', () => this.settings()),
      item('Archive wiki…', 'archive', () => this.confirmArchive()),
    ];
    const win = this.doc.defaultView;
    const phone = win.matchMedia('(max-width: 760px), (pointer: coarse)').matches;
    this.menu = openMessageMenu({
      anchor: this.trigger, items: [...this.linkItems(phone), ...editItems],
      label: this.trigger.getAttribute('aria-label'), fit: true, selectRow: false, sheet: phone, doc: this.doc, win,
    });
    this.menu?.root.classList.add('wiki-header-menu');
  }

  openForm(kind, label, submit, button = 'Save') {
    this.closeForm(false);
    this.menu?.close(false);
    this.say('');
    this.formKind = kind;
    const form = this.form = this.frame.node('form', 'wiki-header-form');
    form.setAttribute('aria-label', label);
    const actions = this.frame.node('div', 'wiki-header-form-actions');
    const save = this.frame.button(button, () => {}, 'wiki-header-save');
    save.type = 'submit';
    save.classList.toggle('wiki-header-destructive', kind === 'archive' || kind === 'delete');
    actions.append(save, this.frame.button('Cancel', () => this.closeForm(true)));
    form.append(actions);
    form.onsubmit = event => {
      event.preventDefault();
      if (this.frame.active()) submit();
    };
    this.prompt.replaceChildren(form);
    if (kind === 'description') {
      this.line.hidden = true;
      this.line.after(this.prompt);
    }
    this.prompt.hidden = false;
    return form;
  }

  closeForm(focus) {
    const wasEditing = this.formKind === 'description';
    this.form = this.formKind = null;
    this.prompt.replaceChildren();
    this.prompt.hidden = true;
    if (wasEditing) {
      this.line.hidden = !this.line.textContent;
      this.promptHome?.append(this.prompt);
    }
    if (focus && this.trigger.isConnected && !this.trigger.hidden) this.trigger.focus();
  }

  control(form, label, control) {
    const row = this.frame.node('label', 'wiki-header-field', label);
    row.append(control);
    form.prepend(row);
    return control;
  }

  text(form, label, value, multiline = false) {
    const input = this.frame.node(multiline ? 'textarea' : 'input');
    input.value = value;
    input.maxLength = 4096;
    this.control(form, label, input);
    return input;
  }

  request(kind, target, args = {}, expected = {}) {
    return this.writing.envelope({ operation_id: crypto.randomUUID(), kind, target, args, expected });
  }

  description(page, current, words) {
    return this.request('knowledge.page_description_set', { page_id: page.id, wiki_id: this.wiki.id },
      { fact_id: current?.fact_id ?? null, words }, { fact_revision: current?.fact_revision ?? 0 });
  }

  editDescription(page) {
    const previous = page.description?.words ?? '';
    const form = this.openForm('description', 'Edit page description', () => {
      const words = input.value.trim();
      if (words === previous) return this.closeForm(true);
      this.change(this.description(page, page.description, words), words ? 'Page line saved.' : 'Page line cleared.',
        receipt => this.description(page, receipt.description, previous));
    });
    const input = this.text(form, 'The line about this page', previous, true);
    input.rows = 2;
    input.placeholder = 'One short line, shown under the name';
    const editor = this.frame.node('div', 'wiki-description-editor');
    const measure = this.frame.node('div', 'wiki-description-measure');
    measure.setAttribute('aria-hidden', 'true');
    input.replaceWith(editor);
    editor.append(input, measure);
    const syncHeight = () => { measure.textContent = input.value + ' '; };
    input.addEventListener('input', syncHeight);
    syncHeight();
    input.focus();
    input.select();
  }

  pageRequest(action, pageId, args, revision) {
    return this.request('knowledge.page_' + action, { page_id: pageId }, args, { page_revision: revision });
  }

  wikiUpdate(args, revision) {
    return this.request('wiki.update', { wiki_id: this.wiki.id }, args, { topic_revision: revision });
  }

  rename(page) {
    const previous = page?.name ?? this.wiki.name;
    const revision = this.wikiRevision;
    const label = page ? 'Page name' : 'Wiki name';
    const form = this.openForm('rename', 'Rename ' + previous, () => {
      const name = input.value.trim();
      if (!name || name === previous) return this.closeForm(true);
      if (page) {
        this.change(this.pageRequest('rename', page.id, { name }, page.page_revision), 'Page renamed.',
          receipt => this.pageRequest('rename', page.id, { name: previous }, receipt.page_revision));
      } else {
        this.change(this.wikiUpdate({ name }, revision), 'Wiki renamed.',
          receipt => this.wikiUpdate({ name: previous }, receipt.topic_revision));
      }
    });
    const input = this.text(form, label, previous);
    input.required = true;
    input.focus();
    input.select();
  }

  markDone(page) {
    const done = page.done_ms == null;
    this.change(this.pageRequest('done', page.id, { done }, page.page_revision),
      done ? 'Marked done.' : 'Marked open.',
      receipt => this.pageRequest('done', page.id, { done: !done }, receipt.page_revision));
  }

  async confirmDelete(page) {
    const form = this.openForm('delete', 'Delete ' + page.name, () => {
      if (this.frame.discussions?.canLeave() === false) {
        return this.say('Save or cancel the open discussion before deleting the page.');
      }
      this.change(this.pageRequest('retire', page.id, {}, page.page_revision),
        page.name + ' deleted. Its facts stay in Knowledge.',
        (receipt, operation_id) => this.request('knowledge.page_restore', { page_id: page.id, operation_id }, {},
          { page_revision: receipt.page_revision }));
    }, 'Delete page');
    const heading = this.frame.node('p', 'wiki-header-form-title', 'Delete ' + page.name + '?');
    const words = this.frame.node('p', '', 'Checking what stays…');
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    form.prepend(heading, words);
    form.querySelector('button:last-child').focus();
    try {
      const answer = await this.frame.view('knowledge_wiki_sections', {
        wiki_id: this.wiki.id, page_id: page.id, delete_preview: true,
      });
      if (this.form !== form) return;
      if (answer.page?.id !== page.id || !Number.isSafeInteger(answer.fact_count)) {
        throw Error('Could not check the facts that stay.');
      }
      const count = answer.fact_count;
      words.textContent = count === 1 ? 'Its one fact stays in Knowledge.'
        : count ? `Its ${count.toLocaleString()} facts stay in Knowledge.` : 'Any facts you added stay in Knowledge.';
      if (page.photo_ref) words.textContent += ' Its picture stays with its source.';
      submit.disabled = false;
    } catch (error) {
      if (this.form === form) words.textContent = error.message || 'Could not check the facts that stay.';
    }
  }

  confirmArchive() {
    const { id, name } = this.wiki;
    const revision = this.wikiRevision;
    const form = this.openForm('archive', 'Archive ' + name, () => {
      if (this.frame.discussions?.canLeave() === false) {
        return this.say('Save or cancel the open discussion before archiving the Wiki.');
      }
      this.change(this.request('wiki.archive', { wiki_id: id }, {}, { topic_revision: revision }),
        name + ' archived. Its pages and facts stay in Knowledge.',
        (receipt, operation_id) => this.request('wiki.restore', { wiki_id: id, operation_id }, {},
          { topic_revision: receipt.topic_revision }));
    }, 'Archive wiki');
    form.prepend(this.frame.node('p', 'wiki-header-form-title', 'Archive ' + name + '?'),
      this.frame.node('p', '', 'Its pages and facts stay in Knowledge.'));
    form.querySelector('button:last-child').focus();
  }

  select(form, label, choices, value) {
    const control = this.frame.node('select');
    for (const [key, words] of choices) {
      const option = this.frame.node('option', '', words);
      option.value = key ?? '';
      control.append(option);
    }
    control.value = value ?? '';
    return this.control(form, label, control);
  }

  async settings() {
    const form = this.openForm('settings', 'Wiki settings', () => {
      const args = { keeps: keeps.value.trim(), cadence: cadence.value || null, approve_first: approval.checked };
      if (keeper.value !== (wiki.keeper_id ?? '')) args.keeper_id = keeper.value || null;
      const previous = Object.fromEntries(Object.keys(args).map(key => [key, wiki[key] ?? null]));
      if (Object.keys(args).every(key => args[key] === previous[key])) return this.closeForm(true);
      this.change(this.wikiUpdate(args, revision), 'Wiki settings saved.',
        receipt => this.wikiUpdate(previous, receipt.topic_revision));
    });
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    const status = this.frame.node('p', '', 'Opening Wiki settings…');
    status.setAttribute('role', 'status');
    form.prepend(status);
    let wiki, revision, keeps, cadence, keeper, approval;
    try {
      const [latest, setup] = await Promise.all([this.frame.keeper.readKeeper(), this.frame.keeper.readSetup()]);
      if (this.form !== form) return;
      if (latest.wiki?.id !== this.wiki.id || setup.topic_id !== this.wiki.topic_id ||
          latest.can_update !== true || !Number.isInteger(latest.topic_revision)) {
        throw Error('Wiki settings are unavailable.');
      }
      wiki = latest.wiki;
      revision = latest.topic_revision;
      const choices = wikiKeeperChoices(setup, wiki.purpose === 'learns');
      if (wiki.keeper_id && !choices.has(wiki.keeper_id)) {
        choices.set(wiki.keeper_id, wiki.keeper_name ?? 'Previous keeper');
      }
      approval = this.frame.node('input');
      approval.type = 'checkbox';
      approval.checked = wiki.approve_first;
      this.control(form, 'Ask before recording', approval);
      cadence = this.select(form, 'How often', [[null, 'Unscheduled'], ['nightly', 'Nightly'],
        ['weekly', 'Weekly'], ['on_request', 'When I ask'], ['paused', 'Paused']], wiki.cadence);
      keeper = this.select(form, wiki.purpose === 'learns' ? 'Who researches' : 'Who keeps this Wiki',
        [[null, 'No one'], ...choices], wiki.keeper_id);
      keeps = this.text(form, 'What is this Wiki for?', wiki.keeps, true);
      status.remove();
      submit.disabled = false;
      keeps.focus();
    } catch (error) {
      if (this.form === form) status.textContent = error.message || 'Could not open Wiki settings.';
    }
  }

  change(request, label, undo) {
    const key = this.key;
    if (this.pending.has(key)) return void this.send(this.pending.get(key));
    const attempt = { key, request, label, undo, wiki: this.wiki, page: this.page };
    this.pending.set(key, attempt);
    void this.send(attempt);
  }

  async send(attempt) {
    if (attempt.sending) return;
    const active = () => this.frame.active() && this.key === attempt.key;
    if (!attempt.isUndo && !active()) return;
    if (attempt.isUndo && !this.frame.parentCurrent()) return;
    attempt.sending = true;
    if (active()) {
      this.say('Saving…');
      const save = this.form?.querySelector('[type=submit]');
      if (save) save.disabled = true;
    }
    const { request, label, wiki, page } = attempt;
    let receipt;
    try {
      receipt = await wikiReceipt(command => this.writing.api.command(command), request);
      if (request.target.page_id ? receipt?.page_id !== request.target.page_id
        : receipt?.wiki_id !== request.target.wiki_id) throw Error('The change could not be confirmed.');
    } catch (error) {
      if (error.recorded && this.pending.get(attempt.key) === attempt) this.pending.delete(attempt.key);
      if (attempt.isUndo) {
        if (active()) this.say('');
        if (this.frame.parentCurrent()) {
          const words = error.code === 'REVISION_CONFLICT' ? 'This changed again. The newer change was kept.'
            : error.recorded ? error.message : 'Couldn’t confirm Undo. Check the same change.';
          showDossierUndo(this.doc, words, error.recorded ? null : () => this.send(attempt),
            undefined, 'Check Undo', noticeOptions);
        }
      } else if (active()) {
        if (error.code === 'REVISION_CONFLICT' && ['description', 'rename', 'settings'].includes(this.formKind)) {
          this.say('The Wiki changed. Your writing is still here. Cancel and reopen to see the current version.');
        } else if (error.recorded) this.say(error.message);
        else this.retryStatus(error.message);
        const save = this.form?.querySelector('[type=submit]');
        if (save) save.disabled = false;
      }
      return;
    } finally {
      attempt.sending = false;
    }
    if (this.pending.get(attempt.key) === attempt) this.pending.delete(attempt.key);
    if (!active() && !attempt.isUndo) return;
    if (active()) {
      this.closeForm(true);
      this.say('');
    }
    const undo = attempt.undo && receipt.changed !== false && (() => this.send({
      ...attempt, request: attempt.undo(receipt, request.operation_id), label: 'Undone.', undo: null, isUndo: true,
    }));
    showDossierUndo(this.doc, label, undo, undefined, 'Undo', noticeOptions);
    if (request.kind === 'wiki.archive') void this.frame.onArchive?.();
    else if (request.kind === 'wiki.restore') void this.frame.onRestore?.(wiki);
    else if (this.frame.active()) {
      void this.refreshAfter(request.kind, page);
    }
  }

  async refreshAfter(kind, page) {
    if (kind === 'knowledge.page_retire' && this.frame.pageId === page.id) await this.frame.openOverview();
    if (kind === 'knowledge.page_restore' && !this.frame.pageId) await this.frame.openPage(page.id, true);
    await this.frame.refreshAfterProposalChange();
  }
}
