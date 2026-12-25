import test from 'node:test';
import assert from 'node:assert/strict';
import { NotebookPage } from '../web/notebook-page.mjs';
import { caretRevealBy, watchNotebookCaret } from '../web/notebook-caret.mjs';

test('1074 visible caret never moves the page, including either exact edge', () => {
  for (const caret of [{top:100,bottom:120},{top:280,bottom:300},{top:180,bottom:200}])
    assert.equal(caretRevealBy(caret,{top:100,bottom:300},50,500),0);
});
test('1074 reveal is the exact top or bottom deficit, bounded by the page extent', () => {
  const area={top:100,bottom:300};
  assert.equal(caretRevealBy({top:89.5,bottom:109.5},area,50,500),-10.5);
  assert.equal(caretRevealBy({top:291,bottom:311},area,50,500),11);
  assert.equal(caretRevealBy({top:291,bottom:311},area,495,500),5);
  assert.equal(caretRevealBy({top:89,bottom:109},area,5,500),-5);
});
test('1074 invalid or unusable geometry is inert', () => {
  for(const [caret,area,top,max] of [[{top:0,bottom:20},{top:1,bottom:1},0,100],
    [{top:0,bottom:20},{top:2,bottom:1},0,100],[{top:30,bottom:20},{top:0,bottom:100},0,100],
    [{top:0,bottom:200},{top:0,bottom:100},0,100],[{top:NaN,bottom:20},{top:0,bottom:100},0,100],
    [{top:0,bottom:20},{top:0,bottom:100},0,-1],[null,{top:0,bottom:100},0,100]])
    assert.equal(caretRevealBy(caret,area,top,max),0);
});

// Scheduler/lifetime check only; this does not simulate native layout or input.
test('1074 retiring an editor cancels queued reveal and removes only its own listeners', () => {
  const queued=new Map();let serial=0;
  const view={AbortController,requestAnimationFrame(fn){queued.set(++serial,fn);return serial;},cancelAnimationFrame(id){queued.delete(id);}};
  const host=new EventTarget();host.scrollTop=12;
  const field=new EventTarget();field.ownerDocument={defaultView:view};
  const stop=watchNotebookCaret(field,host);
  field.dispatchEvent(new Event('beforeinput'));field.dispatchEvent(new Event('input'));
  assert.equal(queued.size,1);host.dispatchEvent(new Event('wheel'));assert.equal(queued.size,0);
  field.dispatchEvent(new Event('beforeinput'));field.dispatchEvent(new Event('input'));
  assert.equal(queued.size,1);stop();assert.equal(queued.size,0);
  field.dispatchEvent(new Event('input'));assert.equal(queued.size,0);assert.equal(host.scrollTop,12);
});

test('1074 coalesced inputs retain the position before the first native jump', () => {
  const queued=new Map();let serial=0;
  const host=new EventTarget();Object.assign(host,{scrollTop:12,scrollHeight:2000,clientHeight:1000,clientTop:0,
    getBoundingClientRect:()=>({top:0,bottom:1000})});
  const field=new EventTarget(), body={append(){}};
  const node=()=>({style:{},setAttribute(){},append(){},remove(){},
    getBoundingClientRect:()=>({top:0}),getClientRects:()=>[{top:0,bottom:20,height:20}]});
  const view={AbortController,innerHeight:1000,CSS:{supports:()=>false},getComputedStyle:el=>el===host?{overflowY:'auto'}:{overflowY:'visible'},
    requestAnimationFrame(fn){queued.set(++serial,fn);return serial;},cancelAnimationFrame(id){queued.delete(id);}};
  const doc={defaultView:view,body,createElement:node,createTextNode:()=>({}),activeElement:field};
  Object.assign(field,{ownerDocument:doc,isConnected:true,value:'words',selectionStart:5,selectionEnd:5,scrollTop:0,
    getBoundingClientRect:()=>({top:500-host.scrollTop,width:300})});
  const stop=watchNotebookCaret(field,host);
  field.dispatchEvent(new Event('beforeinput'));field.dispatchEvent(new Event('input'));
  host.scrollTop=431; // Browser moved while both input events await one frame.
  field.dispatchEvent(new Event('beforeinput'));field.dispatchEvent(new Event('input'));
  assert.equal(queued.size,1);[...queued.values()][0]();
  assert.equal(host.scrollTop,12,'visible final caret does not retain an intervening browser jump');
  queued.clear();
  view.matchMedia=()=>({matches:true});
  field.dispatchEvent(new Event('beforeinput'));field.dispatchEvent(new Event('input'));
  host.scrollTop=13;
  assert.equal(queued.size,1);[...queued.values()][0]();
  assert.equal(host.scrollTop,12,'the standalone phone Notebook restores its previous position');
  queued.clear();
  host.classList={contains:name=>name==='notebook-sheet-page'};
  field.dispatchEvent(new Event('beforeinput'));field.dispatchEvent(new Event('input'));
  host.scrollTop=13;
  assert.equal(queued.size,1);[...queued.values()][0]();
  assert.equal(host.scrollTop,13,'the phone sheet retains a native one-pixel adjustment for a visible caret');
  stop();
});

