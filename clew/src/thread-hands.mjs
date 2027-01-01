// Core chooses the owner from the complete thread. Sparse cards, delivery,
// unread counts and elapsed time alone cannot establish a pickup.
export function handOf(row) {
  const { hands, reason, message_id: message, who, agent_count: count, sign, since } = row;
  if (hands === 'none' && message === null && who === null && count === 0 && reason === null && sign === null) return { hands };
  if (!message || typeof message !== 'string' || !Number.isSafeInteger(since)) return;
  const named = typeof who === 'string' && who.trim() && Number.isSafeInteger(count) && count > 0;
  const unnamed = who === null && count === 0;
  if (hands === 'theirs' && reason === null) {
    if (unnamed && sign === 'received') return { hands, message, since };
    if (named && ['ack', 'thumb', 'turn'].includes(sign)) return { hands, message, since, who, count };
  }
  if (hands === 'answered' && reason === null && !sign && named) return { hands, message, since };
  if (hands === 'yours') {
    if (reason === 'no_answer' && sign === 'no_answer_yet') return { hands, reason };
    if (!sign && (reason === 'ask' && (named || unnamed) || reason === 'unread_answer' && named))
      return { hands, reason, who, message, since };
  }
}

export function handoff(hand, nameOf) {
  if (hand?.hands !== 'theirs' || !hand.who) return '';
  return nameOf(hand.who) + ' has it' + (hand.count > 1 ? ' +' + (hand.count - 1) : '');
}

export function stateLine(hand, nameOf) {
  if (hand.hands === 'theirs') return handoff(hand, nameOf) || 'Sent';
  if (hand.reason === 'ask') return hand.who ? nameOf(hand.who) + ' asks you' : 'Asks you';
  if (hand.reason === 'unread_answer') return nameOf(hand.who) + ' answered';
  if (hand.reason === 'no_answer') return 'No answer yet';
  return '';
}

export function byHands(rows) {
  const buckets = { yours: [], theirs: [], answered: [], none: [] };
  for (const row of rows) {
    if (!row.hand) return null;
    buckets[row.hand.hands].push(row);
  }
  return [
    { group: 'In your hands', items: buckets.yours },
    { group: 'In their hands', items: buckets.theirs },
    { group: 'Answered', items: buckets.answered },
    { group: 'Other threads', items: buckets.none },
  ].filter(group => group.items.length);
}

export function nextForYou(rows, active) {
  if (!active) return;
  let first, found = false;
  for (const row of rows) {
    if (row.id === active) found = row.hand.hands === 'yours';
    else if (row.hand.hands === 'yours') {
      first ??= row;
      if (found) return row;
    }
  }
  return first;
}

// A deadline is a reason to read, never itself evidence that a turn ended.
// Agent acknowledgements and hosted turns can be private to the agent.
// Check for those on a short backoff while a send still has no holder.
export function nextHandCheck(rows, now) {
  let delay = Infinity;
  for (const { hand } of rows) {
    if (hand?.hands !== 'theirs') continue;
    const elapsed = now - hand.since;
    const left = 20 * 60_000 - elapsed;
    delay = Math.min(delay, left > 0 ? left + 100 : 60_000);
    if (!hand.who) {
      const check = [15_000, 60_000, 180_000, 600_000].find(ms => ms > elapsed);
      if (check) delay = Math.min(delay, check - elapsed);
    }
  }
  return Number.isFinite(delay) ? Math.min(delay, 20 * 60_000) : Infinity;
}

// Never announce an empty queue while older pages are still unknown.
export function clearHands(rows) {
  let theirs = 0, answered = 0;
  for (const row of rows) {
    if (!row.hand || row.hand.hands === 'yours' || row.waiting) return;
    if (row.hand.hands === 'theirs') theirs++;
    if (row.hand.hands === 'answered') answered++;
  }
  const count = theirs || answered;
  const word = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'][count] || count;
  if (theirs) return theirs === 1 ? 'One thread is with someone.' : word + ' threads are with someone.';
  if (answered) return answered === 1 ? 'One thread has been answered.' : word + ' threads have been answered.';
  return '';
}

// Keep the current slots until the reader leaves. Use only fresh data,
// including new arrivals, which get their normal places on release.
export function heldGroups(groups, all) {
  const remaining = new Map(all);
  const result = [], arrivals = { group: 'Additional threads', items: [] };
  for (const { group, items } of groups) {
    // An earlier arrival may itself now be under the pointer.
    const rows = group === arrivals.group ? arrivals.items : [];
    for (const { id } of items) if (remaining.delete(id)) rows.push(all.get(id));
    if (rows.length && group !== arrivals.group) result.push({ group, items: rows });
  }
  for (const row of remaining.values()) arrivals.items.push(row);
  if (arrivals.items.length) result.push(arrivals);
  return result;
}

// One timer per visit. The serialized reader reports errors through its
// existing handler. A stale or failed read may never call paint again.
export function watchHands(doc, signal, check) {
  const win = doc.defaultView;
  let timer, pending = false, running = false;
  function cancel() {
    win.clearTimeout(timer);
    timer = undefined;
  }
  async function run() {
    cancel();
    if (signal.aborted || doc.hidden || running || !pending) return;
    running = true;
    try { await check(); }
    finally {
      running = false;
      if (pending && timer === undefined && !signal.aborted && !doc.hidden)
        timer = win.setTimeout(run, 60_000);
    }
  }
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden) cancel();
    else if (timer === undefined) void run();
  }, { signal });
  signal.addEventListener('abort', cancel, { once: true });
  return delay => {
    cancel();
    pending = Number.isFinite(delay);
    if (pending && !doc.hidden) timer = win.setTimeout(run, delay);
  };
}
