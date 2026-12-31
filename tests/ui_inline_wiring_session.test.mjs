// Page startup, live updates, navigation and recovery of saved work.
import * as uploadState931 from '../web/upload-state.mjs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { Editor } from '../web/editor.mjs';
import { RecoveryJournal } from '../web/journal.mjs';
import { Live } from '../web/live.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { RecoveryCleanup } from '../web/cleanup.mjs';
import { revealSelection } from '../web/reveal.mjs';
import { AGENT_PALETTE } from '../web/author-colors.mjs';
import { EditorRegistry } from '../web/app-session.mjs';
import { SessionRenewal } from '../web/session-renewal.mjs';
import { phoneCheck } from '../web/phone-check.mjs';
import { Api as RealApi, AttemptError, Deadline, notAnswering, unreached } from '../web/api.mjs';
import * as apiExports from '../web/api.mjs';
import { loadPageScope } from './fixtures/page_scope.mjs';
import {
  afterFixture, commit, defer, drain, entryIn, fixture, mountOutcomeOutline, outcomeCardTitles,
  outcomeCards, pressFileTile, stream, test, walk, webSource,
} from './ui_inline_wiring.mjs';

test('2138 page scope resolves a relative entry against its importing module', () => {
  const modules = {
    'app.mjs': "import { entry } from './dir/shell.mjs';",
    'dir/shell.mjs': "export const entry = import.meta.resolve('./app.mjs') + '#place=2';",
  };
  const scope = vm.createContext({});
  loadPageScope(scope, 'app.mjs', file => modules[file]);
  assert.equal(scope.entry, 'https://fixture/dir/app.mjs#place=2');
});

test('1810 page scope preserves local exports of imported bindings across aliases', () => {
  const modules = {
    'app.mjs': "import { check as allowed } from './controls.mjs';",
    'controls.mjs': "import { eligible } from './state.mjs';\nexport { eligible as check };",
    'state.mjs': 'export const eligible = value => value === 1;',
  };
  const scope = vm.createContext({});
  loadPageScope(scope, 'app.mjs', file => modules[file]);
  assert.equal(scope.allowed, scope.__pageModules['state.mjs'].eligible);
  assert.equal(scope.allowed(1), true);
  assert.equal(scope.allowed(2), false);
});

for (const [kind, query, workspace] of [['root', '/', null], ['workspace', '/?workspace=w1', 'w1']]) {
  test(`901 actual ${kind} initializer supplies shell handles and routes through the shared move callback`, async () => {
    const f = fixture('https://fixture' + query);
    const view = f.api.view;
    f.api.view = (name, args) => name === 'workspace' ? Promise.resolve({ instance_id: 'fixture', workspace: { id: 'w1', title: 'Workspace' } }) : view(name, args);
    f.runObservation(`globalThis.moves901 = []; shell.go = (target, still) => {
      moves901.push({ target, safe: still() }); return true;
    };`);
    await f.initialize(); await drain();
    assert.equal(f.runObservation('shell.handles?.workspaceId'), workspace);
    assert.equal(f.runObservation('shell.handles?.route.kind'), kind);
    assert.equal(f.get('rail').hidden, kind === 'root', 'the existing root/outcome presentation is kept');
    await f.runObservation("openDestination({ kind: 'topic', id: 't2' }, 'Next')");
    assert.deepEqual(JSON.parse(f.runObservation('JSON.stringify(moves901)')), [{ target: { kind: 'topic', id: 't2' }, safe: true }]);
    assert.equal(f.events.some(([event]) => event === 'navigate' || event === 'reload'), false);
    f.runObservation('shell.go = () => false');
    await f.runObservation("openDestination({ kind: 'pipeline', id: 'w1' }, 'Pipeline')");
    assert.deepEqual(f.events.filter(([event]) => event === 'navigate'), [['navigate', '?pipeline=w1']], 'unsupported moves retain the shared document-load fallback');
  });
}

test('876 inline fixture selects exact descendant data values and walks past text children', () => {
  const f = fixture(), host = f.document.createElement('div'), nested = f.document.createElement('div');
  const buttons = ['reply', 'aside', 'menu', ''].map(tool => Object.assign(f.document.createElement('button'), { dataset: { tool } }));
  const absent = f.document.createElement('button');
  host.append('before', buttons[0], nested); nested.append('between', ...buttons.slice(1), absent);
  assert.equal(walk(host).length, 6, 'text children do not become element descendants');
  assert.deepEqual(walk(host).map(node => node === nested ? 'nested' : buttons.indexOf(node)), [0, 'nested', 1, 2, 3, -1]);
  for (const [index, tool] of ['reply', 'aside', 'menu', ''].entries()) {
    for (const selector of [`[data-tool="${tool}"]`, `[data-tool='${tool}']`, ...(tool ? [`[data-tool=${tool}]`] : [])]) {
      assert.equal(host.querySelector(selector) === buttons[index], true, `${selector} finds its actual descendant`);
      assert.equal(host.querySelectorAll(selector).length, 1, `${selector} matches exactly one value`);
    }
  }
  assert.equal(nested.querySelector('[data-tool=reply]'), null, 'lookup stays inside its host');
  assert.equal(host.querySelector('[data-tool=missing]'), null, 'a missing value creates no fake global-id node');
  assert.equal(host.querySelectorAll('[data-tool]').length, 4, 'presence includes empty and excludes absent');
  assert.equal(host.querySelector(':scope > [data-tool=menu]'), null, 'direct-child scope excludes nested tools');
  assert.equal(host.querySelector(':scope > div > [data-tool=menu]') === buttons[2], true);
});

test('the inline fixture reveals an offscreen card through real window and scroller geometry', () => {
  const geometryTolerance = .5;
  for (const scroller of [false, true]) {
    const f = fixture(), host = f.get('messages'), card = f.document.createElement('article');
    const panes = f.runObservation("__pageModules['pane-keys.mjs']");
    assert.equal(typeof panes.visibleInViewport, 'function');
    assert.equal(f.runObservation('visibleInViewport'), panes.visibleInViewport);
    assert.equal(Object.hasOwn(panes, 'returnShown'), false);
    host.append(card); card.box = { top: 950, bottom: 990, height: 40 };
    host.box = { top: 0, bottom: 600, height: 600 };
    const area = scroller ? host : f.document.documentElement;
    area.style = { scrollPaddingTop: '20px', scrollPaddingBottom: '40px' };
    if (scroller) { host.style.overflowY = 'auto'; host.scrollHeight = 1200; }
    revealSelection(card); card.focus();
    assert.equal(f.document.activeElement, card, 'the actual reveal leaves its landing card focusable');
    const scrolls = f.events.filter(event => event[0] === 'scroll');
    assert.equal(scrolls.length, 1);
    assert.equal(scrolls[0][1], scroller ? 'messages' : 'window');
    assert.equal(scrolls[0][2].behavior, 'instant');
    assert.ok(Math.abs(card.getBoundingClientRect().bottom - 506) <= geometryTolerance, `the padded viewport reveals the card with its buffer within ${geometryTolerance}px`);
  }
});

test('inline Ctrl-W uses the shared writing input path and preserves readonly writing', () => {
  const f=fixture(), field=f.get('inline-writing-body');
  f.editor.edit=patch=>Object.assign(f.editor.draft,patch);
  field.ownerDocument={execCommand:(command,_ui,text)=>{
    field.value=field.value.slice(0,field.selectionStart)+(command==='delete'?'':text)+field.value.slice(field.selectionEnd);
    field.handlers.input();return true;
  }};
  field.value=f.editor.draft.body='First line\nkeep remove';field.setSelectionRange(field.value.length,field.value.length);
  const event={key:'w',ctrlKey:true,prevented:false,preventDefault(){this.prevented=true;}};
  field.handlers.keydown(event);
  assert.equal(event.prevented,true,'inline Ctrl-W must invoke the writing command');
  assert.equal(field.value,'First line\nkeep ');assert.equal(f.editor.draft.body,field.value);
  f.editor.adopting=true;const kept=f.editor.draft.body;
  field.value='unadmitted change';field.handlers.input();
  assert.equal(field.value,kept);assert.equal(f.editor.draft.body,kept);
});

test('outcome detail keeps transient choices, hides denied content, and recovers on the next commit', async () => {
  const f = fixture('https://fixture/?workspace=w1'), live = stream();
  mountOutcomeOutline(f);
  f.inject({ api:f.api, bootstrap:f.bootstrap }); f.useLive(live);
  let failure = null;
  f.api.view = async name => {
    if(name==='workspace') {
      if(failure) throw failure;
      return {instance_id:'fixture',workspace:{id:'w1',title:'Real outcome',purpose:'Purpose'}};
    }
    return {instance_id:'fixture',items:name==='workspace_topics'?[{...f.topic,activity_ms:1,list_position:1}]:[],next_cursor:null};
  };
  await f.initialize(); await drain();
  assert.equal(f.get('topic-title').textContent,'Real outcome');
  assert.equal(f.get('topics').hidden,true,'the retired page topic list is hidden');
  assert.deepEqual(outcomeCardTitles(f),['Fixture'],'the shared outline supplies the visible card');
  failure = Object.assign(Error('Temporarily offline'),{code:'DATABASE_BUSY'});
  await commit(live, 2);
  assert.equal(f.get('topic-navigation').hidden,false);
  assert.equal(f.get('topic-title').textContent,'Real outcome');
  assert.deepEqual(outcomeCardTitles(f),['Fixture'],'a transient failure preserves readable cards');
  failure = Object.assign(Error('Access denied'),{code:'FORBIDDEN'});
  await commit(live, 3);
  assert.equal(f.get('topic-navigation').hidden,true,'confirmed denial removes stale topic choices');
  assert.deepEqual(outcomeCards(f),[],'the outline publishes no cards while the outcome is denied');
  assert.equal(f.get('topic-title').textContent,'Outcome unavailable');
  assert.equal(f.get('topic-description').textContent,'');
  assert.equal(f.get('app-status').hidden,false);
  failure = null;await commit(live, 4);
  assert.equal(f.get('topic-navigation').hidden,false);
  assert.equal(f.get('topic-title').textContent,'Real outcome');
  assert.equal(f.get('app-status').hidden,true);
  assert.deepEqual(outcomeCardTitles(f),['Fixture'],'the recovered outline supplies the card again');
});

// Back from a refusal, the outcome's page comes back whole: its topics show
// once the commit's reads have painted what stands above them, so a topic does
// not move down under a pointer as each read lands.
test('an outcome page back from a refusal shows its topics only once what stands above them is painted again', async () => {
  const f = fixture('https://fixture/?workspace=w1'), live = stream();
  mountOutcomeOutline(f);
  f.inject({ api:f.api, bootstrap:f.bootstrap }); f.useLive(live);
  let denied = false;
  const held = new Map();
  let seq = 1, out = 0;
  f.api.view = async name => {
    out++;
    try {
      if (held.has(name)) await held.get(name).promise;
      if (name === 'workspace') {
        if (denied) throw Object.assign(Error('Access denied'), { code: 'FORBIDDEN' });
        return { instance_id: 'fixture', workspace: { id: 'w1', title: 'Real outcome', purpose: 'Purpose' } };
      }
      return { instance_id: 'fixture', items: name === 'workspace_topics' ? [{ ...f.topic, activity_ms: 1, list_position: 1 }] : [], next_cursor: null };
    } finally { out--; }
  };
  // Every read the commit made has landed but the held one, and the page has done with what they brought.
  const settled = async () => { do await drain(); while (out > held.size); await drain(); };
  await f.initialize();
  const shown = () => ({ topics: !f.get('topic-navigation').hidden, standing: !f.get('outcome-standing').hidden });
  assert.deepEqual(shown(), { topics: true, standing: true });
  // Each read above the topics in turn: where it stands, and the list other outcomes' questions are read from.
  for (const name of ['outcome_light', 'workspaces']) {
    denied = true; await commit(live, ++seq);
    assert.deepEqual(shown(), { topics: false, standing: false }, 'a refused outcome hides its topics and where it stands');
    denied = false; const gate = defer(); held.set(name, gate);
    await commit(live, ++seq); await settled();
    assert.equal(shown().topics, false, `the outcome is back but its ${name} read is still out, yet the topics show and would move down when it lands`);
    held.delete(name); gate.resolve(); await drain();
    assert.deepEqual(shown(), { topics: true, standing: true }, `once the ${name} read lands, the page is back whole`);
  }
});
test('a confirmed ordinary topic starts with a dossier page and retains its older cursor', async () => {
  const deferredRestores = [];
  const f = fixture(undefined, { performance, history: { state: null }, deferRestore: fn => deferredRestores.push(fn) });
  f.runObservation('window.requestIdleCallback = deferRestore');
  const read = f.api.view;
  f.topic.kind = 'topic';
  f.registry.initializeInline = async () => f.p;
  const cursor = [10, 2, 1], pages = [];
  f.views.messagesPage = (page, options) => { pages.push({ page, options }); return true; };
  f.api.view = async (name, args, options) => {
    if (name === 'topic') return { ...await read(name, args, options), summary: { latest_message_id: 'm3' } };
    if (name === 'topic_dossiers') {
      f.calls.push({ name, args });
      return { instance_id: 'fixture', topic_id: 't1', commit_seq: 4, counts: { open: 2, archived: 0 },
        items: [{ id: 'm3', seq: 3, stack_position: { root_id: 'm3' } }],
        dossiers: [{ root_id: 'm3', message_cursor: null }], next_cursor: cursor, newest_seq: 3, relevant_versions: { topic: 1 } };
    }
    return read(name, args, options);
  };
  await f.initialize();
  assert.deepEqual(JSON.parse(JSON.stringify(f.calls.filter(call => call.name === 'topic_dossiers'))),
    [{ name: 'topic_dossiers', args: { topic_id: 't1' } }]);
  assert.equal(f.calls.some(call => call.name === 'topic_messages'), false);
  assert.equal(pages.length, 1);
  assert.equal(pages[0].options.initial, true);
  assert.equal(pages[0].options.sparse, true);
  assert.equal(f.views.newest, 3);
  assert.equal(f.views.messageTarget, 'm3');
  assert.deepEqual(f.views.dossierPaging.cursor, cursor);
  assert.equal(deferredRestores.length, 1, 'optional window restore is deferred past the opening');
});
test('For you keeps the conversation card beneath it unread', () => {
  const f = fixture();
  const covered = f.runObservation(`
    topic.kind = 'conversation';
    messageWindows = null;
    const cardBox = { left: 450, right: 750, top: 350, bottom: 450, height: 100 };
    const card = { getBoundingClientRect: () => cardBox };
    const popup = { hidden: false, style: { zIndex: '1' }, getBoundingClientRect: () => cardBox };
    $('message-windows').querySelector = () => popup.hidden ? null : popup;
    const coveredByForYou = onScreen(card);
    popup.hidden = true;
    [coveredByForYou, onScreen(card)]
  `);
  assert.deepEqual(Array.from(covered), [false, true]);
});
test('inline startup failure disables ownerless input but paints lists, enables freshness and keeps one registry on a commit', async () => {
  const f = fixture(), live = stream(); f.registry.inline = null; f.useLive(live);
  f.registry.initializeInline = async () => { throw Object.assign(Error('Read deadline expired'), { code: 'READ_TIMEOUT' }); };
  await f.initialize();
  assert.deepEqual(f.paints, ['messages','memory']); assert.equal(f.get('body').dataset.ready, 'true');
  assert.ok(f.events.some(e => e[0] === 'freshness-enabled'));
  assert.equal(f.get('inline-composer').hidden, false); assert.equal(f.get('inline-writing-body').disabled, true);
  assert.match(f.get('inline-notice').textContent, /Read deadline/); assert.equal(f.registry.inline, null);
  assert.equal(f.get('inline-send').disabled, true); assert.equal(f.get('inline-retry').hidden, false);
  await commit(live, 2);
  assert.equal(f.events.filter(e => e[0] === 'registry').length, 1); assert.equal(f.events.filter(e => e[0] === 'journal').length, 1);
  assert.equal(f.calls.some(c => c.kind), false);
  f.registry.initializeInline = async () => { f.registry.inline = f.p; f.owners().inline.show(f.p); return f.p; };
  await f.get('inline-retry').onclick();
  assert.equal(f.get('inline-writing-body').disabled, false); assert.equal(f.get('inline-writing-body').value, 'kept');
  assert.equal(f.get('inline-retry').hidden, true);
  assert.equal(f.events.filter(e => e[0] === 'registry').length, 1); assert.equal(f.events.filter(e => e[0] === 'journal').length, 1);
});
test('the rail\'s reads begin before the primary composer is initialized, and a topic page reads no list of outcomes and no outcome Notebook',async()=>{
  const f=fixture(),order=[],read=f.api.view;
  f.api.view=async(name,args)=>{order.push(name==='memory_items'?name+':'+args.owner_scope?.kind:name);return read(name,args);};
  f.registry.initializeInline=async()=>{order.push('composer');f.registry.inline=f.p;return f.p;};
  await f.initialize();await new Promise(resolve=>setImmediate(resolve));
  assert.ok(order.includes('workspace_topics'));
  assert.ok(order.indexOf('workspace_topics')<order.indexOf('composer'));
  assert.equal(order.includes('workspaces'),false,'inside an outcome the rail shows only that outcome');
  // Item 464: the side rail lists no Notebook; the right rail reads the outcome's when it shows it (things-rail.mjs).
  assert.equal(order.includes('memory_items:workspace'),false,'the page reads no outcome Notebook for the side rail');
  assert.deepEqual(f.get('outcome-references-list').children,[],'and lists none');
});
test('a reconnected topic unlocks the feed after the composer recovers', async () => {
  const f = fixture();
  f.registry.inline = null;
  let attempts = 0;
  f.registry.initializeInline = async () => {
    if (!attempts++) throw new AttemptError('The first editor read could not reach Theseus');
    f.registry.inline = f.p;
    f.owners().inline.show(f.p);
    return f.p;
  };
  await f.initialize();
  assert.equal(f.get('messages').inert, true);
  assert.equal(f.get('inline-writing-body').disabled, true);
  apiExports.answered();
  await drain();
  assert.equal(attempts, 2);
  assert.equal(f.get('messages').inert, false);
  assert.equal(f.get('things').inert, false);
  assert.equal(f.get('messages').getAttribute('aria-busy'), null);
  assert.equal(f.get('inline-writing-body').value, 'kept');
});
test('a recheck replaces only the rechecked rows the page lists, at once, and only for an editor the registry still holds',async()=>{
  const f=fixture(),applied=[],validation=new Promise(()=>{});let holds=true;
  f.registry.initializeInline=async()=>{f.registry.inline=f.p;return f.p;};
  f.registry.recoveryCandidates=async()=>({items:[],nextCursor:null});
  f.registry.applyRecheck=(editor,ids,page)=>{applied.push([editor.key,ids,page.items.map(row=>row.id)]);return holds?validation:null;};
  await f.initialize();await new Promise(resolve=>setImmediate(resolve));
  const listeners=[...f.registry.cleanup.resumeListeners];assert.equal(listeners.length,1);
  const {candidates}=f.owners(),row=id=>({id,stamp:id});
  candidates.set(f.editor.key,{items:[row('a'),row('r2'),row('u2'),row('r3')],nextCursor:'c3'});
  // The patch lands inside the listener call, before the image validation that follows it settles.
  // r2 moved to m2 when another tab recovered it.
  listeners[0]({editor:f.editor},['r2','r3'],{items:[{...row('r3'),stamp:'released'},row('m2')],nextCursor:null});
  assert.deepEqual(applied,[['inline',['r2','r3'],['r3','m2']]]);
  assert.deepEqual(JSON.parse(JSON.stringify(candidates.get(f.editor.key))),{items:[row('a'),row('u2'),{...row('r3'),stamp:'released'},row('m2')],nextCursor:'c3'},
    'retired rows leave, rechecked rows are replaced, a moved copy is added, and other rows and the next page stay');
  holds=false;
  listeners[0]({editor:f.editor},['a'],{items:[],nextCursor:null});
  assert.equal(candidates.get(f.editor.key).items.length,4,'an editor the registry no longer holds is left as it is');
});
// The Reader's data-discovered says the showing's discovery has finished (app.mjs present). Choosing Reply or Note keeps the
// showing, so its discovery still counts; a discovery for a source no longer shown, or overtaken by showing it again, never marks it.
test('the Reader marks discovery finished for the source it shows, through a Reply or Note choice, and never for one it left',async()=>{
  const f=fixture(),asked=[];
  f.registry.recoveryCandidates=()=>{const d=defer();asked.push(d);return d.promise;};
  f.registry.neighbors=async()=>null;f.registry.activity=()=>{};
  Object.assign(f.reader,{show(){},paintMark(){}});
  const presentation=id=>({surface:'reader',source:{source_ref:{kind:'message',id},topic_id:'t1',seq:1},editors:{reply:f.editor},mode:'reply'});
  const shown=async p=>{f.registry.current=p;await f.present(p);};
  const mark=()=>f.get('reader').dataset.discovered;
  const first=presentation('m1');await shown(first);
  assert.equal(mark(),undefined,'not before its discovery finishes');
  f.reader.presentation=EditorRegistry.prototype.setMode.call(f.registry,'note');
  assert.notEqual(f.reader.presentation,first);assert.equal(f.reader.presentation.source,first.source);
  asked.shift().resolve({items:[],nextCursor:null});await drain();
  assert.equal(mark(),'true','a Reply or Note choice keeps the source, so its finished discovery marks it');
  const second=presentation('m2');await shown(second);
  assert.equal(mark(),undefined,'a newly shown source starts unmarked');
  const third=presentation('m3');await shown(third);
  asked.shift().resolve({items:[],nextCursor:null});await drain();
  assert.equal(mark(),undefined,'a discovery for a source no longer shown does not mark the one shown');
  asked.shift().resolve({items:[],nextCursor:null});await drain();
  assert.equal(mark(),'true');
  // The same source shown again: only its newer discovery marks it.
  await shown(third);
  assert.equal(mark(),undefined,'shown again, the source starts unmarked');
  await shown(third);
  asked.shift().resolve({items:[],nextCursor:null});await drain();
  assert.equal(mark(),undefined,'an overtaken discovery does not mark the source');
  asked.shift().resolve({items:[],nextCursor:null});await drain();
  assert.equal(mark(),'true');
});
test('the Reader marks discovery finished only when every editor\'s lookup has finished, a failed one included',async()=>{
  const f=fixture(),asked=new Map();
  f.registry.recoveryCandidates=editor=>{const d=defer();asked.set(editor.key,d);return d.promise;};
  f.registry.neighbors=async()=>null;f.registry.activity=()=>{};
  Object.assign(f.reader,{show(){},paintMark(){},notice(){}});
  const note={...f.editor,key:`${f.editor.key}-note`,kind:'note'};
  const p={surface:'reader',source:{source_ref:{kind:'message',id:'m1'},topic_id:'t1',seq:1},editors:{reply:f.editor,note},mode:'reply'};
  f.registry.current=p;await f.present(p);
  const mark=()=>f.get('reader').dataset.discovered;
  asked.get(f.editor.key).resolve({items:[],nextCursor:null});await drain();
  assert.equal(mark(),undefined,'the Reply lookup alone does not finish the showing\'s discovery');
  asked.get(note.key).reject(Error('journal read failed'));await drain();
  assert.equal(mark(),'true','the Note lookup failing still finishes it');
});
test('More versions adds its page to the listed copies, and a fresh discovery replaces them',async()=>{
  const f=fixture(),{candidates}=f.owners(),row=id=>({id,stamp:id}),asked=[];
  f.get('version-review').showModal=function(){this.open=true;};
  // As the registry does: a page from a cursor continues the list.
  f.registry.recoveryCandidates=async(editor,options,shown)=>{
    asked.push(options.cursor);
    const page=options.cursor==='c1'?{items:[row('b')],nextCursor:null}:{items:[row(options.cursor===null?'a':'c')],nextCursor:options.cursor===null?'c1':null};
    shown(page,Boolean(options.cursor));return page;
  };
  await f.showVersions(f.editor,f.get('opener'),f.p);
  assert.deepEqual(JSON.parse(JSON.stringify(candidates.get(f.editor.key))),{items:[row('a')],nextCursor:'c1'});
  const find=(element,text)=>element.textContent===text?element:element.children.map(child=>find(child,text)).find(Boolean);
  await find(f.get('review-content'),'More recovery actions').onclick();
  assert.deepEqual(asked,[null,'c1']);
  assert.deepEqual(JSON.parse(JSON.stringify(candidates.get(f.editor.key))),{items:[row('a'),row('b')],nextCursor:null},'the first page stays listed after More recovery actions');
  await f.discover(f.p,f.editor);
  assert.deepEqual(JSON.parse(JSON.stringify(candidates.get(f.editor.key))),{items:[row('c')],nextCursor:null},'a fresh discovery replaces the list');
});
test('a refused More versions page is reported in the review, keeps the list, and leaves More versions usable',async()=>{
  const f=fixture(),{candidates}=f.owners(),row=id=>({id,stamp:id});let refuse=true;
  f.get('version-review').showModal=function(){this.open=true;};
  f.registry.recoveryCandidates=async(editor,options,shown)=>{
    if(options.cursor&&refuse)throw Error('These saved versions changed. Try again.');
    const page=options.cursor?{items:[row('b')],nextCursor:null}:{items:[row('a')],nextCursor:'c1'};
    shown(page,Boolean(options.cursor));return page;
  };
  await f.showVersions(f.editor,f.get('opener'),f.p);
  f.get('review-retry').hidden=true;
  const find=(element,text)=>element.textContent===text?element:element.children.map(child=>find(child,text)).find(Boolean);
  const more=find(f.get('review-content'),'More recovery actions');
  await more.onclick();
  assert.equal(f.get('review-status').textContent,'These saved versions changed. Try again.');
  assert.equal(f.get('review-status').hidden,false);assert.equal(f.get('review-retry').hidden,false);
  assert.equal(more.disabled,false,'More recovery actions can be tried again');
  assert.ok(find(f.get('review-content'),'More recovery actions'),'the button stays in the list');
  assert.deepEqual(JSON.parse(JSON.stringify(candidates.get(f.editor.key))),{items:[row('a')],nextCursor:'c1'},'the listed copies are unchanged');
  refuse=false;await more.onclick();
  assert.equal(find(f.get('review-content'),'More recovery actions'),undefined,'a page with no further cursor removes the button');
  assert.deepEqual(JSON.parse(JSON.stringify(candidates.get(f.editor.key))),{items:[row('a'),row('b')],nextCursor:null});
});
test('a More versions page the registry applied is drawn even when its settle fails, and its button is spent',async()=>{
  const f=fixture(),{candidates}=f.owners(),asked=[],row=id=>({id,stamp:id,availability:'open-in-another-tab',uploadPresent:true});
  f.get('version-review').showModal=function(){this.open=true;};
  f.registry.recoveryCandidates=async(editor,options,shown)=>{
    asked.push(options.cursor);
    const page=options.cursor==='c1'?{items:[row('b')],nextCursor:'c2'}:{items:[row(options.cursor?'c':'a')],nextCursor:options.cursor?null:'c1'};
    shown(page,Boolean(options.cursor));
    if(options.cursor==='c1')throw Error('editor_state read failed');
    return page;
  };
  await f.showVersions(f.editor,f.get('opener'),f.p);
  f.get('review-retry').hidden=true;
  const all=(element,text)=>[...(element.textContent===text?[element]:[]),...element.children.flatMap(child=>all(child,text))];
  const first=all(f.get('review-content'),'More recovery actions')[0];
  await first.onclick();
  assert.equal(f.get('review-status').textContent,'editor_state read failed');assert.equal(f.get('review-retry').hidden,false);
  assert.equal(all(f.get('review-content'),'Kept in another tab').length,2,'the applied page is drawn');
  const more=all(f.get('review-content'),'More recovery actions');
  assert.equal(more.length,1,'the spent button is replaced by the next page\'s');assert.notEqual(more[0],first);
  await more[0].onclick();
  assert.deepEqual(asked,[null,'c1','c2'],'the next page continues from the applied page\'s cursor');
  assert.deepEqual(JSON.parse(JSON.stringify(candidates.get(f.editor.key))).items.map(item=>item.id),['a','b','c']);
});
test('a More versions page that fails after its review was replaced leaves the new review alone',async()=>{
  const f=fixture(),row=id=>({id,stamp:id,availability:'open-in-another-tab',uploadPresent:true});let fail;
  f.get('version-review').showModal=function(){this.open=true;};
  f.registry.recoveryCandidates=async(editor,options,shown)=>{
    if(options.cursor)return new Promise((_resolve,reject)=>{fail=reject;});
    const page={items:[row('a')],nextCursor:'c1'};shown(page,false);return page;
  };
  await f.showVersions(f.editor,f.get('opener'),f.p);
  const find=(element,text)=>element.textContent===text?element:element.children.map(child=>find(child,text)).find(Boolean);
  const pending=find(f.get('review-content'),'More recovery actions').onclick();
  await f.showVersions(f.editor,f.get('opener'),f.p);
  f.get('review-retry').hidden=true;
  fail(Error('old page failed'));await pending;
  assert.equal(f.get('review-status').textContent,'','the new review shows no error from the old one');
  assert.equal(f.get('review-retry').hidden,true);
});
// recovery.authority is set only once both the runtime and the saved version
// were read; whether the review then is ready or blocked, that read stands.
test('a runtime review shows the saved version it read, ready or blocked, and calls it unavailable only when unread',async()=>{
  const authority={authority_id:'a2',authority_epoch:'e2'},saved={id:'d1',revision:3,body:'Saved in the new runtime'};
  const all=(element,text)=>[...(element.textContent===text?[element]:[]),...element.children.flatMap(child=>all(child,text))];
  const unavailable='Saved version unavailable. Retry to read it; your writing is kept.';
  for (const [phase,read,remote,shown] of [['blocked',true,saved,saved.body],['ready',true,saved,saved.body],['ready',true,null,'No saved version here'],
      ['blocked',true,null,'No saved version here'],['parked',false,null,unavailable],['loading',false,null,unavailable],['error',false,null,unavailable]]) {
    const f=fixture();f.get('version-review').showModal=function(){this.open=true;};
    f.registry.recoveryCandidates=async()=>({items:[],nextCursor:null});
    f.editor.authorityRecovery={phase,authority:read?authority:null,remote,message:`Review ${phase}`};
    await f.showVersions(f.editor,f.get('opener'),f.p);
    assert.equal(all(f.get('review-content'),shown).length,1,`${phase} ${read?'read':'unread'} shows ${shown}`);
    if (shown!==unavailable) assert.equal(all(f.get('review-content'),unavailable).length,0,`${phase} after a read never says unavailable`);
  }
});
test('the first page of a review is drawn when the registry applied it and its settle then failed',async()=>{
  const f=fixture(),row=id=>({id,stamp:id,availability:'open-in-another-tab',uploadPresent:true});
  f.get('version-review').showModal=function(){this.open=true;};
  f.registry.recoveryCandidates=async(editor,options,shown)=>{shown({items:[row('a')],nextCursor:'c1'},false);throw Error('editor_state read failed');};
  await f.showVersions(f.editor,f.get('opener'),f.p);
  const all=(element,text)=>[...(element.textContent===text?[element]:[]),...element.children.flatMap(child=>all(child,text))];
  assert.equal(f.get('review-status').textContent,'editor_state read failed');
  assert.equal(all(f.get('review-content'),'Kept in another tab').length,1,'the applied page is drawn');
  assert.equal(all(f.get('review-content'),'More recovery actions').length,1,'with its More recovery actions');
  assert.equal(f.get('review-retry').hidden,false);
});
test('actual home wordmark, Outcomes and topic links preserve dirty writing before same-tab departure',async()=>{
  const f=fixture(),read=f.api.view;
  f.registry.initializeInline=async()=>{f.registry.inline=f.p;return f.p;};
  f.registry.keepEditorsLocal=async()=>{};
  Object.assign(f.editor,{localVersion:1,ackVersion:0});Object.defineProperty(f.editor,'dirty',{get:()=>f.editor.ackVersion<f.editor.localVersion});
  f.registry.flush=async()=>({recorded:false,status:'unknown'});
  f.api.view=async(name,args)=>name==='workspace_topics'?{instance_id:'fixture',items:[{id:'t2',title:'Second',workspace_id:'w1',activity_ms:1,list_position:1}],next_cursor:null}:read(name,args);
  await f.initialize();await drain();
  const row=()=>f.get('topics').children.find(child=>child.dataset?.topicId==='t2');
  for(const control of [f.get('outcomes-home'),f.get('wordmark'),row()]){
    assert.ok(control);let prevented=false;await control.onclick({button:0,preventDefault(){prevented=true;}});
    assert.equal(prevented,true);assert.equal(f.events.some(e=>e[0]==='navigate'),false);assert.equal(f.editor.draft.body,'kept');
    assert.match(f.get('topic-navigation-status').textContent,/not confirmed saved/);
    await control.onclick({button:0,metaKey:true,preventDefault(){throw Error('modified link intercepted');}});
  }
  f.registry.flush=async()=>{f.editor.ackVersion=1;return {recorded:true,status:'committed'};};
  await row().onclick({button:0,preventDefault(){}});
  assert.deepEqual(f.events.filter(e=>e[0]==='navigate'),[['navigate','?topic=t2']]);
});
test('outcome reloads are sequenced so an older denial cannot repaint a newer result',async()=>{
  const f=fixture('https://fixture/?workspace=w1'),held=defer(),live=stream();let count=0;
  f.inject({api:f.api,bootstrap:f.bootstrap});f.useLive(live);
  f.api.view=async name=>{
    if(name==='workspace'){count++;if(count===2)return held.promise;return {instance_id:'fixture',workspace:{id:'w1',title:count===1?'Initial':'New title',purpose:''}};}
    return {instance_id:'fixture',items:[],next_cursor:null};
  };
  await f.initialize();live.emit({kind:'commit',seq:2});live.emit({kind:'commit',seq:3});await drain();
  held.resolve({instance_id:'fixture',error:{code:'FORBIDDEN',message:'Old denial'}});await drain();
  assert.equal(count,3,'the second commit reads again after the first');
  assert.equal(f.get('topic-title').textContent,'New title');assert.equal(f.get('topic-navigation').hidden,false);assert.equal(f.get('app-status').hidden,true);
});

