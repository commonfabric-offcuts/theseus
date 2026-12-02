import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeHref, parseRoute } from '../web/topic-navigation.mjs';
import { replyLine } from '../web/replies.mjs';
import { rememberActorHistory } from '../web/retired-actors.mjs';

process.env.TZ = 'UTC';
const { teamFilterRows, teamOrder, teamStatus, teamSummary } = await import('../web/team-page.mjs');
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
  assert.equal(replyLine(item, {authorHistory}), 'Replying to scribe: First draft');
  rememberActorHistory(authorHistory, {...item, reply_to_author_history: {...history, revision: 3}});
  assert.equal(replyLine(item, {authorHistory}), 'Replying to Scribe (retired): First draft');
});
