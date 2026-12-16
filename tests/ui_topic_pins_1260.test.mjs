import assert from 'node:assert/strict';
import test from 'node:test';
import { TopicPins } from '../web/topic-pins.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const source = (id, more) => ({ kind: 'dossier', id, root_id: id, title: 'Dossier ' + id, ...more });
const instance = 'fixture';
const topic = 'topic';

function setup(t, records = []) {
  const doc = miniDocument();
  const host = doc.byId('topic-pins');
  host.ownerDocument = doc;
  const calls = [];
  const navigations = [];
  const items = new Map(records.map(pin => [pin.id, pin]));
  const pins = new TopicPins({ host, topicId: topic, bootstrap: { instance_id: instance, actor: 'reader' },
    current: () => true, run: action => action(),
    read: async (name, args, options) => {
      calls.push([name, args, options.readClass]);
      return { instance_id: instance, topic_id: topic, pins: [...items.values()] };
    },
    send: async (target, value) => {
      calls.push(['write', target, value]);
      if (!value.pinned) items.delete(target.message_id);
      return { status: 'committed' };
    },
    openTopic: async (destination, id) => { navigations.push([destination, id]); },
  });
  t.after(() => pins.dispose());
  return { host, pins, calls, navigations };
}

test('Pins mount no rows before the topic starts and request one summary for seven items', async t => {
  const f = setup(t, Array.from({ length: 7 }, (_, i) => source(String(i))));
  assert.deepEqual(f.calls, []);
  await f.pins.start();
  assert.deepEqual(f.calls, [['topic_pins', { topic_id: topic }, 'background']]);
  assert.equal(f.pins.list.children.filter(row => !row.hidden).length, 5);
  assert.equal(f.pins.more.textContent, '+2 more');
  await f.pins.more.onclick();
  assert.equal(f.pins.list.children.filter(row => !row.hidden).length, 7);
  assert.equal(f.calls.length, 1, 'showing the summary overflow does not fetch content');
});

test('a pin left by a move has one generic label without access and Delete can remove it', async t => {
  const f = setup(t, [
    source('hidden-move', { moved: true, destination: null }),
    source('permitted-move', { moved: true, destination: { id: 'to', title: 'Readable topic' } }),
  ]);
  await f.pins.start();
  const [hidden, permitted] = [...f.pins.rows.values()];
  assert.equal(hidden.title.textContent, 'Moved');
  assert.equal(hidden.button.getAttribute('aria-disabled'), 'true');
  await hidden.button.onclick();
  assert.deepEqual(f.navigations, []);
  await permitted.button.onclick();
  assert.deepEqual(f.navigations, [[permitted.pin.destination, permitted.pin.id]]);
  let prevented = false;
  await hidden.button.onkeydown({ key: 'Delete', preventDefault: () => { prevented = true; }, stopPropagation() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(prevented);
  assert.ok(f.calls.some(([verb, target, value]) =>
    verb === 'write' && target.topic_id === topic && target.message_id === 'hidden-move' && value.pinned === false));
  assert.equal(f.pins.rows.size, 1);
});
