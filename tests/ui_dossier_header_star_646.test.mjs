import test from 'node:test';
import assert from 'node:assert/strict';
import { StackFeed } from '../web/stack-feed.mjs';
import { starredDossierMembers } from '../web/stack-order.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
const gate = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; };
function fixture({ loaded = false, starred = false, targets = [], read } = {}) {
  const first = { id: 'first', topic_id: 'topic', acts: { starred, star_revision: 7 }, stack_position: { root_id: 'first' } };
  const reply = { id: 'reply', topic_id: 'topic', acts: { starred: true, star_revision: 3 }, stack_position: { root_id: 'first', starred: starred ? ['first', 'reply'] : ['reply'] } };
  const messages = new Map([['reply', reply], ...(loaded ? [['first', { ...first, acts: { starred: !starred, star_revision: 6 } }]] : [])]);
  const calls = [], reads = [], notices = [], seen = [], jumps = [], doc = miniDocument(), feed = Object.create(StackFeed.prototype);
  const stack = { id: 'reply', dossier: 'first', head: reply, replies: [] };
  Object.assign(feed, { list: doc.createElement('div'), messages: () => messages, instanceId: 'instance', viewer: 'me',
    authority: () => ({ authority_id: 'authority', authority_epoch: 'epoch' }),
    readNamed: async (name, args) => { reads.push([name, args]); return read ? read(first) : { instance_id: 'instance', items: [first] }; },
    headerStars: new Set(), lastStar: new Map(), pending: new Map(), doubts: new Map(), standIns: new Map(), drawn: new Map(), made: new WeakMap(), makes: 0, chain: Promise.resolve(),
    starReadCurrent: () => () => true,
    landStar: (id, root, current) => { assert.equal(current(), true); jumps.push([id, root]); return true; },
    hold: fn => fn(), entryFor: id => ({ dataset: { id } }), arrange() {}, reread: () => notices.push('reread'),
    say: text => notices.push(text), status: text => notices.push(String(text)),
    refreshPositions: async () => { reply.stack_position.starred = ['reply', ...(calls.at(-1)?.args.starred ? ['first'] : [])]; },
    line: () => null, clock: () => 1, starsChanged() {}, redrawn() {}, press: { after: (_, fn) => fn() },
    acted: id => seen.push(id), failed: (_, error) => notices.push(error.message), paintNotice() {},
    commandOf: async envelope => { calls.push(envelope); return { status: 'committed', result: { starred: envelope.args.starred, star_revision: 8 } }; } });
  feed.state.stacks = [stack];
  feed.state.starredMembers = new Map(targets.length ? [['first', { ids: targets }]] : []);
  return { feed, stack, first, reply, messages, calls, reads, notices, seen, jumps };
}
for (const loaded of [false, true]) for (const starred of [false, true]) {
  test(`695 hollow control stars actual first with confirmed revision; loaded=${loaded}, starred=${starred}`, async () => {
    const f = fixture({ loaded, starred }); await f.feed.starDossier(f.stack);
    assert.deepEqual(f.reads, [['topic_messages', { topic_id: 'topic', message_ids: ['first'] }]]);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].kind, 'message.star'); assert.deepEqual(f.calls[0].target, { message_id: 'first' });
    assert.deepEqual(f.calls[0].args, { starred: true }); assert.equal(f.calls[0].expected.star_revision, 7);
    assert.deepEqual(f.seen, [], 'header toggle does not clear visit New marks');
    assert.equal(f.reply.acts.starred, true);
    assert.equal(f.messages.has('first'), loaded, 'named read does not insert a message into page pagination');
  });
}
for (const bad of ['foreign instance', 'wrong id', 'foreign topic', 'moved root', 'missing', 'withheld']) {
  test('646 rejects ' + bad + ' before any command', async () => {
    const f = fixture({ read: first => ({ instance_id: bad === 'foreign instance' ? 'other' : 'instance', items: bad === 'missing' ? [] : [{ ...first,
      ...(bad === 'wrong id' ? { id: 'reply' } : {}), ...(bad === 'foreign topic' ? { topic_id: 'other' } : {}),
      ...(bad === 'moved root' ? { stack_position: { root_id: 'other' } } : {}), ...(bad === 'withheld' ? { withheld: true } : {}) }] }) });
    await f.feed.starDossier(f.stack); assert.deepEqual(f.calls, []); assert.ok(f.notices.length);
  });
}
for (const change of ['visit retired', 'anchor moved']) {
  test('646 late lookup cannot act after ' + change, async () => {
    const wait = gate(), f = fixture({ read: () => wait.promise });
    const pending = f.feed.starDossier(f.stack);
    if (change === 'visit retired') f.feed.gone = true;
    else f.reply.stack_position.root_id = 'elsewhere';
    wait.resolve({ instance_id: 'instance', items: [f.first] }); await pending;
    assert.deepEqual(f.calls, []);
  });
}
test('646 repeated press while lookup or command is pending sends once', async () => {
  const wait = gate(), send = gate(), f = fixture({ read: () => wait.promise });
  f.feed.commandOf = async envelope => { f.calls.push(envelope); return send.promise; };
  const first = f.feed.starDossier(f.stack); await f.feed.starDossier(f.stack);
  assert.equal(f.reads.length, 1);
  wait.resolve({ instance_id: 'instance', items: [f.first] }); await new Promise(resolve => setImmediate(resolve));
  await f.feed.starDossier(f.stack); assert.equal(f.calls.length, 1);
  send.resolve({ status: 'committed', result: { starred: true, star_revision: 8 } }); await first;
  assert.equal(f.feed.headerStars.size, 0);
});
test('646 uncertain star uses existing recovery instead of a new operation', async () => {
  const f = fixture(); f.feed.doubts.set('old-op', { kind: 'message.star', item: f.first });
  await f.feed.starDossier(f.stack); assert.deepEqual(f.reads, []); assert.deepEqual(f.calls, []);
});
test('695 a reply-only star jumps directly to the reply', async () => {
  const f = fixture({ targets: ['reply'] }); await f.feed.starDossier(f.stack);
  assert.deepEqual(f.jumps, [['reply', 'first']]); assert.deepEqual(f.calls, []);
});

