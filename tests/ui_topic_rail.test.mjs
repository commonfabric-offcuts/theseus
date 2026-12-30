import test from 'node:test';
import assert from 'node:assert/strict';
import { TopicPages, TopicRail, WorkspacePages, reread, revealTopicGroup, topicPosition } from '../web/topic-navigation.mjs';
import { clock } from '../web/times.mjs';
// Every time said out loud is read at noon on Friday 6 November 2026, whatever day the check runs.
clock.now = () => new Date(2026, 10, 6, 12, 0).getTime();
function fixture(t, { folds = false, storage = null, current = null } = {}) {
  const previous = globalThis.document;
  class Element {
    constructor() { this.children = []; this.dataset = {}; this.attributes = {}; this.hidden = false; this.disabled = false; this.handlers = {}; }
    // Replacing a row's words removes its previous badges and descriptions,
    // as textContent does in a browser; semantic lookup must see this draw.
    set textContent(value) { this.words = value; this.children = []; }
    get textContent() { return (this.words ?? '') + this.children.map(child => child.textContent).join(''); }
    addEventListener(name,fn) { this.handlers[name]=fn; }
    getBoundingClientRect() { return this.box; }
    getAttribute(k) { return this.attributes[k] ?? null; }
    setAttribute(k,v) { this.attributes[k] = v; } removeAttribute(k) { delete this.attributes[k]; }
    insertBefore(child, before) { child.remove(); const index = before ? this.children.indexOf(before) : this.children.length; this.children.splice(index,0,child); child.parent = this; }
    // As in a browser, a node taken out of the page, even to be put back elsewhere, loses focus.
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(x => x !== this); if (document.activeElement === this) document.activeElement = null; }
    focus() { document.activeElement = this; }
    append(...nodes) { for (const node of nodes) node.parent = this; this.children.push(...nodes); }
    replaceChildren(...nodes) {
      for (const child of [...this.children]) child.remove();
      this.words = '';
      this.append(...nodes);
    }
    contains(node) { for (let at = node; at; at = at.parent) if (at === this) return true; return false; }
    // Enough of a browser's closest for '.name' and '.name[data-key]'.
    closest(selector) {
      const [, name, key] = selector.match(/^\.([\w-]+)(?:\[data-([\w-]+)\])?$/);
      for (let at = this; at; at = at.parent) if (String(at.className ?? '').split(' ').includes(name) && (!key || Object.hasOwn(at.dataset, key))) return at;
      return null;
    }
  }
  globalThis.document = { createElement: () => new Element(), activeElement: null }; t.after(() => { globalThis.document = previous; });
  // Ids in letter order have newest stable positions first; the open topic z
  // has the newest position, so it heads the list wherever a page puts it.
  const at = id => 3e8 - [...id.padEnd(4, '\0')].slice(0, 4).reduce((sum, c) => sum * 128 + c.charCodeAt(0), 0);
  const item = id => ({ id, title: id, workspace_id: 'w1', list_position: at(id) }), pos = id => topicPosition(item(id));
  const page = (ids,next=null) => ({ instance_id: 'i1', items: ids.map(item), next_cursor: next === null ? null : pos(next) });
  const nodes = Object.fromEntries(['host','more','retry','message','area'].map(key => [key,new Element()]));
  nodes.area.append(nodes.host, nodes.more, nodes.retry);
  // The Done and Archived lines: a details element, its summary's words, its list and its More.
  const fold = () => ({ details: new Element(), label: new Element(), host: new Element(), more: new Element() });
  const lines = folds ? { done: fold(), archived: fold() } : {};
  for (const line of Object.values(lines)) { nodes.area.append(line.details); line.details.append(line.host, line.more); }
  const calls = [], opened = [], queue = [];
  const rail = new TopicRail({ ...nodes, ...lines, storage, reader: 'tony', pages: new TopicPages('i1','w1',current ?? { ...item('z'), list_position: 4e8 }), read: args => { calls.push(args); const r = queue.shift(); return typeof r==='function'?r():Promise.resolve(r); }, open: (id, title) => opened.push(title === id ? id : [id, title]), denied: error => error.status===403 });
  return { ...nodes, ...lines, rail, calls, opened, queue, item, page, pos };
}

// Core's bounded ordered answer, including a separately injected current row.
// The real TopicRail/TopicPages own all state, paging and painting below.
function more982(t, total) {
  const f=fixture(t,{folds:true}),rows=Array.from({length:total},(_,n)=>f.item(String.fromCharCode(97+n))),reads=[];
  f.rail.updateCurrent(rows[0]);
  f.rail.read=async args=>{
    reads.push(structuredClone(args));
    const start=args.cursor?rows.findIndex(row=>topicPosition(row)===args.cursor)+1:0;
    const items=rows.slice(start,start+args.limit);
    return{instance_id:'i1',items,next_cursor:start+items.length<rows.length?topicPosition(items.at(-1)):null,groups:{done:135,archived:0}};
  };
  const state=()=>({ids:f.host.children.map(x=>x.dataset.topicId),more:!f.more.hidden,done:f.done.label.textContent});
  return{...f,rows,reads,state};
}
test('982 navigation sequence never offers More when the injected current row completes the list',async t=>{
  const f=more982(t,21),trace=[];
  for(const at of [0,20,1,20]){
    f.rail.updateCurrent(f.rows[at]);await f.rail.load();
    const shown=f.state();trace.push({current:f.rows[at].id,...shown,unshown:f.rows.filter(row=>!shown.ids.includes(row.id)).map(row=>row.id)});
  }
  for(const step of trace)assert.equal(step.more,step.unshown.length>0,JSON.stringify(trace));
  assert.ok(trace.every(step=>step.done==='Done (135)'),JSON.stringify(trace));
});
test('982 More still brings genuinely unshown rows and preserves the Done count',async t=>{
  const f=more982(t,25);await f.rail.load();assert.equal(f.state().more,true);assert.equal(f.state().ids.length,20);
  await f.more.onclick();assert.equal(f.state().more,false);assert.equal(f.state().ids.length,25);assert.equal(f.state().done,'Done (135)');
  assert.equal(f.reads[0].limit,20);assert.equal(f.reads[1].limit,20);assert.equal(f.reads[1].cursor,topicPosition(f.rows[19]));
});
test('982 an exhausted short list stays exhausted across current-topic changes',async t=>{
  const f=more982(t,7);
  for(const at of [0,6,2]){f.rail.updateCurrent(f.rows[at]);await f.rail.load();assert.equal(f.state().more,false);assert.equal(f.state().ids.length,7);assert.equal(f.state().done,'Done (135)');}
});
test('982 shared reread still publishes the outcome list through WorkspacePages',async()=>{
  const pages=new WorkspacePages('i1');
  await reread(pages,async()=>({instance_id:'i1',items:[{id:'a',title:'A',owner_id:'reader',title_truncated:false,version:1},{id:'b',title:'B',owner_id:'reader',title_truncated:false,version:1}],next_cursor:null}));
  assert.deepEqual(pages.items.map(x=>x.id),['a','b']);assert.equal(pages.started,true);assert.equal(pages.next,null);
});
test('982 a new route in the same document retains the loaded extent and More truth',async t=>{
  const f=more982(t,25);await f.rail.load();await f.more.onclick();assert.equal(f.state().more,false);
  const fresh=new TopicRail({...f,reader:'tony',pages:new TopicPages('i1','w1',f.rows[1]),read:f.rail.read,open(){},denied:()=>false});
  await fresh.load();assert.equal(f.state().ids.length,25);assert.equal(f.state().more,false);assert.equal(f.state().done,'Done (135)');
});
for(const scope of ['reader','instance'])test('982 loaded extent does not cross '+scope,async t=>{
  const f=more982(t,25);await f.rail.load();await f.more.onclick();
  const fresh=new TopicRail({...f,reader:scope==='reader'?'another-reader':'tony',pages:new TopicPages(scope==='instance'?'another-instance':'i1','w1',f.rows[1]),
    read:async args=>({...await f.rail.read(args),instance_id:scope==='instance'?'another-instance':'i1'}),open(){},denied:()=>false});
  await fresh.load();assert.equal(f.state().ids.length,20);assert.equal(f.state().more,true);assert.equal(f.state().done,'Done (135)');
});
test('982 More consumes a duplicate current-topic tail without an empty extra press',async t=>{
  const f=more982(t,41);f.rail.updateCurrent(f.rows[40]);await f.rail.load();assert.equal(f.state().more,true);
  await f.more.onclick();assert.equal(f.state().ids.length,41);assert.equal(f.state().more,false);assert.equal(f.state().done,'Done (135)');
  assert.ok(f.reads.every(args=>args.limit===20||args.limit===1));
});
test('982 a refused tail probe publishes no partial More page and Retry keeps the original cursor',async t=>{
  const f=more982(t,41);f.rail.updateCurrent(f.rows[40]);await f.rail.load();const before=f.state(),read=f.rail.read;let failed=false;
  f.rail.read=async args=>{if(args.limit===1&&args.cursor===topicPosition(f.rows[39])&&!failed){failed=true;return{...await read(args),instance_id:'foreign'};}return read(args);};
  assert.equal(await f.more.onclick(),false);assert.deepEqual(f.state(),before);assert.equal(f.rail.pages.loaded.size,20);
  assert.equal(await f.retry.onclick(),true);assert.equal(f.state().ids.length,41);assert.equal(f.state().more,false);assert.equal(f.state().done,'Done (135)');
});
test('rail paging deduplicates current and hands final More focus to newly available links', async t => {
  const f=fixture(t);f.queue.push(f.page(['a','b'],'b'));await f.rail.load();
  const current=f.host.children[0];assert.equal(current.dataset.topicId,'z');assert.equal(current.attributes['aria-current'],'page');
  f.more.focus();f.queue.push(f.page(['c','z']));await f.more.onclick();
  assert.deepEqual(f.host.children.map(x=>x.dataset.topicId),['z','a','b','c']);assert.equal(f.host.children[0],current);
  assert.equal(f.more.hidden,true);assert.equal(document.activeElement.dataset.topicId,'c','final-page keyboard focus continues on the first newly added link');
  assert.deepEqual(f.calls,[{workspace_id:'w1',limit:20},{workspace_id:'w1',limit:20,cursor:f.pos('b')}]);
});
test('rail hands final More focus to a topic when the list also holds a folder', async t => {
  const f = fixture(t);
  const box = document.createElement('div');
  f.rail.foldersAtLevel = () => [{ folder: { id: 'folder' }, box }];
  f.queue.push(f.page(['a', 'b'], 'b'));
  await f.rail.load();
  assert.equal(f.host.children[0], box);
  f.more.focus();
  f.queue.push(f.page(['c', 'z']));
  await f.more.onclick();
  assert.equal(f.more.hidden, true);
  assert.equal(document.activeElement.dataset.topicId, 'c');
});
test('rail keeps previous links after errors, hides only on workspace denial and Retry restores access', async t => {
  const f=fixture(t);f.queue.push(f.page(['a','z']));await f.rail.load();
  const first=f.host.children[1];f.queue.push(()=>Promise.reject(Error('Offline')));await f.rail.load();
  assert.equal(f.host.hidden,false);assert.equal(f.host.children[1],first);assert.equal(f.retry.hidden,false);
  f.queue.push(()=>Promise.reject(Object.assign(Error('Denied'),{status:403})));await f.retry.onclick();
  assert.equal(f.host.hidden,true);f.rail.updateCurrent({...f.item('z'),title:'Renamed'});assert.equal(f.host.hidden,true);
  f.queue.push(f.page(['a','z']));await f.retry.onclick();assert.equal(f.host.hidden,false);
  assert.equal(f.host.children[0].textContent,'a');assert.equal(f.host.children[1].textContent,'Renamed');
});
test('rail coalesces repeated More and preserves native modified-link activation', async t => {
  const f=fixture(t);f.queue.push(f.page(['a'],'a'));await f.rail.load();
  let release;f.queue.push(()=>new Promise(resolve=>release=resolve));const first=f.more.onclick(),second=f.more.onclick();
  assert.equal(first,second);assert.equal(f.calls.length,2);release(f.page(['b','z']));await first;
  const a=f.host.children.find(x=>x.dataset.topicId==='a');let prevented=0;
  a.onclick({button:0,metaKey:true,preventDefault(){prevented++;}});assert.equal(prevented,0);assert.deepEqual(f.opened,[]);
  a.onclick({button:0,preventDefault(){prevented++;}});assert.equal(prevented,1);assert.deepEqual(f.opened,['a']);assert.equal(a.href,'?topic=a');
});

