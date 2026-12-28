import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { TopicViews } from '../web/topic-views.mjs';
import { OneDossierQueue, OneDossierWorkflow } from '../web/one-dossier-workflow.mjs';
import { timingCall } from '../web/action-timing.mjs';
import { checkedView } from '../web/freshness.mjs';
import { foregroundRead } from '../web/cleanup.mjs';

// Execute the actual app owner with explicit API/DOM ports. This
// proves calls, receipt compatibility and current-page fences, not native UI.
const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
const start = app.indexOf('function placeSubmittedWriting(');
const end = app.indexOf('\nconst checkedReplacedReplies', start);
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

function centerFixture(open) {
  const capture = app.slice(app.indexOf('function captureCenterPost('), app.indexOf('function captureDossierSend('));
  const f = fixture(42), ctx = f.context;
  let serial = 0;
  const view = { enabled: true, root: 'first', open(id, args) { serial++; return open(id, args); } };
  const workflow = new OneDossierWorkflow({ topic: 't', view, queue: new OneDossierQueue(),
    sameSelection() { const atSend = serial; return () => atSend === serial; } });
  ctx.stackFeed = { singleDossierWorkflow: workflow };
  ctx.canReadOpenDossiers = () => !ctx.retired;
  const prepare = vm.runInContext(capture + '\ncaptureCenterPost', ctx);
  return { ctx, prepare, workflow, view, navigate: () => serial++ };
}

test('1314 opening a new post follows the selection through input, with topic and authority fences', async () => {
  let options;
  const { ctx, prepare, view, navigate } = centerFixture((id, args) => { options = args; return true; });
  assert.equal(prepare('another-topic'), undefined);
  view.enabled = false;
  assert.equal(prepare('t'), undefined);
  view.enabled = true;
  const post = prepare('t');
  ctx.readingGesture = 1;
  ctx.topic = { id: 't' };
  assert.equal(await post('first'), true);
  assert.equal(options.restore, false);
  assert.equal(options.still(), true, 'the opening can finish after starting its own navigation');
  ctx.listAccessEpoch++;
  assert.equal(options.still(), false, 'an access change fences the in-flight read');
  const switched = prepare('t');
  navigate();
  assert.equal(await switched('second'), false);
  const stale = prepare('t');
  ctx.registry.generation++;
  assert.equal(await stale('third'), false);
  const left = prepare('t');
  ctx.stackFeed = null;
  assert.equal(await left('fourth'), false);
});

test('1314 a stale dossier read retries once unless navigation supersedes the read', async () => {
  for (const cause of ['rejected page', 'older version', 'switched', 'still stale']) {
    let attempts = 0;
    const { prepare, navigate } = centerFixture(async () => {
      if (++attempts > 1) return cause !== 'still stale';
      await Promise.resolve();
      if (cause === 'switched') navigate();
      if (cause === 'older version') throw Object.assign(Error('Stale'), { code: 'RESOURCE_NOT_CURRENT' });
      return false;
    });
    assert.equal(await prepare('t')('new'), ['rejected page', 'older version'].includes(cause), cause);
    assert.equal(attempts, cause === 'switched' ? 1 : 2);
  }
});

test('1314 a failed dossier read still places the normal send receipt', async () => {
  const f = fixture(42);
  f.context.dossierSends.set(f.item, { openCenter: async () => { throw Error('Read failed'); } });
  assert.equal(await f.place(), true);
  assert.deepEqual(f.notices, ['Read failed']);
  assert.deepEqual(f.placement, ['admit', 'paint']);
});

test('1314 a prior swipe can finish advancing while Send waits, but a new Dock click wins', async () => {
  for (const manual of [false, true]) {
    const clearing = Promise.withResolvers();
    const { prepare, view, workflow } = centerFixture(id => { view.root = id; return true; });
    Object.assign(view, { lastMessage: () => 'first', rows: () => [{ root_id: 'next', unread: 1 }] });
    Object.assign(workflow, { clearNew: () => clearing.promise, undo() {}, leaving() {}, failed: assert.fail });
    const moving = workflow.putAway();
    const post = prepare('t');
    clearing.resolve(4);
    assert.equal(await moving, true);
    assert.equal(view.root, 'next');
    if (manual) view.open('other');
    assert.equal(await post('new'), !manual);
    assert.equal(view.root, manual ? 'other' : 'new');
  }
});

