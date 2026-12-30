import test from 'node:test';
import assert from 'node:assert/strict';
import * as pending from '../web/pending-sends.mjs';
import * as chatView from '../web/dossier-chat.mjs';
import * as imageOwner from '../web/card-images.mjs';
import { Uploads } from '../web/uploads.mjs';
import { miniDocument, Element } from './fixtures/mini_dom.mjs';
let content;
try { content = await import('../web/message-card-content.mjs'); } catch (error) { if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error; }
const pin={authority_id:'a',authority_epoch:'e'};
const image={id:'image-A',name:'A.png',content_type:'image/png',size_bytes:3,sha256:'aaa',inline:true};
const fixture = t => {
  const doc=miniDocument(), observers=[], oldDoc=globalThis.document, oldObserver=globalThis.IntersectionObserver;
  const make=doc.createElement;
  doc.createElement=tag=>{
    const n=make(tag);n.ownerDocument=doc;n.nodeType=1;
    Object.defineProperties(n,{parentElement:{get(){return this.parent;}},parentNode:{get(){return this.parent;}},childNodes:{get(){return this.children;}},
      nextElementSibling:{get(){const children=this.parent?.children??[];return children[children.indexOf(this)+1]??null;}},
      previousElementSibling:{get(){const children=this.parent?.children??[];return children[children.indexOf(this)-1]??null;}},firstElementChild:{get(){return this.children.find(c=>typeof c==='object')??null;}},lastElementChild:{get(){return this.children.filter(c=>typeof c==='object').at(-1)??null;}}});
    n.getClientRects=()=>n.hidden?[]:[{top:40,bottom:80}];
    n.getBoundingClientRect=()=>({top:40,bottom:80});
    n.contains=other=>n===other||[...n.descendants()].includes(other);
    n.after=(...nodes)=>{for(const node of nodes)n.parent.insertBefore(node,n.nextElementSibling);};
    n.before=node=>n.parent.insertBefore(node,n);
    return n;
  };
  doc.createTextNode=text=>Object.assign(doc.createElement('text'),{nodeType:3,data:String(text),textContent:String(text)});
  doc.createElementNS=(_ns,tag)=>doc.createElement(tag);
  doc.body=doc.createElement('body');doc.body.root=true;doc.defaultView={scrollBy(){}};
  globalThis.document=doc;
  globalThis.IntersectionObserver=class {constructor(callback){this.callback=callback;observers.push(this);}observe(){}unobserve(){}disconnect(){}};
  t.after(()=>{globalThis.document=oldDoc;globalThis.IntersectionObserver=oldObserver;});
  const host=doc.createElement('div');doc.body.append(host);
  const item={id:'submission-A',sendOperationId:'send-A',presentPending:true,topicId:'t',sourceRef:{kind:'topic',id:'t'},authority:{...pin},status:'preparing',
    snapshot:{body:'**Exact A** and [a link](https://example.test/)',attachments:[]}};
  const editor={key:'editor-A',context:{instanceId:'i',actor:'person',topicId:'t'},draft:{body:'later B'},submissions:[item]};
  const paint=options=>pending.paintPendingSends(host,[editor],{topicId:'t',underway:()=>true,...options});
  const card=()=>host.querySelector('[data-pending-send]');
  return {doc,host,item,editor,paint,card,observers};
};
const confirm = f => {
  f.item.status='confirmed';f.item.receipt={instance_id:'i',operation_id:'send-A',kind:'message.send',status:'committed',recorded:true,result:{message_id:'m-real',seq:42}};
  return {id:'m-real',topic_id:'t',seq:42,author_id:'person',author_kind:'human',body:f.item.snapshot.body,attachments:[],revision:1};
};

test('1876 only an empty pending pass can skip the feed scan', t => {
  const f = fixture(t), needed = () => pending.needsPendingPaint(f.host, [f.editor], 't');
  assert.equal(needed(), true, 'the first pending card has no retained node yet');
  f.paint();
  assert.equal(pending.needsPendingPaint(f.host, [], 'elsewhere'), true, 'navigation must clear the old card');
  const sent = confirm(f);
  assert.equal(needed(), true, 'a receipt alone does not retire a pending card');
  assert.ok(pending.adoptPendingSend(f.host, [f.editor], sent, { topicId: 't', authority: pin }));
  assert.equal(needed(), false, 'the same submission is already canonical');
  const other = { ...f.item, id: 'other', status: 'refused', receipt: null };
  f.editor.submissions.push(other);
  assert.equal(needed(), true, 'another submission can still need a retry control');
  other.detached = true;
  assert.equal(needed(), false);
});

