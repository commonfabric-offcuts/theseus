import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {keepPendingSendPlace} from '../web/pending-sends.mjs';

const source=readFileSync(new URL('../web/app.mjs',import.meta.url),'utf8');
function actual(name) {
  const a=source.indexOf('function '+name+'('), b=source.indexOf('\n}',a);
  assert.ok(a>=0&&b>a,name);return source.slice(a,b+2);
}
function fixture({y=0, height=1400, cardTop=730, before='', priority=''}={}) {
  let docTop=cardTop+y, active;
  const writes=[],scrolls=[],values=new Map(),priorities=new Map();
  const style={
    getPropertyValue:k=>values.get(k)??'',getPropertyPriority:k=>priorities.get(k)??'',
    setProperty(k,v,p=''){values.set(k,String(v));priorities.set(k,p);writes.push(['set',k,String(v),p]);},
    removeProperty(k){values.delete(k);priorities.delete(k);writes.push(['remove',k]);}
  };
  if(before)style.setProperty('padding-top',before,priority);
  const padding=side=>parseFloat(style.getPropertyValue(side))||0;
  const win={scrollY:y,innerHeight:900,addEventListener(){},removeEventListener(){},
    scrollBy({top}){scrolls.push(top);this.scrollY=Math.max(0,Math.min(Math.max(0,height+padding('padding-top')+padding('padding-bottom')-900),this.scrollY+top));}};
  const list={style,isConnected:true,hidden:false,contains:n=>n===card||n===link,
    compareDocumentPosition:()=>4,getBoundingClientRect:()=>({top:padding('padding-top')-win.scrollY})};
  const card={dataset:{id:'canonical',seq:'2',pendingSend:'A'},isConnected:true,
    getBoundingClientRect:()=>({top:docTop+padding('padding-top')-win.scrollY,bottom:docTop+padding('padding-top')-win.scrollY+100,height:100,left:0,width:600}),
    getClientRects:()=>[{}],contains:n=>n===card||n===link,
    closest:q=>q==='[data-pending-send]'?card:null,focus(){active=card;},
    compareDocumentPosition:()=>0};
  const link={closest:()=>card,focus(){active=link;}};
  const outside={tagName:'BUTTON',closest:()=>null,focus(){active=outside;}};
  const body={};
  const doc={body,get activeElement(){return active;},set activeElement(v){active=v;},defaultView:win,
    getSelection:()=>({isCollapsed:true}),addEventListener(){},removeEventListener(){},querySelectorAll:()=>[card],
    documentElement:{get scrollHeight(){return height+padding('padding-top')+padding('padding-bottom');}}};
  list.ownerDocument=doc;list.querySelectorAll=()=>card.dataset.pendingSend?[card]:[];
  const home={style,open:false,parentElement:list,contains:()=>false};
  const main={style,contains:()=>false,addEventListener(){},removeEventListener(){},removeAttribute(){}};
  const observers=[];
  class Observer{constructor(cb){this.cb=cb;observers.push(this);}observe(){}unobserve(){}disconnect(){this.stopped=true;}takeRecords(){return [];}}
  const c=vm.createContext({desktopTopicBar:null,document:doc,window:win,innerHeight:900,innerWidth:1512,
    $:id=>({messages:list,main,'new-message-sheet':home})[id],
    getComputedStyle:n=>({getPropertyValue:k=>n.style.getPropertyValue(k)}),Node:{DOCUMENT_POSITION_FOLLOWING:4},
    roomy:null,anchorHold:null,listEndHold:null,listActAnchor:null,retired:false,topicUnavailable:false,anchorDepth:0,anchorActing:false,anchorWatch:null,
    inline:null,registry:{},views:{},typingField:()=>false,actedListCard:()=>null,firstInView:()=>card,
    entries:()=>[card],drawn:()=>true,loadedAfter:()=>null,retainArrivalAnchor:()=>{},newAbove:new Set(),newAboveButton:null,
    ResizeObserver:Observer,MutationObserver:Observer,stackState:()=>({waiting:new Set()}),
    trackInteractionLayout:()=>({rebase(){},settle(){},stop(){}}),observeFlowChildren:()=>()=>{},
    rememberListAnchor:()=>{},arrivalLayoutChanged:()=>false,requestAnimationFrame:()=>1,cancelAnimationFrame(){},
    clearWritingPlace(){},settleWritingPlace(){},trimWritingRooms(){},writingPlaceScrolled(){},scrollIntent:null});
  const recordStart=source.indexOf('const newBelow =');
  const recordEnd=source.indexOf('function watchListAnchor(',recordStart);
  assert.ok(recordStart>=0&&recordEnd>recordStart,'Record arrival state used by the anchor watcher');
  vm.runInContext(source.slice(recordStart,recordEnd),c,{filename:'actual-app:record-arrivals'});
  for(const n of ['restorePendingSendPlace','holdRoom','captureListAnchor','restoreListAnchor','noteReaderScroll','clearScrolledRoom','watchListAnchor'])
    vm.runInContext(actual(n),c,{filename:'actual-app:'+n});
  active=card;
  return {c,doc,win,list,card,link,outside,style,writes,scrolls,home,observers,
    grow:n=>{height+=n;},move:n=>{docTop+=n;},top:()=>card.getBoundingClientRect().top,call:(name,...args)=>c[name](...args),
    release:()=>{c.roomy?.();c.roomy=null;}};
}
for(const owner of ['card','link','outside'])test('1275 send underflow settles without room and next list paint cannot recreate it: '+owner,()=>{
  const f=fixture();f[owner].focus();const focus=f.doc.activeElement;
  keepPendingSendPlace(f.list,()=>{f.move(-123.4921875);delete f.card.dataset.pendingSend;return {pendingReplacement:f.card};},
    {restore:(...a)=>f.call('restorePendingSendPlace',...a)});
  assert.equal(f.style.getPropertyValue('padding-top'),'');
  assert.equal(f.top(),606.5078125,'natural start wins over an unreachable old coordinate');
  assert.equal(f.doc.activeElement,focus);
  const saved=f.call('captureListAnchor');saved.baseline=true;
  f.call('restoreListAnchor',saved);
  assert.equal(f.style.getPropertyValue('padding-top'),'','later refresh must not recreate send room');
  assert.equal(f.top(),606.5078125);
});
test('1275 send overflow uses natural end without bottom room',()=>{
  const f=fixture({y:500,height:1400,cardTop:700});f.move(150);
  f.call('restorePendingSendPlace',f.card,700);
  assert.equal(f.style.getPropertyValue('padding-bottom'),'');assert.equal(f.win.scrollY,500);assert.equal(f.top(),850);
});
test('1275 send within natural range keeps exact top without room',()=>{
  const f=fixture({y:400,height:3000,cardTop:200});f.move(-123);
  f.call('restorePendingSendPlace',f.card,200);
  assert.equal(f.top(),200);assert.equal(f.win.scrollY,277);assert.equal(f.c.roomy,null);
});
test('1275 send replaces inner generic room before its final natural-range measurement',()=>{
  const f=fixture();f.move(-125);
  f.call('holdRoom',f.list,f.card,730);
  assert.equal(f.style.getPropertyValue('padding-top'),'125px');
  f.call('restorePendingSendPlace',f.card,730);
  assert.equal(f.style.getPropertyValue('padding-top'),'');assert.equal(f.top(),605);
});
for(const kind of ['textarea','selection'])test('1275 pending keeper leaves newer '+kind+' ownership alone',()=>{
  const f=fixture();
  const next={tagName:'TEXTAREA',closest:()=>null};f.doc.activeElement=kind==='textarea'?next:f.outside;
  if(kind==='selection')f.doc.getSelection=()=>({isCollapsed:false});
  keepPendingSendPlace(f.list,()=>f.move(-100),{restore:(...a)=>f.call('restorePendingSendPlace',...a)});
  assert.equal(f.scrolls.length,0);assert.equal(f.style.getPropertyValue('padding-top'),'');
});
test('1275 legitimate reading hold retains missing range and releases it',()=>{
  const f=fixture();f.move(-100);const delta=f.call('holdRoom',f.list,f.card,730);
  assert.equal(delta,0);assert.equal(f.top(),730);assert.equal(f.style.getPropertyValue('padding-top'),'100px');
  f.release();assert.equal(f.top(),630);assert.equal(f.style.getPropertyValue('padding-top'),'');
});
test('1275 legitimate acted card room restores existing inline value and priority',()=>{
  const f=fixture({before:'20px',priority:'important'});const before=f.top();f.move(-100);
  f.call('holdRoom',f.list,f.card,before,undefined,true);assert.equal(f.top(),before);
  f.release();assert.equal(f.style.getPropertyValue('padding-top'),'20px');assert.equal(f.style.getPropertyPriority('padding-top'),'important');
});
test('1275 stale cleanup cannot clear newer equal-valued room',()=>{
  const f=fixture();f.move(-100);f.call('holdRoom',f.list,f.card,730);const old=f.c.roomy;
  f.release();f.call('holdRoom',f.list,f.card,730);const newer=f.c.roomy,value=f.style.getPropertyValue('padding-top');
  old();assert.equal(f.style.getPropertyValue('padding-top'),value);assert.equal(f.c.roomy,newer);
});
test('1275 external style change is not overwritten by old room cleanup',()=>{
  const f=fixture();f.move(-100);f.call('holdRoom',f.list,f.card,730);
  f.style.setProperty('padding-top','77px','important');f.release();
  assert.equal(f.style.getPropertyValue('padding-top'),'77px');assert.equal(f.style.getPropertyPriority('padding-top'),'important');
});
test('1275 generic room restores preceding inline CSS value',()=>{
  const f=fixture({before:'20px',priority:'important'}),before=f.top();f.move(-100);
  f.call('holdRoom',f.list,f.card,before);f.release();
  assert.equal(f.style.getPropertyValue('padding-top'),'20px');assert.equal(f.style.getPropertyPriority('padding-top'),'important');
});
test('1276 reader scroll pays down top room without adding movement, even across holds',()=>{
  const f=fixture({before:'20px',priority:'important'});
  for(const distance of [80,30]){
    const before=f.top();
    f.move(-distance);
    f.call('holdRoom',f.list,f.card,before,undefined,true,true);
    assert.equal(f.top(),before);
  }
  for(const [distance,remaining,y] of [[5,125,0],[35,90,0],[120,20,50]]){
    f.win.scrollBy({top:distance});
    const top=f.top();
    f.call('clearScrolledRoom');
    assert.equal(f.top(),top);
    assert.equal(f.style.getPropertyValue('padding-top'),remaining+'px');
    assert.equal(f.win.scrollY,y);
    const writes=f.writes.length;
    f.call('clearScrolledRoom'); // delayed event from the correction
    assert.equal(f.writes.length,writes);
  }
  assert.equal(f.c.roomy,null);
  assert.equal(f.style.getPropertyPriority('padding-top'),'important');
});
test('1276 passive paints before and after the first scroll keep unconsumed fold room',()=>{
  const f=fixture();
  delete f.card.dataset.pendingSend;
  f.move(-80);
  f.call('holdRoom',f.list,f.card,730,undefined,true,false,{folding:{}});
  f.call('restoreListAnchor',f.call('captureListAnchor'),{painted:true});
  assert.equal(f.top(),730);
  f.win.scrollBy({top:5});
  f.call('clearScrolledRoom');
  f.call('restoreListAnchor',f.call('captureListAnchor'),{painted:true});
  assert.equal(f.top(),725);
  assert.equal(f.style.getPropertyValue('padding-top'),'75px');
  const saved=f.call('captureListAnchor');
  saved.baseline=true;
  f.move(-10);
  f.call('restoreListAnchor',saved,{painted:true});
  assert.equal(f.top(),725);
  assert.equal(f.style.getPropertyValue('padding-top'),'85px');
  f.win.scrollBy({top:100});
  f.call('clearScrolledRoom');
  assert.equal(f.top(),625);
  assert.equal(f.win.scrollY,15);
  assert.equal(f.c.roomy,null);
});
test('1276 the first margin stays open until scrolling covers its height too',()=>{
  const f=fixture();
  const position=()=>f.top()+(f.style.getPropertyValue('padding-top')?10:0);
  f.move(-40);
  f.call('holdRoom',f.list,f.card,730,position,true);
  assert.equal(position(),730);
  assert.equal(f.style.getPropertyValue('padding-top'),'30px');
  for(const distance of [32,4,5]){
    f.win.scrollBy({top:distance});
    const top=position();
    f.call('clearScrolledRoom');
    assert.equal(position(),top);
  }
  assert.equal(f.win.scrollY,1);
  assert.equal(f.c.roomy,null);
});
test('1276 top release accounts for the browser clamping scrollY as the page shrinks',()=>{
  const f=fixture({height:1000});
  f.move(-80);
  f.call('holdRoom',f.list,f.card,730,undefined,true);
  let y=135;
  Object.defineProperty(f.win,'scrollY',{
    get(){return Math.min(y,f.doc.documentElement.scrollHeight-f.win.innerHeight);},
    set(value){y=value;}
  });
  const top=f.top();
  f.call('clearScrolledRoom');
  assert.equal(f.top(),top);
  assert.equal(f.win.scrollY,55);
  assert.equal(f.c.roomy,null);
});
test('1276 explicit cleanup, replaced padding and bottom room never scroll back',()=>{
  for(const kind of ['explicit','replaced','bottom']){
    const f=fixture();
    f.move(kind==='bottom'?600:-80);
    f.call('holdRoom',f.list,f.card,730,undefined,true);
    if(kind==='replaced')f.style.setProperty('padding-top','42px');
    f.win.scrollBy({top:120});
    if(kind==='explicit')f.release();
    else f.call('clearScrolledRoom');
    assert.equal(f.win.scrollY,120);
    assert.equal(f.style.getPropertyValue('padding-top'),kind==='replaced'?'42px':'');
    assert.equal(f.style.getPropertyValue('padding-bottom'),'');
    assert.equal(f.c.roomy,null);
  }
});
test('1275 stopping page anchor watcher releases room and observers',()=>{
  const f=fixture();f.move(-100);f.call('holdRoom',f.list,f.card,730);f.call('watchListAnchor');
  vm.runInContext(`
    let finishedFold = false, removedPill = false;
    newBelow.set('arrival', null);
    recordFoldEnd = () => { finishedFold = true; };
    newBelowButton = { remove() { removedPill = true; } };
  `,f.c);
  f.c.anchorWatch.stop();
  assert.equal(f.style.getPropertyValue('padding-top'),'');assert.equal(f.c.roomy,null);assert.ok(f.observers.every(o=>o.stopped));
  assert.ok(vm.runInContext('finishedFold && removedPill && !newBelow.size && !recordFoldEnd && !newBelowButton',f.c),
    'stopping also finishes the fold and removes the catch-up control');
});

