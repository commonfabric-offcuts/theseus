import { checkedView, readFailure } from './freshness.mjs';
import { replyTarget } from './reply-target.mjs';
import { replyWords } from './reply-basis.mjs';
import { routeHref } from './topic-navigation.mjs';
import { currentImages, imageBarrier, samePin } from './upload-state.mjs';
import { WritingInput } from './writing-input.mjs';

const canReply = item => Boolean(item && !item.whisper && !item.withheld && !item.removal && !item.withdrawal);
const sourceMatches = (source, ref, { topicId, rootId }, instanceId) =>
  source?.instance_id === instanceId && source.source_ref?.kind === ref.kind && source.source_ref.id === ref.id &&
  source.topic_id === topicId && source.dossier?.root_id === rootId && source.whisper === false &&
  !source.withheld && !source.removal && !source.withdrawal;
const pendingReply = editor => editor?.submissions.findLast(act => !act.detached && ['preparing', 'prepared'].includes(act.status));

const hasOtherWriting = editor => {
  const { attachments, quotes, whisper, intent } = editor.draft;
  return attachments.length || quotes.length || whisper || intent === 'ask' || currentImages(editor).length || imageBarrier(editor);
};

// The hosted dossier owns the choice of parent. The registry owns every
// version and operation of the reply to that parent.
export class SheetDossierReply {
  constructor({ host, api, bootstrap, current, replyRegistry, modeTab, name, sent }) {
    Object.assign(this, { host, api, bootstrap, current, replyRegistry, name, sent });
    this.open = host.querySelector('[data-dossier-reply]');
    this.form = host.querySelector('form');
    this.target = this.form.querySelector('#inline-dossier-reply-target');
    this.status = this.form.querySelector('[role=status]');
    this.field = this.form.querySelector('textarea');
    this.sendButton = this.form.querySelector('button');
    this.link = this.form.querySelector('a');
    const input = new WritingInput({ field: this.field, editor: () => this.choice?.editor,
      admits: () => this.current() && !this.field.readOnly,
      changed: editor => {
        const choice = this.choice;
        choice.registry.edited(editor).catch(error => this.error(choice, error));
      } });
    this.field.addEventListener('keydown', event => {
      if (input.writingKey(event) || modeTab?.(event) || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter' && event.metaKey && !event.repeat) {
        event.preventDefault();
        if (!this.sendButton.disabled) this.send();
      }
    });
    this.open.addEventListener('click', () => this.begin());
    this.form.addEventListener('submit', event => { event.preventDefault(); this.send(); });
  }

  get editingField() { return this.choice && !this.host.hidden ? this.field : null; }
  get needsSourceCheck() { return ['checking', 'unconfirmed'].includes(this.choice?.sourceState); }

  reset(posted) {
    this.posted = posted;
    this.choice = null;
    this.sentWords = '';
  }

  checkOnOpen(entries) {
    const choice = this.choice;
    if (choice?.editor && !entries.has(choice.item.id)) choice.sourceState = 'checking';
  }

  // A page can omit the pinned parent because newer replies filled it.
  // Refresh that one source while open so a retraction can stop the editor
  // without moving the draft to whichever message came next.
  async checkSource(entries, options) {
    const choice = this.choice, posted = this.posted;
    if (!choice?.editor || !this.current()) return;
    const shown = entries.get(choice.item.id)?.item;
    if (shown) {
      choice.sourceState = canReply(shown) ? 'available' : 'unavailable';
      return;
    }
    choice.sourceState = 'checking';
    this.paint(entries);
    const ref = { kind: 'message', id: choice.item.id };
    let state, revision;
    try {
      const source = checkedView(await this.api.view('source', ref, options), this.bootstrap.instance_id);
      state = sourceMatches(source, ref, posted, this.bootstrap.instance_id) ? 'available' : 'unavailable';
      if (state === 'available') revision = source.revision;
    } catch (error) {
      state = readFailure(error).kind === 'forbidden' ? 'unavailable' : 'unconfirmed';
    }
    if (this.choice === choice && this.posted === posted && this.current() && !options.signal.aborted) {
      choice.sourceState = state;
      choice.sourceRevision = revision;
    }
  }

  paint(entries = this.entries) {
    this.entries = entries;
    this.latest = null;
    for (const { item } of entries.values()) {
      if (!this.latest || item.seq > this.latest.seq) this.latest = item;
    }
    const choice = this.choice;
    const { editor, presentation, registry, item, busy, error, sourceState } = choice ?? {};
    const shown = entries.get(item?.id)?.item;
    const available = entries.size && (shown ? canReply(shown) : sourceState === 'available');
    const pending = pendingReply(editor);
    if (!busy && choice?.attempt?.status === 'confirmed' && !choice.attempt.detached && !editor.draft.body) {
      this.finish();
      return;
    }
    const blocked = !available || !editor || !registry.isCurrent(presentation, editor) || editor.unavailable ||
      editor.authorityRecovery || editor.conflict || editor.adopting || hasOtherWriting(editor) ||
      !samePin(presentation.sourceAuthority, registry.runtime.current);
    this.open.hidden = Boolean(choice) || !canReply(this.latest);
    this.open.disabled = !this.current() || !this.replyRegistry?.();
    this.form.hidden = !choice && !this.sentWords;
    this.field.hidden = this.sendButton.hidden = !choice;
    this.field.readOnly = Boolean(blocked || pending || busy || error);
    this.sendButton.disabled = this.field.readOnly || !editor?.draft.body.trim();
    this.link.hidden = !choice || !available || (!error && !pending && (!editor || !blocked));
    if (choice) this.link.href = routeHref({ kind: 'topic', id: this.posted.topicId, message: item.id });
    const revision = shown ? shown.revision : choice?.sourceRevision;
    const excerpt = available && revision === presentation?.source.revision ? choice?.excerpt : '';
    const recipients = editor?.draft.addressees.map(id => this.name?.(id) ?? id).join(', ');
    const label = available ? [choice?.label, excerpt && '“' + excerpt + '”', recipients && 'To ' + recipients]
      .filter(Boolean).join(' · ') : '';
    if (this.target.textContent !== label) this.target.textContent = label;
    if (!busy) {
      const body = pending?.snapshot.body ?? editor?.draft.body ?? '';
      if (this.field.value !== body) {
        this.field.value = body;
        if (!pending && editor?.draft.caret) this.field.setSelectionRange(editor.draft.caret.start, editor.draft.caret.end);
      }
    }
    const unavailable = sourceState === 'checking' ? 'Checking the reply’s message…' :
      sourceState === 'unconfirmed' ? 'The reply’s message could not be checked. Saved writing is kept.' :
        'The reply’s message is unavailable. Saved writing is kept.';
    const words = !choice ? this.sentWords : error || (!available ? unavailable :
      busy ? 'Sending reply…' : !editor ? 'Reading reply draft…' : pending ? 'Checking whether the reply was sent…' :
      blocked ? 'Continue this saved reply in Conversation.' : editor.draft.body ? registry.status(editor) : '');
    if (this.status.textContent !== words) this.status.textContent = words;
  }