for (const status of ['preparing','prepared','confirmed']) test('1273 frozen message submission without reply_to targets its dossier ('+status+')',t=>{
  const f=fixture(t);f.item.sourceRef={kind:'message',id:'earlier-parent'};f.item.status=status;
  f.item.replySource={sourceRef:{...f.item.sourceRef},topicId:'t',destinationId:'t',whisper:false,authority:{...pin}};
  assert.equal(Object.hasOwn(f.item.snapshot,'reply_to'),false);
  const folder=f.doc.createElement('section'),replies=f.doc.createElement('div'),later=f.doc.createElement('div'),end=f.doc.createElement('dialog');
  folder.append(replies);replies.append(later);f.host.append(folder,end);
  const before=structuredClone(f.item),seen=[];
  f.editor.context.sourceRef={kind:'message',id:'later-opened-B'};
  f.paint({target:ref=>{seen.push(ref);return ref?.id==='earlier-parent'?replies:null;},end});
  const card=f.card();assert.equal(card.parentElement,replies);assert.equal(later.nextElementSibling,card);
  assert.equal(seen[0].id,'earlier-parent');assert.deepEqual(f.item,before);assert.equal(f.editor.draft.body,'later B');
  assert.equal(card.dataset.id,undefined);assert.equal(card.dataset.seq,undefined);
});
test('1273 explicit reply wins over source while topic/Notebook sources remain root sends',t=>{
  const f=fixture(t);f.item.sourceRef={kind:'message',id:'original'};f.item.snapshot.reply_to='explicit';let ref;
  f.paint({target:value=>{ref=value;return null;}});assert.equal(ref.id,'explicit');
  delete f.item.snapshot.reply_to;
  for(const kind of ['topic','memory']){f.item.sourceRef={kind,id:'not-a-message'};f.paint({target:value=>{ref=value;return null;}});assert.equal(ref,null);}
});

test('1249 first handoff is an ordinary formatted own card, without canonical identity or controls',t=>{
  const f=fixture(t);f.paint();const card=f.card();
  assert.equal(card.classList.contains('message-card'),true);assert.equal(card.classList.contains('own-message'),true);
  assert.equal(card.querySelector('pre'),null,'the exact words use the ordinary formatter');
  assert.equal(card.querySelector('strong').text,'Exact A');assert.equal(card.querySelector('a').text,'a link');
  assert.equal(card.querySelector('.author-name').text,'person');assert.equal(card.querySelector('.pending-send-state').text,'Sending…');
  assert.equal(card.dataset.id,undefined);assert.equal(card.dataset.seq,undefined);assert.equal(card.getAttribute('role'),'article');
  assert.equal(card.querySelector('.pending-send-check').hidden,true);assert.equal(card.querySelector('[aria-pressed]'),null);
});

test('1249 repaint and unknown confirmation keep exact A, nodes and Check confirmation apart from B',t=>{
  const f=fixture(t);let checks=0;f.paint();const card=f.card(),words=card.querySelector('.message-preview'),link=card.querySelector('a');link.focus();
  f.editor.draft.body='Changed B';f.item.status='prepared';
  f.paint({underway:()=>false,check:()=>checks++});
  assert.equal(f.card(),card);assert.equal(card.querySelector('.message-preview'),words);assert.equal(card.querySelector('a'),link);assert.equal(f.doc.activeElement,link);
  assert.match(card.querySelector('.pending-send-state').text,/unknown/);assert.equal(card.querySelector('button').hidden,true);assert.equal(card.querySelector('button').onclick,null);assert.equal(checks,0);
  assert.equal(card.querySelector('strong').text,'Exact A');assert.equal(f.editor.draft.body,'Changed B');
});

test('1249 frozen reply destination places all submissions at the dossier tail above New; roots keep the composer end',t=>{
  const f=fixture(t),folder=f.doc.createElement('section'),replies=f.doc.createElement('div'),parent=f.doc.createElement('div'),later=f.doc.createElement('div'),line=f.doc.createElement('hr'),end=f.doc.createElement('dialog');
  folder.append(parent,replies);replies.append(later);f.host.append(folder,line,end);f.item.snapshot.reply_to='actual-parent';
  const target=ref=>ref?.id==='actual-parent'?replies:null;
  f.paint({target,end});const card=f.card();assert.equal(card.parentElement,replies);assert.equal(later.nextElementSibling,card);assert.equal(folder.nextElementSibling,line);
  const second={...structuredClone(f.item),id:'submission-B',sendOperationId:'send-B'};f.editor.submissions.push(second);f.paint({target,end});
  const b=f.host.querySelectorAll('[data-pending-send]')[1];assert.deepEqual(replies.children,[later,card,b]);
  let moves=0;const insert=replies.insertBefore.bind(replies);replies.insertBefore=(...args)=>{moves++;return insert(...args);};card.querySelector('a').focus();f.paint({target,end});assert.equal(moves,0);
  f.item.snapshot.reply_to=null;second.snapshot.reply_to=null;f.paint({end});assert.equal(b.nextElementSibling,end);assert.equal(card.nextElementSibling,b);
});