test('1275 writing composer retains its separate hold-room value and releases it',()=>{
  const f=fixture();let value='',priority='';
  f.home.contains=n=>n===f.card;
  f.home.style={getPropertyValue:()=>value,getPropertyPriority:()=>priority,
    setProperty(_k,v,p=''){value=v;priority=p;},removeProperty(){value='';priority='';}};
  const position=()=>50+(parseFloat(value)||0);
  const delta=f.call('holdRoom',f.list,f.card,100,position);
  assert.equal(delta,0);assert.equal(value,'50px');assert.equal(f.style.getPropertyValue('padding-top'),'');
  f.release();assert.equal(value,'');
});
test('1275 acted card at natural bottom retains explicit action room',()=>{
  const f=fixture({y:500,height:1400,cardTop:700});f.move(150);
  const delta=f.call('holdRoom',f.list,f.card,700,undefined,true);f.win.scrollBy({top:delta});
  assert.equal(f.top(),700);assert.equal(f.style.getPropertyValue('padding-bottom'),'150px');
  f.release();assert.equal(f.style.getPropertyValue('padding-bottom'),'');
});

test('1275 zero-delta inner hold still enters send cleanup before generic recapture',()=>{
  const f=fixture(),before=f.top();f.link.focus();
  keepPendingSendPlace(f.list,()=>{
    f.move(-123.4921875);delete f.card.dataset.pendingSend;
    f.call('holdRoom',f.list,f.card,before);
    assert.equal(f.top(),before,'the inner generic hold makes the outer delta zero');
    return {pendingReplacement:f.card};
  },{restore:(...a)=>f.call('restorePendingSendPlace',...a)});
  assert.equal(f.style.getPropertyValue('padding-top'),'','zero motion does not extend send-room ownership');
  assert.equal(f.top(),606.5078125);assert.equal(f.doc.activeElement,f.link);
  const saved=f.call('captureListAnchor');saved.baseline=true;f.call('restoreListAnchor',saved);
  assert.equal(f.style.getPropertyValue('padding-top'),'');
});
test('1275 zero-delta default pending keeper does not issue a scroll',()=>{
  const f=fixture();keepPendingSendPlace(f.list,()=>{}, {scroll:()=>assert.fail('zero delta cannot scroll')});
  assert.equal(f.scrolls.length,0);assert.equal(f.doc.activeElement,f.card);
});

