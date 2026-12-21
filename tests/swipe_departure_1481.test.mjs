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

for (const action of ['Archive', 'Trash']) {
  for (const result of ['confirm', 'refuse first', 'refuse second', 'choose another', 'undo early', 'undo then refuse', 'reopen']) {
    test(action + ' during a pending Dock clear flies at release and respects ' + result, async () => {
      const clear = Promise.withResolvers(), moves = [], writes = [], undos = [], cancelled = [];
      let serial = 0, restore;
      const view = {
        enabled: true, root: 'a', lastMessage: () => 'last', notify() {}, preload() {},
        rows: () => ['a', 'b', 'c'].map(root_id => ({ root_id, unread: 1 })),
        clear() { this.root = null; },
        open(root) { ++serial; this.root = root; },
      };
      const same = () => { const at = serial; return () => at === serial; };
      const second = { swipe: {}, rect: { left: 95 } };
      const flow = new OneDossierWorkflow({
        view, topic: 'trail', queue: new OneDossierQueue(), preloaded: () => true,
        sameInteraction: same, sameSelection: same, onChange() {},
        clearNew(root) { writes.push(root); return clear.promise; },
        leaving(root, copy) {
          if (root === 'b') assert.equal(copy, second);
          moves.push(root);
          return Promise.resolve(true);
        },
        archive(root, departure, undo) {
          writes.push(root);
          restore = undo;
          return result === 'refuse second' ? false : { through: 2, aside_revision: 1 };
        },
        undo(fn) {
          undos.push(fn);
          return Object.assign(fn, { discard() { if (undos.includes(fn)) undos.splice(undos.indexOf(fn), 1); } });
        },
        cancelled(root) { cancelled.push(root); },
        failed(error) { assert.equal(error.message, 'clear refused'); },
      });
      const pending = flow.putAway({ departure: { swipe: {} } });
      assert.equal(view.root, 'b');
      await flow.flight;
      const trash = action === 'Trash' ? async center => {
        writes.push('b');
        restore = center.restored;
        if (result === 'refuse second') return false;
        await center.commit({ trashed: true, trash_revision: 1 });
        return true;
      } : null;
      await flow.putAway({ departure: second, archived: !trash, trash });
      assert.deepEqual(moves, ['a', 'b']);
      assert.deepEqual(writes, ['a']);
      assert.equal(view.root, 'c');
      if (result === 'choose another') view.open('other');
      if (result === 'reopen') view.open('b');
      if (result === 'undo early' || result === 'undo then refuse') undos.pop()();
      const refused = result === 'refuse first' || result === 'undo then refuse';
      if (refused) clear.reject(Error('clear refused'));
      else clear.resolve(1);
      await pending;
      await new Promise(resolve => setImmediate(resolve));
      const started = result === 'confirm' || result === 'refuse second';
      assert.deepEqual(writes, started ? ['a', 'b'] : ['a']);
      assert.deepEqual(moves, ['a', 'b']);
      if (result === 'confirm') {
        assert.equal(view.root, 'c');
        restore();
      }
      assert.equal(view.root, result === 'choose another' ? 'other' : refused ? 'a' : 'b');
      assert.deepEqual(cancelled, result === 'refuse first' ? ['a'] : []);
      assert.equal(flow.dismissed.size, 0);
    });
  }
}

const settled = () => new Promise(resolve => setImmediate(resolve));

