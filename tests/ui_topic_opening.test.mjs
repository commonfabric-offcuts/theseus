import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmTopicOpening, openingTopic, readTopicOpening } from '../web/topic-opening.mjs';
import { Marks } from '../web/marks.mjs';
import { PipelineRow } from '../web/pipeline.mjs';
import { dom } from './fixtures/ui_dom.mjs';

const id = 't-' + 'a'.repeat(32);
const authority = { authority_id: 'authority', authority_epoch: 'epoch' };
const bootstrap = { instance_id: 'instance', actor: 'reader', authority,
  transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
    background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };

function fixture() {
  const version = { topic: 3 };
  const instance = { instance_id: bootstrap.instance_id };
  const topic = { kind: 'topic', id }, actor = { kind: 'actor', id: bootstrap.actor };
  const changes = (scope, covered_versions) => ({ ...instance, scope, covered_versions,
    baseline: true, items: [], has_more: false, continuation: null,
    checkpoint: { ...instance, actor_id: bootstrap.actor, ...authority, v: 1, kind: 'checkpoint', scope, after_seq: 16 } });
  return { ...instance, topic_id: id, editor: null,
    header: { ...instance, topic: { ...topic, version: version.topic, workspace_id: 'w' }, summary: { topic_id: id }, participants: [] },
    feed: { ...instance, topic_id: id, relevant_versions: version, dossiers: [], items: [] },
    topic_changes: changes(topic, { ...version, notebook: 0 }),
    actor_changes: changes(actor, {}),
  };
}

test('only canonical topic and unread destinations use the opening snapshot', () => {
  const route = { kind: 'topic', id };
  assert.equal(openingTopic(route), id);
  assert.equal(openingTopic({ ...route, at: 'unread' }), id);
  assert.equal(openingTopic({ ...route, at: 'waiting' }), id);
  for (const destination of [{ ...route, id: 'By name' }, { ...route, message: '' },
    { ...route, page: 'p', revision: '2' }, { ...route, act: 'topic-settings' }, { kind: 'conversation', id }]) {
    assert.equal(openingTopic(destination), null);
  }
});

test('1336 only standalone topic writing and rename actions share the canonical snapshot', () => {
  for (const act of ['topic-write', 'topic-rename']) {
    const route = { kind: 'topic', id, act };
    assert.equal(openingTopic(route), id);
    for (const extra of [{ id: 'By name' }, { kind: 'workspace' }, { message: 'm' }, { at: 'unread' },
      { page: 'p' }, { choice: 'edit' }, { land: true }, { unrelated: true }]) {
      assert.equal(openingTopic({ ...route, ...extra }), null);
    }
  }
});

test('a canonical topic with a current Notebook destination uses its opening snapshot', () => {
  assert.equal(openingTopic({ kind: 'topic', id, page: 'p' }), id);
});

test('the opening binds both checkpoints and every projected destination', () => {
  const answer = fixture();
  const confirmed = confirmTopicOpening(answer, bootstrap, id);
  assert.equal(confirmed.feed, answer.feed);
  assert.equal(confirmed.notebookVersion, 0);
  assert.equal(confirmed.checkpoint.after_seq, confirmed.actorCheckpoint.after_seq);
  for (const alter of [
    answer => { answer.actor_changes.checkpoint.actor_id = 'other'; },
    answer => { answer.topic_changes.checkpoint.authority_epoch = 'other'; },
    answer => { answer.topic_changes.checkpoint.after_seq++; },
    answer => { answer.feed.relevant_versions.topic--; },
    answer => { answer.feed.items = [{ topic_id: 'other' }]; },
    answer => { answer.editor = { instance_id: bootstrap.instance_id, source_ref: { kind: 'topic', id }, destination: { topic_id: 'other' } }; },
  ]) {
    const changed = fixture(); alter(changed);
    assert.equal(confirmTopicOpening(changed, bootstrap, id), null);
  }
});

test('a missing or oversized opening falls back and a scope refusal stays refused', async () => {
  for (const code of ['UNKNOWN_VIEW', 'VIEW_TOO_LARGE', 'FORBIDDEN']) {
    const api = { view: async (name, args) => {
      assert.equal(name, 'topic_opening');
      assert.deepEqual(args, { topic_id: id });
      return { instance_id: bootstrap.instance_id, error: { code } };
    } };
    const pending = readTopicOpening(api, bootstrap, id);
    if (code === 'FORBIDDEN') await assert.rejects(pending, error => error.details.error.code === code);
    else assert.equal(await pending, null);
  }
});

