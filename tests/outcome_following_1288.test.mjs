import test from 'node:test';
import assert from 'node:assert/strict';
import { OutcomeFollowing } from '../web/outcome-following.mjs';
import { RailMenuCommands } from '../web/rail-menu-commands.mjs';
import { outcomeMenuItems } from '../web/outcome-menu-items.mjs';
import { totals, elsewhere, shownUnder, OutlineRail } from '../web/outline-rail.mjs';
import { outcomeInvalidation } from '../web/outcome-refresh.mjs';
import { recordedInvalidation } from '../web/recorded-refresh.mjs';
import { sidebarInvalidation } from '../web/sidebar-refresh.mjs';

const bootstrap = { actor: 'reader', instance_id: 'local', authority: { authority_id: 'main', authority_epoch: 3 } };
const snapshot = (unfollow_revision, ...outcomes) => ({ instance_id: 'local', outcomes, unfollow_revision });
const items = [{ id: 'a', unread: 5, addressed: 2, wait_counts: { questions: 2, to_accept: 1 } },
  { id: 'b', unread: 3, addressed: 1, wait_counts: { questions: 1, to_accept: 0 } }];

test('Unfollow filters global marks without erasing the directly opened outcome', () => {
  const following = new OutcomeFollowing();
  following.accept(snapshot(1, 'a'), 'local');
  const active = following.included(items);
  assert.deepEqual(totals(active), { fresh: 3, waiting: 1 });
  assert.deepEqual(elsewhere(active, 'b'), { fresh: 0, where: 0, waiting: 0 });
  assert.equal(shownUnder('new', items[0], following), false);
  assert.equal(shownUnder('new', items[1], following), true);
  assert.equal(shownUnder(null, items[0], following), true);
  assert.equal(shownUnder('waiting', items[0], following), true);
  assert.equal(items[0].addressed, 2);
  assert.equal(OutlineRail.prototype.waitingCountFor.call({ following, handles: { topic: { workspace_id: 'a' } } }, active), 1);
  following.accept(snapshot(2), 'local');
  assert.deepEqual(totals(following.included(items)), { fresh: 8, waiting: 4 });
});

test('the same menu offers an explicit action for owners and other readers regardless of Dim or outcome status', () => {
  for (const owner_id of ['reader', 'other']) for (const dimmed of [false, true]) for (const unfollowed of [false, true]) {
    const keys = [];
    const actions = outcomeMenuItems({ id: 'a', owner_id, end: { state: 'archived' } },
      { actor: 'reader', dimmed, unfollowed, act: key => keys.push(key) });
    actions.find(a => a.label === (unfollowed ? 'Follow' : 'Unfollow')).act();
    actions.find(a => a.label === (dimmed ? 'Undim' : 'Dim')).act();
    assert.deepEqual(keys, [unfollowed ? 'follow' : 'unfollow', 'dim']);
  }
});

test('a stale read or malformed response cannot undo a newer choice', () => {
  const following = new OutcomeFollowing();
  assert.deepEqual(following.included(items), []);
  following.accept(snapshot(2, 'b'), 'local');
  following.accept(snapshot(1, 'a'), 'local');
  assert.throws(() => following.accept(snapshot(3), 'another'));
  assert.throws(() => following.accept(snapshot(3, 4), 'local'));
  assert.throws(() => following.accept(snapshot(-1), 'local'));
  assert.deepEqual(following.included(items), [items[0]]);
});

test('the actor change refreshes the preference on topic and outcome pages without refreshing unrelated lists', () => {
  const items = [{ resource_kind: 'unfollowed_outcomes', resource_id: 'reader', version: 3 }];
  const windows = [{ scope: { kind: 'actor', id: 'reader' }, items }];
  assert.deepEqual([...outcomeInvalidation([], items)], ['following']);
  assert.deepEqual([...sidebarInvalidation(windows, {})], ['following']);
  assert.deepEqual([...recordedInvalidation(windows)], []);
});

function fixture(command) {
  const following = new OutcomeFollowing();
  following.accept(snapshot(4, 'b'), 'local');
  const handles = { bootstrap, api: { command } };
  const rail = { following, handles, menus: { commands: new RailMenuCommands() },
    reload: async dirty => { rail.loads.push([...dirty]); return true; }, loads: [] };
  return { rail, set: value => OutlineRail.prototype.setUnfollowed.call(rail, 'a', value) };
}
test('the actor revision fences the explicit choice, conflict rereads without replaying a toggle', async () => {
  const writes = [];
  const { set, rail } = fixture(async request => {
    writes.push(request);
    return { status: 'rejected', recorded: true, error: { code: 'REVISION_CONFLICT' } };
  });
  await assert.rejects(set(true), /changed/i);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].kind, 'outcome.unfollow_set');
  assert.deepEqual(writes[0].target, { workspace_id: 'a' });
  assert.deepEqual(writes[0].args, { unfollowed: true });
  assert.deepEqual(writes[0].expected, { authority: bootstrap.authority, unfollow_revision: 4 });
  assert.deepEqual(rail.loads, [['following']]);
  assert.equal(rail.following.has('a'), false);
});

test('an uncertain write keeps its operation until retry, while a later revision uses a new fence', async () => {
  const writes = [];
  const { set, rail } = fixture(async request => {
    writes.push(request);
    if (writes.length <= 2) throw Error('offline');
    return { status: 'committed', recorded: true };
  });
  await assert.rejects(set(true), /unknown/);
  await assert.rejects(set(true), /unknown/);
  assert.equal(writes[0].operation_id, writes[1].operation_id);
  rail.following.accept(snapshot(5), 'local');
  await set(true);
  assert.notEqual(writes[2].operation_id, writes[1].operation_id);
  assert.equal(writes[2].expected.unfollow_revision, 5);
  assert.deepEqual(rail.loads, [['following']]);
});
