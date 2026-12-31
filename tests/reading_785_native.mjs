import { pageGraph, selectedBuild } from './served_modules.mjs';
import { seedMessage } from './posting_seed.mjs';
import assert from 'node:assert/strict';
import { T785, card785, rect785, capture785, read785, pill785, frames785, held785, solid785, expressions785 as E, staleInit785 } from './reading_785_oracle.mjs';
import { traceInit785, installTrace785, traceBegin785, traceMark785, traceReceipt785, traceRead785, frontier785, landing785, settlement785, wheelSettlement785 } from './reading_785_trace.mjs';

export const names785 = ['laptop','phone'].flatMap(device=>['light','dark'].map(theme=>`reading item 785 document top hides outside arrival ${device} ${theme}`)).concat(['laptop','phone'].flatMap(device=>['light','dark'].map(theme=>`reading item 785 holds arrivals edits resize and native intent ${device} ${theme}`))).concat(['laptop','phone'].flatMap(device=>['light','dark'].map(theme=>`reading item 785 deliberate New send opening and More ${device} ${theme}`))).concat('reading item 785 served source geometry mutants and exact build restoration');
const body785 = label => `${label}. The real words at this reading place stay exactly here.\n\n` + 'A paragraph with enough real words to cross several lines on a phone and keep a distinct reading identity. '.repeat(6);

