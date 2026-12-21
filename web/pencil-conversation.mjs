import { checkedView } from './freshness.mjs';
import { sent } from './quick-create.mjs';
import { routeHref } from './topic-navigation.mjs';
import { same } from './cleanup.mjs';

// A fast Back can return to the source before the old page has cleared
// its writing. Only that same actor's source editor waits for the save.
const departing = new Map();

const AGAIN = ' Choose Send to try the same post again.';
const sourceWriting = ({ body, attachments, quotes, addressees, intent, whisper, pencil_destination, mention_exclusions }) =>
  ({ body, attachments, quotes, addressees, intent: intent ?? null, whisper: whisper ?? null,
    ...(pencil_destination ? { pencil_destination, mention_exclusions: mention_exclusions ?? null } : {}) });

export class PencilConversation {
  constructor({ api, bootstrap, workspaceId, sourceTopicId, changed }) {
    Object.assign(this, { api, bootstrap, workspaceId, changed });
    this.key = JSON.stringify(['pencil-conversation', bootstrap.instance_id, bootstrap.actor, sourceTopicId]);
    this.selectedKey = this.key + '.selected';
    this.destination = null;
    this.words = '';
    this.loading = this.sending = this.checking = false;
    this.settling = departing.get(this.key);
    if (!this.settling) this.restore();
  }

  finishOnDeparture(post, close) {
    // A returning page may already have prefetched the old editor. Keep the
    // barrier until the source opens, even if the post finishes first.
    departing.set(this.key, post.then(close, close));
  }

  async settleEarlier(current) {
    const earlier = this.settling;
    await earlier;
    if (!current()) return;
    if (departing.get(this.key) === earlier) departing.delete(this.key);
    this.restore();
  }

  restore() {
    this.settling = null;
    try {
      this.pending = this.savedPost();
    } catch {
      this.pending = null;
    }
    this.recovered = this.pending?.writing ?? this.pending?.request.args ?? null;
  }

  savedPost() {
    const saved = JSON.parse(localStorage.getItem(this.selectedKey) ?? sessionStorage.getItem(this.key));
    return saved?.request ? saved : saved ? { request: saved, writing: null } : null;
  }

  recoverWriting() {
    const writing = this.recovered;
    this.recovered = null;
    return writing;
  }

  remember(pending) {
    const selected = (pending ?? this.pending)?.target;
    const key = selected ? this.selectedKey : this.key;
    try {
      const storage = selected ? localStorage : sessionStorage;
      if (pending) storage.setItem(key, JSON.stringify(pending));
      else {
        const saved = JSON.parse(storage.getItem(key));
        if (!saved || (saved.request ?? saved).operation_id === this.pending?.request.operation_id) storage.removeItem(key);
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
    const identity = pending.request.expected?.pencil_draft;
    if (identity && (draft.id !== identity.id || draft.generation !== identity.generation || draft.revision !== identity.revision)) return false;
    const { body, attachments, quotes } = draft;
    return pending.writing ? same(sourceWriting(draft), pending.writing) : same({ body, attachments, quotes }, pending.request.args);
  }

  async load() {
    if (this.loading || this.sending) return;
    this.loading = true;
    this.words = '';
    this.changed();
    try {
      this.destinationRead = this.api.view('conversation', { workspace_id: this.workspaceId });
      const answer = checkedView(await this.destinationRead, this.bootstrap.instance_id);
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

  confirmed(answer, pending) {
    const { request, target } = pending;
    if (answer?.topic?.id !== request.target.topic_id || typeof answer?.message_id !== 'string') return false;
    if (!target) return true;
    const old = request.expected.pencil_draft, next = answer.next_draft;
    return next?.id === old.id && next.revision === old.revision + 1 &&
      typeof next.generation === 'string' && next.generation !== old.generation;
  }

  published(answer, pending, { keepForRecovery = false } = {}) {
    const { id: topicId } = answer.topic, { message_id: rootId } = answer;
    const href = routeHref({ kind: 'topic', id: topicId, message: rootId, land: 'dossier' });
    if (!keepForRecovery) this.remember(null);
    return { target: pending.target, href };
  }

  async checkSelected(current, settle) {
    const pending = this.pending;
    if (!pending?.target || this.sending || this.checking) return;
    this.checking = true;
    this.changed();
    try {
      const { operation_id, kind } = pending.request;
      const receipt = checkedView(await this.api.view('operation', { operation_id }), this.bootstrap.instance_id);
      if (!current() || this.pending !== pending || receipt.operation_id !== operation_id || receipt.kind !== kind ||
          receipt.recorded !== true) return;
      if (receipt.status === 'committed' && this.confirmed(receipt.result, pending)) await settle(receipt.result);
      else if (receipt.status === 'rejected') {
        this.remember(null);
        throw Error(receipt.error?.message ?? 'The earlier post was refused. Your draft is kept.');
      }
    } finally {
      this.checking = false;
      this.changed();
    }
  }

  async send(draft, { target = this.pending?.target, addressing = {}, historyScope = null } = {}) {
    if (this.sending || this.checking || !target && (this.loading || !this.destination && !this.pending)) return null;
    this.sending = true;
    this.words = 'Sending…';
    this.changed();
    let uncertain = false, dispatched = null;
    const checkEarlierPost = () => {
      try { this.pending = this.savedPost(); }
      catch (error) { throw Error('The saved post could not be read. Your draft is kept.', { cause: error }); }
      if (this.pending && (this.pending.target || target)) {
        throw Error('An earlier post is waiting for confirmation. Review the destination and choose Retry send. Your draft is kept.');
      }
    };
    try {
      if (!this.pending) checkEarlierPost();
      if (!this.pending) {
        const topicId = target?.topicId ?? this.destination;
        const writing = structuredClone(sourceWriting(draft));
        const { body, attachments, quotes } = writing;
        const { authority_id, authority_epoch } = this.bootstrap.authority;
        const request = {
          v: 1, instance_id: this.bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'message.post',
          target: { topic_id: topicId },
          expected: { authority: { authority_id, authority_epoch },
            ...(target ? { open_destination: target.kind === 'outcome' ? 'conversation' : 'topic',
              pencil_draft: { id: draft.id, generation: draft.generation, revision: draft.revision } } : {}) },
          args: { body, attachments, quotes, ...(target ? addressing : {}) },
        };
        this.remember({ request, writing, ...(target ? { target } : {}), ...(historyScope ? { historyScope } : {}) });
      }
      const { request } = dispatched = this.pending;
      const answer = await sent(this.api, request, () => { uncertain = true; }, AGAIN);
      if (!this.confirmed(answer, dispatched)) {
        uncertain = true;
        throw Error('The posted message could not be confirmed.' + AGAIN);
      }
      return answer;
    } catch (error) {
      if (!uncertain && dispatched && this.pending === dispatched) this.remember(null);
      if (target && ['FORBIDDEN', 'OUTCOME_ARCHIVED', 'OUTCOME_COMPLETED', 'OUTCOME_REACHED', 'DESTINATION_UNAVAILABLE'].includes(error.code))
        throw Error('This destination is unavailable. Your draft is kept.', { cause: error });
      throw error;
    } finally {
      this.words = '';
      this.sending = false;
      this.changed();
    }
  }
}
