import test from 'node:test';
import assert from 'node:assert/strict';
import { outcomeHeading, readWheelhouse, TopicWheelhouse } from '../web/wheelhouse.mjs';
import { topicTiles } from '../web/wheelhouse-map.mjs';
import { outcomeInvalidation } from '../web/outcome-refresh.mjs';

const workspaceId = 'w', viewer = 'me', current = () => true;
const now = 10_000_000;
const topic = (id, extra) => ({ workspace_id: workspaceId, id, title: id, kind: 'topic', state: 'active',
  activity_ms: 1, message_count: 1, ...extra });
const summary = { workspace_id: workspaceId, pulse: { revision: 1 }, activity: { end_ms: now },
  course_kind: 'pipeline', course: Array.from({ length: 6 }, (_, number) => ({ number, section: 'now' })) };
const ask = (topic_id, message_id, actor_id = viewer) => ({ topic_id, message_id, actor_id });

test('Outcome Heading follows the existing Target view, including a keep outcome without checks', () => {
  const view = { kind: { kind: 'keep' }, word: 'on_target', counts: { total: 0 } };
  assert.equal(outcomeHeading(null), null);
  assert.equal(outcomeHeading(view), null);
  assert.equal(outcomeHeading({ ...view, target: { text: null, proposed: { text: 'Unsettled' } } }), null);
  assert.deepEqual(outcomeHeading({ ...view, target: { text: 'Goal\nDetail' } }),
    { text: 'Goal\nDetail', word: view.word, counts: view.counts });
  assert.equal(outcomeHeading({ ...view, counts: { total: 1 } }).word, view.word);
});

test('Outcome Wheelhouse joins named asks only to their own topic and viewer, with bounded map and Course', async () => {
  const calls = [];
  const read = async (name, args) => {
    calls.push([name, args]);
    if (name === 'outcome_pulse') return { ...summary, asks: [ask('a', '1'), ask('b', '2'), ask('a', '3'),
      ask('b', '1'), ask('a', '4', 'else'), { ...ask('c', '5'), withheld: true }] };
    if (name === 'workspace_topics') return { items: [topic('a')], next_cursor: 'more' };
    if (name === 'releases') return { items: [] };
    assert.equal(name, 'topic_messages');
    return { items: [{ topic_id: 'a', id: '1', intent: 'ask' }, { topic_id: 'b', id: '2', intent: 'ask' },
      { topic_id: 'a', id: '3', intent: 'ask', withdrawal: {} }] };
  };
  const result = await readWheelhouse({ workspaceId, viewer, read, current });
  assert.deepEqual(calls[0], ['outcome_pulse', { workspace_id: 'w' }]);
  assert.deepEqual(calls.filter(([name]) => name === 'topic_messages').map(([, args]) => args),
    [{ topic_id: 'a', message_ids: ['1', '3'] }, { topic_id: 'b', message_ids: ['2', '1'] }]);
  assert.equal(calls.filter(([name]) => name === 'workspace_topics').length, 1);
  assert.deepEqual(result.asks.map(a => a.message_id), ['1', '2', '5']);
  assert.equal(result.course.length, 5);
  assert.equal(result.pipeline, true);
  assert.equal(result.topicMap.more, true);
});

test('An absent or mismatched summary never fans out into secondary reads', async () => {
  for (const workspace_id of ['w', 'else']) {
    const read = async name => {
      assert.equal(name, 'outcome_pulse');
      return { workspace_id, pulse: null };
    };
    const data = await readWheelhouse({ workspaceId, viewer, read, current });
    if (workspace_id === 'w') assert.equal(data.pulse, null);
    else assert.equal(data, null);
  }
});