test('failed inline-origin open is global; failed Reader step remains in its Reader notice', async () => {
  const f = fixture(); f.registry.open = async () => { throw Error('Source could not open'); };
  await f.openSource({ kind: 'message', id: 'm1' });
  assert.equal(f.get('app-status').textContent, 'Source could not open');
  assert.equal(f.get('app-status').hidden, false);
  f.registry.current = { source: {}, editors: {}, mode: 'reply' };
  await f.openSource({ kind: 'message', id: 'm2' });
  assert.ok(f.events.some(e => e[0] === 'reader-notice' && e[1] === 'Source could not open'));
  assert.equal(f.get('app-status').hidden, true);
});

test('Reader Retry updates source access without touching inline flags/save, also when closed mid-read', async () => {
  for (const close of [false, true]) {
    const f = fixture(), read = defer();
    const source = { source_ref: { kind: 'message', id: 'm1' }, body: 'Original source' };
    const modal = { source, sourceUnavailable: false, availabilityUnconfirmed: true, editors: { reply: { unavailable: true }, note: { unavailable: true } } };
    f.registry.current = modal;
    f.api.view = async (name, args) => { f.calls.push({ name, args }); if (name === 'source') { await read.promise; return { ...source, instance_id: 'fixture' }; } return f.state(args.source_ref); };
    const running = f.retrySource();
    if (close) f.registry.current = null;
    read.resolve(); await running;
    assert.equal(f.p.availabilityUnconfirmed, undefined); assert.equal(f.p.availabilityChecking, undefined);
    assert.equal(f.events.some(e => e[0] === 'cancel' && e[1] === 'inline'), false);
    assert.equal(f.calls.some(c => c.args?.source_ref?.kind === 'topic'), false);
    if (!close) { assert.equal(modal.availabilityUnconfirmed, false); assert.equal(modal.editors.reply.unavailable, false); }
  }
});

test('a source that comes back on Retry gets its whole origin line and its title again, time included', async () => {
  const f = fixture();
  const source = { source_ref: { kind: 'memory', id: 'n1', revision: 2 }, title: 'Release plan', author: 'tony', body: '', sent_ms: 1762350240000 };
  const modal = { source: { ...source, title: 'Source unavailable' }, sourceUnavailable: true, availabilityUnconfirmed: false, editors: { reply: { unavailable: true }, note: { unavailable: true } } };
  f.registry.current = modal;
  f.api.view = async (name, args) => name === 'source' ? { ...source, body: 'Back again', instance_id: 'fixture' } : f.state(args.source_ref);
  await f.retrySource();
  const painted = f.events.filter(e => e[0] === 'origin');
  assert.equal(painted.length, 1);
  assert.deepEqual([painted[0][1].author, painted[0][1].sent_ms, modal.sourceUnavailable], ['tony', 1762350240000, false]);
  assert.deepEqual(f.events.filter(e => e[0] === 'title'), [['title', 'Release plan']], 'the Notebook title comes back with the text');
  assert.equal(modal.source.title, 'Release plan');
  f.events.length = 0;
  await f.retrySource();
  assert.equal(f.events.some(e => e[0] === 'origin' || e[0] === 'title'), false, 'a source that never went away keeps its line');
});

// A source check that ends while another open is under way is still over:
// coming back to the source, Retry access works.
test('a source check that ends while another source is open leaves Retry access usable on coming back', async () => {
  const f = fixture(), gate = defer();
  const source = { source_ref: { kind: 'message', id: 'm1' }, author: 'tony', body: '', attachments: [] };
  const first = { source: { ...source }, sourceUnavailable: true, availabilityUnconfirmed: false, editors: { reply: { unavailable: true }, note: { unavailable: true } } };
  const other = { source: { source_ref: { kind: 'message', id: 'm2' } }, editors: { reply: {}, note: {} } };
  f.registry.current = first;
  let reads = 0;
  f.api.view = async (name, args) => { if (name === 'source') { reads++; await gate.promise; return { ...source, body: 'Back', instance_id: 'fixture' }; } return f.state(args.source_ref); };
  const checking = f.retrySource();
  assert.equal(first.availabilityChecking, true);
  f.registry.current = other;
  gate.resolve(); await checking;
  assert.equal(first.availabilityChecking, false, 'the check is over');
  f.registry.current = first;
  await f.retrySource();
  assert.equal(reads, 2, 'Retry access reads the source again');
});

// Writing begun while access was being checked keeps the focus; with nothing
// else holding it, the focus goes to the source or to Retry access.
test('a finished access check moves the focus only when nothing else holds it', async () => {
  for (const [held, refused, expected] of [['writing-body', false, 'writing-body'], ['writing-body', true, 'writing-body'], [null, false, 'source-body'], [null, true, 'retry-source'], ['retry-source', false, 'source-body']]) {
    const f = fixture();
    const source = { source_ref: { kind: 'message', id: 'm1' }, author: 'tony', body: '', attachments: [] };
    f.registry.current = { source: { ...source }, sourceUnavailable: true, availabilityUnconfirmed: false, editors: { reply: { unavailable: true }, note: { unavailable: true } } };
    f.api.view = async (name, args) => {
      if (name !== 'source') return f.state(args.source_ref);
      f.document.activeElement = held === null ? null : f.get(held);
      if (refused) throw Object.assign(Error('Forbidden'), { code: 'FORBIDDEN' });
      return { ...source, body: 'Back', instance_id: 'fixture' };
    };
    await f.retrySource();
    assert.equal(f.document.activeElement?.id, expected, JSON.stringify({ held, refused }));
  }
});

// After access returns the Reader clears its paused note.1045 retains the cursor
// and removes the old button; actual native scrolling is checked separately.
test('a topic painted again after access returns clears the paused note and retains its older cursor', async () => {
  const f = fixture();
  await f.initialize(); await drain();
  const p = { source: { source_ref: { kind: 'message', id: 'm1' } }, topicUpdatesPaused: true, editors: { reply: {}, note: {} } };
  f.registry.current = p;
  let painted = 0; f.reader.paintStatus = () => { painted++; };
  f.views.topic = { ...f.topic }; f.views.participants = []; f.views.olderCursor = 'older';
  f.paintViews('topic');
  assert.equal(p.topicUpdatesPaused, false);
  assert.equal(painted, 1, 'the Reader repaints what it says');
  assert.equal(f.views.olderCursor, 'older');
  // Nothing older to read remains an exhausted cursor.
  f.views.olderCursor = null; p.topicUpdatesPaused = false;
  f.paintViews('topic');
  assert.equal(f.views.olderCursor, null);
  assert.equal(painted, 1, 'a Reader that was not paused is left alone');
});

// A restarted server refuses the page's session; the page takes the new one
// in place and goes on (docs/scoped-updates.md).
const restartable = renewals => {
  // reopen: the real one lets its socket go and says the feed is down until a new one answers.
  const live = { ...stream(), wakes: 0, reopens: 0, token: null, start() {}, wake() { this.wakes++; }, reopen() { this.reopens++; this.emit({ kind: 'state', state: 'down' }); } };
  const answers = [];
  let sessionNumber = 0;
  const f = fixture('https://fixture/?topic=t1', {
    Live: class { constructor({ token }) { live.token = token; return live; } },
    // 'renewed' gives the page's reads a new session, as the real renewal does.
    SessionRenewal: class { constructor(options) { renewals.push(options); this.api = options.api; }
      // The server answering with its session is an answer, as session-renewal.mjs records it.
      renew() { const answer = answers.shift() ?? null; if (answer) apiExports.answered(); if (answer === 'renewed') this.api.token = 'session-' + (++sessionNumber); return Promise.resolve(answer); } } });
  f.bootstrap.transport = { ...f.bootstrap.transport, live: { version: 2, path: '/api/live', protocol: 'theseus-live.v1' } };
  return { f, live, answers };
};

test('a live feed refused for its session renews it in place: the feed opens again, waiting saves go out, and the lost connection\'s message clears', async () => {
  const renewals = [], { f, live, answers } = restartable(renewals);
  await f.initialize(); await drain();
  assert.equal(renewals.length, 1);
  assert.equal(live.token, 'fixture-session');
  const lost = 'Connection interrupted. Confirmation is unknown; your writing is kept.';
  await f.run(async () => { throw new AttemptError(lost); });
  assert.equal(f.get('app-status').textContent, lost);
  // The server is not back yet: nothing changes.
  f.events.length = 0; live.emit({ kind: 'refused' }); await drain();
  assert.deepEqual([live.reopens, f.events.filter(e => e[0] === 'schedule').length, f.get('app-status').textContent], [0, 0, lost]);
  // Back, with a new session.
  answers.push('renewed'); live.emit({ kind: 'refused' }); await drain();
  assert.equal(live.reopens, 1, 'the feed opens again at once, under the new session');
  assert.deepEqual(f.events.filter(e => e[0] === 'schedule'), [['schedule', 'inline']], 'the waiting save goes out');
  assert.equal(f.get('app-status').hidden, true);
  // Back with the same session (it was not a restart): nothing to resume.
  f.events.length = 0; answers.push('current'); live.emit({ kind: 'refused' }); await drain();
  assert.deepEqual([live.reopens, f.events.filter(e => e[0] === 'schedule').length], [1, 0]);
  // Access a check could not confirm while the session was refused is checked again.
  f.registry.current = { source: { source_ref: { kind: 'message', id: 'm1' } }, availabilityUnconfirmed: true, editors: { reply: {}, note: {} } };
  f.events.length = 0; answers.push('renewed'); live.emit({ kind: 'refused' }); await drain();
  assert.deepEqual(f.events.filter(e => e[0] === 'invalidate' && e[1] === 'availability').length, 1);
  f.registry.current.availabilityUnconfirmed = false;
  f.events.length = 0; answers.push('renewed'); live.emit({ kind: 'refused' }); await drain();
  assert.equal(f.events.some(e => e[0] === 'invalidate' && e[1] === 'availability'), false, 'confirmed access is not checked again');
});

// Held replies go on whenever the page reaches Theseus with the session it
// holds: a new one, the one it has, or its live feed up again; not while
// Theseus is away.
test('reaching Theseus again resumes held replies, and nothing does while the server is away', async () => {
  const renewals = [], { f, live, answers } = restartable(renewals);
  await f.initialize(); await drain();
  const resumed = () => f.events.filter(e => e[0] === 'resume-held').length;
  live.emit({ kind: 'refused' }); live.emit({ kind: 'state', state: 'down' }); await drain();
  assert.equal(resumed(), 0, 'not while the server is away');
  answers.push('renewed'); live.emit({ kind: 'refused' }); await drain();
  assert.equal(resumed(), 1);
  answers.push('current'); f.updateStatus({ kind: 'reconnect' }); await drain();
  assert.equal(resumed(), 2);
  live.emit({ kind: 'state', state: 'live' }); await drain();
  assert.equal(resumed(), 3, 'the live feed back up');
  assert.equal(f.events.filter(e => e[0] === 'cleanup-reconnect').length, 3, 'deferred cleanup resumes on renewal, reconnect and live recovery');
});

// Reconnect pressed while Theseus is not answering says so; the page then
// reconnects by itself, and the line saying it is not answering goes with it.
// A line about anything else stays.
test('the not-answering line from Reconnect clears when the page reconnects by itself', async () => {
  const renewals = [], { f, live, answers } = restartable(renewals);
  await f.initialize(); await drain();
  f.updateStatus({ kind: 'reconnect' }); await drain();
  await f.get('updates-retry').onclick(); await drain();
  assert.match(f.get('app-status').textContent, /not answering yet/);
  answers.push('renewed'); live.emit({ kind: 'refused' }); await drain();
  assert.equal(f.get('app-status').hidden, true, f.get('app-status').textContent);
  // Up again by its live feed alone (the session was the server's): the same.
  f.updateStatus({ kind: 'reconnect' }); await drain();
  await f.get('updates-retry').onclick(); await drain();
  assert.match(f.get('app-status').textContent, /not answering yet/);
  live.emit({ kind: 'state', state: 'live' }); await drain();
  assert.equal(f.get('app-status').hidden, true, f.get('app-status').textContent);
  // A line about something else that took its place stays.
  f.updateStatus({ kind: 'reconnect' }); await drain();
  await f.get('updates-retry').onclick(); await drain();
  await f.run(async () => { throw new AttemptError('This topic is closed.', 409, { error: { code: 'CONFLICT' } }); });
  live.emit({ kind: 'state', state: 'live' }); await drain();
  assert.equal(f.get('app-status').textContent, 'This topic is closed.');
});

// Whoever writes a line, a failure to reach Theseus goes to it as the error
// itself, and the line goes once the page reaches Theseus: a message that could
// not open (on the page's status line, or in the Reader when the Reader asked),
// and a composer read. A message Core refused to open stays.
test('a line that says only that Theseus could not be reached goes once the page reaches it, wherever it was written', async () => {
  const renewals = [], { f, live, answers } = restartable(renewals);
  f.registry.initializeInline = async () => { f.registry.inline = f.p; f.owners().inline.show(f.p); return f.p; };
  await f.initialize(); await drain();
  const lost = 'Connection interrupted. Confirmation is unknown; your writing is kept.';
  const lines = () => ['app-status', 'reader-notice', 'inline-notice'].map(id => f.get(id).hidden ? '' : f.get(id).textContent);
  const fail = () => {
    f.registry.open = async () => { throw new AttemptError(lost); };
    f.registry.recoveryCandidates = async () => { throw new AttemptError(lost); };
  };
  const writeAll = async () => {
    f.registry.current = { source: {}, editors: {}, mode: 'reply' };
    await f.openSource({ kind: 'message', id: 'm2' });
    f.registry.current = null;
    await f.openSource({ kind: 'message', id: 'm1' });
    await f.discover(f.p, f.editor);
  };
  fail(); await writeAll();
  assert.deepEqual(lines(), [lost, lost, lost], 'each line says the connection was interrupted');
  live.emit({ kind: 'state', state: 'live' }); await drain();
  assert.deepEqual(lines(), ['', '', ''], 'the live feed back up');
  await writeAll();
  answers.push('renewed'); live.emit({ kind: 'refused' }); await drain();
  assert.deepEqual(lines(), ['', '', ''], 'a renewed session');
  f.registry.open = async () => { throw new AttemptError('Source could not open', 404, { error: { code: 'NOT_FOUND', message: 'Source could not open' } }); };
  await f.openSource({ kind: 'message', id: 'm1' });
  live.emit({ kind: 'state', state: 'live' }); await drain();
  assert.equal(f.get('app-status').textContent, 'Source could not open', 'a refusal Core answered stays');
});