test('413 a focused submission outside the viewport does not own placement compensation',()=>{
  const f=fixture({cardTop:1600,height:3000});
  keepPendingSendPlace(f.list,()=>{f.move(-100);f.doc.activeElement=f.doc.body;});
  assert.equal(f.doc.activeElement,f.card);assert.deepEqual(f.scrolls,[]);
});

function pageSendRoom({ offset = 0, current = true } = {}) {
  const f = fixture({ y: offset });
  const item = { id: 'A', status: 'confirmed', receipt: { result: { message_id: 'canonical' } } };
  const place = { port: f.win, room: f.list, item, startRoom: 100, endRoom: 0, current: () => current };
  const flags = { drawn: false, pending: true }, anchorResets = [];
  let endPress;
  const pressHold = { down: false, over: () => new Promise(resolve => { endPress = resolve; }) };
  const edge = '--sent-room-start';
  f.style.setProperty(edge, '100px');
  Object.defineProperty(f.win, 'scrollTop', { get: () => f.win.scrollY });
  f.list.children = [{
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ top: f.top() + (f.style.getPropertyValue(edge) ? 112 : 0) }),
  }];
  const placingSubmissions = new Set([item]);
  Object.assign(f.c, {
    releasedWritingRooms: new Map([[f.list, place]]), settledPageSends: new WeakSet(), pressHold,
    drawnSubmitted: () => flags.drawn, pendingSendCard: () => flags.pending,
    registry: { placingSubmissions }, rememberListAnchor: reset => anchorResets.push(reset),
    activeWritingPlace: () => null,
  });
  for (const name of ['setWritingRoom', 'pageSendPlaced', 'trimWritingRooms', 'settleWritingPlace'])
    vm.runInContext(actual(name), f.c, { filename: 'actual-app:' + name });
  return {
    ...f, item, flags, placingSubmissions, pressHold, anchorResets,
    space: () => f.style.getPropertyValue(edge),
    finishPress: async () => { pressHold.down = false; endPress(); await Promise.resolve(); },
  };
}

