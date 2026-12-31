import assert from 'node:assert/strict';
import test from 'node:test';
import { journalEnvironment } from './fixtures/item_721_idb.mjs';
import { Editor } from '../web/editor.mjs';
import { openJournal } from '../web/journal.mjs';

const turn = () => new Promise(resolve => setImmediate(resolve));
const scope = { instanceId: 'i1', actor: 'reader', topicId: 't1' };
const initial = { id: 'draft', revision: 1, generation: 'cycle', reply_through: 7 };

function setup(t) {
  const { rows, transactions } = journalEnvironment(t);
  const tab = async (win = new EventTarget(), actor = scope.actor) => {
    const journal = await openJournal({ ...scope, actor, win });
    t.after(() => journal.close());
    return journal;
  };
  const editor = new Editor({ ...scope, kind: 'reply', sourceRef: { kind: 'topic', id: 't1' } }, initial);
  const edit = body => {
    editor.edit({ body });
    return { ...editor.snapshot(), activeAuthority: { authority_id: 'a', authority_epoch: 'e' }, attempts: [] };
  };
  const win = new EventTarget();
  win.sessionStorage = sessionStorage;
  return { tab, rows, transactions, key: editor.key, win, edit };
}

test('2221 hidden tab commits the newest queued edit now and releases the lock, preserving another tab', async t => {
  const { tab, rows, transactions, key, win, edit } = setup(t);
  const other = await tab(), here = await tab(win);
  await other.save(edit('Second window'));
  await here.save(edit('First window'));
  const queued = here.save(edit('First window!'), undefined, undefined, here);
  const last = here.save(edit('First window.'), undefined, undefined, here);
  assert.equal(queued, last);
  const prior = transactions.length;
  win.dispatchEvent(new Event('pagehide'));
  assert.equal(transactions.length, prior + 1, 'no async read or queue turn before handing off the last write');
  assert.equal(transactions.at(-1).options.durability, 'strict');
  assert.equal(transactions.at(-1).reads, 0);
  assert.equal(transactions.at(-1).commits, 1);
  await assert.rejects(last, /closed/);
  await turn();
  assert.equal((await navigator.locks.query()).held.length, 1);
  const fresh = await tab();
  assert.equal(await fresh.resumeUnsaved(key, { ...initial, reply_through: 8 }), null);
  const taken = await fresh.resumeUnsaved(key, initial);
  assert.equal(taken.snapshot.draft.body, 'First window.');
  assert.equal((await other.own(key)).snapshot.draft.body, 'Second window');
  assert.deepEqual((await fresh.candidates(key)).items, []);
  await fresh.save({ ...taken.snapshot, ackVersion: taken.snapshot.localVersion });
  fresh.close();
  await turn();
  win.dispatchEvent(new Event('pagehide'));
  assert.equal(await (await tab()).resumeUnsaved(key, initial), null, 'no stale draft after acknowledgement');
  assert.equal([...rows.values()].filter(row => row.row).length, 0);
});

test('2221 exact writer handoff takes the last edit while a transaction is in flight and keeps text out of session storage', async t => {
  const { tab, key, win, edit } = setup(t);
  const here = await tab(win);
  here.keepForTopicSwitch();
  const old = edit('Saved prefix');
  await here.save({ ...old, ackVersion: old.localVersion });
  const latest = edit('Saved prefix.');
  const writing = here.saveLatest(key, () => latest, () => true, undefined, undefined, here);
  await Promise.resolve();
  await Promise.resolve();
  win.dispatchEvent(new Event('pagehide'));
  await Promise.allSettled([writing]);
  await turn();
  assert.equal(sessionStorage.getItem('aim-next-return-writing:' + JSON.stringify(['i1', 'reader', 't1'])), here.writerId);
  await assert.rejects((await tab(win, 'someone-else')).own(key), /actor/);
  const back = await tab(win);
  assert.equal(back.writerId, here.writerId);
  const row = await back.own(key);
  assert.equal(row.snapshot.draft.body, 'Saved prefix.');
  assert.equal((await back.own(key)).stamp, row.stamp);
  assert.equal(await (await tab()).resumeUnsaved(key, initial), null);
});

test('2221 an acknowledged, replaced or non-plain editor cannot leave an autosave behind', async t => {
  const { tab, rows, transactions, key, edit } = setup(t);
  for (const reason of ['ack', 'replaced', 'prepared', 'attachment', 'conflict', 'authority', 'closed']) {
    const win = new EventTarget(), here = await tab(win);
    const snapshot = edit(reason);
    if (reason === 'prepared') snapshot.submissions.push({ status: 'prepared' });
    if (reason === 'attachment') snapshot.draft.attachments.push({ id: 'file' });
    if (reason === 'conflict') snapshot.conflict = { remote: true };
    if (reason === 'authority') snapshot.authorityRecovery = { required: true };
    const write = here.saveLatest(key, () => snapshot, () => reason !== 'replaced', () => reason === 'ack', undefined, here);
    if (reason === 'closed') here.close();
    const count = transactions.length;
    win.dispatchEvent(new Event('pagehide'));
    await Promise.allSettled([write]);
    await turn();
    assert.equal(transactions.length, count, reason);
    assert.equal(rows.size, 0, reason);
  }
});

test('2221 typing commits before departure without a read, then an acknowledged write clears just its own slot', async t => {
  const { tab, rows, transactions, key, win, edit } = setup(t);
  const here = await tab(win), peer = await tab();
  const first = edit('A saved prefix');
  await here.save({ ...first, ackVersion: first.localVersion });
  const other = edit('Peer text');
  await peer.save(other, undefined, undefined, peer);
  const latest = edit('A saved prefix.');
  latest.attempts = [{ receipt: { status: 'committed' } }];
  latest.submissions = [{ status: 'confirmed' }];
  const stamp = await here.save(latest, undefined, undefined, here);
  assert.deepEqual(transactions.at(-1), { mode: 'readwrite', options: { durability: 'strict' }, reads: 0, commits: 1 });
  const restored = await here.own(key);
  assert.equal(restored.stamp, stamp);
  assert.equal(restored.snapshot.draft.body, 'A saved prefix.');
  assert.deepEqual(restored.snapshot.attempts, []);
  assert.deepEqual(restored.snapshot.submissions, []);
  assert.equal((await peer.own(key)).snapshot.draft.body, 'Peer text');
  await here.save({ ...latest, ackVersion: latest.localVersion });
  const before = transactions.length;
  win.dispatchEvent(new Event('pagehide'));
  assert.equal(transactions.length, before, 'no extra transaction on a settled exit');
  await turn();
  assert.equal(await (await tab()).resumeUnsaved(key, initial), null);
  assert.equal([...rows.values()].filter(r => r.row?.writerId === peer.writerId).length, 1);
});
