import test from 'node:test';
import assert from 'node:assert/strict';
import { OutcomeFollowing } from '../web/outcome-following.mjs';
import { fallbackWords, questionHandover, waitingQuestions } from '../web/question-handover.mjs';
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
      { actor: 'reader', dimmed, following: { has: () => unfollowed }, act: key => keys.push(key) });
    actions.find(a => a.label === (unfollowed ? 'Follow' : 'Unfollow…')).act();
    assert.equal(actions.some(a => a.label === 'Change who gets questions…'), unfollowed);
    actions.find(a => a.label === (dimmed ? 'Undim' : 'Dim')).act();
    assert.deepEqual(keys, [unfollowed ? 'follow' : 'unfollow', 'dim']);
  }
});

test('the preview prefers the current stand-in, last choice on the team, then coordinator', () => {
  const preview = { instance_id: 'local', workspace_id: 'a', waiting_count: 3, unfollow_revision: 4,
    agents: [{ id: 'c', name: 'Coordinator' }, { id: 'd', name: 'D'.repeat(300) }, { id: 'e', name: 'Eve' }],
    coordinator_id: 'c', last_stand_in: 'd', stand_in: 'e' };
  const show = patch => questionHandover({ ...preview, ...patch }, 'local', 'a');
  assert.equal(show().selected, 'e');
  assert.equal(show({ stand_in: null }).selected, 'd');
  assert.equal(show({ stand_in: 'gone', last_stand_in: 'gone' }).selected, 'c');
  assert.equal(show({ agents: [preview.agents[0]] }).selected, 'c');
  assert.equal(show({ agents: [] }).selected, undefined);
  assert.equal(show().choices[1].name.length, 300);
  assert.throws(() => show({ workspace_id: 'b' }));
  assert.throws(() => show({ waiting_count: -1 }));
  assert.equal(waitingQuestions(3, 'Eve'), '3 questions already wait on you here. Eve will see them.');
  assert.equal(waitingQuestions(1, 'Eve'), '1 question already waits on you here. Eve will see it.');
  assert.equal(waitingQuestions(0, 'Eve'), '');
  const [lead, , agent] = show().choices;
  assert.equal(fallbackWords(agent, lead), 'Questions Eve asks you go to Coordinator.');
  assert.equal(fallbackWords(lead, lead), 'Questions Coordinator asks you itself still reach you.');
  assert.equal(fallbackWords(null, null), '');
});

test('leaving New via another disclosure refreshes topics in previously hidden unfollowed outcomes', () => {
  const rail = Object.create(OutlineRail.prototype);
  const loads = [];
  Object.assign(rail, { filter: 'new', following: { ids: new Set(['hidden']) }, opened: { set() {} },
    isOpen: () => true, paint() {}, reload: dirty => loads.push(dirty) });
  rail.setOpen({ id: 'visible' }, false);
  assert.equal(rail.filter, null);
  assert.equal(loads.length, 1);
  assert.deepEqual([...loads[0]], ['topics']);
  assert.deepEqual([...loads[0].topicWorkspaces], ['hidden']);
});

test('changing who gets questions is a separate fenced write, and Follow omits the agent', async () => {
  const writes = [];
  const { rail } = fixture(async request => { writes.push(request); return { status: 'committed' }; });
  rail.following.accept({ ...snapshot(5, 'b'), stand_ins: { b: 'c', stale: 'd' } }, 'local');
  assert.deepEqual([...rail.following.standIns], [['b', 'c']]);
  const set = OutlineRail.prototype.setUnfollowed.bind(rail);
  await set('b', true, 5, 'c');
  await set('b', true, 5, 'd');
  await set('b', false, 5);
  assert.deepEqual(writes.map(write => write.args), [{ unfollowed: true, stand_in: 'd' }, { unfollowed: false }]);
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

test('an uncovered Ask stays in global waiting, never in New, and clears on a sparse counts update', async () => {
  const following = new OutcomeFollowing();
  following.accept(snapshot(3, 'a'), 'local');
  const row = { ...items[0], light: null, build: { unread: 0, addressed: 0 }, cover_waiting: 0 };
  const rail = { pages: { loaded: new Map([['a', row]]) } };
  const refresh = item => OutlineRail.prototype.loadCounts.call(rail,
    async () => ({ instance_id: 'local', items: [item] }), { bootstrap }, () => true);
  const global = () => following.included([...rail.pages.loaded.values(), items[1]]);
  await refresh({ ...row, uncovered_waiting: 1 });
  assert.deepEqual(totals(global()), { fresh: 3, waiting: 2 });
  assert.deepEqual(elsewhere(global(), 'b'), { fresh: 0, where: 0, waiting: 1 });
  assert.equal(shownUnder('new', row, following), false);
  assert.equal(rail.pages.loaded.get('a').unread, 5);
  await assert.rejects(refresh({ ...row, uncovered_waiting: -1 }));
  await refresh(row);
  assert.deepEqual(totals(global()), { fresh: 3, waiting: 1 });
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
  return { rail, set: value => OutlineRail.prototype.setUnfollowed.call(rail, 'a', value, following.revision) };
}
test('an open Follow menu cannot override another device’s newer stand-in', async () => {
  const writes = [];
  const { rail } = fixture(async request => writes.push(request));
  const choices = outcomeMenuItems({ id: 'b' }, { following: rail.following, actor: 'reader',
    act: (key, revision) => OutlineRail.prototype.setUnfollowed.call(rail, 'b', false, revision) });
  rail.following.accept({ ...snapshot(5, 'b'), stand_ins: { b: 'other' } }, 'local');
  await assert.rejects(choices.find(item => item.key === 'follow').act(), /changed/);
  assert.deepEqual(writes, []);
  assert.deepEqual(rail.loads, [['following']]);
});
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
