import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from '../web/api.mjs';
import { NotebookWriting, mergeCardContent, sameContent, rebaseCardActs } from '../web/notebook-writing.mjs';

import { NotebookPage } from '../web/notebook-page.mjs';

const copy = structuredClone;
function fixture(t) {
  const bootstrap = { instance_id: 'i1', actor: 'owner', authority: { authority_id: 'a1', authority_epoch: 'e1' } };
  let source = { instance_id: 'i1', source_ref: { kind: 'memory', id: 'page', revision: 1 }, owner_scope: { kind: 'workspace', id: 'w1' },
    title: 'Plans', body: '## First\n\nOriginal words\n', attachments: [{id:'image1',name:'First image'}], references: [{kind:'message',id:'evidence1'}] };
  let held = null, failStorage = false;
  const store = { get: async () => copy(held), put: async snapshot => { if (failStorage) throw Error('Disk full'); held = copy(snapshot); } };
  const calls = [], receipts = new Map(), clients = [];
  const api = { view: async (name,args) => name === 'operation'
    ? copy(receipts.get(args.operation_id) ?? {instance_id:'i1',operation_id:args.operation_id,status:'unknown',recorded:false})
    : copy(source), command: async envelope => {
    assert.deepEqual(held.pending, envelope, 'complete request is journaled before transport');
    calls.push(copy(envelope));
    if (receipts.has(envelope.operation_id)) return copy(receipts.get(envelope.operation_id));
    const r = { instance_id:'i1', operation_id:envelope.operation_id, kind:envelope.kind, recorded:true };
    if (envelope.expected.item_revision !== source.source_ref.revision) Object.assign(r, {status:'rejected', error:{code:'REVISION_CONFLICT',message:'Changed elsewhere'}});
    else {
      source = { ...source, ...copy(envelope.args), source_ref:{kind:'memory',id:'page',revision:source.source_ref.revision+1} };
      Object.assign(r, {status:'committed',result:{item_id:'page',revision:source.source_ref.revision,source_ref:copy(source.source_ref)}});
    }
    receipts.set(envelope.operation_id, copy(r)); return r;
  } };
  const make = async () => { const c = new NotebookWriting({item:'page',bootstrap,api,store,delay:60000}); clients.push(c); await c.open(); return c; };
  t.after(() => clients.forEach(c => c.close()));
  return { make, api, calls, store, bootstrap, held:()=>copy(held), source:()=>copy(source),
    storageFails: on => { failStorage=on; }, revise: patch => { source = {...source,...copy(patch),source_ref:{...source.source_ref,revision:source.source_ref.revision+1}}; } };
}

test('a late save keeps later writing and the next save uses its confirmed revision', async t => {
  const f = fixture(t), c = await f.make(), command=f.api.command;
  let release, arrived;
  const waiting = new Promise(done => { arrived=done; });
  f.api.command = async e => { const r=await command(e); arrived(); await new Promise(done => {release=done;}); return r; };
  c.edit({body:'First change'},c.capture()); const save=c.flush(); await waiting;
  c.edit({body:'Second change'},c.capture()); release(); await save;
  assert.equal(c.value.body,'Second change'); assert.equal(c.base.content.body,'First change'); assert.equal(c.base.revision,2);
  f.api.command=command; await c.flush();
  assert.equal(f.source().body,'Second change'); assert.equal(f.calls[1].expected.item_revision,2);
  assert.notEqual(f.calls[0].operation_id,f.calls[1].operation_id); assert.equal(c.dirty,false);
});

for (const landed of [true,false]) test(landed
  ? '1989 a lost answer reloads and checks the exact receipt once, retaining newer local words'
  : 'a lost answer reloads and retries the exact full request once, retaining newer local words', async t => {
  const f=fixture(t), c=await f.make(), command=f.api.command;
  f.api.command=async e=>{
    if (landed) await command(e);
    else f.calls.push(copy(e)); // Lost before reaching Core.
    throw Error('Connection lost');
  };
  c.edit({body:'Sent first',title:'New title',attachments:[{id:'image1'},{id:'image2'}]},c.capture()); await c.flush();
  const request=copy(c.pending); c.edit({body:'Typed after the loss'},c.capture()); await c.serial; c.close();
  f.api.command=command; const view=f.api.view, checks=[];
  f.api.view=(name,args)=>{if(name==='operation')checks.push(args);return view(name,args);};
  const next=await f.make();
  assert.deepEqual(checks,[{operation_id:request.operation_id}]);
  assert.deepEqual(f.calls,landed ? [request] : [request,request],'only an unrecorded save needs another dispatch');
  assert.equal(f.source().source_ref.revision,2,'retry creates no extra revision');
  assert.equal(next.value.body,'Typed after the loss'); await next.flush();
  assert.equal(f.source().body,'Typed after the loss'); assert.deepEqual(f.source().references,[{kind:'message',id:'evidence1'}]);
  assert.equal(f.source().source_ref.revision,3);
});