for (const group of ['done', 'archived']) test(`a locally revealed ${group} group offers More before its first read`, async t => {
  const status = group === 'done' ? { state: 'done', state_ms: 10 } : { archived: true };
  const f = fixture(t, { folds: true }), here = { ...f.item('a'), ...status }, next = { ...f.item('b'), ...status, state_ms: 5 };
  const parts = f[group], groups = { done: 0, archived: 0, [group]: 2 };
  f.rail.updateCurrent(here);
  f.queue.push({ ...f.page([]), groups });
  await f.rail.load();
  assert.equal(parts.more.hidden, true);
  revealTopicGroup(parts.details);
  parts.details.handlers.toggle();
  assert.deepEqual(f.calls, [{ workspace_id: 'w1', limit: 20 }]);
  assert.deepEqual(parts.host.children.map(link => link.dataset.topicId), ['a']);
  assert.equal(parts.more.hidden, false, 'More is visible on the locally revealed group');

  let release;
  f.queue.push(() => new Promise(resolve => { release = resolve; }));
  parts.more.focus();
  const first = parts.more.onclick();
  assert.equal(parts.more.onclick(), first, 'a repeated More shares the pending first read');
  release({ ...f.page([]), items: [here, next], groups });
  assert.equal(await first, true);
  assert.deepEqual(f.calls, [{ workspace_id: 'w1', limit: 20 }, { workspace_id: 'w1', [group]: true, limit: 20 }]);
  assert.deepEqual(parts.host.children.map(link => link.dataset.topicId), ['a', 'b']);
  assert.equal(parts.more.hidden, true);
  assert.equal(document.activeElement.dataset.topicId, 'b');
});

 test('rail ignores a touch retargeted from the gap but retains a deliberate link tap', t => {
  const f=fixture(t),link=f.host.children[0];link.box={left:50,right:150,top:10,bottom:54};let prevented=0;
  const touch=x=>({target:{closest:()=>link},changedTouches:[{clientX:x,clientY:25}],preventDefault(){prevented++;}});
  assert.equal(typeof f.host.handlers.touchend,'function');
  f.host.handlers.touchend(touch(45));assert.equal(prevented,1);
  f.host.handlers.touchend(touch(75));assert.equal(prevented,1,'an actual tap inside the link keeps its native click');
});

test('a topic list reload during More queues exactly one reread of what is loaded',async t=>{
  const f=fixture(t);f.queue.push(f.page(['a'],'a'));await f.rail.load();let release;
  f.queue.push(()=>new Promise(resolve=>release=resolve));const more=f.rail.load(true);
  const first=f.rail.load(),second=f.rail.load();assert.equal(first,second);f.queue.push(f.page(['a','b'],'b'),f.page(['c']));
  release(f.page(['b','c']));await more;await first;
  assert.deepEqual(f.calls.map(x=>x.cursor??null),[null,f.pos('a'),null,f.pos('b')]);assert.deepEqual(f.rail.pages.items.map(x=>x.id),['z','a','b','c']);
});

// A reload is asked for because something committed; a read already sent may
// not show it, so a reload never only joins one.
test('a reload asked for while a reload is reading runs once more after it, however many are asked', async t => {
  const f=fixture(t);let release;
  f.queue.push(()=>new Promise(resolve=>release=resolve),f.page(['a','b']));
  const refresh=f.rail.retry.onclick();
  const reload=f.rail.load(),again=f.rail.load();
  assert.notEqual(reload,refresh,'the reload does not settle with the read sent before it');assert.equal(reload,again);
  release(f.page(['a']));await refresh;await reload;
  assert.equal(f.calls.length,2,'one more read, made after the first');
  assert.deepEqual(f.rail.pages.items.map(x=>x.id),['z','a','b']);
  await f.rail.load();assert.equal(f.calls.length,3,'a later reload reads again');
});

test('a reload keeps the topics loaded with More: it reads them again, in pages as large as the view allows', async t => {
  const f=fixture(t);f.rail.pageMax=100;
  f.queue.push(f.page(['a','b'],'b'));await f.rail.load();
  f.queue.push(f.page(['c','d'],'d'));await f.rail.load(true);
  f.queue.push(f.page(['e','f'],'f'));await f.rail.load(true);
  // A row arrived inside what is loaded: the extent, not the count, says where to stop.
  f.queue.push(f.page(['a','b','b2','c'],'c'),f.page(['d','e','f'],'f'));
  await f.rail.load();
  assert.deepEqual(f.calls.slice(3),[{workspace_id:'w1',limit:20},{workspace_id:'w1',limit:20,cursor:f.pos('c')}]);
  assert.deepEqual(f.rail.pages.items.map(x=>x.id),['z','a','b','b2','c','d','e','f']);
  assert.equal(f.more.hidden,false,'what lies past the loaded rows is still behind More');
  // Rows that arrived early in the list do not cut the reload short of the last row loaded.
  f.queue.push(f.page(['a','a1','a2','a3','b','b2','c'],'c'),f.page(['d','e','f','g'],'g'));await f.rail.load();
  assert.deepEqual(f.rail.pages.items.map(x=>x.id).slice(-3),['e','f','g']);
  // Past one page's worth, a reload asks for as many rows as are loaded, up to the view's maximum.
  const many=Array.from({length:45},(_,n)=>'r'+String(n).padStart(2,'0'));
  f.queue.push(f.page(many,'r44'));await f.rail.load();
  f.queue.push(f.page(many));await f.rail.load();
  assert.deepEqual(f.calls.at(-1),{workspace_id:'w1',limit:45});
  f.rail.pageMax=30;f.queue.push(f.page(many.slice(0,30),'r29'),f.page(many.slice(30)));await f.rail.load();
  assert.deepEqual(f.calls.slice(-2),[{workspace_id:'w1',limit:30},{workspace_id:'w1',limit:30,cursor:f.pos('r29')}]);
  assert.equal(f.rail.pages.loaded.size,45);
});

