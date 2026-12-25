import test from 'node:test';
import assert from 'node:assert/strict';
import { TopicViews } from '../web/topic-views.mjs';
import { CoverAsks } from '../web/cover-ask.mjs';
import { configureCoverActions, coverSheet } from '../web/dossier-cover.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function feed() {
  const paints = [], reads = [];
  const views = new TopicViews({ instanceId: 'i', topicId: 't', window: () => ({}),
    paint: (kind, ids) => paints.push([kind, ids]), invalidate: key => reads.push(key) });
  for (let n = 0; n < 60; n++) {
    const root = 'root-' + n;
    const cover = { stands: 'Initial ' + n, revision: 1, waiting: [] };
    const facts = { cover, cover_revision: 1, cover_read_seq: [1, 0, 0] };
    for (const id of [root, 'reply-' + n]) {
      views.messages.set(id, { id, seq: views.messages.size + 1, topic_id: 't', reply_to: id === root ? null : root,
        acts: id === root ? { ...facts } : {}, stack_position: { root_id: root, at: { messages: 0, acts: 1 },
          order_key: n, has_other_messages: true, ...facts } });
    }
  }
  async function refresh(version, cover, { act = {}, position = {}, fail = false, positionsOnly = false, offPage = false } = {}) {
    const changes = { cover, cover_revision: version, ...(!cover && { cover_nature: 'Tracking' }) };
    const clock = { cover_read_seq: [version, 0, 0] };
    const read = async (name, args) => {
      const page = { instance_id: 'i', topic_id: 't', version };
      if (name === 'message_acts') {
        const selected = args.message_ids ? args.message_ids.map(id => views.messages.get(id)) :
          [...views.messages.values()].filter(item => !item.reply_to && item.seq < (args.cursor ?? Infinity)).reverse().slice(0, 50);
        const items = selected.map(item => ({ message_id: item.id, seq: item.seq,
          acts: item.reply_to ? item.acts : { ...item.acts, ...clock,
            ...(item.id === 'root-0' && !positionsOnly && !offPage && changes), ...(item.id === 'root-55' && act) } }));
        return { ...page, items, ...(!args.message_ids && { next_cursor: items.length === 50 ? items.at(-1).seq : null }) };
      }
      assert.equal(name, 'stack_positions');
      if (fail && args.message_ids.length < 100) throw Error('position page unavailable');
      return { ...page, items: args.message_ids.map(id => {
        const { has_other_messages, ...previous } = views.messages.get(id).stack_position;
        return { message_id: id, stack_position: { ...previous, at: { messages: 0, acts: version }, ...clock,
          ...(previous.root_id === 'root-0' && !offPage && { cover, cover_revision: version }),
          ...(previous.root_id === 'root-55' && position) } };
      }) };
    };
    await views.readActs(version, read, () => true);
  }
  return { views, paints, reads, refresh };
}

test('1350 one cover across pages paints its members once, including a clear and a second update', async () => {
  const { views, paints, refresh } = feed();
  for (const version of [2, 3, 4]) {
    const cover = version === 3 ? null : { stands: 'Changed ' + version, revision: version, waiting: [] };
    await refresh(version, cover);
    assert.deepEqual(paints.splice(0), [['acts', ['root-0', 'reply-0']]]);
    assert.deepEqual(views.messages.get('reply-0').stack_position.cover, cover);
    assert.deepEqual(views.messages.get('root-55').acts.cover_read_seq, [version, 0, 0]);
  }
});
test('1350 an off-page cover advances every watermark without a feed redraw', async () => {
  const { views, paints, refresh } = feed();
  let offPage = 0;
  views.offPageActs = () => offPage++;
  await refresh(2, null, { offPage: true });
  assert.deepEqual(paints, []);
  assert.equal(offPage, 1);
  assert.deepEqual(views.messages.get('root-0').acts.cover_read_seq, [2, 0, 0]);
});

test('1350 a cover learned only from positions still reaches the visible replies', async () => {
  const { paints, refresh } = feed();
  await refresh(2, null, { positionsOnly: true });
  assert.deepEqual(paints, [['acts', ['root-0', 'reply-0']]]);
});
test('1350 a simultaneous fold, star, move or new root keeps the full acts paint', async () => {
  for (const mix of [{ act: { folded: true, fold_revision: 2 } }, { position: { starred: ['reply-55'] } },
      { position: { order_key: -5 } }, { position: { root_id: 'root-7' } }]) {
    const { paints, refresh } = feed();
    await refresh(2, null, mix);
    assert.deepEqual(paints, [['acts', undefined]]);
  }
});
test('1350 a failure after the first positions page still paints learned changes', async () => {
  const { paints, refresh } = feed();
  await assert.rejects(refresh(2, null, { fail: true }), /position page unavailable/);
  assert.deepEqual(paints, [['acts', undefined]]);
});
test('1350 windowed star refresh has no history to load or pending status to paint', () => {
  const { views, paints, reads } = feed();
  views.resetStars();
  assert.equal(views.starredPending, false);
  assert.deepEqual(paints, []);
  assert.deepEqual(reads, []);
});

test('1350 participant refresh leaves an unchanged cover editor alone but updates its recipient and permissions', () => {
  let name = 'Pilot', eligible = true, available = true, controls;
  const doc = miniDocument();
  doc.getSelection = () => null;
  const asks = new CoverAsks({ instanceId: 'i', actor: 'owner', nameOf: () => name,
    eligible: () => eligible, available: () => available });
  configureCoverActions({ writeAsk: (field, target) => {
    controls = field;
    asks.mount(field, target);
  } });
  try {
    const sheet = coverSheet(doc, { waiting: [], revision: 3, stands: 'Tracking.', by: 'agent' },
      { viewer: 'owner', topicId: 't', nameOf: id => id, rootId: 'root', namer: 'agent' });
    doc.byId('fixture').append(sheet);
    const { field, mirror, reply } = controls;
    assert.equal(field.placeholder, 'Ask Pilot about this…');
    let writes = 0;
    Object.defineProperty(mirror, 'textContent', { set: () => writes++ });
    asks.paintRecipients('t');
    asks.paintRecipients('t');
    assert.equal(writes, 0);
    name = 'Scout';
    asks.paintRecipients('t');
    assert.equal(field.placeholder, 'Ask Scout about this…');
    eligible = false;
    asks.paintRecipients('t');
    assert.equal(reply.hidden, false);
    available = false;
    asks.paintRecipients('t');
    assert.equal(reply.hidden, true);
  } finally { configureCoverActions(null); }
});