test('1989 an unavailable or mismatched check never resends or releases the original writing', async t => {
  const f=fixture(t), c=await f.make(), command=f.api.command, view=f.api.view;
  f.api.command=async e=>{await command(e);throw Error('Reply lost');};
  c.edit({body:'First'},c.capture());await c.flush();
  const sent=copy(c.pending);
  c.edit({body:'Second'},c.capture());await c.serial;
  assert.ok(c.error);assert.equal(c.checkRequired,true);
  f.api.command=command;
  for(const answer of [null,{status:'unknown',recorded:false,instance_id:'i1',operation_id:'other'},
    {status:'unknown',recorded:false,instance_id:'i1',operation_id:sent.operation_id,extra:true},
    {...sent,recorded:false,status:'rejected',error:{code:'FORBIDDEN'}},
    {...sent,recorded:true,status:'retryable',error:{code:'BUSY'}},
    {...sent,recorded:true,status:'rejected',error:{code:'FORBIDDEN'},result:{revision:2}},
    {...sent,recorded:true,status:'rejected',error:{code:'REQUEST_UNCONFIRMED'}}]) {
    f.api.view=async()=>{if(!answer)throw Error('Unavailable');return answer;};
    await c.flush();
    assert.deepEqual(c.pending,sent);assert.equal(c.checkRequired,true);
    assert.deepEqual(f.calls,[sent]);assert.equal(c.value.body,'Second');
  }
  f.api.view=view;
  const first=c.flush();assert.equal(c.flush(),first);await first;
  assert.equal(c.pending,null);assert.equal(c.base.content.body,'First');assert.equal(c.error,null);
  assert.deepEqual(f.calls,[sent]);await c.flush();
  assert.equal(f.source().body,'Second');assert.equal(f.calls[1].expected.item_revision,2);
});

test('1989 a late recorded refusal keeps newer words and permits a fresh save only after the check', async t => {
  const f=fixture(t), c=await f.make(), command=f.api.command;
  f.api.command=async e=>{f.calls.push(copy(e));throw Error('Reply lost');};
  c.edit({body:'Before refusal'},c.capture());await c.flush();
  const sent=copy(c.pending);
  c.edit({body:'Newer words'},c.capture());
  f.api.command=command;
  f.api.view=async(name,args)=>{
    assert.equal(name,'operation');assert.equal(args.operation_id,sent.operation_id);
    return {instance_id:'i1',operation_id:sent.operation_id,kind:sent.kind,status:'rejected',recorded:true,
      error:{code:'INVALID_ARGUMENT',message:'Change refused'}};
  };
  await c.flush();
  assert.equal(c.error,'Change refused');assert.equal(c.checkRequired,false);assert.equal(c.pending,null);
  assert.deepEqual(f.calls,[sent]);assert.equal(f.held().value.body,'Newer words');
  await c.flush();assert.notEqual(f.calls[1].operation_id,sent.operation_id);
  assert.equal(f.source().body,'Newer words');assert.equal(f.held(),null);
});

test('1989 reopening a recorded refusal holds the words for Try again without scheduling a fresh operation', async t => {
  const f=fixture(t), w=await f.make(), send=f.api.command, view=f.api.view;
  f.api.command=async e=>{f.calls.push(copy(e));throw Error('Reply lost');};
  w.edit({body:'Still here'},w.capture());await w.flush();w.close();
  f.api.view=async(name,args)=>name==='operation'
    ? {instance_id:'i1',operation_id:args.operation_id,kind:'memory.revise',recorded:true,status:'rejected',
      error:{code:'INVALID_ARGUMENT',message:'Refused'}} : view(name,args);
  f.api.command=send;
  const next=await f.make();
  assert.equal(next.timer,null);assert.equal(next.error,'Refused');assert.equal(next.pending,null);
  await next.flush({automatic:true});assert.equal(f.calls.length,1);
  next.close();const again=await f.make();
  assert.equal(again.timer,null);assert.equal(again.error,'Refused');
  await again.flush();assert.equal(f.source().body,'Still here');assert.notEqual(f.calls[0].operation_id,f.calls[1].operation_id);
});

test('1989 a conflict waits for the pending receipt before choosing the newest saved version', async t => {
  const f=fixture(t), w=await f.make(), send=f.api.command;
  f.api.command=async e=>{await send(e);throw Error('Reply lost');};
  w.edit({body:'Sent'},w.capture());await w.flush();
  w.edit({body:'Later'},w.capture(),'text-conflict');await w.serial;
  assert.ok(w.conflict && w.pending);await w.flush();
  assert.equal(f.calls.length,1);assert.equal(w.pending,null);
  assert.equal(w.value.body,'Later');assert.equal(w.conflict.content.body,'Sent');
  assert.equal(w.conflict.revision,2);
  await w.resolve(false);assert.equal(w.conflict,null);assert.equal(w.value.body,'Sent');
  assert.equal(w.base.revision,2);assert.equal(f.calls.length,1);
});

test('1989 a refresh queued behind Check again leaves a scoped absence for an explicit retry', async t => {
  const f=fixture(t), w=await f.make(), send=f.api.command, view=f.api.view;
  f.api.command=async e=>{f.calls.push(copy(e));throw Error('Not delivered');};
  w.edit({body:'Mine'},w.capture());await w.flush();
  let release, reading, refreshed;
  const started=new Promise(resolve=>{reading=resolve;});
  f.api.command=send;
  f.api.view=async(name,args)=>{
    if(name==='operation'){reading();await new Promise(resolve=>{release=resolve;});}
    return view(name,args);
  };
  const page={writing:w,notebook:1,inNotebookSheet:true,ownerScope:()=>w.base.source.owner_scope,
    read:async()=>({relevant_versions:{notebook:1}}),sync(){},syncRoomScope(){},async loadTalks(){},writingChanged(){},
    images:{},headerOutdated:()=>false,needsRoom:()=>false};
  page.load=()=>refreshed=NotebookPage.prototype.loadPage.call(page,false);
  const check=w.flush();await Promise.race([started,check]);
  assert.equal(typeof release,'function','a receipt read started');
  await NotebookPage.prototype.loadPage.call(page,false);
  release();await check;await refreshed;
  assert.ok(refreshed);assert.equal(f.calls.length,1);assert.equal(w.checkRequired,false);
  assert.deepEqual(w.pending,f.calls[0]);await w.flush();assert.deepEqual(f.calls[1],f.calls[0]);
});

