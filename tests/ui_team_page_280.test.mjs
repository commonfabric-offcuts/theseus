import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeHref, parseRoute } from '../web/topic-navigation.mjs';
import { replyLine } from '../web/replies.mjs';
import { rememberActorHistory } from '../web/retired-actors.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { TopicAgentRoster } from '../web/topic-agent-roster.mjs';


process.env.TZ = 'UTC';
const { TeamPage, followTeamCommits, teamFilterRows, teamOrder, teamStatus, teamSummary } = await import('../web/team-page.mjs');
const ms = text => Date.parse(`2026-11-${text}:00Z`);
const now = ms('26T08:23');

test('the Team URL round trips without reusing the outcome route', () => {
  const route = {kind:'team', id:'design-room'};
  assert.equal(routeHref(route), '?team=design-room');
  assert.deepEqual(parseRoute(new URL('http://fixture/' + routeHref(route))), route);
});

test('the Team header counts agents and visible managed seats', () => {
  assert.equal(teamSummary({owner_id:'owner', hosted_seats:{in_use:4,limit:8}, items:[
    {actor_id:'owner', kind:'person', name:'Tony'}, {actor_id:'one',kind:'hosted'}, {actor_id:'two',kind:'mac'},
  ]}), '2 agents and Tony · 4 of 8 hosted seats in use');
});

test('Team shows the owner first, then sorts cards by the displayed name', () => {
  const items = [{ actor_id:'a', name:'Zebra' }, { actor_id:'owner', name:'Tony' }, { actor_id:'z', name:'alpha' }];
  assert.deepEqual(teamOrder(items, 'owner').map(row => row.actor_id), ['owner', 'z', 'a']);
  assert.equal(items[0].actor_id, 'a');
});

test('the hosted cards retain the approved working, waiting, idle and stale words', () => {
  assert.equal(teamStatus({kind:'hosted', now:{state:'working',since_ms:ms('26T08:20'),item_number:230}}, now).main,
    'Building item 230 · since 8:20 AM');
  assert.equal(teamStatus({kind:'hosted', now:{state:'working',since_ms:ms('26T08:20')},
    holds:{pieces:{count:1}}}, now).main, 'Working · since 8:20 AM');
  assert.equal(teamStatus({kind:'hosted', holds:{asks:{count:1,oldest_ms:ms('26T08:20')}}}, now).main,
    'Waiting: 1 ask · oldest 3 min');
  assert.equal(teamStatus({kind:'hosted', now:{state:'idle',since_ms:ms('26T07:52')}}, now).main,
    'Idle · since 7:52 AM');
  assert.equal(teamStatus({kind:'hosted', now:{state:'idle',since_ms:ms('25T07:52')}}, now).main,
    'Idle · since yesterday at 7:52 AM');
  assert.deepEqual(teamStatus({kind:'hosted', stale:true, now:{state:'idle',since_ms:ms('26T07:52')},
    holds:{deliveries:{count:64,oldest_ms:ms('26T08:20')}}}, now),
    {tone:'stale', main:'64 waiting since Nov 26', detail:'Last visible turn Nov 26'});
});

test('stale can have no readable turn time', () => {
  assert.deepEqual(teamStatus({ kind: 'hosted', stale: true, now: null,
    holds: { deliveries: { count: 1, oldest_ms: ms('26T08:20') } } }, now),
  { tone: 'stale', main: '1 waiting since Nov 26', detail: 'Turn time unavailable' });
});

test('a Mac card gives its last write without claiming a working turn', () => {
  assert.deepEqual(teamStatus({kind:'mac',now:{state:'working',since_ms:now},
    last_recorded_act:{recorded_ms:ms('26T08:21')}}, now),
    {tone:'idle',main:'Last wrote 2 min ago',detail:'Theseus sees only what it posts'});
  assert.equal(teamStatus({kind:'mac'}, now).main, 'No recorded writes yet');
  assert.equal(teamStatus({kind:'mac', stale:true}, now).tone, 'stale');
});

test('Team filters keep pending and ended hosted seats out of the Mac roster', () => {
  const rows = [
    {kind:'hosted', seat_state:'pending'}, {kind:'person'}, {kind:'mac'},
    {kind:'hosted', seat_state:'ended'}, {kind:'hosted', seat_state:null},
  ];
  assert.deepEqual(teamFilterRows(rows, 'everyone'), rows);
  assert.deepEqual(teamFilterRows(rows, 'hosted'), [rows[0], rows[3], rows[4]]);
  assert.deepEqual(teamFilterRows(rows, 'mac'), [rows[2]]);
});

