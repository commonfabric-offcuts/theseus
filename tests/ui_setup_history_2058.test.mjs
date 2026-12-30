import assert from 'node:assert/strict';
import test from 'node:test';
import { Places } from '../web/in-place-navigation.mjs';
import { AgentSetupHistory } from '../web/team-page.mjs';

function visit() {
  const history = {
    state: { aimPlace: 7, other: 'kept' }, writes: 0,
    replaceState(value, title, url) {
      assert.equal(url, undefined);
      this.writes++;
      this.state = structuredClone(value);
    },
    pushState(value) { this.state = structuredClone(value); },
  };
  const route = { kind: 'topic', id: 'garden', view: 'agents' };
  const shell = { win: { history }, places: new Places(history), route: () => route };
  const bootstrap = { actor: 'reader', instance_id: 'orchard' };
  const current = { mounted: true, untouched: true };
  const entry = () => new AgentSetupHistory(shell, bootstrap, route.id, () => current.mounted);
  const opens = [], reads = [];
  const access = { workspace_id: 'w1', actor_id: 'a', can_edit_setup: true, items: [] };
  const member = { kind: 'mac', actor_id: 'a', enabled: true, prompt: 'private text' };
  const page = {
    workspace: 'w1', answer: { items: [member] },
    buttons: new Map([['a', new Map([['more', { isConnected: true }]])]]),
    cards: { mounts: new Map([['a', { openSetup(first) {
      assert.equal(first, access);
      return { actor: 'a' };
    } }]]) },
    async read(name, args) { reads.push([name, args]); return access; },
    focusAgent(actor) { opens.push(['card', actor]); return true; },
  };
  const restore = (back = entry()) => back.restore(page, row => opens.push(['day', row.actor_id]), () => current.untouched);
  return { entry, history, shell, bootstrap, route, current, member, page, access, reads, opens, restore };
}

test('2058 gear changes replace only the current Agents choice, even with two cards and a day open', () => {
  const { entry, history, shell } = visit(), pane = entry();
  pane.card('a', true);
  pane.card('b', true);
  assert.deepEqual(history.state, { aimPlace: 7, other: 'kept',
    aimSetup: { actor: 'b', day: false, topic: 'garden', viewer: 'reader', instance: 'orchard' } });
  pane.showDay();
  assert.equal(history.state.aimSetup, undefined);
  pane.showDay('a');
  pane.card('b', false);
  assert.equal(history.state.aimSetup.day, true);
  pane.showDay();
  assert.equal(history.state.aimSetup, undefined);
  pane.showRoster();
  assert.equal(history.state.aimSetup.actor, 'a');
  pane.card('a', false);
  assert.deepEqual(history.state, { aimPlace: 7, other: 'kept' });
  assert.equal(shell.places.index, 7);
});

test('2058 targeting a tile cancels a pending return but preserves an open card', async () => {
  const f = visit();
  f.entry().showDay('a');
  const returning = f.entry();
  returning.targetRoster();
  assert.equal(f.history.state.aimSetup, undefined);
  await f.restore();
  assert.deepEqual(f.opens, []);
  returning.card('a', true);
  returning.targetRoster();
  assert.equal(f.history.state.aimSetup.actor, 'a');
});

for (const day of [false, true]) {
  test('2058 two Back and Forward traversals restore ' + (day ? 'the individual Setup' : 'the roster Setup'), async () => {
    const { entry, shell, history, restore, reads, opens } = visit();
    if (day) entry().showDay('a');
    else entry().card('a', true);
    const agents = history.state;
    shell.places.push('?topic=garden');
    const feed = history.state;
    assert.deepEqual(feed, { aimPlace: 8 });
    for (let i = 0; i < 2; i++) {
      shell.places.popped(history.state = agents);
      const opened = await restore();
      if (!day) assert.equal(opened.actor, 'a');
      shell.places.popped(history.state = feed);
      await restore();
    }
    assert.deepEqual(reads, Array(2).fill(['workspace_team_agent_setup', { workspace_id: 'w1', actor_id: 'a', limit: 12 }]));
    assert.deepEqual(opens, Array(2).fill(day ? ['day', 'a'] : ['card', 'a']));
    assert.equal(history.writes, 1);
  });
}

