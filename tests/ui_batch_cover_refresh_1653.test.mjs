import assert from 'node:assert/strict';
import test from 'node:test';
import { commandAction } from '../web/command-checks.mjs';
import { DossierSetMenu } from '../web/dossier-set-menu.mjs';

function cover(message_id, cover_revision, extra) {
  return { message_id, cover_revision, cover_refresh_eligible: true, cover_refresh_pending: false, ...extra };
}

function receipt(request, unchanged = []) {
  const { instance_id, operation_id, kind, target, args } = request;
  const changes = args.targets.filter(t => !unchanged.includes(t.message_id))
    .map(({ message_id }, i) => ({ message_id, request_id: 'rq-' + i, refresh_revision: 1 }));
  return { instance_id, operation_id, kind, recorded: true, status: 'committed',
    result: { topic_id: target.topic_id, act: args.act, changes, unchanged, changed: changes.length > 0 } };
}

async function fixture(items, answer = request => receipt(request)) {
  const calls = [], reads = [], notices = [], menus = [];
  const ids = new Set(items.map(item => item.message_id));
  const selection = { ids, version: 1, limit: 100, section: 'open', drop: lost => lost.forEach(id => ids.delete(id)) };
  const handles = {
    bootstrap: { instance_id: 'test', actor: 'owner', actor_kind: 'human', authority: { authority_id: 'a', authority_epoch: 2 } },
    topic: { id: 't' }, menuChanged() {}, rememberDossierUndo() { assert.fail('Refresh cannot be undone'); },
    view: async (...args) => {
      reads.push(args);
      return { instance_id: 'test', topic_id: 't', items: items.filter(item => ids.has(item.message_id)), unavailable: [] };
    },
    api: { command(request, options) { calls.push(request); return answer(request, calls.length, options); } },
  };
  let live = handles;
  const leave = () => { live = { ...handles, topic: { id: 'elsewhere' } }; };
  const menu = new DossierSetMenu({ handles: () => live, selection });
  menu.message = (words, button) => notices.push({ words, button });
  menu.show = (_session, rows, heading, status) => menus.push({ rows, heading, status });
  const row = { isConnected: true, getAttribute: () => 'true',
    ownerDocument: { addEventListener() {}, removeEventListener() {} } };
  await menu.open(row, null);
  const update = () => menus.at(-1).rows.find(item => item.glyph === 'refresh');
  return { menu, row, update, calls, reads, notices, menus, handles, selection, leave };
}

test('1653 counts only available nonpending covers and sends one fenced batch after Star', async () => {
  const f = await fixture([cover('first', 0), cover('held', 2, { cover_refresh_pending: true }),
    cover('closed', 3, { cover_refresh_eligible: false }), cover('written', 4)]);
  assert.deepEqual(f.reads, [['dossier_selection', { topic_id: 't', message_ids: [...f.selection.ids] }, 'foreground']]);
  const { heading, rows } = f.menus[0];
  assert.equal(heading, '4 dossiers selected');
  assert.deepEqual(rows.slice(1, 4).map(row => row.label), ['Star 4', 'Update 2 covers', 'Tags…']);
  await f.update().act();
  assert.equal(f.calls.length, 1);
  const [request] = f.calls;
  assert.equal(request.kind, 'stack.batch');
  assert.deepEqual(request.target, { topic_id: 't' });
  assert.deepEqual(request.args, { act: 'stack.cover_refresh', targets: [
    { message_id: 'first', cover_revision: 0 }, { message_id: 'written', cover_revision: 4 },
  ] });
  assert.equal(commandAction(request), 'requesting cover updates');
  assert.equal(f.notices.at(-1).words, 'Requested 2 cover updates.');
  assert.ok(f.notices.every(n => !n.button));
});

