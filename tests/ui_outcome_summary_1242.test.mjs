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

const wait = (message_id, question) => ({ topic_id: 't', message_id, title: 'Topic', question });
const time = wait('time', 'What time?'), day = wait('day', 'Which day?');
const answer = (line, index = 0) => line.list.children[index].querySelectorAll('button')[1].onclick();

test('1242 stale question gives way to the older ask and a second stale check empties the sheet', async () => {
  const pending = [time, day];
  const line = fixture(async args => args.section
    ? { items: pending.slice(0, 1), next_cursor: null }
    : { counts: { waiting: Number(!!pending.length) } }, {
    reply: async item => { assert.equal(item, pending.shift()); return false; },
  });
  line.paint({ waiting: 1 });
  await line.show('waiting', line.buttons.get('waiting'));
  await answer(line);
  assert.match(line.list.text, /Which day/);
  assert.equal(line.notice.text, '');
  await answer(line);
  assert.equal(line.list.childElementCount, 0);
  assert.equal(line.notice.text, 'Nothing to show.');
  assert.equal(line.host.hidden, true);
});

test('1242 two answers in one dossier settle in order without reopening the sheet', async () => {
  const pending = [time, day], sent = [];
  let send;
  const line = fixture(async args => args.section
    ? { items: pending.slice(0, 1), next_cursor: null }
    : { counts: { waiting: Number(!!pending.length) } }, {
    reply: async (item, host, opener, owns, settle) => {
      send = () => {
        assert.equal(item, pending.shift());
        sent.push(item.message_id);
        return settle();
      };
    },
  });
  line.paint({ waiting: 1 });
  await line.show('waiting', line.buttons.get('waiting'));
  await answer(line);
  await send();
  assert.equal(line.dialog.open, true);
  assert.match(line.list.text, /Which day/);
  assert.equal(line.notice.text, '');
  assert.equal(line.buttons.get('waiting').hidden, false);
  await answer(line);
  await send();
  assert.deepEqual(sent, ['time', 'day']);
  assert.equal(line.notice.text, 'Nothing to show.');
  assert.equal(line.host.hidden, true);
});

