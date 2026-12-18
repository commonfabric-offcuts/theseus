import test from 'node:test';
import assert from 'node:assert/strict';
import { imageUpdate } from '../web/image-update.mjs';

function fixture() {
  const data = new Map(), sent = [], reads = [];
  const win = { crypto, localStorage: {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  } };
  const bootstrap = { instance_id: 'i', actor: 'reader', authority: { authority_id: 'a', authority_epoch: 3 } };
  const source = { source_ref: { kind: 'message', id: 'picture' }, topic_id: 'garden', author_kind: 'agent', author: 'artist' };
  const attachment = { name: 'Border.png', id: 'one' };
  const ask = { instance_id: 'i', source_ref: { kind: 'message', id: 'request' }, author: 'reader',
    reply_to: 'picture', intent: 'ask', question: { state: 'waiting', waiting_on: ['artist'] } };
  const receipt = request => ({ instance_id: 'i', operation_id: request.operation_id, kind: 'message.post',
    status: 'committed', recorded: true, result: { message_id: 'request' } });
  const handles = { bootstrap, api: { command: async request => { sent.push(request); return receipt(request); } },
    view: async (name, args) => { reads.push([name, args]); return ask; } };
  const open = origin => imageUpdate(handles, { source, attachment }, win, origin);
  return { data, sent, reads, win, bootstrap, source, attachment, ask, receipt, handles, open };
}

test('1381 only another agent’s public picture can be asked for', () => {
  const { open, source } = fixture();
  assert.ok(open());
  source.whisper = true;
  assert.equal(open(), null);
  source.whisper = false;
  source.author = 'reader';
  assert.equal(open(), null);
  source.author = 'person';
  source.author_kind = 'human';
  assert.equal(open(), null);
});

test('1381 retry after lost response uses the exact Ask and only a matched commit closes the window', async () => {
  const { sent, handles, open, receipt, data, bootstrap } = fixture();
  let closed = 0;
  const close = () => closed++;
  handles.api.command = async request => { sent.push(request); throw Error('interrupted'); };
  await assert.rejects(open().send(close), /interrupted/);
  assert.equal(closed, 0);
  assert.equal(data.size, 1);
  assert.deepEqual(sent[0].target, { topic_id: 'garden' });
  assert.deepEqual(sent[0].args.addressees, ['artist']);
  assert.equal(sent[0].args.intent, 'ask');
  assert.equal(sent[0].args.reply_to, 'picture');
  assert.match(sent[0].args.body, /Border.png/);
  bootstrap.authority.authority_id = 'different';
  await assert.rejects(open().send(close), /earlier/);
  bootstrap.authority.authority_id = 'a';
  assert.equal(sent.length, 1);
  handles.api.command = async request => ({ ...receipt(request), operation_id: 'different' });
  await assert.rejects(open().send(close), /retry/);
  assert.equal(closed, 0);
  handles.api.command = async request => { sent.push(request); return receipt(request); };
  await open().send(close);
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(closed, 1);
  assert.deepEqual(JSON.parse([...data.values()][0]), { message_id: 'request' });
});

test('1381 waiting follows Core for this reader and picture only, then a new press can ask again', async () => {
  const { open, reads, ask, attachment, bootstrap, sent } = fixture();
  await open().send(() => {});
  attachment.id = 'two';
  assert.equal(await open().waiting(), false);
  attachment.id = 'one';
  bootstrap.actor = 'someone-else';
  assert.equal(await open().waiting(), false);
  bootstrap.actor = 'reader';
  assert.deepEqual(reads, []);
  assert.equal(await open().waiting(), true);
  assert.deepEqual(reads, [['source', { source_ref: ask.source_ref }]]);
  await assert.rejects(open().send(() => {}), /already/);
  const otherTab = open();
  ask.question = { state: 'answered', waiting_on: [] };
  await otherTab.send(() => {});
  assert.notEqual(sent[0].operation_id, sent[1].operation_id);
  ask.removal = { kind: 'retracted' };
  ask.question = null;
  assert.equal(await open().waiting(), false);
});

test('1381 a recorded refusal leaves the window open and an unknown result can settle later', async () => {
  const { handles, open, receipt, data } = fixture();
  let closed = 0, check;
  handles.api.command = async request => ({ ...receipt(request), status: 'rejected', error: { message: 'Unavailable' } });
  await assert.rejects(open().send(() => closed++), /Unavailable/);
  assert.equal(data.size, 0);
  handles.api.command = async (request, { onChecked }) => {
    check = () => onChecked(receipt(request));
    throw Error('checking');
  };
  await assert.rejects(open().send(() => closed++), /checking/);
  assert.equal(closed, 0);
  check();
  check();
  assert.equal(closed, 1);
  assert.equal(await open().waiting(), true);
});

