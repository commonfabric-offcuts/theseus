import assert from 'node:assert/strict';
import test from 'node:test';
import { creation } from './src/create.mjs';

const bootstrap = { instance_id: 'board', authority: { authority_id: 'test', authority_epoch: 2 } };
const draft = { name: 'Sail plan', workspace: 'east' };

function trial(intercept, folder = false) {
  const calls = [], life = new AbortController();
  const api = { async command(request) {
    const { kind, target, operation_id } = request;
    calls.push(structuredClone(request));
    const result = kind === 'folder.create' ? { workspace_id: 'east', folder: { id: 'garden' } }
      : kind === 'opening.save' ? { ...target, opening_revision: 1, state: 'open' }
      : { ...target, topic: { id: calls[0].args.topic_id } };
    const receipt = { instance_id: 'board', kind, operation_id, status: 'committed', recorded: true, result };
    return intercept(receipt, calls.length, life) ?? receipt;
  } };
  return { send: creation({ api, bootstrap }, life.signal, { ...draft, folder }), calls };
}

for (const kind of ['opening.save', 'opening.publish', 'folder.create']) {
  test('lost ' + kind + ' response replays only the unconfirmed step', async () => {
    const folder = kind === 'folder.create';
    const { calls, send } = trial((answer, n) => {
      if (answer.kind === kind && n === (kind === 'opening.publish' ? 2 : 1)) throw Error('offline');
    }, folder);
    await assert.rejects(send);
    const prior = calls.length;
    assert.equal(await send(), folder ? 'garden' : calls[0].args.topic_id);
    assert.equal(calls.length, folder ? 2 : 3);
    assert.deepEqual(calls[prior], calls[prior - 1]);
    for (const call of calls) assert.deepEqual(call.expected.authority, bootstrap.authority);
    if (!folder) {
      assert.equal(calls[0].args.workspace_id, draft.workspace);
      assert.equal(calls[0].args.body, '');
      assert.deepEqual(calls[0].args.participants, []);
      assert.deepEqual(calls.at(-1).target, calls[0].target);
      assert.equal(calls.at(-1).expected.opening_revision, 1);
    }
  });
}

test('switching readers after a save prevents publication', async () => {
  const { calls, send } = trial((answer, n, life) => life.abort());
  await assert.rejects(send, { name: 'AbortError' });
  assert.deepEqual(calls.map(call => call.kind), ['opening.save']);
});

test('a foreign or incomplete receipt cannot advance the opening or navigate to another topic', async () => {
  for (const corrupt of [{ instance_id: 'elsewhere' }, { operation_id: 'old' }, { recorded: false },
    { kind: 'other' }, { result: { opening_id: 'different', opening_revision: 1, state: 'open' } }]) {
    const { calls, send } = trial(answer => ({ ...answer, ...corrupt }));
    await assert.rejects(send);
    assert.equal(calls.length, 1);
  }
  const { send } = trial((answer, n) => { if (n === 2) answer.result.topic.id = 'other'; });
  await assert.rejects(send, /Wrong topic/);
});

test('only an exact refusal releases the name for editing', async () => {
  for (const [code, recorded, editable] of [['INVALID_ARGUMENT', false, true], ['FORBIDDEN', true, true],
    ['REQUEST_UNCONFIRMED', false, false]]) {
    const { send } = trial(answer => {
      throw Object.assign(Error('refused'), {
        details: { ...answer, result: null, status: 'rejected', error: { code }, recorded },
      });
    });
    await assert.rejects(send, error => Boolean(error.refused) === editable);
  }
});