test('695 a fresh root read that discovers a reply star blocks a duplicate root star', async () => {
  const f = fixture({ read: first => ({
    instance_id: 'instance', items: [{ ...first, stack_position: { root_id: 'first', starred: ['reply'] } }],
  }) });
  await f.feed.starDossier(f.stack);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.notices, ['reread']);
});

test('695 the canonical root and moved replies follow the dossier reading order', () => {
  const placement = { root_id: 'root', position: [5, 1] };
  const star = (id, seq, edit_placement) => ({ id, seq, edit_placement, acts: { starred: true } });
  const stack = { id: 'root', head: star('root', 5), replies: [
    star('ordinary', 7), star('moved', 10, placement), star('joined', 1),
  ] };
  assert.deepEqual(starredDossierMembers([stack], () => true).get('root')?.ids, ['root', 'joined', 'moved', 'ordinary']);
});

test('695 an older fragment cannot revive an unloaded star absent in the new position', () => {
  const fragment = (id, acts, starred) => ({
    id, dossier: 'root', head: { id, stack_position: { root_id: 'root', at: { acts, messages: 0 }, starred } }, replies: [],
  });
  const newest = fragment('newest', 3, []), older = fragment('older', 2, ['missing']);
  for (const order of [[newest, older], [older, newest]]) {
    assert.equal(starredDossierMembers(order, () => false).size, 0);
  }
});

