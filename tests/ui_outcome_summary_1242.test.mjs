import test from 'node:test';
import assert from 'node:assert/strict';
import { OutcomeSummary } from '../web/outcome-summary.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function fixture(read, options = {}) {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  const host = doc.byId('summary'), dialog = doc.byId('sheet');
  const query = dialog.querySelector.bind(dialog);
  dialog.querySelector = selector => selector === 'h2' ? dialog.children[0] : query(selector);
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  const close = doc.createElement('button'), more = doc.createElement('button');
  close.dataset.close = more.dataset.more = '';
  dialog.append(doc.createElement('h2'), status, doc.createElement('ul'), close, more);
  return new OutcomeSummary(host, dialog, { read, current: () => true, named: id => id, ...options });
}

test('1242 only nonzero segments and the dots between them survive a late count response', async () => {
  let finish;
  const line = fixture(() => new Promise(resolve => { finish = resolve; }));
  const first = line.update(), previous = finish, second = line.update();
  finish({ counts: { waiting: 2, building: 0, new: 3 } });
  await second;
  previous({ counts: { waiting: 0, building: 4, new: 0 } });
  await first;
  const text = () => line.host.children.filter(child => !child.hidden).map(child => child.text);
  assert.deepEqual(text(), ['2 wait on you', '·', '3 new in its topics']);
  line.paint({ building: 1 });
  assert.deepEqual(text(), ['1 being built']);
  line.paint({});
  assert.equal(line.host.hidden, true);
});

test('1242 retry continues at the failed cursor and navigation opens the selected unread topic', async () => {
  const calls = [], destinations = [];
  const item = id => ({ topic_id: id, title: 'Topic ' + id, unread: 2 });
  const line = fixture(async args => {
    calls.push(args);
    if (calls.length === 2) throw Error('Temporary read error');
    return args.cursor ? { items: [item('a'), item('b')], next_cursor: null }
      : { items: [item('a')], next_cursor: 'a' };
  }, { navigate: (section, row) => destinations.push([section, row.topic_id]) });
  line.paint({ new: 4 });
  await line.show('new', line.buttons.get('new'));
  await line.more.onclick();
  assert.equal(line.more.text, 'Retry');
  await line.more.onclick();
  assert.deepEqual(calls.map(call => call.cursor), [undefined, 'a', 'a']);
  assert.equal(line.list.childElementCount, 2);
  assert.equal(line.more.hidden, true);
  await line.list.querySelectorAll('button')[1].onclick();
  assert.equal(line.dialog.open, false);
  assert.deepEqual(destinations, [['new', 'b']]);
});

test('1242 a closed sheet cannot paint over a new one and access loss clears the visible list', async () => {
  let finish;
  const line = fixture(() => new Promise(resolve => { finish = resolve; }));
  line.paint({ building: 1, waiting: 1 });
  const first = line.show('building', line.buttons.get('building')), stale = finish;
  await line.close();
  const second = line.show('waiting', line.buttons.get('waiting'));
  finish({ items: [{ title: 'Question', message_id: 'm', topic_id: 't' }], next_cursor: null });
  await second;
  stale({ items: [{ title: 'Old', number: 1 }], next_cursor: null });
  await first;
  assert.equal(line.list.text, 'Question');
  assert.equal(line.list.querySelectorAll('button').length, 1);
  line.read = async () => { throw Object.assign(Error('Access changed'), { code: 'FORBIDDEN' }); };
  await line.update();
  assert.equal(line.host.hidden, true);
  assert.equal(line.dialog.open, false);
  assert.equal(line.list.childElementCount, 0);
});

test('1242 rechecking a question before answering removes a settled wait', async () => {
  const line = fixture(async args => args.section
    ? { items: [{ topic_id: 't', message_id: 'm', title: 'Topic', question: 'Which day?', by: 'agent' }], next_cursor: null }
    : { counts: {} }, { reply: async () => false });
  line.paint({ waiting: 1 });
  await line.show('waiting', line.buttons.get('waiting'));
  await line.list.querySelectorAll('button')[1].onclick();
  assert.equal(line.list.childElementCount, 0);
  assert.equal(line.notice.text, 'Nothing to show.');
  assert.equal(line.host.hidden, true);
});

test('1242 authority loss while opening an answer hides all reader-specific details', async () => {
  const line = fixture(async () => ({
    items: [{ topic_id: 't', message_id: 'm', title: 'Topic', question: 'Which day?' }], next_cursor: null,
  }), { reply: async () => { throw Object.assign(Error('Reader changed'), { code: 'AUTHORITY_CHANGED' }); } });
  line.paint({ waiting: 1 });
  await line.show('waiting', line.buttons.get('waiting'));
  await line.list.querySelectorAll('button')[1].onclick();
  assert.equal(line.host.hidden, true);
  assert.equal(line.dialog.open, false);
  assert.equal(line.list.childElementCount, 0);
});
