import { seedMessage, seedAsk } from './posting_seed.mjs';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { teamBarChecks } from './team_bar_native.mjs';

// Whispers in the real browser against the real server (docs/whispers.md):
// the choice in the who panel by keys and by pointer, the dashed line as you write
// and on the card, an answer arriving as a whisper, a second name blocking
// private sending, the Reader's topic action, New message, a phone's width,
// and light and dark.
export async function whispersChecks({ check, page, until, control, view, facts, replace, shot }) {
  await teamBarChecks({ check, page, until, shot, control, view, facts, prefix: 'whispers', onlySpelling: true });
  const agent = facts.agent;
  const quiet = async (p, expression) => { try { return await p.evaluate(expression); } catch { return false; } };
  // Each choice is a chip tapped once; aria-pressed says which is on.
  const choice = (p, row = '#intent-row') => p.evaluate(`Object.fromEntries([...document.querySelectorAll(${JSON.stringify(row + ' button[data-intent]')})].map(c=>[c.dataset.intent,
    (c.getAttribute('aria-pressed')==='true'?'checked':'')+(c.disabled?'disabled':'')]))`);
  // The sentence saying who sees it heads the who panel (docs/reader.md).
  const line = (p, host = '#who-sentence') => p.evaluate(`document.querySelector(${JSON.stringify(host + ' .audience-line')})?.textContent ?? null`);
  const word = (p, button = '#send-reply') => p.evaluate(`document.querySelector(${JSON.stringify(button + ' .send-word')}).textContent`);
  const dashed = (p, selector) => p.evaluate(`(e=>e&&getComputedStyle(e).borderTopStyle)(document.querySelector(${JSON.stringify(selector)}))`);
  const addressTo = async (p, name, input = '#recipient-input', chips = '#recipient-chips') => {
    await p.point(input); await p.send('Input.insertText', { text: name }); await p.key('Enter');
    await until(() => p.evaluate(`[...document.querySelectorAll(${JSON.stringify(chips + ' [data-name]')})].some(c=>c.dataset.name===${JSON.stringify(name)}&&(c.classList.contains('chip')||c.getAttribute('aria-pressed')==='true'))`), 'recipient named');
    // On a phone the name was typed in the naming sheet: Done goes back to the who panel.
    const done = input.replace(/-input$/, '-done');
    if (await p.evaluate(`Boolean(document.querySelector(${JSON.stringify(input)}).closest('dialog')?.open)`)) {
      await p.point(done);
      await until(() => p.evaluate(`!document.querySelector(${JSON.stringify(input)}).closest('dialog').open`), 'back in the who panel');
    }
  };
  // Someone in the topic is a name tapped once, and a second tap takes them off; anyone else has a ×.
  const unname = async (p, name, chips = '#recipient-chips') => {
    const chip = `${chips} [data-name=${JSON.stringify(name)}]`;
    await p.point(await p.evaluate(`document.querySelector(${JSON.stringify(chip)}).classList.contains('choice-chip')`) ? chip : `${chip} button`);
  };
  const sent = async (p, from = p.calls.length) => {
    await p.point('#send-reply');
    const call = await until(() => p.calls.slice(from).find(c => c.payload?.kind === 'message.send'), 'message.send call');
    const receipt = await until(async () => { const r = await view('operation', { operation_id: call.payload.operation_id }); return r.status === 'committed' && r; }, 'send committed');
    return receipt.result.message_id;
  };
  const card = id => `#messages [data-id="${id}"]`;
  const cardShown = (p, id) => quiet(p, `(c=>c&&{whisper:c.classList.contains('whisper'),label:c.querySelector('.whisper-label')?.textContent??null,
    wait:c.querySelector('.whisper-wait')?.textContent??null,line:getComputedStyle(c).borderTopStyle,aria:c.getAttribute('aria-label')})(document.querySelector(${JSON.stringify(card(id))}))`);
  const visible = (p, selector) => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`);
  const center = (p, selector) => p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center',behavior:'instant'})`);
  const wordsPoint = (p, selector) =>
    until(() => p.evaluate(`(selector => {
      const words = document.querySelector(selector);
      if (!words?.getClientRects().length) return false;
      const rect = words.getBoundingClientRect();
      const top = Math.max(rect.top, 0), bottom = Math.min(rect.bottom, innerHeight);
      const x = rect.left + rect.width / 2, y = (top + bottom) / 2;
      if (bottom > top && words.contains(document.elementFromPoint(x, y))) return { x, y };
      // A live reply can shift the preview after reveal() centered it.
      words.scrollIntoView({ block: 'center', behavior: 'instant' });
      return false;
    })(${JSON.stringify(selector)})`), 'the message words can receive the pointer');
  const reveal = async (p, id) => {
    const target = `#messages .message-card[data-id="${id}"]`;
    await until(() => quiet(p, `Boolean(document.querySelector(${JSON.stringify(target)}))`), 'the exact message is drawn');
    await p.unfold(card(id));
    // unfold skips singletons. A private message can still be behind its own cover.
    const preview = target + ' > .message-preview';
    const toggle = `#messages .reply-stack[data-stack="${id}"] > .stack-toggle[aria-expanded="false"]`;
    const folded = target + ' > :is(.message-folded, .message-earlier) > .folded-words';
    if (!await visible(p, preview) && await visible(p, toggle)) {
      await center(p, toggle);
      await p.point(toggle);
      await until(async () => await visible(p, preview) || await visible(p, folded), 'this cover opens');
    }
    await until(async () => await visible(p, preview) || await visible(p, folded), 'the message or its earlier row is visible');
    if (!await visible(p, preview)) {
      await center(p, folded);
      await p.point(folded);
    }
    await until(() => visible(p, preview), 'the message’s own preview is visible');
    await center(p, preview);
    return { target, preview };
  };
  const readMessage = async (p, action, id, words) => {
    const from = p.calls.length;
    await p.point(action);
    const requested = () => p.calls.slice(from)
      .filter(({ payload }) => payload?.name === 'source' && payload.args?.kind === 'message')
      .map(({ payload }) => payload.args.id);
    try {
      await until(() => requested().includes(id), `the Reader requests message ${id}`);
    } catch (error) {
      throw new Error(`${error.message}. Message sources requested after the press: ${requested().join(', ') || 'none'}`, { cause: error });
    }
    // The agent’s reason for replying without a quote precedes the authored words.
    await until(() => quiet(p, `document.querySelector('#reader').open &&
      [...document.querySelectorAll('#source-body > [data-start]:not(.md-quote)')].map(e=>e.textContent).join('').trim() === ${JSON.stringify(words.trim())}`),
    'the Reader shows the full message text');
    await until(() => p.evaluate("document.getAnimations().filter(x=>x.effect?.getTiming().iterations!==Infinity).every(animation=>animation.playState!=='running')"), 'settled reader');
  };
  const openOriginal = async p => {
    const ref = facts.sources[1];
    const original = await view('source', { source_ref: ref });
    assert.equal(original.source_ref.id, ref.id);
    assert.ok(original.body.startsWith('Source 1 exact passage.'));
    const root = `#messages .reply-stack[data-stack="${facts.sources[0].id}"]`;
    const present = (selector) => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    if (!await present(card(ref.id))) {
      const toggle = root + ' > .stack-toggle[aria-expanded="false"]';
      if (await visible(p, toggle)) {
        await center(p, toggle);
        await p.point(toggle);
      }
      await until(async () => await present(card(ref.id)) || await visible(p, root + ' .stack-earlier'),
        'the fixture reply or its earlier-messages control is visible');
      if (!await present(card(ref.id))) {
        const earlier = root + ' .stack-earlier';
        await center(p, earlier);
        await p.point(earlier);
      }
    }
    const { target, preview } = await reveal(p, ref.id);
    const excerpt = target + ' > .message-preview-cue';
    // Lighting a long card fills its scroll box and moves the Excerpt cue.
    // Reach the cue after that read and layout change have settled.
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...await wordsPoint(p, preview) });
    await until(() => p.evaluate(`document.querySelector(${JSON.stringify(target)})?.dataset.whole === 'shown'`),
      'the hovered source fills its scroll box');
    const reachable = () => p.evaluate(`(selector => {
      const cue = document.querySelector(selector);
      if (!cue?.getClientRects().length) return false;
      const rect = cue.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + Math.min(12, rect.width / 2), rect.y + Math.min(12, rect.height / 2));
      if (cue.contains(hit)) return true;
      cue.scrollIntoView({block: 'center', behavior: 'instant'});
      return false;
    })(${JSON.stringify(excerpt)})`);
    await until(reachable, 'the editable long reply offers a reachable Excerpt');
    await readMessage(p, excerpt, ref.id, original.body);
  };
  const keepSourceAsExcerpt = operation => seedMessage(control, { method: 'agent_message', operation_id: operation,
    body: 'The rehearsal notes are ready.', reply_to: facts.sources[0].id, read: true });
  const openCard = async (p, id, words) => {
    const { preview } = await reveal(p, id);
    // The secondary press opens this card's menu directly. The shared
    // floating bar can move or disappear as the feed repaints. Let the
    // native mouse move settle before pressing on the card's words.
    const point = await until(async () => {
      const aim = await wordsPoint(p, preview);
      await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...aim });
      const still = await p.evaluate(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
        const hit = document.elementFromPoint(${aim.x}, ${aim.y});
        done(Boolean(document.querySelector(${JSON.stringify(preview)})?.contains(hit)));
      })))`);
      return still && aim;
    }, 'the pointer stays on this message after the feed settles');
    await p.evaluate(`(() => {
      window.whisperMenuTarget = null;
      document.addEventListener('contextmenu', event => {
        window.whisperMenuTarget = event.target.closest('.message-card')?.dataset.id ?? null;
      }, { capture: true, once: true });
    })()`);
    await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'right', clickCount: 1 });
    await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'right', clickCount: 1 });
    assert.equal(await p.evaluate('window.whisperMenuTarget'), id, 'the native context menu opened on this message');
    const reader = '.message-menu-list[role="menu"][aria-label="This message"] button[data-menu-key="open-reader"]:enabled:not([aria-disabled=true])';
    await until(() => visible(p, reader), 'the message offers Open in Reader');
    await readMessage(p, reader, id, words);
  };
  // Sending a reply closes the Reader on its own; otherwise its ✕ does.
  const closeReader = async p => {
    if (await p.evaluate('document.querySelector("#reader").open')) await p.point('#reader-close');
    await until(() => p.evaluate('!document.querySelector("#reader").open'), 'reader closed');
  };
  // What everyone in the topic sees of it: none of this moves for an agent's whisper. A person's whisper counts as
  // their Tell, so the topic's version may move with its activity, but never its latest message.
  const shared = async () => { const t = (await view('topic', { topic_id: 't1' })).topic; return { version: t.version, latest: t.latest_message_id ?? t.latest_seq ?? null, waiting: t.waiting_on, asks: t.asks }; };
  const pointsAt = ({ latest, waiting, asks }) => ({ latest, waiting, asks });
  // Whisper is chosen by a press: nothing is a whisper by default but a reply to a whisper.
  const chooseWhisper = async (p, row = '#intent-row') => {
    await p.point(`${row} button[data-intent="whisper"]`);
    await until(async () => (await choice(p, row)).whisper === 'checked', 'a press chooses Whisper');
  };
  const checkIntent = async (p, label, prefix = '') => {
    const selected = label.toLowerCase();
    const chips = await choice(p, '#' + prefix + 'intent-row');
    assert.deepEqual(Object.keys(chips), ['ask', 'tell', 'whisper']);
    assert.deepEqual(chips, label === 'Send' ? { ask: 'disabled', tell: 'checked', whisper: 'disabled' }
      : { ask: '', tell: '', whisper: '', [selected]: 'checked' });
    const audience = await line(p, '#' + prefix + 'who-sentence');
    if (label === 'Whisper') {
      assert.equal(audience, `Only you and ${agent} will see this. No other agent gets it; ${agent} acts on it as on a Tell.`);
    } else if (label === 'Ask') {
      assert.ok(audience.startsWith(`Everyone in this topic will see this, and it waits on ${agent} until they reply.`), audience);
    } else {
      assert.match(audience, /^Everyone in this topic will see this\./);
      assert.ok(audience.endsWith(label === 'Send' ? 'It goes to no one by name.' : `It goes to ${agent} by name; nothing is owed back.`), audience);
    }
    const send = prefix ? await p.evaluate(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
      done(document.querySelector('#inline-send .send-word').textContent);
    })))`) : await word(p);
    assert.equal(send, label, 'the send label agrees with the choice after paint');
    assert.equal(await dashed(p, '#' + prefix + 'writing-body') === 'dashed', label === 'Whisper');
  };
  const cycleChoices = async (p, prefix = '') => {
    const row = '#' + prefix + 'intent-row';
    await checkIntent(p, 'Ask', prefix);
    await chooseWhisper(p, row);
    await checkIntent(p, 'Whisper', prefix);
    await p.evaluate(`document.querySelector(${JSON.stringify(row + ' button[data-intent=whisper]')}).focus()`);
    for (const [key, label] of [['ArrowRight', 'Ask'], ['ArrowRight', 'Tell'], ['ArrowRight', 'Whisper'],
      ['ArrowLeft', 'Tell'], ['ArrowLeft', 'Ask'], ['ArrowLeft', 'Whisper']]) {
      await p.key(key);
      await until(async () => (await choice(p, row))[label.toLowerCase()] === 'checked', `${key} chooses ${label}`);
      await checkIntent(p, label, prefix);
    }
    await p.point(row + ' button[data-intent="tell"]');
    await until(async () => (await choice(p, row)).tell === 'checked', 'a tap chooses Tell');
    await checkIntent(p, 'Tell', prefix);
    await chooseWhisper(p, row);
    await checkIntent(p, 'Whisper', prefix);
  };
  // The person's whisper to the agent, written through the store as the composer would, for a check that starts from one.
  const personWhispers = async (operation, body) => (await control({ method: 'agent_message', operation_id: operation, sender: 'person', body, addressees: [agent], whisper: true })).result.message_id;

  await check('whispers a question to one agent starts as an Ask, keys and pointer choose Whisper, and Send sends one only the two of them see', async () => {
    // The last message in a dossier expands automatically, leaving no Excerpt.
    await keepSourceAsExcerpt('whispers-reply-after-excerpt');
    const p = await page('whispers-reply', null, true);
    await openOriginal(p);
    await checkIntent(p, 'Send');
    await replace(p, 'Is the launch date firm?');
    await addressTo(p, agent);
    await cycleChoices(p);
    await shot(p, 'whispers-writing');
    const before = await shared();
    const whisperId = await sent(p);
    const source = await view('source', { source_ref: { kind: 'message', id: whisperId } });
    assert.deepEqual([source.reply_to, source.body.trim()], [facts.sources[1].id, 'Is the launch date firm?']);
    assert.equal(source.whisper, true); assert.equal(source.private_to, agent);
    assert.equal(source.intent ?? null, null, 'a whisper neither asks nor tells');
    assert.deepEqual(pointsAt(await shared()), pointsAt(before), 'the topic\'s latest message, waits and asks never point at it');
    await closeReader(p);
    await reveal(p, whisperId);
    const shown = await until(async () => { const c = await cardShown(p, whisperId); return c?.wait && c; }, 'the whisper card waits for its answer');
    assert.deepEqual([shown.whisper, shown.label, shown.wait, shown.line], [true, ` · whisper to ${agent}`, ' · no answer yet', 'dashed']);
    assert.match(shown.aria, new RegExp(`^${facts.actor}, whisper to ${agent}`), 'a screen reader hears it is a whisper: ' + shown.aria);
    await shot(p, 'whispers-card');
    assert.deepEqual(p.errors, []);
  });

  await check('whispers the Reader starts a topic from a person\'s whisper, never from an agent\'s, and still does from a message on the record', async () => {
    await keepSourceAsExcerpt('whispers-reader-after-excerpt');
    const p = await page('whispers-reader', null, true);
    await openOriginal(p);
    assert.equal(await p.evaluate(`document.querySelector('#start-from-message').hidden`), false, 'a message on the record still starts one');
    assert.notEqual(await dashed(p, '#source-body'), 'dashed');
    await closeReader(p);
    const whisperId = await personWhispers('whispers-reader-whisper', 'Is the venue booked?');
    const answered = await seedMessage(control, { method: 'agent_message', operation_id: 'whispers-reader-answer', body: 'Booked for the fourth.', reply_to: whisperId, addressees: [facts.actor], whisper: true });
    await openCard(p, whisperId, 'Is the venue booked?');
    assert.equal(await p.evaluate(`document.querySelector('#start-from-message').hidden`), false, 'a person\'s whisper counts as their Tell');
    assert.equal(await dashed(p, '#source-body'), 'dashed', 'the whisper read in the Reader carries the same line');
    await closeReader(p);
    await openCard(p, answered.result.message_id, 'Booked for the fourth.');
    assert.equal(await p.evaluate(`document.querySelector('#start-from-message').hidden`), true, 'an agent\'s whisper only answers');
    assert.equal(await dashed(p, '#source-body'), 'dashed', 'the agent’s reply is private too');
    await closeReader(p);
    await openOriginal(p);
    assert.equal(await p.evaluate(`document.querySelector('#start-from-message').hidden`), false, 'the public action returns after the private answer');
    assert.notEqual(await dashed(p, '#source-body'), 'dashed', 'the public source has no private border');
    await closeReader(p);
    assert.deepEqual(p.errors, []);
  });

  await check('whispers the agent answers by whisper and it arrives on the open page, ending the wait', async () => {
    const whisperId = await personWhispers('whispers-answer-whisper', 'Is the date firm?');
    const p = await page('whispers-answer', null, true);
    await until(async () => (await cardShown(p, whisperId))?.wait, 'the whisper waits for its answer');
    const before = await shared();
    const answered = await seedMessage(control, { method: 'agent_message', operation_id: 'whispers-answer', body: 'Firm: the fourth.', reply_to: whisperId, addressees: [facts.actor], whisper: true });
    const answer = answered.result.message_id;
    const shown = await until(async () => { const c = await cardShown(p, answer); return c?.label && c; }, 'the answer arrives as it is sent');
    assert.deepEqual([shown.whisper, shown.label, shown.wait, shown.line], [true, ' · whisper to you', null, 'dashed']);
    await until(async () => (await cardShown(p, whisperId))?.wait === null, 'the whisper it answers no longer waits');
    assert.deepEqual(await shared(), before, 'the answer moved nothing everyone sees either');
    await shot(p, 'whispers-answered');
    assert.deepEqual(p.errors, []);
  });

  await check('whispers a second name pauses sending while the choice stays private', async () => {
    const second = 'fixture-planning-agent';
    await seedMessage(control, { method: 'agent_message', operation_id: 'whispers-second-joins', body: 'Joining to plan.', sender: second, join: true, whole_topic: true });
    await keepSourceAsExcerpt('whispers-second-after-excerpt');
    const p = await page('whispers-second', null, true);
    await openOriginal(p);
    await replace(p, 'Who has the launch copy?');
    await addressTo(p, agent);
    assert.equal((await choice(p)).ask, 'checked', 'an Ask by default');
    await chooseWhisper(p);
    await addressTo(p, second);
    assert.deepEqual(await choice(p), { whisper: 'checkeddisabled', tell: '', ask: '' }, 'the two names still hold the private choice');
    assert.equal(await p.evaluate(`document.querySelector('#intent-row button[data-intent="whisper"]').getAttribute('aria-label')`), 'Whisper, A whisper goes to one person. With more than one name, choose Tell or Ask.');
    assert.match(await line(p), /A whisper goes to one person/u);
    assert.equal(await word(p), 'Whisper');
    assert.equal(await p.evaluate("document.querySelector('#send-reply').disabled"), true);
    assert.equal(await field(p), 'Who has the launch copy?', 'the words stay');
    await shot(p, 'whispers-switched');
    await unname(p, second);
    await until(async () => (await choice(p)).whisper === 'checked', 'taking the second name away enables Whisper');
    assert.equal(await word(p), 'Whisper');
    assert.deepEqual(p.errors, []);
  });

  await check('whispers New message starts unnamed, asks a named agent and offers Tell and Whisper', async () => {
    const p = await page('whispers-new', null, true);
    await p.evaluate('document.querySelector("#inline-composer").scrollIntoView({block:"center"})');
    await until(async () => (await choice(p, '#inline-intent-row')).tell === 'checked', 'New message offers its choice');
    await checkIntent(p, 'Send', 'inline-');
    await addressTo(p, agent, '#inline-recipient-input', '#inline-recipient-chips');
    await cycleChoices(p, 'inline-');
    await shot(p, 'whispers-new-message');
    assert.deepEqual(p.errors, []);
  });

  await check('whispers at a phone\'s width the choice and its line fit, Send stays in view, and nothing scrolls sideways', async () => {
    await keepSourceAsExcerpt('whispers-phone-after-excerpt');
    const p = await page('whispers-phone', null, true);
    await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await openOriginal(p);
    await replace(p, 'Quick one: is it firm?');
    await addressTo(p, agent);
    await chooseWhisper(p);
    const fit = await p.evaluate(`(()=>{const v=innerWidth,r=e=>e.getBoundingClientRect(),send=r(document.querySelector('#send-reply'));
      const out=[...document.querySelectorAll('#intent-row button, #who-sentence .audience-line, #send-reply')].filter(e=>{const b=r(e);return b.left<0||b.right>v+0.5}).map(e=>e.id||e.className||e.dataset.intent);
      return {sideways:document.scrollingElement.scrollWidth>v,dialog:document.querySelector('#reader').scrollWidth>document.querySelector('#reader').clientWidth,out,
        send:send.top>=0&&send.bottom<=innerHeight+0.5,where:[send.top,send.bottom,innerHeight],more:getComputedStyle(document.querySelector('#who-sentence .audience-more')).display,
        header:r(document.querySelector('#reader .reader-header')).height}})()`);
    await shot(p, 'whispers-phone');
    // The passage gives way to the reply's rows, and the header keeps its own height.
    assert.ok(fit.header < 100, `the Reader's header is not stretched (${fit.header}px)`);
    assert.deepEqual(fit, { sideways: false, dialog: false, out: [], send: true, where: fit.where, more: 'inline', header: fit.header }, 'everything fits the width, Send is in view, and the who panel says the whole sentence ' + JSON.stringify(fit.where));
    assert.match(await line(p), new RegExp(`^Only you and ${agent} will see this\\.`));
    assert.deepEqual(p.errors, []);
  });

  await check('whispers the dashed line shows in light and in dark', async () => {
    await keepSourceAsExcerpt('whispers-schemes-after-excerpt');
    const p = await page('whispers-schemes', null, true);
    const contrast = async () => p.evaluate(`(()=>{const lum=c=>{const [r,g,b]=c.match(/[\\d.]+/g).slice(0,3).map(n=>{n/=255;return n<=0.03928?n/12.92:((n+0.055)/1.055)**2.4});return 0.2126*r+0.7152*g+0.0722*b};
      const f=document.querySelector('#writing-body'),s=getComputedStyle(f);let bg=s.backgroundColor,e=f;while(/rgba\\(.*, 0\\)|transparent/.test(bg)&&e.parentElement){e=e.parentElement;bg=getComputedStyle(e).backgroundColor;}
      const [a,b]=[lum(s.borderTopColor),lum(bg)].sort((x,y)=>y-x);return {style:s.borderTopStyle,ratio:(a+0.05)/(b+0.05)}})()`);
    await openOriginal(p);
    await replace(p, 'Light or dark?');
    await addressTo(p, agent);
    await chooseWhisper(p);
    for (const scheme of ['light', 'dark']) {
      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await until(() => p.evaluate(`matchMedia('(prefers-color-scheme: ${scheme})').matches`), scheme);
      const seen = await contrast();
      assert.equal(seen.style, 'dashed', scheme);
      assert.ok(seen.ratio >= 3, `the ${scheme} dashed line stands out from its field (${seen.ratio.toFixed(2)}:1)`);
      await shot(p, 'whispers-' + scheme);
    }
    assert.deepEqual(p.errors, []);
  });

  // An Ask takes precedence on the outline row, even with an unread pip.
  // An unrelated unread reply can keep a badge after the Ask clears.
  const row = '#outline .ol-outcome[data-workspace-id="w1"] a.nav-item[data-topic-id="t1"][aria-current="page"]';
  const drawer = async (p, width, open) => {
    if (!width) return;
    const shown = () => visible(p, '#rail.open');
    if (await shown() !== open) {
      const button = open ? '#rail-open' : '#rail-close';
      await until(() => visible(p, button), 'the drawer control is visible');
      await center(p, button);
      await p.point(button);
    }
    await until(async () => await shown() === open, open ? 'the phone drawer opens' : 'the phone drawer closes');
  };
  const railMarks = p => p.evaluate(`(() => {
    const links = document.querySelectorAll(${JSON.stringify(row)});
    const shown = e => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        r.left >= -0.5 && r.right <= innerWidth + 0.5 && r.top >= 0 && r.bottom <= innerHeight;
    };
    const link = links[0];
    if (links.length !== 1 || link.closest('[hidden],[inert]') || !shown(link)) return null;
    const header = document.querySelector('#topic-description');
    if (!header) return null;
    const mark = header.querySelector('.topic-state');
    const marks = selector => [...link.querySelectorAll(':scope > ' + selector)];
    return {
      header: mark && { state: mark.dataset.state, mine: mark.classList.contains('mine'),
        waitingOnYou: /^Waiting on you\\b/.test(mark.textContent) },
      waiting: link.hasAttribute('data-cover-waiting'), href: link.dataset.href,
      badges: marks(':is(.rail-need,.rail-reply)').map(b => ({
        visible: shown(b), role: b.getAttribute('role'), text: b.textContent, label: b.getAttribute('aria-label'),
        title: b.title,
        lands: b.dataset.lands ?? null, ask: b.classList.contains('rail-need')
      })),
      pips: marks('.rail-pip').map(b => ({ visible: shown(b), hidden: b.getAttribute('aria-hidden'), lands: b.dataset.lands ?? null })),
      words: marks('.rail-pip + .sr-only').map(e => e.textContent)
    };
  })()`);
  const checkRail = async (p, width, ask, waiting) => {
    await drawer(p, width, true);
    await until(() => visible(p, row), 'the selected t1 row is drawn in w1');
    await center(p, row);
    const mine = (await view('topic', { topic_id: 't1' })).topic.asks.filter(a => a.actor_id === facts.actor);
    assert.deepEqual(mine.map(a => a.message_id), waiting ? [ask] : [], 'the exact Ask waits only until the private answer');
    // The open page can mark messages read while the outline catches up.
    let seen, expected;
    const matches = async () => {
      const item = (await view('workspace_topics', { workspace_id: 'w1' })).items.find(t => t.id === 't1');
      const { unread, addressed, wait_counts, rail_badges: { asks, replies } } = item;
      assert.deepEqual([wait_counts.questions, wait_counts.to_accept, asks], [Number(waiting), 0, Number(waiting)]);
      assert.ok([unread, addressed, replies].every(n => Number.isSafeInteger(n) && n >= 0));
      const replyWords = replies && `${replies} ${replies === 1 ? 'reply' : 'replies'} to you`;
      const label = [asks && '1 Ask waiting on you', replyWords].filter(Boolean).join(' · ');
      const unreadWords = `, ${unread} unread` + (addressed ? `, ${addressed} sent to you by name` : '');
      const marks = {
        waiting,
        header: waiting ? { state: 'waiting', mine: true, waitingOnYou: true } : null,
        badges: asks || replies ? [{ visible: true, role: 'img', text: asks ? 'Ask' : String(replies),
          title: asks ? '1 Ask waiting on you' : 'Show the oldest unread reply to you',
          label, lands: asks ? 'waiting' : 'reply', ask: waiting }] : [],
        pips: asks || replies || unread ? [{ visible: true, hidden: 'true', lands: unread ? 'unread' : null }] : [],
        words: unread ? [unreadWords] : []
      };
      // A retained summary may carry the wait count without the Ask id.
      const destinations = waiting ? [`?topic=t1&message=${ask}&land=waiting`, '?topic=t1&at=waiting']
        : [unread ? '?topic=t1&at=unread' : '?topic=t1&at=latest'];
      expected = destinations.map(href => ({ ...marks, href }));
      seen = await railMarks(p);
      return expected.some(row => isDeepStrictEqual(seen, row));
    };
    try { await until(matches, 'the selected row shows the reader’s Ask, reply and unread counts'); }
    catch (error) { throw new Error(`${error.message}. Expected ${JSON.stringify(expected)}, saw ${JSON.stringify(seen)}`, { cause: error }); }
    return seen;
  };
  const schemeShot = async (p, name) => {
    for (const scheme of ['light', 'dark']) {
      await p.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await until(() => p.evaluate(`matchMedia('(prefers-color-scheme: ${scheme})').matches`), scheme);
      await shot(p, `${name}-${scheme}`);
    }
    await p.send('Emulation.setEmulatedMedia', { features: [] });
  };
  for (const width of [null, 390, 375, 320]) {
    const where = width ? `${width}px` : 'laptop';
    await check(`whispers a whisper replying to an ask ends Waiting on you and one replying to nothing does not, at ${where}`, async () => {
      const words = `Can we ship on the fourth (${where})?`;
      // Keep an independent unread destination through the final answer.
      if (width === 320) {
        const reminder = await seedMessage(control, { method: 'agent_message', operation_id: 'whispers-reminder',
          source: 'topic', body: 'Save this for later.', read: true });
        await control({ method: 'mark', operation_id: 'whispers-reminder-mark', message_ids: [reminder.result.message_id], marked: true });
      }
      const asked = await seedAsk(control, { operation_id: `whispers-ask-${where}`, body: words }, facts.actor, ['Yes', 'No']);
      const ask = asked.result.message_id;
      const p = await page(`whispers-ask-${where}`, null, true);
      if (width) await p.send('Emulation.setDeviceMetricsOverride', { width, height: 760, deviceScaleFactor: 2, mobile: true });
      await checkRail(p, width, ask, true);
      await drawer(p, width, false);
      // A whisper to the agent that asked, replying to nothing, answers no ask: once its card is drawn the row still waits.
      // Without an explicit topic source the fixture replies to the first message.
      const aside = (await control({ method: 'agent_message', operation_id: `whispers-aside-${where}`, sender: 'person',
        source: 'topic', body: `Unrelated: who has the copy (${where})?`, addressees: [agent], whisper: true })).result.message_id;
      await until(async () => (await cardShown(p, aside))?.whisper, 'the whisper replying to nothing is drawn');
      const unrelated = await view('source', { source_ref: { kind: 'message', id: aside } });
      assert.deepEqual([unrelated.whisper, unrelated.private_to, unrelated.reply_to ?? null], [true, agent, null]);
      await checkRail(p, width, ask, true);
      await schemeShot(p, `whispers-ask-waiting-${where}`);
      // The reader replies to the ask in the Reader and chooses Whisper.
      await drawer(p, width, false);
      await openCard(p, ask, words);
      await replace(p, 'The fourth works.');
      if ((await choice(p)).whisper === 'disabled') await addressTo(p, agent);
      await chooseWhisper(p);
      assert.match(await line(p), new RegExp(`^Only you and ${agent} will see this\\.`));
      if (width) assert.equal(await p.evaluate('document.scrollingElement.scrollWidth <= innerWidth'), true, 'nothing scrolls sideways');
      await schemeShot(p, `whispers-ask-reply-${where}`);
      const answer = await sent(p);
      const source = await view('source', { source_ref: { kind: 'message', id: answer } });
      assert.deepEqual([source.whisper, source.private_to, source.reply_to], [true, agent, ask], 'a whisper replying to the ask');
      await closeReader(p);
      const answered = await checkRail(p, width, ask, false);
      if (width === 320) assert.equal(answered.pips[0]?.lands, 'unread', 'the unrelated reminder still has its unread pip');
      assert.equal((await view('attention', {})).waiting_on_me, 0, 'Waiting on you goes out');
      await schemeShot(p, `whispers-ask-answered-${where}`);
      await drawer(p, width, false);
      assert.deepEqual(p.errors, []);
    });
  }

  // Each check above reads the same field the Reader writes in.
  async function field(p) { return p.evaluate('document.querySelector("#writing-body").value'); }
}
