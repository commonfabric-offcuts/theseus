import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmTopicOpening, openingTopic, readTopicOpening } from '../web/topic-opening.mjs';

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
  for (const destination of [{ ...route, id: 'By name' }, { ...route, message: 'm' },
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
  answer.feed.dossiers = Array.from({ length: 8 }, (_, n) => ({ root_id: 'root-' + n }));
  answer.feed.items = answer.feed.dossiers.flatMap(({ root_id }) =>
    [root_id, root_id + '-recent-1', root_id + '-recent-2'].map(card => ({ id: card, topic_id: id })));

  const api = { view: async () => answer };
  for (const { root_id } of answer.feed.dossiers) {
    answer.feed.items.push({ id: root_id + '-moved', topic_id: id, reply_to: root_id });
    const opened = await readTopicOpening(api, bootstrap, id);
    assert.equal(opened?.editor, editor, `bundled editor for ${answer.feed.items.length} cards`);
    assert.equal(opened.feed, answer.feed);
  }
  answer.feed.items.push({ id: 'past-the-bound', topic_id: id });
  assert.equal(await readTopicOpening(api, bootstrap, id), null);
});
