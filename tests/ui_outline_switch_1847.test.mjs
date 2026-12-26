import test from 'node:test';
import assert from 'node:assert/strict';
import { OutlineRail } from '../web/outline-rail.mjs';
import { OutlineDossiers } from '../web/outline-dossiers.mjs';
import { PeopleRail } from '../web/person-pages.mjs';

const bootstrap = {instance_id:'fixture', actor:'reader', authority:{authority_id:'a',authority_epoch:'e'},
  transport:{read_admission:{version:1, header:'X-AIM-Read-Class',
    foreground:{slots:1,max_waiters:8,queue_timeout_ms:5000},background:{slots:1,max_waiters:2,queue_timeout_ms:500}}}};
const flush = () => new Promise(setImmediate);
const checkpoint = (scope, after_seq, b = bootstrap) => ({v:1, kind:'checkpoint', instance_id:b.instance_id,
  ...b.authority, actor_id:b.actor, scope, after_seq});
const resync = () => Object.assign(Error('out of date'), {code:'RESYNC_REQUIRED'});
const targets = loads => loads.map(dirty => dirty?.topicWorkspaces ? [...dirty.topicWorkspaces].sort() : 'full');

function fixture() {
  const subject = Object.create(OutlineRail.prototype);
  const calls = [], loads = [], listeners = new Set(), events = [];
  const opened = new Set(['a','b']);
  const stars = {states:new Map(), begin(){}};
  const outcomes = new Map(['a','b','c'].map(id => [id, {id, li:{hidden:false},
    folders:{rows:new Map(),paint(){},invalidate(){}},
    rail:{pages:{workspaceId:id,started:id !== 'c',loaded:new Map([['t'+id,{}]])},
      invalidate(){},updateCurrent(topic){this.selected = topic;}}}]));
  Object.defineProperty(subject,'phone',{value:false});
  let nextRead, nextLoad;
  Object.assign(subject,{run:0, doc:{visibilityState:'visible',getElementById:()=>null,querySelector:()=>null},
    outcomes, host:{}, menus:{reset(){}}, dimming:{bind(){}}, opened:{read(){}}, folderOpened:{read(){}},
    dossiers:stars, imageStars:stars, notebookStars:stars, isOpen:id=>opened.has(id), clearCardRail(){},
    paintHeader(){}, paint(){}, updateCurrentRows(){}, refreshCreatedLists(){}, syncForYou(){},
    ownRail:outcome=>outcome.rail, outcome:item=>outcomes.get(item.id),
    initialize(b) {
      this.started = true;
      this.identity = JSON.stringify([b.instance_id,b.actor,b.authority.authority_id,b.authority.authority_epoch,this.snapshotKey]);
    },
    changeContext:()=>({scopes:[...outcomes.keys()].map(id=>({kind:'workspace',id})),
      topics:new Map([['ta','a'],['tb','b']]), starredTopics:new Set(),pages:new Map()}),
    async reload(dirty) {
      loads.push(dirty);
      const result = nextLoad;
      nextLoad = null;
      return result ?? true;
    }});
  const begin = (workspaceId='a', b=bootstrap) => {
    const route = {kind:'topic',id:'t'+workspaceId};
    subject.begin(true,route);
    const topic = {id:route.id,workspace_id:workspaceId};
    const topicRail = subject.topicsFor(b,topic,50);
    return {route,workspaceId,topic,topicRail,bootstrap:b,api:{},
      live:{seq:events.length,state:'live',outcomes:'stable',
        listen(fn) {listeners.add(fn);return ()=>listeners.delete(fn);}},
      async view(name,{scope,cursor}) {
        calls.push({name,scope,cursor});
        const gate = nextRead;
        nextRead = null;
        const head = events.length;
        const items = cursor ? events.filter(item=>item.seq>cursor.after_seq && item.workspace===scope.id)
          .map(({workspace, ...item})=>item) : [];
        if (gate) await gate;
        return {scope,instance_id:b.instance_id,baseline:!cursor,has_more:false,items,continuation:null,
          checkpoint:checkpoint(scope,head,b),covered_versions:scope.kind==='actor'?{}:{workspace:1,notebook:0}};
      }};
  };
  return {subject, begin, calls, loads, opened, outcomes, listeners,
    bind(...args) {subject.ready(begin(...args)); return subject.sidebarChanges;},
    change(workspace='b',kind='topic',id='t'+workspace) {
      events.push({workspace,seq:events.length+1,resource_kind:kind,resource_id:id,version:1});
    },
    signal(event={kind:'commit',seq:events.length}) {for(const fn of listeners) fn(event);},
    holdRead() {const gate=Promise.withResolvers(); nextRead=gate.promise;return gate;},
    holdLoad() {const gate=Promise.withResolvers(); nextLoad=gate.promise;return gate;},
    clear() {calls.length = loads.length = 0;}};
}