test('1381 a tab that closed after the post recovers the Ask without another write', async () => {
  const { open, attachment, handles, receipt, ask, bootstrap } = fixture();
  attachment.name = 'West ` @everyone ` @all schedule.png';
  let pending;
  handles.api.command = async request => { pending = request; throw Error('lost'); };
  await assert.rejects(open().send(assert.fail), /lost/);
  assert.ok(pending.args.body.includes('`` ' + attachment.name + ' ``'));
  assert.deepEqual(pending.args.addressees, ['artist']);
  bootstrap.authority.authority_epoch++;
  const reads = [];
  handles.view = async (name, args) => {
    reads.push([name, args]);
    return name === 'operation' ? receipt(pending) : ask;
  };
  assert.equal(await open().waiting(), true);
  assert.deepEqual(reads, [['operation', { operation_id: pending.operation_id }], ['source', { source_ref: ask.source_ref }]]);
  await assert.rejects(open().send(assert.fail), /already/);
});

test('1381 never dispatches if retry storage is unavailable', async () => {
  const { open, win, sent } = fixture();
  win.localStorage.setItem = () => { throw Error('full'); };
  await assert.rejects(open().send(assert.fail), /full/);
  assert.deepEqual(sent, []);
});

test('1381 only an exact unknown retires an old epoch and never posts without a new press', async () => {
  const { open, bootstrap, data, handles, sent } = fixture();
  const command = handles.api.command;
  handles.api.command = async request => { sent.push(request); throw Error('lost'); };
  await assert.rejects(open().send(assert.fail), /lost/);
  handles.api.command = command;
  const unknown = { instance_id: 'i', operation_id: sent[0].operation_id, status: 'unknown', recorded: false };
  handles.view = async () => unknown;
  assert.equal(await open().waiting(), false);
  assert.equal(data.size, 1);
  bootstrap.authority.authority_epoch++;
  handles.view = async () => ({ ...unknown, operation_id: 'some-other-send' });
  await assert.rejects(open().waiting(), /could not be confirmed/);
  assert.equal(data.size, 1);
  handles.view = async () => unknown;
  assert.equal(await open().waiting(), false);
  assert.equal(data.size, 0);
  assert.equal(sent.length, 1);
  await open().send(() => {});
  assert.notEqual(sent[1].operation_id, sent[0].operation_id);
  assert.equal(sent[1].expected.authority.authority_epoch, bootstrap.authority.authority_epoch);
});

test('1381 another tab records the Ask before the sender receives its receipt', async () => {
  const { open, sent, handles, receipt, ask, data } = fixture();
  let closed = 0, check;
  handles.view = async name => name === 'operation' ? receipt(sent[0]) : ask;
  handles.api.command = async (request, { onChecked }) => {
    sent.push(request);
    check = () => onChecked(receipt(request));
    assert.equal(await open().waiting(), true);
    assert.equal(closed, 0, 'the other window only observes the Ask');
    return receipt(request);
  };
  await open().send(() => closed++);
  check();
  assert.equal(closed, 1);
  assert.equal(sent.length, 1);
  assert.deepEqual(JSON.parse([...data.values()][0]), { message_id: 'request' });
  assert.equal(await open().waiting(), true);
});

for (const peerFirst of [false, true]) {
  const order = peerFirst ? 'after another tab saves the Ask' : 'on its own';
  test('1381 interrupted sender recovers once ' + order + ' across media reloads', async () => {
    const { open, handles, sent, receipt, ask } = fixture();
    const origin = {};
    let closed = 0, check;
    handles.api.command = async (request, { onChecked }) => {
      sent.push(request);
      check = () => onChecked(receipt(request));
      throw Error('interrupted');
    };
    handles.view = async name => name === 'operation' ? receipt(sent[0]) : ask;
    await assert.rejects(open(origin).send(() => closed++), /interrupted/);
    assert.equal(closed, 0);
    if (peerFirst) {
      assert.equal(await open().waiting(), true);
      assert.equal(closed, 0);
    }
    await open(origin).waiting();
    assert.equal(closed, 1, 'the first confirming repaint closes the original window');
    check();
    assert.equal(await open().waiting(), true);
    assert.equal(closed, 1);
    assert.equal(sent.length, 1);
  });
}

test('1381 late confirmation cannot overwrite or close a newer attempt', async () => {
  const { open, handles, sent, receipt, ask, data } = fixture();
  const origin = {};
  let closed = 0;
  const checks = [];
  handles.api.command = async (request, { onChecked }) => {
    sent.push(request);
    checks.push(() => onChecked(receipt(request)));
    throw Error('lost');
  };
  handles.view = async name => name === 'operation' ? receipt(sent[0]) : ask;
  await assert.rejects(open(origin).send(() => closed++), /lost/);
  ask.question = { state: 'answered', waiting_on: [] };
  assert.equal(await open().waiting(), false);
  await assert.rejects(open(origin).send(() => closed++), /lost/);
  assert.notEqual(sent[0].operation_id, sent[1].operation_id);
  checks[0]();
  assert.equal(closed, 0);
  assert.deepEqual(JSON.parse([...data.values()][0]), sent[1]);
  checks[1]();
  assert.equal(closed, 1);
});
