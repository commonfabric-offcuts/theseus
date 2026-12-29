import { checkedView } from './freshness.mjs';
import { sent } from './quick-create.mjs';
import { routeHref } from './topic-navigation.mjs';
import { same } from './cleanup.mjs';

const AGAIN = ' Choose Retry send to try the same post again.';
const sourceWriting = ({ body, attachments, quotes, addressees, intent, whisper, pencil_destination, mention_exclusions }) =>
  ({ body, attachments, quotes, addressees, intent: intent ?? null, whisper: whisper ?? null,
    ...(pencil_destination ? { pencil_destination, mention_exclusions: mention_exclusions ?? null } : {}) });

export class PencilConversation {
  constructor({ api, bootstrap, workspaceId, sourceTopicId, changed }) {
    Object.assign(this, { api, bootstrap, changed });
    const key = JSON.stringify(['pencil-conversation', bootstrap.instance_id, bootstrap.actor, sourceTopicId]);
    this.selectedKey = key + '.selected';
    this.sending = this.checking = false;
    try {
      this.pending = this.savedPost();
    } catch {
      this.pending = null;
    }
    this.recovered = this.pending?.writing ?? this.pending?.request.args ?? null;
    this.earlierPost = this.checkEarlierPost(key, workspaceId);
  }

  // The retired tab saved a separate operation in this tab's session.
  // Only inspect its receipt. Never retry it or restore it into a routed draft.
  async checkEarlierPost(key, workspaceId) {
    let raw;
    try { raw = sessionStorage.getItem(key); } catch { return null; }
    if (!raw) return null;
    try {
      const saved = JSON.parse(raw);
      const request = saved.request ?? saved;
      if (request.instance_id === this.bootstrap.instance_id && request.kind === 'message.post' &&
          typeof request.operation_id === 'string' && request.target?.topic_id) {
        const receipt = checkedView(await this.api.view('operation', { operation_id: request.operation_id }),
          this.bootstrap.instance_id);
        if (receipt.operation_id === request.operation_id && receipt.kind === request.kind &&
            receipt.recorded === true && receipt.status === 'committed' &&
            receipt.result?.topic?.id === request.target.topic_id && typeof receipt.result.message_id === 'string' &&
            receipt.result.message_id) {
          try {
            if (sessionStorage.getItem(key) === raw) sessionStorage.removeItem(key);
          } catch {
            // A storage failure does not invalidate the confirmed receipt.
          }
          return null;
        }
      }
    } catch {
      // An interrupted read does not establish what happened to the post.
    }
    return routeHref({ kind: 'conversation', id: workspaceId });
  }

  savedPost() {
    return JSON.parse(localStorage.getItem(this.selectedKey));
  }

  recoverWriting() {
    const writing = this.recovered;
    this.recovered = null;
    return writing;
  }

  remember(pending) {
    try {
      if (pending) localStorage.setItem(this.selectedKey, JSON.stringify(pending));
      else {
        const saved = this.savedPost();
        if (!saved || saved.request.operation_id === this.pending?.request.operation_id) localStorage.removeItem(this.selectedKey);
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

  confirmed(answer, pending) {
    const { request } = pending;
    if (answer?.topic?.id !== request.target.topic_id || typeof answer?.message_id !== 'string') return false;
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
    if (this.sending || this.checking || !target) return null;
    this.sending = true;
    this.changed();
    let uncertain = false, dispatched = null;
    const checkSavedRoute = () => {
      try { this.pending = this.savedPost(); }
      catch (error) { throw Error('The saved post could not be read. Your draft is kept.', { cause: error }); }
      if (this.pending) {
        throw Error('An earlier post is waiting for confirmation. Review the destination and choose Retry send. Your draft is kept.');
      }
    };
    try {
      if (!this.pending) checkSavedRoute();
      if (!this.pending) {
        const { topicId } = target;
        const writing = structuredClone(sourceWriting(draft));
        const { body, attachments, quotes } = writing;
        const { authority_id, authority_epoch } = this.bootstrap.authority;
        const request = {
          v: 1, instance_id: this.bootstrap.instance_id, operation_id: crypto.randomUUID(), kind: 'message.post',
          target: { topic_id: topicId },
          expected: { authority: { authority_id, authority_epoch },
            open_destination: target.kind === 'outcome' ? 'conversation' : 'topic',
            pencil_draft: { id: draft.id, generation: draft.generation, revision: draft.revision } },
          args: { body, attachments, quotes, ...addressing },
        };
        this.remember({ request, writing, target, ...(historyScope ? { historyScope } : {}) });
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
      if (['FORBIDDEN', 'OUTCOME_ARCHIVED', 'OUTCOME_COMPLETED', 'OUTCOME_REACHED', 'DESTINATION_UNAVAILABLE'].includes(error.code))
        throw Error('This destination is unavailable. Your draft is kept.', { cause: error });
      throw error;
    } finally {
      this.sending = false;
      this.changed();
    }
  }
}
