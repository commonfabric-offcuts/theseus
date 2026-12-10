import test from 'node:test';
import assert from 'node:assert/strict';
import { ComposeBar } from '../web/compose-bar.mjs';
import { Editor, restoreEditor } from '../web/editor.mjs';
import { fixture } from './fixtures/reply_height_975.mjs';
for (const [wanted, visible] of [[30,false],[98,false],[99.5,true],[100,true],[220,true]]) test(`975 visibility at measured height ${wanted}`, () => {
  const f=fixture({wanted});f.bar.fit();assert.equal(f.root.hasAttribute('data-full-field'),visible);
  assert.equal(f.field.style.height,`${Math.min(wanted,100)}px`);
  assert.deepEqual(f.changes,['hold','restore']);assert.deepEqual([f.field.scrollTop,f.field.selectionStart,f.field.selectionEnd],[37,3,11]);
});
test('975 expanded field uses normal threshold and retains its height choice across shrink/growth',()=>{
  const f=fixture({wanted:140,tall:true});f.bar.fit();assert.equal(f.root.hasAttribute('data-full-field'),true);assert.equal(f.field.style.height,'140px');
  f.field.scrollHeight=28;f.bar.fit();assert.equal(f.root.hasAttribute('data-full-field'),false);assert.equal(f.root.hasAttribute('data-tall'),true);
  f.field.scrollHeight=218;f.bar.fit();assert.equal(f.root.hasAttribute('data-full-field'),true);assert.equal(f.field.style.height,'200px');
});
test('975 width/style changes use the current normal maximum rather than a cached cap',()=>{
  const f=fixture({wanted:70,tall:true,normal:100});f.bar.fit();assert.equal(f.root.hasAttribute('data-full-field'),false);
  f.setNormal(60);f.bar.fit();assert.equal(f.root.hasAttribute('data-full-field'),true);assert.equal(f.root.hasAttribute('data-tall'),true);
});
test('975 fixed-height line/wide Reader clears the full marker without adjusting scroll',()=>{
  const f=fixture({fit:'none'});f.attrs.add('data-full-field');f.bar.fit();assert.equal(f.root.hasAttribute('data-full-field'),false);assert.equal(f.field.style.height,'');assert.deepEqual(f.changes,[]);assert.equal(f.field.scrollTop,37);
});

test('975 width notifications coalesce outside resize delivery and disposal cancels pending fitting',()=>{
  const previous=globalThis.ResizeObserver,frames=new Map(),observed=[];let notify,serial=0,fits=0,disconnected=false;
  globalThis.ResizeObserver=class{constructor(fn){notify=fn;}observe(node){observed.push(node);}disconnect(){disconnected=true;}};
  try{
    const root={ownerDocument:{},dataset:{},querySelector:()=>null,addEventListener(){}},field={addEventListener(){}};
    const win={matchMedia:()=>({addEventListener(){},removeEventListener(){}}),addEventListener(){},removeEventListener(){},
      requestAnimationFrame:fn=>{frames.set(++serial,fn);return serial;},cancelAnimationFrame:id=>frames.delete(id)};
    const bar=new ComposeBar({root,field,panels:{},openers:{},win});bar.fit=()=>{fits++;};
    assert.deepEqual(observed,[root,field]);
    const resize=width=>notify([{target:field,contentRect:{width,height:30}}]);
    resize(400);resize(350);assert.equal(fits,0,'resize delivery never writes the observed field height');assert.equal(frames.size,1);
    for(const [id,fn] of frames){frames.delete(id);fn();}assert.equal(fits,1);
    resize(350);resize(0);assert.equal(frames.size,0,'height-only and hidden notifications do not refit');
    resize(300);assert.equal(frames.size,1);bar.dispose();assert.equal(frames.size,0);assert.equal(disconnected,true);
    resize(250);assert.equal(frames.size,0);assert.equal(fits,1,'disposed field never fits again');
  }finally{globalThis.ResizeObserver=previous;}
});