test('a reload whose later page fails leaves the list as it was and says so', async t => {
  const f=fixture(t);
  f.queue.push(f.page(['a'],'a'));await f.rail.load();
  f.queue.push(f.page(['b']));await f.rail.load(true);
  f.queue.push(f.page(['a'],'a'),()=>Promise.reject(Error('Offline')));
  assert.equal(await f.rail.load(),false);
  assert.deepEqual(f.rail.pages.items.map(x=>x.id),['z','a','b']);assert.equal(f.retry.hidden,false);
});

test('117 a topic-list script failure preserves the existing notice and Retry', async t => {
  const f = fixture(t);
  const log = t.mock.method(console, 'error', () => {});
  const fault = new TypeError('reading this.writing.running');
  f.queue.push(() => Promise.reject(Object.assign(Error('Access changed'), { status: 403 })));
  assert.equal(await f.rail.load(), false);
  const notice = 'Workspace topics are unavailable. Retry to check access.';
  assert.equal(f.message.textContent, notice);

  f.queue.push(() => Promise.reject(fault));
  assert.equal(await f.retry.onclick(), false);
  assert.equal(f.message.textContent, notice);
  assert.equal(f.message.hidden, false);
  assert.equal(f.retry.hidden, false);

  const paint = f.rail.paint.bind(f.rail);
  f.rail.paint = () => { throw fault; };
  f.queue.push(f.page(['a']));
  assert.equal(await f.retry.onclick(), false);
  assert.equal(f.message.textContent, notice);
  assert.equal(f.message.hidden, false);
  assert.equal(f.retry.hidden, false);
  assert.deepEqual(log.mock.calls.map(call => call.arguments[0]), [fault, fault]);

  f.rail.paint = paint;
  f.queue.push(f.page(['a']));
  assert.equal(await f.retry.onclick(), true);
  assert.equal(f.message.hidden, true);
  assert.equal(f.retry.hidden, true);
});

test('the open topic\'s row carries the count the list read for it', async t => {
  const f=fixture(t),unread=(id,count,addressed=0)=>({...f.item(id),unread:count,addressed});
  f.queue.push({instance_id:'i1',items:[unread('a',1),unread('z',3,1)],next_cursor:null});await f.rail.load();
  const row=f.host.children.find(x=>x.dataset.topicId==='z');
  assert.equal(row.children[0]?.textContent,'3');assert.match(row.children[1]?.textContent,/3 unread, 1 sent to you by name/);
  assert.equal(f.rail.pages.items.find(x=>x.id==='z').title,'z','the open topic still shows what the page knows of it');
});

test('a row drawn again with what it already shows is left alone, and one whose count changed is drawn anew', async t => {
  const f = fixture(t), counted = (id, unread) => ({ ...f.item(id), unread, addressed: 0 });
  f.queue.push({ instance_id: 'i1', items: [counted('a', 2), f.item('z')], next_cursor: null }); await f.rail.load();
  const link = f.host.children.find(x => x.dataset.topicId === 'a'), drawn = [...link.children];
  assert.equal(drawn[0].textContent, '2');
  f.queue.push({ instance_id: 'i1', items: [counted('a', 2), f.item('z')], next_cursor: null }); await f.rail.load();
  assert.equal(f.host.children[1], link);
  assert.ok(link.children.length === drawn.length && link.children.every((child, index) => child === drawn[index]), 'the same badge, not a second one');
  f.queue.push({ instance_id: 'i1', items: [counted('a', 3), f.item('z')], next_cursor: null }); await f.rail.load();
  const count = link.children.find(child => String(child.className).split(' ').includes('unread-count'));
  assert.ok(count, 'the changed row still has its unread count');
  assert.equal(link.children.filter(child => String(child.className).split(' ').includes('unread-count')).length, 1, 'only the current count remains');
  assert.equal(count.textContent, '3');
  assert.equal(count.attributes['aria-hidden'], 'true', 'the visual count is spoken by its description once');
  assert.ok(link.children.some(child => child.className === 'sr-only' && child.textContent === ', 3 unread'), 'the actual accessible count is updated too');
  // Each thing a row shows, changed alone, draws it anew.
  const base = { ...counted('a', 3), state: 'waiting', waiting_on: ['x'] };
  for (const change of [{ state: 'review' }, { waiting_on: ['y'] }, { asks: [{ actor_id: 'y', message_id: 'm1', by: 'x', since_ms: 1 }] },
    { state_note: 'note' }, { addressed: 1 }, { title: 'A' }, { work: { observed: true, seen_ms: 1, by: 'x', how: 'posted', waits: false } }]) {
    f.queue.push({ instance_id: 'i1', items: [base, f.item('z')], next_cursor: null }); await f.rail.load();
    const before = [...link.children];
    f.queue.push({ instance_id: 'i1', items: [{ ...base, ...change }, f.item('z')], next_cursor: null }); await f.rail.load();
    assert.ok(link.children.length !== before.length || before.some((child, index) => child !== link.children[index]), JSON.stringify(change));
  }
});

test('a row shows the work dot only while the server observes work, and says when activity was last seen', async t => {
  const f = fixture(t), at = new Date(2026, 10, 5, 7, 41).getTime();
  const busy = { ...f.item('a'), work: { observed: true, seen_ms: at, by: 'fable', how: 'turn', waits: false } };
  const quiet = { ...f.item('b'), work: { observed: false, seen_ms: at, by: 'fable', how: 'posted', waits: false } };
  f.queue.push({ instance_id: 'i1', items: [busy, quiet, f.item('z')], next_cursor: null }); await f.rail.load();
  const [a, b] = ['a', 'b'].map(id => f.host.children.find(x => x.dataset.topicId === id));
  assert.deepEqual(a.children.map(node => node.className), ['topic-work', 'sr-only']);
  // A state and a time (item 86): who worked in it last and when, never that nobody is working.
  assert.equal(a.children.at(-1).textContent, ' · fable · yesterday 7:41 AM');
  assert.equal(a.attributes.title, undefined);
  assert.deepEqual(b.children.map(node => node.className), ['sr-only']);
  assert.equal(b.children.at(-1).textContent, ' · Quiet since yesterday 7:41 AM');
  assert.equal(b.attributes.title, undefined);
});
// The key under the topics, which says what the work ring means, shows only
// while a row wears the ring.
test('the key to the work ring shows while a row has observed work, and not otherwise', async t => {
  const f = fixture(t), key = { hidden: true };
  const rail = new TopicRail({ host: f.host, more: f.more, retry: f.retry, message: f.message, key, pages: new TopicPages('i1', 'w1', null),
    read: () => Promise.resolve(f.queue.shift()), open() {}, denied: () => false, reader: 'tony' });
  const work = observed => ({ observed, seen_ms: 1, by: 'fable', how: 'posted', waits: false });
  f.queue.push({ instance_id: 'i1', items: [{ ...f.item('a'), work: work(false) }, f.item('b')], next_cursor: null });
  await rail.load();
  assert.equal(key.hidden, true, 'no ring, no key');
  f.queue.push({ instance_id: 'i1', items: [{ ...f.item('a'), work: work(true) }, f.item('b')], next_cursor: null });
  await rail.load();
  assert.equal(key.hidden, false, 'a ring on a row: the key says what it means');
  f.queue.push({ instance_id: 'i1', items: [{ ...f.item('a'), work: work(false) }], next_cursor: null });
  await rail.load();
  assert.equal(key.hidden, true, 'the ring gone, the key goes');
});

// Done and archived topics fold into a line each, under the rest.
const shown = host => host.children.map(x => x.dataset.topicId);
const memory = () => { const kept = new Map(); return { kept, getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) }; };
const listed = (f, ids, groups, extra = {}) => ({ ...f.page(ids), groups, ...extra });
const as = (f, id, fields) => ({ ...f.item(id), ...fields });

