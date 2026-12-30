import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { miniDocument, matches } from './fixtures/mini_dom.mjs';
import { TopicPages, TopicRail, WorkspacePages, topicPosition, paintUnread } from '../web/topic-navigation.mjs';
import { OutlineRail, rowCount } from '../web/outline-rail.mjs';
import { retiredIds } from '../web/in-place-navigation.mjs';
import { OutcomeTopicCards } from '../web/outcome-topic-cards.mjs';
import { OutcomeReferences, pageOpening } from '../web/outcome-references.mjs';
import { NotebookViews } from '../web/notebook-view.mjs';
import { NotebookPage } from '../web/notebook-page.mjs';

function dom(t) {
  const prior = [globalThis.document, globalThis.getComputedStyle], doc = miniDocument();
  doc.addEventListener = () => {};
  const make = doc.createElement;
  doc.createElement = tag => {
    const node = make(tag); node.ownerDocument = doc;
    node.before = () => {}; node.after = () => {};
    node.contains = other => { for (let at = other; at; at = at.parent) if (at === node) return true; return false; };
    let words = '';
    Object.defineProperty(node, 'textContent', { get: () => words, set: value => { words = value; node.children = []; } });
    return node;
  };
  globalThis.document = doc;
  // A DOM oracle of the outline's computed display, not a browser or a copy
  // of the filter: the test supplies the CSS result on the actual rail row.
  globalThis.getComputedStyle = node => ({ display: node.cssHidden ? 'none' : 'block' });
  t.after(() => { [globalThis.document, globalThis.getComputedStyle] = prior; });
  return doc;
}
function railFixture(t) {
  const doc = dom(t), node = tag => doc.createElement(tag ?? 'div');
  const parts = Object.fromEntries(['host','more','retry','message','area'].map(key => [key,node()]));
  const done = { details: node('details'), label: node(), host: node(), more: node('button') };
  done.details.append(done.label, done.host, done.more);
  const host = node(), cards = new OutcomeTopicCards({host}), calls = [], queue = [], opened = [];
  let rail;
  rail = new TopicRail({...parts, done, reader:'reader', pages:new TopicPages('847-test','w',null,'active',true),
    read: args => { calls.push(args); const answer = queue.shift(); return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer); },
    open: (...args) => opened.push(args), denied: error => error.status === 403, painted: () => { if (rail) cards.paint(rail.presentation()); }});
  const item = (id, position, extra={}) => ({id, title:`Topic ${id}`,workspace_id:'w',list_position:position,activity_ms:1795120000000,message_count:7,...extra});
  const page = (items,next=null) => ({instance_id:'847-test',items,next_cursor:next === null ? null : topicPosition(next),groups:{done:1,archived:0}});
  const ids = () => host.querySelectorAll('a.outcome-topic-card').map(row => row.dataset.topicId);
  return { doc, node, parts, done, host, cards, calls, queue, opened, rail, item, page, ids };
}

test('847 cards use the retained topic rows, held order, marks and native link destinations', async t => {
  const f = railFixture(t), a=f.item('a',3,{unread:2,asks:[{actor_id:'reader',message_id:'q'}]}), b=f.item('b',2);
  f.queue.push(f.page([a,b])); await f.rail.load();
  assert.deepEqual(f.ids(), ['a','b']); assert.equal(f.calls.length,1); assert.equal(f.calls[0].build,false);
  const values=f.rail.presentation();
  const noNodes=value=>{if(!value||typeof value!=='object')return;assert.equal('ownerDocument' in value,false);for(const child of Object.values(value))noNodes(child);};
  noNodes(values);
  f.rail.links.get('a').textContent='An unrelated markup change';f.cards.paint(values);
  const card=f.host.querySelector('a.outcome-topic-card');
  assert.match(card.text,/Topic a/);assert.match(card.text,/7 messages/);assert.equal(card.querySelector('time').dataset.ms,String(a.activity_ms));
  card.onclick({button:0,target:card,preventDefault(){}});assert.deepEqual(f.opened[0],['a','Topic a',null,'unread']);assert.equal(card.href,'?topic=a&at=unread');
  card.onclick({button:0,target:card.querySelector('.unread-count'),preventDefault(){}});assert.equal(f.opened[1][3],'unread');
  card.onclick({button:0,metaKey:true,preventDefault(){throw Error('modified link captured');}});assert.equal(f.opened.length,2);
  f.rail.pointed=true;f.queue.push(f.page([f.item('b',4),a]));await f.rail.load();
  assert.deepEqual(f.ids(),['a','b'],'the cards follow the rows actually held under the pointer');
  f.rail.pointed=false;f.rail.paint();assert.deepEqual(f.ids(),['b','a']);
  f.rail.links.get('b').cssHidden=true;f.cards.paint(f.rail.presentation());assert.deepEqual(f.ids(),['b','a'],'the page keeps rows hidden by the outline filter');
  f.done.details.cssHidden=true;f.cards.paint(f.rail.presentation());assert.equal(f.host.querySelectorAll('.outcome-topic-toggle').filter(n=>!n.hidden).length,1);
});