test('2155 a pending Chat bubble uses the natural page top before adoption, while Cards still hold room', () => {
  for (const chat of [true, false]) {
    const f = fixture({ y: 17, cardTop: 650 });
    const place = { port: f.win, room: f.list, item: { id: 'A', status: 'preparing' },
      top: 730, startRoom: 0, endRoom: 0 };
    if (chat) f.card.dataset.chatBubble = 'own';
    Object.defineProperty(f.win, 'scrollTop', { get: () => f.win.scrollY });
    Object.assign(f.win, { scrollHeight: 1400, clientHeight: 900 });
    Object.assign(f.c, {
      releasedWritingRooms: new Map(), activeWritingPlace: () => place, pendingSendCard: () => f.card,
    });
    for (const name of ['setWritingRoom', 'pageSendPlaced', 'writtenMessageId', 'settleWritingPlace'])
      vm.runInContext(actual(name), f.c, { filename: 'actual-app:' + name });
    f.call('settleWritingPlace');
    assert.equal(f.style.getPropertyValue('--sent-room-start'), chat ? '' : '63px');
    assert.equal(f.win.scrollTop, 0);
  }
});

test('838 a later canonical paint releases room after failed foreground placement', () => {
  const f = pageSendRoom();
  f.call('settleWritingPlace');
  assert.equal(f.space(), '100px');
  f.placingSubmissions.delete(f.item);
  f.flags.drawn = true;
  f.call('settleWritingPlace');
  assert.equal(f.space(), '100px', 'a local card is still being shown');
  f.flags.pending = false;
  f.c.anchorDepth = 1;
  f.call('settleWritingPlace');
  assert.equal(f.space(), '100px', 'wait for the outer list paint to finish');
  f.c.anchorDepth = 0;
  f.call('settleWritingPlace');
  assert.equal(f.space(), '');
  assert.equal(f.win.scrollY, 0);
  assert.deepEqual(f.anchorResets, [true]);
});

