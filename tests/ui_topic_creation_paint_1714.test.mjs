import test from 'node:test';
import assert from 'node:assert/strict';
import { Shell } from '../web/in-place-navigation.mjs';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const attrs = new Set(), events = [], finished = deferred();
  const paintFlag = 'data-topic-creation-paint';
  let update;
  const doc = {
    body: { dataset: {} },
    documentElement: { setAttribute: name => attrs.add(name), removeAttribute: name => attrs.delete(name) },
    startViewTransition(callback) {
      update = callback;
      return { ready: Promise.resolve(), finished: finished.promise, skipTransition: () => events.push('skip') };
    },
  };
  const shell = new Shell({ doc, win: {}, build: 'test-build' });
  shell.page = {};
  shell.places = { push: href => events.push(href) };
  shell.settleOwed = () => events.push('settle');
  const open = () => shell.proceed({
    target: { kind: 'topic', id: 'created', act: 'topic-write' },
    still: () => true,
  }, true);
  return { shell, open, attrs, events, paintFlag, finished, update: () => update() };
}

test('a newer choice before the new-topic paint callback skips the old capture before settling', async () => {
  const f = fixture();
  f.shell.move = () => assert.fail('A superseded topic must never start.');
  f.open();
  assert.ok(f.attrs.has(f.paintFlag));
  f.shell.owe({ go: { kind: 'topic', id: 'later' } });
  await f.update();
  assert.equal(f.attrs.has(f.paintFlag), false);
  assert.deepEqual(f.events, ['skip', 'settle']);
});

test('a newer choice during the Agents read releases the startup wait immediately', async () => {
  const f = fixture(), agents = deferred();
  f.shell.move = async () => {
    f.shell.runs++;
    f.shell.page = { started: f.shell.waitForTopicCreationView(agents.promise) };
  };
  f.open();
  const updating = f.update();
  await Promise.resolve();
  assert.ok(f.attrs.has(f.paintFlag));
  f.shell.owe({ pop: true, index: 0 });
  await updating;
  assert.equal(f.attrs.has(f.paintFlag), false);
  assert.equal(f.shell.topicCreationPaint, null);
  assert.equal(f.events.at(-1), 'skip');
  assert.equal(f.shell.owed.index, 0);
});

test('module recovery releases the old paint before waiting for the server', async () => {
  const f = fixture(), server = deferred();
  f.shell.move = () => f.shell.recoverLoad();
  f.shell.reconnecting = () => f.events.push('reconnecting');
  f.shell.waitForBuild = () => server.promise;
  f.shell.leave = () => f.events.push('leave');
  f.open();
  const updating = f.update();
  assert.equal(f.attrs.has(f.paintFlag), false);
  assert.deepEqual(f.events.slice(1), ['skip', 'reconnecting']);
  server.resolve();
  await updating;
  assert.equal(f.events.at(-1), 'leave');
});
