import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { timingCall } from '../web/action-timing.mjs';
import { checkedView } from '../web/freshness.mjs';
import { foregroundRead } from '../web/cleanup.mjs';

// Execute the actual app owner with explicit API/DOM ports. This
// proves calls, receipt compatibility and current-page fences, not native UI.
const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
const start = app.indexOf('function placeSubmittedWriting(editor, item) {');
const end = app.indexOf('\nfunction paintReview()', start);
assert.ok(start > 0 && end > start);
const owner = app.slice(start, end);
function fixture(seq, {loaded = false, source = {}, block = null, admit = true} = {}) {
  const calls = [], placement = [], messages = new Map(), entries = new Map(), notices = [], list = {};
  let release = 0, paint = 0, unblock;
  const gate = new Promise(done => { unblock = done; });
  const item = {id:'submission',presentPending:true,topicId:'t',status:'confirmed',
    receipt:{instance_id:'i',kind:'message.send',status:'committed',recorded:true,operation_id:'original-send',
      result:{message_id:'m',submission_id:'submission',...(seq === undefined ? {} : {seq})}}};
  if (loaded) { messages.set('m', {id:'m'}); entries.set('m', {isConnected:true}); }
  const context = {
    topic:{id:'t'},listAccessEpoch:1,retired:false,topicUnavailable:false,authorityReviewPending:()=>false,
    registry:{generation:1,disposed:false,placingSubmissions:new WeakSet(),cleanup:{foreground:()=>({read:work=>work({}),release:()=>release++})}},
    api:{view:async(name,args)=>{ calls.push({name,args}); if (name === block) await gate;
      return name === 'source' ? {instance_id:'i',source_ref:{kind:'message',id:'m'},topic_id:'t',seq:7,...source} : {instance_id:'i',items:[{id:'m',seq:args.cursor-1}]}; }},
    timingCall, bootstrap:{instance_id:'i'},checkedView,foregroundRead,messageEntries:entries,
    views:{messages,messagesPage:(page,options)=>{
      assert.equal(options.anchored,true); assert.equal(options.draw,false);
      placement.push('admit');
      if (!admit) return false;
      messages.set('m',page.items[0]);
      return true;
    }, paintMessages:()=>{ placement.push('paint'); entries.set('m',{isConnected:true}); }},
    regroupDossierAfterReply:(container,id)=>{
      assert.equal(container,list); assert.equal(id,'parent'); assert.equal(messages.has('m'),true);
      placement.push('regroup');
      return true;
    },
    $:name=>{ assert.equal(name,'messages'); return list; },
    stackFeed:null,dossierSends:new WeakMap(),writingPlace:null,
    drawnSubmitted:id=>messages.has(id) && entries.get(id)?.isConnected,
    pendingSendCard:()=>null,document:{activeElement:null},paintSubmittedWriting:()=>paint++,status:error=>notices.push(error.message),
  };
  vm.createContext(context);
  vm.runInContext('const submittedPlacements = new Map();\n'+owner+'\nglobalThis.place=placeSubmittedWriting;',context);
  return {context,item,calls,placement,notices,unblock,place:()=>context.place({},item),released:()=>release,painted:()=>paint};
}

test('1261 usable committed receipt seq avoids only source and still reads the canonical topic page', async () => {
  const f = fixture(42), receipt = structuredClone(f.item.receipt);
  assert.equal(await f.place(),true);
  assert.deepEqual(f.calls.map(x=>x.name),['topic_messages']);
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0].args)),{topic_id:'t',audience:'all',direction:'before',cursor:43,limit:30});
  assert.equal(f.released(),1); assert.equal(f.painted(),1); assert.deepEqual(f.item.receipt,receipt);
});

for (const seq of [undefined, null, 0, -1, '42', true, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
  test('1261 old or unusable receipt seq '+String(seq)+' retains the exact source fallback', async () => {
    const f=fixture(seq); assert.equal(await f.place(),true);
    assert.deepEqual(f.calls.map(x=>x.name),['source','topic_messages']);
    assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0].args)),{kind:'message',id:'m'});
    assert.equal(f.calls[1].args.cursor,8); assert.equal(f.released(),1);
  });
}