test('838 a settled send waits for a newer held press before releasing its room', async () => {
  const f = pageSendRoom({ offset: 280, current: false });
  f.flags.drawn = true;
  f.flags.pending = false;
  f.placingSubmissions.delete(f.item);
  f.pressHold.down = true;
  f.call('trimWritingRooms');
  f.call('trimWritingRooms');
  assert.equal(f.space(), '100px');
  assert.equal(f.win.scrollY, 280, 'held control stays in place');
  await f.finishPress();
  assert.equal(f.space(), '');
  assert.equal(f.win.scrollY, 168, 'restore the exact displacement including the list gap');
  assert.deepEqual(f.anchorResets, [], 'retain the newer reading anchor');
});

function dossierLanding(options) {
  const f = fixture(options);
  for (const name of ['landDossierAnchor', 'atFeedStart', 'singleDossierPlace'])
    vm.runInContext(actual(name), f.c);
  f.c.singleDossier = { section: () => f.card };
  f.c.feedViewportTop = () => 0;
  f.card.querySelectorAll = () => [f.card];
  return f;
}

test('1475 saved landings respect both natural limits while deliberate actions can still extend the page', () => {
  const f = dossierLanding();
  for (const top of [1100, 1400]) {
    f.call('landDossierAnchor', f.list, f.card, top, true);
    assert.equal(f.win.scrollY, 0);
    assert.equal(f.style.getPropertyValue('padding-top'), '');
    assert.equal(f.call('singleDossierPlace').atTop, true);
  }
  f.call('landDossierAnchor', f.list, f.card, 15, true);
  assert.equal(f.win.scrollY, 500);
  assert.equal(f.style.getPropertyValue('padding-bottom'), '');
  f.call('landDossierAnchor', f.list, f.card, 330, true);
  assert.equal(f.top(), 330);
  assert.equal(f.call('singleDossierPlace').cardTop, 330);
  f.call('landDossierAnchor', f.list, f.card, 830, false);
  assert.equal(f.top(), 830);
  assert.equal(f.call('singleDossierPlace').atTop, true);
});

