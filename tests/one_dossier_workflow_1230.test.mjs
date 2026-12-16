import assert from 'node:assert/strict';
import test from 'node:test';

import { OneDossierQueue, oneDossierQueueFor, OneDossierWorkflow } from '../web/one-dossier-workflow.mjs';

function row(root, { unread = 0, questions = 0, through = 1, unreadThrough = through, kept = false } = {}) {
  return { root_id: root, unread, unread_through: unreadThrough, wait_counts: { questions },
    placement: { observed_through: through }, kept };
}

test('next dossier reads the entire Dock and gives open questions priority', () => {
  const queue = new OneDossierQueue();
  const rows = Array.from({ length: 60 }, (_, index) => row(String(index + 1)));
  rows[0] = row('1', { unread: 3 });
  rows[8] = { ...row('9', { questions: 1 }), waits: false };
  rows[17] = row('18', { questions: 1, kept: true });
  rows[54] = row('55', { questions: 1 });
  rows[58] = row('59', { questions: 1 });
  assert.equal(queue.choose('here', rows).next.root_id, '55');
  assert.equal(queue.choose('here', rows, '55').next.root_id, '59');
  assert.equal(queue.choose('here', rows.slice(0, 40)).next.root_id, '1');
});

test('put-away suppresses already observed unread and remembers skipped questions for this page', () => {
  const queue = new OneDossierQueue();
  const first = row('first', { questions: 1, unread: 12, through: 90, unreadThrough: 20 });
  const second = row('second', { unread: 1, through: 25 });
  const undo = queue.putAway('here', 'first', 20);
  const choices = queue.choose('here', [first, second]);
  assert.equal(choices.next, second);
  assert.deepEqual(choices.passed, [first]);
  assert.equal(queue.choose('elsewhere', [row('another-topic', { unread: 2 })]).next.root_id, 'another-topic');
  assert.deepEqual(queue.choose('here', [first]).passed, [first]);
  assert.equal(new OneDossierQueue().choose('here', [first]).next, first);
  const late = row('first', { questions: 1, unread: 1, through: 26 });
  assert.equal(queue.choose('here', [late, second]).next, late);
  undo();
  assert.equal(queue.choose('here', [first, second]).next, first);
  assert.deepEqual(queue.choose('here', [first]).passed, []);
});

test('put-away clears the last displayed message, advances, and returns via Undo', async () => {
  const calls = [];
  let undo;
  const roots = [row('root', { questions: 1, unread: 18, through: 40 }), row('next', { unread: 1, through: 49 })];
  const view = {
    root: 'root',
    enabled: true,
    rows: () => roots,
    lastMessage: () => 'last-loaded-reply',
    registerWorkflow({ changed }) { this.changed = changed; },
    preload(root) { calls.push(['preload', root]); },
    open(root, options) { calls.push(['open', root, options]); this.root = root; },
    clear() { this.root = null; },
  };
  const flow = new OneDossierWorkflow({
    view, topic: 'here', queue: new OneDossierQueue(),
    clearNew: async (...args) => { calls.push(['clear', ...args]); return 40; },
    archive: () => assert.fail('ordinary put-away must not archive'),
    undo: callback => { undo = callback; },
    leaving: root => calls.push(['flight', root]),
    onChange: () => {},
    failed: assert.fail,
  });
  flow.start();
  view.changed();
  assert.equal(await flow.putAway(), true);
  assert.deepEqual(calls, [
    ['preload', 'next'], ['clear', 'root', 'last-loaded-reply'], ['open', 'next', { focus: false }], ['flight', 'root'],
  ]);
  assert.equal(flow.choices().next, null);
  assert.equal(flow.choices().passed[0].root_id, 'root');
  undo();
  assert.equal(view.root, 'root');
});

test('a new topic run restores the same page queue and each tab starts fresh', () => {
  const page = {};
  const binding = { instance_id: 'fixture', actor: 'reader', authority: { authority_epoch: 'first' } };
  const first = row('first', { questions: 1, through: 20 });
  oneDossierQueueFor(page, binding).putAway('here', 'first', 20);
  assert.equal(oneDossierQueueFor(page, binding).choose('here', [first]).next, null);
  assert.equal(oneDossierQueueFor({}, binding).choose('here', [first]).next, first);
  assert.equal(oneDossierQueueFor(page, { ...binding, actor: 'another' }).choose('here', [first]).next, first);
});