test('manual compact height survives late receipts and reload without fitting', () => {
  const previousObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { observe() {} };
  try {
    const values = new Map();
    const localStorage = {
      getItem: name => values.get(name) ?? null,
      setItem: (name, value) => values.set(name, value),
      removeItem: name => values.delete(name),
    };
    const openBar = editor => {
      const f = fixture({ wanted: 160 });
      const attributes = new Map([['aria-pressed', 'false']]);
      let pressHeight;
      const taller = {
        addEventListener: (_name, press) => { pressHeight = press; },
        setAttribute: (name, value) => attributes.set(name, value),
        getAttribute: name => attributes.get(name) ?? null,
        firstElementChild: {}, classList: { contains: () => false },
      };
      Object.assign(f.root, { ownerDocument: {}, dataset: {}, querySelector: () => null, addEventListener() {} });
      Object.assign(f.field, { value: editor.draft.body, addEventListener() {}, focus() {} });
      const win = Object.assign(f.bar.win, {
        localStorage, matchMedia: () => ({ addEventListener() {} }), addEventListener() {},
      });
      const bar = new ComposeBar({ root: f.root, field: f.field, panels: {}, openers: {}, taller, editor: () => editor, win });
      bar.state = 'writing';
      bar.fit();
      return { bar, field: f.field, tall: () => f.root.hasAttribute('data-tall'), pressHeight };
    };
    const context = { instanceId: 'here', actor: 'owner', kind: 'reply', sourceRef: { kind: 'topic', id: 'topic' }, topicId: 'topic' };
    const editor = new Editor(context, { id: 'draft', generation: 'original', revision: 1, body: 'First reply', reply_through: 10 });
    editor.beginPrepare({ prepareOperationId: 'prepare', sendOperationId: 'send', submissionId: 'submission' });
    editor.edit({ body: 'New writing while the prior reply prepares' });
    const original = openBar(editor);
    assert.equal(original.tall(), true);
    original.pressHeight();
    assert.equal(original.tall(), false);
    const beforeKeepingReceipt = editor.snapshot();

    assert.equal(editor.acceptPreparation({
      recorded: true, instance_id: 'here', operation_id: 'prepare', kind: 'submission.prepare', status: 'committed',
      result: { submission_id: 'submission', send_operation_id: 'send', seq: 11, draft_id: 'draft', draft_generation: 'original',
        draft_revision: 1, next_draft: { id: 'draft', generation: 'successor', revision: 2, reply_through: 11 } },
    }), true);
    assert.equal(editor.draft.generation, 'successor');
    const prepared = editor.snapshot();
    const restoredCompact = snapshot => {
      const restored = restoreEditor(context, snapshot.draft, snapshot);
      assert.equal(restored.draft.body, 'New writing while the prior reply prepares');
      const rendered = openBar(restored);
      assert.equal(rendered.tall(), false, 'reloading the same writing keeps its height on either side of the journal write');
      return { restored, ...rendered };
    };
    restoredCompact(prepared);
    restoredCompact(beforeKeepingReceipt);

    assert.equal(editor.acceptSend({
      recorded: true, instance_id: 'here', operation_id: 'send', kind: 'message.send', status: 'committed',
      result: { submission_id: 'submission', next_draft: { id: 'draft', generation: 'confirmed', revision: 3, reply_through: 11 } },
    }), true);
    assert.equal(editor.draft.generation, 'confirmed');
    restoredCompact(prepared);
    const { restored, bar, field, tall } = restoredCompact(editor.snapshot());
    const newDraft = new Editor(context, { id: 'draft', generation: 'another-reply', revision: 4, body: 'A separate reply' });
    assert.equal(openBar(newDraft).tall(), true, 'another draft does not inherit compact mode');
    restored.edit({ body: '' });
    field.value = '';
    bar.fit();
    restored.edit({ body: 'New words after clearing' });
    field.value = restored.draft.body;
    bar.fit();
    assert.equal(tall(), true, 'clearing the restored draft returns to automatic height');
  } finally { globalThis.ResizeObserver = previousObserver; }
});