async function interruptedSave(t) {
  const f=fixture(t), w=await f.make(), send=f.api.command;
  f.api.command=async e=>{f.calls.push(copy(e));throw Error('Not delivered');};
  w.edit({body:'Waiting'},w.capture());await w.flush();w.close();
  f.api.command=send;
  return {f,sent:copy(w.pending),send};
}

test('2032 reopening checks the receipt and durably marks the exact operation before sending it once', async t => {
  const {f,sent,send}=await interruptedSave(t), view=f.api.view, events=[];
  f.api.view=(name,args)=>{
    if(name==='operation')events.push(['check',args.operation_id]);
    return view(name,args);
  };
  f.api.command=e=>{events.push(['send',f.held().reloadAttempt]);return send(e);};
  const next=await f.make();
  assert.deepEqual(events,[['check',sent.operation_id],['send',sent.operation_id]]);
  assert.deepEqual(f.calls,[sent,sent]);assert.equal(f.source().source_ref.revision,2);
  assert.equal(next.base.content.body,'Waiting');assert.equal(next.pending,null);
  assert.equal(next.error,null);assert.equal(f.held(),null);
  next.close();await f.make();assert.equal(f.calls.length,2);
});

test('2032 after a failed reload retry, more reloads hold the request for Try again', async t => {
  const {f,sent,send}=await interruptedSave(t);
  f.api.command=async e=>{f.calls.push(copy(e));throw Object.assign(Error('Not delivered'),{checkedUnknown:true});};
  let w=await f.make();
  assert.doesNotMatch(w.error,/busy/i);
  assert.deepEqual(f.calls,[sent,sent]);
  w.edit({body:'Later typing'},w.capture());await w.serial;
  f.api.command=send;
  for(let i=0;i<2;i++) {
    w.close();w=await f.make();
    assert.equal(w.value.body,'Later typing');assert.deepEqual(w.pending,sent);
    assert.doesNotMatch(w.error,/busy/i);
    assert.match(w.error,/Not saved yet/);assert.equal(w.checkRequired,false);
    assert.equal(w.timer,null);await w.flush({automatic:true});assert.equal(f.calls.length,2);
  }
  await w.flush();assert.deepEqual(f.calls,[sent,sent,sent]);
  assert.equal(f.source().body,'Waiting');assert.equal(w.value.body,'Later typing');
  await w.flush();assert.notEqual(f.calls[3].operation_id,sent.operation_id);
  assert.equal(f.source().body,'Later typing');
});

test('2032 an interrupted retry with a committed receipt is recovered without another dispatch', async t => {
  const {f,sent,send}=await interruptedSave(t);
  f.api.command=async e=>{await send(e);throw Error('Reply lost');};
  const w=await f.make();assert.equal(w.checkRequired,true);w.close();
  f.api.command=send;
  const again=await f.make();
  assert.deepEqual(f.calls,[sent,sent]);assert.equal(again.base.revision,2);
  assert.equal(again.error,null);assert.equal(f.held(),null);
});

test('2032 a failed journal write after the receipt check prevents automatic dispatch', async t => {
  const {f,sent}=await interruptedSave(t), view=f.api.view;
  f.api.view=(name,args)=>{if(name==='operation')f.storageFails(true);return view(name,args);};
  const w=await f.make();
  assert.equal(w.journalError,'Disk full');assert.deepEqual(f.calls,[sent]);
  assert.deepEqual(f.held().pending,sent);assert.equal(f.held().reloadAttempt,undefined);
  assert.equal(w.value.body,'Waiting');assert.equal(w.timer,null);
});

for (const scenario of ['recorded conflict','retry conflict','late conflict','failed conflict read'])
test('2032 no automatic save of a merge after a ' + scenario, async t => {
  const {f,sent,send}=await interruptedSave(t), view=f.api.view;
  f.revise({title:'Changed elsewhere'});
  const late=scenario==='late conflict', retry=late || scenario==='retry conflict';
  let checks=0, reads=0;
  f.api.view=async(name,args)=>{
    if(name==='operation' && (++checks>1 || !retry))
      return {instance_id:'i1',operation_id:sent.operation_id,kind:sent.kind,status:'rejected',recorded:true,
        error:{code:'REVISION_CONFLICT',message:'Changed elsewhere'}};
    if(name==='memory_current' && ++reads===1 && scenario==='failed conflict read') throw Error('Offline');
    return view(name,args);
  };
  if(late) f.api.command=async e=>{f.calls.push(copy(e));throw Error('Lost reply');};
  const w=new NotebookWriting({item:'page',bootstrap:f.bootstrap,api:f.api,store:f.store,reconcile:mergeCardContent});
  t.after(()=>w.close());await w.open();
  f.api.command=send;
  if(late) { assert.ok(w.checkRequired);await w.flush({automatic:true}); }
  assert.equal(w.value.title,'Changed elsewhere');assert.equal(w.value.body,'Waiting');
  assert.equal(w.pending,null);assert.equal(w.timer,null);assert.match(w.error,/Not saved yet/);
  assert.equal(w.refusalOperation,sent.operation_id);
  await w.flush({automatic:true});w.close();
  const again=await f.make();
  assert.equal(again.timer,null);assert.equal(again.refusalOperation,sent.operation_id);
  await again.flush({automatic:true});assert.deepEqual(f.calls,retry ? [sent,sent] : [sent]);
  await again.flush();assert.equal(f.calls.at(-1).expected.item_revision,2);
  assert.notEqual(f.calls.at(-1).operation_id,sent.operation_id);
});

