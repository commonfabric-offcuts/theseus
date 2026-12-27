// Focused below-browser contracts. Runs actual product function bodies with
// bounded in-memory I/O; never claims native input, selection or layout proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DraftWarnings, EditorRegistry } from '../web/app-session.mjs';
import { OutlineDossiers } from '../web/outline-dossiers.mjs';
import { isKnowledgeRoute, parseRoute, routeHref, routeKey, TopicNavigation } from '../web/topic-navigation.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { checkedView } from '../web/freshness.mjs';
import { topicLinkNeedsLookup, resolveTopicLink } from '../web/topic-link-route.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const between = (start, end) => {
  assert.equal(source.split(start).length, 2, start);
  const at = source.indexOf(start), stop = source.indexOf(end, at);
  assert.ok(stop > at, end);
  return source.slice(at, stop);
};
const target = (id='t') => ({kind:'topic',id,message:'root',land:true});
const copy = value => JSON.parse(JSON.stringify(value));
const deferred = () => { let resolve; const promise = new Promise(yes => resolve=yes); return {promise,resolve}; };

function app({loaded=false, readerOpen=false}={}) {
  const doc=miniDocument(), calls=[], card=doc.createElement('article');
  card.dataset.id='root'; card.scrollIntoView=options=>calls.push(['scroll',options]);
  card.focus=options=>{doc.activeElement=card; calls.push(['focus',options]);};
  const views=new TopicViews({instanceId:'i',topicId:'t'});
  const item={id:'root',topic_id:'t',seq:4,body:'root',author_id:'fixture'};
  if(loaded) views.messages.set('root',item);
  const presentation=readerOpen?{source:'existing',writing:'exact unsaved words'}:null;
  const registry={disposed:false,generation:0,current:presentation,cleanup:{foreground:()=>({read:job=>job({readClass:'foreground'}),release:()=>calls.push(['release'])})}};
  const scope={openingBackground:null,singleDossier:null,desktopTopicBar:null,console,structuredClone,checkedView,document:doc,routeHref,isKnowledgeRoute,topicLinkNeedsLookup,resolveTopicLink,
    registry,topic:{id:'t',workspace_id:'w1'},views,topicUnavailable:false,listAccessEpoch:0,retired:null,landingSerial:0,windowReadSerial:0,windowTargets:new Set(),
    linkOwnerScope:null,pageHereOutcome:null, messageWindows:null, topicKnowledgeHost:null,
    messageEntries:{get:id=>views.messages.has(id)&&id===card.dataset.id?card:undefined},
    here:{page:false},reader:{dialog:{open:readerOpen}},
    $:id=>doc.byId(id),entries:()=>views.messages.has('root')?[{dataset:{id:'root'}}]:[],
    reveal:(_entry,opts)=>calls.push(['reveal',opts]),opened:()=>card,
    releaseTopArrivals:()=>calls.push(['releaseTopArrivals']),anchorHold:null,rememberListAnchor:()=>{},
    run:job=>Promise.resolve().then(job), closeTopicKnowledge:()=>{},
    draftWarnings:new DraftWarnings(doc, {instance_id:'i',actor_id:'fixture'}, {blocked:()=>true}),
    openSource:async (ref,opener,act,mode)=>{calls.push(['openSource',copy(ref),mode]); scope.reader.dialog.open=true;},
    openingId:null,supersededOpening:()=>false,
    notebookReturning:()=>false,notebookSheetOf:()=>({resume:()=>calls.push(['resume'])}),
    paintConversationPage:()=>calls.push(['conversation']),
    api:{view:async(name,args,options)=>{calls.push(['read',name,copy(args),options]);
      if(name==='topic')return {instance_id:'i',topic:{id:args.topic_id,workspace_id:'w1'}};
      if(name==='source')return {instance_id:'i',source_ref:{kind:'message',id:'root'},topic_id:'t',seq:4};
      if(name==='topic_messages')return {instance_id:'i',items:[item],next_cursor:4,relevant_versions:{topic:1}};
      throw Error(name);
    }},bootstrap:{instance_id:'i'},
    topicNavigation:{serial:0,cancelPending(){this.serial++;},openTarget:async value=>{calls.push(['navigate',copy(value)]);return true;}},
    showLine:()=>{},shell:{route:()=>({kind:'topic',id:'t'}),leave:href=>calls.push(['leave',href]),stayed:()=>calls.push(['stayed'])},stayedWhy:error=>{throw error;}
  };
  // This route fixture models one loaded card. Supply that projection to the
  // real landing resolver; full-app 891 cases cover hidden structural roots.
  scope.stackFeed=Object.create(StackFeed.prototype);
  Object.defineProperty(scope.stackFeed,'state',{get:()=>({stacks:views.messages.has('root')?[{head:views.messages.get('root'),replies:[]}]:[]})});
  scope.stackFeed.entryFor=id=>scope.entries().find(entry=>entry.dataset.id===id)??null;
  const context=vm.createContext(scope);
  vm.runInContext(between('function coveredLanding(', 'function dossierSection('), context);
  vm.runInContext(between('function revealLanding(','// A message a link on the page names'),context);
  vm.runInContext(between('async function openDestination(', '// Why the page stayed,'),context);
  return {scope,calls,card,views,doc,presentation,open:route=>context.openDestination(route,'fixture'),
    initial:async (route, { beforeRecovery = () => {} } = {})=>{
      scope.route = route;
      scope.topicId = route.id;
      scope.location = { href: routeHref(route), hash: '' };
      scope.shell.rename = (renamed, hash) => { scope.location.href = routeHref(renamed) + hash; };
      // Observe the actual startup branch, including asynchronous work queued by run().
      const queued=[];scope.run=job=>{const promise=Promise.resolve().then(job);queued.push(promise);return promise;};
      Object.assign(scope, { beforeRecovery, noteRead: () => {}, recordOpening: () => {}, openTiming: null,
        attention: { refresh: () => calls.push(['attention']) }, inline: { field: null }, writeTopicOnArrival: () => {} });
      const anchors = between("  const anchored = route.kind === 'topic'", "  if (route.kind === 'conversation')");
      const notice = between('  const linkedFeed = openingMessageLink', '  if (dossierPaging) admitDossierPage');
      const arrival = between('  const finishDossierArrival = () => {', '  if (openingMessageLink || !holdCardReplyRestores) finishWritingArrival();');
      await vm.runInContext(`(async () => {
        const arrivalNavigation = landingSerial;
        let finishWritingArrival;
        const pickTopicAgents = false;
        const linkedWriting = shell.handles?.draftOpening && route.message ? async () => true : null;
        ${anchors}
        let arrivingMessage = openingMessageLink;
        ${notice}${arrival}
        beforeRecovery(() => { landingSerial++; });
        finishWritingArrival();
      })()`, context);
      await Promise.all(queued);
    }};
}