test('a resident next dossier opens before Core answers and waits to apply Undo', async () => {
  const saving = Promise.withResolvers();
  const queue = new OneDossierQueue();
  const first = row('first', { questions: 1, through: 12 });
  const next = row('next', { unread: 1, through: 13 });
  const view = {
    enabled: true, root: 'first', rows: () => [first, next], lastMessage: () => 'last-shown',
    open(root) { this.root = root; },
    preload() {},
  };
  let undo;
  const flow = new OneDossierWorkflow({
    view, topic: 'here', queue, preloaded: id => id === 'next',
    clearNew: (root, through) => {
      assert.deepEqual([root, through], ['first', 'last-shown']);
      return saving.promise;
    },
    undo: (restore, ready) => {
      undo = () => ready() ? restore() : false;
      return undo;
    },
    leaving: () => {}, onChange: () => {}, failed: assert.fail,
  });
  const moving = flow.putAway();
  assert.equal(view.root, 'next');
  assert.deepEqual(queue.choose('here', [first, next]).passed, []);
  assert.equal(undo(), false);
  saving.resolve(12);
  assert.equal(await moving, true);
  assert.equal(view.root, 'first');
  assert.deepEqual(queue.choose('here', [first, next]).passed, []);
});

test('a refused clear restores the prior center unless a later gesture owns the reading place', async () => {
  for (const laterGesture of ['none', 'new reading place', 'queued swipe']) {
    const saving = Promise.withResolvers(), errors = [], preloaded = [];
    const queue = new OneDossierQueue();
    const first = row('first', { questions: 1 }), next = row('next', { unread: 1 });
    const rows = [first, next];
    const view = {
      enabled: true, root: 'first', rows: () => rows, lastMessage: () => 'last-shown',
      open(root) { this.root = root; },
      preload: root => preloaded.push(root),
    };
    let readingGesture = false, discarded = false, clearCount = 0;
    const undo = Object.assign(assert.fail.bind(assert), { discard() { discarded = true; } });
    const flow = new OneDossierWorkflow({
      view, topic: 'here', queue, preloaded: () => true, sameInteraction: () => () => !readingGesture,
      clearNew: () => { clearCount++; return saving.promise; }, undo: () => undo,
      leaving: () => {}, onChange: () => {}, failed: error => errors.push(error),
    });
    const moving = flow.putAway();
    assert.equal(view.root, 'next');
    const refused = Error('Core refused the clear.');
    readingGesture = laterGesture === 'new reading place';
    if (laterGesture === 'queued swipe') await flow.putAway();
    rows.unshift(row('arrived', { questions: 1 }));
    flow.changed();
    assert.deepEqual(preloaded, []);
    saving.reject(refused);
    assert.equal(await moving, false);
    assert.deepEqual(errors, [refused]);
    assert.equal(discarded, true);
    assert.equal(clearCount, 1);
    assert.equal(view.root, laterGesture === 'none' ? 'first' : 'next');
    assert.deepEqual(preloaded, laterGesture === 'none' ? [] : ['arrived']);
    assert.equal(queue.choose('here', [first, next]).next, first);
  }
});

test('a second put-away supersedes early Undo and follows the confirmed clear at its captured boundary', async () => {
  const saving = Promise.withResolvers(), cleared = [];
  const rows = [row('first', { questions: 1 }), row('next', { unread: 1 }), row('third', { unread: 1 })];
  let lastShown = 'last-shown';
  let undo;
  const view = {
    enabled: true, root: 'first', rows: () => rows, lastMessage: () => lastShown,
    open(root) { this.root = root; },
    preload() {},
  };
  const flow = new OneDossierWorkflow({
    view, topic: 'here', queue: new OneDossierQueue(), preloaded: () => true,
    clearNew: (root, observed) => {
      cleared.push([root, observed]);
      return root === 'first' ? saving.promise : Promise.resolve(1);
    },
    undo: (restore, ready) => {
      undo = () => ready() ? restore() : false;
      return undo;
    },
    leaving: () => {}, onChange: () => {}, failed: assert.fail,
  });
  const first = flow.putAway();
  assert.equal(view.root, 'next');
  assert.equal(undo(), false);
  const followUp = flow.putAway();
  assert.deepEqual(cleared, [['first', 'last-shown']]);
  lastShown = 'a-later-reply';
  saving.resolve(1);
  await first;
  await followUp;
  assert.deepEqual(cleared, [['first', 'last-shown'], ['next', 'last-shown']]);
  assert.equal(view.root, 'third');
});
