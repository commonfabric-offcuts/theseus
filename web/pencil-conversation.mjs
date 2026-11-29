import { checkedView } from './freshness.mjs';
import { sent } from './quick-create.mjs';
import { routeHref } from './topic-navigation.mjs';

const AGAIN = ' Choose Send to try the same post again.';

export class PencilConversation {
  constructor({ api, bootstrap, workspaceId, sourceTopicId, changed }) {
    Object.assign(this, { api, bootstrap, workspaceId, changed });
    this.key = JSON.stringify(['pencil-conversation', bootstrap.instance_id, bootstrap.actor, sourceTopicId]);
    this.destination = null;
    this.result = null;
    this.words = '';
    this.loading = this.sending = false;
    try {
      this.pending = JSON.parse(sessionStorage.getItem(this.key));
    } catch {
      this.pending = null;
    }
    this.recovered = this.pending?.args ?? null;
  }

  recoverWriting() {
    const writing = this.recovered;
    this.recovered = null;
    return writing;
  }

  remember(request) {
    this.pending = request;
    try {
      if (request) sessionStorage.setItem(this.key, JSON.stringify(request));
      else sessionStorage.removeItem(this.key);
    } catch { /* The open sheet still retains the exact operation. */ }
  }

  async load() {
    if (this.loading || this.sending || this.result) return;
    this.loading = true;
    this.words = '';
    this.changed();
    try {
      const answer = checkedView(await this.api.view('conversation', { workspace_id: this.workspaceId }), this.bootstrap.instance_id);
      this.destination = answer.conversation?.coordinator ? answer.conversation.topic_id : null;
      if (!answer.conversation) this.words = 'This outcome has no Conversation.';
      else if (!this.destination) this.words = 'This Conversation has no coordinator.';
    } catch {
      this.destination = null;
      this.words = 'The Conversation could not be read. Choose its tab to try again.';
    } finally {
      this.loading = false;
      this.changed();
    }
  }

  async send(draft) {
    if (this.sending || this.loading || this.result || (!this.destination && !this.pending)) return null;
    const args = { body: draft.body, attachments: structuredClone(draft.attachments), quotes: structuredClone(draft.quotes) };
    if (this.pending && JSON.stringify(args) !== JSON.stringify(this.pending.args)) {
      throw Error('Restore the earlier writing to confirm its post. Your new writing is kept.');
    }
    const { authority_id, authority_epoch } = this.bootstrap.authority;
    const request = this.pending ?? {
      v: 1, instance_id: this.bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'message.post',
      target: { topic_id: this.destination }, expected: { authority: { authority_id, authority_epoch } }, args,
    };
    this.remember(request);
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
      this.result = routeHref({ kind: 'topic', id: answer.topic.id, message: answer.message_id, land: 'dossier' });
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