test('1242 refresh preserves another draft, replaces a pending More and retries from the fresh cursor', async () => {
  const other = wait('other', 'Which route?');
  const oldPage = Promise.withResolvers(), refresh = Promise.withResolvers();
  const calls = [];
  let send, draft;
  const line = fixture(async args => {
    if (!args.section) return { counts: { waiting: 2 } };
    calls.push(args.cursor);
    if (calls.length === 1) return { items: [time, other], next_cursor: 40 };
    if (calls.length === 2) return oldPage.promise;
    if (calls.length === 3) return refresh.promise;
    if (calls.length === 4) throw Error('Temporary failure');
    return { items: [day], next_cursor: null };
  }, {
    reply: async (item, host, opener, owns, settle) => {
      if (item === time) send = settle;
      else {
        draft = host.ownerDocument.createElement('textarea');
        host.append(draft);
        draft.value = 'My unsent reply';
        draft.focus();
      }
    },
  });
  await line.show('waiting', line.buttons.get('waiting'));
  await answer(line);
  const more = line.more.onclick();
  assert.equal(line.notice.text, '');
  assert.equal(line.more.hidden, false);
  assert.equal(line.more.disabled, true);
  assert.equal(line.more.text, 'Loading…');
  const settled = send();
  assert.equal(line.notice.text, '');
  assert.equal(line.list.childElementCount, 2);
  assert.equal(line.list.children[0].inert, true);
  await answer(line, 1);
  // Other moved beyond the refreshed page while its editor was opening.
  refresh.resolve({ items: [wait('new', 'Which stop?')], next_cursor: 35 });
  await settled;
  oldPage.resolve({ items: [time], next_cursor: 15 });
  await more;
  assert.equal(line.more.disabled, false);
  assert.equal(line.more.text, 'More');
  assert.equal(line.list.childElementCount, 2);
  assert.doesNotMatch(line.list.text, /What time/);
  assert.ok(line.list.contains(draft));
  assert.equal(draft.ownerDocument.activeElement, draft);
  assert.equal(draft.value, 'My unsent reply');
  await line.more.onclick();
  assert.equal(line.more.text, 'Retry');
  await line.more.onclick();
  assert.deepEqual(calls, [undefined, 40, undefined, 35, 35]);
  assert.match(line.list.text, /Which day/);
  assert.ok(line.list.contains(draft));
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

test('1242 revisits the loaded waiting pages after a send and retries a failed refresh', async () => {
  const calls = [], other = wait('route', 'Which route?');
  let send;
  const line = fixture(async args => {
    if (!args.section) return { counts: { waiting: 2 } };
    calls.push(args.cursor);
    if (!args.cursor) return { items: [other], next_cursor: 10 };
    if (calls.length === 4) throw Error('Temporary failure');
    return { items: [calls.length === 2 ? time : day], next_cursor: null };
  }, { reply: async (item, host, opener, owns, settle) => { send = settle; } });
  await line.show('waiting', line.buttons.get('waiting'));
  await line.more.onclick();
  await answer(line, 1);
  await send();
  assert.equal(line.more.text, 'Retry');
  assert.doesNotMatch(line.list.text, /What time/);
  await line.more.onclick();
  assert.deepEqual(calls, [undefined, 10, undefined, 10, undefined, 10]);
  assert.equal(line.list.childElementCount, 2);
  assert.match(line.list.text, /Which route.*Which day/);
  assert.equal(line.more.hidden, true);
});

test('1242 only the initial open displays an opening notice and a continuing wait becomes answerable again', async () => {
  const first = Promise.withResolvers(), refresh = Promise.withResolvers();
  let send, reads = 0;
  const line = fixture(async args => args.section
    ? (++reads === 1 ? first.promise : refresh.promise)
    : { counts: { waiting: 1 } }, {
    reply: async (item, host, opener, owns, settle) => { send = settle; },
  });
  const opening = line.show('waiting', line.buttons.get('waiting'));
  assert.equal(line.notice.text, 'Opening…');
  first.resolve({ items: [time, day], next_cursor: null });
  await opening;
  const [row, sibling] = line.list.children;
  await answer(line);
  const sent = send();
  assert.equal(line.notice.text, '');
  assert.equal(line.list.children[0], row);
  assert.equal(line.list.children[1], sibling);
  assert.equal(row.inert, true);
  const button = row.querySelectorAll('button')[1];
  assert.equal(button.text, 'Sent');
  assert.equal(button.disabled, true);
  refresh.resolve({ items: [time, day], next_cursor: null });
  await sent;
  assert.equal(row.inert, false);
  assert.equal(button.text, 'Answer');
  assert.equal(button.disabled, false);
  assert.equal(line.list.children[0], row);
  assert.equal(line.list.children[1], sibling);
});

test('1242 waiting shows Feed previews and a stale question never claims a send', async () => {
  const items = [wait('first', '**Which route** should open `first`?'),
    wait('next', '> Another choice.\n\n**Which route** should stay `open`?')];
  const refresh = Promise.withResolvers(), started = Promise.withResolvers();
  let stale = false;
  const line = fixture(async args => {
    if (!args.section) return { counts: { waiting: 1 } };
    if (!stale) return { items, next_cursor: null };
    started.resolve();
    return refresh.promise;
  }, { reply: async item => {
    assert.equal(item, items[0]);
    stale = true;
    return false;
  } });
  await line.show('waiting', line.buttons.get('waiting'));
  assert.deepEqual(line.list.querySelectorAll('p').map(p => p.text),
    ['Which route should open first?', 'Which route should stay open?']);
  const check = answer(line);
  await started.promise;
  const button = line.list.children[0].querySelectorAll('button')[1];
  assert.equal(button.disabled, true);
  assert.equal(button.text, 'Answer');
  refresh.resolve({ items: items.slice(1), next_cursor: null });
  await check;
  assert.equal(line.list.childElementCount, 1);
  assert.match(line.list.text, /Which route should stay open/);
});

test('1242 after a dossier moves the next Answer and the topic link use the refreshed destination', async () => {
  const moved = { ...time, topic_id: 'new', title: 'New topic', question: '**What time** on Sunday?' };
  const replies = [], links = [];
  const line = fixture(async args => args.section
    ? { items: [replies.length ? moved : time], next_cursor: null }
    : { counts: { waiting: 1 } }, {
    reply: async item => { replies.push(item.topic_id); return item.topic_id === moved.topic_id; },
    keepReply: async () => true,
    navigate: (section, item) => links.push([section, item.topic_id, item.message_id]),
  });
  await line.show('waiting', line.buttons.get('waiting'));
  await answer(line);
  assert.equal(line.dialog.open, true);
  await answer(line);
  assert.deepEqual(replies, ['t', 'new']);
  const link = line.list.querySelector('button');
  assert.equal(link.text, 'New topic');
  assert.equal(line.list.querySelector('p').text, 'What time on Sunday?');
  await link.onclick();
  assert.deepEqual(links, [['waiting', 'new', 'time']]);
});

test('1242 a moved wait updates beside a focused draft only when the full refresh succeeds', async () => {
  const moved = { ...time, title: 'Moved topic', topic_id: 'moved' };
  const refresh = Promise.withResolvers();
  let reads = 0, draft, send;
  const line = fixture(async args => {
    if (!args.section) return { counts: { waiting: 2 } };
    if (args.cursor) return ++reads === 2 ? refresh.promise : { items: [day], next_cursor: null };
    return { items: [reads ? moved : time], next_cursor: 1 };
  }, { reply: async (item, host, opener, owns, settle) => {
    if (item === time) send = settle;
    else {
      draft = host.ownerDocument.createElement('textarea');
      host.append(draft);
      draft.value = 'Keep this reply';
      draft.focus();
    }
  } });
  await line.show('waiting', line.buttons.get('waiting'));
  await line.more.onclick();
  await answer(line);
  const pending = send();
  await answer(line, 1);
  assert.equal(line.list.querySelector('button').text, 'Topic');
  refresh.resolve({ items: [day], next_cursor: null });
  await pending;
  assert.equal(line.list.querySelector('button').text, 'Moved topic');
  assert.ok(line.list.contains(draft));
  assert.equal(draft.ownerDocument.activeElement, draft);
  assert.equal(draft.value, 'Keep this reply');
});