test('1475 a growing header releases retained top room without saving it or erasing prior CSS', () => {
  const f = dossierLanding({ before: '8px', priority: 'important' });
  for (const delta of [120, 50]) {
    const before = f.top();
    f.move(-delta);
    f.call('holdRoom', f.list, f.card, before, undefined, true, true);
  }
  f.win.scrollBy({ top: 30 });
  assert.equal(f.call('singleDossierPlace').atTop, true);
  f.call('clearScrolledRoom');
  assert.equal(f.c.roomy.topRoom, 140);
  f.c.keepListAnchor = (paint, act, { holdHeader }) => { assert.equal(holdHeader, true); return paint(); };
  let height = 0;
  const panel = { getBoundingClientRect: () => ({ top: 25, height }) };
  f.call('holdFeedPanel', panel, () => { height = 200; });
  assert.equal(f.c.roomy, null);
  assert.equal(f.style.getPropertyValue('padding-top'), '8px');
  assert.equal(f.style.getPropertyPriority('padding-top'), 'important');
  assert.equal(f.call('singleDossierPlace').atTop, true);
});

test('1475 a visible panel keeps bottom-only room and an offscreen panel still preserves reading', () => {
  const f = dossierLanding({ y: 500, cardTop: 700 });
  f.move(150);
  f.call('landDossierAnchor', f.list, f.card, 700, false);
  const headers = [];
  f.c.topicHeaderInView = () => false;
  f.c.keepListAnchor = (paint, act, { holdHeader }) => { headers.push(holdHeader); return paint(); };
  let height = 50;
  for (const [top, changingDepth] of [[10, false], [-500, false], [-10, false], [-10, true], [-500, true]]) {
    const panel = { getBoundingClientRect: () => ({ top, height, bottom: top + height }) };
    f.call('holdFeedPanel', panel, () => { height += 30; }, changingDepth);
    assert.equal(f.style.getPropertyValue('padding-bottom'), '150px');
  }
  assert.deepEqual(headers, [true, false, false, true, false]);
});

