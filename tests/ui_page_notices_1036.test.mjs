import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { showLine, showLineVisibility } from '../web/lines.mjs';
import { MentionNotices } from '../web/mention-notices.mjs';
import { finishPageNotice } from '../web/page-notices.mjs';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function fixture(){
 const doc=miniDocument(),make=doc.createElement;
 doc.createElement=tag=>{const node=make(tag);let text='';Object.defineProperties(node,{ownerDocument:{value:doc},parentElement:{get(){return this.parent;}},parentNode:{get(){return this.parent;}},textContent:{get(){return text;},set(value){text=String(value);for(const n of this.children??[])if(typeof n==='object')n.parent=null;this.children=[];}}});return node;};
 doc.getElementById=id=>doc.byId(id);
 const host=doc.byId('page-notices'),notice=doc.byId('app-status'),main=doc.byId('main');notice.className='notice';notice.hidden=true;host.append(notice);
 return {doc,host,notice,main};
}

test('1036 the actual Question withdrawn status offers a labelled corner close and stays closed on repaint',()=>{
 const {doc,notice,main}=fixture();showLine(notice,'Question withdrawn.');
 const close=notice.querySelector('button.page-notice-close');assert.ok(close,'the stuck status must be closable');assert.equal(close.getAttribute('aria-label'),'Close notice');assert.equal(close.type,'button');
 close.focus();close.onclick();assert.equal(notice.hidden,true);assert.equal(doc.activeElement,main);
 showLine(notice,'Question withdrawn.');assert.equal(notice.hidden,true,'redraw must not revive the closed status');
 const fresh=fixture();showLine(fresh.notice,'Question withdrawn.');assert.equal(fresh.notice.hidden,false,'a different page is not dismissed');
});

test('1036 actual mention paint keeps Add and replaces Dismiss by the same close box',async()=>{
 const {host,doc}=fixture();host.replaceChildren();const authority={authority_id:'a',authority_epoch:'e'};
 const owner=new MentionNotices({host,instanceId:'i',authority:()=>authority,api:{view:async()=>({instance_id:'i',message_id:'m',scope:{kind:'topic',id:'t',title:'This topic',revision:1,may_add:true},items:[{actor_id:'outside',name:'Outside',kind:'agent',may_add:true}],next_cursor:null})}});
 await owner.published(null,{id:'s',sendOperationId:'send',status:'confirmed',snapshot:{body:'Hello @outside'},receipt:{status:'committed',result:{message_id:'m'}}});
 const notice=host.children[0],close=notice.querySelector('button.page-notice-close');assert.ok(close,'the corner close replaces the trailing Dismiss');assert.ok(notice.querySelectorAll('button').some(n=>n.textContent==='Add @outside to topic'));assert.ok(!notice.querySelectorAll('button').some(n=>n.textContent==='Dismiss'));
 close.onclick();assert.equal(host.children.length,0);await owner.published(null,{id:'s',sendOperationId:'send',status:'confirmed',snapshot:{body:'Hello @outside'},receipt:{status:'committed',result:{message_id:'m'}}});assert.equal(host.children.length,0);
});

test('1036 connection-event paints cannot revive a dismissed line and non-group lines stay unchanged',async()=>{
 const {AttemptError,follow}=await import('../web/api.mjs');let emit;follow({state:'down',listen:fn=>{emit=fn;}});
 const {notice,doc,main}=fixture();showLine(notice,new AttemptError('Not connected.'));
 const close=notice.querySelector('button.page-notice-close');assert.ok(close);close.onclick();
 emit({kind:'state',state:'down'});assert.equal(notice.hidden,true,'heard() repaint after contact changes keeps dismissal');
 showLine(notice,'A later status on this page.');assert.equal(notice.hidden,true);
 const inline=doc.createElement('div');main.append(inline);showLine(inline,'Inline status.');assert.equal(inline.hidden,false);assert.equal(inline.querySelector('button.page-notice-close'),null);follow(null);
});

test('1036 moving the same host preserves close state, fresh notices and existing controls remain independent',()=>{
 const {host,notice,main,doc}=fixture(),retry=doc.createElement('button');let calls=0;retry.textContent='Reload';retry.onclick=()=>calls++;
 showLine(notice,['Theseus updated.',retry]);retry.onclick();assert.equal(calls,1);
 notice.querySelector('button.page-notice-close').onclick();main.append(host);showLine(notice,['Theseus updated.',retry]);assert.equal(notice.hidden,true);assert.equal(calls,1,'closing never presses the existing action');
 const next=doc.createElement('div');next.className='notice';host.append(next);showLine(next,'A different notice.');assert.equal(next.hidden,false);assert.ok(next.querySelector('button.page-notice-close'));
});