test('2078 reused outcome cards follow the unread badge on every repaint without another read', t => {
  const f = railFixture(t);
  let card;
  for (const [unread, addressed, visible] of [[0, 0, false], [2, 1, true], [0, 1, false], [1, 0, true], [0.5, 0, false]]) {
    f.rail.pages.accept(f.page([f.item('a', 3, { unread, addressed })]));
    f.rail.paint();
    const current = f.host.querySelector('.outcome-topic-card');
    card ??= current;
    assert.equal(current, card);
    const badge = card.querySelector('.unread-count');
    assert.equal(Boolean(badge), visible);
    assert.equal(card.getAttribute('data-unread') !== null, visible);
    if (visible) assert.equal(badge.classList.contains('addressed'), addressed > 0);
    const title = card.querySelector('.outcome-topic-title');
    f.cards.repaint();
    assert.equal(card.querySelector('.outcome-topic-title'), title);
  }
  assert.equal(f.calls.length, 0);
});

test('2078 wide titles use the explicit card marker for unread weight', () => {
  const css = readFileSync(new URL('../web/outcome-page.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /:has\(\.unread-count\)/);
  assert.match(css, /#outcome-page\[data-outcome-wide\] \.outcome-topic-title\{[^}]*font-weight:620\b/);
  assert.match(css, /#outcome-page\[data-outcome-wide\] \.outcome-topic-card\[data-unread\] \.outcome-topic-title\{font-weight:700\}/);
});

test('847 paging, group folds, failures and Retry belong to the same rail', async t => {
  const f=railFixture(t),a=f.item('a',3),b=f.item('b',2);
  f.queue.push(f.page([a],a));await f.rail.load();
  const more=f.host.querySelector('.outcome-topic-more');more.focus();
  f.queue.push(f.page([b]));await more.onclick();
  assert.deepEqual(f.ids(),['a','b']);assert.equal(f.calls.length,2);assert.equal(f.calls[1].cursor,topicPosition(a));
  assert.equal(f.doc.activeElement.dataset.topicId,'b','a final More hands focus to the new card');
  f.done.details.open=true;f.queue.push(f.page([f.item('d',1,{state:'done'})]));await f.rail.load(f.rail.lists[1]);
  assert.deepEqual(f.ids(),['a','b','d']);
  f.done.details.open=false;f.done.details.listeners.toggle();assert.deepEqual(f.ids(),['a','b'],'closing removes previously read cards immediately');
  f.queue.push(Error('Offline'));await f.rail.load();assert.deepEqual(f.ids(),['a','b']);assert.match(f.cards.notice.textContent,/Offline/);
  f.queue.push(Object.assign(Error('Denied'),{status:403}));await f.cards.retry.onclick();assert.deepEqual(f.ids(),[]);assert.equal(f.cards.retry.hidden,false);
  f.queue.push(f.page([a]));await f.cards.retry.onclick();assert.deepEqual(f.ids(),['a']);assert.equal(f.cards.notice.hidden,true);
});

test('847 outline publishes the current outcome through fold and filter, and clears it on denial', t => {
  const f=railFixture(t), seen=[], outcome={rail:f.rail,li:{hidden:false},topics:{hidden:false}};
  const outline=Object.assign(Object.create(OutlineRail.prototype),{cardRail:f.rail,outcomes:new Map([['w',outcome]]),handles:{route:{kind:'workspace'},workspaceId:'w',readable:()=>true,outcomeTopics:rail=>seen.push(rail)}});
  const values=f.rail.presentation();f.rail.presentation=()=>values;
  outline.publishTopics();assert.equal(seen.at(-1),values);
  for(const part of [outcome.li,outcome.topics]) {part.hidden=true;outline.publishTopics();assert.equal(seen.at(-1),values);part.hidden=false;}
  outline.handles.readable=()=>false;outline.publishTopics();assert.equal(seen.at(-1)===null,true);
  outline.handles.route={kind:'topic'};const n=seen.length;outline.publishTopics();assert.equal(seen.length,n);
});

test('993 outcome cards page through the root scope alongside the retained outline', async t => {
  const f = railFixture(t), reads = [], queued = [];
  const root = f.item('root', 3, { home: null, aliases: [] });
  const older = f.item('older', 2, { home: null, aliases: ['f-alias'] });
  const folder = { id: 'f-home', parent_id: null, name: 'Home', position: 1, revision: 1 };
  const bootstrap = { instance_id: '847-test', actor: 'reader' };
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    doc: f.doc, run: 1, outcomes: new Map(), bootstrap, pageMax: 20,
    handles: { route: { kind: 'workspace', id: 'w' }, workspaceId: 'w',
      readable: () => true, outcomeTopics: values => f.cards.paint(values) },
    read: async (name, args) => { reads.push({ name, args }); return queued.shift(); },
  });
  const outcome = { id: 'w', item: { id: 'w', title: 'Outcome' }, rail: f.rail };
  outline.outcomes.set('w', outcome);
  f.rail.pages.accept({ ...f.page([root]), outline_scope: 'root', folders: [{ id: 'f-home' }] });
  f.rail.paint();
  const cards = outline.cardsFor(outcome);
  queued.push({ ...f.page([root], root), conversation_topic: null, folders: [folder] }, f.page([older]));
  await cards.load();
  assert.deepEqual(f.ids(), ['root']);
  const card = f.host.querySelector('.outcome-topic-card');
  await f.host.querySelector('.outcome-topic-more').onclick();
  assert.deepEqual(f.ids(), ['root', 'older']);
  assert.equal(f.host.querySelector('.outcome-topic-card'), card);
  assert.deepEqual(f.rail.pages.items.map(item => item.id), ['root']);
  assert.equal(outline.cardsFor(outcome), cards);
  assert.deepEqual(reads.map(({ name, args }) => [name, args.scope, args.folder_id, args.cursor]), [
    ['workspace_topics', 'root', undefined, undefined],
    ['workspace_topics', 'root', undefined, topicPosition(root)],
  ]);
  // A late More from an old outcome must not read through the next route.
  outline.run++;
  const before = reads.length;
  assert.equal(await cards.load(), true);
  assert.equal(reads.length, before);
  outline.clearCardRail();
  assert.equal(outline.cardRail, null);
});

test('993 a committed move fences a stale list response and More uses the refreshed cursor', async t => {
  const f = railFixture(t), moved = f.item('moved', 4), first = f.item('first', 3);
  const next = f.item('next', 2), last = f.item('last', 1);
  f.queue.push(f.page([moved, first], first));
  await f.rail.load();
  f.rail.pointed = true;
  f.rail.links.get(moved.id).focus();
  let answerOldRead;
  f.queue.push(new Promise(resolve => { answerOldRead = resolve; }));
  const stale = f.rail.load();
  f.rail.removePlacements([moved.id]);
  assert.deepEqual(f.ids(), [first.id]);
  answerOldRead(f.page([moved, first], first));
  await stale;
  assert.deepEqual(f.ids(), [first.id]);

  f.queue.push(f.page([first, next], next), f.page([last]));
  await f.rail.load(true);
  assert.equal(f.calls.at(-1).cursor, topicPosition(next));
  assert.deepEqual(f.ids(), [first.id, next.id, last.id]);
});

test('993 direct outcome home falls back to flat cards when the folder tree is truncated', async t => {
  const f = railFixture(t), reads = [];
  const filed = f.item('filed', 2, { home: 'f-home', aliases: [] });
  const bootstrap = { instance_id: '847-test', actor: 'reader' };
  const workspace = id => ({ id, owner_id: 'reader', title: 'Outcome', title_truncated: false, version: 1 });
  const workspacePage = id => ({ instance_id: bootstrap.instance_id, items: [workspace(id)], next_cursor: null });
  const pages = new WorkspacePages(bootstrap.instance_id);
  pages.accept(workspacePage('other'));
  const read = async (name, args) => {
    reads.push({ name, args });
    if (name === 'workspaces') return workspacePage('w');
    return { ...f.page(args.scope === 'root' ? [] : [filed]), conversation_topic: null,
      ...(args.scope === 'root' ? { folders_truncated: true } : {}) };
  };
  const stars = { states: new Map(), refresh: async () => [] };
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    doc: f.doc, run: 1, outcomes: new Map(), bootstrap, pages, restored: true, listRead: false,
    dossiers: stars, notebookStars: stars, imageStars: stars, read,
    handles: { route: { kind: 'workspace', id: 'w' }, workspaceId: 'w', view: read,
      readable: () => true, outcomeTopics: values => f.cards.paint(values) },
    isOpen: () => false,
    paint() {
      for (const item of this.shownItems()) {
        if (!this.outcomes.has(item.id)) this.outcomes.set(item.id, { id: item.id, item, folders: { projected: true } });
      }
      this.publishTopics();
    },
  });
  outline.paint();
  assert.equal(outline.outcomes.has('w'), false);
  assert.equal(await outline.load(), true);
  assert.deepEqual(reads.map(({ name }) => name), ['workspaces', 'workspace_topics', 'workspace_topics']);
  assert.equal(reads[1].args.scope, 'root');
  assert.equal(reads[2].args.scope, undefined);
  assert.ok(reads[1].args.limit > 0);
  assert.deepEqual(f.ids(), ['filed']);
});