  async begin(item = this.latest, { replace = null } = {}) {
    const { posted, choice: previous } = this;
    const registry = this.replyRegistry?.();
    if (!registry || !this.current() || !posted || !canReply(item)) return;
    if (previous?.item.id === item.id && (previous.editor || !previous.error)) { this.field.focus(); return; }
    if (previous && !replace) return;
    if (previous?.busy) throw Error('Wait for the open reply to finish sending.');
    if (previous?.editor) {
      const { editor } = previous, version = editor.localVersion;
      await previous.registry.persistLocal(editor);
      if (this.choice !== previous || !replace() || this.posted !== posted || editor.localVersion !== version) return;
    }
    const topicId = posted.topicId;
    const choice = this.choice = { item, registry, sourceState: 'checking',
      label: 'In reply to ' + (this.name?.(item.author_id) ?? item.author_id) };
    this.sentWords = '';
    this.paint();
    this.field.focus();
    try {
      const { topic } = checkedView(await this.api.view('reply_destination', { topic_id: topicId }), this.bootstrap.instance_id);
      if (this.choice !== choice) return;
      if (topic?.id !== topicId || topic.archived !== false) throw Error('Open Conversation to review the reply destination.');
      const ref = { kind: 'message', id: item.id };
      const p = await registry.initializeCard(ref, topic);
      if (this.choice !== choice) return;
      const editor = p?.editors.reply, source = p?.source;
      if (!sourceMatches(source, ref, posted, this.bootstrap.instance_id) || editor?.context.topicId !== topicId ||
          editor.sourceRef.kind !== ref.kind || editor.sourceRef.id !== ref.id || p.destinationAvailable !== true)
        throw Error('The reply’s source could not be confirmed.');
      if (replace && source.revision !== item.revision) throw Error('The question changed. Review it before answering again.');
      const body = replyWords(source.body, source.reply_basis, item.author_kind === 'agent');
      const target = replyTarget({ source: { ...source, body } }, { sourceRef: ref, topicId }, topic);
      p.hidden = false;
      choice.presentation = p;
      choice.editor = editor;
      choice.sourceState = 'available';
      choice.sourceRevision = source.revision;
      choice.attempt = pendingReply(editor);
      choice.excerpt = target.excerpt;
      this.paint();
    } catch (error) {
      choice.sourceState = 'unconfirmed';
      this.error(choice, error);
    }
  }

  async send() {
    const choice = this.choice;
    this.paint();
    if (!choice || this.choice !== choice || !this.current() || this.sendButton.disabled) return;
    const { editor, presentation, registry } = choice;
    choice.busy = true;
    this.paint();
    try {
      const { localVersion, clientCycleId, sourceRef } = editor;
      const source = checkedView(await this.api.view('source', sourceRef), this.bootstrap.instance_id);
      if (this.choice !== choice || !this.current() || !registry.isCurrent(presentation, editor) ||
          localVersion !== editor.localVersion || clientCycleId !== editor.clientCycleId) return;
      if (!sourceMatches(source, sourceRef, this.posted, this.bootstrap.instance_id)) throw Error('The reply’s message is unavailable. Saved writing is kept.');
      if (editor.conflict || editor.authorityRecovery || hasOtherWriting(editor) || pendingReply(editor) ||
          !samePin(presentation.sourceAuthority, registry.runtime.current)) return;
      const sending = registry.send(editor, { presentation, stay: true, replyArchiveConfirmed: false });
      choice.attempt = editor.submissions.at(-1);
      const result = await sending;
      if (this.choice !== choice) return;
      if (result?.status === 'confirmed' && !result.detached && !editor.draft.body) this.finish();
      else if (result?.status === 'refused' || result?.detached) this.error(choice, Error('The reply was not sent. Review it in Conversation.'));
    } catch (error) { this.error(choice, error); }
    finally {
      choice.busy = false;
      if (this.choice === choice) this.paint();
    }
  }

  error(choice, error) {
    if (this.choice !== choice) return;
    choice.error = error.message;
    this.paint();
  }

  finish() {
    const focused = this.form.contains(this.host.ownerDocument.activeElement);
    this.choice = null;
    this.sentWords = 'Reply sent';
    this.paint();
    if (focused && this.current() && !this.open.hidden) this.open.focus();
    this.sent();
  }
}