test('done and archived topics fold into lines that say how many they hold and are read only when opened', async t => {
  const f = fixture(t, { folds: true, current: { ...f0('t1') } });
  function f0(id) { return { id, title: id, workspace_id: 'w1', list_position: 1 }; }
  f.queue.push(listed(f, ['a', 'b'], { done: 2, archived: 1 }));
  await f.rail.load();
  assert.deepEqual(f.calls, [{ workspace_id: 'w1', limit: 20 }], 'a closed line is not read');
  assert.deepEqual(shown(f.host), ['a', 'b', 't1']);
  assert.equal(f.done.details.hidden, false); assert.equal(f.done.label.textContent, 'Done (2)');
  assert.equal(f.archived.details.hidden, false); assert.equal(f.archived.label.textContent, 'Archived (1)');
  assert.deepEqual(shown(f.done.host), []);
  // Opening the Done line reads the done list, which says done to the server.
  f.done.details.open = true;
  f.queue.push({ instance_id: 'i1', items: [as(f, 'c', { state: 'done', state_ms: 20 }), as(f, 'd', { state: 'done', state_ms: 10 })], next_cursor: null, groups: { done: 2, archived: 1 } });
  f.done.details.handlers.toggle(); await f.rail.loading;
  assert.deepEqual(f.calls.at(-1), { workspace_id: 'w1', done: true, limit: 20 });
  assert.deepEqual(shown(f.done.host), ['c', 'd']);
  // A reload reads every open line again, and only those.
  f.queue.push(listed(f, ['a', 'b'], { done: 2, archived: 1 }), { instance_id: 'i1', items: [as(f, 'd', { state: 'done', state_ms: 10 })], next_cursor: null, groups: { done: 1, archived: 1 } });
  await f.rail.load();
  assert.deepEqual(f.calls.slice(-2), [{ workspace_id: 'w1', limit: 20 }, { workspace_id: 'w1', done: true, limit: 20 }]);
  assert.deepEqual(shown(f.done.host), ['d']); assert.equal(f.done.label.textContent, 'Done (1)');
  // A row in a done line opens its topic with its own title.
  f.done.host.children[0].onclick({ button: 0, preventDefault() {} });
  assert.deepEqual(f.opened, ['d']);
  // The archived line reads the archived list.
  f.archived.details.open = true;
  f.queue.push({ instance_id: 'i1', items: [as(f, 'e', { archived: true }), as(f, 'g', { archived: true, state: 'done' })], next_cursor: null, groups: { done: 1, archived: 2 } });
  f.archived.details.handlers.toggle(); await f.rail.loading;
  assert.deepEqual(f.calls.at(-1), { workspace_id: 'w1', archived: true, limit: 20 });
  assert.deepEqual(shown(f.archived.host), ['e', 'g']); assert.equal(f.archived.label.textContent, 'Archived (2)');
  // An empty line is not shown.
  f.queue.push(listed(f, ['a'], { done: 0, archived: 0 }), { instance_id: 'i1', items: [], next_cursor: null, groups: { done: 0, archived: 0 } },
    { instance_id: 'i1', items: [], next_cursor: null, groups: { done: 0, archived: 0 } });
  await f.rail.load();
  assert.equal(f.done.details.hidden, true); assert.equal(f.archived.details.hidden, true);
});

test('a line stays open or closed as the person left it, per person on this browser', async t => {
  const storage = memory();
  const f = fixture(t, { folds: true, storage });
  assert.equal(f.done.details.open, false, 'closed until opened');
  f.done.details.open = true; f.queue.push(listed(f, [], { done: 1, archived: 0 }));
  f.done.details.handlers.toggle(); await f.rail.loading;
  assert.deepEqual([...storage.kept.values()].map(v => JSON.parse(v)), [{ done: true }]);
  assert.deepEqual([...storage.kept.keys()], ['aim-next.topic-lists.i1.tony']);
  // The next page this person opens starts with Done open and reads it with the rest.
  const again = fixture(t, { folds: true, storage });
  assert.equal(again.done.details.open, true); assert.equal(again.archived.details.open, false);
  again.queue.push(listed(again, ['a'], { done: 1, archived: 0 }), { instance_id: 'i1', items: [as(again, 'c', { state: 'done' })], next_cursor: null, groups: { done: 1, archived: 0 } });
  await again.rail.load();
  assert.deepEqual(again.calls, [{ workspace_id: 'w1', limit: 20 }, { workspace_id: 'w1', done: true, limit: 20 }]);
  assert.deepEqual(shown(again.done.host), ['c']);
  // Closing it is kept too; storage that fails leaves the line working.
  again.done.details.open = false; again.done.details.handlers.toggle();
  assert.deepEqual(JSON.parse(storage.kept.get('aim-next.topic-lists.i1.tony')), { done: false });
  const broken = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
  const third = fixture(t, { folds: true, storage: broken });
  assert.equal(third.done.details.open, false);
  third.done.details.open = true; third.queue.push(listed(third, [], { done: 0, archived: 0 }));
  third.done.details.handlers.toggle(); await third.rail.loading;
  assert.equal(third.calls.length, 1);
});

test('a topic that moved between lists is shown once, where the list read last puts it, and the open topic where its state puts it', async t => {
  const f = fixture(t, { folds: true });
  f.done.details.open = true;
  // b was said done between the two reads of one reload: the done list, read last, has it.
  f.queue.push(listed(f, ['a', 'b'], { done: 1, archived: 0 }), { instance_id: 'i1', items: [as(f, 'b', { state: 'done', state_ms: 30 }), as(f, 'c', { state: 'done', state_ms: 20 })], next_cursor: null, groups: { done: 2, archived: 0 } });
  await f.rail.load();
  assert.deepEqual(shown(f.host), ['z', 'a']); assert.deepEqual(shown(f.done.host), ['b', 'c']);
  // The open topic, said done on this page, moves to the done line before any list is read again.
  f.rail.updateCurrent({ ...f.item('z'), state: 'done', state_ms: 40 });
  assert.deepEqual(shown(f.host), ['a']); assert.deepEqual(shown(f.done.host), ['z', 'b', 'c']);
});

// A closed line read earlier keeps its rows from then; once the counts say it
// holds nothing, those rows do not keep it on the page (review of 72-98, finding 1).
test('a closed line whose last topic left it is not shown, with nothing behind it; the open topic said done before the line was read keeps it', async t => {
  const f = fixture(t, { folds: true });
  f.done.details.open = true;
  f.queue.push(listed(f, ['a'], { done: 1, archived: 0 }), { instance_id: 'i1', items: [as(f, 'c', { state: 'done', state_ms: 20 })], next_cursor: null, groups: { done: 1, archived: 0 } });
  await f.rail.load();
  assert.deepEqual(shown(f.done.host), ['c']); assert.equal(f.done.label.textContent, 'Done (1)');
  // The person closes the line; then a message reopens c, the last done topic.
  f.done.details.open = false; f.done.details.handlers.toggle();
  f.queue.push(listed(f, ['a', 'c'], { done: 0, archived: 0 }));
  await f.rail.load();
  assert.deepEqual(f.calls.at(-1), { workspace_id: 'w1', limit: 20 }, 'the closed line is not read');
  assert.deepEqual(shown(f.host), ['z', 'a', 'c']);
  assert.equal(f.done.details.hidden, true, 'no "Done (0)" line with nothing behind it: ' + f.done.label.textContent);
  // The open topic said done on this page, before the Done line was ever read, keeps the line shown, holding it.
  const g = fixture(t, { folds: true });
  g.queue.push(listed(g, ['a'], { done: 0, archived: 0 }));
  await g.rail.load();
  assert.equal(g.done.details.hidden, true);
  g.rail.updateCurrent({ ...g.item('z'), list_position: 4e8, state: 'done' });
  assert.deepEqual(shown(g.done.host), ['z']);
  assert.equal(g.done.details.hidden, false, 'the open topic, now done, is in the Done line');
  assert.equal(g.done.label.textContent, 'Done (1)', 'and counted, though the counts read before said none: never "Done (0)" with a topic behind it');
});

test('the outcome is empty only when no list holds a topic', async t => {
  const f = fixture(t, { folds: true, current: null });
  f.rail.pages.current = null; for (const list of f.rail.lists) list.pages.current = null;
  assert.equal(f.rail.empty, false, 'not before the list is read');
  f.queue.push(listed(f, [], { done: 1, archived: 0 })); await f.rail.load();
  assert.equal(f.rail.empty, false, 'a done topic is a topic');
  f.queue.push(listed(f, [], { done: 0, archived: 1 })); await f.rail.load();
  assert.equal(f.rail.empty, false, 'so is an archived one');
  f.queue.push(listed(f, [], { done: 0, archived: 0 })); await f.rail.load();
  assert.equal(f.rail.empty, true);
});

// The list keeps still under the pointer and around the focused row.
const moved = (f, id, list_position, fields = {}) => ({ ...f.item(id), list_position, ...fields });

test('a change found while the pointer is over the list redraws its rows in place and moves them once the pointer leaves', async t => {
  const f = fixture(t);
  f.queue.push(f.page(['a', 'b', 'c'])); await f.rail.load();
  assert.deepEqual(shown(f.host), ['z', 'a', 'b', 'c']);
  const rows = [...f.host.children];
  f.area.handlers.pointerenter?.();
  // A replacement list puts c first after z; b is renamed; a new topic arrives.
  f.queue.push({ instance_id: 'i1', items: [moved(f, 'c', 3.5e8), moved(f, 'aa', 3.4e8), f.item('a'), { ...f.item('b'), title: 'B renamed' }], next_cursor: null });
  await f.rail.load();
  assert.deepEqual(shown(f.host), ['z', 'a', 'b', 'c'], 'nothing moves under the pointer');
  assert.deepEqual([...f.host.children], rows);
  assert.equal(rows[2].textContent, 'B renamed', 'what a row says is current');
  f.area.handlers.pointerleave?.();
  assert.deepEqual(shown(f.host), ['z', 'c', 'aa', 'a', 'b'], 'once the pointer leaves, the list takes its order');
  // A later change with the pointer away moves at once.
  f.queue.push(f.page(['a', 'b', 'c'])); await f.rail.load();
  assert.deepEqual(shown(f.host), ['z', 'a', 'b', 'c']);
});

