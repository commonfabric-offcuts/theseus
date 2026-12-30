import assert from 'node:assert/strict';
import test from 'node:test';
import { StackFeed } from '../web/stack-feed.mjs';
import { laterActs } from '../web/stack-order.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { sendTimer } from '../web/ask-snooze.mjs';
import { OpenDossiers, dossierWakeTime } from '../web/open-dossiers.mjs';
import { SingleDossierView } from '../web/single-dossier.mjs';
import { OneDossierQueue } from '../web/one-dossier-workflow.mjs';

test('wake labels use local days even across a short night', () => {
  const at = (day, hour, minute = 0) => +new Date(2026, 2, day, hour, minute);
  const now = at(7, 12);
  assert.equal(dossierWakeTime(at(7, 14), now), '2:00 PM');
  assert.equal(dossierWakeTime(at(8, 9), now), 'Tomorrow 9 AM');
  assert.equal(dossierWakeTime(at(8, 15, 30), now), 'Tomorrow 3:30 PM');
  assert.equal(dossierWakeTime(at(9, 0), now), 'Mar 9 12 AM');
});

test('Wake now fences both the command and the retry key on the observed placement', () => {
  const owner = { review: (...args) => args };
  const [key, kind, target, args, , accepted] = sendTimer(owner, 'root', 42, true, 1);
  assert.equal(kind, 'ask.unsnooze');
  assert.deepEqual(target, { message_id: 'root' });
  assert.deepEqual(args, { if_until_ms: 42, if_aside_revision: 1 });
  assert.equal(accepted({ recorded: true, kind, result: target }), true);
  assert.notEqual(key, sendTimer(owner, 'root', 42, true, 2)[0]);
  assert.deepEqual(sendTimer(owner, 'root', 42, true)[3], { if_until_ms: 42 });
});

test('the first page supplies snoozes once across cursors and a fresh read can remove them', async () => {
  const page = { items: new Map(), cursor: null, dirty: true };
  const sleeping = { root_id: 'later', title: 'Opening hours', until_ms: 123, aside_revision: 1 };
  const answers = [
    { items: [{ root_id: 'one' }], next_cursor: [5, 5, 5], snoozed: [sleeping] },
    { items: [{ root_id: 'two' }], next_cursor: null },
    { items: [{ root_id: 'later' }, { root_id: 'one' }], next_cursor: null },
  ];
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    read: async () => ({ counts: { open: 2 }, commit_seq: 2, ...answers.shift() }),
    countAt: 1, singleDossier: true, unfiltered: page, archiveFolds: new Map(),
    readCurrent: () => true, seen: () => true, paint() {}, shown() {}, setCount() {},
  });
  await dock.readRows(page, null);
  assert.ifError(page.error);
  assert.deepEqual(page.snoozed, [sleeping]);
  assert.deepEqual([...page.items.keys()], ['one', 'two']);
  assert.equal(page.listCount, 2);
  page.dirty = true;
  await dock.readRows(page, null);
  assert.ifError(page.error);
  assert.deepEqual(page.snoozed, []);
  assert.deepEqual([...page.items.keys()], ['later', 'one']);
});

test('One dossier skips a newly snoozed starred question and New row even ahead of Dock refresh', () => {
  const position = { root_id: 'later', starred: ['later'], aside_revision: 1, at: { messages: 10 } };
  const record = { stack_position: position, acts: { aside_revision: 2, aside: 10, aside_until_ms: 123 } };
  const view = new SingleDossierView({ dossierRecord: id => id === 'later' ? record : null });
  const queue = new OneDossierQueue();
  const choose = rows => queue.choose('topic', view.rows(rows)).next?.root_id;
  const later = { root_id: 'later', placement: { aside_revision: 1, observed_through: 10 },
    wait_counts: { questions: 1 }, unread: 2 };
  const question = { root_id: 'question', wait_counts: { questions: 1 } };
  const fresh = { root_id: 'new', unread: 1 };
  for (let i = 0; i < 2; i++) {
    assert.equal(choose([later, fresh, question]), 'question');
    assert.equal(choose([later, fresh]), 'new');
    assert.equal(choose([later]), undefined);
    assert.equal(view.canCenter('later'), false);
    assert.equal(view.canCenter('later', true), true);
    Object.assign(position, { aside_revision: 2, below: true, aside_until_ms: 123 });
  }
  Object.assign(position, { aside_revision: 3, below: false });
  assert.equal(choose([later, fresh]), 'later');
});

test('manual archive and wake retire the timer even when a stale read lands later', () => {
  const asleep = { aside_revision: 1, aside: 4, aside_until_ms: 123 };
  const archived = { aside_revision: 2, aside: 4 };
  const awake = { aside_revision: 3, aside: null };
  for (const current of [archived, awake]) {
    assert.equal(laterActs(asleep, current).aside_until_ms, undefined);
    assert.equal(laterActs(current, asleep).aside_until_ms, undefined);
    const local = { through: current.aside, aside_revision: current.aside_revision };
    const feed = { railPlacements: new Map([['root', local]]) };
    const position = { root_id: 'root', at: { messages: 4 }, aside_revision: 1, aside_until_ms: 123 };
    const placed = StackFeed.prototype.railPosition.call(feed, position);
    assert.equal(placed.aside_until_ms, undefined);
    assert.equal(placed.below, current === archived);
  }
  assert.equal(laterActs(asleep, { name: 'Plan' }).aside_until_ms, 123);
});

test('a changed wake deadline repaints an otherwise identical position', () => {
  const position = { root_id: 'root', at: { messages: 1, acts: 1 } };
  const item = { id: 'root', stack_position: { ...position, aside_until_ms: 123 } };
  const view = new TopicViews({ instanceId: 'instance', topicId: 'topic' });
  view.messages.set(item.id, item);
  const learn = until => view.learnPositions([
    { message_id: item.id, stack_position: { ...position, aside_until_ms: until } },
  ]);
  assert.equal(learn(123), false);
  assert.equal(learn(456), true);
  assert.equal(learn(undefined), true);
});
