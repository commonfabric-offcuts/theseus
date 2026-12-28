import assert from 'node:assert/strict';

// Real HTTP/Core writing, rendered fields and native input. The delay holds
// actual editor-state answers; it does not replace them or invent DOM state.
export async function savedInlineReply851Checks(
  { check, until, view, control, facts, shot, observations, engine },
  { seed, open, centre, press, closeReader, card, into }
) {
  for (const device of ['phone', 'laptop']) for (const theme of ['light', 'dark']) {
    const name = `reading item 851 ${device} ${theme}: saved replies restore without taking over`;
    await check(name, async () => {
      const topic = `reply851-${device}-${theme}`, other = topic + '-other';
      const bodies = { first: 'First saved reply — exact.\nTwo  spaces.', second: 'Second saved reply — different.\nKeep this.' };
      const ids = await seed(topic, [
        ['first', { sender: 'aim-core', join: true, addressees: [facts.actor], body: 'First source for saved writing.' }],
        ['second', { sender: 'aim-core', reply_to: 'first', reply_without_quote: 'A separate message with its own saved writing.', addressees: [facts.actor], body: 'Second source for independent writing.' }],
        ['foreign', { sender: 'aim-core', addressees: [facts.actor], body: 'Another reader has a private reply here.' }],
        ['plain', { sender: 'aim-core', addressees: [facts.actor], body: 'Ordinary reading stays here.\n\n' + 'Readable words on the page. '.repeat(70), read: true }]
      ].map(([key, args]) => [key, { ...args, divergence_reason: 'Independent saved-reply source ' + key }]));
      await control({ method: 'navigation_topics', topics: [{ id: other, title: 'Other place for851' }] });
      for (const key of ['first', 'second', 'foreign']) {
        const saved = await control({ method: 'private_writing', topic_id: topic, message_id: ids[key], kind: 'draft',
          sender: key === 'foreign' ? 'aim-core' : 'person', body: bodies[key] ?? 'Other reader private writing', operation_id: topic + '-draft-' + key });
        assert.equal(saved.status, 'committed');
      }
      const releaseKey = 'released-' + topic;
      const init = `(()=>{const f=fetch;window.held851=[];window.hold851=!sessionStorage.getItem(${JSON.stringify(releaseKey)});
        window.release851=()=>{window.hold851=false;sessionStorage.setItem(${JSON.stringify(releaseKey)},'yes');for(const go of window.held851.splice(0))go()};
        const sources=${JSON.stringify([ids.first, ids.second])};window.replyReads851=0;
        window.fetch=async function(input,options){
          let b;try{b=JSON.parse(options?.body)}catch{}
          const editor=b?.name==='editor_state', ref=editor?b.args?.source_ref:b?.name==='source'?b.args:null;
          if(!sources.includes(ref?.id))return f.call(this,input,options);
          window.replyReads851++;
          try{
            const answer=await f.call(this,input,options);
            if(window.hold851&&editor)await new Promise(go=>window.held851.push(go));
            return answer;
          }finally{window.replyReads851--}
        };})()`;
      const phases = [];
      let p;
      const field = key => `#reply-${ids[key]}-writing-body`;
      const read = key => view('editor_state', { source_ref: { kind: 'message', id: ids[key] }, topic_id: topic });
      const exact = async key => {
        const saved = await read(key);
        assert.equal(saved.draft.body, bodies[key]);
        assert.deepEqual(saved.source_ref, { kind: 'message', id: ids[key] });
        assert.equal(saved.destination.topic_id, topic);
      };
      const restored = (keys = ['first', 'second']) => until(() => p.evaluate(`(() => {
        const expected = ${JSON.stringify(keys.map(key => [ids[key], bodies[key]]))};
        if (document.querySelector('.reply-pill-transition')) return false;
        return expected.every(([id, body]) => {
          const field = document.getElementById('reply-' + id + '-writing-body');
          const box = field?.getBoundingClientRect();
          if (!(box?.width > 0 && box.height > 0) || field.value !== body) return false;
          // A frame during the fade can be visible even if the editor ends up transparent.
          const composer = field.closest('.card-reply-composer');
          if (!composer || getComputedStyle(composer).opacity !== '1' || composer.getAnimations().some(animation =>
            (animation.pending || animation.playState === 'running') &&
            animation.effect.getKeyframes().some(frame => 'opacity' in frame))) return false;
          // A transparent parent can leave the field itself at opacity 1.
          for (let node = field; node; node = node.parentElement) {
            if (getComputedStyle(node).opacity === '0') return false;
          }
          return field.checkVisibility({ visibilityProperty: true });
        });
      })()`), name + ': exact saved fields are visible for ' + keys.join(' and '));
      const replace = async (selector, text) => {
        await into(p, device, selector); await p.key('a', 4);
        if (text) await p.send('Input.insertText', { text }); else await p.key('Backspace');
      };
      const reload = async () => {
        const old = await p.evaluate('(window.document851=crypto.randomUUID())');
        await p.send('Page.reload');
        await until(async () => {
          // Chrome may retire the old execution context before the new body exists.
          try {
            return await p.evaluate(`window.document851!==${JSON.stringify(old)}&&document.body?.dataset.ready==='true'&&Boolean(document.querySelector(${JSON.stringify(card(ids.plain))}))`);
          } catch (error) {
            if (/Inspected target navigated or closed|Execution context was destroyed|Cannot find context/.test(error.message)) return false;
            throw error;
          }
        }, 'new document has the actual topic after reload');
      };
      const go = async target => {
        if (device === 'phone') { await centre(p, '#rail-open'); await press(p, device, '#rail-open'); await until(() => p.evaluate("document.querySelector('#rail-open').getAttribute('aria-expanded')==='true'"), 'topic drawer opens'); }
        // Desktop preserves a folded outcome even when one of its topics is current.
        if (device === 'laptop') {
          const disclosure = '#outline .ol-outcome[data-workspace-id="w1"] .ol-disclosure';
          const expanded = () => p.evaluate(`document.querySelector(${JSON.stringify(disclosure)})?.getAttribute('aria-expanded')`);
          if (await until(expanded, 'the fixture outcome is in the desktop rail') === 'false') {
            await centre(p, disclosure);
            await press(p, device, disclosure);
            await until(async () => await expanded() === 'true', 'the fixture outcome opens to show its topics');
          }
        }
        const link = `#rail a.nav-item[data-topic-id="${target}"]`;
        await until(() => p.evaluate(`(()=>{const a=document.querySelector(${JSON.stringify(link)});if(!a)return false;const b=a.getBoundingClientRect();return b.width>0&&b.height>0})()`), 'actual topic link is rendered');
        await centre(p, link);
        await until(() => p.evaluate(`(()=>{const a=document.querySelector(${JSON.stringify(link)});if(!a)return false;const b=a.getBoundingClientRect(),x=b.x+Math.min(12,b.width/2),y=b.y+Math.min(12,b.height/2);return b.width>0&&b.height>0&&a.contains(document.elementFromPoint(x,y))})()`), 'the rendered topic link is ready for native input after the rail redraw');
        await press(p, device, link);
        await until(() => p.evaluate(`new URL(location.href).searchParams.get('topic')===${JSON.stringify(target)}&&document.body.dataset.ready==='true'`), 'native topic navigation finishes');
      };
      try {
        p = await open(topic, device, topic, ids.plain, init, undefined, q => q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] }));
        // The topic summary arrives separately above the card whose position we measure.
        await until(() => p.evaluate(`window.held851.length === 2 &&
          [...document.querySelectorAll('#feed-wheelhouse .wh-topic, #messages .wh-topic')].some(el => el.getClientRects().length)`),
          'the summary is in place while both real editor responses are held');
        // A real menu press and Escape return to the browser's reading target:
        // WebKit returns to main; Chrome restores the menu button. Preserve it.
        await centre(p, '#topic-menu'); await press(p, device, '#topic-menu'); await p.key('Escape');
        assert.equal(await p.evaluate('document.activeElement.id'), engine === 'webkit' ? 'main' : 'topic-menu');
        // Set up a reading position without claiming this setup is a gesture.
        await p.evaluate('window.scrollTo(0,120)');
        const position = () => p.evaluate(`({y:scrollY,active:document.activeElement.id,top:document.querySelector(${JSON.stringify(card(ids.plain))}).getBoundingClientRect().top})`);
        const before = await position(); await p.evaluate('window.release851()'); await restored();
        await p.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
        const after = await position();
        observations.push({ name, phase: 'delayed restoration', before, after });
        assert.equal(after.active, before.active, 'paint does not take focus');
        assert.ok(Math.abs(after.top - before.top) <= 1, '1px subpixel tolerance: actual card being read stays in place');
        assert.ok(Math.abs(after.y - before.y) <= 1, 'paint does not scroll the page');
        assert.equal(await p.evaluate(`Boolean(document.querySelector(${JSON.stringify(field('foreign'))}))`), false, 'other readers writing opens nothing');
        for (const key of ['first', 'second']) await exact(key);
        phases.push('two independent exact drafts; privacy; no paint focus/scroll');
        await shot(p, 'reading-item851-' + device + '-' + theme + '-restored');

        await reload(); await restored();
        phases.push('reload restores both');
        await centre(p, card(ids.first) + ' > .message-preview'); await press(p, device, card(ids.first) + ' > .message-preview');
        await until(() => p.evaluate("document.querySelector('#reader').open"), 'native body press opens Reader');
        assert.equal(await p.evaluate("document.querySelector('#writing-body').value"), bodies.first);
        assert.equal(await p.evaluate("[...document.querySelectorAll('.card-reply-composer')].some(e=>e.getClientRects().length)"), false, 'Reader has no visible duplicate card editor');
        bodies.first += '\nWritten in Reader.';
        await replace('#writing-body', bodies.first);
        await until(async () => (await read('first')).draft.body === bodies.first, 'Reader writing reaches real Core');
        await closeReader(p, device); await restored(); await exact('first');
        phases.push('Reader shares exact writing and destination');

        const composer = `#reply-${ids.first}-composer`;
        const pill = card(ids.first) + ' > .message-reactions .message-reply-slot > [data-reply-pill]';
        const pressHere = async selector => {
          await centre(p, selector);
          await press(p, device, selector);
        };
        const hidden = () => p.evaluate(`!document.querySelector(${JSON.stringify(field('first'))}).getClientRects().length`);
        const hasPill = await p.evaluate(`Boolean(document.querySelector(${JSON.stringify(pill)}))`);
        assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(composer)}).hasAttribute('data-reply-pill-composer')`),
          hasPill, 'the first composer matches its card’s reply control');
        const close = composer + ' .card-reply-close';
        assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(close)}).getAttribute('aria-label')`),
          hasPill ? 'Close reply, keeping the writing' : 'Close and clear the reply');
        await pressHere(close);
        await until(hidden, 'closing hides the first reply field');
        if (hasPill) {
          await until(() => p.evaluate(`(() => {
            const button = document.querySelector(${JSON.stringify(pill)});
            return button?.getClientRects().length && button.getAttribute('aria-expanded') === 'false' &&
              button.querySelector('.message-reply-label')?.textContent === 'Draft' && !document.querySelector('.reply-pill-transition');
          })()`), 'the closed first reply shows Draft');
          await exact('first');
          await exact('second');
          await pressHere(pill);
          await restored();
          await pressHere(`${composer} #reply-${ids.first}-plus-button`);
          const tiles = composer + ' .plus-panel:not([hidden]) .tiles';
          const index = await p.evaluate(`[...document.querySelector(${JSON.stringify(tiles)}).children].findIndex(
            el => el.matches('button:not([disabled])') && el.getClientRects().length && el.textContent === 'Clear reply')`);
          assert.ok(index >= 0, 'the first reply’s add panel offers Clear reply');
          await pressHere(`${tiles} > button:nth-child(${index + 1})`);
          await until(hidden, 'Clear reply hides the first field');
          phases.push('close keeps both drafts and reopening offers explicit Clear reply');
        }
        await until(async () => (await read('first')).draft.body === '', 'clearing empties the shared Core reply');
        await exact('second');
        const toast = '.kept-dossier-toast';
        await until(() => p.evaluate(`document.querySelector('${toast} [role=status]')?.textContent === 'Reply cleared' &&
          document.querySelector('${toast} button')?.textContent === 'Undo'`), 'the cleared reply offers Undo');
        await press(p, device, toast + ' button');
        await until(async () => (await read('first')).draft.body === bodies.first, 'Undo saves the exact reply again');
        await exact('first');
        await exact('second');
        await restored();
        assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(field('first'))}).selectionStart`), bodies.first.length);
        await go(other); await go(topic); await restored();
        phases.push('Undo restores the exact cleared reply and it survives return');

        await replace(field('first'), '');
        await until(async () => (await read('first')).draft.body === '', 'cleared reply reaches real Core');
        await reload();
        await restored(['second']);
        assert.equal(await p.evaluate(`Boolean(document.querySelector(${JSON.stringify(field('first'))}))`), false, 'cleared draft opens nothing after reload');
        phases.push('cleared draft stays empty after reload');

        await into(p, device, field('second'));
        await centre(p, `#reply-${ids.second}-send`); await press(p, device, `#reply-${ids.second}-send`);
        const messages = async () => (await view('topic_messages', { topic_id: topic, direction: 'before', limit: 50 })).items;
        const sentId = await until(async () => (await messages())
          .find(m => m.author_id === facts.actor && m.reply_to === ids.second && m.body === bodies.second)?.id, 'actual Core publication');
        await until(() => p.evaluate(`!document.querySelector(${JSON.stringify(field('second'))})?.getClientRects().length`), 'confirmed send closes its field');
        // Closing the field can precede the feed update. Check the real reply in both documents.
        const sentInFeed = async stage => {
          await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(card(sentId))}))`), stage + ': the feed contains the sent reply');
          // CardReplies opens a saved editor from paired source and editor_state reads.
          await until(() => p.evaluate('window.replyReads851 === 0'), stage + ': both reply sources have finished loading');
        };
        await sentInFeed('before reload');
        await reload();
        // A ready body alone can precede restoration of a saved reply.
        const final = await messages();
        for (const key of ['first', 'second']) {
          assert.equal(final.find(item => item.id === ids[key])?.yours?.reply, false, key + ' source is present with no draft to restore');
        }
        await sentInFeed('after reload');
        assert.equal(await p.evaluate('document.querySelectorAll(".card-reply-composer textarea").length'), 0, 'sent and cleared writing opens no fields');
        phases.push('confirmed send closes and reload stays closed');
        await shot(p, 'reading-item851-' + device + '-' + theme);
        assert.deepEqual(p.errors, []);
        observations.push({ name, engine, phases, input: device === 'phone' ? 'emulated touch taps and native keys' : 'native pointer and keys', layoutTolerancePx: 1 });
      } catch (error) {
        observations.push({ name, phases, error: error.message });
        if (p) await shot(p, 'reading-item851-' + device + '-' + theme + '-failure');
        throw error;
      } finally { if (p) { await p.evaluate('window.release851?.()'); await p.close(); } }
    });
  }
}