test('117 a page script fault is logged without becoming a left-rail notice', t => {
 const log = t.mock.method(console, 'error', () => {});
 const { notice } = fixture();
 const fault = new TypeError("undefined is not an object (evaluating 'this.writing.running')");

 showLine(notice, fault);
 assert.equal(notice.hidden, true);
 assert.equal(notice.textContent, '');
 assert.equal(log.mock.calls[0].arguments[0], fault);

 showLine(notice, 'Review saved writing.');
 showLine(notice, fault);
 assert.equal(notice.textContent, 'Review saved writing.');
});

test('117 the rail keeps Reload and actionable failures while dropping raw script words', t => {
 const log = t.mock.method(console, 'error', () => {});
 const { doc, notice } = fixture();
 const reload = doc.createElement('button');
 reload.textContent = 'Reload this page';
 const script = new ReferenceError('writer is not defined');
 const refusal = Object.assign(Error('Access to this topic changed.'), { code: 'FORBIDDEN' });

 showLine(notice, [script, reload]);
 assert.equal(notice.hidden, false);
 assert.equal(notice.textContent, '');
 assert.equal(notice.children.includes(reload), true);
 assert.equal(log.mock.calls[0].arguments[0], script);

 showLine(notice, [script, refusal]);
 assert.equal(notice.textContent, refusal.message);
});

test('1036 closing an Add in flight keeps its real operation and prevents its late result repaint',async()=>{
 const {host}=fixture();host.replaceChildren();let resolve,request;const pending=new Promise(r=>resolve=r);
 const owner=new MentionNotices({host,instanceId:'i',authority:()=>({authority_id:'a',authority_epoch:'e'}),api:{view:async()=>({instance_id:'i',message_id:'m',scope:{kind:'topic',id:'t',title:'This topic',revision:1,may_add:true},items:[{actor_id:'outside',name:'Outside',kind:'agent',may_add:true}],next_cursor:null}),command:args=>{request=args;return pending;}}});
 await owner.published(null,{id:'s',sendOperationId:'send',status:'confirmed',snapshot:{body:'@outside'},receipt:{status:'committed',result:{message_id:'m'}}});
 const notice=host.children[0],add=notice.querySelectorAll('button').find(n=>n.textContent.startsWith('Add @'));const adding=add.onclick();assert.equal(add.disabled,true);notice.querySelector('button.page-notice-close').onclick();
 resolve({instance_id:'i',operation_id:request.operation_id,status:'committed',result:{actor_id:'outside',present:true,topic_id:'t'}});await adding;assert.equal(host.children.length,0);assert.equal(request.kind,'participation.set');owner.paint(owner.entries.get('send'));assert.equal(host.children.length,0);
});

