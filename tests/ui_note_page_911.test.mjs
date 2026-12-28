import test from 'node:test';
import assert from 'node:assert/strict';
import { NotebookWindows } from '../web/notebook-windows.mjs';
import { NotebookPage } from '../web/notebook-page.mjs';
import { notebookWriting } from '../web/quick-create.mjs';
import { parseDeck, cardText, deckBody } from '../web/deck.mjs';
import { ThingsRail } from '../web/things-rail.mjs';
import { notebookFixture } from './fixtures/notebook_sheet_dom.mjs';

// Real Sheet, NotebookPage, card acts, writer and journal; only transport,
// device storage and DOM geometry are in-memory. No native gesture claim.
function device() {
  const held=new Set(), requested=[], records=new Map(), lifetimes=[];
  const request=result=>{const r={result:structuredClone(result)};queueMicrotask(()=>r.onsuccess?.());return r;};
  const db={close(){},transaction(){
    const tx={objectStore:name=>({
      get:key=>request(records.get(name+key)),
      put:(value,key)=>records.set(name+key,structuredClone(value)),
      delete:key=>records.delete(name+key),
      index:()=>({openKeyCursor:()=>request(null)}),
    })};
    queueMicrotask(()=>queueMicrotask(()=>tx.oncomplete?.()));return tx;
  }};
  return {requested,held,lifetimes,navigator:{platform:'MacIntel',locks:{request(name,options,fn){
    requested.push({name,options});
    const lifetime=(async()=>{
      if(held.has(name))return fn(null);
      held.add(name);try{return await fn({name});}finally{held.delete(name);}
    })();lifetimes.push(lifetime);return lifetime;
  }}},indexedDB:{open(){const r={result:db};queueMicrotask(()=>r.onsuccess?.());return r;}},IDBKeyRange:{only:key=>key}};
}
async function fixture(t, answer, loseCommitted = false) {
  const f = notebookFixture(t), disk = device(), pages = [], sent = [];
  const create = f.doc.createElement;
  f.doc.createElement = tag => {
    const n = create(tag);
    n.style.setProperty = (k,v) => n.style[k] = v;
    n.getClientRects = () => [n.getBoundingClientRect()];
    n.setSelectionRange = (start,end) => { n.selectionStart = start; n.selectionEnd = end; };
    n.scrollHeight = n.clientHeight = n.offsetHeight = 100;
    n.after = (...nodes) => { const next = n.parent?.children[n.parent.children.indexOf(n)+1]; for (const node of nodes) n.parent?.insertBefore(node,next); };
    return n;
  };
  for (const name of ['navigator','indexedDB','IDBKeyRange']) f.set(name,disk[name]);
  f.set('localStorage',{getItem:()=>null,setItem(){}});
  const source = { instance_id:'i', source_ref:{kind:'memory',id:'p',revision:1}, owner_scope:{kind:'topic',id:'t'}, title:'Existing title',
    body:'## First\n\nKept body\n\n## Second\n\nLast old card\n', draft:true, attachments:[{id:'old-image'}], references:[], reader_may_write:true };
  const receipts=new Map(), checks=[];
  const api = {view:async (name,args) => {
    if (name === 'operation') {
      checks.push(args.operation_id);
      return structuredClone(receipts.get(args.operation_id) ?? {instance_id:'i',operation_id:args.operation_id,status:'unknown',recorded:false});
    }
    if (name === 'memory_current' || name === 'memory_status') { if (source.refused) throw Error('This page cannot be read.'); return structuredClone(source); }
    if (name === 'memory_items') return { relevant_versions:{notebook:source.source_ref.revision}, items:[] };
    throw Error('Unexpected view '+name);
  }, command:async request => {
    sent.push(structuredClone(request));
    if (answer) { const result = await answer(request,sent.length); if (result) return result; }
    Object.assign(source,structuredClone(request.args),{source_ref:{kind:'memory',id:'p',revision:request.expected.item_revision+1}});
    const receipt={instance_id:'i',operation_id:request.operation_id,kind:request.kind,status:'committed',recorded:true,
      result:{item_id:'p',revision:source.source_ref.revision,source_ref:source.source_ref}};
    receipts.set(request.operation_id,structuredClone(receipt));
    if (loseCommitted && sent.length===1) throw Error('Lost answer');
    return receipt;
  }};
  f.sheet.make = (id,host,header,idSuffix,revisionShown) => {
    const page = new NotebookPage({doc:f.doc,host,header,item:id,idSuffix,revisionShown,mode:'cards',api,read:api.view,send:api.command,
      bootstrap:{instance_id:'i',actor:'reader',authority:{authority_id:'a',authority_epoch:'e'}}, viewPreference:{get:()=> 'cards',set(){}},
      place:async()=>({title:'Topic',href:'?topic=t'}),askIn:async()=>null});
    pages.push(page); return page;
  };
  t.after(async()=>{ for (const page of pages) page.close(); await Promise.all(pages.map(page=>page.writing?.serial)); await Promise.all(disk.lifetimes); });
  return {...f,source,sent,pages,disk,checks};
}
function job(body='New card\nNew words',images=[]) {
  const writing=notebookWriting(body,'note-card',images);
  return {body,cardWords:writing.card,words:writing.body,scope:{kind:'topic',id:'t'},attachments:images.map(image=>({id:image.id}))};
}
test('911 actual append preserves old cards, title, draft and attachments; opens the appended card picked',async t=>{
  const f=await fixture(t), add=job('New card\nNew words',[{id:'new-image',name:'Photo'}]);
  await f.sheet.appendNote('p',add);
  assert.equal(f.sheet.showing,false,'nothing opens before confirmed handoff');
  assert.equal(f.sent.length,1); assert.equal(f.sent[0].kind,'memory.revise');
  assert.equal(f.source.title,'Existing title'); assert.equal(f.source.draft,true);
  assert.deepEqual(f.source.attachments,[{id:'old-image'},{id:'new-image'}]);
  assert.deepEqual(parseDeck(f.source.body).cards.map(c=>c.title),['First','Second','New card']);
  assert.match(f.source.body,/Kept body/); assert.match(f.source.body,/Last old card/); assert.match(f.source.body,/new-image/);
  assert.ok(add.card.startsWith('c-')); assert.equal(f.source.source_ref.revision,2);
  await f.sheet.open('p',{mode:'cards',beside:true,card:add.card});
  assert.equal(f.sheet.current.picked,2); assert.equal(f.sheet.docked,true); assert.equal(f.pages.length,1);
});
test('911 actual lost append retries exact writer envelope and never adds twice',async t=>{
  const f=await fixture(t,(_r,n)=>{if(n===1)throw Error('Lost answer');}),add=job();
  await assert.rejects(f.sheet.appendNote('p',add),/Lost answer/);
  assert.equal(add.applied,true); assert.equal(f.sheet.showing,false);
  await f.sheet.appendNote('p',add);
  assert.deepEqual(f.checks,[f.sent[0].operation_id]);
  assert.deepEqual(f.sent[1],f.sent[0]); assert.equal(f.pages.length,1);
  assert.equal(parseDeck(f.source.body).cards.filter(c=>c.title==='New card').length,1);
  assert.equal(f.sheet.leaving.get('p').writing.pending,null);
});
test('1989 Retry adding card finds the committed Note without sending it again',async t=>{
  const f=await fixture(t,null,true),add=job();
  await assert.rejects(f.sheet.appendNote('p',add),/Lost answer/);
  await f.sheet.appendNote('p',add);
  assert.deepEqual(f.checks,[f.sent[0].operation_id]);
  assert.equal(f.sent.length,1); assert.equal(f.pages[0].writing.pending,null);
  assert.equal(parseDeck(f.source.body).cards.filter(c=>c.title==='New card').length,1);
});
test('1989 on an open page only the original Note job can retry its absent save',async t=>{
  const f=await fixture(t,(_r,n)=>{if(n===1)throw Error('Lost answer');}),add=job();
  await f.sheet.open('p'); const page=f.sheet.current;
  await assert.rejects(page.appendNote(add),/Lost answer/);
  await assert.rejects(page.appendNote({...add,saveOperation:'different'}),/no record/);
  assert.equal(f.sent.length,1); assert.deepEqual(f.checks,[f.sent[0].operation_id]);
  await page.appendNote(add);
  assert.equal(f.sent.length,2); assert.deepEqual(f.sent[1],f.sent[0]);
  assert.equal(parseDeck(f.source.body).cards.filter(c=>c.title==='New card').length,1);
});
test('1989 Retry adding card waits for a usable receipt when the destination is open',async t=>{
  const f=await fixture(t,(_r,n)=>{if(n===1)throw Error('Lost answer');}),add=job();
  await f.sheet.open('p'); const page=f.sheet.current,api=page.writing.api,view=api.view;
  await assert.rejects(page.appendNote(add),/Lost answer/);
  api.view=async name=>{assert.equal(name,'operation');throw Error('Offline');};
  await assert.rejects(page.appendNote(add),/Offline/);
  assert.equal(f.sent.length,1); assert.equal(page.writing.checkRequired,true);
  api.view=view;
  await page.appendNote(add);
  assert.deepEqual(f.checks,[f.sent[0].operation_id]);
  assert.equal(f.sent.length,2); assert.deepEqual(f.sent[1],f.sent[0]);
});
for(const state of ['deleted','reader_may_write','refused','scope'])test('911 actual '+state+' destination refuses before an append',async t=>{
  const f=await fixture(t),before=structuredClone(f.source),add=job();
  if(state==='scope')f.source.owner_scope={kind:'topic',id:'other'};
  else f.source[state]=state==='reader_may_write'?false:true;
  await assert.rejects(f.sheet.appendNote('p',add),/available|read/);
  assert.equal(f.sent.length,0); assert.equal(f.source.body,before.body); assert.equal(add.applied,undefined);
  assert.equal(f.sheet.showing,false); assert.equal(f.sheet.leaving.size,0);
});
test('911 already open page reuses its writer and a changed title remains intact',async t=>{
  const f=await fixture(t); await f.sheet.open('p'); const page=f.sheet.current, writer=page.writing;
  f.source.title='Renamed elsewhere'; f.source.source_ref.revision=2;
  await f.sheet.appendNote('p',job());
  assert.ok(page.writing===writer); assert.equal(f.pages.length,1);
  assert.equal(f.sent[0].expected.item_revision,2); assert.equal(f.source.title,'Renamed elsewhere');
});
test('911 multiline headings and image lines use the same Cards add text without dropping later words',async t=>{
  const f=await fixture(t),add=job('Title\nBody\n\n## Another heading\nLater words',[{id:'new-image',name:'Photo'}]);
  await f.sheet.appendNote('p',add);
  assert.match(f.source.body,/Later words/); assert.match(f.source.body,/new-image/);
});
test('911 rail destination reader includes every bounded page, with identical names and Core order',async()=>{
  const calls=[],rail=Object.create(ThingsRail.prototype);
  rail.handles={topic:{id:'t'},pageMax:2,view:async(name,args,priority)=>{
    calls.push({name,args,priority}); return args.cursor?{items:[{id:'old',title:''}],next_cursor:null}:{items:[{id:'new',title:'Newest'},{id:'middle',title:'Middle'}],next_cursor:'next'};
  }};
  const result=await rail.notebookPages('t');
  assert.deepEqual(result,[{id:'new',name:'Newest'},{id:'middle',name:'Middle'},{id:'old',name:'Notebook page'}]);
  assert.equal(calls.length,2); assert.ok(calls.every(c=>c.name==='memory_items'&&c.args.limit===2&&c.args.owner_scope.id==='t'&&c.priority==='foreground'));
  assert.equal(calls[1].args.cursor,'next');
  assert.equal(result[2].name,rail.notebookName({title:''}));
});
test('911 rail destination read refuses an answer for a topic left behind',async()=>{
  let release; const held=new Promise(done=>release=done),rail=Object.create(ThingsRail.prototype);
  rail.handles={topic:{id:'t'},view:()=>held};
  const reading=rail.notebookPages('t');rail.handles={topic:{id:'other'}};release({items:[{id:'p',title:'Old topic'}],next_cursor:null});
  await assert.rejects(reading,/no longer available/);
});