for (const seq of [undefined, 42]) test('1261 loaded canonical card requires no placement reads, seq '+seq, async () => {
  const f=fixture(seq,{loaded:true}); assert.equal(await f.place(),true); assert.deepEqual(f.calls,[]); assert.equal(f.released(),0);
});

for (const source of [{source_ref:{kind:'message',id:'wrong'}},{topic_id:'wrong'}]) {
  test('1261 old receipt source identity mismatch cannot place an unrelated card '+JSON.stringify(source), async () => {
    const f=fixture(undefined,{source}); assert.equal(await f.place(),false);
    assert.deepEqual(f.calls.map(x=>x.name),['source']); assert.equal(f.released(),1); assert.equal(f.painted(),0);
  });
}

for (const block of ['source','topic_messages']) test('1261 authority/navigation change fences the late '+block+' answer', async () => {
  const f=fixture(block === 'source' ? undefined : 42,{block}); const running=f.place();
  f.context.registry.generation++; f.unblock(); assert.equal(await running,false);
  assert.deepEqual(f.calls.map(x=>x.name),[block]); assert.equal(f.released(),1); assert.equal(f.painted(),0);
});

test('556 a local reply regroups after its page is admitted and before its cards are painted', async () => {
  for (const admit of [true, false]) {
    const f = fixture(42, {block:'topic_messages', admit});
    f.item.sourceRef = {kind:'message', id:'parent'};
    const running = f.place();
    assert.deepEqual(f.placement, []);
    f.unblock();
    assert.equal(await running, admit);
    assert.deepEqual(f.placement, admit ? ['admit', 'regroup', 'paint'] : ['admit']);
  }
});

test('1314 a confirmed new dossier can load its root outside the current message window', async () => {
  const f = fixture(42, { admit: false });
  f.item.sourceRef = { kind: 'topic', id: 't' };
  const opens = [];
  f.context.dossierSends.set(f.item, { openCenter: async id => {
    opens.push(id);
    f.context.views.messages.set(id, { id });
    f.context.messageEntries.set(id, { isConnected: true });
  } });
  assert.equal(await f.place(), true);
  assert.deepEqual(opens, ['m']);
  assert.deepEqual(f.calls, [], 'the dossier read supersedes the ordinary page lookup');
  assert.equal(await f.place(), true);
  assert.deepEqual(opens, ['m'], 'a repeated receipt does not reopen the dossier');
});

test('1314 opening a new post follows the selection through input, with topic and authority fences', async () => {
  const capture = app.slice(app.indexOf('function captureCenterPost('), app.indexOf('function captureDossierSend('));
  const f = fixture(42), ctx = f.context;
  let serial = 0, options;
  const view = { enabled: true, open(id, args) { serial++; options = args; return id; } };
  ctx.stackFeed = { singleDossierWorkflow: { topic: 't', view,
    sameSelection() { const atSend = serial; return () => atSend === serial; } } };
  ctx.canReadOpenDossiers = () => !ctx.retired;
  const prepare = vm.runInContext(capture + '\ncaptureCenterPost', ctx);
  assert.equal(prepare('another-topic'), undefined);
  view.enabled = false;
  assert.equal(prepare('t'), undefined);
  view.enabled = true;
  const post = prepare('t');
  ctx.readingGesture = 1;
  ctx.topic = { id: 't' };
  assert.equal(await post('first'), 'first');
  assert.equal(options.restore, false);
  assert.equal(options.still(), true, 'the opening can finish after starting its own navigation');
  ctx.listAccessEpoch++;
  assert.equal(options.still(), false, 'an access change fences the in-flight read');
  const switched = prepare('t');
  serial++;
  assert.equal(await switched('second'), false);
  const stale = prepare('t');
  ctx.registry.generation++;
  assert.equal(await stale('third'), false);
  const left = prepare('t');
  ctx.stackFeed = null;
  assert.equal(await left('fourth'), false);
});