for (const action of ['Archive', 'Trash']) {
  for (const result of ['save', 'refuse first', 'refuse second', 'undo third', 'refuse mid-flight',
    'close', 'close then refuse', 'close then undo', 'close while saving']) {
    test('Dock, ' + action + ', Dock save in order and respect ' + result, async () => {
      const first = Promise.withResolvers(), second = Promise.withResolvers();
      const lift = Promise.withResolvers(), landing = Promise.withResolvers();
      const moves = [], writes = [], cancelled = [], undos = [];
      let serial = 0;
      const view = {
        enabled: true, root: 'a', lastMessage() { return this.root + '-last'; }, notify() {}, preload() {},
        rows: () => ['a', 'b', 'c', 'd'].map(root_id => ({ root_id, unread: 1 })),
        clear() { this.root = null; ++serial; },
        open(root) { ++serial; this.root = root; },
      };
      const same = () => { const at = serial; return () => at === serial; };
      const flow = new OneDossierWorkflow({
        view, topic: 'trail', queue: new OneDossierQueue(), preloaded: () => true,
        sameInteraction: same, sameSelection: same, onChange() {}, cancelLanding() { ++serial; },
        clearNew(root, through) {
          assert.equal(through, root + '-last');
          writes.push(root);
          return root === 'a' ? first.promise : 3;
        },
        leaving(root) {
          moves.push(root);
          if (root === 'a') return lift.promise;
          if (root === 'b') return landing.promise;
          return Promise.resolve(true);
        },
        archive(root, departure) {
          assert.equal(departure.flown, true);
          writes.push(root);
          return second.promise;
        },
        undo(fn) {
          undos.push(fn);
          return Object.assign(fn, { discard() { if (undos.includes(fn)) undos.splice(undos.indexOf(fn), 1); } });
        },
        cancelled(root) { cancelled.push(root); },
        failed(error) { assert.equal(error.message, 'clear refused'); },
      });
      const dock = () => flow.putAway({ departure: { swipe: {} } });
      const pending = dock();
      const overlap = result === 'refuse mid-flight';
      if (overlap) {
        // A's receipt is already waiting for its own flight when B leaves.
        first.resolve(1);
        await settled();
      } else {
        lift.resolve();
        await flow.flight;
      }
      const trash = action === 'Trash' ? async center => {
        writes.push('b');
        if (!await second.promise) return false;
        await center.commit({ trashed: true, trash_revision: 1 });
        return true;
      } : null;
      await flow.putAway({ departure: { swipe: {} }, archived: !trash, trash });
      assert.equal(view.root, 'c');
      if (overlap) {
        lift.resolve();
        second.resolve(false);
        await settled();
        assert.deepEqual(writes, ['a', 'b']);
        assert.equal(view.root, 'c');
        landing.resolve();
        await pending;
        await settled();
        assert.equal(view.root, 'b');
        assert.equal(flow.dismissed.size, 0);
        return;
      }
      landing.resolve();
      await flow.flight;
      if (result.startsWith('close')) {
        const close = () => flow.putAway({ advance: false });
        if (result !== 'close while saving') await close();
        first.resolve(1);
        await pending;
        await settled();
        if (result === 'close while saving') await close();
        if (result === 'close then undo') undos.pop()();
        assert.deepEqual(writes, ['a', 'b']);
        assert.equal(view.root, 'c');
        const refused = result === 'close then refuse', undone = result === 'close then undo';
        second.resolve(!refused && { through: 2, aside_revision: 1 });
        await settled();
        assert.deepEqual(writes, refused || undone ? ['a', 'b'] : ['a', 'b', 'c']);
        assert.equal(view.root, refused ? 'b' : undone ? 'c' : null);
        assert.deepEqual(cancelled, refused ? ['b'] : []);
        assert.equal(flow.pendingDeparture, false);
        return;
      }
      await dock();
      assert.deepEqual(moves, ['a', 'b', 'c']);
      assert.deepEqual(writes, ['a']);
      assert.equal(view.root, 'd');
      if (result === 'undo third') undos.pop()();
      if (result === 'refuse first') first.reject(Error('clear refused'));
      else first.resolve(1);
      await pending;
      await settled();
      const refused = result === 'refuse first' ? 'a' : result === 'refuse second' ? 'b' : null;
      assert.deepEqual(writes, refused === 'a' ? ['a'] : ['a', 'b']);
      second.resolve(!refused && { through: 2, aside_revision: 1 });
      await settled();
      assert.deepEqual(writes, result === 'save' ? ['a', 'b', 'c'] : refused === 'a' ? ['a'] : ['a', 'b']);
      assert.deepEqual(moves, ['a', 'b', 'c']);
      assert.deepEqual(cancelled, refused ? [refused] : []);
      assert.equal(view.root, refused ?? (result === 'undo third' ? 'c' : 'd'));
      assert.equal(flow.pendingDeparture, false);
      assert.deepEqual([...flow.dismissed.keys()], refused ? [] : ['b']);
    });
  }
}