for (const state of ['running','lost','refused']) test('1989 a Note cannot claim a title save that raced its refresh: '+state,async t=>{
  let releaseSave;
  const held=new Promise(resolve=>{releaseSave=resolve;});
  const f=await fixture(t,async (request,n)=>{
    if (n>1) return;
    if (state==='running') return held;
    if (state==='lost') throw Error('Lost answer');
    return refusal(request);
  }),add=job();
  await f.sheet.open('p');
  const page=f.sheet.current,w=page.writing,view=w.api.view;
  assert.equal(w.edit({title:'Separate title edit'},w.capture()),true);
  let ready,release;
  const reading=new Promise(resolve=>{ready=resolve;});
  const paused=new Promise(resolve=>{release=resolve;});
  w.api.view=async (name,...args)=>{
    if (name==='memory_current') {ready();await paused;}
    return view(name,...args);
  };
  const adding=page.appendNote(add);
  await reading;
  const saving=w.flush();
  if (state!=='running') await saving;
  release();
  try {
    await assert.rejects(adding);
    assert.equal(add.applied,undefined);assert.equal(add.saveOperation,undefined);
    assert.doesNotMatch(w.value.body,/New card/);
    await assert.rejects(page.appendNote(add));
  } finally {releaseSave();await saving;}
  assert.equal(f.sent.length,1);assert.equal(f.sent[0].args.title,'Separate title edit');
  assert.doesNotMatch(f.sent[0].args.body,/New card/);
  assert.deepEqual(f.checks,[]);
});
function refusal(request) {
  return {instance_id:'i',operation_id:request.operation_id,kind:request.kind,status:'rejected',
    recorded:true,error:{code:'INVALID_ARGUMENT',message:'Refused this edit'}};
}
test('1989 Retry adding card after rejection owns the fresh operation even if that reply is lost',async t=>{
  const f=await fixture(t,(request,n)=>{
    if(n===1)return refusal(request);
    if(n===2)throw Error('Lost answer');
  }),add=job();
  await assert.rejects(f.sheet.appendNote('p',add),/Refused this edit/);
  assert.equal(add.saveOperation,f.sent[0].operation_id);
  await assert.rejects(f.sheet.appendNote('p',add),/Lost answer/);
  assert.equal(add.saveOperation,f.sent[1].operation_id);
  assert.notEqual(f.sent[1].operation_id,f.sent[0].operation_id);
  await f.sheet.appendNote('p',add);
  assert.deepEqual(f.checks,[f.sent[1].operation_id]);assert.deepEqual(f.sent[2],f.sent[1]);
  assert.equal(parseDeck(f.source.body).cards.filter(c=>c.title==='New card').length,1);
});
test('1989 a completed Note cannot retry a later refused title edit',async t=>{
  const f=await fixture(t,(request,n)=>n===2?refusal(request):null),add=job();
  await f.sheet.open('p');const page=f.sheet.current,w=page.writing;
  await page.appendNote(add);
  w.edit({title:'Later title edit'},w.capture());await w.flush();
  await assert.rejects(page.appendNote(add),/Refused this edit/);
  assert.equal(f.sent.length,2);assert.notEqual(f.sent[1].operation_id,add.saveOperation);
  assert.equal(f.source.title,'Existing title');
});
test('1989 a new title refusal during the Note retry read still needs its own retry',async t=>{
  const f=await fixture(t,request=>refusal(request)),add=job();
  await f.sheet.open('p');
  const page=f.sheet.current,w=page.writing,view=w.api.view;
  await assert.rejects(page.appendNote(add),/Refused this edit/);
  let ready,release;
  const reading=new Promise(resolve=>{ready=resolve;});
  const paused=new Promise(resolve=>{release=resolve;});
  w.api.view=async (name,...args)=>{
    if (name==='memory_current') {ready();await paused;}
    return view(name,...args);
  };
  const retrying=page.appendNote(add);
  await reading;
  w.edit({title:'Separate edit'},w.capture());await w.flush();
  release();
  await assert.rejects(retrying,/Refused this edit/);
  assert.equal(f.sent.length,2);assert.equal(add.saveOperation,f.sent[0].operation_id);
  assert.equal(f.sent[1].args.title,'Separate edit');
});