// Item 547: the Reader's Mark unread that Theseus answered busy, or for a session
// a restart dropped, says what it answered, never a lost connection.
test('the Reader\'s mark that Theseus answered without taking says what it answered, never a lost connection', async () => {
  const renewals = [], { f } = restartable(renewals);
  await f.initialize(); await drain();
  const said = id => f.get(id).hidden ? '' : f.get(id).textContent;
  const answers = {
    busy: [503, { error: { code: 'SERVER_BUSY', message: 'This request lane is busy; retain its operation.' } }, 'The mark was not saved: Theseus was busy. Press again to send the same request.'],
    unconfirmed: [500, { error: { code: 'REQUEST_UNCONFIRMED', message: 'The request could not be confirmed; reconcile its operation.' } }, 'Not known whether the mark was saved: Theseus could not confirm it. Press again to send the same request.'],
  };
  for (const [name, [status, body, words]] of Object.entries(answers)) {
    const api = new RealApi('fixture-session', async () => new Response(JSON.stringify(body), { status }));
    f.registry.current = { source: { source_ref: { kind: 'message', id: 'm5' }, topic_id: 't1', seq: 5 }, mark: { marked: false, mark_revision: 0 }, editors: { reply: {}, note: {} } };
    f.owners().marks.learn('m5', 0, { topicId: 't1', seq: 5 });
    const command = f.api.command;
    f.api.command = envelope => api.command(envelope);
    await f.toggleMark(); await drain();
    f.api.command = command;
    assert.equal(said('reader-notice'), words, `${name}: the Reader says what Theseus answered`);
  }
});

// However a failure to reach Theseus was put into words on its way to a line
// (a Notebook page's read, a mark, an attachment, the composer), the line goes
// once Theseus answers, and what the page could not do for want of it
// is done again. Theseus is down behind Tailscale Serve, which answers 502
// with an empty body, or nothing answers; the real Api says what came back.
test('a line a caller put into words goes once the page reaches Theseus, and a page read or a composer that met no Theseus is done again', async () => {
  const down = {
    proxy: new RealApi('fixture-session', async () => new Response('', { status: 502 })),
    nothing: new RealApi('fixture-session', async () => { throw new TypeError('Failed to fetch'); }),
  };
  const theseus = new RealApi('fixture-session', async () => new Response(JSON.stringify({ recorded: false, error: { code: 'CONFLICT', message: 'Core refused this.' } }), { status: 409 }));
  for (const [name, api] of Object.entries(down)) {
    const renewals = [], { f, live, answers } = restartable(renewals);
    await f.initialize(); await drain();
    // An unavailable file closes its blank tab before any file page is drawn.
    f.runObservation('window').open = () => ({ document: { body: {} }, close() {} });
    const said = id => f.get(id).hidden ? '' : f.get(id).textContent;
    // Theseus comes back, by its live feed or a renewed session, and is away again before the next case.
    const back = async how => { if (how === 'renewed') answers.push('renewed'), live.emit({ kind: 'refused' }); else live.emit({ kind: 'state', state: 'live' }); await drain(); await drain(); live.emit({ kind: 'state', state: 'down' }); await drain(); };
    const command = f.api.command, view = f.api.view;
    for (const how of ['live', 'renewed']) {
      // A mark pressed in the Reader.
      f.registry.current = { source: { source_ref: { kind: 'message', id: 'm5' }, topic_id: 't1', seq: 5 }, mark: { marked: false, mark_revision: 0 }, editors: { reply: {}, note: {} } };
      f.owners().marks.learn('m5', 0, { topicId: 't1', seq: 5 });
      f.api.command = envelope => api.command(envelope);
      await f.toggleMark(); await drain();
      assert.match(said('reader-notice'), /whether the mark was saved is unknown/, `${name}: the mark says so`);
      f.api.command = command;
      await back(how);
      assert.equal(said('reader-notice'), '', `${name}, ${how}: the reader notice still says what the restart did`);
      // An attachment opened in the Reader.
      const shown = { source: { source_ref: { kind: 'message', id: 'm6' }, topic_id: 't1', attachments: [{ id: 'a1', name: 'photo.png' }] }, editors: { reply: {}, note: {} } };
      f.registry.current = shown; f.get('source-attachments').replaceChildren();
      f.api.media = (...args) => api.media(...args);
      f.sourceAttachments(shown);
      await pressFileTile(f.get('source-attachments').children[0]); await drain();
      assert.match(said('reader-notice'), /^photo\.png: /, `${name}: the attachment says so`);
      await back(how);
      assert.equal(said('reader-notice'), '', `${name}, ${how}: the attachment's line still says what the restart did`);
      // A Notebook page that came forward: read again once Theseus is back, and what changed since is shown.
      const page = { source: { source_ref: { kind: 'memory', id: 'n1', revision: 3 }, body: 'Now' }, editors: { reply: {}, note: {} } };
      f.registry.current = page;
      const reads = [], changes = [];
      f.reader.showChanges = (since, before, after) => changes.push([since, before, after]);
      f.api.command = envelope => { reads.push(envelope.kind); return api.command(envelope); };
      await f.readPage(page); await drain();
      assert.match(said('reader-notice'), /this page may still show as changed/, `${name}: the page read says so`);
      f.api.command = async envelope => { reads.push(envelope.kind); return { recorded: true, status: 'committed', operation_id: envelope.operation_id, result: { previous_revision: 2 } }; };
      f.api.view = async (viewName, args) => viewName === 'source' ? { instance_id: 'fixture', body: 'Before' } : view(viewName, args);
      await back(how);
      assert.equal(said('reader-notice'), '', `${name}, ${how}: the page read's notice still says what the restart did`);
      assert.deepEqual([reads, changes], [['memory.read', 'memory.read'], [[2, 'Before', 'Now']]], `${name}, ${how}: the page is read again once Theseus is back`);
      // Read, but what changed since could not be read: the same.
      reads.length = 0; changes.length = 0;
      f.api.view = (viewName, args) => viewName === 'source' ? api.view(viewName, args) : view(viewName, args);
      await f.readPage(page); await drain();
      assert.match(said('reader-notice'), /^What changed since revision 2 could not be read\. /, `${name}: what changed since says so`);
      f.api.view = async (viewName, args) => viewName === 'source' ? { instance_id: 'fixture', body: 'Before' } : view(viewName, args);
      await back(how);
      assert.equal(said('reader-notice'), '', `${name}, ${how}: what changed since still says what the restart did`);
      assert.deepEqual([reads, changes], [['memory.read', 'memory.read'], [[2, 'Before', 'Now']]], `${name}, ${how}: what changed since is read again once Theseus is back`);
      f.api.command = command; f.api.view = view; delete f.api.media;
      // The composer's access, checked again by Retry access.
      f.registry.current = null; f.registry.inline = f.p; f.owners().inline.show(f.p);
      f.api.view = (viewName, args) => api.view(viewName, args);
      await f.get('inline-retry').onclick(); await drain();
      assert.match(said('inline-notice'), /^Could not confirm topic access\. Your writing is kept\. /, `${name}: the composer's access says so`);
      f.api.view = view;
      await back(how);
      assert.equal(said('inline-notice'), '', `${name}, ${how}: the composer's access line still says what the restart did`);
      // An image picked from #img whose bytes could not be read: its name and why.
      f.api.media = (...args) => api.media(...args);
      await f.owners().inline.pickImage({ attachment: { id: 'a2', name: 'board.png' }, source_ref: { kind: 'message', id: 'm7' } }); await drain();
      assert.match(said('inline-notice'), /^board\.png: /, `${name}: the picked image says so`);
      delete f.api.media;
      await back(how);
      assert.equal(said('inline-notice'), '', `${name}, ${how}: the picked image's line still says what the restart did`);
      // The topic's composer.
      let tries = 0;
      f.registry.inline = null;
      f.registry.initializeInline = async () => { if (++tries === 1) await api.view('topic', {}); f.registry.inline = f.p; f.owners().inline.show(f.p); return f.p; };
      await f.initializeInlineComposer(); await drain();
      assert.match(said('inline-notice'), /^New message is unavailable\./, `${name}: the composer says so`);
      await back(how);
      assert.deepEqual([said('inline-notice'), tries], ['', 2], `${name}, ${how}: the composer is loaded again once Theseus is back`);
    }
    // Theseus answered: the line stays, and nothing is done again.
    f.registry.current = { source: { source_ref: { kind: 'memory', id: 'n2', revision: 3 }, body: 'Now' }, editors: { reply: {}, note: {} } };
    let reads = 0;
    f.api.command = envelope => { reads++; return theseus.command(envelope); };
    await f.readPage(f.registry.current); await drain();
    await back('live');
    assert.deepEqual([said('reader-notice'), reads], ['Core refused this. It may still show as changed.', 1], `${name}: a refusal Theseus answered stays, and is not read again`);
    f.api.command = command;
  }
});

// The reviewer's cases (rounds 4 and 5). The live feed is back and quiet. A
// read still out when it came back that then runs out on a stalled connection
// leaves no line while the page is connected, and the feed is left alone; if
// the feed then goes down with nothing answered since, the line says so. A
// read or request begun after the feed's last answer that gets none is a
// reason to doubt the feed: the page opens it again and says what happened
// until anything answers, a request as much as the feed. What a failure held
// up is done again once Theseus has answered since its attempt began: at once
// for one still out when the feed came back; for one begun after, at the next
// answer of any kind, never only at a reconnection.
test('a connection line shows only while the page is not connected and nothing has answered since; what it held up goes at the next answer', async () => {
  const timedOut = 'Reader request timed out. Your writing is kept.', lost = 'Couldn’t refresh this topic.';
  const renewals = [], { f, live } = restartable(renewals);
  await f.initialize(); await drain();
  const said = id => f.get(id).hidden ? '' : f.get(id).textContent;
  const feed = async up => { live.emit({ kind: 'state', state: up ? 'live' : 'down' }); await drain(); await drain(); };
  const nothing = new RealApi('fixture-session', async () => { throw new TypeError('Failed to fetch'); });
  const theseus = new RealApi('fixture-session', async () => new Response(JSON.stringify({ instance_id: 'fixture', items: [] }), { status: 200 }));
  // A Reader read the page bounds, on a connection that stays stalled until the page aborts it; the gate says when its time is up.
  let gate;
  const stalled = new RealApi('fixture-session', (path, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })));
  f.registry.open = () => { const deadline = new Deadline(0, timedOut), request = stalled.view('source', {}, { signal: deadline.signal }); return gate.promise.then(() => deadline.bound(request)); };
  const open = async (current, id) => { gate = defer(); f.registry.current = current; const opened = f.openSource({ kind: 'message', id }); await drain(); gate.resolve(); await opened; await drain(); };
  const inReader = { source: {}, editors: {}, mode: 'reply' };
  // Still out when the feed came back: no line while connected, and the feed is left alone.
  const still = async (current, id) => { gate = defer(); f.registry.current = current; const opened = f.openSource({ kind: 'message', id }); await drain(); await feed(true); gate.resolve(); await opened; await drain(); };
  await still(inReader, 'm2');
  assert.deepEqual([said('reader-notice'), live.reopens], ['', 0], `the Reader's next message, out when the feed came back, ran out while it was up, yet reader-notice says: ${said('reader-notice')}`);
  await feed(false); await still(null, 'm1');
  assert.deepEqual([said('app-status'), live.reopens], ['', 0], `a tapped message, out when the feed came back, ran out while it was up, yet app-status says: ${said('app-status')}`);
  await feed(false);
  assert.deepEqual([said('app-status'), 'unreached' in f.get('app-status').dataset], [timedOut, true], 'the feed went down with nothing answered since the failure: the line says so');
  await feed(true);
  assert.equal(said('app-status'), '', 'the feed came up: an answer');
  // Begun after the feed's last answer, and no answer: the feed is opened again and the line says so.
  await open(inReader, 'm2');
  assert.deepEqual([said('reader-notice'), live.reopens], [timedOut, 1], 'a read begun while the feed was up and quiet ran out: the page doubts the feed');
  await feed(true);
  assert.equal(said('reader-notice'), '', 'the feed opened again answered');
  // One doubt opens the feed once: on the socket opened again, which has named
  // no new commit, a request with no answer leaves it as it is, so a feed is
  // never opened again in a loop.
  await f.run(() => nothing.view('topic', {})); await drain();
  assert.deepEqual([said('app-status'), live.reopens], ['', 1], 'the feed opened again is not opened again before it names a commit');
  live.emit({ kind: 'commit', seq: 1 }); await drain();
  await f.run(() => nothing.view('topic', {})); await drain();
  assert.deepEqual([said('app-status'), live.reopens], [lost, 2], 'a request that got no answer while the feed was up and quiet, after a new commit');
  await feed(true); await feed(false);
  assert.deepEqual([said('app-status'), said('reader-notice')], ['', ''], 'answered since: nothing comes back when the feed goes down later');
  // Down: each failure says so, and goes at the first answer, which is no reconnection.
  await f.run(() => nothing.view('topic', {})); await drain();
  assert.deepEqual([said('app-status'), 'unreached' in f.get('app-status').dataset], [lost, true], 'a request that got no answer while the feed was down');
  await open(inReader, 'm2');
  assert.equal(said('reader-notice'), timedOut, 'a read that ran out while the feed was down');
  await theseus.view('attention', {}); await drain();
  assert.deepEqual([said('app-status'), said('reader-notice')], ['', ''], 'Theseus answered a request');
  // A refusal Theseus gave is an answer, and its line stays.
  await f.run(() => new RealApi('fixture-session', async () => new Response(JSON.stringify({ recorded: false, error: { code: 'CONFLICT', message: 'This topic is closed.' } }), { status: 409 })).view('topic', {})); await drain();
  await feed(true); await feed(false);
  assert.equal(said('app-status'), 'This topic is closed.', 'a refusal Theseus answered stays');
  // A Notebook page's read, owed when it meets no Theseus.
  const page = { source: { source_ref: { kind: 'memory', id: 'n1', revision: 3 }, body: 'Now' }, editors: { reply: {}, note: {} } };
  f.registry.current = page;
  const reads = [], command = f.api.command;
  gate = defer();
  const gated = new RealApi('fixture-session', async () => { await gate.promise; throw new TypeError('Failed to fetch'); });
  // Past ten reads Theseus answers, so a page that read again in a loop stops and is counted.
  f.api.command = envelope => { reads.push(envelope.kind); return reads.length > 10 ? Promise.resolve({ recorded: true, status: 'committed', operation_id: envelope.operation_id, result: { previous_revision: 3 } }) : gated.command(envelope); };
  const reading = f.readPage(page); await drain();
  await feed(true); gate.resolve(); await reading; await drain(); await drain();
  assert.equal(reads.length, 2, `a page read still out when the live feed came back, that failed after, is read again at once (reads: ${reads.length})`);
  await drain(); await drain();
  assert.equal(reads.length, 2, 'the read made again, begun after, waits for Theseus to answer again');
  await theseus.view('attention', {}); await drain(); await drain();
  assert.equal(reads.length, 3, 'a request Theseus answered, with the live feed up and quiet and no reconnection');
  await drain(); await drain();
  assert.equal(reads.length, 3, 'that read failed too, and waits');
  live.emit({ kind: 'commit', seq: 7 }); await drain(); await drain();
  assert.equal(reads.length, 4, 'a commit the live feed named is an answer too');
  f.api.command = command;
  await feed(false);
});

// The app with the real Api for its own requests, the real Live and the real
// SessionRenewal. The fixture's server answers through the real Api unless a
// case answers the page's requests itself (held.server); each socket the feed
// opens and each read of the page's address (the renewal) are the case's to
// settle.
const realPage = (href = 'https://fixture/?topic=t1', overrides = {}) => {
  const sockets = [], pages = [], held = { live: null, server: null };
  const f = fixture(href, { ...overrides,
    Api: class extends RealApi { constructor(token) { super(token, async (path, init) => {
      if (held.server) return held.server(path, init);
      const body = init.body ? JSON.parse(init.body) : null;
      const answer = path === '/api/bootstrap' ? await f.api.bootstrap() : path === '/api/view' ? await f.api.view(body.name, body.args) : await f.api.command(body);
      return new Response(JSON.stringify(answer), { status: 200 });
    }); held.api = this; } },
    Live: class extends Live { constructor(options) {
      super({ ...options, origin: 'https://fixture', timers: { setTimeout: () => 0, clearTimeout() {} },
        socket: (url, protocols) => { const socket = { protocols, closed: false, close() { this.closed = true; } }; sockets.push(socket); return socket; } });
      held.live = this;
    } },
    SessionRenewal: class extends SessionRenewal { constructor(options) {
      super({ ...options, fetcher: () => { const page = defer(); pages.push(page); return page.promise; },
        makeApi: token => new RealApi(token, async () => new Response(JSON.stringify(f.bootstrap), { status: 200 })) });
    } } });
  f.bootstrap.transport = { ...f.bootstrap.transport, live: { version: 2, path: '/api/live', protocol: 'theseus-live.v1' } };
  const said = id => f.get(id).hidden ? '' : f.get(id).textContent;
  const socket = () => sockets.at(-1);
  // The newest socket gives its first number, or a commit: Theseus answering over the feed.
  const number = seq => { socket().onmessage({ data: JSON.stringify({ seq }) }); };
  return { f, sockets, pages, held, said, socket, number };
};
const sessionRefusal = () => new Response(JSON.stringify({ recorded: false, error: { code: 'SESSION_REQUIRED', message: 'Open this instance to establish a session.' } }), { status: 401 });
const pageWith = token => new Response('<meta name="aim-next-session" content="' + token + '">', { status: 200 });

