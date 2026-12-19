import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, noWriting } from '../web/editor.mjs';
import { EditorSession, RuntimeAuthority } from '../web/session.mjs';
import { RecoveryJournal } from '../web/journal.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';
import { Reader } from '../web/reader.mjs';
import { EditorRegistry } from '../web/app-session.mjs';
import * as pendingSends from '../web/pending-sends.mjs';
import { drawnText } from '../web/message-format.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
const copy = value => structuredClone(value);
const { paintPendingSends } = pendingSends;
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const context = { instanceId: 'send-1233', actor: 'fixture-person', sourceRef: { kind: 'topic', id: 'topic' }, topicId: 'topic', kind: 'reply' };
const makeEditor = () => new Editor(context, { id: 'draft', generation: 'A', revision: 0 });
const image = editor => {
  const cycle = editor.clientCycleId;
  editor.uploadState = { format: 2, revision: 1, client_cycle_id: cycle, submission_links: {}, entries: [{
    selection_id: 'selection-1', origin: 'retained-ref', retained_ref: { id: 'image-1' }, selected: true, version: 1,
    owner: { kind: 'cycle', id: cycle }, binding: { instance_id: context.instanceId, actor_id: context.actor,
      editor_key: editor.key, source_ref: editor.context.sourceRef, topic_id: context.topicId, captured_cycle_id: cycle,
      authority: { authority_id: 'authority', authority_epoch: 'epoch' } }, bytes_state: 'released', bytes_ref: null, attempts: [],
    ready_descriptor: { media_id: 'image-1', media_revision: 2, state: 'ready' }, association: { media_id: 'image-1', cycle_id: cycle },
  }] };
  return editor;
};
const freeze = editor => editor.beginPrepare({ submissionId: 'submission', prepareOperationId: 'prepare', sendOperationId: 'send' });
test('1233 initial inline activity safely paints an unopened Reader without creating source writing', async () => {
  // Constructor-equivalent unopened state; actual Reader painter and registry
  // initialization/activity owners, with transport and editor registration modeled.
  let activity = 0, released = false, draws = 0;
  const reader = Object.assign(Object.create(Reader.prototype), { sessions: null, source: null, mode: 'reply', field: { value: '' },
    drawEditor() { draws++; } });
  const state = { instance_id: context.instanceId, source_ref: context.sourceRef, destination: { topic_id: 'topic' },
    source_available: true, destination_available: true, draft: null, note: null,
    submissions: { instance_id: context.instanceId, items: [], next_cursor: null } };
  const registry = new EditorRegistry({ api: { view: async () => copy(state) }, journal: {},
    bootstrap: { instance_id: context.instanceId, actor: context.actor,
      authority: { authority_id: 'authority', authority_epoch: 'epoch', continuity: 'initial' } },
    activity() { activity++; reader.paintStatus(); } });
  registry.cleanup.foreground = () => ({ read: work => work(), release() { released = true; } });
  registry.register = async () => makeEditor();
  const inline = await registry.initializeInline({ id: 'topic' });
  assert.equal(activity, 1); assert.equal(released, true);
  assert.equal(inline.surface, 'inline'); assert.equal(reader.editor, undefined);
  assert.equal(reader.source, null); assert.equal(reader.field.value, '');
  assert.equal(draws, 0, 'initial activity must not draw source writing in an unopened Reader');
});
test('1233 exact submitted words and images stay in a separate topic card through unknown and placement', t => {
  const doc = miniDocument(), host = doc.createElement('div'), editor = makeEditor(); host.ownerDocument = doc;
  const previous=globalThis.document;globalThis.document=doc;t.after(()=>{globalThis.document=previous;});
  const make=doc.createElement;doc.createElement=tag=>{const node=make(tag);node.ownerDocument=doc;
    Object.defineProperties(node,{parentElement:{get(){return this.parent;}},nextElementSibling:{get(){const list=this.parent?.children??[];return list[list.indexOf(this)+1]??null;}},childNodes:{get(){return this.children;}}});
    node.after=next=>node.parent.insertBefore(next,node.nextElementSibling);return node;};
  editor.edit({ body: 'Exact <words>\nsecond line', attachments: [{ id: 'image-1' }] }); image(editor); const item = freeze(editor);
  let placed = false, active = true, checks = 0;
  const paint = () => paintPendingSends(host, [editor], { topicId: 'topic', placed: () => placed, underway: () => active, check: () => checks++ });
  paint(); const card = host.querySelector('[data-pending-send]');
  assert.equal(drawnText(card.querySelector('.message-preview')), item.snapshot.body);
  assert.equal(card.dataset.id, undefined, 'pending is not a canonical message entry');
  assert.equal((pendingSends.pendingSendVisual?.(editor,item)?.attachments ?? item.snapshot.attachments)[0].id,'image-1');
  editor.edit({ body: 'New writing' }); active = false; item.status = 'prepared'; paint();
  assert.equal(host.querySelector('[data-pending-send]'), card, 'same pending card and exact snapshot');
  assert.match(card.querySelector('.pending-send-state').textContent, /unknown/);
  assert.equal(card.querySelector('button').hidden, true);
  assert.equal(card.querySelector('button').onclick, null, 'unknown sends have no manual confirmation action');
  item.status = 'confirmed'; item.receipt = { result: { message_id: 'real-message' } }; paint();
  assert.equal(card.querySelector('button').hidden, false); card.querySelector('button').onclick(); assert.equal(checks, 1);
  assert.equal(host.querySelector('[data-pending-send]'), card, 'receipt alone does not retire pending writing');
  placed = true; paint(); assert.equal(host.querySelector('[data-pending-send]'), null);
  assert.equal(editor.draft.body, 'New writing');
});
test('1233 conclusive refusal restores only the unchanged empty successor, never unknown or later writing', () => {
  const editor = makeEditor(); editor.edit({ body: 'Keep exact A', attachments: [{ id: 'image-1' }] }); image(editor); const item = freeze(editor);
  assert.equal(editor.restoreRefused(item), false);
  item.status = 'refused'; assert.equal(editor.restoreRefused(item), true);
  assert.equal(editor.draft.body, item.snapshot.body); assert.deepEqual(editor.draft.attachments, item.snapshot.attachments);
  assert.equal(editor.dirty, true);
  const later = makeEditor(); later.edit({ body: 'A' }); const old = freeze(later); later.edit({ body: 'B' }); old.status = 'refused';
  assert.equal(later.restoreRefused(old), false); assert.equal(later.draft.body, 'B');
});
for (const changed of [false, true, 'unknown']) test(`1233 in-flight save ${changed === true ? 'cannot credit changed writing' : changed === 'unknown' ? 'retains unknown publication without replay' : 'satisfies identical effective frozen writing'}`, async () => {
  const editor = makeEditor(), rows = new Map(), gate = deferred(), entered = deferred(), calls = [], notices = [];
  const journal = new RecoveryJournal({ put: async row => rows.set(row.id, copy(row)), get: async id => copy(rows.get(id)) }, 'tab');
  const authority = { authority_id: 'authority', authority_epoch: 'epoch', continuity: 'initial' }; let serial = 0, revision = 0, first = true;
  const api = { command: async envelope => {
    calls.push(copy(envelope)); const saved = await journal.own(editor.key);
    assert.deepEqual(saved.snapshot.attempts.find(entry => entry.envelope.operation_id === envelope.operation_id).envelope, envelope);
    let result;
    if (envelope.kind === 'draft.save') { result = { draft_id: 'draft', generation: 'A', draft_revision: ++revision }; if (first) { first = false; entered.resolve(); await gate.promise; } }
    else if (envelope.kind === 'submission.prepare') result = { submission_id: envelope.args.submission_id, send_operation_id: envelope.args.send_operation_id, next_draft: { id: 'draft', generation: 'B', revision: revision + 1 } };
    else { if (changed === 'unknown') throw Error('lost send answer'); result = { submission_id: envelope.args.submission_id, message_id: 'message', topic: { version: 2 } }; }
    return { instance_id: 'send-1233', operation_id: envelope.operation_id, kind: envelope.kind, recorded: true, status: 'committed', result };
  }, bootstrap: async () => ({ instance_id: context.instanceId, authority }),
    view: async (_name, args) => ({ instance_id: context.instanceId, operation_id: args.operation_id, status: 'unknown', recorded: false }) };
  const runtime = new RuntimeAuthority({ api, instanceId: context.instanceId, authority });
  const session = new EditorSession(editor, { api, journal, authority, runtime, id: () => 'operation-' + ++serial, changed: () => notices.push(calls.length) });
  editor.edit({ body: 'A' }); const saving = session.save(); await entered.promise;
  editor.edit(changed === true ? { body: 'Different A' } : { whisper: false, intent: null });
  const sending = session.send(); editor.edit({ body: 'Successor B' }); gate.resolve(); await saving; const item = await sending;
  assert.equal(item.status, changed === 'unknown' ? 'prepared' : 'confirmed'); assert.equal(editor.draft.body, 'Successor B');
  if (changed === 'unknown') {
    const retained = await journal.own(editor.key);
    assert.equal(retained.snapshot.submissions[0].sendOperationId, item.sendOperationId);
    assert.equal(retained.snapshot.submissions[0].snapshot.body, 'A');
    assert.equal(retained.snapshot.draft.body, 'Successor B');
  }
  assert.equal(calls.filter(call => call.kind === 'draft.save').length, changed === true ? 2 : 1);
  assert.equal(calls.filter(call => call.kind === 'submission.prepare').length, 1);
  assert.equal(calls.filter(call => call.kind === 'message.send').length, 1);
  assert.equal(item.snapshot.body, changed === true ? 'Different A' : 'A');
});
test('1233 pencil closes after pending handoff before unresolved public confirmation', async () => {
  const editor = makeEditor(); editor.edit({ body: 'Exact pending words' }); const wait = deferred(); let closed = 0, shown = 0;
  const ui = { editor, presentation: {}, opening: Symbol(), kind: 'message', admits: () => true, state: () => ({ sendDisabled: false }), names: () => [], kindOf: () => null,
    bar: { holdSend: () => false, fold() {}, panel: null }, naming: { sheet: { open: false } }, field: { focus() {} },
    sheet: { open: true, close() { this.open = false; closed++; } }, drawEditor() {}, paintRecipients() {}, paintStatus() {}, paintChoice() {}, notice(error) { throw error; },
    callbacks: { send() { freeze(editor); return wait.promise; }, pending(_p, _editor, item) { assert.equal(item.snapshot.body, 'Exact pending words'); shown++; return true; } },
    finishSend: InlineComposer.prototype.finishSend };
  const done = InlineComposer.prototype.send.call(ui); assert.equal(shown, 1); assert.equal(closed, 1);
  assert.equal(editor.draft.body, ''); wait.resolve({ status: 'prepared' }); await done;
  assert.equal(editor.submissions[0].snapshot.body, 'Exact pending words');
});

