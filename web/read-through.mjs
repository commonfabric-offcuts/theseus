// Tells Core which messages a person has seen in each topic
// (`topic.read_through` with `from_seq` and `seq`). The page decides what is
// seen; this keeps the reports. A range already confirmed is never sent again,
// each topic has at most one request in flight, and ranges seen meanwhile that
// overlap or touch coalesce into one. Only a recorded receipt confirms a range.
// A failed report is forgotten, so the next time the person is seen reading
// those messages (a paint, focus, a scroll, the tab shown again) it is sent
// again; no timer retries it. seen() answers with the receipt of the report
// that carries the range; with null only when this call reports nothing new
// (every message in it is confirmed, in flight or already waiting); and with
// UNKNOWN when the report failed or answered nothing, since a lost answer is
// no proof that Core did not record the report.
const covers = (range, from, through) => range[0] <= from && through <= range[1];
function withoutSequence(ranges, seq) {
  return ranges.flatMap(range => !covers(range, seq, seq) ? [range]
    : [[range[0], seq - 1], [seq + 1, range[1]]].filter(([from, through]) => from <= through));
}
export const UNKNOWN = Object.freeze({ recorded: false, status: 'unknown' });
// Merges a range into sorted ranges; a wanted range's third element holds
// the callers waiting on its receipt, which a merge joins.
function merge(ranges, [from, through, waiting = [], versions = null]) {
  const result = [];
  for (const range of ranges) {
    if (range[1] + 1 < from || through + 1 < range[0]) result.push(range);
    else {
      from = Math.min(from, range[0]); through = Math.max(through, range[1]);
      waiting = [...waiting, ...range[2] ?? []];
      if (range[3]) {
        versions ??= new Map();
        for (const [seq, entry] of range[3]) {
          if (!versions.has(seq) || versions.get(seq).revision < entry.revision) versions.set(seq, entry);
        }
      }
    }
  }
  result.push([from, through, waiting, versions]);
  return result.sort((a, b) => a[0] - b[0]);
}
// After a failed edit, an older view can still be queued or in flight at
// the same sequence. Only a matching or newer report can cover the retry.
function coverage(range, requested) {
  if (!range[3]) return requested ? [] : [range.slice(0, 2)];
  const result = [];
  for (const [seq, entry] of range[3]) {
    const need = requested?.get(seq);
    if (!need || (entry.id === need.id && entry.revision >= need.revision)) result.push([seq, seq]);
  }
  return result;
}
export const sightingArgs = (from, seq, versions) => ({
  from_seq: from, seq,
  seen_revisions: Object.fromEntries([...versions.values()].map(({ id, revision }) => [id, revision])),
});
export class ReadThrough {
  constructor({ send }) {
    this.send = send;
    this.topics = new Map();
  }
  seenMessage(topicId, { id, seq, revision }) {
    return this.seen(topicId, seq, seq, [], new Map([[seq, { id, revision }]]));
  }
  seen(topicId, from, through, reopened = [], versions = null) {
    if (typeof topicId !== 'string' || !Number.isSafeInteger(from) || !Number.isSafeInteger(through) || from < 1 || from > through) return Promise.resolve(null);
    let state = this.topics.get(topicId);
    if (!state) { state = { confirmed: [], wanted: [], flight: null, edits: new Map() }; this.topics.set(topicId, state); }
    // An edited delivery can become unread at the same sequence. Its old
    // in-flight report must not certify the revised words or mask their retry.
    const changed = new Set(reopened);
    for (const [seq, { revision }] of versions ?? []) {
      if (revision > (state.edits.get(seq) ?? 1)) {
        changed.add(seq);
        state.edits.set(seq, revision);
      }
    }
    for (const seq of changed) {
      state.confirmed = withoutSequence(state.confirmed, seq);
      if (state.flight && covers(state.flight, seq, seq)) state.flightReopened.add(seq);
    }
    const pending = range => coverage(range, versions);
    const flight = [...(state.flightReopened ?? [])].reduce(withoutSequence, state.flight ? pending(state.flight) : []);
    const known = [...state.confirmed, ...state.wanted.flatMap(pending), ...flight]
      .reduce((all, range) => merge(all, range.slice(0, 2)), []);
    const already = versions ? [...versions.keys()].every(seq => known.some(range => covers(range, seq, seq)))
      : known.some(range => covers(range, from, through));
    if (!changed.size && already) return Promise.resolve(null);
    const receipt = new Promise(resolve => {
      state.wanted = merge(state.wanted, [from, through, [resolve], versions && new Map(versions)]);
    });
    this.flush(topicId, state);
    return receipt;
  }
  flush(topicId, state) {
    if (state.flight || !state.wanted.length) return;
    const range = state.flight = state.wanted.shift();
    const reopened = state.flightReopened = new Set();
    Promise.resolve().then(() => this.send(topicId, range[0], range[1], range[3]))
      .then(receipt => receipt ?? UNKNOWN, () => UNKNOWN)
      .then(receipt => {
        if (receipt?.recorded === true && receipt.status !== 'rejected') {
          // An older visible copy can report after a newer edit failed.
          // Its old receipt must not suppress the edit's next sighting.
          const confirmed = range[3] ? [...range[3]].filter(([seq, { id, revision }]) =>
            revision >= (state.edits.get(seq) ?? 1) &&
            receipt.result?.seen_revisions?.[id] === revision).map(([seq]) => [seq, seq]) : coverage(range);
          const settled = [...reopened].reduce(withoutSequence, confirmed);
          state.confirmed = settled.reduce(merge, state.confirmed);
        }
        state.flightReopened = null;
        state.flight = null; this.flush(topicId, state);
        for (const resolve of range[2]) resolve(receipt);
      });
  }
}