test('1249 moving a focused connected pending child to BODY restores focus and place without stealing later writing',t=>{
  const f=fixture(t);f.paint();const card=f.card(),link=card.querySelector('a');link.focus();let y=40,scrolls=[];
  pending.keepPendingSendPlace(f.host,()=>{f.doc.activeElement=f.doc.body;y=-1200;},{top:()=>y,scroll:delta=>scrolls.push(delta)});
  assert.equal(link.isConnected,true);assert.equal(f.doc.activeElement,link);assert.deepEqual(scrolls,[-1240]);
  const writing=f.doc.createElement('textarea');f.host.append(writing);link.focus();scrolls=[];
  pending.keepPendingSendPlace(f.host,()=>{writing.focus();y=70;},{top:()=>y,scroll:delta=>scrolls.push(delta)});
  assert.equal(f.doc.activeElement,writing);assert.deepEqual(scrolls,[]);
  link.focus();scrolls=[];let current=true;
  pending.keepPendingSendPlace(f.host,()=>{f.doc.activeElement=f.doc.body;current=false;y=90;},{current:()=>current,top:()=>y,scroll:delta=>scrolls.push(delta)});
  assert.equal(f.doc.activeElement,f.doc.body);assert.deepEqual(scrolls,[]);
});

for (const separateEditor of [false,true]) test(`1249 two root submissions repaint without moves or lost focused children (${separateEditor?'two editors':'one editor'})`,t=>{
  const f=fixture(t),end=f.doc.createElement('dialog');f.host.append(end);
  const second={...structuredClone(f.item),id:'submission-B',sendOperationId:'send-B',snapshot:{body:'**Frozen B**',attachments:[]}};
  const next={...f.editor,key:'editor-B',draft:{body:'later C'},submissions:[second]};
  const editors=separateEditor?[f.editor,next]:[f.editor];if(!separateEditor)f.editor.submissions.push(second);
  const before=structuredClone({second,draft:f.editor.draft,nextDraft:next.draft});
  const paint=()=>pending.paintPendingSends(f.host,editors,{topicId:'t',underway:()=>false,end});
  paint();const a=f.card(),b=f.host.querySelectorAll('[data-pending-send]')[1],link=a.querySelector('a'),check=a.querySelector('button');
  assert.deepEqual(f.host.children,[a,b,end]);
  const moves=[],insert=f.host.insertBefore.bind(f.host);f.host.insertBefore=(node,where)=>{moves.push({node,where});return insert(node,where);};
  for(const focused of [link,check]){
    focused.focus();paint();
    assert.equal(moves.length,0,'an already-correct root group must not be removed and reinserted');
    assert.deepEqual(f.host.children,[a,b,end]);assert.equal(f.doc.activeElement,focused);
    assert.equal(a.querySelector('a'),link);assert.equal(a.querySelector('button'),check);
  }
  assert.deepEqual({second,draft:f.editor.draft,nextDraft:next.draft},before);
  assert.equal(b.querySelector('strong').text,'Frozen B');
});

function pendingDossier(f) {
  const section = f.doc.createElement('section'), replies = f.doc.createElement('div');
  section.className = 'reply-stack';
  Object.assign(section.dataset, { stack: 'root', view: 'chat' });
  replies.className = 'stack-replies';
  section.append(replies);
  f.host.append(section);
  f.item.snapshot.reply_to = 'root';
  return { section, replies, draw: options => f.paint({ target: () => replies, ...options }) };
}

test('2155 pending Chat words and their one surface survive receipt and adoption', t => {
  const f = fixture(t), { replies, draw } = pendingDossier(f);
  draw();
  const card = f.card(), surface = card.querySelector('.chat-surface'), link = card.querySelector('a');
  assert.equal(card.parentElement, replies);
  assert.equal(card.dataset.chatBubble, 'own');
  assert.equal(card.dataset.chatOpening, 'plain');
  assert.equal(card.dataset.chatRun, 'only');
  assert.ok(surface && link);
  assert.equal(card.dataset.id, undefined);
  const state = card.querySelector('.pending-send-state');
  assert.equal(state.parentElement, card);
  assert.equal(state.textContent, 'Sending…');
  link.focus();
  const sent = { ...confirm(f), reply_to: 'root' };
  draw();
  assert.equal(card.querySelector('.chat-surface'), surface);
  const adopted = pending.adoptPendingSend(f.host, [f.editor], sent, { topicId: 't' });
  assert.equal(adopted.card, card);
  assert.equal(state.isConnected, false);
  assert.equal(card.querySelector('.message-author').dataset.pendingTime, undefined);
  card.dataset.id = sent.id;
  content.paintCardWords(card, sent, content.cardWordOptions(sent, { revision: 1, copyFences: 'feed' }));
  chatView.paintChatReplies([card], { messages: new Map([[sent.id, sent]]),
    state: { viewer: 'person', recordRows: new Set(), earlierRows: new Set(), folded: new Set(), writing: new Set() } }, true, 'root');
  assert.deepEqual(card.querySelectorAll('.chat-surface'), [surface]);
  assert.equal(card.querySelector('a'), link);
  assert.equal(f.doc.activeElement, link);
});