test('opening keeps bundled editor state through the Core card limit', async () => {
  const answer = fixture();
  const editor = { instance_id: bootstrap.instance_id, source_ref: { kind: 'topic', id },
    destination: { topic_id: id } };
  answer.editor = editor;
  answer.reply_editor = { ...editor, source_ref: { kind: 'message', id: 'root-0' } };
  answer.feed.dossiers = Array.from({ length: 8 }, (_, n) => ({ root_id: 'root-' + n }));
  answer.feed.items = answer.feed.dossiers.flatMap(({ root_id }) =>
    [root_id, root_id + '-recent-1', root_id + '-recent-2'].map(card => ({ id: card, topic_id: id })));

  const api = { view: async () => answer };
  for (const { root_id } of answer.feed.dossiers) {
    answer.feed.items.push({ id: root_id + '-moved', topic_id: id, reply_to: root_id });
    const opened = await readTopicOpening(api, bootstrap, id);
    assert.equal(opened?.editor, editor, `bundled editor for ${answer.feed.items.length} cards`);
    assert.equal(opened.feed, answer.feed);
    assert.equal(opened.replyEditor, answer.reply_editor);
  }
  answer.feed.items.push({ id: 'past-the-bound', topic_id: id });
  assert.equal(await readTopicOpening(api, bootstrap, id), null);
});

const item = seq => ({ message_id: 'm' + seq, seq, mark_revision: 1 });
const page = (...numbers) => ({ instance_id: bootstrap.instance_id, topic_id: id, items: numbers.map(item), next_cursor: null });
const row = { instance_id: bootstrap.instance_id, workspace_id: 'w', pipeline: { title: 'Build', asks: 1, work: null } };
const opening = (marks, pipeline_row) => confirmTopicOpening({ ...fixture(), marks, pipeline_row }, bootstrap, id);
function reader(first) {
  return new Marks({ instanceId: bootstrap.instance_id, authority: () => authority, openingPage: () => first });
}

test('the first draw consumes both authorized projections once and refreshes from ordinary views', async () => {
  const snapshot = opening(page(3), row), calls = [];
  const marks = reader(snapshot.marks);
  const read = async args => { calls.push(['marks', args]); return page(8); };
  const doc = globalThis.document = dom();
  const host = doc.createElement('div');
  const rail = new PipelineRow({ workspace: 'w', host, section: doc.createElement('section'), opening: snapshot.pipelineRow,
    read: async (...args) => { calls.push(args); return { ...row, pipeline: null }; } });
  assert.equal(await marks.load(id, read, true), true);
  assert.equal(await rail.load(), true);
  assert.deepEqual(calls, []);
  assert.equal(marks.isMarkedIn(id, 'm3'), true);
  assert.equal(host.children[0].text, 'BuildWaiting on you');
  await marks.load(id, read, true);
  await rail.load('commit');
  assert.deepEqual(calls, [['marks', { topic_id: id, limit: 50 }], ['pipeline_row', { workspace_id: 'w' }, 'commit']]);
  assert.equal(marks.isMarkedIn(id, 'm3'), false);
  assert.equal(marks.isMarkedIn(id, 'm8'), true);
  assert.equal(rail.on, false);
});

test('missing or unconfirmed pipeline rows leave the authorized marks and editor path intact', () => {
  for (const invalid of [undefined, null, { ...row, error: {} }, { ...row, workspace_id: 'other' },
    { ...row, instance_id: 'other' }, { ...row, pipeline: {} }]) {
    const snapshot = opening(page(4), invalid);
    assert.deepEqual(snapshot.marks, page(4));
    assert.equal(snapshot.pipelineRow, null);
  }
  const off = { ...row, pipeline: null };
  assert.equal(opening(undefined, off).pipelineRow, off);
});

test('omitted, refused or wrong-scope marks fall back separately without losing the pipeline', async () => {
  for (const invalid of [undefined, null, { ...page(1), error: {} }, { ...page(1), instance_id: 'elsewhere' },
    { ...page(1), topic_id: 'other' }, page(4, 3), { ...page(2), next_cursor: 1 }, { ...page(), items: [{ ...item(1), mark_revision: 2 }] }]) {
    const snapshot = opening(invalid, row), calls = [];
    assert.equal(snapshot.pipelineRow, row);
    const marks = reader(snapshot.marks);
    assert.equal(await marks.load(id, async args => { calls.push(args); return page(9); }, true), true);
    assert.deepEqual(calls, [{ topic_id: id, limit: 50 }]);
    assert.deepEqual(marks.marked(id).map(m => m.seq), [9]);
  }
});

