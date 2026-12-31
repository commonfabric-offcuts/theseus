import test from 'node:test';
import assert from 'node:assert/strict';
import { historyGroup, knownTotal, watchTotal } from './src/fold-state.mjs';
import { historyGaps, dividerCount } from './src/history-gaps.mjs';
import { visitBoundary } from './src/threads.mjs';

const records = (start, n) => Array.from({ length: n }, (_, i) => {
  const seq = (start + i) * 3;
  return { id: 'm' + seq, seq, sent_ms: seq * 1000, author_id: 'writer', topic_id: 'harbor',
    stack_position: { root_id: 'm3' } };
});
const thread = messages => ({ messages, id: 'm3', newest: messages.at(-1).seq, version: 4 });

test('the newest two previews cannot certify the whole burst, with or without a cursor', async () => {
  const signal = new AbortController().signal;
  const calls = [], answers = [], reads = [Promise.withResolvers(), Promise.withResolvers()];
  const watch = watchTotal({ bootstrap: { instance_id: 'b' }, signal, topicId: 'harbor', root: 'm3',
    api: { view(name, args, options) {
      assert.equal(options.readClass, 'background');
      assert.equal(name, 'topic_messages');
      assert(args.exchange_layout);
      calls.push(args.dossier_id);
      return reads[calls.length - 1].promise;
    } }, update: (...args) => answers.push(args) });
  const prior = records(1, 7);
  assert.equal(watch.observe(thread(prior), { message_cursor: null }, 8), 7);
  const gap = { gaps: new Set(['m21']) };
  const partial = thread([...prior, ...records(42, 2)]);
  assert.equal(knownTotal(partial, { message_cursor: null }, gap.gaps), null);
  assert.equal(watch.observe(partial, { message_cursor: 126 }, 9, gap), null);
  const first = watch.nearby();
  const more = thread([...partial.messages, ...records(44, 1)]);
  assert.equal(watch.observe(more, { message_cursor: 129 }, 10, gap), null);
  await watch.nearby();
  assert.deepEqual(calls, ['m3']);
  const evidence = { instance_id: 'b', relevant_versions: { topic: 4 }, items: prior.slice(-1), earlier_count: 5 };
  reads[0].resolve({ ...evidence, commit_seq: 9, reply_total: 42 });
  await first;
  assert.deepEqual(answers, []);
  assert.deepEqual(calls, ['m3', 'm3']);
  reads[1].resolve({ ...evidence, commit_seq: 10, reply_total: 43 });
  await reads[1].promise;
  assert.deepEqual(answers, [[44]]);
  assert.equal(watch.observe(thread(records(1, 44)), { message_cursor: 129 }, 10, { gaps: new Set() }), 44);
  assert.equal(historyGroup(partial.messages, 'reader', null, new Set(prior.map(m => m.id)),
    { ...gap, arriving: gap.gaps }).count, 0);
});

test('a live gap survives replacements until all three pages overlap, leaving old history alone', () => {
  const history = historyGaps(), opener = records(1, 1), prior = [...opener, ...records(50, 2)];
  const open = (items, membership = 1) => {
    const current = thread(items);
    history.opening(current, { message_cursor: items.at(-2).seq }, membership);
    return current;
  };
  const live = current => history.arrivals(current, history.breaks(current.messages));
  assert.deepEqual(live(open(prior)), []);
  const partial = [...prior, ...records(170, 2)];
  assert.equal(live(open(partial)).at(-1).cursor, 510);
  const current = open([...partial, ...records(172, 1)]);
  assert.equal(live(current).at(-1).cursor, 510);
  for (const start of [130, 90, 50]) {
    const batch = records(start, 40);
    const gap = live(current).at(-1);
    assert.equal(gap.cursor, (start + 40) * 3);
    history.loaded(gap.cursor, batch, true);
    current.messages = [...opener, ...records(50, 123).filter(item => item.seq >= start * 3 || item.seq <= 153)];
  }
  assert.deepEqual(live(current), []);
  assert.deepEqual(history.breaks(current.messages).map(row => row.left), ['m3']);
  assert.equal(history.through, 516);
  // A different dossier moves while the last page is outstanding. The
  // confirmed edge belongs to this thread, not the topic's revision.
  const jump = [...current.messages, ...records(200, 2)];
  assert.equal(live(open(jump)).at(-1).cursor, 600);
  const moved = open([...jump, ...records(204, 2)], 2);
  assert.equal(history.through, 516);
  assert.equal(live(moved).at(-1).cursor, 612);
  assert(history.breaks(moved.messages).some(row => row.cursor === 510));
  const other = { ...moved, id: 'other' };
  history.opening(other, { message_cursor: 612 }, 2);
  assert.deepEqual(live(other), []);
});