test('1036 actual updateStatus keeps Retry/authority/manual behavior and a closed update never reopens',()=>{
 const {doc,host}=fixture(),get=id=>doc.byId(id);for(const id of ['updates-status','updates-message','updates-retry'])get(id);
 const notice=get('updates-status');notice.className='notice';host.append(notice);notice.append(get('updates-message'),get('updates-retry'));
 Object.defineProperty(notice, 'hidden', {
  get() { return this.getAttribute('hidden') !== null; },
  set(value) { if (value) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); },
 });
 const source=readFileSync(new URL('../web/app.mjs',import.meta.url),'utf8'),body=source.match(/^function updateStatus\(state\) \{[\s\S]*?^\}/m)?.[0];
 const paint=source.match(/^function paintUpdateNotice\(\) \{[\s\S]*?^\}/m)?.[0];
 const fence=source.match(/^function fenceForYou\(\) \{[\s\S]*?^\}/m)?.[0];assert.ok(body&&fence&&paint);
 let reconnects=0, clearedDossiers=0, closedAgentCard=0, clearedImageWindows=0, clearedNotebookWindows=0, clearedArchiveFlights=0, fencedForYou=0, dismissedJump=0;
 const chip=get('phone-for-you');chip.hidden=false;
 const releaseToasts = { gap: null, updates(text) { this.text = text; } };
 const reply = {}, closedReplies = [];
 const scope={$:get,showLineVisibility,isolatedChatReply:reply,finishIsolatedChatReply:(...args)=>closedReplies.push(args),freshness:{stopped:false},updateState:null,updatesLagging:false,reconnectRetried:null,listAccessEpoch:0,releaseToasts,
  paintPhoneForYou() {},
  dossierHeads:null,views:null,reader:null,openDossiers:{clear:()=>clearedDossiers++},run:fn=>fn(),reconnect:()=>reconnects++,
  desktopJump:{dismiss:()=>dismissedJump++},
  closeWindowAgentCard:()=>closedAgentCard++,imageWindows:{clear:()=>clearedImageWindows++},
  notebookWindows:{clear:()=>clearedNotebookWindows++},forYouWindow:{fence:()=>fencedForYou++},stackFeed:{cancelArchiveFlights:()=>clearedArchiveFlights++}};
 const update=vm.runInNewContext([fence,paint,body,'updateStatus'].join('\n'),scope);
 update({kind:'retry',code:'SERVER_BUSY',message:''});assert.equal(notice.hidden,true);
 update({kind:'retry'});assert.equal(notice.hidden,true);assert.equal(releaseToasts.text,'Updates delayed');
 update({kind:'manual',message:'Inspect the runtime'});assert.equal(notice.hidden,false);assert.equal(releaseToasts.text,'');
 const close=notice.querySelector('button.page-notice-close');assert.ok(close);close.onclick();
 for(const kind of ['current','retry','manual','authority','forbidden','reconnect']){update({kind,message:'Manual state'});assert.equal(notice.hidden,true,kind);}
 assert.deepEqual(closedReplies, [[reply, false]], 'authority loss closes isolation without restoring the old reading position');
 assert.equal(reconnects,1,'underlying recovery still runs after presentation is closed');
 assert.equal(clearedDossiers,1,'authority loss clears the roster even if the update notice was closed');
 assert.equal(closedAgentCard,1,'the authority fence closes open agent details');
 assert.equal(dismissedJump,1,'the authority fence closes the jump sheet');
 assert.equal(clearedImageWindows,1,'the authority fence clears open images');
 assert.equal(clearedNotebookWindows,1,'the authority fence clears open Notebook pages');
 assert.equal(clearedArchiveFlights,1,'the authority fence clears flying dossier copies');
 assert.equal(fencedForYou,1,'the authority fence hides For you waits');
 assert.equal(chip.hidden,true,'the authority fence hides the phone chip');
 scope.updatesLagging=true;
 update({kind:'retry',code:'SERVER_BUSY',message:''});
 assert.equal(notice.hidden,true);
 assert.equal(releaseToasts.text,'Still catching up');
 assert.equal(get('updates-message').textContent,'');
 assert.equal(get('updates-retry').hidden,true);
 scope.updatesLagging=false;update({kind:'current'});
 assert.equal(notice.hidden,true);
 scope.forYouWindow.sheet={open:true};
 update({kind:'retry'});
 assert.equal(fencedForYou,1,'a recoverable delay leaves the open sheet usable');
 scope.freshness.stopped=true;
 update({kind:'diagnostic',message:'Updates stopped.'});
 assert.equal(fencedForYou,2,'a stopped reader releases the modal sheet');
});

test('1036 actual WakeLights paint keeps a dismissed wake warning hidden across fresh wake facts',()=>{
 const {doc,host}=fixture(),notice=doc.byId('wakes-status');notice.className='notice';host.append(notice);
 let words='No wakes are going out.';
 const paint = wakePainter(notice, () => words);
 paint();assert.equal(notice.hidden,false);notice.querySelector('button.page-notice-close').onclick();
 for(const next of [null,'One agent is paused.','No wakes are going out.']){words=next;paint();assert.equal(notice.hidden,true);}
});

function wakePainter(status, notice) {
  const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('const wakeLights = new WakeLights(');
  const end = source.indexOf('const wakeLight = person', start);
  assert.ok(start >= 0 && end > start);
  return vm.runInNewContext(source.slice(start, end) + 'wakeLights.painted', {
    $: id => id === 'wakes-status' ? status : null, finishPageNotice,
    WakeLights: class { constructor({ painted }) { this.painted = painted; this.notice = notice; } }
  });
}

test('1350 a repeated wake warning leaves the focused Close button attached', () => {
  const doc = miniDocument(), status = doc.byId('wakes-status');
  doc.byId('page-notices').append(status);
  let text = '', writes = 0;
  Object.defineProperties(status, {
    ownerDocument: { value: doc }, parentElement: { get: () => status.parent },
    firstChild: { get: () => text ? doc.createTextNode(text) : status.children[0] },
    textContent: {
      get: () => text + status.children.map(node => node.textContent).join(''),
      set(words) { text = words; writes++; status.replaceChildren(); }
    }
  });
  const paint = wakePainter(status, () => 'Wakes paused.');
  paint();
  const close = status.querySelector('button.page-notice-close');
  close.focus();
  paint();
  assert.equal(writes, 1);
  assert.equal(doc.activeElement, close);
  assert.equal(status.textContent, 'Wakes paused.×');
});
