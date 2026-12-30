// Item 738. Native gestures against an isolated real HTTP/Core fixture.
// Source controls swap real immutable Builds, never DOM or handler substitutes.
import assert from 'node:assert/strict';

const GATE = `window.holdReads=true;window.coverReadReceipts=[];window.coverSends=[];window.coverReceipts=[];window.coverGate='pass';window.coverReleases=[];
window.coverKeys=[];window.coverFocus=[];window.coverWatchKeys=false;
addEventListener('keydown',e=>{if(!window.coverWatchKeys)return;const r={key:e.key,alt:e.altKey,shift:e.shiftKey,trusted:e.isTrusted,target:e.target.tagName+'#'+e.target.id};window.coverKeys.push(r);queueMicrotask(()=>{r.prevented=e.defaultPrevented;r.after=document.activeElement?.tagName+'#'+document.activeElement?.id})},true);
addEventListener('focusin',e=>{if(window.coverWatchKeys)window.coverFocus.push({target:e.target.tagName+'#'+e.target.id,trusted:e.isTrusted})},true);
window.releaseCovers=()=>{window.coverGate='pass';for(const go of window.coverReleases.splice(0))go()};
{const send=window.fetch;window.fetch=async function(input,init){
 const b=typeof init?.body==='string' && String(input).endsWith('/api/command')?JSON.parse(init.body):null;
 if(b?.kind==='topic.read_through'){const r=await send.call(this,input,init);window.coverReadReceipts.push(await r.clone().json());return r}
 if(b?.kind!=='stack.cover_refresh')return send.call(this,input,init);
 window.coverSends.push(structuredClone(b));
 const mode=window.coverGate;
 if(mode==='hold')await new Promise(go=>window.coverReleases.push(go));
 if(mode==='offline')throw Error('Fixture transport interrupted before dispatch');
 const r=await send.call(this,input,init);window.coverReceipts.push(await r.clone().json());
 if(mode==='lost')throw Error('Fixture lost actual Core response');return r;
}}`;
const CONTROL = '.cover-refresh-glyph';