test('854 cross-topic landing resumes the kept Notebook after landing, not in a Reader',async()=>{
  const f=app();f.scope.notebookReturning=()=>true;
  await f.initial(target('t'));
  assert.ok(f.calls.findIndex(call=>call[0]==='resume')>f.calls.findIndex(call=>call[0]==='reveal'));
  assert.equal(f.calls.filter(call=>call[0]==='openSource').length,0);
});

test('780 outline emits landing intent for pointer/Return/tap path and native href fallback',()=>{
  const doc=miniDocument(),calls=[],subject=Object.create(OutlineDossiers.prototype);
  subject.outline={doc,open:value=>calls.push(value)};
  const state={id:'t',links:new Map(),box:doc.createElement('div'),loaded:true,next:null,stars:[{dossier:{id:'root',name:'Dossier'}}]};
  subject.paint(state);
  const link=state.links.get('root');let prevented=false;
  link.onclick({button:0,preventDefault(){prevented=true;}});
  const dossier = { ...target(), land: 'dossier' };
  assert.equal(prevented,true);assert.deepEqual(calls,[dossier]);
  // The fallback destination now lives on the row for Open in new tab (1663).
  assert.equal(link.getAttribute('href'), null);
  assert.deepEqual(parseRoute(new URL(link.dataset.href,'https://fixture/')),dossier);
});