for (const status of [200,503])
test('2032 one POST on reload when Core reports busy with HTTP ' + status, async t => {
  const {f,sent}=await interruptedSave(t), posts=[], waits=[];
  const api=new Api('scratch',async(path,options)=>{
    posts.push([path,JSON.parse(options.body)]);
    return {ok:status===200,status,json:async()=>({instance_id:sent.instance_id,kind:sent.kind,
      operation_id:sent.operation_id,recorded:false,status:'retryable',error:{code:'DATABASE_BUSY',retryable:true}})};
  },async ms=>waits.push(ms));
  f.api.command=api.command.bind(api);
  const w=await f.make();
  assert.equal(w.error,'Not saved yet: Theseus is busy.');w.close();
  const again=await f.make();
  assert.equal(again.error,'Not saved yet: Theseus is busy.');
  assert.deepEqual(posts,[['/api/command',sent]]);assert.deepEqual(waits,[]);
  await again.flush(); // Explicit retry keeps the ordinary busy policy.
  assert.equal(posts.length,5);assert.deepEqual(waits,[250,750,1500]);
  assert.equal(f.held().reloadBusy,undefined);
});

test('2032 a lost manual retry supersedes the busy answer for the same request', async t => {
  const {f,sent}=await interruptedSave(t);
  f.api.command=async()=>({...sent,status:'retryable',recorded:false,error:{code:'SERVER_BUSY'}});
  const w=await f.make();
  assert.equal(w.error,'Not saved yet: Theseus is busy.');
  f.api.command=async()=>{throw Object.assign(Error('Lost answer'),{checkedUnknown:true});};
  await w.flush();w.close();
  const again=await f.make();
  assert.equal(again.error,'Not saved yet: Theseus has no record of this save.');
  assert.deepEqual(again.pending,sent);
});

const restoredNotice = 'Not saved: Theseus went back to an earlier copy. Your words are kept.';

test('2032 a backup restore keeps later words across openings until Try again saves against the restored revision', async t => {
  const {f}=await interruptedSave(t), journal=f.held(), view=f.api.view, checks=[];
  // The restored page went backwards, and typing continued after the lost save.
  journal.base.revision=journal.base.source.source_ref.revision=journal.pending.expected.item_revision=4;
  journal.pageState.source_ref.revision=4;
  journal.value.body='Later words';
  await f.store.put(journal);
  f.bootstrap.authority.authority_epoch='e2';
  f.api.view=(name,args)=>{if(name==='operation') checks.push(args.operation_id);return view(name,args);};
  const w=await f.make();
  assert.equal(w.pending,null);assert.equal(w.checkRequired,false);assert.equal(w.error,restoredNotice);
  assert.equal(w.value.body,'Later words');assert.equal(w.base.revision,1);assert.equal(w.pageState.source_ref.revision,1);
  assert.equal(w.edit({body:'Kept through the restore'},w.capture()),true);
  await w.serial;await w.flush({automatic:true});await w.flush();w.close();
  const again=await f.make();
  assert.equal(again.error,restoredNotice);assert.equal(again.value.body,'Kept through the restore');
  assert.equal(again.timer,null);assert.equal(f.calls.length,1);assert.deepEqual(checks,[journal.pending.operation_id]);
  await again.retry();
  assert.equal(f.calls.length,2);assert.notEqual(f.calls[1].operation_id,journal.pending.operation_id);
  assert.deepEqual(f.calls[1].expected,{authority:f.bootstrap.authority,item_revision:1});
  assert.equal(f.source().body,'Kept through the restore');assert.equal(f.held(),null);
});

for (const clean of [true,false]) test('2032 a second restore rechecks the revision when kept words ' +
  (clean ? 'matched the previous copy' : 'were still dirty'), async t => {
  const {f,sent}=await interruptedSave(t);
  f.bootstrap.authority.authority_epoch='e2';
  for (let i=0;i<6;i++) f.revise({body:'Second copy'});
  const w=await f.make();
  assert.equal(w.base.revision,7);
  const kept=clean ? 'Second copy' : 'Typing after the first restore';
  w.edit({body:kept},w.capture());await w.serial;w.close();
  assert.equal(w.dirty,!clean);assert.deepEqual(f.calls,[sent]);
  assert.deepEqual(f.held().restoreAuthority,f.bootstrap.authority);

  // Same device and identity, but a different backup was restored while closed.
  const next=fixture(t);
  next.bootstrap.authority.authority_epoch='e3';
  next.revise({body:'Third copy'});next.revise({body:'Third copy'});
  await next.store.put(f.held());
  const reopened=await next.make();
  assert.equal(reopened.base.revision,3);assert.equal(reopened.pageState.source_ref.revision,3);
  assert.equal(reopened.value.body,kept);assert.equal(reopened.error,restoredNotice);
  assert.equal(next.held().value.body,kept);assert.deepEqual(next.calls,[]);
  await reopened.retry();
  assert.equal(next.calls.length,1);assert.notEqual(next.calls[0].operation_id,sent.operation_id);
  assert.deepEqual(next.calls[0].expected,{authority:next.bootstrap.authority,item_revision:3});
  assert.equal(next.source().body,kept);assert.equal(next.source().source_ref.revision,4);
  assert.equal(next.held(),null);
});