test('what the person asks for under the pointer shows at once', async t => {
  const f = fixture(t);
  f.queue.push(f.page(['a', 'b'], 'b')); await f.rail.load();
  f.area.handlers.pointerenter?.();
  f.queue.push(f.page(['c'])); await f.more.onclick();
  assert.deepEqual(shown(f.host), ['z', 'a', 'b', 'c'], 'More adds its rows under the pointer');
  f.queue.push(() => Promise.reject(Error('Offline'))); await f.rail.load();
  f.queue.push({ instance_id: 'i1', items: [moved(f, 'c', 3.5e8), f.item('a'), f.item('b')], next_cursor: null }); await f.retry.onclick();
  assert.deepEqual(shown(f.host), ['z', 'c', 'a', 'b'], 'and so does Retry');
});

test('a focused row keeps its focus while rows move around it, and leaves its list only once focus moves on', async t => {
  const f = fixture(t, { folds: true });
  f.done.details.open = true;
  const empty = { instance_id: 'i1', items: [], next_cursor: null, groups: { done: 0, archived: 0 } };
  f.queue.push(listed(f, ['a', 'b', 'c'], { done: 0, archived: 0 }), empty); await f.rail.load();
  const b = f.host.children.find(x => x.dataset.topicId === 'b'); b.focus();
  // A replacement list puts b at the top, and keeps the focus.
  f.queue.push(listed(f, [], { done: 0, archived: 0 }, { items: [moved(f, 'b', 3.5e8), f.item('a'), f.item('c')] }), empty);
  await f.rail.load();
  assert.deepEqual(shown(f.host), ['z', 'b', 'a', 'c']);
  assert.equal(document.activeElement, b, 'the focused row was not taken out to move it');
  // b is said done elsewhere: it stays where it is, focused, until focus moves on.
  f.queue.push(listed(f, ['a', 'c'], { done: 1, archived: 0 }), { ...empty, items: [as(f, 'b', { state: 'done', state_ms: 30 })], groups: { done: 1, archived: 0 } });
  await f.rail.load();
  assert.deepEqual(shown(f.host), ['z', 'b', 'a', 'c']); assert.deepEqual(shown(f.done.host), []);
  assert.equal(document.activeElement, b);
  const a = f.host.children.find(x => x.dataset.topicId === 'a'); a.focus(); f.area.handlers.focusin?.();
  assert.deepEqual(shown(f.host), ['z', 'a', 'c']); assert.deepEqual(shown(f.done.host), ['b']);
  assert.equal(document.activeElement, a);
  // A topic that leaves every list while focused stays until focus leaves the lists.
  f.queue.push(listed(f, ['c'], { done: 1, archived: 0 }), { ...empty, items: [as(f, 'b', { state: 'done', state_ms: 30 })], groups: { done: 1, archived: 0 } });
  await f.rail.load();
  assert.deepEqual(shown(f.host), ['z', 'a', 'c']); assert.equal(document.activeElement, a);
  document.activeElement = null; f.area.handlers.focusout?.({ relatedTarget: null });
  assert.deepEqual(shown(f.host), ['z', 'c']);
});

// Focus moving from one row to another passes through no row: in a browser the
// row losing it fires focusout before the next row has it. Moving rows then
// could take away the row the focus is going to, so the lists wait for focusin.
test('focus going from one row to another moves nothing until it lands, then the row it left moves on', async t => {
  const f = fixture(t, { folds: true });
  f.done.details.open = true;
  const empty = { instance_id: 'i1', items: [], next_cursor: null, groups: { done: 0, archived: 0 } };
  f.queue.push(listed(f, ['a', 'b', 'c'], { done: 0, archived: 0 }), empty); await f.rail.load();
  const b = f.host.children.find(x => x.dataset.topicId === 'b'); b.focus();
  f.queue.push(listed(f, ['a', 'c'], { done: 1, archived: 0 }), { ...empty, items: [as(f, 'b', { state: 'done', state_ms: 30 })], groups: { done: 1, archived: 0 } });
  await f.rail.load();
  assert.deepEqual(shown(f.host), ['z', 'a', 'b', 'c'], 'b stays while it has the focus');
  // Tab to c: b loses the focus first, toward c, while nothing has it.
  const c = f.host.children.find(x => x.dataset.topicId === 'c');
  document.activeElement = null; f.area.handlers.focusout({ relatedTarget: c });
  assert.deepEqual(shown(f.host), ['z', 'a', 'b', 'c'], 'nothing moves while the focus is between two rows');
  assert.deepEqual(shown(f.done.host), []);
  c.focus(); f.area.handlers.focusin();
  assert.deepEqual(shown(f.host), ['z', 'a', 'c']); assert.deepEqual(shown(f.done.host), ['b']);
  assert.equal(document.activeElement, c, 'the focus is on the row it went to');
});

test('opening a line under the pointer shows its rows at once, whether it was read before or opens while another read runs', async t => {
  const f = fixture(t, { folds: true }), done = (...ids) => ({ instance_id: 'i1', items: ids.map((id, i) => as(f, id, { state: 'done', state_ms: ids.length - i })), next_cursor: null, groups: { done: ids.length, archived: 0 } });
  f.done.details.open = true;
  f.queue.push(listed(f, ['a'], { done: 1, archived: 0 }), done('c')); await f.rail.load();
  assert.deepEqual(shown(f.done.host), ['c']);
  // Closed, the line is not read; b is said done meanwhile.
  f.done.details.open = false; f.done.details.handlers.toggle();
  f.queue.push(listed(f, ['a'], { done: 2, archived: 0 })); await f.rail.load();
  // The pointer is on the list, as it is whenever the summary is clicked.
  f.area.handlers.pointerenter?.();
  f.done.details.open = true;
  f.queue.push(listed(f, ['a'], { done: 2, archived: 0 }), done('b', 'c'));
  f.done.details.handlers.toggle(); await f.rail.loading;
  assert.equal(f.done.label.textContent, 'Done (2)');
  assert.deepEqual(shown(f.done.host), ['b', 'c'], 'a line read before opens with what it holds now');
  // A line opened for the first time while another read runs reads once that one ends, and shows at once too.
  const archived = { instance_id: 'i1', items: [as(f, 'e', { archived: true })], next_cursor: null, groups: { done: 2, archived: 1 } };
  let release; f.queue.push(() => new Promise(resolve => release = resolve), done('b', 'c'));
  const running = f.rail.load();
  f.archived.details.open = true;
  f.queue.push(listed(f, ['a'], { done: 2, archived: 1 }), done('b', 'c'), archived);
  f.archived.details.handlers.toggle();
  const queued = f.rail.queued;
  release(listed(f, ['a'], { done: 2, archived: 0 })); assert.equal(await running, true, f.message.textContent); assert.equal(await queued, true, f.message.textContent);
  assert.deepEqual(shown(f.archived.host), ['e'], 'the line opened during a read shows its rows under the pointer');
  // A reload nobody asked for, after it, still keeps still under the pointer.
  f.queue.push(listed(f, ['a', 'g'], { done: 2, archived: 1 }), done('b', 'c'), archived);
  await f.rail.load();
  assert.deepEqual(shown(f.host), ['z', 'a'], 'an unasked reload still holds rows under the pointer');
  // So does an unasked reload that waits on another read: an earlier asked one does not carry over.
  f.queue.push(() => new Promise(resolve => release = resolve), done('b', 'c'), archived);
  const reading = f.rail.load(), waiting = f.rail.load();
  f.queue.push(listed(f, ['a', 'g', 'h'], { done: 2, archived: 1 }), done('b', 'c'), archived);
  release(listed(f, ['a', 'g'], { done: 2, archived: 1 })); assert.equal(await reading, true, f.message.textContent); assert.equal(await waiting, true, f.message.textContent);
  assert.deepEqual(shown(f.host), ['z', 'a'], 'a waiting reload nobody asked for holds rows under the pointer');
  f.area.handlers.pointerleave?.();
  assert.deepEqual(shown(f.host), ['z', 'a', 'g', 'h']);
});

// A topic row that waits on the reader lands at the question in the feed.
// A row waiting on someone else, or on nobody, opens at the topic's usual position.
test('a topic row waiting on the reader opens the topic at its question, and a row waiting on someone else opens only the topic', async t => {
  const f = fixture(t), at = f.item('a').list_position;
  const asked = (id, actor, message) => ({ ...f.item(id), asks: [{ actor_id: actor, message_id: message, by: 'fable', since_ms: at }] });
  f.queue.push({ instance_id: 'i1', items: [asked('a', 'tony', 'm-ask-a'), asked('b', 'cynthia', 'm-ask-b'), f.item('c')], next_cursor: null });
  await f.rail.load();
  const row = id => f.host.children.find(x => x.dataset.topicId === id);
  const opened = [];
  f.rail.open = (...args) => opened.push(args);
  for (const id of ['a', 'b', 'c']) row(id).onclick({ button: 0, preventDefault() {} });
  assert.deepEqual(opened, [['a', 'a', 'm-ask-a', 'waiting'], ['b', 'b', null], ['c', 'c', null]], 'only the question to the reader is targeted');
  assert.deepEqual(['a', 'b', 'c'].map(id => row(id).href), ['?topic=a&message=m-ask-a&land=waiting', '?topic=b', '?topic=c'], 'the link says where a press goes');
  // Answered, the row opens the topic again.
  f.queue.push({ instance_id: 'i1', items: [f.item('a'), f.item('c')], next_cursor: null });
  await f.rail.load();
  opened.length = 0; row('a').onclick({ button: 0, preventDefault() {} });
  assert.deepEqual([opened, row('a').href], [[['a', 'a', null]], '?topic=a']);
});