test('945 absent projection is not an empty-list claim; loaded empty, loading and failure stay distinct', t => {
  const f=railFixture(t);
  f.cards.paint(null);assert.equal(f.cards.empty.hidden,true);
  const values={reader:'reader',started:true,busy:false,message:'',retry:null,groups:[]};
  f.cards.paint(values);assert.equal(f.cards.empty.hidden,false);assert.equal(f.cards.empty.textContent,'No topics in this list.');
  f.cards.paint({...values,started:false});assert.equal(f.cards.empty.textContent,'Loading topics…');
  f.cards.paint({...values,message:'Topics could not be read. Retry topics.',retry:()=>{}});
  assert.equal(f.cards.empty.hidden,true);assert.equal(f.cards.notice.hidden,false);assert.equal(f.cards.retry.hidden,false);
});

test('945 page ID retirement leaves the retained owner intact and late page callbacks cannot empty its cards', async t => {
  const f=railFixture(t);f.queue.push(f.page([f.item('a',3,{unread:2})]));await f.rail.load();const row=f.rail.links.get('a');
  const named=id=>{const node=f.node();node.id=id;node.setAttribute('id',id);node.matches=selector=>matches(node,selector);return node;};
  const body=named('body');body.root=true;f.doc.body=body;f.doc.getElementById=id=>body.querySelector('#'+id);
  const host=named('outline'),old=named('topic-navigation'),child=named('topics');old.append(child);host.append(f.parts.host);body.append(host,old);
  const outline=Object.assign(Object.create(OutlineRail.prototype),{doc:f.doc,menus:{reset(){}},host,run:0,
    dossiers:{begin(){}},notebookStars:{begin(){}},imageStars:{begin(){}},outcomes:new Map([['w',{rail:f.rail}]]),paintHeader(){}});
  const retired=retiredIds(f.doc);assert.equal(retired.get('topics'),child);assert.equal([...retired.values()].includes(f.parts.host),false);
  outline.begin(false);old.remove();
  const fresh=named('topics'),nav=named('topic-navigation');nav.append(fresh);body.append(nav);
  assert.equal(f.doc.getElementById('topics'),fresh);assert.equal(f.doc.getElementById('topic-navigation'),nav);
  retired.get('topics').textContent='late old page response';
  assert.equal(fresh.textContent,'');assert.equal(f.rail.links.get('a'),row);assert.equal(row.parent,f.parts.host);
  assert.deepEqual(f.ids(),['a']);assert.equal(f.cards.empty.hidden,true,'page retirement cannot claim the retained topics are empty');
});