for (const order of ['before landing', 'before pin callback', 'after pin callback', 'visible header']) {
  test('1862 Wheelhouse growth ' + order + ' while the first read is pending', () => {
    const f = dossierLanding({ height: 10011, cardTop: 7766.390625 });
    delete f.card.dataset.pendingSend;
    f.outside.focus();
    vm.runInContext(actual('keepListAnchor'), f.c);
    let pinned = false, height = 0;
    const edge = () => 120 - f.win.scrollY;
    const panel = { getBoundingClientRect: () => ({ top: edge() + 64, height }) };
    f.c.$('main').querySelector = () => null;
    Object.assign(f.c, {
      listAccessEpoch: 0, savedDossierHold: null, messageWindows: null, heldReadingCard: null,
      feedInteraction: () => null, recordListArrivals() {}, keepPendingSendPlace,
      desktopTopicBar: {
        bar: { hasAttribute: name => name === 'data-pinned' && pinned,
          getBoundingClientRect: () => ({ top: Math.max(0, edge()), bottom: Math.max(0, edge()) + 48, height: 48 }) },
        pinEdge: { getBoundingClientRect: () => ({ top: edge() }) },
      },
    });
    f.call('watchListAnchor');
    const grow = () => f.call('holdFeedPanel', panel, () => {
      height = 519.5;
      f.grow(height);
      f.move(height);
    });
    if (order === 'visible header') {
      f.win.scrollBy({ top: 80 });
      grow();
      assert.equal(f.win.scrollY, 80, 'the visible tabs own the reading position');
      return;
    }
    if (order === 'before landing') grow();
    f.call('landDossierAnchor', f.list, f.card, 130.390625, false);
    if (order === 'after pin callback') pinned = true;
    if (order !== 'before landing') grow();
    pinned = true;
    f.call('holdFeedPanel', panel, () => {}); // The next repaint must not adjust twice.
    assert.ok(Math.abs(f.top() - 130.390625) <= 0.5, 'cover top was ' + f.top());
    assert.deepEqual(f.scrolls, order === 'before landing' ? [8155.5] : [7636, 520]);
  });
}

