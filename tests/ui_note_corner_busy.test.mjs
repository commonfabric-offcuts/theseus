import test from 'node:test';
import assert from 'node:assert/strict';
import { installNoteFaults } from './topic_reading_native.mjs';

function fixture() {
  const sent = [];
  const win = new EventTarget();
  win.fetch = async url => { sent.push(url); };
  installNoteFaults(win);
  function read(tag, id = 'root', { topic = 'topic', kind = 'message', name = 'editor_state', lane } = {}) {
    const ref = { kind, id };
    const args = name === 'source' ? ref : { topic_id: topic, source_ref: ref };
    return win.fetch(tag, { body: JSON.stringify({ name, args }), headers: lane && { 'x-aim-read-class': lane } });
  }
  function click(corner) {
    win.closest = selector => selector === corner ? { parentElement: { dataset: { id: 'root' } } } : null;
    win.dispatchEvent(new Event('click'));
  }
  return { win, sent, read, click };
}

for (const tappedFirst of [true, false]) {
  test(`busy note holds the tapped editor once with another card arriving ${tappedFirst ? 'after' : 'before'} it`, async () => {
    const { win, sent, read, click } = fixture();
    const requests = [read('startup')];
    win.armNoteFault('busy', 'topic', '.corner');
    requests.push(read('before click'));
    click('.corner');
    const pair = (id, tag) => {
      requests.push(read(tag + ' source', id, { name: 'source' }), read(tag, id));
    };
    if (!tappedFirst) pair('last', 'other');
    pair('root', 'tapped');
    if (tappedFirst) pair('last', 'other');
    assert.deepEqual(sent, ['startup', 'before click', ...(tappedFirst
      ? ['tapped source', 'other source', 'other']
      : ['other source', 'other', 'tapped source'])]);
    assert.equal(win.noteReads, 1);
    requests.push(read('duplicate'));
    assert.equal(sent.at(-1), 'duplicate');
    win.noteFault = null;
    win.releaseNote();
    await Promise.all(requests);
    assert.equal(sent.at(-1), 'tapped');
  });
}

test('a background or unrelated read cannot satisfy the busy check', async () => {
  const { win, sent, read, click } = fixture();
  win.armNoteFault('busy', 'topic', '.corner');
  click('.corner');
  const requests = [
    read('background', 'root', { lane: 'background' }),
    read('other topic', 'root', { topic: 'elsewhere' }),
    read('other kind', 'root', { kind: 'page' })
  ];
  assert.deepEqual(sent, ['background', 'other topic', 'other kind']);
  assert.equal(win.noteReads, 0);
  assert.equal(win.releaseNote, undefined);
  requests.push(read('target', 'root', { lane: 'foreground' }));
  assert.equal(sent.length, 3);
  win.releaseNote();
  await Promise.all(requests);
  assert.equal(sent.at(-1), 'target');
});

test('a missed corner cannot arm the hold', async () => {
  const { win, sent, read, click } = fixture();
  win.armNoteFault('busy', 'topic', '.corner');
  click('.different');
  await read('other');
  assert.deepEqual(sent, ['other']);
  assert.equal(win.releaseNote, undefined);
});
