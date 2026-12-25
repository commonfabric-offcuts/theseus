// For you reads one bounded page. Only an explicit Run or Wiki change needs
// the current cover warning or Wiki revision before preparing a command.
import { dayStart } from './times.mjs';
import { topicTarget, topicWikiTarget } from './topic-navigation.mjs';

const hour = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
export function upcomingTime(ms, now) {
  return (dayStart(ms) === dayStart(now) ? '' : day.format(ms) + ' ') + hour.format(ms);
}

export function upcomingTarget(item) {
  const { topic_id: topic, target } = item;
  if (target.wiki_id) return topicWikiTarget(topic, target.wiki_id);
  // The ordinary message route opens the exact source in Reader. A feed
  // landing can stop at a folded dossier's summary instead of its preview.
  if (target.snooze_kind === 'preview') return topicTarget(topic, target.message_id);
  if (item.waiting || item.kind === 'snooze') return {
    ...topicTarget(topic, item.ask_id ?? target.message_id), land: 'question',
  };
  return { ...topicTarget(topic, target.root_id), land: 'dossier', act: 'schedule', choice: target.action_id };
}

export function noticeTarget(notice) {
  return notice.outcome === 'failed'
    ? { ...topicTarget(notice.topic_id, notice.root_id), land: 'dossier', act: 'cover-failure', choice: notice.reply_id }
    : topicTarget(notice.topic_id, notice.reply_id);
}

// Older readers advertised can_run for Records before the repeat command
// existed. Only show it for a positive capability on this specific Wiki.
export const canRunUpcoming = item => item.can_run && (item.kind !== 'wiki' || item.can_ask_again === true);

const changed = () => Error('The schedule changed. Check Coming up again.');
async function prepare(read, op, item, current) {
  if (op === 'seen') return { kind: 'action.notice_seen', target: { message_id: item.root_id },
    args: { action_id: item.action_id, reply_id: item.reply_id } };
  const { target, next_ms, topic_id } = item;
  if (item.waiting) throw changed();
  if (!['run', 'skip', 'pause'].includes(op) || !item['can_' + op]) throw changed();
  if (target.wiki_id) {
    if (op === 'run' && item.can_ask_again === true) {
      return { kind: 'wiki.tell_keeper', target, args: { ask_again: true } };
    }
    if (op === 'skip' || (op === 'run' && !canRunUpcoming(item))) throw changed();
    const { wiki, topic_revision, can_update } = await read('knowledge_wiki', target, current);
    if (!can_update || wiki?.id !== target.wiki_id || wiki.topic_id !== topic_id ||
        wiki.next_due_ms !== next_ms || wiki.cadence === 'paused') throw changed();
    if (op === 'pause') return { kind: 'wiki.update', target, expected: { topic_revision }, args: { cadence: 'paused' } };
    // A manual Tell would reset the weekday on a legacy weekly plan.
    if (op !== 'run' || wiki.purpose !== 'learns' || !wiki.keeper_id ||
        (wiki.cadence === 'weekly' && !wiki.schedule_explicit)) {
      throw Error('Open the Wiki to check its keeper and schedule before running it.');
    }
    return { kind: 'wiki.tell_keeper', target, args: { keeper_id: wiki.keeper_id, ask_again: true } };
  }
  const { action_id, root_id, cover_revision } = target;
  const root = { message_id: root_id }, expected = { cover_revision };
  if (op === 'run') {
    if (item.risky === true) return { route: { ...upcomingTarget(item), act: 'cover-confirm' } };
    // Older projections omit the flag. Read the warning for that exact
    // revision only. Core checks the same revision again on action.run.
    if (item.risky !== false) {
      const row = await read('dossier_cover', root, current);
      const action = row.cover?.actions?.find(a => a.id === action_id);
      if (row.root_id !== root_id || row.topic_id !== topic_id || row.cover_revision !== cover_revision ||
          !action || action.text !== item.what) throw changed();
      if (action.risky) return { route: { ...upcomingTarget(item), act: 'cover-confirm' } };
    }
    return { kind: 'action.run', target: root, expected, args: { action_id } };
  }
  const schedule = op === 'skip' ? { skip_next_ms: next_ms } : { paused: true };
  return { kind: 'action.schedule', target: root, expected, args: { action_id, schedule } };
}

function confirmed({ kind, args, target }, result) {
  if (!result) return false;
  if (kind === 'wiki.tell_keeper') return result.wiki_id === target.wiki_id &&
    result.keeper_tell?.message_id && (!args.keeper_id || result.keeper_tell.keeper_id === args.keeper_id);
  if (kind === 'wiki.update') return result.wiki_id === target.wiki_id && Number.isSafeInteger(result.topic_revision);
  return result.root_id === target.message_id && result.action_id === args.action_id &&
    (kind !== 'action.run' || result.run_message_id) &&
    (kind !== 'action.notice_seen' || result.reply_id === args.reply_id);
}

// A transport failure can hide a committed write. A retry on a remounted
// row keeps the original target, arguments, revision and authority.
export function upcomingCommands({ binding, read, command }) {
  const pending = new Map(), active = new Set();
  return async (op, item, current) => {
    if (!current()) return;
    const target = item.target;
    const key = JSON.stringify([item.reply_id, target?.root_id, target?.action_id, target?.cover_revision,
      target?.wiki_id, item.next_ms]);
    if (active.has(key)) throw Error('A request is already in progress.');
    const retry = pending.get(key);
    if (retry && retry.op !== op) throw Error('Retry the previous choice to check its result.');
    active.add(key);
    try {
      return await execute(key, op, item, current, retry?.request);
    } finally { active.delete(key); }
  };

  async function execute(key, op, item, current, request) {
    const { instance_id, authority: { authority_id, authority_epoch } } = binding();
    if (!request) {
      const plan = await prepare(read, op, item, current);
      if (!current()) return;
      if (plan.route) return plan.route;
      request = { v: 1, instance_id, operation_id: crypto.randomUUID(), ...plan,
        expected: { ...plan.expected, authority: { authority_id, authority_epoch } } };
    }
    const live = binding();
    if (live.instance_id !== request.instance_id || live.authority.authority_id !== request.expected.authority.authority_id ||
        live.authority.authority_epoch !== request.expected.authority.authority_epoch) throw Error('Session changed. Reload to check the result.');
    pending.set(key, { op, request });
    // Check again can resolve an uncertain operation after the original
    // click handler unwinds. Never erase a newer request on the same row.
    function settle(receipt) {
      if (receipt?.instance_id !== request.instance_id || receipt.operation_id !== request.operation_id ||
          receipt.kind !== request.kind) return false;
      const rejected = receipt.status === 'rejected' && receipt.error?.code !== 'REQUEST_UNCONFIRMED' &&
        (receipt.recorded === true || (receipt.recorded === false && receipt.error?.retryable === false));
      const saved = receipt.status === 'committed' && receipt.recorded === true && confirmed(request, receipt.result);
      if (!rejected && !saved) return false;
      if (pending.get(key)?.request === request) pending.delete(key);
      return true;
    }
    const receipt = await command(structuredClone(request), settle);
    if (!settle(receipt)) throw Error('Result unconfirmed. Press again to retry the same request.');
    if (receipt.status === 'rejected') throw Error(receipt.error?.message ?? 'Could not save the change.');
  }
}
