import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, routeHref } from '../web/topic-navigation.mjs';
import { personTarget, personBadge, personInitials, privatePartner, PersonReads, personAudience, personDay, personNudge } from '../web/person-pages.mjs';

test('A person without a private topic has a read-only URL, distinct from People settings', () => {
  const person = { id: 'maya', name: 'Maya Chen' };
  const route = personTarget(person);
  assert.equal(routeHref(route), '?person=maya');
  assert.deepEqual(parseRoute(new URL('https://fixture.invalid/?person=maya')), route);
  assert.deepEqual(personTarget({ ...person, dm_topic_id: 't-dm' }), { kind: 'topic', id: 't-dm' });
  assert.equal(privatePartner({ workspace_id: 'w1' }, [{ actor_id: 'maya' }], 'viewer'), null);
  assert.equal(privatePartner({ workspace_id: 'w-people' }, [{ actor_id: 'maya' }, { actor_id: 'viewer' }], 'viewer'), 'maya');
});
test('Waiting and New are independent, and initials use the end names', () => {
  assert.deepEqual(personBadge({ new: 3, asks_waiting: 0 }), { pip: true, count: 0 });
  assert.deepEqual(personBadge({ new: 0, asks_waiting: 2 }), { pip: false, count: 2 });
  assert.equal(personInitials({name:'Maya Anne Chen'}), 'MC');
  assert.equal(personInitials({name:'Maya Chen',initials:'M'}), 'M');
});
test('Activity labels protect unnamed recipients and use calendar days', () => {
  assert.equal(personAudience({ audience: 'reader' }), 'to you');
  assert.equal(personAudience({ audience: 'everyone' }), 'everyone');
  assert.equal(personAudience({ audience: 'others', addressees:[{id:'opaque', name:'Jordan Ruiz'}] }), 'to Jordan');
  assert.equal(personAudience({ audience: 'others', addressees:[] }), 'to others');
  assert.equal(personDay(new Date(2026,11,21,23).getTime(), new Date(2026,11,22,1)), 'Yesterday');
});
test('The two waiting directions and activity page separately through empty bounded pages', async () => {
  const calls = [], reads = new PersonReads('maya', async (view, args) => {
    calls.push([view, args]);
    const items = args.cursor === 123 ? [{message_id:'m-a'}] : [];
    return { person_id: 'maya', part: args.part, items, next_cursor: items.length ? null : 123 };
  });
  await reads.load('activity');
  await reads.load('waiting_on_me');
  await reads.load('activity', true);
  assert.deepEqual(calls[2], ['person', { person_id: 'maya', part: 'activity', cursor: 123 }]);
  assert.equal(reads.pages.get('activity').items[0].message_id, 'm-a');
  assert.equal(reads.pages.get('waiting_on_me').next_cursor, 123);
  assert.equal(reads.pages.get('activity').next_cursor, null);
});
test('A late response cannot replace a refreshed page or another person', async () => {
  let release;
  const reads = new PersonReads('maya', () => new Promise(resolve => {release = resolve;}));
  const stale = reads.load('tells'), old = release;
  const fresh = reads.load('tells');
  release({person_id:'maya',part:'tells',items:[],next_cursor:null});
  await fresh;
  old({person_id:'maya',part:'tells',items:[{message_id:'old'}],next_cursor:null});
  await stale;
  assert.deepEqual(reads.pages.get('tells').items, []);
  const wrong = reads.load('activity');
  release({person_id:'other',part:'activity',items:[],next_cursor:null});
  await assert.rejects(wrong);
  assert.equal(reads.pages.has('activity'), false);
});
test('Nudge is a Tell in the original ask thread, with no change to the ask clock', () => {
  const args = personNudge({message_id:'m-q'}, 'maya');
  assert.equal(args.reply_to, 'm-q');
  assert.deepEqual(args.addressees, ['maya']);
  assert.equal(args.intent, 'tell');
  assert.ok(args.body);
});