test('a page finishing during a refresh cannot close the same gap on a sparse replacement', () => {
  const gaps = historyGaps();
  const prior = records(1, 3);
  gaps.opening(thread(prior), { message_cursor: null }, 1);
  const tail = [...prior, ...records(38, 2)];
  gaps.opening(thread(tail), { message_cursor: 114 }, 1);
  const copied = gaps.through;
  const live = items => gaps.arrivals(thread(items), gaps.breaks(items));
  assert.equal(live(tail).at(-1).cursor, 114);
  gaps.loaded(114, records(2, 36), false);
  assert.deepEqual(live(records(1, 39)), []);
  assert.equal(gaps.through, 117);
  // The replacement copied the old tail before the history read landed.
  gaps.opening(thread(tail), { message_cursor: 114 }, 1, copied);
  assert.equal(live(tail).at(-1).cursor, 114);
  gaps.loaded(114, records(2, 36), false);
  assert.deepEqual(live(records(1, 39)), []);
});

test('the divider keeps its position, adds missing live messages once and ignores the reader', () => {
  const open = thread(records(1, 15));
  for (const item of open.messages.slice(1)) item.unread = true;
  const visit = visitBoundary(open, 'reader');
  assert.equal(dividerCount(open, { unread: 14 }, new Set()), 14);
  for (const item of open.messages) item.unread = false;
  const own = { ...records(16, 1)[0], author_id: 'reader' };
  const arrivals = records(17, 36);
  const refresh = tail => {
    const current = thread([...open.messages, own, ...tail]);
    visitBoundary(current, 'reader', visit);
    assert.equal(current.newAt, 'm6');
    assert.equal(current.readTo, 3000);
    return current;
  };
  const gap = new Set([own.id]);
  const partial = refresh(arrivals.slice(-2));
  assert.equal(dividerCount(partial, {}, gap, true), '16+');
  assert.equal(dividerCount(refresh(arrivals.slice(-3)), {}, gap), '17+');
  assert.equal(dividerCount(refresh(arrivals), {}, new Set()), 50);
  assert.equal(dividerCount(refresh(arrivals), {}, new Set()), 50);
  const next = thread(open.messages);
  visitBoundary(next, 'reader');
  assert.equal(next.count, 0);
});

test('live holes straddling New count only proven authors, while an older gap adds no plus', () => {
  const prior = records(1, 4);
  const visit = visitBoundary(thread(prior), 'reader');
  const tail = records(5, 36);
  const shown = thread([...prior, ...tail.slice(-2)]);
  visitBoundary(shown, 'reader', visit);
  const gap = new Set([prior.at(-1).id]);
  assert.equal(dividerCount(shown, {}, gap, true), '2+');
  tail[9].removal = { kind: 'retracted' };
  tail[12].author_id = 'reader';
  tail[24].withheld = true;
  const all = thread([...prior, ...tail]);
  visitBoundary(all, 'reader', visit);
  assert.equal(all.newAt, tail[0].id);
  assert.equal(dividerCount(all, {}, new Set([prior[0].id])), 33);
  tail[1].removal = { kind: 'retracted' };
  visitBoundary(all, 'reader', visit);
  assert.equal(dividerCount(all, {}, new Set()), 33);
});
