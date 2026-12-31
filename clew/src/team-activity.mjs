import { actorName } from '../../web/actor-names.mjs';
import { messagePreview } from '../../web/message-preview.mjs';
import { dayStart } from '../../web/times.mjs';

// The opening contains sparse previews, not a complete day. Count one
// contiguous, newest-first traversal instead. Keep only bounded summaries
// per participant, never another cache of full message records.
export function activityPage(header, page, previous, now = Date.now()) {
  const { topic, participants } = header;
  const day = dayStart(now), cursor = previous?.cursor ?? Infinity;
  if (page.topic_id !== topic.id || !Number.isSafeInteger(topic.version) ||
      page.relevant_versions?.topic !== topic.version ||
      previous && (previous.day !== day || previous.version !== topic.version ||
        previous.membership !== page.membership_revision || previous.newest !== page.newest_seq) ||
      page.next_cursor != null && (!Number.isSafeInteger(page.next_cursor) ||
        page.next_cursor < 1 || page.next_cursor !== page.items[0]?.seq)) throw Error('Activity changed.');
  const rows = new Map(participants.map(person => [person.actor_id,
    { count: 0, ...previous?.rows.get(person.actor_id), person }]));
  let position = cursor, complete = previous?.complete ?? false, last = previous?.last;
  for (let i = page.items.length - 1; i >= 0; i--) {
    const item = page.items[i];
    if (item.topic_id !== topic.id || !item.id || !Number.isSafeInteger(item.seq) ||
        item.seq < 1 || item.seq >= position || !Number.isSafeInteger(item.sent_ms)) throw Error('Invalid activity.');
    position = item.seq;
    if (item.sent_ms < day) complete = true;
    if (item.whisper || item.private_to || item.withheld || item.removal || item.withdrawal) continue;
    last ??= item.sent_ms;
    const row = rows.get(item.author_id);
    if (!row) continue;
    if (dayStart(item.sent_ms) === day) row.count++;
    if (!row.line || row.line.supplement) {
      row.line = { id: item.id, ms: item.sent_ms, text: messagePreview(item) || 'Open message' };
    }
  }
  return { rows, day, last, complete: complete || page.next_cursor == null, cursor: page.next_cursor,
    newest: page.newest_seq, membership: page.membership_revision, version: topic.version };
}

// This view also includes outcome-wide waits. Use only its scoped public
// excerpt. A line found here must not be counted twice when paging back.
export function fillAgentLines(activity, cards, topicId, requested) {
  for (const card of cards.items) {
    const row = activity.rows.get(card.actor_id), line = card.latest?.[0];
    if (row?.person.kind !== 'agent' || !requested.includes(card.actor_id) ||
        !line || line.topic_id !== topicId || !line.message_id || !Number.isSafeInteger(line.sent_ms)) continue;
    row.line ??= { id: line.message_id, ms: line.sent_ms, text: line.excerpt || 'Open message', supplement: true };
  }
}

export function teamRows(header, activity, reader) {
  const rows = [...activity.rows.values()];
  const waiting = new Set(header.topic.asks?.filter(ask =>
    ask.actor_id === reader && !ask.withheld && !ask.checking).map(ask => ask.by));
  return rows.map(({ person, line, count }) => {
    const own = person.actor_id === reader;
    const known = count || Number(line?.supplement && dayStart(line.ms) === activity.day) || 0;
    const exact = activity.complete || line?.ms < activity.day;
    return { person, own, line, asks: waiting.has(person.actor_id),
      name: own ? 'You' : actorName(person),
      today: exact || known ? known + (exact ? '' : '+') + ' here today' : '' };
  }).sort((a, b) => Number(b.own) - Number(a.own) || (b.line?.ms ?? -1) - (a.line?.ms ?? -1) ||
    a.name.localeCompare(b.name));
}

export function teamHeading(rows) {
  const people = rows.filter(row => row.person.kind === 'human');
  const agents = rows.length - people.length;
  return [people.length === 1 && people[0].own ? 'You' :
    people.length && (people.length === 1 ? '1 person' : people.length + ' people'),
    agents && (agents === 1 ? '1 agent' : agents + ' agents')].filter(Boolean).join(' and ') || 'Team';
}