// The reviewer's case (RVX-5): Retry access reads the source, which is
// answered, and then the source's state, which never is: the network dropped
// between the two. The page gives up on that read once the foreground deadline
// passes. It began after the last answer and got none, so the feed that reads
// live is doubted: it is opened again, and until it answers the page is not
// connected.
test('Retry access, its first read answered and its second never: the feed that reads live is opened again', async () => {
  const { f, sockets, held, number } = realPage();
  await f.initialize(); await drain();
  number(1); await drain();
  const source = { source_ref: { kind: 'message', id: 'm1' }, body: 'Original source' };
  const modal = { source, sourceUnavailable: false, availabilityUnconfirmed: true, editors: { reply: { unavailable: true }, note: { unavailable: true } } };
  f.registry.current = modal;
  f.registry.cleanup = new RecoveryCleanup({ api: held.api, changed: () => {}, bootstrap: { transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class', foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 }, background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } }, journal: {}, runtime: { readTimeoutMs: 80 } });
  held.server = async (path, init) => {
    if (JSON.parse(init.body).name === 'source') return new Response(JSON.stringify({ ...source, instance_id: 'fixture' }), { status: 200 });
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
  };
  const before = sockets.length;
  await f.retrySource(); await drain();
  assert.deepEqual([sockets.length - before, held.live.state], [1, 'down'], `the source state read began after the last answer and got none, yet the feed was left reading live (access line ${JSON.stringify(modal.accessMessage)})`);
});

// The reviewer's case (round 5, RV5-A): the feed reads live after its last
// message, a request gets no answer (on a network drop, Chrome rejects the
// fetch before the WebSocket closes), then the socket closes and nothing
// answers. The page is not connected and nothing has answered since the
// failure, so the line says so, from the failure on and after the close.
test('a request that gets no answer while the feed still reads live says so, and keeps saying so after the socket closes with nothing answered', async () => {
  const { f, sockets, pages, said, socket, number } = realPage();
  await f.initialize(); await drain();
  number(1); await drain();
  const lost = 'Couldn’t refresh this item.';
  f.registry.open = () => new RealApi('fixture-session', async () => { throw new TypeError('Failed to fetch'); }).view('source', {});
  f.registry.current = null;
  await f.openSource({ kind: 'message', id: 'm1' }); await drain();
  assert.equal(said('app-status'), lost, `not connected now, nothing answered since the failure (the feed's last message came before it), yet the line says ${JSON.stringify(said('app-status'))}`);
  assert.deepEqual([sockets.length, sockets[0].closed], [2, true], 'the feed that read live is opened again');
  socket().onclose(); await drain();
  pages.forEach(page => page.resolve(new Response('', { status: 502 }))); await drain();
  assert.deepEqual([said('app-status'), 'unreached' in f.get('app-status').dataset], [lost, true], 'the socket closed and nothing answered: still so');
});

// A line hidden only because the page was connected is not dropped: when the
// feed goes down with nothing answered since its failure, it shows again; a
// line something answered after never comes back.
test('a connection line hidden while the feed was up shows again when it goes down with nothing answered since, and never after an answer', async () => {
  const { f, sockets, held, said, socket, number } = realPage();
  await f.initialize(); await drain();
  number(1); await drain();
  const lost = 'Couldn’t refresh this item.';
  // A request still out when the feed named a commit (and the reads the commit
  // asked for were answered), which then gets no answer.
  const gate = defer();
  f.registry.open = () => new RealApi('fixture-session', async () => { await gate.promise; throw new TypeError('Failed to fetch'); }).view('source', {});
  f.registry.current = null;
  const opening = f.openSource({ kind: 'message', id: 'm1' }); await drain();
  number(2); await drain();
  gate.resolve(); await opening; await drain();
  assert.deepEqual([said('app-status'), sockets.length], ['', 1], 'something answered while it was out and the feed is up: no line, and the feed is left alone');
  socket().onclose(); await drain();
  assert.deepEqual([said('app-status'), 'unreached' in f.get('app-status').dataset], [lost, true], 'the feed went down and nothing has answered since that failure');
  // Up again: the line goes, and does not come back when the feed goes down again.
  held.live.start();
  number(2); await drain();
  assert.equal(said('app-status'), '', 'the feed came up again: an answer after the failure');
  socket().onclose(); await drain();
  assert.equal(said('app-status'), '', 'answered after it: the line never comes back');
});

// The reviewer's case (round 5, RV5-C and RV5-B): a laptop sleeps through a
// deploy. The socket stays half-open and reads live; a tapped message is
// refused for the page's session. The refusal proves the server restarted: the
// line says so, the page renews its session at once and opens its feed again;
// once renewed, the feed runs under the new session and messages arrive again.
test('a refusal of the page\'s session while the feed reads live says so, renews the session and reopens the feed under the new one', async () => {
  const { f, sockets, pages, held, said, socket, number } = realPage();
  await f.initialize(); await drain();
  number(1); await drain();
  const attempts = [];
  held.server = async (path, init) => {
    if (JSON.parse(init.body)?.name === 'source') attempts.push(new Headers(init.headers).get('authorization'));
    return sessionRefusal();
  };
  f.registry.open = () => held.api.view('source', {});
  f.registry.current = null;
  const opening = f.openSource({ kind: 'message', id: 'm1' }); await drain();
  assert.deepEqual([said('app-status'), pages.length], ['', 1], 'the interrupted read waits behind the shared renewal');
  assert.deepEqual([sockets.length, sockets[0].closed, held.live.state], [2, true, 'down'], 'the refused session is let go');
  socket().onclose(); await drain();
  const joined = f.runObservation('reconnect()');
  assert.equal(pages.length, 1, 'renewals asked while one is under way share it');
  const before = sockets.length;
  held.server = async (path, init) => {
    if (JSON.parse(init.body)?.name === 'source') attempts.push(new Headers(init.headers).get('authorization'));
    return Response.json({ instance_id: 'fixture', source_ref: { kind: 'message', id: 'm1' } });
  };
  pages[0].resolve(pageWith('restarted-session')); await drain(); await opening; await joined; await drain();
  assert.deepEqual(attempts, ['Bearer fixture-session', 'Bearer restarted-session']);
  assert.deepEqual([held.api.token, sockets.length - before, socket().protocols], ['restarted-session', 1, ['theseus-live.v1', 'bearer.restarted-session']]);
  number(2); await drain();
  assert.equal(held.live.state, 'live', 'messages arrive again');
});

// Renewed while the feed still reads live (here the updates were refused for
// the session): the socket opened under the old session is replaced.
test('a renewed session replaces a socket that still reads live with one under the new session', async () => {
  const { f, sockets, pages, held, socket, number } = realPage();
  await f.initialize(); await drain();
  number(1); await drain();
  f.updateStatus({ kind: 'reconnect' }); await drain();
  assert.deepEqual([pages.length, sockets.length], [1, 1]);
  pages[0].resolve(pageWith('restarted-session')); await drain(); await drain();
  assert.deepEqual([sockets.length, sockets[0].closed, held.live.state, socket().protocols], [2, true, 'down', ['theseus-live.v1', 'bearer.restarted-session']],
    `renewed after a restart, yet the page keeps the socket opened under the refused session (sockets 1 -> ${sockets.length}, state ${held.live.state})`);
  number(1); await drain();
  assert.equal(held.live.state, 'live');
});

// The phone check is a page of its own (docs/device-evidence.md), and Theseus
// can restart while a phone is part way through it. Send to Theseus refused for
// the page's session renews it, as any page does, so the next tap goes out
// under the new session and the steps already recorded are sent, not lost to a
// reload.
test('on the phone check page a send refused for the page\'s session renews it, and Send to Theseus again goes through', async () => {
  const shown = node => node && typeof node === 'object' ? [node, ...(node.children ?? []).flatMap(shown)] : [];
  const win = { matchMedia: () => ({ matches: false }), innerWidth: 390, innerHeight: 664, screen: {}, navigator: { maxTouchPoints: 5 }, location: { origin: 'https://fixture', protocol: 'https:', hostname: 'fixture' }, getComputedStyle: () => ({}) };
  let page = null;
  const { f, pages, held } = realPage('https://fixture/?phone-check=t1', {
    phoneCheck: options => { page.api = options.api; return phoneCheck({ ...options, doc: page.f.document, win, notifications: undefined, operationId: 'phone-check-op' }); } });
  page = { f };
  await f.initialize(); await drain();
  assert.equal(f.document.body.dataset.ready, 'true');
  const post = shown(f.document.body).find(node => node.id === 'check-post'), outcome = shown(f.document.body).find(node => node.id === 'check-outcome');
  // Theseus restarted: it refuses the old session and answers only the new one.
  const sent = [];
  held.server = async (path, init) => {
    if (init.headers.Authorization !== 'Bearer restarted-session') return sessionRefusal();
    const body = JSON.parse(init.body); sent.push(body);
    if (path === '/api/view') return new Response(JSON.stringify({ instance_id: 'fixture', body: sent[0].args.body }), { status: 200 });
    return new Response(JSON.stringify({ status: 'committed', result: { message_id: 'm-phone' } }), { status: 200 });
  };
  await post.onclick(); await drain();
  assert.match(outcome.textContent, /Tap Send to Theseus to try again\.$/);
  assert.equal(pages.length, 1, `Send to Theseus was refused for the page's session, yet the page asked for the server's new session ${pages.length} times`);
  pages[0].resolve(pageWith('restarted-session')); await drain(); await drain();
  assert.equal(page.api.token, 'restarted-session', 'the Api the phone check sends with holds the new session');
  await post.onclick(); await drain();
  assert.deepEqual([outcome.textContent, sent.map(body => body.kind ?? body.name), sent[0]?.operation_id],
    ['Sent, and read back from Theseus exactly. Thank you.', ['message.post', 'source'], 'phone-check-op'], 'the second tap goes out under the new session');
});

// A small seeded random source, so a failing interleaving can be run again by its seed.
const seeded = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// Whether the page's status line shows a connection failure is a function of
// what the page knows now, after any interleaving: it shows while the page is
// not connected (its live feed is down) and nothing has answered since that
// failure (a request Theseus answered, the live feed coming up or naming a
// commit, a session handed out again). Nothing else: the feed having read live
// after the failure is no answer. The feed is down from the moment the page
// doubts it (an attempt that got no answer with nothing answered since it
// began) or renews its session, until a socket answers. One doubt opens the
// feed once: until the feed names a new commit or its socket ends, a later
// attempt with no answer leaves it as it is. The app's own code
// (run, the status line, reconnect, its live wiring) with the real Api,
// Deadline, Live and SessionRenewal; the expected line is worked out from the
// steps alone.
test('property: after every step of any interleaving of requests, the live feed and renewals, a connection line shows exactly while the page is not connected and nothing has answered since its failure', async () => {
  const timedOut = 'Reader request timed out. Your writing is kept.';
  const endings = {
    success: () => new Response(JSON.stringify({ instance_id: 'fixture', items: [] }), { status: 200 }),
    refusal: () => new Response(JSON.stringify({ recorded: false, error: { code: 'CONFLICT', message: 'This topic is closed.' } }), { status: 409 }),
    nothing: () => { throw new TypeError('Failed to fetch'); },
    proxy: () => new Response('', { status: 502 }),
    session: () => new Response(JSON.stringify({ recorded: false, error: { code: 'SESSION_REQUIRED', message: 'Open this instance to establish a session.' } }), { status: 401 }),
  };
  const words = { refusal: 'This topic is closed.', nothing: 'Couldn’t refresh this topic.',
    proxy: 'Couldn’t refresh this topic.', session: 'Open this instance to establish a session.', ranOut: timedOut };
  // Leave one of the document's four foreground places for renewal/bootstrap.
  // Held reads still overlap; an arbitrary queued read cannot finish before
  // the earlier gates which this same sequential driver alone can release.
  const SEEDS = 40, STEPS = 60, MAX_HELD_READS = 3;
  let checked = 0, shown = 0, hidden = 0, doubted = 0, renewed = 0, peakHeld = 0;
  const seen = new Set();
  for (let seed = 1; seed <= SEEDS; seed++) {
    const random = seeded(seed), pick = list => list[Math.floor(random() * list.length)];
    const sockets = [], held = { live: null, page: null };
    const f = fixture('https://fixture/?topic=t1', {
      Live: class extends Live { constructor(options) {
        super({ ...options, origin: 'https://fixture', socket: () => { const socket = { close() {} }; sockets.push(socket); return socket; }, timers: { setTimeout: () => 0, clearTimeout() {} } });
        held.live = this;
      } },
      SessionRenewal: class extends SessionRenewal { constructor(options) {
        super({ ...options, fetcher: async () => held.page(), makeApi: token => new RealApi(token, async () => new Response(JSON.stringify(f.bootstrap), { status: 200 })) });
      } } });
    f.bootstrap.transport = { ...f.bootstrap.transport, live: { version: 2, path: '/api/live', protocol: 'theseus-live.v1' } };
    await f.initialize(); await drain();
    const live = held.live, said = () => f.get('app-status').hidden ? '' : f.get('app-status').textContent;
    // The model: each fact stamped with its step.
    const model = { answered: 0, live: false, text: said(), at: null, token: 'fixture-session', doubted: false };
    const expected = () => model.at === null ? model.text : (!model.live && model.at > model.answered ? model.text : '');
    const pending = [], history = [];
    let seq = 0;
    for (let step = 1; step <= STEPS; step++) {
      const kinds = [...(pending.length < MAX_HELD_READS ? ['start', 'start'] : []), 'renew', ...(pending.length ? ['end', 'end', 'end'] : []), ...(live.state === 'live' ? ['message', 'down'] : ['up', 'up'])];
      const kind = pick(kinds);
      let did = kind;
      if (kind === 'start') {
        const entry = { gate: defer(), bounded: random() < 0.3, began: step };
        if (entry.bounded) {
          const deadline = new Deadline(0, timedOut);
          const request = new RealApi('fixture-session', (path, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }))).view('source', {}, { signal: deadline.signal });
          entry.done = f.run(() => entry.gate.promise.then(() => deadline.bound(request)));
        } else entry.done = f.run(() => new RealApi('fixture-session', async () => { await entry.gate.promise; return endings[entry.ending](); }).view('topic', {}));
        pending.push(entry); did = entry.bounded ? 'start a bounded read' : 'start a request';
        peakHeld = Math.max(peakHeld, pending.length);
      } else if (kind === 'end') {
        const entry = pending.splice(Math.floor(random() * pending.length), 1)[0];
        entry.ending = entry.bounded ? 'ranOut' : pick(Object.keys(endings));
        entry.gate.resolve();
        if (entry.bounded) await new Promise(resolve => setTimeout(resolve, 2));
        await entry.done; await drain();
        // An answered request settles a doubt as it stamps the answer.
        if (entry.ending === 'success' || entry.ending === 'refusal') Object.assign(model, { answered: step, doubted: false });
        else if (model.live && model.answered <= entry.began && !model.doubted) { Object.assign(model, { live: false, doubted: true }); doubted++; }
        if (entry.ending !== 'success') Object.assign(model, { text: words[entry.ending], at: entry.ending === 'refusal' ? null : step });
        did = `end: ${entry.ending}`;
      } else if (kind === 'up') {
        if (!live.current) live.start();
        // Its first number is a new commit only the first time the feed comes up.
        if (live.seq !== seq) model.doubted = false;
        live.current.socket.onmessage({ data: JSON.stringify({ seq }) });
        Object.assign(model, { live: true, answered: step });
      } else if (kind === 'message') {
        live.current.socket.onmessage({ data: JSON.stringify({ seq: ++seq }) });
        Object.assign(model, { answered: step, doubted: false });
      } else if (kind === 'down') {
        live.current.socket.onclose();
        Object.assign(model, { live: false, doubted: false });
      } else {
        const answers = random() < 0.6, token = answers ? 'session-' + seed + '-' + (random() < 0.5 ? step : 0) : null;
        held.page = answers ? async () => new Response('<meta name="aim-next-session" content="' + token + '">', { status: 200 }) : async () => { throw new TypeError('Failed to fetch'); };
        f.updateStatus({ kind: 'reconnect' });
        await drain(); await drain();
        if (answers) model.answered = step;
        // A newer session: the feed opens again under it. Theseus answered
        // the new session's bootstrap request, which settles a doubt.
        if (answers && token !== model.token) { Object.assign(model, { token, live: false, doubted: false }); renewed++; }
        did = answers ? 'renewal answered' : 'renewal not answered';
      }
      await drain();
      history.push(did); seen.add(did);
      if (model.at !== null) { if (expected()) shown++; else hidden++; }
      assert.equal(said(), expected(), `seed ${seed}, step ${step} (${did}): the status line says ${JSON.stringify(said())}, the rule says ${JSON.stringify(expected())}; steps: ${history.join(', ')}`);
      checked++;
    }
    for (const entry of pending) { entry.ending = 'success'; entry.gate.resolve(); }
    await new Promise(resolve => setTimeout(resolve, 2)); await Promise.all(pending.map(entry => entry.done)); await drain();
    f.runObservation('releaseToasts.dispose()');
  }
  assert.equal(checked, SEEDS * STEPS);
  assert.equal(peakHeld, MAX_HELD_READS, 'the driver still reaches overlapping held reads');
  // Every kind of step ran, and connection lines both showed and were hidden.
  assert.deepEqual([...seen].sort(), ['down', 'end: nothing', 'end: proxy', 'end: ranOut', 'end: refusal', 'end: session', 'end: success', 'message',
    'renewal answered', 'renewal not answered', 'start a bounded read', 'start a request', 'up']);
  assert.ok(shown > 50 && hidden > 50, `connection lines shown at ${shown} steps and hidden at ${hidden}`);
  assert.ok(doubted > 20 && renewed > 20, `the feed doubted ${doubted} times and opened again under a renewed session ${renewed} times`);
});

test('a renewed session leaves a message that was not about the connection, and writing that cannot be saved', async () => {
  const renewals = [], { f, live, answers } = restartable(renewals);
  await f.initialize(); await drain();
  await f.run(async () => { throw new AttemptError('This topic is closed.', 409, { error: { code: 'CONFLICT' } }); });
  f.editor.unavailable = true;
  f.events.length = 0; answers.push('renewed'); live.emit({ kind: 'refused' }); await drain();
  assert.equal(f.get('app-status').textContent, 'This topic is closed.');
  assert.equal(f.events.some(e => e[0] === 'schedule'), false, 'writing whose destination is unavailable is not saved');
});

test('updates refused for the session say so, reconnect by themselves, and retry once for each session', async () => {
  const renewals = [], { f, answers } = restartable(renewals);
  await f.initialize(); await drain();
  const requests = () => f.events.filter(e => e[0] === 'request').length;
  let before = requests();
  answers.push('renewed');
  f.updateStatus({ kind: 'reconnect' }); await drain();
  assert.equal(f.get('updates-message').textContent, '');
  assert.equal(f.runObservation("releaseToasts.warnings.get('updates').text"), 'Reconnecting to Theseus');
  assert.equal(f.runObservation('releaseToasts.updateAction.textContent'), 'Retry updates');
  assert.equal(requests() - before, 1, 'the stopped updates are tried again');
  // Refused again with the same session: not tried again by itself.
  before = requests(); answers.push('current');
  f.updateStatus({ kind: 'reconnect' }); await drain();
  assert.equal(requests() - before, 0);
  // The panel's retry uses the same reconnect handler.
  before = requests(); answers.push('current');
  await f.runObservation('releaseToasts.updateAction.onclick()'); await drain();
  assert.equal(requests() - before, 1);
  // Once updates have run again, a later refusal of the same session is tried again once.
  f.updateStatus({ kind: 'current' });
  before = requests(); answers.push('current');
  f.updateStatus({ kind: 'reconnect' }); await drain();
  assert.equal(requests() - before, 1, 'tried again after updates ran');
  before = requests(); answers.push('current');
  f.updateStatus({ kind: 'reconnect' }); await drain();
  assert.equal(requests() - before, 0, 'and only once');
  // Not answering yet: the button says so, and nothing else runs.
  before = requests();
  await f.get('updates-retry').onclick(); await drain();
  assert.equal(requests() - before, 0);
  assert.match(f.get('app-status').textContent, /not answering yet/);
});

// A refused source hides its Notebook title with its text, so a page the
// reader can no longer see does not keep saying what it was called.
test('a source refused on Retry hides its title along with its text', async () => {
  const f = fixture();
  const source = { source_ref: { kind: 'memory', id: 'n1', revision: 2 }, title: 'Private plan', author: 'tony', body: 'Secret words', attachments: [] };
  const modal = { source: { ...source }, sourceUnavailable: false, availabilityUnconfirmed: false, editors: { reply: { unavailable: false }, note: { unavailable: false } } };
  f.registry.current = modal;
  f.reader.hideUnavailableSource = () => f.events.push(['hidden']);
  f.api.view = async (name, args) => { if (name === 'source') throw Object.assign(Error('Forbidden'), { code: 'FORBIDDEN' }); return f.state(args.source_ref); };
  await f.retrySource();
  assert.equal(modal.sourceUnavailable, true);
  assert.deepEqual([modal.source.title, modal.source.body], ['Source unavailable', '']);
  assert.equal(f.events.filter(e => e[0] === 'hidden').length, 1);
  // Readable, but Core says this person may no longer see it: the same.
  const g = fixture(), shown = { source: { ...source }, sourceUnavailable: false, availabilityUnconfirmed: false, editors: { reply: { unavailable: false }, note: { unavailable: false } } };
  g.registry.current = shown;
  g.api.view = async (name, args) => name === 'source' ? { ...source, instance_id: 'fixture' } : { ...g.state(args.source_ref), source_available: false };
  await g.retrySource();
  assert.deepEqual([shown.sourceUnavailable, shown.source.title, shown.source.body], [true, 'Source unavailable', '']);
});

test('confirmed inline access resumes dirty save only after confirmation; no send or recovery replay', async () => {
  for (const recovery of [false, true]) {
    const f = fixture(), gate = defer(); f.editor.authorityRecovery = recovery;
    const read = async name => { await gate.promise; return name === 'topic' ? { topic: f.topic } : f.state(); };
    const running = f.checkInlineAvailability(read, () => true);
    assert.equal(f.editor.unavailable, true); assert.equal(f.events.some(e => e[0] === 'schedule'), false);
    gate.resolve(); await running;
    assert.equal(f.editor.unavailable, false); assert.equal(f.p.availabilityUnconfirmed, false);
    assert.equal(f.events.filter(e => e[0] === 'schedule').length, recovery ? 0 : 1);
    assert.equal(f.calls.some(c => c.kind), false);
  }
});

test('interrupted inline availability keeps access unconfirmed, releases checking and queues one fenced recheck', async () => {
  const f = fixture(), gate = defer(); let epoch = true;
  const running = f.checkInlineAvailability(async name => { await gate.promise; return name === 'topic' ? { topic: f.topic } : f.state(); }, () => epoch);
  epoch = false; gate.resolve(); await running;
  assert.equal(f.p.availabilityUnconfirmed, true); assert.equal(f.editor.unavailable, true);
  assert.equal(f.p.availabilityChecking, false); assert.equal(f.get('inline-retry').hidden, false);
  assert.equal(f.events.filter(e => e[0] === 'invalidate' && e[1] === 'availability').length, 1);
  assert.equal(f.events.some(e => e[0] === 'schedule'), false);
  await f.checkInlineAvailability(async name => name === 'topic' ? { topic: f.topic } : f.state(), () => true);
  assert.equal(f.p.availabilityUnconfirmed, false); assert.equal(f.editor.unavailable, false);
  assert.equal(f.events.filter(e => e[0] === 'schedule').length, 1); assert.equal(f.calls.some(c => c.kind), false);
});

test('superseded inline check cannot clear a newer check or accept for a replacement registered editor', async () => {
  const f = fixture(), old = defer(), next = defer();
  const read = gate => async name => { await gate.promise; return name === 'topic' ? { topic: f.topic } : f.state(); };
  const first = f.checkInlineAvailability(read(old), () => true), second = f.checkInlineAvailability(read(next), () => true);
  old.resolve(); await first; assert.equal(f.p.availabilityChecking, true); assert.equal(f.editor.unavailable, true);
  f.registry.sessions.set(f.editor.key, { editor: { ...f.editor } });
  next.resolve(); await second; assert.equal(f.editor.unavailable, true); assert.equal(f.p.availabilityUnconfirmed, true);
  assert.equal(f.events.some(e => ['schedule','invalidate'].includes(e[0])), false);
});

// The writing registered under its key, as the registry holds it.
const registered = (f, editor, underWay = () => false) => f.registry.sessions.set(editor.key, { editor, underWay });

test('a newly confirmed reply forces an acts read alongside the topic, once per local version', () => {
  for (const source of ['message', 'topic']) {
    const f = fixture();
    const confirm = (version, reply_to) => {
      f.editor.submissions.push({ id: 'reply-' + version, status: 'confirmed', authority: f.bootstrap.authority,
        snapshot: { reply_to }, receipt: { result: { topic: { version } } } });
      f.events.length = 0;
      f.changed(f.editor);
      f.changed(f.editor);
      return f.events.filter(([name]) => ['invalidate', 'request'].includes(name));
    };
    assert.deepEqual(confirm(1, null), [['invalidate', 'topic', 1], ['request']]);
    f.editor.context.sourceRef = { kind: source, id: source === 'message' ? 'm1' : 't1' };
    for (const version of [2, 3]) assert.deepEqual(confirm(version, source === 'message' ? null : 'm1'),
      [['invalidate', 'acts', 0, true], ['invalidate', 'topic', version], ['request']]);
  }
});

// Interrupted, refused and server-only replies never add manual recovery
// controls, whether the editor is in the Reader or a composer.
for (const status of ['preparing', 'prepared', 'refused', 'confirmed', 'unknown']) {
  test(`1402 no reply history or manual confirmation controls for ${status} replies`, () => {
    const f = fixture();
    const modal = { ...f.editor, key: 'modal', context: { ...f.editor.context, sourceRef: { kind: 'message', id: 'm1' } },
      submissions: [{ id: 'held', status }] };
    registered(f, modal); f.registry.current = { editors: { reply: modal } };
    f.registry.pending = () => ({ items: [{ id: 'other', send_status: 'unknown' }], next_cursor: 1, through: 5 });
    f.editor.submissions = [{ id: 'here', status }];
    f.changed(f.editor); f.changed(modal);
    for (const host of ['topic-pending', 'pending-submissions', 'inline-pending']) {
      assert.deepEqual(reviewLabels(f.get(host)), [], host);
    }
  });
}

test('preparing a reply again keeps its confirmation through busy destination reads', async () => {
  const f = fixture();
  const ref = { kind: 'message', id: 'correction-source' };
  const draft = { id: 'd', revision: 2, generation: 'b', body: 'Current private writing' };
  const rawBusy = new AttemptError('This read could not enter its bounded lane.', 503,
    { recorded: false, error: { code: 'SERVER_BUSY', retryable: true } });
  Object.assign(f.editor, { sourceRef: ref, localVersion: 2, clientCycleId: 'cycle' });
  f.editor.context.sourceRef = ref;
  f.p.source = { source_ref: ref, body: 'Original source' };
  f.get('version-review').showModal = function () { this.open = true; };
  let reads = 0, corrections = 0;
  f.api.view = async (name, args) => {
    if (name === 'editor_state') return { ...f.state(ref), draft };
    assert.equal(name, 'reply_destination');
    assert.equal(args.topic_id, f.topic.id);
    if (++reads === 1) throw rawBusy;
    return { instance_id: f.bootstrap.instance_id, topic: { ...f.topic, archived: false } };
  };
  f.registry.sessionFor = () => ({ correctPreparation: async (_item, reviewed, version, options) => {
    corrections++;
    assert.deepEqual(reviewed, draft);
    assert.equal(version, 2);
    assert.equal(options.stillReviewing(), true);
    assert.equal(options.replyArchiveConfirmed, false);
    throw rawBusy;
  } });
  const recipient = 'p-' + '3'.repeat(32);
  f.views.participants = [{ actor_id: recipient, kind: 'human', name: 'Sam' }];
  await f.runObservation(`showCorrection(registry.inline.editors.reply, {
    sourceRef: registry.inline.editors.reply.sourceRef, topicId: topic.id,
    snapshot: { body: 'Earlier reply', attachments: [], addressees: ['${recipient}'] }
  }, $('review-versions'), registry.inline)`);
  const controls = f.get('review-content').children;
  assert.match(controls[0].querySelector('p').textContent, /Addressed to Sam ·/);
  const prepare = controls.find(node => node.textContent === 'Prepare this reply again');
  const acknowledgement = controls.find(node => node.tagName === 'LABEL').children[0];
  assert.equal(prepare.disabled, true);
  acknowledgement.checked = true;
  acknowledgement.onchange();
  await prepare.onclick();
  assert.equal(reads, 2);
  assert.equal(corrections, 1);
  assert.equal(f.get('review-status').textContent, 'Try again in a moment.');
});

test('the page begins its run of the shell as it starts, with its own way to open a place and to retire', () => {
  const begun = [];
  fixture('https://fixture/?topic=t1', { shell: { begin: page => begun.push(page), ready() {}, go: () => false, topicChanged() {}, guardBackgroundReload() {} } });
  assert.equal(begun.length, 1, 'once, as the page starts');
  // updated (item 523): the page's way to say a move found another build while its writing is not yet safe;
  // refused: to say why it stayed when a move that waited on the build no longer has the guard's leave.
  assert.equal(begun[0].connectionNotice('Opening'), false, 'startup retains its own notice until the dot exists');
  assert.deepEqual(Object.keys(begun[0]).sort(), ['connectionNotice', 'open', 'refused', 'retire', 'sessionRefused', 'updated']);
  assert.ok(begun.every(page => ['connectionNotice', 'open', 'refused', 'retire', 'sessionRefused', 'updated'].every(name => typeof page[name] === 'function')));
});

test('a move the guard let go, refused as it is made, says why the page stayed where a refused move says it: by the topic line and in the Reader or New message sheet that is open', () => {
  for (const open of [null, 'reader', 'new-message-sheet']) {
    const begun = [], stayed = [], scrolled = [];
    const f = fixture('https://fixture/?topic=t1', { shell: { begin: page => begun.push(page), ready() {}, go: () => false, topicChanged() {}, guardBackgroundReload() {}, stayed: () => stayed.push('stayed') } });
    if (open) f.get(open).open = true;
    f.get('topic-navigation-status').scrollIntoView = how => scrolled.push(JSON.stringify(how));
    const why = Error('Keep this page open until your writing and selected images are safely saved, then choose the topic again.');
    begun[0].refused(why);
    assert.equal(f.get('topic-navigation-status').textContent, why.message, `${open}: the topic line says why`);
    assert.deepEqual(stayed, ['stayed'], `${open}: a press that went nowhere lands as a refused move's does`);
    const near = { reader: 'reader-notice', 'new-message-sheet': 'inline-notice' }[open];
    if (near) assert.deepEqual([f.get(near).textContent, scrolled], [why.message, []], `${open}: and so does the writing open over the page`);
    else assert.deepEqual([f.get('reader-notice').textContent, f.get('inline-notice').textContent, scrolled], ['', '', ['{"block":"nearest"}']], 'with nothing open, only the topic line says it, brought into view');
  }
});

test('a move that found another build says Theseus updated with a Reload that reloads, by the topic line and in the Reader or New message sheet that is open', () => {
  for (const open of [null, 'reader', 'new-message-sheet']) {
    const begun = [], reloads = [], scrolled = [];
    const f = fixture('https://fixture/?topic=t1', { shell: { begin: page => begun.push(page), ready() {}, go: () => false, topicChanged() {}, guardBackgroundReload() {} } });
    if (open) f.get(open).open = true;
    f.get('topic-navigation-status').scrollIntoView = how => scrolled.push(JSON.stringify(how));
    begun[0].updated(() => reloads.push('reload'));
    const said = id => { const line = f.get(id); return [line.textContent, line.children.filter(c => typeof c === 'object' && c.tagName === 'BUTTON')]; };
    const [words, [button]] = said('topic-navigation-status');
    assert.equal(words, 'Theseus updated.', open);
    assert.deepEqual([button.textContent, button.className, button.getAttribute('aria-label'), button.type], ['Reload', 'updated-reload', 'Reload Theseus', 'button']);
    button.onclick();
    assert.deepEqual(reloads, ['reload'], 'Reload asks for the load');
    const near = { reader: 'reader-notice', 'new-message-sheet': 'inline-notice' }[open];
    if (near) {
      const [there, [again]] = said(near);
      assert.equal(there, 'Theseus updated.', 'said where the person is writing');
      again.onclick();
      assert.deepEqual([reloads.length, scrolled], [2, []]);
    } else {
      assert.deepEqual([said('reader-notice')[0], said('inline-notice')[0], scrolled], ['', '', ['{"block":"nearest"}']], 'with nothing open, only the topic line says it, brought into view');
    }
  }
});

test('every application route reloads a restored closed document before accepting input',async()=>{
  for(const suffix of ['', '?workspace=w1','?new=outcome&intent=i','?workspace=w1&opening=o&opening_topic=t','?topic=t1']){
    const f=fixture('https://fixture/'+suffix),handler=f.events.find(e=>e[0]==='window-handler'&&e[1]==='pageshow');
    assert.ok(handler,'common pageshow listener exists before route initialization');handler[2]({persisted:false});assert.equal(f.events.some(e=>e[0]==='reload'),false);
    handler[2]({persisted:true});assert.equal(f.events.filter(e=>e[0]==='reload').length,1);
  }
});

test('outcome pages list unfinished openings from Core, not from browser storage',async()=>{
  const f=fixture('https://fixture/?workspace=w1');f.inject({api:f.api,bootstrap:f.bootstrap});
  f.api.view=async(name,args)=>{f.calls.push({name,args});return name==='workspace'?{instance_id:'fixture',workspace:{id:'w1',title:'Real outcome'}}:{instance_id:'fixture',items:[],next_cursor:null};};
  await f.initialize();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.events.filter(e=>e[0]==='unfinished'),[['unfinished','w1']]);
  assert.deepEqual(f.calls.filter(c=>c.name==='openings').map(c=>c.args),[{workspace_id:'w1',limit:20}]);
  assert.equal(f.events.some(e=>e[0]==='intent-journal'),false,'an outcome page does not consult browser-only pointers');
});
test('the opening route writes through a server-owned opening and never starts an editor registry',async()=>{
  const f=fixture('https://fixture/?workspace=w1&opening=o1&opening_topic=t9');f.inject({api:f.api,bootstrap:f.bootstrap});
  f.api.view=async(name,args)=>{f.calls.push({name,args});return name==='workspace'?{instance_id:'fixture',workspace:{id:'w1',title:'Real outcome'}}:{instance_id:'fixture',items:[],next_cursor:null};};
  await f.initialize();
  assert.deepEqual(f.events.find(e=>e[0]==='opening-draft')?.[1],{workspace:'w1',opening:'o1',topic:'t9'});
  assert.ok(f.events.some(e=>e[0]==='opening-load'));
  assert.equal(f.events.some(e=>['registry','journal','intent-journal'].includes(e[0])),false,'no EditorRegistry, recovery journal or prepared submission');
  assert.equal(f.get('body').dataset.ready,'true');
});

