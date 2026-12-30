import { seedMessage } from './posting_seed.mjs';
import assert from 'node:assert/strict';
import { teamBarChecks } from './team_bar_native.mjs';
import { expectReaderMessage, readAgentMessage } from './new_line_native.mjs';
import { pngPixels, paintedBand } from './png-bands.mjs';

// WebKit blends native selection with the Pointer Light below it. Sample its
// most frequent color on this line and verify it is an actual RGB blend.
function webKitSelectionPaint(image, x, rect, selected, hover) {
  const counts = new Map();
  for (let y = Math.ceil(rect.y); y < Math.floor(rect.y + rect.height); y++) {
    const color = image.pixel(Math.floor(x), y).join(',');
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  const [sample] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [''];
  const actual = sample.split(',').map(Number);
  const isBlendOf = color => {
    const delta = color.map((value, index) => value - hover[index]);
    const weight = delta.reduce((sum, value, index) => sum + value * (actual[index] - hover[index]), 0) /
      delta.reduce((sum, value) => sum + value * value, 0);
    return actual.length === 3 && weight > 0 && weight <= 1 &&
      actual.every((value, index) => Math.abs(value - hover[index] - weight * delta[index]) <= 1);
  };
  assert.ok(isBlendOf(selected), `WebKit selection paint ${actual} blends ${selected} with ${hover}`);
  assert.equal(isBlendOf([255, 0, 255]), false, 'the captured selection is not a blend of the wrong color');
  return actual;
}

function selectionChangeBand(before, after, x, top, bottom) {
  const columns = [0, -1, 1, -2, 2].map(offset => Math.floor(x) + offset);
  const rows = [];
  for (let y = Math.max(0, Math.floor(top)); y < Math.min(after.height, Math.ceil(bottom)); y++) {
    for (const column of columns) {
      const previous = before.pixel(column, y);
      if (after.pixel(column, y).some((value, index) => value !== previous[index])) {
        rows.push(y);
        break;
      }
    }
  }
  return rows.length ? { top: rows[0], bottom: rows.at(-1) + 1, height: rows.at(-1) + 1 - rows[0] } : null;
}

export async function readingColorsCheck({ check, page, until, facts, view, control, field, shot, observations }) {
  await teamBarChecks({ check, page, until, facts, view, control, shot });
  await check('colors reading colors distinguish authors and preserve source geometry', async () => {
    const failures=[];
    const expect=(ok,why)=>{if(!ok)failures.push(why);};
    const rgb=s=>s.match(/[\d.]+/g).slice(0,3).map(Number);
    const contrast=(a,b)=>{
      const luminance=color=>color.match(/[\d.]+/g).slice(0,3).map(Number).map(c=>{c/=255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;}).reduce((s,c,i)=>s+c*[.2126,.7152,.0722][i],0);
      const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);
    };
    // The neutral page (docs/reading-colors.md): never the green that is Fable's card.
    const neutral={light:'rgb(239, 240, 240)',dark:'rgb(37, 43, 46)'};
    for(const theme of ['dark','light']) {
      const original=await seedMessage(control, {method:'agent_message',operation_id:'reading-colors-original-'+theme,body:'Original other author '+theme+'.'});
      const p=await page('reading-colors-'+theme,null,true,{beforeNavigate:p=>p.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:theme}]})});
      // A card in a reply stack has no border of its own: its edge is its box-shadow, the 2px ring when it is the current
      // message (docs/reply-stacks.md, "The look"). edge is that ring's colour in a stack, else the border's.
      const style=s=>p.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(s)}),c=getComputedStyle(e),stacked=Boolean(e.closest('.reply-stack:not(.only-new *)'));
        return {background:c.backgroundColor,color:c.color,border:c.borderColor,outline:c.outlineStyle,stacked,shadow:c.boxShadow,
          edge:stacked?(c.boxShadow.match(/rgba?\\([^)]*\\)/)||[c.borderColor])[0]:c.borderColor}})()`);
      const own=`#messages [data-id="${facts.sources[1].id}"]`;
      const readOwn = async ({ touch = false } = {}) => {
        const card = `#messages .message-card[data-id="${facts.sources[1].id}"]`;
        await p.unfold(own);
        const press = async selector => {
          await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`), 'visible ' + selector);
          await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
          if (!touch) {
            await p.point(selector);
            return;
          }
          // A mouse moving onto the phone cue can move the card under the
          // pointer. Tap the visible control as a finger does on this page.
          const point = await until(() => p.evaluate(`(() => {
            const button = document.querySelector(${JSON.stringify(selector)});
            const box = button?.getBoundingClientRect();
            if (!box?.width || !box.height) return null;
            const x = box.left + box.width / 2, y = box.top + box.height / 2;
            return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
          })()`), 'the phone tap hits ' + selector);
          await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
          await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        if (await p.evaluate(`document.querySelector(${JSON.stringify(card)})?.dataset.folded === 'true'`)) {
          await press(card + ' > .message-folded > .folded-words');
          await until(() => p.evaluate(`document.querySelector(${JSON.stringify(card)})?.dataset.folded !== 'true'`), 'Source 1 unfolds');
          await p.unfold(own);
        }
        const firstCall = p.calls.length;
        await press(card + ' > .message-preview-cue');
        await expectReaderMessage(p, until, firstCall, facts.sources[1].id, 'Source 1 exact passage.');
        assert.equal(await p.evaluate("document.querySelector('#source-body').textContent.startsWith('Source 1 exact passage.')"), true, 'full Source 1');
        await until(() => p.evaluate("document.getAnimations().filter(x=>x.effect?.getTiming().iterations!==Infinity).every(a=>a.playState!=='running')"), 'settled Reader');
      };
      // The person's own long card answers their first message, so it sits in that message's reply stack, folded away under the agents' later replies.
      await until(()=>p.evaluate(`Boolean(document.querySelector(${JSON.stringify(own)}))`),'own card drawn');
      await p.unfold(own);
      // The quiet words on the message's own color: ↑ Previous · ↓ Next at its
      // end, shown on a phone (docs/reader.md), read there and the window put back.
      const endHint=async()=>{
        await p.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
        await until(()=>p.evaluate("document.querySelector('#reader .reader-end')?.getClientRects().length>0"),'the end line on a phone');
        const words=await style('.reader-end .end-step'),pane=await style('.reading-pane');
        await p.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
        await until(()=>p.evaluate("!matchMedia('(max-width: 760px)').matches&&document.getAnimations().filter(x=>x.effect?.getTiming().iterations!==Infinity).every(animation=>animation.playState!=='running')"),'the window put back');
        return {color:words.color,background:pane.background};
      };
      const initialOwn=await style(own),initialOther=await style(`#messages [data-id="${original.result.message_id}"]`);
      expect(initialOwn.background==='rgb(0, 0, 0)'&&initialOther.background!=='rgb(0, 0, 0)',theme+': initial paint distinguishes own and other');
      const incoming=await seedMessage(control, {method:'agent_message',operation_id:'reading-colors-'+theme,body:'Other author for reading colors '+theme+'.'});
      const other=`#messages [data-id="${incoming.result.message_id}"]`;
      await until(()=>p.evaluate(`Boolean(document.querySelector(${JSON.stringify(other)}))`),'other author arrival rendered');
      await p.evaluate(`document.querySelector(${JSON.stringify(own)}).scrollIntoView({block:'center'})`);
      await p.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2});
      const ownRest=await style(own),otherRest=await style(other);
      const secondary=await p.evaluate(`[...document.querySelector(${JSON.stringify(own)}).querySelectorAll('.message-time,.message-preview-cue')].map(e=>({text:e.textContent,color:getComputedStyle(e).color}))`);
      expect(secondary.length===2,theme+': own long card has timestamp and excerpt cue');
      expect(ownRest.background==='rgb(0, 0, 0)',theme+': own card is black at rest');
      expect(ownRest.background!==otherRest.background,theme+': other arrival does not get own fill');
      // In a stack no card has a border at rest; the fill above tells the person's own from another's.
      expect(ownRest.stacked||ownRest.border!==otherRest.border,theme+': own border is distinct at rest');
      for(const c of [ownRest,...secondary])expect(contrast(c.color,'rgb(0, 0, 0)')>=4.5,theme+': all own-card text readable on black');
      await shot(p,'reading-colors-'+theme+'-cards-rest');
      await p.point(own,'move');const ownHover=await style(own);
      // Tony's own card stays black under the pointer, exactly as live; only
      // its edge changes (its border, or in a stack its ring), and no side of it grows an edge or bar.
      expect(ownHover.background==='rgb(0, 0, 0)',theme+': own card stays black on hover');
      expect(ownHover.border!==ownRest.border||ownHover.shadow!==ownRest.shadow,theme+': own hover has a visible change '+JSON.stringify([ownRest,ownHover]));
      // A long card read in place scrolls inside itself, and the browser draws its scrollbar inside the card's right edge:
      // a classic one, or an overlay one for a moment after the card scrolls (the hosted runner shows either). It is
      // the browser's, not an edge or bar of the page's, so it is hidden while both sides are sampled.
      await p.evaluate(`document.head.append(Object.assign(document.createElement('style'),{id:'check-no-scrollbars',textContent:'#messages *{scrollbar-width:none!important}'}))`);
      const ownBox=await p.box(own),hoverPixels0=pngPixels(Buffer.from((await p.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
      await p.evaluate(`document.getElementById('check-no-scrollbars').remove()`);
      const midY=Math.round(ownBox.y+ownBox.height/2),black=rgb(ownHover.background);
      const pad=(from,to)=>Array.from({length:to-from},(_,k)=>({x:from+k,px:hoverPixels0.pixel(from+k,midY)}));
      // Any pixel that is not the card's black is named, with what the page draws there.
      const bad=[...pad(Math.ceil(ownBox.x)+3,Math.ceil(ownBox.x)+14),...pad(Math.floor(ownBox.x+ownBox.width)-14,Math.floor(ownBox.x+ownBox.width)-3)].filter(({px})=>!px.every((v,i)=>v===black[i]));
      const there=bad.length?await p.evaluate(`(()=>{const e=document.elementFromPoint(${bad[0].x},${midY});return e&&{tag:e.tagName,id:e.id,cls:String(e.className),own:e===document.querySelector(${JSON.stringify(own)})}})()`):null;
      expect(!bad.length,theme+': the hovered card is black on both sides, with no edge or bar'+(bad.length?' '+JSON.stringify({bad:bad.slice(0,6),count:bad.length,midY,box:ownBox,there}):''));
      await shot(p,'reading-colors-'+theme+'-cards');
      await p.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2});
      // Each lit card's bar buttons follow it in the Tab order (docs/interaction.md), so a card takes up to four stops.
      // From the control just before it, as its stack opened lays it out (docs/reply-stacks.md).
      await p.evaluate(`(()=>{const o=document.querySelector(${JSON.stringify(own)}),all=[...document.querySelectorAll('button,input,textarea,a[href],[tabindex]:not([tabindex="-1"])')].filter(e=>!e.disabled&&!e.closest('[inert]')&&e.getClientRects().length&&!e.contains(o)&&o.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_PRECEDING);all.at(-1).focus({preventScroll:true})})()`);
      for(let n=0;n<8&&!await p.evaluate(`document.activeElement.matches(${JSON.stringify(own)})`);n++)await p.key('Tab');
      assert.equal(await p.evaluate(`document.activeElement.matches(${JSON.stringify(own)})`),true,'own message reachable by native Tab: '+await p.evaluate(`(()=>{const o=document.querySelector(${JSON.stringify(own)}),a=document.activeElement,s=o.closest('.reply-stack');return JSON.stringify({own:{tag:o.tagName,hidden:o.hidden,tab:o.tabIndex,rects:o.getClientRects().length,inert:Boolean(o.closest('[inert]')),fold:s?.dataset.fold,head:s?.dataset.headOpen,cls:o.className},active:{tag:a.tagName,id:a.id,cls:a.className,text:a.textContent.slice(0,40)}})})()`));
      // On its own a focused card wears the focus outline; in a reply stack the stack's look draws the focus instead
      // (docs/reply-stacks.md, "The look"): the card's own ring in the focus colour, and no second ring round the folder,
      // as selecting a message takes the stack's ring away (web/stack-look.css).
      const focusShown=await p.evaluate(`(()=>{const o=document.querySelector(${JSON.stringify(own)}),s=o.closest('.reply-stack'),probe=document.createElement('span');
        probe.style.color='var(--focus)';document.body.append(probe);const focus=getComputedStyle(probe).color;probe.remove();
        return s?getComputedStyle(o).boxShadow.includes(focus)&&!getComputedStyle(s).boxShadow.includes(focus):getComputedStyle(o).outlineStyle==='solid'})()`);
      expect(focusShown,theme+': keyboard focus stays visible on own black card');
      await p.evaluate(`document.querySelector(${JSON.stringify(other)}).scrollIntoView({block:'center'})`);
      await p.point(other,'move');const topicHover=await style(other);
      // Any card but your own shows a ring under the pointer, one color on all four sides, that stands out from its
      // hover fill. Outside a stack it is neutral (docs/reading-colors.md). In a stack it is the current message's ring,
      // and which colour that ring should be is not settled: docs/reading-colors.md (item 91b) asks for a neutral grey,
      // docs/reply-stacks.md (items 342 and 430) for the one focus-coloured ring, which is what the page draws. Until a
      // person decides, this check asserts neither colour in a stack, only that the ring is there and shows.
      const ring=rgb(topicHover.edge);
      expect(/^rgb\(\d+, \d+, \d+\)$/.test(topicHover.edge)&&topicHover.edge!==otherRest.edge,theme+`: a hovered agent card is ringed alike on all four sides (${otherRest.edge} to ${topicHover.edge})`);
      expect((topicHover.stacked||Math.max(...ring)-Math.min(...ring)<=20)&&contrast(topicHover.edge,topicHover.background)>=3,theme+`: the ring is neutral and shows on the hover fill (${topicHover.edge} on ${topicHover.background})`);
      // Sample a real space between source words: an opaque article background
      // can hide the pane's correct computed color.
      const behindWords=async()=>{
        const point = await p.evaluate(`(() => {
          const body = document.querySelector('#source-body');
          const words = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
          for (let node; (node = words.nextNode());) {
            if (!node.parentElement.closest('[data-start]')) continue;
            const match = /\\S \\S/.exec(node.data);
            if (!match) continue;
            const range = document.createRange();
            range.setStart(node, match.index + 1);
            range.setEnd(node, match.index + 2);
            const box = range.getBoundingClientRect();
            if (box.width && box.height)
              return { x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2) };
          }
          return null;
        })()`);
        assert.ok(point, 'a visible space between words of the Reader source');
        const pixels=pngPixels(Buffer.from((await p.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
        assert.ok(point.x>=0&&point.x<pixels.width&&point.y>=0&&point.y<pixels.height,'source background sample is inside the screenshot');
        return {point,pixel:pixels.pixel(point.x,point.y)};
      };
      const painted=(sample,background)=>sample.pixel.length===3&&sample.pixel.every((v,i)=>v===rgb(background)[i]);
      // An agent's message is read on its card's color under the pointer: the
      // card just pressed. Every other source is read on the neutral page.
      await readAgentMessage(p, until, incoming.result.message_id, 'Other author for reading colors ' + theme + '.');
      await until(()=>p.evaluate(`document.querySelector('#reader').open&&document.querySelector('#source-body').textContent.includes('Other author for reading colors')`),'the agent message is open');
      await until(()=>p.evaluate("document.getAnimations().filter(x=>x.effect?.getTiming().iterations!==Infinity).every(animation=>animation.playState!=='running')"),'settled reader');
      const agentSource=await style('.reading-pane'),agentSample=await behindWords();
      expect(agentSource.background===topicHover.background,theme+': an agent message is read on its card hover color');
      expect(painted(agentSample,topicHover.background),theme+': painted background behind the agent message words matches its card hover');
      const agentHint=await endHint();
      expect(contrast(agentHint.color,agentHint.background)>=4.5,theme+': the end line\'s contrast on the agent color is at least 4.5:1');
      await shot(p,'reading-colors-'+theme+'-agent-source');
      await p.point('#reader-close');
      await until(()=>p.evaluate('!document.querySelector("#reader").open'),'agent message Reader closed');
      await readOwn();
      const hint=await endHint(),hintContrast=contrast(hint.color,hint.background);
      expect(hintContrast>=4.5,theme+': the end line\'s contrast is at least 4.5:1');
      const geometry=()=>p.evaluate(`['#source-body','#writing-body'].map(s=>{const e=document.querySelector(s),r=e.getBoundingClientRect();return {s,x:r.x,y:r.y,width:r.width,height:r.height,scrollHeight:e.scrollHeight,text:e.value??e.textContent}})`);
      const before=await geometry(),writing=await style('#writing-body'),source=await style('.reading-pane');
      expect(source.background===neutral[theme],theme+': the person\'s own message is read on the neutral page, not an agent\'s color');
      const {point:backgroundPoint,pixel:sourcePixel}=await behindWords();
      expect(painted({pixel:sourcePixel},neutral[theme]),theme+': painted background behind source words is the neutral page');
      const target = await p.evaluate(`(() => {
        const body = document.querySelector('#source-body');
        const bounds = body.getBoundingClientRect();
        for (const passage of body.querySelectorAll('[data-start]')) {
          const range = document.createRange();
          const words = document.createTreeWalker(passage, NodeFilter.SHOW_TEXT);
          const rects = [];
          while (words.nextNode()) {
            range.selectNodeContents(words.currentNode);
            rects.push(...[...range.getClientRects()].filter(rect => rect.width > 10));
          }
          const first = rects[0];
          if (!first || first.top < bounds.top ||
              !rects.some(rect => rect.top >= first.bottom - 1 && rect.bottom <= bounds.bottom)) continue;
          return { start: passage.dataset.start, x: first.left + 2, y: first.top + first.height / 2 };
        }
        return null;
      })()`);
      assert.ok(target, 'a visible source passage wraps onto a second line');
      await p.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:target.x,y:target.y});
      const lit = '#source-body .hover-quote[data-start="' + target.start + '"]';
      await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(lit)}))`), 'pointer lights the wrapped passage');
      const hovered = await style(lit);
      // Pointer Light paints the passage's line bands as CSS gradients.
      // Engines without the line field put the color on the passage itself.
      const hoverBackground = await p.evaluate(`(() => {
        const passage = document.querySelector(${JSON.stringify(lit)});
        const boxes = [passage, ...passage.querySelectorAll('*'), passage.closest('#source-body')];
        const paint = boxes.map(box => getComputedStyle(box).backgroundImage).join(';');
        return paint.match(/linear-gradient\\((rgb\\([^)]*\\))/)?.[1] ?? getComputedStyle(passage).backgroundColor;
      })()`);
      expect(hoverBackground==='rgb(94, 97, 96)',theme+': own passage uses the same grey as the feed');
      expect(contrast(hovered.color,hoverBackground)>=4.5,theme+': passage hover text readable');
      const coverage=await p.evaluate(`(()=>{const s=document.querySelector(${JSON.stringify(lit)}),range=document.createRange();range.selectNodeContents(s);const rects=r=>[...r].map(b=>({x:b.x,y:b.y,width:b.width,height:b.height}));return {text:s.textContent,span:rects(s.getClientRects()),textRange:rects(range.getClientRects()),lineHeight:getComputedStyle(s).lineHeight,paddingTop:getComputedStyle(s).paddingTop,paddingBottom:getComputedStyle(s).paddingBottom}})()`);
      const hoverPixels=pngPixels(Buffer.from((await p.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
      await shot(p,'reading-colors-'+theme+'-hover');
      assert.deepEqual(await geometry(),before,'hover cannot move or rewrap source/writing');
      assert.deepEqual(await style('#writing-body'),writing,'hover cannot recolor writing');
      // Native partial drag starts inside one passage and ends inside the next.
      const drag = await p.evaluate(`(() => {
        const lit = document.querySelector(${JSON.stringify(lit)});
        let next = lit.nextElementSibling;
        while (next && !next.hasAttribute('data-start')) next = next.nextElementSibling;
        if (!next) throw new Error('The wrapped passage has no following source passage');
        const point = (passage, offset, end = false) => {
          const words = document.createTreeWalker(passage, NodeFilter.SHOW_TEXT);
          for (let node; (node = words.nextNode()); offset -= node.length) {
            if (offset >= node.length) continue;
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            const box = range.getBoundingClientRect();
            const x = end ? box.right - 0.25 : box.left + 0.25;
            const y = box.top + box.height / 2;
            const hit = document.elementFromPoint(x, y);
            return { x, y, hit: passage.contains(hit), start: passage.dataset.start, ink: node.data.slice(offset, offset + 8) };
          }
          throw new Error('Selection endpoint falls outside the source passage');
        };
        return { from: point(lit, 2), to: point(next, 8, true), existing: getSelection()?.toString() };
      })()`);
      assert.ok(drag.from.hit && drag.to.hit, 'native drag endpoints hit the two source passages: ' + JSON.stringify(drag));
      const { from, to } = drag;
      await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
      await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', buttons: 1, clickCount: 1 });
      for (let n = 1; n <= 8; n++)
        await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * n / 8, y: from.y + (to.y - from.y) * n / 8, button: 'left', buttons: 1 });
      await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
      await p.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
      const selection = await p.evaluate(`(() => {
        const selected = getSelection();
        const range = selected.rangeCount ? selected.getRangeAt(0) : null;
        const passageOf = node => (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)
          ?.closest('[data-start]');
        const focus = passageOf(selected.focusNode);
        const following = range?.cloneRange();
        if (focus && following) following.setStart(focus, 0);
        const boxes = part => part ? [...part.getClientRects()].map(box => ({ x: box.x, y: box.y, width: box.width, height: box.height })) : [];
        return { text: selected.toString(), anchor: passageOf(selected.anchorNode)?.dataset.start,
          focus: focus?.dataset.start, rects: boxes(range), following: boxes(following) };
      })()`);
      assert.ok(selection.text.length > 5, 'native drag selected source text: ' + JSON.stringify({ drag, selection }));
      assert.deepEqual([selection.anchor, selection.focus], [from.start, to.start], 'native selection spans the exact source passages');
      const selectionColor=await p.evaluate(`getComputedStyle(document.querySelector('#source-body [data-start]'),'::selection').backgroundColor`);
      const selectionPixels=pngPixels(Buffer.from((await p.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
      await shot(p,'reading-colors-'+theme+'-selection');
      const bands=[], lines=new Set();
      const lineHeight = parseFloat(coverage.lineHeight);
      const hoverPaint = rgb(hoverBackground), nativePaint = rgb(selectionColor);
      const textRects = coverage.textRange.filter(rect => rect.width > 10);
      for(const rect of textRects) {
        const shared=selection.rects.find(r=>Math.abs(r.y-rect.y)<1&&Math.min(r.x+r.width,rect.x+rect.width)-Math.max(r.x,rect.x)>10);
        if(!shared)continue;
        const x=(Math.max(shared.x,rect.x)+Math.min(shared.x+shared.width,rect.x+rect.width))/2;
        // Look beyond adjacent lines so excessive paint cannot pass merely
        // because the scan clipped it to the desired selection height.
        const margin = 2 * lineHeight, top = rect.y - margin, bottom = rect.y + rect.height + margin;
        const hover = paintedBand(hoverPixels, x, top, bottom, hoverPaint);
        let selectedPaint = nativePaint;
        let selected;
        if (p.selectionWithinHover) {
          // Compare only columns where the drag does not paint the following
          // passage. Scan past both edges of the wrapped passage at these columns.
          const column = Math.floor(x);
          assert.ok(column >= 2 && column + 2 < selectionPixels.width, 'the paint samples are inside the screenshot');
          assert.ok(selection.following.some(box => box.width > 0) && selection.following.every(box =>
            box.x >= column + 3 || box.x + box.width <= column - 2),
          'the paint samples miss the selected text in the following passage');
          selectedPaint = webKitSelectionPaint(selectionPixels, x, shared, nativePaint, hoverPaint);
          // Any selection pixels outside the hover blend with a different
          // background. Detect those changes without requiring the inside RGB.
          selected = selectionChangeBand(hoverPixels, selectionPixels, x, top, bottom);
        } else {
          selected = paintedBand(selectionPixels, x, top, bottom, selectedPaint);
        }
        assert.ok(hover&&selected,'pixel instrument finds both native paint bands: '+
          JSON.stringify({x,rect,shared,hover,selected,hoverPaint:hoverBackground,selectedPaint}));
        assert.equal(paintedBand(selectionPixels,x,top,bottom,[255,0,255]),null,'wrong-color negative control is not a selection');
        const insideTop = rect.y + rect.height / 4, insideBottom = rect.y + rect.height * 3 / 4;
        const hoverInterior = paintedBand(hoverPixels, x, insideTop, insideBottom, hoverPaint);
        const selectionInterior = paintedBand(selectionPixels, x, insideTop, insideBottom, selectedPaint);
        assert.ok(hoverInterior && selectionInterior,
          'both screenshots paint inside the line being measured: ' + JSON.stringify({ rect, hover, selected }));
        bands.push({x,hover,selected});
        lines.add(rect.y);
      }
      assert.ok(lines.size>=2,'wrapped hover is measured on both lines');
      // Pointer Light fills the full row on every wrapped line. A partial
      // native selection can meet the first line at one x and the second at
      // another, so combine its measured vertical bounds from both samples.
      const selectedTop = Math.min(...bands.map(({ selected }) => selected.top));
      const selectedBottom = Math.max(...bands.map(({ selected }) => selected.bottom));
      const lineCenters = textRects.map(rect => rect.y + rect.height / 2);
      const passageTop = Math.min(...lineCenters) - lineHeight / 2;
      const passageBottom = Math.max(...lineCenters) + lineHeight / 2;
      for (const { hover, selected } of bands) {
        if (p.selectionWithinHover) {
          expect(hover.top <= selected.top && selected.bottom <= hover.bottom, theme+
            `: the hover covers native selection (hover ${hover.top}-${hover.bottom}, selection ${selected.top}-${selected.bottom})`);
          expect(Math.abs(hover.top - passageTop) <= 1 && Math.abs(hover.bottom - passageBottom) <= 1, theme+
            `: the hover fills just the wrapped lines (hover ${hover.top}-${hover.bottom}, lines ${passageTop}-${passageBottom})`);
        } else expect(Math.abs(hover.top - selectedTop) <= 1 && Math.abs(hover.bottom - selectedBottom) <= 1, theme+
          `: hover and native selection match in height across the wrapped passage (hover ${hover.top}-${hover.bottom}, selection ${selectedTop}-${selectedBottom})`);
      }
      const previous=await field(p);await p.key('Enter');
      assert.equal(await field(p),previous+'> '+selection.text.split('\n').join('\n> ')+'\n\n','native partial selection quotes exactly');
      await p.key('z',4);assert.equal(await field(p),previous,'Undo restores the draft');
      // The Reader closes once its writing is kept on this device; until then
      // it is modal and a press on the card behind it lands on the Reader.
      await p.point('#reader-close');
      await until(()=>p.evaluate('!document.querySelector("#reader").open'),'Reader closed');
      // A Notebook page is read in the Reader at a revision (as it stands it opens in the composer, docs/decks.md).
      const notebook = await view('memory_current', { item_id: 'fixture-notebook' });
      assert.equal(notebook.source_ref.id, 'fixture-notebook', 'the seeded Notebook page');
      await p.send('Page.navigate', { url: `${facts.origin}/?topic=t1&page=${encodeURIComponent(notebook.source_ref.id)}&revision=${notebook.source_ref.revision}` });
      await until(() => p.evaluate(`document.body.dataset.ready === 'true' && document.querySelector('#reader').open &&
        document.querySelector('#reader-title').textContent === 'Image Notebook' &&
        document.querySelector('#source-body').textContent.includes('Notebook passage to quote.')`), 'the seeded Notebook revision is open');
      expect((await style('.reading-pane')).background===neutral[theme],theme+': a Notebook page is read on the neutral page');
      assert.match(await p.evaluate("document.querySelector('#reader-origin').textContent"),
        new RegExp(`Notebook · revision ${notebook.source_ref.revision}(?!\\d)`), 'the requested Notebook revision is shown');
      await p.point('#reader-close');
      await until(()=>p.evaluate('!document.querySelector("#reader").open'),'Notebook Reader closed');
      await p.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
      await p.send('Emulation.setTouchEmulationEnabled',{enabled:true});
      await p.evaluate(`document.querySelector(${JSON.stringify(own)}).scrollIntoView({block:'center'})`);
      expect((await style(own)).background==='rgb(0, 0, 0)'&&(await style(other)).background!=='rgb(0, 0, 0)',theme+': phone cards distinguish authors');
      assert.equal(await p.evaluate('document.documentElement.scrollWidth<=innerWidth'),true,'phone cards do not overflow horizontally');
      await shot(p,'reading-colors-'+theme+'-phone-cards');
      await readOwn({ touch: true });
      expect((await style('.reading-pane')).background===neutral[theme],theme+': phone Reader keeps the neutral page for the person\'s own message');
      // The laptop steps above usually leave an unsent copy of this reply on this
      // device (unless its idle save went through before the page moved on).
      // The phone Reader looks for earlier copies in the background and offers
      // one it finds, which narrows the writing field. Measure once that search
      // has finished, so the touch alone is compared. WebKit's harness turns
      // touch on in a fresh browser context, whose device keeps no copy.
      await until(()=>p.evaluate("document.querySelector('#reader').dataset.discovered==='true'"),'the Reader has looked for earlier writing');
      const offered=await p.evaluate("!document.querySelector('#review-versions').hidden");
      const phoneBefore=await geometry(),phoneWriting=await field(p),sourceBox=await p.box('#source-body');
      const touch={x:sourceBox.x+10,y:sourceBox.y+10};
      await p.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[touch]});
      await p.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      assert.equal(await field(p),phoneWriting,'plain source touch does not quote');
      assert.equal(p.calls.filter(call=>call.payload?.kind==='message.send').length,0,'nearby interactions never send');
      assert.deepEqual(await geometry(),phoneBefore,'source touch keeps phone writing geometry');
      assert.equal(await p.evaluate('document.querySelector("#reader").scrollWidth<=innerWidth'),true,'phone Reader does not overflow horizontally');
      await shot(p,'reading-colors-'+theme+'-phone-reader');
      observations.push({name:'reading colors',theme,offered,initialOwn,initialOther,ownRest,ownHover,otherRest,secondary,topicHover,agentSource,agentSample,agentHint,source,backgroundPoint,sourcePixel,hint,hintContrast,writing,hovered,coverage,selection,bands});
      assert.deepEqual(p.errors,[]);
      await p.close();
    }
    assert.deepEqual(failures,[],'requested reading colors');
  });
}
