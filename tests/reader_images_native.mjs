import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, mkdtemp, copyFile, rm } from 'node:fs/promises';
import os from 'node:os';
import { createHash } from 'node:crypto';
export const imageInstrumentation = `(()=>{
  window.imagePuts=[];
  const bytes=(x,seen=new Set())=>{if(x instanceof Blob)return x.size;if(!x||typeof x!=='object'||seen.has(x))return 0;seen.add(x);return (x instanceof Map?[...x.keys(),...x.values()]:x instanceof Set?[...x]:Object.values(x)).reduce((n,v)=>n+bytes(v,seen),0)};
  const put=IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put=function(value,...rest){if(this.name==='editors')imagePuts.push({kind:value.kind,bytes:bytes(value),id:value.id});return put.call(this,value,...rest)};
  window.imageRows=()=>new Promise((resolve,reject)=>{const r=indexedDB.open('aim-next-pending');r.onerror=()=>reject(r.error);r.onsuccess=()=>{const d=r.result,t=d.transaction('editors');t.objectStore('editors').getAll().onsuccess=e=>resolve(e.target.result.map(v=>({...v,blob:v.blob?{size:v.blob.size}:undefined})));t.oncomplete=()=>d.close()}});
})()`;
// Presses Remove on the row of host's image `name` while an upload is held
// (its own, or the row `finishing` above it), keeps the press down while that
// upload is let go and its row repaints as it finishes, and releases it there
// (item 116). The press is aimed near Remove's top right corner, where a
// button replaced or moved down under the pointer is missed, or with
// aim: 'bottom' near its bottom right corner, which a button moved up leaves:
// the Reader keeps its footer in place, so a row that grows in the Reader
// moves everything above its bottom up. Where nothing changes height, Remove
// keeps its place through its own row's repaint (place: 'kept'). Where
// something does (place: 'moved': a row above grows in the inline composer,
// or in the Reader the row itself or one below it grows; 'either': it may
// or may not, by the width), Remove may be pushed from under the pointer,
// and the press is still Remove's. With touch, the press is a
// finger (the page has touch emulation on): the tap's mousedown, mouseup and
// click, which the browser sends once the finger lifts to whatever is then
// under the point it went down on, reach nothing in the page but that Remove,
// so nothing that slid under the finger takes focus or is pressed.
// With fail, the held upload fails instead of finishing. With from, focus is
// in that field before the press, as when a person pasted the image there or
// went back to typing. Returns where Remove was, and where focus is once the
// image is removed and whether it shows a focus ring there.
export async function holdRemoveThroughUpload(p, host, held, until, { name = 'screen.png', finishing = name, place: expected = 'kept', aim = 'top', touch = false, fail = false, from = null } = {}) {
  const rowOf = n => `[...document.querySelectorAll(${JSON.stringify(host + ' .image-choice')})].find(r=>r.firstElementChild.textContent.startsWith(${JSON.stringify(n + ' · ')}))`;
  const running = `JSON.parse(${rowOf(finishing)}?.dataset.view||'[]')[4]`;
  await until(() => p.evaluate(`${running}===true&&[...(${rowOf(name)}?.querySelectorAll('button')??[])].some(b=>b.textContent==='Remove'&&!b.disabled)`), 'an uploading image and the Remove to press');
  await p.evaluate(`[...${rowOf(name)}.querySelectorAll('button')].find(b=>b.textContent==='Remove').dataset.heldRemove=''`);
  if (!touch) await p.point('[data-held-remove]', 'move');
  if (from) assert.equal(await p.evaluate(`(()=>{const f=document.querySelector(${JSON.stringify(from)});f.focus();return document.activeElement===f})()`), true, `focus is in ${from} before the press`);
  const place = () => p.evaluate(`(()=>{const b=document.querySelector('[data-held-remove]');if(!b)return null;const r=b.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,words:b.parentElement.firstElementChild.textContent,removes:[...b.parentElement.querySelectorAll('button')].filter(x=>x.textContent==='Remove').length}})()`);
  // Near its top or bottom edge, across its middle: a strip's × is round, so its corners are not it.
  const before = await place(), x = before.x + before.width / 2, y = aim === 'bottom' ? before.y + before.height - 3 : before.y + 3;
  const over = () => p.evaluate(`document.elementFromPoint(${x},${y})===document.querySelector('[data-held-remove]')`);
  assert.equal(await over(), true, 'the press is aimed at Remove');
  await recordTap(p);
  if (touch) await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  else {
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  }
  p.intercept(null); await (fail ? p.fail(held) : p.release(held));
  await until(() => p.evaluate(`${running}===false`), 'the row repainted as its upload finished');
  const after = await place();
  assert.ok(after, 'the Remove held down is still in the row after it repainted');
  assert.equal(after.removes, 1, 'the row repainted with the Remove held down as its only Remove');
  const overAtRelease = await over();
  if (expected === 'moved') {
    assert.ok(Math.abs(after.y - before.y) > 3, `the row above moved Remove from under the press (${before.y} to ${after.y})`);
    assert.equal(overAtRelease, false, 'the press comes up over something else, so the browser\'s own click cannot press Remove');
  } else if (expected === 'kept') assert.deepEqual({ ...after, words: before.words }, before, `Remove kept its place under the pointer as the row went from "${before.words}" to "${after.words}"`);
  if (touch) await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  else await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await until(() => p.evaluate(`!${rowOf(name)}`), 'the held Remove removed the image');
  if (touch) assert.deepEqual(await tapReachedElsewhere(p, until), [], 'the tap\'s mousedown, mouseup and click reach nothing under the finger but the Remove it went down on');
  return { before, after, overAtRelease, ...await p.evaluate('({focus:document.activeElement?.id||document.activeElement?.tagName,ring:document.activeElement?.matches(":focus-visible")})') };
}
// What a tap's mousedown, mouseup and click reached in the page from here on:
// each one the browser sends (a trusted one) that the page did not stop, with
// what it went to ('pressed' for the button the press went down on, marked
// data-held-remove or data-held).
export const recordTap = p => p.evaluate(`(()=>{window.tapReached=[];if(!window.tapRecorded){window.tapRecorded=true;for(const t of ['mousedown','mouseup','click','mousemove'])document.addEventListener(t,e=>{if(e.isTrusted)tapReached.push(t==='mousemove'?(e.clientX===1&&e.clientY===1?'moved to the corner':null):[t,e.target.closest?.('[data-held-remove],[data-held]')?'pressed':e.target.id||e.target.tagName,(e.target.textContent||'').slice(0,20)])},true)}return true})()`);
// The browser sends a tap's mouse events after the finger lifts, ahead of any
// input that comes after it: a mouse moved to the page's corner afterwards
// arrives after them, so what reached the page before it is the whole tap.
export async function tapReached(p, until) {
  await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
  await until(() => p.evaluate(`tapReached.includes('moved to the corner')`), 'a mouse moved after the tap reached the page');
  return p.evaluate(`tapReached.slice(0,tapReached.indexOf('moved to the corner')).filter(Boolean)`);
}
// What of the tap reached anything but the button it went down on.
export const tapReachedElsewhere = async (p, until) => (await tapReached(p, until)).filter(([, target]) => target !== 'pressed');
// A copy of the fixture image under a name a person's file has: a long one,
// and the name macOS gives a screenshot. Their words wrap where screen.png's
// never do.
export const LONG_NAME = 'Whiteboard photo from the Tuesday planning session, take two.png';
export const SCREENSHOT_NAME = 'Screenshot 2026-11-07 at 2.31.45 PM.png';
export async function namedImages(root) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'aim-image-names-'));
  for (const name of [LONG_NAME, SCREENSHOT_NAME]) await copyFile(path.join(root, 'tests/fixtures/media/screen.png'), path.join(dir, name));
  return { file: name => path.join(dir, name), done: () => rm(dir, { recursive: true, force: true }) };
}
export async function imageChecks({ check: harnessCheck, page: harnessPage, until, root, facts, view, control, replace, field, shot, observations }) {
  // Every case owns its writing: the drafts an earlier case left (recovery
  // copies' text, retained attachments) are emptied before it starts, as a
  // send leaves them. Its browser storage is a fresh context (the harness).
  const check = (name, action) => harnessCheck(name, async () => { await control({ method: 'reset_drafts' }); await action(); });
  // Messages are newest first, so earlier cases' sends push a source below
  // the fold. Position the actual card before its native press.
  const page = async (...args) => {
    const p = await harnessPage(...args);
    if (p.open) { const open = p.open; p.open = async index => { await p.evaluate(`document.querySelector('#messages [data-id="${facts.sources[index].id}"]').scrollIntoView({block:'center'})`); await open(index); }; }
    return p;
  };
  // A closed tab's recovery lock is let go by the browser a moment after the
  // tab closes, so another tab can still find it held. A check that has
  // another tab review or take over a closed tab's writing waits on that lock
  // first, as a person who closed the tab finds it gone: closeWriter(a)
  // closes the tab and gives released(p, meanwhile), which waits in tab p for
  // the lock (taking it and letting it go at once) while meanwhile() runs.
  const closeWriter = async a => {
    const name = await a.evaluate(`(await navigator.locks.query()).held.map(lock=>lock.name).find(name=>name.startsWith('aim-next-recovery-writer:')&&name.includes(j.writerId))`);
    assert.ok(name, 'the writing tab holds its recovery lock');
    await a.close();
    return Object.assign(async (p, meanwhile = async () => {}) => {
      await Promise.all([p.evaluate(`navigator.locks.request(${JSON.stringify(name)},{mode:'exclusive'},()=>true)`), meanwhile()]);
    }, { lock: name });
  };
  // The narrow layout is applied by the Reader's media-query listener in the
  // next rendered frame. Until then its panes keep the wide columns, so wait
  // for the Reader's own layout before measuring a target. A Reader already
  // stacked has nothing for the listener to change.
  const narrow = async p => {
    await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await until(() => p.evaluate('matchMedia("(max-width: 760px)").matches && document.querySelector("#reader").dataset.layout === "stacked"'), 'Reader in its narrow layout');
  };
  const png = (await readFile(path.join(root, 'tests/fixtures/media/screen.png'))).toString('base64');
  // Page-owned clipboard payload only: never read/write the OS pasteboard or
  // dispatch Cmd+V. This proves the paste event boundary, not OS ingestion.
  const pasteImage = p => p.evaluate(`(()=>{
    const data=new DataTransfer();data.items.add(new File([Uint8Array.from(atob(${JSON.stringify(png)}),c=>c.charCodeAt(0))],'pasted.png',{type:'image/png'}));
    const event=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data});
    document.querySelector('#writing-body').dispatchEvent(event);return event.defaultPrevented;
  })()`);
  await check('images restoration preview cue opens exact full text and leaves short cards unchanged', async () => {
    const p = await page('preview-cue', null, true);
    const selector = `#messages [data-id="${facts.sources[0].id}"]`;
    assert.match(await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent`), /Open to read the rest/, 'long preview must expose the way to the full message');
    const original = await view('source', facts.sources[0]);
    await p.open(0);
    // Every word of it, as the Reader formats it (docs/topic-reading.md, "Formatted words"): a paragraph's trailing space is not drawn.
    assert.equal(await p.evaluate('document.querySelector("#source-body").textContent'), original.body.trimEnd());
    await replace(p, 'Short restoration message'); await p.key('Enter', 4);
    const sent = await until(() => p.calls.find(c => c.payload?.kind === 'message.send'), 'short message send');
    const receipt = await view('operation', { operation_id: sent.payload.operation_id });
    assert.equal(receipt.status, 'committed');
    await until(() => p.evaluate('!document.querySelector("#reader").open'), 'send returns to topic');
    // Sending invalidates the topic view itself. Wait for that render instead of
    // racing its scroll-anchor restoration with an unrelated Refresh click.
    const short = `#messages [data-id="${receipt.result.message_id}"]`;
    await until(() => p.box(short), 'short card appears');
    assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(short)}+' .message-preview').textContent`), 'Short restoration message');
    assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(short)}).textContent.includes('Open to read the rest')`), false);
    await shot(p, 'restoration-preview-cue'); assert.deepEqual(p.errors, []);
  });
  await check('images restoration paste event preserves source through delayed upload and sends exact bytes once', async () => {
    const p = await page('paste-event', null, true); await p.open(1);
    await replace(p, 'Writing beside a pasted image');
    p.intercept((_payload, event) => event.request.url.endsWith('/api/media/upload'));
    assert.equal(await pasteImage(p), true, 'image paste must be handled without native text insertion');
    const held = await until(() => p.held.find(x => x.event.request.url.endsWith('/api/media/upload')), 'delayed image confirmation');
    assert.equal(await field(p), 'Writing beside a pasted image');
    assert.equal(p.calls.filter(c => c.payload?.kind === 'message.send').length, 0, 'paste sends nothing');
    // Send is held while an image waits (dimmed with aria-disabled, docs/reader.md): a press says why.
    assert.equal(await p.evaluate('(b=>b.disabled||b.getAttribute("aria-disabled")==="true")(document.querySelector("#send-reply"))'), true, 'unconfirmed image cannot be omitted from Send');
    await p.point('#reader-close'); await until(() => p.evaluate('!document.querySelector("#reader").open'), 'close original source');
    await p.open(0); const other = await field(p);
    p.intercept(null); await p.release(held);
    await until(async () => (await view('editor_state', { source_ref: facts.sources[1], topic_id: 't1' })).draft?.attachments.length === 1, 'original draft receives ready attachment');
    assert.equal(await field(p), other, 'late upload cannot change the new source writing');
    assert.equal(await p.evaluate('document.querySelector("#writing-attachments").children.length'), 0, 'late upload cannot attach to the new source');
    await p.point('#reader-close'); await until(() => p.evaluate('!document.querySelector("#reader").open'), 'close second source');
    await p.open(1);
    await until(() => p.evaluate('document.querySelector("#writing-attachments").textContent.includes("Ready")'), 'original pasted image is ready');
    await p.point('#writing-body'); await p.key('e', 2); await p.key('Enter'); await p.send('Input.insertText', { text: 'Second line' });
    const expected = 'Writing beside a pasted image\nSecond line';
    assert.equal(await field(p), expected); await p.key('Enter', 12);
    const sent = await until(() => p.calls.find(c => c.payload?.kind === 'message.send'), 'native send after paste');
    const receipt = await view('operation', { operation_id: sent.payload.operation_id }); assert.equal(receipt.status, 'committed');
    const source = await view('source', { kind: 'message', id: receipt.result.message_id });
    assert.equal(source.body, expected); assert.equal(source.topic_id, 't1'); assert.equal(source.author, facts.actor);
    assert.equal(source.attachments.length, 1);
    assert.equal(source.attachments[0].sha256, createHash('sha256').update(Buffer.from(png, 'base64')).digest('hex'));
    assert.equal(p.calls.filter(c => c.payload?.kind === 'message.send').length, 1);
    await p.point('#reader-close'); await until(() => p.evaluate('!document.querySelector("#reader").open'), 'close sent reader');
    // The Notebook page at its revision, in the Reader (as it stands it opens in the composer, docs/decks.md).
    await p.send('Page.navigate', { url: `${facts.origin}/?topic=t1&page=fixture-notebook&revision=${(await view('memory_current', { item_id: 'fixture-notebook' })).source_ref.revision}` });
    await until(() => p.evaluate('document.body.dataset.ready === "true" && document.querySelector("#reader").open && document.querySelector("#reader-title").textContent === "Image Notebook"'), 'Notebook reader');
    await p.point('#writing-body'); assert.equal(await pasteImage(p), true);
    await until(() => p.evaluate('document.querySelector("#writing-attachments").textContent.includes("Ready")'), 'Notebook reply image ready');
    await until(async () => (await view('editor_state', { source_ref: { kind: 'memory', id: 'fixture-notebook', revision: 1 }, topic_id: 't1' })).draft?.attachments.length === 1, 'Notebook draft saves the ready attachment');
    const captures = p.calls.filter(c => c.payload?.kind === 'media.begin').length;
    await p.point('#toggle-note'); await replace(p, 'Private note'); assert.equal(await pasteImage(p), true);
    assert.match(await p.evaluate('document.querySelector("#reader-notice").textContent'), /private note/i);
    assert.equal(await field(p), 'Private note');
    assert.equal(p.calls.filter(c => c.payload?.kind === 'media.begin').length, captures, 'private-note paste cannot mutate the hidden reply');
    observations.push({ name: 'restoration paste boundary', injected: 'ClipboardEvent + DataTransfer + real File; no system clipboard access', native: 'focus, typing, source navigation and Send', untested: 'OS clipboard ingestion' });
    await shot(p, 'restoration-paste-note-boundary'); assert.deepEqual(p.errors, []);
  });
  await check('images restoration footer controls stay fixed through real typing and save confirmation', async () => {
    const p = await page('footer-stability', null, true); await p.open(1);
    for (const layout of ['stacked', 'wide', 'narrow']) {
      // Wide is an item in the Reader's ⋯ (docs/links.md).
      if (layout === 'wide') {
        await p.point('#reader-menu');
        await until(() => p.evaluate(`document.querySelector('.message-menu-list [role=menuitem]:last-child')?.textContent === 'Wide layout'`), "the Reader's menu offers Wide");
        await p.point('.message-menu-list [role=menuitem]:last-child');
        await until(() => p.evaluate(`document.querySelector('#reader').dataset.layout === 'wide'`), 'the Reader is wide');
      }
      if (layout === 'narrow') await narrow(p);
      await until(() => p.evaluate('document.getAnimations().filter(x=>x.effect?.getTiming().iterations!==Infinity).every(a=>a.playState!=="running")'), 'settled layout');
      p.intercept(payload => payload?.kind === 'draft.save');
      const previousHeld = p.held.length;
      await replace(p, `Footer stability ${layout}`);
      const held = await until(() => p.held.slice(previousHeld).find(x => x.payload?.kind === 'draft.save'), 'delayed save confirmation');
      // The saving sign: its words, and a mark drawn from the palette (a ring
      // while the save to Theseus is under way, the accent once it holds).
      const mark = () => p.evaluate('(s=>({text:s.textContent,state:s.dataset.save,fill:getComputedStyle(s,"::before").backgroundColor,ring:getComputedStyle(s,"::before").borderTopColor,width:getComputedStyle(s,"::before").width,accent:getComputedStyle(document.querySelector("#send-reply")).backgroundColor}))(document.querySelector("#save-state"))');
      await until(() => p.evaluate('document.querySelector("#save-state").textContent === "Saved on this device — saving to Theseus…"'), 'device-saved status');
      const saving = await mark();
      assert.equal(saving.state, 'saving'); assert.equal(saving.fill, 'rgba(0, 0, 0, 0)', 'a ring while the save is under way'); assert.notEqual(saving.ring, 'rgba(0, 0, 0, 0)');
      assert.notEqual(saving.width, '0px', 'the mark is drawn');
      const selectors = ['#plus-button', '#send-reply', '#writing-body'];
      const before = await Promise.all(selectors.map(s => p.box(s)));
      await shot(p, `restoration-footer-${layout}-pending`);
      p.intercept(null); await p.release(held);
      await until(() => p.evaluate('document.querySelector("#save-state").textContent === "Saved to Theseus"'), 'server-saved status');
      const saved = await mark();
      assert.equal(saved.state, 'saved'); assert.equal(saved.fill, saved.accent, 'the accent once Theseus holds the writing');
      const after = await Promise.all(selectors.map(s => p.box(s)));
      observations.push({ name: 'footer geometry', layout, before, after });
      for (let i = 0; i < selectors.length; i++) for (const axis of ['x', 'y', 'width', 'height']) {
        assert.ok(Math.abs(before[i][axis] - after[i][axis]) <= 1, `${layout}: ${selectors[i]} ${axis} must stay still across save status changes`);
      }
      for (const b of after) assert.ok(b.width > 0 && b.height > 0 && b.x >= 0 && b.y >= 0 && b.x + b.width <= b.viewportWidth && b.y + b.height <= b.viewportHeight, 'writing and controls remain visible');
      assert.equal(await field(p), `Footer stability ${layout}`);
      await shot(p, `restoration-footer-${layout}-saved`);
    }
    assert.equal(p.calls.filter(c => c.payload?.kind === 'message.send').length, 0, 'typing and save redraws cannot send');
    assert.deepEqual(p.errors, []);
  });
  await check('images restoration footer touch gap does nothing and deliberate Send works', async () => {
    const p = await page('footer-touch', null, true); await p.open(1);
    await narrow(p);
    await until(() => p.evaluate('document.getAnimations().filter(x=>x.effect?.getTiming().iterations!==Infinity).every(a=>a.playState!=="running")'), 'settled narrow reader');
    await replace(p, 'Footer touch narrow');
    await until(() => p.evaluate('document.querySelector("#save-state").textContent === "Saved to Theseus"'), 'touch fixture saved');
    // The field and Send, with the gap between them (docs/reader.md).
    const add = await p.box('#reader-composer .field-box'), send = await p.box('#send-reply');
    const touch = async (x, y) => {
      await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const gap = (add.x + add.width + send.x) / 2, y = send.y + send.height / 2;
    assert.ok(gap > add.x + add.width && gap < send.x, 'a real gap separates the actions');
    await p.send('Page.setInterceptFileChooserDialog', { enabled: true });
    const chooserCount = p.events.filter(e => e.method === 'Page.fileChooserOpened').length;
    await p.evaluate(`(()=>{window.footerContacts=[];for(const type of ['touchstart','pointerdown','click']) document.addEventListener(type,e=>footerContacts.push({type,target:e.target.id,x:e.clientX,y:e.clientY,touches:e.touches?[...e.touches].map(t=>({x:t.clientX,y:t.clientY})):null}),true)})()`);
    await touch(gap, y);
    const bodyAfterGap = await field(p);
    let gapReceipt = null, gapSource = null;
    if (bodyAfterGap !== 'Footer touch narrow') {
      const act = await until(() => p.calls.find(c => c.payload?.kind === 'message.send'), 'unexpected gap send receipt');
      gapReceipt = await view('operation', { operation_id: act.payload.operation_id });
      if (gapReceipt.status === 'committed') gapSource = await view('source', { kind: 'message', id: gapReceipt.result.message_id });
    }
    observations.push({ name: 'footer gap contact', add, send, gap, y, events: await p.evaluate('footerContacts'), sends: p.calls.filter(c => c.payload?.kind === 'message.send').length, gapReceipt, gapSource });
    assert.equal(bodyAfterGap, 'Footer touch narrow');
    assert.equal(p.calls.filter(c => c.payload?.kind === 'message.send').length, 0, 'touching the gap does not send');
    assert.equal(p.events.filter(e => e.method === 'Page.fileChooserOpened').length, chooserCount, 'touching the gap does not choose an image');
    await touch(add.x + add.width + 2, add.y + add.height / 2);
    assert.equal(await field(p), 'Footer touch narrow');
    assert.equal(p.calls.filter(c => c.payload?.kind === 'message.send').length, 0, 'a touch at the field\'s edge cannot send');
    // While an image is being chosen the footer says why Send waits, and at a
    // phone's width, under the Whisper/Tell/Ask row and a reply under review,
    // the writing pane scrolls to its Cancel as a person would.
    if (await p.evaluate('!document.querySelector("#cancel-image").hidden')) {
      await p.evaluate('document.querySelector("#cancel-image").scrollIntoView({block:"nearest"})');
      await p.point('#cancel-image');
    }
    await shot(p, 'restoration-footer-touch');
    const sendAfterEdge = await p.box('#send-reply');
    await touch(sendAfterEdge.x + sendAfterEdge.width / 2, sendAfterEdge.y + sendAfterEdge.height / 2);
    const sent = await until(() => p.calls.find(c => c.payload?.kind === 'message.send'), 'deliberate touch Send');
    const receipt = await view('operation', { operation_id: sent.payload.operation_id }); assert.equal(receipt.status, 'committed');
    const source = await view('source', { kind: 'message', id: receipt.result.message_id });
    assert.equal(source.body, 'Footer touch narrow'); assert.equal(source.topic_id, 't1');
    assert.equal(p.calls.filter(c => c.payload?.kind === 'message.send').length, 1);
    observations.push({ name: 'narrow touch boundaries', gapNoAction: true, deliberateSend: receipt.result.message_id });
    assert.deepEqual(p.errors, []);
  });
  const model = async (p, actual = false) => p.evaluate(`(async()=>{
    const {Api}=await import('/api.mjs'), {EditorRegistry}=await import('/app-session.mjs');
    window.api=new Api(${JSON.stringify(facts.token)});window.boot=await api.bootstrap();
    window.r=new EditorRegistry({api,bootstrap:boot,journal:j,saveDelayMs:30000,maxSaveDelayMs:60000});
    window.e=${actual ? ` (await r.open(${JSON.stringify(facts.sources[1])},{topicId:'t1'})).editors.reply` : `await r.register(context,{id:'capture-model',revision:0,generation:'g'})`};
    window.u=r.sessionFor(e).uploads;window.file=new File([Uint8Array.from(atob(${JSON.stringify(png)}),c=>c.charCodeAt(0))],'retained.png',{type:'image/png'});
  })()`);
  await check('images X1 passive canonical refs remain visible and allow ordinary IDB recovery', async () => {
    const a = await page('passive-ref-writer'); await model(a, true);
    await a.evaluate("(async()=>{e.edit({body:'Canonical image draft'});await u.add(file);await r.flush(e);await r.cleanup.own(r.sessionFor(e));r.cancelSave(e)})()");
    const remote = await view('editor_state', {source_ref:facts.sources[1],topic_id:'t1'});
    assert.equal(remote.draft.attachments.length, 1);
    // Keep an ordinary text-only manifest (format 1) through the real journal.
    await a.evaluate("(async()=>{const {Editor}=await import('/editor.mjs');const other=new Editor(e.context,e.draft);other.edit({body:'Recovered ordinary writing'});await j.save(other.snapshot());r.dispose()})()");
    await a.close();
    const b = await page('passive-ref-reader', null, true); await b.open(1);
    assert.match(await b.evaluate('document.querySelector("#writing-attachments").textContent'), /retained.png.*Ready/);
    assert.equal(await b.evaluate('[...document.querySelectorAll("#writing-attachments button")].some(b=>b.textContent==="Remove")'), true);
    const rows = await b.evaluate('imageRows()');
    assert.equal(rows.filter(row => row.active === 1 && row.editorKey?.includes('"reply"')).length, 1, 'passive reading creates no new adoption target');
    await b.point('#review-versions');
    await until(() => b.evaluate('[...document.querySelectorAll("#review-content button")].some(b=>b.textContent==="Recover this version")'), 'ordinary copy action');
    await b.evaluate('[...document.querySelectorAll("#review-content button")].find(b=>b.textContent==="Recover this version").id="ordinary-recover"');
    assert.equal(await b.evaluate('document.querySelector("#ordinary-recover").disabled'), false);
    await b.point('#ordinary-recover');
    await until(() => b.evaluate('!document.querySelector("#version-review").open'), 'actual IDB adoption commits');
    assert.equal(await field(b), 'Recovered ordinary writing');
    await shot(b, 'passive-canonical-adoption'); await b.close();
  });
  await check('images X2 two tabs can keep current writing without publishing refused A', async () => {
    const a = await page('refused-a-writer'); await model(a, true);
    await a.evaluate("(async()=>{e.edit({body:'Frozen A never publish'});await u.add(file);await r.flush(e);await r.cleanup.own(r.sessionFor(e));r.cancelSave(e)})()");
    const b = await page('current-b-reader', null, true); await b.open(1);
    // Hold the typing deadline, not the server slot: the explicit Send still
    // performs its real save. This pins discovery before B autosaves over A.
    await b.evaluate('(()=>{const timer=window.setTimeout;window.setTimeout=(fn,ms,...args)=>timer(fn,ms===450?30000:ms===2000?60000:ms,...args)})()');
    await until(() => b.evaluate('!document.querySelector("#previous-message").disabled'), 'neighbor reads complete');
    const refused = await a.evaluate("(async()=>{const command=api.command.bind(api);api.command=envelope=>command(envelope.kind==='submission.prepare'?{...envelope,args:{...envelope.args,body:'different echoed body'}}:envelope);const foreground=r.cleanup.foreground();try{const item=await r.send(e,{stay:true});r.cancelSave(e);return item}finally{foreground.release()}})()");
    assert.equal(refused.status, 'refused'); assert.equal(refused.receipt.recorded, true);
    assert.equal(refused.receipt.error.code, 'REVISION_CONFLICT');
    // A's lock outlives A: a third tab, asking for it before A closes, holds it
    // from A's close until B has asked for it too, as the browser's late
    // release of a closed tab's lock does (a release check found it held).
    const name = await a.evaluate(`(await navigator.locks.query()).held.map(lock=>lock.name).find(name=>name.startsWith('aim-next-recovery-writer:')&&name.includes(j.writerId))`);
    const lingering = await page('lingering-a-lock');
    await lingering.evaluate(`(()=>{window.granted=new Promise(held=>navigator.locks.request(${JSON.stringify(name)},{mode:'exclusive'},()=>{held();return new Promise(go=>{window.letGo=go})}))})()`);
    const released = await closeWriter(a);
    assert.equal(released.lock, name);
    await replace(b, 'Current B goes alone');
    await released(b, () => lingering.evaluate('(async()=>{await granted;letGo()})()'));
    await b.point('#review-versions');
    await until(() => b.evaluate('[...document.querySelectorAll("#review-content button")].some(b=>b.textContent==="Keep current writing")'), 'explicit keep-current choice');
    assert.equal(await b.evaluate('(b=>b.disabled||b.getAttribute("aria-disabled")==="true")(document.querySelector("#send-reply"))'), true);
    await b.evaluate('[...document.querySelectorAll("#review-content button")].find(b=>b.textContent==="Keep current writing").id="keep-current-refusal"');
    await b.point('#keep-current-refusal');
    await until(() => b.evaluate('document.querySelector("#review-status").textContent.includes("Current writing kept")'), 'keep-current inspection committed');
    await b.point('#review-close');
    assert.equal(await field(b), 'Current B goes alone');
    assert.equal(await b.evaluate('(b=>b.disabled||b.getAttribute("aria-disabled")==="true")(document.querySelector("#send-reply"))'), false);
    await b.point('#writing-body'); await b.key('Enter', 12);
    const sent = await until(() => b.calls.find(c=>c.payload?.kind==='message.send'), 'current B sent');
    const receipt = await view('operation',{operation_id:sent.payload.operation_id}); assert.equal(receipt.status,'committed');
    const source = await view('source',{kind:'message',id:receipt.result.message_id}); assert.equal(source.body,'Current B goes alone');
    const neverSent = await view('operation',{operation_id:refused.sendOperationId}); assert.equal(neverSent.recorded,false);
    assert.ok((await b.evaluate('imageRows()')).some(row=>row.snapshot?.submissions.some(item=>item.id===refused.id && item.status==='refused')), 'old refused snapshot stays recoverable');
    observations.push({name:'X2 schedule', setup:'real Store refusal via mismatching echoed body; own cleanup reserved during refusal; B autosave timer held to pin exact A revision', interaction:'native typing, Review versions, Keep current writing, Cmd-Shift-Return'});
    await shot(b, 'current-writing-sent'); await b.close(); await lingering.close();
  });
  await check('images X4 mid-read reload keeps unknown remote and explicit Review Retry', async () => {
    const a = await page('unknown-remote-writer'); await model(a, true);
    await a.evaluate("(async()=>{e.edit({body:'Refused A image reply'});await u.add(file);await r.flush(e);await r.cleanup.own(r.sessionFor(e));r.cancelSave(e);window.foreground=r.cleanup.foreground();const command=api.command.bind(api),view=api.view.bind(api);api.command=envelope=>command(envelope.kind==='submission.prepare'?{...envelope,args:{...envelope.args,body:'different echoed body'}}:envelope);api.view=(name,args)=>name==='editor_state'?(window.conflictReadStarted=true,new Promise(()=>{})):view(name,args);window.sending=r.send(e,{stay:true});e.edit({body:'Current B survives reload'})})()");
    await until(() => a.evaluate('window.conflictReadStarted===true'), 'conflict read held after refusal');
    const stored = await a.evaluate('(await j.own(e.key)).snapshot');
    assert.equal(stored.conflict.attempted.body, 'Current B survives reload');
    assert.equal(Object.hasOwn(stored.conflict, 'remote'), false);
    const released = await closeWriter(a);
    const b = await page('unknown-remote-reader', null, true); await b.open(1); await released(b); await b.point('#review-versions');
    await until(() => b.evaluate('[...document.querySelectorAll("#review-content button")].some(b=>b.textContent==="Recover this version")'), 'unknown copy recovery');
    await b.evaluate('[...document.querySelectorAll("#review-content button")].find(b=>b.textContent==="Recover this version").id="unknown-recover"');
    await b.point('#unknown-recover'); await until(() => b.evaluate('!document.querySelector("#version-review").open'), 'unknown comparison restored');
    assert.equal(await field(b), 'Current B survives reload');
    assert.equal(await b.evaluate('(b=>b.disabled||b.getAttribute("aria-disabled")==="true")(document.querySelector("#send-reply"))'), true);
    b.intercept(payload => payload?.name==='editor_state');
    await b.point('#review-versions'); const held = await until(() => b.held[0], 'unknown remote reread');
    await b.send('Fetch.fulfillRequest', {requestId:held.event.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify({error:{code:'SERVER_BUSY',message:'Typed busy read'}})).toString('base64')});
    await until(() => b.evaluate('!document.querySelector("#review-retry").hidden'), 'unknown read finished with Retry');
    assert.equal(await b.evaluate('document.querySelector("#review-content").textContent.includes("Saved version unavailable")'), true, 'unknown must not be painted as confirmed none');
    assert.equal(await b.evaluate('document.querySelector("#review-content").textContent.includes("No saved version here")'), false);
    await shot(b, 'unknown-remote-comparison'); b.intercept(null); await b.point('#review-retry');
    await until(() => b.evaluate('document.querySelector("#review-content").textContent.includes("Refused A image reply")'), 'explicit retry reads saved remote');
    assert.equal(await field(b), 'Current B survives reload');
    assert.equal(await b.evaluate('(b=>b.disabled||b.getAttribute("aria-disabled")==="true")(document.querySelector("#send-reply"))'), true);
    assert.equal(b.calls.filter(c=>c.payload?.kind==='message.send').length,0);
    observations.push({name:'X4 interruption', setup:'real recorded refusal; close owning tab mid read after durable block; typed HTTP200 error injected only for explicit Review', proof:'native recovery and Retry preserve B; Send stays blocked; no publication'});
    await b.close();
  });
  await check('images X3 advisory recovery keeps current typing and saved writing readable', async () => {
    const a = await page('editable-writer'); await model(a, true);
    await a.evaluate("(async()=>{e.edit({body:'Saved writing stays intact'});await r.flush(e);await u.add(file,{start:false});r.cancelSave(e)})()");
    const released = await closeWriter(a);
    const b = await page('editable-reader', null, true); await b.open(1); await released(b);
    assert.equal(await b.evaluate('document.querySelector("#writing-body").readOnly'), false);
    const original = await field(b);
    await replace(b, 'Current native typing stays editable');
    assert.equal(await field(b), 'Current native typing stays editable');
    await b.evaluate('(()=>{const f=document.querySelector("#writing-body");f.setRangeText("Current fallback typing",0,f.value.length,"end");f.dispatchEvent(new Event("input",{bubbles:true}))})()');
    assert.equal(await field(b), 'Current fallback typing', 'the actual fallback input admits current writing');
    await b.point('#review-versions');
    await until(() => b.evaluate('[...document.querySelectorAll("#review-content button")].some(b=>b.textContent==="Recover this version")'), 'readable recovery choice after typing');
    assert.ok(await b.evaluate(`document.querySelector('#review-content').textContent.includes(${JSON.stringify(original)})`), 'the saved copy stays readable for manual copying');
    assert.equal(await b.evaluate('[...document.querySelectorAll("#review-content button")].find(b=>b.textContent==="Recover this version").disabled'), true, 'typing prevents replacing the current writing');
    assert.ok((await b.evaluate('imageRows()')).some(row=>row.snapshot?.draft.body===original), 'the alternate text remains retained');
    observations.push({name:'X3 advisory input boundary', native:'actual keyboard replacement', injected:'setRangeText plus input tests fallback admission; no native gesture claim for injection'});
    await shot(b, 'editable-recovery'); await b.close();
  });
  await check('images keyboard chooser file assignment and exact send retain the Reader', async () => {
    const p = await page('images-main', null, true); await p.open(1);
    // Add image is in +, beside the field: Shift-Tab to +, and Return opens it on Add image.
    await p.point('#writing-body');
    for (let i = 0; i < 12 && await p.evaluate('document.activeElement.id') !== 'plus-button'; i++) await p.key('Tab', 8);
    assert.equal(await p.evaluate('document.activeElement.id'), 'plus-button');
    await p.key('Enter');
    await until(() => p.evaluate('document.activeElement.id === "choose-image"'), '+ opens on Add image');
    await p.send('Page.setInterceptFileChooserDialog', { enabled: true });
    await p.key('Enter');
    const chooser = await until(() => p.events.find(e => e.method === 'Page.fileChooserOpened'), 'native file chooser activation');
    // Interception proves browser assignment, not the OS dismiss gesture.
    await p.send('DOM.setFileInputFiles', { backendNodeId: chooser.params.backendNodeId, files: [path.join(root, 'tests/fixtures/media/screen.png')] });
    await until(() => p.evaluate('document.querySelector("#writing-attachments .image-choice span")?.textContent === "screen.png · Ready"'), 'ready image chip names its file');
    const captured = await p.evaluate('imagePuts');
    assert.equal(captured.filter(x => x.bytes > 0).length, 1);
    assert.ok(captured.every(x => !x.bytes || x.kind === 'upload-bytes-v1'));
    await p.point('#source-body span:first-child'); await p.key('Enter');
    assert.match(await field(p), /^> Source 1 exact passage/); await p.key('z', 4); assert.equal(await field(p), '', 'native quote Undo remains intact');
    await replace(p, 'Reply with the selected image');
    await p.key('Enter'); await p.send('Input.insertText', { text: 'second line' });
    assert.equal(await field(p), 'Reply with the selected image\nsecond line');
    await p.point('#toggle-note'); await replace(p, 'Private note keeps its own writing');
    assert.equal(await p.evaluate('document.querySelector("#choose-image").hidden'), true);
    await p.point('#toggle-note'); assert.equal(await field(p), 'Reply with the selected image\nsecond line');
    assert.ok((await p.evaluate('document.querySelector("#writing-attachments").textContent')).includes('screen.png'));
    await p.point('#choose-image'); await until(() => p.evaluate('!document.querySelector("#cancel-image").hidden'), 'visible picker release');
    await p.point('#cancel-image'); assert.equal(await p.evaluate('document.querySelector("#cancel-image").hidden'), true);
    observations.push({ name: 'picker dismissal', evidence: 'Visible Cancel image selection clicked natively. OS picker dismissal remains unproved.' });
    await p.point('#reader-close');
    await until(() => p.evaluate('!document.querySelector("#reader").open'), 'reader fully closed before reopening');
    await p.open(1);
    assert.equal(await field(p), 'Reply with the selected image\nsecond line');
    await shot(p, 'image-ready'); await p.point('#writing-body'); await p.key('Enter', 12);
    const sent = await until(() => p.calls.find(c => c.payload?.kind === 'message.send'), 'actual image reply send');
    const receipt = await view('operation', { operation_id: sent.payload.operation_id }); assert.equal(receipt.status, 'committed');
    const source = await view('source', { kind: 'message', id: receipt.result.message_id });
    assert.equal(source.body, 'Reply with the selected image\nsecond line'); assert.equal(source.attachments.length, 1);
    assert.equal(source.attachments[0].name, 'screen.png');
    assert.ok((await p.evaluate('imagePuts')).every(x => !x.bytes || x.kind === 'upload-bytes-v1'));
    await until(async () => !(await p.evaluate('imageRows()')).some(r => r.kind === 'upload-bytes-v1'), 'actual byte-row retirement');
    await p.point('#reader-close'); await until(() => p.evaluate('!document.querySelector("#reader").open'), 'sent reader closes');
    // The committed send refreshes the list; wait for it before positioning the
    // real card. Refresh is not this check's action and may be offscreen.
    const sentCard = '#messages [data-id="' + receipt.result.message_id + '"]';
    await until(() => p.box(sentCard), 'sent message is discoverable');
    await p.evaluate(`document.querySelector(${JSON.stringify(sentCard)}).scrollIntoView({block:'center'})`);
    await p.point(sentCard);
    await until(() => p.evaluate('document.querySelector("#reader").open && document.querySelector("#source-body .reader-picture img")?.naturalWidth > 0'), 'sent image rendered inside the message');
    const picture = await p.evaluate(`(() => {
      const body = document.querySelector('#source-body'), image = body.querySelector('.reader-picture img');
      const open = body.querySelector('.reader-picture-open'), style = getComputedStyle(body);
      const width = body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return { width, image: image.getBoundingClientRect().toJSON(), open: open.getBoundingClientRect().toJSON(),
        words: body.querySelector('[data-start]').getBoundingClientRect().toJSON(), label: open.textContent };
    })()`);
    assert.ok(Math.abs(picture.width - picture.image.width) < 2, 'image fills the message width');
    assert.ok(picture.words.bottom <= picture.image.top && picture.image.bottom <= picture.open.top,
      'image and new-tab control follow the words in the scrolling message');
    assert.equal(picture.label, 'Open in new tab');
    await shot(p, 'image-opened');
    assert.deepEqual(p.errors, []);
  });
  await check('images close pressed while an image is being chosen keeps the Reader open and says why', async () => {
    // Its own browser context, and no writing saved to the shared fixture, so
    // later cases on the same source see nothing of it.
    const p = await page('images-close-refused', null, true); await p.open(1);
    const writing = await field(p);
    await p.send('Page.setInterceptFileChooserDialog', { enabled: true });
    await p.point('#choose-image'); await until(() => p.evaluate('!document.querySelector("#cancel-image").hidden'), 'image selection reserved');
    await until(() => p.events.find(e => e.method === 'Page.fileChooserOpened'), 'native file chooser activation');
    assert.deepEqual(await p.evaluate("({hidden:document.querySelector('#reader-notice').hidden,text:document.querySelector('#reader-notice').textContent})"), { hidden: true, text: '' });
    await p.point('#reader-close');
    await until(() => p.evaluate('document.querySelector("#reader-notice").textContent === "Keep this page open until the selected image is saved or removed."'), 'the refused close says why');
    assert.equal(await p.evaluate('document.querySelector("#reader").open'), true, 'the Reader stays open');
    assert.equal(await field(p), writing);
    await p.point('#cancel-image');
    await p.point('#reader-close'); await until(() => p.evaluate('!document.querySelector("#reader").open'), 'close once the selection is released');
    assert.deepEqual(p.errors, []);
  });
  for (const failure of ['abort', 'quota']) {
    await check(`images atomic capture ${failure} preserves text and never dispatches bytes`, async () => {
      const p = await page('image-' + failure);
      await p.evaluate(imageInstrumentation);
      await p.evaluate(`(async()=>{
        const {Api}=await import('/api.mjs'), {EditorRegistry}=await import('/app-session.mjs');
        window.api=new Api(${JSON.stringify(facts.token)});window.boot=await api.bootstrap();
        window.r=new EditorRegistry({api,bootstrap:boot,journal:j,saveDelayMs:30000,maxSaveDelayMs:60000});
        window.e=await r.register(context,{id:'capture-${failure}',revision:0,generation:'g'});
        window.u=r.sessionFor(e).uploads;e.edit({body:'Protected before image'});await r.edited(e);
        window.captureDispatches=[];
        for(const method of ['command','upload']){const original=api[method].bind(api);api[method]=(...args)=>{captureDispatches.push(method);return original(...args)}}
      })()`);
      if (failure === 'abort') await p.evaluate(`(()=>{const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,...rest){const result=put.call(this,value,...rest);if(value.snapshot?.uploadState?.entries.some(e=>e.bytes_ref))this.transaction.abort();return result}})()`);
      else {
        const usage = await p.send('Storage.getUsageAndQuota', { origin: facts.origin });
        await p.send('Storage.overrideQuotaForOrigin', { origin: facts.origin, quotaSize: usage.usage + 65536 });
        await p.evaluate('r.cancelSave(e)');
        // Chromium BucketContext caches space allowances for 30 seconds.
        // Override readback alone is not evidence that a write consults it.
        await new Promise(resolve => setTimeout(resolve, 31000));
      }
      const actual = await p.evaluate(`(async()=>{const bytes=new Uint8Array(8*1024*1024);for(let i=0;i<bytes.length;i+=65536)crypto.getRandomValues(bytes.subarray(i,i+65536));try{window.selection=await u.add(new File([bytes],'quota.png',{type:'image/png'}),{start:${failure === 'abort'}})}catch(error){window.captureError=error.message;window.selection=u.current().at(-1).selection_id}return u.status(selection)})()`);
      observations.push({name:'quota observation '+failure,actual,estimate:await p.evaluate('navigator.storage.estimate()'),usage:await p.send('Storage.getUsageAndQuota',{origin:facts.origin})});
      assert.match(actual, /not saved/i);
      assert.deepEqual(await p.evaluate('captureDispatches'), [], 'failed capture dispatches neither command nor bytes');
      let rows = await p.evaluate('imageRows()');
      assert.equal(rows.filter(row => row.kind === 'upload-bytes-v1' && row.editorKey.includes('journal-image-' + failure)).length, 0, 'actual store enumeration detects orphan byte rows');
      if (failure === 'quota') await p.send('Storage.overrideQuotaForOrigin', { origin: facts.origin });
      await p.evaluate(`(async()=>{e.edit({body:'Newest text after byte refusal'});await r.edited(e)})()`);
      assert.equal(await p.evaluate('(await j.own(e.key)).snapshot.draft.body'), 'Newest text after byte refusal');
      const before = await p.evaluate('imagePuts.filter(x=>x.bytes).length');
      await p.evaluate('u.remove(selection)');
      assert.equal(await p.evaluate('imagePuts.filter(x=>x.bytes).length'), before, 'Remove never retries failed bytes');
      assert.ok((await p.evaluate('imagePuts')).every(x => !x.bytes || x.kind === 'upload-bytes-v1'));
      if (failure === 'quota') await p.send('Storage.overrideQuotaForOrigin', { origin: facts.origin });
      await p.evaluate('(()=>{r.dispose();j.close()})()');
      observations.push({ name: 'capture ' + failure, actual, bytePutAttempts: before, scope: 'real IDB transaction/controller; not a native file selection claim' });
    });
  }

  await check('images lost publication reload and repeated adoption retain one byte owner', async () => {
    const a = await page('images-reload-a', null, true); await a.open(0);
    await replace(a, 'Saved text with an image still being confirmed');
    await until(async () => (await view('editor_state', { source_ref: facts.sources[0], topic_id: 't1' })).draft?.body === 'Saved text with an image still being confirmed', 'acknowledged text control');
    a.intercept((_payload, event) => event.request.url.endsWith('/api/media/upload'));
    await a.send('Page.setInterceptFileChooserDialog', { enabled: true }); await a.point('#choose-image');
    const chooser = await until(() => a.events.find(e => e.method === 'Page.fileChooserOpened'), 'reload file chooser');
    await a.send('DOM.setFileInputFiles', { backendNodeId: chooser.params.backendNodeId, files: [path.join(root, 'tests/fixtures/media/screen.png')] });
    await until(() => a.held.find(e => e.event.request.url.endsWith('/api/media/upload')), 'held real publication response');
    const rowsA = await a.evaluate('imageRows()');
    const ownerA = rowsA.find(row => row.active === 1 && row.snapshot?.context.kind === 'reply' && row.snapshot.sourceRef.id === facts.sources[0].id);
    const byte = rowsA.find(row => row.kind === 'upload-bytes-v1' && row.id === ownerA?.snapshot.uploadState?.entries.find(e => e.selected)?.bytes_ref);
    assert.ok(byte); await a.close();
    let previous;
    for (const suffix of ['b','c']) {
      const p = await page('images-reload-' + suffix, null, true); await p.open(0);
      assert.equal(await p.evaluate('document.querySelector("#writing-body").readOnly'), false);
      assert.equal(await p.evaluate('(b=>b.disabled||b.getAttribute("aria-disabled")==='+'"true")(document.querySelector("#send-reply"))'), false, 'unadopted saved images do not block current Send');
      assert.equal(await field(p), 'Saved text with an image still being confirmed');
      await p.point('#toggle-note'); await p.point('#toggle-note');
      await p.point('#review-versions');
      await until(() => p.evaluate('[...document.querySelectorAll("#review-content button")].some(b=>b.textContent==="Recover this version"&&!b.disabled)'), 'recover remains reachable after note toggle');
      await p.evaluate('[...document.querySelectorAll("#review-content button")].find(b=>b.textContent==="Recover this version"&&!b.disabled).dataset.imageRecover=""');
      await p.point('[data-image-recover]');
      await until(() => p.evaluate('!document.querySelector("#version-review").open'), 'image copy adopted');
      const rows = await p.evaluate('imageRows()');
      assert.equal(rows.filter(r => r.kind === 'upload-bytes-v1' && r.id === byte.id).length, 1);
      assert.equal(rows.filter(r => r.snapshot?.uploadState?.entries.some(e => e.bytes_ref === byte.id)).length, 1, 'superseded history owns no byte pointer');
      assert.equal((await p.evaluate('imagePuts')).filter(x => x.bytes).length, 0, 'adoption never re-puts bytes');
      if (suffix === 'b') await p.close(); else previous = p;
    }
    const p = previous;
    const checkIndex = await p.evaluate('[...document.querySelectorAll("#writing-attachments button")].findIndex(b=>b.textContent==="Check confirmation")');
    assert.ok(checkIndex >= 0);
    const before = p.calls.length;
    await p.point(`#writing-attachments button:nth-of-type(${checkIndex + 1})`);
    await until(() => p.evaluate('document.querySelector("#writing-attachments").textContent.includes("Ready")'), 'original ready response recovered');
    assert.ok(p.calls.slice(before).every(c => !c.url.endsWith('/api/command') && !c.url.endsWith('/api/media/upload')));
    await p.point('#writing-body'); await p.key('Enter', 12);
    const sent = await until(() => p.calls.find(c => c.payload?.kind === 'message.send'), 'recovered image sent');
    const receipt = await view('operation', { operation_id: sent.payload.operation_id });
    const source = await view('source', { kind: 'message', id: receipt.result.message_id }); assert.equal(source.attachments.length, 1);
    await until(async () => !(await p.evaluate('imageRows()')).some(r => r.kind === 'upload-bytes-v1' && r.id === byte.id), 'adopted byte row retires after exact send');
    await shot(p, 'image-recovered'); assert.deepEqual(p.errors, []);
  });

  for (const branch of ['own', 'abandoned']) await check(`images ${branch} metadata deletion refuses an owned byte pointer`, async () => {
    const a = await page('image-delete-' + branch); await model(a);
    await a.evaluate('u.add(file,{start:false})');
    const owner = await a.evaluate('j.own(e.key)'), bytesId = owner.snapshot.uploadState.entries[0].bytes_ref;
    if (branch === 'own') {
      assert.equal(await a.evaluate(`j.removeExact(e.key,${JSON.stringify(owner.stamp)})`), false);
      assert.ok(await a.evaluate(`readRow(${JSON.stringify(owner.id)})`));
      assert.ok(await a.evaluate(`readRow(${JSON.stringify(bytesId)})`));
      await a.evaluate('r.dispose()');
    } else {
      await a.close(); const b = await page('image-delete-' + branch);
      assert.equal(await b.evaluate(`j.retireAcknowledged(editor.key,${JSON.stringify(owner)},async()=>true)`), false);
      assert.ok(await b.evaluate(`readRow(${JSON.stringify(owner.id)})`));
      assert.ok(await b.evaluate(`readRow(${JSON.stringify(bytesId)})`));
    }
  });

  await check('images canonical copy validates before paint and retires on explicit review without adoption', async () => {
    const a = await page('image-abandoned-ready-a'); await a.evaluate(imageInstrumentation); await model(a, true);
    await a.evaluate(`(()=>{r.cleanup.own=async()=>false;r.cleanup.request=()=>{};})()`);
    await a.evaluate(`(async()=>{e.edit({body:'Canonical image copy'});await u.add(file);await r.flush(e)})()`);
    const row = await a.evaluate('j.own(e.key)'), bytesId = row.snapshot.uploadState.entries[0].bytes_ref;
    assert.ok(bytesId); assert.ok(await a.evaluate(`readRow(${JSON.stringify(bytesId)})`));
    const released = await closeWriter(a);
    const b = await page('image-abandoned-ready-b'); await b.evaluate(imageInstrumentation); await model(b, true);
    // Initial registration validates each retained media ref before paint;
    // explicit review still owns retirement of the abandoned journal row.
    assert.equal(await b.evaluate('e.recoveryDiscovery'), true);
    assert.equal(await b.evaluate('u.current().length'), 1, 'canonical ref is represented before retirement clears discovery');
    assert.equal(await b.evaluate('u.pending()'), false, 'initial retained-media validation has completed');
    await released(b); await b.evaluate('r.recoveryCandidates(e)');
    assert.equal(await b.evaluate(`readRow(${JSON.stringify(row.id)})`), null);
    assert.equal(await b.evaluate(`readRow(${JSON.stringify(bytesId)})`), null);
    assert.equal(await b.evaluate('e.recoveryDiscovery'), false);
    assert.equal(await b.evaluate('imagePuts.filter(x=>x.bytes).length'), 0, 'retirement/import never copies the old bytes');
    assert.equal(await b.evaluate('e.draft.body'), 'Canonical image copy');
    assert.equal(await b.evaluate('e.draft.attachments.length'), 1);
    assert.equal(await b.evaluate('u.current()[0].ready_descriptor.media_id === e.draft.attachments[0].id'), true);
    assert.equal(await b.evaluate('u.pending()'), false);
    assert.equal(await b.evaluate('(await j.own(e.key)) ?? null'), null, 'retirement validation creates no passive journal target');
    await b.evaluate('r.dispose()');
  });

  await check('images adoption final transaction rejects a replaced registered session', async () => {
    const a = await page('image-adopt-inner-a'); await model(a, true); await a.evaluate('u.add(file,{start:false})');
    const original = await a.evaluate('j.own(e.key)'); const released = await closeWriter(a);
    const b = await page('image-adopt-inner-b'); await model(b, true); await released(b);
    await b.evaluate(`(()=>{
      window.guardHit=false;const get=IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get=function(key){const request=get.call(this,key);
        if(this.name==='editors'&&this.transaction.mode==='readwrite'&&key===j.id(e.key))request.addEventListener('success',()=>{window.guardHit=true;r.sessions.delete(e.key)},{once:true});
        return request;
      };
    })()`);
    const answer = await b.evaluate(`(async()=>{try{await r.adoptCandidate(e,${JSON.stringify(original)},r.current);return null}catch(error){return error.message}})()`);
    assert.equal(await b.evaluate('guardHit'), true, 'instrument reaches the inner guard after outer validation');
    assert.match(answer ?? '', /writing|changed/i);
    assert.equal(await b.evaluate('readRow(j.id(e.key))'), null, 'no stale adoption target is written');
    const old = await b.evaluate(`readRow(${JSON.stringify(original.id)})`);
    assert.equal(old.active, 1); assert.equal(old.snapshot.uploadState.entries[0].bytes_ref, original.snapshot.uploadState.entries[0].bytes_ref);
    await b.evaluate('r.dispose()');
  });

  await check('images every-put instrument detects a Blob hidden in metadata', async () => {
    const p = await page('image-byte-detector'); await p.evaluate(imageInstrumentation);
    await p.evaluate(`putRow({id:'image-byte-detector-only',snapshot:{nested:new Map([['blob',new Blob(['counterfactual'])]])}})`);
    const puts = await p.evaluate('imagePuts');
    assert.throws(() => assert.ok(puts.every(row => !row.bytes || row.kind === 'upload-bytes-v1')));
    assert.equal(puts.at(-1).bytes, 14);
  });

  await check('images Remove moves focus to the writing only while the person has not moved it', async () => {
    const p = await page('remove-focus', null, true); await p.open(1);
    await replace(p, 'Writing kept through Remove');
    const choose = async () => {
      const n = p.events.length; await p.send('Page.setInterceptFileChooserDialog', { enabled: true }); await p.point('#choose-image');
      const event = await until(() => p.events.slice(n).find(e => e.method === 'Page.fileChooserOpened'), 'reply chooser');
      await p.send('DOM.setFileInputFiles', { backendNodeId: event.params.backendNodeId, files: [path.join(root, 'tests/fixtures/media/screen.png')] });
      await until(() => p.evaluate('document.querySelector("#writing-attachments .image-choice span")?.textContent === "screen.png · Ready" && [...document.querySelectorAll("#writing-attachments button")].some(b=>b.textContent==="Remove"&&!b.disabled)'), 'ready image with Remove');
      await p.evaluate('[...document.querySelectorAll("#writing-attachments button")].find(b=>b.textContent==="Remove").dataset.imageRemove=""');
    };
    // Another tab of this person holds the recovery store, so Remove's strict
    // write finishes only after the person has clicked into the message.
    await choose();
    const holder = await page('remove-focus-holder');
    await holder.evaluate(`new Promise((resolve,reject)=>{const r=indexedDB.open('aim-next-pending');r.onerror=()=>reject(r.error);r.onsuccess=()=>{const d=r.result,t=d.transaction('editors','readwrite',{durability:'strict'}),s=t.objectStore('editors');window.release=false;const keep=()=>{if(!window.release)s.get('remove-focus-hold').onsuccess=keep};keep();t.oncomplete=()=>{d.close();window.released=true};resolve()}})`);
    await p.point('[data-image-remove]');
    assert.equal(await p.evaluate('Boolean(document.querySelector("[data-image-remove]")?.isConnected)'), true, 'Remove is still writing behind the held store');
    await p.point('#source-body');
    await holder.evaluate('window.release=true');
    await until(() => holder.evaluate('window.released===true'), 'held store released');
    await until(() => p.evaluate('!document.querySelector("#writing-attachments").textContent.includes("screen.png")'), 'Remove finished');
    await p.evaluate('new Promise(resolve=>setTimeout(resolve,0))');
    assert.equal(await p.evaluate('document.activeElement.id'), 'source-body', 'a finished Remove leaves focus where the person put it');
    await replace(p, 'Typed after a late Remove');
    // Untouched, focus leaves the removed button for the writing, as × does (docs/reader.md).
    await choose(); await p.point('[data-image-remove]');
    await until(() => p.evaluate('!document.querySelector("#writing-attachments").textContent.includes("screen.png")'), 'second Remove finished');
    await until(() => p.evaluate('document.activeElement.id === "writing-body"'), 'focus on the writing after an untouched Remove');
    assert.equal(await field(p), 'Typed after a late Remove');
    assert.equal(p.calls.filter(c => c.payload?.kind === 'message.send').length, 0);
    assert.deepEqual(p.errors, []);
  });

  await check('images Remove held down while its upload finishes removes the image', async () => {
    const p = await page('remove-held', null, true); await p.open(1);
    await replace(p, 'Writing kept through a held Remove');
    p.intercept((_payload, event) => event.request.url.endsWith('/api/media/upload'));
    const n = p.events.length; await p.send('Page.setInterceptFileChooserDialog', { enabled: true }); await p.point('#choose-image');
    const event = await until(() => p.events.slice(n).find(e => e.method === 'Page.fileChooserOpened'), 'reply chooser');
    await p.send('DOM.setFileInputFiles', { backendNodeId: event.params.backendNodeId, files: [path.join(root, 'tests/fixtures/media/screen.png')] });
    const held = await until(() => p.held.find(x => x.event.request.url.endsWith('/api/media/upload')), 'held upload');
    await holdRemoveThroughUpload(p, '#writing-attachments', held, until);
    await until(async () => { const draft = (await view('editor_state', { source_ref: facts.sources[1], topic_id: 't1' })).draft; return draft?.body === 'Writing kept through a held Remove' && draft.attachments.length === 0; }, 'the saved reply keeps its writing and no image');
    assert.equal(await field(p), 'Writing kept through a held Remove');
    assert.equal(p.calls.filter(c => c.payload?.kind === 'message.send').length, 0);
    assert.deepEqual(p.errors, []);
  });

  // The Reader's image row with a name whose words wrap, at the desktop
  // width and the phone's. As the upload finishes, Check confirmation comes
  // in before Remove, and where that wraps the words onto more lines the row
  // grows and the Reader, which keeps its footer in place, moves Remove up;
  // the press still removes the image.
  const choose = async (p, file, upload = 'reply chooser') => {
    const n = p.events.length; await p.send('Page.setInterceptFileChooserDialog', { enabled: true }); await p.point('#choose-image');
    const event = await until(() => p.events.slice(n).find(e => e.method === 'Page.fileChooserOpened'), upload);
    await p.send('DOM.setFileInputFiles', { backendNodeId: event.params.backendNodeId, files: [file] });
  };
  const uploading = p => p.held.filter(x => x.event.request.url.endsWith('/api/media/upload'));
  // An image's thumbnail holds its place before it loads, so its loading
  // moves nothing (docs/images.md, "Thumbnails"). A composer's images are a
  // strip of thumbnails at every width, a phone's too (docs/reader.md).
  await check('images a strip thumbnail holds its place before it loads, and its × shows whole, on a wide reply and on a phone', async () => {
    const p = await page('thumb-place', null, true);
    await p.open(1);
    await choose(p, path.join(root, 'tests/fixtures/media/screen.png'));
    const thumb = `document.querySelector('#writing-attachments .image-choice>img.image-thumb')`;
    await until(() => p.evaluate(`Boolean(${thumb}&&!${thumb}.hidden&&${thumb}.complete)`), 'the row thumbnail loaded');
    const size = () => p.evaluate(`(r=>[r.width,r.height])(${thumb}.getBoundingClientRect())`);
    // The image's × shows whole at its corner: the strip leaves it room, so
    // no edge of it is cut off where a finger would press it.
    const wholeX = () => p.evaluate(`(()=>{const b=document.querySelector('#writing-attachments .image-choice>button[data-method=remove]'),r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return [[x,r.top+2],[x,r.bottom-2],[r.left+2,y],[r.right-2,y]].filter(([a,c])=>!b.contains(document.elementFromPoint(a,c)))})()`);
    const loaded = await size();
    assert.ok(loaded[0] > 30 && loaded[1] > 30, `a wide row shows its thumbnail (${loaded})`);
    assert.deepEqual(await wholeX(), [], 'on a wide reply the image\'s × shows whole');
    await p.evaluate(`${thumb}.hidden=true`);
    assert.deepEqual(await size(), loaded, 'a thumbnail not yet loaded holds the place it takes once loaded');
    await p.evaluate(`${thumb}.hidden=false`);
    await narrow(p);
    assert.deepEqual(await size(), loaded, 'a phone\'s strip shows the same thumbnail');
    assert.deepEqual(await wholeX(), [], 'on a phone the image\'s × shows whole');
    await p.evaluate(`${thumb}.hidden=true`);
    assert.deepEqual(await size(), loaded, 'and holds its place there too');
    assert.deepEqual(p.errors, []);
  });
  for (const [width, name] of [[1440, LONG_NAME], [390, SCREENSHOT_NAME], [390, LONG_NAME]]) {
    await check(`images Remove held while its upload finishes keeps its place at ${width} wide with the name ${name}`, async () => {
      const names = await namedImages(root);
      try {
        const p = await page(`remove-held-${width}-${name.length}`, null, true);
        await p.open(1);
        if (width === 390) await narrow(p);
        p.intercept((_payload, event) => event.request.url.endsWith('/api/media/upload'));
        await choose(p, names.file(name));
        const held = await until(() => uploading(p)[0], 'held upload');
        const { before, after, overAtRelease } = await holdRemoveThroughUpload(p, '#writing-attachments', held, until, { name, place: 'either' });
        observations.push({ name: 'held Remove in the Reader', width, file: name, before: before.y, after: after.y, overAtRelease });
        await until(async () => (await view('editor_state', { source_ref: facts.sources[1], topic_id: 't1' })).draft?.attachments.length === 0, 'the saved reply keeps no image');
        assert.deepEqual(p.errors, []);
      } finally { await names.done(); }
    });
  }

  // The same on a phone, pressed with a finger near Remove's bottom edge,
  // with focus in the reply field (the person pasted the image there, or went
  // back to typing, so the keyboard is open). The image is a thumbnail in the
  // strip above the field, its × at its corner, so whatever its name, Remove
  // keeps its place as Check confirmation comes in (docs/reader.md). Remove
  // removes the image, the tap's mouse events and click reach nothing under
  // the finger but Remove, and the writing keeps the focus, as Remove leaves it
  // in the Reader's composer.
  for (const [name, width, place] of [[LONG_NAME, 390, 'kept'], [SCREENSHOT_NAME, 390, 'kept'], ['screen.png', 1440, 'kept']]) {
    await check(`images Remove held by a finger while its upload finishes removes the image, nothing under the finger is pressed, and the writing keeps the focus, with the name ${name} at ${width} wide`, async () => {
      const names = await namedImages(root);
      try {
        const p = await page(`remove-tap-${name.length}`, null, true);
        await p.open(1);
        if (width === 390) await narrow(p);
        await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        p.intercept((_payload, event) => event.request.url.endsWith('/api/media/upload'));
        await choose(p, name === 'screen.png' ? path.join(root, 'tests/fixtures/media/screen.png') : names.file(name));
        const held = await until(() => uploading(p)[0], 'held upload');
        const { focus } = await holdRemoveThroughUpload(p, '#writing-attachments', held, until, { name, place, aim: 'bottom', touch: true, from: '#writing-body' });
        assert.equal(focus, 'writing-body', 'the writing keeps the focus');
        await until(async () => (await view('editor_state', { source_ref: facts.sources[1], topic_id: 't1' })).draft?.attachments.length === 0, 'the saved reply keeps no image');
        assert.deepEqual(p.errors, []);
      } finally { await names.done(); }
    });
  }

  // A quick finger tap on a Ready image's Remove that rolls a few pixels off
  // its edge before lifting, as fingers do, with nothing on the page moving.
  // The browser counts it a tap on Remove (it does the same for Add image,
  // beside it), and Remove removes the image: a reviewer found this tap did
  // nothing while the page judged taps itself.
  for (const radius of [1, 12]) {
    await check(`images a finger tap that rolls off Remove before lifting removes the image, with a touch radius of ${radius}`, async () => {
      const p = await page(`remove-roll-${radius}`, null, true);
      await p.open(1);
      await narrow(p);
      await choose(p, path.join(root, 'tests/fixtures/media/screen.png'));
      await until(() => p.evaluate(`[...document.querySelectorAll('#writing-attachments .image-choice')].some(r=>r.firstElementChild.textContent==='screen.png · Ready'&&JSON.parse(r.dataset.view||'[]')[4]===false&&[...r.querySelectorAll('button')].some(b=>b.textContent==='Remove'&&!b.disabled))`), 'a ready image with Remove');
      await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await p.evaluate('[...document.querySelectorAll("#writing-attachments button")].find(b=>b.textContent==="Remove").dataset.heldRemove=""');
      const b = await p.box('[data-held-remove]'), x = b.x + b.width / 2, y = b.y + b.height - 2, lift = y + 6;
      assert.equal(await p.evaluate(`document.elementFromPoint(${x},${lift})?.closest('[data-held-remove]')??null`), null, 'the finger lifts off Remove');
      await recordTap(p);
      await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, radiusX: radius, radiusY: radius }] });
      await p.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: lift, radiusX: radius, radiusY: radius }] });
      await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      assert.deepEqual(await tapReachedElsewhere(p, until), [], 'the tap reaches nothing but Remove');
      await until(() => p.evaluate('document.querySelector("#writing-attachments").children.length===0'), 'the tap removed the image');
      assert.equal(await p.evaluate('document.activeElement?.id'), 'writing-body', 'the writing has the focus, as a tap on Remove leaves it');
      await until(async () => (await view('editor_state', { source_ref: facts.sources[1], topic_id: 't1' })).draft?.attachments.length === 0, 'the saved reply keeps no image');
      assert.deepEqual(p.errors, []);
    });
  }

  // On a phone, with the keyboard open, a finger goes down in the reply field
  // under an uploading image, to place the caret, and the upload fails before
  // it lifts. The image is a thumbnail in the strip above the field, its name
  // in its thumbnail's name rather than in words beside it, so whatever the
  // name, its failing moves nothing (docs/reader.md): the tap reaches the
  // reply field, the image stays, and nothing is pressed.
  for (const name of [LONG_NAME, 'screen.png']) {
    await check(`images a finger that goes down in the reply field presses no Remove the page moves under it, with the name ${name}`, async () => {
      const names = await namedImages(root);
      try {
        const p = await page(`field-tap-${name.length}`, null, true);
        await p.open(1);
        await narrow(p);
        await replace(p, 'Typing a reply on the phone');
        await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        p.intercept((_payload, event) => event.request.url.endsWith('/api/media/upload'));
        await choose(p, name === 'screen.png' ? path.join(root, 'tests/fixtures/media/screen.png') : names.file(name));
        const held = await until(() => uploading(p)[0], 'held upload');
        await until(() => p.evaluate(`[...document.querySelectorAll('#writing-attachments button')].some(b=>b.textContent==='Remove'&&!b.disabled)`), 'Remove');
        await p.evaluate('[...document.querySelectorAll("#writing-attachments button")].find(b=>b.textContent==="Remove").dataset.slid=""');
        const remove = await p.box('[data-slid]'), body = await p.box('#writing-body');
        const x = Math.max(remove.x + remove.width / 2, body.x + 24), y = body.y + body.height - 14;
        const under = () => p.evaluate(`(e=>e?.closest('[data-slid]')?'Remove':e?.id||e?.tagName)(document.elementFromPoint(${x},${y}))`);
        assert.equal(await under(), 'writing-body', 'the finger goes down in the reply field');
        assert.equal(await p.evaluate('(()=>{const f=document.querySelector("#writing-body");f.focus();return document.activeElement===f})()'), true, 'focus is in the reply field');
        await recordTap(p);
        await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        p.intercept(null); await p.fail(held);
        await until(() => p.evaluate(`JSON.parse(document.querySelector('#writing-attachments .image-choice')?.dataset.view||'[]')[4]===false`), 'the row repainted as its upload failed');
        assert.equal(await under(), 'writing-body', 'nothing moved');
        await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        const reached = (await tapReached(p, until)).map(([type, target]) => [type, target]);
        assert.deepEqual(reached, [['mousedown', 'writing-body'], ['mouseup', 'writing-body'], ['click', 'writing-body']], 'the tap reaches the reply field');
        assert.deepEqual(await p.evaluate('({rows:document.querySelectorAll("#writing-attachments .image-choice").length,focus:document.activeElement?.id,remove:!document.querySelector("[data-slid]").disabled})'), { rows: 1, focus: 'writing-body', remove: true }, 'the image stays, Remove was never pressed, and focus stays in the reply field');
        assert.equal(await field(p), 'Typing a reply on the phone');
        assert.deepEqual(p.errors, []);
      } finally { await names.done(); }
    });
  }

  // Two images on a phone: Remove is pressed, near its bottom edge, on the
  // first, which is ready, while the second's upload finishes. Each is a
  // thumbnail in the strip, so the second's finishing moves nothing: the
  // first's Remove keeps its place under the press, which removes the first
  // image, and only that. A press then dragged off the second's Remove onto
  // its thumbnail lets go.
  await check('images Remove held above a row whose upload finishes removes its own image, and a press dragged off Remove lets go', async () => {
    const names = await namedImages(root);
    try {
      const p = await page('remove-held-above', null, true); await p.open(1);
      await narrow(p);
      await choose(p, path.join(root, 'tests/fixtures/media/screen.png'));
      await until(() => p.evaluate(`[...document.querySelectorAll('#writing-attachments .image-choice')].some(r=>r.firstElementChild.textContent==='screen.png · Ready'&&JSON.parse(r.dataset.view||'[]')[4]===false)`), 'the first image ready');
      p.intercept((_payload, event) => event.request.url.endsWith('/api/media/upload'));
      await choose(p, names.file(LONG_NAME), 'second reply chooser');
      const second = await until(() => uploading(p)[0], 'second held upload');
      await holdRemoveThroughUpload(p, '#writing-attachments', second, until, { name: 'screen.png', finishing: LONG_NAME, place: 'kept', aim: 'bottom' });
      await until(async () => (await view('editor_state', { source_ref: facts.sources[1], topic_id: 't1' })).draft?.attachments.length === 1, 'the saved reply keeps the second image only');
      assert.equal(await p.evaluate('[...document.querySelectorAll("#writing-attachments .image-choice")].map(r=>r.firstElementChild.textContent.split(" · ")[0]).join("|")'), LONG_NAME, 'the second image\'s row stays');
      await p.evaluate('[...document.querySelectorAll("#writing-attachments button")].find(b=>b.textContent==="Remove").dataset.dragged=""');
      const remove = await p.box('[data-dragged]'), words = await p.box('#writing-attachments .image-choice span');
      const x = remove.x + remove.width / 2, y = remove.y + remove.height / 2, to = { x: words.x + words.width / 2, y: words.y + words.height / 2 };
      await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
      for (let step = 1; step <= 4; step++) await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + (to.x - x) * step / 4, y: y + (to.y - y) * step / 4, button: 'left', buttons: 1 });
      await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, button: 'left', buttons: 0, clickCount: 1 });
      assert.equal(await p.evaluate('(()=>{const b=document.querySelector("[data-dragged]");return Boolean(b?.isConnected&&!b.disabled)})()'), true, 'the press dragged off Remove did not press it');
      assert.equal((await view('editor_state', { source_ref: facts.sources[1], topic_id: 't1' })).draft?.attachments.length, 1, 'the second image is still attached');
      assert.equal(p.calls.filter(c => c.payload?.kind === 'message.send').length, 0);
      assert.deepEqual(p.errors, []);
    } finally { await names.done(); }
  });

  await check('images Notebook held Remove explicit download and recorded refusal cards', async () => {
    // The Notebook page at its revision, from its link, in the Reader (as it stands it opens in the composer, docs/decks.md).
    const revision = (await view('memory_current', { item_id: 'fixture-notebook' })).source_ref.revision;
    const p = await page('images-notebook', null, true, { url: `${facts.origin}/?topic=t1&page=fixture-notebook&revision=${revision}` });
    await until(() => p.evaluate('document.querySelector("#reader").open && document.querySelector("#reader-origin").textContent.includes("Notebook")'), 'Notebook Reader');
    await until(() => p.evaluate("document.getAnimations().filter(x=>x.effect?.getTiming().iterations!==Infinity).every(animation=>animation.playState!=='running')"), 'settled Notebook reader');
    const choose = async filename => {
      await until(() => p.evaluate('!document.querySelector("#choose-image").disabled'), 'Notebook image action ready');
      const n = p.events.length; await p.send('Page.setInterceptFileChooserDialog', { enabled: true }); await p.point('#choose-image');
      const event = await until(() => p.events.slice(n).find(e => e.method === 'Page.fileChooserOpened'), 'Notebook chooser');
      await p.send('DOM.setFileInputFiles', { backendNodeId: event.params.backendNodeId, files: [filename] });
    };
    await replace(p, 'Notebook reply before Remove');
    let hold = true; p.intercept((_payload, event) => { if (hold && event.request.url.endsWith('/api/media/upload')) { hold = false; return true; } return false; });
    // Fault seam: Abort is requested by production but the actual fetch stays
    // outstanding until its real held response is released.
    await p.evaluate('AbortController.prototype.abort=function(){}');
    await choose(path.join(root, 'tests/fixtures/media/screen.png'));
    const held = await until(() => p.held[0], 'held publication');
    await p.evaluate('[...document.querySelectorAll("#writing-attachments button")].find(b=>b.textContent==="Remove").dataset.imageRemove=""');
    await p.point('[data-image-remove]'); await replace(p, 'New Notebook writing survives Remove');
    const invalid = path.join(root, 'tests/fixtures/media/invalid-image.png');
    await choose(invalid);
    // Unsupported type needs a deliberate download; for malformed-image proof
    // use a .png fixture whose bytes really are invalid PNG.
    await until(() => p.evaluate('document.querySelector("#writing-attachments").textContent.includes("invalid-image")'), 'second selected file');
    await p.release(held);
    await until(() => p.evaluate('document.querySelector("#writing-attachments").textContent.includes("Attach as download")'), 'explicit fallback is discoverable');
    assert.equal(await field(p), 'New Notebook writing survives Remove');
    await p.evaluate('[...document.querySelectorAll("#writing-attachments button")].find(b=>b.textContent==="Attach as download").dataset.imageFallback=""');
    await p.point('[data-image-fallback]');
    // "Ready to continue upload" is not a completed attachment. The old
    // substring probe sent while Uploading; native-12 records the disabled gate.
    await until(() => p.evaluate('document.querySelector("#writing-attachments .image-choice span")?.textContent.endsWith(" · Ready") && !(b=>b.disabled||b.getAttribute("aria-disabled")==="true")(document.querySelector("#send-reply"))'), 'explicit download ready and Send enabled');
    observations.push({name:'Notebook before send readiness',status:await p.evaluate('({attachments:document.querySelector("#writing-attachments").textContent,disabled:document.querySelector("#send-reply").disabled,save:document.querySelector("#save-state").textContent})')});
    await p.point('#writing-body'); await p.key('Enter', 12);
    let firstSend;
    try { firstSend = await until(() => p.calls.find(c => c.payload?.kind === 'message.send'), 'Notebook attachment send'); }
    catch (error) { observations.push({name:'Notebook send timeout',text:await p.evaluate('document.querySelector("#reader").innerText'),rows:await p.evaluate('imageRows()'),calls:p.calls,errors:p.errors}); await shot(p,'notebook-send-timeout'); throw error; }
    const receipt = await view('operation', { operation_id: firstSend.payload.operation_id });
    const sent = await view('source', { kind: 'message', id: receipt.result.message_id });
    assert.equal(sent.attachments.length, 1); assert.equal(sent.attachments[0].content_type, 'application/octet-stream');
    assert.equal(sent.attachments[0].name, 'invalid-image.png');
    await replace(p, 'Refused A remains separate');
    await p.point('#recipient-input'); await p.send('Input.insertText', { text: 'fixture-outside-agent' }); await p.key('Enter');
    await p.point('#writing-body'); await p.key('Enter', 12);
    const refused = await until(() => p.calls.find(c => c.payload?.kind === 'message.send' && c.payload.operation_id !== firstSend.payload.operation_id), 'recorded R1a refusal');
    const rejected = await view('operation', { operation_id: refused.payload.operation_id }); assert.equal(rejected.error.code, 'REPLY_PATH_UNAVAILABLE');
    // The refused reply has its Review button once its send has ended: a reply on its way has none (item 118).
    const reviewPending = async p => {
      const selector = '#pending-submissions button', geometryTolerance = 2; // CSS pixels; a moving row must settle before its native hit test.
      let last = null, stable = 0;
      await until(async () => {
        await p.evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:'center',behavior:'instant'}); new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
        const now = await p.box(selector);
        const visible = now && now.width > 0 && now.height > 0 && now.x >= -geometryTolerance && now.y >= -geometryTolerance && now.x + now.width <= now.viewportWidth + geometryTolerance && now.y + now.height <= now.viewportHeight + geometryTolerance;
        const same = last && now && ['x', 'y', 'width', 'height'].every(key => Math.abs(now[key] - last[key]) <= geometryTolerance);
        stable = visible && same ? stable + 1 : 0; last = now;
        return stable >= 2;
      }, `the refused reply's Review settles within ${geometryTolerance}px over three samples`);
      await p.point(selector);
    };
    await replace(p, 'Successor B is untouched');
    await until(() => p.evaluate('Boolean(document.querySelector("#pending-submissions button"))'), 'the refused reply has its Review button');
    await reviewPending(p);
    const card = '#review-content [data-id="' + refused.payload.args.submission_id + '"]';
    await until(() => p.evaluate(`document.querySelector(${JSON.stringify(card)})?.textContent.includes(${JSON.stringify(rejected.error.message)})`), 'local recorded explanation');
    assert.equal(await field(p), 'Successor B is untouched');
    await p.point('#review-close'); await p.point('#reader-close'); await until(() => p.evaluate('!document.querySelector("#reader").open'), 'Notebook reader closed');
    await p.close();
    // The Notebook page at its revision again, from its link, in a page loaded afresh.
    const q = await page('images-refusal-restored', null, true, { url: `${facts.origin}/?topic=t1&page=fixture-notebook&revision=${revision}` });
    try { await until(() => q.evaluate('document.querySelector("#reader").open'), 'restored Notebook reader'); }
    catch (error) { observations.push({ name: 'restored Notebook failure', text: await q.evaluate('document.body.innerText'), errors: q.errors, calls: q.calls }); await shot(q, 'restored-notebook-failure'); throw error; }
    await until(() => q.evaluate("document.getAnimations().filter(x=>x.effect?.getTiming().iterations!==Infinity).every(animation=>animation.playState!=='running')"), 'settled restored Notebook');
    await reviewPending(q);
    await until(() => q.box(card), 'restored pending card');
    assert.equal(await q.evaluate(`document.querySelector(${JSON.stringify(card)}).textContent.includes(${JSON.stringify(rejected.error.message)})`), false, 'no eager per-card receipt read');
    q.intercept(payload => payload?.name === 'submission' && payload.args.submission_id === refused.payload.args.submission_id);
    await q.point(card + ' button');
    const delayed = await until(() => q.held[0], 'explicit submitted writing read');
    const response = await q.send('Fetch.getResponseBody', { requestId: delayed.event.requestId });
    const detail = JSON.parse(response.base64Encoded ? Buffer.from(response.body, 'base64').toString() : response.body);
    detail.send_receipt.operation_id = 'wrong-operation';
    await q.send('Fetch.fulfillRequest', { requestId: delayed.event.requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(detail)).toString('base64') });
    await until(() => q.evaluate(`Boolean(document.querySelector(${JSON.stringify(card + ' pre')}))`), 'explicit writing visible');
    assert.equal(await q.evaluate(`document.querySelector(${JSON.stringify(card)}).textContent.includes(${JSON.stringify(rejected.error.message)})`), false, 'wrong operation cannot render its reason');
    q.intercept(null); const before = q.calls.length;
    await q.evaluate(`[...document.querySelector(${JSON.stringify(card)}).querySelectorAll('button')].find(b=>b.textContent==='Check confirmation').dataset.refusalCheck=''`);
    await q.point('[data-refusal-check]');
    await until(() => q.evaluate(`document.querySelector(${JSON.stringify(card)}).textContent.includes(${JSON.stringify(rejected.error.message)})`), 'validated restored refusal reason');
    assert.ok(q.calls.slice(before).every(c => !c.url.endsWith('/api/command')));
    await shot(q, 'recorded-refusal'); assert.deepEqual(q.errors, []);
  });

}