test('a starred dossier has a scoped landing and keeps the separate topic paging runs', async () => {
  const f = app(), read = f.scope.api.view;
  f.views.messagesPage({ instance_id: 'i', items: [{ id: 'latest', topic_id: 't', seq: 80, body: 'Other dossier', author_id: 'agent' }],
    next_cursor: 80, relevant_versions: { topic: 1 } }, { initial: true });
  f.scope.api.view = async (name, args, options) => {
    if (!args.dossier_id) return read(name, args, options);
    f.calls.push(['read', name, copy(args), options]);
    const item = (id, seq) => ({ id, topic_id: 't', seq, body: id, author_id: 'agent',
      stack_position: { root_id: 'root', at: { messages: 48, acts: 1 } } });
    return { instance_id: 'i', items: [item('root', 10), item('reply', 48)], next_cursor: null, relevant_versions: { topic: 1 } };
  };
  await f.open({ ...target(), land: 'dossier' });
  assert.deepEqual(f.calls.filter(call => call[0] === 'read').map(call => call.slice(1, 3)),
    [['topic_messages', { topic_id: 't', dossier_id: 'root', exchange_layout: true, limit: 30 }]]);
  assert.equal(f.views.olderCursor, 80);
  assert.equal(f.views.newest, 80);
  assert.notEqual(f.views.runOf('root'), f.views.runOf('reply'));
  assert.equal(f.doc.activeElement, f.card);
});

test('1723 a dossier link focuses its visible cover Ask without expanding the hidden source', async () => {
  const f = app(), ask = f.doc.createElement('div');
  const read = f.scope.api.view;
  f.scope.api.view = async (...args) => {
    const page = await read(...args);
    if (args[1].dossier_id) page.items[0].stack_position = { root_id: 'root', at: { messages: 4, acts: 1 } };
    return page;
  };
  f.scope.CSS = { escape: id => id };
  f.scope.feedMessages = () => f.views.messages;
  f.scope.lightWaitingCard = target => assert.equal(target, ask);
  f.card.hidden = true;
  f.card.closest = selector => {
    assert.equal(selector, '.reply-stack');
    return { querySelector: query => query === '.dossier-cover [data-question-source="root"]' ? ask : null };
  };
  ask.getClientRects = () => [{}];
  ask.scrollIntoView = () => f.calls.push(['scrollAsk']);
  await f.open({ ...target(), land: 'dossier' });
  assert.equal(f.doc.activeElement, ask);
  assert.equal(f.calls.filter(([name]) => name === 'scrollAsk').length, 1);
  assert.equal(f.calls.some(([name]) => name === 'reveal' || name === 'openSource'), false);
});

test('a starred dossier retains its root and newest replies at the history run limit', async () => {
  const f = app();
  f.views.windowOptions = () => ({ pins: [...f.scope.windowTargets, 'latest'], maxRuns: 8 });
  f.views.messagesPage({ instance_id: 'i', items: [{ id: 'latest', topic_id: 't', seq: 120, body: 'Other dossier', author_id: 'agent' }],
    next_cursor: 120, relevant_versions: { topic: 1 } }, { initial: true });
  const item = (id, seq) => ({ id, topic_id: 't', seq, body: id, author_id: 'agent',
    ...(id === 'root' ? {} : { reply_to: 'root' }),
    stack_position: { root_id: 'root', at: { messages: 91, acts: 1 } } });
  const replies = Array.from({ length: 8 }, (_, index) => item('reply-' + (index + 1), (index + 2) * 10));
  f.scope.api.view = async () => ({
    instance_id: 'i', items: [item('root', 10), ...replies, item('newest-reply', 91)],
    next_cursor: null, relevant_versions: { topic: 1 }
  });

  await f.open({ ...target(), land: 'dossier' });

  assert.deepEqual([...f.views.messages.keys()],
    ['latest', 'root', 'reply-3', 'reply-4', 'reply-5', 'reply-6', 'reply-7', 'reply-8', 'newest-reply']);
  assert.equal(f.views.runOf('reply-8'), f.views.runOf('newest-reply'));
  assert.notEqual(f.views.runOf('reply-7'), f.views.runOf('reply-8'));
  assert.equal(new Set(f.views.runs.values()).size, 8);
  assert.equal(f.views.olderCursor, 120);
  assert.equal(f.views.newest, 120);
  assert.equal(f.doc.activeElement, f.card);
});