test('item 641 activity updates a topic row without changing its stable position', async t => {
  const f = fixture(t);
  f.queue.push(f.page(['a', 'b', 'c'])); await f.rail.load();
  const before = shown(f.host), current = f.rail.pages.current;
  f.rail.updateCurrent({ ...current, activity_ms: 999999999 });
  f.queue.push({ instance_id: 'i1', items: ['a', 'b', 'c'].map((id, n) => ({ ...f.item(id), activity_ms: 1000 * n, unread: n })), next_cursor: null });
  await f.rail.load();
  assert.deepEqual(shown(f.host), before, 'current and other topics keep their positions while activity and counts change');
});

// Item 1174 extends 613's unread-count destination to the topic row itself.
// Without unread, the row keeps its existing destination.
test('a topic row and its unread count open the oldest unread message; a row with nothing unread opens as before', async t => {
  const f = fixture(t), at = f.item('a').activity_ms;
  const unread = (id, count, ask = null) => ({ ...f.item(id), unread: count, addressed: 0, ...(ask ? { asks: [{ actor_id: 'tony', message_id: ask, by: 'fable', since_ms: at }] } : {}) });
  f.queue.push({ instance_id: 'i1', items: [unread('a', 2), unread('b', 1, 'm-ask-b'), unread('c', 0)], next_cursor: null });
  await f.rail.load();
  const row = id => f.host.children.find(x => x.dataset.topicId === id);
  const count = id => row(id).children.find(x => String(x.className).split(' ').includes('unread-count')) ?? null;
  const opened = [];
  f.rail.open = (...args) => opened.push(args);
  for (const id of ['a', 'b']) {
    assert.equal(count(id).dataset.lands, 'unread', `${id}'s count leads to its oldest unread message`);
    assert.equal(count(id).title, undefined);
    assert.ok(row(id).children.some(node => node.textContent === '. Return shows the oldest unread message'));
    row(id).onclick({ button: 0, target: count(id), preventDefault() {} });
    row(id).onclick({ button: 0, target: row(id), preventDefault() {} });
  }
  assert.deepEqual(opened, [['a', 'a', null, 'unread'], ['a', 'a', null, 'unread'], ['b', 'b', null, 'unread'], ['b', 'b', null, 'unread']],
    'row and count land on the oldest unread message, including a topic waiting on a question');
  assert.equal(count('c'), null, 'a topic with nothing unread shows no count');
  opened.length = 0; row('c').onclick({ button: 0, target: row('c'), preventDefault() {} });
  assert.deepEqual(opened, [['c', 'c', null]]);
  // A modified press is the browser's own, with the same unread destination.
  let prevented = 0; opened.length = 0;
  row('a').onclick({ button: 0, metaKey: true, target: count('a'), preventDefault() { prevented++; } });
  assert.deepEqual([opened, prevented, row('a').href], [[], 0, '?topic=a&at=unread']);
});

test('1005 retired read cannot publish partial lists, erase rows or show a move notice', async t => {
  const f=fixture(t,{folds:true}); f.queue.push(f.page(['a','b'])); await f.rail.load();
  const nodes=[...f.host.children], before=structuredClone(f.rail.pages.items);
  let release;const held=new Promise(done=>release=done);
  f.rail.read=async()=>{await held;return f.page(['c']);};
  const run=f.rail.load(); f.rail.invalidate(); release(); await run;
  assert.deepEqual(f.rail.pages.items,before);assert.deepEqual(f.host.children,nodes);
  assert.equal(f.message.hidden,true);assert.equal(f.retry.hidden,true);
  f.rail.read=async()=>f.page(['c']);await f.rail.load();assert.ok(f.host.children.some(n=>n.dataset.topicId==='c'));
});
test('1005 only typed supersession is quiet; unreadable and access failures remain visible',async t=>{
  const f=fixture(t);f.queue.push(f.page(['a']));await f.rail.load();const nodes=[...f.host.children];
  f.rail.read=async()=>{throw Object.assign(Error('The page moved on before this was read.'),{code:'READ_SUPERSEDED'});};
  await f.rail.load();assert.equal(f.message.hidden,true);assert.deepEqual(f.host.children,nodes);
  f.rail.read=async()=>{throw Error('AIM returned an unreadable response. Confirmation is unknown.');};
  await f.rail.load();assert.equal(f.message.hidden,false);assert.match(f.message.textContent,/unreadable/);assert.deepEqual(f.host.children,nodes);
  f.rail.read=async()=>{throw Object.assign(Error('Gone'),{status:403});};await f.rail.load();assert.match(f.message.textContent,/unavailable/);assert.equal(f.host.hidden,true);
});

test('1046 a retired page cannot replace retained topic rows or show Retry', async t => {
  const f = fixture(t);
  let active = true;
  f.rail.readOwner = () => () => active;
  f.queue.push(f.page(['a']));
  assert.equal(await f.rail.load(), true);
  const retained = [...f.host.children];
  for (const response of [() => f.page(['b']), () => { throw Error('The folder read failed'); }]) {
    active = true;
    f.queue.push(async () => {
      queueMicrotask(() => { active = false; });
      return response();
    });
    assert.equal(await f.rail.load(), true);
    assert.deepEqual(f.host.children, retained);
    assert.equal(f.message.hidden, true);
    assert.equal(f.retry.hidden, true);
  }
  active = true;
  f.queue.push(f.page(['b']));
  assert.equal(await f.rail.load(), true);
  assert.ok(f.host.children.some(row => row.dataset.topicId === 'b'));
});

test('1005 all open lists publish together; a failed folded-list read keeps the prior active extent',async t=>{
 const f=fixture(t,{folds:true});f.queue.push(f.page(['a','b']));await f.rail.load();f.done.details.open=true;
 const before=structuredClone(f.rail.pages.items),nodes=[...f.host.children];
 f.rail.read=async args=>{if(args.done)throw Error('Done read failed');return f.page(['c']);};
 assert.equal(await f.rail.load(),false);assert.deepEqual(f.rail.pages.items,before);assert.deepEqual(f.host.children,nodes);
 f.rail.read=async args=>args.done?{instance_id:'i1',items:[],next_cursor:null}:f.page(['c']);
 assert.equal(await f.rail.load(),true);assert.ok(f.host.children.some(n=>n.dataset.topicId==='c'));
});

test('1005 a late list cannot overwrite newer current-topic facts',async t=>{
 const f=fixture(t);f.queue.push(f.page(['a']));await f.rail.load();let release;
 f.rail.read=async()=>new Promise(done=>release=done);const loading=f.rail.load();
 const newer={...f.rail.pages.current,title:'Newer title while read was out'};f.rail.updateCurrent(newer);
 release(f.page(['a']));await loading;assert.equal(f.rail.pages.current.title,newer.title);assert.equal(f.host.children.find(n=>n.dataset.topicId===newer.id).textContent,newer.title);
});

test('1005 leaving a current topic beyond the first page cannot drop its already drawn row',async t=>{
 const f=more982(t,41);f.rail.updateCurrent(f.rows[40]);await f.rail.load();const before=[...f.host.children].map(n=>n.dataset.topicId);
 f.rail.updateCurrent(null);assert.deepEqual(f.host.children.map(n=>n.dataset.topicId),before);
 await f.rail.load();for(const id of before)assert.ok(f.host.children.some(n=>n.dataset.topicId===id),id);
 assert.equal(f.rail.pages.current,null);assert.ok(f.reads.every(q=>q.limit<=20));
});


test('918 a retained outline extent rereads every page in the first packet’s confirmed scope', async t => {
  const f = fixture(t);
  f.rail.outline = true;
  f.rail.rootScope = true;
  f.rail.updateCurrent(null);
  const rows = [...'abcdefghijklmnopqrstuvwxyz'].map((id, index) => ({
    ...f.item(id), home: index % 2 ? 'filed' : null, aliases: [],
  }));
  let truncated = false;
  f.rail.read = async args => {
    f.calls.push(args);
    const root = args.scope === 'root' && !truncated;
    const pool = root ? rows.filter(item => item.home === null) : rows;
    const start = args.cursor ? pool.findIndex(item => topicPosition(item) === args.cursor) + 1 : 0;
    // Simulate a bounded frame smaller than the requested limit.
    const items = pool.slice(start, start + 5);
    return { instance_id: 'i1', items,
      next_cursor: start + items.length < pool.length ? topicPosition(items.at(-1)) : null,
      ...(args.cursor ? {} : { outline_scope: root ? 'root' : 'flat', ...(root ? { folders: [] } : {}) }) };
  };
  await f.rail.load();
  while (f.rail.pages.next) await f.rail.load(true);
  assert.deepEqual(f.rail.pages.items.map(row => row.id), rows.filter(item => item.home === null).map(row => row.id));

  for (const fallback of [true, false]) {
    truncated = fallback; f.calls.length = 0;
    await f.rail.load();
    assert.ok(f.calls.length > 1);
    assert.equal(f.calls[0].scope, 'root');
    assert.ok(f.calls.slice(1).every(call => call.scope === (fallback ? undefined : 'root')));
    assert.equal(f.rail.pages.items.some(row => row.home === 'filed'), fallback);
  }
});

