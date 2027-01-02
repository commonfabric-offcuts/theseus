import { askFor } from './feed-ask.mjs';

// Once shown, an answer stays in this visit even if marking it read
// points Core's hand record at another message in the same thread.
export function homeRows(threads, shownAnswers, settledAsks) {
  const asks = [], answers = [];
  for (const row of threads) {
    const hand = row.hand;
    if (!hand) continue;
    if (hand.hands === 'yours' && hand.reason === 'ask') {
      if (!settledAsks.has(hand.message)) asks.push({ ...row, kind: 'ask' });
    } else if (shownAnswers.has(row.id)) {
      answers.push({ ...row, hand: shownAnswers.get(row.id), kind: 'answer' });
    } else if (hand.reason === 'unread_answer') {
      answers.push({ ...row, kind: 'answer' });
    }
  }
  const oldest = (a, b) => a.hand.since - b.hand.since;
  return [...asks.sort(oldest), ...answers.sort(oldest)];
}

export function homeSource(item, row, topic, reader) {
  if (!item || item.topic_id !== topic || item.id !== row.hand.message ||
      item.stack_position?.root_id !== row.id || item.whisper || item.withheld ||
      item.removal || item.withdrawal || !Number.isSafeInteger(item.revision) ||
      !Number.isSafeInteger(item.seq) || typeof item.body !== 'string') return false;
  if (row.kind === 'ask') {
    const ask = askFor(item, reader);
    return Boolean(ask && !(ask.snoozed > Date.now()));
  }
  return item.author_kind === 'agent' && item.author_id !== reader;
}
