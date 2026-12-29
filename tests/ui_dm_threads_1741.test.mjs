import test from 'node:test';
import assert from 'node:assert/strict';
import { bubbleRows } from '../web/direct-messages.mjs';

const today = new Date(2026, 11, 17, 12);
const msg = (n, fields = {}) => ({
  id:'m'+n, seq:n*100, sent_ms:+today+n*60000, author_id:'maya', body:'Message '+n, ...fields,
});
const reply = (n, fields) => msg(n, {reply_to:'m0', author_id:'me', ...fields});
const rows = (messages, gaps, groupSender) => bubbleRows(messages, 'me', null, today, gaps, groupSender);

test('nearby replies use visible positions and keep the run clean in a pair', () => {
  const hidden = msg(1, {author_id:'me', intent:'ask', withdrawal:{by:'me'}});
  const visible = rows([reply(3), msg(0), hidden, reply(2)]);
  assert.deepEqual(visible.map(row=>row.group), ['single','first','last']);
  for (const row of visible) {
    assert.ok(!row.parent && !row.thread && !row.name && !row.face);
  }
});

test('the third position shows parent context and the original lists its displayed replies in order', () => {
  const [original, near, , far, later] = rows([msg(0), reply(1), msg(2), reply(3), reply(4)]);
  assert.deepEqual(far.parent, {text:'Message 0', mine:false, disabled:false});
  assert.equal(later.parent.text, 'Message 0');
  assert.ok(!near.parent);
  assert.deepEqual(original.thread.map(item => item.id), ['m1','m3','m4']);
  assert.equal(rows([msg(0),reply(1),msg(2),reply(3,{removal:{}})])[0].thread, undefined);
});

test('parent side follows its author across days, unloaded ranges and evictions', () => {
  const original = msg(0,{author_id:'me'});
  const incoming = reply(1,{author_id:'maya',reply_to_author:'me',reply_to_excerpt:'Earlier text'});
  assert.ok(rows([{...original,sent_ms:+today-86400000},incoming])[1].parent.mine);
  assert.ok(rows([original,incoming],new Map([[incoming.seq,{}]]))[1].parent.mine);
  assert.deepEqual(rows([incoming])[0].parent, {text:'Earlier text',mine:true,disabled:false});
  assert.ok(!rows([original,incoming])[1].parent);
});

test('hidden, retracted and withheld messages never leak excerpts or enter a thread', () => {
  const hidden = msg(0, {author_id:'me', intent:'ask', withdrawal:{by:'me'}});
  const [child] = rows([hidden,reply(1,{reply_to_excerpt:'stale words'})]);
  assert.equal(child.parent.text,'Message unavailable');
  assert.equal(child.parent.disabled,true);
  for (const fields of [{reply_to_removal:{}},{reply_to_withheld:true},{reply_to_withdrawn:true}]) {
    const visible = rows([msg(0),msg(1),msg(2),reply(3,{...fields,reply_to_excerpt:'old words'})]);
    assert.equal(visible[3].parent.text,'Message unavailable');
    assert.equal(visible[3].parent.disabled,true);
    assert.ok(!visible[0].thread);
  }
  const visible = rows([msg(0),msg(1),msg(2),reply(3),reply(4,{withheld:true}),reply(5,{withdrawal:{}})]);
  assert.deepEqual(visible[0].thread.map(item=>item.id),['m3']);
  assert.ok(!visible[4].parent && !visible[5].parent);
});

test('only incoming group runs have names and faces, with timestamps only at breaks', () => {
  const people = {maya:['Maya Chen','MC'], jo:['Jo Lin','JL']};
  const group = rows([msg(0),msg(1),msg(2),msg(3,{author_id:'jo'}),msg(63,{author_id:'me'}),msg(64,{author_id:'me'})],
    undefined, id=>({name:people[id][0],face:people[id][1]}));
  assert.deepEqual(group.map(row=>row.name),['Maya Chen',undefined,undefined,'Jo Lin',undefined,undefined]);
  assert.deepEqual(group.map(row=>row.face),[undefined,undefined,'MC','JL',undefined,undefined]);
  assert.deepEqual(group.map(row=>row.day),['Today',null,null,null,'Today',null]);
});

test('a reply count ends the original run even when the same sender continues', () => {
  const messages = [msg(0),msg(1),msg(2),msg(3),reply(4,{reply_to:'m1'})];
  const group = rows(messages, undefined, () => ({name:'Maya Chen', face:'MC'}));
  assert.deepEqual(group[1].thread.map(item=>item.id),['m4']);
  assert.deepEqual(group.map(row=>row.group),['first','last','first','last','single']);
  assert.deepEqual(group.map(row=>row.name),['Maya Chen',undefined,'Maya Chen',undefined,undefined]);
  assert.deepEqual(group.map(row=>row.face),[undefined,'MC',undefined,'MC',undefined]);
  assert.deepEqual(rows(messages).map(row=>row.group),group.map(row=>row.group));
  assert.deepEqual(rows(messages.slice(0,4)).map(row=>row.group),['first','middle','middle','last']);
});