async function openedFixture() {
  const f = fixture();
  f.bind();
  await flush();
  assert.deepEqual(f.loads,[null]);
  assert.equal(f.subject.sidebarChanges.cursors.size,4);
  f.clear();
  return f;
}

test('quiet switches follow the accepted window with a fresh owner and listener each time', async () => {
  const f = await openedFixture();
  for (const id of ['b','a','a']) {
    const old = f.subject.sidebarChanges, [oldListener] = f.listeners;
    const handles = f.begin(id);
    handles.outlineActorCheckpoint = checkpoint({kind:'actor',id:'reader'},70);
    handles.outlineWorkspaceCheckpoint = checkpoint({kind:'workspace',id},80);
    assert.equal(f.subject.resumeTopicList(handles.topicRail,bootstrap),true);
    f.subject.ready(handles);
    const current = f.subject.sidebarChanges;
    assert.notEqual(current,old);
    assert.notEqual(current.cursors,old.cursors);
    assert.deepEqual(current.cursors,old.cursors);
    assert.equal(old.current(),false);
    oldListener({kind:'state',state:'live',outcomes:'retired'});
    f.signal({kind:'state',state:'live',initial:true,seq:0});
    await flush();
    assert.equal(f.listeners.size,1);
    assert.equal(current.readOutcomesKey,'stable');
    assert.deepEqual(f.loads,[]);
    assert.deepEqual(f.calls.map(c=>c.cursor?.after_seq),[0,0,0,0]);
    f.clear();
  }
});

for (const when of ['before','during']) test('a commit ' + when + ' the switch refreshes only its own outcome once', async () => {
  const f = await openedFixture();
  const handles = f.begin();
  if (when === 'before') f.change();
  const gate = f.holdRead();
  f.subject.ready(handles);
  await flush();
  if (when === 'during') f.change();
  f.signal(); f.signal();
  gate.resolve();
  await flush();
  assert.deepEqual(targets(f.loads),[['b']]);
  assert.equal([...f.subject.sidebarChanges.cursors.values()].every(c=>c.after_seq===1),true);
});

for (const late of ['success','resync','projection']) test('late ' + late + ' from the retired owner cannot change its replacement', async () => {
  const f = await openedFixture();
  const old = f.subject.sidebarChanges;
  const gate = late==='projection' ? f.holdLoad() : f.holdRead();
  f.change(); f.signal();
  await flush();
  f.clear();
  const current = f.bind();
  await flush();
  assert.deepEqual(targets(f.loads),[['b']]);
  f.clear();
  if (late==='resync') gate.reject(resync()); else gate.resolve(true);
  await flush();
  assert.deepEqual(f.loads,[]);
  assert.equal(old.current(),false);
  assert.deepEqual([...current.cursors.values()].map(c=>c.after_seq),[1,1,1,1]);
  f.change(); f.signal();
  await flush();
  assert.deepEqual(f.calls.map(c=>c.cursor?.after_seq),[1,1,1,1]);
  assert.deepEqual(targets(f.loads),[['b']]);
});