test('780 landing route survives serialization, exact guard preservation and late guard refusal',async()=>{
  const destination=target('other');assert.doesNotThrow(()=>routeKey(destination));
  assert.deepEqual(parseRoute(new URL(routeHref(destination),'https://fixture/')),destination);
  assert.notEqual(routeKey(destination),routeKey({kind:'topic',id:'other',message:'root'}));
  const editor={key:'draft',localVersion:1,ackVersion:0,dirty:true,submissions:[],draft:{body:'Exact writing',attachments:[]}};
  const owner={editor},kept=[],moves=[];
  const registry={inline:null,current:null,sessions:new Map([['draft',owner]]),disposed:false,
    flush:async e=>{e.dirty=false;e.ackVersion=1;return {recorded:true,status:'committed'};},
    keepEditorsLocal:async editors=>kept.push(...editors)};
  const nav=new TopicNavigation({registry,current:{kind:'topic',id:'t'},navigateTarget:(to,still)=>moves.push({to,still})});
  assert.equal(await nav.openTarget(destination),true);
  assert.deepEqual(moves[0].to,destination);assert.equal(moves[0].still(),true);
  assert.deepEqual(kept,[editor]);assert.equal(editor.draft.body,'Exact writing');
  editor.localVersion++;assert.throws(()=>moves[0].still(),/writing|saved/i);
  registry.flush=async()=>{throw Error('save refused');};editor.dirty=true;
  await assert.rejects(nav.openTarget(destination),/saved/i);assert.equal(moves.length,1);
  assert.equal(editor.draft.body,'Exact writing');
});

test('780 rejects malformed landing routes and preserves ordinary message routes',()=>{
  const ordinary={kind:'topic',id:'t',message:'root'};
  assert.deepEqual(parseRoute(new URL(routeHref(ordinary),'https://fixture/')),ordinary);
  for(const route of [{kind:'topic',id:'t',land:'only'},{...target(),land:'yes'},{...target(),at:'unread'},
    {kind:'workspace',id:'w',land:'only'},{...target(),land:'only'}]) assert.throws(()=>routeKey(route),/incomplete|ambiguous/);
});

for(const loaded of [true,false]) test(`780 same-topic ${loaded?'loaded':'unloaded'} lands full, scrolls/selects, opens nothing`,async()=>{
  const f=app({loaded});
  f.scope.closeTopicKnowledge=()=>f.calls.push(['closeKnowledge']);
  await f.open(target());
  const closeAt = f.calls.findIndex(call=>call[0]==='closeKnowledge');
  assert.ok(closeAt >= 0 && closeAt < f.calls.findIndex(call=>call[0]==='reveal'));
  assert.equal(f.scope.reader.dialog.open,false);
  assert.equal(f.calls.some(c=>c[0]==='openSource'),false);
  assert.equal(f.doc.activeElement,f.card);
  assert.deepEqual(f.calls.filter(c=>c[0]==='reveal').map(c=>copy(c[1])),[{full:true, landing:true}]);
  assert.equal(f.calls.filter(c=>c[0]==='scroll').length,1);
  if(!loaded){assert.ok(f.views.messages.has('root'));const reads=f.calls.filter(c=>c[0]==='read');
    assert.deepEqual(reads.map(c=>c[1]),['source','topic_messages']);
    assert.equal(reads[1][2].limit,30);assert.equal(reads[1][2].cursor,5);}
});

test('1831 an initial link uses its position once and checks the source again if bootstrap is newer',async()=>{
  for(const commit of [4,5]){
    const f=app();
    let snapshots=0;
    f.scope.openingId='t';
    f.scope.bootstrap.transport={live:{seq:5}};
    f.scope.preparedOpening={snapshot:async bootstrap=>{
      assert.equal(bootstrap,f.scope.bootstrap);
      snapshots++;
      return {commit,landing:{instance_id:'i',source_ref:{kind:'message',id:'root'},topic_id:'t',seq:4}};
    }};
    await f.initial(target());
    assert.equal(snapshots,1);
    const reads=f.calls.filter(c=>c[0]==='read').map(c=>c[1]);
    assert.deepEqual(reads,commit<5?['source','topic_messages']:['topic_messages']);
    assert.equal(f.doc.activeElement,f.card);
    assert.equal(f.scope.reader.dialog.open,false);
  }
});

test('780 cross-topic initial anchor retains landing intent after URL consumption and opens no Reader',async()=>{
  const f=app();await f.initial(target());
  assert.equal(f.scope.reader.dialog.open,false);assert.equal(f.doc.activeElement,f.card);
  assert.equal(f.calls.some(c=>c[0]==='openSource'),false);
  assert.deepEqual(copy(f.calls.find(c=>c[0]==='reveal')?.[1]),{full:true, landing:true});
});

