import test from 'node:test';
import assert from 'node:assert/strict';
import { ClewApi } from './src/session.mjs';
import { SessionRenewal } from '../web/session-renewal.mjs';

const format = 'root-table-v1';
const bootstrap = (formats = {}) => ({ instance_id: 'i', actor: 'reader', read_formats: formats });
const old = bootstrap({ dossier_positions: [format] });
const current = bootstrap({ ...old.read_formats, topic_feed_positions: [format] });
const position = { root_id: 'r', cover: { root_id: 'r', stands: 'Ready' } };
const packed = {
  position_format: format, positions: { r: position },
  items: [{ id: 'r', stack_position_ref: 'r', acts: { cover_ref: 'r' } }, { id: 'm', stack_position_ref: 'r' }],
  dossiers: [{ root_id: 'r', message_cursor: 9 }], next_cursor: [1, 2, 3],
};
const plain = {
  items: [{ id: 'r', stack_position: position, acts: { cover: position.cover } }, { id: 'm', stack_position: position }],
  dossiers: packed.dossiers, next_cursor: packed.next_cursor,
};
const names = ['topic_opening', 'topic_dossiers'];

async function fixture(offer, page = packed) {
  const calls = [];
  const api = new ClewApi('token', async (path, options) => {
    if (path === '/api/bootstrap') return { ok: true, json: async () => offer };
    const { name, args } = JSON.parse(options.body);
    calls.push({ name, args });
    const answer = args.position_format ? page : plain;
    return { ok: true, json: async () => name === 'topic_opening' ? { feed: answer, commit_seq: 8 } : answer };
  });
  await api.bootstrap();
  return { api, calls };
}

test('the old position offer keeps both feed reads plain and still packs message reads', async () => {
  const { api, calls } = await fixture(old);
  for (const name of [...names, 'topic_messages', 'stack_positions']) await api.view(name, { topic_id: 't' });
  assert.deepEqual(calls.map(call => call.args.position_format), [undefined, undefined, format, format]);
  const renewal = new SessionRenewal({ api, bootstrap: old });
  assert.equal(renewal.confirm(current, 'new', 0), 'renewed');
  await api.view('topic_opening');
  assert.equal(calls.at(-1).args.position_format, format);
  assert.equal(renewal.confirm(old, 'older', 0), 'renewed');
  await api.view('topic_dossiers');
  assert.deepEqual(calls.at(-1).args, {});
});

for (const name of names) {
  test(name + ' expands independent rows and keeps both cursors and explicit arguments', async () => {
    const { api, calls } = await fixture(current);
    const args = Object.freeze({ topic_id: 't', ...(name === 'topic_dossiers' ? { cursor: [4, 5, 6] } : { message_id: 'm' }) });
    const answer = await api.view(name, args);
    assert.deepEqual(calls[0], { name, args: { ...args, position_format: format } });
    assert.deepEqual(answer, name === 'topic_opening' ? { feed: plain, commit_seq: 8 } : plain);
    const [root, reply] = (answer.feed ?? answer).items;
    root.stack_position.cover.stands = 'Local edit';
    assert.equal(reply.stack_position.cover.stands, 'Ready');
    assert.equal(root.acts.cover.stands, 'Ready');
    assert.equal(position.cover.stands, 'Ready');
    await api.view(name, { ...args, position_format: 'other' });
    assert.equal(calls.at(-1).args.position_format, 'other');
  });

  test(name + ' accepts sparse inline fallback and rejects leftover roots or partial references', async () => {
    const { api } = await fixture(current, plain);
    const answer = await api.view(name);
    assert.deepEqual(answer.feed ?? answer, plain);
    for (const bad of [{ ...packed, positions: { r: position, dropped: { root_id: 'dropped', cover: null } } },
      { items: packed.items }, { ...packed, positions: {} }]) {
      const { api } = await fixture(current, bad);
      await assert.rejects(api.view(name), /dossier positions/);
    }
  });
}
