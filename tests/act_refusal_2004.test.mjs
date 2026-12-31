import assert from 'node:assert/strict';
import test from 'node:test';
import { StackFeed } from '../web/stack-feed.mjs';

// Use the real act queue and refuse each command independently. Deliver the
// resulting acts reads by hand, including one begun between two refusals.
function fixture({ conflictOnSecond = false } = {}) {
  const commands = [], refreshes = [], paints = [];
  let line;
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    instanceId: 'fixture', authority: () => ({}), messages: () => new Map(), dossierName: id => id === 'ride' ? 'Ride' : 'Walk',
    clock: Date.now, made: new Map(), makes: 0, pending: new Map(), settled() {},
    chain: Promise.resolve(), notices: new Map(), noticeShown: '', reads: 0,
    commandOf: async envelope => {
      commands.push(envelope);
      return { status: 'rejected', recorded: true, operation_id: envelope.operation_id,
        error: conflictOnSecond && commands.length === 2 ? { code: 'REVISION_CONFLICT' }
          : { code: 'INVALID_NAME', message: 'Choose a shorter name' } };
    },
    reread: () => refreshes.push(feed.reading('acts')),
    line: () => line,
    status(words) {
      paints.push(words);
      line = words ? { textContent: words } : undefined;
    },
  });
  const submit = (name, id = 'root') => assert.rejects(
    feed.act('stack.name', { id }, { name }, [], { quiet: true }),
    error => error.receipt?.status === 'rejected');
  return { feed, submit, commands, refreshes, paints, dismiss() { line = undefined; } };
}

const refusal = () => 'Renaming “Walk” was not saved: Choose a shorter name. The card shows what Theseus holds.';

for (const second of ['Lake', 'Forest']) {
  test(`rename refusal for Lake then ${second} keeps each operation until its own refresh`, async () => {
    const { feed, submit, commands, refreshes, paints } = fixture();
    const stale = feed.reading('acts');
    await submit('Lake');
    await submit(second);
    const ids = commands.map(c => c.operation_id);
    assert.deepEqual(commands.map(c => c.args.name), ['Lake', second]);
    assert.equal(new Set(ids).size, 2);
    assert.equal(refreshes.length, 2);
    stale();
    assert.deepEqual([...feed.notices.keys()], ids);
    const first = refusal(), last = refusal();
    assert.deepEqual(paints, [first, first + ' ' + last]);
    refreshes[0]();
    assert.deepEqual([...feed.notices.keys()], [ids[1]]);
    assert.equal(feed.line().textContent, last);
    refreshes[1]();
    assert.equal(feed.notices.size, 0);
    assert.equal(feed.line(), undefined);
    await submit(second);
    assert.equal(feed.line().textContent, last);
  });
}

test('a different reason for refusing the same rename remains visible', async () => {
  const { feed, submit, refreshes } = fixture({ conflictOnSecond: true });
  await submit('Lake');
  await submit('Lake');
  const conflict = 'Renaming “Walk” was not saved: it changed on another tab or device. The card shows what Theseus holds.';
  assert.equal(feed.line().textContent, refusal() + ' ' + conflict);
  refreshes[0]();
  assert.equal(feed.line().textContent, conflict);
  refreshes[1]();
  assert.equal(feed.line(), undefined);
});

test('settling an earlier refusal does not restore a dismissed notice', async () => {
  const { submit, refreshes, paints, dismiss } = fixture();
  await submit('Lake');
  await submit('Lake');
  dismiss();
  refreshes[0]();
  refreshes[1]();
  assert.deepEqual(paints, [refusal(), refusal() + ' ' + refusal()]);
});

test('equal titles keep separate operations until the last refusal clears', async () => {
  const { feed, submit, commands, refreshes } = fixture();
  await submit('Lake');
  await submit('Lake', 'other-root');
  assert.deepEqual(commands.map(command => command.target.message_id), ['root', 'other-root']);
  assert.equal(feed.notices.size, 2);
  assert.equal(feed.line().textContent, refusal() + ' ' + refusal());
  refreshes[0]();
  assert.deepEqual([...feed.notices.keys()], [commands[1].operation_id]);
  assert.equal(feed.line().textContent, refusal());
  refreshes[1]();
  assert.equal(feed.line(), undefined);
});

test('different titles and unrelated actions keep their own sentences', async () => {
  const { feed, submit } = fixture();
  await submit('Lake');
  await submit('Lake', 'ride');
  const walk = refusal(), ride = walk.replace('Walk', 'Ride');
  feed.answered('other-act', walk, 'marks');
  assert.equal(feed.line().textContent, [walk, ride, walk].join(' '));
});
