import { checkedView } from './freshness.mjs';
import { sent } from './quick-create.mjs';
import { routeHref } from './topic-navigation.mjs';

const AGAIN = ' Choose Send to try the same post again.';
const sourceWriting = ({ body, attachments, quotes, addressees, intent, whisper }) =>
  ({ body, attachments, quotes, addressees, intent: intent ?? null, whisper: whisper ?? null });

export class PencilConversation {
  constructor({ api, bootstrap, workspaceId, sourceTopicId, changed }) {
    Object.assign(this, { api, bootstrap, workspaceId, changed });
    this.key = JSON.stringify(['pencil-conversation', bootstrap.instance_id, bootstrap.actor, sourceTopicId]);
    this.destination = this.coordinator = null;
    this.result = null;
    this.words = '';
    this.loading = this.sending = false;
    try {
      this.pending = this.savedPost();
    } catch {
      this.pending = null;
    }
    this.recovered = this.pending?.writing ?? this.pending?.request.args ?? null;
  }

  savedPost() {
    const saved = JSON.parse(sessionStorage.getItem(this.key));
    return saved?.request ? saved : saved ? { request: saved, writing: null } : null;
  }

  recoverWriting() {
    const writing = this.recovered;
    this.recovered = null;
    return writing;
  }

  remember(pending) {
    try {
      if (pending) sessionStorage.setItem(this.key, JSON.stringify(pending));
      else {
        const saved = this.savedPost();
        if (saved && saved.request.operation_id !== this.pending?.request.operation_id) return;
        sessionStorage.removeItem(this.key);
      }
    } catch (error) {
      const words = pending ? 'The post could not be saved for retry. Your draft is kept.'
        : 'The saved post could not be cleared. Retrying will check the same post.';
      throw Error(words, { cause: error });
    }
    this.pending = pending;
  }

  holdsDraft(draft) {
    const pending = this.pending;
    if (!pending) return false;
    const writing = sourceWriting(draft);
    return pending.writing ? JSON.stringify(writing) === JSON.stringify(pending.writing)
      : JSON.stringify({ body: writing.body, attachments: writing.attachments, quotes: writing.quotes }) === JSON.stringify(pending.request.args);
  }

  async load() {
    if (this.loading || this.sending || this.result) return;
    this.loading = true;
    this.words = '';
    this.changed();
    try {
      const answer = checkedView(await this.api.view('conversation', { workspace_id: this.workspaceId }), this.bootstrap.instance_id);
      this.coordinator = answer.conversation?.coordinator?.actor_id ?? null;
      this.destination = answer.conversation?.coordinator ? answer.conversation.topic_id : null;
      if (!answer.conversation) this.words = 'This outcome has no Conversation.';
      else if (!this.destination) this.words = 'This Conversation has no coordinator.';
    } catch {
      this.destination = this.coordinator = null;
      this.words = 'The Conversation could not be read. Choose its tab to try again.';
    } finally {
      this.loading = false;
      this.changed();
    }
  }

  async send(draft) {
    if (this.sending || this.loading || this.result || (!this.destination && !this.pending)) return null;
    if (!this.pending) {
      try { this.pending = this.savedPost(); }
      catch (error) { throw Error('The saved post could not be read. Your draft is kept.', { cause: error }); }
    }
    if (!this.pending) {
      const writing = structuredClone(sourceWriting(draft));
      const { body, attachments, quotes } = writing;
      const { authority_id, authority_epoch } = this.bootstrap.authority;
      const request = {
        v: 1, instance_id: this.bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'message.post',
        target: { topic_id: this.destination }, expected: { authority: { authority_id, authority_epoch } },
        args: { body, attachments, quotes },
      };
      this.remember({ request, writing });
    }
    const { request } = this.pending;
    this.sending = true;
    this.words = 'Sending…';
    this.changed();
    let uncertain = false;
    try {
      const answer = await sent(this.api, request, () => { uncertain = true; }, AGAIN);
      if (answer?.topic?.id !== request.target.topic_id || typeof answer?.message_id !== 'string') {
        uncertain = true;
        throw Error('The posted message could not be confirmed.' + AGAIN);
      }
      const { id: topicId } = answer.topic, { message_id: rootId } = answer;
      this.result = { topicId, rootId, coordinator: topicId === this.destination ? this.coordinator : null,
        href: routeHref({ kind: 'topic', id: topicId, message: rootId, land: 'dossier' }) };
      this.words = 'Sent';
      return answer;
    } catch (error) {
      if (!uncertain) this.remember(null);
      this.words = '';
      throw error;
    } finally {
      this.sending = false;
      this.changed();
    }
  }

  newQuestion() {
    this.result = null;
    this.words = '';
    return this.load();
  }
}
