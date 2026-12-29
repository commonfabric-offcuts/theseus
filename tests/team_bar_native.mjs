import assert from 'node:assert/strict';

// The topic's Team is exercised in the colors step because that page runs in
// both Chromium and WebKit. Every press below is a native mouse click or tap.
export async function teamBarChecks({ check, page, until, shot, control, view, facts, prefix = 'colors', onlySpelling = false }) {
  const opener = '#participants .add-chip', label = '#participants .topic-add-team';
  const filter = '#participants .topic-add-row input[aria-label="Find someone to add"]';
  const shown = p => p.evaluate(`!document.querySelector('#participants .people-add').hidden`);
  const word = p => p.evaluate(`document.querySelector('${opener}').getAttribute('aria-label')`);
  const membership = async () => (await view('topic', { topic_id: 't1' })).participants.map(x => x.actor_id).sort();
  // Warp #7715: half a CSS pixel admits engine rounding, not a moved line or
  // an undersized touch control. Each case's fit assertion names this bound.
  const fitTolerancePx = 0.5;
  const fit = p => p.evaluate(`(()=>{const nodes=[...document.querySelectorAll('#topic-team-link,#participants button,#participants input,#participants .notice')].filter(e=>e.getClientRects().length);
    return {sideways:document.documentElement.scrollWidth>innerWidth+${fitTolerancePx},out:nodes.filter(e=>{const b=e.getBoundingClientRect();return b.left<-${fitTolerancePx}||b.right>innerWidth+${fitTolerancePx}}).map(e=>e.textContent||e.tagName),
      small:matchMedia('(pointer:coarse)').matches?nodes.filter(e=>e.matches('#topic-team-link,.add-chip,.people-add button')&&
        (e.matches('.topic-empty-seat')?parseFloat(getComputedStyle(e,'::after').height):e.getBoundingClientRect().height)<44-${fitTolerancePx}).map(e=>e.getAttribute('aria-label')||e.textContent):[]}})()`);
  const place = p => p.evaluate(`['#topic-title','#topic-description'].map(s=>{const e=document.querySelector(s),r=document.createRange();r.selectNodeContents(e);const b=s==='#topic-description'?r.getBoundingClientRect():e.getBoundingClientRect();return [b.x,b.y,b.width,b.height]})`);
  for (const width of [320, 375, 390, 1280]) for (const theme of ['light', 'dark']) {
    const tag = `${width}-${theme}`;
    const setup = async p => {
      if (width < 760) await p.send('Emulation.setTouchEmulationEnabled', { enabled: true });
      await p.send('Emulation.setDeviceMetricsOverride', { width, height: width < 760 ? 844 : 900, deviceScaleFactor: 1, mobile: width < 760 });
      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    };
    const candidate = 'fixture-outside-agent';
    const choice = `#participants .people-chips button[data-id="${candidate}"]`;
    const openPage = async suffix => {
      if (suffix !== 'spelling') {
        const operation = `item-643-candidate-${tag}-${suffix}`;
        const provisioned = await control({ method: 'outcome_change', operation_id: operation, sender: 'fixture-person', workspace_id: 'w1', member: candidate, present: true });
        assert.equal(provisioned.status, 'committed', 'the fixture candidate is on the outcome team');
        if ((await membership()).includes(candidate)) {
          const reset = await control({ method: 'topic_participation', operation_id: operation + '-reset', topic_id: 't1', member: candidate, present: false });
          assert.equal(reset.status, 'committed', 'the fixture candidate is available to add');
        }
      }
      const p = await page(`item-643-${tag}-${suffix}`, null, true, { beforeNavigate: async p => {
        await setup(p);
        if (!['refused', 'error', 'busy'].includes(suffix)) return;
        await p.send('Page.addScriptToEvaluateOnNewDocument', { source: `(()=>{
          const send=window.fetch, state=${JSON.stringify(suffix)};
          window.fetch=async function(resource, options) {
            const request=String(resource).endsWith('/api/command') && options?.body && JSON.parse(options.body);
            if(request?.kind!=='participation.set' || request.args.actor_id!==${JSON.stringify(candidate)})
              return send.call(this,resource,options);
            if(state==='error') throw new TypeError('Fixture connection lost');
            if(state==='busy'){
              window.item643ResponseHeld=true;
              await new Promise(resolve=>window.item643Release=resolve);
            }
            return new Response(JSON.stringify({instance_id:request.instance_id,operation_id:request.operation_id,
              kind:request.kind,status:'rejected',recorded:false,error:{code:'FORBIDDEN',message:'Fixture refused this addition.'}}),
              {headers:{'Content-Type':'application/json'}});
          };
        })()` });
      } });
      await until(() => p.evaluate(`Boolean(document.querySelector('${opener}')?.getClientRects().length)&&Boolean(document.querySelector('#participants .person-pill'))`), 'Team is drawn');
      if (width >= 760) {
        // Notebook and Images moved from the side rail to Knowledge.
        await until(() => p.evaluate(`['#things [data-key="dossiers"]', '[role="tab"][aria-controls="topic-knowledge"]']
          .every(selector => document.querySelector(selector)?.getClientRects().length)`),
        'the Dossiers section and Knowledge tab are drawn before the screenshot');
      }
      await p.evaluate('scrollTo(0,0)'); return p;
    };
    const press = async (p, selector) => {
      await p.evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:'nearest'})`);
      await until(() => p.evaluate(`(e=>{const b=e?.getBoundingClientRect();return b&&e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2))})(document.querySelector(${JSON.stringify(selector)}))`),
        `the native press can reach ${selector}`);
      if (width >= 760) return p.point(selector);
      const b = await p.box(selector);
      await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
      await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const open = async p => {
      await press(p, opener); await until(() => shown(p), 'Add shows the team members');
      await until(() => p.evaluate(`Boolean(document.querySelector('${choice}'))`), 'available team-member pill shows');
    };
    const finishTitlePress = async p => {
      if (await p.evaluate("document.activeElement?.id === 'topic-rename'")) await p.key('Escape');
      await until(() => p.evaluate("document.querySelector('#topic-rename')?.hidden ?? true"), 'the title editor is closed');
    };
    const keepOnDrag = async (p, state) => {
      // Record native press endpoints. Cross-element drags can retarget or
      // suppress click, while the picker must honor where the pointer landed.
      const outside = '#topic-title';
      for (const [from, to, direction] of [[outside, label, 'in'], [label, outside, 'out'], [label, filter, 'choices']]) {
        const a = await p.box(from), b = await p.box(to);
        const start = { x: a.x + a.width / 2, y: a.y + a.height / 2 };
        const end = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        await p.evaluate(`(([from, to]) => {
          window.item643Gesture = {};
          for (const [type, selector] of [['pointerdown', from], ['pointerup', to]]) {
            document.addEventListener(type, event => {
              const landed = document.elementFromPoint(event.clientX, event.clientY);
              window.item643Gesture[type] = {
                trusted: event.isTrusted,
                landed: Boolean(landed?.closest(selector)),
                inside: Boolean(landed?.closest('#participants')),
              };
            }, { once: true, capture: true });
          }
        })(${JSON.stringify([from, to])})`);
        await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start });
        await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
        for (let n = 1; n <= 8; n++) await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x + (end.x - start.x) * n / 8, y: start.y + (end.y - start.y) * n / 8, button: 'left', buttons: 1 });
        await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left', buttons: 0, clickCount: 1 });
        const gesture = await p.evaluate('window.item643Gesture');
        assert.deepEqual(gesture.pointerdown, { trusted: true, landed: true, inside: from !== outside }, `${direction}: native press starts at ${from}`);
        assert.deepEqual(gesture.pointerup, { trusted: true, landed: true, inside: to !== outside }, `${direction}: native press ends at ${to}`);
        await shot(p, `item-643-${tag}-${state}-drag-${direction}`);
        assert.equal(await shown(p), true, `${state}: a drag ${direction} keeps the picker open`);
        assert.deepEqual(await fit(p), { sideways: false, out: [], small: [] }, `${tag}: fitTolerancePx=${fitTolerancePx} CSS px for page edges and 44px touch targets`);
      }
    };
    await check(`${prefix} item 643 Team spelling ${tag}`, async () => {
      const p = await openPage('spelling');
      await shot(p, `item-643-${tag}-closed`);
      const caption = await p.evaluate(`(()=>{const e=document.querySelector('#topic-team-link');return [e.textContent,getComputedStyle(e).textTransform]})()`);
      assert.equal(caption[0], 'Agents'); assert.notEqual(caption[1], 'uppercase', 'Agents is drawn in title case');
      assert.deepEqual(await fit(p), { sideways: false, out: [], small: [] }, `${tag}: fitTolerancePx=${fitTolerancePx} CSS px for page edges and 44px touch targets`);
      await p.close();
    });
    if (onlySpelling) continue;
    await check(`${prefix} item 643 Add becomes Done and closes without adding ${tag}`, async () => {
      const p = await openPage('toggle'), before = await membership(), placed = await place(p);
      await open(p);
      await until(() => p.evaluate(`document.activeElement?.matches(${JSON.stringify(filter)})`), 'the name filter has focus');
      await shot(p, `item-643-${tag}-open`);
      assert.equal(await word(p), 'Done', 'the seat is named Done while the team choices show');
      assert.equal(await p.evaluate(`document.querySelector('${opener}').getAttribute('aria-expanded')`), 'true');
      const geometryTolerancePx = 0.5, openedPlace = await place(p);
      for (const [index, selector] of ['#topic-title', '#topic-description'].entries()) {
        for (const [dimension, axis] of ['x', 'y', 'width', 'height'].entries()) {
          const delta = Math.abs(openedPlace[index][dimension] - placed[index][dimension]);
          assert.ok(delta <= geometryTolerancePx, `${tag}: opening keeps ${selector} ${axis} within geometryTolerancePx=${geometryTolerancePx} CSS px; moved ${delta}`);
        }
      }
      assert.deepEqual(await fit(p), { sideways: false, out: [], small: [] }, `${tag}: fitTolerancePx=${fitTolerancePx} CSS px for page edges and 44px touch targets`);
      await p.send('Input.insertText', { text: candidate });
      await until(() => p.evaluate(`(() => {
        const field = document.querySelector(${JSON.stringify(filter)});
        const ids = [...document.querySelectorAll('#participants .people-chips button[data-id]')].map(button => button.dataset.id);
        return document.activeElement === field && field.value === '${candidate}' &&
          ids.length === 1 && ids[0] === '${candidate}';
      })()`), 'typing keeps focus in the filter and reveals the matching choice');
      await press(p, opener); await until(async () => !await shown(p), 'Done closes the choices');
      assert.equal(await word(p), 'Add to this topic');
      assert.equal(await p.evaluate(`document.querySelector('${opener}').getAttribute('aria-expanded')`), 'false');
      assert.deepEqual(await membership(), before, 'filtering and pressing Done do not add anyone');
      await open(p);
      await p.key('Escape'); await until(async () => !await shown(p), 'Escape still closes');
      assert.equal(await p.evaluate(`document.activeElement?.matches('${opener}')`), true, 'Escape returns focus to Add');
      assert.equal(await word(p), 'Add to this topic');
      await p.close();
    });
    await check(`${prefix} item 643 outside closes and inside stays open ${tag}`, async () => {
      const p = await openPage('outside'), before = await membership();
      await open(p); await press(p, label);
      assert.equal(await shown(p), true, 'a press inside never closes');
      await press(p, '#topic-title');
      await until(async () => !await shown(p), 'a click outside closes as Done');
      assert.equal(await word(p), 'Add to this topic');
      assert.deepEqual(await membership(), before, 'outside never adds a team member');
      // The outside press must still do its own work, without a second press.
      await finishTitlePress(p);
      await open(p);
      // Pipeline 1394 (8f768a99) moved New dossier into Dossiers.
      let newDossier = '#things #new-message';
      if (width < 760) {
        await press(p, '#open-dossiers-count');
        await until(() => p.evaluate(`document.querySelector('#open-dossiers-popup')?.open`), 'the outside press opens Dossiers');
        assert.equal(await shown(p), false, 'opening Dossiers dismisses the team picker');
        newDossier = '#open-dossiers-popup button[aria-label="New dossier"]';
      }
      await press(p, newDossier);
      await until(() => p.evaluate(`document.querySelector('#new-message-sheet').open`), 'New dossier opens writing');
      assert.equal(await shown(p), false);
      await p.close();
    });
    await check(`${prefix} item 643 agent choice stays open and adds once ${tag}`, async () => {
      const p = await openPage('choice'), before = await membership(); await open(p);
      const name = await p.evaluate(`document.querySelector(${JSON.stringify(choice)}).dataset.choiceName`);
      assert.ok(name, 'the candidate has a displayed name');
      const remove = `#participants .pill-remove[aria-label=${JSON.stringify(`Remove ${name}`)}]`;
      await p.evaluate(`(selector => {
        const host = document.getElementById('participants');
        window.item643Arrival = false;
        new MutationObserver((records, observer) => {
          const button = document.querySelector(selector);
          if (button?.closest('.pill-arrive')) {
            window.item643Arrival = true;
            observer.disconnect();
          }
        }).observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
      })(${JSON.stringify(remove)})`);
      await press(p, choice);
      await until(async () => (await membership()).includes(candidate), 'the native pill press adds its actor');
      assert.equal(await shown(p), true); assert.equal(await word(p), 'Done');
      await until(() => p.evaluate(`!document.querySelector('#participants .people-chips button[data-id="${candidate}"]')`), 'the chosen agent leaves the choices');
      const calls = p.calls.filter(c => c.payload?.kind === 'participation.set' && c.payload.args.actor_id === candidate && c.payload.args.present);
      assert.equal(calls.length, 1, 'a pill adds once');
      // The header can fold the new participant into +N. The participation
      // receipt introduced in item 730 (86c973ac) still names them and offers Undo.
      const confirmation = '.topic-participation-undo';
      await until(() => p.evaluate(`document.querySelector('${confirmation} [role="status"]')?.textContent ===
        ${JSON.stringify('Added ' + name)}`), 'the participation receipt names the added person');
      const display = await p.evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(remove)});
        return { pill: Boolean(button?.getClientRects().length && !button.closest('[hidden]')),
          overflow: Boolean(document.querySelector('#participants .topic-header-more')?.getClientRects().length),
          outlined: window.item643Arrival };
      })()`);
      if (display.pill) assert.equal(display.outlined,true,'the visible arrival pill shows its outline');
      else assert.equal(display.overflow,true,'the participant has a folded roster');
      await shot(p, `item-643-${tag}-arrival`);
      await press(p, opener); await until(async () => !await shown(p), 'Done closes after adding');
      await press(p, `${confirmation} button`);
      await until(async () => !(await membership()).includes(candidate), 'native Undo removes the added participant');
      assert.deepEqual(await membership(), before, 'native Undo restores exactly the original membership');
      await p.close();
    });
    await check(`${prefix} item 643 B1 drag endpoints keep picker open ${tag}`, async () => {
      const p = await openPage('drag'), before = await membership(); await open(p);
      await keepOnDrag(p, 'available');
      assert.deepEqual(await membership(), before, 'dragging submits no name');
      await press(p, '#topic-title');
      await until(async () => !await shown(p), 'a subsequent outside press still closes');
      await finishTitlePress(p);
      await open(p); await press(p, opener);
      await until(async () => !await shown(p), 'Done still closes after dragging');
      await p.close();
    });
    await check(`${prefix} item 643 ordinary topic reader ${tag}`, async () => {
      const elsewhere = await control({ method: 'elsewhere_ask', operation_id: `item-643-readonly-${tag}`, body: 'Ordinary topic reader fixture', tell: true });
      const p = await page(`item-643-${tag}-readonly`, null, true, { url: `${facts.origin}/?topic=${elsewhere.topic_id}`, beforeNavigate: setup });
      await until(() => p.evaluate(`Boolean(document.querySelector('#participants .person-pill'))`), 'ordinary topic roster drawn');
      await shot(p, `item-643-${tag}-readonly`);
      assert.equal(await p.evaluate(`Boolean(document.querySelector('${opener}'))`), true, 'a reader can add people');
      assert.equal(await p.evaluate(`Boolean(document.querySelector('#participants .pill-remove'))`), false, 'a reader has no Remove control');
      assert.equal(await shown(p), false);
      assert.deepEqual(await fit(p), { sideways: false, out: [], small: [] }, `${tag}: fitTolerancePx=${fitTolerancePx} CSS px for page edges and 44px touch targets`);
      await p.close();
    });
    for (const state of ['empty', 'refused', 'error', 'busy']) await check(`${prefix} item 643 ${state} picker closes with Done or outside ${tag}`, async () => {
      const p = await openPage(state), before = await membership(); await open(p);
      if (state !== 'empty') await press(p, choice);
      if (state === 'busy') {
        await until(() => p.evaluate('window.item643ResponseHeld===true'), 'the participation response is held');
      } else if (state !== 'empty') {
        await until(() => p.evaluate(`!document.querySelector('#participants .notice').hidden`), 'the unavailable change is reported');
      }
      await shot(p, `item-643-${tag}-${state}`);
      assert.equal(await word(p), 'Done'); assert.deepEqual(await fit(p), { sideways: false, out: [], small: [] }, `${tag}: fitTolerancePx=${fitTolerancePx} CSS px for page edges and 44px touch targets`);
      await keepOnDrag(p, state);
      await press(p, state === 'refused' ? opener : '#topic-title');
      await until(async () => !await shown(p), `${state} picker closed`);
      if (state === 'busy') {
        await p.evaluate('window.item643Release()');
        await until(() => p.evaluate(`!document.querySelector('#participants .notice').hidden`), 'the held refusal arrives');
        assert.equal(await shown(p), false, 'late response never reopens the picker');
      }
      assert.deepEqual(await membership(), before, 'a failed or dismissed choice leaves membership as it was');
      await p.close();
    });
  }
}