export async function coverRefreshChecks({ check, until, view, control, shot, facts, observations, engine }, helpers) {
  const { seed, open, centre, tap, press, openReader, closeReader, card } = helpers;
  const inputFor = device => device === 'laptop' ? 'laptop' : 'phone';
  const write = async (topic, root, args, suffix, sender = 'aim-core') => {
    const r = await control({ method: 'stack_act', kind: 'stack.cover', sender, message_id: root, args: { nature: 'Question', ...args }, operation_id: `${topic}-${suffix}` });
    assert.equal(r.status, 'committed', JSON.stringify(r)); return r.result;
  };
  const read = root => view('dossier_cover', { message_id: root });
  const setup = async (topic, single = false) => {
    const ids = await seed(topic, [
      ['root', { sender: single ? 'aim-ux' : 'aim-core', join: true, addressees: [facts.actor], body: 'Cabin weekend: check the latest road report.' }],
      ...(single ? [['primer', { sender: 'aim-core', join: true, read: true, body: 'The reviewer is here.' }]] : []),
      ...(!single ? [['answer', { sender: 'aim-core', reply_to: 'root', addressees: [facts.actor], body: 'The lake opens in May; the road report is linked.' }]] : []),
    ]);
    await write(topic, ids.root, { stands: 'Road checked; waiting for the booking', waiting: [{ text: 'Book the cabin?', default: 'Friday if no answer' }],
      payload: { text: 'The May weekend', message_id: ids.answer ?? ids.root, kind: 'answer', link: 'https://example.test/cabin' } }, 'cover');
    return ids;
  };
  const scope = (surface, root) => surface === 'reader' ? '#reader-cover .dossier-cover' : surface === 'singleton'
    ? `${card(root)} > .row-pills` : `#messages .reply-stack[data-stack="${root}"] > .dossier-cover`;
  const exposeReply = async (p, device, root) => {
    const toggle = `#messages .reply-stack[data-stack="${root}"] > .stack-toggle`;
    // Actual owner levels are head/folded/open. A read reply vanishes from
    // folded after reload; cycle its visible owner until all replies show.
    for (let n = 0; n < 3; n++) {
      const state = await p.evaluate(`document.querySelector(${JSON.stringify(toggle)})?.dataset.state`);
      if (state === 'open') return;
      assert.ok(['head', 'folded'].includes(state), 'known dossier owner level: ' + state);
      await centre(p, toggle); await press(p, inputFor(device), toggle);
      await until(() => p.evaluate(`document.querySelector(${JSON.stringify(toggle)})?.dataset.state!==${JSON.stringify(state)}`), 'native dossier owner changes level');
    }
    assert.fail('native dossier owner did not open all replies');
  };
  const show = async (p, device, topic, ids, surface) => {
    if (surface === 'reader') {
      await exposeReply(p, device, ids.root);
      const folded = card(ids.answer) + ' > .message-folded > .folded-words';
      if (await p.evaluate(`Boolean(document.querySelector(${JSON.stringify(folded)})?.getClientRects().length)`)) {
        await centre(p, folded); await press(p, inputFor(device), folded);
      }
      await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(card(ids.answer) + ' > .message-preview')})?.getClientRects().length)`), 'actual reply words revealed before activation');
      await openReader(p, inputFor(device), ids.answer, 'The lake opens in May');
      await press(p, inputFor(device), '#reader-cover > summary');
    }
    const where = surface === 'singleton' && await p.evaluate(`Boolean(document.querySelector(${JSON.stringify(scope('sheet', ids.root))}))`) ? scope('sheet', ids.root) : scope(surface, ids.root);
    await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(where + ' ' + CONTROL)}))`), surface + ': refresh is drawn');
    await centre(p, where + ' ' + CONTROL);
    return where;
  };
  const look = (p, where) => p.evaluate(`(()=>{const h=document.querySelector(${JSON.stringify(where)}),c=h?.querySelector('.cover-refresh-glyph'),s=h?.querySelector('.cover-refresh-status'),d=c?.querySelector('.item-waiting'),b=c?.getBoundingClientRect();
    return {tag:c?.tagName,pending:c?.dataset.pending,status:s?.textContent,dots:d?.children.length??0,svg:c?.querySelector('svg')?.dataset.glyph,
      busy:c?.getAttribute('aria-disabled'),words:h?.textContent,title:c?.title,href:c?.getAttribute('href'),box:b?{x:b.x,y:b.y,width:b.width,height:b.height}:null,
      overflow:document.documentElement.scrollWidth-innerWidth,focused:c===document.activeElement,
      reduced:matchMedia('(prefers-reduced-motion:reduce)').matches,animation:d?[...d.children].map(e=>getComputedStyle(e).animationName):[]}})()`);
  const pendingShape = (state, checkLabel = true) => {
    assert.equal(state.tag, 'A', 'pending control opens the recorded request');
    assert.equal(state.pending, 'true');
    if (checkLabel) assert.equal(state.status, '', 'Tony8505: no visible pending label');
    assert.equal(state.dots, 3, 'actual shared waitingDots component');
    assert.deepEqual(state.animation, Array(3).fill(state.reduced ? 'none' : 'item-waiting'), 'existing sent-message animation honors actual reduced-motion preference');
  };
  // #7715: 1 CSS px covers fractional engine rounding; a 1px target mutant
  // remains 42px below the 44px phone minimum and cannot pass this check.
  const geometry = (state, device) => {
    const targetTolerancePx738 = 1, overflowTolerancePx738 = 1;
    assert.ok(state.box.width >= (device === 'laptop' ? 32 : 44) - targetTolerancePx738, 'target width (targetTolerancePx738=1)');
    assert.ok(state.box.height >= (device === 'laptop' ? 32 : 44) - targetTolerancePx738, 'target height (targetTolerancePx738=1)');
    assert.ok(state.overflow <= overflowTolerancePx738, 'page fits (overflowTolerancePx738=1)');
  };
  const activate = async (p, device, selector, keyboard = false, boundary = null) => {
    await centre(p, selector);
    if (!keyboard) return press(p, inputFor(device), selector);
    const reverse = await p.evaluate(`(()=>{const target=document.querySelector(${JSON.stringify(selector)}),active=document.activeElement;
      return !!target?.closest('dialog[open]') && !!(target.compareDocumentPosition(active)&Node.DOCUMENT_POSITION_FOLLOWING)})()`);
    const trace = [];
    const sourceEntry = boundary === 'source';
    await p.evaluate('(()=>{window.coverWatchKeys=true;window.coverKeys=[];window.coverFocus=[]})()');
    let plainTab = false;
    for (let n = 0; n < 120; n++) {
      if (await p.evaluate(`document.activeElement===document.querySelector(${JSON.stringify(selector)})`)) break;
      const before = await p.evaluate(`({tag:document.activeElement?.tagName,id:document.activeElement?.id,className:document.activeElement?.className})`);
      // WebKit's Option-Tab can reach links without the Reader boundary
      // handler. Use ordinary Tab for the first step across that boundary.
      const plain = plainTab || Boolean(boundary && n === 0 && engine === 'webkit');
      await p.key('Tab', reverse ? 8 : 0, { plainTab: plain });
      const after = await p.evaluate(`({tag:document.activeElement?.tagName,id:document.activeElement?.id,className:document.activeElement?.className})`);
      trace.push({before, after, plainTab: plain});
      if (boundary && n === 0) trace[0].enteredCover = await p.evaluate(`(()=>{
        const start=document.querySelector('${sourceEntry ? '#source-body' : '#reader-cover-line'}');
        const stops=[...document.querySelectorAll('#reader summary,#reader button,#reader textarea,#reader select,#reader input,#reader a[href],#reader [tabindex]')]
          .filter(e=>e.getClientRects().length&&!e.disabled&&!e.hidden&&(e.tabIndex>=0||e.matches('summary:not([tabindex])')));
        const index=stops.indexOf(start), next=stops[index + ${sourceEntry ? -1 : 1}];
        return index>=0 && !!next?.closest('#reader-cover')&&document.activeElement===next;
      })()`);
      if (boundary && !trace[0].enteredCover) break;
      // The WebKit adapter normally translates to Option-Tab. If that exact
      // native key leaves focus unmoved, compare native plain Tab on the same
      // rendered control. Neither path sets focus or invokes a handler.
      if (engine === 'webkit' && n === 0 && JSON.stringify(before) === JSON.stringify(after)) plainTab = true;
    }
    const reached = await p.evaluate(`document.activeElement===document.querySelector(${JSON.stringify(selector)})`);
    const receipt = await p.evaluate(`({keys:window.coverKeys,focus:window.coverFocus,active:document.activeElement?.outerHTML,
      details:[...document.querySelectorAll('#reader details')].map(e=>({id:e.id,open:e.open})),target:(()=>{const e=document.querySelector(${JSON.stringify(selector)}),b=e?.getBoundingClientRect();return {html:e?.outerHTML,tabIndex:e?.tabIndex,box:b?{x:b.x,y:b.y,width:b.width,height:b.height}:null}})()})`);
    observations.push({name:'item 738 native keyboard', selector, reverse, plainTab, reached, trace, receipt});
    await p.evaluate('window.coverWatchKeys=false');
    if (!reached) await capture(p, 'refresh738-keyboard-failure-' + observations.length);
    if (boundary === 'summary') assert.equal(trace[0]?.enteredCover, true, 'native summary Tab enters next eligible cover control');
    if (sourceEntry) {
      const entryKey = receipt.keys.find(key => key.key === 'Tab');
      assert.equal(reverse, true, 'source entry uses backward native Tab');
      assert.equal(entryKey?.trusted, true, 'source entry key was actually delivered and trusted');
      assert.equal(entryKey?.shift, true, 'source entry key is backward Tab');
      assert.equal(entryKey?.target, 'ARTICLE#source-body', 'source entry key starts on the natively tapped article');
      assert.equal(trace[0]?.enteredCover, true, 'native source Shift-Tab enters previous eligible cover control');
    }
    assert.equal(reached, true, 'native Tab reaches refresh: ' + JSON.stringify({reverse,trace,receipt}));
    await p.evaluate('window.coverWatchKeys=true');
    await p.key('Enter');
    observations.push({name:'item 738 native key activation', selector, receipt:await p.evaluate('({keys:window.coverKeys,focus:window.coverFocus})')});
    await p.evaluate('window.coverWatchKeys=false');
  };
  const source = async (phase, key, action) => {
    const receipt = await control({ method: 'item_738_runtime', phase });
    assert.ok(receipt?.candidate_hashes, 'source control must return a hash-bound receipt');
    observations.push({ name: 'item 738 source phase', key, ...receipt });
    try { return await action(receipt); }
    finally {
      const restored = await control({ method: 'item_738_runtime', phase: 'restored' });
      assert.equal(restored.restored, true);
      assert.deepEqual(restored.hashes, receipt.candidate_hashes, 'exact candidate bytes restored');
      observations.push({ name: 'item 738 source restore', key, ...restored });
    }
  };
  const draftText = 'Keep exactly: cabin, May 16–18.\nDo not send this reply.';
  const writingAt = surface => surface === 'reader' ? '#writing-body' : '#inline-writing-body';
  const writing = (p, surface) => p.evaluate(`(()=>{const reader=${surface === 'reader'},field=document.querySelector(${JSON.stringify(writingAt(surface))});return {text:field?.value,to:document.querySelector(reader?'#writing-to':'#inline-writing-to')?.textContent,named:document.querySelector(reader?'#recipient-named':'#inline-recipient-named')?.textContent}})()`);
  const assertWriting = async (p, surface, expected, reason) => {
    await until(async () => (await writing(p, surface)).text === expected.text, reason + ': restored text');
    assert.deepEqual(await writing(p, surface), expected, reason);
  };
  const keepWriting = async (p, device, surface) => {
    const field = writingAt(surface);
    if (await p.evaluate(`document.querySelector(${JSON.stringify(field)}).value===''`)) {
      await centre(p, field); await press(p, inputFor(device), field);
      await p.send('Input.insertText', { text: draftText });
    }
    await until(() => p.evaluate(`document.querySelector(${JSON.stringify(field)}).value===${JSON.stringify(draftText)}`), 'exact native writing present');
    const saved = surface === 'reader' ? '#save-state' : '#inline-save-state';
    await until(() => p.evaluate(`document.querySelector(${JSON.stringify(saved)}).textContent.startsWith('Saved to')`), 'actual draft saved before reload');
    return writing(p, surface);
  };
  const startFrames = (p, where, surface) => p.evaluate(`(()=>{window.coverFrames=[];window.coverFrameOn=true;
    const frame=t=>{if(!window.coverFrameOn)return;const h=document.querySelector(${JSON.stringify(where)}),c=h?.querySelector('.cover-refresh-glyph');
      window.coverFrames.push({t,tag:c?.tagName,pending:c?.dataset.pending,status:h?.querySelector('.cover-refresh-status')?.textContent,
        stands:h?.querySelector('.cover-stands')?.textContent,words:h?.textContent,writing:document.querySelector(${JSON.stringify(writingAt(surface))})?.value});requestAnimationFrame(frame)};requestAnimationFrame(frame)})()`);
  const stopFrames = async (p, topic, phase, surface, singleton = false) => {
    await p.evaluate('new Promise(done=>requestAnimationFrame(done))');
    const frames = await p.evaluate('(()=>{window.coverFrameOn=false;return window.coverFrames})()');
    observations.push({ name: 'item 738 actual animation frames', topic, phase, frames });
    assert.ok(frames.length > 0, 'actual rendered frames retained');
    for (const frame of frames) {
      assert.equal(frame.writing, draftText, 'exact writing on every sampled animation frame');
      assert.ok(!frame.status?.includes('Awaiting new cover'), 'no forbidden visible pending words on sampled frames');
      // A singleton becomes a folder at publication, so its old pills leave
      // the DOM. Do not invent frames for a selector that has ceased to exist.
      if (!singleton) {
        assert.ok(['BUTTON', 'A'].includes(frame.tag), 'cover control stays present on sampled frames');
        assert.ok(frame.words.includes('The May weekend') && frame.words.includes('Friday if no answer'), 'payload and default retained on sampled frames');
      }
    }
  };
  const capture = async (p, name) => {
    const receipt = await p.evaluate(`(async()=>{const finite=()=>document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity);
      const animations=finite();for(const animation of animations)await animation.finished;
      await new Promise(done=>requestAnimationFrame(done));
      const reader=document.querySelector('#reader');return {waited:animations.length,unfinished:finite().filter(a=>['running','pending','paused'].includes(a.playState)).length,
        readerOpen:reader?.open,opacity:reader?.open?Number(getComputedStyle(reader).opacity):null,
        readerCompose:document.querySelector('#reader-composer')?.dataset.compose,coverShown:Boolean(document.querySelector('#reader-cover')?.getClientRects().length),
        writing:document.querySelector(reader?.open?'#writing-body':'#inline-writing-body')?.value,to:document.querySelector(reader?.open?'#writing-to':'#inline-writing-to')?.textContent}})()`);
    observations.push({name:'item 738 qualified capture', image:name, ...receipt});
    assert.equal(receipt.unfinished, 0, 'capture waits for actual finite animation completion');
    if (receipt.readerOpen) assert.ok(Math.abs(receipt.opacity-1)<=0.001, 'capture opacityTolerance738=0.001: Reader is opaque');
    await shot(p, name);
    return receipt;
  };
  const writingComparison = async (p, device, surface, name) => {
    if (surface !== 'reader') return;
    await centre(p, '#writing-body'); await press(p, inputFor(device), '#writing-body');
    await capture(p, name + '-writing');
    if (device !== 'laptop') {
      // Typing hides the cover under the existing phone rule. Fold the writing
      // through the source's actual touch gesture in both source versions.
      await centre(p, '#source-body'); await press(p, 'phone', '#source-body');
      await until(() => p.evaluate(`document.querySelector('#reader-composer').dataset.compose==='line'`), 'native source tap folds writing for equal-state cover comparison');
    }
  };
  const originalCover = state => ({ stands: state.cover.stands, waiting: state.cover.waiting, payload: state.cover.payload, by: state.cover.by, at_ms: state.cover.at_ms });

  for (const device of ['laptop', 'phone-320', 'phone-375', 'phone']) for (const theme of ['light', 'dark']) {
    for (const surface of ['sheet', 'singleton', 'reader']) await check(`reading item 738 ${surface} ${device} ${theme}: native request, busy, durable pending, request link and real writer completion`, async () => {
      const topic = `refresh738-${surface}-${device}-${theme}`, ids = await setup(topic, surface === 'singleton');
      const before = await read(ids.root);
      let baselineCapture;
      // The actual live source at the supplied live94 commit, on these same
      // invented records after real read reports settle, gives unmodified before
      // images. Later reports are held in both versions to keep equal read state.
      await source('live', topic, async receipt => {
        let old;
        try {
          old = await open(topic + '-live', device, topic, ids.root, GATE.replace('window.holdReads=true', 'window.holdReads=false'));
          await old.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
          if (surface === 'reader') { await exposeReply(old, device, ids.root); await openReader(old, inputFor(device), ids.answer, 'The lake opens in May'); await press(old, inputFor(device), '#reader-cover > summary'); }
          await keepWriting(old, device, surface);
          await until(() => old.evaluate('window.coverReadReceipts.length>0 && window.fetchesOut===0'), 'actual live read reports settled before comparison');
          await old.evaluate('window.holdReads=true');
          await writingComparison(old, device, surface, topic + '-before');
          const at = scope(surface, ids.root); await centre(old, at);
          await until(() => old.evaluate('window.coverReadReceipts.length>0 && window.fetchesOut===0'), 'actual live read reports settled before equal-state capture');
          await old.evaluate('window.holdReads=true');
          observations.push({ name: 'item 738 baseline actual read receipts', topic, receipts: await old.evaluate('window.coverReadReceipts') });
          assert.equal(await old.evaluate(`Boolean(document.querySelector(${JSON.stringify(at + ' ' + CONTROL)}))`), false, 'live source has no refresh glyph');
          assert.equal(await old.evaluate(`document.querySelector('script[type="module"][src]').src.includes('/b/${receipt.stamp}/')`), true);
          baselineCapture = await capture(old, topic + '-before');
        } finally { if (old) await old.close(); }
      });
      let p;
      try {
        p = await open(topic, device, topic, ids.root, GATE);
        await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        let where = await show(p, device, topic, ids, surface);
        const heldWriting = await keepWriting(p, device, surface);
        await writingComparison(p, device, surface, topic + '-idle');
        await centre(p, where);
        const idle = await look(p, where); geometry(idle, device); assert.equal(idle.svg, 'refresh');
        const idleCapture = await capture(p, topic + '-idle');
        const comparisonState = r => ({readerOpen:r.readerOpen,readerCompose:r.readerCompose,coverShown:r.coverShown,writing:r.writing,to:r.to});
        assert.deepEqual(comparisonState(idleCapture), comparisonState(baselineCapture), 'before/idle captures have equal actual writing, To and cover disclosure state');
        await startFrames(p, where, surface);
        await p.evaluate("window.coverGate='hold'");
        await activate(p, device, where + ' ' + CONTROL, surface === 'reader' || device === 'laptop');
        await until(() => p.evaluate('window.coverReleases.length===1'), 'request held before real dispatch');
        const busy = await look(p, where);
        assert.equal(busy.status, '', 'Tony8657: no visible busy label'); assert.equal(busy.dots, 3);
        assert.equal((await read(ids.root)).refresh, null, 'busy is not a Core pending fact');
        await capture(p, topic + '-busy');
        await activate(p, device, where + ' ' + CONTROL);
        assert.equal(await p.evaluate('window.coverSends.length'), 1, 'repeated pending tap coalesces before dispatch');
        await p.evaluate('window.releaseCovers()');
        await until(async () => (await read(ids.root)).refresh?.state === 'pending', 'Core records actual pending');
        if (surface === 'singleton') where = scope('sheet', ids.root);
        await until(async () => (await look(p, where)).tag === 'A', 'pending reaches native surface');
        const pending = await read(ids.root), painted = await look(p, where);
        pendingShape(painted, false); geometry(painted, device);
        assert.equal(pending.refresh.recipient, 'aim-core', 'recorded writer, no hardcoded coordinator');
        assert.deepEqual(originalCover(pending), originalCover(before), 'whole original cover preserved');
        assert.ok(painted.href.includes(pending.refresh.request_message_id), 'request link names actual published message');
        await capture(p, topic + '-pending');
        observations.push({ name: 'item 738 native lifecycle', topic, device, theme, surface, idle, busy, pending, painted,
          envelopes: await p.evaluate('window.coverSends'), receipts: await p.evaluate('window.coverReceipts') });
        await assertWriting(p, surface, heldWriting, 'request preserves exact writing and To');
        await stopFrames(p, topic, 'idle-busy-pending', surface, surface === 'singleton');
        // A new page is a genuine reload of the same isolated origin, with no
        // browser-context error swallowed while the old document goes away.
        await p.close(); p = await open(topic + '-reload', device, topic, ids.root, GATE);
        await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        where = await show(p, device, topic, ids, surface);
        await assertWriting(p, surface, heldWriting, 'reload restores exact writing and To');
        const reloaded = await look(p, where); pendingShape(reloaded, false);
        assert.equal(await p.evaluate('window.coverSends.length'), 0, 'reload sends no new request');
        await capture(p, topic + '-reload');
        await activate(p, device, where + ' ' + CONTROL, device === 'laptop');
        await until(() => p.evaluate(`document.querySelector('#reader').open && document.querySelector('#source-body').textContent.includes('Please rewrite this dossier')`), 'pending link opens the actual recorded request');
        await capture(p, topic + '-request');
        assert.equal((await control({ method: 'item_738_audit', root: ids.root })).requests.filter(x => JSON.parse(x.addressees).includes('aim-core') && x.intent === 'ask').length, 1, 'exactly one ordinary request in Core');
        await closeReader(p, inputFor(device));
        if (surface === 'reader') where = await show(p, device, topic, ids, surface);

        await assertWriting(p, surface, heldWriting, 'opening actual request and returning preserves writing and To');
        await startFrames(p, where, surface);
        await write(topic, ids.root, { stands: 'Human checked the road again' }, 'human', facts.actor);
        assert.equal((await read(ids.root)).refresh.state, 'pending', 'human edit cannot complete');
        await until(async () => (await look(p, where)).words.includes('Human checked the road again'), 'actual human cover reaches native render while pending');
        await assertWriting(p, surface, heldWriting, 'human cover preserves writing and To');
        await centre(p, where); await capture(p, topic + '-human');
        await write(topic, ids.root, { stands: 'Human checked the road again' }, 'noop');
        assert.equal((await read(ids.root)).refresh.state, 'pending', 'no-op agent write cannot complete');
        pendingShape(await look(p, where));
        await capture(p, topic + '-noop');
        await control({ method: 'agent_thumb', sender: facts.actor, message_id: ids.answer ?? ids.root, operation_id: topic + '-done' });
        assert.equal((await read(ids.root)).refresh.state, 'pending', 'owner Done cannot complete');
        await until(async () => (await look(p, where)).words.includes('done · your 👍'), 'actual owner Done reaches native cover while pending');
        await assertWriting(p, surface, heldWriting, 'owner Done preserves writing and To');
        await capture(p, topic + '-owner-done');
        const newCover = await write(topic, ids.root, { stands: 'The cabin is booked for May' }, 'real-writer');
        await until(async () => (await read(ids.root)).refresh?.state === 'completed', 'real agent Core cover command completes');
        await until(async () => (await look(p, where)).tag === 'BUTTON', 'native control follows actual completion');
        const completed = await read(ids.root);
        assert.equal(completed.refresh.completed_revision, newCover.cover_revision);
        assert.equal(completed.cover.payload.done.how, 'thumb');
        await assertWriting(p, surface, heldWriting, 'completion preserves exact writing and To');
        await stopFrames(p, topic, 'human-noop-ownerDone-real-completion', surface);
        assert.equal(completed.cover.payload.link, before.cover.payload.link);
        assert.deepEqual(completed.cover.waiting, before.cover.waiting);
        await centre(p, where);
        await capture(p, topic + '-completed');
        assert.deepEqual([painted.status, reloaded.status], ['', ''], 'Tony8505: no visible pending label before or after reload');
        assert.deepEqual(p.errors, []);
      } finally { if (p) await p.close(); }
    });
  }

  // The recovery cases exercise the actual footer, including its native Tab stop.
  // A saved Deep dive choice can already have exposed it on the next visit.
  const recoverySheet = async (p, device, topic, root, phase) => {
    const where = scope('sheet', root), toggle = where + ' > .cover-deep-row > .cover-deep-toggle';
    const inspect = () => p.evaluate(`(()=>{
      const button=document.querySelector(${JSON.stringify(toggle)}), sheet=button?.closest('.dossier-cover');
      const glyph=sheet?.querySelector('.cover-footer .cover-refresh-glyph'), body=glyph?.closest('.cover-deep-body');
      if(!body||sheet.querySelectorAll('.cover-refresh-glyph').length!==1)return null;
      const {x,y,width,height}=glyph.getBoundingClientRect(), active=document.activeElement;
      return {root:sheet.closest('.reply-stack').dataset.stack,controls:button.getAttribute('aria-controls'),body:body.id,
        expanded:button.getAttribute('aria-expanded'),hidden:body.hidden,box:{x,y,width,height},
        focus:{tag:active?.tagName,id:active?.id,className:active?.className}};
    })()`);
    const before = await until(inspect, 'the recovery footer is mounted under its own Deep dive');
    observations.push({ name: 'item 738 before Deep dive', topic, phase, before });
    assert.equal(before.root, root);
    assert.ok(before.body && before.controls === before.body, 'Deep dive controls this refresh footer');
    assert.equal(before.expanded, String(!before.hidden));
    if (before.hidden) {
      assert.deepEqual([before.box.width, before.box.height], [0, 0], 'closed footer has no hit box');
      await centre(p, toggle);
      await press(p, inputFor(device), toggle);
    }
    const after = await until(async () => {
      const next = await inspect();
      return next?.expanded === 'true' && !next.hidden && next.box.width && next.box.height && next;
    }, 'the same dossier exposes its refresh target');
    assert.equal(after.root, root);
    assert.ok(after.body && after.controls === after.body);
    observations.push({ name: 'item 738 open Deep dive', topic, phase, after });
    await centre(p, where + ' ' + CONTROL);
    geometry(await look(p, where), device);
    return where;
  };

  // A refusal can have the right error even if the wrong dossier was sent.
  // Storage fails before dispatch and offline fails before a Core response.
  const checkExchange = (sent, receipts, root, revision, failure = null) => {
    assert.equal(sent.length, failure === 'storage' ? 0 : 1);
    assert.equal(receipts.length, failure === 'storage' || failure === 'offline' ? 0 : 1);
    if (!sent.length) return;
    const [request] = sent, [receipt] = receipts;
    assert.equal(request.kind, 'stack.cover_refresh');
    assert.equal(request.target.message_id, root, 'refresh was sent to this dossier');
    assert.equal(request.expected.cover_revision, revision);
    if (!receipt) return;
    assert.equal(receipt.recorded, true);
    assert.equal(receipt.kind, request.kind);
    assert.equal(receipt.instance_id, request.instance_id);
    assert.equal(receipt.operation_id, request.operation_id, 'receipt belongs to this refresh');
    if (failure) {
      assert.equal(receipt.status, 'rejected');
      assert.equal(receipt.error.code, failure === 'readonly' ? 'OUTCOME_ARCHIVED' : 'COVER_WRITER_UNAVAILABLE');
    } else assert.equal(receipt.status, 'committed');
  };

  // Keep only the first changed frame. Check the text and recipients from
  // the saved draft through the gesture, even if a later paint restores them.
  const watchDraft = async (p, expected) => {
    await p.evaluate(`(()=>{
      const held=${JSON.stringify(expected)}, sample=window.coverDraftSample={frames:0,change:null};
      const frame=()=>{
        const text=document.querySelector('#inline-writing-body')?.value,
          to=document.querySelector('#inline-writing-to')?.textContent,
          named=document.querySelector('#inline-recipient-named')?.textContent;
        sample.frames++;
        if(text!==held.text||to!==held.to||named!==held.named)sample.change={text,to,named};
        else sample.next=requestAnimationFrame(frame);
      };
      sample.next=requestAnimationFrame(frame);
    })()`);
    return async () => {
      const sample = await p.evaluate('(()=>{const s=window.coverDraftSample;cancelAnimationFrame(s.next);return s})()');
      assert.ok(sample.frames > 0);
      assert.equal(sample.change, null, 'draft text and recipients stayed unchanged on every sampled frame');
    };
  };

  // Reload and writer takeover can start a transition on the next paint.
  // Match capture's finite-animation check, leaving waiting dots running.
  const quietPaints = (p, where) => p.evaluate(`(async()=>{
    const selector=${JSON.stringify(where + ' ' + CONTROL)}, glyph=document.querySelector(selector);
    for(let n=0;n<3;n++){
      await new Promise(done=>requestAnimationFrame(done));
      if(document.getAnimations().some(a=>a.effect?.getTiming().iterations!==Infinity
        && ['running','pending','paused'].includes(a.playState)))return false;
    }
    return !!glyph && glyph===document.querySelector(selector);
  })()`);

  // Hover can itself move the desktop footer as the reply row settles.
  // Check position after hover. The native hit test and press run once.
  const aimRetry = (p, device, where) => until(async () => {
    await centre(p, where + ' ' + CONTROL);
    const { x, y, width, height } = (await look(p, where)).box;
    if (device === 'laptop') {
      await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + width / 2, y: y + height / 2 });
    }
    if (!await quietPaints(p, where)) return false;
    const after = (await look(p, where)).box;
    return width && height && after?.x === x && after.y === y && after.width === width && after.height === height;
  }, 'the refresh button holds its position after aiming');

  // Typed requests have a timed activity line and no message link. Keep the
  // legacy link assertions in pendingShape and the old-message test in 829.
  const recoveryPending = async (p, device, where, root, original) => {
    const activity = await until(() => p.evaluate(`(()=>{
      const sheet=document.querySelector(${JSON.stringify(where)}), glyph=sheet?.querySelector('.cover-footer .cover-refresh-glyph');
      const lines=sheet?.querySelectorAll('.refresh-request-line'), line=lines?.[0], time=line?.querySelector('time');
      if(glyph?.tagName!=='SPAN'||!time?.getClientRects().length||sheet.querySelector('.cover-refresh-status')?.textContent)return null;
      return {count:lines.length,words:line.textContent,ms:time.dataset.ms,stamp:time.dateTime,shown:time.textContent,
        target:line.dataset.coverRefresh,glyphTarget:glyph.closest('.cover-refresh')?.dataset.coverRefresh,
        link:!!glyph.closest('a,[role="link"]')||!!glyph.querySelector('a,[role="link"]'),
        label:glyph.getAttribute('aria-label'),dots:glyph.querySelector('.item-waiting')?.getAttribute('aria-label')};
    })()`), 'pending span and timed line appear together with the error cleared');
    const { sent, receipts } = original ?? await until(() => p.evaluate(
      'window.coverReceipts.length && ({sent:window.coverSends, receipts:window.coverReceipts})'
    ), 'the fixture captured the actual Core receipt');
    const [request] = sent, [receipt] = receipts;
    const { refresh, root_id, cover_revision } = await read(root);
    assert.equal(root_id, root);
    checkExchange(sent, receipts, root, cover_revision);
    assert.equal(receipt.result.message_id, root);
    assert.deepEqual(receipt.result.refresh, refresh, 'same pending request in the receipt and current cover');
    assert.equal(refresh.state, 'pending');
    assert.match(refresh.request_id, /^rq-[0-9a-f]{32}$/);
    assert.equal(refresh.request_message_id, undefined);
    assert.equal(refresh.operation_id, request.operation_id);
    assert.equal(refresh.root_id, root);
    assert.equal(refresh.by, facts.actor);
    assert.equal(refresh.recipient, 'aim-core');
    assert.equal(refresh.observed_revision, request.expected.cover_revision);
    assert.equal(refresh.observed_revision, cover_revision);
    assert.equal(activity.count, 1);
    assert.equal(activity.target, 'aim-next-cover-refresh:' + JSON.stringify([request.instance_id, facts.actor, root]));
    assert.equal(activity.glyphTarget, activity.target);
    assert.equal(activity.link, false);
    assert.ok(activity.shown.trim());
    assert.equal(activity.ms, String(refresh.at_ms));
    assert.equal(activity.stamp, new Date(refresh.at_ms).toISOString());
    assert.equal(activity.words, `You asked ${refresh.recipient} to refresh the cover · ${activity.shown}`);
    assert.equal(activity.label, `Awaiting ${refresh.recipient}’s new cover`);
    assert.equal(activity.dots, activity.label);
    const state = await look(p, where);
    assert.equal(state.tag, 'SPAN');
    assert.equal(state.href, null);
    assert.equal(state.pending, 'true');
    assert.equal(state.status, '');
    assert.equal(state.dots, 3);
    assert.deepEqual(state.animation, Array(3).fill(state.reduced ? 'none' : 'item-waiting'));
    geometry(state, device);
    observations.push({ name: 'item 738 pending recovery', root, refresh, activity, state });
    return { sent, receipts };
  };

  for (const device of ['laptop', 'phone-320', 'phone-375', 'phone']) for (const theme of ['light', 'dark']) {
    for (const failure of ['offline', 'storage', 'unavailable', 'missing', 'readonly', 'lost']) await check(`reading item 738 ${failure} ${device} ${theme}: honest failure, exact retry and unchanged cover`, async () => {
      const topic = `refresh738-${failure}-${device}-${theme}`, ids = await setup(topic);
      if (failure === 'unavailable') await write(topic, ids.root, { stands: 'Human latest cover' }, 'human', facts.actor);
      if (failure === 'missing') await write(topic, ids.root, { stands: null, waiting: [], payload: null }, 'clear');
      const openCover = await read(ids.root);
      const init = GATE + (failure === 'storage' ? `
{const keep=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k.startsWith('aim-next-cover-refresh:'))throw Error('Fixture read-only storage');return keep.call(this,k,v)}}` : '');
      let p, closed = false;
      const end = async state => {
        const result = await control({ method: 'item_738_end', state, operation_id: topic + '-end-' + state });
        assert.equal(result.status, 'committed');
      };
      try {
        p = await open(topic, device, topic, ids.root, init);
        await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        const heldWriting = await keepWriting(p, device, 'sheet');
        if (failure === 'readonly') { await end('archived'); closed = true; }
        if (failure === 'missing') {
          assert.equal((await read(ids.root)).cover, null);
          assert.equal(await p.evaluate(`Boolean(document.querySelector('#messages .cover-refresh-glyph'))`), false, 'missing cover advertises no rewrite');
          await centre(p, `#messages .reply-stack[data-stack="${ids.root}"]`);
          await capture(p, topic + '-missing');
          assert.equal(await p.evaluate('window.coverSends.length'), 0);
          await write(topic, ids.root, { stands: 'Actual writer supplies a new cover' }, 'new-cover');
          await show(p, device, topic, ids, 'sheet');
          assert.deepEqual(p.errors, []); return;
        }
        // Archive hides waiting questions and payload choice context. Compare
        // the entire refusal in that state, then the entire open cover again.
        const before = closed ? await read(ids.root) : openCover;
        const checkInitialDraft = await watchDraft(p, heldWriting);
        const where = await recoverySheet(p, device, topic, ids.root, 'initial');
        if (failure === 'offline' || failure === 'lost') await p.evaluate(`window.coverGate=${JSON.stringify(failure)}`);
        await activate(p, device, where + ' ' + CONTROL, device === 'laptop');
        if (failure === 'lost') {
          await until(async () => (await read(ids.root)).refresh?.state === 'pending', 'lost transport response still has a real Core pending record');
          const { sent, receipts } = await recoveryPending(p, device, where, ids.root);
          await assertWriting(p, 'sheet', heldWriting, 'lost response preserves exact writing and To');
          assert.deepEqual(originalCover(await read(ids.root)), originalCover(before));
          await capture(p, topic + '-lost-response');
          await checkInitialDraft();
          await p.close(); p = await open(topic + '-reload', device, topic, ids.root, GATE);
          await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
          await recoverySheet(p, device, topic, ids.root, 'lost reload');
          await recoveryPending(p, device, where, ids.root, { sent, receipts });
          await assertWriting(p, 'sheet', heldWriting, 'lost response reload preserves writing and To');
          assert.equal(await p.evaluate('window.coverSends.length'), 0, 'reload reconciles without a duplicate prompt');
          await until(() => quietPaints(p, where), 'the reloaded pending cover finishes its transitions');
          await capture(p, topic + '-reload');
          observations.push({ name: 'item 738 actual lost receipt', topic, device, theme, sent, receipts, pending: await read(ids.root) });
          assert.deepEqual(p.errors, []); return;
        }
        await until(async () => { const state = await look(p, where); return state.busy !== 'true' && Boolean(state.status); }, 'honest error appears beside original cover');
        await assertWriting(p, 'sheet', heldWriting, 'refusal preserves exact writing and To');
        const failed = await look(p, where); geometry(failed, device);
        if (failure === 'storage') { assert.match(failed.status, /Nothing was sent/); assert.equal(await p.evaluate('window.coverSends.length'), 0); }
        else if (failure === 'readonly') assert.match(failed.status, /archived/);
        else if (failure === 'unavailable') assert.match(failed.status, /No available cover writer/);
        else assert.match(failed.status, /not confirmed/);
        assert.equal((await read(ids.root)).refresh, null);
        assert.deepEqual(originalCover(await read(ids.root)), originalCover(before));
        await capture(p, topic + '-error');
        await checkInitialDraft();
        const { sent, receipts } = await p.evaluate('({sent:window.coverSends,receipts:window.coverReceipts})');
        checkExchange(sent, receipts, ids.root, before.cover_revision, failure);
        await p.close(); p = await open(topic + '-reload', device, topic, ids.root, GATE);
        await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        await recoverySheet(p, device, topic, ids.root, 'refusal reload');
        await assertWriting(p, 'sheet', heldWriting, 'refused reload preserves exact writing and To');
        const checkRetryDraft = await watchDraft(p, heldWriting);
        if (failure === 'readonly') {
          await end('open'); closed = false;
          assert.deepEqual(originalCover(await read(ids.root)), originalCover(openCover), 'reopening restores the full cover after refusal');
        }
        if (failure === 'unavailable') {
          await write(topic, ids.root, { stands: 'Actual agent takes over' }, 'takeover');
          await until(async () => (await look(p, where)).words.includes('Actual agent takes over'), 'actual new writer reaches the page before a fresh deliberate retry');
        }
        // Read-only storage failure made no envelope. An unconfirmed transport
        // request retains its original operation, authority and revision.
        {
          if (device === 'laptop' || failure === 'unavailable') await aimRetry(p, device, where);
          await activate(p, device, where + ' ' + CONTROL);
          await until(async () => (await read(ids.root)).refresh?.state === 'pending', 'deliberate retry records actual pending');
          if (failure === 'offline') assert.deepEqual(await p.evaluate('window.coverSends'), sent, 'reload retries the same complete envelope');
          await recoveryPending(p, device, where, ids.root);
          await assertWriting(p, 'sheet', heldWriting, 'exact retry preserves writing and To');
          await capture(p, topic + '-retry');
        }
        await checkRetryDraft();
        observations.push({ name: 'item 738 failure boundary', topic, failure, device, theme, failed, sent, receipts });
        assert.deepEqual(p.errors, []);
      } finally { if (p) await p.close(); if (closed) await end('open'); }
    });
  }

  await check('reading item 738 applied source controls: lost pending, forbidden visible label, undersized target and missing keyboard stop each fail the actual assertion, exact restore', async () => {
    // A new request has pending dots but no link. Only an old message-backed
    // request can exercise native keyboard navigation to the published Ask.
    const seedRequest = async (topic, legacy) => {
      const ids = await setup(topic), operation_id = topic + '-request';
      const r = await control({ method: legacy ? 'item_738_legacy' : 'stack_act', kind: 'stack.cover_refresh',
        sender: facts.actor, message_id: ids.root, args: {}, operation_id });
      assert.equal(r.status, 'committed');
      assert.equal(r.recorded, true);
      assert.equal(r.result.coalesced, false);
      const { refresh, cover_revision, root_id } = await read(ids.root);
      assert.deepEqual(refresh, r.result.refresh);
      assert.equal(root_id, ids.root);
      assert.equal(refresh.operation_id, operation_id);
      assert.equal(refresh.observed_revision, cover_revision);
      assert.equal(refresh.state, 'pending');
      assert.equal(refresh.by, facts.actor);
      assert.equal(refresh.recipient, 'aim-core');
      observations.push({ name: 'item 738 mutation request', topic, refresh });
      if (!legacy) {
        assert.match(refresh.request_id, /^rq-[0-9a-f]{32}$/);
        assert.equal(refresh.request_message_id, undefined);
        assert.equal(refresh.root_id, ids.root);
        return { topic, ids, refresh };
      }
      assert.equal(refresh.request_id, undefined);
      const message = refresh.request_message_id;
      assert.match(message, /^m-[0-9a-f]{32}$/);
      const source_ref = { kind: 'message', id: message };
      const request = await view('source', { source_ref });
      assert.deepEqual(request.source_ref, source_ref);
      assert.equal(request.topic_id, topic);
      assert.equal(request.reply_to, ids.root);
      assert.equal(request.author, facts.actor);
      assert.equal(request.intent, 'ask');
      assert.deepEqual(request.addressees, [refresh.recipient]);
      assert.ok(request.body.startsWith("Please rewrite this dossier's cover") && request.body.includes(ids.root));
      return { topic, ids, refresh, body: request.body, href: '?' + new URLSearchParams({ topic, message }) };
    };
    const current = await seedRequest('refresh738-mutants', false);

    const tapOn = async (p, selector) => { await centre(p, selector); await press(p, 'phone', selector); };
    const painted = (p, selector) => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`);
    // Open Deep dive on the sheet first. Reader shares that preference, so
    // its summary can keep native focus when it reveals the same footer.
    const reveal = async (p, root) => {
      const where = scope('sheet', root), toggle = where + ' > .cover-deep-row > .cover-deep-toggle';
      const state = () => p.evaluate(`(()=>{
        const button=document.querySelector(${JSON.stringify(toggle)}), sheet=button?.closest('.dossier-cover');
        const body=sheet?.querySelector('.cover-footer .cover-refresh-glyph')?.closest('.cover-deep-body');
        return body && {id:body.id,hidden:body.hidden,controls:button.getAttribute('aria-controls'),expanded:button.getAttribute('aria-expanded')};
      })()`);
      const before = await until(state, 'the refresh footer belongs to this Deep dive');
      assert.ok(before.id && before.id === before.controls);
      assert.equal(before.expanded, String(!before.hidden));
      if (before.hidden) await tapOn(p, toggle);
      await until(async () => {
        const now = await state();
        return now?.expanded === 'true' && !now.hidden && now.controls === now.id && painted(p, where + ' ' + CONTROL);
      }, 'native Deep dive reveals the actual footer');
      return where;
    };
    const readerWords = p => p.evaluate(`import('/message-format.mjs').then(({drawnText}) => {
      const host=document.querySelector('#reader[open] #source-body');
      return host?.querySelector(':scope > [data-start]') ? drawnText(host) : null;
    })`);
    const showAnswer = async (p, ids) => {
      await exposeReply(p, 'phone', ids.root);
      const folded = card(ids.answer) + ' > .message-folded > .folded-words';
      if (await painted(p, folded)) await tapOn(p, folded);
      const preview = card(ids.answer) + ' > .message-preview', editor = '#reply-' + ids.answer + '-writing-body';
      await until(() => painted(p, preview), 'seeded answer visible');
      if (!await painted(p, editor)) {
        await tapOn(p, preview);
        await until(() => painted(p, editor), 'first tap opens this answer’s reply');
      }
      await tapOn(p, preview);
      await until(async () => (await readerWords(p))?.endsWith('The lake opens in May; the road report is linked.'), 'Reader on the actual answer');
    };

    const failure = (prefix, actual = false, expected = true) => error =>
      error.code === 'ERR_ASSERTION' && error.actual === actual && error.expected === expected && error.message.startsWith(prefix);
    const visual = (state, mutant) => {
      const shape = () => {
        assert.equal(state.tag, 'SPAN', 'typed request stays pending');
        assert.equal(state.pending, 'true');
        assert.equal(state.dots, 3);
        assert.deepEqual(state.animation, Array(3).fill(state.reduced ? 'none' : 'item-waiting'));
      };
      const label = () => assert.equal(state.status, '', 'no visible pending label');
      assert.equal(state.href, null);
      if (mutant === 'lost-pending') {
        assert.deepEqual([state.pending, state.dots, state.svg], ['false', 0, 'refresh']);
        assert.throws(shape, failure('typed request stays pending', 'BUTTON', 'SPAN'));
      } else shape();
      if (mutant === 'visible-text') assert.throws(label, failure('no visible pending label', 'Awaiting new cover', ''));
      else label();
      if (mutant === 'small-target') {
        assert.deepEqual([state.box.width, state.box.height], [1, 1]);
        assert.throws(() => geometry(state, 'phone'), failure('target width (targetTolerancePx738=1)'));
      } else geometry(state, 'phone');
    };

    const keyboard = async (p, phase, mutant, name, legacy) => {
      const entry = phase === 'reader-source-entry', where = scope('reader', legacy.ids.root);
      const selector = where + ' ' + CONTROL;
      // Keep the Ask attachment button present on blur. Otherwise the empty
      // field removes the next native Tab stop while WebKit is entering it.
      const note = !entry && engine === 'webkit' ? 'Unsent cover note' : null;
      const field = scope('sheet', legacy.ids.root) + ' .cover-ask-field';
      const readNote = () => p.evaluate(`document.querySelector(${JSON.stringify(field)})?.value`);
      if (note) {
        await until(() => painted(p, field + ':enabled'), 'the cover Ask field is ready');
        assert.equal(await readNote(), '');
        await centre(p, field);
        await tap(p, field, 'centre');
        assert.ok(await p.evaluate(`document.activeElement===document.querySelector(${JSON.stringify(field)})`));
        await p.send('Input.insertText', { text: note });
        assert.equal(await readNote(), note, 'unsent cover note');
      }
      await showAnswer(p, legacy.ids);
      const focused = id => p.evaluate(`document.activeElement.id===${JSON.stringify(id)}`);
      if (entry) {
        await tapOn(p, '#reader-cover-line');
      } else {
        // With the cover still closed, the preceding stop is its summary.
        // Establish that exact starting point even on touch WebKit.
        if (!await focused('source-body')) await tapOn(p, '#source-body > [data-start]:not(.md-quote)');
        assert.ok(await focused('source-body'));
        await p.key('Tab', 8);
        assert.ok(await focused('reader-cover-line'));
        await p.key('Enter');
      }
      await until(() => painted(p, selector), 'expanded Reader shows the same Deep dive footer');
      const state = await look(p, where);
      pendingShape(state);
      geometry(state, 'phone');
      assert.equal(state.href, legacy.href);
      const tabIndex = await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).tabIndex`);
      let held;
      if (entry) {
        held = await keepWriting(p, 'phone', 'reader');
        await writingComparison(p, 'phone', 'reader', name);
        await assertWriting(p, 'reader', held, 'source entry keeps exact writing and To before navigation');
      }
      assert.ok(await focused(entry ? 'source-body' : 'reader-cover-line'), 'native gesture owns the expected starting focus');
      const start = observations.length;
      const navigation = activate(p, 'phone', selector, true, entry ? 'source' : 'summary');
      if (mutant) {
        const reason = entry ? 'native source Shift-Tab enters previous eligible cover control'
          : mutant === 'reader-tab-boundary' ? 'native summary Tab enters next eligible cover control' : 'native Tab reaches refresh: ';
        await assert.rejects(navigation, failure(reason));
      } else await navigation;
      const seen = observations.slice(start).find(row => row.name === 'item 738 native keyboard');
      const first = seen.receipt.keys.find(key => key.key === 'Tab');
      assert.equal(first?.trusted, true);
      assert.equal(first.shift, entry);
      assert.equal(first.target, entry ? 'ARTICLE#source-body' : 'SUMMARY#reader-cover-line');
      // The outer ledger fault must exercise real Tab before checking the attribute.
      assert.equal(tabIndex, mutant === 'keyboard-target' ? -1 : 0);
      if (note) assert.equal(await readNote(), note, 'native Tab keeps the unsent cover note');
      assert.equal(first.alt, false);
      assert.equal(seen.trace[0].enteredCover, !mutant?.startsWith('reader-'));
      if (mutant) return;
      const pressed = observations.slice(start).find(row => row.name === 'item 738 native key activation');
      assert.ok(pressed.receipt.keys.some(key => key.key === 'Enter' && key.trusted && key.target === 'A#'));
      await until(async () => (await readerWords(p)) === legacy.body, 'the actual published request opens in Reader');
      if (entry) {
        await closeReader(p, 'phone');
        await showAnswer(p, legacy.ids);
        await assertWriting(p, 'reader', held, 'source-entry request navigation and return keep exact writing and To');
      }
    };

    const candidate = await control({ method: 'item_738_runtime', phase: 'restored' });
    assert.equal(candidate.restored, true);
    assert.deepEqual(candidate.hashes, candidate.candidate_hashes);
    for (const phase of ['lost-pending', 'visible-text', 'small-target', 'keyboard-target', ...(engine === 'webkit' ? ['reader-tab-boundary', 'reader-source-entry'] : [])]) {
      const isKey = ['keyboard-target', 'reader-tab-boundary', 'reader-source-entry'].includes(phase);
      const run = async (receipt, expectedPhase) => {
        assert.equal(receipt.phase, expectedPhase);
        assert.equal(receipt.restored, expectedPhase === 'restored');
        const mutant = expectedPhase === phase ? phase : null;
        // Drafts persist across pages. Start each keyboard route on a fresh
        // copy of the same conversation so a prior note cannot change focus.
        const request = isKey ? await seedRequest(`refresh738-${phase}-${expectedPhase}`, true) : current;
        const { topic, ids, refresh } = request;
        const name = isKey ? topic : `${topic}-${phase}-${receipt.phase}`;
        assert.deepEqual(receipt.candidate_hashes, candidate.hashes);
        const changed = Object.keys(candidate.hashes).filter(path => receipt.hashes[path] !== candidate.hashes[path]);
        assert.deepEqual(changed, mutant ? [phase.startsWith('reader-') ? 'reader.mjs' : 'cover-refresh.mjs'] : []);
        assert.deepEqual(Object.keys(receipt.hashes).sort(), Object.keys(candidate.hashes).sort());
        const p = await open(name, 'phone', topic, ids.root, GATE);
        try {
          assert.ok(await p.evaluate(`document.querySelector('script[type="module"][src]').src.includes('/b/${receipt.stamp}/')`));
          const where = await reveal(p, ids.root);
          if (isKey) await keyboard(p, phase, mutant, name, request);
          else {
            await centre(p, where + ' ' + CONTROL);
            // Even the lost-pending mutant must have received this request.
            const when = await until(() => p.evaluate(`(()=>{
              const sheet=document.querySelector(${JSON.stringify(where)}), line=sheet?.querySelector('.refresh-request-line');
              const time=line?.querySelector('time'), target=sheet?.querySelector('.cover-footer .cover-refresh');
              return time?.getClientRects().length && line.dataset.coverRefresh === target?.dataset.coverRefresh && time.dataset.ms;
            })()`), 'the actual typed request reached this footer');
            assert.equal(when, String(refresh.at_ms));
            const state = await look(p, where);
            visual(state, mutant);
            observations.push({ name: 'item 738 visual control', phase, build: receipt.phase, state });
            if (mutant) await capture(p, name);
          }
          assert.deepEqual(await p.evaluate('window.coverSends'), []);
          assert.deepEqual((await read(ids.root)).refresh, refresh);
          assert.deepEqual(p.errors, []);
          observations.push({ name: 'item 738 applied source control', phase, build: receipt.phase, stamp: receipt.stamp });
        } finally { await p.close(); }
      };
      // Compare like with like. Both temporary builds use the public source
      // graph. Finally repeat on the exact restored candidate, compiled or raw.
      await source('control', phase, receipt => run(receipt, 'control'));
      await source(phase, phase, receipt => run(receipt, phase));
      await run(candidate, 'restored');
    }
  });
}