test('2032 an uncertain lookup stays pending until exact absence, and a failed restored page read cannot authorize a send', async t => {
  const {f,sent}=await interruptedSave(t),view=f.api.view;
  f.bootstrap.authority.authority_epoch='e2';
  f.api.view=async(name,args)=>({...await view(name,args),operation_id:'another'});
  const w=await f.make();
  assert.deepEqual(w.pending,sent);assert.equal(w.checkRequired,true);
  f.api.view=async(name,args)=>{if(name==='operation')return view(name,args);throw Error('Page unavailable');};
  await w.flush();
  assert.equal(w.error,restoredNotice);assert.equal(w.checkRequired,false);assert.equal(w.pending,null);
  await w.retry();await w.flush({automatic:true});assert.deepEqual(f.calls,[sent]);w.close();
  f.api.view=view;
  const next=await f.make();
  assert.equal(next.error,restoredNotice);assert.deepEqual(f.calls,[sent]);
  await next.retry();assert.equal(f.source().body,'Waiting');assert.equal(f.calls.length,2);
});

test('2032 a change after restoring the page still requires resolving the conflict before retry', async t => {
  const {f,sent}=await interruptedSave(t);
  f.bootstrap.authority.authority_epoch='e2';
  const w=await f.make();
  f.revise({body:'Someone else wrote here'});
  await w.retry();
  assert.equal(w.conflict.content.body,'Someone else wrote here');assert.equal(w.value.body,'Waiting');
  await w.resolve(true);await w.flush();assert.deepEqual(f.calls,[sent]);assert.equal(w.error,restoredNotice);
  await w.retry();assert.equal(f.calls[1].expected.item_revision,2);assert.equal(f.source().body,'Waiting');
});

test('2032 a recorded receipt still wins even if a later bootstrap reports a new epoch', async t => {
  const {f,sent,send}=await interruptedSave(t);
  await send(sent);
  f.bootstrap.authority.authority_epoch='e2';
  const w=await f.make();
  assert.equal(w.error,null);assert.equal(w.pending,null);assert.equal(w.dirty,false);
  assert.equal(w.base.revision,2);assert.equal(f.calls.length,2);assert.equal(f.held(),null);
});

test('2032 incomplete or differently scoped saves and mismatched absence replies never dispatch on reload', async t => {
  const {f,sent}=await interruptedSave(t), held=f.held(), view=f.api.view;
  for(const damage of [e=>{delete e.args.body;},e=>{e.kind='memory.delete';},e=>{e.target.item_id='elsewhere';},
    e=>{e.expected.item_revision++;},e=>{delete e.expected.authority.authority_epoch;},e=>{e.expected.authority.authority_epoch=' ';},
    e=>{e.expected.authority.authority_id='another';},e=>{e.instance_id='elsewhere';}]) {
    const journal=copy(held);damage(journal.pending);await f.store.put(journal);
    const w=await f.make();assert.ok(w.error);assert.equal(w.checkRequired,true);assert.deepEqual(w.pending,journal.pending);w.close();
  }
  await f.store.put(held);
  f.api.view=async(name,args)=>({...await view(name,args),operation_id:'different'});
  const w=await f.make();assert.equal(w.checkRequired,true);assert.deepEqual(w.pending,sent);
  assert.deepEqual(f.calls,[sent]);
});

test('a competing revision keeps both versions until the writer chooses, never replacing either silently', async t=>{
  const f=fixture(t), c=await f.make(); c.edit({body:'Mine'},c.capture()); f.revise({body:'The agent’s change'}); await c.flush();
  assert.equal(c.value.body,'Mine'); assert.equal(c.conflict.content.body,'The agent’s change'); assert.equal(f.source().body,'The agent’s change');
  await c.resolve(true); await c.flush(); assert.equal(f.source().body,'Mine'); assert.equal(f.calls.at(-1).expected.item_revision,2);
  c.edit({body:'Another local change'},c.capture()); f.revise({body:'Keep this saved version'}); await c.refresh();
  await c.resolve(false); assert.equal(c.value.body,'Keep this saved version'); assert.equal(c.dirty,false);
});

test('a malformed receipt never discards the uncertain request or newer writing', async t=>{
  const f=fixture(t), c=await f.make(), command=f.api.command;
  f.api.command=async e=>({...await command(e),operation_id:'someone-else'});
  c.edit({body:'Retained'},c.capture()); await c.flush(); assert.ok(c.pending); assert.match(c.error,/does not match/);
  const request=copy(c.pending); f.api.command=command; await c.flush(); assert.deepEqual(f.calls.at(-1),request); assert.equal(c.pending,null);
});

