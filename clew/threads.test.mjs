import test from 'node:test';
import assert from 'node:assert/strict';
import { threadInfo, chooseThread, openerTitle, publicTarget, threadsOf } from './src/threads.mjs';

const root = (id, order) => ({ id, seq: id, sent_ms: id * 1000, body: 'Title ' + id,
  author_id: 'maple', stack_position: { at: { acts: 1, messages: 3 }, root_id: id, order_key: order, order_tie: id } });
const reply = (id, to) => ({ ...root(id, 0), stack_position: to.stack_position, reply_to: to.id });
const list = (...items) => threadsOf({ reader: 'reader', messages: new Map(items.map(m => [m.id, m])) });

test('saved thread order survives opening a thread with a new reply', () => {
  const one = root(1, 5), two = root(2, 7), three = root(3, 6);
  const before = list(one, two, three);
  const after = list(one, two, three, reply(5, two), reply(4, one), reply(6, one));
  assert.deepEqual(before.map(g => g.id), [2, 3, 1]);
  assert.deepEqual(after.map(g => g.id), before.map(g => g.id));
  assert.deepEqual(after.flatMap(g => g.messages.map(m => m.id)), [2, 5, 3, 1, 4, 6]);
});

test('new starts after the preceding time, ignoring own and taken messages', () => {
  const first = root(1, 8);
  const [group] = list(first, { ...reply(2, first), unread: true, author_id: 'reader' },
    { ...reply(3, first), unread: true }, { ...reply(4, first), unread: true, removal: {} },
    { ...reply(5, first), unread: true });
  assert.equal(group.newAt, 3);
  assert.equal(group.readTo, 2000);
  assert.equal(group.count, 2);
});

test('the link wins on entry and another thread cannot steal a live visit or draft', () => {
  const one = root(1, 8), two = root(2, 7);
  const groups = list(one, two, reply(3, one), { ...reply(4, two), whisper: true });
  assert.equal(chooseThread(groups).id, 2);
  assert.equal(chooseThread(groups, 3).id, 1);
  assert.equal(chooseThread(groups, null, 1).id, 1);
  assert.equal(publicTarget(groups[1], 3), 2);
  assert.equal(publicTarget(groups[1], 4), 2);
  assert.equal(publicTarget(groups[0], 1), 1);
});

test('a closed topic stays on its list through arrivals but an explicit message opens even a done thread', () => {
  const done = root(3, 10);
  Object.assign(done.stack_position, { below: true, aside_done: { manual: true } });
  const only = list(done);
  assert.equal(chooseThread(only), null);
  const open = root(1, 2);
  const both = list(open, done, reply(4, done));
  assert.equal(chooseThread(both).id, 1);
  assert.equal(chooseThread(both, null, null), null);
  assert.equal(chooseThread(both, 4, null).id, 3);
  assert.equal(chooseThread(both, null, 3).id, 3);
  assert.equal(chooseThread(list(open, reply(5, open)), null, null), null);
});

test('automatic thread names read the label of a written link in either view', () => {
  const [thread] = list({ ...root(1, 1), body: '[Source](https://example.org/plan) and **two tasks**.' });
  assert.equal(thread.title, 'Source and two tasks.');
});

test('a URL longer than the title budget leaves its label and the words that follow', () => {
  const body = '> Quoted first\n\n[Source](https://example.org/' + 'a'.repeat(450) + ') and **two tasks**.';
  const [thread] = list({ ...root(1, 1), body });
  assert.equal(thread.title, 'Source and two tasks.');
  const [long] = list({ ...root(2, 1), body: body + ' more'.repeat(80) });
  assert.match(long.title, /^Source and two tasks\. more.*…$/);
  assert(long.title.length <= 200);
});

