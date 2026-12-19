import assert from 'node:assert/strict';
import test from 'node:test';
import { OpenDossiers } from '../web/open-dossiers.mjs';
import { SingleDossierView } from '../web/single-dossier.mjs';
import { OneDossierQueue, OneDossierWorkflow } from '../web/one-dossier-workflow.mjs';

const question = id => ({ root_id: id, waits: true, wait_counts: { questions: 1 } });
const unread = { root_id: 'new', unread: 1, unread_through: 42 };
const cursor = [12, 2, 1];
const prefix = items => ({ items, commit_seq: 12, counts: { open: items.length + 1 }, next_cursor: cursor });

function fixture() {
  const page = { dirty: true, items: new Map(), cursor: null };
  const frames = [], events = [];
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    win: { requestAnimationFrame: callback => frames.push(callback), setTimeout: callback => callback() },
    singleDossier: true, unfiltered: page, seen: () => true, readCurrent: () => true,
    archiveFolds: new Map(), countAt: 0, holdLoading: () => null, paint() {}, shown() {},
    setCount() { events.push('paint rail'); }, rowsChanged() { events.push('publish'); },
  });
  const view = new SingleDossierView({ dock });
  const queue = new OneDossierQueue();
  const workflow = new OneDossierWorkflow({ view, queue, topic: 'trails' });
  view.workflow = { next: rows => queue.choose('trails', workflow.rows(rows)).next?.root_id };
  return { dock, view, queue, workflow, page, frames, events };
}

test('a first-page question beats an earlier unread row without guessing about a missing target', () => {
  const { dock, view, queue } = fixture();
  const answer = prefix([unread, question('a'), question('b'), { root_id: 'saved' }]);
  assert.equal(view.firstPageRoot(answer, {}), 'a');
  assert.equal(view.firstPageRoot(answer, { explicit: 'missing', saved: { root: 'saved' } }), null);
  assert.equal(view.firstPageRoot(answer, { saved: { root: 'missing' } }), null);
  assert.equal(view.firstPageRoot(answer, { saved: { root: 'saved' } }), 'saved');
  assert.equal(view.firstPageRoot(answer, { explicit: 'b', saved: { root: 'saved' } }), 'b');
  queue.putAway('trails', 'a', 42);
  assert.equal(view.firstPageRoot(answer, {}), 'b');
  dock.projectWait = row => row.root_id === 'b' ? { ...row, waits: false } : row;
  assert.equal(view.firstPageRoot(answer, {}), null);
});

test('a partial Dock respects dismissals but cannot clear off-page receipts', () => {
  const { view, workflow } = fixture();
  workflow.dismissed.set('gone', { pending: true });
  workflow.dismissed.set('later', { pending: true });
  assert.equal(view.firstPageRoot(prefix([question('gone'), question('open')]), {}), 'open');
  assert.equal(workflow.dismissed.size, 2);
});

test('New needs a complete list or a same-commit opening with no questions, and grouped notices wait', () => {
  const { view, dock } = fixture();
  const answer = prefix([unread]);
  const openingPage = { commit_seq: 11, counts: { wait_counts: { questions: 0 } } };
  assert.equal(view.firstPageRoot(answer, {}), null);
  assert.equal(view.firstPageRoot(answer, { openingPage }), null);
  openingPage.commit_seq++;
  assert.equal(view.firstPageRoot(answer, { openingPage }), 'new');
  openingPage.counts.wait_counts.questions = 1;
  assert.equal(view.firstPageRoot(answer, { openingPage }), null);
  assert.equal(view.firstPageRoot({ ...answer, next_cursor: null }, {}), 'new');
  for (const extra of [{ notice: { seq: 1 } }, { kept: true }]) {
    assert.equal(view.firstPageRoot(prefix([{ ...unread, ...extra }]), { explicit: 'new' }), null);
  }
  dock.archiveFolds.set('new', {});
  assert.equal(view.firstPageRoot(answer, { explicit: 'new' }), null);
});

test('center resolves before the next frame and all rail consumers wait for the complete list', async () => {
  const { dock, view, page, frames, events } = fixture();
  const second = Promise.withResolvers();
  dock.read = async args => {
    events.push(args.cursor ? 'second' : 'first');
    return args.cursor ? second.promise : prefix([question('a')]);
  };
  const result = await dock.loadForCenter(async answer => {
    events.push('center ' + view.firstPageRoot(answer, {}));
    return true;
  });
  assert.equal(result, null);
  assert.deepEqual(events, ['first', 'center a']);
  assert.equal(dock.hasFullRows, false);
  assert.deepEqual(dock.fullRows(), []);
  const full = dock.loadFullRows();
  frames.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['first', 'center a', 'second']);
  assert.equal(page.openFirst, null);
  second.resolve({ items: [unread], counts: { open: 2 }, next_cursor: null, commit_seq: 12 });
  assert.deepEqual(await full, [question('a'), unread]);
  assert.deepEqual(events.slice(3), ['paint rail', 'publish']);
});