test('storage failure prevents a request leaving and preserves words for a later retry', async t=>{
  const f=fixture(t), c=await f.make(); f.storageFails(true); c.edit({body:'Do not lose this'},c.capture()); await c.flush();
  assert.equal(f.calls.length,0); assert.equal(c.value.body,'Do not lose this'); assert.ok(c.pending);
  f.storageFails(false); await c.flush(); assert.equal(f.source().body,'Do not lose this');
});

test('a definite refusal clears the envelope but keeps writing and refuses further writes after authority change', async t=>{
  const f=fixture(t), c=await f.make(); c.edit({body:'My retained words'},c.capture());
  f.api.command=async e=>({instance_id:'i1',operation_id:e.operation_id,kind:e.kind,recorded:false,status:'rejected',error:{code:'AUTHORITY_CHANGED',message:'Authority changed'}});
  await c.flush(); assert.equal(c.pending,null);assert.equal(c.readOnly,true);assert.equal(c.value.body,'My retained words');
  const next=await f.make();assert.equal(next.pending,null);assert.equal(next.readOnly,false);assert.equal(next.value.body,'My retained words');
  assert.equal(next.timer,null);assert.equal(next.error,'Authority changed');
  await next.flush({automatic:true});assert.equal(next.readOnly,false,'reload and close do not repeat a refusal');
  await next.flush();assert.equal(next.readOnly,true,'the current authority still refuses a new request');
});
test('a refusal without a record does not poison future valid requests', async t=>{
  const f=fixture(t), c=await f.make(), command=f.api.command;
  let refused;
  f.api.command=async e=>{refused=e;return {instance_id:'i1',operation_id:e.operation_id,kind:e.kind,recorded:false,status:'rejected',error:{code:'INVALID_ARGUMENT',message:'Invalid request'}};};
  c.edit({body:'First'},c.capture());await c.flush();assert.equal(c.pending,null);assert.equal(c.readOnly,false);
  f.api.command=command;c.edit({body:'Corrected'},c.capture());await c.flush();
  assert.notEqual(f.calls.at(-1).operation_id,refused.operation_id);assert.equal(f.source().body,'Corrected');
});
test('focus without local writing accepts the latest words and cannot write the old words back', async t=>{
  const f=fixture(t),c=await f.make();c.active=true;f.revise({body:'Changed remotely'});await c.refresh();
  assert.equal(c.value.body,'Changed remotely');assert.equal(c.conflict,null);await c.resolve(true);await c.flush();
  assert.equal(f.calls.length,0);assert.equal(f.source().body,'Changed remotely');assert.equal(f.held(),null);
});
test('confirmed writing deletes its recovery record while newer unsaved words retain one',async t=>{
  const f=fixture(t),c=await f.make();assert.equal(f.held(),null);
  c.edit({body:'Saved words'},c.capture());await c.serial;assert.ok(f.held());await c.flush();assert.equal(f.held(),null);
});
test('Cards merge different card edits, preserve exact words, and require a choice for the same card',()=>{
  const base={title:'Page',body:'Opening\n\n## A\n\nOne\n\n## B\n\nTwo\n',attachments:[],references:[]};
  const mine={...base,body:base.body.replace('One','Mine')},theirs={...base,body:base.body.replace('Two','Theirs')};
  assert.equal(mergeCardContent(base,mine,theirs).body,base.body.replace('One','Mine').replace('Two','Theirs'));
  assert.equal(mergeCardContent(base,mine,{...base,body:base.body.replace('One','Conflict')}),null);
  assert.equal(mergeCardContent(base,{...base,body:base.body+'\n## C\n\nNew\n'},theirs).body,theirs.body+'\n## C\n\nNew\n');
});

test('Cards keep an identical concurrent edit alongside an adjacent deletion in either copy',()=>{
  const top='## Top\n\nt\n\n',middle='## Budget\n\nwords\n\n',bottom='## Below\n\nb\n\n';
  const base={title:'Page',body:top+middle+bottom,attachments:[],references:[]};
  const edited=top.replace('\nt\n','\nt edited\n');
  const mine={...base,body:edited+middle+bottom},theirs={...base,body:edited+bottom};
  assert.equal(mergeCardContent(base,mine,theirs).body,theirs.body);
  assert.equal(mergeCardContent(base,theirs,mine).body,theirs.body);
  assert.equal(mergeCardContent(base,mine,{...theirs,body:top.replace('\nt\n','\ndifferent\n')+bottom}),null);
  assert.equal(mergeCardContent(base,{...mine,body:edited+middle.replace('words','changed words')+bottom},theirs),null);
});


test('every edit carries its displayed content even while a slow journal holds a newer Text revision',async t=>{
  const f=fixture(t),c=await f.make(),seen=c.capture(),put=f.store.put;
  let entered,release;const blocked=new Promise(r=>entered=r);
  f.store.put=async value=>{entered();await new Promise(r=>release=r);return put(value);};
  f.revise({body:'Agent words'});const refreshing=c.refresh();await blocked;
  f.store.put=put;
  c.edit({body:seen.content.body+' X'},seen,'text');
  assert.equal(c.conflict.content.body,'Agent words');assert.equal(f.source().body,'Agent words');
  release();await refreshing;await c.serial;await c.flush();assert.equal(f.calls.length,0);
  await c.resolve(false);assert.equal(c.dirty,false);
});