for (const raced of [false, true]) test(`2155 focus on a pending parent link follows the saved reply (race ${raced})`, t => {
  const f = fixture(t), { replies, draw } = pendingDossier(f);
  f.item.snapshot.reply_to = 'earlier';
  const echo = f.doc.createElement('button');
  echo.className = 'reply-echo';
  chatView.paintChatReplies([], { state: { viewer: 'person' }, messages: new Map() }, true, 'root',
    replies, undefined, { previousId: 'later', paintEcho: () => echo });
  draw();
  const card = f.card();
  assert.equal(echo.nextElementSibling, card);
  echo.focus();
  const sent = confirm(f);
  if (raced) {
    const saved = f.doc.createElement('div');
    saved.dataset.id = sent.id;
    replies.prepend(saved);
    pending.reconcilePlacedSend(f.host, [f.editor], sent, saved, { topicId: 't' });
    assert.equal(f.doc.activeElement, saved);
  } else {
    pending.keepPendingSendPlace(f.host, () => {
      const adopted = pending.adoptPendingSend(f.host, [f.editor], sent, { topicId: 't' });
      assert.equal(adopted.card, card);
      // The feed inserts the card before the stack puts it back. Reparenting
      // can blur a focused card even though the card itself survives.
      f.host.prepend(card);
      f.doc.activeElement = f.doc.body;
      replies.append(card);
    }, { keepPageAnchor: true });
    assert.equal(f.doc.activeElement, card);
  }
  assert.equal(echo.isConnected, false);
});

for (const minutes of [1, 60, 61]) test(`2155 pending and saved Chat runs agree after ${minutes} minutes`, t => {
  const f = fixture(t), { replies, draw } = pendingDossier(f);
  const now = f.item.attemptedMs = Date.now();
  const earlier = { id: 'earlier', author_id: 'person', sent_ms: now - minutes * 60000, body: 'Earlier' };
  const previous = f.doc.createElement('div'), hidden = f.doc.createElement('div');
  previous.dataset.id = earlier.id;
  hidden.hidden = true;
  replies.append(previous, hidden);
  const context = { messages: new Map([[earlier.id, earlier]]),
    state: { viewer: 'person', recordRows: new Set(), earlierRows: new Set(), folded: new Set(), writing: new Set() } };
  chatView.paintChatReplies([previous, hidden], context, true, 'root', replies, earlier.sent_ms);
  draw();
  const card = f.card(), run = card.dataset.chatRun;
  const neighbor = previous.dataset.chatRun;
  const divider = replies.querySelector('.chat-time-break');
  assert.equal(run, minutes < 60 ? 'last' : 'only');
  assert.equal(neighbor, minutes < 60 ? 'first' : 'only');
  assert.equal(Boolean(divider), minutes >= 60);
  if (divider) assert.equal(divider.nextElementSibling, card);
  const sent = { ...confirm(f), sent_ms: now, reply_to: 'root' };
  draw();
  assert.equal(replies.querySelector('.chat-time-break'), divider);
  pending.adoptPendingSend(f.host, [f.editor], sent, { topicId: 't' });
  assert.equal(replies.querySelector('.chat-time-break'), null);
  card.dataset.id = sent.id;
  context.messages.set(sent.id, sent);
  const rows = [previous, hidden];
  if (chatView.chatBreak(earlier.sent_ms, sent.sent_ms)) rows.push(chatView.chatDivider(now, f.doc));
  chatView.paintChatReplies([...rows, card], context, true, 'root', replies, now);
  assert.equal(card.dataset.chatRun, run);
  assert.equal(previous.dataset.chatRun, neighbor);
});