test('the Retired filter keeps the old identity separate from its replacement', () => {
  const historic = {actor_id: 'scribe', name: 'Scribe', retired: true};
  const replacement = {actor_id: 'scribe-2', name: 'Scribe', kind: 'hosted'};
  assert.deepEqual(teamFilterRows([historic, replacement], 'everyone'), [replacement]);
  assert.deepEqual(teamFilterRows([historic, replacement], 'retired'), [historic]);
});

test('returning to This team refreshes Retired only when its cached roster is stale', async () => {
  const doc = miniDocument();
  const host = Object.assign(doc.byId('team'), { ownerDocument: doc });
  const retiredReads = [];
  let revision = '1/0';
  const team = new TeamPage({ host, workspace: 'w1', read: async (view, args) => {
    if (view === 'workspace_team') return {
      workspace_id: 'w1', items: [], workspace_revision: 1, retired_revision: revision,
      hosted_seats: { in_use: 0, limit: 8 },
    };
    if (view === 'actors') return { items: [], next_cursor: null };
    assert.equal(view, 'workspace_retired');
    retiredReads.push(args);
    const actors = revision === '1/0' ? ['formerly-retired'] : ['formerly-retired', 'newly-retired'];
    return { workspace_id: 'w1', retired_revision: revision, next_cursor: null,
      items: actors.map(actor_id => ({ actor_id, retired: true })) };
  } });
  team.grid.contains = team.additions.grid.contains = () => false;
  const visible = () => team.grid.children.map(card => card.dataset.teamActor);

  assert.equal(await team.load(), true);
  const retired = team.filterButtons.find(button => button.textContent === 'Retired');
  retired.listeners.click();
  await Promise.resolve();
  assert.deepEqual(visible(), ['formerly-retired']);

  team.allAgents.onclick();
  revision = '2/0';
  assert.equal(await team.load(), true);
  assert.equal(retiredReads.length, 1, 'an All agents refresh leaves the Retired roster alone');
  team.thisTeam.onclick();
  await Promise.resolve();
  assert.deepEqual(visible(), ['formerly-retired', 'newly-retired']);
  assert.deepEqual(retiredReads, [{ workspace_id: 'w1' }, { workspace_id: 'w1' }]);

  team.allAgents.onclick();
  team.thisTeam.onclick();
  assert.equal(retiredReads.length, 2, 'an unchanged revision keeps its cached roster');
});

