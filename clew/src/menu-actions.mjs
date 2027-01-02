import { writePin } from './pin-write.mjs';
import { inlineWords } from '../../web/message-format.mjs';
import { reactionsOf, thumbed } from '../../web/reactions.mjs';
import { emojiKey } from '../../web/emoji-catalog.mjs';
import { same } from '../../web/cleanup.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { topicUpdateEnvelope, topicFieldFences } from '../../web/topic-state.mjs';
import { arrangeItems, moved, orderOf, toSave } from '../../web/outline-order.mjs';

// A lost reply must not turn a second press into a second operation. Keep
// uncertain attempts across same-page visits, scoped to this reader and pin.
const attempts = new Map(), flights = new Set();
const revision = n => Number.isSafeInteger(n) && n >= 0;
export function menuActions(session, signal, current, tell, refresh, list, archived) {
  const { bootstrap, api } = session;
  const { instance_id, actor } = bootstrap;
  const { authority_id, authority_epoch } = bootstrap.authority;
  const authority = { authority_id, authority_epoch };
  const read = async (name, args, until) => checkedView(await api.view(name, args,
    { signal: until ? AbortSignal.any([signal, until]) : signal, readClass: 'foreground', whileBusy: current }), instance_id);
  const pinReads = new Map();
  globalThis.window?.addEventListener?.('clew:pins', event => pinReads.delete(event.detail), { signal });
  function readPins(topic_id) {
    const shared = pinReads.get(topic_id);
    if (shared) return shared;
    const pending = read('topic_pins', { topic_id }).then(answer => {
      if (!current() || pinReads.get(topic_id) === pending) return answer;
      return readPins(topic_id);
    }).finally(() => {
      if (pinReads.get(topic_id) === pending) pinReads.delete(topic_id);
    });
    pinReads.set(topic_id, pending);
    return pending;
  }
  const command = (kind, target, args, expected = {}) => {
    if (!Object.values(expected).every(revision)) throw Error('Missing revision');
    return { v: 1, instance_id, kind, target, args, operation_id: crypto.randomUUID(), expected: { ...expected, authority } };
  };
  async function apply(key, id, prepare, topics = false, intent, topicId, restoreKey) {
    const scope = JSON.stringify([instance_id, actor, authority, key, id]);
    if (!current() || flights.has(scope)) return;
    flights.add(scope);
    try {
      // An updated view can reverse the action (Star becomes Unstar).
      // Only an identical intent can recover an earlier operation.
      const prior = attempts.get(scope);
      if (prior && prior.intent !== intent) attempts.delete(scope);
      const retry = attempts.get(scope);
      const request = retry?.request ?? await prepare();
      if (retry) restoreKey = retry.restoreKey;
      if (!request || !current()) return;
      attempts.set(scope, { request, intent, restoreKey });
      const answer = await api.command(request, { signal, whileBusy: current });
      if (answer?.operation_id !== request.operation_id || answer.instance_id !== instance_id ||
          answer.kind !== request.kind || answer.recorded !== true ||
          !(answer.status === 'committed' && !answer.error ||
            answer.status === 'rejected' && answer.error?.code && answer.result === null)) throw Error('No receipt');
      if (answer.status === 'committed' && ['message.thumb', 'message.react'].includes(request.kind) &&
          (answer.result?.message_id !== request.target.message_id || answer.result.topic_id !== topicId ||
          Object.entries(request.args).some(([k, v]) => k === 'emoji'
            ? emojiKey(answer.result.emoji) !== emojiKey(v) : answer.result[k] !== v))) throw Error('Wrong receipt');
      if (request.kind === 'stack.aside' && answer.status === 'committed') {
        const result = answer.result;
        if (result?.message_id !== id || result.topic_id !== topicId || result.through !== request.args.through ||
            ('key' in request.args && result.key !== request.args.key) ||
            result.changed !== true || result.aside_revision !== request.expected.aside_revision + 1 ||
            (request.args.done ? result.done?.operation_id !== request.operation_id : !!result.done)) throw Error('Wrong thread receipt');
      }
      attempts.delete(scope);
      if (!current()) return;
      if (request.kind === 'stack.aside') {
        if (answer.status === 'committed') {
          return key === 'aside' && Number.isFinite(restoreKey) ? { ...answer.result, restoreKey } : answer.result;
        }
        tell(answer.error.message || 'Couldn’t change this thread. Check the latest version.');
        void refresh();
        return;
      }
      if (answer.status === 'committed' && key === 'archive' && request.args.archived) {
        archived(() => topic({ id, archived: true }, 'archive'));
      } else tell(answer.status === 'committed' ? 'Saved' : 'Couldn’t save that change. Check the latest version.');
      if (topics) void list();
      void refresh();
      if (answer.status === 'committed') return answer.result;
    } catch {
      if (current()) tell(attempts.has(scope) ? 'Unconfirmed. Choose the same action to check it again.' : 'Couldn’t verify that action.');
    } finally { flights.delete(scope); }
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      tell('Copied');
    } catch { tell('Couldn’t copy. Check clipboard access.'); }
  }
  const link = args => location.origin + '/clew/?' + new URLSearchParams(args);
  function message(item, key, messages, pinned, observed) {
    const { id, topic_id, acts, stack_position: position } = item;
    if (key === 'link') return copy(link({ topic: topic_id, message: id }));
    if (key === 'text') return item.preview ? tell('Open the full message before copying.') : copy(item.body);
    const target = { message_id: id };
    if (key === 'pin') return pin(item, !pinned, 'dossier');
    const intent = key === 'star' ? !acts?.starred :
      key === 'reopen' ? position?.aside_revision : undefined;
    return apply(key, id, async () => {
      switch (key) {
        case 'star': return command('message.star', target, { starred: !acts.starred }, { star_revision: acts.star_revision });
        case 'update': return command('message.refresh', target, {}, { message_revision: item.revision });
        case 'cover': return command('stack.cover_refresh', target, {}, { cover_revision: acts.cover_revision });
        case 'unread': {
          const page = await read('editor_state', { topic_id, source_ref: { kind: 'message', id }, limit: 1, unsent: true });
          if (!same(page.source_ref, { kind: 'message', id }) || !same(page.destination, { topic_id }) ||
              !page.source_available || !page.destination_available || !page.mark) throw Error('No mark');
          return command('message.mark', target, { marked: true }, { mark_revision: page.mark.mark_revision });
        }
        case 'reopen': {
          if (position?.root_id !== id || !position.below || position.aside_keep || !Number.isFinite(position.order_key))
            throw Error('No filed thread');
          return command('stack.aside', target, { through: null, key: position.order_key },
            { aside_revision: position.aside_revision, place_revision: position.place_revision });
        }
        case 'mark-done':
        case 'aside': {
          if (position?.root_id !== id || position.below && !position.aside_keep) throw Error('No active thread');
          let through = observed ?? item.seq;
          if (through < item.seq) throw Error('Stale thread');
          if (observed == null) for (const member of messages.values()) {
            if (member.topic_id === topic_id && member.stack_position?.root_id === id) through = Math.max(through, member.seq);
          }
          if (!revision(through)) throw Error('Missing boundary');
          const args = { through, clear_new: true, ...(key === 'mark-done' && { done: true }) };
          return command('stack.aside', target, args, { aside_revision: position.aside_revision });
        }
      }
    }, false, intent, topic_id, position?.order_key);
  }
  function topic(item, key) {
    const { id, workspace_id } = item;
    if (key === 'copy') return copy(link({ topic: id }));
    if (key === 'settings' || key === 'rename') {
      window.open('/?' + new URLSearchParams({ topic: id }) + '#act=topic-' + key, '_blank', 'noopener');
      return;
    }
    return apply(key, id, async () => {
      if (key === 'read') {
        const page = await read('topic_messages', { topic_id: id, audience: 'all', direction: 'before', limit: 1 });
        if (page.topic_id != null && page.topic_id !== id || !Array.isArray(page.items) || page.items.length > 1) throw Error('Wrong topic');
        if (!page.items.length) { tell('Nothing to mark read'); return; }
        const newest = page.items[0];
        if (newest.topic_id !== id || !revision(newest.seq)) throw Error('Wrong boundary');
        return command('topic.read_through', { topic_id: id }, { seq: newest.seq });
      }
      if (key === 'up' || key === 'down') {
        const page = await read('workspace_topics', { workspace_id, limit: Math.min(30, bootstrap.limits.page_max) });
        const order = orderOf(page);
        if (!order || page.items.some(t => t.workspace_id !== workspace_id)) throw Error('Wrong workspace');
        const ids = arrangeItems(page.items, order.ids).map(t => t.id);
        const next = moved(ids, id, key === 'up' ? -1 : 1);
        if (!next) { tell('No topic in that direction'); return; }
        return command('outline.order_set', { workspace_id }, { ids: toSave(order.ids, next) }, { order_revision: order.revision });
      }
      if (key === 'state' || key === 'archive') {
        const args = key === 'archive' ? { archived: !item.archived } :
          { state: item.state === 'done' ? 'active' : 'done', keep_note: true };
        return topicUpdateEnvelope(bootstrap, item, args, topicFieldFences(item, key === 'archive' ? 'archived' : 'state'));
      }
    }, true, key === 'state' ? item.state !== 'done' : key === 'archive' ? !item.archived : undefined);
  }
  function react(item, emoji, value) {
    if (item.author_id === actor || item.withheld || item.removal || item.withdrawal) return;
    const target = { message_id: item.id };
    return apply('reaction:' + emojiKey(emoji), item.id, () => {
      const reactions = reactionsOf(item);
      if (emoji === '👍') {
        const expected = { thumb_revision: reactions.thumb_revision };
        if (value && !thumbed(item, actor) && reactions.thumbs.some(row => row.actor_id === actor)) {
          expected.message_revision = item.revision;
        }
        return command('message.thumb', target, { thumbed: value }, expected);
      }
      const revisions = reactions.emoji_revisions ?? {};
      const known = Object.keys(revisions).find(code => emojiKey(code) === emojiKey(emoji)) ?? emoji;
      return command('message.react', target, { emoji: known, reacted: value }, { emoji_revision: revisions[known] ?? 0 });
    }, false, value, item.topic_id);
  }
  async function pinPiece(topicId, piece, value) {
    try {
      const saved = await writePin(session, signal, current, topicId, piece, value);
      if (saved && current()) {
        tell(value ? 'Pinned' : 'Unpinned', { aboveReply: true });
        void refresh();
      }
      return saved;
    } catch (error) { if (current()) tell(error.message || 'Couldn’t save the pin change.'); }
  }

  function pin(item, pinned, kind = 'message') {
    const { id, topic_id, stack_position: position } = item;
    const title = kind === 'dossier' && position?.name?.text || inlineWords(item.body || '').trim().split('\n')[0].slice(0, 90);
    const piece = { id, kind, title, root_id: position?.root_id ?? id };
    if (kind === 'message') Object.assign(piece, { sent_ms: item.sent_ms, edited_ms: item.edited_ms });
    return pinPiece(topic_id, piece, pinned);
  }
  function undoThread({ message_id, topic_id, aside_revision, done, restoreKey }) {
    // Core restores Done by its operation. Archive needs the original rank explicitly.
    const restore = done ? { undo_done: done.operation_id } : Number.isFinite(restoreKey) && { key: restoreKey };
    return apply('undo-thread', message_id, () => command('stack.aside', { message_id },
      { through: null, ...restore }, { aside_revision }),
      false, aside_revision, topic_id);
  }
  return { read, readPins, message, topic, react, pin, pinPiece, undoThread };
}