for (const entry of ['open','sheet']) test('1989 a successful '+entry+' read at the same revision clears the way for a Note',async t=>{
  const f=await fixture(t),add=job();
  await f.sheet.open('p');
  const page=f.sheet.current, append=()=>entry==='open'?page.appendNote(add):f.sheet.appendNote('p',add);
  await page.load();
  f.source.refused=true;
  await assert.rejects(append(),/read/);
  assert.equal(f.sent.length,0);assert.equal(add.applied,undefined);
  f.source.refused=false;
  await append();
  assert.equal(f.sent.length,1);assert.equal(f.sent[0].expected.item_revision,1);
  assert.equal(page.writing.error,null);
  assert.equal(parseDeck(f.source.body).cards.filter(c=>c.title==='New card').length,1);
});
test('1989 a recovered read cannot erase a refused title save to add a Note',async t=>{
  const f=await fixture(t,request=>refusal(request)),add=job();
  await f.sheet.open('p');const page=f.sheet.current,w=page.writing;
  w.edit({title:'Refused title'},w.capture());await w.flush();
  f.source.refused=true;
  await assert.rejects(page.appendNote(add),/read/);
  f.source.refused=false;
  await assert.rejects(page.appendNote(add),/Refused this edit/);
  assert.equal(f.sent.length,1);assert.equal(add.applied,undefined);
  assert.equal(w.value.title,'Refused title');assert.doesNotMatch(w.value.body,/New card/);
});
test('1989 Retry adding card can recover a failed read after its own refusal',async t=>{
  const f=await fixture(t,(request,n)=>n===1?refusal(request):null),add=job();
  await f.sheet.open('p');const page=f.sheet.current;
  await assert.rejects(page.appendNote(add),/Refused this edit/);
  f.source.refused=true;
  await assert.rejects(page.appendNote(add),/read/);
  assert.equal(f.sent.length,1);assert.equal(add.saveOperation,f.sent[0].operation_id);
  f.source.refused=false;
  await page.appendNote(add);
  assert.equal(f.sent.length,2);assert.notEqual(f.sent[0].operation_id,f.sent[1].operation_id);
  assert.equal(parseDeck(f.source.body).cards.filter(c=>c.title==='New card').length,1);
});