for (const [reason, change] of Object.entries({
  missing: f => { f.page.answer.items = []; },
  'removed from topic': f => { f.page.buttons.clear(); },
  disabled: f => { f.member.enabled = false; },
  retired: f => { f.member.retired = true; },
  person: f => { f.member.kind = 'person'; },
  ending: f => { f.member.seat_state = 'ending'; },
  ended: f => { f.member.seat_state = 'ended'; },
  viewer: f => { f.bootstrap.actor = 'other'; },
  instance: f => { f.bootstrap.instance_id = 'other'; },
  topic: f => { f.route.id = 'other'; },
  malformed: f => { f.history.state.aimSetup.day = 'true'; },
  unavailable: f => { f.page.read = async () => { throw Error('unavailable'); }; },
  denied: f => { f.access.can_edit_setup = false; },
  incomplete: f => { delete f.access.items; },
  mismatch: f => { f.access.actor_id = 'b'; },
  workspace: f => { f.access.workspace_id = 'w2'; },
})) {
  test('2058 falls back to the roster and forgets a stale Setup on ' + reason, async () => {
    const f = visit();
    f.entry().showDay('a');
    change(f);
    await f.restore();
    assert.deepEqual(f.opens, []);
    assert.deepEqual(f.history.state, { aimPlace: 7, other: 'kept' });
    if (!['denied', 'incomplete', 'mismatch', 'workspace'].includes(reason)) assert.deepEqual(f.reads, []);
  });
}

for (const [reason, change] of Object.entries({
  'a different card': (f, pane) => pane.card('b', true),
  'a roster tile without a gear click': (f, pane) => pane.targetRoster(),
  'an explicit close': (f, pane) => { pane.card('a', true); pane.card('a', false); },
  'a new agent request': f => { f.current.untouched = false; },
  'agent creation': f => { f.page.draft = {}; },
  'another place': f => f.shell.places.push('?topic=garden'),
  'another tab': f => { delete f.route.view; },
  'a refused pop': f => { f.shell.restoringHistory = true; },
  disposal: f => { f.current.mounted = false; },
})) {
  test('2058 a late access read cannot overrule ' + reason, async () => {
    const f = visit();
    f.entry().showDay('a');
    const pane = f.entry();
    let finish;
    f.page.read = () => new Promise(resolve => { finish = resolve; });
    const opening = f.restore(pane);
    change(f, pane);
    const before = structuredClone(f.history.state);
    finish(f.access);
    await opening;
    assert.deepEqual(f.opens, []);
    assert.deepEqual(f.history.state, before);
  });
}

test('2058 an individual page waiting for its module yields to a new card or a missing agent', async () => {
  for (const change of ['card', 'agent', 'tile']) {
    const f = visit();
    f.entry().showDay('a');
    const returning = f.entry();
    let still;
    await returning.restore(f.page, (member, current, first) => {
      assert.equal(member, f.member);
      assert.equal(first, f.access);
      still = current;
    }, () => true);
    assert.equal(still(), true);
    if (change === 'card') returning.card('b', true);
    else if (change === 'tile') returning.targetRoster();
    else f.page.answer.items = [];
    assert.equal(still(), false);
  }
});

test('2058 an agent removed during the day import cannot reappear on a later Back', async () => {
  for (const choice of ['none', 'new card', 'another entry']) {
    const f = visit(), returning = f.entry();
    f.entry().showDay('a');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let started;
    const loading = new Promise(resolve => { started = resolve; });
    const result = returning.restore(f.page, async (member, current) => {
      started();
      await gate;
      assert.equal(current(), false);
    }, () => true);
    await loading;
    f.page.answer.items = [];
    if (choice === 'new card') returning.card('b', true);
    if (choice === 'another entry') {
      f.shell.places.push('?topic=garden&view=agents');
      f.entry().showDay('b');
    }
    const previous = structuredClone(f.history.state);
    release();
    await result;
    if (choice !== 'none') {
      assert.deepEqual(f.history.state, previous);
      continue;
    }
    assert.equal(f.history.state.aimSetup, undefined);
    f.page.answer.items = [f.member];
    await f.restore();
    assert.deepEqual(f.opens, []);
  }
});