test('1475 a saved reading line waits for real scroll range and yields to a new gesture or landing', () => {
  for (const change of ['none', 'gesture', 'landing', 'scroll', 'hidden']) {
    const f = dossierLanding();
    vm.runInContext(actual('settleFeedAddress'), f.c);
    Object.assign(f.c, { topicAgents: {}, feedAddresses: new WeakMap(), landingSerial: 1, readingGesture: 0, savedDossierHold: null,
      authorityReviewPending: () => false });
    f.call('watchListAnchor');
    f.call('landDossierAnchor', f.list, f.card, 30, true);
    assert.equal(f.win.scrollY, 500);
    if (change === 'gesture') f.c.readingGesture++;
    if (change === 'landing') f.c.landingSerial++;
    if (change === 'scroll') f.win.scrollY = 440;
    if (change === 'hidden') f.list.hidden = true;
    const y = f.win.scrollY;
    for (const height of [100, 200]) {
      f.grow(height);
      f.observers[0].cb();
    }
    assert.equal(f.win.scrollY, change === 'none' ? 700 : y, change);
    assert.equal(f.c.anchorWatch.resume, null);
    assert.deepEqual(f.writes, []);
  }
});

test('2155 independent scrolling releases a visible desktop reply even before the scroll event', () => {
  // The source folds after the receipt. At the page top this needs temporary
  // room, further down a scroll adjustment alone can absorb the fold.
  for (const y of [0, 12, 180]) for (const path of ['event', 'paint', 'arrivals']) {
    const f = fixture({ y, height: 1460, cardTop: 786 });
    delete f.card.dataset.pendingSend;
    f.outside.focus();
    const initial = f.top(), source = {}, item = {};
    Object.assign(f.card.dataset, { chatBubble: 'own', replyEcho: '' });
    Object.assign(f.c, {
      bootstrap: { actor_kind: 'human' }, isolatedChatReply: { card: source },
      stackFeed: null, FOLD_DOSSIER_AFTER_SEND: true, cardIn: node => node,
      captureWritingPlace: () => ({ current: () => true, room: f.list }), takeWritingPlace() {},
      settledPageSends: new WeakSet(), dossierSends: new WeakMap(), releasedWritingRooms: new Map(),
      messageEntries: new Map([['canonical', f.card]]), stackState: () => ({ stacks: [] }),
      listAccessEpoch: 0, savedDossierHold: null, messageWindows: null, heldReadingCard: null,
      feedInteraction: () => null, recordListArrivals() {}, keepPendingSendPlace, writingPlace: null,
    });
    for (const name of ['inView', 'actedListCard', 'captureDossierSend', 'keepListAnchor'])
      vm.runInContext(actual(name), f.c);
    f.call('captureDossierSend', source, null)(item);
    f.c.isolatedChatReply = null;
    f.c.dossierSends.get(item)('canonical', () => true);
    const repaint = (delta = 0) => f.call('keepListAnchor', () => f.move(delta));
    repaint(-27.234375);
    f.call('clearScrolledRoom'); // The delayed event from our own adjustment.
    assert.ok(f.c.listActAnchor);
    repaint();
    assert.ok(Math.abs(f.top() - initial) <= 1);
    f.win.scrollBy({ top: 80 });
    const read = f.top();
    if (path === 'event') f.call('clearScrolledRoom');
    if (path === 'arrivals') {
      // The delayed release can capture directly before the scroll event.
      const waiting = new Set(['new']);
      Object.assign(f.c, {
        stackState: () => ({ stacks: [], waiting }), authorityReviewPending: () => false,
        releaseReplyPlaces: () => false, deferredRecordRoots: () => [], applyDeferredRecordFolds() {},
        feedOf: () => ({ arrange() {} }), moveReleasedArrivalsBelow() {}, paintNewBelow() {},
      });
      vm.runInContext(actual('releaseTopArrivals'), f.c);
      f.call('releaseTopArrivals', true, true);
      assert.equal(waiting.size, 0);
    } else repaint();
    assert.ok(Math.abs(f.top() - read) <= .5, path + ' pulled the reader back at y=' + y);
    assert.equal(f.c.listActAnchor, null);
    assert.equal(f.c.roomy, null);
    assert.equal(f.style.getPropertyValue('padding-top'), '');
  }
});