for (const messageOrigin of [false,true]) for (const fromCard of [false,true]) for (const outcome of ['unknown','refused','local failure']) test(`1249 actual Reader/registry/session keeps A before closing (${fromCard?'card-to-Reader':'direct Reader'}, ${outcome})${messageOrigin?' [frozen message source]':''}`,async t=>{
  const editor=messageOrigin?new Editor({...context,sourceRef:{kind:'message',id:'earlier-parent'}},{id:'draft',generation:'A',revision:0}):makeEditor();editor.edit({body:'**Exact retained A**',attachments:[{id:'image-1'}]});image(editor);
  const doc=miniDocument(),host=doc.createElement('div'),old=globalThis.document;globalThis.document=doc;t.after(()=>globalThis.document=old);
  const make=doc.createElement;doc.createElement=tag=>{const n=make(tag);n.ownerDocument=doc;Object.defineProperties(n,{parentElement:{get(){return this.parent;}},nextElementSibling:{get(){const a=this.parent?.children??[];return a[a.indexOf(this)+1]??null;}},childNodes:{get(){return this.children;}}});return n;};host.ownerDocument=doc;
  const replies=doc.createElement('div'),later=doc.createElement('div');replies.append(later);host.append(replies);host.contains=n=>n===host||[...host.descendants()].includes(n);
  const rows=new Map(),network=deferred(),entered=deferred(),kept=deferred(),errors=[];t.after(()=>network.resolve());let localFailure=outcome==='local failure',commands=0,closed=0,serial=0;
  const journal=new RecoveryJournal({put:async row=>{if(localFailure)throw Error('local keep failed');rows.set(row.id,copy(row));kept.resolve();},get:async id=>copy(rows.get(id))},'reader-tab');
  const authority={authority_id:'authority',authority_epoch:'epoch',continuity:'initial'};
  const sent=[];const api={command:async envelope=>{
    commands++;sent.push(envelope);entered.resolve();await network.promise;
    let result;
    if(envelope.kind==='draft.save')result={draft_id:'draft',generation:'A',draft_revision:1};
    else if(envelope.kind==='submission.prepare')result={submission_id:envelope.args.submission_id,send_operation_id:envelope.args.send_operation_id,next_draft:{id:'draft',generation:'B',revision:2}};
    else {if(outcome==='unknown')throw Error('network result unavailable');return {instance_id:context.instanceId,operation_id:envelope.operation_id,kind:envelope.kind,status:'rejected',recorded:true,error:{code:'FORBIDDEN',message:'refused'}};}
    return {instance_id:context.instanceId,operation_id:envelope.operation_id,kind:envelope.kind,status:'committed',recorded:true,result};
  }};
  const p={surface:'reader',fromCardReply:fromCard,editors:{reply:editor},mode:'reply',destinationAvailable:true,
    sourceAuthority:{...authority},source:{instance_id:context.instanceId,source_ref:{...editor.sourceRef},topic_id:'topic',whisper:false}};
  const registry=new EditorRegistry({api,journal,bootstrap:{instance_id:context.instanceId,actor:context.actor,authority},closed:()=>{closed++;}});
  const session=new EditorSession(editor,{api,journal,authority,runtime:registry.runtime,id:()=>`reader-op-${++serial}`,changed:()=>paintPendingSends(host,[editor],{topicId:'topic',underway:()=>true,target:ref=>ref?.id==='earlier-parent'?replies:null})});
  registry.sessions.set(editor.key,session);registry.current=p;
  const ui={sessions:p.editors,editor,presentation:p,viewToken:1,mode:'reply',disarm(){},admits:()=>registry.isCurrent(p,editor),writes:()=>true,names:()=>[],kindOf:()=>null,answering:()=>({}),compose:{holdSend:()=>false,panel:null},naming:{sheet:{open:false}},field:{focus(){}},drawEditor(){},
    callbacks:{send:(e,options)=>registry.send(e,{...options,presentation:p}),error:error=>errors.push(error.message),pending:async(_p,e,item,current,owns)=>{
      assert.ok(host.querySelector('[data-pending-send]'));if(messageOrigin){assert.equal(Object.hasOwn(item.snapshot,'reply_to'),false);assert.equal(item.sourceRef.id,'earlier-parent');assert.equal(host.querySelector('[data-pending-send]').parentElement,replies);assert.equal(later.nextElementSibling,host.querySelector('[data-pending-send]'));}assert.equal(item.snapshot.body,'**Exact retained A**');assert.equal(current(),true);
      return registry.close(p,{current:owns});
    }}};
  const sending=Reader.prototype.send.call(ui,false);
  if(localFailure){await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,0);assert.equal(registry.current,p);assert.equal(commands,0);assert.ok(errors.length);localFailure=false;await registry.persistLocal(editor);}
  else {await entered.promise;await new Promise(resolve=>setImmediate(resolve));assert.equal(closed,1,'Reader closes while the first server command is unresolved');assert.equal(registry.current,null);}
  const saved=await journal.own(editor.key),item=editor.submissions[0];assert.equal(saved.snapshot.submissions[0].snapshot.body,'**Exact retained A**');
  if(messageOrigin){assert.equal(saved.snapshot.submissions[0].sourceRef.id,'earlier-parent');assert.equal(Object.hasOwn(saved.snapshot.submissions[0].snapshot,'reply_to'),false);assert.equal(host.querySelector('[data-pending-send]').parentElement,replies);}
  assert.equal(saved.snapshot.uploadState.entries[0].owner.kind,'submission');assert.equal(saved.snapshot.uploadState.entries[0].owner.id,item.id);
  assert.ok(host.querySelector('[data-pending-send]'));network.resolve();await sending;
  if(outcome==='refused'){assert.equal(item.status,'refused');assert.equal(editor.draft.body,'**Exact retained A**');}
  else if(outcome==='unknown')assert.equal(item.status,'prepared');
  assert.equal(item.snapshot.attachments[0].id,'image-1');assert.equal(sent.filter(e=>e.kind==='message.send').length,outcome==='local failure'?0:1,'an unknown/refused result cannot create another send');
});
