import assert from 'node:assert/strict';
import test from 'node:test';
import { OneDossierWorkflow, OneDossierQueue } from '../web/one-dossier-workflow.mjs';

function swipe({ next = true, reduced = false } = {}) {
  let serial = 0, center;
  const events = [], saving = Promise.withResolvers(), flight = Promise.withResolvers();
  const view = {
    root: 'first', enabled: true, lastMessage: () => 'last', notify() {},
    rows: () => next ? [{ root_id: 'next', unread: 1 }] : [],
    clear() { this.root = null; ++serial; events.push('clear'); },
    open(root) { this.root = root; ++serial; events.push('open ' + root); },
  };
  const departure = reduced ? null : { swipe: {}, rect: { left: 170 } };
  const flow = new OneDossierWorkflow({
    view, topic: 'trail', queue: new OneDossierQueue(), preloaded: () => true,
    sameSelection() { const at = serial; return () => serial === at; },
    leaving(root, copy, options) {
      assert.equal(root, 'first');
      assert.equal(copy, departure);
      assert.equal(options.trash, true);
      events.push('fly');
      return flight.promise;
    },
    arrived(copy) { if (copy) events.push('fade ' + view.root); },
    onChange() {}, archive: assert.fail, clearNew: assert.fail, failed: assert.fail, undo: assert.fail,
  });
  const done = flow.putAway({ departure, trash: selection => {
    center = selection;
    return saving.promise;
  } });
  return { view, events, flow, flight, done, undo: () => center.restored(), async settle(accepted) {
    if (accepted) await center.commit({ trashed: true, trash_revision: 1 });
    saving.resolve(accepted);
  } };
}

test('Trash flies once at lift and promotes the prepared dossier before the receipt', async () => {
  const f = swipe();
  assert.deepEqual(f.events, ['fly', 'open next', 'fade next']);
  f.flight.resolve(true);
  await f.settle(true);
  assert.equal(await f.done, true);
  assert.deepEqual(f.events, ['fly', 'open next', 'fade next']);
  f.undo();
  assert.equal(f.view.root, 'first');
  assert.equal(f.flow.dismissed.size, 0);
});

for (const next of [false, true]) {
  test('refusing Trash restores the source from ' + (next ? 'its preview' : 'Caught up'), async () => {
    const f = swipe({ next });
    assert.equal(f.view.root, next ? 'next' : null);
    await f.settle(false);
    f.flight.resolve(false);
    assert.equal(await f.done, false);
    assert.equal(f.view.root, 'first');
    assert.equal(f.flow.dismissed.size, 0);
  });
}

for (const accepted of [false, true]) {
  test((accepted ? 'Undo' : 'refusal') + ' after Trash respects a later selection', async () => {
    const f = swipe();
    f.view.open('elsewhere');
    f.flight.resolve(true);
    await f.settle(accepted);
    assert.equal(await f.done, accepted);
    if (accepted) f.undo();
    assert.equal(f.view.root, 'elsewhere');
    assert.equal(f.flow.dismissed.size, 0);
  });
}

test('reduced motion skips the Trash flight and Undo still owns the automatic destination', async () => {
  const f = swipe({ reduced: true });
  assert.deepEqual(f.events, []);
  await f.settle(true);
  assert.equal(await f.done, true);
  assert.deepEqual(f.events, ['open next']);
  f.undo();
  assert.equal(f.view.root, 'first');
});

for (const cold of [false, true]) {
  test('a delayed Trash receipt leaves the ' + (cold ? 'cold' : 'prepared') + ' destination free to swipe', async () => {
    const moves = [], first = Promise.withResolvers(), loaded = Promise.withResolvers();
    let serial = 0;
    const view = {
      enabled: true, root: 'one', lastMessage: () => 'last', notify() {},
      rows: () => ['one', 'two', 'three'].map(root_id => ({ root_id, unread: 1 })),
      clear() { this.root = null; },
      async open(root) {
        ++serial;
        if (cold && root === 'two') await loaded.promise;
        this.root = root;
      },
    };
    const workflow = new OneDossierWorkflow({
      view, topic: 'trail', queue: new OneDossierQueue(), preloaded: () => !cold,
      sameSelection() { const at = serial; return () => serial === at; },
      leaving(root) { moves.push(root); return Promise.resolve(true); },
      archive(root) { moves.push(root); return { through: 3, aside_revision: 1 }; },
      clearNew: assert.fail, undo: assert.fail, failed: assert.fail,
    });
    const departure = { swipe: {} };
    const pending = workflow.putAway({ departure, trash: () => first.promise });
    if (cold) {
      assert.equal(view.root, null);
      loaded.resolve();
      await loaded.promise;
    }
    assert.equal(view.root, 'two');
    const later = workflow.putAway({ departure, archived: true });
    assert.deepEqual(moves, ['one', 'two']);
    assert.equal(view.root, 'three');
    assert.equal(await later, true);
    first.resolve(false);
    assert.equal(await pending, false);
    assert.equal(view.root, 'three');
    assert.deepEqual(moves, ['one', 'two']);
  });
}