async function closeDestination(f,page) {
  const windows={current:()=>true,geometry:new Map(),windows:new Map(),leaving:new Map(),changed(){}};
  const entry={id:'p',page,frame:{state:{},panel:{remove(){}}}};
  await NotebookWindows.prototype.close.call(windows,entry);
  await windows.leaving.get(entry.id).settle;
  await page.storeClosed;
  assert.equal(page.writing.closed,true);
  assert.equal(f.disk.held.size,0,'the retired window has released its writer');
}
test('2032 reopening the Note destination can finish the click with a single successful resend',async t=>{
  const f=await fixture(t,(_request,n)=>{if(n===1)throw Error('Lost answer');}), add=job();
  await f.sheet.open('p');
  const page=f.sheet.current;
  assert.equal(f.sheet.detach(page),true);
  await assert.rejects(page.appendNote(add),/Lost answer/);
  await closeDestination(f,page);
  await f.sheet.appendNote('p',add);
  assert.equal(f.pages.length,2);
  assert.deepEqual(f.sent,[f.sent[0],f.sent[0]]);
  assert.equal(f.source.source_ref.revision,2);
  assert.equal(parseDeck(f.source.body).cards.filter(c=>c.title==='New card').length,1);
});

for (const result of ['busy','refused','lost reply','busy then closed'])
test('2032 Retry adding card stops after one unsuccessful save during reopening: '+result, async t=>{
  const f=await fixture(t,(request,n)=>{
    if(n===1 || (n===2 && result==='lost reply'))throw Error('Lost answer');
    if(n===2)return result==='refused' ? refusal(request) : {
      instance_id:request.instance_id, operation_id:request.operation_id, kind:request.kind,
      status:'retryable', recorded:false, error:{code:'DATABASE_BUSY',message:'Busy',retryable:true}
    };
  }), add=job();
  await f.sheet.open('p');
  const page=f.sheet.current;
  assert.equal(f.sheet.detach(page),true);
  await assert.rejects(page.appendNote(add),/Lost answer/);
  await closeDestination(f,page);
  assert.equal(f.sent.length,1);
  const first=f.sent[0];
  await assert.rejects(f.sheet.appendNote('p',add),/Theseus is busy\.|Refused this edit|Lost answer/);
  assert.deepEqual(f.sent,[first,first]);
  assert.equal(add.saveOperation,first.operation_id);
  assert.equal(f.source.source_ref.revision,1);
  const reopened=f.sheet.leaving.get('p');
  assert.equal(reopened.writing.value.body,first.args.body);
  if(result==='busy then closed'){
    await f.sheet.release('p');await reopened.storeClosed;
    assert.equal(f.sent.length,2);
  }
  // The next click remains available, even across another window close.
  await f.sheet.appendNote('p',add);
  assert.equal(f.sent.length,3);
  if(result==='refused')assert.notEqual(f.sent[2].operation_id,first.operation_id);
  else assert.deepEqual(f.sent[2],first);
  assert.equal(f.source.source_ref.revision,2);
  assert.equal(parseDeck(f.source.body).cards.filter(c=>c.title==='New card').length,1);
});