test('marks continue from the opening cursor and a queued refresh starts from scratch', async () => {
  const marks = reader({ ...page(4), next_cursor: 4 }), cursors = [];
  const read = async ({ cursor }) => { cursors.push(cursor); return cursor ? page(6) : page(8); };
  const first = marks.load(id, read, true);
  await marks.load(id, read);
  assert.equal(await first, true);
  assert.deepEqual(cursors, [4, undefined]);
  assert.deepEqual(marks.marked(id).map(m => m.seq), [8]);
});

test('opening marks let the dossier land before painting and respect receipts during that turn', async () => {
  const marks = reader(page(3, 4)), events = [];
  marks.listen(() => events.push('paint'));
  const loading = marks.load(id, () => assert.fail('unneeded marks read'), true);
  events.push('landing');
  assert.deepEqual(events, ['landing']);
  marks.learn('m3', 2, { topicId: id, seq: 3 }, true);
  marks.learn('m5', 1, { topicId: id, seq: 5 }, true);
  assert.equal(await loading, true);
  assert.deepEqual(events, ['landing', 'paint']);
  assert.equal(marks.isMarkedIn(id, 'm3'), false);
  assert.equal(marks.isMarkedIn(id, 'm4'), true);
  assert.equal(marks.isMarkedIn(id, 'm5'), true);
});

test('a receipt or live read ahead of the first draw retires old opening data', async () => {
  for (const receipt of [false, true]) {
    const marks = reader(page()), calls = [];
    const read = async args => { calls.push(args); return page(5); };
    if (receipt) marks.learn('m5', 3, { topicId: id, seq: 5 });
    else await marks.load(id, read);
    await marks.load(id, read, true);
    assert.equal(calls.length, receipt ? 1 : 2);
    assert.equal(marks.isMarkedIn(id, 'm5'), true);
  }
  const rail = new PipelineRow({ workspace: 'w', host: { replaceChildren() {} }, section: {}, opening: row,
    read: async () => ({ ...row, pipeline: null }) });
  await rail.load('commit');
  await rail.load();
  assert.equal(rail.on, false);
});

test('1831 message, landing-only and starred addresses share a read bound to that message', async () => {
  const message = 'm-' + '1'.repeat(32), route = { kind: 'topic', id, message };
  for (const fields of [{}, { land: true }, { land: 'dossier' }, { land: 'ask' }, { land: 'waiting' }, { land: 'preview' },
    { land: 'question' }, { land: 'cover' }]) {
    assert.equal(openingTopic({ ...route, ...fields }), id);
  }
  for (const fields of [{ id: 'label' }, { act: 'discussion-answer' }, { land: 'other' }, { land: false },
    { page: 'p' }, { at: 'latest' }, { view: 'agents' }]) {
    assert.equal(openingTopic({ ...route, ...fields }), null);
  }
  const answer = { ...fixture(), commit_seq: 16, landing: { instance_id: 'instance', topic_id: id,
    source_ref: { kind: 'message', id: message }, seq: 9, dossier: { root_id: 'root' } } };
  const calls = [];
  const api = { view: async (name, args) => { calls.push({ name, args }); return answer; } };
  for (let i = 0; i < 2; i++) {
    const result = await readTopicOpening(api, bootstrap, id, undefined, null, message);
    assert.equal(result.landing, answer.landing);
  }
  assert.deepEqual(calls, Array(2).fill({ name: 'topic_opening', args: { topic_id: id, message_id: message } }));
  for (const landing of [undefined, null, ...[{ instance_id: 'wrong' }, { topic_id: 'other' }, { source_ref: { id: message } },
    { source_ref: { kind: 'message', id: 'other' } }, { seq: 0 }, { seq: '8' }, { dossier: {} }, { dossier: null }]
    .map(change => ({ ...answer.landing, ...change }))]) {
    assert.equal(confirmTopicOpening({ ...answer, landing }, bootstrap, id, message), null);
  }
});

test('1831 incompatible linked reads fall back without accepting an access refusal', async () => {
  for (const code of ['UNKNOWN_VIEW', 'VIEW_TOO_LARGE', 'DATABASE_BUSY', 'INVALID_ARGUMENT', 'FORBIDDEN', 'NOT_FOUND']) {
    const api = { view: async () => ({ instance_id: 'instance', error: { code } }) };
    const read = readTopicOpening(api, bootstrap, id, undefined, null, 'm');
    if (code === 'FORBIDDEN' || code === 'NOT_FOUND') await assert.rejects(read, error => error.details.error.code === code);
    else assert.equal(await read, null);
  }
});
