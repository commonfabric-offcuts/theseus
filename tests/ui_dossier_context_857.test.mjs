import { withReaderArchive } from './fixtures/reader_archive.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument, Element } from './fixtures/mini_dom.mjs';
import { arrangeStacks, repaintStackReading, stackState, setLevel, levelOf, foldedClick, foldableClosedReply, drawn, headClick, firstCoverReading, reveal } from '../web/reply-stacks.mjs';
const query = Element.prototype.querySelectorAll;
Element.prototype.querySelectorAll = function(selector) {
  if (selector === '*') return [...this.descendants()];
  if (selector.includes(', ')) return [...new Set(selector.split(', ').flatMap(part => this.querySelectorAll(part)))];
  const values = [...selector.matchAll(/\[data-([\w-]+)=([^\]]+)\]/g)];
  if (values.length) return this.querySelectorAll(selector.replace(/\[data-([\w-]+)=([^\]]+)\]/g, '[data-$1]')).filter(e => values.every(([, key, value]) => e.dataset[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] === value.replace(/[\"']/g, '')));
  const parts = selector.split(' > ');
  if (parts.length > 2) return query.call(this, parts.slice(0, 2).join(' > ')).flatMap(child => child.querySelectorAll(':scope > ' + parts.slice(2).join(' > ')));
  return query.call(this, selector);
};
Object.defineProperties(Element.prototype, {
  firstElementChild: { get() { return this.children[0] ?? null; } },
  nextElementSibling: { get() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; } },
  parentElement: { get() { return this.parent; } },
  style: { get() { return { setProperty() {}, removeProperty() {} }; } },
});
Element.prototype.hasAttribute = function(name) { return this.getAttribute(name) !== null; };
Element.prototype.contains = function(node) { return node === this || [...this.descendants()].includes(node); };


import { gather, rowsOf, shown } from '../web/stack-order.mjs';
const message=(seq,reply_to=null,extra={})=>({id:'m'+seq,seq,topic_id:'t',author_id:'human',body:'Message '+seq,reply_to,acts:{},...extra});
const sample=()=>[message(1),message(2,'m1'),message(3,'m2'),message(4,'m1'),message(5,'m1')];
const visible=rows=>rows.filter(r=>r.kind==='reply').map(r=>[r.item.id,r.folded]);
function fixture(items=sample(), unreadIds=['m3'], on={}, options={}) {
 const doc=miniDocument();withReaderArchive(doc);
 const list=doc.createElement('div');list.root=true;
 const messages=new Map(),cards=new Map();let unread=new Set(unreadIds),acts=0;
 const add=item=>{const card=doc.createElement('button');card.className='message-card';card.dataset.id=item.id;card.dataset.seq=String(item.seq);
 const author=doc.createElement('span');author.className='message-author';author.textContent=item.author_id;
 const body=doc.createElement('span');body.className='message-preview';body.textContent=item.body;card.append(author,body);list.append(card);cards.set(item.id,card);messages.set(item.id,item);return card;};
 items.forEach(add);
 const draw=()=>arrangeStacks(list,messages,{doc,viewer:'reader',unread:x=>unread.has(x.id),...options,on:{unfold:()=>{acts++;},...on}});
 const state=stackState(list);state.again=draw;
 return {doc,list,messages,cards,state,draw,add,read:()=>unread.clear(),acts:()=>acts};
}
test('857 a fresh ordinary dossier opens; quiet agents and explicit choices keep their levels',()=>{
 const state={levels:new Map(),coordination:new Set(['agent'])};
 assert.equal(levelOf(state,'human'),'open');assert.equal(levelOf(state,'agent'),'head');
 state.levels.set('human','folded');state.levels.set('agent','open');
 assert.equal(levelOf(state,'human'),'folded');assert.equal(levelOf(state,'agent'),'open');
 const f=fixture();f.draw();assert.equal(f.state.sections.get('m1').dataset.headOpen,'true');
 const head=f.cards.get('m1').querySelector('.stack-head');
 assert.equal(headClick(f.list,f.cards.get('m1'),{target:head}),true);
 assert.equal(levelOf(f.state,'m1'),'folded','a default-open head can collapse on its first click');
});
test('857 collapsed new reply brings only its hidden parent as a folded row and correct count',()=>{
 const [stack]=gather(sample()),kept=x=>x.id==='m3',opts={level:'folded',kept,unread:kept};
 const rows=rowsOf(stack,opts);
 assert.deepEqual(visible(rows),[['m2',true],['m3',false],['m5',false]]);
 assert.deepEqual(rows.filter(r=>r.kind==='fold').map(r=>[r.words,r.items.map(x=>x.id)]),[['1 more reply',['m4']]]);
 assert.equal(shown(stack,stack.replies[0],{...opts,newReply:kept}),true);
 assert.deepEqual(visible(rowsOf(stack,{level:'head',kept,unread:kept})),[]);
 assert.equal(rowsOf(stack,{...opts,peeked:x=>x.id==='m2'}).find(r=>r.item?.id==='m2').folded,false);
});
test('857 join parent wins; root and already-visible parent add no extra fold; no recursive ancestors',()=>{
 const items=sample();items[2].acts={joined:{into:'m4',by:'human'}};
 let [stack]=gather(items),kept=x=>x.id==='m3';
 assert.deepEqual(visible(rowsOf(stack,{kept,unread:kept})),[['m3',false],['m4',true],['m5',false]]);
 items[2].acts={};items[1].acts={starred:true};[stack]=gather(items);
 assert.deepEqual(visible(rowsOf(stack,{kept,unread:kept})),[['m2',false],['m3',false],['m5',false]]);
 [stack]=gather([message(1),message(2,'m1'),message(3,'m2'),message(4,'m3'),message(5,'m1')]);kept=x=>x.id==='m4';
 assert.deepEqual(visible(rowsOf(stack,{kept,unread:kept})),[['m3',true],['m4',false],['m5',false]]);
 kept=x=>x.id==='m5';assert.deepEqual(visible(rowsOf(stack,{kept,unread:kept})),[['m5',false]]);
});
test('857 actual context row survives reading, peeks without Core, and follows the current parent',()=>{
 const f=fixture();f.state.levels.set('m1','folded');f.draw();
 assert.equal(f.cards.get('m2').hidden,false);assert.equal(f.cards.get('m2').dataset.folded,'true');assert.equal(drawn(f.list,'m2'),true);
 f.read();f.draw();assert.equal(f.cards.get('m2').hidden,false,'reading the child keeps its context');
 assert.equal(foldedClick(f.list,f.cards.get('m2'),{target:f.cards.get('m2')}),true);
 assert.equal(f.cards.get('m2').dataset.folded,'false');assert.equal(f.acts(),0);assert.deepEqual(f.messages.get('m2').acts,{});
 f.messages.set('m3',{...f.messages.get('m3'),acts:{joined:{into:'m4',by:'human'}}});f.draw();
 assert.equal(f.cards.get('m2').hidden,true);assert.equal(f.cards.get('m4').dataset.folded,'true');
 setLevel(f.state,f.state.stacks[0],'folded');f.draw();assert.equal(f.cards.get('m4').hidden,true,'new-view reset clears read context');
});
test('857 a read star alone creates no parent context',()=>{
 const items=sample();items[2].acts={starred:true};const f=fixture(items);f.read();f.state.levels.set('m1','folded');f.draw();
 assert.equal(f.cards.get('m2').hidden,true);f.messages.set('m3',{...f.messages.get('m3'),acts:{}});f.draw();assert.equal(f.cards.get('m2').hidden,true);
});

test('857 returning to the tab preserves default open but folds an explicit open off screen',async()=>{
 const {StackFeed}=await import('../web/stack-feed.mjs');
 const f=fixture();f.draw();
 const feed={list:f.list,state:f.state,undos:[],actsOf:()=>({}),entryFor:id=>f.cards.get(id),arrange:f.draw,focusOn(){}};
 StackFeed.prototype.cameBack.call(feed,()=>false);
 assert.equal(levelOf(f.state,'m1'),'open');
 assert.equal(f.state.levels.has('m1'),false,'coming back must not create a level choice');
 assert.equal(f.state.sections.get('m1').dataset.headOpen,'true');
 setLevel(f.state,f.state.stacks[0],'folded');f.draw();
 const menu=StackFeed.prototype.menuItems.call(feed,f.messages.get('m1'));
 const showAll=menu.first.find(x=>x.label==='Show all messages');assert.ok(showAll);showAll.act();
 assert.equal(f.state.levels.get('m1'),'open');
 f.state.unreadKept.add('m3');f.read();
 StackFeed.prototype.cameBack.call(feed,()=>true);
 assert.equal(f.state.levels.get('m1'),'open','an on-screen explicit open stays open');
 StackFeed.prototype.cameBack.call(feed,()=>false);
 assert.equal(f.state.levels.get('m1'),'folded','off-screen explicit open retains its old behavior');
 assert.equal(f.state.unreadKept.size,0,'off-screen read retention is released');
});

test('857 the actual menu and seven-message window agree with default open',async()=>{
 const {StackFeed}=await import('../web/stack-feed.mjs');
 const f=fixture(Array.from({length:10},(_,i)=>message(i+1,i?'m1':null)));f.draw();
 assert.equal(f.state.sections.get('m1').dataset.headOpen,'false','earlier root stays represented by its tab');
 assert.equal(f.state.sections.get('m1').querySelector('.stack-earlier-words')?.textContent,'3 earlier messages');
 const feed={list:f.list,state:f.state,undos:[],actsOf:()=>({}),entryFor:id=>f.cards.get(id),arrange:f.draw,focusOn(){}};
 for(const phone of [false,true]){
   f.state.levels.clear();f.draw();
   const menu=StackFeed.prototype.menuItems.call(feed,f.messages.get('m1'),{phone});
   const action=menu.first.find(x=>x.label==='Show latest and unread replies');assert.ok(action);action.act();assert.equal(levelOf(f.state,'m1'),'folded');
 }
});
test('857 absent parents do not invent context and peeks leave saved folds unchanged',()=>{
 const [missing]=gather([message(1),message(2,'missing',{stack_position:{root_id:'m1'}}),message(3,'m1')]);
 assert.deepEqual(visible(rowsOf(missing,{kept:()=>true,unread:()=>true})),[['m2',false],['m3',false]]);
 const items=sample();items[1].acts={folded:true};const f=fixture(items);f.state.levels.set('m1','folded');f.draw();
 foldedClick(f.list,f.cards.get('m2'),{target:f.cards.get('m2')});assert.deepEqual(f.messages.get('m2').acts,{folded:true});assert.equal(f.acts(),0);
});

test('857 ordinary saved folds and already-visible parents retain their existing behavior',()=>{
 const [stack]=gather(sample()),kept=x=>['m2','m3'].includes(x.id),unread=x=>x.id==='m3';
 assert.deepEqual(visible(rowsOf(stack,{kept,unread})),[['m2',false],['m3',false],['m5',false]]);
 const f=fixture();f.read();f.messages.get('m5').acts={folded:true};f.state.levels.set('m1','folded');f.draw();
 assert.equal(foldedClick(f.list,f.cards.get('m5'),{target:f.cards.get('m5')}),true);assert.equal(f.acts(),1,'saved fold still goes through its existing owner');
});

test('857 explicit recollapse hides the context of the read latest reply',()=>{
 const items=sample();items[4].reply_to='m2';
 const f=fixture(items,['m5']);f.state.levels.set('m1','folded');f.draw();
 assert.equal(f.cards.get('m2').hidden,false);
 f.read();f.draw();assert.equal(f.cards.get('m2').hidden,false);
 setLevel(f.state,f.state.stacks[0],'folded');f.draw();assert.equal(f.cards.get('m5').hidden,false);assert.equal(f.cards.get('m2').hidden,true);assert.equal(f.state.contextRows.has('m2'),false);
});

test('a closed dossier keeps its starred reply, active writing and saved latest fold', () => {
  const items = sample();
  items[1].acts = { starred: true };
  items[4].acts = { folded: true };
  const f = fixture(items);
  f.state.levels.set('m1', 'folded');
  f.cards.get('m4').setAttribute('data-card-reply', 'true');
  f.draw();
  assert.equal(f.cards.get('m2').hidden, false);
  assert.equal(f.cards.get('m3').hidden, false);
  assert.notEqual(f.cards.get('m3').dataset.folded, 'true');
  assert.equal(f.cards.get('m4').hidden, false);
  assert.equal(f.cards.get('m5').hidden, false);
  assert.equal(f.cards.get('m5').dataset.folded, 'true');
  assert.match(f.state.sections.get('m1').querySelector('.stack-new-action').textContent, /1 new/);
});

test('974 a quiet header draws its new and latest replies without opening the chevron', () => {
  const f = fixture(sample(), ['m3'], {}, { quiet: () => true });
  f.state.showCoordination = true;
  f.draw();
  const section = f.state.sections.get('m1');
  assert.equal(section.querySelector('.stack-toggle').dataset.state, 'head');
  assert.match(section.querySelector('.stack-new-action').textContent, /1 new/);
  for (const id of ['m3', 'm5']) {
    assert.equal(f.cards.get(id).hidden, false);
    assert.equal(drawn(f.list, id), true);
  }
  f.read();
  f.draw();
  assert.equal(section.querySelector('.stack-new-action'), null);
  assert.equal(f.cards.get('m3').hidden, false);
  setLevel(f.state, f.state.stacks[0], 'head');
  f.draw();
  assert.equal(f.cards.get('m3').hidden, true);
  assert.equal(f.cards.get('m5').hidden, true);
});

test('429 the closed cover leads to a chronologically folded record that peeks without a saved fold', () => {
 const items = sample();
 items[0].acts = { cover: { stands: 'Field notes are ready to check.' } };
 for (const item of items) item.sent_ms = 1796400000000 + item.seq;
 const f = fixture(items, []);
 f.state.levels.set('m1', 'folded');
 f.draw();
 const section = f.state.sections.get('m1');
 const cover = section.querySelector('.dossier-cover'), record = section.querySelector('.stack-record-toggle');
 assert.ok(cover && record);
 assert.equal(record.getAttribute('aria-expanded'), 'false');
 assert.equal(drawn(f.list, 'm5'), false);
 assert.equal(f.cards.get('m5').hidden, true);
 record.onclick();
 assert.equal(record.getAttribute('aria-expanded'), 'true');
 assert.deepEqual(section.querySelectorAll('.stack-record-row').map(row => row.querySelector('.folded-words').textContent),
   ['Message 1', 'Message 2', 'Message 3', 'Message 4', 'Message 5']);
 const newest = f.cards.get('m5');
 assert.equal(drawn(f.list, 'm5'), true);
 assert.equal(foldedClick(f.list, newest, { target: newest }), true);
 assert.equal(newest.dataset.folded, 'false');
 assert.equal(f.acts(), 0);
 record.onclick();
 assert.equal(newest.hidden, true);
 record.onclick();
 assert.equal(newest.dataset.folded, 'true');
});

test('468 an arrival updates the closed Record preview in place and opening lands on that message',()=>{
 const items=sample();
 items[0].acts.cover={stands:'Field notes are ready to check.'};
 for(const item of items) item.sent_ms=1796400000000+item.seq;
 const focused=[];
 const f=fixture(items,['m4'],{focusRecordMessage:id=>focused.push(id)});
 f.state.levels.set('m1','folded');
 f.draw();
 const section=f.state.sections.get('m1');
 const button=section.querySelector('.stack-record-toggle');
 const preview=button.querySelector('.stack-record-preview');
 assert.equal(preview.querySelector('.folded-words').textContent,'Message 5');
 assert.equal(preview.dataset.unread,'false');
 const unreadCount=section.querySelector('.stack-fresh');
 assert.equal(unreadCount.textContent,' · 1 new');
 assert.equal(unreadCount.getAttribute('aria-label'),'Open and read the newest new message');
 f.messages.set('m4',{...items[3],seq:6,sent_ms:1796400000006,body:'A new field note'});
 f.draw();
 assert.equal(section.querySelector('.stack-record-preview'),preview);
 assert.equal(f.cards.get('m4').hidden,false);
 assert.equal(preview.querySelector('.folded-words').textContent,'Message 5');
 assert.equal(preview.querySelector('.stack-record-time').dataset.ms,'1796400000005');
 assert.equal(preview.dataset.unread,'false');
 f.messages.set('m2',{...items[1],seq:7,sent_ms:1796400000007,body:'Latest read note'});
 f.draw();
 assert.equal(preview.querySelector('.folded-words').textContent,'Latest read note');
 assert.equal(focused.length,0,'an arrival does not navigate');
 button.onclick();
 assert.deepEqual(focused,['m2']);
 assert.equal(preview.hidden,true);
 assert.equal(drawn(f.list,'m4'),true);
});

test('429 a first cover keeps the on-screen newest reply whole until Record is closed again', () => {
 const f = fixture(sample(), []);
 f.doc.defaultView = { innerHeight: 800 };
 const reading = f.cards.get('m5');
 reading.getBoundingClientRect = () => ({ top: 80, bottom: 200, height: 120 });
 f.state.levels.set('m1', 'folded');
 f.draw();
 assert.equal(reading.hidden, false);
 f.messages.set('m1', { ...f.messages.get('m1'), acts: { cover: { stands: 'Ready for review.' } } });
 f.draw();
 const record = f.state.sections.get('m1').querySelector('.stack-record-toggle');
 assert.equal(record.getAttribute('aria-expanded'), 'false');
 assert.equal(reading.hidden, false);
 assert.notEqual(reading.dataset.folded, 'true');
 record.onclick();
 assert.notEqual(reading.dataset.folded, 'true');
 record.onclick();
 assert.equal(reading.hidden, true);
});

test('429 the dossier menu closes covered stacks to the card and record', async () => {
 const { StackFeed } = await import('../web/stack-feed.mjs');
 const f = fixture(sample(), []);
 const feed = { list: f.list, state: f.state, undos: [], actsOf: () => ({}),
   entryFor: id => f.cards.get(id), arrange: f.draw, focusOn() {} };
 const levelAction = () => StackFeed.prototype.menuItems.call(feed, f.messages.get('m1')).first.find(choice => choice.key === 'level');
 f.draw();
 assert.equal(levelAction().label, 'Show latest and unread replies');
 f.messages.set('m1', { ...f.messages.get('m1'), acts: { cover: { stands: 'Ready for review.' } } });
 f.draw();
 assert.equal(levelAction().label, 'Close dossier');
 levelAction().act();
 assert.equal(f.state.sections.get('m1').querySelector('.stack-record-toggle').getAttribute('aria-expanded'), 'false');
 assert.equal(levelAction().label, 'Show all messages');
});

test('429 audit a first cover holds the older unread reply in view with the newest offscreen', () => {
 const f = fixture(sample(), ['m3', 'm4']);
 f.doc.defaultView = { innerHeight: 800 };
 const reading = f.cards.get('m3');
 reading.getBoundingClientRect = () => ({ top: 80, bottom: 200, height: 120 });
 for (const id of ['m4', 'm5']) f.cards.get(id).getBoundingClientRect = () => ({ top: 850, bottom: 970, height: 120 });
 f.state.levels.set('m1', 'folded');
 f.draw();
 const section = f.state.sections.get('m1');

 assert.equal(reading.hidden, false);
 assert.notEqual(reading.dataset.folded, 'true');
 f.messages.set('m1', { ...f.messages.get('m1'), acts: { cover: { stands: 'Ready for review.' } } });
 f.draw();
 const record = section.querySelector('.stack-record-toggle');
 assert.equal(record.getAttribute('aria-expanded'), 'false');
 assert.equal(reading.hidden, false, 'the reader keeps the older visible reply');
 assert.notEqual(reading.dataset.folded, 'true');
 assert.equal(f.cards.get('m4').hidden, false, 'even an offscreen unread reply stays whole under a first cover');
 assert.equal(f.cards.get('m5').hidden, true);
 record.onclick();
 assert.notEqual(reading.dataset.folded, 'true');
 record.onclick();
 assert.equal(reading.hidden, false, 'an explicit Record close still shows unread replies');
 f.read();
 setLevel(f.state, f.state.stacks[0], 'folded');
 f.draw();
 assert.equal(reading.hidden, true, 'a fresh fold releases the read reply');
});

test('429 a first-cover repaint anchors a surviving reply when the old one is withdrawn', () => {
 const items = sample();
 items[2].intent = 'ask';
 items[2].author_id = 'reader';
 const f = fixture(items, ['m3', 'm4']);
 f.doc.defaultView = { innerHeight: 800 };
 f.doc.querySelector = () => null;
 f.list.ownerDocument = f.doc;
 const withdrawn = f.cards.get('m3'), reading = f.cards.get('m4');
 withdrawn.getBoundingClientRect = () => ({ top: 80, bottom: 200, height: 120 });
 reading.getBoundingClientRect = () => ({ top: 220, bottom: 340, height: 120 });
 f.state.levels.set('m1', 'folded');
 f.draw();

 assert.equal(withdrawn.hidden, false);
 assert.equal(reading.hidden, false);
 const projected = () => f.messages;
 assert.equal(firstCoverReading(f.list, withdrawn, projected), null);
 f.messages.set('m1', { ...items[0], acts: { cover: { stands: 'Ready for review.' } } });
 assert.equal(firstCoverReading(f.list, withdrawn, projected), withdrawn);
 f.messages.set('m3', { ...items[2], withdrawal: { at_ms: 10 } });
 assert.equal(firstCoverReading(f.list, withdrawn, projected)?.dataset.id, reading.dataset.id);
});

for (const expanded of [true, false]) test(`429 audit an unstar keeps the earlier reply whole in ${expanded ? 'an open' : 'a folded'} Record`, () => {
 const items = sample();
 items[0].acts = { cover: { stands: 'Ready for review.' } };
 items[1].acts = { starred: true, folded: true };
 items[2].acts = { starred: true };
 const f = fixture(items, []);
 f.doc.defaultView = { innerHeight: 800 };
 const reading = f.cards.get('m2'), offscreen = f.cards.get('m3');
 reading.getBoundingClientRect = () => ({ top: 80, bottom: 200, height: 120 });
 offscreen.getBoundingClientRect = () => ({ top: 850, bottom: 970, height: 120 });
 f.state.levels.set('m1', 'folded');
 f.draw();
 const record = f.state.sections.get('m1').querySelector('.stack-record-toggle');
 if (expanded) record.onclick();
 assert.notEqual(reading.dataset.folded, 'true');
 f.messages.set('m2', { ...items[1], acts: { starred: false, folded: true } });
 f.messages.set('m3', { ...items[2], acts: { starred: false } });
 f.draw();
 assert.equal(reading.dataset.starred, 'false');
 assert.notEqual(reading.dataset.folded, 'true', 'losing the star does not replace the card under the reader');
 if (expanded) assert.equal(offscreen.dataset.folded, 'true', 'an offscreen reply resumes its Record row on unstar');
 else assert.equal(offscreen.hidden, true, 'an offscreen reply loses its spot in the folded Record');
 f.draw();
 assert.notEqual(reading.dataset.folded, 'true', 'the local hold survives subsequent repainting');
 if (!expanded) record.onclick();
 record.onclick();
 assert.equal(reading.hidden, true);
 record.onclick();
 assert.equal(reading.dataset.folded, 'true');
 assert.equal(f.messages.get('m2').acts.folded, true, 'the personal fold stayed saved throughout');
});

test('802 closing the Record keeps the separate jump peek for this visit', () => {
  const items = sample();
  items[0].acts.cover = { stands: 'Field notes are ready to check.' };
  const f = fixture(items, []);
  f.state.levels.set('m1', 'folded');
  f.draw();
  const section = f.state.sections.get('m1'), record = section.querySelector('.stack-record-toggle');
  const target = f.cards.get('m3'), sibling = f.cards.get('m4');
  assert.equal(target.hidden, true);
  reveal(target, { full: true, landing: true });
  assert.equal(record.getAttribute('aria-expanded'), 'false');
  assert.equal(target.hidden, false);
  assert.equal(sibling.hidden, true);
  record.onclick();
  assert.equal(record.getAttribute('aria-expanded'), 'true');
  record.onclick();
  assert.equal(record.getAttribute('aria-expanded'), 'false');
  assert.equal(target.hidden, false);
  assert.equal(sibling.hidden, true);
  assert.equal(levelOf(f.state, 'm1'), 'folded');
});

test('716 landing on a loaded reply opens its Record and leaves cover history available on request', async () => {
  const items = sample();
  items[0].acts = { cover: { stands: 'Field notes are ready to check.' } };
  for (const item of items) item.sent_ms = 1796400000000 + item.seq;
  const reads = [];
  const f = fixture(items, [], { readCoverRevisions: async args => {
    reads.push(args);
    return { root_id: 'm1', topic_id: 't', items: [], next_cursor: null };
  } });
  f.state.levels.set('m1', 'folded');
  f.draw();
  const section = f.state.sections.get('m1'), record = section.querySelector('.stack-record-toggle');
  const target = f.cards.get('m3');
  assert.equal(target.hidden, true);
  assert.equal(reveal(target, { full: true, record: true, loadCoverHistory: false }), target);
  assert.equal(record.getAttribute('aria-expanded'), 'true');
  assert.equal(target.hidden, false);
  assert.notEqual(target.dataset.folded, 'true');
  assert.deepEqual(reads, []);
  const history = section.querySelector('.stack-cover-history-control');
  assert.equal(history.textContent, 'Show cover changes');
  history.onclick();
  assert.deepEqual(reads, [{ message_id: 'm1' }]);
  await Promise.resolve();
});

const waiting = (...readers) => ({ state: 'waiting', waiting_on: readers });

for (const covered of [false, true]) {
  test(`1757 an explicit fold retains a reply's row under a closed dossier (cover=${covered})`, () => {
    const items = [message(1), message(2, 'm1', { acts: { folded: true } }),
      message(3, 'm1', { acts: { folded: true }, question: waiting('reader') }),
      message(4, 'm1', { acts: { folded: true }, yours: { note: true } }),
      message(5, 'm1', { acts: { starred: true, folded: true } }), message(6, 'm1')];
    if (covered) items[0].acts.cover = { stands: 'Survey in progress.' };
    const fresh = new Set(['m2', 'm3', 'm4', 'm5', 'm6']);
    let held;
    const f = fixture(items, [], { heldReply: () => held }, { headerUnread: item => fresh.has(item.id) });
    f.state.levels.set('m1', 'folded');
    held = 'm2';
    f.draw();
    assert.equal(foldableClosedReply(f.list, 'm2'), true, 'a passive reading hold does not veto the gesture');
    for (const id of ['m1', 'm3', 'm4', 'm5']) assert.equal(foldableClosedReply(f.list, id), false, id);
    f.state.explicitReplyFolds.set('m2', {});
    const section = f.state.sections.get('m1');
    const rows = section.querySelector('.stack-replies');
    const card = f.cards.get('m2');
    const check = folded => {
      assert.ok(rows.children.includes(card));
      assert.equal(card.hidden, false);
      assert.equal(drawn(f.list, 'm2'), true);
      assert.equal(card.dataset.folded, String(folded));
      for (const id of ['m3', 'm4', 'm5', 'm6']) assert.notEqual(f.cards.get(id).dataset.folded, 'true', id);
      assert.equal(section.querySelector('.stack-toggle').getAttribute('aria-expanded'), 'false');
    };
    f.draw();
    check(true);
    assert.equal(foldableClosedReply(f.list, 'm2'), false);
    fresh.clear();
    f.draw();
    check(true);
    items[1].acts.folded = false;
    f.draw();
    check(false);
  });
}

test('1761 folding the last active reply keeps its row ahead of older stars', () => {
  const items = [message(1), message(2, 'm1', { acts: { starred: true, folded: true } }),
    message(3, 'm1', { acts: { folded: true } }), message(4, 'm1')];
  const f = fixture(items, [], {}, { headerUnread: item => item.id === 'm3' });
  f.state.levels.set('m1', 'folded');
  f.draw();
  const rows = f.state.sections.get('m1').querySelector('.stack-replies');
  const visibleIds = () => rows.children.filter(row => row.dataset.id && !row.hidden).map(row => row.dataset.id);
  assert.deepEqual(visibleIds(), ['m3', 'm2', 'm4']);
  f.state.explicitReplyFolds.set('m3', {});
  f.draw();
  assert.equal(f.cards.get('m3').dataset.folded, 'true');
  assert.notEqual(f.cards.get('m2').dataset.folded, 'true');
  assert.deepEqual(visibleIds(), ['m3', 'm2', 'm4']);
});

test('1757 an older peeked reply can fold in place under a closed Record', () => {
  const items = [message(1, null, { acts: { cover: { stands: 'Survey in progress.' } } }),
    message(2, 'm1', { acts: { folded: true } }), message(3, 'm1')];
  const f = fixture(items, [], {}, { headerUnread: () => false });
  f.state.levels.set('m1', 'folded');
  f.state.peeked.add('m2');
  f.draw();
  assert.equal(foldableClosedReply(f.list, 'm2'), true);
  f.state.explicitReplyFolds.set('m2', {});
  f.state.peeked.delete('m2');
  f.draw();
  assert.equal(drawn(f.list, 'm2'), true);
  assert.equal(f.cards.get('m2').dataset.folded, 'true');
  const section = f.state.sections.get('m1');
  assert.equal(section.querySelector('.stack-record-toggle').getAttribute('aria-expanded'), 'false');
});

for (const mode of ['feed', 'quiet', 'center']) for (const covered of [false, true]) {
  test(`1541 ${mode} folded replies, cover=${covered}, keep unread and waiting rows in order`, () => {
    const items = Array.from({ length: 10 }, (_, i) => message(i + 1, i ? 'm1' : null));
    if (covered) items[0].acts.cover = { stands: 'Ready to inspect.' };
    items[1].acts.folded = true;
    Object.assign(items[2], { intent: 'ask', question: waiting('else', 'reader'), acts: { folded: true } });
    items[3].question = waiting('else');
    items[4].question = waiting('reader');
    items[5].question = waiting('reader');
    items[5].withdrawal = { at_ms: 12 };
    items[6].question = waiting('reader');
    items[6].removal = { kind: 'retracted' };
    items[7].dossier_layout_extra = true;
    items[7].question = waiting('reader');
    items[8].dossier_layout_extra = true;
    const fresh = new Set(['m2', 'm5', 'm10']);
    const f = fixture(items, [], {}, { headerUnread: item => fresh.has(item.id),
      quiet: () => mode === 'quiet', singleDossierRoot: mode === 'center' ? 'm1' : undefined });
    f.state.showCoordination = true;
    if (mode === 'feed') f.state.levels.set('m1', 'folded');
    if (mode === 'center') f.state.centerFolds.add('m1');
    f.draw();
    const section = f.state.sections.get('m1');
    function check(ids) {
      const rows = section.querySelector('.stack-replies').children.filter(node => node.dataset.id && !node.hidden);
      assert.deepEqual(rows.map(node => node.dataset.id), ids);
      for (const card of rows) assert.notEqual(card.dataset.folded, 'true', card.dataset.id);
      for (const item of items.slice(1)) assert.equal(drawn(f.list, item.id), ids.includes(item.id), item.id);
      assert.equal(section.querySelector('.stack-toggle').getAttribute('aria-expanded'), 'false');
    }
    check(['m2', 'm3', 'm5', 'm8', 'm10']);
    if (covered && mode !== 'center') {
      const record = section.querySelector('.stack-record-toggle');
      assert.ok(section.children.indexOf(record) > section.children.indexOf(section.querySelector('.stack-replies')));
      assert.equal(record.querySelector('.stack-record-preview').dataset.messageId, 'm9');
    }
    fresh.clear();
    f.draw();
    check(['m2', 'm3', 'm5', 'm8', 'm10']);
    items[2].question = waiting('else');
    items[4].question = { state: 'answered', waiting_on: [] };
    items[7].withdrawal = { at_ms: 14 };
    f.draw();
    check(['m2', 'm10']);
    setLevel(f.state, f.state.stacks[0], mode === 'quiet' ? 'head' : 'folded');
    f.draw();
    check(mode === 'feed' && !covered ? ['m10'] : []);
    assert.equal(items[1].acts.folded, true, 'personal folds stay saved');
  });
}

test('1541 an unread answer appears once and a fully visible Record keeps its disclosure', () => {
  const items = [message(1, null, { author_id: 'reader', acts: { cover: { stands: 'Review.' } }, yours: { note: true } }),
    message(2, 'm1', { author_kind: 'agent', reply_to_author: 'reader' })];
  const f = fixture(items, [], {}, { headerUnread: item => item.id === 'm2' });
  f.state.levels.set('m1', 'folded');
  f.draw();
  const section = f.state.sections.get('m1'), button = section.querySelector('.stack-record-toggle');
  assert.equal(f.cards.get('m2').hidden, false);
  assert.equal(section.querySelector('.stack-answer-pair'), null);
  assert.equal(button.querySelector('.stack-record-preview').hidden, true);
  assert.equal(button.querySelector('.stack-record-label').hidden, false);
  for (let i = 0; i < 2; ++i) {
    button.onclick();
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    button.onclick();
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(f.cards.get('m2').hidden, false);
  }
});

for (const focus of ['visible', 'offscreen', 'opening']) {
  test(`2027 only a visible reply holds the open run through consecutive arrivals (${focus})`, () => {
    const items = [message(1), ...Array.from({ length: 9 }, (_, i) =>
      message(i + 2, 'm1', { author_id: i % 2 ? 'agent' : 'human', acts: { folded: i === 0 } }))];
    const arrivals = new Set(), fresh = new Set();
    const f = fixture(items, [], {}, { headerUnread: item => fresh.has(item.id), arrivals });
    f.state.levels.set('m1', 'open');
    f.draw();
    const section = f.state.sections.get('m1');
    const run = section.querySelector('.stack-run');
    run.onclick();
    const reader = f.cards.get(focus === 'opening' ? 'm1' : 'm2');
    f.doc.defaultView = { innerHeight: 900 };
    const top = focus === 'offscreen' ? -100 : 450;
    reader.getBoundingClientRect = () => ({ top, height: 48, bottom: top + 48 });
    reader.focus();
    f.state.replyPlaces.set('m1', { arrivals: fresh, orderKey: 10, orderTie: 10, placeRevision: 0, asideRevision: 0 });
    for (const seq of [11, 12]) {
      const next = message(seq, 'm1');
      const card = f.add(next);
      arrivals.clear();
      arrivals.add(next.id);
      fresh.add(next.id);
      f.draw();
      if (focus !== 'visible') {
        assert.equal(f.state.deferredArrivalFolds.size, 0);
        assert.ok(f.state.arrivalFolds.has('m1'));
        continue;
      }
      const pending = f.state.deferredArrivalFolds.get('m1');
      assert.equal(pending?.readingId, 'm2');
      assert.deepEqual([...pending.ids].sort(), ['m1', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']);
      assert.equal(f.state.arrivalFolds.size, 0);
      assert.equal(section.querySelector('.stack-run'), run);
      assert.equal(run.getAttribute('aria-expanded'), 'true');
      assert.equal(section.querySelector('.stack-record-toggle'), null);
      assert.equal(f.doc.activeElement, reader);
      assert.equal(reader.dataset.folded, 'true');
      assert.equal(card.hidden, false);
    }
    if (focus === 'visible') {
      f.doc.activeElement = null;
      const selected = new Set([section, f.cards.get('m3'), f.cards.get('m4')]);
      f.doc.getSelection = () => ({ isCollapsed: false, rangeCount: 1, containsNode: node => selected.has(node),
        getRangeAt: () => ({ intersectsNode: node => selected.has(node) }) });
      f.add(message(13, 'm1'));
      arrivals.clear();
      arrivals.add('m13');
      fresh.add('m13');
      f.draw();
      const pending = f.state.deferredArrivalFolds.get('m1');
      assert.equal(pending?.readingId, 'm2', 'a new arrival preserves the run while a selection replaces focus');
      assert.ok(pending.ids.has('m2') && !pending.ids.has('m3') && !pending.ids.has('m4'));
      assert.equal(section.querySelector('.stack-run'), run);
      assert.equal(f.state.arrivalFolds.size, 0);
      f.doc.getSelection = () => null;
      f.add(message(14, 'm1'));
      arrivals.clear();
      arrivals.add('m14');
      fresh.add('m14');
      f.draw();
      assert.equal(f.state.deferredArrivalFolds.size, 0, 'a reply arriving just after blur supersedes the idle release');
      assert.ok(f.state.arrivalFolds.get('m1').ids.has('m2'));
    }
  });
}

test('2027 an arrival that hides no addressed cards leaves no focused fold to release', () => {
  const items = Array.from({ length: 10 }, (_, i) => message(i + 1, i ? 'm1' : null, {
    author_id: i % 2 ? 'agent' : 'human', addressees: ['reader'],
  }));
  const arrivals = new Set(), fresh = new Set();
  const f = fixture(items, [], {}, { headerUnread: item => fresh.has(item.id), arrivals });
  f.state.levels.set('m1', 'open');
  f.draw();
  const reader = f.cards.get('m2');
  f.doc.defaultView = { innerHeight: 900 };
  reader.getBoundingClientRect = () => ({ top: 400, height: 50, bottom: 450 });
  reader.focus();
  f.state.replyPlaces.set('m1', { arrivals: fresh, orderKey: 10, orderTie: 10, placeRevision: 0, asideRevision: 0 });
  const arrive = seq => {
    const item = message(seq, 'm1', { addressees: ['reader'] });
    f.add(item);
    arrivals.clear();
    arrivals.add(item.id);
    fresh.add(item.id);
    f.draw();
    assert.equal(f.doc.activeElement, reader);
    assert.equal(f.state.arrivalFolds.size, 0);
    assert.ok(f.state.stayedAtArrival.has('m1'));
  };
  arrive(11);
  assert.equal(f.state.deferredArrivalFolds.size, 0, 'all addressed cards stay whole');
  f.messages.get('m3').acts = { folded: true };
  arrive(12);
  assert.equal(f.state.deferredArrivalFolds.get('m1')?.readingId, 'm2', 'the personal fold makes m3 eligible');
  f.messages.get('m3').acts = {};
  arrive(13);
  assert.equal(f.state.deferredArrivalFolds.size, 0, 'unfolding m3 retires the older snapshot on arrival');
  assert.equal(f.cards.get('m3').hidden, false);
  assert.equal(f.state.sections.get('m1').querySelector('.stack-record-toggle'), null);
});

test('2027 a drag across read replies can hold the first arrival without a focused card', () => {
  const items = [message(1), ...Array.from({ length: 9 }, (_, i) =>
    message(i + 2, 'm1', { author_id: i % 2 ? 'agent' : 'human' }))];
  const arrivals = new Set();
  let heldReply = null;
  const f = fixture(items, [], { heldReply: () => heldReply }, { headerUnread: item => arrivals.has(item.id), arrivals });
  f.state.levels.set('m1', 'open');
  f.draw();
  const section = f.state.sections.get('m1'), run = section.querySelector('.stack-run');
  run.onclick();
  const start = f.cards.get('m3'), end = f.cards.get('m4');
  const selected = new Set([section, start, end]);
  f.doc.activeElement = null;
  f.doc.defaultView = { innerHeight: 900 };
  end.getBoundingClientRect = () => ({ top: 400, height: 50, bottom: 450 });
  f.doc.getSelection = () => ({ isCollapsed: false, rangeCount: 1, anchorNode: start, focusNode: end,
    containsNode: node => selected.has(node), getRangeAt: () => ({ intersectsNode: node => selected.has(node) }) });
  f.state.replyPlaces.set('m1', { arrivals, orderKey: 10, orderTie: 10, placeRevision: 0, asideRevision: 0 });
  assert.ok(start.nextElementSibling === end);
  heldReply = 'm4';
  f.add(message(11, 'm1'));
  arrivals.add('m11');
  f.draw();
  const pending = f.state.deferredArrivalFolds.get('m1');
  assert.equal(pending?.readingId, 'm4');
  assert.equal(pending.fromSelection, true);
  assert.equal(start.nextElementSibling === end, true, 'the selection still contains no run control');
  assert.ok(pending.archive.has('m2') && !pending.archive.has('m3') && !pending.archive.has('m4'));
  assert.equal(section.querySelector('.stack-run'), run);
  assert.equal(run.getAttribute('aria-expanded'), 'true');
  assert.equal(f.state.arrivalFolds.size, 0);
});

test('1541 an arrival cannot archive a read ask waiting on this reader', () => {
  const items = sample();
  items[1].question = waiting('reader');
  items[1].acts.folded = true;
  items[3].author_id = 'reader';
  const arrivals = new Set(['m5']);
  const f = fixture(items, [], {}, { headerUnread: item => item.id === 'm2' && arrivals.size > 0, arrivals });
  f.state.levels.set('m1', 'folded');
  f.draw();
  assert.equal(f.cards.get('m2').hidden, false);
  assert.notEqual(f.cards.get('m2').dataset.folded, 'true');
  assert.equal(drawn(f.list, 'm2'), true);
  assert.equal(f.cards.get('m3').hidden, true);
  assert.equal(drawn(f.list, 'm3'), false);
  assert.equal(f.state.arrivalFolds.get('m1').ids.has('m2'), false, 'no duplicate fold animation');
  arrivals.clear();
  f.draw();
  assert.equal(drawn(f.list, 'm2'), true, 'read, still waiting');
  items[1].question = { state: 'answered', waiting_on: [] };
  setLevel(f.state, f.state.stacks[0], 'folded');
  f.draw();
  assert.equal(f.cards.get('m2').hidden, true);
  assert.equal(drawn(f.list, 'm2'), false);
  assert.equal(f.state.arrivalFolds.get('m1').ids.has('m2'), true);
});

for (const level of ['folded', 'open']) for (const outcome of ['answered', 'withdrawn']) {
  test(`1541 an unread Ask ${outcome} after an arrival while ${level} returns to Record`, () => {
    const covered = level === 'folded';
    const wait = { ask_id: 'm2', actor_id: 'reader', text: 'Reserve the room?', options: [] };
    const cover = { stands: 'Studio plans.', waiting: covered ? [wait] : [] };
    const ask = message(2, 'm1', { intent: 'ask', question: waiting('reader') });
    const next = message(5, 'm1', { author_id: 'another' });
    const items = [message(1, null, { acts: { cover } }), ask, message(3, 'm1'), message(4, 'm1'), next];
    const arrivals = new Set(), fresh = new Set(['m2']);
    const f = fixture(items, ['m2'], {}, { headerUnread: item => fresh.has(item.id), arrivals });
    f.messages.delete(next.id);
    f.cards.get(next.id).remove();
    f.state.levels.set('m1', level);
    f.draw();
    f.messages.set(next.id, next);
    f.list.append(f.cards.get(next.id));
    arrivals.add(next.id);
    f.draw();
    arrivals.clear();
    fresh.clear();
    f.read();
    f.draw();
    const check = visible => {
      assert.equal(!f.cards.get(ask.id).hidden, visible, 'painted card');
      assert.equal(drawn(f.list, ask.id), visible, 'keyboard visibility');
      assert.equal(drawn(f.list, 'm4'), true, 'latest read reply by this author');
    };
    check(!covered);
    if (covered) assert.equal(f.list.querySelectorAll('[data-question-source="m2"]').length, 1);
    if (outcome === 'withdrawn') ask.withdrawal = { at_ms: 14 };
    else ask.question = { state: 'answered', waiting_on: [] };
    cover.waiting = [];
    f.draw();
    check(false);
    for (const nextLevel of ['folded', 'open', 'folded']) {
      setLevel(f.state, f.state.stacks[0], nextLevel);
      f.draw();
      check(false);
    }
  });
}

test('1541 an unread Ask leaves the same author’s latest read row in view on arrival', () => {
  const items = sample();
  items[3].question = waiting('reader');
  items[4].author_id = 'another';
  const f = fixture(items, [], {}, { headerUnread: item => item.id === 'm4', arrivals: new Set(['m5']) });
  f.state.levels.set('m1', 'folded');
  f.draw();
  assert.equal(drawn(f.list, 'm3'), true);
  assert.equal(drawn(f.list, 'm4'), true);
  assert.equal(f.state.arrivalFolds.get('m1').ids.has('m4'), false);
});

test('1976 a reader fold releases the focused head in both arrival snapshots and keeps each Record', () => {
  const items = sample(), arrivals = new Set(['m4']);
  items[3].author_id = items[4].author_id = 'reader';
  // The page holds the focused card as its scroll anchor during the arrival paint.
  let held;
  const f = fixture(items, [], { heldReply: () => held }, { headerUnread: () => false, arrivals });
  const { arrivalFolds, deferredArrivalFolds, sections } = f.state;
  f.messages.delete('m5');
  f.cards.get('m5').remove();
  f.cards.get('m1').focus();
  f.draw();
  const previous = arrivalFolds.get('m1');
  assert.deepEqual(previous.ids, new Set(['m2', 'm3']));
  // Live keeps the reader's own reply visible until they fold its card.
  items[3].acts.folded = true;
  f.messages.set('m5', items[4]);
  f.list.append(f.cards.get('m5'));
  arrivals.clear();
  arrivals.add('m5');
  held = 'm1';
  f.draw();
  arrivals.clear();
  // As in deferRecordFolds, keep the earlier view until this stack leaves the viewport.
  assert.deepEqual(arrivalFolds.get('m1').ids, new Set(['m2', 'm3', 'm4']));
  deferredArrivalFolds.set('m1', arrivalFolds.get('m1'));
  arrivalFolds.set('m1', previous);
  setLevel(f.state, f.state.stacks[0], 'folded');
  f.draw();
  assert.equal(sections.get('m1').dataset.headOpen, 'true', 'passive fold protects the focused head');
  setLevel(f.state, f.state.stacks[0], 'open', { save: true });
  f.draw();
  assert.equal(sections.get('m1').dataset.headOpen, 'true', 'opening keeps the head in view');
  sections.get('m1').querySelector('.stack-toggle').onclick();
  assert.equal(sections.get('m1').dataset.fold, 'folded');
  assert.equal(sections.get('m1').dataset.headOpen, 'false');
  assert.deepEqual(arrivalFolds.get('m1').ids, new Set(['m1', 'm2', 'm3']));
  arrivalFolds.set('m1', deferredArrivalFolds.get('m1'));
  deferredArrivalFolds.delete('m1');
  f.draw();
  assert.equal(sections.get('m1').dataset.headOpen, 'false', 'releasing the deferred fold cannot reopen the head');
  held = undefined;
  const archived = new Set(['m1', 'm2', 'm3', 'm4']);
  assert.deepEqual(arrivalFolds.get('m1').ids, archived);

  const section = sections.get('m1');
  section.querySelector('.stack-toggle').onclick();
  assert.equal(section.dataset.fold, 'open');
  assert.equal(section.dataset.headOpen, 'false', 'opening the dossier leaves the original in Record');
  assert.deepEqual(arrivalFolds.get('m1').ids, archived);
  const record = section.querySelector('.stack-record-toggle');
  assert.equal(record.getAttribute('aria-expanded'), 'false');
  record.onclick();
  assert.equal(record.getAttribute('aria-expanded'), 'true');
  assert.equal(section.dataset.headOpen, 'true');
  assert.ok(f.cards.get('m1').querySelector('.stack-record-row'), 'Record reveals the original as a row');
  section.querySelector('.stack-toggle').onclick();
  assert.equal(section.dataset.fold, 'folded');
  assert.equal(section.dataset.headOpen, 'false');
  assert.equal(record.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(arrivalFolds.get('m1').ids, archived);
});

for (const reason of ['selection', 'recent author', 'writing', 'window reference', 'star', 'unread']) {
  test(`1976 a reader fold keeps a focused head also protected by ${reason}`, () => {
    const items = sample(), arrivals = new Set(['m5']);
    if (reason === 'recent author') items[0].author_id = 'other';
    if (reason === 'star') items[0].acts.starred = true;
    const f = fixture(items, [], { heldReply: () => 'm1' }, {
      headerUnread: item => reason === 'unread' && item.id === 'm1', arrivals,
    });
    const head = f.cards.get('m1');
    head.focus();
    if (reason === 'writing') head.setAttribute('data-card-reply', 'true');
    if (reason === 'window reference') head.dataset.windowReference = '';
    if (reason === 'selection') f.doc.getSelection = () => ({ isCollapsed: false, rangeCount: 1,
      getRangeAt: () => ({ intersectsNode: node => node === head }) });
    f.draw();
    arrivals.clear();
    setLevel(f.state, f.state.stacks[0], 'folded', { save: true });
    f.draw();
    assert.equal(f.state.sections.get('m1').dataset.headOpen, 'true');
    assert.deepEqual(f.state.arrivalFolds.get('m1').ids, new Set(['m2', 'm3']));
  });
}

test('1541 explicitly folding after More restores active older replies to time order', () => {
  const items = sample();
  items[1].question = waiting('reader');
  items[2].reply_to = 'm1';
  const f = fixture(items, ['m3', 'm5']);
  f.state.filled = new Set(['m2', 'm3']);
  f.state.revealedFilled = new Set(f.state.filled);
  f.draw();
  setLevel(f.state, f.state.stacks[0], 'folded');
  f.draw();
  const rows = f.state.sections.get('m1').querySelector('.stack-replies').children;
  assert.deepEqual(rows.filter(row => row.dataset.id && !row.hidden).map(row => row.dataset.id), ['m2', 'm3', 'm5']);
});

for (const quiet of [false, true]) test(`1541 drawn checks a long folded dossier once, quiet=${quiet}`, () => {
  const items = Array.from({ length: 401 }, (_, i) => message(i + 1, i ? 'm1' : null));
  items[0].acts.cover = { stands: 'Review.' };
  const visible = new Set();
  for (const item of items.slice(1)) {
    if (item.seq % 5 === 0) item.question = waiting('reader');
    if (item.seq % 5 === 0 || item.seq % 7 === 0) visible.add(item.id);
  }
  const f = fixture(items, [], {}, { headerUnread: item => item.seq % 7 === 0, quiet: () => quiet });
  if (quiet) f.state.coordinationHere.add('m401');
  else f.state.levels.set('m1', 'folded');
  f.draw();
  const rows = f.state.sections.get('m1').querySelector('.stack-replies').children;
  assert.deepEqual(rows.filter(row => row.dataset.id && !row.hidden).map(row => row.dataset.id), [...visible]);
  const stack = f.state.stacks[0];
  let scans = 0;
  stack.replies = new Proxy(stack.replies, { get(rows, key) {
    if (key === Symbol.iterator || key === 'length') scans++;
    return rows[key];
  } });
  for (const item of items.slice(1)) assert.equal(drawn(f.list, item.id), visible.has(item.id), item.id);
  assert.equal(scans, 0);
});

for (const center of [false, true]) test(`1541 waiting beyond the preview reads only missing IDs on demand, center=${center}`, async () => {
  const items = sample();
  const wait = (ask_id, actor_id = 'reader') => ({ ask_id, actor_id, text: 'Reserve the room?', options: [] });
  items[0].acts.cover = { stands: 'Studio plans.', waiting: [
    wait('m1'), wait('m2'), wait('m9'), wait('m3', 'other'), { ...wait('m6'), met: true },
  ] };
  items[1].question = waiting('reader');
  const captures = [], focused = [];
  const earlier = { cursor: 2, waiting: [['m1'], ['m2'], ['m3'], ['m3'], ['m6'], ['m9']], loadWaiting: async (ids, current) => {
    assert.equal(current(), true);
    captures.push(ids);
    for (const seq of [6, 3]) {
      const item = message(seq, 'm1', { question: waiting('reader') });
      f.messages.set(item.id, item);
      const card = f.doc.createElement('button');
      card.className = 'message-card';
      Object.assign(card.dataset, { id: item.id, seq: String(item.seq) });
      f.list.append(card);
    }
    f.draw();
    return true;
  } };
  const f = fixture(items.filter(item => item.id !== 'm3'), ['m5'], {
    earlierReplies: () => earlier, landReply: id => focused.push(id),
  }, { singleDossierRoot: center ? 'm1' : undefined, headerUnread: item => item.id === 'm5' });
  if (center) f.state.centerFolds.add('m1');
  else f.state.levels.set('m1', 'folded');
  f.draw();
  const section = f.state.sections.get('m1'), more = section.querySelector('.stack-more-waiting');
  assert.equal(more.textContent, '2 more waiting ›');
  assert.equal(more.nextElementSibling, center ? f.cards.get('m5') : section.querySelector('.stack-record-toggle'));
  assert.deepEqual(captures, []);
  await Promise.all([more.onclick(), more.onclick()]);
  assert.deepEqual(captures, [['m3', 'm6']]);
  assert.deepEqual(focused, ['m3']);
  assert.equal(levelOf(f.state, 'm1'), 'open');
  assert.equal(section.querySelector('.stack-more-waiting'), null);
  assert.equal(earlier.cursor, 2);
  for (const id of ['m3', 'm6']) assert.equal(drawn(f.list, id), true);
});

test('1541 closing or leaving the view during a waiting read cancels its landing', async () => {
  const items = sample();
  items[0].acts.cover = { stands: 'Studio plans.', waiting: [] };
  let attempts = 0;
  const f = fixture(items, [], {
    earlierReplies: () => ({ waiting: [['m6']], loadWaiting: async (ids, current) => {
      if (++attempts === 1) return false;
      f.state.singleDossierRoot = 'other';
      assert.equal(current(), false);
      return true;
    } }),
    landReply: () => assert.fail('stale request moved focus'),
  });
  f.state.levels.set('m1', 'folded');
  f.draw();
  const button = f.state.sections.get('m1').querySelector('.stack-more-waiting');
  await button.onclick();
  assert.equal(button.hasAttribute('aria-busy'), false);
  await button.onclick();
  assert.equal(attempts, 2);
  assert.equal(levelOf(f.state, 'm1'), 'folded');
});

test('1541 a folded center with only its root still offers waiting replies beyond the cursor', () => {
  const root = message(1);
  root.acts.cover = { stands: 'Studio plans.', waiting: [] };
  const f = fixture([root], [], { earlierReplies: () => ({ cursor: 8, waiting: [['m6']], loadWaiting: async () => false }) },
    { singleDossierRoot: 'm1' });
  f.state.centerFolds.add('m1');
  f.draw();
  const section = f.state.sections.get('m1');
  assert.equal(section.querySelector('.stack-more-waiting').textContent, '1 more waiting ›');
});

test('1541 opening Record cancels an outstanding jump to waiting replies', async () => {
  const items = sample();
  items[0].acts.cover = { stands: 'Studio plans.', waiting: [] };
  let finish;
  const f = fixture(items, [], {
    earlierReplies: () => ({ waiting: [['m6']], loadWaiting: (ids, current) => new Promise(resolve => {
      finish = () => { assert.equal(current(), false); resolve(false); };
    }) }),
    landReply: () => assert.fail('the user moved on'),
  });
  f.state.levels.set('m1', 'folded');
  f.draw();
  const section = f.state.sections.get('m1'), pending = section.querySelector('.stack-more-waiting').onclick();
  const record = section.querySelector('.stack-record-toggle');
  record.onclick();
  finish();
  await pending;
  assert.equal(record.getAttribute('aria-expanded'), 'true');
  assert.equal(levelOf(f.state, 'm1'), 'folded');
});

for (const center of [false, true]) test(`1541 cover owns its Asks once, including unread, off-page and latest, center=${center}`, () => {
  const items = sample();
  const wait = ask_id => ({ ask_id, actor_id: 'reader', text: 'Reserve the room?', options: [] });
  items[0].acts.cover = { stands: 'Studio plans.', waiting: [wait('m2'), wait('m5'), wait('m6')] };
  for (const index of [1, 3, 4]) items[index].question = waiting('reader');
  const f = fixture(items, ['m2', 'm3'], {
    earlierReplies: () => ({ cursor: 8, waiting: [['m2'], ['m4'], ['m5'], ['m6']], loadWaiting: async () => false }),
  }, { singleDossierRoot: center ? 'm1' : undefined, headerUnread: item => ['m2', 'm3'].includes(item.id) });
  if (center) f.state.centerFolds.add('m1');
  else f.state.levels.set('m1', 'folded');
  f.draw();
  const section = f.state.sections.get('m1');
  const check = () => {
    assert.equal(section.querySelector('.stack-more-waiting'), null);
    for (const id of ['m2', 'm3', 'm4', 'm5']) {
      assert.equal(drawn(f.list, id), id === 'm3' || id === 'm4', id);
      assert.equal(!f.cards.get(id).hidden, drawn(f.list, id), id);
    }
    if (!center) assert.equal(section.querySelector('.stack-record-preview').dataset.messageId, 'm1');
  };
  check();
  f.draw();
  check();
  items[0].acts.cover.waiting = [];
  f.draw();
  assert.equal(drawn(f.list, 'm2'), true);
  assert.equal(drawn(f.list, 'm5'), true);
  assert.equal(section.querySelector('.stack-more-waiting').textContent, '1 more waiting ›');
});

for (const center of [true, false]) {
  const view = center ? 'center' : 'feed';
  const options = { singleDossierRoot: center ? 'm1' : undefined };
  const wait = ask_id => ({ ask_id, actor_id: 'reader', text: 'Reserve the room?', options: [] });
  const ask = () => message(1, null, { intent: 'ask', question: waiting('reader'),
    acts: { cover: { stands: 'Studio booking', waiting: [wait('m1')] } } });

  test(`1723 ${view} opens a singleton Ask on the cover and respects an explicit expansion`, () => {
    const first = ask(), f = fixture([first], ['m1'], {}, options);
    f.draw();
    const section = f.state.sections.get('m1');
    assert.equal(section.querySelectorAll('[data-question-source="m1"]').length, 1);
    assert.equal(levelOf(f.state, 'm1'), 'folded');
    assert.equal(f.cards.get('m1').hidden, true);
    assert.equal(drawn(f.list, 'm1'), false);
    assert.equal(f.state.levels.size, 0, 'no synthetic fold');
    const button = section.querySelector('.stack-toggle');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    button.onclick();
    f.read();
    f.draw();
    assert.equal(levelOf(f.state, 'm1'), 'open');
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(f.cards.get('m1').hidden, false);
    assert.equal(drawn(f.list, 'm1'), true);
  });

  test(`1723 ${view} shows each later reply whole until read, then as an openable row`, () => {
    const first = ask(), fresh = new Set(['m2', 'm3']);
    const later = message(2, 'm1', { reply_to_author: 'human', acts: { folded: true } });
    const f = fixture([first, later, message(3, 'm1')], [...fresh], {}, {
      ...options, headerUnread: item => fresh.has(item.id), arrivals: new Set(['m3']),
    });
    f.draw();
    const section = f.state.sections.get('m1');
    const check = (id, folded) => {
      assert.equal(f.cards.get(id).hidden, false);
      assert.equal(drawn(f.list, id), true);
      assert.equal(f.cards.get(id).dataset.folded === 'true', folded);
    };
    assert.equal(section.dataset.fold, 'folded');
    assert.equal(f.cards.get('m1').hidden, true);
    assert.equal(section.querySelector('.reply-echo'), null);
    check('m2', false);
    check('m3', false);
    fresh.delete('m2');
    f.draw();
    check('m2', true);
    check('m3', false);
    fresh.clear();
    f.draw();
    check('m2', true);
    check('m3', true);
    assert.equal(foldedClick(f.list, f.cards.get('m2'), {}), true);
    check('m2', false);
    check('m3', true);
    assert.equal(later.acts.folded, true);
    first.question = waiting('other');
    f.draw();
    assert.equal(levelOf(f.state, 'm1'), 'open', 'an old cover cannot revive a settled Ask');
    assert.equal(f.cards.get('m1').hidden, false);
    check('m3', false);
  });

  test(`1723 ${view} only a matching live wait changes the default, including an Ask in a reply`, () => {
    const items = sample(), second = items[1];
    second.question = waiting('reader');
    const f = fixture(items, [], {}, options);
    const open = () => {
      f.draw();
      assert.equal(levelOf(f.state, 'm1'), 'open');
      assert.equal(f.cards.get('m2').hidden, false);
    };
    open();
    const cover = items[0].acts.cover = { stands: 'Studio booking' };
    for (const entry of [{ ...wait('m2'), met: true }, wait('m5'), { ...wait('m2'), actor_id: 'other' }]) {
      cover.waiting = [entry];
      open();
    }
    cover.waiting = [wait('m2')];
    f.draw();
    assert.equal(levelOf(f.state, 'm1'), 'folded');
    assert.equal(f.cards.get('m2').hidden, true);
    assert.equal(f.cards.get('m3').dataset.folded, 'true');
    second.question = { state: 'answered', waiting_on: [] };
    cover.waiting = [];
    open();
  });
}

test('1723 a visible live reply stays available to Quote after expanding the covered Ask', () => {
  const wait = { ask_id: 'm2', actor_id: 'reader', text: 'Reserve the room?', options: [] };
  const root = message(1, null, { acts: { cover: { stands: 'Studio plans', waiting: [wait] } } });
  const ask = message(2, 'm1', { intent: 'ask', question: waiting('reader') });
  const later = message(5, 'm1', { author_id: 'another' });
  const arrivals = new Set();
  const f = fixture([root, ask, message(3, 'm1'), message(4, 'm1'), later], [], {}, {
    headerUnread: item => item.id === later.id, arrivals,
  });
  f.messages.delete(later.id);
  f.cards.get(later.id).remove();
  f.draw();
  f.state.sections.get('m1').querySelector('.stack-toggle').onclick();
  assert.equal(levelOf(f.state, 'm1'), 'open');
  f.messages.set(later.id, later);
  f.list.append(f.cards.get(later.id));
  arrivals.add(later.id);
  f.draw();
  for (const id of ['m5', 'm4']) {
    assert.equal(f.cards.get(id).hidden, false);
    assert.equal(drawn(f.list, id), true, 'phone Quote must see the visible reply ' + id);
  }
  arrivals.clear();
  f.draw();
  assert.equal(drawn(f.list, later.id), true);
});

for (const center of [false, true]) for (const count of [1, 2]) {
  test(`1723 a reply standing in for the missing root follows the Ask read rule, center=${center}, count=${count}`, () => {
    const wait = { ask_id: 'm2', ask_seq: 2, actor_id: 'reader', text: 'Reserve the room?', options: [] };
    const position = { root_id: 'm1', at: { messages: 4, acts: 1 }, cover_revision: 1,
      cover: { stands: 'Studio plans', waiting: [wait] } };
    const items = Array.from({ length: count }, (_, n) => message(3 + n, 'm1', { stack_position: position }));
    if (count === 1) items[0].acts.folded = true;
    const fresh = new Set(items.map(item => item.id));
    const f = fixture(items, [...fresh], {}, {
      singleDossierRoot: center ? 'm1' : undefined, headerUnread: item => fresh.has(item.id),
    });
    f.draw();
    const check = (id, folded) => {
      assert.equal(f.cards.get(id).hidden, false);
      assert.equal(drawn(f.list, id), true);
      assert.equal(f.cards.get(id).dataset.folded === 'true', folded, id);
    };
    assert.equal(levelOf(f.state, 'm3'), 'folded');
    for (const item of items) check(item.id, false);
    fresh.clear();
    assert.equal(repaintStackReading(f.list, ['m3'], f.messages), true);
    for (const item of items) check(item.id, true);
    f.draw();
    for (const item of items) check(item.id, true);
    assert.equal(foldedClick(f.list, f.cards.get('m3'), {}), true);
    check('m3', false);
    if (count === 2) check('m4', true);
  });
}

function closedAfterSend(count, { covered = false, extra = {}, on = {}, options = {} } = {}) {
  const items = [message(1), message(2, 'm1', { author_id: 'reader' }), message(3, 'm2', { author_id: 'reader' })];
  if (covered) items[0].acts.cover = { stands: 'Updates.' };
  const fresh = new Set();
  for (let seq = 4; seq < 4 + count; ++seq) {
    fresh.add('m' + seq);
    items.push(message(seq, 'm' + (seq - 1), extra[seq]));
  }
  const f = fixture(items, [...fresh], on, { headerUnread: item => fresh.has(item.id), ...options });
  f.state.levels.set('m1', 'folded');
  f.draw();
  const section = f.state.sections.get('m1');
  const rows = section.querySelector('.stack-replies');
  const visible = () => rows.children.filter(node => !node.hidden && (node.dataset.id || node.classList.contains('stack-more-new')))
    .map(node => node.dataset.id ?? node.textContent);
  return { ...f, fresh, visible, more: () => section.querySelector('.stack-more-new') };
}

for (const covered of [false, true]) {
  test(`2046 a fresh closed page keeps my last row and opens the first new reply (cover=${covered})`, () => {
    const landed = [];
    const f = closedAfterSend(4, { covered, on: { landReply: id => landed.push(id) } });
    assert.equal(f.state.sentRows.size, 0, 'no visit receipt on reload');
    for (let turn = 0; turn < 2; turn++) {
      f.draw();
      assert.deepEqual(f.visible(), ['m3', '··· 1 more new', 'm5', 'm6', 'm7']);
      assert.equal(f.cards.get('m3').dataset.folded, 'true');
      assert.equal(drawn(f.list, 'm4'), false, 'a hidden parent is not a navigation target');
      for (const id of ['m5', 'm6', 'm7']) {
        assert.equal(drawn(f.list, id), true);
        assert.notEqual(f.cards.get(id).dataset.folded, 'true');
      }
      assert.equal(f.more().tagName, 'BUTTON');
      f.more().onclick();
      assert.equal(levelOf(f.state, 'm1'), 'open');
      assert.equal(f.more(), null);
      assert.equal(drawn(f.list, 'm4'), true);
      assert.notEqual(f.cards.get('m3').dataset.folded, 'true');
      setLevel(f.state, f.state.stacks[0], 'folded');
    }
    assert.deepEqual(landed, ['m4', 'm4']);
  });
}

for (const withdrawn of [true, false]) {
  test(`2046 a reply takes the sent row at the head only after my withdrawn Ask (withdrawn=${withdrawn})`, () => {
    const position = { root_id: 'm1', at: { messages: 6, acts: 1 }, level: 'folded', level_revision: 1 };
    const items = [message(2, 'm1', { author_id: 'reader', stack_position: position })];
    if (withdrawn) items.unshift(message(1, null, { author_id: 'reader', intent: 'ask',
      withdrawal: { note: 'Withdrawn' }, stack_position: position }));
    const fresh = ['m3', 'm4', 'm5', 'm6'], landed = [];
    for (let seq = 3; seq <= 6; seq++) items.push(message(seq, 'm2', { stack_position: position }));
    const f = fixture(items, fresh, { landReply: id => landed.push(id) }, { headerUnread: item => fresh.includes(item.id) });
    f.draw();
    assert.equal(levelOf(f.state, 'm2'), 'folded');
    if (withdrawn) assert.equal(f.cards.get('m1').hidden, true);
    assert.equal(drawn(f.list, 'm2'), true);
    assert.equal(f.cards.get('m2').dataset.folded === 'true', withdrawn);
    const rows = f.state.sections.get('m2').querySelector('.stack-replies');
    const more = rows.querySelector('.stack-more-new');
    if (!withdrawn) {
      assert.equal(more, null);
      assert.equal(drawn(f.list, 'm3'), true);
      return;
    }
    assert.deepEqual(rows.children.filter(node => !node.hidden).map(node => node.dataset.id ?? node.textContent),
      ['··· 1 more new', 'm4', 'm5', 'm6']);
    for (const id of fresh.slice(1)) assert.notEqual(f.cards.get(id).dataset.folded, 'true');
    more.onclick();
    assert.deepEqual(landed, ['m3']);
    assert.equal(drawn(f.list, 'm3'), true);
    assert.equal(f.cards.get('m1').hidden, true);
  });
}

test('2046 automatic receipts for visible replies do not move the hidden reply into view', () => {
  const f = closedAfterSend(4);
  for (const id of ['m5', 'm6', 'm7']) {
    f.fresh.delete(id);
    f.draw();
    assert.deepEqual(f.visible(), ['m3', '··· 1 more new', 'm5', 'm6', 'm7']);
  }
});

test('2046 three or fewer new replies leave no more row, even after reading', () => {
  for (const n of [1, 2, 3]) {
    const f = closedAfterSend(n);
    assert.deepEqual(f.visible(), ['m3', ...f.fresh]);
    f.read();
    f.fresh.clear();
    setLevel(f.state, f.state.stacks[0], 'folded');
    f.draw();
    assert.equal(f.cards.get('m3').dataset.folded, 'true');
    assert.equal(drawn(f.list, 'm3'), true);
    assert.equal(f.more(), null);
  }
});

test('2046 earlier new replies keep stars, notes and waiting questions outside the hidden count', () => {
  const f = closedAfterSend(8, { extra: { 4: { acts: { starred: true } }, 5: { yours: { note: true } },
    6: { question: waiting('reader') } } });
  assert.deepEqual(f.visible(), ['m3', '··· 2 more new', 'm4', 'm5', 'm6', 'm9', 'm10', 'm11']);
  for (const id of ['m4', 'm5', 'm6']) assert.notEqual(f.cards.get(id).dataset.folded, 'true');
});

test('2046 an arriving reply cannot file the sent row in the Record', () => {
  const arrivals = new Set(['m7']);
  const f = closedAfterSend(4, { options: { arrivals } });
  assert.deepEqual(f.visible(), ['m3', '··· 1 more new', 'm5', 'm6', 'm7']);
  assert.equal(f.cards.get('m3').dataset.folded, 'true');
  assert.equal(f.state.arrivalFolds.get('m1').ids.has('m3'), false);
});

test('2046 the sparse count includes missing replies without counting later arrivals twice', () => {
  const landed = [];
  const snapshot = { sent_id: 'm3', count: 12, first_id: 'm4', through: 15 };
  const items = [message(1), message(3, 'm1', { author_id: 'reader' }),
    ...[4, 5, 13, 14, 15, 16].map(n => message(n, 'm1', { unread: true }))];
  const f = fixture(items, [], { earlierReplies: () => ({ cursor: 14, newAfterSent: snapshot }),
    landReply: id => landed.push(id) }, { headerUnread: item => item.unread });
  f.state.levels.set('m1', 'folded');
  f.draw();
  const section = f.state.sections.get('m1');
  const more = section.querySelector('.stack-more-new');
  assert.equal(more.textContent, '··· 10 more new');
  assert.deepEqual(items.filter(item => drawn(f.list, item.id)).map(item => item.id), ['m1', 'm3', 'm14', 'm15', 'm16']);
  more.onclick();
  assert.deepEqual(landed, ['m4']);
});

test('2046 a later reader send resets the boundary and ignores a prior sparse count', () => {
  const f = closedAfterSend(5, { extra: { 7: { author_id: 'reader' } },
    on: { earlierReplies: () => ({ cursor: 7, newAfterSent: { sent_id: 'm3', count: 20, first_id: 'm4', through: 6 } }) } });
  f.fresh.delete('m7');
  setLevel(f.state, f.state.stacks[0], 'folded');
  f.draw();
  assert.equal(f.cards.get('m7').dataset.folded, 'true');
  assert.equal(f.more(), null);
  assert.equal(drawn(f.list, 'm8'), true);
});

test('2057 a reply changes the adjoining card edges only in its own dossier', () => {
  const incoming = message(5, 'm1');
  const options = {};
  const f = fixture([message(1), message(2, 'm1'), message(3), message(4, 'm3'), incoming], [], {}, options);
  const added = f.cards.get(incoming.id);
  added.remove();
  f.messages.delete(incoming.id);
  f.draw();

  const edges = id => {
    const { stackOverlap, stackCovered } = f.cards.get(id).dataset;
    return [stackOverlap, stackCovered];
  };
  assert.deepEqual(edges('m4'), ['true', 'false']);
  assert.deepEqual(edges('m3'), ['false', 'true']);
  const writes = [];
  for (const id of ['m3', 'm4']) {
    const card = f.cards.get(id);
    card.dataset = new Proxy(card.dataset, {
      set(data, key, value) {
        if (['stackOverlap', 'stackCovered'].includes(key)) writes.push([id, key, value]);
        return Reflect.set(data, key, value);
      },
    });
  }
  f.list.append(added);
  f.messages.set(incoming.id, incoming);
  options.arrivals = new Set([incoming.id]);
  f.draw();
  assert.deepEqual(f.state.stacks.map(stack => stack.id), ['m1', 'm3']);
  assert.deepEqual(edges('m2'), ['true', 'true']);
  assert.deepEqual(edges('m5'), ['true', 'false']);
  assert.deepEqual(writes, [], 'never clear and restore the edges of unchanged cards');
});

test('2057 detached replies and a local send share one arrangement without treating history as a new send', async () => {
  const { StackFeed } = await import('../web/stack-feed.mjs');
  const past = message(2, 'm1', { author_id: 'reader' });
  const remote = message(3, 'm1'), local = message(4, 'm1', { author_id: 'reader' });
  const options = {}, deals = [];
  const f = fixture([message(1), past, remote, local], [], {}, options);
  for (const item of [remote, local]) {
    f.cards.get(item.id).remove();
    f.messages.delete(item.id);
  }
  const feed = {
    viewer: 'reader', newestSeen: null, state: f.state,
    arrange: StackFeed.prototype.arrange,
    messages: () => f.messages,
    quietDossierChanges: () => null,
    paintArrangement(reading, detachedEntries, arrivals) {
      if (arrivals?.has(local.id)) assert.ok(this.state.kept.has(local.id));
      Object.assign(options, { reading, detachedEntries, arrivals });
      f.draw();
    },
    deal(item) {
      assert.ok(f.list.contains(f.cards.get(item.id)));
      deals.push(item.id);
    },
  };
  const draw = (entries, arrivals) => StackFeed.prototype.arrived.call(feed, [...f.messages.values()], null, entries, arrivals);
  draw(null, null);
  assert.deepEqual(deals, []);
  for (const item of [remote, local]) f.messages.set(item.id, item);
  f.list.append(f.cards.get(local.id));
  draw([f.cards.get(remote.id)], new Set([remote.id, local.id]));
  assert.deepEqual(deals, [local.id]);
  assert.equal(feed.newestSeen, local.seq);
  const section = f.state.sections.get('m1');
  assert.ok(section.contains(f.cards.get(remote.id)));
  assert.ok(section.contains(f.cards.get(local.id)));
  feed.arrange();
  assert.equal(options.detachedEntries, undefined);
  assert.equal(options.arrivals, undefined);
  draw(null, null);
  assert.deepEqual(deals, [local.id]);
  assert.ok(section.contains(f.cards.get(remote.id)));
});