test('847 a directly reached outcome uses its provisional outline row as the topic-list owner', async () => {
  const reads = [];
  const provisional = { id: 'outside' };
  const starList = () => ({ states: new Map(), refresh: async () => [] });
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    handles: { workspaceId: 'outside', workspaceTitle: 'Outside',
      view: async () => ({ instance_id: '847-test', items: [], next_cursor: null }) },
    run: 1, pages: new WorkspacePages('847-test'), outcomes: new Map(), paint() {},
    isOpen: () => true,
    outcome(item) {
      assert.equal(item.id, provisional.id);
      assert.equal(item.provisional, true);
      return provisional;
    },
    loadTopics: owner => reads.push(owner),
    dossiers: starList(), notebookStars: starList(), imageStars: starList(),
  });
  assert.equal(await outline.load(), true);
  assert.equal(reads.length, 1);
  assert.equal(reads[0], provisional);
});

const memory=()=>{const held=new Map();return{getItem:key=>held.get(key),setItem:(key,value)=>held.set(key,value)};};
test('847 NotebookPage opens in the remembered view and records a real view switch', t => {
  const doc=dom(t), node=()=>doc.createElement('div'), views=new NotebookViews({instance_id:'i',actor:'a'},memory());
  views.set('p','text');
  const page=new NotebookPage({host:node(),header:{title:node(),eyebrow:node(),description:node()},item:'p',viewPreference:views});
  assert.equal(page.mode,'text');
  page.sync=()=>{};page.paint=()=>{};page.switchView('cards');assert.equal(views.get('p'),'cards');
});
test('847 Notebook view persists per page, actor and instance, with safe storage fallback', () => {
  const storage=memory(), scope={instance_id:'instance',actor:'reader'}, views=new NotebookViews(scope,storage);
  assert.equal(views.get('a'),'text');
  views.set('a','cards');
  assert.equal(new NotebookViews(scope,storage).get('a'),'cards');
  assert.equal(views.get('b'),'text');
  assert.equal(new NotebookViews({...scope,actor:'other'},storage).get('a'),'text');
  assert.equal(new NotebookViews({...scope,instance_id:'other'},storage).get('a'),'text');
  storage.setItem(views.key('old'),'unknown-mode');
  assert.equal(views.get('old'),'text');
  const broken=new NotebookViews(scope,{getItem(){throw Error();},setItem(){throw Error();}});
  assert.equal(broken.get('a'),'text');
  broken.set('a','cards');
  assert.equal(broken.get('a'),'cards');
  views.set('a','text');
  assert.equal(new NotebookViews(scope,storage).get('a'),'text');
});

