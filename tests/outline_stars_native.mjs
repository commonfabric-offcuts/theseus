import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import {observeReader, readerSnapshot, assertReaderDestination} from './outline_stars_oracle.mjs';

const WIDTHS = [320, 375, 390, 1280];
// Measured geometry tolerances: 2px absorbs engine rounding but cannot hide a
// missing 12px indent, a 36px touch target, or a row wider than its parent.
const GEOMETRY_TOLERANCE_PX = 2;
const TOUCH_TARGET_TOLERANCE_PX = 0.75;
const row = id => `#outline .ol-dossier[data-dossier-id="${id}"]`;
const outcomeRow = id => `#outline .ol-outcome[data-workspace-id="${id}"]`;
const parentRow = id => `#outline a[data-topic-id="${id}"]`;
const dossierGroup = id => `#outline .ol-dossiers[data-parent-topic-id="${id}"]:not(.ol-pages, .ol-pictures)`;
const CONTRAST_MINIMUM = 4.5;
// Pipeline 1702 (d713d6fa) moved departure refusals to page toasts.
const departureNotices = `[...document.querySelectorAll('.toast-tray .page-toast[data-tone="trouble"] > span')]
  .map(node => node.textContent)`;
const PHONE_TOUCH_HEIGHT = 44;
const REGULAR_DESKTOP_ROW_HEIGHT = 30;

// Canvas resolves computed rgb() and color(srgb …) in the same sRGB space and
// composites translucent layers over the actual rail instead of the document.
function railGeometry({ parentSelector, groupSelector }) {
  const parent = document.querySelector(parentSelector);
  const pr = parent.getBoundingClientRect();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const ink = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true });
  const pixel = () => [...ink.getImageData(0, 0, 1, 1).data];
  const paint = color => { ink.fillStyle = color; ink.fillRect(0, 0, 1, 1); };
  return [...document.querySelectorAll(`${groupSelector} .ol-dossier[data-dossier-id]`)].map(link => {
    const rect = link.getBoundingClientRect();
    const words = link.querySelector('.ol-dossier-words');
    const backgroundLayers = [];
    for (let node = words; node; node = node.parentElement) {
      const color = getComputedStyle(node).backgroundColor;
      backgroundLayers.unshift(color);
    }
    ink.clearRect(0, 0, 1, 1);
    for (const color of backgroundLayers) paint(color);
    const background = pixel();
    const textColor = getComputedStyle(words).color;
    paint(textColor);
    return {
      root: link.dataset.dossierId, left: rect.left - pr.left, right: rect.right - pr.right, height: rect.height,
      color: textColor, parent: getComputedStyle(parent).color, backgroundLayers, background, foreground: pixel(),
      words: words.textContent, label: link.getAttribute('aria-label'), title: link.getAttribute('title'),
      level: link.getAttribute('aria-level'),
    };
  });
}

function luminance(pixel) {
  const [r, g, b] = pixel.slice(0, 3).map(byte => {
    const value = byte / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}

// These probes run in the fixture page, alongside the real journal and Reader.
function refuseDeviceWrites(draftId) {
  const put = IDBObjectStore.prototype.put;
  let failed = 0;
  IDBObjectStore.prototype.put = function (value, ...args) {
    if (this.name === 'editors' && this.transaction.db.name === 'aim-next-pending' &&
        (value.pending ?? [value]).some(row => row.snapshot?.draft?.id === draftId)) {
      failed++;
      throw new DOMException('No device space', 'QuotaExceededError');
    }
    return put.call(this, value, ...args);
  };
  window.item715Restore = () => {
    IDBObjectStore.prototype.put = put;
    return failed;
  };
}

function localReplies(writing) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('aim-next-pending');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const rows = db.transaction('editors').objectStore('editors').getAll();
      rows.onerror = () => reject(rows.error);
      rows.onsuccess = () => resolve(rows.result.flatMap(row => row.pending ?? [row])
        .map(row => row.snapshot).filter(snapshot => snapshot?.draft?.body === writing)
        .map(({draft, context}) => ({id:draft.id, context, body:draft.body})));
      db.close();
    };
  });
}

// A fresh landing can still reposition the feed. Wait for one native press, never retry it.
async function reachableTarget(selector) {
  const link = document.querySelector(selector);
  if (!link || document.body.dataset.ready !== 'true' ||
      document.documentElement.hasAttribute('data-rails-reading')) return false;
  link.scrollIntoView({block:'center',behavior:'instant'});
  const box = link.getBoundingClientRect();
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  const settled = link.getBoundingClientRect();
  return link.isConnected && Math.abs(settled.top - box.top) < 1 && Math.abs(settled.left - box.left) < 1 &&
    link.contains(document.elementFromPoint(box.left + box.width/2, box.top + box.height/2));
}