test('918 an empty tree keeps the current topic reachable while unavailable rows stay out of the root', t => {
  const f = fixture(t), current = f.item('z');
  const pages = new TopicPages('i1', 'w1', current);
  pages.accept({ ...f.page(['a']), outline_scope: 'root', folders: [] });
  assert.deepEqual(pages.items.map(row => row.id), ['z']);
  pages.accept({ ...f.page(['a']), outline_scope: 'root', folders: [{ id: 'f' }] });
  assert.deepEqual(pages.items, []);
});


test('918 the root starts with the reader’s old list folds and keeps subsequent choices separately', t => {
  const entries = new Map(), storage = {
    getItem: name => entries.get(name) ?? null,
    setItem: (name, value) => entries.set(name, value),
  };
  const { rail } = fixture(t, { folds: true, storage });
  rail.keep('done', true);
  rail.outline = true;
  assert.equal(rail.kept().done, true);
  rail.keep('done', false);
  assert.equal(rail.kept().done, false);
  rail.outline = false;
  assert.equal(rail.kept().done, true);
});

test('1336 one creation slot survives early and delayed lists, a rename, then a confirmed move', t => {
  const { rail, host, item } = fixture(t);
  const ids = () => host.children.map(el => el.dataset.topicId);
  const entry = { confirmed: false, title: 'New' };
  rail.creating.set('b', entry);
  rail.pages.loaded.set('a', item('a'));
  rail.pages.loaded.set('b', { ...item('b'), title: 'New' });
  rail.paint(true);
  assert.deepEqual(ids(), ['z', 'a'], 'a commit arriving before publish cannot duplicate the field');
  entry.confirmed = true;
  rail.paint(true);
  assert.deepEqual(ids(), ['b', 'z', 'a']);
  const link = host.children[0];
  assert.equal(entry.needsPlacement, true);
  rail.updateCurrent({ ...item('b'), title: 'Edited' });
  rail.pointed = true;
  rail.updateCurrent(item('a'));
  assert.equal(link.textContent, 'Edited', 'a held list cannot paint a pre-rename title');
  assert.equal(rail.title('b'), 'Edited');
  rail.pointed = false;
  rail.updateCurrent(null);
  rail.pages.current = null;
  rail.paint(true);
  assert.equal(host.children[0], link);
  assert.equal(link.textContent, 'Edited');
  rail.pages.loaded.delete('b');
  rail.paint(true);
  assert.equal(host.children[0], link);
  assert.equal(link.textContent, 'Edited');
  assert.equal(rail.pages.loaded.has('b'), false);
  rail.pointed = true;
  rail.updateCurrent({ ...item('b'), title: 'Edited' });
  assert.equal(link.attributes['aria-current'], 'page');
  rail.updateCurrent(item('a'));
  assert.equal(link.attributes['aria-current'], undefined);
  assert.equal(rail.title('b'), 'Edited');
  rail.pointed = false;
  rail.removePlacements(['b']);
  assert.deepEqual(ids(), ['a']);
  assert.equal(rail.creating.size, 0);
});

async function creationVisit(t) {
  const { OutlineRail } = await import('../web/outline-rail.mjs');
  const { rail, host, item, page, queue } = fixture(t);
  const fold = { host, visibleIds: new Set(['b', 'z']), invalidate() {} };
  const outcome = { rail, fold, folders: { rows: new Map() } };
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    outcomes: new Map([['w1', outcome]]), handles: { currentTopic: () => rail.selected },
    doc: { defaultView: { matchMedia: () => ({ matches: false }) } },
  });
  rail.pages.accept(page(['b'], 'b'));
  rail.updateCurrent(item('z'));
  const earlier = rail.links.get('z'), moving = rail.links.get('b');
  moving.setAttribute('data-move-pending', '');
  moving.setAttribute('aria-disabled', 'true');
  return { outline, outcome, fold, rail, host, item, page, queue, earlier, moving };
}

test('1748 consecutive creations keep the earlier off-page row until departure, even with a move pending', async t => {
  const { outline, outcome, fold, rail, host, item, page, queue, earlier, moving } = await creationVisit(t);
  const cursor = rail.pages.next;
  const arrivals = [];
  for (const id of ['a2', 'a1', 'a0']) {
    outline.startTopicVisit(outcome, id);
    arrivals.unshift(id);
    rail.updateCurrent(item(id));
    queue.push(page([...arrivals, 'b'], 'b'));
    await rail.load(false, true);
    assert.deepEqual(shown(host), [...arrivals, 'b', 'z']);
    assert.equal(rail.links.get('z'), earlier);
    assert.equal(rail.links.get('b'), moving);
    assert.equal(moving.getAttribute('aria-disabled'), 'true');
    assert.equal(rail.pages.loaded.has('z'), false);
    assert.equal(rail.pages.next, cursor);
    assert.ok(fold.visitRows.has('z'));
    fold.visibleIds = new Set(shown(host));
  }
  outline.finishTopicVisit();
  assert.deepEqual(shown(host), [...arrivals, 'b']);
  assert.equal(fold.visitRows, null);
});

test('1748 refusing a second open restores the first visit until an actual departure', async t => {
  const { outline, outcome, fold, rail, host, item, page, queue, earlier, moving } = await creationVisit(t);
  outline.startTopicVisit(outcome, 'a1');
  rail.updateCurrent(item('a1'));
  queue.push(page(['a1', 'b'], 'b'));
  await rail.load(false, true);
  fold.visibleIds = new Set(shown(host));
  const before = fold.visitRows;

  outline.startTopicVisit(outcome, 'a0');
  queue.push(page(['a0', 'a1', 'b'], 'b')); // Publication succeeded before navigation.
  await rail.load(false, true);
  outline.finishTopicVisit('a0'); // The shell's last departure check refused the open.
  outline.finishTopicVisit('a0'); // The submitter may observe the same refusal.
  assert.deepEqual(shown(host), ['a0', 'a1', 'b', 'z']);
  assert.equal(outline.topicVisit.id, 'a1');
  assert.deepEqual(fold.visitRows, new Set([...before, 'a0']), 'the published link keeps the editor slot');
  assert.equal(rail.links.get('z'), earlier);
  assert.equal(moving.getAttribute('aria-disabled'), 'true');

  outline.startTopicVisit(outcome, 'a3');
  outline.finishTopicVisit('a0'); // A late refusal cannot cancel a newer visit.
  assert.equal(outline.topicVisit.id, 'a3');
  outline.finishTopicVisit();
  assert.deepEqual(shown(host), ['a0', 'a1', 'b']);
  assert.equal(fold.visitRows, null);
});

for (const confirmed of [true, false]) {
  test(`1714 a previous topic stays out of its old rail after ${confirmed ? 'a confirmed move' : 'an exhaustive refresh'}`, async t => {
    const { rail, host, item, page, queue } = fixture(t);
    rail.pages.accept(page(['a'], 'a'));
    rail.updateCurrent(item('b'));
    const previous = rail.links.get('b');
    rail.visitPrevious = rail.rowItems.get(previous);
    rail.updateCurrent(item('a'));

    queue.push(page(['a'], 'a'));
    await rail.load(false, true);
    assert.deepEqual(shown(host), ['a', 'b'], 'a partial read cannot disprove membership');
    assert.equal(rail.links.get('b'), previous);

    if (confirmed) {
      previous.focus();
      rail.removePlacements(['b']);
      assert.deepEqual(shown(host), ['a'], 'an acknowledged move releases even a focused retained row');
      queue.push(page(['a'], 'a'));
    } else {
      queue.push(page(['a']));
    }
    await rail.load(false, true);
    assert.deepEqual(shown(host), ['a']);
    assert.equal(rail.visitPrevious, null);
  });
}

test('1336 a local close retires a new link before an outstanding list refresh', t => {
  const { rail, host } = fixture(t);
  const owner = { instanceId: 'i1', actor: 'tony', authority: {} };
  rail.closeProjection.configure(owner);
  rail.creating.set('new', { confirmed: true, title: 'Fresh' });
  rail.paint(true);
  assert.equal(host.children[0].dataset.topicId, 'new');
  rail.closeProjection.set({ ...owner, workspaceId: 'w1', topic: { id: 'new' }, phase: 'sending', id: 'closing' });
  assert.equal(rail.creating.size, 0);
  assert.deepEqual(host.children.map(el => el.dataset.topicId), ['z']);
});

test('1336 Retry after a failed post-publish read retires a moved topic instead of pinning it', async t => {
  const { OutlineRail } = await import('../web/outline-rail.mjs');
  const { host, more, retry, message, area, page } = fixture(t);
  const outcome = { id: 'w1', fold: { soon() {} }, folders: { project: () => false, selectTopicHome() {}, atLevel: () => [] } };
  let failed = true;
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    outcomes: new Map([[outcome.id, outcome]]), bootstrap: { actor: 'tony' }, handles: {}, run: 1,
    paintConversation() {}, scheduleSnapshot() {}, tree: { soon() {} },
    read: async () => {
      if (failed) throw Error('Temporarily unavailable');
      return { ...page([]), folders: [], conversation_topic: null };
    },
  });
  const pages = new TopicPages('i1', outcome.id, null, 'active', true);
  const rail = outcome.rail = outline.makeRail(outcome, { pages, host, more, retry, message }, area);
  rail.creating.set('new', { confirmed: true, title: 'Fresh' });
  rail.paint(true);
  outline.refreshAfterCreation(outcome.id, 'new');
  await new Promise(setImmediate);
  assert.equal(retry.hidden, false);
  assert.equal(rail.creating.size, 1);
  failed = false;
  await retry.onclick();
  await new Promise(setImmediate);
  assert.equal(rail.creating.size, 0);
  assert.equal(host.children.length, 0);
  assert.equal(outline.createdLists.size, 0);
});