function sentWindow() {
  const f = fixture(42), { context } = f;
  const views = new TopicViews({ instanceId:'i', topicId:'t', reader:'me', window:() => ({ budget:10 }) });
  const message = (id, seq) => ({ id, seq, author_id:'me', topic_id:'t', body:'Canonical '+id });
  const page = items => ({ instance_id:'i', items, membership_revision:0, commit_seq:20, relevant_versions:{topic:2}, next_cursor:items[0].seq });
  const before = message('before', 27), sent = message('m', 42);
  views.messagesPage(page([before]), {initial:true, draw:false});
  const placed = { ...page([sent]), previous:{id:'before', seq:27} };
  const events = [];
  context.registry.sessionFor = () => ({ timingFor:() => ({ endpoint:name=>events.push(name) }) });
  context.views = views;
  context.drawnSubmitted = id => views.messages.has(id) && context.messageEntries.get(id)?.isConnected;
  views.paintMessages = () => {
    events.push('paint');
    if (views.messages.has('m')) context.messageEntries.set('m',{isConnected:true});
  };
  context.api.view = async (name, args) => {
    f.calls.push({name,args});
    return page([before, message('m',42)]);
  };
  return {...f, placed, events, views, page, message, place:answer=>context.place({}, f.item, answer)};
}

for (const path of ['projected', 'page', 'resident']) {
  test('1876 '+path+' placement measures the actual path and keeps the canonical marker after folding', async () => {
    const f = sentWindow(), { context, events } = f;
    context.registry.sessionFor = () => ({ timingFor: () => ({
      span(name) { events.push('start '+name); return () => events.push('end '+name); },
      endpoint(name) { events.push(name); },
    }) });
    if (path === 'resident') {
      f.views.messages.set('m', f.message('m', 42));
      context.messageEntries.set('m', { isConnected: true });
    }
    context.dossierSends.set(f.item, () => events.push('fold'));
    assert.equal(await f.place(path === 'projected' ? f.placed : null), true);
    assert.deepEqual(events, ['start send_'+path, ...(path === 'resident' ? [] : ['paint']),
      'end send_'+path, 'start send_fold', 'fold', 'end send_fold', 'send_canonical_dom']);
    assert.deepEqual(f.calls.map(call => call.name), path === 'page' ? ['topic_messages'] : []);
  });
}

test('1876 a failed center opening and a faulty timer leave normal promotion available', async () => {
  const f = sentWindow(), { context, events } = f;
  context.dossierSends.set(f.item, { openCenter: async () => { throw Error('offline'); } });
  context.registry.sessionFor = () => ({ timingFor: () => ({
    span(name) { events.push(name); return () => { throw Error('timer'); }; },
    endpoint(name) { events.push(name); },
  }) });
  assert.equal(await f.place(f.placed), true);
  assert.deepEqual(f.notices, ['offline']);
  assert.deepEqual(events, ['send_center', 'send_projected', 'paint', 'send_canonical_dom']);
});

test('1814 the visible predecessor joins the canonical card across unrelated global sequences without a read', async () => {
  const f = sentWindow();
  assert.equal(await f.place(f.placed),true);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.released(),0);
  assert.deepEqual(f.events,['paint','send_canonical_dom']);
  assert.equal(f.views.messages.get('m').body,'Canonical m');
  assert.equal(f.views.newest,42);
  assert.equal(f.views.olderCursor,27);
  assert.equal(f.views.runs.get('m'),f.views.runs.get('before'));
  assert.deepEqual(f.views.windowGaps,[]);
  // A live read in flight from the old frontier cannot overwrite the card.
  assert.equal(f.views.messagesPage(f.page([f.message('m',42)]), { live:true, cursor:27 }),false);
  assert.equal(f.views.messages.size,2);
});

for (const [why, mutate] of [
  ['busy or replay', f => { f.placed = undefined; }],
  ['gap', f => { f.placed.previous = {id:'missing', seq:41}; }],
  ['wrong predecessor', f => { f.placed.previous.seq = 26; }],
  ['missing predecessor', f => { delete f.placed.previous; }],
  ['other instance', f => { f.placed.instance_id='elsewhere'; }],
  ['other topic', f => { f.placed.items[0].topic_id='other'; }],
  ['other message', f => { f.placed.items[0].id='different'; }],
  ['other writer', f => { f.placed.items[0].author_id='different'; }],
  ['newer window', f => { f.placed.commit_seq--; }],
  ['membership move', f => { f.placed.membership_revision++; }],
  ['unusable page', f => { delete f.placed.relevant_versions; }],
  ['older frontier', f => { f.views.newest=41; }],
]) test('1814 '+why+' uses the original bounded read before canonical drawing', async () => {
  const f = sentWindow();
  mutate(f);
  assert.equal(await f.place(f.placed),true);
  assert.deepEqual(f.calls.map(c=>[c.name,c.args.cursor,c.args.limit]),[['topic_messages',43,30]]);
  assert.deepEqual(f.events,['paint','send_canonical_dom']);
  assert.equal(f.views.messages.size,2);
});

test('1814 feed winning placement retains its newer revision and draws once', async () => {
  const f = sentWindow();
  const revised = {...f.message('m',42), body:'Edited after send', revision:2};
  f.views.messagesPage(f.page([revised]), { live:true, cursor:27 });
  assert.equal(await f.place(f.placed),true);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.events,['paint','send_canonical_dom']);
  assert.equal(f.views.messages.get('m').body,'Edited after send');
});
