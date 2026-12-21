import { EditorRegistry } from './app-session.mjs';
import { Editor } from './editor.mjs';
import { checkedView } from './freshness.mjs';
import { InlineComposer } from './inline-composer.mjs';
import { SendHistory } from './send-history.mjs';
import { openJournal } from './journal.mjs';
import { pencilShortcut } from './pencil-keys.mjs';

const EMPTY_UPLOADS = { current: () => [] };
const TEXT = 'input, textarea, select, [contenteditable]';

export class OutcomePencil {
  constructor({ api, bootstrap, workspace, search, button, sheet, recovery, listen, openConversationDossier, starCallbacks }) {
    Object.assign(this, { api, bootstrap, workspace, search, button, sheet, recovery, listen, openConversationDossier, starCallbacks });
    this.document = button.ownerDocument;
    button.setAttribute('data-outcome-pencil', '');
    sheet.setAttribute('data-outcome-pencil', '');
    this.click = () => this.open('conversation');
    this.key = event => {
      if (event.defaultPrevented || !this.workspace() || this.document.querySelector('dialog[open]')) return;
      const mode = pencilShortcut(event, 'conversation');
      if (mode !== 'search' && mode !== 'conversation') return;
      const active = this.document.activeElement;
      const fromPurpose = event.code === 'KeyC' && active?.id === 'outcome-purpose-input';
      if (!fromPurpose && (this.composer || event.target?.closest?.(TEXT) || active?.closest?.(TEXT))) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        this.open(mode);
        const input = mode === 'search' ? this.composer?.searchInput : this.composer?.pencilInput;
        input?.take();
      }
    };
    button.addEventListener('click', this.click);
    this.document.addEventListener('keydown', this.key, true);
    this.depart = () => this.dispose();
    this.document.defaultView.addEventListener('pagehide', this.depart, { once: true });
  }

  get sending() {
    const post = this.composer?.conversation;
    return Boolean(post?.sending && post.pending?.target);
  }
  get hasUnprotectedWriting() { return this.sending || this.registry?.hasUnprotectedWriting === true; }

  available() {
    const available = Boolean(this.workspace());
    this.button.hidden = !available;
    if (!available && this.sheet.open) this.sheet.close();
  }

  open(mode, options) {
    const workspace = this.workspace();
    if (this.disposed || this.api.signedOut || !workspace || this.sheet.open) return;
    this.composer ??= this.mount(workspace);
    if (options?.destination) this.composer.popDestination(options.destination, options.returnFocus);
    else this.composer.pop(mode, options);
    return this.composer;
  }

  openDestination(destination, returnFocus) {
    this.open('message', { destination, returnFocus });
  }

  openTag(name, opener) {
    const search = this.open('search', { returnFocus: opener })?.search;
    if (!search) return;
    search.setEverywhere(false);
    search.chooseTag(name);
  }

  mount(workspace) {
    const { api, bootstrap } = this, instanceId = bootstrap.instance_id;
    const matches = () => !this.disposed && this.workspace()?.id === workspace.id;
    const topicId = workspace.conversation_id;
    const empty = new Editor({ instanceId, actor: bootstrap.actor, sourceRef: { kind: 'workspace', id: workspace.id } });
    const fallback = { topic: { id: workspace.id, title: workspace.title }, editors: { reply: empty } };
    const registry = editor => editor === empty ? null : this.registry;
    const sendHistory = new SendHistory({ instanceId, actor: bootstrap.actor,
      epoch: () => (this.registry?.runtime.current ?? bootstrap.authority)?.authority_epoch, storage: () => localStorage });
    const composer = new InlineComposer({
      instanceId, sendHistory,
      search: this.search,
      ...this.starCallbacks,
      conversation: { api, bootstrap, workspaceId: workspace.id, sourceTopicId: topicId ?? workspace.id,
        title: () => this.workspace()?.title ?? workspace.title,
        open: this.openConversationDossier, replyRegistry: () => this.registry,
        ownsDraft: (p, editor) => !api.signedOut && (matches() || this.disposed) && registry(editor)?.ownsInlineDraft(p, editor),
        keepDraft: (p, editor) => !api.signedOut && (matches() || this.disposed) && registry(editor)?.keepInlineDraft(p, editor) },
      admits: (p, editor) => matches() && (p === fallback || this.registry?.isCurrent(p, editor)),
      writable: editor => Boolean(registry(editor) && !editor.unavailable),
      uploads: editor => registry(editor)?.sessionFor(editor).uploads ?? EMPTY_UPLOADS,
      edit: (editor, p) => registry(editor)?.isCurrent(p, editor) ? registry(editor).edited(editor) : null,
      status: editor => registry(editor)?.status(editor) ?? '',
      sign: editor => registry(editor)?.saveSign(editor).state,
      savedAt: editor => registry(editor)?.savedTime(editor),
      reviewState: editor => this.recovery.state(editor),
      review: (editor, p, opener) => this.recovery.open(editor, opener, p, {
        registry: this.registry, journal: this.journal, changed: () => composer.paintStatus(), surface: composer,
      }),
      renderPending: () => {},
      retry: () => this.loadWriting(workspace, composer, matches),
      openConversation: () => this.loadWriting(workspace, composer, matches),
      images: topicId ? () => api.view('topic_images', { topic_id: topicId }).then(answer => checkedView(answer, instanceId)) : null,
      imageBytes: async item => (await api.media(instanceId, item.attachment, item.source_ref)).blob,
    }, { outcome: true });
    composer.show(fallback);
    return composer;
  }

  async loadWriting(workspace, composer, matches) {
    const topicId = workspace.conversation_id;
    if (!topicId || this.loading || this.registry || !matches()) return;
    this.loading = true;
    const { api, bootstrap } = this, instanceId = bootstrap.instance_id;
    try {
      if (composer.conversation.settling) await composer.conversation.settleEarlier(matches);
      if (!matches()) return;
      const room = checkedView(await api.view('topic', { topic_id: topicId }), instanceId).topic;
      if (room?.id !== topicId || room.workspace_id !== workspace.id) throw Error('The Conversation identity could not be confirmed.');
      if (!matches()) return;
      const journal = await openJournal({ listen: this.listen, instanceId, actor: bootstrap.actor, ...(bootstrap.person ? { person: true } : {}) });
      if (!matches() || api.signedOut) { journal.close(); return; }
      this.journal = journal;
      this.registry = new EditorRegistry({ api, bootstrap, journal, present: p => { if (matches()) composer.show(p, { keepOpen: true }); },
        changed: editor => { if (matches()) { composer.paintStatus(); this.recovery.changed(editor); } },
        activity: () => { if (matches()) composer.paintStatus(); } });
      await this.registry.initializeInline(room);
    } catch (error) {
      this.registry?.dispose(); this.registry = null;
      this.journal?.close(); this.journal = null;
      if (matches()) composer.notice(['Conversation writing could not be read.', error]);
    } finally {
      this.loading = false;
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.button.removeEventListener('click', this.click);
    this.document.removeEventListener('keydown', this.key, true);
    this.document.defaultView.removeEventListener('pagehide', this.depart);
    this.composer?.dispose();
    this.composer?.retireWriting(() => {
      this.registry?.dispose();
      this.journal?.close();
    });
  }
}