export async function item715Checks({check, page, until, control, view, facts, shot, observations, evidencePath}) {
  const press = async (p, selector, width) => {
    const target = JSON.stringify(selector);
    await p.evaluate(`document.querySelector(${target}).scrollIntoView({block:'center'})`);
    if (width === 1280) return p.point(selector);
    const b = await p.box(selector), x = b.x+b.width/2, y=b.y+b.height/2;
    assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).contains(document.elementFromPoint(${x},${y}))`), true, 'native touch reaches the intended row');
    await p.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x,y}]});
    await p.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  };
  const up = async (seed, width, theme, label) => {
    const p = await page(label, null, true, {url: facts.origin+'/?topic='+seed.topic, beforeNavigate: async p => {
      await p.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-color-scheme',value:theme}]});
      await p.send('Emulation.setDeviceMetricsOverride', {width,height:900,deviceScaleFactor:1,mobile:width!==1280});
      if(width!==1280) await p.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
    }});
    const outcome = outcomeRow(seed.workspace);
    const disclosure = `${outcome} > .ol-row > .ol-disclosure`;
    await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(outcome)})) &&
      !document.documentElement.hasAttribute('data-rails-reading')`), 'the outcome is drawn in the left rail');
    if (width !== 1280) await press(p, '#rail-open', width);
    if (await p.evaluate(`document.querySelector(${JSON.stringify(disclosure)}).getAttribute('aria-expanded') === 'false'`))
      await press(p, disclosure, width);
    const parent = JSON.stringify(parentRow(seed.topic));
    await until(() => p.evaluate(`Boolean(document.querySelector(${parent})?.getClientRects().length)`),
      'the actual parent topic is visible in its expanded outcome');
    await p.evaluate(`document.querySelector(${parent}).scrollIntoView({block:'nearest'})`);
    await p.evaluate(observeReader);
    await shot(p, label+'-initial'); // actual unmodified baseline, even while the feature is absent
    return p;
  };
  const capture = async (p, label, error = null) => {
    const actual=await p.evaluate(readerSnapshot);
    actual.departureNotices = await p.evaluate(departureNotices);
    actual.departure = await p.evaluate('window.item715Departure ?? null');
    await writeFile(path.join(evidencePath,label+'-state.json'),JSON.stringify({actual,error:error?.stack??null,
      calls:p.calls.map(c=>c.payload),errors:p.errors},null,2));
    await shot(p,label);
    return actual;
  };
  const opened = async (p, root, topic, label) => {
    await until(async () => {
      const state = await p.evaluate(readerSnapshot);
      return state.open && state.source?.id === root && state.context?.sourceRef?.id === root;
    }, 'the ordinary message link opens the canonical root and its reply editor');
    const actual=await capture(p,label);
    assertReaderDestination(actual,root,topic);
    return actual;
  };
  // Item 780 moved plain rail activation to the canonical feed card.
  // An ordinary message link can still open the Reader to work on a reply.
  const landed = async (p, root, topic, label, alternate) => {
    const state = () => p.evaluate(`(() => {
      const selected = document.activeElement?.closest('#messages [data-id]');
      return { root: selected?.dataset.id, visible: Boolean(selected?.getClientRects().length),
        topic: new URL(location.href).searchParams.get('topic'), url: location.href,
        reader: Boolean(document.querySelector('#reader')?.open),
        writing: Boolean(document.querySelector('#new-message-sheet')?.open),
        notices: ${departureNotices} };
    })()`);
    await until(async () => {
      const actual = await state();
      return (actual.root === root || alternate && actual.root === alternate) && actual.topic === topic && actual.visible;
    }, 'the native press selects a dossier card in the feed');
    const actual = await state();
    await writeFile(path.join(evidencePath, label + '-landing.json'), JSON.stringify({actual, expected:{root,topic}}, null, 2));
    await shot(p, label);
    assert.equal(actual.root, root, 'rail landing selects its canonical root');
    assert.equal(actual.reader, false, 'rail landing leaves the Reader closed');
    assert.equal(actual.writing, false, 'rail landing leaves the writing sheet closed');
    return actual;
  };
  const loaded = (p, seed) => until(() => p.evaluate(`(box => box?.dataset.loaded === 'true' &&
    box.getAttribute('aria-busy') === 'false')(document.querySelector(${JSON.stringify(dossierGroup(seed.topic))}))`),
  'the scoped starred dossier read has settled under its parent');
  const act = async (seed, root, kind, args, prefix) => {
    const answer = await control({method:'item715_act',operation_id:prefix+'-'+randomUUID(),message_id:root,kind,args});
    assert.equal(answer.status,'committed','fixture act actually committed');
  };
  for(const width of WIDTHS) for(const theme of ['light','dark']) {
    for(const state of ['available','empty','updates','busy','error','refused','keyboard','read-only','folded','unloaded','guarded','actor-isolation']) {
      // Independent fixtures keep a failed device write from contaminating the reload probe.
      // Report contrast once per viewport after exercising both kinds of departure.
      const contrastFailures = [];
      const exercise = async scenario => {
        const label=`item715-${scenario}-${width}-${theme}`, prefix=label+'-'+randomUUID();
        const seed=await control({method:'item715_seed',operation_id:prefix,empty:state==='empty',read_only:state==='read-only',unloaded:state==='unloaded',cross_topic:state==='guarded'});
        let sourceLinks;
        if (state === 'guarded') {
          const ids = [seed.roots[0], seed.roots[3]];
          const links = ids.map((id, index) => `[Open fixture reply source ${index + 1}](${facts.origin}/?topic=${seed.topic}&message=${id})`);
          const answer = await control({method:'agent_message', operation_id:prefix+'-links', sender:'person',
            topic_id:seed.topic, whole_topic:true, body:links.join('\n\n')});
          assert.equal(answer.status,'committed','the fixture has ordinary message links to both sources');
          sourceLinks = ids.map(id => `#messages [data-id="${answer.result.message_id}"] a[href*="message=${id}"]`);
        }
        const p=await up(seed,width,theme,label);
        let closed=false;
        try {
          await loaded(p,seed);
          if(state==='guarded') await until(()=>p.evaluate(`Boolean(document.querySelector(${JSON.stringify(row(seed.unloaded.root))}))`),'the cross-topic fixture title has loaded');
          const group = dossierGroup(seed.topic);
          const children = JSON.stringify(`${group} .ol-dossier`);
          if(state==='empty') {
            assert.equal(await p.evaluate(`document.querySelectorAll(${JSON.stringify(group)}).length`),1,
              'there is one scoped group for the empty parent');
            assert.equal(await p.evaluate(`document.querySelectorAll(${children}).length`),0,
              'the empty parent adds no dossier');
            await shot(p,label); return;
          }
          const ids = await p.evaluate(`[...document.querySelectorAll(${children})].map(e=>e.dataset.dossierId)`);
          assert.deepEqual(ids,[...seed.roots].reverse(),'newest stars first, equal titles retain separate real identities');
          assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(row(seed.roots[3]))}).textContent.trim()`),'★ Fallback words 3','empty name uses the feed preview');
          await until(() => p.evaluate(`[...document.querySelectorAll(${children})].every(row => row.hasAttribute('aria-level'))`),
            'the outline has assigned its visible rows a tree level');
          const geometry = await p.evaluate(`(${railGeometry})(${JSON.stringify({
            parentSelector: parentRow(seed.topic), groupSelector: dossierGroup(seed.topic),
          })})`);
          await writeFile(path.join(evidencePath,label+'-geometry.json'),JSON.stringify({geometry,GEOMETRY_TOLERANCE_PX,TOUCH_TARGET_TOLERANCE_PX,CONTRAST_MINIMUM},null,2));
          assert.deepEqual(geometry.map(entry => entry.root), ids, 'geometry covers every scoped dossier');
          for (const g of geometry) {
            assert.ok(g.left>=12-GEOMETRY_TOLERANCE_PX,'children are visibly tucked under their parent, tolerance 2px');
            assert.ok(g.right<=GEOMETRY_TOLERANCE_PX,'long titles stay within the parent width, tolerance 2px');
            // Pipeline 1059 (053f6109) sets Regular's 30px desktop rows.
            // The phone drawer still requires a 44px touch target.
            const minHeight = width === 1280 ? REGULAR_DESKTOP_ROW_HEIGHT : PHONE_TOUCH_HEIGHT;
            assert.ok(g.height >= minHeight - TOUCH_TARGET_TOLERANCE_PX,
              `each child is at least ${minHeight}px high, tolerance 0.75px`);
            assert.notEqual(g.color,g.parent,'titles use a distinct theme color');
            assert.equal(g.background[3], 255, 'the sampled rail surface is opaque');
            const a = luminance(g.foreground), b = luminance(g.background);
            const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
            if (ratio < CONTRAST_MINIMUM)
              contrastFailures.push(`ratio ${ratio.toFixed(2)}, ${g.color} on ${g.background.slice(0, 3)}`);
            // Pipeline 1246 (84d76817f) removed native title tooltips.
            assert.ok(g.words && g.label?.startsWith(`Starred dossier: ${g.words}`), 'the full title names the starred dossier');
            assert.equal(g.title, null, 'the title has no native tooltip');
            assert.equal(g.level,state==='read-only'?'4':'3','children are in the outline tree at the topic child level');
          }
          await shot(p,label);
          if(state==='folded') {
            await press(p,`#outline a[data-topic-id="${seed.topic}"]`,width);
            if(width!==1280 && !await p.evaluate("document.getElementById('rail').classList.contains('open')")) await press(p,'#rail-open',width);
            await p.key('ArrowLeft',4);
            await until(()=>p.evaluate(`!document.querySelector('#outline .ol-outcome[data-workspace-id="${seed.workspace}"]').hasAttribute('data-open')`),'native folding hides the parent');
            const before=p.calls.filter(c=>c.payload?.name==='stars'&&c.payload.args?.topic_id===seed.topic).length;
            p.recordResponses();
            await act(seed,seed.roots[3],'stack.name',{name:'Changed while folded'},prefix);
            await until(() => p.responses.some(response =>
              ['stack_positions', 'topic_open_dossiers'].includes(response.payload?.name) &&
              response.payload.args?.topic_id === seed.topic &&
              JSON.stringify(response.body).includes('Changed while folded')),
            'the topic has read back the renamed title while the outline is folded');
            assert.equal(p.calls.filter(c=>c.payload?.name==='stars'&&c.payload.args?.topic_id===seed.topic).length,before,'a folded parent starts no scoped star reads');
            assert.equal(await p.evaluate(`document.querySelectorAll(${children}).length`),
              0, 'folding removes every scoped dossier node');
            await p.key('ArrowRight',4); await loaded(p,seed);
            await until(()=>p.evaluate(`document.querySelector(${JSON.stringify(row(seed.roots[3]))})?.textContent==='★ Changed while folded'`),'unfolding refreshes the title');
          }
          if(state==='unloaded') {
            assert.equal(await p.evaluate(`Boolean(document.querySelector('#outline a[data-topic-id="${seed.unloaded.topic}"]'))`),false,'the old parent is outside the loaded range');
            assert.equal(await p.evaluate(`Boolean(document.querySelector(${JSON.stringify(row(seed.unloaded.root))}))`),false,'an unloaded parent has no orphan title');
            assert.equal(p.calls.some(c=>c.payload?.name==='stars'&&c.payload.args?.topic_id===seed.unloaded.topic),false,'an unloaded parent starts no star read');
            const outcome = outcomeRow(seed.workspace);
            const expand = `${outcome} .ol-topic-more[aria-expanded="false"]:not([hidden])`;
            if (await p.evaluate(`Boolean(document.querySelector(${JSON.stringify(expand)})?.getClientRects().length)`)) await press(p,expand,width);
            await press(p,`${outcome} .ol-core-more`,width);
            const olderParent = JSON.stringify(parentRow(seed.unloaded.topic));
            await until(() => p.evaluate(`Boolean(document.querySelector(${olderParent})?.getClientRects().length)`),
              'native More topics brings the old parent');
            await p.evaluate(`document.querySelector(${olderParent}).scrollIntoView({block:'center'})`);
            await loaded(p,seed.unloaded);
            assert.equal(await p.evaluate(`Boolean(document.querySelector(${JSON.stringify(row(seed.unloaded.root))})?.getClientRects().length)`),
              true, 'More topics brings the old parent’s own starred dossier');
            assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(row(seed.unloaded.root))}).closest('.ol-dossiers').previousElementSibling.dataset.topicId`),seed.unloaded.topic,'the title belongs to that loaded parent');
          }
          if(state==='guarded') {
            const pressStable = async selector => {
              await until(() => p.evaluate(`(${reachableTarget})(${JSON.stringify(selector)})`),
                'the intended target is stable and reachable before the native press');
              await press(p,selector,width);
            };
            await press(p,row(seed.roots[0]),width);
            await landed(p,seed.roots[0],seed.topic,label+'-original');
            await pressStable(sourceLinks[0]);
            await opened(p,seed.roots[0],seed.topic,label+'-original-reader');
            await p.point('#writing-body');
            const fault=await control({method:'item715_save_fault',enabled:true});
            assert.equal(fault.enabled,true,'isolated save refusal is installed before typing');
            const writing='Exact words kept for this original dossier — '+prefix;
            await p.send('Input.insertText',{text:writing}); await p.key('Escape');
            await until(()=>p.evaluate('!document.getElementById("reader").open'),'Escape keeps the reply and closes its Reader');
            if(width!==1280) await press(p,'#rail-open',width);
            await press(p,row(seed.roots[3]),width);
            const sameLanding=await landed(p,seed.roots[3],seed.topic,label+'-same-topic');
            assert.equal(sameLanding.notices.some(words => words.includes('not confirmed saved')),false,
              'same-topic landing does not invoke the leave-topic guard');
            await pressStable(sourceLinks[1]);
            const same=await opened(p,seed.roots[3],seed.topic,label+'-same-topic-reader');
            assert.equal(same.writing,'','another source does not inherit the original reply');
            await p.key('Escape');
            await until(()=>p.evaluate('!document.getElementById("reader").open'),'close the other source');
            if(width!==1280) await press(p,'#rail-open',width);
            await press(p,row(seed.roots[0]),width);
            await landed(p,seed.roots[0],seed.topic,label+'-returned');
            await pressStable(sourceLinks[0]);
            const returned=await opened(p,seed.roots[0],seed.topic,label+'-returned-reader');
            assert.equal(returned.writing,writing,'returning to the original source retains exact writing and destination');
            await p.key('Escape');
            await until(()=>p.evaluate('!document.getElementById("reader").open'),'close before leaving the topic');
            if(width!==1280) await press(p,'#rail-open',width);
            // Both paths must exercise a real refused Core save, even when leaving succeeds.
            const remoteFailure = await until(async () => {
              const status = await control({method:'item715_save_fault',enabled:true});
              return status.refused > fault.refused && status;
            }, 'Core refused a save before the cross-topic press');
            // Escape already kept this Reader reply. Fail only its device writes on departure.
            const draftId=await p.evaluate('window.item715Reader.sessions.reply.draft.id');
            assert.ok(draftId);
            if (scenario === 'guarded') await p.evaluate(`(${refuseDeviceWrites})(${JSON.stringify(draftId)})`);
            // Observe the navigation result for the exact destination.
            await p.evaluate(`(async expected => {
              const entry = document.querySelector('script[type="module"][src]').src;
              const {TopicNavigation} = await import(new URL('topic-navigation.mjs', entry).href);
              const open = TopicNavigation.prototype.openTarget;
              window.item715Departure = null;
              TopicNavigation.prototype.openTarget = function(destination, ...args) {
                const moved = open.call(this, destination, ...args);
                if (destination.id === expected) void moved.then(
                  result => { window.item715Departure = {destination, result}; },
                  error => { window.item715Departure = {destination, error:error.message}; });
                return moved;
              };
            })(${JSON.stringify(seed.unloaded.topic)})`);
            await press(p,row(seed.unloaded.root),width);
            // Distinguish a refused remote save from a failed local transaction.
            const departure = await until(() => p.evaluate('window.item715Departure'),
              'the native cross-topic press settles its departure guard', 20000);
            assert.equal(departure.destination.message, seed.unloaded.root, 'the press asked for the exact other dossier');
            const editor = (topic, id) => view('editor_state',{source_ref:{kind:'message',id},topic_id:topic,limit:10,unsent:true});
            const originView = () => editor(seed.topic, seed.roots[0]);
            const otherView = () => editor(seed.unloaded.topic, seed.unloaded.root);
            if (scenario === 'guarded-local') {
              // The server still refuses every save. Return through the outline from a fresh document.
              assert.equal(departure.result,true,'a successful local keep permits the exact requested move');
              const allowed = await landed(p,seed.unloaded.root,seed.unloaded.topic,label+'-local-only');
              assert.deepEqual(allowed.notices, [], 'a successful local keep shows no false refusal before reload');
              assert.ok(!(await otherView()).draft?.body,'the other topic receives no draft');
              await p.evaluate('window.item715OldDocument=true');
              await p.send('Page.reload');
              await until(()=>p.evaluate(`!window.item715OldDocument && document.body?.dataset.ready === 'true'`).catch(()=>false),
                'the destination reloads in a fresh document');
              assert.equal(await p.evaluate("new URL(location.href).searchParams.get('topic')"),seed.unloaded.topic);
              const journal = await p.evaluate(`(${localReplies})(${JSON.stringify(writing)})`);
              assert.deepEqual(journal,[{id:draftId,context:returned.context,body:writing}]);
              await p.evaluate(observeReader);
              if(width!==1280) await pressStable('#rail-open');
              await loaded(p,seed);
              await pressStable(row(seed.roots[0]));
              await landed(p,seed.roots[0],seed.topic,label+'-local-return');
              await pressStable(sourceLinks[0]);
              const recovered=await opened(p,seed.roots[0],seed.topic,label+'-local-recovery');
              assert.equal(recovered.writing,writing,'fresh Reader recovers the exact local text');
              assert.equal(await p.evaluate('window.item715Reader.sessions.reply.draft.id'),draftId);
              assert.deepEqual(recovered.context,returned.context);
              const core=await originView();
              assert.ok(!core.draft?.body,'Core did not supply the recovered text');
              assert.ok(!(await otherView()).draft?.body);
              assert.equal(p.calls.some(c=>c.payload?.kind==='message.send'),false);
              assert.equal(p.calls.some(c=>c.payload?.kind==='draft.save' && c.payload.args?.body===writing &&
                (c.payload.args.topic_id!==seed.topic || c.payload.args.source_ref?.id!==seed.roots[0])),false);
              observations.push({name:'item715 local recovery',label,departure,draftId,writing,fault,remoteFailure,core,journal,recovered});
              assert.deepEqual(p.errors,[]);
              return;
            }
            const failedWrites=await p.evaluate('window.item715Restore()');
            assert.ok(failedWrites>0,'the original editor write actually failed');
            assert.match(departure.error ?? '', /could not be saved on this device.*Free space and try again/, 'the local failure stops the move with a recovery action');
            await until(() => p.evaluate(`(expected => [...document.querySelectorAll('.toast-tray .page-toast[data-tone="trouble"] > span')]
              .some(notice => notice.textContent === expected && notice.getClientRects().length &&
                getComputedStyle(notice).visibility === 'visible'))(${JSON.stringify(departure.error)})`),
              'the departure refusal is visible with its exact reason');
            const originalRowState = `(()=>{
              const rail=document.getElementById('rail'), parent=document.querySelector('#outline a[data-topic-id="${seed.topic}"]'),
                group=document.querySelector(${JSON.stringify(group)}),
                original=group?.querySelector('.ol-dossier[data-dossier-id="${seed.roots[0]}"]');
              const visible=e=>Boolean(e && e.getClientRects().length && !e.closest('[inert]') && getComputedStyle(e).visibility==='visible');
              const actual={drawerOpen:rail?.classList.contains('open')??false,topic:new URL(location.href).searchParams.get('topic'),
                parentPresent:Boolean(parent),parentVisible:visible(parent),groupPresent:Boolean(group),
                parentTopic:group?.previousElementSibling?.dataset.topicId??null,loaded:group?.dataset.loaded??null,busy:group?.getAttribute('aria-busy')??null,
                rowPresent:Boolean(original),rowVisible:visible(original),dossier:original?.dataset.dossierId??null,
                href:original?.dataset.href??null,notice:group?.textContent??null};
              actual.ready=actual.topic===${JSON.stringify(seed.topic)} && actual.parentVisible && actual.parentTopic===${JSON.stringify(seed.topic)} &&
                actual.loaded==='true' && actual.busy==='false' && actual.rowVisible && actual.dossier===${JSON.stringify(seed.roots[0])};
              return actual;
            })()`;
            const captureOriginalRow = async (phase, actual, error = null) => {
              await writeFile(path.join(evidencePath,label+'-'+phase+'-navigation-state.json'),JSON.stringify({actual,
                expected:{topic:seed.topic,dossier:seed.roots[0]},error:error?.stack??null},null,2));
              observations.push({name:'item715 guarded original row readiness',label,phase,actual});
              await shot(p,label+'-'+phase+'-navigation');
            };
            await captureOriginalRow('cross-topic-refused', await p.evaluate(originalRowState));
            const refused=await capture(p,label+'-cross-topic-refused');
            assert.equal(new URL(refused.url).searchParams.get('topic'),seed.topic,'refusal keeps the original topic');
            assert.equal(refused.open,false,'refusal opens no Reader in the other topic');
            assert.equal(refused.writing,writing,'refusal retains the exact writing');
            assert.deepEqual(refused.context.sourceRef,{kind:'message',id:seed.roots[0]},'refusal keeps the original reply source');
            assert.equal(refused.context.topicId,seed.topic,'refusal keeps the exact reply destination');
            assert.equal(p.calls.some(c=>c.payload?.kind==='message.send'),false,'pressing a title sends no writing');
            // On a phone, the refusal notice can cover the dossier when the
            // outline reopens. Dismiss this attempt's notice before retrying.
            if (width !== 1280) {
              const dismiss = await p.evaluate(`(expected => {
                const tray = document.querySelector('body > .toast-tray');
                const index = [...(tray?.children ?? [])].findIndex(toast =>
                  toast.matches('.page-toast[data-tone="trouble"]') &&
                  toast.querySelector(':scope > span')?.textContent === expected);
                return index < 0 ? null : 'body > .toast-tray > .page-toast:nth-child(' + (index + 1) +
                  ') > button[aria-label="Dismiss notice"]';
              })(${JSON.stringify(departure.error)})`);
              if (dismiss) {
                await press(p, dismiss, width);
                await until(() => p.evaluate(`!(${departureNotices}).includes(${JSON.stringify(departure.error)})`),
                  'the native dismissal closes the recorded departure notice');
              }
            }
            const restored=await control({method:'item715_save_fault',enabled:false});
            assert.ok(restored.refused>fault.refused,'the guard encountered an actual failed save');
            const afterRestoration = await p.evaluate(originalRowState);
            await captureOriginalRow('fault-restored', afterRestoration);
            // A refused link press also closes the phone drawer and removes its children.
            if(width!==1280 && !afterRestoration.drawerOpen) await press(p,'#rail-open',width);
            let readiness;
            try {
              await until(async () => {
                readiness = await p.evaluate(originalRowState);
                return readiness.ready;
              },
                'the original topic has its loaded, nonbusy, visible original dossier row after native drawer reopening');
            } catch(error) {
              await captureOriginalRow('unsupported-original-row', readiness ?? await p.evaluate(originalRowState), error);
              throw error;
            }
            // Keep the exact ready sample before another background read can mark the group busy.
            await captureOriginalRow('original-row-ready', readiness);
            await press(p,row(seed.roots[0]),width);
            await landed(p,seed.roots[0],seed.topic,label+'-original-after-refusal');
            await pressStable(sourceLinks[0]);
            const kept=await opened(p,seed.roots[0],seed.topic,label+'-writing-kept');
            assert.equal(kept.writing,writing,'the original reply remains readable after the guard');
            await p.key('Escape');
            await until(()=>p.evaluate('!document.getElementById("reader").open'),'close before retrying the actual destination');
            if(width!==1280) await press(p,'#rail-open',width);
            await press(p,row(seed.unloaded.root),width);
            await until(()=>p.evaluate(`new URL(location.href).searchParams.get('topic')===${JSON.stringify(seed.unloaded.topic)} && document.body.dataset.ready==='true'`),'the restored save allows the actual destination');
            const retried = await landed(p,seed.unloaded.root,seed.unloaded.topic,label+'-cross-topic-restored');
            assert.deepEqual(retried.notices, [], 'the successful retry leaves no refusal on the destination');
            const destination = await otherView();
            assert.ok(!destination.draft?.body,'the new topic inherits no original writing');
            const saved = await until(async () => {
              const original = await originView();
              return original.draft?.body === writing && original;
            }, 'Core eventually saves the original writing after retry', 20000);
            assert.equal(p.calls.some(c=>c.payload?.kind==='message.send'),false);
            assert.equal(saved.draft.body,writing,'Core holds the exact original writing after the allowed move');
            assert.equal(saved.draft.id,draftId,'the committed draft belongs to the same editor');
            assert.deepEqual(saved.source_ref,{kind:'message',id:seed.roots[0]});
            assert.deepEqual(saved.destination,{topic_id:seed.topic});
            observations.push({name:'item715 same-topic and cross-topic writing',label,fault,remoteFailure,restored,failedWrites,departure,draftId,writing,saved});
          }
          if(state==='actor-isolation') {
            assert.deepEqual(p.errors,[]);
            await capture(p,label+'-primary-before-close');
            await p.close(); closed=true;
            await control({method:'server_stop'});
            Object.assign(facts,await control({method:'server_start',as_actor:'fixture-715-other'}));
            let q;
            try {
              q=await up(seed,width,theme,label+'-other-actor'); await loaded(q,seed);
              assert.equal(await q.evaluate(`document.querySelectorAll('#outline .ol-dossier').length`),0,'the other actor inherits no personal star or private title');
              await q.close(); q=null;
              const removed=await control({method:'item715_access',workspace:seed.workspace,operation_id:prefix+'-remove'});
              assert.equal(removed.status,'committed','membership actually removed');
              q=await page(label+'-denied',null,true,{url:facts.origin+'/?topic='+seed.topic,allowStartupError:true,beforeNavigate:async p=>{
                await p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]});
                await p.send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width!==1280});
              }});
              await until(()=>q.evaluate(`!document.getElementById('app-status').hidden && document.getElementById('app-status').textContent.length>0`),'actual denied membership is shown');
              assert.equal(await q.evaluate(`document.querySelectorAll('#outline .ol-dossier').length`),0,'a denied actor sees no titles from the previous actor');
              assert.deepEqual(q.errors,[]);
              await shot(q,label+'-denied');
            } catch(error) {
              if(q) await capture(q,label+'-actor-failure',error);
              throw error;
            } finally {
              await q?.close(); await control({method:'server_stop'}); Object.assign(facts,await control({method:'server_start'}));
            }
          }
          if(state==='actor-isolation') {
            assert.equal(contrastFailures.length, 0, `distinct text meets 4.5:1 contrast in its theme (${contrastFailures[0]})`);
            return;
          }
          if(state==='updates') {
            await act(seed,seed.roots[3],'stack.name',{name:'Renamed live'},prefix);
            await until(()=>p.evaluate(`document.querySelector(${JSON.stringify(row(seed.roots[3]))})?.textContent==='★ Renamed live'`),'rename arrives live');
            await act(seed,seed.roots[3],'message.star',{starred:false},prefix);
            await until(()=>p.evaluate(`!document.querySelector(${JSON.stringify(row(seed.roots[3]))})`),'unstar removes the title live');
            await act(seed,seed.roots[3],'message.star',{starred:true},prefix);
            await until(()=>p.evaluate(`Boolean(document.querySelector(${JSON.stringify(row(seed.roots[3]))}))`),'star restores that actual dossier live');
          }
          if(['busy','error','refused'].includes(state)) {
            let intercepted=false;
            p.intercept(payload=>payload?.name==='stars'&&payload.args?.topic_id===seed.topic ? (intercepted=true) : false);
            await act(seed,seed.roots[3],'stack.name',{name:'After held read'},prefix);
            await until(()=>p.held.length>0,'the actual scoped read response is held');
            assert.equal(intercepted,true);
            const scoped = JSON.stringify(group);
            assert.equal(await p.evaluate(`document.querySelector(${scoped}).getAttribute('aria-busy')`),'true','busy is exposed without discarding confirmed titles');
            assert.equal(await p.evaluate(`document.querySelectorAll(${children}).length`),4,'busy keeps confirmed titles');
            await shot(p,label+'-held');
            const held=p.held.shift(); p.intercept(null);
            if(state==='busy') await p.release(held);
            else {
              const answer={instance_id:facts.instance_id,error:{code:state==='refused'?'FORBIDDEN':'DATABASE_BUSY',message:'Scoped read unavailable',retryable:state==='error'}};
              if(held.route) await held.route.fulfill({status:200,json:answer});
              else await p.send('Fetch.fulfillRequest',{requestId:held.event.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/json'}],body:Buffer.from(JSON.stringify(answer)).toString('base64')});
              const retry = `${group} button[data-retry]`;
              await until(()=>p.evaluate(`document.querySelector(${scoped}).getAttribute('aria-busy')==='false'`),'the scoped read settled');
              assert.equal(await p.evaluate(`Boolean(document.querySelector(${JSON.stringify(retry)}))`),state==='refused','only a refusal offers local recovery');
              assert.equal(await p.evaluate(`document.querySelectorAll(${children}).length`),state==='refused'?0:4,'denied clears private titles; an ordinary read error keeps confirmed titles');
              await shot(p,label+'-recovery');
              if(state==='refused') await press(p,retry,width);
            }
            await until(()=>p.evaluate(`document.querySelector(${JSON.stringify(row(seed.roots[3]))})?.textContent==='★ After held read'`),'recovery reads the new title');
          }
          if(state==='keyboard') {
            await press(p,`#outline a[data-topic-id="${seed.topic}"]`,width);
            // A phone move closes its drawer; reopening gives the same row its keys.
            if(width!==1280 && !await p.evaluate("document.getElementById('rail').classList.contains('open')")) await press(p,'#rail-open',width);
            await p.key('ArrowDown');
            await until(()=>p.evaluate(`document.activeElement?.dataset.dossierId===${JSON.stringify(seed.roots[3])}`),'native Down reaches the first child');
            await p.key('ArrowLeft');
            assert.equal(await p.evaluate('document.activeElement?.dataset.topicId'),seed.topic,'Left returns to the actual parent');
            await p.key('ArrowDown'); await p.key('Enter');
          } else if(['available','read-only','folded','unloaded'].includes(state)) {
            await press(p,row(state==='unloaded'?seed.unloaded.root:seed.roots[3]),width);
          }
          if(['available','keyboard','read-only','folded','unloaded'].includes(state)) {
            await landed(p,state==='unloaded'?seed.unloaded.root:seed.roots[3],state==='unloaded'?seed.unloaded.topic:seed.topic,label+'-landed');
          }
          assert.deepEqual(p.errors,[]);
          assert.equal(contrastFailures.length, 0, `distinct text meets 4.5:1 contrast in its theme (${contrastFailures[0]})`);
        } catch(error) {
          if(!closed) await capture(p,label+'-failure-before-close',error);
          throw error;
        } finally {
          if(state==='guarded') await control({method:'item715_save_fault',enabled:false});
          if(!closed) await p.close();
        }
      };
      await check(`rail item 715 ${state} at ${width} ${theme}, geometry tolerance 2px and touch tolerance 0.75px`,async()=>{
        if (state === 'guarded') await exercise('guarded-local');
        await exercise(state);
      });
    }
  }
  const mutations = [
    {name:'indent',file:'rail-dense.css',from:'.ol-dossiers{margin:0 0 .1rem 1.15rem}',to:'.ol-dossiers{margin:0 0 .1rem 0}',expected:/tucked/},
    {name:'touch',file:'rail-dense.css',from:'height:auto;min-height:var(--rail-touch-row);line-height:var(--rail-touch-row);',
      to:'height:30px;min-height:30px;line-height:30px;',expected:/44px/},
    {name:'color',file:'rail-dense.css',from:'color:color-mix(in srgb,var(--warn) 88%,var(--ink));',
      to:'color:var(--ink);',expected:/distinct/},
    {name:'route',file:'outline-dossiers.mjs',from:'this.outline.open(landing, link.starTitle);',
      to:'this.outline.open({ ...landing, message: state.stars.find(s => s.dossier.id !== id).dossier.id }, link.starTitle);',expected:/canonical root/},
  ];
  const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
  for(const mutation of mutations) await check(`rail item 715 applied ${mutation.name} source mutant and restored control`,async()=>{
    const source=new URL('../web/'+mutation.file,import.meta.url), original=await readFile(source);
    assert.equal(original.toString().split(mutation.from).length-1,1,'the intended source mutant applies exactly once');
    const changed=Buffer.from(original.toString().replace(mutation.from,mutation.to));
    const evidence=path.join(evidencePath,'item715-mutants',mutation.name);
    await mkdir(evidence,{recursive:true});
    await writeFile(path.join(evidence,'original-source.txt'),original);
    await writeFile(path.join(evidence,'mutated-source.txt'),changed);
    const probe=async phase=>{
      // A fresh operation identity and a fresh native page for every mutant/control.
      const label='item715-'+mutation.name+'-'+phase, seed=await control({method:'item715_seed', operation_id:label+'-'+randomUUID(), read_only:mutation.name==='color'});
      const p=await up(seed,390,'dark',label);
      try {
        await loaded(p,seed);
        const g=await p.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(row(seed.roots[3]))}),b=e.getBoundingClientRect(),p=e.closest('.ol-dossiers').previousElementSibling.getBoundingClientRect();return {indent:b.left-p.left,height:b.height,color:getComputedStyle(e).color,token:getComputedStyle(e).getPropertyValue('--warn').trim()}})()`);
        await writeFile(path.join(evidence,label+'-geometry.json'),JSON.stringify({phase,g,GEOMETRY_TOLERANCE_PX,TOUCH_TARGET_TOLERANCE_PX},null,2));
        await capture(p,label+'-before-assertion');
        if(mutation.name==='indent') assert.ok(g.indent>=12-GEOMETRY_TOLERANCE_PX,'children are tucked under the parent, tolerance 2px');
        if(mutation.name==='touch') assert.ok(g.height>=44-TOUCH_TARGET_TOLERANCE_PX,'44px touch target, tolerance 0.75px');
        if(mutation.name==='color') {
          const parent=await p.evaluate(`getComputedStyle(document.querySelector('#outline a[data-topic-id=\"${seed.topic}\"]')).color`);
          assert.notEqual(g.color,parent,'the dossier title has a distinct readable color from its parent');
        }
        if(mutation.name==='route') {
          await press(p,row(seed.roots[3]),390);
          await landed(p,seed.roots[3],seed.topic,label+'-canonical-root',seed.roots[2]);
        }
        await shot(p,label);
        assert.deepEqual(p.errors,[]);
      } catch(error) {
        await capture(p,label+'-failure-before-close',error);
        throw error;
      } finally {await p.close();}
    };
    await control({method:'server_stop'});
    let failure;
    try {
      await writeFile(source,changed);
      assert.equal(digest(await readFile(source)),digest(changed),'mutant bytes actually applied');
      Object.assign(facts,await control({method:'server_start'}));
      try {await probe('mutant');} catch(error) {failure=error;}
      assert.ok(failure && failure.code==='ERR_ASSERTION' && mutation.expected.test(failure.message),'the intended native assertion kills the applied source mutant: '+String(failure));
    } finally {
      await writeFile(source,original);
      assert.equal(digest(await readFile(source)),digest(original),'source restored byte for byte');
      await writeFile(path.join(evidence,'restored-source.txt'),await readFile(source));
      await control({method:'server_stop'});
      Object.assign(facts,await control({method:'server_start'}));
    }
    await probe('restored');
    const record={name:'item715 applied source mutant',mutant:mutation.name,file:mutation.file,original:digest(original),mutated:digest(changed),restored:digest(await readFile(source)),failure:failure.message,control:'passed'};
    observations.push(record); await writeFile(path.join(evidence,'verdict.json'),JSON.stringify(record,null,2));
  });

}
