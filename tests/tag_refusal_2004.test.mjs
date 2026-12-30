import assert from 'node:assert/strict';
import test from 'node:test';
import { StackFeed } from '../web/stack-feed.mjs';

// Use the real tag queue and refuse each command independently. Deliver the
// resulting acts reads by hand, including one begun between two refusals.
function fixture({ conflictOnSecond = false } = {}) {
  const commands = [], refreshes = [], paints = [];
  let line;
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    instanceId: 'fixture', authority: () => ({}), messages: () => new Map(), dossierName: id => id === 'ride' ? 'Ride' : 'Walk',
    chain: Promise.resolve(), notices: new Map(), noticeShown: '', reads: 0,
    commandOf: async envelope => {
      commands.push(envelope);
      return { status: 'rejected', recorded: true, operation_id: envelope.operation_id,
        error: conflictOnSecond && commands.length === 2 ? { code: 'REVISION_CONFLICT' }
          : { code: 'TAG_IS_A_PLACE', message: 'Choose a tag name that is not a place' } };
    },
    reread: () => refreshes.push(feed.reading('acts')),
    line: () => line,
    status(words) {
      paints.push(words);
      line = words ? { textContent: words } : undefined;
    },
  });
  const submit = (name, id = 'root') => new Promise((resolve, reject) => {
    feed.tagDossier({ id }, { name, tag_revision: 0 }, true, {
      committed: () => reject(Error('Reserved tag committed')),
      pending: () => reject(Error('Refusal treated as pending')),
      refused: error => error.receipt?.status === 'rejected' ? resolve() : reject(error),
    });
  });
  return { feed, submit, commands, refreshes, paints, dismiss() { line = undefined; } };
}

const refusal = name => `Adding “${name}” to “Walk” was not saved: Choose a tag name that is not a place. The card shows what Theseus holds.`;

for (const second of ['ſtar', 'ſtarred']) {
  test(`tag refusal for ſtar then ${second} keeps each operation until its own refresh`, async () => {
    const { feed, submit, commands, refreshes, paints } = fixture();
    const stale = feed.reading('acts');
    await submit('ſtar');
    await submit(second);
    const ids = commands.map(c => c.operation_id);
    assert.deepEqual(commands.map(c => c.args.name), ['ſtar', second]);
    assert.equal(new Set(ids).size, 2);
    assert.equal(refreshes.length, 2);
    stale();
    assert.deepEqual([...feed.notices.keys()], ids);
    const first = refusal('ſtar'), last = refusal(second);
    assert.deepEqual(paints, first === last ? [first] : [first, first + ' ' + last]);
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

test('a different reason for refusing the same tag remains visible', async () => {
  const { feed, submit, refreshes } = fixture({ conflictOnSecond: true });
  await submit('ſtar');
  await submit('ſtar');
  const conflict = 'Adding “ſtar” to “Walk” was not saved: it changed on another tab or device. The card shows what Theseus holds.';
  assert.equal(feed.line().textContent, refusal('ſtar') + ' ' + conflict);
  refreshes[0]();
  assert.equal(feed.line().textContent, conflict);
  refreshes[1]();
  assert.equal(feed.line(), undefined);
});

test('settling an earlier refusal does not restore a dismissed notice', async () => {
  const { submit, refreshes, paints, dismiss } = fixture();
  await submit('ſtar');
  await submit('ſtar');
  dismiss();
  refreshes[0]();
  refreshes[1]();
  assert.deepEqual(paints, [refusal('ſtar')]);
});

test('equal titles share one tag sentence until the last matching refusal clears', async () => {
  const { feed, submit, commands, refreshes } = fixture();
  await submit('ſtar');
  await submit('ſtar', 'other-root');
  assert.deepEqual(commands.map(command => command.target.message_id), ['root', 'other-root']);
  assert.equal(feed.notices.size, 2);
  assert.equal(feed.line().textContent, refusal('ſtar'));
  refreshes[0]();
  assert.deepEqual([...feed.notices.keys()], [commands[1].operation_id]);
  assert.equal(feed.line().textContent, refusal('ſtar'));
  refreshes[1]();
  assert.equal(feed.line(), undefined);
});

test('different titles and unrelated actions keep their own sentences', async () => {
  const { feed, submit } = fixture();
  await submit('ſtar');
  await submit('ſtar', 'ride');
  const walk = refusal('ſtar'), ride = walk.replace('Walk', 'Ride');
  feed.answered('other-act', walk, 'marks');
  assert.equal(feed.line().textContent, [walk, ride, walk].join(' '));
});