test('1989 Retry adding card after closing a refused destination window saves once with a fresh operation',async t=>{
  const f=await fixture(t,(request,n)=>n===1?refusal(request):null),add=job();
  await f.sheet.open('p');
  const page=f.sheet.current;
  assert.equal(f.sheet.detach(page),true);
  await assert.rejects(page.appendNote(add),/Refused this edit/);
  await closeDestination(f,page);
  assert.equal(f.sent.length,1);
  await f.sheet.appendNote('p',add);
  assert.equal(f.pages.length,2);
  assert.equal(f.sent.length,2);
  assert.deepEqual(f.sent[1].args,f.sent[0].args);
  assert.notEqual(f.sent[1].operation_id,f.sent[0].operation_id);
  assert.equal(add.saveOperation,f.sent[1].operation_id);
  assert.deepEqual(f.checks,[]);
  assert.equal(f.source.source_ref.revision,2);
  assert.deepEqual(parseDeck(f.source.body).cards.map(c=>c.title),['First','Second','New card']);
});
test('1989 reopening a refused title cannot transfer its retry to the earlier Note',async t=>{
  const f=await fixture(t,(request,n)=>n===2?refusal(request):null),add=job();
  await f.sheet.open('p');
  const page=f.sheet.current,w=page.writing;
  assert.equal(f.sheet.detach(page),true);
  await page.appendNote(add);
  w.edit({title:'Separate title'},w.capture());await w.flush();
  await closeDestination(f,page);
  await assert.rejects(f.sheet.appendNote('p',add),/Refused this edit/);
  assert.equal(f.sent.length,2);
  assert.equal(f.pages.length,2);
  const reopened=f.pages[1].writing;
  assert.equal(reopened.refusalOperation,f.sent[1].operation_id);
  assert.notEqual(reopened.refusalOperation,add.saveOperation);
  assert.equal(reopened.timer,null);
  assert.equal(f.source.title,'Existing title');
  await reopened.retry();
  assert.equal(f.sent.length,3);
  assert.equal(f.source.title,'Separate title');
  assert.equal(parseDeck(f.source.body).cards.filter(c=>c.title==='New card').length,1);
});
test('1989 an older refusal without an operation ID needs the page’s own Try again',async t=>{
  const f=await fixture(t,(request,n)=>n===1?refusal(request):null),add=job();
  await f.sheet.open('p');
  const page=f.sheet.current;
  await assert.rejects(page.appendNote(add),/Refused this edit/);
  await page.writing.serial;
  const held=await page.store.get();
  assert.equal(held.saveRefusal,'Refused this edit');
  delete held.refusalOperation;
  await page.store.put(held);
  await f.sheet.release('p');await page.storeClosed;
  await assert.rejects(f.sheet.appendNote('p',add),/Refused this edit/);
  assert.equal(f.sent.length,1);
  const reopened=f.pages[1].writing;
  assert.equal(reopened.timer,null);
  await reopened.retry();
  assert.equal(f.sent.length,2);
  assert.notEqual(f.sent[1].operation_id,f.sent[0].operation_id);
  assert.deepEqual(f.sent[1].args,f.sent[0].args);
});
