import assert from 'node:assert/strict';
import test from 'node:test';
import { commandAction } from '../web/command-checks.mjs';
import { DossierSetMenu } from '../web/dossier-set-menu.mjs';

function fixture({ unchanged = [], incomplete = false } = {}) {
  const calls = [], undo = [], notices = [];
  const items = ['north', 'south'].map((message_id, i) => ({
    message_id, starred: true, aside_revision: 4 + i, through: 8 + i,
  }));
  const handles = {
    bootstrap: { actor: 'reader', actor_kind: 'human', instance_id: 'test', authority: { authority_id: 'a', authority_epoch: 1 } },
    topic: { id: 'topic' }, menuChanged() {},
    rememberDossierUndo: (run, options) => {
      const press = () => run(null, true);
      press.discard = () => undo.splice(undo.indexOf(press), 1);
      press.ready = options.ready;
      undo.push(press);
      return press;
    },
    api: { async command(request) {
      calls.push(request);
      const { operation_id, kind, target, args } = request;
      const result = { topic_id: 'topic' };
      if (kind === 'stack.batch') {
        const changes = args.targets.filter(t => !unchanged.includes(t.message_id)).map(({ message_id, revision }) => ({
          message_id, acts: [{ message_id, kind: 'stack.aside', before_revision: revision, after_revision: revision + 1 }],
        }));
        Object.assign(result, { act: args.act, changed: Boolean(changes.length), changes, unchanged,
          cleared_new: args.targets.map(({ message_id, through }) => ({ message_id, through, marks: 0, deliveries: 0 })) });
        if (incomplete && calls.length === 1) changes.pop();
      } else result.undo_of = target.operation_id;
      return { recorded: true, instance_id: 'test', status: 'committed', operation_id, kind, result };
    } },
  };
  const menu = new DossierSetMenu({ handles: () => handles, selection: { limit: 100 } });
  menu.message = (words, button) => notices.push({ words, button });
  let choices;
  menu.show = (_session, rows) => { choices = rows; };
  const session = { handles, ids: items.map(item => item.message_id), current: () => true };
  menu.menu(session, { items });
  assert.deepEqual([choices[0].key, choices[0].label, choices[0].glyph], ['mark-done', 'Mark done', 'seat-done']);
  assert.equal(choices.find(row => row.key === 'aside').label, 'Close 2');
  return { mark: choices[0].act, undo, calls, notices };
}

test('Mark done is first, sends both observed targets and offers one Undo even when both are starred', async () => {
  const { mark, undo, calls, notices } = fixture();
  await mark();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, 'stack.batch');
  assert.deepEqual(calls[0].args, { act: 'stack.aside', clear_new: true, done: true, targets: [
    { message_id: 'north', revision: 4, through: 8 }, { message_id: 'south', revision: 5, through: 9 },
  ] });
  assert.equal(undo.length, 1);
  assert.ok(undo[0].ready());
  assert.equal(notices.length, 1);
  assert.equal(notices[0].words, 'Marked 2 dossiers done');
  assert.equal(notices[0].button.label, 'Undo');
  notices[0].button.act();
  assert.equal(calls[1].kind, 'stack.batch_undo');
  assert.deepEqual(calls[1].target, { topic_id: 'topic', operation_id: calls[0].operation_id });
});

test('only changed dossiers count and a no-op discards Undo', async () => {
  const mixed = fixture({ unchanged: ['north'] });
  await mixed.mark();
  assert.equal(mixed.notices[0].words, 'Marked 1 dossier done');
  const same = fixture({ unchanged: ['north', 'south'] });
  await same.mark();
  assert.equal(same.undo.length, 0);
  assert.equal(same.notices[0].button, undefined);
});

test('an incomplete completion receipt retries the same operation before making Undo ready', async () => {
  const { mark, calls, notices, undo } = fixture({ incomplete: true });
  await mark();
  assert.equal(undo[0].ready(), false);
  assert.equal(notices[0].button.label, 'Retry');
  await notices[0].button.act();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].operation_id, calls[1].operation_id);
  assert.equal(undo.length, 1);
  assert.ok(undo[0].ready());
});

test('a lost response identifies Mark done separately from Archive', () => {
  const action = args => commandAction({ kind: 'stack.batch', args: { act: 'stack.aside', ...args } });
  assert.equal(action({ done: true }), 'marking dossiers done');
  assert.equal(action({}), 'archiving dossiers');
  assert.equal(action({ notices_only: true }), 'archiving notices');
});