test('1653 singular after Unstar, no row at zero, and stale selections cannot send', async () => {
  const f = await fixture([cover('one', 1, { starred: true }), cover('two', 1, { starred: true, cover_refresh_pending: true })]);
  assert.deepEqual(f.menus[0].rows.slice(1, 3).map(row => row.label), ['Unstar 2', 'Update 1 cover']);
  f.selection.version++;
  await f.update().act();
  assert.equal(f.calls.length, 0);
  const none = await fixture([cover('held', 2, { cover_refresh_pending: true }), cover('self', 1, { cover_refresh_eligible: false }),
    { message_id: 'legacy' }, cover('bad', -1), cover('missing', undefined)]);
  assert.equal(none.update(), undefined);
});

test('1653 an in-flight batch blocks duplicates and a pending race counts only requests sent', async () => {
  let finish;
  const f = await fixture([cover('one', 0), cover('two', 5)], request =>
    new Promise(resolve => { finish = () => resolve(receipt(request, ['one'])); }));
  assert.equal(f.update()?.label, 'Update 2 covers');
  const first = f.update().act();
  assert.match(f.notices.at(-1).words, /Requesting/);
  await f.update().act();
  assert.equal(f.calls.length, 1);
  finish();
  await first;
  assert.equal(f.notices.at(-1).words, '1 requested. 1 already pending.');
  assert.equal(f.menu.pending.size, 0);
  const all = await fixture([cover('one', 0)], request => receipt(request, ['one']));
  await all.update().act();
  assert.equal(all.notices.at(-1).words, '1 cover update already pending.');
  assert.ok(!all.notices.at(-1).button);
});

test('1653 incomplete or mismatched confirmations retry the exact envelope without offering Undo', async () => {
  for (const corrupt of [
    r => { r.result.topic_id = 'different'; },
    r => { r.result.changes.pop(); },
    r => { r.result.unchanged.push('one'); },
    r => { r.result.changes[0].request_id = ''; },
    r => { r.result.changes[0].refresh_revision = 0; },
    r => { r.recorded = false; },
    () => { throw Error('connection lost'); },
  ]) {
    const f = await fixture([cover('one', 3), cover('two', 0)], (request, n) => {
      const r = receipt(request);
      if (n === 1) corrupt(r);
      return r;
    });
    assert.equal(f.update()?.label, 'Update 2 covers');
    await f.update().act();
    assert.equal(f.notices.at(-1).button.label, 'Retry');
    await f.notices.at(-1).button.act();
    assert.equal(f.calls[0], f.calls[1]);
    assert.equal(f.notices.at(-1).words, 'Requested 2 cover updates.');
    assert.ok(!f.notices.at(-1).button);
  }
});

test('1653 a refusal refreshes the same selection without resending a partial batch', async () => {
  const items = [cover('one', 3), cover('two', 6)];
  const f = await fixture(items, request => {
    items[1].cover_refresh_eligible = false;
    return { ...receipt(request), status: 'rejected', result: null, error: { code: 'BATCH_REFUSED',
      details: { refusals: [{ message_id: 'two', code: 'COVER_WRITER_UNAVAILABLE' }] } } };
  });
  assert.equal(f.update()?.label, 'Update 2 covers');
  await f.update().act();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.length, 1);
  assert.equal(f.reads.length, 2);
  assert.equal(f.menus.at(-1).status, "Nothing sent. 1 cover can't be updated now.");
  assert.equal(f.notices.length, 1, 'only the sending notice precedes the inline refusal');
  assert.equal(f.update().label, 'Update 1 cover');
  assert.equal(f.menu.pending.size, 0);
});

test('1653 all 100 selected covers use one operation and a late answer cannot announce success in another topic', async () => {
  const f = await fixture(Array.from({ length: 100 }, (_, i) => cover('id-' + i, i)), request => {
    f.leave();
    return receipt(request);
  });
  assert.equal(f.update()?.label, 'Update 100 covers');
  await f.update().act();
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].args.targets.length, 100);
  assert.ok(!f.notices.some(n => n.words.startsWith('Requested')));
});