test('an inconclusive first page keeps the full queue and a later question wins', async () => {
  const { view, dock, events } = fixture();
  dock.read = async args => args.cursor ?
    { items: [question('late')], counts: { open: 2 }, next_cursor: null, commit_seq: 12 } : prefix([unread]);
  const full = await dock.loadForCenter(answer => view.firstPageRoot(answer, {}));
  assert.equal(view.workflow.next(full), 'late');
  assert.deepEqual(events, ['paint rail', 'publish']);
});

test('an invalidated selection cannot publish its saved cursor or retire a fresher selection', async () => {
  const { dock, events } = fixture();
  dock.read = async args => {
    assert.equal(args.cursor, undefined);
    return events.length ? { items: [question('b')], counts: { open: 1 }, commit_seq: 14, next_cursor: null } :
      prefix([question('a')]);
  };
  const rows = await dock.loadForCenter(async (answer, current) => {
    if (!events.length) {
      events.push('invalidate');
      dock.invalidate();
      assert.equal(current(), false);
    }
    return false;
  });
  assert.deepEqual(rows, [question('b')]);
  assert.deepEqual(events, ['invalidate', 'paint rail', 'publish']);
});

test('a failed later page leaves a usable center and retries from the start without selecting twice', async () => {
  const { dock, page, frames } = fixture();
  let selections = 0;
  dock.read = async args => {
    if (args.cursor) throw Error('page two offline');
    return prefix([question('a')]);
  };
  assert.equal(await dock.loadForCenter(() => ++selections), null);
  const loading = page.loading;
  frames.shift()();
  await loading;
  assert.match(page.error.message, /offline/);
  assert.equal(dock.hasFullRows, false);
  dock.read = async () => ({ items: [unread], counts: { open: 1 }, commit_seq: 14, next_cursor: null });
  assert.deepEqual(await dock.loadFullRows(), [unread]);
  assert.equal(selections, 1);
});

test('a newer reply to a passed question does not outrank an unanswered later question', () => {
  const { view, queue } = fixture();
  queue.putAway('trails', 'passed', 41);
  const updated = { ...unread, ...question('passed') };
  assert.equal(view.firstPageRoot(prefix([updated]), {}), null);
  assert.equal(view.workflow.next([updated, question('later')]), 'later');
  assert.equal(view.firstPageRoot({ ...prefix([updated]), next_cursor: null }, {}), 'passed');
});

test('a newer reply reopens an archived first question without losing an off-page receipt', () => {
  const { view, workflow } = fixture();
  workflow.dismissed.set('first', { through: 41, aside_revision: 2 });
  workflow.dismissed.set('other', { pending: true });
  const reopened = { ...question('first'), placement: { observed_through: 42, aside_revision: 3 } };
  assert.equal(view.firstPageRoot(prefix([reopened, question('second')]), {}), 'first');
  assert.ok(workflow.dismissed.has('other'));
});

test('only a confirmed Archive can reveal a reopened question before page two arrives', async () => {
  for (const confirmed of [true, false]) {
    const { dock, page, view, workflow, frames } = fixture();
    dock.holdScroll = () => ({ restore() {}, unchanged: () => false });
    const stale = Promise.withResolvers(), later = Promise.withResolvers();
    const reopened = { ...question('first'), placement: { observed_through: 42, aside_revision: 3 } };
    let reads = 0;
    dock.read = async args => {
      if (args.cursor) return reads === 1 ? stale.promise : later.promise;
      return ++reads === 1 ? prefix([question('first')]) : prefix([reopened, question('second')]);
    };
    dock.load(page);
    await new Promise(resolve => setImmediate(resolve));
    const fold = dock.foldArchive('first');
    let center;
    const selection = dock.loadForCenter(answer => {
      center = view.firstPageRoot(answer, {});
      return Boolean(center);
    });
    if (confirmed) {
      const receipt = { through: 41, aside_revision: 2 };
      workflow.dismissed.set('first', receipt);
      fold.confirmed(receipt);
    } else dock.invalidate();
    stale.resolve({ items: [question('second')], counts: { open: 2 }, next_cursor: null, commit_seq: 11 });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 2);
    assert.equal(center, confirmed ? 'first' : 'second');
    assert.equal(await selection, null);
    assert.equal(dock.hasFullRows, false);
    assert.ok(dock.archiveFolds.has('first'));
    assert.deepEqual(dock.queueRows([reopened]), []);
    const full = dock.loadFullRows();
    frames.shift()();
    later.resolve({ items: [unread], counts: { open: 3 }, next_cursor: null, commit_seq: 12 });
    assert.equal(view.workflow.next(await full), center);
    assert.equal(dock.archiveFolds.has('first'), !confirmed);
  }
});