test('stale Cards edits rebase their own delta onto changes accepted before redraw',async t=>{
  const f=fixture(t),c=await f.make(),body='## A\nOne\n## B\nTwo\n## C\nThree\n';
  f.revise({body});await c.refresh();const seen=c.capture();
  f.revise({body:body.replace('Three','Agent')});await c.refresh();
  c.edit({body:body.replace('One','Mine')},seen,'cards');
  assert.equal(c.conflict,null);assert.equal(c.value.body,body.replace('One','Mine').replace('Three','Agent'));
  await c.flush();assert.equal(c.dirty,false);assert.equal(f.held(),null);
});

test('a merged saved content settles regardless of property order and untouched separators are exact',async t=>{
  const f=fixture(t),c=await f.make(),base={...c.value,body:'## A\nOne\n## B\nTwo\n## C\nThree\n'};
  const mine={...base,body:base.body.replace('One','Mine')},theirs={...base,body:base.body.replace('Three','Theirs')};
  const merged=mergeCardContent(base,mine,theirs);
  assert.equal(merged.body,base.body.replace('One','Mine').replace('Three','Theirs'));
  c.value=merged;c.base={...c.base,content:{title:merged.title,body:merged.body,attachments:merged.attachments,references:merged.references}};
  assert.ok(sameContent(c.value,c.base.content));assert.equal(c.dirty,false);await c.persist();assert.equal(f.held(),null);
});

test('permission refusals pause this opening only and Try again uses a new request',async t=>{
  const f=fixture(t),c=await f.make(),command=f.api.command;let refused;
  f.api.command=async e=>{refused=e;return {instance_id:'i1',operation_id:e.operation_id,kind:e.kind,recorded:true,status:'rejected',error:{code:'FORBIDDEN',message:'Access removed'}};};
  c.edit({body:'Keep my words'},c.capture());await c.flush();assert.equal(c.readOnly,true);
  f.api.command=command;await c.retry();assert.equal(c.readOnly,false);assert.equal(f.source().body,'Keep my words');
  assert.notEqual(f.calls.at(-1).operation_id,refused.operation_id);
});

test('a reload can save retained writing after membership returns',async t=>{
  const f=fixture(t),c=await f.make(),command=f.api.command;
  f.api.command=async e=>({instance_id:'i1',operation_id:e.operation_id,kind:e.kind,recorded:true,status:'rejected',error:{code:'OUTCOME_REACHED',message:'Read only'}});
  c.edit({body:'Retained words'},c.capture());await c.flush();assert.equal(c.readOnly,true);c.close();
  f.api.command=command;const next=await f.make();await next.flush();assert.equal(next.readOnly,false);assert.equal(f.source().body,'Retained words');
});

test('discard after a refusal removes only local writing without sending it',async t=>{
  const f=fixture(t),c=await f.make();c.edit({body:'Discard me'},c.capture());await c.serial;c.readOnly=true;
  const image={id:'pending',associated:false,bytes:new ArrayBuffer(1)};c.images.push(image);
  assert.equal(await c.discard(),true);assert.equal(image.removed,true);assert.equal(image.bytes,null);assert.equal(c.value.body,f.source().body);assert.equal(c.dirty,false);assert.equal(c.readOnly,false);assert.equal(f.held(),null);assert.equal(f.calls.length,0);
});


test('an edit without a displayed snapshot cannot replace retained content',async t=>{
  const f=fixture(t),c=await f.make(),before=c.capture();
  assert.equal(c.edit({body:'Empty surface'}),false);
  assert.deepEqual(c.capture(),before);await c.flush();assert.equal(f.calls.length,0);
});

test('card gestures rebase on changed neighbors but cannot remove changed children',()=>{
  const before='## Plan\nShip it.\n## Notes\nDan reviews.\n## Risks\nNone yet.\n';
  const theirs=before.replace('Dan reviews.','Dan approves.');
  const move={kind:'move',text:'Plan\nShip it.',near:0,step:1};
  assert.equal(rebaseCardActs(before,theirs,[move]),'## Notes\nDan approves.\n\n## Plan\nShip it.\n\n## Risks\nNone yet.\n');
  const add={kind:'add',after:'Notes\nDan reviews.',text:'New',near:1,depth:0};
  assert.ok(rebaseCardActs(before,theirs,[add]).includes('Dan approves.\n\n## New'));
  const nested='## Plan\nShip it.\n### Notes\nDan reviews.\n';
  assert.equal(rebaseCardActs(nested,nested.replace('Dan reviews.','Agent changed child'),[{kind:'remove',text:'Plan\nShip it.',near:0}]),null);
});