test('Topic tiles use open reader rows, recent work and per-reader waits without disclosing hidden words', () => {
  const work = { observed: true, by: 'writer', seen_ms: now };
  const rows = [topic('late', { work: { ...work, seen_ms: 1 }, latest_message: { withheld: true, opening: 'private' } }),
    topic('early', { work, activity_ms: 2, unread: 1, wait_counts: { questions: 1, to_accept: 1 } }),
    topic('late'), topic('archive', { archived: true }), topic('done', { state: 'done' }),
    topic('moved', { replaced_by: 'new' }), topic('chat', { kind: 'conversation' }), topic('foreign', { workspace_id: 'else' }),
    ...Array.from({ length: 10 }, (_, n) => topic('other' + n))];
  const map = topicTiles({ items: rows }, workspaceId, viewer, now);
  assert.equal(map.total, 12);
  assert.equal(map.tiles.length, 9);
  const [first, second] = map.tiles;
  assert.equal(first.id, 'early');
  assert.equal(first.size, 'large');
  assert.equal(first.working, true);
  assert.equal(first.waiting, 2);
  assert.equal(first.unread, 1);
  assert.equal(second.working, false);
  assert.ok(!JSON.stringify(map).includes('private'));
  assert.deepEqual([...map.workers], ['writer']);
});

test('Outcome summary events invalidate just Wheelhouse', () => {
  for (const resource_kind of ['outcome_pulse', 'outcome_pulse_cadence', 'outcome_pulse_refresh'])
    assert.deepEqual([...outcomeInvalidation([{ resource_kind }], [])], ['wheelhouse']);
});

test('A settled outcome rereads once for related cover and tile changes, even outside the nine tiles', () => {
  const widget = new TopicWheelhouse({ workspaceId, bootstrap: { instance_id: 'i', actor: viewer, authority: { authority_epoch: 1 } } });
  let reads = 0;
  widget.refresh = () => ++reads;
  const event = (resource_kind, resource_id) => ({ resource_kind, resource_id });
  const items = Array.from({ length: 50 }, (_, i) => topic('t' + i, {
    latest_message: { id: 'm' + i, opening: 'First aid' }, activity_ms: now - i,
  }));
  const map = topicTiles({ items, next_cursor: 'more' }, workspaceId, viewer, now);
  const previewIds = new Set(map.tiles.map(tile => tile.messageId));
  widget.visit = { courseTopics: map, previewIds, askIds: new Set(['ask']) };
  widget.outcomeActorChanges([event('acts', 'elsewhere'), event('edit', 'm49'), event('draft', 'm0')]);
  assert.equal(reads, 0);
  widget.outcomeActorChanges([event('acts', 't49')]);
  assert.equal(reads, 1, 'a topic without a displayed step can gain one');
  widget.outcomeActorChanges([event('edit', 'm0'), event('edit', 'm1')]);
  assert.equal(reads, 2, 'two visible edits in one batch need only one read');
  widget.visit.courseTopics = null;
  widget.outcomeActorChanges([event('acts', 't0')]);
  assert.equal(reads, 2, 'pipeline Course is independent of topic covers');
  widget.outcomeActorChanges([event('edit', 'm0')]);
  widget.outcomeActorChanges([event('question', 'ask')]);
  assert.equal(reads, 4);
  widget.visit.courseTopics = topicTiles({ items: items.slice(0, 2), next_cursor: 'more' }, workspaceId, viewer, now);
  widget.outcomeActorChanges([event('acts', 't49')]);
  assert.equal(reads, 5, 'a short page cannot rule out a Course source');
  widget.visit = { pending: true };
  widget.outcomeActorChanges([event('acts', 'arriving')]);
  assert.equal(reads, 6);
});

test('Outcome update and cadence use the workspace and confirm the matching revision', async () => {
  const authority = { authority_id: 'a', authority_epoch: 1 }, sent = [], errors = [];
  const widget = new TopicWheelhouse({ workspaceId, bootstrap: { instance_id: 'i', actor: viewer, authority },
    authority: () => authority, context: () => ({}), status: error => errors.push(error),
    command: async req => {
      sent.push(req);
      return { ...req, recorded: true, status: 'committed', result: { workspace_id: 'w', revision: 3, ...req.args } };
    } });
  await widget.update({ setAttribute() {} }, 3, current, authority);
  await widget.setCadence('hand', { revision: 2, can_change: true, cadence: 'morning' }, current, authority);
  assert.deepEqual(sent.map(req => req.kind), ['outcome.pulse_refresh', 'outcome.pulse_cadence']);
  for (const req of sent) assert.deepEqual(req.target, { workspace_id: 'w' });
  assert.deepEqual(errors, []);
});