function refreshFixture(load = () => true, probe) {
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const listeners = new Set(), jobs = new Map(), starts = [];
  let time = 0, serial = 0;
  const timers = {
    setTimeout(callback, delay) {
      jobs.set(++serial, { callback, at: time + delay });
      return serial;
    },
    clearTimeout(id) { jobs.delete(id); },
  };
  const live = { listen(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  } };
  const follower = followTeamCommits({ doc, live, probe, timers, now: () => time, load: topics => {
    starts.push(time);
    return load(topics);
  } });
  return {
    ...follower, starts,
    commit(fields = {}) {
      for (const listener of listeners) listener({ kind: 'commit', contentChanged: false, readingChanged: false, ...fields });
    },
    show(visibilityState) {
      doc.visibilityState = visibilityState;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
    async advance(to) {
      for (const [id, job] of jobs) {
        if (job.at > to) continue;
        time = job.at;
        jobs.delete(id);
        job.callback();
        await Promise.resolve();
      }
      time = to;
    },
  };
}

test('Team coalesces 55 commit notices into five-second refreshes of the visible tab', async () => {
  const team = refreshFixture();
  await team.refresh();
  const commits = Array.from({ length: 55 }, (_, index) => 10 + Math.floor(index * 60000 / 55));
  for (const at of commits) {
    await team.advance(at);
    team.commit();
  }
  await team.advance(60000);
  assert.deepEqual(team.starts, Array.from({ length: 13 }, (_, index) => index * 5000));
  for (const at of commits) {
    assert.ok(team.starts.some(start => at <= start && start - at <= 5000));
  }
});

test('Team cancels hidden refreshes and rereads once after returning to the tab', async () => {
  const team = refreshFixture();
  await team.refresh();
  await team.advance(1000);
  team.commit();
  team.show('hidden');
  assert.equal(await team.refresh(), false);
  await team.advance(10000);
  team.commit();
  assert.deepEqual(team.starts, [0]);
  team.show('visible');
  await team.advance(11000);
  assert.deepEqual(team.starts, [0, 10000]);
  team.commit();
  team.dispose();
  await team.advance(22000);
  assert.deepEqual(team.starts, [0, 10000]);
});

test('a commit during a Team read queues one follow-up after the read and the cap', async () => {
  let finish;
  const firstRead = new Promise(resolve => { finish = resolve; });
  const team = refreshFixture(() => firstRead);
  const first = team.refresh();
  await team.advance(1000);
  team.commit();
  team.commit();
  await team.advance(6000);
  assert.deepEqual(team.starts, [0]);
  finish(true);
  await first;
  await team.advance(12000);
  assert.deepEqual(team.starts, [0, 11000]);
});

test('only relevant settled commits reload Team and repeated commit numbers are covered once', async () => {
  const reloads = [];
  let relevant = false;
  let probes = 0;
  const team = refreshFixture(topics => { reloads.push(topics); return true; }, async () => {
    probes++;
    return { changed: relevant, topics: relevant ? ['t2'] : [] };
  });
  await team.refresh();
  for (let seq = 1; seq <= 50; seq++) {
    await team.advance(seq * 100);
    team.commit({ seq, contentChanged: true });
  }
  await team.advance(5500);
  assert.deepEqual(reloads, [null]);
  assert.equal(probes, 1);
  relevant = true;
  team.commit({ seq: 51, contentChanged: true });
  team.commit({ seq: 51, contentChanged: true });
  await team.advance(11000);
  assert.deepEqual(reloads, [null, ['t2']]);
  team.commit({ seq: 51, contentChanged: true });
  await team.advance(20000);
  assert.equal(probes, 2);
});

test('a completed Team action can refresh immediately and resets the commit interval', async () => {
  const team = refreshFixture();
  await team.refresh();
  await team.advance(1000);
  team.commit();
  await team.advance(1250);
  await team.afterAction();
  assert.deepEqual(team.starts, [0, 1250]);
  await team.advance(1500);
  team.commit();
  await team.advance(6249);
  assert.deepEqual(team.starts, [0, 1250]);
  await team.advance(6250);
  assert.deepEqual(team.starts, [0, 1250, 6250]);
});

test('a Team action finishing while hidden waits for visibility to return', async () => {
  const team = refreshFixture();
  await team.refresh();
  team.show('hidden');
  assert.equal(await team.afterAction(), false);
  await team.advance(6000);
  assert.deepEqual(team.starts, [0]);
  team.show('visible');
  assert.deepEqual(team.starts, [0, 6000]);
});

test('historical labels preserve exact reply identity across a stale author repaint', () => {
  const history = {actor_id: 'scribe', name: 'Scribe', retired: true, revision: 1};
  const item = {reply_to: 'm-old', reply_to_author: 'scribe', reply_to_author_history: history, reply_to_excerpt: 'First draft'};
  const authorHistory = new Map();
  rememberActorHistory(authorHistory, item);
  rememberActorHistory(authorHistory, {author_id: 'scribe', author_history: null});
  assert.equal(replyLine(item, {authorHistory}), 'Replying to Scribe (retired): First draft');
  assert.equal(item.reply_to, 'm-old');
  authorHistory.set('scribe', {...history, retired: false, revision: 2});
  rememberActorHistory(authorHistory, item);
  assert.equal(replyLine(item, {authorHistory}), 'Replying to Scribe: First draft');
  rememberActorHistory(authorHistory, {...item, reply_to_author_history: {...history, revision: 3}});
  assert.equal(replyLine(item, {authorHistory}), 'Replying to Scribe (retired): First draft');
});

test('the creation receipt supplies a full topic card while the Team snapshot catches up', () => {
  const member = { actor_id: 'new-agent', kind: 'agent', name: 'New agent', enabled: true };
  const roster = Object.assign(Object.create(TopicAgentRoster.prototype), {
    state: () => ({ people: [member] }),
    page: {
      workspace: 'w1',
      draft: { creation: { record: { receipts: { agent: { result: {
        workspace_id: 'w1', agent: { id: member.actor_id, name: member.name },
        seat: { state: 'pending' },
      } } } } } },
    },
  });
  assert.deepEqual(roster.rows([]), [{ ...member, kind: 'hosted', seat_state: 'pending' }]);
  const canonical = { ...member, kind: 'hosted', seat_state: 'ready' };
  assert.deepEqual(roster.rows([canonical]), [canonical]);
  assert.deepEqual(roster.rows([]), [{ ...member, topicOnly: true }]);
});