export async function reading785Checks({check,until,control,view,facts,shot,observations,engine}, {seed,open,tap}) {
 const history = (event,data) => observations.push({name:'reading item 785',event,engine,hostEpoch:Date.now(),...data});
 const chromiumTraces = new WeakMap();
 const tracedOpen = async(name,device,topic,first,init='') => open(name,device,topic,first,traceInit785+';'+init,'/?topic='+topic,async p=>{
  const trace=await installTrace785(p,facts.origin);
  if(engine==='chrome')chromiumTraces.set(p,trace);
  history('trace source bindings',{topic,...trace});
 });
 const failureImage = async(p,label) => {try{await shot(p,label);history('failure image captured',{label});}catch(error){history('failure image failed',{label,error:String(error)});throw error;}};
 const rejected = (oracle,expected,phase) => {let failure;assert.throws(oracle,error=>{failure=error;return expected.test(String(error));});history('native oracle rejected applied source',{phase,error:failure.stack});};
 const settle = async p => {await p.evaluate(frames785);await p.evaluate(frames785);};
 const snapshot = async (p,phase,before=null) => {await settle(p);const after=await p.evaluate(read785);history(phase,{before,after});if(before)held785(before,after);return after;};
 const wheel = async (p,dy,complete=false) => {
  const at=await p.evaluate(E.wheelAim);
  await p.evaluate(traceMark785('native wheel dispatch',{dy}));
  await p.send('Input.dispatchMouseEvent',{type:'mouseWheel',...at,deltaX:0,deltaY:dy});
  await p.evaluate(traceMark785('native wheel command acknowledged',{dy}));
  if(complete){const completion=await p.evaluate(wheelSettlement785);history('wheel completed before arrival',{completion});assert.equal(completion.completed,true,'wheel completes within fixed twelve-frame settlement before arrival');return completion;}
  await settle(p);
  await p.evaluate(traceMark785('native wheel four frames observed',{dy}));
 };
 const position = async (p,id,top=0) => {
  // Feedback is geometry from real native wheel events, never programmatic scrolling.
  for(let step=0;step<8;step++) {const r=await p.evaluate(rect785(card785(id)));if(Math.abs(r.top-top)<=T785.anchorDriftPx)return;await wheel(p,r.top-top);}
  const r=await p.evaluate(rect785(card785(id)));assert.ok(Math.abs(r.top-top)<=T785.anchorDriftPx,`native wheel reaches intended reading edge within anchorDriftPx=1 ${JSON.stringify(r)}`);
 };
 const seedTopic = async (key,count=14) => {
  const ids=await seed(key,Array.from({length:count},(_,i)=>['m'+i,{sender:'aim-core',join:i===0,addressees:[facts.actor],body:body785(key+' message '+i)}]));
  return ids;
 };
 const arrival = async (p,topic,key) => {
  await p.evaluate(traceMark785('immediately before arrival command',{topic,operation:key}));
  const result=await seedMessage(control, {method:'agent_message',source:'topic',operation_id:key,topic_id:topic,sender:'aim-core',addressees:[facts.actor],body:body785(key+' outside arrival')});
  assert.equal(result.status,'committed','other fixture actor arrival commits in real Core');
  const id=result.result.message_id;
  history('arrival Core receipt',{topic,operation:key,status:result.status,id,receipt:{instance_id:result.instance_id,operation_id:result.operation_id,kind:result.kind,status:result.status,recorded:result.recorded,result:result.result,affected:result.affected}});
  await p.evaluate(traceReceipt785(key,id,result.status));
  await until(()=>p.evaluate(E.exists(id)),'other fixture actor realtime arrival is drawn');
  await p.evaluate(traceMark785('arrival drawn observed',{id}));
  return id;
 };
 const activate = async(p,device,id) => {
  await p.evaluate(`window.__trace785?.begin('native New above activation')`);
  const before=await p.evaluate(landing785(id));history('before native New above',{device,id,state:before});
  if(device==='phone') await tap(p,'.new-above','centre');
  else {
   // Reach the actual pill through native Tab/Shift-Tab; no focus() or DOM click().
   let tabs=0;for(;tabs<180;tabs++){if(await p.evaluate(E.activePill))break;await p.key('Tab',8);}
   history('native keyboard traversal',{id,tabs,bound:180,state:await p.evaluate(landing785(id)),trace:await p.evaluate(traceRead785)});
   assert.equal(await p.evaluate(E.activePill),true,'native keyboard reaches New above');
   await p.evaluate(`window.__trace785?.begin('actual Enter on New above')`);
   await p.evaluate(traceMark785('native Enter dispatch',{id}));
   await p.key('Enter');
  }
  const immediate=await p.evaluate(landing785(id)),frames=await p.evaluate(settlement785(id));
  history('native New above settlement',{device,id,immediate,frames,trace:await p.evaluate(traceRead785),acceptance:'top>=-arrivalSightPx= -1; top<innerHeight; actual focus inside arrival',retirement:'activated connected current arrival identity and actual focus/landing within arrivalSightPx=1; legacyVisible separately retained'});
  await shot(p,'reading785-activation-'+device+'-'+id);
  const landed=frames.at(-1);assert.equal(landed.accepts,true,'New above activates the actual new message and its focus within arrivalSightPx=1');
  assert.equal(landed.pill,null,'offer clears once the arrival is reached');
 };
 const bind = async (p,receipt=null) => {
  const state=await p.evaluate(E.binding);
  // The first module may be look.mjs. Check the actual app entry as well
  // in case the fixture switched builds between probe setup and navigation.
  if(chromiumTraces.has(p)){
   state.appUrl=await p.evaluate(`new URL(${pageGraph}.entry,location.origin).href`);
   assert.equal(state.appUrl,chromiumTraces.get(p).appUrl,'page loaded the exact module selected for the debugger probes');
  }
  history('served source binding',{state,receipt});
  if(receipt) assert.ok(await p.evaluate(selectedBuild(receipt.stamp)),'page loads selected immutable Build');
  return state;
 };
 const resizeAbove = async(p,id,height) => {
  // Explicit external-layout fault stimulus: actual DOM geometry, not a user handler.
  await p.evaluate(E.resize(id,height));
  await settle(p);
 };
 for(const device of ['laptop','phone'])for(const theme of ['light','dark'])await check(`reading item 785 document top hides outside arrival ${device} ${theme}`,async()=>{
  const topic=`reading785-doc-top-${device}-${theme}`,ids=await seedTopic(topic);let p;
  try {p=await tracedOpen(topic,device,topic,ids.m13);await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
   await until(()=>p.evaluate(E.ready),'document top initial reads settle');await p.evaluate(traceBegin785('document top native scroll'));await wheel(p,-100000,true);const wheelY=await p.evaluate(E.y);history('document top wheel precondition',{topic,wheelY,trace:await p.evaluate(traceRead785)});assert.ok(Math.abs(wheelY)<=T785.anchorDriftPx,'document top within anchorDriftPx=1');
   await bind(p,await control({method:'reading_785_runtime',phase:'restored'}));const before=await p.evaluate(capture785),id=await arrival(p,topic,topic+'-new');
   await settle(p);const after=await p.evaluate(read785),frames=await p.evaluate(settlement785(id));
   const rect=await p.evaluate(rect785(card785(id))),pill=await p.evaluate(pill785),trace=await p.evaluate(traceRead785);
   history('document top arrival',{device,theme,before,after,rect,pill,frames,trace});await shot(p,topic+'-arrival');
   held785(before,after);
   assert.ok(rect.bottom<=T785.arrivalSightPx,'document-top arrival is above sight, arrivalSightPx=1');solid785(pill);await activate(p,device,id);assert.deepEqual(p.errors,[]);
   if(engine==='chrome'){
    for(const {event} of chromiumTraces.get(p).bindings)assert.ok(trace.events.some(e=>e.event===event),`served module probe fired: ${event}`);
    assert.ok(trace.events.some(e=>e.event==='restore after scroll'&&e.saved),'the restore probe observed saved state in the served module');
   }
  } catch(error){throw await withDiagnostics785(error,async()=>{if(p){history('document top failure trace',{topic,trace:await p.evaluate(traceRead785)});await failureImage(p,topic+'-failure');}history('matrix failure',{topic,error:error.stack});});} finally {if(p){await p.close();history('page closed',{topic});}}
 });
 for(const device of ['laptop','phone'])for(const theme of ['light','dark'])await check(`reading item 785 holds arrivals edits resize and native intent ${device} ${theme}`,async()=>{
  const topic=`reading785-${device}-${theme}`,ids=await seedTopic(topic);let p;
  try {
   p=await tracedOpen(topic,device,topic,ids.m13,staleInit785(topic));
   await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
   await until(()=>p.evaluate(E.ready),'initial reads settle');await settle(p);await bind(p,await control({method:'reading_785_runtime',phase:'restored'}));
   // Topic top is the real first message at the viewport edge, not an arbitrary scroll offset.
   await position(p,ids.m13,0);const top=await p.evaluate(capture785);
   const newId=await arrival(p,topic,topic+'-top');await snapshot(p,'top arrival',top);
   const newRect=await p.evaluate(rect785(card785(newId)));history('top hidden arrival',{newRect});
   assert.ok(newRect.bottom<=T785.arrivalSightPx,'top arrival is just above sight, arrivalSightPx=1');
   const pill=await p.evaluate(pill785);history('pill geometry',{device,theme,pill});await shot(p,topic+'-top-arrival');solid785(pill);
   await activate(p,device,newId);history('native New above activation',{device,id:newId});
   // The midpoint of a long card crosses the top; retain its actual range, not the card's top.
   await position(p,ids.m7,-90);const mid=await p.evaluate(capture785);
   assert.equal(mid.id,ids.m7,'the intended real middle card is the reading anchor');
   const midArrival=await arrival(p,topic,topic+'-middle');await snapshot(p,'mid arrival',mid);
   const edit=await control({method:'agent_edit',operation_id:topic+'-edit',message_id:ids.m12,sender:'aim-core',body:body785('Edited above reading')+'\n\n'+body785('Larger above')});
   assert.equal(edit.status,'committed','remote edit commits');
   await until(()=>p.evaluate(E.edited(ids.m12)),'remote edit arrives');await snapshot(p,'above edit',mid);
   await resizeAbove(p,ids.m11,130);await snapshot(p,'late resize grow',mid);
   await resizeAbove(p,ids.m11,0);await snapshot(p,'late resize shrink',mid);
   // Real native scroll deliberately leaves the old range, then becomes the new anchor.
   let y=await p.evaluate(E.y);await wheel(p,180);assert.ok(Math.abs(await p.evaluate(E.y)-y)>=T785.deliberatePx,'native wheel retains deliberate movement');
   if(device==='phone'&&engine==='chrome') {
    const at=await p.evaluate(E.touchAim);
    y=await p.evaluate(E.y);await p.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[at]});
    for(let i=1;i<=8;i++)await p.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:at.x,y:at.y-i*22}]});
    await p.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    const touchFrames=await p.evaluate(settlement785(midArrival));history('native finger fixed settlement',{touchFrames});assert.ok(Math.abs(await p.evaluate(E.y)-y)>=T785.deliberatePx,'native finger scroll changes the reading place');await settle(p);
   } else if(device==='phone')history('native touch drag unavailable',{qualification:'WebKit driver supplies native taps and wheel; no finger-drag API. Physical iOS not proven.'});
   if(device==='laptop') {y=await p.evaluate(E.y);const focus=await p.evaluate(E.activeIdentity);await p.key('ArrowDown');await p.key('ArrowDown');await settle(p);const after=await p.evaluate(E.activeIdentity),afterY=await p.evaluate(E.y);history('native keyboard destination',{before:y,after:afterY,focusBefore:focus,focusAfter:after});assert.ok(JSON.stringify(focus)!==JSON.stringify(after)||Math.abs(afterY-y)>=T785.deliberatePx,'native keys keep their own focus or scroll destination');}
   const deliberate=await p.evaluate(capture785);await resizeAbove(p,ids.m11,90);await snapshot(p,'new deliberate anchor holds',deliberate);
   // Hold an actual old-topic messages answer, release only after native navigation.
   await p.evaluate(E.gate);
   await seedMessage(control, {method:'agent_message',source:'topic',operation_id:topic+'-stale',topic_id:topic,sender:'aim-core',body:'Held old-topic realtime words.'});
   await until(()=>p.evaluate(E.waiting),'old-topic message response is actually held');
   // Native topic navigation; later old-topic arrivals cannot repaint its destination.
   await wheel(p,-100000);await until(()=>p.evaluate(E.top),'native wheel reaches navigation');
   if(device==='phone') { const toggle=await p.evaluate(E.hasRail);if(toggle)await tap(p,'#rail-open'); }
   const link=await p.evaluate(E.link);
   if(link) {
    const selector='a[href='+JSON.stringify(link)+']';if(device==='phone')await tap(p,selector);else await p.point(selector);
    await until(()=>p.evaluate(E.navigated),'native navigation reaches different topic');
    await p.evaluate(E.release);await settle(p);
    await seedMessage(control, {method:'agent_message',source:'topic',operation_id:topic+'-after-leave',topic_id:topic,sender:'aim-core',body:'Old topic arrival after navigation.'});await settle(p);
    assert.equal(await p.evaluate(E.absent(midArrival)),true,'old topic cannot reappear after navigation');history('navigation settled',{link});
   } else assert.fail('real t1 topic navigation link is reachable');
   assert.deepEqual(p.errors,[]);
  } catch(error){throw await withDiagnostics785(error,async()=>{if(p)await failureImage(p,topic+'-failure');history('matrix failure',{topic,error:error.stack});});} finally {if(p){await p.close();history('page closed',{topic});}}
 });
 // Use the normal full Wheelhouse. The compact view moves its Dock
 // button before holding the feed on refresh.
 const fullWheelhouse=async(p,device)=>{
  const depth='#feed-wheelhouse .wh-depth',light=depth+'[aria-expanded="false"]',rich=depth+'[aria-expanded="true"]';
  await until(()=>p.evaluate(E.visible(light)),'summary is ready');
  await p.evaluate(E.reveal(light));await settle(p);
  if(device==='phone')await tap(p,light,'centre');else await p.point(light);
  await until(()=>p.evaluate(E.visible(rich)),'full Wheelhouse is visible');
  await until(()=>p.evaluate(E.ready),'full Wheelhouse settles');
  await until(()=>p.evaluate("document.querySelector('#messages').getAnimations().length===0"),'Wheelhouse finishes moving the feed');
  await settle(p);
 };
 for(const device of ['laptop','phone'])for(const theme of ['light','dark'])await check(`reading item 785 deliberate New send opening and More ${device} ${theme}`,async()=>{
  const topic=`reading785-acts-${device}-${theme}`,ids=await seedTopic(topic,65);let p;
  const press=selector=>device==='phone'?tap(p,selector,'centre'):p.point(selector);
  const visible=selector=>p.evaluate(E.visible(selector));
  const pages=()=>p.evaluate(E.pages);
  try {
   // The startup bundle can remap debugger line numbers. Observe the
   // actual opening and next-page requests on both engines instead.
   p=await open(topic,device,topic,ids.m64,traceInit785+';'+E.observePages(topic));
   await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
   await until(()=>p.evaluate(E.ready),'acts initial reads settle');
   await fullWheelhouse(p,device);
   await p.evaluate(traceBegin785('deliberate own send frontier'));await wheel(p,-100000);
   await bind(p,await control({method:'reading_785_runtime',phase:'restored'}));
   const initialFrontier=await p.evaluate(frontier785);
   const opening=await until(async()=>(await pages()).find(row=>!row.ids&&!row.dossier&&row.cursor===null&&row.items?.some(x=>x.id===ids.m64)),
     'observed opening page containing this topic’s newest message');
   const initialLoaded=await p.evaluate(E.loaded);
   history('frontier before own send',{topic,state:initialFrontier,opening,initialLoaded});
   const before=await p.evaluate(E.y);
   if(device==='phone'){
    const create='html[data-things-open] #things #new-message';
    await press('#things-open');await until(()=>visible(create),'phone rail shows New dossier');
    await press(create);
   }else await press('#new-message');
   await until(()=>p.evaluate(E.sheetOpen),'native New opens its sheet');
   if(device==='phone')assert.equal(await p.evaluate("document.documentElement.hasAttribute('data-things-open')"),false,'New dismisses the rail');
   await press('#inline-writing-body');assert.equal(await p.evaluate(E.writingReady),true,'native press puts typing in New message');
   const body=topic+' own deliberate send';await p.send('Input.insertText',{text:body});await p.key('Enter',4);
   const receipt=await until(()=>p.evaluate(E.receipt),'Core answers native own send');
   assert.equal(receipt.status,'committed','own native send commits');
   const core=await view('topic_messages',{topic_id:topic,direction:'before',limit:5});
   const own=core.items.filter(e=>e.author_id===facts.actor&&e.body===body);
   assert.equal(own.length,1,'own send records exact words once');
   const id=own[0].id,card=card785(id);
   assert.equal(receipt.result.message_id,id);
   await until(async()=>!await p.evaluate(E.sheetOpen)&&await p.evaluate(E.exists(id))&&await p.evaluate(E.lands(id)),
     'New closes and focus lands visibly in the confirmed card');
   await settle(p);
   const sentFrontier=await p.evaluate(frontier785),sentLoaded=await p.evaluate(E.loaded);
   history('frontier after own send',{topic,state:sentFrontier,sentLoaded,trace:await p.evaluate(traceRead785)});
   if(!opening.roots)assert.ok(Number.isSafeInteger(opening.next),'opening has a message cursor');
   assert.ok(initialLoaded.every(key=>sentLoaded.includes(key))&&sentLoaded.includes(id),'own send preserves the actual working set');
   const ownRect=await p.evaluate(rect785(card)),landing=await p.evaluate(landing785(id));
   history('own send native landing',{device,theme,before,after:await p.evaluate(E.y),ownRect,receipt,landing});
   assert.equal(await p.evaluate(E.sheetOpen),false);
   assert.ok(landing.accepts&&landing.arrival.connected&&landing.active.message===id&&ownRect.bottom>0,'confirmed card retains visible focus');
   assert.equal(await p.evaluate(pill785),null,'own send makes no New above offer');

   // The unframed root’s action bar belongs to the dossier. A secondary
   // press on the card’s padding opens its message menu without selecting
   // a word in WebKit. Use a real tap to pick Reader on phone.
   const item='.message-menu-list [data-menu-key=open-reader]';
   const {x,y}=await until(()=>p.evaluate(E.menuPoint(id)),'confirmed message is still and owns the context press');
   for(const type of ['mousePressed','mouseReleased'])
    await p.send('Input.dispatchMouseEvent',{type,x,y,button:'right',clickCount:1});
   await until(()=>visible(item),'Open in Reader is offered');
   await p.evaluate(E.reveal(item));await press(item);
   await until(async()=>await p.evaluate(E.readerWords)===body,'Reader shows the exact committed words');
   await press('#reader-close');await until(async()=>!await p.evaluate(E.readerOpen),'native close returns to topic');
   await until(()=>p.evaluate(E.ready),'Reader return settles');

   // A downward wheel at the page end can admit a page by itself. Expose
   // the control first, then require a new read after the native press.
   const selector=await until(()=>p.evaluate(E.olderControl),'real earlier-page control is available');
   const gap=await p.evaluate(E.gap(selector)),dossiers=gap==='dossiers',unread=selector.includes('new-line-older');
   await p.evaluate(E.reveal(selector));await settle(p);
   assert.equal(await p.evaluate(E.olderControl),selector);
   const moreBefore=await p.evaluate(frontier785),prior=await p.evaluate(E.drawnIds);
   const loadedBefore=await p.evaluate(E.loaded),writingBeforeMore=await p.evaluate(E.retainedWriting);
   const wanted=unread?(moreBefore.frontier?.line??opening.line):null;
   if(unread)assert.ok(wanted?.id,'More new below has actual oldest-unread line target');
   const controlTop=(await p.evaluate(rect785(selector))).top;
   const reading=dossiers?await p.evaluate(capture785):null;
   if(dossiers)assert.ok(reading.cardTop<await p.evaluate(E.viewportHeight),'reading anchor intersects the viewport before paging');
   const readsBefore=await pages();
   if(dossiers)assert.ok(!readsBefore.some(row=>row.name==='topic_dossiers'&&row.cursor!==null),'no early page admission before pressing Show earlier dossiers');
   history('frontier before More',{topic,state:moreBefore,selector,loadedBefore,readsBefore});
   await press(selector);
   await until(async()=>(await p.evaluate(E.drawnIds)).some(key=>!prior.includes(key)),'native More brings real older messages');
   if(unread)await until(async()=>(await p.evaluate(landing785(wanted.id))).accepts,'More new below completes its oldest-unread focus landing');
   await settle(p);
   const after=await p.evaluate(E.drawnIds),loaded=after.find(key=>!prior.includes(key));
   const land=(await p.evaluate(rect785(card785(loaded)))).top,moreAfter=await p.evaluate(frontier785);
   const loadedAfter=await p.evaluate(E.loaded),target=unread?await p.evaluate(landing785(wanted.id)):null;
   const read=await until(async()=>(await pages()).slice(readsBefore.length).find(row=>row.items?.some(x=>x.id===(unread?wanted.id:loaded))),
     'the native press fetched the new identity from Core');
   history('native More landing',{selector,prior,after,loaded,land,controlTop,wanted,target,moreBefore,moreAfter,loadedBefore,loadedAfter,read});
   assert.ok(prior.every(key=>after.includes(key)),'More retains all drawn identities');
   assert.ok(loadedBefore.every(key=>loadedAfter.includes(key)),'More retains the actual loaded frontier');
   if(dossiers){
    dossierCursor785(opening,read);
    assert.equal(loaded,read.roots.find(key=>!loadedBefore.includes(key)),'first earlier dossier is the first new root from Core');
    const boundary=dossierOrder785(opening.roots,prior,after,loaded);
    const kept=await p.evaluate(rect785(card785(boundary)));
    assert.ok(land>kept.top,'the new dossier appears below the last drawn opening root');
    await snapshot(p,'reading position across earlier dossiers',reading);
   }else if(unread){
    // A sparse feed addresses the missing root directly. A contiguous
    // feed must instead page from the saved numeric cursor.
    assert.equal(read.name,'topic_messages');
    if(!opening.roots){
     const chain=(await pages()).slice(readsBefore.length).filter(row=>!row.dossier&&!row.ids&&Number.isSafeInteger(row.cursor));
     assert.equal(chain[0]?.cursor,opening.next,'unread paging starts at the original cursor');
    }
    moreLanding785({wanted,target,prior,after,moreBefore,moreAfter,read,opening,loadedBefore,loadedAfter});
   }else{
    assert.equal(read.name,'topic_messages');
    assert.match(gap,/^gap:\d+:\d+$/);
    const [,upper,lower]=gap.split(':').map(Number);
    assert.equal(read.cursor,upper,'More follows the selected gap boundary');
    assert.equal(read.items.filter(row=>row.seq>lower).at(-1)?.id,loaded,'first new older card belongs to this gap');
    assert.ok(Math.abs(land-controlTop)<=T785.anchorDriftPx,'More puts first new older card at requested control edge within 1px');
   }
   const checkWriting=async()=>{
    assert.equal(await p.evaluate(pill785),null,'More creates no new-arrival offer');
    assert.equal(await p.evaluate(E.retainedWriting),writingBeforeMore,'More keeps exact own writing');
    assert.equal(await p.evaluate('window.sendReceipts.length'),1,'one send receipt across opening and paging');
   };
   await checkWriting();
   if(dossiers){
    // A correct response alone cannot show that the browser saved the
    // cursor. With 65 roots, page two must lead to another native press.
    assert.ok(read.next,'the fixture still has earlier dossiers after the first press');
    await until(async()=>await p.evaluate(E.olderControl)===selector,'Show earlier dossiers is ready again');
    await p.evaluate(E.reveal(selector));await settle(p);
    assert.equal(await p.evaluate(E.olderControl),selector);
    const beforeSecond=await pages();
    assert.equal(beforeSecond.slice(readsBefore.length).filter(row=>row.name==='topic_dossiers').length,1,
      'no second page request before the next press');
    await press(selector);
    const following=await until(async()=>{
     const row=(await pages()).slice(beforeSecond.length).find(row=>row.name==='topic_dossiers');
     return row?.items&&row;
    },'the second press fetched another dossier page');
    const root=nextDossierRoot785(read,following,loadedAfter);
    await until(async()=>(await p.evaluate(E.drawnIds)).includes(root),'the second press draws a new root from that page');
    await settle(p);
    const drawn=await p.evaluate(E.drawnIds),retained=await p.evaluate(E.loaded);
    history('second native dossier page',{previous:read.next,following,root,drawn,retained});
    assert.ok(drawn.includes(root)&&retained.includes(root),'the new dossier stays drawn and loaded');
    assert.ok(after.every(key=>drawn.includes(key))&&loadedAfter.every(key=>retained.includes(key)),
      'the second press keeps the earlier working set');
    dossierOrder785(read.roots,after,drawn,root);
    await checkWriting();
   }
   assert.deepEqual(p.errors,[]);
  } catch(error){throw await withDiagnostics785(error,async()=>{if(p){history('acts failure frontier',{topic,state:await p.evaluate(frontier785),trace:await p.evaluate(traceRead785)});await failureImage(p,topic+'-failure');}history('acts failure',{topic,error:error.stack});});}
  finally {if(p){await p.close();history('page closed',{topic});}}
 });
 await check(names785.at(-1),async()=>{
  // Every mutant runs on an immutable copied Build, each page closes before restoration.
  // One opening page holds the topic opener and these seven roots, so
  // m3 is drawn between the reading card and the deliberately wrong tail.
  // A resize after the arrival is a separate paint. Change the space
  // below the reading card in the arrival paint itself, on both pages.
  const growOnArrival=async(p,ids)=>{
   const target=card785(ids.m3),height=(await p.evaluate(rect785(target))).height;
   await p.evaluate(`(()=>{
    const old=[...document.querySelectorAll('#messages .message-card')].map(e=>'[data-id="'+CSS.escape(e.dataset.id)+'"]').join(',');
    const css=new CSSStyleSheet();
    css.insertRule('body:has(#messages .message-card:not(:is('+old+'))) '+${JSON.stringify(target)}+'{min-height:${height+140}px!important}');
    document.adoptedStyleSheets=[...document.adoptedStyleSheets,css];
   })()`);
   assert.equal((await p.evaluate(rect785(target))).height,height,'no layout change before arrival');
   return async()=>{
    const growth=(await p.evaluate(rect785(target))).height-height;
    history('intervening card growth',{growth});
    assert.ok(growth>=139,'intervening card grew during arrival');
   };
  };
  const startReading=async(p,ids,receipt,theme,device)=>{
   await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
   await bind(p,receipt);
   await until(()=>p.evaluate(E.ready),'runtime initial reads settle');
   await fullWheelhouse(p,device);
   await position(p,ids.m4,-90);
   const before=await p.evaluate(capture785),drawn=await p.evaluate(E.drawnIds);
   assert.equal(before.id,ids.m4);
   history('runtime reading setup',{ids,drawn,before});
   assert.ok(drawn.indexOf(ids.m4)>=0&&drawn.indexOf(ids.m3)>drawn.indexOf(ids.m4)&&drawn.indexOf(ids.m3)<drawn.length-1,
     'the height change falls between the reading card and the last drawn card');
   return before;
  };
  const variants=['no-hold','wrong-anchor','pill-top','pill-centre','pill-surface','pill-shadow'].map(phase=>({phase,device:'laptop',theme:'light'})).concat(['laptop','phone'].flatMap(device=>['light','dark'].map(theme=>({phase:'fallback',device,theme}))));
  for(const {phase,device,theme} of variants) {
   const receipt=await control({method:'reading_785_runtime',phase});history('runtime mutation applied',{phase,receipt});let p;
   await withRestored785(async()=>{
   try {
    const topic='reading785-mutant-'+phase+'-'+device+'-'+theme,ids=await seedTopic(topic,7);
    p=await open(topic,device,topic,ids.m6,traceInit785);
    const before=await startReading(p,ids,receipt,theme,device);
    const growth=phase==='wrong-anchor'?await growOnArrival(p,ids):null;
    const id=await arrival(p,topic,topic+'-arrival');
    await settle(p);
    const after=await p.evaluate(read785);
    if(phase==='no-hold') {assert.ok(Math.abs(after.top-before.top)>40,'applied no-hold source moves actual geometry by >40px');rejected(()=>held785(before,after),/reading anchor drift/,phase);}
    else if(phase==='wrong-anchor') {
     await growth();history('wrong anchor geometry',{before,wrong:after});
     assert.ok(Math.abs(after.top-before.top)>40,'wrong-anchor source moves actual geometry by >40px');rejected(()=>held785(before,after),/reading anchor drift/,phase);
    } else {
     held785(before,after);const pill=await p.evaluate(pill785);history('mutated pill geometry',{phase,pill});await shot(p,'reading785-'+phase);
     if(phase==='fallback') {
      history('source-controlled fallback layout',{actualEngineSupports:pill.supports});
      solid785(pill,{fallback:true});
      // Start keyboard traversal at the rail following the feed.
      // Tabbing back through the Wheelhouse scrolls the offer away.
      if(device==='laptop'){
       await p.point('#things .things-sec:not([hidden]) > summary > .things-disclosure');
       // WebKit can leave reverse Tab on a pointer-focused disclosure.
       // Tab forward to New first so the keyboard owns the starting stop.
       if(engine==='webkit'){
        await p.key('Tab');
        await until(()=>p.evaluate("document.activeElement===document.getElementById('new-message')"),
          'native Tab moves from the disclosure to New');
       }
      }
      await activate(p,device,id);
     }else if(phase==='pill-centre'&&!pill.supports)history('centre mutant unrun',{reason:'engine does not support anchor syntax; actual fallback measured separately'});
     else rejected(()=>solid785(pill),phase==='pill-top'?/pill top/:phase==='pill-centre'?/pill centred/:phase==='pill-shadow'?/pill has shadow/:/pill surface is opaque/,phase);
    }
    history('runtime mutant caught or fallback verified',{phase,before,after});assert.deepEqual(p.errors,[]);
   } catch(error){throw await withDiagnostics785(error,async()=>{if(p)await failureImage(p,'reading785-mutant-'+phase+'-failure');history('runtime failure',{phase,error:error.stack});});} finally {
    if(p){await p.close();history('mutant page closed',{phase});}
   }
   },async()=>{
    const restored=await control({method:'reading_785_runtime',phase:'restored'});assert.equal(restored.restored,true);assert.deepEqual(restored.hashes,receipt.candidate_hashes);history('runtime byte restored',{receipt:restored});
    let restoredPage;
    try {
     const key='reading785-restored-'+phase+'-'+device+'-'+theme,ids=await seedTopic(key,7);
     restoredPage=await open(key,device,key,ids.m6);
     const before=await startReading(restoredPage,ids,restored,theme,device);
     const growth=phase==='wrong-anchor'?await growOnArrival(restoredPage,ids):null;
     await arrival(restoredPage,key,key+'-new');
     await snapshot(restoredPage,'restored native control '+phase,before);
     if(growth)await growth();
     const pill=await restoredPage.evaluate(pill785);
     history('restored native pill control',{phase,pill});
     solid785(pill);
     assert.deepEqual(restoredPage.errors,[]);
    }
    catch(error){throw await withDiagnostics785(error,async()=>{if(restoredPage)await failureImage(restoredPage,'reading785-restored-'+phase+'-failure');history('restored control failure',{phase,error:error.stack});});}
    finally {if(restoredPage){await restoredPage.close();history('restored page closed',{phase});}}
   });
  }
 });
}