for (const change of ['reply', 'join', 'server-side join', 'aside', 'Undo receipt', 'trash']) {
  test('Dock then Trash then Archive keeps the choice at lift across a later ' + change, async () => {
    const { StackFeed } = await import('../web/stack-feed.mjs');
    const clear = Promise.withResolvers(), moves = [], commands = [], cancelled = [], failures = [];
    const position = { root_id: 'c', at: { messages: 50 }, through: null, aside_revision: 7, below: false };
    const c = { id: 'c', seq: 45, body: 'Cliff path', stack_position: position };
    const messages = new Map([['c', c]]);
    const stack = { id: 'c', head: c, replies: [] };
    const state = { stacks: [stack], landingPeeks: new Set(), peeked: new Set(), here: new Set() };
    const feed = Object.assign(Object.create(StackFeed.prototype), {
      messages: () => messages, dossierName: () => 'Cliff path', arrange() {},
      instanceId: 'i', authority: () => ({ authority_id: 'v', authority_epoch: 1 }),
      undos: [], remember() {}, act(kind, item, args, also, callbacks) {
        commands.push(callbacks.envelope);
        if (change === 'server-side join')
          return callbacks.refused({ message: 'joined', receipt: { error: { code: 'STACK_CHANGED' } } });
        callbacks.committed({ through: args.through, aside_revision: 8 });
      },
    });
    Object.defineProperty(feed, 'state', { value: state });
    let serial = 0;
    const rows = ['a', 'b', 'c', 'd'].map(root_id => ({ root_id, unread: 1 }));
    const view = {
      root: 'a', enabled: true, lastMessage: () => view.root, rows: () => rows, notify() {},
      open(root) { ++serial; this.root = root; }, clear() { ++serial; this.root = null; },
    };
    const flow = new OneDossierWorkflow({
      view, topic: 'trail', queue: new OneDossierQueue(), preloaded: () => true,
      sameSelection() { const at = serial; return () => at === serial; },
      clearNew: () => clear.promise, leaving(root) { moves.push(root); return Promise.resolve(true); },
      prepareArchive: root => feed.prepareSingleDossierArchive(root),
      archive: (root, copy, restored) => feed.archiveSingleDossier(root, restored, copy),
      undo() {}, cancelled: root => cancelled.push(root), failed: error => failures.push(error.message),
    });
    const departure = { swipe: {} };
    const saving = flow.putAway({ departure });
    await flow.putAway({ departure, trash: async center => {
      await center.commit({ trashed: true, trash_revision: 4 });
      return true;
    } });
    await flow.putAway({ departure, archived: true });
    assert.deepEqual(moves, ['a', 'b', 'c']);
    assert.equal(view.root, 'd');
    assert.deepEqual(commands, []);
    if (change === 'reply') {
      position.at.messages = 51;
      messages.set('late', { id: 'late', seq: 51, stack_position: position });
    } else if (change === 'join') {
      const parent = { id: 'e', seq: 40, stack_position: { ...position, root_id: 'e' } };
      messages.set('e', parent);
      state.stacks = [{ id: 'e', head: parent, replies: [c] }];
    } else if (change === 'aside') position.aside_revision++;
    else if (change === 'Undo receipt') c.acts = { aside_revision: 8 };
    else if (change === 'trash') position.trashed = true;
    clear.resolve(1);
    await saving;
    await settled();
    assert.deepEqual(failures, change === 'server-side join' ? ['joined'] : []);
    assert.equal(view.root, 'd');
    if (change === 'reply') {
      assert.equal(commands.length, 1);
      const [command] = commands;
      assert.deepEqual(command.target, { message_id: 'c' });
      assert.equal(command.expected.aside_revision, 7);
      assert.deepEqual(command.args, { through: 50, clear_new: true });
      assert.deepEqual(cancelled, []);
      const reopened = { root_id: 'c', unread: 1, placement: { observed_through: 51 } };
      assert.deepEqual(flow.rows([reopened]), [reopened]);
    } else {
      assert.deepEqual(commands.map(command => command.target.message_id), change === 'server-side join' ? ['c'] : []);
      assert.deepEqual(cancelled, ['c']);
      assert.equal(flow.dismissed.has('c'), false);
    }
  });
}