test('a topic page reports read-through only for what the person sees, and never their own messages', async () => {
  const f = fixture(); Object.assign(f.bootstrap.authority, { authority_id: 'a1', authority_epoch: 'e1' });
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const reads = () => f.calls.filter(c => c.kind === 'topic.read_through').map(c => JSON.parse(JSON.stringify(c.envelope)));
  const ranges = () => reads().map(e => [e.args.from_seq, e.args.seq]);
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: 'older', memoryCursor: null, newest: 0 });
  await f.initialize(); await settle();
  const [observer, middle] = f.observers;
  assert.deepEqual(JSON.parse(JSON.stringify(middle.options)), { rootMargin: '-50% 0px -50% 0px', threshold: 0 }, 'the second observer watches the middle line');
  const message = (seq, author = 'agent-a') => f.views.messages.set('m' + seq, { id: 'm' + seq, seq, author_id: author, body: 'Body ' + seq, topic_id: 't1' });
  const card = seq => observer.targets.find(target => target.dataset.seq === seq);
  const show = (shown, hidden = []) => {
    const away = seq => ({ target: card(seq), isIntersecting: false, intersectionRatio: 0, intersectionRect: { height: 0 }, rootBounds: { height: 0 } });
    if (hidden.length) middle.callback(hidden.map(away));
    observer.callback([...shown.map(seq => ({ target: card(seq), isIntersecting: true, intersectionRatio: 1, intersectionRect: { height: 40 }, rootBounds: { height: 600 } })),
      ...hidden.map(seq => ({ target: card(seq), isIntersecting: false, intersectionRatio: 0, intersectionRect: { height: 0 }, rootBounds: { height: 600 } }))]);
  };
  // The page loaded #20..#31; older history (an addressed #1, say) is not loaded.
  for (let seq = 20; seq <= 31; seq++) message(seq);
  f.views.newest = 31; f.paintViews('messages'); await settle();
  assert.deepEqual(reads(), [], 'painting messages reads nothing until a card is on screen');
  assert.equal(observer.targets.length, 12, 'each message card is observed');

  show([29, 30, 31]); await settle();
  assert.equal(reads().length, 1);
  const [first] = reads();
  assert.deepEqual({ ...first, operation_id: typeof first.operation_id }, { v: 1, instance_id: 'fixture', operation_id: 'string', kind: 'topic.read_through',
    target: { topic_id: 't1' }, expected: { authority: { authority_id: 'a1', authority_epoch: 'e1' } }, args: { from_seq: 29, seq: 31, seen_revisions: { m29: 1, m30: 1, m31: 1 } } });
  f.paintViews('messages'); await settle();
  assert.equal(reads().length, 1, 'repainting the same messages is not a new read');

  // A card only slightly in view is not read; one filling half the viewport is.
  observer.callback([{ target: card(28), isIntersecting: true, intersectionRatio: 0.1, intersectionRect: { height: 10 }, rootBounds: { height: 600 } }]); await settle();
  assert.deepEqual(ranges(), [[29, 31]], 'a sliver of a card is not read');
  observer.callback([{ target: card(28), isIntersecting: true, intersectionRatio: 0.4, intersectionRect: { height: 300 }, rootBounds: { height: 600 } }]); await settle();
  assert.deepEqual(ranges(), [[29, 31]], 'less than half of a card is not read by its own share');
  middle.callback([{ target: card(28), isIntersecting: true, intersectionRatio: 0, intersectionRect: { height: 0 }, rootBounds: { height: 0 } }]); await settle();
  assert.deepEqual(ranges(), [[29, 31], [28, 31]], 'a tall card across the middle of the viewport is read');

  // Visible but unfocused (a second display), or hidden: a new message is not read.
  message(32); f.views.newest = 32; f.paintViews('messages');
  f.document.focused = false; show([32]); await settle();
  f.document.focused = true; f.document.visibilityState = 'hidden'; show([32]); await settle();
  assert.deepEqual(ranges(), [[29, 31], [28, 31]], 'nothing is read without focus or while hidden');
  f.document.visibilityState = 'visible';
  const focus = f.events.filter(e => e[0] === 'window-handler' && e[1] === 'focus');
  assert.ok(focus.length); for (const handler of focus) handler[2]();
  await settle();
  assert.deepEqual(ranges().at(-1), [28, 32], 'focusing the page reads what is on screen');

  // Scrolled down into older history: a new message inserted above the viewport is not read.
  show([24, 25], [28, 29, 30, 31, 32]); await settle();
  assert.deepEqual(ranges().at(-1), [24, 25]);
  message(33); f.views.newest = 33; f.paintViews('messages'); await settle();
  assert.deepEqual(ranges().at(-1), [24, 25], 'a message added outside the viewport is not read');

  // The person's own messages settle nothing and are never reported.
  message(34, 'fixture-person'); message(35, 'fixture-person'); f.views.newest = 35; f.paintViews('messages');
  show([34, 35], [24, 25]); await settle();
  assert.deepEqual(ranges().at(-1), [24, 25], 'only the person\'s own messages on screen: nothing to report');
  assert.ok(ranges().every(([from]) => from >= 20), 'nothing below the loaded page is ever reported');

  const presentation = { source: { source_ref: { kind: 'message', id: 'm7' }, topic_id: 't1', seq: 26, author: 'agent-a' }, editors: {}, mode: 'reply' };
  const count = reads().length;
  f.registry.current = presentation; show([33]); await settle();
  assert.deepEqual(ranges().slice(count), [[26, 26]], 'under a Reader only the message it shows is read');
  f.registry.current = null; f.registry.options.closed(presentation); await settle();
  assert.deepEqual(ranges().at(-1), [33, 33], 'closing the Reader reads the cards on screen');

  // A reply and the message it answers read as one stack (reply-stacks.mjs):
  // each card in it on screen is read, not only the stack's newest.
  message(36); f.views.messages.set('m37', { ...f.views.messages.get('m36'), id: 'm37', seq: 37, body: 'Body 37', reply_to: 'm36', reply_to_author: 'agent-a', reply_to_excerpt: 'Body 36' });
  f.views.newest = 37; f.paintViews('messages'); await settle();
  assert.ok(card(36).parent !== f.get('messages') && card(37).parent !== f.get('messages'), 'both cards are in a stack');
  show([36, 37], [33]); await settle();
  assert.deepEqual(ranges().at(-1), [36, 37], 'both cards of the stack on screen are read');
});

// Links in a message's words, as the page paints them (docs/links.md).
const linksIn = node => (node.children ?? []).flatMap(child => [...(child.tagName === 'A' ? [child] : []), ...linksIn(child)]);
const clicked = (a, fields = {}) => {
  const event = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, stopped: false, prevented: false,
    stopPropagation() { this.stopped = true; }, preventDefault() { this.prevented = true; }, ...fields };
  a.handlers.click(event); return event;
};

test('a message card and the line a reply quotes show web links that press nothing under them; Notebook stays in cache', async () => {
  const f = fixture();
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize();
  f.views.messages.set('m1', { id: 'm1', seq: 1, author_id: 'fable', body: 'Preview: https://preview.example:5211/ — try it.', topic_id: 't1', sent_ms: null, reply_to: null });
  f.views.messages.set('m2', { id: 'm2', seq: 2, author_id: 'tony', body: 'See https://a.example/one and https://a.example/tw', preview: true, topic_id: 't1', sent_ms: null,
    reply_to: 'm1', reply_to_author: 'fable', reply_to_excerpt: 'Preview: https://preview.example:5211/ — try it.' });
  f.paintViews('messages');
  const card = id => entryIn(f, id);
  const part = (id, name) => card(id).children.find(node => String(node.className).split(' ').includes(name));
  const shown = node => linksIn(node).map(a => [a.textContent, a.href, a.target, a.rel]);
  assert.deepEqual(shown(part('m1', 'message-preview')), [['https://preview.example:5211/', 'https://preview.example:5211/', '_blank', 'noopener noreferrer']]);
  assert.deepEqual(shown(part('m2', 'message-preview')), [['https://a.example/one', 'https://a.example/one', '_blank', 'noopener noreferrer']],
    'an excerpt\'s last address may be cut, so it is words');
  assert.deepEqual(shown(part('m2', 'message-reply-to')), [['https://preview.example:5211/', 'https://preview.example:5211/', '_blank', 'noopener noreferrer']]);
  const press = clicked(linksIn(part('m1', 'message-preview'))[0]);
  assert.deepEqual([press.stopped, press.prevented], [true, false], 'the browser follows it, and the card under it hears nothing');
  f.views.memory.set('n1', { id: 'n1', seq: 1, title: 'Plan', body: 'Lives at https://docs.example/plan.', source_ref: { kind: 'memory', id: 'n1', revision: 1 } });
  f.paintViews('memory');
  assert.equal(f.get('memory-items').children.length, 0, 'Notebook body rendering at the bottom of the feed is retired');
  assert.equal(f.views.memory.get('n1').body, 'Lives at https://docs.example/plan.');
});

test('a link to a place in this Theseus opens it as the rail does, keeping writing that is not yet saved', async () => {
  const assigned = [];
  const location = Object.assign(new URL('https://fixture/?topic=t1'), { assign: url => assigned.push(url), reload() {} });
  const f = fixture('https://fixture/?topic=t1', { location });
  // As the topic rows' check does: writing not yet confirmed saved holds the move.
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  f.registry.keepEditorsLocal = async () => {};
  Object.assign(f.editor, { localVersion: 1, ackVersion: 0 }); Object.defineProperty(f.editor, 'dirty', { get: () => f.editor.ackVersion < f.editor.localVersion });
  f.registry.flush = async () => ({ recorded: false, status: 'unknown' });
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize(); await drain();
  f.views.messages.set('m1', { id: 'm1', seq: 1, author_id: 'fable', body: 'Carried on in https://fixture/?topic=t2 now.', topic_id: 't1', sent_ms: null, reply_to: null });
  f.paintViews('messages');
  const [a] = linksIn(entryIn(f, 'm1'));
  assert.deepEqual([a.href, a.target ?? ''], ['?topic=t2', ''], 'it stays in this tab');
  const press = clicked(a);
  assert.deepEqual([press.stopped, press.prevented], [true, true], 'the page opens it, not the browser');
  await drain();
  assert.deepEqual(assigned, [], 'writing not confirmed saved holds the move');
  assert.equal(f.editor.draft.body, 'kept');
  assert.match(f.get('topic-navigation-status').textContent, /not confirmed saved/);
  assert.equal(clicked(a, { metaKey: true }).prevented, false, 'a Cmd-click is the browser\'s own, to a new tab');
  f.registry.flush = async () => { f.editor.ackVersion = 1; return { recorded: true, status: 'committed' }; };
  clicked(a); await drain();
  assert.deepEqual(assigned, ['?topic=t2'], 'saved, it goes to the topic');
});

test('the version review closes on a press outside it, as Keep both for now does, and not on one inside', async () => {
  const f = fixture();
  const review = f.get('version-review');
  Object.assign(review, { showModal() { this.open = true; }, close() { this.open = false; },
    getBoundingClientRect: () => ({ left: 300, right: 1100, top: 100, bottom: 700 }), querySelector: () => null });
  f.registry.recoveryCandidates = async (editor, options, shown) => { const page = { items: [], nextCursor: null }; shown(page, false); return page; };
  await f.showVersions(f.editor, f.get('opener'), f.p);
  assert.equal(review.open, true);
  // Settings and version review both listen on the window. Dispatch
  // to all listeners as the browser does, regardless of mount order.
  const listeners = f.events.filter(e => e[0] === 'window-handler' && e[1] === 'pointerdown');
  assert.ok(listeners.length, 'the page listens for a press outside the version review');
  const press = (x, y) => {
    const event = { target: review, clientX: x, clientY: y, button: 0, isPrimary: true };
    for (const [, , down] of listeners) down(event);
    review.handlers.click(event);
  };
  press(700, 400);
  assert.equal(review.open, true, 'a press inside keeps it open');
  press(50, 400);
  assert.equal(review.open, false, 'a press on the backdrop closes it');
  assert.equal(f.document.activeElement, f.get('opener'), 'the focus goes back to what opened it');
});

// Exercise the legacy cases with the same pending records. None of these
// states should recreate a manual recovery control or trap the reader.
function doubtful(f, { composer = 'shown' } = {}) {
  f.registry.inline = null;
  f.registry.pending = () => ({ items: [{ id: 'from-phone', send_status: 'unknown' }], next_cursor: null, through: 1 });
  f.registry.keepEditorsLocal = async () => {}; f.registry.flush = async () => null; f.editor.dirty = false;
  // The page's own HTML hides the composer until it loads or fails.
  if (composer === 'loading') f.get('inline-composer').hidden = true;
}
const reviewLabels = el => el.children.flatMap(c => [c.textContent, ...reviewLabels(c)]).filter(t => /^(Review .+ repl|Check confirmation|Set aside)/.test(t ?? ''));
const leaving = f => f.owners().topicNavigation.openTarget({ kind: 'topic', id: 't2' }, 'Second').then(() => null, error => error.message);

test('a topic composer that failed after registering shows its reply\'s Review button in the composer, and leaving goes at once', async () => {
  const f = fixture(); doubtful(f);
  f.registry.initializeInline = async () => { throw Error('This device could not read its saved versions'); };
  await f.initialize();
  assert.match(f.get('inline-notice').textContent, /New message is unavailable/);
  assert.deepEqual(reviewLabels(f.get('inline-pending')), []);
  assert.deepEqual(reviewLabels(f.get('topic-pending')), [], 'the title stays clear too');
  assert.equal(await leaving(f), null, 'leaving goes at once, the reply in doubt kept');
  assert.deepEqual(reviewLabels(f.get('inline-pending')), []);
});

test('while the topic composer is still loading, its reply in doubt has its Review button under the title, then in the composer, and leaving goes at once', async () => {
  const f = fixture(); doubtful(f, { composer: 'loading' });
  const held = defer(), asked = defer();
  f.registry.initializeInline = () => { asked.resolve(); return held.promise; };
  const started = f.initialize(); await asked.promise;
  f.changed(f.editor); // registered, so the page is told; the composer is not there yet
  assert.deepEqual(reviewLabels(f.get('topic-pending')), []);
  assert.deepEqual(reviewLabels(f.get('inline-pending')), []);
  assert.equal(await leaving(f), null, 'leaving goes at once');
  // Neither source gets a manual confirmation control.
  const message = { ...f.editor, key: 'm1', context: { kind: 'reply', topicId: 't1', sourceRef: { kind: 'message', id: 'm1' } } };
  registered(f, message); f.changed(message);
  assert.deepEqual(f.get('topic-pending').children.map(host => host.dataset.key), []);
  assert.equal(await leaving(f), null, 'leaving goes at once with both in doubt');
  assert.deepEqual(f.get('topic-pending').children.map(host => host.dataset.key), [], 'the title still holds no buttons');
  // Showing the composer cannot revive those controls.
  f.registry.inline = f.p; f.owners().inline.show(f.p);
  assert.deepEqual(reviewLabels(f.get('inline-pending')), []);
  assert.deepEqual(f.get('topic-pending').children.map(host => host.dataset.key), []);
  held.resolve(f.p); await started;
});

test('a loaded topic composer and a message\'s writing each show their Review button, and leaving goes at once', async () => {
  const f = fixture(); doubtful(f);
  const message = { ...f.editor, key: 'm1', context: { kind: 'reply', topicId: 't1', sourceRef: { kind: 'message', id: 'm1' } } };
  registered(f, message);
  f.registry.initializeInline = async () => { f.registry.inline = f.p; f.owners().inline.show(f.p); return f.p; };
  await f.initialize(); f.changed(message);
  assert.deepEqual(reviewLabels(f.get('inline-pending')), []);
  assert.deepEqual(reviewLabels(f.get('topic-pending')), []);
  assert.equal(await leaving(f), null);
});

test('leaving with replies in doubt goes at once, sends nothing and discards nothing (item 547)', async () => {
  const f = fixture(); doubtful(f);
  f.registry.initializeInline = async () => { f.registry.inline = f.p; f.owners().inline.show(f.p); return f.p; };
  await f.initialize();
  f.registry.pending = () => ({ items: [{ id: 'a', send_status: 'unknown' }, { id: 'b', send_status: 'unknown' }], next_cursor: null, through: 2 });
  const sent = f.registry.send, discarded = [];
  f.registry.send = () => assert.fail('leaving sends nothing');
  f.registry.discard = (...args) => { discarded.push(args); };
  assert.equal(await leaving(f), null, 'leaving goes at once');
  assert.deepEqual([discarded, [...f.registry.doubt(f.editor).ids]], [[], ['a', 'b']], 'nothing discarded; both replies still in doubt');
  assert.equal(f.registry.doubt(f.editor, { localOnly: true }).count, 0, 'foreign sends cannot hold the local box open');
  f.registry.send = sent;
});

// The registry holds one writing per key. A notice about any other editor
// (one a recovered version replaced, say) draws the registered writing's
// buttons, and an editor never registered draws none.
test('a notice about an editor that is not the registered writing draws the registered writing\'s Review button', async () => {
  const f = fixture(); doubtful(f);
  f.registry.pending = () => ({ items: [], next_cursor: null, through: 0 });
  f.registry.initializeInline = async () => { f.registry.inline = f.p; f.owners().inline.show(f.p); return f.p; };
  await f.initialize();
  const restored = { ...f.editor, draft: { ...f.editor.draft }, submissions: [{ id: 'refused-1', status: 'refused', snapshot: { body: 'earlier reply' } }] };
  registered(f, restored); f.p.editors.reply = restored;
  const stranger = { ...f.editor, key: 'm9', submissions: [{ id: 'x', status: 'refused' }], context: { kind: 'reply', topicId: 't1', sourceRef: { kind: 'message', id: 'm9' } } };
  const replacedWithDoubt = { ...f.editor, submissions: [{ id: 'kept-there', status: 'refused' }] };
  assert.deepEqual([replacedWithDoubt, stranger].map(editor => f.registry.doubt(editor).count), [0, 0], 'an editor not registered, under its key or none, is in doubt about nothing');
  for (const told of [f.editor, stranger, restored]) {
    f.changed(told);
    assert.deepEqual(reviewLabels(f.get('inline-pending')), []);
    assert.deepEqual(reviewLabels(f.get('topic-pending')), [], 'and an editor never registered draws none');
  }
  assert.equal(await leaving(f), null);
});