test('2155 moving a pending reply restores only its own saved neighbor', t => {
  const f = fixture(t), { replies, draw } = pendingDossier(f);
  const items = ['a', 'b', 'c'].map(id => ({ id, author_id: 'person', body: id, sent_ms: Date.now() }));
  const cards = items.map(item => {
    const card = f.doc.createElement('div');
    card.dataset.id = item.id;
    return card;
  });
  const context = { messages: new Map(items.map(item => [item.id, item])),
    state: { viewer: 'person', recordRows: new Set(), earlierRows: new Set(), folded: new Set(), writing: new Set() } };
  const runs = () => cards.map(card => card.dataset.chatRun);
  replies.append(cards[0], cards[1]);
  chatView.paintChatReplies(cards.slice(0, 2), context, true, 'root', replies, items[1].sent_ms);
  draw();
  assert.equal(cards[1].dataset.chatRun, 'middle');
  const floating = f.doc.createElement('div');
  f.doc.body.append(floating);
  draw({ windowTarget: () => floating });
  assert.equal(cards[1].dataset.chatRun, 'last');
  draw();
  replies.insertBefore(cards[2], f.card());
  chatView.paintChatReplies(cards, context, true, 'root', replies, items[2].sent_ms);
  chatView.refreshPendingChat(replies);
  assert.deepEqual(runs(), ['first', 'middle', 'middle']);
  pending.clearPendingSends(f.host);
  assert.deepEqual(runs(), ['first', 'middle', 'last']);
});

test('2155 local time dividers leave with cleared or detached sends', t => {
  const f = fixture(t), { replies, draw } = pendingDossier(f);
  f.item.attemptedMs = Date.now() - 3660000;
  const second = { ...f.item, id: 'second', sendOperationId: 'send-B', attemptedMs: Date.now() };
  f.editor.submissions.push(second);
  draw();
  const divider = replies.querySelector('.chat-time-break');
  assert.ok(divider);
  draw();
  assert.deepEqual(replies.querySelectorAll('.chat-time-break'), [divider]);
  assert.deepEqual(replies.querySelectorAll('[data-pending-send]').map(c => c.dataset.chatRun), ['only', 'only']);
  second.detached = true;
  draw();
  assert.equal(divider.isConnected, false);
  second.detached = false;
  draw();
  assert.ok(replies.querySelector('.chat-time-break'));
  pending.clearPendingSends(f.host);
  assert.equal(replies.childElementCount, 0);
});

test('2155 a retained refusal follows the resolved list, including switches without a send repaint', t => {
  const f = fixture(t), { section, replies, draw } = pendingDossier(f);
  f.item.status = 'refused';
  const options = { failureReason: () => 'Choose a smaller file.' };
  draw(options);
  const card = f.card(), status = card.querySelector('.pending-send-state');
  const check = chat => {
    assert.equal(card.dataset.chatBubble, chat ? 'own' : undefined);
    assert.equal(card.querySelectorAll('.chat-surface').length, Number(chat));
    assert.equal(status.parentElement, chat ? card : card.querySelector('.message-author'));
    assert.match(status.textContent, /Not sent/);
    assert.equal(card.querySelector('.pending-send-reason').textContent, 'Choose a smaller file.');
  };
  check(true);
  const ghost = f.doc.createElement('div');
  ghost.className = 'fold-ghost';
  ghost.inert = true;
  replies.append(ghost);
  section.dataset.view = 'cards';
  chatView.refreshPendingChat(replies);
  check(false);
  section.dataset.view = 'chat';
  chatView.refreshPendingChat(replies);
  check(true);
  ghost.remove();
  const record = f.doc.createElement('button');
  record.className = 'stack-record-toggle';
  record.setAttribute('aria-expanded', 'true');
  section.append(record);
  draw(options);
  check(false);
  record.remove();
  draw(options);
  check(true);
  const floating = f.doc.createElement('div');
  f.doc.body.append(floating);
  draw({ ...options, windowTarget: () => floating });
  assert.equal(card.parentElement, floating);
  check(false);
  draw(options);
  check(true);
  draw({ ...options, target: () => null });
  check(false);
});

test('2155 consecutive local Chat replies keep their runs and placement action below the words', t => {
  const f = fixture(t), { draw } = pendingDossier(f);
  const second = { ...f.item, id: 'second', sendOperationId: 'send-B', snapshot: { body: 'Second', reply_to: 'root' } };
  f.editor.submissions.push(second);
  confirm(f);
  let checked;
  draw({ underway: (_editor, item) => item === second, check: (_editor, item) => { checked = item; } });
  const [first, next] = f.host.querySelectorAll('[data-pending-send]');
  assert.deepEqual([first.dataset.chatRun, next.dataset.chatRun], ['first', 'last']);
  const action = first.querySelector('.pending-send-check');
  assert.equal(action.parentElement, first);
  assert.equal(action.hidden, false);
  action.onclick();
  assert.equal(checked, f.item);
  assert.equal(next.querySelector('.pending-send-check').hidden, true);
  f.item.detached = true;
  draw();
  assert.equal(f.card(), next);
  assert.equal(next.dataset.chatRun, 'only');
});