// A draft page (item 391; docs/notebook-pages.md, "A draft page"): the mark is part of the page's content, saved,
// merged and kept as its words are, and a person Core does not let write the page (item 371) writes nothing new.
test('the draft mark is saved as a revision, merges beside other writing and leaves the words as they were', async t => {
  const f=fixture(t), c=await f.make();
  assert.equal(c.value.draft,false,'a page read without a mark is unmarked');
  assert.equal(c.edit({draft:true},c.capture()),true); assert.equal(c.dirty,true);
  await c.flush();
  assert.equal(f.calls.at(-1).args.draft,true); assert.equal(f.source().draft,true); assert.equal(f.source().body,'## First\n\nOriginal words\n');
  assert.equal(c.base.content.draft,true); assert.equal(c.dirty,false);
  // Cleared while the person's own words wait unsaved: one revision carries both.
  c.edit({body:'New words'},c.capture()); c.edit({draft:false},c.capture()); await c.flush();
  assert.deepEqual([f.source().body,f.source().draft,f.source().source_ref.revision],['New words',false,3]);
  // A mark and someone else's words merge, either way about: my words, their mark; my mark, their words.
  assert.deepEqual(mergeCardContent({title:'T',body:'a',attachments:[],references:[],draft:false},{title:'T',body:'b',attachments:[],references:[],draft:false},
    {title:'T',body:'a',attachments:[],references:[],draft:true}),{title:'T',body:'b',attachments:[],references:[],draft:true});
  assert.deepEqual(mergeCardContent({title:'T',body:'a',attachments:[],references:[],draft:false},{title:'T',body:'a',attachments:[],references:[],draft:true},
    {title:'U',body:'c',attachments:[],references:[],draft:false}),{title:'U',body:'c',attachments:[],references:[],draft:true});
  // The same mark set on both sides is one change, not a conflict.
  assert.equal(mergeCardContent({title:'T',body:'a',attachments:[],references:[],draft:true},{title:'T',body:'a',attachments:[],references:[],draft:false},
    {title:'T',body:'a',attachments:[],references:[],draft:false}).draft,false);
});

test('writing kept on a device before the mark existed reads as unmarked, and is no change of its own', async t => {
  const base={title:'T',body:'a',attachments:[],references:[]};
  assert.equal(sameContent(base,{...base,draft:false}),true);
  assert.equal(sameContent(base,{...base,draft:true}),false);
  const f=fixture(t), c=await f.make(); c.close();
  const held=f.held()??{v:1,binding:{instance_id:'i1',actor_id:'owner',item_id:'page'},base:copy(c.base),value:copy(c.value),pending:null,conflict:null,localVersion:0,images:[]};
  delete held.base.content.draft; delete held.value.draft;
  await f.store.put(held);
  const next=await f.make();
  assert.equal(next.dirty,false); assert.equal(f.calls.length,0,'nothing is saved for a mark nobody set');
});

test('a reader Core does not let write the page writes nothing new, and writing kept on the device still goes', async t => {
  const f=fixture(t), c=await f.make();
  c.edit({body:'Kept before the rule changed'},c.capture()); await c.serial;
  f.api.view=(view=>async (...args)=>({...await view(...args),reader_may_write:false}))(f.api.view);
  await c.refresh();
  assert.equal(c.reading,true);
  assert.equal(c.edit({body:'Not written'},c.capture()),false); assert.equal(c.edit({draft:true},c.capture()),false);
  assert.equal(c.value.body,'Kept before the rule changed');
  await c.flush(); assert.equal(f.calls.length,1,'what the device held goes, and Core answers it');
  // Told again that they may write, they write.
  f.api.view=(view=>async (...args)=>({...await view(...args),reader_may_write:true}))(f.api.view);
  f.revise({title:'Plans'}); await c.refresh();
  assert.equal(c.reading,false); assert.equal(c.edit({body:'Written'},c.capture()),true);
});

// Every read of the page as it stands tells the writing whether Core lets this person write it, so no path that
// takes the latest page back leaves the writing controls to someone it would refuse.
test('discarding after a refusal reads the page to read when Core no longer lets the person write it', async t => {
  const f=fixture(t), c=await f.make();
  c.edit({body:'Written before they left'},c.capture()); await c.serial;
  f.api.view=(view=>async (...args)=>({...await view(...args),reader_may_write:false}))(f.api.view);
  f.api.command=async e=>({instance_id:'i1',operation_id:e.operation_id,kind:e.kind,recorded:true,status:'rejected',error:{code:'FORBIDDEN',message:'Only those taking part write'}});
  await c.flush(); assert.equal(c.readOnly,true);
  assert.equal(await c.discard(),true);
  assert.equal(c.readOnly,false); assert.equal(c.reading,true,'the page is to read, not to write');
  assert.equal(c.edit({body:'Refused again'},c.capture()),false); assert.equal(c.value.body,f.source().body);
});

test('a save answered by a newer revision reads whether the person may still write the page', async t => {
  const f=fixture(t), c=await f.make();
  c.edit({body:'Mine'},c.capture()); await c.serial;
  f.revise({title:'Renamed elsewhere'});
  f.api.view=(view=>async (...args)=>({...await view(...args),reader_may_write:false}))(f.api.view);
  await c.flush();
  assert.equal(c.conflict.content.title,'Renamed elsewhere','the newer revision was read'); assert.equal(c.reading,true);
});

test('an attachment taken off the page and put back on it is described as Core described it, once the revision carrying it is saved', async t => {
  const f = fixture(t), c = await f.make();
  c.edit({attachments:[]},c.capture()); await c.flush();
  assert.deepEqual(c.base.source.attachments, []);
  c.edit({attachments:[{id:'image1'},{id:'image2'}]},c.capture()); await c.flush();
  assert.deepEqual(c.base.source.attachments, [{id:'image1',name:'First image'},{id:'image2'}], 'one Core never described stays as written');
  assert.equal(f.source().source_ref.revision, 3);
});