test('a notice about writing whose registration failed, still in the composer, draws only the buttons and throws nothing', async () => {
  const f = fixture(); doubtful(f);
  f.registry.initializeInline = async () => { f.registry.inline = f.p; f.owners().inline.show(f.p); return f.p; };
  await f.initialize();
  assert.deepEqual(reviewLabels(f.get('inline-pending')), []);
  const { uploads } = f.registry.sessionFor(f.editor);
  f.registry.sessionFor = editor => { if (f.registry.sessions.get(editor.key)?.editor !== editor) throw Error('This writing is not registered in this document.'); return { uploads }; };
  f.registry.sessions.delete(f.editor.key); // Recover this version took it out, and the recovered copy could not register
  assert.doesNotThrow(() => f.changed(f.editor), 'the notice changes nothing about writing no longer registered');
  assert.deepEqual(reviewLabels(f.get('inline-pending')), [], 'and nothing registered there has a button');
});

// The Reader draws its writing's button as it shows, before any notice.
test('a message\'s Reader shows its writing\'s Review button as it opens', async () => {
  const reader = { narrow: { addEventListener() {} }, dialog: { open: false }, notice() {}, paintOffer() {}, paintStatus() {}, paintOrigin() {}, drawSource() {}, drawAttachments() {}, hideUnavailableSource() {},
    show(source, sessions) { this.sessions = sessions; this.paintPending(); }, paintPending() { this.callbacks.renderPending(this.host, this.sessions.reply); } };
  const f = fixture('https://fixture/?topic=t1', { Reader: class { constructor(callbacks) { reader.callbacks = callbacks; return reader; } } });
  reader.host = f.get('pending-submissions');
  await f.initialize();
  const modal = { ...f.editor, key: 'm1', submissions: [{ id: 'refused-1', status: 'refused' }], context: { kind: 'reply', topicId: 't1', sourceRef: { kind: 'message', id: 'm1' } } };
  registered(f, modal);
  const reading = { token: 1, source: { instance_id: 'fixture', source_ref: { kind: 'message', id: 'm1' }, topic_id: 't1', title: 'm1', body: '', attachments: [] },
    editors: { reply: modal }, mode: 'reply', opener: null, mark: null };
  f.registry.current = reading;
  await f.registry.options.present(reading);
  assert.equal(f.get('pending-submissions').children.length, 0);
});

// Recover this version (EditorRegistry.adoptCandidate, its real call order:
// the restored writing registers and the page is told, the presentation
// shows it, and then the page is told about the editor it replaced). The
// recovered copy holds a refused reply, so its button stays, and leaving
// names it.
function recovering(f, old) {
  const R = f.registry, uploads = { current: () => [], running: new Map(), status: () => 'Ready' };
  const restored = { ...old, draft: { ...old.draft }, submissions: [{ id: 'refused-1', status: 'refused', snapshot: { body: 'earlier reply' } }] };
  Object.assign(R.sessions.get(old.key), { attempts: [], uploads });
  R.sessionFor = editor => R.sessions.get(editor.key);
  R.isCurrent = p => !!p && R.interactive === p;
  R.api = { view: async () => ({}) }; R.validateState = () => {}; R.journal = { adopt: async () => {} };
  R.changed = R.options.changed;
  R.register = async () => { R.sessions.set(old.key, { editor: restored, attempts: [], uploads, underWay: () => false }); R.changed(restored); return restored; };
  return restored;
}

test('Recover this version in the topic composer keeps the Review button of the refused reply it brings back, and leaving goes at once', async () => {
  const f = fixture(); doubtful(f);
  f.registry.pending = () => ({ items: [], next_cursor: null, through: 0 });
  f.registry.initializeInline = async () => { f.registry.inline = f.p; f.owners().inline.show(f.p); return f.p; };
  await f.initialize();
  assert.deepEqual(reviewLabels(f.get('inline-pending')), [], 'nothing in doubt before the recovery');
  const restored = recovering(f, f.editor);
  f.registry.present = f.registry.options.present;
  assert.equal(await EditorRegistry.prototype.adoptCandidate.call(f.registry, f.editor, { id: 'c1', stamp: 's1' }, f.p), restored);
  await new Promise(setImmediate);
  assert.deepEqual(reviewLabels(f.get('inline-pending')), []);
  assert.equal(await leaving(f), null, 'leaving goes at once');
});

test('Recover this version in a message\'s Reader keeps the refused reply\'s Review button under the title once the Reader closes', async () => {
  const f = fixture(); doubtful(f);
  f.registry.pending = () => ({ items: [], next_cursor: null, through: 0 });
  f.registry.initializeInline = async () => { f.registry.inline = f.p; f.owners().inline.show(f.p); return f.p; };
  await f.initialize();
  const old = { ...f.editor, key: 'm1', submissions: [], draft: { ...f.editor.draft }, context: { kind: 'reply', topicId: 't1', sourceRef: { kind: 'message', id: 'm1' } } };
  registered(f, old); f.changed(old);
  const reading = { surface: 'reader', editors: { reply: old }, source: { source_ref: old.context.sourceRef } };
  f.registry.current = reading;
  recovering(f, old); f.registry.present = () => {};
  await EditorRegistry.prototype.adoptCandidate.call(f.registry, old, { id: 'c1', stamp: 's1' }, reading);
  f.registry.current = null; // the Reader closes
  assert.deepEqual(reviewLabels(f.get('topic-pending')), []);
  assert.equal(await leaving(f), null, 'leaving goes at once');
});

// Exercise transitions on the real registry, composer and navigation guard.
// Leaving waits only for an active send or writing that is not yet safe.

// The server's record for the run: each source's draft and replies, and every
// recorded operation. Each prepare and send waits for the run to answer it,
// and a named read can be made to fail once.
function smallCore(instanceId) {
  const sources = new Map(), operations = new Map(), held = [], failing = new Set();
  let seq = 0, made = 0;
  const fresh = prefix => `${prefix}-${++made}`;
  const source = ref => {
    const key = JSON.stringify([ref.kind, ref.id]);
    if (!sources.has(key)) sources.set(key, { ref: structuredClone(ref), draft: null, replies: [] });
    return sources.get(key);
  };
  const recorded = (envelope, status, body) => ({ recorded: true, instance_id: instanceId, operation_id: envelope.operation_id, kind: envelope.kind, status, ...body });
  // The replies not sent, oldest first and paged, and the highest place of any.
  const page = (s, { cursor = null, limit = 20 } = {}) => {
    const unsent = s.replies.filter(reply => reply.send_status !== 'committed' && (cursor === null || reply.seq > cursor)), items = unsent.slice(0, limit);
    return { instance_id: instanceId, items: structuredClone(items), next_cursor: unsent.length > limit ? items.at(-1).seq : null,
      through: s.replies.reduce((top, reply) => Math.max(top, reply.seq), 0) };
  };
  const reply = id => [...sources.values()].flatMap(s => s.replies).find(item => item.id === id);
  function apply(envelope, outcome) {
    const { kind, target, expected, args } = envelope;
    let receipt;
    if (kind === 'draft.save') {
      const s = source(args.source_ref), revision = (expected.draft_revision ?? 0) + 1;
      s.draft = { id: target.draft_id, generation: args.generation, revision, source_ref: structuredClone(args.source_ref), topic_id: args.topic_id };
      receipt = recorded(envelope, 'committed', { result: { draft_id: target.draft_id, generation: args.generation, draft_revision: revision } });
    } else if (kind === 'submission.prepare') {
      const s = [...sources.values()].find(s => s.draft?.id === args.draft_id);
      if (outcome === 'refuse' || !s) receipt = recorded(envelope, 'rejected', { error: { code: 'FORBIDDEN', message: 'Not allowed here.' } });
      else {
        const item = { id: args.submission_id, seq: ++seq, send_status: 'unknown', source_ref: structuredClone(s.ref), topic_id: target.topic_id,
          send_operation_id: args.send_operation_id, prepare_operation_id: envelope.operation_id, authority: structuredClone(expected.authority) };
        s.replies.push(item);
        const next = { id: fresh('draft'), generation: fresh('generation'), revision: 1 };
        s.draft = { ...next, source_ref: structuredClone(s.ref), topic_id: target.topic_id };
        receipt = recorded(envelope, 'committed', { result: { submission_id: item.id, send_operation_id: item.send_operation_id, next_draft: next, seq: item.seq } });
      }
    } else if (kind === 'message.send') {
      const item = reply(args.submission_id);
      item.send_status = outcome === 'refuse' ? 'rejected' : 'committed';
      receipt = outcome === 'refuse' ? recorded(envelope, 'rejected', { error: { code: 'FORBIDDEN', message: 'Not sent.' } })
        : recorded(envelope, 'committed', { result: { submission_id: item.id } });
    } else throw Error(`The small Core has no ${kind}.`);
    operations.set(envelope.operation_id, receipt);
    return structuredClone(receipt);
  }
  const api = {
    bootstrap: async () => ({ instance_id: instanceId, authority: structuredClone(BOOT.authority) }),
    view: async (name, args) => {
      if (failing.delete(name)) throw Error(`The ${name} read failed.`);
      if (name === 'editor_state') {
        const s = source(args.source_ref);
        return { instance_id: instanceId, source_ref: structuredClone(args.source_ref), destination: { topic_id: args.topic_id ?? null }, source_available: true,
          destination_available: true, draft: structuredClone(s.draft), note: null, mark: null, submissions: page(s, args) };
      }
      if (name === 'submissions') return page(source(args.source_ref), args);
      if (name === 'source') return { instance_id: instanceId, source_ref: structuredClone(args), topic_id: 't1', title: args.id, body: '', attachments: [] };
      if (name === 'operation') return structuredClone(operations.get(args.operation_id) ?? { instance_id: instanceId, operation_id: args.operation_id, status: 'unknown', recorded: false });
      return { instance_id: instanceId, items: [], next_cursor: null };
    },
    command: async envelope => {
      if (envelope.kind === 'draft.save') return apply(envelope);
      const answer = {}; answer.promise = new Promise((resolve, reject) => Object.assign(answer, { resolve, reject }));
      held.push({ envelope, answer }); return answer.promise;
    },
  };
  // The run answers the oldest act waiting: recorded and answered, refused,
  // recorded with its answer lost, or lost before Core recorded it.
  const answer = outcome => {
    const { envelope, answer } = held.shift();
    if (outcome === 'lost before') return answer.reject(Error('The answer was lost.'));
    const receipt = apply(envelope, outcome === 'refuse' ? 'refuse' : 'commit');
    if (outcome === 'lost after') answer.reject(Error('The answer was lost.')); else answer.resolve(receipt);
  };
  // A reply from another device: never landed, sent, or refused.
  const phone = (ref, sendStatus) => {
    const s = source(ref);
    s.replies.push({ id: fresh('phone'), seq: ++seq, send_status: sendStatus, source_ref: structuredClone(s.ref), topic_id: 't1',
      send_operation_id: fresh('send'), prepare_operation_id: fresh('prepare'), authority: structuredClone(BOOT.authority) });
  };
  return { api, held, failing, answer, phone, fresh };
}
const BOOT = { instance_id: 'fixture', actor: 'fixture-person', actor_kind: 'human',
  authority: { authority_id: 'runtime-1', authority_epoch: 'epoch-1', continuity: 'initial' } };

// Mulberry32 (seeded, above): the same seed is the same run.

async function reviewRun(seed, tally, steps = 30) {
  const random = seeded(seed), pick = list => list[Math.floor(random() * list.length)], chance = p => random() < p;
  const core = smallCore(BOOT.instance_id), rows = new Map(), failingOwn = new Set();
  const journal = new RecoveryJournal({
    put: async row => { rows.set(row.id, structuredClone(row)); },
    get: async id => { if (failingOwn.delete(id)) throw Error('This device could not read its saved writing.'); return structuredClone(rows.get(id)); },
    forEditor: async key => { if (key === topicKey && gate) await gate.promise; return [...rows.values()].filter(row => row.editorKey === key).map(row => structuredClone(row)); },
    currentCandidates: async (key, ids) => ids.map(id => rows.get(id)).filter(row => row?.editorKey === key).map(row => structuredClone(row)),
    removeExact: async (id, stamp) => rows.get(id)?.stamp === stamp ? rows.delete(id) : false,
    adopt: async (key, candidate) => {
      const adopted = { ...structuredClone(rows.get(candidate.id)), id: journal.id(key), writerId: journal.writerId, stamp: core.fresh('adopted') };
      rows.set(adopted.id, adopted); return structuredClone(adopted);
    },
  }, 'this-tab');
  const topicKey = JSON.stringify([BOOT.instance_id, BOOT.actor, 'reply', 'topic', 't1', 't1']);
  // The composer's first read of its saved versions waits for the run, so the
  // topic's writing is registered while the composer is still loading.
  let gate = { promise: null }; gate.promise = new Promise((resolve, reject) => Object.assign(gate, { resolve, reject }));
  const reader = { narrow: { addEventListener() {} }, dialog: { open: false }, sessions: null, presentation: null, layoutChoice: null, host: null,
    notice() {}, paintOffer() {}, paintStatus() {}, hideUnavailableSource() {}, drawSource() {}, drawAttachments() {}, paintOrigin() {},
    get editor() { return this.sessions?.[this.presentation?.mode ?? 'reply']; },
    show(source, sessions, { presentation } = {}) { this.sessions = sessions; this.presentation = presentation; this.dialog.open = true; this.paintPending(); },
    paintPending() { this.callbacks.renderPending(this.host, this.sessions.reply); this.paintStatus(); },
    finishClose() { this.dialog.open = false; this.sessions = null; } };
  let registry;
  const made = defer();
  const f = fixture('https://fixture/?topic=t1', {
    openJournal: async () => journal,
    EditorRegistry: class { constructor(options) { registry = new EditorRegistry({ ...options, api: core.api, bootstrap: BOOT, pendingPageSize: 2,
      timers: { setTimeout: () => 0, clearTimeout() {}, now: () => 0 } }); made.resolve(); return registry; } },
    Reader: class { constructor(callbacks) { reader.callbacks = callbacks; return reader; } },
  });
  reader.host = f.get('pending-submissions');
  // The page's own HTML hides the composer until it loads or fails.
  f.api.bootstrap = async () => structuredClone(BOOT);
  f.get('inline-composer').hidden = true;
  const started = f.initialize();
  const trail = [], replaced = [];
  const settle = async () => { for (let n = 0; n < 4; n++) await new Promise(setImmediate); };
  const attempt = async (name, act) => { try { await act(); trail.push(name); } catch (error) { trail.push(`${name} (refused: ${error.message})`); } };
  const writings = () => [...registry.sessions.values()].map(session => session.editor).filter(editor => editor.context.kind === 'reply');
  const front = () => registry.current ? [registry.current, registry.current.editors.reply] : registry.inline ? [registry.inline, registry.inline.editors.reply] : [];
  await Promise.race([made.promise, started]);
  assert.ok(registry, `seed ${seed}: the page made its registry`);
  await settle();
  let leaves = 0;
  const check = async () => {
    await settle();
    const why = `seed ${seed} after: ${trail.join(' → ')}`;
    for (const host of ['topic-pending', 'pending-submissions', 'inline-pending']) {
      assert.equal(f.get(host).children.length, 0, `no manual controls in ${host}: ${why}`);
    }
    // The guard, to a topic not chosen before.
    const going = registry.hasInFlightSend, title = `Topic ${++leaves}`;
    const words = await f.owners().topicNavigation.openTarget({ kind: 'topic', id: `t-${leaves}` }, title).then(() => null, error => error.message);
    await settle();
    const now = writings().filter(editor => registry.doubt(editor).count);
    if (going) assert.equal(words, 'Wait for the send to finish before changing topics.', `leaving waits: ${why}`);
    else if (words === null) {
      // Free to leave, it goes at once, replies in doubt or none (item 547).
      tally[now.length ? 'leftInDoubt' : 'left']++;
    } else {
      // Writing not yet safe on this device or in Theseus holds the move first, and names no button.
      assert.doesNotMatch(words, /Review/, `leaving held for the writing: ${why}`);
      tally.held++;
    }
    assert.equal(f.get('topic-pending').children.length, 0, `under the title once leaving asked: ${why}`);
  };
  await check();
  for (let n = 0; n < steps; n++) {
    const kind = pick(['open', 'open', 'close', 'send', 'send', 'answer', 'answer', 'answer', 'phone', 'phone', 'phone', 'check', 'more', 'more', 'replace', 'stale', 'load']);
    if (kind === 'open') {
      const id = pick(['m1', 'm2', 'm3']), fail = chance(0.2);
      if (fail) core.failing.add('editor_state');
      await attempt(`open ${id}${fail ? ' (its read fails)' : ''}`, () => registry.open({ kind: 'message', id }, { topicId: 't1' }));
      core.failing.delete('editor_state');
    } else if (kind === 'close') {
      if (registry.current) await attempt('close', () => registry.close(registry.current, { explicit: true }));
    } else if (kind === 'send') {
      const [p, editor] = front();
      if (p) await attempt(`send from ${editor.context.sourceRef.id}`, () => {
        editor.edit({ body: `Reply ${n}` });
        registry.send(editor, { presentation: p, stay: true }).catch(error => trail.push(`(its send ended: ${error.message})`));
      });
    } else if (kind === 'answer') {
      if (core.held.length) { const outcome = pick(['commit', 'commit', 'refuse', 'lost after', 'lost before']); trail.push(`${core.held[0].envelope.kind} ${outcome}`); core.answer(outcome); }
    } else if (kind === 'phone') {
      const ref = pick([{ kind: 'topic', id: 't1' }, { kind: 'message', id: 'm1' }, { kind: 'message', id: 'm2' }]), status = pick(['unknown', 'unknown', 'committed', 'rejected']);
      core.phone(ref, status); trail.push(`a reply from the phone to ${ref.id}, ${status}`);
    } else if (kind === 'check') {
      const editor = pick(writings()), fail = chance(0.2);
      const ids = editor?.submissions.filter(item => !item.detached) ?? [];
      if (ids.length) {
        if (fail) core.failing.add('operation');
        // A check of a reply still going waits behind its send, as on the page.
        const name = `check confirmation in ${editor.context.sourceRef.id}${fail ? ' (its read fails)' : ''}`;
        await attempt(name, () => { registry.checkConfirmation(editor, pick(ids), { background: true }).catch(error => trail.push(`(${name} ended: ${error.message})`)).finally(() => core.failing.delete('operation')); });
      }
    } else if (kind === 'more') {
      const editor = writings().find(editor => registry.pending(editor).next_cursor !== null), fail = chance(0.2);
      if (editor) {
        if (fail) core.failing.add('submissions');
        await attempt(`more replies in ${editor.context.sourceRef.id}${fail ? ' (its read fails)' : ''}`, () => registry.morePending(editor));
        core.failing.delete('submissions');
      }
    } else if (kind === 'replace') {
      // Recover this version: a saved copy from another tab holding a refused
      // reply replaces the writing in front; or its registration fails, and
      // nothing is registered under that key.
      const [p, editor] = front();
      // Review versions cannot choose an entry while startup is still listing them.
      if (p && editor.openingRecovery !== 'checking' && registry.sessions.get(editor.key)?.editor === editor) {
        const copy = new Editor(editor.context, { id: core.fresh('draft'), revision: 0, generation: core.fresh('generation') });
        copy.edit({ body: 'Earlier reply' });
        const refused = copy.beginPrepare({ prepareOperationId: core.fresh('prepare'), sendOperationId: core.fresh('send'), submissionId: core.fresh('refused') });
        copy.acceptPreparation({ recorded: true, instance_id: BOOT.instance_id, operation_id: refused.prepareOperationId, kind: 'submission.prepare', status: 'rejected', error: { code: 'FORBIDDEN', message: 'Not allowed here.' } });
        const row = { id: JSON.stringify([editor.key, 'other-tab']), editorKey: editor.key, writerId: 'other-tab', scope: JSON.stringify([BOOT.instance_id, BOOT.actor]),
          active: 1, stamp: core.fresh('stamp'), snapshot: copy.snapshot() };
        rows.set(row.id, row);
        const unregister = chance(0.3);
        if (unregister) failingOwn.add(journal.id(editor.key));
        await attempt(`replace ${editor.context.sourceRef.id}${unregister ? ' (and its registration fails)' : ''}`, () => registry.adoptCandidate(editor, { id: row.id, stamp: row.stamp }, p));
        failingOwn.delete(journal.id(editor.key));
        if (registry.sessions.get(editor.key)?.editor !== editor) replaced.push(editor);
      }
    } else if (kind === 'stale') {
      // An editor no longer registered: a notice about it, and acts through it, change nothing.
      const old = pick(replaced);
      if (old) {
        assert.doesNotThrow(() => registry.changed(old), `a notice about a replaced writing: seed ${seed}`);
        assert.throws(() => registry.checkConfirmation(old, {}), /not registered/, `Confirmation through a replaced writing: seed ${seed}`);
        await assert.rejects(registry.morePending(old), /not registered/, `More through a replaced writing: seed ${seed}`);
        trail.push(`a notice, Check confirmation and More through a replaced ${old.context.sourceRef.id}`);
      }
    } else if (kind === 'load' && gate) {
      const fail = chance(0.25), opening = gate; gate = null;
      trail.push(fail ? 'the composer fails to load' : 'the composer loads');
      if (fail) opening.reject(Error('This device could not read its saved versions.')); else opening.resolve();
    }
    await check();
  }
  // Every act still waiting is answered, so nothing is left running.
  if (gate) gate.resolve();
  while (core.held.length) { core.answer('commit'); await settle(); }
  await started; await settle();
  registry.dispose();
  return trail;
}

test('after every step of a random run, the Review buttons are the registry\'s one answer, and a reply in doubt never holds the reader', async () => {
  const seen = [], tally = { leftInDoubt: 0, left: 0, held: 0 };
  // A writing whose registration failed cannot be kept by a step or a close: the page says so, and the registry's console warning is quiet here.
  const warn = console.warn; console.warn = () => {};
  try { for (let seed = 1; seed <= 60; seed++) seen.push(...await reviewRun(seed, tally)); } finally { console.warn = warn; }
  // The runs reach every kind of step, the refusals and failures among them, and leaving goes with replies in doubt and with none.
  console.log('# leaving:', JSON.stringify(tally));
  for (const kind of ['open m1', 'close', 'send from', 'submission.prepare commit', 'submission.prepare refuse', 'submission.prepare lost', 'message.send commit',
    'message.send refuse', 'message.send lost', 'a reply from the phone', 'check confirmation', 'more replies', 'replace m1', 'replace t1', 'a notice',
    'the composer loads', 'the composer fails']) assert.ok(seen.some(step => step.startsWith(kind)), `no run reached ${kind}`);
  for (const part of ['(its read fails)', '(and its registration fails)', '(refused: Return to this writing before sending.)']) assert.ok(seen.some(step => step.includes(part)), `no run reached ${part}`);
  assert.ok(tally.leftInDoubt > 100 && tally.left > 100, 'leaving goes, with replies in doubt and without, many times');
});