test('1249 receipt alone keeps the local card; matching canonical admission adopts the same node once',t=>{
  const f=fixture(t);f.paint();const card=f.card(),words=card.querySelector('.message-preview'),link=card.querySelector('a');link.focus();
  const message=confirm(f);f.paint();assert.equal(f.card(),card,'a committed receipt alone is not placement');
  assert.equal(typeof pending.adoptPendingSend,'function');const adopted=pending.adoptPendingSend(f.host,[f.editor],message,{topicId:'t'});
  assert.equal(adopted.card,card);assert.equal(adopted.refocus,true);assert.equal(card.dataset.pendingSend,undefined);
  content.paintCardWords(card,message,content.cardWordOptions(message,{revision:1}));
  assert.equal(card.querySelector('.message-preview'),words);assert.equal(card.querySelector('a'),link);assert.equal(f.doc.activeElement,link);
  f.paint({placed:()=>false});assert.equal(f.host.children.filter(n=>n.classList.contains('message-card')).length,1,'retained confirmed history cannot recreate a pending card after eviction');
  assert.equal(pending.adoptPendingSend(f.host,[f.editor],message,{topicId:'t'}),null);
});

test('1249 wrong identity/topic/author/sequence, refused, detached or retired input cannot adopt',t=>{
  const f=fixture(t);f.paint();const card=f.card(),message=confirm(f);assert.equal(typeof pending.adoptPendingSend,'function');
  for(const patch of [{id:'wrong'},{topic_id:'other'},{author_id:'other'},{seq:43}])assert.equal(pending.adoptPendingSend(f.host,[f.editor],{...message,...patch},{topicId:'t'}),null);
  for(const [key,value] of [['status','refused'],['detached',true]]){const before=f.item[key];f.item[key]=value;assert.equal(pending.adoptPendingSend(f.host,[f.editor],message,{topicId:'t'}),null);f.item[key]=before;}
  assert.equal(pending.adoptPendingSend(f.host,[f.editor],message,{topicId:'t',current:()=>false}),null);assert.equal(f.card(),card);
  assert.equal(pending.adoptPendingSend(f.host,[f.editor],message,{topicId:'t',authority:{authority_id:'other',authority_epoch:'e'}}),null);
  for(const [key,value] of [['instance_id','foreign'],['operation_id','different-operation']]) {
    const before=f.item.receipt[key];f.item.receipt[key]=value;assert.equal(pending.adoptPendingSend(f.host,[f.editor],message,{topicId:'t'}),null);f.item.receipt[key]=before;
  }
});

test('1249 canonical changed content wins while the outer card remains',t=>{
  const f=fixture(t);f.paint();const card=f.card(),old=card.querySelector('strong');const message={...confirm(f),body:'**Server canonical**'};
  assert.ok(pending.adoptPendingSend);assert.equal(pending.adoptPendingSend(f.host,[f.editor],message,{topicId:'t'}).card,card);
  content.paintCardWords(card,message,content.cardWordOptions(message,{revision:2}));assert.equal(card.querySelector('strong').text,'Server canonical');assert.notEqual(card.querySelector('strong'),old);
});

test('1249 original submission links choose A images instead of current B',t=>{
  const f=fixture(t);f.item.snapshot.attachments=[{id:image.id}];
  f.editor.uploadState={submission_links:{[f.item.id]:{refs:[{selection_id:'A',media_id:image.id}]}},entries:[
    {selection_id:'A',ready_descriptor:{...image,media_id:image.id,media_revision:2,state:'ready'}},
    {selection_id:'B',selected:true,ready_descriptor:{...image,media_id:'image-B',name:'B.png',media_revision:2,state:'ready'}}]};
  assert.ok(pending.pendingSendVisual);const visual=pending.pendingSendVisual(f.editor,f.item);assert.deepEqual(visual.attachments,[image]);
  f.paint();assert.equal(f.card().querySelectorAll('.card-image').length,1);assert.equal(f.card().querySelector('.card-image').getAttribute('aria-label'),'Image: A.png');
  assert.equal(f.editor.uploadState.entries[1].selected,true);assert.equal(f.item.snapshot.attachments[0].id,image.id);
});

test('1249 identical displayed images retain their host and focused picture at canonical adoption',t=>{
  const f=fixture(t);f.item.snapshot.attachments=[image];f.paint();const card=f.card(),host=card.querySelector('.card-image');
  const picture=f.doc.createElement('img');picture.className='image-thumb';picture.src='blob:already-authorized-A';picture.hidden=false;host.prepend(picture);picture.focus();
  const message={...confirm(f),attachments:[image]};assert.ok(pending.adoptPendingSend);pending.adoptPendingSend(f.host,[f.editor],message,{topicId:'t'});
  imageOwner.adoptCardImages(card,message,async()=>{throw Error('identical loaded picture must not reread');});imageOwner.paintCardImages(card,message,async()=>null);
  assert.equal(card.querySelector('.card-image'),host);assert.equal(card.querySelector('img'),picture);assert.equal(picture.dataset.key,'m-real:image-A');assert.equal(f.doc.activeElement,picture);
});