test('opening an unloaded workspace merges with actual changes and leaves other lists alone', async () => {
  const f = await openedFixture();
  const h = f.begin('c');
  f.opened.add('c');
  f.change();
  assert.equal(f.subject.resumeTopicList(h.topicRail,bootstrap),false);
  f.subject.ready(h);
  await flush();
  assert.deepEqual(targets(f.loads),[['b','c']]);
});

test('home cards load even with the outcome folded, without broadening the first page notification', async () => {
  const f = await openedFixture();
  f.opened.delete('b');
  const h = f.begin('b');
  let notify;
  h.route = {kind:'workspace',id:'b'};
  h.outcomeChanges = {listen(fn){notify=fn;}};
  f.subject.ready(h);
  await notify(new Set(['workspace','topics','counts','outcomes','stars']));
  assert.deepEqual(targets(f.loads),[[]]);
  assert.deepEqual([...f.loads[0]],['cards']);
});

test('a quiet hidden return stays quiet after switching and a hidden edit stays scoped', async () => {
  const f = await openedFixture();
  f.bind();
  await flush();
  f.clear();
  const visibility = value => { f.subject.doc.visibilityState=value; f.subject.shown(); };
  visibility('hidden'); visibility('visible');
  await flush();
  assert.deepEqual(f.calls,[]);
  visibility('hidden'); f.change(); f.signal(); visibility('visible');
  await flush();
  assert.deepEqual(targets(f.loads),[['b']]);
  visibility('hidden'); f.signal({kind:'state',state:'down'}); visibility('visible');
  await flush();
  assert.equal(f.loads.at(-1),null);
});

for (const key of ['instance_id','actor','authority_epoch','authority_id','snapshotKey']) test('a change to ' + key + ' before ready requires a full projection', async () => {
  const f = await openedFixture();
  const b = structuredClone(bootstrap);
  if (key==='snapshotKey') f.subject.snapshotKey = 'new';
  else (key in b ? b : b.authority)[key] += '-new';
  f.bind('a',b);
  await flush();
  assert.deepEqual(f.loads,[null]);
  assert.ok(f.calls.every(c=>!c.cursor));
});

test('active RESYNC triggers a full read and discards invalid cursors', async () => {
  const f = await openedFixture();
  const gate = f.holdRead();
  const current = f.bind();
  await flush();
  gate.reject(resync());
  await flush();
  assert.deepEqual(f.loads,[undefined]);
  assert.equal(current.cursors.size,0);
});

test('unaccepted projection checkpoints never transfer', async () => {
  const f = fixture();
  const gate = f.holdLoad();
  f.bind();
  await flush();
  f.clear();
  f.bind();
  await flush();
  gate.resolve(true);
  await flush();
  assert.deepEqual(f.loads,[null]);
  assert.ok(f.calls.every(c=>!c.cursor));
});

test('settled star rows persist while interrupted reads and changes during writing recovery stay due', async () => {
  const stars = Object.create(OutlineDossiers.prototype);
  const states = ['a','b','c'].map(id=>({id,box:{setAttribute(){}},stale:false}));
  states[1].busy = Promise.resolve();
  Object.assign(stars,{outline:{starsPaused:true},states:new Map(states.map(state=>[state.id,state]))});
  stars.begin(true);
  assert.deepEqual(states.map(s=>s.stale),[false,true,false]);
  await stars.refresh(null,new Set(['c']));
  assert.deepEqual(states.map(s=>s.stale),[false,true,true]);
});

test('a changed outcome token refreshes the index and a stable token does not', async () => {
  const f = await openedFixture();
  const h = f.begin();
  h.live.outcomes = 'new';
  f.subject.ready(h);
  await flush();
  f.signal();
  await flush();
  assert.deepEqual(f.loads.map(dirty=>[...dirty]),[['outcomes']]);
});