for(const initial of [false,true]) test(`780 ordinary ${initial?'initial':'same-topic'} message still opens Reader`,async()=>{
  const f=app();const route={kind:'topic',id:'t',message:'root'};
  await (initial?f.initial(route):f.open(route));
  assert.equal(f.scope.reader.dialog.open,true);assert.equal(f.calls.filter(c=>c[0]==='openSource').length,1);
});

test('1864 initial Reader opens a private Note only for the matching Open draft destination', async () => {
  for (const [key, expected] of [['saved-note', 'note'], ['other', 'reply'], [undefined, 'reply']]) {
    const f = app();
    const editor = { key: 'saved-note', dirty: true, context: {
      topicId: 't', kind: 'note', sourceRef: { kind: 'message', id: 'root' },
    } };
    f.scope.draftWarnings.update({ editor, unsettledSave: () => ({ error: { code: 'CONNECTION_UNKNOWN' } }) }, () => 'Lamps');
    if (key) f.scope.shell.handles = { draftOpening: f.scope.draftWarnings.drafts.get(key) ?? { key } };
    await f.initial({ kind: 'topic', id: 't', message: 'root' });
    assert.deepEqual(f.calls.filter(([name]) => name === 'openSource'),
      [['openSource', { kind: 'message', id: 'root' }, expected]]);
  }
});

for (const [label, sourceRef, kind, topicId] of [
  ['pinned Notebook Note', { kind: 'memory', id: 'page', revision: 1 }, 'note', 't'],
  ['Conversation reply', { kind: 'message', id: 'root' }, 'reply', 'discussion'],
]) {
  test('1864 Open draft returns to the ' + label + ' after switching topics', async () => {
    const f = app(), { scope } = f;
    vm.runInContext(between('async function openDraft(', 'function changed(editor)'), scope);
    const editor = { key: 'kept', dirty: true, sourceRef, context: { kind, topicId,
      sourceRef: sourceRef.kind === 'memory' ? { ...sourceRef, revision: 2 } : sourceRef } };
    scope.draftWarnings.update({ editor, unsettledSave: () => ({ error: { code: 'CONNECTION_UNKNOWN' } }) },
      () => 'Lamps', 't');
    const draft = scope.draftWarnings.drafts.get(editor.key), opened = [];
    scope.openSource = (ref, opener, act, mode, card, options) => {
      opened.push([copy(ref), mode, options?.replyTopicId]);
    };
    let move;
    scope.topic = { id: 'away' };
    scope.openDestination = (route, title, opener, query, options) => { move = { route: copy(route), options }; };
    await scope.openDraft(draft, f.card);
    assert.deepEqual(opened, []);
    scope.topic = { id: 't', workspace_id: 'w1' };
    scope.shell.handles = move.options;
    await f.initial(move.route, { beforeRecovery: supersede => supersede() });
    assert.deepEqual(opened, []);
    await f.initial(move.route);
    assert.deepEqual(opened, [[sourceRef, kind, topicId]]);
    assert.deepEqual(move.route, { kind: 'topic', id: 't',
      ...(sourceRef.kind === 'message' ? { message: 'root' } : {}) });
    assert.equal(move.options.draftOpening, draft);
    await scope.openDraft(draft, f.card);
    assert.deepEqual(opened, [[sourceRef, kind, topicId], [sourceRef, kind, topicId]]);
  });
}