test('labels are inline text and never turn into a different opening block', () => {
  for (const label of ['1. First', '> Approval required', '# Notes', '- Status', '~~Done~~', 'A & B']) {
    for (const length of [3, 450]) {
      const line = '[' + label + '](https://example.org/' + 'x'.repeat(length) + ')';
      const title = label.replaceAll('~~', '');
      for (const [body, expected] of [
        [line + '\n\nLater words', title],
        ['> quoted\n\n- ' + line, title],
        ['> ' + line, '“' + title + '”'],
        ['## Before ' + line + ' after', 'Before ' + title + ' after'],
      ]) assert.equal(list({ ...root(1, 1), body })[0].title, expected);
    }
  }
});

test('Reader uses the first plain line without changing the source or decorating quotes and tables', () => {
  for (const [body, expected] of [
    ['> Earlier words\n\n**Our reply**\n\nLater', 'Our reply'],
    ['> > **Blue** boat', 'Blue boat'],
    ['>\n\n> **North**', 'North'],
    ['**First\nline** matters', 'First'],
    ['**First', '**First'],
    ['## **This week**\n\n| Orchard | ETA |\n| --- | --- |', 'This week'],
    ['[The **plan**](https://example.org/source) for today', 'The plan for today'],
    ['| **Orchard** | [ETA](https://example.org) |\n| --- | --- |\n| North | 2 |', 'Orchard ETA'],
    ['| | |\n| --- | --- |\n| North | 2 |', 'North 2'],
    ['- **First** stop\n- Second stop', 'First stop'],
    ['[> North](https://example.org) | South', '> North | South'],
    ['   ', ''],
  ]) {
    const item = Object.freeze({ body });
    assert.equal(openerTitle(item, { reader: true }), expected);
  }
  for (const [body, expected] of [
    ['[Pier](https://example.org/plan', 'Pier'],
    ['[Pier](<https://example.org/plan', 'Pier'],
    ['[Pier](<https://example.org/plan>', 'Pier'],
    ['[Pier](https://example.org/wiki/Pier_(East', 'Pier'],
    ['[Pier](https://example.org/plan) opens', 'Pier opens'],
    ['[Pier](some words', '[Pier](some words'],
    ['~~~\nhandlers[i](value)\n~~~\n\nLater', 'handlers[i](value)'],
    ['`handlers[i](value)`', 'handlers[i](value)'],
    ['`[Pier](some`\nLater', '[Pier](some'],
  ]) {
    assert.equal(openerTitle({ body, preview: true }, { reader: true }), expected);
  }
  assert.equal(list({ ...root(1, 1), body: '> Blue boat' })[0].title, '“Blue boat”');
  assert.equal(list({ ...root(1, 1), body: '| Boat | ETA |\n| --- | --- |' })[0].title, 'Boat | ETA');
});

test('Reader keeps the same table words when a preview cuts the first populated row', () => {
  const link = '[Plan](https://example.org/' + 'a'.repeat(1100) + ')';
  for (const [body, expected] of [
    ['| Place | Link |\n| --- | --- |\n| North | ' + link + ' |', 'Place Link'],
    ['| | |\n| --- | --- |\n| North | ' + link + ' |', 'North Plan'],
    ['| | |\n| --- | --- |\n| | |\n| A \\| B | ' + link + ' |', 'A | B Plan'],
    ['> | | |\n> | --- | --- |\n> | **North** | ' + link + ' |', 'North Plan'],
    ['North | ' + link, 'North | Plan'],
    ['| | |\n| --- | --- |\n\nNorth | ' + link, 'North | Plan'],
  ]) {
    assert.equal(openerTitle({ body }, { reader: true }), expected);
    assert.equal(openerTitle({ body: body.slice(0, 1024), preview: true }, { reader: true }), expected);
  }
});

test('thread links show a lower bound while part of a thread is missing', () => {
  const head = root(1, 1);
  const [group] = list(head, { ...reply(3, head), unread: true });
  assert.match(threadInfo(group, new Map([[1, 3]])), /\n1\+ new$/);
  assert.match(threadInfo(group, new Map([[1, 2]])), /\n1 new$/);
  assert.doesNotMatch(threadInfo(list(head)[0]), /new/);
});