test('1044 painting a feed without pending cards reads neither selection nor viewport', t => {
  const { doc, host } = fixture(t);
  let selectionReads = 0, viewportReads = 0, paints = 0;
  doc.getSelection = () => { selectionReads++; return null; };
  Object.defineProperty(doc.defaultView, 'innerHeight', {
    get() { viewportReads++; return 800; },
  });
  const result = pending.keepPendingSendPlace(host, () => { paints++; return 'painted'; });
  assert.deepEqual({ result, paints, selectionReads, viewportReads },
    { result: 'painted', paints: 1, selectionReads: 0, viewportReads: 0 });
});

test('1249 a focused handoff holds one card; later writing and retired pages do not scroll',t=>{
  const f=fixture(t);f.paint();const card=f.card();card.focus();let y=100,reads=0,scrolls=[];
  assert.ok(pending.keepPendingSendPlace);pending.keepPendingSendPlace(f.host,()=>{y=150;},{top:()=>{reads++;return y;},scroll:delta=>scrolls.push(delta)});
  assert.deepEqual(scrolls,[50]);assert.equal(reads,2);
  const writing=f.doc.createElement('textarea');f.host.append(writing);writing.focus();reads=0;scrolls=[];
  pending.keepPendingSendPlace(f.host,()=>{y=200;},{top:()=>{reads++;return y;},scroll:delta=>scrolls.push(delta)});assert.equal(reads,0);assert.deepEqual(scrolls,[]);
});

test('1249 access retirement disposes local visuals without erasing submission or successor',t=>{
  const f=fixture(t);f.paint();const before=structuredClone(f.item);f.paint({current:()=>false});assert.equal(f.card(),null);
  assert.deepEqual(f.item,before);assert.equal(f.editor.draft.body,'later B');
});

test('413 receipt of an already placed card transfers focus without moving the card or viewport',t=>{
  const f=fixture(t);f.paint();const local=f.card();local.focus();
  const message=confirm(f),canonical=f.doc.createElement('div'),between=f.doc.createElement('div');
  canonical.dataset.id=message.id;canonical.className='message-card';f.host.prepend(canonical,between);
  let top=100,scrolls=[];
  canonical.focus=options=>{assert.deepEqual(options,{preventScroll:true});f.doc.activeElement=canonical;};
  pending.keepPendingSendPlace(f.host,()=>{const result=pending.reconcilePlacedSend(f.host,[f.editor],message,canonical,{topicId:'t'});top=120;return result;},
    {top:()=>top,scroll:delta=>scrolls.push(delta)});
  assert.deepEqual(f.host.children,[canonical,between]);assert.equal(f.doc.activeElement,canonical);assert.deepEqual(scrolls,[]);
  f.paint({placed:()=>true});assert.deepEqual(f.host.children,[canonical,between]);
});

test('1249 retained image preview checks frozen operation binding before and after an asynchronous read',async()=>{
  assert.equal(typeof Uploads.prototype.previewSubmission,'function');
  const editor={key:'key',context:{instanceId:'i',actor:'person'},uploadState:{submission_links:{s:{refs:[{selection_id:'A',media_id:image.id}]}},entries:[]}};
  const entry={selection_id:'A',binding:{instance_id:'i',actor_id:'person',editor_key:'key',topic_id:'t',authority:{...pin}},ready_descriptor:{media_id:image.id}};editor.uploadState.entries.push(entry);
  const item={id:'s',topicId:'t',authority:{...pin},snapshot:{attachments:[image]}};
  const uploads=Object.assign(Object.create(Uploads.prototype),{editor,session:{authority:{...pin}},registry:{runtime:{current:{...pin}}},valid:()=>true});
  let release,reads=0;uploads.preview=async id=>{reads++;assert.equal(id,'A');return new Promise(resolve=>release=resolve);};
  const read=uploads.previewSubmission(item,image);item.detached=true;release(new Blob(['A']));assert.equal(await read,null);assert.equal(reads,1);
  item.detached=false;uploads.registry.runtime.current={authority_id:'other',authority_epoch:'e'};assert.equal(await uploads.previewSubmission(item,image),null);assert.equal(reads,1);
});