// 880 uses this file's actual app loader and the real TopicViews renderer.
// Only transport and the device journal are held in memory; no store opens.
function startup880(t, { answers = {}, journalError = null, prerequisites = false } = {}) {
  const names = ['topic_messages', 'memory_items', 'colors', 'journal', ...(prerequisites ? ['workspace', 'wakes', 'workspace_members'] : [])];
  const gates = new Map(names.map(name => [name, defer()])), asked = [], baselines = [];
  let closes = 0, settled = false, f;
  const opened = { close() { closes++; } };
  f = fixture('https://fixture/?topic=t1', {
    TopicViews,
    initialViews: async () => { baselines.push('feed'); return {}; },
    actorBaseline: async () => { baselines.push('actor'); return null; },
    openJournal: async options => {
      asked.push({ name: 'journal', args: options });
      await gates.get('journal').promise;
      if (journalError) throw journalError;
      return opened;
    },
  });
  const message = { id: 'm880', seq: 1, topic_id: 't1', author_id: 'fixture-writer', body: 'Message words 880', sent_ms: null, reply_to: null };
  const note = { id: 'n880', seq: 1, title: 'Notebook 880', body: 'Notebook words 880', revision: 2,
    owner_scope: { kind: 'topic', id: 't1' }, source_ref: { kind: 'memory', id: 'n880', revision: 2 } };
  const values = {
    topic_messages: { instance_id: 'fixture', items: [message], next_cursor: null, relevant_versions: { topic: 1 } },
    memory_items: { instance_id: 'fixture', items: [note], next_cursor: null, relevant_versions: { notebook: 1 } },
    colors: { instance_id: 'fixture', palette: [...AGENT_PALETTE], items: [], next_cursor: null },
    workspace: { instance_id: 'fixture', workspace: { id: 'w1', title: 'Workspace' } },
    wakes: { instance_id: 'fixture', quiet: [] },
    workspace_members: { instance_id: 'fixture', items: [], next_cursor: null },
    ...answers,
  };
  const read = f.api.view;
  f.api.view = async (name, args, options) => {
    if (!gates.has(name)) return read(name, args, options);
    asked.push({ name, args, options, baselines: [...baselines] });
    await gates.get(name).promise;
    const value = values[name]; if (value instanceof Error) throw value;
    return structuredClone(value);
  };
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  // The normal fixture has an already-present editor for its other checks;
  // this scenario begins with no startup owner and observes its construction.
  f.inject({ api: f.api, bootstrap: f.bootstrap });
  const started = f.initialize().then(() => { settled = true; return { ok: true }; }, error => { settled = true; return { ok: false, error }; });
  const release = name => gates.get(name).resolve();
  const releaseAll = () => names.forEach(release);
  afterFixture(t, async () => { releaseAll(); await started; await drain(); });
  const unpublished = () => {
    assert.equal(f.events.filter(e => e[0] === 'registry').length, 0, 'no editor registry before the startup join');
    assert.equal(f.get('messages').querySelector('[data-id]'), null, 'no clickable message source');
    assert.equal(f.get('memory-items').querySelector('[data-id]'), null, 'no clickable Notebook source');
    assert.equal(f.get('body').dataset.ready, undefined, 'page is not marked ready');
  };
  const text = node => typeof node === 'string' ? node : node?.textContent || (node?.children ?? []).map(text).join('');
  const page = () => {
    const views = f.runObservation('views');
    return { title: f.get('topic-title').textContent, messages: [...views.messages.values()].map(x => [x.id, x.body]),
      memory: [...views.memory.values()].map(x => [x.id, x.title, x.body, x.revision]),
      messageText: text(entryIn(f, 'm880')?.querySelector(':scope > .message-preview')),
      memoryText: text(f.get('memory-items').querySelector('[data-id=n880]')?.children[1]),
      sourceClickable: typeof entryIn(f, 'm880')?.onclick, memoryClickable: typeof f.get('memory-items').querySelector('[data-id=n880]')?.onclick,
      ready: f.get('body').dataset.ready };
  };
  const staged = () => {
    assert.deepEqual(page(), { ...expected880, ready: undefined });
    assert.equal(f.get('messages').inert, true);
    assert.equal(f.get('inline-composer').inert, true);
    assert.equal(f.registry.journal, undefined);
  };
  return { f, names, asked, gates, opened, started, release, releaseAll, unpublished, staged, page, closes: () => closes, settled: () => settled };
}
const expected880 = { title: 'Fixture', messages: [['m880', 'Message words 880']], memory: [['n880', 'Notebook 880', 'Notebook words 880', 2]],
  messageText: 'Message words 880', memoryText: '', sourceClickable: 'function', memoryClickable: 'undefined', ready: 'true' };

test('880 all four startup reads are already asked while messages are held, with exact bounds and baselines', async t => {
  const s = startup880(t); await drain();
  assert.deepEqual(s.asked.map(x => x.name).sort(), ['colors', 'journal', 'memory_items', 'topic_messages']);
  const one = name => s.asked.find(x => x.name === name);
  assert.deepEqual(JSON.parse(JSON.stringify(one('topic_messages').args)), { topic_id: 't1', audience: 'all', direction: 'before', limit: 30 });
  assert.deepEqual(JSON.parse(JSON.stringify(one('memory_items').args)), { owner_scope: { kind: 'topic', id: 't1' }, limit: 20 });
  assert.deepEqual(JSON.parse(JSON.stringify(one('colors').args)), { limit: 100 });
  assert.deepEqual(JSON.parse(JSON.stringify(one('colors').options)), { readClass: 'foreground' });
  assert.deepEqual(JSON.parse(JSON.stringify(one('journal').args)), { instanceId: 'fixture', actor: 'fixture-person', topicId: 't1' });
  for (const name of ['topic_messages', 'memory_items']) assert.deepEqual(one(name).baselines, ['feed', 'actor']);
  s.unpublished();
  for (const name of ['memory_items', 'colors', 'journal']) s.release(name);
  await drain(); assert.equal(s.settled(), false); s.unpublished();
  s.release('topic_messages'); assert.equal((await s.started).ok, true); await drain();
  assert.deepEqual(s.page(), expected880); assert.equal(s.closes(), 0, 'successful startup keeps its journal');
  assert.equal(s.f.events.filter(e => e[0] === 'registry').length, 1);
  assert.equal(s.f.registry.journal, s.opened, 'the startup owner adopts this exact journal');
  assert.deepEqual(s.asked.map(x => x.name).sort(), ['colors', 'journal', 'memory_items', 'topic_messages'], 'no extra startup read was introduced');
});

const permutations880 = values => values.length ? values.flatMap((value, index) => permutations880(values.filter((_, at) => at !== index)).map(rest => [value, ...rest])) : [[]];
for (const order of permutations880(['topic_messages', 'memory_items', 'colors', 'journal'])) {
  test('880 release order ' + order.join(' > ') + ' stages the admitted page with writing fenced', async t => {
    const s = startup880(t); await drain(); s.unpublished();
    for (const [index, name] of order.entries()) {
      s.release(name); await drain();
      if (index < order.length - 1) {
        assert.equal(s.settled(), false);
        if (index === order.length - 2 && order.at(-1) === 'journal') s.staged();
        else s.unpublished();
      }
    }
    assert.equal((await s.started).ok, true); await drain(); assert.deepEqual(s.page(), expected880);
    assert.equal(s.closes(), 0); assert.equal(s.f.events.filter(e => e[0] === 'registry').length, 1);
  });
}

for (const name of ['topic_messages', 'memory_items']) for (const failure of ['refused answer', 'wrong instance', 'transport refusal']) {
  test('880 ' + name + ' ' + failure + ' refuses startup and leaves no sources', async t => {
    const refused = Object.assign(Error('Transport refused880'), { status: 403, code: 'FORBIDDEN' });
    const answer = failure === 'wrong instance' ? { instance_id: 'other-instance', items: [], next_cursor: null } :
      failure === 'refused answer' ? { instance_id: 'fixture', error: { code: 'FORBIDDEN', message: 'List refused880' } } : refused;
    const s = startup880(t, { answers: { [name]: answer } }); s.releaseAll();
    const result = await s.started; assert.equal(result.ok, false);
    if (failure === 'wrong instance') assert.match(result.error.message, /another instance or is malformed/);
    else if (failure === 'transport refusal') assert.equal(result.error, refused);
    else { assert.equal(result.error.message, 'List refused880'); assert.equal(result.error.details.error.code, 'FORBIDDEN'); }
    s.unpublished();
  });
}

test('880 rejected journal leaves the admitted feed visible with writing fenced', async t => {
  const error = Error('Device journal refused880'), failed = startup880(t, { journalError: error });
  failed.releaseAll(); const result = await failed.started;
  assert.equal(result.ok, true);
  assert.deepEqual(failed.page(), expected880);
  assert.equal(failed.f.get('messages').inert, true);
  assert.equal(failed.f.get('inline-writing-body').disabled, true);
  assert.match(failed.f.get('inline-notice').textContent, /Device journal refused880/);
  const colorFailure = startup880(t, { answers: { colors: Error('Color read refused880') } });
  colorFailure.releaseAll(); assert.equal((await colorFailure.started).ok, true); await drain();
  assert.deepEqual(colorFailure.page(), expected880); assert.equal(colorFailure.closes(), 0);
});

for (const name of ['topic_messages', 'memory_items']) for (const when of ['before', 'after']) test('880 journal resolved ' + when + ' refused ' + name + ' is closed exactly once', async t => {
  const refused = Object.assign(Error('List refused880'), { status: 403 });
  const s = startup880(t, { answers: { [name]: refused } }); await drain();
  assert.equal(s.asked.filter(x => x.name === 'journal').length, 1, 'journal was opened concurrently');
  if (when === 'before') { s.release('journal'); await drain(); assert.equal(s.closes(), 0); }
  s.release(name); await drain();
  assert.equal(s.settled(), true, 'a refusal settles without waiting for held sibling reads');
  const result = await s.started;
  assert.equal(result.ok, false); assert.equal(result.error, refused); s.unpublished();
  if (when === 'after') { assert.equal(s.closes(), 0); s.release('journal'); }
  await drain(); assert.equal(s.closes(), 1); s.releaseAll(); await drain(); assert.equal(s.closes(), 1);
});

test('880 confirmed topic precedes the startup join; the existing color read keeps its early start', async t => {
  const held = defer(), s = startup880(t), read = s.f.api.view;
  s.f.api.view = async (name, args, options) => { if (name === 'topic') await held.promise; return read(name, args, options); };
  try {
    await drain(); assert.deepEqual(s.asked.map(x => x.name), ['colors']); s.unpublished();
    held.resolve(); await drain();
    assert.deepEqual(s.asked.map(x => x.name).sort(), ['colors', 'journal', 'memory_items', 'topic_messages']);
  } finally { held.resolve(); s.releaseAll(); }
  assert.equal((await s.started).ok, true); await drain(); assert.deepEqual(s.page(), expected880);
});

const startup886 = (t, options = {}) => startup880(t, { ...options, prerequisites: true });
test('1557 team changes and resync recheck Conversation access only for an open ordinary topic', async t => {
  const s = startup886(t);
  s.releaseAll(); assert.equal((await s.started).ok, true); await drain();
  const { f } = s;
  f.enableFreshness({});
  const { keys, refreshKeys } = f.fresh.options;
  const changed = () => keys({ resource_kind: 'workspace', resource_id: 'w1', version: 8 });
  const header = entries => entries.find(entry => entry.key === 'topic_workspace');
  assert.equal(header(changed())?.version, 8);
  assert.equal(header(refreshKeys())?.version, 0);
  assert.equal(header(keys({ resource_kind: 'topic', resource_id: 't1', version: 9 })), undefined);
  for (const state of ['here.conversation = true', 'here = null']) {
    f.runObservation(state);
    assert.equal(header(changed()), undefined);
    assert.equal(header(refreshKeys()), undefined);
    assert.ok(changed().some(entry => entry.key === 'workspace_members'));
  }
});

test('886 all independent topic reads start before any answer, after topic and baseline, with unchanged bounds', async t => {
  const s = startup886(t); await drain();
  assert.deepEqual(s.asked.map(x => x.name).sort(), [...s.names].sort());
  const one = name => s.asked.find(x => x.name === name);
  for (const name of ['topic_messages', 'memory_items']) assert.deepEqual(one(name).baselines, ['feed', 'actor']);
  assert.deepEqual(JSON.parse(JSON.stringify(one('workspace').args)), { workspace_id: 'w1' });
  assert.deepEqual(JSON.parse(JSON.stringify(one('workspace_members').args)), { workspace_id: 'w1', limit: 100 });
  assert.deepEqual(JSON.parse(JSON.stringify(one('wakes').args)), {});
  for (const name of ['wakes', 'workspace_members']) assert.equal(one(name).options.readClass, 'background');
  s.unpublished(); s.releaseAll(); assert.equal((await s.started).ok, true); await drain();
  assert.deepEqual(s.page(), expected880); assert.equal(s.asked.length, 7, 'no duplicate color or other startup request');
});
for (const held of ['workspace', 'wakes', 'workspace_members', 'topic_messages', 'memory_items', 'colors', 'journal']) {
  test('886 held ' + held + ' does not stop sibling reads', async t => {
    const s = startup886(t); await drain();
    assert.equal(s.asked.length, 7);
    for (const name of s.names) if (name !== held) s.release(name);
    await drain(); assert.equal(s.settled(), false);
    if (held === 'journal') s.staged();
    else s.unpublished();
    s.release(held); assert.equal((await s.started).ok, true); await drain();
    assert.deepEqual(s.page(), expected880); assert.equal(s.closes(), 0);
  });
}
for (const name of ['workspace', 'wakes', 'workspace_members']) test('886 ' + name + ' refusal retains its existing nonfatal fallback', async t => {
  const s = startup886(t, { answers: { [name]: Error('Optional read refused886') } });
  s.releaseAll(); assert.equal((await s.started).ok, true); await drain(); assert.deepEqual(s.page(), expected880);
  if (name === 'workspace') assert.equal(s.f.get('workspace-name').textContent, 'w1');
  if (name === 'workspace_members') assert.equal(s.f.runObservation('outcomeMembers'), null);
});
for (const name of ['topic_messages', 'memory_items']) test('886 refused ' + name + ' settles while workspace and other prerequisites stay held; late journal closes', async t => {
  const refused = Error('List refused886'), s = startup886(t, { answers: { [name]: refused } }); await drain();
  assert.equal(s.asked.length, 7); s.release(name); await drain();
  assert.equal(s.settled(), true, 'fatal startup refusal does not wait for optional read gates');
  const result = await s.started; assert.equal(result.ok, false); assert.equal(result.error, refused); s.unpublished();
  assert.equal(s.closes(), 0); s.release('journal'); await drain(); assert.equal(s.closes(), 1);
  s.releaseAll(); await drain(); assert.equal(s.closes(), 1); s.unpublished();
});
test('886 topic identity is confirmed before new independent reads; colors retains its earlier start', async t => {
  const topic = defer(), s = startup886(t), read = s.f.api.view;
  s.f.api.view = async (name, ...args) => { if (name === 'topic') await topic.promise; return read(name, ...args); };
  try {
    await drain(); assert.deepEqual(s.asked.map(x => x.name), ['colors']); s.unpublished();
    topic.resolve(); await drain(); assert.equal(s.asked.length, 7);
  } finally { topic.resolve(); s.releaseAll(); }
  assert.equal((await s.started).ok, true);
});

test('886 actual dossier adapter keeps batched reads background and checks the instance before admitting words', async t => {
  const s = startup886(t); s.releaseAll(); assert.equal((await s.started).ok, true); await drain();
  const heads = s.f.runObservation('dossierHeads'), reads = [];
  let foreign = false, paints = 0; heads.changed = () => paints++;
  s.f.api.view = async (name, args, options) => {
    reads.push({ name, args: JSON.parse(JSON.stringify(args)), options: JSON.parse(JSON.stringify(options)) });
    return { instance_id: foreign ? 'foreign' : 'fixture', items: args.message_ids.map(id => ({ id, topic_id: 't1', body: 'Admitted words', stack_position: { root_id: id } })) };
  };
  const messages = new Map(['a', 'b'].map(id => ['reply-' + id, { id: 'reply-' + id, reply_to: id, stack_position: { root_id: id } }]));
  heads.sync(messages); await heads.readTail;
  assert.deepEqual(reads, [{ name: 'topic_messages', args: { topic_id: 't1', message_ids: ['a', 'b'] }, options: { readClass: 'background' } }]);
  assert.equal(paints, 1); assert.equal(heads.messages(new Map()).size, 2);
  heads.invalidate(); foreign = true; heads.sync(messages); await heads.readTail;
  assert.equal(reads.length, 2); assert.equal(paints, 2); assert.equal(heads.messages(new Map()).size, 0);
  assert.deepEqual([...heads.records.values()].map(record => record.state), ['error', 'error']);
});

test('886 Landing-shaped opening counts actual full-feed arrangements and identifies later repaint triggers', async t => {
  const roots = ['head-886-a', 'head-886-b', 'head-886-c', 'head-886-d'];
  const position = (id, revision = 0) => ({ root_id: id, at: { acts: revision, messages: 130 }, order_key: roots.indexOf(id), order_tie: 1,
    cover_read_seq: [revision, 0, 0], cover_revision: revision, cover: revision ? { stands: `Cover revision ${revision}`, waiting: [], payload: null } : null });
  const messages = Array.from({ length: 30 }, (_, index) => ({ id: `reply-886-${index}`, seq: 101 + index, topic_id: 't1', author_id: 'fixture-writer', body: `Landing-shaped reply ${index}`, sent_ms: null,
    reply_to: roots[index % 4], stack_position: position(roots[index % 4]),
    attachments: index === 0 ? [{ id: 'image-886', inline: true, content_type: 'image/png', name: 'Fixture image' }] : [] }));
  const heads = roots.map((id, index) => ({ id, seq: index + 1, topic_id: 't1', author_id: 'fixture-writer', body: `Original ${id}`, sent_ms: null, reply_to: null, stack_position: position(id) }));
  const s = startup886(t, { answers: { topic_messages: { instance_id: 'fixture', items: messages, next_cursor: 101, relevant_versions: { topic: 1 } } } });
  // Wrappers delegate to the actual app/StackFeed implementations. This is
  // not a DossierHeads.changed count: full arrangements render real stacks.
  const trace = s.f.runObservation(`(() => {
    const trace = { phase: 'opening', events: [] }, paint = paintViews, arrange = StackFeed.prototype.arrange;
    paintViews = function(kind, ...args) {
      trace.events.push({ owner: 'paintViews', kind, phase: trace.phase, stack: new Error().stack });
      return paint(kind, ...args);
    };
    StackFeed.prototype.arrange = function(...args) {
      const stack = new Error().stack, result = arrange.apply(this, args);
      trace.events.push({ owner: 'StackFeed.arrange', phase: trace.phase, stacks: this.state.stacks.length, entries: entries(this.list).length, stack });
      return result;
    };
    return trace;
  })()`);
  const headGate = defer(), markGate = defer(), imageGate = defer(), requests = [], read = s.f.api.view;
  s.f.api.view = async (name, args, options) => {
    if (name === 'topic_messages' && args.message_ids) {
      requests.push({ name, ids: [...args.message_ids], readClass: options?.readClass }); await headGate.promise;
      return { instance_id: 'fixture', items: heads.filter(item => args.message_ids.includes(item.id)), next_cursor: null };
    }
    if (name === 'marks') { await markGate.promise; return { instance_id: 'fixture', topic_id: 't1', items: [{ message_id: messages[0].id, seq: 101, mark_revision: 1 }], next_cursor: null }; }
    return read(name, args, options);
  };
  let imageReads = 0, imageURL;
  s.f.api.media = async () => { imageReads++; await imageGate.promise; return { blob: new Blob(['in-memory image bytes'], { type: 'image/png' }) }; };
  afterFixture(t, () => { headGate.resolve(); markGate.resolve(); imageGate.resolve(); if (imageURL) URL.revokeObjectURL(imageURL); });
  s.releaseAll(); assert.equal((await s.started).ok, true); await drain();
  const arrangements = () => Array.from(trace.events).filter(event => event.owner === 'StackFeed.arrange');
  const count = phase => arrangements().filter(event => event.phase === phase).length;
  assert.equal(s.f.runObservation('views.messages.size'), 30); assert.equal(arrangements()[0].stacks, 4);
  assert.equal(count('opening'), 1, 'one initial full feed arrangement before the held arrivals');
  trace.phase = 'marks'; markGate.resolve(); await drain(); assert.equal(count('marks'), 0);
  trace.phase = 'image';
  for (const observer of s.f.observers.filter(each => each.options?.rootMargin === '50% 0px')) observer.callback([...observer.targets].map(target => ({ target, isIntersecting: true })));
  await drain(); assert.equal(imageReads, 1); imageGate.resolve(); await drain();
  const image = entryIn(s.f, messages[0].id).querySelector(':scope > .card-images').querySelector(':scope > .card-image').querySelector(':scope > img.image-thumb');
  imageURL = image?.src; assert.equal(image?.hidden, false, 'actual thumbnail completion is observed'); assert.equal(count('image'), 0);
  trace.phase = 'heads'; headGate.resolve(); await s.f.runObservation('dossierHeads.readTail'); await drain();
  assert.deepEqual(requests.map(each => ({ ...each, ids: [...each.ids].sort() })), [{ name: 'topic_messages', ids: roots, readClass: 'background' }]);
  assert.equal(count('heads'), 1, 'all four heads cause one actual full feed arrangement');
  assert.equal(trace.events.filter(event => event.owner === 'paintViews' && event.kind === 'messages' && event.phase === 'heads').length, 1);
  assert.equal(arrangements().at(-1).stacks, 4); assert.equal(s.f.runObservation('feedMessages().size'), 34);
  const openingAfterFirst = arrangements().slice(1).map(event => event.phase);
  assert.deepEqual(openingAfterFirst, ['heads']);

  // Additional explicit arrivals are probes, not assertions that these
  // changes happened in Tony's opening. Exercise the app's freshness callback
  // and actual TopicViews, retaining the fixture's deterministic feed driver.
  const refresh = async (phase, revision, withAct = false) => {
    trace.phase = phase;
    const read = async name => name === 'message_acts'
      ? { instance_id: 'fixture', topic_id: 't1', version: revision, next_cursor: null,
        items: withAct ? [{ message_id: roots[0], seq: 1, acts: { name: { text: 'Changed dossier name' }, name_revision: 1 } }] : [] }
      : { instance_id: 'fixture', topic_id: 't1', items: roots.map(id => ({ message_id: id, stack_position: position(id, revision) })) };
    await s.f.fresh.options.refresh('acts', revision, read, () => true); await drain();
  };
  await refresh('freshness unchanged', 0); assert.equal(count('freshness unchanged'), 0);
  const text = node => typeof node === 'string' ? node : node.textContent || node.children.map(text).join('');
  const shownCover = () => text(entryIn(s.f, roots[0]).closest('.reply-stack')
    .querySelector(':scope > .dossier-cover > .cover-heading > .cover-stands'));
  const actsPaints = phase => trace.events.filter(event =>
    event.owner === 'paintViews' && event.kind === 'acts' && event.phase === phase).length;
  await refresh('cover positions changed', 1);
  assert.equal(shownCover(), 'Cover revision 1');
  assert.equal(actsPaints('cover positions changed'), 1);
  assert.equal(count('cover positions changed'), 0, 'cover-only positions reuse the existing sections');
  await refresh('acts and positions changed', 2, true);
  assert.equal(shownCover(), 'Cover revision 2');
  assert.equal(actsPaints('acts and positions changed'), 1);
  assert.equal(count('acts and positions changed'), 1, 'a rename and cover positions share one full arrangement');
  const changed = s.f.runObservation("feedMessages().get('head-886-a')");
  assert.equal(changed.acts.name.text, 'Changed dossier name');
  assert.equal(changed.stack_position.cover.stands, 'Cover revision 2');
  t.diagnostic('886 repaint trace ' + JSON.stringify({ openingAfterFirst, counts: Object.fromEntries(['opening', 'marks', 'image', 'heads', 'freshness unchanged', 'cover positions changed', 'acts and positions changed'].map(phase => [phase, count(phase)])), requests, events: trace.events }));
});

test('788 revised page markup has no bottom Notebook container or paging control', async () => {
  const html = webSource('index.html');
  assert.doesNotMatch(html, /id="(?:notebook|memory-items|more-memory)"/);
});
test('788 revised memory paint keeps admitted pages in cache without rendering bottom-feed cards', async t => {
  const s = startup880(t); s.releaseAll(); assert.equal((await s.started).ok, true); const f = s.f;
  const item = { id: 'n788', seq: 1, title: 'Plan', body: 'Exact cached words', revision: 2, read_revision: 1,
    owner_scope: { kind: 'topic', id: 't1' }, source_ref: { kind: 'memory', id: 'n788', revision: 2 } };
  const views = f.runObservation('views');
  views.memoryPage({ instance_id: 'fixture', items: [item], next_cursor: null, relevant_versions: { notebook: 2 } }, { initial: true });
  assert.equal(f.get('memory-items').children.length, 0);
  assert.deepEqual(views.memory.get(item.id), item);
});