test('695 an unloaded moved reply is ordered before the later loaded reply', async () => {
  const f = fixture({ targets: ['reply', 'moved'] });
  f.reply.seq = 8;
  f.feed.state.starredMembers.get('first').readOrder = true;
  f.feed.readNamed = async (name, args) => {
    f.reads.push([name, args]);
    return { instance_id: 'instance', items: [{
      id: 'moved', seq: 10, topic_id: 'topic', acts: { starred: true }, stack_position: { root_id: 'first' },
      edit_placement: { root_id: 'first', position: [7, 1] },
    }] };
  };
  await f.feed.starDossier(f.stack);
  assert.deepEqual(f.jumps, [['moved', 'first']]);
  assert.equal(f.feed.nextStar(f.stack, ['reply', 'moved']), 1);
  assert.deepEqual(f.reads, [['topic_messages', { topic_id: 'topic', message_ids: ['moved'] }]]);
});

test('695 a later filled press can take over a pending ordering read', async () => {
  const f = fixture({ targets: ['reply', 'missing'] });
  f.reply.seq = 8;
  f.feed.state.starredMembers.get('first').readOrder = true;
  let serial = 0;
  const reads = [gate(), gate()];
  f.feed.starReadCurrent = () => {
    const mine = ++serial;
    return () => mine === serial;
  };
  f.feed.readNamed = () => reads[serial - 1].promise;
  const first = f.feed.starDossier(f.stack), second = f.feed.starDossier(f.stack);
  const page = { instance_id: 'instance', items: [{
    id: 'missing', seq: 5, topic_id: 'topic', acts: { starred: true }, stack_position: { root_id: 'first' },
  }] };
  reads[1].resolve(page);
  await second;
  reads[0].resolve(page);
  await first;
  assert.deepEqual(f.jumps, [['missing', 'first']]);
});

test('695 the next press uses current membership after a star is removed', async () => {
  const f = fixture({ targets: ['first', 'reply'] }); await f.feed.starDossier(f.stack);
  f.feed.state.starredMembers.set('first', { ids: ['reply'] });
  await f.feed.starDossier(f.stack);
  assert.deepEqual(f.jumps, [['first', 'first'], ['reply', 'first']]); assert.deepEqual(f.calls, []);
});

for (const loaded of [false, true]) test(`695 consecutive presses cycle starred messages without writing; loaded=${loaded}`, async () => {
  const f = fixture({ loaded, targets: ['first', 'reply'] });
  for (let n = 0; n < 3; n++) await f.feed.starDossier(f.stack);
  assert.deepEqual(f.jumps, [['first', 'first'], ['reply', 'first'], ['first', 'first']]);
  assert.deepEqual(f.calls, []);
  assert.equal(f.reply.acts.starred, true);
  assert.equal(f.messages.has('first'), loaded);
});

for (const retired of [false, true]) {
  test('1830 header Star begins before the preview and transfers one timer only to a live write, retired=' + retired, async () => {
    const events = [], wait = gate(), f = fixture({ read: () => wait.promise });
    const timing = { finish: (...args) => events.push(args) };
    f.feed.beginTiming = kind => { events.push(kind); return timing; };
    f.feed.dossierName = () => 'Dossier';
    f.feed.previewStar = () => { events.push('preview'); return reason => events.push(['clear', reason]); };
    let write;
    f.feed.toggleStar = (item, starred, stack, options) => { write = options; events.push('write'); };
    const pending = f.feed.starDossier(f.stack);
    await f.feed.starDossier(f.stack);
    assert.deepEqual(events, ['star', 'preview']);
    f.feed.gone = retired;
    wait.resolve({ instance_id: 'instance', items: [f.first] });
    await pending;
    assert.deepEqual(events, ['star', 'preview', retired ? ['incomplete', 'retired'] : 'write', ['clear', null]]);
    if (retired) assert.equal(write, undefined);
    else {
      assert.equal(write.starTiming, timing);
      assert.equal(write.starAnchor, f.reply.id);
    }
  });
}