for (const action of ['Undo', 'move back']) for (const read of ['waiting', 'already painted']) {
  test(`1484 a rapid move and ${action} restores the source under the pointer with its previous read ${read}`, async t => {
    const { OutlineRail } = await import('../web/outline-rail.mjs');
    const { rail, host, queue, page, calls } = fixture(t);
    rail.pages.folderId = 'inspection';
    rail.pages.current = rail.selected = null;
    const original = page(['a', 'b']);
    const source = { rail, folder: { id: 'inspection' }, body: { hidden: false }, box: { closest: () => null } };
    const outcome = { id: 'w1', folders: { rows: new Map([['inspection', source]]) } };
    const outline = Object.assign(Object.create(OutlineRail.prototype), {
      refreshFolders() {}, isOpen: () => true,
    });
    const before = { home: 'inspection', alias: false }, after = { home: 'repairs', alias: false };
    const move = { workspace_id: 'w1', dest: 'repairs', changes: [{ topic_id: 'a', before, after }] };
    const back = { ...move, changes: [{ topic_id: 'a', before: after, after: before }] };
    if (action === 'Undo') back.undo_of = 'move';
    else back.dest = 'inspection';
    queue.push(original);
    await rail.load();
    rail.pointed = true;
    for (let cycle = 0; cycle < 2; cycle++) {
      await outline.reloadTopicPlacements(outcome, move);
      assert.deepEqual(shown(host), ['b']);
      const old = Promise.withResolvers();
      queue.push(() => old.promise);
      const pending = rail.load(false, true, 'folder-sync');
      if (read === 'already painted') {
        old.resolve(page(['b']));
        await pending;
      }
      queue.push(original);
      const refresh = outline.reloadTopicPlacements(outcome, back);
      if (read === 'waiting') {
        assert.deepEqual(shown(host), ['a', 'b']);
        old.resolve(page(['b']));
      }
      await Promise.all([pending, refresh]);
      assert.deepEqual(shown(host), ['a', 'b']);
      assert.equal(calls.at(-1).folder_id, 'inspection');
      assert.equal(rail.pointed, true);
    }
  });
}

for (const action of ['Undo', 're-alias']) {
  test(`1484 ${action} retires a hidden alias read without opening the folder or changing other placements`, async t => {
    const { OutlineRail } = await import('../web/outline-rail.mjs');
    const { rail, host, queue, page, calls } = fixture(t);
    rail.pages.folderId = 'alias';
    rail.pages.current = rail.selected = null;
    queue.push(page(['a', 'b', 'c']));
    await rail.load();
    rail.removePlacements(['a', 'b']);
    const folder = { rail, body: { hidden: true } };
    const outcome = { id: 'w1', folders: { rows: new Map([['alias', folder]]) } };
    const outline = Object.assign(Object.create(OutlineRail.prototype), { refreshFolders() {} });
    const change = { topic_id: 'a', before: { home: 'other', alias: false }, after: { home: 'other', alias: true } };
    const receipt = { workspace_id: 'w1', dest: 'alias', changes: [change] };
    if (action === 'Undo') receipt.undo_of = 'remove-alias';
    await outline.reloadTopicPlacements(outcome, { ...receipt, workspace_id: 'elsewhere' });
    assert.deepEqual(shown(host), ['c']);
    const old = Promise.withResolvers();
    queue.push(() => old.promise);
    const pending = rail.load(false, false, 'folder-sync');
    await outline.reloadTopicPlacements(outcome, receipt);
    old.resolve(page(['c']));
    await pending;
    assert.deepEqual(shown(host), ['a', 'c']);
    assert.equal(calls.length, 2);
    assert.equal(folder.body.hidden, true);
  });
}

for (const level of [false, true]) test(`Done ignores saved ${level ? 'level' : 'flat'} ranks until reopen`, async t => {
  const f = fixture(t, { folds: true });
  const ids = ['a', 'z', 'b'];
  const order = level ? { revision: 1, entries: ids.map(id => ({ kind: 'topic', id })) } : { revision: 1, ids };
  const groups = { done: 2, archived: 0 };
  const finished = (id, state_ms) => as(f, id, { state: 'done', state_ms });
  f.done.details.open = true;
  f.rail.updateCurrent(as(f, 'z', { state: 'active' }));
  f.queue.push(listed(f, ['z'], groups, { order }),
    { ...listed(f, [], groups, { order }), items: [finished('b', 20), finished('a', 10)] });
  assert.equal(await f.rail.load(), true);
  assert.deepEqual(shown(f.done.host), ['b', 'a']);
  f.rail.updateCurrent(finished('z', 30));
  assert.deepEqual(shown(f.done.host), ['z', 'b', 'a']);
  f.rail.updateCurrent(as(f, 'z', { state: 'active', state_ms: 40 }));
  assert.deepEqual(shown(f.done.host), ['b', 'a']);
  f.queue.push(listed(f, ['a', 'b', 'z'], { done: 0, archived: 0 }, { order }),
    listed(f, [], { done: 0, archived: 0 }, { order }));
  assert.equal(await f.rail.load(), true);
  assert.deepEqual(shown(f.host), ids);
});

async function folderRails(t, read) {
  const { OutlineRail } = await import('../web/outline-rail.mjs');
  const { page } = fixture(t);
  const outcome = { id: 'w1', folders: { rows: new Map(), atLevel: () => [], aliasOf: () => null } };
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    bootstrap: { actor: 'tony' }, handles: {}, run: 1, scheduleSnapshot() {}, tree: { soon() {} }, read,
  });
  const folder = id => {
    const pages = new TopicPages('i1', outcome.id, null, 'active', true, undefined, id);
    const host = document.createElement('div'), more = document.createElement('button');
    const retry = document.createElement('button'), message = document.createElement('span');
    const rail = outline.makeRail(outcome, { pages, host, more, retry, message }, host);
    t.after(() => rail.disposeProjection());
    return rail;
  };
  return { folder, page };
}

test('1819 a folder reopen keeps foreground priority through a coalesced sync in either order', async t => {
  const calls = [];
  let held;
  const { folder, page } = await folderRails(t, async (name, args, readClass, current, trigger) => {
    calls.push([name, args.folder_id, readClass, trigger]);
    await held.promise;
    return page(['new']);
  });
  const rail = folder('folder');
  for (const order of [['initial', 'folder-sync'], ['folder-sync', 'initial']]) {
    held = Promise.withResolvers();
    const pending = rail.load(false, false, 'folder-sync');
    const queued = rail.load(false, true, order[0]);
    assert.equal(rail.load(false, false, order[1]), queued);
    held.resolve();
    await Promise.all([pending, queued]);
    assert.deepEqual(calls.splice(0), [
      ['workspace_topics', 'folder', 'background', undefined],
      ['workspace_topics', 'folder', 'foreground', 'initial'],
    ]);
    assert.deepEqual(rail.host.children.map(row => row.dataset.topicId), ['new']);
    assert.equal(rail.queuedTrigger, null);
  }
  await Promise.all([rail.load(), rail.load(false, false, 'folder-sync')]);
  assert.equal(calls.at(-1)[2], 'background', 'a later sync does not inherit click priority');
});

test('1819 a late sync cannot paint retired rows after another folder opens', async t => {
  const { Shell } = await import('../web/in-place-navigation.mjs');
  const shell = new Shell(), held = Promise.withResolvers();
  shell.handles = {};
  const { folder, page } = await folderRails(t, shell.view.bind(shell));
  shell.read = async (name, args) => args.folder_id === 'old' ? held.promise : page(['fresh']);
  const old = folder('old'), next = folder('next');
  const sync = old.load(false, false, 'folder-sync');
  await new Promise(setImmediate);
  const open = next.load();
  await new Promise(setImmediate);
  assert.deepEqual([...next.links.keys()], ['fresh']);
  old.invalidate();
  held.resolve(page(['stale']));
  await Promise.all([sync, open]);
  assert.equal(old.host.children.length, 0);
  assert.deepEqual([...next.links.keys()], ['fresh']);
});

test('1824 first folder shows a cue until the rows arrive, never on a warm refresh', async t => {
  const {rail, queue, page} = fixture(t);
  rail.pages.current = null;
  const cue = rail.loadingRow = {hidden:true};
  const first = Promise.withResolvers(), next = Promise.withResolvers();
  queue.push(() => first.promise, () => next.promise);
  const reading = rail.load(false, true);
  assert.equal(cue.hidden, false);
  first.resolve(page(['a']));
  assert.equal(await reading, true);
  assert.equal(cue.hidden, true);
  const refreshing = rail.load();
  assert.equal(cue.hidden, true);
  next.resolve(page(['b']));
  assert.equal(await refreshing, true);
  assert.equal(cue.hidden, true);
});