test('only an already projected selection can defer its initial read to the sidebar', async () => {
  const f = await openedFixture();
  const {topicRail} = f.begin('b');
  const list = () => f.subject.resumeTopicList(topicRail,bootstrap);
  assert.equal(f.subject.resumeTopicList(topicRail,{}),false);
  topicRail.pages.loaded.clear();
  assert.equal(list(),false);
  const row = {body:{hidden:true},rail:{pages:{loaded:new Map([['tb',{}]])}}};
  f.outcomes.get('b').folders.rows.set('folder',row);
  assert.equal(list(),false);
  row.body.hidden = false;
  assert.equal(list(),false,'missing placement must be confirmed');
  row.rail.pages.loaded.set('tb',{home:null,aliases:['folder']});
  assert.equal(list(),false,'an alias is not the selected root row');
  row.rail.pages.loaded.set('tb',{home:'folder',aliases:[]});
  assert.equal(list(),true);
  let reads = 0;
  topicRail.load = async () => {reads++;return true;};
  f.subject.handles = {topicRail};
  await f.subject.loadTopics(f.outcomes.get('b'));
  assert.equal(reads,1);
});

test('a paged root row with omitted placement needs an exact home confirmation', async () => {
  const f = await openedFixture();
  const {topicRail} = f.begin('b');
  const pages = topicRail.pages;
  pages.outlineScope = 'root';
  pages.selectedHome = {topic_id:'earlier',home:null};
  assert.equal(f.subject.resumeTopicList(topicRail,bootstrap),false);
  pages.selectedHome = {topic_id:'tb',home:'folder'};
  assert.equal(f.subject.resumeTopicList(topicRail,bootstrap),false);
  pages.selectedHome = {topic_id:'tb',home:null};
  assert.equal(f.subject.resumeTopicList(topicRail,bootstrap),true);
  pages.selectedHome = null;
  pages.loaded.set('tb',{home:null,aliases:[]});
  assert.equal(f.subject.resumeTopicList(topicRail,bootstrap),true);
});

test('a failed scoped projection leaves its change available for the next owner', async () => {
  const f = await openedFixture();
  const gate = f.holdLoad();
  f.change(); f.signal();
  await flush();
  gate.resolve(false);
  await flush();
  f.clear();
  f.bind();
  await flush();
  assert.deepEqual(targets(f.loads),[['b']]);
});

test('a superseded opening does not lose the last mounted projection', async () => {
  const f = await openedFixture();
  f.begin('b');
  f.bind('a');
  await flush();
  assert.deepEqual(f.loads,[]);
  assert.equal(f.calls.length,4);
});

test('only the new owner publishes actor changes, including an edit predating the page checkpoint', async () => {
  const f = fixture(), activity = [];
  const start = id => {
    const h = f.begin();
    if (id === 'mounted') h.outlineActorCheckpoint = checkpoint({kind:'actor',id:'reader'},2);
    h.onMemoryStars = versions => activity.push([id,'stars',...versions.keys()]);
    h.invalidatePreview = () => activity.push([id,'preview']);
    f.subject.ready(h);
    return f.subject.sidebarChanges;
  };
  start('retired');
  await flush();
  const late = f.holdRead();
  f.change('reader','memory_star','page');
  f.change('reader','edit','ta');
  f.signal();
  await flush();
  const owner = start('mounted');
  await flush();
  late.resolve();
  await flush();
  f.signal();
  await flush();
  const expected = [['mounted','stars','page']];
  // The separately approved navigation patch adds this callback.
  if ('invalidatePreview' in owner) expected.unshift(['mounted','preview']);
  assert.deepEqual(activity,expected);
});