// Always restore; preserve both failures when the restored candidate also fails.
export async function withRestored785(mutant, restored) {
 const errors=[];
 try {await mutant();} catch(error){errors.push(error);}
 try {await restored();} catch(error){errors.push(error);}
 if(errors.length===1)throw errors[0];
 if(errors.length>1)throw new AggregateError(errors,'item 785 mutant and restored control failed');
}

// A dossier opening pages by a tuple, independently of the numeric
// message cursor. The native press below must actually send this cursor.
export function dossierCursor785(opening,read) {
 const cursor=value=>Array.isArray(value)&&value.length===3&&value.every(Number.isFinite);
 assert.ok(opening.roots?.length&&cursor(opening.next),'opening has a dossier cursor');
 assert.equal(read.name,'topic_dossiers');
 assert.deepEqual(read.cursor,opening.next,'own send and Reader return preserve the actual next cursor');
 if(read.next===null)return;
 assert.ok(cursor(read.next),'next page has a dossier cursor');
 const part=read.next.findIndex((v,i)=>v!==read.cursor[i]);
 assert.ok(part>=0&&read.next[part]<read.cursor[part],'dossier cursor advances or exhausts');
}

export function nextDossierRoot785(previous,following,loaded) {
 dossierCursor785(previous,following);
 const root=following.roots?.find(key=>!loaded.includes(key));
 assert.ok(root&&following.items.some(item=>item.id===root),'the next page contains a new dossier root');
 return root;
}

