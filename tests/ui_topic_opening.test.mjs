import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from '../web/api.mjs';
import { TopicOpeningTiming } from '../web/action-timing.mjs';
import { Shell } from '../web/in-place-navigation.mjs';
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
    { ...route, page: 'p' }, { ...route, act: 'topic-rename' }, { kind: 'conversation', id }]) {
    assert.equal(openingTopic(destination), null);
  }
});

test('the opening binds both checkpoints and every projected destination', () => {
  const answer = fixture();
  const confirmed = confirmTopicOpening(answer, bootstrap, id);
  assert.equal(confirmed.feed, answer.feed);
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

test('449 the timed opening waits for the guard and shares the snapshot with the next page', async t => {
  const route = { kind: 'topic', id };
  const build = 'opening-build';
  const doc = { body: { dataset: { ready: 'true' } } };
  const win = { location: { href: 'https://fixture/' }, performance };
  let releaseBuild;
  const served = () => new Promise(resolve => { releaseBuild = resolve; });
  const shell = new Shell({ doc, win, build, served });
  const answer = fixture();
  const reads = [];
  const reached = [];
  const refusals = [];
  shell.page = { refused: why => refusals.push(why.message) };
  shell.handles = { bootstrap: { ...bootstrap, build }, api: { token: 'opening-reader' } };
  shell.proceed = way => reached.push(way.target);
  t.mock.method(Api.prototype, 'bootstrap', async function () {
    reads.push('bootstrap');
    return { ...bootstrap, build };
  });
  t.mock.method(Api.prototype, 'view', async function (name) {
    assert.ok(this.openingTiming);
    reads.push(name);
    return answer;
  });
  let holdWriting = true;
  shell.guards.push(() => holdWriting);
  let confirmed;
  const way = { target: route, still: () => true, ready: 'true', timing: new TopicOpeningTiming('switch'),
    confirmation: { async check(snapshot) { confirmed = await snapshot; return Boolean(confirmed); } } };
  await shell.checkMove(way);
  assert.deepEqual(reads, []);
  assert.equal(refusals.length, 1);
  assert.deepEqual(reached, []);
  holdWriting = false;
  const move = shell.checkMove(way);
  assert.deepEqual(reads, ['bootstrap', 'topic_opening']);
  releaseBuild(build);
  await move;
  assert.deepEqual(reached, [route]);
  assert.equal(confirmed.feed, answer.feed);
  assert.equal(await shell.opening.snapshot, confirmed);
  assert.deepEqual(reads, ['bootstrap', 'topic_opening']);
  shell.dropOpening();
});

test('449 a newer destination aborts a held scoped confirmation', async () => {
  const route = { kind: 'topic', id };
  const doc = { body: { dataset: { ready: 'true' } } };
  const shell = new Shell({ doc, win: null, build: 'current', served: async () => 'current' });
  const events = [];
  shell.proceed = () => events.push('proceeded');
  shell.settleOwed = () => events.push('settled next');
  let started;
  const checking = new Promise(resolve => { started = resolve; });
  const move = shell.checkMove({ target: route, still: () => true, ready: 'true',
    confirmation: { async check(snapshot, current, signal) {
      assert.equal(snapshot, undefined);
      assert.equal(current(), true);
      const fallback = new Promise(resolve => {
        signal.addEventListener('abort', () => { events.push('aborted'); resolve(null); }, { once: true });
      });
      started();
      return fallback;
    } } });
  await checking;
  shell.owe({ open: { kind: 'root' } });
  await move;
  assert.deepEqual(events, ['aborted', 'settled next']);
  assert.equal(shell.checkingBuild, false);
});