for (const moving of [true, false]) {
  test('1864 delayed Conversation editor respects a later drawn dossier selection, switching topics = ' + moving, async () => {
    for (const supersede of [false, true]) {
      const f = app({ loaded: true }), { scope } = f, gate = deferred();
      const sourceRef = { kind: 'message', id: 'original' };
      const editor = { key: 'kept', dirty: true, context: { kind: 'reply', topicId: 'discussion', sourceRef } };
      scope.draftWarnings.update({ editor, unsettledSave: () => ({ error: { code: 'CONNECTION_UNKNOWN' } }) },
        () => 'Conversation', 't');
      const draft = scope.draftWarnings.drafts.get(editor.key);
      scope.shell.handles = { draftOpening: draft };
      // Keep the real startup, Reader, registry and same-topic landing paths. Delay only
      // the editor response, after the source and the topic's own writing have arrived.
      vm.runInContext(between('async function openDraft(', 'function changed(editor)'), scope);
      vm.runInContext(between('async function openSource(', '// Synchronous repaint owners'), scope);
      const reads = [], presented = [], errors = [];
      Object.assign(scope, {
        opening: 0, holdCardReplyRestores: false, clearVisitNew() {}, authorityReviewPending: () => false,
        status(value) { if (value) errors.push(value); },
        marks: { open: (registry, ref, options) => EditorRegistry.prototype.open.call(registry, ref, options) },
        drawnStarredRoot: id => id === 'root' && f.views.messages.has(id),
      });
      Object.assign(scope.reader, { showAdmittedSource() {}, paintOffer() {} });
      scope.bootstrap.actor = 'fixture';
      scope.api.view = async (name, args) => {
        if (name === 'source') return { instance_id: 'i', source_ref: sourceRef, topic_id: 't' };
        if (name !== 'editor_state') throw Error(name);
        reads.push([copy(args.source_ref), args.topic_id]);
        await gate.promise;
        return { source_available: true, destination_available: true, submissions: [] };
      };
      Object.assign(scope.registry, {
        api: scope.api, bootstrap: scope.bootstrap, runtime: { current: {} },
        activity() {}, keepBeforeStep() {}, setPending() {}, validateState() {}, isCurrent: () => false,
        register: async context => ({ context, read() {} }),
        present(p) { presented.push([p.mode, p.editors.reply.context.topicId]); },
      });
      const pending = moving ? f.initial({ kind: 'topic', id: 't', message: sourceRef.id }) : scope.openDraft(draft, f.card);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(errors, []);
      assert.deepEqual(reads, [[sourceRef, 'discussion']]);
      assert.deepEqual(presented, []);
      if (supersede) {
        await f.open({ ...target(), land: 'dossier', drawnStarredDossier: () => true });
        assert.equal(f.doc.activeElement, f.card);
      }
      gate.resolve();
      await pending;
      assert.deepEqual(errors, []);
      assert.deepEqual(presented, supersede ? [] : [['reply', 'discussion']]);
      if (supersede) assert.equal(f.doc.activeElement, f.card);
    }
  });
}

test('1859 a linked Reader waits for paint and rechecks the intended visit before reading the message', async () => {
  for (const outcome of ['painted', 'cancelled', 'superseded']) {
    const f = app(), paint = deferred();
    f.scope.openingBackground = { waiting: paint.promise };
    let supersede;
    const arrived = f.initial({ kind: 'topic', id: 't', message: 'root' }, {
      beforeRecovery: choose => { supersede = choose; },
    });
    await new Promise(resolve => setImmediate(resolve));
    const opened = () => f.calls.filter(call => call[0] === 'openSource').length;
    assert.equal(opened(), 0);
    if (outcome === 'superseded') supersede();
    paint.resolve(outcome !== 'cancelled');
    await arrived;
    assert.equal(opened(), outcome === 'painted' ? 1 : 0, outcome);
  }
});

test('1406 a new destination clears the old dossier arrival during writing recovery', async () => {
  const f = app();
  const arrivals = [];
  f.scope.openDossiers = { finishAddress: () => arrivals.push('release') };
  await f.initial({ kind: 'topic', id: 't', message: 'root' }, {
    beforeRecovery: chooseNewDestination => {
      f.scope.singleDossier = { arriving: () => true, notify() { arrivals.push(this.arriving); } };
      chooseNewDestination();
    },
  });
  assert.deepEqual(arrivals, ['release', null]);
  assert.equal(f.calls.some(call => call[0] === 'openSource'), false);
});

test('446 a superseded linked message clears its opening notice when writing recovers', async () => {
  const f = app();
  f.scope.bootstrap.person = true;
  await f.initial({ kind: 'topic', id: 't', message: 'root' }, {
    beforeRecovery: chooseNewDestination => {
      assert.equal(f.doc.byId('messages').dataset.openingLink, 'true');
      chooseNewDestination();
    },
  });
  assert.equal(f.calls.some(call => call[0] === 'openSource'), false);
  assert.equal(f.doc.byId('messages').dataset.openingLink, undefined);
  assert.equal(f.doc.byId('linked-message-opening').hidden, true);
  const reload = parseRoute(new URL(f.scope.location.href, 'https://fixture/'));
  assert.deepEqual(copy(reload), { kind: 'topic', id: 't' }, 'reloading the topic no longer opens the superseded message');
});