test('847 existing Notebook list updates its document icon on a real page view switch, without another read or command', async t => {
  const doc=dom(t), node=()=>doc.createElement('div'), scope={instance_id:'instance',actor:'reader'}, views=new NotebookViews(scope,memory());
  let reads=0,commands=0;const opened=[],list=node();
  const refs=new OutcomeReferences({scope:'w',host:node(),list,more:node(),message:Object.assign(node(),{hidden:true}),viewPreference:views,
    read:async()=>{reads++;return{items:[{id:'p',seq:1,title:'Notes',revision:2,draft:true,owner_scope:{kind:'workspace',id:'w'},source_ref:{kind:'memory',id:'p',revision:2}}],next_cursor:null};},
    open:(...args)=>opened.push(args),denied:()=>false});
  await refs.load();const row=list.children[0];assert.equal(row.dataset.mode,'text');assert.equal(row.querySelector('.notebook-document').dataset.mode,'text');
  const options={host:node(),header:{title:node(),eyebrow:node(),description:node()},item:'p',bootstrap:scope,viewPreference:views,send:()=>{commands++;}};
  const page=new NotebookPage(options);
  // The real switch and its real preference update; drawing/writing syncing
  // are covered by the existing Notebook checks, and require a loaded page.
  page.sync=()=>{};page.paint=()=>{};page.switchView('cards');
  assert.equal(list.children[0],row);assert.equal(row.dataset.mode,'cards');assert.equal(row.querySelector('.notebook-document').dataset.mode,'cards');
  assert.equal(row.querySelector('.draft-mark').textContent,'draft');assert.equal(reads,1);assert.equal(commands,0);
  row.onclick();assert.equal(opened[0][0].id,'p');assert.equal(opened[0][1],row);
  const reopened=new NotebookPage({...options,host:node()});assert.equal(reopened.mode,'cards');
  const explicit=new NotebookPage({...options,host:node(),mode:'text'});assert.equal(explicit.mode,'text');assert.equal(row.dataset.mode,'text');
});