test('788 revised a current-topic Notebook link still opens the shared sheet with its opener', async () => {
  const f = fixture(); await f.initialize();
  f.runObservation("globalThis.notebookOpened788 = []; notebookSheet = { open: (id, options) => notebookOpened788.push([id, options.opener.id]) };");
  await f.runObservation("openDestination({ kind: 'topic', id: 't1', page: 'n788' }, 'Plan', document.getElementById('opener788'))");
  assert.deepEqual(JSON.parse(JSON.stringify(f.runObservation('notebookOpened788'))), [['n788', 'opener788']]);
  assert.equal(f.get('memory-items').children.length, 0);
});

function review931() {
  const f = fixture('https://fixture/?topic=t1', { refusedAtDraft: uploadState931.refusedAtDraft, refusedCopyAtDraft: uploadState931.refusedCopyAtDraft, readableUploads: uploadState931.readableUploads });
  f.editor.sourceRef = structuredClone(f.editor.context.sourceRef);
  Object.assign(f.editor, { localVersion: 4, ackVersion: 4, clientCycleId: 'cycle931',
    uploadState: { format: 2, revision: 1, client_cycle_id: 'cycle931', entries: [], submission_links: {} } });
  Object.assign(f.editor.draft, { id: 'draft931', generation: 'generation931', revision: 3, quotes: [], intent: 'tell', whisper: false });
  const row = (draft = f.editor.draft) => ({ id: 'copy931', stamp: 'stamp931', availability: 'available',
    snapshot: { format: 1, draft: structuredClone(draft), localVersion: 4, ackVersion: 4, submissions: [] } });
  const list = items => f.owners().candidates.set(f.editor.key, { items, nextCursor: null });
  return { f, row, list, needs: () => f.runObservation('needsReview(registry.inline.editors.reply)') };
}
test('1458 background discovery is quiet while a separate saved copy or image needs a warning', () => {
  const { f, list } = review931();
  const warning = () => f.runObservation('reviewState(registry.inline.editors.reply)').warning;
  f.editor.recoveryDiscovery = true;
  f.editor.openingRecovery = 'checking';
  assert.equal(warning(), '');
  f.editor.openingRecovery = null;
  f.editor.imageCopiesNext = 'next';
  assert.equal(warning(), 'Image recovery needs review');
  f.editor.imageCopiesNext = null;
  f.editor.recoveryDiscovery = false;
  list([{ id: 'elsewhere', active: 1, availability: 'open-in-another-tab' }]);
  assert.equal(warning(), '', 'a plain open tab needs no recovery action');
  list([]);
  assert.equal(warning(), '');
});

test('1044 Check recovery keeps saved text readable after typing or quoting disables adoption', async () => {
  const f = fixture('https://fixture/?topic=t1', { readableUploads: uploadState931.readableUploads, uploadWork: uploadState931.uploadWork });
  const saved = { id: 'alternate1044', stamp: 'saved1044', availability: 'available', snapshot: { format: 1, draft: { ...structuredClone(f.editor.draft), body: 'An alternate saved version to copy by hand' }, submissions: [] } };
  f.editor.localVersion = 0;
  f.registry.sessionFor = () => ({ attempts: [], uploads: { current: () => [] } });
  f.registry.recoveryCandidates = async (_editor, _options, shown) => {
    const page = { items: [saved], nextCursor: null }; shown(page, false); return page;
  };
  f.get('version-review').showModal = function() { this.open = true; };
  const descendants = node => [node, ...node.children.flatMap(descendants)];
  for (const change of ['', 'typed character', 'quoted passage']) {
    f.editor.draft.body += change;
    await f.showVersions(f.editor, f.get('opener'), f.p);
    const nodes = descendants(f.get('review-content'));
    assert.ok(!nodes.some(node => ['Recover this version', 'More versions', 'Earlier recovery history',
      saved.snapshot.draft.body].includes(node.textContent)), 'no old text or chooser');
    assert.ok(f.editor.draft.body.endsWith(change));
  }
});
test('510 shared saved-copy cards show provenance and local save time without writer IDs', () => {
  const f = fixture();
  const today = new Date(2026, 10, 5, 0, 14).getTime();
  const previous = new Date(2026, 10, 3, 23, 52).getTime();
  const copy = { writerId: 'raw-writer-uuid', snapshot: { draft: { body: 'Saved writing' } } };
  const render = (row, options = {}) => f.runObservation(`savedWritingVersion(${JSON.stringify(row)}, ${JSON.stringify(options)})`);
  const open = render({ writerId: copy.writerId, availability: 'open-in-another-tab', saved_ms: today });
  const closed = render({ ...copy, availability: 'available', saved_ms: previous }, { destination: 'Ask from the cover' });
  const file = render({ ...copy, availability: 'available', saved_ms: previous }, { destination: 'Reply draft' });
  const legacy = render({ availability: 'unreadable', saved_ms: Number.MAX_SAFE_INTEGER });
  const damaged = render({ availability: 'unreadable', snapshot: { format: 1 }, saved_ms: previous });

  assert.equal(open.firstElementChild.textContent, 'Kept in another tab');
  assert.equal(open.querySelector('time').textContent, '12:14 AM');
  assert.equal(closed.firstElementChild.textContent, 'From a closed tab');
  assert.equal(closed.querySelector('time').textContent, '11:52 PM Tue Nov 3');
  assert.equal(closed.querySelector('p').textContent, 'Ask from the cover');
  assert.equal(file.firstElementChild.textContent, 'From a closed tab');
  assert.equal(file.querySelector('p').textContent, 'Reply draft');
  assert.equal(file.querySelector('time').dateTime, new Date(previous).toISOString());
  assert.equal(legacy.firstElementChild.textContent, 'Kept on this device');
  assert.equal(legacy.querySelector('time'), null);
  assert.equal(damaged.querySelector('pre').textContent, 'Saved writing is unavailable.');
  assert.equal(closed.querySelector('pre').textContent, 'Saved writing');
});

test('931 an empty upload state and ordinary newer typing ask for no version decision', () => {
  const { f, needs } = review931(); assert.equal(needs(), false);
  f.editor.draft.body += ' and more'; f.editor.localVersion++; assert.equal(needs(), false);
});
test('931 identical saved writing ignores caret and save metadata, before and after more typing', () => {
  const { f, row, list, needs } = review931(); const saved = row(); saved.snapshot.draft.caret = { start: 2, end: 2 };
  saved.snapshot.draft.revision = 2; list([saved]); assert.equal(needs(), false);
  f.editor.draft.body += ' newer'; f.editor.localVersion++; assert.equal(needs(), false, 'a known older saved revision in this generation is not competing writing');
});
test('931 unreadable copies and unloaded pages do not claim a known writing difference', () => {
  const { f, list, needs } = review931(); list([{ id: 'held', availability: 'open-in-another-tab' }]); assert.equal(needs(), false);
  f.owners().candidates.set(f.editor.key, { items: [], nextCursor: 'later-page' }); assert.equal(needs(), false);
});
test('931 a different unsaved copy asks for a decision while an identical unsaved copy does not', () => {
  const { row, list, needs } = review931(); const saved = row(); saved.snapshot.localVersion = 5;
  list([saved]); assert.equal(needs(), false);
  saved.snapshot.draft.body = 'Other words'; assert.equal(needs(), false, 'ordinary drafts need no version choice');
});
test('931 the frozen refused writing is compared even when its successor draft matches', () => {
  const { f, row, list, needs } = review931(); const saved = row();
  saved.snapshot.format = 2; saved.snapshot.clientCycleId = f.editor.clientCycleId; saved.snapshot.uploadState = structuredClone(f.editor.uploadState);
  saved.snapshot.submissions = [{ status: 'refused', receipt: { kind: 'submission.prepare' }, snapshot: { ...structuredClone(f.editor.draft), body: 'Earlier refused words' } }];
  f.editor.recoveryServerDraft = structuredClone(f.editor.draft); list([saved]); assert.equal(needs(), true);
});

test('931 the pill names the actual refused difference and opens with it first', async () => {
  const { f, row, list } = review931(); const saved = row(); saved.snapshot.localVersion++;
  saved.snapshot.draft.body = 'The different saved words'; saved.snapshot.submissions = [{ status: 'prepared' }]; list([saved]);
  const state = f.runObservation('reviewState(registry.inline.editors.reply)');
  assert.equal(state.text, 'Check recovery'); assert.match(state.title, /copy.*differs from this field/);
  f.registry.recoveryCandidates = async (_editor, _options, shown) => { const page = { items: [], nextCursor: null }; shown(page, false); return page; };
  f.get('version-review').showModal = function() { this.open = true; };
  await f.showVersions(f.editor, f.get('opener'), f.p);
  assert.equal(f.get('review-content').children[0].children.at(-1).textContent, 'The different saved words');
});
test('1684 an unconfirmed closed copy keeps guarded Resume and Check confirmation together', async () => {
  for (const localVersion of [0, 1]) {
    const { f, row } = review931(), saved = row();
    f.editor.localVersion = localVersion;
    Object.assign(saved.snapshot, {
      context: f.editor.context,
      submissions: [{ id: 'reply', status: 'prepared', sendOperationId: 'send' }],
      attempts: [{ submissionId: 'reply', dispatched: true, envelope: { kind: 'message.send', operation_id: 'send' } }],
    });
    f.registry.sessionFor = () => ({ attempts: [], uploads: { current: () => [] } });
    f.registry.recoveryCandidates = async (_editor, _opts, shown) => shown({ items: [saved], nextCursor: null }, false);
    f.get('version-review').showModal = function() { this.open = true; };
    await f.showVersions(f.editor, f.get('opener'), f.p);
    const walk = node => [node, ...node.children.flatMap(walk)];
    const nodes = walk(f.get('review-content'));
    const resume = nodes.find(node => node.textContent === 'Resume interrupted work');
    assert.ok(resume, 'Resume must remain available for reconciliation');
    assert.equal(Boolean(resume.disabled), Boolean(localVersion));
    assert.ok(resume.parent.children.some(node => node.textContent === 'Check confirmation'));
    assert.ok(!nodes.some(node => node.textContent === 'Discard this copy'));
    assert.equal(f.get('review-discard-all').hidden, true);
  }
});
test('1684 clear only the confirmed record, never the private version or pending reply', async () => {
  const { f } = review931(), editor = f.editor;
  const confirmed = { id: 'sent', status: 'confirmed' }, pending = { id: 'pending', status: 'prepared' };
  editor.submissions = [confirmed, pending];
  editor.authorityRecovery = { authority: {}, remote: { ...editor.draft, body: 'Saved privately' } };
  const entries = editor.uploadState.entries = editor.submissions.map(({ id }) => ({
    selection_id: id, owner: { kind: 'submission', id }, attempts: [], file: { name: id + '.jpg' },
    bytes_ref: id === 'pending' ? 'retained' : null,
  }));
  const uploads = { editor, running: new Map(), status: () => 'Uploaded', transition: async fn => { fn(); editor.uploadState.revision++; } };
  f.registry.sessionFor = () => ({ attempts: [], uploads, retryAuthority: async () => {} });
  f.registry.recoveryCandidates = async (_editor, _opts, shown) => shown({ items: [], nextCursor: null }, false);
  const review = f.get('version-review');
  review.showModal = () => { review.open = true; };
  review.close = () => { review.open = false; };
  await f.showVersions(editor, f.get('opener'), f.p);
  const walk = node => [node, ...node.children.flatMap(walk)];
  const named = label => walk(f.get('review-content')).filter(el => el.textContent === label);
  assert.equal(named('Saved privately').length, 1);
  assert.equal(named('Discard this copy').length, 0);
  assert.equal(named('The reply stays sent.').length, 1);
  assert.equal(named('Discard retained file').length, 0);
  assert.equal(named('Check confirmation').length, 1);
  assert.equal(named('Clear from this list').length, 1);
  assert.equal(f.get('review-discard-all').hidden, true);
  const [clear] = named('Clear from this list');
  await clear.onclick();
  assert.equal(clear.parent.hidden, true);
  f.get('review-undo-button').onclick();
  assert.equal(clear.parent.hidden, false);
  assert.equal(entries.length, 2);
  // A detached card must stay hidden through a refresh, even while the
  // candidate page is still outstanding. The footer must keep a live Undo.
  await clear.onclick();
  editor.uploadState = structuredClone(editor.uploadState);
  let release;
  const slow = new Promise(resolve => { release = resolve; });
  f.registry.recoveryCandidates = async (_editor, _opts, shown) => {
    await slow;
    shown({ items: [], nextCursor: null }, false);
  };
  const refreshing = f.get('review-retry').onclick();
  await drain();
  const [refreshed] = named('Clear from this list');
  assert.notEqual(refreshed, clear);
  assert.equal(f.get('review-undo').hidden, false);
  assert.equal(refreshed.parent.hidden, true);
  f.get('review-undo-button').onclick();
  assert.equal(refreshed.parent.hidden, false);
  release();
  await refreshing;
  await refreshed.onclick();
  editor.uploadState = structuredClone(editor.uploadState);
  await f.get('review-retry').onclick();
  assert.equal(named('Clear from this list')[0].parent.hidden, true);
  f.get('review-keep').onclick();
  await drain();
  assert.deepEqual(editor.uploadState.entries.map(entry => entry.selection_id), ['pending']);
  assert.deepEqual(editor.submissions, [confirmed, pending]);
  assert.equal(editor.authorityRecovery.remote.body, 'Saved privately');
});

test('931 runtime recovery retains its action without claiming a known version difference', () => {
  const { f, needs } = review931(); f.editor.authorityRecovery = { phase: 'parked' };
  assert.equal(needs(), false); const state = f.runObservation('reviewState(registry.inline.editors.reply)');
  assert.equal(state.hidden, false); assert.equal(state.text, 'Check recovery');
});
test('931 identical writing with an unknown public send keeps a recovery action', () => {
  const { f, row, list, needs } = review931(), saved = row(); saved.snapshot.submissions = [{ status: 'prepared' }]; list([saved]);
  assert.equal(needs(), false);
  const state = f.runObservation('reviewState(registry.inline.editors.reply)'); assert.equal(state.hidden, false); assert.equal(state.text, 'Check recovery');
  assert.equal(saved.snapshot.submissions[0].status, 'prepared');
});

test('931 R2 a plain other-tab journal row without snapshot keeps the recovery door', () => {
  const { f, list, needs } = review931();
  const held = { id: 'held', editorKey: f.editor.key, writerId: 'other-tab', stamp: 's', availability: 'open-in-another-tab', uploadPresent: false };
  assert.equal(Object.hasOwn(held, 'snapshot'), false);
  list([held]); assert.equal(needs(), false);
  let state = f.runObservation('reviewState(registry.inline.editors.reply)');
  assert.equal(state.hidden, true, 'a live peer alone is not recovery');
  list([{ ...held, availability: 'unreadable' }]);
  assert.equal(f.runObservation('reviewState(registry.inline.editors.reply)').hidden, false);
  list([{ ...held, active: 0, superseded_by: 'new-writer' }]);
  assert.equal(f.runObservation('reviewState(registry.inline.editors.reply)').hidden, true, 'retired rows need no recovery action');
});
test('1736 cleanup alone adds no recovery action', () => {
  const { f, needs } = review931(); f.editor.cleanupError = 'Could not check the saved writing';
  assert.equal(needs(), false);
  const state = f.runObservation('reviewState(registry.inline.editors.reply)');
  assert.equal(state.hidden, true); assert.equal(state.warning, '');
});
test('931 R2 own retained bytes and unsettled image attempts keep recovery reachable', () => {
  const { f, needs } = review931();
  for (const entry of [
    { selected: false, bytes_ref: 'retained-file', attempts: [] },
    { selected: false, bytes_ref: null, attempts: [{ phase: 'publish-unknown', begin_response: { recorded: true }, publish_response: null }] },
  ]) {
    f.editor.uploadState.entries = [entry]; assert.equal(needs(), false);
    const state = f.runObservation('reviewState(registry.inline.editors.reply)');
    assert.equal(state.hidden, false); assert.equal(state.text, 'Check recovery');
  }
  f.editor.uploadState.entries = [{ selected: false, bytes_ref: null, attempts: [{ phase: 'ready', publish_response: { recorded: true } }] }];
  assert.equal(f.runObservation('reviewState(registry.inline.editors.reply)').hidden, true, 'receipted work without bytes is quiet');
});
test('931 R2 opaque upload metadata keeps recovery reachable without reading malformed entries', () => {
  const { f } = review931(); f.editor.uploadOpaque = true;
  for (const entries of [undefined, {}, [null], [{ attempts: [null] }]]) {
    f.editor.uploadState = { format: 2, entries };
    const state = f.runObservation('reviewState(registry.inline.editors.reply)');
    assert.equal(state.hidden, false); assert.equal(state.text, 'Check recovery');
  }
});
test('931 R2 every conflict review rereads the remote, including its first comparison', async () => {
  const { f } = review931();
  const currentWords = f.editor.draft.body;
  const remote = body => ({ ...structuredClone(f.editor.draft), body });
  f.editor.conflict = { remote: remote('Obsolete remote'), attempted: structuredClone(f.editor.draft) };
  f.registry.recoveryCandidates = async (_editor, _options, shown) => { const page = { items: [], nextCursor: null }; shown(page, false); return page; };
  f.get('version-review').showModal = function() { this.open = true; };
  let latest = 'Fresh remote one', reads = 0; const view = f.api.view;
  f.api.view = async (name, args) => name === 'editor_state'
    ? (++reads, { ...f.state(), draft: remote(latest) }) : view(name, args);
  for (const words of ['Fresh remote one', 'Fresh remote two']) {
    latest = words; await f.showVersions(f.editor, f.get('opener'), f.p);
    assert.equal(f.get('review-content').children[0].children.at(-1).textContent, words);
  }
  assert.equal(reads, 2);
  assert.equal(f.editor.draft.body, currentWords, 'fresh reads never overwrite current writing');
});


for (const failed of [false, true]) test(`864 startup ${failed ? 'unconfirmed' : 'empty'} lookup retains the original initializer`, async () => {
  const f = fixture('https://fixture/?topic=t1', { resolveTopicLink: async () => {
    if (failed) throw Error('Destination could not be confirmed');
    return null;
  } });
  await f.initialize(); await drain();
  assert.equal(f.get('body').dataset.ready, 'true');
  assert.equal(f.get('topic-title').textContent, 'Fixture');
  assert.equal(f.runObservation('topic.id'), 't1');
});

test('864 ordinary internal destinations do not request topic-name lookup', async () => {
  let lookups = 0;
  const f = fixture('https://fixture/', { resolveTopicLink: async () => { lookups++; throw Error('Unconfirmed'); } });
  await f.initialize(); await drain();
  f.runObservation('shell.go = () => true');
  await f.runObservation("openDestination({ kind: 'topic', id: 't2' }, 'Known route')");
  assert.equal(lookups, 0);
});

test('864 an unconfirmed authored query uses the existing departure guard and keeps writing', async () => {
  const assigned = [], location = { href: 'https://fixture/?topic=t1', origin: 'https://fixture', assign: href => assigned.push(href), reload() {} };
  const f = fixture('https://fixture/?topic=t1', { location });
  // Model an interrupted lookup explicitly. The generic fixture returns t1
  // for every topic read; a mismatched identity now refuses under 958.
  const read = f.api.view;
  f.api.view = async (name, args, options) => {
    if (name === 'topic' && args.topic_id === 't2') throw Object.assign(Error('Connection interrupted'), { code: 'REQUEST_UNCONFIRMED' });
    return read(name, args, options);
  };
  f.registry.initializeInline = async () => { f.registry.inline = f.p; return f.p; };
  f.registry.keepEditorsLocal = async () => {};
  Object.assign(f.editor, { localVersion: 1, ackVersion: 0 });
  Object.defineProperty(f.editor, 'dirty', { get: () => f.editor.ackVersion < f.editor.localVersion });
  f.registry.flush = async () => ({ recorded: false, status: 'unknown' });
  Object.assign(f.views, { messages: new Map(), memory: new Map(), olderCursor: null, memoryCursor: null, newest: 0 });
  await f.initialize(); await drain();
  f.views.messages.set('m864', { id: 'm864', seq: 1, author_id: 'fable', body: '[Next](?topic=t2)', topic_id: 't1', sent_ms: null, reply_to: null });
  f.paintViews('messages');
  const [a] = linksIn(entryIn(f, 'm864'));
  assert.equal(a.href, '?topic=t2');
  clicked(a); await drain();
  assert.deepEqual(assigned, []);
  assert.equal(f.editor.draft.body, 'kept');
  assert.match(f.get('topic-navigation-status').textContent, /not confirmed saved/);
  f.registry.flush = async () => { f.editor.ackVersion = 1; return { recorded: true, status: 'committed' }; };
  clicked(a); await drain();
  assert.deepEqual(assigned, ['?topic=t2']);
});

test('1544 background health reads keep the update controls, newer writing and focus when a release dossier arrives', async () => {
  const f = fixture(), base = f.api.view, reads = [];
  let release = { phase: 'starting', number: 364, commit: 'b'.repeat(40), started_ms: 1000, build: 'e'.repeat(20) }, seq = 10;
  f.api.view = (name, args, options) => {
    if (name === 'health_light') { reads.push({ name, args, options }); return Promise.resolve({ instance_id: 'fixture', red: [], commit_seq: seq, release }); }
    return base(name, args, options);
  };
  await f.initialize(); await drain();
  const notices = () => walk(f.get('body')).filter(n => n.classList?.contains('connection-toast'));
  assert.equal(notices().length, 0);
  const writing = f.get('inline-body'); writing.value = 'newer unsent writing'; writing.focus();
  assert.equal(f.runObservation('releaseToasts.gap'), undefined, 'announcement alone starts no countdown');
  f.runObservation('releaseToasts.start(true, true); releaseToasts.gap.began -= 3000; releaseToasts.paint();');
  assert.equal(notices().length, 0);
  assert.equal(f.runObservation('releaseToasts.panel.view.title'), 'Theseus is updating');
  f.runObservation("shell.confirmedBuild = 'e'.repeat(20); updatedNotice(() => {});");
  release = { ...release, phase: 'live', live_ms: 2000 }; seq++;
  await f.runObservation('healthLight.load()'); await drain();
  assert.equal(f.runObservation('releaseToasts.panel.view.title'), 'Theseus is updating');
  f.runObservation('releaseToasts.recovered()');
  const info = f.runObservation('releaseToasts.info'), reload = info.querySelector('button');
  assert.equal(linksIn(info).length, 0);
  assert.equal(reload.textContent, 'Reload');
  assert.equal(notices().length, 0);
  release = { ...release, dossier: 'm-' + 'c'.repeat(32) }; seq++;
  await f.runObservation('healthLight.load()'); await drain();
  assert.equal(f.runObservation('releaseToasts.release.dossier'), release.dossier);
  assert.equal(f.runObservation('releaseToasts.info'), info);
  assert.equal(linksIn(info).length, 0);
  assert.equal(info.querySelector('button'), reload);
  assert.equal(notices().length, 0);
  assert.equal(writing.value, 'newer unsent writing'); assert.equal(f.document.activeElement, writing);
  assert.ok(reads.every(r => r.options.readClass === 'background')); assert.equal(reads.length, 3);
  f.runObservation('releaseToasts.dispose()');
});

test('1135 an actual app health read that finishes after navigation cannot paint a release on the new page', async () => {
  const f = fixture(), base = f.api.view, gate = defer(); let delayed = false;
  f.api.view = (name, args, options) => name === 'health_light' ? delayed ? gate.promise : Promise.resolve({ instance_id: 'fixture', red: [], commit_seq: 10 }) : base(name, args, options);
  await f.initialize(); await drain(); delayed = true;
  const task = f.runObservation('healthLight.load()'); f.runObservation('retired = new Map()');
  gate.resolve({ instance_id: 'fixture', red: [], commit_seq: 11, release: { phase: 'starting', number: 364, commit: 'b'.repeat(40), started_ms: 1000 } });
  await task; await drain(); assert.equal(walk(f.get('body')).filter(n => n.classList?.contains('connection-toast')).length, 0);
});