test('moving a card supersedes the pending typing frame but other typing still coalesces', () => {
  const queued = new Set();
  const view = {AbortController, requestAnimationFrame(fn) { queued.add(fn); return fn; },
    cancelAnimationFrame(fn) { queued.delete(fn); }};
  const field = Object.assign(new EventTarget(), {ownerDocument: {defaultView: view}});
  const stop = watchNotebookCaret(field, new EventTarget());
  try {
    const page = {stopCaret:stop, editing:{text:'Title',near:0}, act(){}, save(){}};
    for (const kind of ['down', 'up', 'indent', 'outdent']) {
      field.dispatchEvent(new Event('beforeinput'));
      field.dispatchEvent(new Event('input'));
      field.dispatchEvent(Object.assign(new Event('keydown'), {key:'x'}));
      assert.equal(queued.size, 1);
      NotebookPage.prototype.moveWriting.call(page, {kind});
      assert.equal(queued.size, 0);
    }
  } finally { stop(); }
});

test('a tap holds the page before the old card loses its action row, while keys reveal their selection', () => {
  const host = {scrollTop: 993};
  const page = Object.assign(Object.create(NotebookPage.prototype), {
    deck: {cards: [{title:'First', words:''}, {title:'Next', words:''}]}, host,
    pick(index) { assert.equal(index, 1); host.scrollTop -= 44; },
    edit() { this.openedAt = host.scrollTop; },
  });
  for (const keyed of [false, true]) {
    page.keyed = keyed;
    page.editAt('Next', 1, 0);
    assert.equal(page.openedAt, keyed ? 949 : 993);
  }
});

test('a moved editor clears the upper toolbar even when it exceeds the keyboard margin', () => {
  const view = {innerHeight:900, AbortController, requestAnimationFrame(){}, getComputedStyle:()=>({})};
  const owner = {scrollHeight:3100, clientHeight:900, scrollTop:900};
  const doc = {defaultView:view, scrollingElement:owner, getSelection:()=>({rangeCount:1}),
    createRange:()=>({setStart(){}, getBoundingClientRect:()=>({top:138,bottom:156,height:18})})};
  const field = doc.activeElement = Object.assign(new EventTarget(), {
    ownerDocument:doc, isContentEditable:true, contains:()=>true,
  });
  const bar = {classList:{contains:name=>name==='above'}, getBoundingClientRect:()=>({top:0,bottom:170})};
  const stop = watchNotebookCaret(field, new EventTarget(), bar);
  try {
    const page = {stopCaret:stop, editing:{text:'Title',near:0}, act(){}, save(){}};
    NotebookPage.prototype.moveWriting.call(page, {kind:'move', step:-1});
    assert.equal(owner.scrollTop,868);
    bar.hidden = true;
    NotebookPage.prototype.moveWriting.call(page, {kind:'indent'});
    assert.equal(owner.scrollTop,868);
  } finally { stop(); }
});

test('a shrinking visual viewport reveals the active card above the keyboard and ignores dismissal', () => {
  const viewport = Object.assign(new EventTarget(), {height:800, offsetTop:0});
  const view = {AbortController, innerHeight:800, visualViewport:viewport, matchMedia:()=>({matches:true}),
    requestAnimationFrame(fn) { this.frame = fn; return 1; }, cancelAnimationFrame() { this.frame = null; }, getComputedStyle:()=>({})};
  const owner = {scrollHeight:3000, clientHeight:800, scrollTop:400};
  const doc = {defaultView:view, scrollingElement:owner, getSelection:()=>({rangeCount:1}),
    createRange:()=>({setStart(){}, getBoundingClientRect:()=>({top:508,bottom:526,height:18})})};
  const field = doc.activeElement = Object.assign(new EventTarget(), {
    ownerDocument:doc, isContentEditable:true, contains:()=>true,
  });
  const host = new EventTarget();
  const bar = {parentElement:host, classList:{contains:()=>false}, getBoundingClientRect:()=>({top:348,bottom:430})};
  const stop = watchNotebookCaret(field, host, bar);
  try {
    viewport.height = 430;
    viewport.dispatchEvent(new Event('resize'));
    assert.equal(typeof view.frame, 'function');
    view.frame();
    assert.equal(owner.scrollTop, 578);
    view.frame = null;
    viewport.offsetTop = 65;
    viewport.dispatchEvent(new Event('scroll'));
    assert.equal(typeof view.frame, 'function');
    host.dispatchEvent(new Event('touchmove'));
    viewport.offsetTop = 90;
    viewport.dispatchEvent(new Event('scroll'));
    assert.equal(view.frame, null, 'deliberate panning takes over');
    field.dispatchEvent(new Event('focus'));
    viewport.height = 800;
    viewport.dispatchEvent(new Event('resize'));
    assert.equal(view.frame, null);
  } finally { stop(); }
});