test('780 existing same-topic Reader keeps exact source and writing with no extra open or close',async()=>{
  const f=app({readerOpen:true});await f.open(target());
  assert.equal(f.scope.registry.current,f.presentation);assert.equal(f.presentation.writing,'exact unsaved words');
  assert.equal(f.scope.reader.dialog.open,true);assert.equal(f.calls.some(c=>c[0]==='openSource'),false);
});

for(const change of ['retired','access','unavailable','newer destination']) test(`780 unloaded landing ignores late result after ${change}`,async()=>{
  const f=app(),gate=deferred(),read=f.scope.api.view;
  f.scope.api.view=async(...args)=>{if(args[0]==='source')await gate.promise;return read(...args);};
  const pending=f.open(target());await new Promise(resolve=>setImmediate(resolve));
  if(change==='retired')f.scope.retired=new Map();
  if(change==='access')f.scope.listAccessEpoch++;
  if(change==='unavailable')f.scope.topicUnavailable=true;
  if(change==='newer destination')await f.open({kind:'topic',id:'elsewhere'});
  gate.resolve();await pending;
  assert.equal(f.doc.activeElement,null);assert.equal(f.calls.some(c=>c[0]==='openSource'),false);
  assert.equal(f.calls.filter(c=>c[0]==='read'&&c[1]==='topic_messages').length,0);
});

for(const bad of ['topic','message','instance']) test(`780 unloaded source refuses mismatched ${bad}`,async()=>{
  const f=app(),read=f.scope.api.view;
  f.scope.api.view=async(...args)=>{const result=await read(...args);if(args[0]==='source'){
    if(bad==='topic')result.topic_id='elsewhere';if(bad==='message')result.source_ref.id='wrong';if(bad==='instance')result.instance_id='wrong';}return result;};
  await assert.rejects(f.open(target()));assert.equal(f.doc.activeElement,null);assert.equal(f.scope.reader.dialog.open,false);
});

test('780 landing route cancelled by a newer current-topic choice keeps draft and never navigates',async()=>{
  const gate=deferred(),moves=[],editor={key:'d',localVersion:1,ackVersion:1,dirty:false,submissions:[],draft:{body:'Kept exact words',attachments:[]}};
  const registry={sessions:new Map([['d',{editor}]]),keepEditorsLocal:async()=>gate.promise};
  const nav=new TopicNavigation({registry,current:{kind:'topic',id:'t'},navigateTarget:to=>moves.push(to)});
  const pending=nav.openTarget(target('other'));await new Promise(resolve=>setImmediate(resolve));
  assert.equal(await nav.openTarget({kind:'topic',id:'t'}),false);gate.resolve();
  assert.equal(await pending,false);assert.deepEqual(moves,[]);assert.equal(editor.draft.body,'Kept exact words');
});

test('780 app passes cross-topic landing route to its existing departure guard',async()=>{
  const f=app();await f.open(target('other'));
  assert.deepEqual(copy(f.calls.find(c=>c[0]==='navigate')?.[1]),target('other'));
  assert.equal(f.calls.some(c=>c[0]==='openSource'),false);
});

test('780 anchored fetch preserves newest page and paging frontier',async()=>{
  const f=app();
  f.views.messagesPage({instance_id:'i',items:[{id:'new',seq:40,topic_id:'t',body:'New',author_id:'fixture'}],next_cursor:40,relevant_versions:{topic:1}},{initial:true});
  await f.open(target());
  assert.equal(f.views.olderCursor,40);assert.equal(f.views.newest,40);
  assert.notEqual(f.views.runOf('root'),f.views.runOf('new'));
});

for(const change of ['access','generation','newer destination']) test(`780 page answer after ${change} cannot merge or select`,async()=>{
  const f=app(),entered=deferred(),release=deferred(),read=f.scope.api.view;
  f.scope.api.view=async(...args)=>{if(args[0]==='topic_messages'){entered.resolve();await release.promise;}return read(...args);};
  const pending=f.open(target());await entered.promise;
  if(change==='access')f.scope.listAccessEpoch++;
  if(change==='generation')f.scope.registry.generation++;
  if(change==='newer destination')await f.open({kind:'topic',id:'elsewhere'});
  release.resolve();await pending;
  assert.equal(f.views.messages.has('root'),false);assert.equal(f.doc.activeElement,null);
  assert.equal(f.calls.filter(c=>c[0]==='release').length,1);
});