for (const mode of ['scheduled','direct']) test('an interrupted ' + mode + ' folder read retries without rereading the root', async () => {
  const f = await openedFixture();
  const outcome = f.outcomes.get('b'), refreshed = [];
  if (mode === 'scheduled') f.subject.folderRefresh = new Map([[outcome,false]]);
  else outcome.folders.rows.set('folder',{body:{hidden:false},rail:{loading:Promise.resolve()}});
  f.subject.refreshFolders = row => refreshed.push(row.id);
  const h = f.begin();
  if (mode === 'direct') outcome.folders.rows.get('folder').rail.loading = null;
  f.subject.ready(h);
  await flush();
  assert.deepEqual(refreshed,['b']);
  assert.deepEqual(f.loads,[]);
});

test('a direct destination beyond the first workspace page discovers its counts and scope', async () => {
  const f = await openedFixture();
  f.subject.pages = {loaded:new Map([['a',{}]]), next:'a'};
  f.bind('b');
  await flush();
  assert.equal(f.loads.length,1);
  assert.deepEqual([...f.loads[0]],['outcomes']);
  f.clear();
  f.subject.pages.next = null;
  f.bind('b');
  await flush();
  assert.deepEqual(f.loads,[],'a readable unlisted workspace cannot have a later page');
});

for (const mode of ['folded','filtered']) test('a newly ' + mode + ' page list replays the accepted gap before disclosure', async () => {
  const f = await openedFixture();
  const h = f.begin('b'), reads = [];
  assert.equal(f.subject.resumeTopicList(h.topicRail,bootstrap),true);
  if (mode === 'folded') f.opened.delete('b');
  else f.subject.filter = 'new';
  f.change('b');
  Object.assign(f.subject,{pages:{loaded:f.outcomes,items:[{id:'b',unread:0}],next:null},
    restoreSnapshotScroll(){},refreshFolders(){},async loadCounts(){},reload:dirty=>f.subject.load(dirty)});
  f.subject.dossiers.refresh = async () => [];
  h.topicRail.load = async () => {reads.push(h.workspaceId);return true;};
  f.subject.ready(h);
  await flush();
  assert.deepEqual(reads,['b']);
  assert.equal(f.subject.replayTopic,null);
  f.opened.add('b');
  await f.subject.loadTopics(f.outcomes.get('b'));
  assert.deepEqual(reads,['b']);
});

test('a failed reset retries a full baseline before the next incremental commit', async () => {
  const f = await openedFixture();
  const read = f.holdRead(), load = f.holdLoad();
  f.bind();
  await flush();
  read.reject(resync());
  await flush();
  load.resolve(false);
  await flush();
  f.signal();
  await flush();
  assert.deepEqual(f.loads,[undefined,null]);
  f.clear();
  f.change(); f.signal();
  await flush();
  assert.deepEqual(targets(f.loads),[['b']]);
});

// Use the real post-paint People reader. Its answers are independent of the
// change window and can be outstanding after the sidebar accepted its cursors.
async function withPeople() {
  const f = await openedFixture();
  const people = f.subject.peopleRail = Object.assign(Object.create(PeopleRail.prototype),
    { outline:f.subject, doc:f.subject.doc, items:[], dmWaiting:0 });
  f.subject.paintWaitingCount = () => {};
  delete f.subject.changeContext;
  f.subject.pages = {loaded:f.outcomes,items:[...f.outcomes.values()],next:null};
  const reads = [];
  const person = {id:'reader2', name:'Jordan', dm_topic_id:'dm', asks_waiting:1};
  const start = (options = {}) => {
    const handles = f.begin(options.workspace ?? 'a',{...bootstrap,actor_kind:'human'});
    if (options.page) {
      handles.personPage = options.page;
      handles.route = options.page.dm ? {kind:'topic',id:'dm'} : {kind:'person',id:person.id};
    }
    const view = handles.view;
    handles.view = (name,...args) => {
      if (name === 'changes') return view(name,...args);
      reads.push(name);
      if (options.hold === name) return options.gate.promise;
      return Promise.resolve({instance_id:'fixture',items:options.items ?? [person],count:2});
    };
    f.subject.ready(handles);
    return handles;
  };
  return {...f,people,person,reads,start};
}

