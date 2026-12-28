import assert from 'node:assert/strict';
import test from 'node:test';
import { jumpShortcut, jumpRows, jumpPages } from '../web/desktop-jump.mjs';

const ann = { id:'a', name:'Annie' }, bet = { id:'b', name:'Bet' };
const note = (id, agents, direction, words, seq) => ({
  message_id:id, seq, sent_ms:seq, agents, direction, words,
  topic_id:'room', dossier_title:'Planning', dossier_id:'first',
});
const messages = [
  note('first', [ann, bet], 'sent', 'Shift roster', 1),
  note('second', [ann], 'received', 'Agreed', 2),
  note('third', [bet], 'received', 'Delivery tonight', 3),
];
const stars = [{ message_id:'s3', dossier_id:'s1', dossier_title:'Milk', excerpt:'Oats', star:23 },
  { message_id:'s1', dossier_id:'s1', dossier_title:'Milk', excerpt:'Groceries', star:20 }];

test('2053 reserves editor Link, platform chord and IME', () => {
  for (const mac of [true, false]) {
    const event = { key:'k', metaKey:mac, ctrlKey:!mac };
    for (const target of [{isContentEditable:true}, {closest:() => ({})}]) {
      assert.equal(jumpShortcut({...event, target}, mac), false);
      assert.equal(jumpShortcut({...event, target, key:'K', shiftKey:true}, mac), true);
    }
    assert.equal(jumpShortcut(event, mac), true);
    assert.equal(jumpShortcut(event, !mac), false);
    for (const change of [{ altKey:true }, { defaultPrevented:true }, { isComposing:true }, { key:'j' }])
      assert.equal(jumpShortcut({...event, ...change}, mac), false);
  }
});

test('2053 distinct sent and received totals, newest first, drill and filter', () => {
  const rows = (text='', agent=null) => jumpRows(messages, stars, text, agent);
  assert.deepEqual(rows().map(row => row.key), ['agent:b','agent:a','star:s3','star:s1']);
  assert.deepEqual([rows()[0].sent, rows()[0].received], [1,1]);
  assert.deepEqual(rows('annie').map(row => row.key), ['agent:a']);
  assert.deepEqual(rows('Ann', ann).map(row => row.message.message_id), ['second','first']);
  assert.deepEqual(rows('tonight').map(row => row.key), ['agent:b']);
  assert.deepEqual(rows('planning').map(row => row.key), ['agent:b','agent:a']);
  assert.deepEqual(rows('agreed', ann).map(row => row.key), ['message:second']);
  assert.deepEqual(rows('oats').map(row => row.key), ['star:s3']);
  assert.equal(rows('not present').length, 0);
});

test('2053 respects page boundaries and abandons a stale load', async () => {
  const controller = new AbortController(), pages = [];
  const read = async (name, args) => {
    assert.equal(name, 'jump_today');
    assert.equal(args.time_zone, 'UTC');
    return args.cursor ? {items:[messages[0]], next_cursor:null} : {items:[], next_cursor:[9,4]};
  };
  await jumpPages(read, 'jump_today', {time_zone:'UTC'}, controller.signal, rows => pages.push(...rows));
  assert.deepEqual(pages, [messages[0]]);
  await jumpPages(async () => { controller.abort(); return { items:stars }; }, 'stars', {}, controller.signal,
    () => assert.fail('stale response'));
});

test('2053 remote word matches, multiple hits and unavailable stars', () => {
  assert.deepEqual(jumpRows(messages, stars, 'ann').map(row => row.key), ['agent:b','agent:a']);
  const hidden = [...messages.map(m => ({...m, withheld:true})), ...messages.map(m => ({...m, removal:{}}))];
  assert.deepEqual(jumpRows(hidden, [{...stars[0], withheld:true}, {...stars[1], removal:{}}], ''), []);
  const found = new Set(['first']);
  assert.deepEqual(jumpRows(messages, stars, 'long text', ann, found).map(r => r.key), ['message:first']);
  assert.deepEqual(jumpRows(messages, [...stars].reverse(), 'milk').map(r => r.key), ['star:s3','star:s1']);
});