test('847 composition has one topic query owner, shared Team renderer, and explicit column/strip styles', () => {
  const app=readFileSync(new URL('../web/app.mjs',import.meta.url),'utf8'), html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8'),css=readFileSync(new URL('../web/aim.css',import.meta.url),'utf8');
  const body=app.slice(app.indexOf('async function initializeOutcomePage'),app.indexOf('// The pipeline\'s views and commands'));
  assert.doesNotMatch(body,/new TopicRail|new TopicPages|topicRail\.load/);
  assert.match(body,/outcomeTopics: values => topicCards.paint\(values\)/);
  assert.match(html,/<header class="topic-header">[\s\S]*?id="outcome-team" class="topic-people"[\s\S]*?<\/header>/);
  assert.match(app,/pill:participantPill,dismissible:true/);assert.match(html,/id="outcome-team" class="topic-people"/);
  assert.match(css,/\.outcome-topic-grid\{display:grid;grid-template-columns:repeat\(auto-fit,minmax\(min\(100%,14rem\),1fr\)\)/);
  assert.match(css,/@media\(max-width:760px\)\{\.outcome-topic-grid\{grid-template-columns:minmax\(0,1fr\)/);
  assert.match(css,/\.outcome-topic-card\{[^}]*background:var\(--soft\);box-shadow:var\(--stack-cover-inset\)/);
  assert.match(css,/#outcome-references-list\{display:flex;gap:[^;]+;overflow-x:auto/);
});


test('960 shared cards show current latest prose and sheet counts without another read', async t => {
  const f=railFixture(t);
  f.queue.push(f.page([f.item('one',3,{message_count:1,latest_message:{author_id:'reader',author_kind:'human',opening:'Current newest words',sent_ms:1795120000000}}),f.item('two',2,{message_count:2}),f.item('ten',1,{message_count:10})]));
  await f.rail.load();
  const cards=f.host.querySelectorAll('a.outcome-topic-card');
  assert.equal(cards[0].querySelector('.outcome-topic-latest')?.text,'You Current newest words');
  assert.deepEqual(cards.map(card=>card.dataset.sheets),['0','1','2']);
  assert.equal(f.calls.length,1);
});

test('960 Notebook first words skip the repeated opening title and keep saved source identity', async t => {
  const doc=dom(t),node=()=>doc.createElement('div'),list=node(),opened=[];
  const refs=new OutcomeReferences({scope:'w',host:node(),list,more:node(),message:Object.assign(node(),{hidden:true}),viewPreference:new NotebookViews({instance_id:'i',actor:'a'},memory()),
    read:async()=>({items:[{id:'p',seq:1,title:'Train window',body:'# Train window\n\nThe train leaves at seven.',revision:2,owner_scope:{kind:'workspace',id:'w'},source_ref:{kind:'memory',id:'p',revision:2}}],next_cursor:null}),open:ref=>opened.push(ref),denied:()=>false});
  await refs.load();const row=list.children[0];
  assert.equal(row.querySelector('.outcome-page-opening')?.textContent,'The train leaves at seven.');
  row.onclick();assert.deepEqual(opened,[{kind:'memory',id:'p',revision:2}]);
});

test('960 filter uses exact waiting identities and preserves card links and its sole read owner', async t => {
  const f=railFixture(t);
  f.queue.push(f.page([f.item('mine',2,{state:'waiting',waiting_on:['reader']}),f.item('similar',1,{state:'waiting',waiting_on:['reader-long']})]));await f.rail.load();
  const mine=f.cards.cards.get('mine'),similar=f.cards.cards.get('similar'),hrefs=[mine.href,similar.href];
  f.cards.filter('reader');assert.equal(mine.classList.contains('outcome-topic-dim'),false);assert.equal(similar.classList.contains('outcome-topic-dim'),true);
  f.cards.filter(null);assert.equal(similar.classList.contains('outcome-topic-dim'),false);
  assert.deepEqual([mine.href,similar.href],hrefs);assert.equal(f.calls.length,1);
});

test('960 a latest message becoming held removes previously drawn prose on repaint', async t => {
  const f=railFixture(t),latest={author_id:'agent',author_kind:'agent',opening:'Previously visible words',sent_ms:1795120000000};
  f.queue.push(f.page([f.item('a',1,{latest_message:latest})]));await f.rail.load();
  const card=f.cards.cards.get('a');assert.ok(card.text.includes('Previously visible words'));
  f.queue.push(f.page([f.item('a',1,{latest_message:{...latest,opening:'',withheld:true}})]));await f.rail.load();
  assert.equal(f.cards.cards.get('a'),card);assert.equal(card.text.includes('Previously visible words'),false);assert.equal(card.querySelector('.outcome-topic-latest').hidden,true);
});

test('960 a Notebook title prefix never eats the first word of its prose',()=>{
  assert.equal(pageOpening('Trains leave at seven.','Train'),'Trains leave at seven.');
  assert.equal(pageOpening('# TRAIN WINDOW\n\nThe train leaves.','Train window'),'The train leaves.');
});