for (const dm of [null,'dm']) test('quiet arrival updates the new ' + (dm ? 'DM' : 'Person') + ' page only', async () => {
  const f = await withPeople();
  f.start();
  await flush();
  f.reads.length = 0;
  const updates = [];
  f.start({page:{id:f.person.id,dm,update:person=>updates.push(person)}});
  await flush();
  assert.deepEqual(updates,[f.person]);
  assert.deepEqual(f.reads,['people','for_you']);
  f.start();
  await flush();
  assert.deepEqual(f.reads,['people','for_you']);
  assert.deepEqual(f.loads,[]);
});

for (const hold of ['people','for_you']) test('a quiet switch retries an interrupted ' + hold + ' read and ignores its late result', async () => {
  const f = await withPeople();
  const gate = Promise.withResolvers();
  f.start({hold,gate});
  await flush();
  assert.equal(f.reads.at(-1),hold);
  f.reads.length = 0;
  f.start();
  await flush();
  assert.deepEqual(f.reads,['people','for_you']);
  gate.resolve({instance_id:'fixture',items:[],count:9});
  await flush();
  assert.deepEqual(f.people.items,[f.person]);
  assert.equal(f.people.dmWaiting,2);
  assert.deepEqual(f.loads,[]);
});

for (const mixed of [false,true]) test('a directory change removes a disabled teammate on switch ' +
    (mixed ? 'alongside a targeted reorder' : 'without rereading any topic lists'), async () => {
  const f = await withPeople(), lists = [];
  Object.assign(f.subject,{restoreSnapshotScroll(){},refreshFolders(){},reload:dirty=>f.subject.load(dirty),
    async loadTopics(outcome){lists.push(outcome.id);return true;}});
  f.start();
  await flush();
  assert.deepEqual(f.people.items,[f.person]);
  f.reads.length = 0;
  for (const items of [[],[f.person],[]]) {
    f.change('reader','actors',bootstrap.instance_id);
    if (mixed) f.change('reader','topic_order','a');
    const workspace = items.length ? 'a' : 'b';
    f.start({workspace,items});
    await flush();
    assert.deepEqual(f.people.items,items);
    assert.equal(f.people.dmWaiting,items.length ? 2 : 0);
    assert.deepEqual(f.reads.splice(0),items.length ? ['people','for_you'] : ['people']);
    assert.deepEqual(lists.splice(0),mixed ? ['a'] : []);
    f.signal();
    await flush();
    assert.deepEqual(f.reads,[]);
    assert.deepEqual(lists,[]);
  }
});

test('a late directory response cannot restore a disabled teammate after the next switch', async () => {
  const f = await withPeople(), gate = Promise.withResolvers();
  f.subject.reload = dirty => f.subject.load(dirty);
  f.start();
  await flush();
  f.reads.length = 0;
  f.change('reader','actors',bootstrap.instance_id);
  f.start({workspace:'b',hold:'people',gate});
  await flush();
  assert.deepEqual(f.reads,['people']);
  f.start({items:[]});
  await flush();
  assert.deepEqual(f.people.items,[]);
  gate.resolve({instance_id:'fixture',items:[f.person]});
  await flush();
  assert.deepEqual(f.people.items,[]);
  assert.equal(f.people.dmWaiting,0);
  assert.deepEqual(f.reads,['people','people']);
});

test('changing and resetting a teammate color refreshes People alone', async () => {
  const f = await withPeople();
  f.subject.reload = dirty => f.subject.load(dirty);
  f.start();
  await flush();
  f.reads.length = 0;
  for (const color of ['rose',null]) {
    f.change('reader','color',f.person.id);
    f.start({workspace:color ? 'b' : 'a',items:[{...f.person,color}]});
    await flush();
    assert.equal(f.people.items[0].color,color);
    assert.deepEqual(f.reads.splice(0),['people','for_you']);
  }
});