export function moreLanding785(state) {
 assert.equal(state.target.arrival?.id, state.wanted.id, 'More new below reaches exact oldest-unread identity');
 assert.equal(state.target.arrival.connected,true,'More target stays connected');
 assert.equal(state.target.active.message, state.wanted.id,'More new below focuses oldest unread');
 assert.equal(state.target.accepts,true,'More new below target is visible within arrivalSightPx=1');
 assert.ok(state.prior.every(id=>state.after.includes(id)),'More retains every previously drawn identity');
 if(state.moreBefore.frontier){
  assert.ok(state.moreBefore.frontier.loaded.every(id=>state.moreAfter.frontier.loaded.includes(id)),'More retains original loaded frontier');
  assert.ok(state.moreAfter.frontier.olderCursor===null||state.moreAfter.frontier.olderCursor<state.moreBefore.frontier.olderCursor,'real paging advances original cursor');
 }else{
  assert.ok(state.read&&state.loadedBefore.length&&state.loadedBefore.every(id=>state.loadedAfter.includes(id)),
    'without lexical probes require actual page and retained working set');
 }
 if(state.read){
  assert.ok(state.read.items.some(row=>row.id===state.wanted.id),'page actually contains the oldest unread message');
  if(state.opening.roots)assert.ok(state.read.dossier===state.wanted.id||state.read.ids?.includes(state.wanted.id),'unread root was addressed explicitly');
  else assert.ok(Number.isSafeInteger(state.opening.next)&&(state.read.next===null||
    Number.isSafeInteger(state.read.next)&&state.read.next<state.opening.next),'real paging advances original cursor');
 }
}
// A separately addressed unread root can already be below the opening page.
// The page cursor belongs to the opening roots, not that sparse tail.
export function dossierOrder785(roots,prior,after,loaded) {
 const boundary=roots.filter(id=>prior.includes(id)).at(-1);
 assert.ok(boundary&&after.includes(boundary),'More keeps a drawn opening boundary');
 const index=after.indexOf(loaded),tail=prior[prior.indexOf(boundary)+1];
 assert.ok(index>after.indexOf(boundary),'earlier dossiers follow the opening boundary');
 if(tail)assert.ok(index<after.indexOf(tail),'earlier dossiers precede the sparse tail');
 return boundary;
}
export async function withDiagnostics785(primary,capture) {
 try{await capture();}catch(secondary){return new AggregateError([primary,secondary],'item 785 primary failure and diagnostic capture failure');}
 return primary;
}