test('a late question lookup consumes page one before the rail can request page two', async () => {
  const { view, dock, page, frames, events } = fixture();
  dock.holdForAddress();
  dock.read = async args => {
    events.push(args.cursor ? 'second' : 'first');
    return args.cursor ? { items: [unread], counts: { open: 2 }, next_cursor: null, commit_seq: 12 }
      : prefix([question('a')]);
  };
  const fill = dock.load(page);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['first']);
  await dock.loadForCenter(answer => {
    events.push(view.firstPageRoot(answer, { explicit: 'a' }));
    return true;
  });
  assert.deepEqual(events, ['first', 'a']);
  frames.shift()();
  await fill;
  assert.deepEqual(events, ['first', 'a', 'second', 'paint rail', 'publish']);
});

test('an abandoned address releases the Dock for both short and paged lists', async () => {
  for (const more of [true, false]) {
    const { dock, page, events } = fixture();
    dock.holdForAddress();
    dock.read = async args => !args.cursor && more ? prefix([question('a')]) :
      { items: [unread], counts: { open: more ? 2 : 1 }, next_cursor: null, commit_seq: 12 };
    const fill = dock.load(page);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, []);
    dock.finishAddress();
    await fill;
    assert.deepEqual(events, ['paint rail', 'publish']);
  }
});

test('a held root waits for a saved reply before the rail, and failure frees the rail', async () => {
  for (const fail of [false, true]) {
    const { dock, page, frames, events } = fixture();
    const reply = Promise.withResolvers();
    dock.read = async () => ({ items: [unread], counts: { open: 1 }, next_cursor: null, commit_seq: 12 });
    const center = dock.openBeforeRail(() => reply.promise);
    const fill = dock.load(page);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, []);
    if (fail) {
      reply.reject(Error('unavailable'));
      await assert.rejects(center, /unavailable/);
    } else {
      reply.resolve(true);
      assert.ok(await center);
      assert.deepEqual(events, []);
      frames.shift()();
    }
    await fill;
    assert.deepEqual(events, ['paint rail', 'publish']);
  }
});

test('an addressed notice lets a short or paged Dock finish before marks arrive', async () => {
  for (const more of [false, true]) {
    const { dock, page, events } = fixture();
    dock.holdForAddress('new');
    const items = [{ ...unread, notice: true }, question('other')];
    dock.read = async args => !args.cursor && more ? prefix(items) :
      { items: more ? [question('last')] : items, counts: { open: more ? 3 : 2 }, next_cursor: null, commit_seq: 12 };
    await dock.load(page);
    assert.deepEqual(events, ['paint rail', 'publish']);
  }
});

test('a saved member retry releases the whole Dock without giving up the pending choice', async () => {
  for (const held of [false, true]) {
    const { dock, page, events } = fixture();
    const retry = Promise.withResolvers();
    dock.read = async args => args.cursor ?
      { items: [unread], counts: { open: 2 }, next_cursor: null, commit_seq: 12 } : prefix([question('saved')]);
    const open = () => retry.promise;
    const center = held ? dock.openBeforeRail(open) : dock.loadForCenter(open);
    let settled = false;
    center.then(() => { settled = true; });
    const fill = dock.load(page);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, []);
    dock.releaseForMemberRetry();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, ['paint rail', 'publish']);
    assert.equal(dock.fullRows().length, 2);
    assert.equal(settled, false);
    retry.resolve(true);
    assert.equal(await center, held ? true : null);
    await fill;
  }
});

test('a live refill during member retry falls back to the latest rows when the prefix expires', async () => {
  const { dock, page } = fixture();
  const retry = Promise.withResolvers();
  let version = 12;
  dock.read = async args => args.cursor ?
    { items: [unread], counts: { open: 2 }, next_cursor: null, commit_seq: version } :
    { ...prefix([question(version === 12 ? 'saved' : 'replacement')]), commit_seq: version };
  const center = dock.loadForCenter(async (answer, current) => {
    assert.equal(answer.items[0].root_id, 'saved');
    await retry.promise;
    assert.equal(current(), false);
    throw new DOMException('The read was cancelled.', 'AbortError');
  });
  await new Promise(resolve => setImmediate(resolve));
  dock.releaseForMemberRetry();
  await page.loading;
  assert.equal(dock.fullRows()[0].root_id, 'saved');
  version++;
  dock.invalidate();
  await dock.load(page);
  retry.resolve();
  assert.deepEqual(await center, [question('replacement'), unread]);
});