test('1254 a visible pending card keeps its place with focus on an outside button',t=>{
  const f=fixture(t);f.paint();const card=f.card(),button=f.doc.createElement('button');f.host.append(button);button.focus();let y=40,scrolls=[];
  pending.keepPendingSendPlace(f.host,()=>{y=-1200;},{top:()=>y,scroll:delta=>scrolls.push(delta)});
  assert.equal(f.doc.activeElement,button);assert.deepEqual(scrolls,[-1240]);
});

test('1254 two registered editors keep first-handed submission order when the older editor sends later',t=>{
  const f=fixture(t),end=f.doc.createElement('dialog');f.host.append(end);f.item.presentPending=false;
  const second={...structuredClone(f.item),id:'first-handed-B',presentPending:true},b={...f.editor,key:'editor-B',submissions:[second]};
  const paint=()=>pending.paintPendingSends(f.host,[f.editor,b],{topicId:'t',underway:()=>true,end});
  paint();const first=f.card();f.item.presentPending=true;paint();
  assert.deepEqual(f.host.querySelectorAll('[data-pending-send]').map(card=>card.dataset.pendingSend),['first-handed-B',f.item.id]);
  assert.equal(f.host.children[0],first);first.querySelector('a').focus();paint();assert.equal(f.doc.activeElement,first.querySelector('a'));
});

test('1041 repeated refusals fold only within the same composer and writing', async t => {
  const f = fixture(t);
  const failed = (id, { body = 'Same words', code = 'FORBIDDEN', minute = 41 } = {}) => ({
    // The box holds later writing, so each failure still owns its words.
    ...structuredClone(f.item), id, status: 'refused',
    attemptedMs: new Date(2026, 10, 5, 23, minute).getTime(),
    snapshot: { body, attachments: [] }, receipt: { error: { code, message: code } },
  });
  const first = failed('first'), latest = failed('latest', { minute: 42 });
  const otherWords = failed('different-words', { body: 'Other words' });
  const otherReason = failed('different-reason', { body: 'Other words', code: 'OFFLINE' });
  f.editor.submissions = [first, latest, otherWords, otherReason];
  const secondEditor = { ...f.editor, key: 'another-composer', submissions: [failed('another-composer')] };
  const paint = () => pending.paintPendingSends(f.host, [f.editor, secondEditor], {
    topicId: 't', failureReason: (_item, error) => error?.code,
  });
  const receipt = latest.receipt;
  latest.status = 'prepared'; latest.receipt = null;
  paint();
  const originalAction = f.host.querySelector('.pending-send-check');
  latest.status = 'refused'; latest.receipt = receipt;
  paint();
  const cards = f.host.querySelectorAll('[data-pending-send]');
  assert.deepEqual(cards.map(card => card.dataset.pendingSend), ['latest', 'different-words', 'different-reason', 'another-composer']);
  assert.match(cards[0].querySelector('.pending-send-state').textContent, /Not sent ×2.*11:42\u00a0PM/);
  assert.equal(cards[0].querySelector('.pending-send-reason').textContent, 'FORBIDDEN');
  const action = cards[0].querySelector('.pending-send-check');
  assert.equal(action.hidden, true);
  assert.equal(action.onclick, null);
  assert.equal(originalAction.hidden, true);
  assert.deepEqual(f.editor.submissions.map(item => item.id), ['first', 'latest', 'different-words', 'different-reason']);
});

for (const change of ['edit', 'send']) {
  test(`1402 a restored refusal explains the failure only until the next ${change}`, t => {
    const f = fixture(t);
    f.editor.localVersion = 4;
    f.editor.draft = structuredClone(f.item.snapshot);
    Object.assign(f.item, {
      status: 'refused', restoredWriting: true, restoredVersion: 4,
      receipt: { error: { code: 'FORBIDDEN' } },
    });
    f.paint();
    assert.equal(f.card().dataset.pendingSend, f.item.id);
    if (change === 'edit') {
      f.editor.draft.body += ' more';
      f.editor.localVersion++;
    } else {
      f.editor.submissions.push({ ...f.item, id: 'retry', status: 'preparing', restoredWriting: false, receipt: null });
    }
    f.paint();
    const ids = f.host.querySelectorAll('[data-pending-send]').map(card => card.dataset.pendingSend);
    assert.deepEqual(ids, change === 'edit' ? [] : ['retry']);
  });
}

test('1402 a connection failure leaves the pending list only once its words are back in the box', t => {
  const f = fixture(t);
  Object.assign(f.item, { status: 'refused', receipt: { error: { code: 'SEND_NOT_RECEIVED' } } });
  f.paint();
  assert.equal(f.card().dataset.pendingSend, f.item.id);
  f.editor.draft = structuredClone(f.item.snapshot);
  f.editor.localVersion = 4;
  Object.assign(f.item, { restoredWriting: true, restoredVersion: 4 });
  f.paint();
  assert.equal(f.card(), null);
});
