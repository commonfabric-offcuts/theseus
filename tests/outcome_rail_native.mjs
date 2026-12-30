import { fixtureCommand, seedMessage, seedAsk, pieceTopic } from './posting_seed.mjs';
import assert from 'node:assert/strict';
import { pointTopicSettings, topicSettingsChoice } from './topic-settings-native.mjs';
import { desktopOutcomeDisclosure944Checks } from './desktop_outcome_disclosure_944_native.mjs';
import { fileURLToPath } from 'node:url';
import { withPageCleanup } from './native-page-cleanup.mjs';

import { item715Checks } from './outline_stars_native.mjs';
import { arrowPartsChecks } from './arrow_parts_564_native.mjs';

// The side rail inside an outcome and the page without a header bar (pipeline
// items 101 and 107), in the real browser against the real server, at 1280
// and 390 wide, light and dark. Every page has the logo block (the wordmark
// with its connection dot) first in its rail, or first in its main column
// where it has no rail, and the rail's foot (the Settings monogram, which
// leads to Notifications, Health and Help) last there (item 628), and no
// header bar or Refresh button. On a topic page and a Conversation the rail is the
// outline of every outcome (item 272, docs/rails.md): each outcome's light,
// name (its Conversation) and where it stands, its topics folded under it,
// and "N new" and "N waiting on you" across them all; moving between those
// pages loads nothing again, and the outline stays the same element with its
// folds and its scroll. The outcome's things are on the right (item 131).
// On a phone (item 117) the topic comes first and the outline folds behind
// "☰ Outcomes" at its top, which carries the total and opens it as a drawer
// over the topic. The workspace shares that outline. Its attention count
// includes questions in outcomes the team list cannot name, while a listed
// outcome shows its own Ask badge. Keep the registered names stable for
// existing Check filters and acts even where the controls have since moved.
// At 390 the drawer opens on the open topic, whole with a lit neighbour not
// cut; Close, Escape and a topic in it dismiss it. What
// Refresh did is done without it: writes elsewhere show with no
// reload, an unconfirmed state change says where the topic stands, the
// opening page follows a save made elsewhere while it holds no unsaved
// writing, and a second tab on a new outcome form opens when the first
// closes. What the keys select in the rails, on the header's buttons and back
// in the messages comes into view with a tenth of its pane beyond it (379).
// Run by reader_persistence_native.mjs with --rail; screenshots are
// kept as rail-*.png for review.
const SIZES = { laptop: { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false }, phone: { width: 390, height: 844, deviceScaleFactor: 2, mobile: true },
  w320: { width: 320, height: 640, deviceScaleFactor: 2, mobile: true }, w375: { width: 375, height: 812, deviceScaleFactor: 2, mobile: true } };
const COMBOS = [['laptop', 'light'], ['laptop', 'dark'], ['phone', 'light'], ['phone', 'dark']];

function observePhoneReader(topic, source, holdReply) {
  const fetchLive = window.fetch.bind(window);
  const gates = { summary: Promise.withResolvers(), reply: Promise.withResolvers() };
  const waiting = { summary: false, reply: false };
  let tapped = false, sampling = true, aimed = false, failedSummary = false, summaryReads = 0;
  const returned = { reply: false };
  const box = () => {
    const card = document.querySelector('#messages .message-card[data-id="' + source + '"]');
    const words = card?.querySelector(':scope > .message-preview');
    const rect = words?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return null;
    const stack = (card.closest('.reply-stack') ?? card).getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + Math.min(12, rect.height / 2),
      wordTop: rect.top, stackTop: stack.top, scrollY: window.scrollY,
      over: (x, y) => words.contains(document.elementFromPoint(x, y)), owns: target => words.contains(target) };
  };
  const frames = [], touches = [], clicks = [];
  let missingFrames = 0;
  const sample = () => {
    if (!sampling) return;
    const at = box();
    if (at) {
      const panels = Object.fromEntries(['topic-pins', 'feed-wheelhouse', 'topic-target'].map(id => {
        const rect = document.getElementById(id)?.getBoundingClientRect();
        return [id, rect ? { top: rect.top, height: rect.height } : null];
      }));
      frames.push({ aimed, words: at.wordTop, stack: at.stackTop, scrollY: at.scrollY, panels });
    } else if (frames.length) missingFrames++;
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  window.addEventListener('touchstart', event => {
    tapped = true;
    const { clientX, clientY } = event.changedTouches[0];
    const at = box();
    touches.push({ time: performance.now(), words: Boolean(at?.owns(event.target)),
      hit: Boolean(at?.over(clientX, clientY)) });
  }, { capture: true, passive: true });
  window.addEventListener('click', event => {
    if (event.detail === 0) return;
    const at = box();
    clicks.push({ words: Boolean(at?.owns(event.target)), hit: Boolean(at?.over(event.clientX, event.clientY)),
      ask: Boolean(event.target.closest?.('.cover-ask, [id^="cover-ask-field"]')) });
  }, true);
  window.fetch = async (input, init) => {
    let payload;
    try { payload = JSON.parse(init?.body ?? 'null'); } catch {}
    const gate = payload?.name === 'topic_pulse' && payload.args?.topic_id === topic ? 'summary' :
      holdReply && tapped && payload?.name === 'editor_state' && payload.args?.source_ref?.id === source ? 'reply' : null;
    const result = await fetchLive(input, init);
    if (gate) {
      if (gate === 'summary') summaryReads++;
      waiting[gate] = true;
      const action = await gates[gate].promise;
      if (gate === 'summary' && action === 'fail' && !failedSummary) {
        failedSummary = true;
        return new Response(JSON.stringify({ error: { code: 'FIXTURE_UNAVAILABLE', message: 'Summary read failed' } }),
          { status: 500, headers: { 'Content-Type': 'application/json' } });
      }
      if (gate === 'reply') returned.reply = true;
    }
    return result;
  };
  window.phoneReaderProbe = {
    waiting, returned, summaryReads: () => summaryReads, release: (name, action) => gates[name].resolve(action),
    aim: () => {
      const at = box();
      if (!at?.over(at.x, at.y)) return null;
      aimed = true;
      return { x: at.x, y: at.y, top: at.stackTop, scrollY: at.scrollY };
    },
    pointBeforeSecondTap: async (x, y, gap) => {
      if (gap !== null) {
        const first = touches[0];
        if (!first) throw new Error('the first native touch must arrive before timing the second');
        // Start the interval when the browser receives the touch. Timing the
        // driver's first command includes time spent delivering that command.
        const remaining = first.time + gap - performance.now();
        if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
      }
      const at = box();
      return at?.over(x, y) ? { top: at.stackTop, scrollY: at.scrollY } : null;
    },
    finish: () => { sampling = false; return { frames, touches, clicks, missingFrames }; },
  };
}

export async function railChecks({ check, page, until, control, view, facts, shot, observations, evidencePath }) {
  await arrowPartsChecks({check, page, until, control, facts, shot, observations});
  await item715Checks({check, page, until, control, view, facts, shot, observations, evidencePath});
  const open = (name, url, size = 'laptop', theme = 'light') => page(name, null, true, { url: facts.origin + url, beforeNavigate: async q => {
    await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await q.send('Emulation.setDeviceMetricsOverride', SIZES[size]);
    if (SIZES[size].mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  } });
  // What a page shows at its top, read from the page as drawn: the children of
  // the rail and of main that take up room, in order, by id or first class.
  const top = p => p.evaluate(`(()=>{
    const shown = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const name = e => e.id || e.classList[0] || e.tagName.toLowerCase();
    const rail = document.querySelector('.rail'), main = document.querySelector('main'), brand = document.querySelector('.brand');
    return { headers: document.querySelectorAll('.app-header').length, refresh: Boolean(document.getElementById('refresh')),
      buttons: [...document.querySelectorAll('button')].filter(b => /\\brefresh\\b/i.test(b.textContent)).length,
      railShown: shown(rail), railLabel: rail.getAttribute('aria-label'), control: shown(document.getElementById('rail-open')),
      title: Math.round(document.getElementById('topic-title').getBoundingClientRect().bottom), height: innerHeight,
      rail: [...rail.children].filter(shown).map(name), main: [...main.children].filter(shown).map(name),
      brandIn: brand.parentElement === rail ? 'rail' : brand.parentElement === main ? 'main' : 'elsewhere',
      brand: [...brand.children].map(name), identity: [...brand.querySelector('.connection-brand').children].map(name),
      foot: [...document.querySelector('.rail-foot').children].map(name),
      settings: document.querySelector('.rail-foot > #settings-open[aria-controls=settings-dialog]')?.getAttribute('aria-label'),
      name: document.getElementById('instance-label').textContent,
      outcomes: document.querySelectorAll('#workspaces a').length, outcomesShown: shown(document.getElementById('outcome-navigation')),
      scroll: document.documentElement.scrollWidth, width: innerWidth, page: getComputedStyle(document.body).backgroundColor };
  })()`);
  // A finger on the middle of what the selector names, once nothing covers it there.
  const tap = async (p, selector) => {
    const b = await p.box(selector);
    assert.ok(b && b.width > 0 && b.height > 0, `${selector} is shown to tap`);
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).contains(document.elementFromPoint(${x}, ${y}))`), true, `nothing covers ${selector}`);
    await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  // The shell owns one list per outcome. Its selected link can be in a closed
  // group or a phone drawer, so check identity and read state, not geometry.
  const outlineState = () => {
    const route = new URLSearchParams(location.search);
    const topic = route.get('topic'), conversation = route.get('conversation');
    const outline = document.getElementById('outline');
    const header = document.getElementById('topic-menu')?.dataset.topicId;
    // Legacy Conversation links resolve to ?topic=ID. The balloon stores that
    // destination in data-href, even while the outcome's own topics are folded.
    const inConversation = document.body?.hasAttribute('data-outcome-conversation');
    const balloon = outline?.querySelector('.ol-conversation-control[aria-current=page]');
    const target = new URLSearchParams(balloon?.dataset.href).get('topic');
    const owner = document.querySelector('#workspace-name a.workspace-eyebrow-link');
    const workspace = inConversation ? conversation || balloon?.closest('.ol-outcome')?.dataset.workspaceId
      : owner && new URL(owner.href).searchParams.get('conversation');
    const outcome = [...(outline?.querySelectorAll('.ol-outcome') ?? [])].find(row => row.dataset.workspaceId === workspace);
    const topics = outcome?.querySelector('.ol-topics');
    const current = topics?.querySelector('a[data-topic-id][aria-current=page]');
    // Active Build topics live in the pipeline on the right, outside the topic lists.
    const build = document.querySelector('#things [data-key=pipeline] a.row[aria-current=page]');
    const selected = inConversation ? target && target === header && outcome?.contains(balloon) && balloon
      : current?.dataset.topicId === topic ? current
      : build && new URL(build.href).searchParams.get('topic') === topic && build;
    const blocked = [];
    if (!outline || outline.hidden || !topics || topics.closest('[inert]')) blocked.push('outline');
    if (!selected || selected.hidden || selected.closest('[inert]') || (topic ? header !== topic : !conversation || !inConversation))
      blocked.push('selection');
    if (document.documentElement.matches('[data-rails-reading], [data-topic-switch-pending]')) blocked.push('rail reads');
    if (outline?.querySelector(':scope > .notice:not([hidden]) + button:not([hidden])')) blocked.push('retry outcomes');
    if (topics?.querySelector('.rail-topic-pending, .ol-folder-loading:not([hidden])')) blocked.push('loading topics');
    for (const retry of topics?.querySelectorAll('.ol-core-more + button, .ol-folder-more + button') ?? []) {
      if (!retry.hidden || retry.hasAttribute('aria-disabled')) blocked.push('retry topics');
    }
    return { url: location.href, workspace, header, current: current?.dataset.topicId, conversation: balloon?.dataset.href,
      build: build?.href, blocked, ready: document.body?.dataset.ready === 'true',
      busy: document.querySelector('#things .things-sections')?.getAttribute('aria-busy') === 'true' };
  };
  const waitForOutline = async (p, what, pageReady) => {
    let last;
    try {
      await until(async () => {
        last = await p.evaluate(`(${outlineState})()`);
        return !last.blocked.length && (!pageReady || (last.ready && !last.busy));
      }, what);
    } catch (error) {
      error.message += ' ' + JSON.stringify(last);
      throw error;
    }
  };
  const outlineAtRest = (p, what) => waitForOutline(p, `${what}: the outline is at rest`, false);
  const settled = (p, what) => waitForOutline(p, what, true);
  const drawer = p => p.evaluate(`(()=>{const control=document.getElementById('rail-open');return {open:document.getElementById('rail').classList.contains('open'),
    backdrop:!!document.getElementById('rail-backdrop').getClientRects().length,inert:document.getElementById('main').inert,expanded:control.getAttribute('aria-expanded'),
    focus:document.activeElement===control?'control':document.activeElement?.dataset?.topicId??document.activeElement?.id??null}})()`);
  // Which document is up: its timeOrigin as first read, kept on the window (WebKit's can move 1 ms with no load).
  const loaded = p => p.evaluate('(window.documentOrigin??=performance.timeOrigin)');
  // The outline as drawn: its totals, and each outcome shown with whether it is
  // open, its count, its light, whether it is the page, where its name goes,
  // and the topics shown under it.
  const outline = p => p.evaluate(`(()=>{const shown=e=>Boolean(e)&&e.getClientRects().length>0,o=document.getElementById('outline');
    const chip=id=>{const c=document.getElementById(id);return {text:c.textContent.trim(),pressed:c.getAttribute('aria-pressed'),disabled:c.disabled}};
    return {shown:shown(o),scroll:document.getElementById('rail').scrollTop,fresh:chip('outline-only-new'),waiting:chip('outline-only-waiting'),
      outcomes:Object.fromEntries([...o.querySelectorAll('.ol-outcome')].filter(li=>!li.hidden).map(li=>{const name=li.querySelector('.ol-name'),badge=name.querySelector('.unread-count');
        const need=name.querySelector('.ol-outcome-unread .rail-need'),phone=li.querySelector(':scope > .ol-row > button.ol-waiting');
        return [li.dataset.workspaceId,{open:li.hasAttribute('data-open'),count:badge?Number(badge.textContent):0,lit:li.hasAttribute('data-waiting'),
          ask:need?{text:need.textContent,title:need.title,shown:need.checkVisibility({visibilityProperty:true,opacityProperty:true})}:null,
          question:phone&&!phone.hidden?phone.querySelector('.standing[data-light=waiting]')?.textContent:null,
          current:name.getAttribute('aria-current'),href:name.dataset.href,standing:li.querySelector('.standing')?.textContent??'',
          topics:[...li.querySelectorAll('.ol-topics a[data-topic-id]')].filter(shown).map(a=>({id:a.dataset.topicId,unread:Number(a.querySelector('.unread-count')?.textContent??0),current:a.getAttribute('aria-current')}))}]}))}})()`);
  // The outline replaces the old back link on a workspace. Its attention
  // count still includes questions outside the reader's list of outcomes.
  const home = p => p.evaluate(`(() => {
    const h = document.getElementById('outcomes-home'), light = h.querySelector('.outcome-light'), words = h.querySelector('.elsewhere-words');
    const also = document.getElementById('also-waiting');
    return { lit: light && !light.hidden, words: words && !words.hidden ? words.textContent : null, label: h.getAttribute('aria-label'),
      named: [...also.querySelectorAll('a')].map(a => [new URL(a.href).searchParams.get('workspace'), a.textContent]) };
  })()`);

  await check('rail item 618: appearance switches fit Health, a topic and Outcomes', async () => {
    const surfaces = [['health', '/?health'], ['topic', '/?topic=t1'], ['outcomes', '/']];
    const typeSwitch = '.rail-foot .look-switch[data-switch=type]';
    for (const [size, theme] of [...COMBOS, ['w320', 'light'], ['w320', 'dark']]) {
      const mobile = SIZES[size].mobile;
      for (const [surface, url] of surfaces) {
        const label = `item-618-${surface}-${size}-${theme}`;
        const p = await open(label, url, size, theme);
        try {
          await until(() => p.evaluate("document.body.dataset.ready==='true'"), label + ': the page is ready');
          if (mobile && surface === 'topic') {
            await tap(p, '#rail-open');
            await until(async () => (await drawer(p)).open, label + ': the topic drawer is open');
          }
          await until(() => p.evaluate(`Boolean(document.querySelector('${typeSwitch}')?.getClientRects().length)`),
            label + ': the appearance switches are drawn');
          const measure = () => p.evaluate(`(() => {
            const root = document.documentElement;
            const groups = [...document.querySelectorAll('.rail-foot .look-switch:not([hidden])')];
            return {width: root.clientWidth, scroll: root.scrollWidth, groups: groups.map(group => ({
              name: group.dataset.switch,
              buttons: [...group.querySelectorAll('button')].map(button => {
                const {left, right, top, height, width} = button.getBoundingClientRect();
                return {left, right, top, height, width};
              })
            }))};
          })()`);
          const assertFits = drawn => {
            assert.equal(drawn.width, SIZES[size].width, label + ': viewport width');
            assert.equal(drawn.scroll, drawn.width, label + ': document does not scroll sideways');
            assert.ok(drawn.groups.length >= 6, label + ': all appearance switches are present');
            for (const {name, buttons} of drawn.groups) {
              assert.equal(new Set(buttons.map(button => button.top)).size, 1, `${label}: ${name} stays on one row`);
              for (const {left, right, width, height} of buttons) {
                assert.ok(left >= -1 && right <= drawn.width + 1, `${label}: ${name} stays within the viewport`);
                if (mobile) assert.ok(width >= 44 && height >= 44, `${label}: ${name} keeps a 44 px touch target`);
              }
            }
          };
          assertFits(await measure());
          await p.evaluate("document.querySelector('.rail-foot').scrollIntoView({block:'end'})");
          await shot(p, label);
          if (mobile && surface === 'health') {
            for (const value of ['editorial', '', 'editorial', '']) {
              await tap(p, typeSwitch + ` button[data-value="${value}"]`);
              assert.equal(await p.evaluate("document.documentElement.dataset.type ?? ''"), value, label);
              assertFits(await measure());
            }
          }
          assert.deepEqual(p.errors, [], label);
        } finally {
          await p.close();
        }
      }
    }
  });

  await desktopOutcomeDisclosure944Checks({ check, until, control, facts, shot, observations },
    { open, tap, settled, drawer, outlineAtRest });

  // Item 654: native taps in sequence, with the page and drawer observed through
  // every animation frame, so an intermediate navigation or close cannot hide.
  for (const size of ['w320', 'w375', 'phone', 'laptop']) for (const theme of ['light', 'dark']) {
    await check(`rail item 654 ${size} ${theme}: the chevron expands in place and the balloon opens the Conversation`, async () => {
      const oid = `rail-654-${size}-${theme}`, tid = oid + '-topic';
      await control({ method: 'light_outcome', outcome: oid, title: 'Tap outcome', topic: { id: tid, title: 'Tap topic' } });
      const { conversation } = await control({ method: 'agent_view', actor: facts.actor, name: 'conversation',
        args: { workspace_id: oid } });
      const p = await open(oid, '/?topic=t1', size, theme), phone = SIZES[size].mobile;
      const chevron = `#outline .ol-outcome[data-workspace-id="${oid}"] .ol-disclosure`;
      const balloon = `#outline .ol-outcome[data-workspace-id="${oid}"] .ol-conversation-control`;
      const topic = `#outline a[data-topic-id="${tid}"]`;
      const press = async selector => {
        await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
        if (phone) await tap(p, selector); else await p.point(selector);
      };
      const show = async () => {
        if (phone && !(await drawer(p)).open) {
          await tap(p, '#rail-open');
          await until(async () => (await drawer(p)).open, 'the drawer is open');
        }
      };
      await show();
      await until(() => p.evaluate(`!document.documentElement.hasAttribute('data-rails-reading') &&
        Boolean(document.querySelector(${JSON.stringify(chevron)})?.getClientRects().length)`), 'the outcome row is ready to press');
      const origin = await loaded(p);
      await p.evaluate(`document.querySelector(${JSON.stringify(chevron)}).scrollIntoView({block:'center'})`);
      assert.equal((await outline(p)).outcomes[oid].open, false, 'the other outcome starts collapsed');
      await shot(p, `item-654-${size}-${theme}-collapsed`);
      await p.evaluate(`(()=>{
        const main=document.getElementById('main'),rail=document.getElementById('rail');
        window.item654Before={main,rail,url:location.href,history:history.length,scroll:scrollY,railScroll:rail.scrollTop,title:document.getElementById('topic-title').textContent};
        window.item654Clicks=0;document.addEventListener('click',()=>++window.item654Clicks,true);
        window.item654Frames=[];window.item654Watching=true;
        const frame=()=>{if(!window.item654Watching)return;window.item654Frames.push({url:location.href,open:rail.classList.contains('open'),same:document.getElementById('main')===main,scroll:scrollY});requestAnimationFrame(frame)};
        requestAnimationFrame(frame);
      })()`);
      await press(chevron);
      await until(() => p.evaluate('window.item654Clicks>=1'), 'the native press dispatched its click');
      await until(() => p.evaluate(`document.body.dataset.ready==='true' && Boolean(document.querySelector(${JSON.stringify(topic)}))`), 'the expansion has drawn');
      await shot(p, `item-654-${size}-${theme}-first`);
      if (phone) {
        const kept = await p.evaluate(`(()=>{window.item654Watching=false;const b=window.item654Before;return {
          url:location.href===b.url,history:history.length===b.history,main:document.getElementById('main')===b.main,rail:document.getElementById('rail')===b.rail,
          scroll:scrollY===b.scroll,railScroll:Math.abs(b.rail.scrollTop-b.railScroll)<=1,title:document.getElementById('topic-title').textContent===b.title,
          frames:window.item654Frames.every(f=>f.url===b.url&&f.open&&f.same&&f.scroll===b.scroll)}})()`);
        assert.deepEqual(await drawer(p).then(({focus,...rest})=>rest), {open:true,backdrop:false,inert:true,expanded:'true'}, 'first phone tap keeps the drawer open over the same page');
        assert.ok(Object.values(kept).every(Boolean), 'first phone tap keeps page, history, scroll and rail through every frame: '+JSON.stringify(kept));
        assert.equal((await outline(p)).outcomes.w1.open, true, 'the outcome being read stays expanded too');
      } else {
        await p.evaluate('window.item654Watching=false');
        assert.equal(await p.evaluate('location.search'), '?topic=t1', 'the desktop chevron also expands in place');
      }
      assert.equal((await outline(p)).outcomes[oid].open, true, 'the chevron expands the outcome');
      assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(`#outline .ol-outcome[data-workspace-id="${oid}"] .ol-disclosure`)}).getAttribute('aria-expanded')`), 'true', 'the disclosure announces its actual state');
      await press(balloon);
      await until(() => p.evaluate(`document.body.dataset.ready==='true' && new URLSearchParams(location.search).get('topic')===${JSON.stringify(conversation.topic_id)}`), 'the balloon opens the outcome Conversation');
      if (phone) assert.equal((await drawer(p)).open, false, 'navigation closes the phone drawer');
      await show();
      await until(async () => (await outline(p)).outcomes[oid].open, 'balloon navigation keeps the topics open');
      const name = `#outline .ol-outcome[data-workspace-id="${oid}"] .ol-name`;
      for (const expanded of [false, true]) {
        await press(name);
        await until(async () => (await outline(p)).outcomes[oid].open === expanded, 'the current name toggles topics');
        if (phone) assert.equal((await drawer(p)).open, true, 'a name toggle keeps the drawer open');
        assert.equal(await p.evaluate("new URLSearchParams(location.search).get('topic')"), conversation.topic_id);
      }
      await shot(p, `item-654-${size}-${theme}-conversation`);
      await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(topic)})?.getClientRects().length)`), 'the topic is visible');
      await press(topic);
      await until(() => p.evaluate(`document.body.dataset.ready==='true' && location.search==='?topic=${tid}' && document.getElementById('topic-title').textContent==='Tap topic'`), 'a topic press still opens that topic');
      if (phone) assert.equal((await drawer(p)).open, false, 'a topic tap closes the drawer as it navigates');
      assert.equal(await loaded(p), origin, 'navigation stays in this document');
      await shot(p, `item-654-${size}-${theme}-topic`);
      assert.deepEqual(p.errors, []); await p.close();
    });
  }

  // Each outcome owns its root and folder lists. Only seeded IDs enter these selectors.
  const outlineTopics = workspace => `#outline .ol-outcome[data-workspace-id="${workspace}"] > .ol-topics a.nav-item[data-topic-id]`;
  const outlineTopic = (workspace, topic) => `${outlineTopics(workspace)}[data-topic-id="${topic}"]`;

  await check('rail no page has a header bar or Refresh; the logo block tops the rail inside an outcome and main on the outcome page and home, at 1280 and 390, light and dark', async () => {
    for (const [size, theme] of COMBOS) {
      const at = `${size} ${theme}`;
      // A topic page keeps the logo directly above the outline.
      const t = await open(`rail-topic-${size}-${theme}`, '/?topic=t1', size, theme);
      await until(() => t.evaluate(`Boolean(document.querySelector(${JSON.stringify(outlineTopic('w1', 't1'))})?.matches('[aria-current=page]'))`), at + ': the topic rail is drawn');
      if (SIZES[size].mobile) {
        // On a phone the topic comes first: the outline is folded behind "☰ Outcomes" at the top of the topic.
        const folded = await until(async () => { const seen = await top(t); return seen.main[0] === 'topic-header' && seen; }, at + ': the topic heads the page');
        assert.deepEqual(folded.rail, [], at + ': the folded rail shows nothing above the topic');
        assert.equal(folded.control, true, at + ': "☰ Outcomes" is shown');
        assert.match(await t.evaluate('document.getElementById("rail-open").textContent'), /^☰ Outcomes/);
        assert.ok(folded.title < folded.height / 4, at + `: the topic's title is near the top of the screen (${folded.title} of ${folded.height})`);
        assert.ok(folded.scroll <= folded.width, at + `: no sideways scroll on the folded topic page (${folded.scroll} of ${folded.width})`);
        await shot(t, `rail-topic-${size}-${theme}-folded`);
        await tap(t, '#rail-open');
        await until(async () => (await drawer(t)).open, at + ': "☰ Outcomes" opens the outline over the topic');
      }
      const topic = await until(async () => { const seen = await top(t); return seen.rail[0] === 'brand' && seen.rail[1] === 'outline' && seen; }, at + ': the logo block, then the outline');
      if (!SIZES[size].mobile) assert.equal(topic.control, false, at + ': no "☰ Outcomes" beside the rail');
      assert.deepEqual([topic.headers, topic.refresh, topic.buttons], [0, false, 0], at + ': no header bar and no Refresh on the topic page');
      assert.equal(topic.brandIn, 'rail', at + ': the logo block is in the rail');
      assert.deepEqual(topic.rail, ['brand', 'outline', 'rail-foot'], at + ': the logo block, then the outline, then the rail\'s foot, and nothing else');
      const conversation = (await view('conversation', { workspace_id: 'w1' })).conversation.topic_id;
      assert.ok(conversation, at + ': the seeded outcome has a Conversation');
      const drawn = await until(async () => {
        const seen = await outline(t), row = seen.outcomes.w1;
        return row?.topics.some(topic => topic.id === 't1') && new URLSearchParams(row.href).get('topic') === conversation && seen;
      }, at + ': the outcome has its own topics and resolved Conversation link');
      assert.deepEqual([drawn.outcomes.w1.open, new URLSearchParams(drawn.outcomes.w1.href).get('topic'), drawn.outcomes.w1.topics.find(row => row.id === 't1').current], [true, conversation, 'page'],
        at + ': the outcome being read is open, its name opens its Conversation, and the open topic is marked');
      assert.deepEqual(topic.brand, ['connection-brand', 'rail-close'], at + ': the logo block holds the identity and phone Close');
      assert.deepEqual(topic.identity, ['wordmark', 'connection-dot'], at + ': the connection dot sits beside the wordmark');
      assert.deepEqual(topic.foot, ['settings-open'], at + ': the Settings monogram ends the rail');
      assert.equal(topic.settings, facts.actor + ', Settings', at + ': Settings identifies the reader');
      assert.equal(topic.name, facts.actor[0].toUpperCase(), at + ': the reader’s initial is drawn');
      assert.deepEqual(await t.evaluate(`[...document.querySelectorAll('#settings-dialog :is(#notify,#health-link,[data-section=Help])')].map(e=>e.id||e.dataset.section)`),
        ['health-link', 'Help', 'notify'], at + ': Settings contains Health, the guide and notification controls');
      assert.deepEqual([topic.outcomesShown, topic.railLabel], [false, 'Outcomes'], at + ': the outline stands for the old list of outcomes');
      assert.ok(topic.scroll <= topic.width, at + `: no sideways scroll on the topic page (${topic.scroll} of ${topic.width})`);
      await shot(t, `rail-topic-${size}-${theme}`);
      assert.deepEqual(t.errors, []); await t.close();
      // The outcome page shares the topic's rail, including the phone drawer.
      const o = await open(`rail-outcome-${size}-${theme}`, '/?workspace=w1', size, theme);
      await until(() => o.evaluate('document.body.dataset.ready === "true" && !!document.querySelector("#outline .ol-outcome[data-workspace-id=w1]")'), at + ': the outcome is ready');
      if (SIZES[size].mobile) {
        const folded = await top(o);
        assert.deepEqual([folded.rail, folded.control], [[], true], at + ': the outcome opens with its rail folded');
        await tap(o, '#rail-open');
        await until(async () => (await drawer(o)).open, at + ': the outcome drawer opens');
      }
      const outcome = await top(o);
      assert.deepEqual([outcome.headers, outcome.refresh, outcome.buttons], [0, false, 0], at + ': no header bar and no Refresh on the outcome page');
      assert.deepEqual([outcome.railShown, outcome.brandIn, outcome.rail], [true, 'rail', ['brand', 'outline', 'rail-foot']],
        at + ': the outcome places the logo above its outline and Settings below it');
      assert.equal(outcome.main[0], 'topic-header', at + ': the outcome header heads main');
      assert.ok(outcome.scroll <= outcome.width, at + `: no sideways scroll on the outcome page (${outcome.scroll} of ${outcome.width})`);
      await shot(o, `rail-outcome-${size}-${theme}`);
      if (size === 'laptop' && theme === 'light') {
        // The wordmark leads back to the list of outcomes.
        await o.point('#rail .brand .wordmark');
        await until(() => o.evaluate('document.body?.dataset.ready==="true" && location.search==="" && Boolean(document.querySelector("#workspaces a[data-workspace-id=w1]"))').catch(() => false), 'the Outcomes home opened');
      }
      assert.deepEqual(o.errors, []); await o.close();
      // On the Outcomes home the logo block heads main, above the outcomes.
      const h = await open(`rail-home-${size}-${theme}`, '/', size, theme);
      await until(() => h.evaluate('Boolean(document.querySelector("#workspaces a[data-workspace-id=w1]"))'), at + ': the outcomes are listed');
      const root = await top(h);
      assert.deepEqual([root.headers, root.refresh, root.buttons, root.railShown, root.main[0], root.main.at(-1)], [0, false, 0, false, 'brand', 'rail-foot'],
        at + ': the home has the logo block first, the rail\'s foot last, and no header or Refresh');
      assert.ok(root.scroll <= root.width, at + `: no sideways scroll on the home (${root.scroll} of ${root.width})`);
      await shot(h, `rail-home-${size}-${theme}`);
      assert.deepEqual(h.errors, []); await h.close();
    }
  });

  // Where the keys are (docs/interaction.md, "Keys across the panes"): an
  // outline row (topic:ID, name:OUTCOME, fold:OUTCOME, or outline:WHAT for the
  // rest of the outline), the right rail (things:SECTION, things:SECTION:ROW),
  // a message (message:ID), or the element's id or tag.
  const keyedAt = p => p.evaluate(`(()=>{const e=document.activeElement;if(!e||e===document.body)return 'body';const li=e.closest('.ol-outcome');
    if(e.closest('#outline')){if(e.dataset.topicId)return 'topic:'+e.dataset.topicId;if(e.classList.contains('ol-name'))return 'name:'+li.dataset.workspaceId;
      if(e.matches('button.ol-disclosure'))return 'outline:disclosure:'+li.dataset.workspaceId;
      if(e.classList.contains('ol-fold'))return 'fold:'+li.dataset.workspaceId;return 'outline:'+(e.id||e.textContent.trim())}
    if(e.closest('#things')){const s=e.closest('.things-sec');return 'things:'+(s?.dataset.key??'')+(e.tagName==='SUMMARY'?'':':'+(e.getAttribute('href')??e.textContent.trim()))}
    const m=e.closest('#messages [data-id]');return m?'message:'+m.dataset.id:e.id||e.tagName.toLowerCase()})()`);
  // The outline as a tree: its role, its Tab stops, whether every row says its
  // level and place and every outcome whether it is open, that it has no fold
  // triangle, the ring on the focused row, and the rows shown.
  const keyTree = p => p.evaluate(`(()=>{const t=document.querySelector('#outline .ol-list'),shown=e=>e.checkVisibility();
    const owned=(t.getAttribute('aria-owns')??'').split(' ').filter(Boolean).map(id=>document.getElementById(id)).filter(Boolean);
    const items=[...owned,...t.querySelectorAll('[role=treeitem]')].filter(e=>shown(e)&&e.getAttribute('role')==='treeitem'),focus=document.activeElement;
    const said=e=>e.dataset.topicId?'topic:'+e.dataset.topicId:e.classList.contains('ol-name')?'name:'+e.closest('.ol-outcome').dataset.workspaceId:'outline:'+(e.id||e.textContent.trim());
    // Each disclosure has its own stop outside the tree's roving rows (docs/rails.md).
    const stops=[...owned,...t.querySelectorAll('a[href],button,summary,input,textarea,[tabindex]')].filter(e=>shown(e)&&e.tabIndex>=0);
    const disclosures=[...t.querySelectorAll('.ol-outcome > .ol-row > button.ol-disclosure')].filter(shown);
    return {role:t.getAttribute('role'),stops:stops.filter(e=>!disclosures.includes(e)).length,
      disclosures:disclosures.filter(e=>stops.includes(e)&&e.matches(':enabled')&&!e.closest('[inert]')
        &&e.checkVisibility({visibilityProperty:true,opacityProperty:true})).map(e=>e.closest('.ol-outcome').dataset.workspaceId),
      folds:t.querySelectorAll('.ol-fold').length===0,
      named:items.length>0&&items.every(e=>['aria-level','aria-setsize','aria-posinset'].every(a=>e.hasAttribute(a))),
      names:[...t.querySelectorAll('.ol-name')].filter(shown).every(e=>['true','false'].includes(e.getAttribute('aria-expanded'))),
      ring:focus&&(t.contains(focus)||owned.includes(focus))?getComputedStyle(focus.matches('.ol-name')?focus.parentElement:focus).outlineStyle:null,rows:items.map(said),
      said:t.nextElementSibling?.getAttribute('role')==='status'?t.nextElementSibling.textContent:null}})()`);
  // The outcomes shown in the outline, top to bottom.
  const outcomeOrder = p => p.evaluate(`[...document.querySelectorAll('#outline .ol-outcome')].filter(li=>!li.hidden).map(li=>li.dataset.workspaceId)`);
  // A press on the logo block beside the wordmark, where nothing is to press, starts Tab there as it does for a
  // person. The rail may have scrolled the place being read into view, past the logo block.
  const fromLogo = async p => {
    const at = await p.evaluate(`(()=>{const b=document.querySelector('.brand');b.scrollIntoView({block:'nearest'});const r=b.getBoundingClientRect(),w=b.querySelector('.wordmark').getBoundingClientRect();
      const x=r.right-6,y=w.top+w.height/2;return {x,y,on:document.elementFromPoint(x,y)===b}})()`);
    assert.ok(at.on, 'the logo block beside the wordmark is the logo block itself, nothing to press');
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    for (const type of ['mousePressed', 'mouseReleased']) await p.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', clickCount: 1 });
  };
  // From the logo block, Tab to the outline's one stop.
  const tabToOutline = async p => {
    await fromLogo(p);
    for (let n = 0; n < 12 && !/^(topic|name):/.test(await keyedAt(p)); ++n) await p.key('Tab');
  };
  // Into the outline, then Home and ↓ to the row named (as keyedAt names it).
  const keysTo = async (p, row) => {
    await tabToOutline(p);
    await p.key('Home');
    const rows = (await keyTree(p)).rows;
    assert.ok(rows.includes(row), `${row} is a row of the outline: ${rows.join(' ')}`);
    for (let n = 0; n < rows.length && await keyedAt(p) !== row; ++n) await p.key('ArrowDown');
    assert.equal(await keyedAt(p), row, `↓ reaches ${row}`);
  };

  await check('rail the outline names an outcome by its light and name, which opens its Conversation; one with no conversation opens its page, and nothing moves when that read lands', async () => {
    // An outcome made before version 28, not yet given its conversation.
    await control({ method: 'older_outcome', workspace_id: 'rail-older', title: 'Older outcome', topic_id: 'rail-older-topic', topic_title: 'Older topic' });
    const t = await page('rail-conversation-none', null, true, { url: facts.origin + '/?topic=rail-older-topic', beforeNavigate: async q => {
      await q.send('Emulation.setDeviceMetricsOverride', SIZES.laptop);
      q.intercept(payload => payload?.name === 'conversation' && payload.args?.workspace_id === 'rail-older');
    } });
    await until(async () => (await outline(t)).outcomes['rail-older']?.topics.some(row => row.id === 'rail-older-topic'), 'the outline holds the outcome being read, open');
    await until(() => t.held.some(entry => entry.payload?.name === 'conversation'), 'the conversation\'s read is held');
    const where = () => t.evaluate(`(()=>{const top=s=>Math.round(document.querySelector(s).getBoundingClientRect().top);
      return {topic:top('#outline a[data-topic-id="rail-older-topic"]'),title:top('#topic-title')}})()`);
    const before = await where();
    assert.equal((await outline(t)).outcomes['rail-older'].href, '?conversation=rail-older', 'until Core says otherwise, the name opens the Conversation');
    assert.equal((await outline(t)).outcomes.w1.href, '?conversation=w1', 'another outcome\'s name opens its Conversation');
    t.intercept(null);
    for (const entry of t.held.splice(0)) await t.release(entry);
    await until(async () => (await outline(t)).outcomes['rail-older'].href === '?workspace=rail-older', 'with no conversation, the name opens the outcome\'s page');
    assert.deepEqual(await where(), before, 'the read landing moves nothing');
    assert.deepEqual(t.errors, []); await t.close();
  });

  await check('rail the pipeline page has a topic page\'s rail: ← Outcomes, the conversation, the Pipeline row, then the topics, at 1280 and 390, light and dark', async () => {
    const pipeline = (operation, enabled) => control({ method: 'pipeline', kind: 'pipeline.configure', operation_id: operation, target: { workspace_id: 'w1' }, args: { enabled } });
    await pipeline('rail-pipeline-on', true);
    try {
      for (const [size, theme] of COMBOS) {
        const at = `${size} ${theme}`;
        const p = await open(`rail-pipeline-${size}-${theme}`, '/?pipeline=w1', size, theme);
        await until(() => p.evaluate('Boolean(document.querySelector("#topics a[data-topic-id=t1]")) && Boolean(document.querySelector("#pipeline-links a"))'), at + ': the rail is drawn');
        if (SIZES[size].mobile) {
          // On a phone the pipeline comes first, as a topic does: the rail is folded behind "☰ Topics".
          const folded = await top(p);
          assert.deepEqual([folded.rail, folded.control], [[], true], at + ': the folded rail shows nothing above the pipeline, and "☰ Topics" is shown');
          await tap(p, '#rail-open');
          await until(async () => (await drawer(p)).open, at + ': "☰ Topics" opens the rail over the pipeline');
        }
        const seen = await top(p);
        assert.deepEqual(seen.rail.slice(0, 5), ['brand', 'outcomes-home', 'conversation-navigation', 'pipeline-navigation', 'topic-navigation'],
          at + ': the logo block, ← Outcomes, the outcome\'s conversation, its Pipeline row, then the topics');
        const row = await p.evaluate(`(()=>{const a=document.querySelector('#conversation-row a.conversation-row');return a&&{name:a.querySelector('.conversation-name').firstChild.textContent,href:a.getAttribute('href'),current:a.getAttribute('aria-current')}})()`);
        assert.deepEqual(row, { name: 'Isolated wiring', href: '?conversation=w1', current: null }, at + ': the row names the outcome and opens its conversation');
        assert.ok(seen.scroll <= seen.width, at + `: no sideways scroll on the pipeline page (${seen.scroll} of ${seen.width})`);
        await shot(p, `rail-pipeline-${size}-${theme}`);
        assert.deepEqual(p.errors, []); await p.close();
      }
    } finally {
      // The checks after this one expect the topic page's rail without a Pipeline row.
      await pipeline('rail-pipeline-off', false);
    }
  });

  await check('rail Tab from the logo block reaches the outline as one stop, on the topic being read: no fold triangle, the next Tab leaves it and Shift-Tab comes back', async () => {
    const p = await open('rail-tab', '/?topic=t1');
    await until(() => p.evaluate(`(() => {
      const row = document.querySelector(${JSON.stringify(outlineTopic('w1', 't1'))});
      const pencil = row?.closest('.ol-outcome')?.querySelector(':scope > .ol-row > button.ol-new-topic');
      return row?.matches('[aria-current=page]') && !row.closest('[inert]') && pencil?.matches(':enabled')
        && !pencil.closest('[hidden], [inert], [aria-disabled=true]') && pencil.getClientRects().length > 0;
    })()`), 'the outline is ready');
    // A press on the logo block starts Tab there, as it would for a person.
    await fromLogo(p);
    const order = [], outcomes = await outcomeOrder(p);
    for (let n = 0; n < outcomes.length + 12 && !/^(topic|name):/.test(order.at(-1) ?? ''); ++n) { await p.key('Tab'); order.push(await keyedAt(p)); }
    // The Outcomes heading's pencil is a row of the outline (item 305), not a Tab stop of its own.
    assert.equal(order.at(-1), 'topic:t1', 'Tab reaches the outline on the topic being read: ' + order.join(' '));
    assert.ok(!order.includes('outline:outline-new-outcome'), 'and passes no New outcome on its way: ' + order.join(' '));
    const seen = await keyTree(p);
    assert.deepEqual(seen.disclosures, outcomes, 'each visible outcome has its own disclosure stop');
    assert.deepEqual([seen.role, seen.stops, seen.folds, seen.named, seen.names], ['tree', 1, true, true, true],
      'one roving tree stop, each row with its level and place, each outcome with its disclosure state and no legacy fold button');
    await p.key('Tab');
    const after = await keyedAt(p);
    assert.ok(!/^(topic|name|fold):/.test(after), 'the next Tab leaves the outline: ' + after);
    await p.key('Tab', 8);
    assert.equal(await keyedAt(p), 'topic:t1', 'Shift-Tab comes back to the same row');
    // The monogram is the rail footer’s one stop. Health and Help are now in Settings.
    const on = [];
    for (let n = 0; n < outcomes.length + 6 && on.at(-1) !== 'settings-open'; ++n) { await p.key('Tab'); on.push(await keyedAt(p)); }
    assert.equal(on.at(-1), 'settings-open', 'Tab reaches Settings in the rail foot: ' + on.join(' '));
    assert.ok(on.slice(0, -1).every(at => at.startsWith('outline:')), 'nothing from the page comes first: ' + on.join(' '));
    // The two forward walks meet at the selected topic. Count each disclosure
    // actually reached, omitting the extra Tab and Shift-Tab round trip.
    assert.deepEqual([...order, ...on].filter(at => at.startsWith('outline:disclosure:')),
      outcomes.map(id => 'outline:disclosure:' + id), 'Tab visits every disclosure once in outcome order');
    await p.key('Enter');
    await until(() => p.evaluate('document.querySelector("#settings-dialog").open'), 'Return opens Settings');
    const stops = [];
    for (let i = 0; i < 20 && stops.at(-1) !== 'Help'; ++i) {
      await p.key('Tab');
      stops.push(await p.evaluate('document.activeElement.dataset.section ?? document.activeElement.id'));
    }
    assert.deepEqual(stops.filter(name => name === 'Health' || name === 'Help'), ['Health', 'Help'], 'Tab reaches Health and then the guide');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail an ask in another outcome lights its row and the waiting total live; on the outcome page an ask it cannot name lights ← Outcomes; answering clears both', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-ask-o', title: 'Asking outcome', topic: { id: 'rail-ask-t', title: 'Asking topic' } });
    const p = await open('rail-light', '/?topic=t1');
    const clearAsk = row => row && !row.lit && !row.ask && !/Waiting on you/.test(row.standing);
    await until(async () => clearAsk((await outline(p)).outcomes['rail-ask-o']), 'the other outcome is listed, unlit, at first');
    const waitingBefore = parseInt((await outline(p)).waiting.text, 10);
    const before = await loaded(p);
    // An agent on its team asks the reader there, through its CLI.
    const deckAsk = await seedAsk(control, { operation_id: 'rail-ask', body: 'Which deck do we send?', topic_id: 'rail-ask-t' }, facts.actor, ['Short deck', 'Full deck']);
    let asked, coverAsk, o, outcomeBefore;
    try {
      const lit = await until(async () => {
        const seen = await outline(p), row = seen.outcomes['rail-ask-o'];
        return row?.lit && row.ask?.shown && parseInt(seen.waiting.text, 10) === waitingBefore + 1 && seen;
      }, 'the ask lights that outcome\'s row, live');
      assert.deepEqual(lit.outcomes['rail-ask-o'].ask, { text: 'Ask', title: '1 Ask waiting on you', shown: true });
      assert.match(lit.outcomes['rail-ask-o'].standing, /Waiting on you/, 'its standing line says it waits on the reader');
      assert.equal(parseInt(lit.waiting.text, 10), waitingBefore + 1, 'and the waiting total counts it: ' + lit.waiting.text);
      assert.equal(lit.outcomes['rail-ask-o'].open, false, 'the outline did not open it by itself');
      assert.equal(await loaded(p), before, 'with no reload');
      await shot(p, 'rail-light-topic');
      // The other Ask counts towards total attention, but only the team outcome can be named in this outline.
      asked = await control({ method: 'elsewhere_ask', operation_id: 'rail-ask-elsewhere', body: 'And the cover?' });
      // Read the opening Ask from the new topic returned by elsewhere_ask.
      coverAsk = (await view('topic', { topic_id: asked.topic_id })).topic.asks.find(ask => ask.actor_id === facts.actor);
      assert.ok(coverAsk?.message_id, 'the other outcome has an Ask for this reader');
      o = await open('rail-light-outcome', '/?workspace=w1');
      outcomeBefore = await loaded(o);
      const there = await until(async () => {
        const h = await home(o), { outcomes } = await outline(o);
        return h.lit && h.words && h.named.length && outcomes['rail-ask-o']?.ask?.shown && h;
      }, 'the outcome page counts both waits and shows the named Ask');
      assert.deepEqual(there, { lit: true, words: '2 other outcomes are waiting on you', label: 'Outcomes. 2 other outcomes are waiting on you.',
        named: [['rail-ask-o', '1 in Asking outcome ›']] });
      const out = await outline(o);
      assert.equal(out.outcomes[asked.workspace_id], undefined, 'the private outcome is not listed');
      assert.deepEqual(out.outcomes['rail-ask-o'].ask, lit.outcomes['rail-ask-o'].ask);
      assert.equal(parseInt(out.waiting.text, 10), waitingBefore + 1, 'the visible total excludes the private outcome');
      await shot(o, 'rail-light-outcome');
    } finally {
      // A failed desktop assertion must not leave a question waiting in the phone case.
      await control({ method: 'agent_message', operation_id: 'rail-answer', sender: 'person', topic_id: 'rail-ask-t', whole_topic: true,
        post_args: { reply_to: deckAsk.result.message_id }, body: 'The short one.' });
      if (coverAsk?.message_id) await control({ method: 'agent_message', operation_id: 'rail-answer-elsewhere', sender: 'person', topic_id: asked.topic_id, whole_topic: true,
        post_args: { reply_to: coverAsk.message_id }, body: 'The blue one.' });
    }
    await until(async () => {
      const h = await home(o), { outcomes } = await outline(o);
      return h.lit === false && !h.words && !h.label && !h.named.length && clearAsk(outcomes['rail-ask-o']);
    }, 'both the total and the named Ask clear on the outcome page');
    assert.equal(await loaded(o), outcomeBefore, 'the outcome did not reload');
    await p.send('Page.bringToFront');
    await until(async () => {
      const seen = await outline(p);
      return clearAsk(seen.outcomes['rail-ask-o']) && parseInt(seen.waiting.text, 10) === waitingBefore;
    }, 'and the row and waiting count clear on the topic page');
    assert.equal(await loaded(p), before, 'still with no reload');
    assert.deepEqual([...p.errors, ...o.errors], []);
    await o.close(); await p.close();
  });

  await check('rail on a phone, waited on only in the outcome being read, the line under the header never says so; a wait in another outcome shows there', async () => {
    // An agent asks the reader in t1, in this outcome w1: only this outcome waits.
    const hereAsk = await seedAsk(control, { operation_id: 'rail-here-ask', body: 'Is the outline right?', topic_id: 't1' }, facts.actor, ['Yes', 'No']);
    // Every state the line under the header is drawn in, from the page's first script on.
    const watch = `(()=>{window.lineSeen=[];const seen=()=>{const l=document.getElementById('outline-elsewhere');
      const now=l?{shown:!l.hidden,words:l.textContent}:null,last=lineSeen.at(-1);
      if(now&&JSON.stringify(now)!==JSON.stringify(last))lineSeen.push(now)};new MutationObserver(seen).observe(document,{subtree:true,childList:true,attributes:true,characterData:true})})()`;
    let p, before, elsewhereAsk;
    try {
      p = await page('rail-here', null, true, { url: facts.origin + '/?topic=t1', beforeNavigate: async q => {
        await q.send('Emulation.setDeviceMetricsOverride', SIZES.phone);
        await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await q.send('Page.addScriptToEvaluateOnNewDocument', { source: watch });
      } });
      // The drawer is still closed. Check the phone control's own state without opening it during the no-flash watch.
      const phoneAsk = row => row?.lit && /Waiting on you/.test(row.question);
      await until(async () => phoneAsk((await outline(p)).outcomes.w1), 'the outline has read that this outcome waits');
      before = await loaded(p);
      await control({ method: 'light_outcome', outcome: 'rail-here-o', title: 'Waiting elsewhere', topic: { id: 'rail-here-t', title: 'Elsewhere topic' } });
      // A Tell makes the unread and question totals different even in a fresh fixture.
      const news = await seedMessage(control, { method: 'agent_message', operation_id: 'rail-here-news', topic_id: 'rail-here-t',
        whole_topic: true, post_args: { intent: 'tell', addressees: [facts.actor] }, body: 'The new cover is ready.' });
      assert.equal(news.status, 'committed');
      await until(() => p.evaluate('lineSeen.at(-1)?.shown && /new in/.test(lineSeen.at(-1).words)'), 'the Tell shows as new elsewhere');
      const loading = await p.evaluate('lineSeen.length');
      elsewhereAsk = await seedAsk(control, { operation_id: 'rail-here-elsewhere', body: 'And the cover?', topic_id: 'rail-here-t' }, facts.actor, ['Yes', 'No']);
      const line = await until(async () => { const seen = await p.evaluate('lineSeen.at(-1)'); return seen?.shown && /waiting on you/.test(seen.words) && seen; }, 'the wait elsewhere shows under the header, live');
      const others = (await view('workspaces', { limit: 100 })).items.filter(item => item.id !== 'w1');
      const fresh = others.filter(item => item.unread > 0);
      assert.equal(fresh.find(item => item.id === 'rail-here-o')?.unread, 2, 'the Tell and the Ask are both unread');
      const total = fresh.reduce((n, item) => n + item.unread, 0);
      assert.deepEqual(others.filter(item => item.wait_counts.questions > 0).map(item => item.id), ['rail-here-o']);
      assert.equal(line.words, `${total} new in ${fresh.length} other outcome${fresh.length === 1 ? '' : 's'} · 1 waiting on you›`,
        'the line counts new messages separately and only the other outcome’s question');
      const seen = await p.evaluate('lineSeen');
      await until(async () => {
        const { outcomes } = await outline(p);
        return phoneAsk(outcomes.w1) && phoneAsk(outcomes['rail-here-o']);
      }, 'the two phone controls name their own waiting questions');
      assert.deepEqual(seen.slice(0, loading).filter(state => /waiting on you/.test(state.words)), [], 'while only this outcome waits, the line never says so: ' + JSON.stringify(seen));
      // The line opens the outline.
      await p.evaluate("document.getElementById('outline-elsewhere').scrollIntoView({block:'center', behavior:'instant'})");
      await tap(p, '#outline-elsewhere');
      await until(async () => (await drawer(p)).open, 'the line opens the outline over the topic');
    } finally {
      // Answer the exact seeded questions even if a tap or a badge check failed.
      await control({ method: 'agent_message', operation_id: 'rail-here-answer', sender: 'person', topic_id: 't1', whole_topic: true,
        post_args: { reply_to: hereAsk.result.message_id }, body: 'Yes.' });
      if (elsewhereAsk) await control({ method: 'agent_message', operation_id: 'rail-here-elsewhere-answer', sender: 'person', topic_id: 'rail-here-t', whole_topic: true,
        post_args: { reply_to: elsewhereAsk.result.message_id }, body: 'The blue one.' });
    }
    await until(async () => {
      const { outcomes } = await outline(p);
      return [outcomes['rail-here-o'], outcomes.w1].every(row => row && !row.lit && !row.ask && row.question === null)
        && await p.evaluate('!lineSeen.at(-1).shown || !/waiting on you/.test(lineSeen.at(-1).words)');
    }, 'answered, the lights go');
    assert.equal(await loaded(p), before, 'both phone updates arrived without reloading');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail at 390 "☰ Outcomes" opens the outline over the topic on the open topic, whole with its lit neighbour; Close, Escape and a topic in it dismiss it', async () => {
    // Twelve topics, newest first in the rail; the open one is the ninth, and
    // the one after it waits on the reader.
    const ids = Array.from({ length: 12 }, (_, n) => 'rail-drawer-' + String(n).padStart(2, '0'));
    let drawerAsk;
    for (const [n, id] of ids.entries()) {
      await control({ method: 'navigation_topics', topics: [{ id, title: 'Drawer topic ' + n }] });
      // Post before creating the newer topics, so topic 3 stays ninth in recency order.
      if (n === 2) drawerAsk = await seedAsk(control, { operation_id: 'rail-drawer-lit', topic_id: id, member: true,
        body: 'Is this the right drawer?' }, facts.actor, ['Yes', 'No']);
    }
    const askId = drawerAsk.result.message_id;
    assert.ok(askId, 'the drawer Ask committed');
    try {
      const waitingTopic = (await view('topic', { topic_id: ids[2] })).topic;
      assert.deepEqual(waitingTopic.asks.filter(ask => ask.actor_id === facts.actor).map(ask => ask.message_id), [askId]);
      const { counts } = await view('topic_dossier_counts', { topic_id: ids[2] });
      assert.deepEqual([counts.wait_counts.questions, counts.wait_counts.to_accept], [1, 0], 'exactly one question waits on the reader in Drawer topic 2');
      for (const theme of ['light', 'dark']) {
        const p = await open('rail-drawer-' + theme, '/?topic=' + ids[3], 'phone', theme);
        // A short phone leaves a scrollable drawer even with compact rows and only these twelve topics.
        await p.send('Emulation.setDeviceMetricsOverride', { ...SIZES.phone, height: 640 });
        // Every topic, in the outline under its outcome (shown once the outline has drawn the outcomes above it).
        const rowsInW1 = JSON.stringify(outlineTopics('w1'));
        await until(() => p.evaluate(`(() => {
          const rows = [...document.querySelectorAll(${rowsInW1})];
          return ${JSON.stringify(ids)}.every(id => rows.filter(a => a.dataset.topicId === id).length === 1)
            && rows.some(a => a.dataset.topicId === ${JSON.stringify(ids[3])} && a.matches('[aria-current=page]'));
        })()`), theme + ': the rail holds every topic');
        const { focus: _unused, ...folded } = await drawer(p);
        assert.deepEqual(folded, { open: false, backdrop: false, inert: false, expanded: 'false' }, theme + ': folded as the page opens');
        await tap(p, '#rail-open');
        await until(async () => (await drawer(p)).open, theme + ': "☰ Outcomes" opens it');
        const seen = await p.evaluate(`(()=>{const r=document.getElementById('rail'),b=r.getBoundingClientRect(),rows=[...document.querySelectorAll(${rowsInW1})];
          const open=rows.find(a=>a.getAttribute('aria-current')==='page'),lit=rows[rows.indexOf(open)+1],box=e=>{const x=e.getBoundingClientRect();return [x.top,x.bottom]};
          const mark=lit?.querySelector('.rail-need[data-lands=waiting]');
          return {index:rows.indexOf(open),litId:lit?.dataset.topicId,lit:Boolean(mark?.checkVisibility({visibilityProperty:true,opacityProperty:true})&&mark.textContent==='Ask'&&mark.title==='1 Ask waiting on you'),drawer:[b.left,b.right,b.top,b.bottom],row:box(open),neighbour:box(lit),
            scrolled:r.scrollTop,room:r.scrollHeight-r.clientHeight,cover:document.elementFromPoint(innerWidth-12,innerHeight/2)?.closest('#rail')?.id,
            flash:['rail-open','rail-close'].map(id=>getComputedStyle(document.getElementById(id)).webkitTapHighlightColor),
            width:innerWidth,height:innerHeight,pageX:scrollX,pageY:scrollY,scroll:document.documentElement.scrollWidth}})()`);
        assert.equal(seen.index, 8, theme + ': the open topic is the ninth');
        assert.deepEqual([seen.litId, seen.lit], [ids[2], true], theme + ': the topic after it waits on the reader');
        assert.deepEqual(await drawer(p), { open: true, backdrop: false, inert: true, expanded: 'true', focus: ids[3] }, theme + ': open over the topic, the focus on the open topic');
        assert.ok(seen.drawer[0] === 0 && seen.drawer[1] === seen.width && seen.drawer[2] === 0 && seen.drawer[3] === seen.height, theme + ': the drawer fills the screen, ' + JSON.stringify(seen.drawer));
        assert.equal(seen.cover, 'rail', theme + ': the drawer covers the right edge');
        assert.deepEqual(seen.flash, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'], theme + ': a tap on "☰ Outcomes" or Close leaves no highlight over the drawer');
        const whole = ([top, bottom]) => top >= seen.drawer[2] - 0.5 && bottom <= seen.drawer[3] + 0.5;
        assert.ok(whole(seen.row) && whole(seen.neighbour), theme + ': the open topic and its lit neighbour show whole: ' + JSON.stringify(seen));
        assert.ok(seen.room > 0 && seen.scrolled > 0, theme + `: the drawer scrolled itself to the open topic (${seen.scrolled} of ${seen.room})`);
        assert.ok(seen.pageX === 0 && seen.pageY === 0 && seen.scroll <= seen.width, theme + `: the page itself did not scroll (${seen.pageX}, ${seen.pageY}; ${seen.scroll} of ${seen.width})`);
        await shot(p, 'rail-drawer-' + theme);
        await tap(p, '#rail-close');
        await until(async () => !(await drawer(p)).open, theme + ': Close dismisses the drawer');
        assert.deepEqual(await drawer(p), { open: false, backdrop: false, inert: false, expanded: 'false', focus: 'control' }, theme + ': closed, the focus back on "☰ Outcomes"');
        // Escape closes it too.
        await tap(p, '#rail-open'); await until(async () => (await drawer(p)).open, theme + ': open again');
        await p.key('Escape');
        await until(async () => !(await drawer(p)).open, theme + ': Escape closes it');
        assert.equal((await drawer(p)).focus, 'control', theme + ': the focus back on "☰ Outcomes"');
        // A topic in it opens that topic, at the top of the screen, and the drawer is closed.
        await tap(p, '#rail-open'); await until(async () => (await drawer(p)).open, theme + ': open once more');
        await tap(p, outlineTopic('w1', ids[2]));
        await until(() => p.evaluate(`document.body.dataset.ready==="true" && new URL(location.href).searchParams.get("topic")===${JSON.stringify(ids[2])} && document.querySelector("#topic-title").textContent==="Drawer topic 2"`).catch(() => false), theme + ': the topic tapped opens');
        const after = await top(p);
        assert.deepEqual([(await drawer(p)).open, after.rail, after.main[0]], [false, [], 'topic-header'], theme + ': with the rail folded again and the topic first');
        assert.ok(after.title < after.height / 4, theme + `: its title near the top of the screen (${after.title} of ${after.height})`);
        await shot(p, 'rail-drawer-chosen-' + theme);
        assert.deepEqual(p.errors, []); await p.close();
      }
    } finally {
      // Keep the next check independent of the drawer result.
      await control({ method: 'agent_message', operation_id: 'rail-drawer-answer', sender: 'person', topic_id: ids[2],
        whole_topic: true, post_args: { reply_to: askId }, body: 'Yes.' });
    }
  });

  // The pencils of the outline as drawn (item 305): the Outcomes heading's, and each outcome's shown, with
  // what shows of it (its opacity), its box against its row's name and the rail, its name and absence of a tooltip,
  // whether its title line is open, and whether its glyph is New message's.
  const pencils = p => p.evaluate(`(()=>{const glyph=document.querySelector('#new-message svg path')?.getAttribute('d'),rail=document.getElementById('rail').getBoundingClientRect();
    const seen=(e,name)=>{if(!e)return null;const b=e.getBoundingClientRect(),n=name?.getBoundingClientRect();
      return {shown:Number(getComputedStyle(e).opacity),visible:e.getClientRects().length>0,open:name?.closest('.ol-outcome')?.hasAttribute('data-open'),width:Math.round(b.width),height:Math.round(b.height),label:e.getAttribute('aria-label'),tip:e.getAttribute('title'),
        expanded:e.getAttribute('aria-expanded'),glyph:Boolean(glyph)&&e.querySelector('svg path')?.getAttribute('d')===glyph,
        inRail:b.left>=rail.left-0.5&&b.right<=rail.right+0.5,besideName:n?b.left>=n.right-0.5&&b.top<n.bottom&&b.bottom>n.top:null}};
    return {heading:seen(document.getElementById('outline-new-outcome')),
      outcomes:Object.fromEntries([...document.querySelectorAll('#outline .ol-outcome')].filter(li=>!li.hidden).map(li=>[li.dataset.workspaceId,seen(li.querySelector('.ol-new-topic'),li.querySelector('.ol-name'))])),
      plusRows:[...document.querySelectorAll('#outline button,#outline a')].filter(e=>e.getClientRects().length&&/^\\+?\\s*New topic$/.test(e.textContent.trim())).length,
      pageButton:document.getElementById('new-topic').getClientRects().length>0}})()`);
  await check('rail at 320, 375 and 390 the pencil beside the outcome in the open drawer always shows when the outcome is open, 44px, and one tap shows the New topic title line, focused, in the drawer, opening and folding nothing; an empty Return is refused in plain words; Escape closes the line, and Return starts the topic', async () => {
    for (const [width, theme] of [[320, 'light'], [320, 'dark'], [375, 'light'], [375, 'dark'], [390, 'light'], [390, 'dark']]) {
      const at = `${width} ${theme}`;
      const p = await page('rail-new-topic-' + width + '-' + theme, null, true, { url: facts.origin + '/?topic=t1', beforeNavigate: async q => {
        await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        await q.send('Emulation.setDeviceMetricsOverride', { ...SIZES.phone, width });
        await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      } });
      await tap(p, '#rail-open');
      await until(async () => (await drawer(p)).open, at + ': "☰ Outcomes" opens it');
      await until(() => p.evaluate(`!document.documentElement.hasAttribute('data-rails-reading') &&
        Boolean(document.querySelector('#ol-pencil-w1')?.getClientRects().length)`), at + ': the open outcome pencil is ready to press');
      // On a phone the heading and open outcomes have 44px pencils. Folded outcomes leave that room for the name.
      const drawn = await pencils(p), titles = Object.fromEntries((await view('workspaces', { limit: 100 })).items.map(item => [item.id, item.title]));
      assert.ok(drawn.outcomes.w1 && drawn.heading, at + ': the outcome being read and the Outcomes heading each have a pencil: ' + JSON.stringify(drawn));
      assert.equal(drawn.outcomes.w1.open, true, at + ': the outcome being read is open');
      for (const [id, pen] of [['heading', drawn.heading], ...Object.entries(drawn.outcomes)]) {
        if (id !== 'heading' && !pen.open) {
          assert.equal(pen.visible, false, `${at}: no creation pencil on the folded ${id} row`);
          continue;
        }
        assert.deepEqual([pen.visible, pen.shown, pen.width >= 44, pen.height >= 44, pen.glyph, pen.inRail], [true, 1, true, true, true, true], `${at}: ${id}'s visible pencil is 44px and uses New message's glyph: ${JSON.stringify(pen)}`);
        if (id !== 'heading') assert.deepEqual([pen.besideName, pen.label, pen.tip], [true, `New topic in ${titles[id]}`, null], `${at}: ${id}'s pencil sits beside its name, with its accessible name: ${JSON.stringify(pen)}`);
      }
      assert.deepEqual([drawn.heading.label, drawn.heading.tip], ['New outcome', null], at + ': the heading\'s pencil is New outcome');
      assert.deepEqual([drawn.plusRows, drawn.pageButton], [0, false], at + ': no + New topic row is left in the outline, nor the page\'s own New topic');
      // One tap: the line shows in the open drawer, under the outcome's row, with the focus in it; the outcome stays open and the page stays.
      const line = () => p.evaluate(`(()=>{const l=document.getElementById('ol-new-topic-w1'),r=document.getElementById('rail'),b=l?.getBoundingClientRect(),d=r.getBoundingClientRect(),row=document.querySelector('.ol-outcome[data-workspace-id=w1] .ol-row');
        return {shown:Boolean(l)&&l.getClientRects().length>0&&b.top>=d.top&&b.bottom<=d.bottom&&b.left>=d.left&&b.right<=d.right,focused:document.activeElement===l,open:r.classList.contains('open'),active:document.activeElement?.id??null,
          underRow:Boolean(l)&&row.nextElementSibling===l.closest('.one-line')}})()`);
      const place = () => p.evaluate(`({search:location.search,open:document.querySelector('.ol-outcome[data-workspace-id=w1]').hasAttribute('data-open')})`);
      const tapped = () => until(() => p.evaluate('document.getElementById("ol-pencil-w1").getAttribute("aria-expanded")==="true"'), at + ': the tap reached the pencil');
      const before = await place();
      await p.evaluate('document.getElementById("ol-pencil-w1").scrollIntoView({block:"center"})');
      await tap(p, '#ol-pencil-w1'); await tapped();
      assert.deepEqual(await line(), { shown: true, focused: true, open: true, active: 'ol-new-topic-w1', underRow: true }, at + ': one tap shows the line, focused, under the outcome, in the open drawer');
      assert.deepEqual(await place(), before, at + ': the tap opened and folded nothing, and the page stayed');
      const seen = await p.evaluate('({scroll:document.documentElement.scrollWidth,width:innerWidth})');
      assert.ok(seen.scroll <= seen.width, at + `: no sideways scroll (${seen.scroll} of ${seen.width})`);
      await shot(p, `rail-new-topic-${width}-${theme}`);
      // Refused: Return with no title says so in plain words, keeps the line, and nothing scrolls sideways.
      await p.key('Enter');
      await until(() => p.evaluate(`document.querySelector('#ol-new-topic-w1 + .one-line-state')?.textContent==='Type the topic’s title, then press Return.'`), at + ': an empty Return is refused in plain words');
      const refused = await p.evaluate(`(()=>{const s=document.querySelector('#ol-new-topic-w1 + .one-line-state'),b=s.getBoundingClientRect(),d=document.getElementById('rail').getBoundingClientRect();
        return {inRail:b.left>=d.left&&b.right<=d.right,scroll:document.documentElement.scrollWidth<=innerWidth,focused:document.activeElement?.id}})()`);
      assert.deepEqual(refused, { inRail: true, scroll: true, focused: 'ol-new-topic-w1' }, at + ': the refusal shows in the drawer, the line keeps the focus, nothing scrolls sideways');
      await shot(p, `rail-new-topic-refused-${width}-${theme}`);
      // Escape closes the line and gives the pencil the focus; the drawer stays open.
      await p.key('Escape');
      await until(() => p.evaluate('!document.getElementById("ol-new-topic-w1")'), at + ': Escape closes the line');
      assert.deepEqual(await drawer(p), { open: true, backdrop: false, inert: true, expanded: 'true', focus: 'ol-pencil-w1' }, at + ': the drawer stays open, the focus on the pencil');
      // Again, and Return starts the topic: it opens first on the page, the drawer folded.
      await tap(p, '#ol-pencil-w1'); await tapped();
      assert.deepEqual(await line(), { shown: true, focused: true, open: true, active: 'ol-new-topic-w1', underRow: true }, at + ': the line again');
      const title = 'Started from the drawer ' + width + ' ' + theme;
      await p.send('Input.insertText', { text: title }); await p.key('Enter');
      await until(() => p.evaluate(`document.body.dataset.ready==="true" && new URL(location.href).searchParams.has("topic") && document.querySelector("#topic-title").textContent===${JSON.stringify(title)}`).catch(() => false), at + ': the new topic opens');
      const id = await p.evaluate('new URL(location.href).searchParams.get("topic")');
      assert.equal((await view('topic', { topic_id: id })).topic.workspace_id, 'w1', at + ': the topic is in the outcome whose pencil was tapped');
      const after = await top(p);
      assert.deepEqual([(await drawer(p)).open, after.rail, after.main[0]], [false, [], 'topic-header'], at + ': with the rail folded and the new topic first');
      await until(() => p.evaluate(`document.querySelector('.topic-roster-heading[data-pick-topic-agents] h2 .knowledge-small-caps')?.textContent === 'Agents and people'`),
        at + ': the new topic opens on the Agents picker');
      assert.equal(await p.evaluate("document.querySelectorAll('dialog[open]').length"), 0);
      await shot(p, 'rail-new-topic-started-' + width + '-' + theme);
      const feedTab = 'button[role="tab"][aria-controls="messages"]';
      const feedBack = '.topic-roster-heading[data-pick-topic-agents] > button';
      const feed = await p.evaluate(`document.querySelector(${JSON.stringify(feedTab)})?.getClientRects().length`) ? feedTab : feedBack;
      await tap(p, feed);
      await until(() => p.evaluate('!document.querySelector("body[data-topic-agents]")'), at + ': returned to the feed');
      await tap(p, '#new-message');
      await until(() => p.evaluate("document.getElementById('new-message-sheet').open"), at + ': explicit New message still opens its sheet');
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  await check('rail a write elsewhere shows with no reload, and an unconfirmed state change says where the topic stands', async () => {
    const p = await open('rail-writes', '/?topic=t1');
    const before = await loaded(p);
    const text = 'Written by an agent through its CLI while the page is open';
    await seedMessage(control, { method: 'agent_message', operation_id: 'rail-write', body: text, topic_id: 't1' });
    await until(() => p.evaluate(`document.querySelector('#messages').textContent.includes(${JSON.stringify(text)})`), 'the write shows');
    assert.equal(await loaded(p), before, 'with no reload');
    // A state change whose answer is lost: Core took it, the page was not told.
    // Where it stands is in Topic settings, which the gear beside the title
    // opens: the note saves on Return, and the chip tapped after it is lost.
    await p.evaluate('scrollTo(0,0)');
    await pointTopicSettings(p, until);
    await until(() => p.evaluate("document.querySelector('#topic-settings').open"), 'Topic settings is open');
    await p.point('#topic-state-note'); await p.send('Input.insertText', { text: 'Ready for a read' }); await p.key('Enter');
    await until(async () => (await view('topic', { topic_id: 't1' })).topic.state_note === 'Ready for a read', 'the note is saved');
    await until(() => p.evaluate("document.querySelector('#topic-state > p.notice')?.textContent === 'Saved'"), 'and said to be');
    const sentBefore = p.calls.filter(c => c.payload?.kind === 'topic.update').length;
    p.intercept(payload => payload?.kind === 'topic.update');
    await p.point('#topic-state [data-state=review]');
    const held = await until(() => p.held.find(h => h.payload?.kind === 'topic.update'), 'the state change reached Core');
    p.intercept(null);
    await p.send('Fetch.fulfillRequest', { requestId: held.event.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify({ instance_id: facts.instance_id, status: 'unknown' })).toString('base64') });
    const notice = await until(async () => { const words = await p.evaluate("document.querySelector('#topic-state > p.notice')?.textContent ?? ''"); return words.startsWith('The change was not confirmed') && words; }, 'the panel says the change was not confirmed');
    assert.match(notice, new RegExp('^The change was not confirmed\\. It stands as: Ready for review · Ready for a read — you, (Yesterday )?\\d{1,2}:\\d{2} (AM|PM)\\.$'), 'and where the topic stands, as read again: ' + notice);
    assert.equal(p.calls.filter(c => c.payload?.kind === 'topic.update').length, sentBefore + 1, 'the change is never sent again');
    assert.equal((await view('topic', { topic_id: 't1' })).topic.state, 'review', 'Core holds the change the page reports');
    await shot(p, 'rail-state-unconfirmed');
    assert.deepEqual(p.errors, []);
  });

  await check('rail the opening page follows a save made elsewhere while it holds no unsaved writing, and keeps unsaved writing', async () => {
    // An opening's own page is where a topic started before is resumed (New topic is one title line).
    const p = await open('rail-opening', '/?workspace=w1&opening=rail-opening&opening_topic=rail-opening-topic');
    await until(() => p.evaluate('document.body.dataset.ready==="true" && new URL(location.href).searchParams.has("opening") && Boolean(document.querySelector("#opening-title-input"))').catch(() => false), 'the opening page');
    const opening = await p.evaluate('new URL(location.href).searchParams.get("opening")');
    const title = () => p.evaluate('document.querySelector("#opening-title-input").value');
    await p.point('#opening-title-input'); await p.send('Input.insertText', { text: 'Typed on this page' });
    await until(() => p.evaluate('document.querySelector("#opening-save-state").textContent==="Saved"'), 'saved');
    const before = await loaded(p);
    await control({ method: 'opening_save', operation_id: 'rail-opening-cli-1', opening_id: opening, title: 'Saved through the CLI' });
    await until(async () => await title() === 'Saved through the CLI', 'the page follows the save made elsewhere');
    assert.equal(await loaded(p), before, 'with no reload');
    assert.equal(await p.evaluate('document.querySelector("#opening-save-state").textContent'), 'Saved');
    // Writing the page has not saved yet is the person's: a save elsewhere does not replace it.
    p.recordResponses();
    await p.point('#opening-title-input'); await p.key('a', 4); await p.send('Input.insertText', { text: 'Not saved yet' });
    const typed = Date.now();
    await control({ method: 'opening_save', operation_id: 'rail-opening-cli-2', opening_id: opening, title: 'Saved through the CLI again' });
    const sent = Date.now();
    await until(() => p.responses.some(r => r.payload?.name === 'workspace_topics' && r.at >= sent), 'the page read again after that commit');
    assert.equal(p.calls.some(c => c.payload?.kind === 'opening.save' && c.at >= typed && c.at <= sent), false, 'the page had not saved its writing when the save elsewhere landed');
    assert.equal(await title(), 'Not saved yet', 'the unsaved title stays');
    await shot(p, 'rail-opening-kept');
    assert.deepEqual(p.errors, []);
  });

  await check('rail a second tab on one new outcome form turns editable when the first tab closes', async () => {
    const url = '/?new=outcome&intent=rail-two-tabs';
    const first = await open('rail-form-first', url);
    await first.point('#outcome-title-input'); await first.send('Input.insertText', { text: 'Started in the first tab' });
    await until(() => first.evaluate('document.querySelector("#outcome-page").textContent.includes("Form saved on this browser")'), 'the form saved');
    const second = await open('rail-form-second', url);
    assert.equal(await second.evaluate('document.querySelector("#outcome-page").textContent.includes("Open in another tab — read-only until that tab closes")'), true, 'the second tab is read-only and says until when');
    assert.equal(await second.evaluate('document.querySelector("#create-outcome").disabled'), true);
    const before = await loaded(second);
    await first.close();
    await until(() => second.evaluate('!document.querySelector("#create-outcome").disabled'), 'editable once the first tab closed');
    assert.equal(await second.evaluate('document.querySelector("#outcome-title-input").value'), 'Started in the first tab');
    assert.equal(await second.evaluate('document.querySelector("#outcome-page").textContent.includes("Form saved on this browser")'), true);
    assert.equal(await loaded(second), before, 'with no reload');
    assert.deepEqual(second.errors, []);
  });

  // ---- Moving in place (item 272) and the outcome's things (item 131) ----
  // The rail's scroll, its folds, the window and the outline element itself
  // are what a load would lose; each move below keeps them.
  const placeOf = p => p.evaluate(`({search:location.search,title:document.getElementById('topic-title').textContent,ready:document.body.dataset.ready==='true',
    origin:(window.documentOrigin??=performance.timeOrigin),same:window.railKept===document.getElementById('outline'),mark:window.railMark,history:history.length})`);
  const arrived = (p, search, title, what) => until(async () => { const at = await placeOf(p); return at.ready && at.search === search && (title === null || at.title === title) && at; }, what);

  await check('rail outcome to topic to Conversation and back moves in place: the outline stays the same element with its scroll, tidied to the place reached, the address follows, and back, forward and reload work', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-move-o', title: 'Moving outcome', topic: { id: 'rail-move-t', title: 'Moving topic' } });
    const p = await page('rail-move', null, true, { url: facts.origin + '/?topic=t1', beforeNavigate: async q => {
      await q.send('Emulation.setDeviceMetricsOverride', { ...SIZES.laptop, height: 420 });
    } });
    await until(async () => (await outline(p)).outcomes['rail-move-o'], 'the outline lists the other outcome');
    await settled(p, 'the topic is up');
    const start = await placeOf(p);
    await p.evaluate("(window.railKept=document.getElementById('outline'),window.railMark='this window')");
    const opens = async () => Object.entries((await outline(p)).outcomes).filter(([, row]) => row.open).map(([id]) => id);
    assert.deepEqual(await opens(), ['w1'], 'only the outcome being read is open');
    assert.equal(await p.evaluate("document.querySelectorAll('#outline .ol-fold, #outline .ol-fold-all').length"), 0, 'no fold triangle, no Fold all');
    // A press on the other outcome's line that says where it stands (the whole row is one thing to press)
    // opens its Conversation and its topics, and folds the outcome before.
    await p.evaluate(`document.querySelector('.ol-outcome[data-workspace-id="rail-move-o"] .ol-name').scrollIntoView({block:'center'})`);
    await p.point('.ol-outcome[data-workspace-id="rail-move-o"] .ol-name .standing');
    const conversation = await arrived(p, '?conversation=rail-move-o', null, 'the Conversation opens');
    assert.deepEqual([conversation.origin, conversation.same, conversation.mark], [start.origin, true, 'this window'], 'in place: no load, the same outline element, the same window');
    await until(async () => (await outline(p)).outcomes['rail-move-o'].topics.some(row => row.id === 'rail-move-t'), 'its topics show under it');
    assert.deepEqual(await opens(), ['rail-move-o'], 'and every other outcome is folded');
    assert.equal((await outline(p)).outcomes['rail-move-o'].current, 'page', 'its name is marked as the page');
    await outlineAtRest(p, 'on the Conversation');
    const room = await p.evaluate("(()=>{document.querySelector('#outline a[data-topic-id=\"rail-move-t\"]').scrollIntoView({block:'center'});return document.getElementById('rail').scrollTop})()");
    assert.ok(room > 0, 'the rail scrolls at this height');
    await p.point('#outline a[data-topic-id="rail-move-t"]');
    const there = await arrived(p, '?topic=rail-move-t', 'Moving topic', 'the topic opens');
    assert.deepEqual([there.origin, there.same], [start.origin, true], 'in place');
    const after = await outline(p);
    assert.deepEqual([after.scroll, after.outcomes['rail-move-o'].open, after.outcomes.w1.open], [room, true, false], 'its scroll kept, its outcome open, the other still folded');
    await until(async () => (await outline(p)).outcomes['rail-move-o'].topics.find(row => row.id === 'rail-move-t')?.current === 'page', 'the open topic is marked');
    await shot(p, 'rail-move-topic');
    // Back, back, forward: each in place, each tidying the outline to the place reached.
    await p.evaluate('history.back()');
    assert.equal((await arrived(p, '?conversation=rail-move-o', null, 'back to the Conversation')).origin, start.origin);
    await p.evaluate('history.back()');
    assert.equal((await arrived(p, '?topic=t1', null, 'back to where it started')).origin, start.origin);
    await until(async () => JSON.stringify(await opens()) === JSON.stringify(['w1']), 'back where it started, only its outcome is open again');
    await p.evaluate('history.forward()');
    const forward = await arrived(p, '?conversation=rail-move-o', null, 'forward to the Conversation');
    assert.deepEqual([forward.origin, forward.same], [start.origin, true], 'in place');
    await until(async () => JSON.stringify(await opens()) === JSON.stringify(['rail-move-o']), 'forward, only that outcome is open');
    // A reload is a load like any other: the outline starts tidy, on the place reached.
    await p.send('Page.reload');
    const reloaded = await until(async () => { const at = await placeOf(p).catch(() => null); return at?.ready && at.origin !== start.origin && at; }, 'the page loads again');
    assert.equal(reloaded.search, '?conversation=rail-move-o');
    await until(async () => { const seen = await outline(p); return seen.outcomes['rail-move-o']?.topics.length && seen.outcomes.w1 && JSON.stringify(await opens()) === JSON.stringify(['rail-move-o']); }, 'after a reload only the outcome being read is open');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // The rail keeps its scroll through the move itself, wherever it is scrolled: here a few lines from its end, so a
  // part of the rail that grew shorter for a moment (for example, the Settings control disappearing
  // until the next run puts it back) would pull the scroll up to the rail's new end, and the
  // browser's scroll anchoring would then carry it on past where it was. The order is held: the page's own list is under its outcome, the rails
  // are quiet, and the rail stands 12px from its end before the press.
  await check('rail the outline keeps its scroll when it moves in place to a topic, scrolled near the rail\'s end, and the guide\'s ? still opens the guide', async () => {
    // Six newer topics leave the target seventh, inside the initial fold, with enough rows to scroll even in isolation.
    await control({ method: 'light_outcome', outcome: 'rail-move-o', title: 'Moving outcome', topic: { id: 'rail-move-t', title: 'Moving topic' } });
    await control({ method: 'navigation_topics', topics: Array.from({ length: 6 }, (_, n) =>
      ({ workspace_id: 'rail-move-o', id: 'rail-keep-' + n, title: 'Scroll topic ' + n })) });
    const p = await page('rail-keep', null, true, { url: facts.origin + '/?conversation=rail-move-o', beforeNavigate: async q => {
      await q.send('Emulation.setDeviceMetricsOverride', { ...SIZES.laptop, height: 420 });
    } });
    const link = outlineTopic('rail-move-o', 'rail-move-t');
    await settled(p, 'the moving outcome’s Conversation is ready');
    await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(link)})?.getClientRects().length) && !document.documentElement.hasAttribute('data-rails-reading')`), 'the page\'s own list is under its outcome, and the rails are quiet');
    // Outcomes listed below this one (earlier checks add them) push its topic further from the rail's end: the
    // window is made tall enough to show the topic with the rail 12px from its end.
    const tall = await p.evaluate(`(()=>{const r=document.getElementById('rail'),t=document.querySelector(${JSON.stringify(link)});
      return Math.ceil(r.scrollHeight-12-(t.getBoundingClientRect().top-r.getBoundingClientRect().top+r.scrollTop)+8)})()`);
    if (tall > 420) {
      await p.send('Emulation.setDeviceMetricsOverride', { ...SIZES.laptop, height: tall });
      await until(() => p.evaluate(`innerHeight===${tall}`), 'the window is tall enough');
    }
    const room = await p.evaluate(`(()=>{const r=document.getElementById('rail'),t=document.querySelector(${JSON.stringify(link)});
      r.scrollTop=r.scrollHeight-r.clientHeight-12;
      const a=t.getBoundingClientRect(),b=r.getBoundingClientRect();return a.top>=b.top&&a.bottom<=b.bottom?r.scrollTop:-1})()`);
    assert.ok(room > 0, 'the rail scrolls at this height, with the topic in view');
    assert.equal(await p.evaluate("(r=>r.scrollHeight-r.clientHeight-r.scrollTop)(document.getElementById('rail'))"), 12, 'and stands 12px from its end');
    const before = await loaded(p);
    // Folder selection can remount its hidden bar after the footer. Only that
    // zero-height bar may follow Settings, which must stay visible throughout.
    await p.evaluate(`(()=>{const rail=document.getElementById('rail'),seen=window.footSeen=[];
      const look=()=>{const button=rail.querySelector(':scope > .rail-foot > #settings-open');
        const panel=document.getElementById(button?.getAttribute('aria-controls'));
        const tail=rail.lastElementChild;
        const last=tail.matches('.ol-selection-bar[hidden]')&&!tail.getClientRects().length?tail.previousElementSibling:tail;
        seen.push({name:button?.getAttribute('aria-label'),initial:button?.querySelector('#instance-label')?.textContent,
          guide:Boolean(panel?.querySelector('nav [data-section=Help]')),last:button?.parentElement===last,
          visible:button?.checkVisibility({visibilityProperty:true,opacityProperty:true}),tail:tail.className})};
      look();new MutationObserver(look).observe(rail,{childList:true,subtree:true,characterData:true,attributes:true,
        attributeFilter:['hidden','style','class','aria-label','aria-controls']});return true})()`);
    await p.point(link);
    await until(() => p.evaluate(`location.search==='?topic=rail-move-t' && document.querySelector(${JSON.stringify(link)})?.matches('[aria-current=page]')`), 'the topic opens in place, its own list under its outcome');
    await settled(p, 'the selected topic and both rails are ready');
    assert.equal(await loaded(p), before, 'the selection kept the same document');
    assert.equal(await p.evaluate("document.getElementById('rail').scrollTop"), room, 'the outline\'s scroll is where it was');
    const states = await p.evaluate('window.footSeen');
    assert.ok(states.length > 1, 'the move changed the rail while it was watched: ' + states.length);
    assert.deepEqual(states.filter(at => at.name !== facts.actor + ', Settings' || at.initial !== facts.actor[0].toUpperCase() || !at.guide || !at.last || !at.visible), [],
      'the account, Help destination and footer position stay intact throughout the move');
    assert.equal(await p.evaluate("document.querySelectorAll('#rail #settings-open').length"), 1, 'one Settings control');
    await p.point('#rail #settings-open');
    const guide = '#settings-dialog[open] nav [data-section=Help]';
    await until(() => p.evaluate(`document.querySelectorAll(${JSON.stringify(guide)}).length === 1`), 'one Help button in Settings');
    await p.evaluate(`document.querySelector(${JSON.stringify(guide)}).scrollIntoView({block:'center'})`);
    await p.point(guide);
    await until(() => p.evaluate("document.querySelector('#settings-dialog[open] .interaction-guide:not([hidden]) dl')?.children.length > 0"), 'a press opens the guide');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail a new message raises a folded outcome\'s unread count and the new total live, expansion moves the count to its topic and reading clears it', async () => {
    const oid = 'rail-count-o', tid = 'rail-count-t';
    await control({ method: 'light_outcome', outcome: oid, title: 'Counting outcome', topic: { id: tid, title: 'Counting topic' } });
    const p = await open('rail-count', '/?topic=t1');
    await settled(p, 'the topic is up');
    const before = await loaded(p);
    const core = async () => {
      const { items } = await view('workspaces', { limit: 100 });
      return { count: items.find(item => item.id === oid).unread, total: items.reduce((sum, item) => sum + item.unread, 0) };
    };
    // A pip can signal activity without being an unread destination. Check
    // its paint, action and spoken count independently, on the exact row.
    const marks = () => p.evaluate(`(() => {
      const group = document.querySelector('#outline .ol-outcome[data-workspace-id="rail-count-o"]');
      if (!group) return null;
      const mark = row => {
        if (!row?.getClientRects().length) return null;
        const pip = row.querySelector('.rail-pip');
        const spoken = row.querySelector('.rail-pip + .sr-only');
        const visible = el => el?.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        // The pip is decorative. Only its sibling supplies the spoken count.
        const box = pip?.getBoundingClientRect();
        return { visible: !!(box?.width && box.height && visible(pip)), lands: pip?.dataset.lands ?? null,
          words: visible(spoken) && !spoken.closest('[hidden], [inert], [aria-hidden="true" i]') ? spoken.textContent : '' };
      };
      const topic = group.querySelector('.ol-topics a[data-topic-id="rail-count-t"]');
      return { open: group.hasAttribute('data-open'), name: mark(group.querySelector('.ol-name')),
        topic: mark(topic), current: topic?.getAttribute('aria-current'),
        total: Number.parseInt(document.getElementById('outline-only-new').textContent, 10) };
    })()`);
    const baseline = await core();
    assert.equal(baseline.count, 0, 'the new outcome starts with no unread messages');
    const quiet = { visible: false, lands: null, words: '' };
    const first = await until(async () => { const row = await marks(); return row?.total === baseline.total && row; }, 'the rail matches Core');
    assert.equal(first.open, false, 'an outcome not being read starts folded');
    assert.deepEqual(first.name, quiet);
    const order = await outcomeOrder(p);
    const arrival = await seedMessage(control, { method: 'agent_message', operation_id: 'rail-count-1', topic_id: tid,
      whole_topic: true, post_args: { intent: 'tell', addressees: [facts.actor] }, body: 'A new line in the counting topic' });
    assert.equal(arrival.status, 'committed');
    const added = await core();
    assert.deepEqual(added, { count: 1, total: baseline.total + 1 }, 'one new message in Core');
    const raised = await until(async () => { const row = await marks(); return row?.total === added.total && row.name?.visible && row; }, 'both unread signals arrive live');
    assert.equal(raised.open, false);
    assert.equal(raised.name.lands, 'unread');
    assert.match(raised.name.words, /^, 1 unread(?:, |$)/);
    assert.deepEqual(await outcomeOrder(p), order, 'the arrival keeps outcome order');
    assert.equal(await loaded(p), before, 'with no reload');
    await keysTo(p, 'name:' + oid);
    await p.key('ArrowRight', 4);
    const opened = await until(async () => { const row = await marks(); return row?.open && row.topic?.visible && row; }, 'opening shows the topic pip');
    assert.deepEqual(opened.name, { visible: true, lands: null, words: '' }, 'the open outcome still signals activity without a second unread destination');
    assert.deepEqual(opened.topic, raised.name, 'the topic owns the unread count and action');
    assert.equal(opened.total, added.total);
    await outlineAtRest(p, 'the outcome opened');
    await p.point('#outline a[data-topic-id="rail-count-t"]');
    await until(async () => {
      const at = await placeOf(p);
      return at.ready && at.title === 'Counting topic' && new URLSearchParams(at.search).get('topic') === tid;
    }, 'the topic opens in place');
    const read = await until(async () => { const row = await marks(); return row?.current === 'page' && row.total === baseline.total && row; }, 'reading restores the original total');
    assert.deepEqual(await core(), baseline, 'Core cleared the same message');
    assert.deepEqual([read.name, read.topic], [quiet, quiet], 'both unread marks clear');
    assert.deepEqual(await outcomeOrder(p), order);
    assert.equal(await loaded(p), before, 'still with no reload');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail the right rail shows the topic\'s things on a topic, the whole outcome one tap away, and the outcome\'s on its Conversation; an empty section says so or hides', async () => {
    await seedMessage(control, { method: 'agent_message', operation_id: 'rail-things-links', sender: 'fixture-notebook-agent', topic_id: 't1',
      body: 'The fix is [Sort species by common name](https://github.com/acme/field/pull/12); try it at http://bench.example.ts.net:5192/preview/species.' });
    const p = await open('rail-things', '/?topic=t1');
    const things = () => p.evaluate(`(()=>{const t=document.getElementById('things'),shown=e=>Boolean(e)&&e.getClientRects().length>0;
      return {shown:shown(t),heading:t.querySelector('h2').textContent,chips:shown(t.querySelector('.things-scope'))?[...t.querySelectorAll('.things-scope .chip')].map(c=>c.textContent+':'+c.getAttribute('aria-pressed')):[],
        name:t.querySelector('.things-name').textContent,sections:[...t.querySelectorAll('.things-sec')].filter(shown).map(d=>d.dataset.key),
        prs:[...t.querySelectorAll('[data-key=prs] a.row')].map(a=>a.firstChild.textContent+' '+a.getAttribute('href')),
        previews:[...t.querySelectorAll('[data-key=previews] a.row')].map(a=>a.getAttribute('href')),
        tools:t.querySelector('[data-key=tools] .things-body')?.textContent??'',busy:t.querySelector('.things-sections').getAttribute('aria-busy')==='true'}})()`);
    const topic = await until(async () => { const seen = await things(); return seen.prs.length && seen; }, 'the right rail lists the pull request posted in the topic');
    assert.equal(topic.shown, true, 'beside the page at 1280');
    assert.deepEqual([topic.heading, topic.chips], ['In this topic', ['Just this topic:true', 'All of this outcome:false']], 'a topic shows its own things, the whole outcome one tap away');
    assert.deepEqual(topic.prs, ['Sort species by common name https://github.com/acme/field/pull/12'], 'the pull request by the words it was posted with');
    assert.deepEqual(topic.previews, ['http://bench.example.ts.net:5192/preview/species'], 'the preview by its address');
    assert.ok(!topic.sections.includes('tools'), 'a topic about no skill or tool shows no Skills and tools (docs/skills-and-tools.md)');
    assert.ok(!topic.sections.includes('pipeline'), 'a topic with nothing in the pipeline shows no Pipeline section');
    await shot(p, 'rail-things-topic');
    await p.point('#things .things-scope .chip:nth-child(2)');
    const whole = await until(async () => { const seen = await things(); return seen.heading === 'This outcome' && !seen.busy && seen; }, 'All of this outcome shows the outcome\'s things');
    assert.match(whole.name, /›$/, 'with the outcome\'s name, a link to its page');
    assert.ok(whole.sections.includes('pipeline'), 'the outcome says whether it has a pipeline');
    // On the Conversation the rail shows the outcome's, with no chips.
    await p.point('.ol-outcome[data-workspace-id="w1"] .ol-name');
    await arrived(p, '?conversation=w1', null, 'the Conversation opens in place');
    // Its own things, once they are read: until then the rail shows nothing of the topic it left.
    const conversation = await until(async () => { const seen = await things(); return seen.heading === 'This outcome' && seen.chips.length === 0 && !seen.busy && seen; }, 'the Conversation shows the outcome\'s things');
    assert.ok(conversation.prs.length >= 1, 'the outcome\'s pull requests, from its topics too');
    await shot(p, 'rail-things-conversation');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail a send under way keeps the page where it is, in place; unsent writing is saved as the page moves and is there on coming back', async () => {
    await control({ method: 'navigation_topics', topics: [{ id: 'rail-leave-t', title: 'Leaving topic' }] });
    const p = await open('rail-leave', '/?topic=t1');
    await until(() => p.evaluate('Boolean(document.querySelector("#outline a[data-topic-id=rail-leave-t]")) && Boolean(document.getElementById("inline-writing-body"))'), 'the outline and the writing box are ready');
    await settled(p, 'the topic is up');
    const start = await placeOf(p);
    await p.evaluate("window.railKept=document.getElementById('outline')");
    // A send held on its way: leaving now would lose track of it, so the page stays.
    p.intercept(payload => payload?.kind === 'message.send');
    const writeHere = () => p.evaluate("document.getElementById('inline-writing-body').scrollIntoView({block:'center'})");
    await writeHere(); await p.point('#inline-writing-body'); await p.send('Input.insertText', { text: 'Sent while the page tries to leave' });
    await p.evaluate("document.getElementById('inline-send').scrollIntoView({block:'center'})"); await p.point('#inline-send');
    await until(() => p.held.some(entry => entry.payload?.kind === 'message.send'), 'the send is on its way');
    // What the writing committed is read again, and t1 moves up the topic list above the row pressed.
    await outlineAtRest(p, 'the send is on its way');
    await p.point('#outline a[data-topic-id="rail-leave-t"]');
    await until(() => p.evaluate("document.getElementById('topic-navigation-status').textContent.includes('Wait for the send to finish')"), 'the page says why it stays');
    const stayed = await placeOf(p);
    assert.deepEqual([stayed.search, stayed.origin, stayed.history, stayed.same], ['?topic=t1', start.origin, start.history, true], 'the address, the page and its history as they were');
    p.intercept(null);
    for (const entry of p.held.splice(0)) await p.release(entry);
    await until(() => p.evaluate("document.getElementById('messages').textContent.includes('Sent while the page tries to leave')"), 'the send lands');
    // Writing not sent yet goes with the page as it moves, and is there on coming back. The outline at rest after the
    // send landed first (its commit reorders the rows), then the writing, and the press before it is saved.
    await outlineAtRest(p, 'the send landed');
    await writeHere(); await p.point('#inline-writing-body'); await p.send('Input.insertText', { text: 'Kept for later' });
    await p.point('#outline a[data-topic-id="rail-leave-t"]');
    const moved = await arrived(p, '?topic=rail-leave-t', 'Leaving topic', 'with the send done, the page moves');
    assert.deepEqual([moved.origin, moved.same], [start.origin, true], 'in place');
    await p.evaluate('history.back()');
    await arrived(p, '?topic=t1', null, 'back');
    await until(() => p.evaluate("(document.getElementById('inline-writing-body').value ?? document.getElementById('inline-writing-body').textContent).includes('Kept for later')"), 'the unsent writing is there');
    assert.equal((await placeOf(p)).origin, start.origin, 'all in place');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail at 390 and 900 the outcome\'s things open from "Pipeline & pages": a sheet from the bottom on a phone, a panel from the right between; Escape and the dimmed page close them', async () => {
    for (const [width, height, kind] of [[390, 844, 'sheet'], [900, 800, 'panel']]) {
      const p = await page('rail-sheet-' + width, null, true, { url: facts.origin + '/?topic=t1', beforeNavigate: async q => {
        await q.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 761 });
        if (width < 761) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      } });
      const state = () => p.evaluate(`(()=>{const t=document.getElementById('things'),b=t.getBoundingClientRect(),c=document.getElementById('things-open');
        return {open:document.documentElement.hasAttribute('data-things-open'),visible:getComputedStyle(t).visibility==='visible',box:[Math.round(b.left),Math.round(b.right),Math.round(b.top),Math.round(b.bottom)],
          control:Boolean(c)&&c.getClientRects().length>0,expanded:c?.getAttribute('aria-expanded'),backdrop:!document.getElementById('things-backdrop').hidden,focus:document.activeElement?.id??null,
          scroll:document.documentElement.scrollWidth,width:innerWidth,height:innerHeight}})()`);
      await until(async () => (await state()).control, width + ': "Pipeline & pages" is in the header');
      const closed = await state();
      assert.deepEqual([closed.open, closed.visible, closed.backdrop], [false, false, false], width + ': closed at first');
      assert.ok(closed.scroll <= closed.width, width + ': no sideways scroll');
      if (width < 761) await tap(p, '#things-open'); else await p.point('#things-open');
      const shown = await until(async () => { const seen = await state(); return seen.open && seen.visible && (kind === 'sheet' ? seen.box[3] === seen.height && seen.box[2] > 0 : seen.box[1] === seen.width && seen.box[2] === 0) && seen; }, width + ': it opens as a ' + kind);
      assert.deepEqual([shown.expanded, shown.backdrop, shown.focus], ['true', true, 'things-close'], width + ': over the dimmed page, the focus on its ✕');
      await shot(p, 'rail-things-' + kind);
      await p.key('Escape');
      await until(async () => !(await state()).open, width + ': Escape closes it');
      assert.equal((await state()).focus, 'things-open', width + ': the focus back on "Pipeline & pages"');
      await until(() => p.evaluate("getComputedStyle(document.getElementById('things')).visibility==='hidden'"), width + ': it has gone out of the way');
      if (width < 761) await tap(p, '#things-open'); else await p.point('#things-open');
      await until(async () => (await state()).open, width + ': open again');
      // The dimmed page, where the things do not cover it: its top left corner.
      for (const type of ['mousePressed', 'mouseReleased']) await p.send('Input.dispatchMouseEvent', { type, x: 12, y: 12, button: 'left', clickCount: 1 });
      await until(async () => !(await state()).open, width + ': the dimmed page closes it');
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  // ---- Moves that overlap: each rail is the current address's, as a fresh load draws it ----
  // What both rails show, read from the page as drawn: where the page's own
  // topic list sits in the outline (and how many there are), which topic and
  // which outcome name are marked as the page, the topics under the outcome
  // being read, and the right rail's heading, name, chips, sections and its
  // line for nothing.
  const rails = p => p.evaluate(`(()=>{const shown=e=>Boolean(e)&&e.getClientRects().length>0,o=document.getElementById('outline'),t=document.getElementById('things');
    const lists=[...document.querySelectorAll('#topic-navigation')],list=o.querySelector('#topic-navigation'),holder=list?.closest('.ol-outcome')?.dataset.workspaceId??null;
    const under=holder?[...o.querySelectorAll('.ol-outcome[data-workspace-id="'+holder+'"] .ol-topics a[data-topic-id]')].filter(shown).map(a=>a.dataset.topicId):[];
    const nothing=t.querySelector('.things-empty');
    return {search:location.search,lists:lists.length,holder,under,
      currentTopics:[...o.querySelectorAll('a[data-topic-id][aria-current=page]')].filter(shown).map(a=>a.closest('.ol-outcome').dataset.workspaceId+'/'+a.dataset.topicId),
      currentNames:[...o.querySelectorAll('.ol-name[aria-current=page]')].map(a=>a.closest('.ol-outcome').dataset.workspaceId),
      things:{heading:t.querySelector('h2').textContent,name:t.querySelector('.things-name').textContent,
        chips:shown(t.querySelector('.things-scope'))?[...t.querySelectorAll('.things-scope .chip')].map(c=>c.textContent+':'+c.getAttribute('aria-pressed')):[],
        sections:[...t.querySelectorAll('.things-sec')].filter(shown).map(d=>d.dataset.key),nothing:shown(nothing)?nothing.textContent:null}}})()`);
  // A reload, waited out on the new document.
  const reloaded = async (p, what) => {
    const before = (await placeOf(p)).origin;
    await p.send('Page.reload');
    await until(async () => (await placeOf(p).catch(() => null))?.origin > before, what + ': a new document');
    await settled(p, what);
  };
  // Item 641: each width/theme has its own result, so one red cannot hide another surface.
  for (const size of ['laptop', 'w320', 'w375', 'phone']) for (const theme of ['light', 'dark']) {
    for (const placed of [false, true]) await check(`rail item 641 ${placed ? 'new topics enter at the top of a saved order' : 'activity never moves an unplaced topic'} at ${size} ${theme}`, async () => {
      const tag = `rail-641-${size}-${theme}-${placed ? 'placed' : 'default'}`;
      const oid = tag + '-o', a = tag + '-a', b = tag + '-b', c = tag + '-c';
      await control({ method: 'light_outcome', outcome: oid, title: 'Topics stay put', topic: { id: a, title: 'Topic A' } });
      await control({ method: 'light_outcome', outcome: oid, exists: true, topic: { id: b, title: 'Topic B' } });
      if (placed) await control({ method: 'order_as', workspace_id: oid, ids: [a, b], operation_id: tag + '-place' });
      const p = await open(tag, '/?topic=' + b, size, theme);
      const ids = async () => (await outline(p)).outcomes[oid]?.topics.map(row => row.id);
      const press = async selector => {
        await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
        await until(() => p.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)}),b=e.getBoundingClientRect();
          return b.top>=0 && b.bottom<=innerHeight && e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})()`), tag + ': ' + selector + ' is in view and uncovered');
        if (SIZES[size].mobile) await tap(p, selector); else await p.point(selector);
      };
      const show = async () => {
        await until(() => p.evaluate("document.body?.dataset.ready==='true'").catch(() => false), tag + ': page is ready');
        if (SIZES[size].mobile && !(await drawer(p)).open) {
          await press('#rail-open');
          await until(async () => (await drawer(p)).open, tag + ': drawer opens');
        }
        await outlineAtRest(p, tag);
      };
      const reload = async why => {
        const before = await loaded(p);
        await p.send('Page.reload');
        await until(async () => (await loaded(p).catch(() => before)) !== before, why + ': new document');
        await show();
      };
      const expect = async (wanted, why) => {
        await outlineAtRest(p, tag + ': ' + why);
        assert.deepEqual(await ids(), wanted, why);
      };
      await withPageCleanup(p, async () => {
        await show();
        await until(async () => (await ids())?.length === 2, tag + ': both topic rows drawn');
        let wanted = placed ? [a, b] : [b, a];
        await expect(wanted, 'initial order');
        if (placed) {
          await control({ method: 'light_outcome', outcome: oid, exists: true, topic: { id: c, title: 'Topic C — new' } });
          await until(async () => (await ids())?.includes(c), tag + ': new topic is drawn');
          wanted = [c, a, b];
          await expect(wanted, 'a topic new to the reader enters at the top once');
        }
        await shot(p, tag + '-before-activity');
        const target = a;
        const unread = (await outline(p)).outcomes[oid].topics.find(row => row.id === target).unread;
        const sent = await seedMessage(control, { method: 'agent_message', operation_id: tag + '-news', topic_id: target, join: true, addressees: [], body: 'Another person’s new message leaves topic positions alone.' });
        assert.equal(sent.status, 'committed', 'the message actually committed');
        await until(async () => (await outline(p)).outcomes[oid]?.topics.find(row => row.id === target)?.unread > unread, tag + ': the message updates the row');
        // Move the pointer out so the hover protection cannot mask a recency reorder.
        await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
        await shot(p, tag + '-after-activity');
        await expect(wanted, 'a new message changes the count and never moves a topic');
        await reload(tag + ': reopen the page');
        await show();
        await expect(wanted, 'the same topic order survives a reload');
        // Negative: the reader can still move a topic, with the native keys, on phones too.
        await keysTo(p, 'topic:' + target);
        const movedOrder = [...wanted], at = wanted.indexOf(target);
        [movedOrder[at - 1], movedOrder[at]] = [movedOrder[at], movedOrder[at - 1]];
        await p.key('ArrowUp', 4);
        await until(async () => JSON.stringify(await ids()) === JSON.stringify(movedOrder), tag + ': own reorder moves the topic');
        await until(async () => JSON.stringify((await control({ method: 'order_as', workspace_id: oid })).ids) === JSON.stringify(movedOrder), tag + ': Core records the move');
        await reload(tag + ': reopen after own move');
        await show();
        await expect(movedOrder, 'the reader’s move holds after reload');
        if (SIZES[size].mobile) {
          await p.key('Escape');
          await until(async () => !(await drawer(p)).open, tag + ': close the drawer to write');
        }
        const body = 'My message in Topic B keeps Topic A above it — ' + tag;
        await press('#inline-writing-body');
        await p.send('Input.insertText', { text: body });
        await until(() => p.evaluate("!document.getElementById('inline-send').disabled"), tag + ': send is available');
        await press('#inline-send');
        await until(() => p.evaluate(`document.getElementById('messages').textContent.includes(${JSON.stringify(body)})`), tag + ': own send is drawn');
        await show();
        await expect(movedOrder, 'sending in B keeps A above B throughout');
        await reload(tag + ': reopen after sending');
        await expect(movedOrder, 'A stays above B after sending and reopening');
        await shot(p, tag + '-own-move');
        assert.deepEqual(p.errors, []);
      });
    });
  }

  // The same address loaded fresh in a page of its own: what both rails show there.
  const fresh = async (search, name) => {
    const q = await page(name, null, true, { url: facts.origin + '/' + search, beforeNavigate: async r => { await r.send('Emulation.setDeviceMetricsOverride', SIZES.laptop); } });
    await settled(q, 'the fresh load of ' + search + ' is up');
    const seen = await rails(q);
    assert.deepEqual(q.errors, []); await q.close();
    return seen;
  };
  const readClass = event => event.request.headers?.['X-AIM-Read-Class'] ?? event.request.headers?.['x-aim-read-class'] ?? null;
  // The outline's own reads are the foreground reads of an outcome's Conversation; the
  // right rail's first is the background read of the pipeline; the page's start waits on its topic.
  const outlineRead = (payload, event) => payload?.name === 'conversation' && readClass(event) === 'foreground';
  const thingsRead = (payload, event) => payload?.name === 'pipeline' && readClass(event) === 'background';
  const startRead = topicId => (payload, event) => payload?.name === 'topic' && payload.args?.topic_id === topicId && readClass(event) === null;
  // A press on what the selector names, brought into view in its rail first.
  const press = async (p, selector) => { await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`); await p.point(selector); };
  const releaseAll = async (p, which) => { for (const entry of p.held.filter(entry => which(entry.payload, entry.event))) { p.held.splice(p.held.indexOf(entry), 1); await p.release(entry); } };

  await check('rail back and forward across outcomes while the page before is still reading: both rails always show the address as a fresh load does', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-overlap-o', title: 'Overlapping outcome', topic: { id: 'rail-overlap-t', title: 'Overlapping topic' } });
    await control({ method: 'light_outcome', outcome: 'rail-overlap-noise', title: 'Noise outcome', topic: { id: 'rail-overlap-noise-t', title: 'Noise topic' } });
    const conversationTopic = async workspace => (await view('conversation', { workspace_id: workspace })).conversation.topic_id;
    const w1Conversation = await conversationTopic('w1');
    const p = await page('rail-overlap', null, true, { url: facts.origin + '/?conversation=w1', beforeNavigate: async q => { await q.send('Emulation.setDeviceMetricsOverride', SIZES.laptop); } });
    const overlapSettled = (tab, what) => until(() => tab.evaluate(
      `document.body?.dataset.ready === 'true' && !document.documentElement.hasAttribute('data-rails-reading')
       && !document.querySelector('#things .things-sections[aria-busy=true]')
       && Boolean(document.querySelector('#outline .ol-topic-list a[data-topic-id]'))`), what);
    const overlapRails = tab => tab.evaluate(`(() => {
      const shown = node => Boolean(node?.getClientRects().length);
      const visible = selector => [...document.querySelectorAll(selector)].filter(shown);
      return {
        currentTopics: visible('#outline a[data-topic-id][aria-current=page]').map(a => a.dataset.topicId),
        things: {
          heading: document.querySelector('#things-heading').textContent,
          sections: visible('#things .things-sec').map(section => [section.dataset.key, section.querySelector('.sum').textContent]),
          dossierIds: [...document.querySelectorAll('#things [data-open-dossier]')].map(row => row.dataset.openDossier),
          nothing: visible('#things .things-empty')[0]?.textContent ?? null,
        },
      };
    })()`);
    const overlapFresh = async (search, name) => {
      const tab = await page(name, null, true, { url: facts.origin + '/' + search,
        beforeNavigate: q => q.send('Emulation.setDeviceMetricsOverride', SIZES.laptop) });
      await overlapSettled(tab, 'the fresh load of ' + search + ' is up');
      const seen = await overlapRails(tab);
      assert.deepEqual(tab.errors, []);
      await tab.close();
      return seen;
    };
    const outlineCount = (payload, event) => payload?.name === 'workspace_counts' && readClass(event) === 'foreground';
    const pipelineRead = (payload, event) => payload?.name === 'pipeline' && readClass(event) === 'foreground';
    const openingRead = topicId => payload => ['topic', 'topic_opening'].includes(payload?.name) && payload.args?.topic_id === topicId;
    await overlapSettled(p, 'the Conversation is up');
    const start = await placeOf(p);
    const firstOutcome = '.ol-outcome[data-workspace-id="w1"]';
    const firstTopic = firstOutcome + ' a[data-topic-id="t1"]';
    if (!await p.evaluate(`document.querySelector('${firstOutcome}').hasAttribute('data-open')`)) {
      await press(p, firstOutcome + ' .ol-disclosure');
    }
    await until(() => p.evaluate(`Boolean(document.querySelector('${firstTopic}')?.getClientRects().length)`), 'the first topic is visible');
    await press(p, firstTopic);
    await arrived(p, '?topic=t1', null, 'the topic opens in place');
    await overlapSettled(p, 'the topic is up');
    let noise = 0;
    // One move made while the page it leaves is still reading for the outline,
    // and before the page it reaches is up: the read the page left lands then.
    // Then, with the right rail's first read held, the page reached is up.
    const overlapping = async (act, search, startView, what) => {
      await overlapSettled(p, 'before ' + what + ', the page is up');
      const previous = await overlapRails(p);
      p.intercept(outlineCount);
      await control({ method: 'agent_message', operation_id: 'rail-overlap-noise-' + (++noise), sender: 'fixture-notebook-agent', topic_id: 'rail-overlap-noise-t', divergence_reason: 'A separate fixture update to refresh the outline.', body: 'Noise ' + noise });
      const abandoned = await until(() => p.held.find(entry => outlineCount(entry.payload, entry.event)), what + ': the outline is reading for the page it leaves');
      p.intercept(startView);
      await act();
      await until(() => p.held.some(entry => startView(entry.payload, entry.event)), what + ': the page reached has started, and waits');
      p.held.splice(p.held.indexOf(abandoned), 1);
      // The abandoned count response can fail. This must not paint a notice over the arriving page.
      await p.send('Fetch.fulfillRequest', { requestId: abandoned.event.requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify({ instance_id: facts.instance_id, items: [] })).toString('base64') });
      await until(() => p.evaluate("!document.documentElement.hasAttribute('data-rails-reading')"), what + ': the reads for the page it left have settled');
      // What the page left read, or failed to read, once it is gone, is dropped: nothing says it could not be read.
      assert.equal(await p.evaluate("[...document.querySelectorAll('#outline > p.notice')].some(e=>!e.hidden)"), false, what + ': no word that the outcomes could not be read');
      p.intercept(pipelineRead);
      await releaseAll(p, startView);
      await arrived(p, search, null, what);
      await until(() => p.held.some(entry => pipelineRead(entry.payload, entry.event)), what + ': the right rail is reading for the page reached');
      const meanwhile = await overlapRails(p);
      assert.ok(meanwhile.things.dossierIds.every(id => !previous.things.dossierIds.includes(id)),
        what + ': the right rail does not keep dossiers from the page it left');
      p.intercept(null);
      await releaseAll(p, () => true);
      await overlapSettled(p, what + ': settled');
      const here = await overlapRails(p);
      assert.deepEqual(here, await overlapFresh(search, 'rail-overlap-fresh-' + noise), what + ': both rails as a fresh load of ' + search + ' draws them');
      assert.ok(here.currentTopics.length <= 1, what + ': the outline marks at most one current topic');
      assert.equal((await placeOf(p)).origin, start.origin, what + ': in place, with no load');
    };
    const otherOutcome = '.ol-outcome[data-workspace-id="rail-overlap-o"]';
    const otherTopic = otherOutcome + ' a[data-topic-id="rail-overlap-t"]';
    await press(p, otherOutcome + ' .ol-disclosure');
    await until(() => p.evaluate(`Boolean(document.querySelector('${otherTopic}')?.getClientRects().length)`), 'the other outcome’s topic is visible');
    await overlapping(() => press(p, otherTopic), '?topic=rail-overlap-t', openingRead('rail-overlap-t'), 'to the other outcome’s topic');
    await overlapping(() => p.evaluate('history.back()'), '?topic=t1', openingRead('t1'), 'back to the topic');
    await overlapping(() => p.evaluate('history.back()'), '?topic=' + w1Conversation, openingRead(w1Conversation), 'back to the first Conversation');
    await overlapping(() => p.evaluate('history.forward()'), '?topic=t1', openingRead('t1'), 'forward to the topic');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail a quick second back, a back before the page is up, and a place chosen meanwhile all move in place, with no load', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-quick-o', title: 'Quick outcome', topic: { id: 'rail-quick-t', title: 'Quick topic' } });
    const p = await page('rail-quick', null, true, { url: facts.origin + '/?conversation=w1', beforeNavigate: async q => { await q.send('Emulation.setDeviceMetricsOverride', SIZES.laptop); } });
    await settled(p, 'the Conversation is up');
    const start = await placeOf(p);
    const otherConversation = (await view('conversation', { workspace_id: 'rail-quick-o' })).conversation.topic_id;
    await p.evaluate(`document.querySelector('#outline a[data-topic-id="t1"]').scrollIntoView({block:'center'})`);
    await p.point('#outline a[data-topic-id="t1"]');
    await arrived(p, '?topic=t1', null, 'the topic');
    await settled(p, 'the topic is up');
    await press(p, '.ol-outcome[data-workspace-id="rail-quick-o"] .ol-name');
    await arrived(p, '?conversation=rail-quick-o', null, 'the other Conversation');
    // Two backs at once: the second comes while the first move is under way.
    await p.evaluate('(history.back(), history.back())');
    await arrived(p, '?conversation=w1', null, 'two back, to the first Conversation');
    await settled(p, 'up');
    assert.equal((await placeOf(p)).origin, start.origin, 'two quick backs load nothing');
    assert.deepEqual(await rails(p), await fresh('?conversation=w1', 'rail-quick-fresh-1'), 'both rails as a fresh load draws them');
    // Forward twice, then back once more before the page reached is up.
    await p.evaluate('history.forward()');
    await arrived(p, '?topic=t1', null, 'forward to the topic');
    await settled(p, 'up again');
    p.intercept(startRead(otherConversation));
    await p.evaluate('history.forward()');
    await until(() => p.held.some(entry => startRead(otherConversation)(entry.payload, entry.event)), 'the other Conversation has started, and waits');
    await p.evaluate('history.back()');
    p.intercept(null); await releaseAll(p, () => true);
    await arrived(p, '?topic=t1', null, 'the back made before the page was up is taken up once it is');
    await settled(p, 'up at the topic');
    assert.equal((await placeOf(p)).origin, start.origin, 'a back before the page is up loads nothing');
    assert.deepEqual(await rails(p), await fresh('?topic=t1', 'rail-quick-fresh-2'), 'both rails as a fresh load draws them');
    // An outcome chosen in the outline before the page reached is up.
    p.intercept(startRead(otherConversation));
    await press(p, '.ol-outcome[data-workspace-id="rail-quick-o"] .ol-name');
    await until(() => p.held.some(entry => startRead(otherConversation)(entry.payload, entry.event)), 'the other Conversation has started, and waits');
    await press(p, '.ol-outcome[data-workspace-id="w1"] .ol-name');
    p.intercept(null); await releaseAll(p, () => true);
    await arrived(p, '?conversation=w1', null, 'the Conversation chosen meanwhile opens once the page is up');
    await settled(p, 'up at the Conversation');
    assert.equal((await placeOf(p)).origin, start.origin, 'a place chosen before the page is up loads nothing');
    assert.deepEqual(await rails(p), await fresh('?conversation=w1', 'rail-quick-fresh-3'), 'both rails as a fresh load draws them');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail the chips show only new outcomes or dim rows without waits, ⇧⌘→ and ⇧⌘← save the folds, and the pencil starts a topic in another outcome', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-chip-ask', title: 'Asking for the chips', topic: { id: 'rail-chip-ask-t', title: 'Chip ask topic' } });
    const chipAsk = await seedAsk(control, { operation_id: 'rail-chip-ask', body: 'Which one?', topic_id: 'rail-chip-ask-t' }, facts.actor, ['First', 'Second']);
    await control({ method: 'light_outcome', outcome: 'rail-chip-quiet', title: 'No questions', topic: { id: 'rail-chip-quiet-t', title: 'No messages' } });
    await control({ method: 'light_outcome', outcome: 'rail-chip-fresh', title: 'Unread only', topic: { id: 'rail-chip-fresh-t', title: 'News' } });
    const news = await seedMessage(control, { method: 'agent_message', operation_id: 'rail-chip-news', topic_id: 'rail-chip-fresh-t',
      whole_topic: true, post_args: { intent: 'tell', addressees: [facts.actor] }, body: 'News without a question' });
    assert.equal(news.status, 'committed');
    const p = await open('rail-chips', '/?topic=t1');
    await settled(p, 'the topic is up');
    const initial = await loaded(p);
    const items = (await view('workspaces', { limit: 100 })).items;
    const everyId = items.map(item => item.id).sort();
    const fresh = items.filter(item => item.unread > 0).map(item => item.id).sort();
    const waiting = new Set(items.filter(({ wait_counts: counts }) => counts.questions + counts.to_accept > 0).map(item => item.id));
    assert.ok(fresh.includes('rail-chip-ask') && !fresh.includes('rail-chip-quiet'), 'Core has both new and quiet rows');
    assert.ok(waiting.has('rail-chip-ask') && !waiting.has('rail-chip-quiet'), 'Core has both waiting and quiet rows');
    const visible = () => p.evaluate(`[...document.querySelectorAll('#outline .ol-outcome')].filter(li => li.getClientRects().length)
      .map(li => ({ id: li.dataset.workspaceId, open: li.hasAttribute('data-open'), waiting: li.hasAttribute('data-waiting'), dim: li.dataset.dimmed }))`);
    const rows = async (ids, what) => until(async () => {
      const now = await visible();
      return JSON.stringify(now.map(row => row.id).sort()) === JSON.stringify(ids) && now;
    }, what);
    assert.ok(fresh.includes('rail-chip-fresh') && !waiting.has('rail-chip-fresh'), 'one outcome qualifies for New alone');
    const listed = await rows(everyId, 'every outcome is listed');
    const quietGroup = '#outline .ol-outcome[data-workspace-id="rail-chip-quiet"]';
    const quietColor = () => p.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(quietGroup + ' .ol-title')})).color`);
    if (!listed.find(row => row.id === 'rail-chip-quiet').open) await press(p, quietGroup + ' > .ol-row > .ol-disclosure');
    const start = await until(async () => {
      const now = await visible();
      return now.find(row => row.id === 'rail-chip-quiet')?.open && now;
    }, 'a quiet outcome starts open');
    assert.ok(start.some(row => !row.open), 'the chips start from mixed folds');
    const ordered = start.map(row => row.id);
    assert.ok(start.every(row => row.dim === 'false'), 'no stored dim choices in the fresh page');
    const toggle = async (key, on) => {
      await press(p, key === 'fresh' ? '#outline-only-new' : '#outline-only-waiting');
      await until(async () => (await outline(p))[key].pressed === String(on), key + ' pressed ' + on);
    };
    await toggle('fresh', true);
    const matching = await rows(fresh, 'New filters to exactly the outcomes with new messages');
    assert.ok(matching.every(row => row.open), 'each matching outcome opens');
    assert.deepEqual(matching.map(row => row.id), ordered.filter(id => fresh.includes(id)), 'New keeps rail order');
    await shot(p, 'rail-chip-fresh');
    await toggle('fresh', false);
    assert.deepEqual(await rows(everyId, 'New cleared'), start, 'New restores all earlier folds');

    const normal = await quietColor();
    await toggle('waiting', true);
    const dimmed = await rows(everyId, 'Waiting keeps all rows in place');
    assert.deepEqual(dimmed, start.map(row => ({ ...row, waiting: waiting.has(row.id), dim: String(!waiting.has(row.id)) })),
      'Waiting dims exactly the outcomes without a wait and preserves the order and folds');
    await until(async () => await quietColor() !== normal, 'Waiting changes the quiet title’s painted color');
    await shot(p, 'rail-chip-waiting');
    await toggle('waiting', false);
    assert.deepEqual(await visible(), start, 'clearing Waiting restores each row');
    await until(async () => await quietColor() === normal, 'clearing Waiting restores the title color');
    assert.equal(await loaded(p), initial, 'the chips did not reload the page');

    // Disclosures are independent Tab stops. Reach the chip through the actual
    // tab order, then check the return step from its immediate successor.
    await fromLogo(p);
    const chip = 'outline:outline-only-waiting';
    const stops = await p.evaluate(`[...document.querySelectorAll('#rail :is(a[href],button,input,summary,[tabindex])')]
      .filter(el => el.tabIndex >= 0 && !el.disabled && el.checkVisibility()).length`);
    for (let i = 0; i < stops && await keyedAt(p) !== chip; ++i) await p.key('Tab');
    assert.equal(await keyedAt(p), chip);
    await p.key('Tab');
    assert.notEqual(await keyedAt(p), chip);
    await p.key('Tab', 8);
    assert.equal(await keyedAt(p), chip, 'Shift-Tab returns to Waiting');
    const all = async open => {
      const current = await visible();
      return current.length === everyId.length && current.every(row => row.open === open);
    };
    await p.key('ArrowRight', 12);
    await until(() => all(true), '⇧⌘→ opens every outcome');
    assert.equal(await keyedAt(p), chip, 'the keys stay on Waiting');
    await p.key('ArrowLeft', 12);
    await until(() => all(false), '⇧⌘← folds every outcome, the one being read too');
    await tabToOutline(p);
    assert.match(await keyedAt(p), /^name:/, 'the keys enter a folded outcome row');
    await p.key('ArrowRight', 12);
    await until(async () => await all(true) && (await outline(p)).outcomes['rail-chip-ask'].topics.some(row => row.id === 'rail-chip-ask-t'),
      'opened again from a row, with the seeded topic visible');
    await reloaded(p, 'reload after opening every outcome');
    await until(() => all(true), 'the saved open-all choice survives reload');
    await keysTo(p, 'topic:rail-chip-ask-t');
    await p.key('ArrowLeft', 12);
    await until(() => all(false), 'folded again from a topic');
    assert.equal(await keyedAt(p), 'name:rail-chip-ask', 'and the keys go to its outcome');
    await reloaded(p, 'the page loads again');
    await until(() => all(false), 'the saved fold-all choice survives reload');
    assert.deepEqual(await outcomeOrder(p), ordered);
    const before = await placeOf(p);
    await keysTo(p, 'name:rail-chip-ask');
    await p.key('ArrowRight', 4);
    await until(async () => (await outline(p)).outcomes['rail-chip-ask'].topics.some(row => row.id === 'rail-chip-ask-t'), 'its topics show under it');
    await press(p, '#ol-pencil-rail-chip-ask');
    await until(() => p.evaluate("document.activeElement?.id==='ol-new-topic-rail-chip-ask'"), 'its title line shows, focused');
    const title = 'Started under another outcome';
    await p.send('Input.insertText', { text: title }); await p.key('Enter');
    const opened = await until(async () => { const at = await placeOf(p); return at.ready && at.title === title && at; }, 'the new topic opens');
    assert.equal(opened.origin, before.origin, 'in place');
    const id = new URLSearchParams(opened.search).get('topic');
    assert.equal((await view('topic', { topic_id: id })).topic.workspace_id, 'rail-chip-ask', 'the topic is in the outcome whose pencil was pressed');
    await settled(p, 'up');
    const current = await p.evaluate(`[...document.querySelectorAll('#outline .ol-topics a[data-topic-id][aria-current=page]')]
      .filter(link => link.checkVisibility()).map(link => [link.closest('.ol-outcome').dataset.workspaceId, link.dataset.topicId])`);
    assert.deepEqual(current, [['rail-chip-ask', id]], 'only the new topic is marked as the page, under the right outcome');
    await control({ method: 'agent_message', operation_id: 'rail-chip-answer', sender: 'person', topic_id: 'rail-chip-ask-t', whole_topic: true,
      post_args: { reply_to: chipAsk.result.message_id }, body: 'This one.' });
    assert.deepEqual(p.errors, []); await p.close();
  });

  // A fresh outcome keeps the Dock and its sibling topic independent of the
  // earlier rail checks, including when either case runs alone.
  const railPair = async outcome => {
    const add = async (id, exists) => {
      const receipt = await control({ method: 'light_outcome', outcome, title: 'Field work', exists, topic: { id, title: id } });
      assert.equal(receipt.status, 'committed');
      return { id, outcome, root: receipt.result.message_id };
    };
    return [await add(outcome + '-a', false), await add(outcome + '-b', true)];
  };
  // The topic rows can already be in the DOM under a folded outcome.
  const revealRailTopic = async (p, topic) => {
    const parent = `#outline .ol-outcome[data-workspace-id="${topic.outcome}"]`;
    const link = parent + ` .ol-topics a[data-topic-id="${topic.id}"]`;
    await until(() => p.evaluate(`Boolean(document.querySelector('${parent} .ol-disclosure')?.getClientRects().length)`), 'the outcome disclosure is visible');
    if (!await p.evaluate(`document.querySelector('${parent}').hasAttribute('data-open')`)) await press(p, parent + ' .ol-disclosure');
    // A link can have a box one frame before KeyTree makes it a keyboard
    // stop. Focusing it then leaves focus on the disclosure.
    await until(() => p.evaluate(`(()=>{
      const row = document.querySelector('${link}'), group = document.querySelector('${parent}');
      return group?.querySelector('.ol-disclosure')?.getAttribute('aria-expanded') === 'true' &&
        group.querySelector('.ol-name')?.getAttribute('aria-expanded') === 'true' &&
        row?.matches('[role=treeitem][tabindex]') && !row.closest('[inert]') && row.checkVisibility();
    })()`), topic.id + ' is an available keyboard row in the expanded outline');
    return link;
  };
  const dock = '#things details[data-key=dossiers]';
  const noScope = async p => assert.deepEqual(await p.evaluate(`[...document.querySelectorAll('#things .things-scope, #things button, #things [role=tab]')]
    .filter(e=>e.matches('.things-scope')||/^(Just this topic|All of this outcome)$/.test(e.getAttribute('aria-label')??e.textContent.trim()))
    .map(e=>e.outerHTML)`), [], 'no retired topic/outcome switch, even hidden');

  await check('rail a section of the right rail folded stays folded across a move in place and a reload, and opens again when unfolded', async () => {
    const [a, b] = await railPair('rail-fold');
    const p = await open('rail-section-fold', '/?topic=' + a.id);
    const disclosure = dock + ' > summary > .things-disclosure';
    const expectDock = async (topic, expanded, what) => {
      await settled(p, what);
      await noScope(p);
      await until(() => p.evaluate(`document.querySelector('${disclosure}')?.checkVisibility() &&
        document.querySelector('#topic-menu')?.dataset.topicId === '${topic.id}'`), what + ': the topic and its disclosure are drawn');
      const read = () => p.evaluate(`(()=>{const section=document.querySelector('${dock}'), button=document.querySelector('${disclosure}');
        return {open:section.open, expanded:button.getAttribute('aria-expanded'),
          rows:[...section.querySelectorAll('button[data-open-dossier]')].filter(e=>e.checkVisibility()).map(e=>e.dataset.openDossier)}})()`);
      if (expanded) await until(async () => (await read()).rows.includes(topic.root), what + ': the opening appears');
      assert.deepEqual(await read(), { open: expanded, expanded: String(expanded), rows: expanded ? [topic.root] : [] }, what);
    };
    const toggle = async () => {
      await p.evaluate(`(()=>{window.railToggled=false;document.querySelector('${dock}').addEventListener('toggle',()=>{window.railToggled=true},{once:true})})()`);
      await press(p, disclosure);
      await until(() => p.evaluate('window.railToggled'), 'the native toggle and its persistence handler ran');
    };
    await expectDock(a, true, 'the first topic shows its own opening');
    await toggle();
    await expectDock(a, false, 'the disclosure folds Dossiers');
    const before = await placeOf(p);
    await press(p, await revealRailTopic(p, b));
    const moved = await arrived(p, '?topic=' + b.id, null, 'the sibling topic opens');
    assert.equal(moved.origin, before.origin, 'navigation kept the document');
    await expectDock(b, false, 'still folded on the other topic');
    await toggle();
    await expectDock(b, true, 'the in-place move replaced the first topic’s opening');
    await toggle();
    await expectDock(b, false, 'folded again before reload');
    await reloaded(p, 'a new document on the other topic');
    await expectDock(b, false, 'still folded after reload');
    await toggle();
    await expectDock(b, true, 'unfolding shows only the other topic’s opening');
    await reloaded(p, 'reload after reopening');
    await expectDock(b, true, 'the second topic stays open after reload');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // ---- What a move leaves for the page it reaches, and the rails' own presses ----
  // An outcome whose one topic carries five pictures, for the right rail's Images.
  const PICTURES = ['one.png', 'one.jpg', 'one.gif', 'palette.png', 'sixteen.png'];
  // Made once, by the first check that asks for it.
  let pics = null;
  const pictured = () => pics ??= (async () => {
    await control({ method: 'light_outcome', outcome: 'rail-pics-o', title: 'Pictures outcome', topic: { id: 'rail-pics-t', title: 'Pictures topic' } });
    await seedMessage(control, { method: 'agent_message', operation_id: 'rail-pics', topic_id: 'rail-pics-t', source: 'topic', body: 'Five pictures',
      attachments: PICTURES.map((image, n) => ({ name: `picture-${n}${image.slice(image.lastIndexOf('.'))}`, image })) });
  })();
  // Each picture the right rail lists, as drawn: shown (its image drawn) or blank.
  const pictures = p => p.evaluate(`[...document.querySelectorAll('#things [data-key=images] a.thumb')].map(a=>{const i=a.querySelector('img.image-thumb');
    return i&&!i.hidden&&i.complete&&i.naturalWidth>0?'shown':'blank'})`);
  const allShown = (p, what) => until(async () => { const seen = await pictures(p); return seen.length === PICTURES.length && seen.every(state => state === 'shown') && seen; }, what);
  const readerOpen = p => p.evaluate("Boolean(document.querySelector('#reader')?.open)");

  await check('rail a move made while the right rail\'s pictures are still being read shows every picture on the page reached, and again on coming back; a picture link Return opens its message in place', async () => {
    await pictured();
    const p = await page('rail-pictures', null, true, { url: facts.origin + '/?topic=rail-pics-t', beforeNavigate: async q => { await q.send('Emulation.setDeviceMetricsOverride', SIZES.laptop); } });
    const media = payload => typeof payload?.media_id === 'string';
    // The pictures are read one at a time; the first is held on its way, so the rest wait their turn.
    p.intercept(media);
    await until(() => p.held.some(entry => media(entry.payload)), 'a picture is being read');
    await until(async () => (await pictures(p)).length === PICTURES.length, 'the right rail lists the topic\'s pictures, still being read');
    const start = await placeOf(p);
    await press(p, '.ol-outcome[data-workspace-id="rail-pics-o"] .ol-name');
    await arrived(p, '?conversation=rail-pics-o', null, 'the Conversation opens in place, while the pictures are still being read');
    p.intercept(null); await releaseAll(p, () => true);
    await settled(p, 'the Conversation is up');
    await allShown(p, 'every picture of the outcome shows on the Conversation');
    await p.evaluate('history.back()');
    await arrived(p, '?topic=rail-pics-t', 'Pictures topic', 'back to the topic');
    await settled(p, 'the topic is up');
    await allShown(p, 'and every picture shows again on the topic');
    // Return on the containing link still opens the message; clicking its image opens a tab (item 651).
    await p.evaluate('history.forward()');
    await arrived(p, '?conversation=rail-pics-o', null, 'forward to the Conversation');
    await settled(p, 'the Conversation is up again');
    await allShown(p, 'its pictures show');
    await p.evaluate(`document.querySelector('#things [data-key=images] a.thumb').focus()`);
    await p.key('Enter');
    await arrived(p, '?topic=rail-pics-t', 'Pictures topic', 'the picture opens its topic');
    await until(() => readerOpen(p), 'with its message in the Reader');
    assert.equal((await placeOf(p)).origin, start.origin, 'in place, with no load');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail at 390 a picture link in the outcome\'s things opens its message with Return and closes the sheet; "Just this topic" shows the topic\'s own things again', async () => {
    await pictured();
    const p = await open('rail-sheet-row', '/?conversation=rail-pics-o', 'phone');
    // On a phone the right rail reads only once its sheet is open.
    const up = what => until(() => p.evaluate("document.body?.dataset.ready==='true' && Boolean(document.getElementById('things-open'))").catch(() => false), what);
    await up('the Conversation is up');
    const start = await placeOf(p);
    const sheet = () => p.evaluate("document.documentElement.hasAttribute('data-things-open')");
    const scope = () => p.evaluate(`(()=>{const t=document.getElementById('things');return {heading:t.querySelector('h2').textContent,name:t.querySelector('.things-name').textContent,
      chips:[...t.querySelectorAll('.things-scope .chip')].map(c=>c.getAttribute('aria-pressed')),busy:t.querySelector('.things-sections').getAttribute('aria-busy')==='true'}})()`);
    // A finger on what the selector names, brought into view and once it holds its place (the sheet slides in, the header fills).
    const STABLE_PX = 1.25; // Both engines may settle at neighboring subpixels.
    const reach = async (selector, key = false) => {
      await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
      let last = null;
      await until(async () => { const now = await p.box(selector), same = Boolean(last && now) && ['x', 'y', 'width', 'height'].every(key => Math.abs(now[key] - last[key]) <= STABLE_PX); last = now; return same; }, selector + ' holds its place');
      if (key) { await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`); await p.key('Enter'); }
      else await tap(p, selector);
    };
    await reach('#things-open');
    await until(sheet, 'the sheet opens');
    await allShown(p, 'the outcome\'s pictures show in it');
    await reach('#things [data-key=images] a.thumb', true);
    await arrived(p, '?topic=rail-pics-t', 'Pictures topic', 'the picture opens its topic');
    await until(() => readerOpen(p), 'with its message in the Reader');
    assert.equal(await sheet(), false, 'the sheet has closed');
    assert.equal((await placeOf(p)).origin, start.origin, 'in place, with no load');
    await reach('#reader-close');
    await until(async () => !(await readerOpen(p)), 'the Reader closes');
    await up('the topic is up');
    await reach('#things-open');
    await until(sheet, 'the sheet opens on the topic');
    await until(async () => { const seen = await scope(); return seen.heading === 'In this topic' && !seen.busy; }, 'it shows the topic\'s things');
    await reach('#things .things-scope .chip:nth-child(2)');
    await until(async () => { const seen = await scope(); return seen.heading === 'This outcome' && !seen.busy && JSON.stringify(seen.chips) === '["false","true"]'; }, '"All of this outcome" shows the outcome\'s');
    await reach('#things .things-scope .chip:nth-child(1)');
    const topic = await until(async () => { const seen = await scope(); return seen.heading === 'In this topic' && !seen.busy && seen; }, '"Just this topic" shows the topic\'s own things again');
    assert.deepEqual([topic.name, topic.chips], ['Pictures topic', ['true', 'false']], 'named for the topic, with "Just this topic" pressed');
    // The containing link keeps Return's original message-navigation act.
    await allShown(p, 'the topic\'s pictures show');
    await reach('#things [data-key=images] a.thumb', true);
    await until(() => readerOpen(p), 'the picture\'s message opens in the Reader');
    assert.deepEqual([await sheet(), (await placeOf(p)).origin], [false, start.origin], 'the sheet has closed, on the same page');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail a topic the page can no longer read leaves the right rail at once: its pictures and their bytes go before anything is read again', async () => {
    await pictured();
    // Every picture's bytes the page holds (blob: addresses made and not yet let go).
    const bytes = 'window.railBlobs=new Set();const made=URL.createObjectURL,freed=URL.revokeObjectURL;URL.createObjectURL=function(...args){const url=made.apply(this,args);railBlobs.add(url);return url};URL.revokeObjectURL=function(url){railBlobs.delete(url);return freed.call(this,url)};';
    const p = await page('rail-denied', null, true, { url: facts.origin + '/?topic=rail-pics-t', beforeNavigate: async q => {
      await q.send('Emulation.setDeviceMetricsOverride', SIZES.laptop);
      await q.send('Page.addScriptToEvaluateOnNewDocument', { source: bytes });
    } });
    await allShown(p, 'the topic\'s pictures show in the right rail');
    assert.equal(await p.evaluate('railBlobs.size'), PICTURES.length, 'each picture\'s bytes are held');
    // The right rail's next reads are held, so only what the page does at the refusal itself can hide the pictures.
    p.intercept(thingsRead);
    await control({ method: 'read_fault', name: 'changes', status: 200, body: { instance_id: facts.instance_id, error: { code: 'FORBIDDEN', message: 'Fixture FORBIDDEN', retryable: false } }, count: 1 });
    await seedMessage(control, { method: 'agent_message', operation_id: 'rail-denied-news', topic_id: 'rail-pics-t', source: 'topic', body: 'News the reader may no longer read' });
    await until(() => p.evaluate("document.getElementById('topic-title').textContent==='Topic unavailable'"), 'the page says the topic is unavailable');
    assert.deepEqual(await p.evaluate("({pictures:document.querySelectorAll('#things img.image-thumb').length,bytes:railBlobs.size})"), { pictures: 0, bytes: 0 },
      'the right rail shows none of its pictures and holds none of their bytes, with its reads still held');
    p.intercept(null);
    for (const entry of p.held.splice(0)) await p.release(entry);
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail a back the page refuses while the Reader is open says why in the Reader, where the person is looking', async () => {
    await control({ method: 'navigation_topics', topics: [{ id: 'rail-stay-a', title: 'Staying topic A' }, { id: 'rail-stay-b', title: 'Staying topic B' }] });
    const asked = await seedMessage(control, { method: 'agent_message', operation_id: 'rail-stay-ask', topic_id: 'rail-stay-b', join: true, source: 'topic', addressees: [facts.actor], body: 'A question answered while the page tries to go back.' });
    const words = `#messages .message-card[data-id="${asked.result.message_id}"] > .message-preview`;
    const p = await open('rail-stay', '/?topic=rail-stay-a');
    await until(() => p.evaluate('document.querySelector("#outline a[data-topic-id=rail-stay-b]")?.getClientRects().length>0'), 'the outline is ready');
    await settled(p, 'the topic is up');
    const start = await placeOf(p);
    await press(p, '#outline a[data-topic-id="rail-stay-b"]');
    await arrived(p, '?topic=rail-stay-b', 'Staying topic B', 'B opens in place');
    await until(() => p.evaluate(`document.querySelector(${JSON.stringify(words)})?.getClientRects().length>0`), 'its message is shown');
    await press(p, words);
    await until(() => readerOpen(p), 'the message opens in the Reader');
    // Offline, the reply cannot be confirmed saved: going back now would leave it so, and the page stays.
    const network = offline => p.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await p.point('#writing-body');
    await network(true);
    await p.send('Input.insertText', { text: 'Written while the page tries to go back' });
    await p.evaluate('history.back()');
    await until(() => p.evaluate("document.getElementById('topic-navigation-status').textContent.includes('not confirmed saved')"), 'the page refuses the back');
    const seen = await p.evaluate(`(()=>{const n=document.getElementById('reader-notice'),b=n.getBoundingClientRect(),hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
      return {search:location.search,reader:document.getElementById('reader').open,words:n.hidden?'':n.textContent,seen:b.width>0&&b.height>0&&n.contains(hit)}})()`);
    assert.deepEqual(seen, { search: '?topic=rail-stay-b', reader: true, words: await p.evaluate("document.getElementById('topic-navigation-status').textContent"), seen: true },
      'the address goes back to B, and the open Reader says why, where it can be read');
    assert.equal((await placeOf(p)).origin, start.origin, 'in place, with no load');
    await network(false);
    assert.deepEqual(p.errors, []); await p.close();
  });

  // The keyboard is simulated as the Reader's composer checks simulate it
  // (reader_compose_native.mjs): with the reply focused the window is made
  // 390×464, which the browser reports as a visual viewport resize.
  await check('rail at 390 after a move in place the keyboard leaves the Reader\'s reply and Send in view, as on a fresh load', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-keys-o', title: 'Keyboard outcome', topic: { id: 'rail-keys-t', title: 'Keyboard topic' } });
    const asked = await seedMessage(control, { method: 'agent_message', operation_id: 'rail-keys-ask', topic_id: 'rail-keys-t', source: 'topic', addressees: [facts.actor], body: 'A question to answer on a phone.' });
    const card = `#messages .message-card[data-id="${asked.result.message_id}"]`, words = card + ' > .message-preview', KEYBOARD = 380;
    const ready = p => until(() => p.evaluate("document.body?.dataset.ready==='true'").catch(() => false), 'the page is up');
    for (const moved of [false, true]) {
      const at = moved ? 'after a move in place' : 'on a fresh load';
      const p = await open('rail-keys-' + (moved ? 'moved' : 'fresh'), moved ? '/?conversation=rail-keys-o' : '/?topic=rail-keys-t', 'phone');
      await ready(p);
      const start = await placeOf(p);
      if (moved) {
        // From the Conversation to its topic, through the drawer, in place.
        await tap(p, '#rail-open');
        await until(async () => (await drawer(p)).open, at + ': "☰ Outcomes" opens the drawer');
        const row = '#outline a.nav-item[data-topic-id="rail-keys-t"]';
        await until(() => p.evaluate(`document.querySelector(${JSON.stringify(row)})?.getClientRects().length>0`), at + ': the topic is in the drawer');
        await outlineAtRest(p, at);
        await p.evaluate(`document.querySelector(${JSON.stringify(row)}).scrollIntoView({block:'center'})`);
        await tap(p, row);
        await arrived(p, '?topic=rail-keys-t', 'Keyboard topic', at + ': the topic opens');
        assert.equal((await placeOf(p)).origin, start.origin, at + ': in place, with no load');
      }
      // A phone's two taps: the first lights the card, the second opens it in the Reader.
      await until(() => p.evaluate(`document.querySelector(${JSON.stringify(card)})?.getClientRects().length>0`), at + ': the message is shown');
      await p.evaluate(`document.querySelector(${JSON.stringify(card)}).scrollIntoView({block:'center'})`);
      await tap(p, words);
      await until(() => p.evaluate(`document.querySelector(${JSON.stringify(card)}).classList.contains('lit')`), at + ': the first tap lights the card');
      await tap(p, words);
      await until(() => readerOpen(p), at + ': the second tap opens it in the Reader');
      await until(() => p.evaluate('document.getAnimations().filter(x=>x.effect?.getTiming().iterations!==Infinity).every(a => a.playState !== "running")'), at + ': the Reader has settled');
      await tap(p, '#writing-body');
      await until(() => p.evaluate("document.activeElement?.id==='writing-body'"), at + ': the reply has the focus');
      await p.send('Input.insertText', { text: 'An answer' });
      await p.send('Emulation.setDeviceMetricsOverride', { ...SIZES.phone, height: SIZES.phone.height - KEYBOARD });
      await until(() => p.evaluate(`Math.round(visualViewport.height)===${SIZES.phone.height - KEYBOARD}`), at + ': the keyboard is up');
      await p.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
      const seen = await p.evaluate(`(()=>{const root=getComputedStyle(document.documentElement),bottom=id=>Math.round(document.getElementById(id).getBoundingClientRect().bottom);
        return {height:root.getPropertyValue('--vv-height').trim(),keyboard:root.getPropertyValue('--keyboard').trim(),field:bottom('writing-body'),send:bottom('send-reply'),reader:bottom('reader')}})()`);
      const top = SIZES.phone.height - KEYBOARD;
      assert.deepEqual([seen.height, seen.keyboard, seen.reader <= top, seen.field <= top, seen.send <= top], [`${top}px`, `${KEYBOARD}px`, true, true, true],
        at + `: the Reader ends at the keyboard's top, with the reply and Send above it: ${JSON.stringify(seen)}`);
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  for (const [size, unread] of [['w375', false], ['w375', true], ['phone', false], ['phone', true]]) {
    for (const [name, gap, offset, holdReply] of [
      ['fast', 48, 0, true], ['another word', 150, 12, true], ['after reply', null, 0, false], ['no touch', null, 0, false],
      [unread ? 'paged summary' : 'counted summary', 48, 0, true],
      ...(size === 'phone' ? [['retry summary', null, 0, false], ['retry after touch', 48, 0, true],
        ['superseded', 48, 0, true], ['return to pending reply', 48, 0, true]] : []),
      ...(size === 'phone' && !unread ? [['copy inline code', 48, 0, true]] : []),
    ]) {
      const width = SIZES[size].width;
      const route = unread ? 'unread' : 'fresh';
      await check('rail 2034 Reader second tap at ' + width + ' ' + route + ', ' + name, async () => {
        const topic = ['phone-reader', width, route, name.replace(/ /g, '-')].join('-');
        await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Phone Reader', participants: [facts.agent] }] });
        const content = 'The quiet bridge crosses a bright field. The trail and its milestones stay where they were.';
        const copyInlineCode = name === 'copy inline code';
        const codeWords = 'bridge-code';
        const { result } = await seedMessage(control, { method: 'agent_message', operation_id: topic + '-message',
          topic_id: topic, source: 'topic', body: copyInlineCode ? content + ' Copy `' + codeWords + '`.' : content, read: !unread });
        const id = result.message_id;
        const quietRoots = name === 'paged summary' ? 41 : name === 'counted summary' ? 2 : 0;
        for (let i = 0; i < quietRoots; i++) {
          const posted = await seedMessage(control, { method: 'agent_message', operation_id: topic + '-quiet-' + i,
            topic_id: topic, sender: 'person', whole_topic: true, body: 'Quiet trail report ' + (i + 1), read: !unread });
          assert.equal(posted.status, 'committed', JSON.stringify(posted.error));
        }
        const returns = name === 'return to pending reply';
        const other = name === 'superseded' || returns ? await seedMessage(control, {
          method: 'agent_message', operation_id: topic + '-other', topic_id: topic, source: 'topic',
          body: 'A different message keeps its reply.', read: !unread,
        }) : null;
        const beforeOpen = await view('topic_messages', { topic_id: topic, direction: 'before', limit: 10 });
        assert.ok(Array.isArray(beforeOpen.items), 'the fixture topic is readable');
        assert.equal(beforeOpen.oldest_unread?.id ?? null, unread ? id : null, 'the requested entry has the intended unread state');
        const select = '#messages .message-card[data-id="' + id + '"]';
        const p = await page(topic, null, true, { url: facts.origin + '/?topic=' + topic + (unread ? '&at=unread' : ''),
          beforeNavigate: async q => {
            await q.send('Emulation.setDeviceMetricsOverride', SIZES[size]);
            await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
            await q.send('Page.addScriptToEvaluateOnNewDocument', {
              source: '(' + observePhoneReader + ')(' + [topic, id, holdReply].map(value => JSON.stringify(value)).join(',') + ')',
            });
          },
        });
        const trace = { name: 'phone Reader 2034', width, route, case: name };
        observations.push(trace);
        const tapAt = async (x, y) => {
          await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        try {
          await until(() => p.evaluate('phoneReaderProbe.waiting.summary'), 'the deferred summary is waiting');
          assert.ok(await p.evaluate('!document.querySelector("#feed-wheelhouse .wheelhouse")'), 'the summary is still held');
          const taps = name !== 'no touch' && name !== 'retry summary';
          if (taps) {
            if (!unread) {
              // A fresh Feed can put the first card below the fold. Bring it
              // into view before choosing the point, never between the taps.
              await until(() => p.evaluate('Boolean(document.querySelector(' +
                JSON.stringify(select + ' > .message-preview') + ')?.getClientRects().length)'), 'the fresh message is drawn');
              await p.evaluate('document.querySelector(' + JSON.stringify(select) + ').scrollIntoView({block:"center", behavior:"instant"})');
            }
            const point = await until(() => p.evaluate('phoneReaderProbe.aim()'), 'the intended message is under the first point');
            if (copyInlineCode) await p.evaluate(`(() => {
              window.phoneReaderCopies = [];
              navigator.clipboard.writeText = async text => { window.phoneReaderCopies.push(text); };
            })()`);
            await tapAt(point.x, point.y);
            if (copyInlineCode) {
              await until(() => p.evaluate('phoneReaderProbe.waiting.reply'), 'the prose tap holds the reply read');
              await tap(p, select + ' .message-preview .inline-code-click');
              await until(() => p.evaluate('phoneReaderCopies.length > 0'), 'the code tap copies');
              assert.deepEqual(await p.evaluate('phoneReaderCopies'), [codeWords]);
              await p.evaluate('phoneReaderProbe.release("reply")');
              await until(() => p.evaluate('phoneReaderProbe.returned.reply'), 'the pending reply read returned');
              await p.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
              const composer = select + ' .card-reply-composer:not([hidden])';
              assert.equal(await p.evaluate('Boolean(document.querySelector(' + JSON.stringify(composer) + '))'),
                false, 'the code tap cancels the pending reply without mounting a composer');
              assert.equal(await readerOpen(p), false, 'the code tap does not open Reader');
              Object.assign(trace, await p.evaluate('phoneReaderProbe.finish()'));
              assert.deepEqual(p.errors, []);
              return;
            }
            if (gap === null) {
              const field = JSON.stringify(select + ' .card-reply-composer:not([hidden]) textarea');
              await until(() => p.evaluate(`(() => {
                const rect = document.querySelector(${field})?.getBoundingClientRect();
                return Boolean(rect?.height && rect.bottom > 0 && rect.top < visualViewport.height);
              })()`), 'the first reply field is visible');
            }
            const same = await p.evaluate(`phoneReaderProbe.pointBeforeSecondTap(${point.x}, ${point.y}, ${gap})`);
            assert.ok(same && Math.abs(same.top - point.top) <= 1 && Math.abs(same.scrollY - point.scrollY) <= 1,
              'the first point still hits the same words at the same stack position');
            if (!returns) await tapAt(point.x + offset, point.y);
            if (holdReply) {
              await until(() => p.evaluate('phoneReaderProbe.waiting.reply'), 'the tapped message reply read is held');
              assert.equal(await readerOpen(p), false, 'the second tap is waiting for the reply');
              if (other) {
                const target = '#messages .message-card[data-id="' + other.result.message_id + '"]';
                const editor = 'document.activeElement?.closest(' + JSON.stringify(target + ' .card-reply-composer') + ') != null';
                await p.evaluate('document.querySelector(' + JSON.stringify(target) + ').scrollIntoView({block:"center"})');
                await tap(p, target + ' > .message-preview');
                await until(() => p.evaluate(editor), 'the newer card reply owns focus');
                if (returns) {
                  await p.evaluate('document.querySelector(' + JSON.stringify(select) + ').scrollIntoView({block:"center"})');
                  const next = await until(() => p.evaluate('phoneReaderProbe.aim()'), 'the reader can return to the first card');
                  await tapAt(next.x, next.y);
                  await tapAt(next.x, next.y);
                  await p.evaluate('phoneReaderProbe.release("reply")');
                  await until(() => readerOpen(p), 'the current tap pair opens Reader using the pending read');
                  assert.ok(await p.evaluate('document.getElementById("reader").textContent.includes(' +
                    JSON.stringify(content) + ')'), 'Reader returns to the original message');
                  Object.assign(trace, await p.evaluate('phoneReaderProbe.finish()'));
                  assert.deepEqual(p.errors, []);
                  return;
                }
                await p.evaluate('phoneReaderProbe.release("reply")');
                await until(() => p.evaluate('phoneReaderProbe.returned.reply'), 'the old reply read returned');
                await p.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
                assert.equal(await p.evaluate(editor), true, 'the late reply leaves focus on the newer card');
                assert.equal(await readerOpen(p), false, 'the retired tap pair does not take over the Reader');
                Object.assign(trace, await p.evaluate('phoneReaderProbe.finish()'));
                assert.deepEqual(p.errors, []);
                return;
              }
              await p.evaluate('phoneReaderProbe.release("reply")');
            }
            await until(() => readerOpen(p), 'the second tap opens it in the Reader');
            assert.ok(await p.evaluate('document.getElementById("reader").textContent.includes(' +
              JSON.stringify(content) + ')'), 'the Reader opens the exact fixture message');
          }
          if (name.startsWith('retry')) {
            if (taps) {
              await p.key('Escape');
              await until(async () => !(await readerOpen(p)), 'the Reader closes before retrying the summary');
            }
            await p.evaluate('phoneReaderProbe.release("summary", "fail")');
            const retry = '#feed-wheelhouse > button';
            await until(() => p.evaluate('Boolean(document.querySelector(' + JSON.stringify(retry) + '))'), 'the summary retry is offered');
            const reads = await p.evaluate('phoneReaderProbe.summaryReads()');
            await p.evaluate('document.querySelector(' + JSON.stringify(retry) + ').click()');
            await until(() => p.evaluate('phoneReaderProbe.summaryReads() > ' + reads), 'the retry requests a fresh summary');
          } else await p.evaluate('phoneReaderProbe.release("summary")');
          await until(() => p.evaluate('Boolean(document.querySelector("#feed-wheelhouse .wheelhouse")) && ' +
            '!document.querySelector("#feed-wheelhouse .wh-upcoming[hidden]")'), 'the Feed summary and schedule have settled');
          if (quietRoots)
            assert.match(await p.evaluate('document.querySelector("#feed-wheelhouse .wh-more")?.textContent ?? ""'),
              /^\d+ more in Dossiers ›$/, 'the delayed summary includes the counted Dossiers button');
          await p.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))');
          Object.assign(trace, await p.evaluate('phoneReaderProbe.finish()'));
          assert.ok(trace.frames.length >= 2, 'the trace covers both paints');
          assert.equal(trace.missingFrames, 0, 'the target never disappeared after its first paint');
          const first = trace.frames[0];
          const stable = (one, two) => Math.abs(one - two) <= 1;
          assert.ok(trace.frames.every(frame => stable(frame.words + frame.scrollY, first.words + first.scrollY) &&
            stable(frame.stack + frame.scrollY, first.stack + first.scrollY)),
            'document positions stayed within 1 px from first paint through settlement');
          const landed = unread ? Math.max(0, trace.frames.findIndex(frame => frame.scrollY > 0)) : 0;
          const viewed = taps ? trace.frames.filter(frame => frame.aimed) : trace.frames.slice(landed);
          const start = viewed[0];
          assert.ok(viewed.length > 0 && viewed.every(frame => stable(frame.words, start.words) &&
            stable(frame.stack, start.stack) && stable(frame.scrollY, start.scrollY)), 'viewport positions stayed within 1 px');
          const expected = taps ? 2 : 0;
          assert.equal(trace.touches.length, expected);
          assert.equal(trace.clicks.length, expected);
          assert.ok(trace.touches.every(event => event.words && event.hit) &&
            trace.clicks.every(event => event.words && event.hit && !event.ask));
          if (gap !== null) {
            const actual = trace.touches[1].time - trace.touches[0].time;
            assert.ok(actual >= gap - 20 && actual <= gap + 45, 'actual tap gap ' + actual + ' ms');
          }
          assert.deepEqual(p.errors, []);
        } finally {
          await p.evaluate('(phoneReaderProbe.release("summary"), phoneReaderProbe.release("reply"))').catch(() => {});
          await p.close();
        }
      });
    }
  }

  await check('rail after moves in place the window and the document hear what a fresh load of the same place hears, after the same acts', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-heard-o', title: 'Hearing outcome', topic: { id: 'rail-heard-t', title: 'Hearing topic' } });
    const asked = await seedMessage(control, { method: 'agent_message', operation_id: 'rail-heard-ask', topic_id: 'rail-heard-t', source: 'topic', addressees: [facts.actor], body: 'A question to reply to.' });
    await control({ method: 'agent_message', operation_id: 'rail-heard-reply', sender: 'person', topic_id: 'rail-heard-t', reply_to: asked.result.message_id, addressees: ['fixture-notebook-agent'], body: 'My reply to it.' });
    const laptop = async q => { await q.send('Emulation.setDeviceMetricsOverride', SIZES.laptop); };
    // Every listener on the window and the document, by its type, its options and its function.
    const heard = async q => {
      const found = [];
      for (const target of ['window', 'document']) {
        const { result } = await q.send('Runtime.evaluate', { expression: target, objectGroup: 'rail-heard' });
        const { listeners } = await q.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
        for (const l of listeners) found.push([target, l.type, l.useCapture ? 'capture' : '', l.passive ? 'passive' : '', l.once ? 'once' : '', String(l.handler?.description ?? '').slice(0, 160)].join(' '));
      }
      await q.send('Runtime.releaseObjectGroup', { objectGroup: 'rail-heard' });
      return found.sort();
    };
    // The page as the acts leave it: the card replied to, and the picture in the writing box.
    const shows = (q, what) => until(() => q.evaluate("Boolean(document.querySelector('#messages .replied-mark')) && document.querySelector('#inline-attachments .image-choice span')?.textContent === 'screen.png · Ready'"), what);
    const p = await page('rail-heard', null, true, { url: facts.origin + '/?topic=rail-heard-t', beforeNavigate: laptop });
    await settled(p, 'the topic is up');
    const start = await placeOf(p);
    // A picture put in the writing box: its row's buttons guard their presses.
    await p.evaluate("document.getElementById('inline-choose-image').scrollIntoView({block:'center'})");
    const n = p.events.length; await p.send('Page.setInterceptFileChooserDialog', { enabled: true }); await p.point('#inline-choose-image');
    const chooser = await until(() => p.events.slice(n).find(e => e.method === 'Page.fileChooserOpened'), 'the picture chooser');
    await p.send('DOM.setFileInputFiles', { backendNodeId: chooser.params.backendNodeId, files: [fileURLToPath(new URL('fixtures/media/screen.png', import.meta.url))] });
    await shows(p, 'the replied card and the picture in the writing box');
    // Away to the Conversation and back, each in place.
    await press(p, '.ol-outcome[data-workspace-id="rail-heard-o"] .ol-name');
    await arrived(p, '?conversation=rail-heard-o', null, 'the Conversation opens in place');
    await settled(p, 'the Conversation is up');
    await p.evaluate('history.back()');
    await arrived(p, '?topic=rail-heard-t', 'Hearing topic', 'back to the topic');
    await settled(p, 'the topic is up again');
    await shows(p, 'the replied card and the kept picture, again');
    assert.equal((await placeOf(p)).origin, start.origin, 'in place, with no load');
    const moved = await heard(p);
    const q = await page('rail-heard-fresh', null, true, { url: facts.origin + '/?topic=rail-heard-t', beforeNavigate: laptop });
    await settled(q, 'the fresh load is up');
    await shows(q, 'the fresh load shows the replied card and the kept picture');
    assert.deepEqual(moved, await heard(q), 'the listeners of a fresh load, no more and no fewer');
    assert.deepEqual(q.errors, []); await q.close();
    assert.deepEqual(p.errors, []); await p.close();
  });

  // Every read and live feed each document of the page starts, and every load
  // it asks for, in order, kept across loads (sessionStorage). The Navigation
  // API's navigate event is the moment the page asks: in Chrome and Safari's
  // engine alike it fires inside location.assign itself.
  const recordRequests = key => `(() => {
    const key = ${JSON.stringify(key)}, page = String(Math.random()).slice(2);
    const note = entry => { const kept = JSON.parse(sessionStorage.getItem(key) ?? '[]'); kept.push({ page, ...entry }); sessionStorage.setItem(key, JSON.stringify(kept)); };
    navigation.addEventListener('navigate', event => note({ navigate: new URL(event.destination.url).search }));
    const send = window.fetch;
    window.fetch = function (input, init) {
      let name = null; try { const body = JSON.parse(init?.body ?? 'null'); name = body?.name ?? body?.kind ?? null; } catch { /* not JSON */ }
      note({ request: new URL(String(input?.url ?? input), location.href).pathname, name });
      return send.apply(this, arguments);
    };
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket { constructor(...args) { note({ socket: true }); super(...args); } };
  })()`;
  const recorded = async (p, key) => JSON.parse(await p.evaluate(`sessionStorage.getItem(${JSON.stringify(key)}) ?? '[]'`));

  // The page asks for the new outcome's page right after its own write
  // commits, and the live feed names that commit a moment later. From the
  // moment it asks, it starts no read and opens no feed (api.mjs depart):
  // Safari's engine begins the load a moment after it is asked for, cancels
  // what the page started meanwhile, and could lose the load itself, leaving
  // the page up at its old address for good. A page that stays still reads
  // what a commit changed.
  await check('rail New outcome in the outline, on a topic and on a Conversation, creates the outcome and opens its page', async () => {
    for (const [search, title, n] of [['?topic=t1', 'Started beside a topic', 1], ['?conversation=w1', 'Started beside a Conversation', 2]]) {
      const key = 'rail-new-outcome-' + n;
      const p = await page('rail-new-outcome', null, true, { url: facts.origin + '/' + search, beforeNavigate: async q => {
        await q.send('Emulation.setDeviceMetricsOverride', SIZES.laptop);
        await q.send('Page.addScriptToEvaluateOnNewDocument', { source: recordRequests(key) });
      } });
      await settled(p, search + ': the page is up');
      // A commit made elsewhere: the page, which stays, reads again.
      const before = (await recorded(p, key)).length;
      await control({ method: 'light_outcome', outcome: 'rail-new-outcome-elsewhere-' + n, title: 'Made elsewhere ' + n });
      await until(async () => (await recorded(p, key)).slice(before).some(entry => entry.request === '/api/view'), search + ': a commit made elsewhere is read on the page that stays');
      await settled(p, search + ': the page has read the commit made elsewhere');
      await press(p, '#outline-new-outcome');
      await until(() => p.evaluate("document.activeElement?.id==='outline-new-outcome-title'"), search + ': its title line shows, focused');
      await p.send('Input.insertText', { text: title }); await p.key('Enter');
      const opened = await until(async () => { const at = await placeOf(p).catch(() => null); return at?.ready && at.title === title && at; }, search + ': the new outcome\'s page opens');
      const id = new URLSearchParams(opened.search).get('workspace');
      assert.ok(id, search + ': the address names the outcome: ' + opened.search);
      assert.equal((await view('workspace', { workspace_id: id })).workspace?.title, title, search + ': Core holds the outcome by the title typed');
      const record = await recorded(p, key), asked = record.findIndex(entry => entry.navigate === opened.search);
      assert.ok(asked >= 0 && record.slice(0, asked).some(entry => entry.page === record[asked].page && entry.name === 'workspace.create'),
        search + ': the page asked for the outcome\'s page after creating it: ' + JSON.stringify(record));
      assert.deepEqual(record.slice(asked + 1).filter(entry => entry.page === record[asked].page), [],
        search + ': once it asks for the outcome\'s page, the page it leaves starts no read and opens no live feed');
      assert.ok(record.slice(asked + 1).some(entry => entry.page !== record[asked].page && entry.request === '/api/bootstrap'), search + ': the outcome\'s page reads afresh');
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  // Each pencil's title line in every state it has (web/quick-create.mjs, OneLine; item 305): open and
  // empty, refused for an empty Return, busy while its command is on its way, and refused by the server,
  // at 320, 375 and 390 in the open drawer and on a laptop, light and dark. The command is held here
  // before the server has it (Chrome's Fetch at the request stage, WebKit's route), so the refusal
  // given in its place leaves nothing made. The engine decides the path, not whether the page offers an
  // intercept: WebKit's page offers one too (webkit_native.mjs, for its invite mode), and it holds an answer
  // after the server has the command, which would make what the refusal says was not made.
  const TRY_AGAIN = ' Press Return to try once more.';
  const REFUSAL = 'Only the people on this outcome’s team can start something in it; ask its owner to add you.';
  const holdCommands = async (p, kind) => {
    if (!p.pw) {
      const from = p.held.length;
      await p.send('Fetch.enable', { patterns: [{ urlPattern: facts.origin + '/api/command', requestStage: 'Request' }, { urlPattern: facts.origin + '/api/*', requestStage: 'Response' }] });
      p.intercept((payload, event) => event.responseStatusCode === undefined && payload?.kind === kind);
      return {
        first: what => until(() => p.held.slice(from).find(entry => entry.payload?.kind === kind), what),
        answer: (entry, receipt) => p.send('Fetch.fulfillRequest', { requestId: entry.event.requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(receipt)).toString('base64') }),
        stop: async () => { p.intercept(null); await p.send('Fetch.enable', { patterns: [{ urlPattern: facts.origin + '/api/*', requestStage: 'Response' }] }); },
      };
    }
    const held = [], url = facts.origin + '/api/command';
    const handler = route => { const payload = route.request().postDataJSON(); if (payload?.kind === kind) held.push({ route, payload }); else route.continue(); };
    await p.pw.route(url, handler);
    return {
      first: what => until(() => held[0], what),
      answer: (entry, receipt) => entry.route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(receipt) }),
      stop: () => p.pw.unroute(url, handler),
    };
  };
  // A title line as drawn: whether it is under its row or heading and clear of everything in it (its pencil
  // too), inside the rail with nothing over the field or its words, 44px tall, with no sideways scroll; and
  // what it says, whether it holds the cursor and whether it is busy.
  const lineState = (p, spec) => p.evaluate(`(()=>{const input=document.getElementById(${JSON.stringify(spec.input)});if(!input)return null;
    const root=input.closest('.one-line'),state=root.querySelector('.one-line-state'),anchor=document.querySelector(${JSON.stringify(spec.anchor)}),pen=document.querySelector(${JSON.stringify(spec.pencil)});
    const rs=document.getElementById('rail'),rail=rs.getBoundingClientRect(),box=e=>e.getBoundingClientRect(),i=box(input),r=box(root),s=box(state);
    const inRail=b=>b.left>=rail.left-0.5&&b.right<=rail.right+0.5&&b.top>=rail.top-0.5&&b.bottom<=rail.bottom+0.5;
    const hits=(e,b)=>[[b.left+3,b.top+3],[b.right-3,b.top+3],[b.left+3,b.bottom-3],[b.right-3,b.bottom-3],[b.left+b.width/2,b.top+b.height/2]].every(([x,y])=>e.contains(document.elementFromPoint(x,y)));
    const above=Math.max(...[anchor,...anchor.querySelectorAll('*'),pen].filter(e=>e.getClientRects().length).map(e=>box(e).bottom));
    return {under:anchor.nextElementSibling===root,clear:above<=r.top+0.5,inRail:inRail(r)&&(state.hidden||inRail(s)),uncovered:hits(input,i)&&(state.hidden||hits(state,s)),
      tall:i.height>=43.5,scroll:document.documentElement.scrollWidth<=innerWidth&&rs.scrollWidth<=rs.clientWidth,focused:document.activeElement===input,
      expanded:pen.getAttribute('aria-expanded'),busy:input.getAttribute('aria-busy'),value:input.value,
      state:state.hidden?null:{text:state.textContent,quiet:state.classList.contains('quiet')},search:location.search}})()`);
  // How many commands of a kind the page has sent: its fetch is called within the key's own keydown
  // (quick-create.mjs awaits nothing before it), so the record is whole once the key has been pressed.
  // A pencil brought into view in its rail, as a person scrolls to it: once it is wholly inside the window.
  const inView = (p, selector, what) => until(() => p.evaluate(`(e=>{e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return b.top>=0&&b.bottom<=innerHeight})(document.querySelector(${JSON.stringify(selector)}))`), what);
  const commandsSent = async (p, key, kind) => (await recorded(p, key)).filter(entry => entry.request === '/api/command' && entry.name === kind).length;
  await check('rail each pencil\'s title line, at 320, 375 and 390 in the open drawer and on a laptop, light and dark, open, refused when empty, busy while it starts and refused by the server, is under its row or heading and clear of it, in the rail with nothing over it; a second Return while busy sends nothing more, the server\'s refusal keeps the title and makes nothing, the pencil closes the line, and Return again makes it', async () => {
    const specs = [
      { name: 'topic', pencil: '#ol-pencil-w1', input: 'ol-new-topic-w1', anchor: '#outline .ol-outcome[data-workspace-id="w1"] > .ol-row', kind: 'opening.save', empty: 'Type the topic’s title, then press Return.' },
      { name: 'outcome', pencil: '#outline-new-outcome', input: 'outline-new-outcome-title', anchor: '#outline .ol-heading', kind: 'workspace.create', empty: 'Type the outcome’s title, then press Return.' },
    ];
    for (const [width, theme] of [[320, 'light'], [320, 'dark'], [375, 'light'], [375, 'dark'], [390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']]) {
      const phone = width < SIZES.laptop.width, at = `${width} ${theme}`, key = `rail-line-states-${width}-${theme}`;
      const p = await page(key, null, true, { url: facts.origin + '/?topic=t1', beforeNavigate: async q => {
        await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        await q.send('Emulation.setDeviceMetricsOverride', phone ? { ...SIZES.phone, width } : SIZES.laptop);
        if (phone) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await q.send('Page.addScriptToEvaluateOnNewDocument', { source: recordRequests(key) });
      } });
      // Up with no read of the rails waiting or out, so no row moves under a press (every outcome the earlier
      // checks made is listed). The right rail is not waited for: at a phone's width it is not drawn.
      await until(() => p.evaluate(`document.body?.dataset.ready==='true' && !document.documentElement.hasAttribute('data-rails-reading')
        && Boolean(document.querySelector('#outline #topic-navigation a[data-topic-id=t1]')) && Boolean(document.querySelector('#outline .ol-outcome[data-workspace-id=w1]'))`).catch(() => false), at + ': the page and its outline are up');
      if (phone) { await tap(p, '#rail-open'); await until(async () => (await drawer(p)).open, at + ': "☰ Outcomes" opens the drawer'); }
      const place = () => p.evaluate(`({search:location.search,open:document.querySelector('.ol-outcome[data-workspace-id=w1]').hasAttribute('data-open')})`);
      const titles = {};
      for (const spec of specs) {
        const said = `${at} ${spec.name} line`, title = titles[spec.name] = `Held ${spec.name} ${width} ${theme}`, words = JSON.stringify(spec.input);
        const looks = async (what, want) => {
          const seen = await lineState(p, spec);
          assert.ok(seen, `${said} ${what}: the line is there`);
          assert.deepEqual([seen.under, seen.clear, seen.inRail, seen.uncovered, seen.tall, seen.scroll, seen.expanded], [true, true, true, true, true, true, 'true'],
            `${said} ${what}: under its ${spec.name === 'topic' ? 'row' : 'heading'} and clear of it and its pencil, in the rail, nothing over it, 44px tall, no sideways scroll: ${JSON.stringify(seen)}`);
          assert.deepEqual({ focused: seen.focused, busy: seen.busy, state: seen.state }, want, `${said} ${what}: ${JSON.stringify(seen)}`);
          await shot(p, `rail-line-${spec.name}-${what}-${width}-${theme}`);
          return seen;
        };
        const before = await place();
        // Open: one press on the pencil, the cursor in the empty line, nothing said yet.
        await inView(p, spec.pencil, said + ': its pencil is brought into view');
        if (phone) await tap(p, spec.pencil); else await p.point(spec.pencil);
        await until(() => p.evaluate(`document.activeElement?.id===${words}`), said + ': the press opens the line, the cursor in it');
        await looks('open', { focused: true, busy: null, state: null });
        assert.deepEqual(await place(), before, said + ': the press opened and folded nothing, and the page stayed');
        // Refused: Return on the empty line says so in plain words, and sends nothing.
        await p.key('Enter');
        await until(() => p.evaluate(`document.getElementById(${words})?.nextElementSibling?.textContent===${JSON.stringify(spec.empty)}`), said + ': an empty Return is refused in plain words');
        await looks('refused', { focused: true, busy: null, state: { text: spec.empty, quiet: false } });
        assert.equal(await commandsSent(p, key, spec.kind), 0, said + ': an empty Return sends nothing');
        // Busy: the title typed, Return sends its command, held before the server has it.
        const hold = await holdCommands(p, spec.kind);
        await p.send('Input.insertText', { text: title });
        await p.key('Enter');
        const held = await hold.first(said + ': Return sends the command');
        await until(() => p.evaluate(`document.getElementById(${words})?.getAttribute('aria-busy')==='true'`), said + ': the line is busy');
        await looks('busy', { focused: true, busy: 'true', state: { text: 'Starting…', quiet: true } });
        await p.key('Enter');
        assert.equal(await commandsSent(p, key, spec.kind), 1, said + ': a second Return while busy sends nothing more');
        // Refused by the server: its words, the title kept as typed, the line no longer busy, the cursor still in it.
        await hold.answer(held, { instance_id: held.payload.instance_id, operation_id: held.payload.operation_id, kind: held.payload.kind, status: 'rejected', recorded: false,
          result: null, affected: [], error: { code: 'FORBIDDEN', message: REFUSAL, retryable: false } });
        await until(() => p.evaluate(`document.getElementById(${words})?.nextElementSibling?.textContent===${JSON.stringify(REFUSAL + TRY_AGAIN)}`), said + ': the server\'s refusal is said in its words');
        const refused = await looks('server-refused', { focused: true, busy: null, state: { text: REFUSAL + TRY_AGAIN, quiet: false } });
        assert.deepEqual([refused.value, refused.search], [title, before.search], said + ': the title stays as typed, and the page stays');
        await hold.stop();
        if (width !== 390 || theme !== 'light' || spec.name !== 'outcome') {
          await p.evaluate(`document.getElementById(${words}).select()`);
          await p.key('Backspace');
          if (phone) await tap(p, spec.pencil); else await p.point(spec.pencil);
          await until(() => p.evaluate(`!document.getElementById(${words}) && document.activeElement===document.querySelector(${JSON.stringify(spec.pencil)})`), said + ': the pencil closes the empty line and keeps the keys');
          if (phone) assert.equal((await drawer(p)).open, true, said + ': the drawer stays open');
        }
      }
      // Nothing the server refused was made: the one outcome asked for was answered here, and no topic was published.
      assert.deepEqual([await commandsSent(p, key, 'workspace.create'), await commandsSent(p, key, 'opening.publish')], [1, 0], at + ': one outcome asked for, and no topic published');
      assert.ok(!(await view('workspaces', { limit: 100 })).items.some(item => item.title === titles.outcome), at + ': Core holds no outcome by the refused title');
      if (width === 390 && theme === 'light') {
        // The title stays available for a keyboard retry that opens the outcome.
        assert.equal(await p.evaluate(`document.getElementById('outline-new-outcome-title').value`), titles.outcome, at + ': the refused title is still there');
        await p.key('Enter');
        const opened = await until(async () => { const now = await placeOf(p).catch(() => null); return now?.ready && now.title === titles.outcome && now; }, at + ': Return again makes the outcome and opens its page');
        assert.equal((await view('workspace', { workspace_id: new URLSearchParams(opened.search).get('workspace') })).workspace?.title, titles.outcome, at + ': Core holds the outcome by the title typed');
      }
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  // The keys across the panes (docs/interaction.md, "Keys across the panes";
  // docs/outline-order.md). Run last: they leave the person's folds as they found them.
  const swapped = (ids, id, delta) => { const next = [...ids], at = next.indexOf(id); [next[at], next[at + delta]] = [next[at + delta], next[at]]; return next; };
  const sameOrder = (saved, shown) => JSON.stringify(saved.filter(id => shown.includes(id))) === JSON.stringify(shown);
  // What the outline shows of each outcome, but its place: its count, its light and whether it is open.
  const standing = seen => ({ fresh: seen.fresh.text, waiting: seen.waiting.text,
    outcomes: Object.fromEntries(Object.entries(seen.outcomes).map(([id, o]) => [id, { open: o.open, count: o.count, lit: o.lit, topics: o.topics.map(t => t.unread).sort() }])) });

  await check('rail ⌘↑ ⌘↓ move an outcome, and a topic within its outcome, keeping the focus and saying where it went; ⌘Z puts it back; the order is the reader\'s own, kept on reload, and moves no count or light', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-kbd-a', title: 'Keyed outcome', topic: { id: 'rail-kbd-a1', title: 'Keyed first' } });
    await control({ method: 'light_outcome', outcome: 'rail-kbd-a', exists: true, topic: { id: 'rail-kbd-a2', title: 'Keyed second' } });
    await control({ method: 'light_outcome', outcome: 'rail-kbd-b', title: 'Other keyed outcome', topic: { id: 'rail-kbd-b1', title: 'Other keyed topic' } });
    const agent = 'fixture-notebook-agent', agentBefore = await control({ method: 'order_as', actor: agent });
    const p = await open('rail-kbd-order', '/?topic=rail-kbd-a1');
    try {
      await settled(p, 'the topic is up');
      await until(async () => { const o = await outline(p); return o.outcomes['rail-kbd-a']?.topics.length === 2 && o.outcomes['rail-kbd-b']; }, 'the outline lists both outcomes, the one being read with its two topics');
      await tabToOutline(p);
      assert.equal(await keyedAt(p), 'topic:rail-kbd-a1', 'the one Tab stop is the topic being read');
      await p.key('ArrowLeft');
      assert.equal(await keyedAt(p), 'name:rail-kbd-a', '← on a topic goes to its outcome');
      // An outcome: up a place, or down when it is first.
      const before = await outcomeOrder(p), lights = standing(await outline(p));
      const delta = before.indexOf('rail-kbd-a') > 0 ? -1 : 1, expected = swapped(before, 'rail-kbd-a', delta);
      await p.key(delta < 0 ? 'ArrowUp' : 'ArrowDown', 4);
      await until(async () => JSON.stringify(await outcomeOrder(p)) === JSON.stringify(expected), 'the outcome moves one place');
      assert.equal(await keyedAt(p), 'name:rail-kbd-a', 'the focus stays on the outcome moved');
      assert.equal((await keyTree(p)).said, `Keyed outcome moved to ${expected.indexOf('rail-kbd-a') + 1} of ${expected.length}`, 'a screen reader hears where it went');
      await until(async () => sameOrder((await control({ method: 'order_as' })).ids, expected), 'Core keeps the order');
      assert.deepEqual(standing(await outline(p)), lights, 'the move changes no count, light or fold');
      assert.deepEqual(await control({ method: 'order_as', actor: agent }), agentBefore, 'another reader\'s order is not touched');
      // ⌘Z puts it back, here and in Core.
      await p.key('z', 4);
      await until(async () => JSON.stringify(await outcomeOrder(p)) === JSON.stringify(before), '⌘Z puts the outcome back');
      assert.equal(await keyedAt(p), 'name:rail-kbd-a', 'the focus stays on it');
      await until(async () => sameOrder((await control({ method: 'order_as' })).ids, before), 'Core keeps it put back');
      // Moved again, and kept across a reload.
      await p.key(delta < 0 ? 'ArrowUp' : 'ArrowDown', 4);
      await until(async () => sameOrder((await control({ method: 'order_as' })).ids, expected), 'the move is saved again');
      // A topic within its outcome: the topic being read, in the page's own list (→ on the open outcome would go to the messages).
      await p.key('ArrowDown');
      const topics = (await outline(p)).outcomes['rail-kbd-a'].topics.map(t => t.id);
      for (let n = 0; n < topics.length && await keyedAt(p) !== 'topic:rail-kbd-a1'; ++n) await p.key('ArrowDown');
      assert.equal(await keyedAt(p), 'topic:rail-kbd-a1', '↓ reaches the topic being read');
      const step = topics.indexOf('rail-kbd-a1') === 0 ? 1 : -1, wanted = swapped(topics, 'rail-kbd-a1', step);
      await p.key(step < 0 ? 'ArrowUp' : 'ArrowDown', 4);
      await until(async () => JSON.stringify((await outline(p)).outcomes['rail-kbd-a'].topics.map(t => t.id)) === JSON.stringify(wanted), 'the topic moves one place in its outcome');
      assert.equal(await keyedAt(p), 'topic:rail-kbd-a1', 'the focus stays on the topic moved, though its list is drawn again');
      assert.equal((await keyTree(p)).said, `Keyed first moved to ${wanted.indexOf('rail-kbd-a1') + 1} of 2`, 'a screen reader hears where the topic went');
      await until(async () => sameOrder((await control({ method: 'order_as', workspace_id: 'rail-kbd-a' })).ids, wanted), 'Core keeps the topic order');
      await p.key(step < 0 ? 'ArrowUp' : 'ArrowDown', 4);
      assert.equal((await keyTree(p)).said, `Keyed first is already ${step < 0 ? 'first' : 'last'}`, 'at the end it says so and moves nothing');
      assert.deepEqual((await outline(p)).outcomes['rail-kbd-a'].topics.map(t => t.id), wanted, 'nothing moved');
      // The other topic opens in place, and the keys stay on it.
      const start = await placeOf(p);
      await p.key(step < 0 ? 'ArrowDown' : 'ArrowUp');
      assert.equal(await keyedAt(p), 'topic:rail-kbd-a2', '↑ ↓ reach the other topic');
      await p.key('Enter');
      await arrived(p, '?topic=rail-kbd-a2', 'Keyed second', 'Return opens the topic');
      await settled(p, 'the other topic is up');
      assert.equal((await placeOf(p)).origin, start.origin, 'in place, with no load');
      await until(async () => await keyedAt(p) === 'topic:rail-kbd-a2', 'the focus is on the topic opened, after the move in place');
      // Kept across a reload, outcomes and topics alike.
      await reloaded(p, 'reload');
      await until(async () => JSON.stringify(await outcomeOrder(p)) === JSON.stringify(expected) &&
        JSON.stringify((await outline(p)).outcomes['rail-kbd-a'].topics.map(t => t.id)) === JSON.stringify(wanted), 'a reload shows the order kept');
      // Another reader's own order changes nothing of this one's.
      const agentHas = (await control({ method: 'order_as', actor: agent })).revision;
      const placed = await control({ method: 'order_as', actor: agent, ids: ['rail-kbd-b', 'rail-kbd-a'], operation_id: 'rail-kbd-agent-order' });
      assert.deepEqual([placed.ids, placed.revision], [['rail-kbd-b', 'rail-kbd-a'], agentHas + 1], 'the other reader keeps an order of their own');
      assert.ok(sameOrder((await control({ method: 'order_as' })).ids, expected), 'this reader\'s order is untouched by it');
      await reloaded(p, 'reload after the other reader placed theirs');
      assert.deepEqual(await outcomeOrder(p), expected, 'and the page shows this reader\'s');
      // The same reader places another order on another device: it shows here with no reload, and a move here starts from it.
      const elsewhere = [...expected.filter(id => id !== 'rail-kbd-a'), 'rail-kbd-a'];
      await control({ method: 'order_as', ids: elsewhere, operation_id: 'rail-kbd-other-device' });
      await until(async () => JSON.stringify(await outcomeOrder(p)) === JSON.stringify(elsewhere), 'another device\'s order shows here, live');
      await tabToOutline(p);
      await p.key('ArrowLeft');
      assert.equal(await keyedAt(p), 'name:rail-kbd-a');
      await p.key('ArrowUp', 4);
      const after = swapped(elsewhere, 'rail-kbd-a', -1);
      await until(async () => JSON.stringify(await outcomeOrder(p)) === JSON.stringify(after), 'a move here starts from it');
      await until(async () => sameOrder((await control({ method: 'order_as' })).ids, after), 'and Core takes it, with no refusal');
      assert.deepEqual(p.errors, []);
    } finally {
      await p.close();
      await control({ method: 'order_as', ids: [], operation_id: 'rail-kbd-clear' });
      await control({ method: 'order_as', workspace_id: 'rail-kbd-a', ids: [], operation_id: 'rail-kbd-clear-topics' });
      await control({ method: 'order_as', actor: agent, ids: [], operation_id: 'rail-kbd-clear-agent' });
    }
  });

  // The outline width handle is next to the inert outline. Check native Tab as
  // well as the page's arrow search, then use the same handle after dismissal.
  for (const look of ['paper', 'black']) for (const [width, height] of [[900, 800], [390, 844]]) {
    await check(`rail item 2153 Things keeps focus above the covered outline at ${width} in ${look}`, async () => {
      const tag = `rail-things-focus-${width}-${look}`, mobile = width < 761;
      const p = await page(tag, null, true, { url: facts.origin + '/?topic=t1', beforeNavigate: async q => {
        await q.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
        if (mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
        await q.send('Page.addScriptToEvaluateOnNewDocument', { source: `
          window.savedRailPrefs = ['theseus-look', 'theseus-rail-width'].map(k => [k, localStorage.getItem(k)]);
          localStorage.setItem('theseus-look', '${look}');
          localStorage.setItem('theseus-rail-width', '280');
        ` });
      } });
      await withPageCleanup(p, async () => {
        try {
          await until(() => p.evaluate("document.body?.dataset.ready === 'true' && !!document.querySelector('#messages [data-id]') && !!document.querySelector('.rail-resize')").catch(() => false), tag + ': topic ready');
          assert.deepEqual(await p.evaluate('[innerWidth, document.documentElement.dataset.look]'), [width, look]);
          await p.point('#things-open');
          await until(() => p.evaluate(`document.documentElement.hasAttribute('data-things-open') &&
            !document.querySelector('#things-backdrop').hidden && document.querySelector('#main').inert && document.querySelector('#rail').inert &&
            getComputedStyle(document.querySelector('#things')).transform === 'none' &&
            [...document.querySelectorAll('#things .things-sec')].some(s => s.checkVisibility())`), tag + ': Things covers the topic and outline');
          const outside = [];
          for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'Tab']) {
            await p.evaluate('document.activeElement.blur()');
            assert.equal(await keyedAt(p), 'body', key + ' starts with nothing focused');
            await p.key(key);
            const focus = await p.evaluate(`(() => {
              const el = document.activeElement;
              return { target: el.id || el.className || el.tagName, inside: !!el.closest('#things') && el.checkVisibility() &&
                !el.closest('[inert]') && !document.querySelector('#things-backdrop').hidden };
            })()`);
            observations.push({ name: tag, key, ...focus });
            if (!focus.inside) outside.push([key, focus.target]);
          }
          await shot(p, tag + '-open');
          assert.deepEqual(outside, [], 'every key lands inside Things');
          const focusHandle = () => p.evaluate("(handle => { handle.focus(); return document.activeElement === handle; })(document.querySelector('.rail-resize'))");
          assert.equal(await focusHandle(), false, 'even explicit focus cannot reach the covered handle');
          await p.key('Escape');
          await until(() => p.evaluate("document.querySelector('#things-backdrop').hidden && !document.querySelector('#rail').inert && !document.querySelector('#main').inert"), tag + ': uncovered');
          assert.equal(await focusHandle(), !mobile, 'only the uncovered desktop handle takes focus');
          if (!mobile) {
            for (const [key, expected] of [['ArrowRight', 296], ['ArrowLeft', 280]]) {
              await p.key(key);
              assert.deepEqual(await p.evaluate("[document.querySelector('#rail').getBoundingClientRect().width, localStorage.getItem('theseus-rail-width')]"), [expected, String(expected)], key + ' resizes and saves');
            }
          }
          await shot(p, tag + '-closed');
        } finally {
          await p.evaluate('window.savedRailPrefs.forEach(([key, value]) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value))');
        }
      });
    });
  }

  await check('rail → and ← move between the outline, the messages and the right rail, each keeping its place; ↑ ↓ ⌘→ ⌘← work in the right rail; Return opens the Reader, whose reply the keys leave alone, and Escape gives the message back', async () => {
    await control({ method: 'navigation_topics', topics: [{ id: 'rail-kbd-p2', title: 'Panes second' }] });
    const p = await open('rail-kbd-panes', '/?topic=t1');
    await settled(p, 'the topic is up');
    await until(() => p.evaluate("document.querySelectorAll('#messages [data-id]').length > 1 && Boolean(document.querySelector('#outline a[data-topic-id=rail-kbd-p2]'))"), 'the messages and the outline are drawn');
    await tabToOutline(p);
    assert.equal(await keyedAt(p), 'topic:t1');
    // → on a topic: into the messages, on the message the light is on.
    await p.key('ArrowRight');
    const first = await keyedAt(p);
    assert.match(first, /^message:/, '→ from the outline goes to the messages');
    assert.equal(await p.evaluate("document.activeElement.closest('[data-id]').classList.contains('lit')"), true, 'the message the keys are on is lit');
    await p.key('ArrowDown');
    const lit = await keyedAt(p);
    assert.ok(lit.startsWith('message:') && lit !== first, '↓ moves to the next message');
    // Plain arrows take up to two stack steps before the next press leaves.
    // Keep proving rail entry from either a standalone card or a stack.
    const leaveFeed = async key => {
      for (let step = 0; step < 3; step++) {
        await p.key(key);
        if (!(await keyedAt(p)).startsWith('message:')) return;
      }
      assert.fail(key + ' did not leave the feed after the stack boundary');
    };
    await leaveFeed('ArrowRight');
    const things = await keyedAt(p);
    assert.match(things, /^things:[a-z]+$/, '→ from the messages goes to the right rail, on a section: ' + things);
    assert.equal(await p.evaluate("Boolean(document.querySelector('#messages .lit'))"), false, 'the rail owns the highlight; the feed remembers its place without a second light');
    const sections = await p.evaluate("[...document.querySelectorAll('#things .things-sec')].filter(d=>d.checkVisibility()).map(d=>d.dataset.key)");
    // ↓ to the next section's header, past what the first holds.
    const rows = await p.evaluate("[...document.querySelectorAll('#things [role=treeitem]')].filter(e=>e.checkVisibility()).length");
    for (let n = 0; n < rows && await keyedAt(p) !== 'things:' + sections[1]; ++n) await p.key('ArrowDown');
    assert.equal(await keyedAt(p), 'things:' + sections[1], '↓ moves through the right rail to the next section');
    const sectionOpen = () => p.evaluate(`document.querySelector('#things .things-sec[data-key=${sections[1]}]').open`);
    const was = await sectionOpen();
    await p.key(was ? 'ArrowLeft' : 'ArrowRight', 4);
    await until(async () => await sectionOpen() === !was, '⌘← ⌘→ fold or open the section');
    await p.key(was ? 'ArrowRight' : 'ArrowLeft', 4);
    await until(async () => await sectionOpen() === was, 'and the other puts it back');
    assert.equal(await keyedAt(p), 'things:' + sections[1], 'the keys stay on the section');
    // ← back: an open section folds first, then the message last lit, then the topic in the outline.
    if (await sectionOpen()) { await p.key('ArrowLeft'); await until(async () => !await sectionOpen(), '← on an open section folds it'); }
    await p.key('ArrowLeft');
    assert.equal(await keyedAt(p), lit, '← from the right rail comes back to the message last lit');
    await leaveFeed('ArrowLeft');
    assert.equal(await keyedAt(p), 'topic:t1', '← from the messages comes back to the topic in the outline');
    assert.equal(await p.evaluate("Boolean(document.querySelector('#messages .lit'))"), false, 'the outline alone owns the highlight');
    // → from a topic not being read goes to the messages being read all the same, and ← comes back to the topic they are in.
    const start = await placeOf(p), topics = (await keyTree(p)).rows;
    for (let n = 0; n < topics.length && await keyedAt(p) !== 'topic:rail-kbd-p2'; ++n) await p.key(topics.indexOf('topic:rail-kbd-p2') > topics.indexOf('topic:t1') ? 'ArrowDown' : 'ArrowUp');
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^message:/, '→ from another topic goes to the messages');
    await leaveFeed('ArrowLeft');
    assert.equal(await keyedAt(p), 'topic:t1', '← comes back to the topic being read');
    // A move in place and back: the right rail keeps its place.
    for (let n = 0; n < topics.length && await keyedAt(p) !== 'topic:rail-kbd-p2'; ++n) await p.key(topics.indexOf('topic:rail-kbd-p2') > topics.indexOf('topic:t1') ? 'ArrowDown' : 'ArrowUp');
    await p.key('Enter');
    await arrived(p, '?topic=rail-kbd-p2', 'Panes second', 'Return opens the other topic in place');
    await settled(p, 'the other topic is up');
    await until(async () => await keyedAt(p) === 'topic:rail-kbd-p2', 'the keys stay on the topic opened');
    for (let n = 0; n < topics.length && await keyedAt(p) !== 'topic:t1'; ++n) await p.key(topics.indexOf('topic:rail-kbd-p2') > topics.indexOf('topic:t1') ? 'ArrowUp' : 'ArrowDown');
    await p.key('Enter');
    await arrived(p, '?topic=t1', null, 'and back');
    await settled(p, 'the topic is up again');
    assert.equal((await placeOf(p)).origin, start.origin, 'in place, with no load');
    await until(async () => await keyedAt(p) === 'topic:t1', 'the keys stay on the topic');
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^message:/, '→ goes to the messages again');
    await leaveFeed('ArrowRight');
    assert.equal(await keyedAt(p), 'things:' + sections[1], 'and → to the right rail, on the section it was on');
    await p.key('ArrowLeft');
    // On a dossier shown as its row, Return edits its title (item 385): the keys go on to a message of their own.
    for (let n = 0; n < 4 && await p.evaluate("Boolean(document.activeElement?.matches?.('.stack-head-card') && document.activeElement.closest('.reply-stack')?.dataset.headOpen === 'false')"); ++n) await p.key('ArrowDown');
    const back = await keyedAt(p);
    // Return on the message opens the Reader; the keys there are the writing's.
    await p.key('Enter');
    await until(() => p.evaluate("document.getElementById('reader').open && document.activeElement?.id === 'writing-body'"), 'Return opens the Reader on the reply');
    await p.send('Input.insertText', { text: 'Keys stay here' });
    const order = await outcomeOrder(p);
    for (const [name, modifiers] of [['ArrowLeft', 0], ['ArrowRight', 0], ['ArrowLeft', 4], ['ArrowRight', 4], ['ArrowUp', 4], ['ArrowDown', 4]]) {
      await p.key(name, modifiers);
      assert.equal(await keyedAt(p), 'writing-body', `${modifiers ? '⌘' : ''}${name} stays in the reply`);
    }
    assert.equal(await p.evaluate("document.getElementById('writing-body').value"), 'Keys stay here', 'the writing is as typed');
    assert.deepEqual(await outcomeOrder(p), order, 'no outcome moved');
    // Cleared, so Escape closes the Reader with nothing kept, and the focus is on the message again.
    await p.evaluate("document.getElementById('writing-body').select()");
    await p.key('Backspace');
    await p.key('Escape');
    await until(() => p.evaluate("!document.getElementById('reader').open"), 'Escape closes the Reader');
    await until(async () => await keyedAt(p) === back, 'the focus is back on the message');
    await p.key('ArrowDown');
    assert.match(await keyedAt(p), /^message:/, '↓ moves on from it');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // Below 1181px the right rail opens over the dimmed page, as a panel on an
  // iPad or a sheet on a phone: the keys never act on what it covers.
  await check('rail at 900 and 390 the keys never act through the right rail open over the page: ← on it closes it and goes to a message in view; with the keys on nothing, ← ↓ and Return touch nothing under it', async () => {
    for (const [width, height] of [[900, 800], [390, 844]]) {
      const p = await page('rail-kbd-over-' + width, null, true, { url: facts.origin + '/?topic=t1', beforeNavigate: async q => {
        await q.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: width < 761 });
      } });
      await until(() => p.evaluate("document.body?.dataset.ready === 'true' && document.querySelectorAll('#messages [data-id]').length > 1 && Boolean(document.getElementById('things-open'))").catch(() => false), width + ': the topic and its messages are up');
      const opened = async () => {
        // The header may have scrolled away with the message the keys went to.
        await p.evaluate("document.getElementById('things-open').scrollIntoView({ block: 'center' })");
        await p.point('#things-open');
        await until(() => p.evaluate("document.documentElement.hasAttribute('data-things-open') && [...document.querySelectorAll('#things .things-sec')].some(d => d.checkVisibility())"), width + ': the right rail opens over the page with a section');
        // It slides in: the keys are pressed once it stands inside the window, its slide over.
        await until(() => p.evaluate("(t=>getComputedStyle(t).transform==='none'&&t.getBoundingClientRect().right<=innerWidth+0.5)(document.getElementById('things'))"), width + ': the right rail has slid into the window');
      };
      // What the keys are on, whether the rail is open, what is lit, and whether the place the keys are on can be seen there:
      // a stack's head shown as one row has no box of its own, only its row standing above it (stack-look.css), so that row is looked at.
      const seen = () => p.evaluate(`(()=>{const at=document.activeElement,card=at?.closest('#messages [data-id]'),row=card?.querySelector(':scope > .stack-head'),
        b=(card&&card.getBoundingClientRect().height===0&&row?row:card)?.getBoundingClientRect();
        const hit=b?document.elementFromPoint(b.left+b.width/2,Math.max(0,Math.min(innerHeight-1,b.top+b.height/2))):null;
        return {open:document.documentElement.hasAttribute('data-things-open'),backdrop:!document.getElementById('things-backdrop').hidden,
          inRail:Boolean(at?.closest('#rail')),visible:card?card.contains(hit):null,lit:document.querySelector('#messages [data-id].lit')?.dataset.id??null,
          reader:Boolean(document.getElementById('reader')?.open)}})()`);
      await opened();
      await p.evaluate("[...document.querySelectorAll('#things .things-sec')].find(d => d.checkVisibility()).querySelector(':scope > summary').focus()");
      assert.match(await keyedAt(p), /^things:[a-z]+$/, width + ': the keys are on a section of the right rail');
      // ← on an open section folds it, the rail still open over the page; ← on the folded section then closes the rail.
      if (await p.evaluate("document.activeElement.parentElement.open")) {
        await p.key('ArrowLeft');
        await until(() => p.evaluate("!document.activeElement.parentElement.open && document.documentElement.hasAttribute('data-things-open')"), width + ': ← folds the open section, and the rail stays open');
      }
      await p.key('ArrowLeft');
      const left = await until(async () => { const now = await seen(); return !now.open && now; }, width + ': ← closes the right rail');
      assert.match(await keyedAt(p), /^message:/, width + ': ← goes to a message');
      assert.deepEqual([left.backdrop, left.visible], [false, true], width + ': the page is no longer dimmed, and nothing covers the message the keys are on');
      // Open again, the keys on nothing (a press on its words): nothing under it moves. An arrow lands in the rail
      // open over the page, the one part not covered, as from nothing anywhere (item 301); Return does nothing.
      await opened();
      for (const key of ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'Enter']) {
        await p.evaluate('document.activeElement?.blur()');
        assert.equal(await keyedAt(p), 'body', width + ': the keys are on nothing');
        const before = await seen();
        await p.key(key);
        const now = await seen();
        assert.deepEqual([now.open, now.inRail, now.lit, now.reader], [true, false, before.lit, false], `${width}: ${key} leaves the page under the right rail as it was`);
        const at = await p.evaluate("(e=>!e||e===document.body?'body':e.closest('#things')?'things':'under it: '+(e.id||e.tagName))(document.activeElement)");
        assert.equal(at, key === 'Enter' ? 'body' : 'things', `${width}: ${key} ${key === 'Enter' ? 'takes the keys nowhere' : 'lands in the right rail open over the page, never under it'}`);
      }
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  await check('rail the arrows move through the outline as a tree: ↑ ↓ Home End, ← to the outcome, ⌘← ⌘→ and ← → fold and open it, and Return opens a topic or a Conversation in place with the keys kept on the row', async () => {
    const p = await open('rail-kbd-tree', '/?topic=t1');
    await settled(p, 'the topic is up');
    assert.deepEqual(await p.evaluate("(()=>{const k=document.getElementById('outline-keys');return [k.querySelector('summary').textContent,[...k.querySelectorAll('dl')].map(l=>[...l.querySelectorAll('dt')].map(d=>d.textContent)),k.querySelector('.ol-keys-part')?.textContent]})()"),
      ['Keys', [['↑ ↓', 'Return', '⌘→ ⌘←', '⇧⌘→ ⇧⌘←', '→ ←', '⌘Return', '⌘↑ ⌘↓', '⌘Z'], ['↑ ↓', '⌘↑ ⌘↓', '→ ←', '⇧⌘↑ ⇧⌘↓', 'x', '⌘Z']], 'In the messages'],
      'the outline lists its keys, then the messages\' keys');
    await tabToOutline(p);
    assert.equal(await keyedAt(p), 'topic:t1');
    assert.equal((await keyTree(p)).ring, 'solid', 'the row the keys are on has a ring');
    const rows = (await keyTree(p)).rows, here = rows.indexOf('topic:t1');
    await p.key('ArrowDown');
    assert.equal(await keyedAt(p), rows[here + 1], '↓ is the next row');
    await p.key('ArrowUp');
    assert.equal(await keyedAt(p), 'topic:t1', '↑ the one before');
    await p.key('End');
    assert.equal(await keyedAt(p), rows.at(-1), 'End is the last row');
    await p.key('Home');
    assert.equal(await keyedAt(p), rows[0], 'Home is the first');
    const name = 'name:w1', expanded = () => p.evaluate("document.querySelector('.ol-outcome[data-workspace-id=w1] .ol-name').getAttribute('aria-expanded')");
    for (let n = 0; n < rows.length && await keyedAt(p) !== 'topic:t1'; ++n) await p.key('ArrowDown');
    // ⌘← on a topic folds its outcome, the keys on the outcome.
    await p.key('ArrowLeft', 4);
    await until(async () => await expanded() === 'false', '⌘← on a topic folds its outcome');
    assert.equal(await keyedAt(p), name, 'and the keys go to the outcome');
    assert.equal((await outline(p)).outcomes.w1.topics.length, 0, 'its topics are folded away');
    await p.key('ArrowRight', 4);
    await until(async () => await expanded() === 'true' && (await outline(p)).outcomes.w1.topics.length > 0, '⌘→ opens it');
    assert.equal(await keyedAt(p), name, 'the keys stay on it');
    await p.key('ArrowLeft');
    await until(async () => await expanded() === 'false', '← on an open outcome folds it');
    await p.key('ArrowRight');
    await until(async () => await expanded() === 'true', '→ on a folded one opens it');
    assert.equal(await keyedAt(p), name);
    await p.key('ArrowDown');
    assert.equal(await keyedAt(p), (await keyTree(p)).rows[(await keyTree(p)).rows.indexOf(name) + 1], '↓ on an open outcome goes to its first row');
    await p.key('ArrowLeft');
    assert.equal(await keyedAt(p), name, '← on a row goes to its outcome');
    // Return on the outcome opens its Conversation in place, the keys kept on it.
    const start = await placeOf(p);
    await p.key('Enter');
    await arrived(p, '?conversation=w1', null, 'Return on the outcome opens its Conversation');
    assert.equal((await placeOf(p)).origin, start.origin, 'in place, with no load');
    await until(async () => await keyedAt(p) === name, 'the keys stay on the outcome');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // Where a press on an outline row leaves the keys (item 462): on the row
  // pressed, as if the keys had gone there. What the focused element wears,
  // and how many things in the two rails wear a ring.
  const pressRing = p => p.evaluate(`(()=>{const e=document.activeElement;
    return {visible:Boolean(e&&e!==document.body&&e.matches(':focus-visible')),ring:e?getComputedStyle(e.matches('.ol-name')?e.parentElement:e).outlineStyle:null,
      rails:document.querySelectorAll('#rail :focus-visible, #things :focus-visible').length}})()`);
  // The row pressed keeps the keys without leaving a ring in either rail.
  const pressedRow = async (p, row, what) => {
    try { await until(async () => await keyedAt(p) === row, what + ': the keys are on the row pressed'); }
    catch (error) { throw Error(`${error.message}: they are on ${await keyedAt(p)}; inert ${await p.evaluate("[...document.querySelectorAll('[inert]')].map(e=>e.id||e.className||e.tagName).join(',')")}; tree ${JSON.stringify(await keyTree(p))}; drawer ${JSON.stringify(await drawer(p))}; page errors ${JSON.stringify(p.errors)}`); }
    assert.deepEqual(await pressRing(p), { visible: false, ring: 'none', rails: 0 }, what + ': the pointer leaves no ring');
  };
  // From the row the keys are on, ↓ (↑ on the last row) goes on to another row of the outline, and the other arrow comes back.
  const stepsFrom = async (p, row, what) => {
    const rows = (await keyTree(p)).rows;
    assert.ok(rows.includes(row) && rows.length > 1, what + `: ${row} is one of the outline's rows: ${rows.join(' ')}`);
    let [away, back] = ['ArrowDown', 'ArrowUp'];
    await p.key(away);
    let next = await keyedAt(p);
    if (next === row) { [away, back] = ['ArrowUp', 'ArrowDown']; await p.key(away); next = await keyedAt(p); }
    assert.ok(next !== row && rows.includes(next), `${what}: ${away === 'ArrowDown' ? '↓' : '↑'} goes on from the row to another of the outline's: ${next}`);
    await p.key(back);
    assert.equal(await keyedAt(p), row, `${what}: and ${back === 'ArrowDown' ? '↓' : '↑'} comes back to it`);
  };

  // Keep the pointer contract independent of older checks for the order
  // of the creation actions and the destination of an outcome's name.
  await check('rail desktop pointer focus stays quiet on current and newly opened rows', async () => {
    const p = await open('rail-pointer-focus', '/?workspace=w1');
    const name = '#outline .ol-outcome[data-workspace-id="w1"] .ol-name';
    const topic = '#outline a[data-topic-id="t1"]';
    await until(() => p.evaluate("document.body?.dataset.ready==='true' && !!document.querySelector('#outline .ol-name[aria-current=page]')"), 'the current outcome is ready');
    await press(p, name);
    await pressedRow(p, 'name:w1', 'the current outcome');
    await p.key('ArrowDown');
    assert.equal(await p.evaluate("document.activeElement.matches('.ol-conversation-control')"), true);
    await p.key('ArrowUp');
    assert.equal(await keyedAt(p), 'name:w1');
    assert.equal((await keyTree(p)).ring, 'solid', 'the keys outline the row');
    await press(p, name);
    await pressedRow(p, 'name:w1', 'a click clears the keyboard ring');
    if (!await p.evaluate(`document.querySelector('${name}').getAttribute('aria-expanded') === 'true'`)) await p.key('ArrowRight');
    await until(() => p.evaluate(`!!document.querySelector('${topic}')?.getClientRects().length`), 'the topic is visible');
    await press(p, topic);
    await until(() => p.evaluate(`document.querySelector('${topic}')?.getAttribute('aria-current') === 'page'`), 'the topic opens');
    await pressedRow(p, 'topic:t1', 'the newly opened topic');
    assert.deepEqual(p.errors, []);
    await p.close();
  });

  await check('rail on desktop a press opens its place in place with the keys kept on the row without a ring: ↑ and ↓ go on from it and → into the page; back lands on the heading with no ring', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-ring-o', title: 'Ring outcome', topic: { id: 'rail-ring-t', title: 'Ring topic' } });
    const p = await open('rail-ring', '/?topic=t1');
    await settled(p, 'the topic is up');
    await until(async () => (await outline(p)).outcomes['rail-ring-o'], 'the outline lists the other outcome');
    const start = await placeOf(p);
    // What the person would see ringed: anything in either rail that matches
    // :focus-visible, and the heading's own outline while it holds the focus.
    const rings = () => p.evaluate(`(()=>{const h=document.getElementById('topic-title');
      return {rails:[...document.querySelectorAll('#rail :focus-visible, #things :focus-visible')].map(e=>e.dataset.topicId??e.className??e.tagName),heading:getComputedStyle(h).outlineStyle}})()`);
    const name = '.ol-outcome[data-workspace-id="rail-ring-o"] .ol-name', topicRow = '#outline a[data-topic-id="rail-ring-t"]';
    // Another outcome's row: its Conversation opens in place, its topics under it, and the keys are on its row.
    await press(p, name);
    assert.equal((await arrived(p, '?conversation=rail-ring-o', null, 'the Conversation opens')).origin, start.origin, 'in place, with no load');
    await pressedRow(p, 'name:rail-ring-o', 'another outcome');
    await until(async () => (await outline(p)).outcomes['rail-ring-o'].topics.some(row => row.id === 'rail-ring-t'), 'its topic shows under it');
    await stepsFrom(p, 'name:rail-ring-o', 'another outcome');
    // → on the open outcome lands on its pencil (item 305); the next goes on into the page reached: its Conversation's messages, or the page itself while it has none.
    await p.key('ArrowRight');
    assert.equal(await keyedAt(p), 'outline:ol-pencil-rail-ring-o', 'another outcome: → lands on its pencil');
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^(message:|main$)/, 'another outcome: the next → goes into the Conversation');
    // A topic: it opens in place, and the keys are on its row, drawn again for the page reached.
    await press(p, topicRow);
    assert.equal((await arrived(p, '?topic=rail-ring-t', 'Ring topic', 'the topic opens')).origin, start.origin, 'in place');
    await settled(p, 'the topic\'s list is in the outline');
    await pressedRow(p, 'topic:rail-ring-t', 'a topic');
    await stepsFrom(p, 'topic:rail-ring-t', 'a topic');
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^message:/, 'a topic: → goes into its messages');
    // The Conversation of the outcome being read, from one of its topics: it opens, its topics fold (item 320), and the keys are on its row.
    await press(p, name);
    await arrived(p, '?conversation=rail-ring-o', null, 'the Conversation opens again');
    await pressedRow(p, 'name:rail-ring-o', 'the Conversation');
    assert.equal((await outline(p)).outcomes['rail-ring-o'].open, false, 'the Conversation: its topics folded');
    await stepsFrom(p, 'name:rail-ring-o', 'the Conversation');
    // → on the folded outcome opens it, as the keys' → does; the next → lands on its pencil (item 305), and the next goes into the page.
    await p.key('ArrowRight');
    await until(async () => (await outline(p)).outcomes['rail-ring-o'].open, 'the Conversation: → opens its topics');
    assert.equal(await keyedAt(p), 'name:rail-ring-o', 'the Conversation: the keys stay on its row');
    await p.key('ArrowRight');
    assert.equal(await keyedAt(p), 'outline:ol-pencil-rail-ring-o', 'the Conversation: the next → lands on its pencil');
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^(message:|main$)/, 'the Conversation: the next → goes into the page');
    // The keys, as before: ← into the outline on the place being read, ↓ to the topic, Return opens it with the keys kept on its row.
    await p.key('ArrowLeft');
    assert.equal(await keyedAt(p), 'name:rail-ring-o', '← goes to the outline, on the Conversation being read');
    await until(async () => (await outline(p)).outcomes['rail-ring-o'].topics.some(row => row.id === 'rail-ring-t'), 'its topic shows under it');
    const returnTo = async what => {
      await until(async () => (await keyTree(p)).rows.includes('topic:rail-ring-t'), what + ': its topic is drawn under it');
      await settled(p, what + ': the outline\'s reads have landed');
      const before = await keyTree(p);
      await p.key('ArrowDown');
      // Between an open outcome and its first topic is its pencil (item 305).
      assert.equal(await keyedAt(p), 'outline:ol-pencil-rail-ring-o', `${what}: ↓ from the outcome is its pencil; the tree before ${JSON.stringify(before)}, after ${JSON.stringify(await keyTree(p))}`);
      await p.key('ArrowDown');
      const at = await keyedAt(p);
      assert.equal(at, 'topic:rail-ring-t', `${what}: ↓ goes to the topic; the tree before ${JSON.stringify(before)}, after ${JSON.stringify(await keyTree(p))}`);
      await p.key('Enter');
      await arrived(p, '?topic=rail-ring-t', 'Ring topic', what);
      await settled(p, 'the topic is up again');
      await until(async () => await keyedAt(p) === 'topic:rail-ring-t', 'the keys stay on the topic\'s row');
      assert.equal((await keyTree(p)).ring, 'solid', 'with its ring');
    };
    await returnTo('Return on the topic opens it');
    // Return on the outcome's row: its Conversation, the keys kept on its row.
    // Between an open outcome and its first topic is its pencil (item 305).
    await p.key('ArrowUp');
    assert.equal(await keyedAt(p), 'outline:ol-pencil-rail-ring-o', '↑ from the first topic is the outcome\'s pencil');
    await p.key('ArrowUp');
    assert.equal(await keyedAt(p), 'name:rail-ring-o');
    await p.key('Enter');
    await arrived(p, '?conversation=rail-ring-o', null, 'Return on the outcome opens its Conversation');
    await settled(p, 'the Conversation is up');
    await until(async () => await keyedAt(p) === 'name:rail-ring-o', 'the keys stay on the outcome\'s row');
    await returnTo('Return on the topic opens it again');
    assert.equal((await placeOf(p)).origin, start.origin, 'every move in place');
    // Back lands as a load does: the focus leaves the rail for the heading of the page reached, which wears no ring.
    await p.evaluate('history.back()');
    await arrived(p, '?conversation=rail-ring-o', null, 'back to the Conversation');
    assert.equal(await keyedAt(p), 'topic-title', 'back puts the focus on the heading, not the row the keys were on');
    assert.deepEqual(await rings(), { rails: [], heading: 'none' }, 'and nothing wears a ring');
    // A key that moves nothing (Escape) then rings nothing.
    await p.key('Escape');
    assert.deepEqual([await keyedAt(p), await rings()], ['topic-title', { rails: [], heading: 'none' }], 'after a key, still no ring in the rails or on the heading');
    // ← from the heading takes the keys into the outline, on the place being read, with its ring.
    await p.key('ArrowLeft');
    assert.equal(await keyedAt(p), 'name:rail-ring-o', '← from the heading goes to the outline, on the Conversation\'s row');
    assert.equal((await keyTree(p)).ring, 'solid', 'which wears the keys\' ring');
    // Forward lands the same way; ↓ from the heading then lights a message, as on a fresh page, and rings nothing in the rails.
    await p.evaluate('history.forward()');
    await arrived(p, '?topic=rail-ring-t', 'Ring topic', 'forward to the topic');
    assert.equal(await keyedAt(p), 'topic-title', 'forward puts the focus on the heading');
    await settled(p, 'the topic is up once more');
    await p.key('ArrowDown');
    assert.match(await keyedAt(p), /^message:/, '↓ from the heading lights a message, as on a fresh page');
    assert.deepEqual((await rings()).rails, [], 'and rings nothing in the rails');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // Keep the phone drawer's focus check independent of desktop navigation.
  await check('rail a press on an outline row opens its place in place with the keys kept on the row at 390', async () => {
    const outcome = 'rail-ring-phone-o', topic = 'rail-ring-phone-t';
    await control({ method: 'light_outcome', outcome, title: 'Phone ring outcome', topic: { id: topic, title: 'Phone ring topic' } });
    const chevron = `.ol-outcome[data-workspace-id="${outcome}"] .ol-disclosure`;
    const topicRow = `#outline a[data-topic-id="${topic}"]`;
    const phone = await open('rail-ring-phone', '/?topic=t1', 'phone');
    await until(() => phone.evaluate("document.body?.dataset.ready==='true'"), 'the topic is up at 390');
    await until(async () => (await outline(phone)).outcomes[outcome], 'the drawer lists the other outcome');
    await tap(phone, '#rail-open');
    await until(async () => (await drawer(phone)).open, '"☰ Outcomes" opens the drawer');
    await phone.evaluate(`document.querySelector('${chevron}').scrollIntoView({block:'center'})`);
    await tap(phone, chevron);
    await until(async () => (await outline(phone)).outcomes[outcome].open, 'the chevron expands the outcome');
    assert.equal((await drawer(phone)).open, true, 'item 654: expansion keeps the drawer open');
    assert.equal(await phone.evaluate('location.search'), '?topic=t1', 'item 654: expansion keeps the current page');
    await until(() => phone.evaluate(`Boolean(document.querySelector('${topicRow}')?.getClientRects().length)`), 'the topic row is drawn');
    await tap(phone, topicRow);
    await arrived(phone, '?topic=' + topic, 'Phone ring topic', 'the tapped topic opens');
    assert.equal((await drawer(phone)).open, false, 'the drawer is closed');
    assert.equal(await keyedAt(phone), 'topic-title', 'the focus is on the Conversation\'s heading');
    await tap(phone, '#rail-open');
    await until(async () => (await drawer(phone)).open, '"☰ Outcomes" opens the drawer again');
    await pressedRow(phone, 'topic:' + topic, 'at 390, the drawer opened again');
    await shot(phone, 'rail-pressed-row-drawer');
    assert.deepEqual(phone.errors, []); await phone.close();
  });

  // Item 462: the focus a pressed row keeps, at each width the page is drawn for, light and dark.
  await check('rail the row a press selects keeps focus without a ring at 320, 375, 390 and 1280, light and dark: on a laptop the row clicked, on a phone the drawer opened again on the row tapped, whole and with no sideways scroll', async () => {
    await control({ method: 'navigation_topics', topics: [{ id: 'rail-width-t', title: 'Width topic' }] });
    const row = '#outline a[data-topic-id="rail-width-t"]';
    const fits = p => p.evaluate(`(()=>{const r=document.activeElement.getBoundingClientRect();
      return {whole:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight,sideways:document.documentElement.scrollWidth>innerWidth}})()`);
    for (const size of ['w320', 'w375', 'phone', 'laptop']) for (const theme of ['light', 'dark']) {
      const what = `${SIZES[size].width} ${theme}`, p = await open(`rail-ring-${size}-${theme}`, '/?topic=t1', size, theme);
      if (size === 'laptop') {
        await settled(p, what + ': the topic is up');
        await until(() => p.evaluate(`Boolean(document.querySelector('${row}')?.getClientRects().length)`), what + ': the outline lists the other topic');
        await press(p, row);
        await arrived(p, '?topic=rail-width-t', 'Width topic', what + ': the topic clicked opens');
      } else {
        await until(() => p.evaluate("document.body?.dataset.ready==='true' && Boolean(document.querySelector('#outline #topic-navigation'))").catch(() => false), what + ': the topic is up');
        await tap(p, '#rail-open');
        await until(async () => (await drawer(p)).open, what + ': "☰ Outcomes" opens the drawer');
        await p.evaluate(`document.querySelector('${row}').scrollIntoView({block:'center'})`);
        await tap(p, row);
        await arrived(p, '?topic=rail-width-t', 'Width topic', what + ': the topic tapped opens');
        await until(async () => !(await drawer(p)).open, what + ': the drawer closes');
        await until(async () => await keyedAt(p) === 'topic-title', what + ': the focus is on the page\'s heading, not on a row the closed drawer hides');
        // The drawer opens again once the page reached is up: while the move holds the outline inert, nothing in it takes the focus.
        await until(() => p.evaluate("document.body?.dataset.ready==='true' && !document.documentElement.hasAttribute('data-rails-reading') && !document.querySelector('#outline')?.closest('[inert]')"), what + ': the page reached is up, the outline no longer inert');
        await tap(p, '#rail-open');
        await until(async () => (await drawer(p)).open, what + ': "☰ Outcomes" opens the drawer again');
      }
      await pressedRow(p, 'topic:rail-width-t', what);
      assert.deepEqual(await fits(p), { whole: true, sideways: false }, what + ': the focused row is whole in view, with no sideways scroll');
      await shot(p, `rail-pressed-row-${SIZES[size].width}-${theme}`);
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  await check('rail a press on a right-rail row that moves in place puts the focus on the page reached, with no ring, so Space rings nothing; Return on the row keeps the keys on it, with its ring', async () => {
    // A piece being built on another topic of w1: the Conversation's right rail lists it under Pipeline, Now.
    const pipeline = (operation, kind, target, args) => control({ method: 'pipeline', kind, operation_id: 'rail-things-press-' + operation, target, args });
    await pieceTopic(control, facts, 'rv-pipe-t', 'Piece topic');
    await pipeline('on', 'pipeline.configure', { workspace_id: 'w1' }, { enabled: true });
    try {
      await pipeline('stages', 'pipeline.stages_set', { workspace_id: 'w1' }, { stages: [{ stage_id: 'build', name: 'Build' }] });
      const { result: { number } } = await pipeline('item', 'pipeline.item_add', { workspace_id: 'w1' }, { title: 'Piece on its topic', section: 'now', size: 'small', sources: [{ note: 'the check' }] });
      await pipeline('start', 'pipeline.piece_start', { workspace_id: 'w1' }, { numbers: [number], topic_id: 'rv-pipe-t', stage_id: 'build' });
      const row = '#things [data-key=pipeline] a.row[href="?topic=rv-pipe-t"]', name = 'things:pipeline:?topic=rv-pipe-t';
      const p = await open('rail-things-press', '/?conversation=w1');
      await settled(p, 'the Conversation is up');
      await until(() => p.evaluate(`Boolean(document.querySelector('${row}')?.checkVisibility())`), 'the right rail lists the piece under Now');
      const start = await placeOf(p);
      // What the person would see ringed: anything in either rail that matches :focus-visible, and the heading's own outline.
      const rings = () => p.evaluate(`(()=>{const h=document.getElementById('topic-title');
        return {rails:[...document.querySelectorAll('#rail :focus-visible, #things :focus-visible')].map(e=>e.dataset.href??e.getAttribute('href')??e.dataset.topicId??e.className??e.tagName),heading:getComputedStyle(h).outlineStyle}})()`);
      // The mouse: the piece's topic opens in place, the focus on its heading; Space, a key that scrolls, then rings nothing.
      await p.evaluate(`document.querySelector('${row}').scrollIntoView({block:'center'})`);
      await p.point(row);
      assert.equal((await arrived(p, '?topic=rv-pipe-t', 'Piece topic', 'the piece\'s topic opens')).origin, start.origin, 'in place, with no load');
      // Once both rails have drawn the topic, so a rail that took the focus back would have done so.
      await settled(p, 'the topic is up');
      assert.equal(await keyedAt(p), 'topic-title', 'the focus is on the topic\'s heading, not the row pressed');
      assert.deepEqual(await rings(), { rails: [], heading: 'none' }, 'nothing wears a ring');
      await p.key(' ');
      assert.equal(await keyedAt(p), 'topic-title', 'Space leaves the focus on the heading');
      assert.deepEqual(await rings(), { rails: [], heading: 'none' }, 'after Space, still no ring in the rails or on the heading');
      // Back to the Conversation; → from its heading goes to the right rail, Home and ↓ reach the row.
      await p.evaluate('history.back()');
      await arrived(p, '?conversation=w1', null, 'back to the Conversation');
      await settled(p, 'the Conversation is up again');
      await until(() => p.evaluate(`Boolean(document.querySelector('${row}')?.checkVisibility())`), 'the row is listed again');
      await p.key('ArrowRight');
      assert.match(await keyedAt(p), /^things:/, '→ from the heading goes to the right rail');
      await p.key('Home');
      const rows = await p.evaluate("[...document.querySelectorAll('#things [role=treeitem]')].filter(e=>e.checkVisibility()).length");
      for (let n = 0; n < rows && await keyedAt(p) !== name; ++n) await p.key('ArrowDown');
      assert.equal(await keyedAt(p), name, '↓ reaches the piece\'s row');
      // Return: the topic opens in place, and the keys stay on the row, with its ring.
      await p.key('Enter');
      await arrived(p, '?topic=rv-pipe-t', 'Piece topic', 'Return on the row opens the topic');
      await settled(p, 'the topic is up');
      await until(async () => await keyedAt(p) === name, 'the keys stay on the row');
      assert.deepEqual(await rings(), { rails: ['?topic=rv-pipe-t'], heading: 'none' }, 'the row wears the keys\' ring, and nothing else does');
      assert.equal((await placeOf(p)).origin, start.origin, 'every move in place');
      assert.deepEqual(p.errors, []); await p.close();
    } finally {
      await pipeline('off', 'pipeline.configure', { workspace_id: 'w1' }, { enabled: false });
    }
  });

  // A row drawn again takes the focus back wearing the ring the row that went
  // wore, and no other (key-tree.mjs): the outline's pressed row is ringed
  // (above), and a mouse press in the right rail rings nothing, before or after.
  await check('rail a mouse press in the right rail rings nothing, nor once its section draws again: Unstar on one of two starred messages leaves no ring on the Unstar drawn after it', async () => {
    await control({ method: 'navigation_topics', topics: [{ id: 'rail-unstar-t', title: 'Unstar topic' }] });
    const starred = [];
    for (const n of [1, 2]) {
      const id = (await control({ method: 'agent_message', operation_id: 'rail-unstar-' + n, topic_id: 'rail-unstar-t', whole_topic: true, sender: 'person', body: `Unstar message ${n}.` })).result.message_id;
      starred.push(id);
      await control({ method: 'stack_act', sender: facts.actor, kind: 'message.star', message_id: id, operation_id: 'rail-unstar-star-' + n, args: { starred: true } });
    }
    // The stars are this case's own: whatever state they are left in, both come off before it ends, so no later
    // case finds a Starred section above the right rail's others (the Home case lands on the first section).
    try {
      const p = await open('rail-unstar', '/?topic=rail-unstar-t', 'laptop', 'dark');
      await settled(p, 'the topic is up');
      const unstar = '#things .things-sec[data-key=starred] .things-unstar';
      const count = () => p.evaluate(`[...document.querySelectorAll('${unstar}')].filter(e=>e.checkVisibility()).length`);
      await until(async () => await count() === 2, 'the right rail lists both stars, each with its Unstar');
      // Where the focus is, whether it wears a ring, and how many things in the rails do.
      const seen = () => p.evaluate(`(()=>{const e=document.activeElement;
        return {unstar:Boolean(e?.matches?.('${unstar}')),visible:Boolean(e&&e!==document.body&&e.matches(':focus-visible')),rails:document.querySelectorAll('#rail :focus-visible, #things :focus-visible').length}})()`);
      await p.evaluate(`document.querySelector('${unstar}').scrollIntoView({block:'center'})`);
      await p.point(unstar);
      // The section draws again with the one star left; the tree puts back, in the same task, any focus that went with the first Unstar.
      await until(async () => await count() === 1, 'Unstar takes the first star off, and the section draws again');
      const after = await seen();
      // Chrome focuses the button pressed, and the tree hands that focus to the Unstar left; WebKit gives a pressed button no focus.
      assert.deepEqual({ visible: after.visible, rails: after.rails }, { visible: false, rails: 0 }, `after a mouse Unstar nothing in the rails wears a ring: ${JSON.stringify(after)}`);
      await shot(p, 'rail-unstar-no-ring-1280-dark');
      // The keys still ring: Tab and Shift-Tab come back to an Unstar wearing its ring, so the check above is no rail that rings nothing at all.
      if (after.unstar) {
        await p.key('Tab'); await p.key('Tab', 8);
        assert.deepEqual(await seen(), { unstar: true, visible: true, rails: 1 }, 'the keys bring the ring back to the Unstar');
      }
      assert.deepEqual(p.errors, []); await p.close();
    } finally {
      for (const [n, id] of starred.entries()) await control({ method: 'stack_act', sender: facts.actor, kind: 'message.star', message_id: id, operation_id: 'rail-unstar-unstar-' + (n + 1), args: { starred: false } });
    }
  });

  // The phone's drawer opens on the row a tap chose only while that tap is the
  // person's last choice: a move begun elsewhere (back, forward, a link in the
  // page) opens it on the place being read, with no ring, as a fresh page has it.
  await check('rail at 390 the drawer opens on the place being read, with no ring, after a move the outline did not begin: back, forward and a link in the page; a tap on a row there chooses it again without a ring', async () => {
    await control({ method: 'navigation_topics', topics: [{ id: 'rail-back-a', title: 'Back topic A' }] });
    await control({ method: 'agent_message', operation_id: 'rail-back-link', topic_id: 'rail-back-a', whole_topic: true, sender: 'person', body: `Back to ${facts.origin}/?topic=t1 from here.` });
    const p = await open('rail-back-phone', '/?topic=t1', 'phone');
    // Up at 390, the outline no longer inert: the right rail reads nothing there until it is opened.
    const up = what => until(() => p.evaluate("document.body?.dataset.ready==='true' && !document.documentElement.hasAttribute('data-rails-reading') && Boolean(document.querySelector('#outline #topic-navigation')) && !document.querySelector('#outline')?.closest('[inert]')").catch(() => false), what);
    await up('the topic is up at 390');
    const row = '#outline a[data-topic-id="rail-back-a"]';
    await until(() => p.evaluate(`Boolean(document.querySelector('${row}'))`), 'the outline lists topic A');
    const openDrawer = async what => { await tap(p, '#rail-open'); await until(async () => (await drawer(p)).open, what + ': "☰ Outcomes" opens the drawer'); };
    const closeDrawer = async what => { await p.key('Escape'); await until(async () => !(await drawer(p)).open, what + ': Escape closes the drawer'); };
    const tapRow = async (selector, search, title, what) => {
      await p.evaluate(`document.querySelector('${selector}').scrollIntoView({block:'center'})`);
      await tap(p, selector);
      await arrived(p, search, title, what);
      await until(async () => !(await drawer(p)).open, what + ': the drawer closes');
      await up(what + ': the page reached is up');
    };
    // The drawer opened on the row of the topic being read, which wears no ring, and nothing else in the rails does.
    const onReading = async (topic, what) => {
      const at = await keyedAt(p), ring = await pressRing(p), current = await p.evaluate("document.activeElement?.getAttribute('aria-current')");
      assert.deepEqual({ at, current, visible: ring.visible, rails: ring.rails }, { at: 'topic:' + topic, current: 'page', visible: false, rails: 0 }, `${what}: the drawer opens on the topic being read, with no ring`);
    };
    // A tap chooses topic A; back, and the drawer opens on t1, the page being read.
    await openDrawer('first');
    await tapRow(row, '?topic=rail-back-a', 'Back topic A', 'a tap on topic A');
    await p.evaluate('history.back()');
    await arrived(p, '?topic=t1', null, 'back to t1');
    await up('t1 is up again');
    await openDrawer('after back');
    await onReading('t1', 'after back');
    await shot(p, 'rail-drawer-after-back-390-light');
    await closeDrawer('after back');
    // Forward, to topic A again: the drawer opens on its row, the page being read, with no ring, since no tap chose it this time.
    await p.evaluate('history.forward()');
    await arrived(p, '?topic=rail-back-a', 'Back topic A', 'forward to topic A');
    await up('topic A is up again');
    await openDrawer('after forward');
    await onReading('rail-back-a', 'after forward');
    await closeDrawer('after forward');
    // A link in the page, back to t1.
    const link = '#messages a.words-link[href$="topic=t1"]';
    await until(() => p.evaluate(`Boolean(document.querySelector('${link}')?.checkVisibility())`), 'topic A\'s message links to t1');
    await tapRow(link, '?topic=t1', null, 'a tap on the link to t1');
    await openDrawer('after a link in the page');
    await onReading('t1', 'after a link in the page');
    // A tap on a row in the drawer is the person's choice again: opened again, the drawer is on it without a ring.
    await tapRow(row, '?topic=rail-back-a', 'Back topic A', 'a tap on topic A again');
    await openDrawer('after a tap again');
    await pressedRow(p, 'topic:rail-back-a', 'after a tap again');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // The Reader gives the focus back wearing the ring its opener wore as that
  // opening found it: one the keys opened, and then the mouse, from the same
  // message, after the focus had gone elsewhere, so the press rang nothing.
  await check('rail the Reader gives its opener back ringed only as this opening found it: opened by the keys, Escape rings the message; the focus gone elsewhere, opened then by the mouse from the same message and closed with the mouse, nothing is ringed', async () => {
    const p = await open('rail-reader-ring', '/?topic=t1');
    await settled(p, 'the topic is up');
    await until(() => p.evaluate("document.querySelectorAll('#messages [data-id]').length > 1"), 'the messages are drawn');
    await tabToOutline(p);
    await p.key('ArrowRight');
    // On a dossier shown as its row, Return edits its title (item 385): the keys go on to a message of their own.
    for (let n = 0; n < 4 && await p.evaluate("Boolean(document.activeElement?.matches?.('.stack-head-card') && document.activeElement.closest('.reply-stack')?.dataset.headOpen === 'false')"); ++n) await p.key('ArrowDown');
    const message = await keyedAt(p);
    assert.match(message, /^message:/, '→ from the outline goes to a message');
    const focusVisible = () => p.evaluate("Boolean(document.activeElement&&document.activeElement!==document.body&&document.activeElement.matches(':focus-visible'))");
    const readerOpen = () => p.evaluate("document.getElementById('reader').open");
    // The keys: Return opens the Reader, Escape closes it, and the message has the focus back with its ring.
    await p.key('Enter');
    await until(readerOpen, 'Return opens the Reader');
    await p.key('Escape');
    await until(async () => !await readerOpen(), 'Escape closes the Reader');
    await until(async () => await keyedAt(p) === message, 'the keys are back on the message');
    assert.equal(await focusVisible(), true, 'opened and closed by the keys, the message wears their ring');
    // The mouse: the focus goes elsewhere (a press on the page's heading), then a
    // press on the same message opens the Reader, and ✕ pressed closes it.
    const opener = await p.evaluate(`(()=>{const e=document.activeElement;e.dataset.ringProbe='opener';return e.tagName})()`);
    assert.ok(opener, 'the message the keys are on is marked to press');
    await p.point('#topic-title');
    await until(async () => await keyedAt(p) !== message, 'a press on the heading takes the focus off the message');
    await p.point('[data-ring-probe=opener]');
    await until(readerOpen, 'a press on the message opens the Reader');
    await p.point('#reader-close');
    await until(async () => !await readerOpen(), '✕ closes the Reader');
    await until(async () => await keyedAt(p) === message, 'the focus is back on the message');
    assert.equal(await focusVisible(), false, 'opened and closed by the mouse, the message wears no ring, whatever the keys\' opening wore');
    assert.deepEqual(await p.evaluate("document.querySelectorAll(':focus-visible').length"), 0, 'and nothing else does');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // ---- Keyboard polish (items 288-292) ----
  // What the person would see ringed in the rails, by keyedAt's names for the
  // rails' rows, and whether the focused element wears a ring itself.
  const railRings = p => p.evaluate(`[...document.querySelectorAll('#rail :focus-visible, #things :focus-visible')].map(e=>e.dataset.href??e.getAttribute('href')??e.dataset.topicId??e.className??e.tagName)`);
  const ringed = p => p.evaluate('getComputedStyle(document.activeElement).outlineStyle');

  await check('rail → on a folded outcome opens it, the next → lands on its pencil with a ring, and the next goes into the messages; Return on the pencil opens the New topic line; ↑ from the first outcome lands on the Outcomes pencil, where Return opens the New outcome line', async () => {
    const p = await open('rail-open-right', '/?topic=t1');
    await settled(p, 'the topic is up');
    await keysTo(p, 'name:w1');
    const expanded = () => p.evaluate("document.querySelector('.ol-outcome[data-workspace-id=w1] .ol-name').getAttribute('aria-expanded')");
    // What has the keys, with its ring and how much of it shows.
    const keyed = () => p.evaluate(`(()=>{const e=document.activeElement;return {id:e.id,ring:getComputedStyle(e).outlineStyle,shown:Number(getComputedStyle(e).opacity)}})()`);
    // The keys on an outcome's name show its pencil, and no other's.
    const shownPencils = () => p.evaluate(`[...document.querySelectorAll('#outline .ol-pencil')].filter(e=>e.getClientRects().length&&Number(getComputedStyle(e).opacity)>0).map(e=>e.id)`);
    await p.point('#topic-title', 'move');
    assert.deepEqual(await shownPencils(), ['ol-pencil-w1'], 'the keys on the outcome\'s name show its pencil, and only its');
    // ← folds it; → opens it and shows its topics, the keys kept on it.
    await p.key('ArrowLeft');
    await until(async () => await expanded() === 'false', '← folds the open outcome');
    // Folded, its pencil is no row of the tree, and says it is none, though the keys on the name still show it.
    assert.deepEqual([(await keyTree(p)).rows.includes('outline:ol-pencil-w1'), await p.evaluate("document.getElementById('ol-pencil-w1').getAttribute('role')"), await shownPencils()],
      [false, null, ['ol-pencil-w1']], 'folded, the outcome\'s pencil is no row of the tree and says it is none; the keys on its name still show it');
    await p.key('ArrowRight');
    await until(async () => await expanded() === 'true' && (await outline(p)).outcomes.w1.topics.length > 0, '→ on the folded outcome opens it and shows its topics');
    assert.equal(await keyedAt(p), 'name:w1', 'and the keys stay on it, not in the messages');
    // The next → lands on its pencil, which shows with a ring; the outcome stays open.
    await p.key('ArrowRight');
    assert.deepEqual(await keyed(), { id: 'ol-pencil-w1', ring: 'solid', shown: 1 }, 'the next → lands on its pencil, shown and ringed');
    assert.equal(await expanded(), 'true', 'and leaves the outcome open');
    // Return on the pencil opens the New topic line under the outcome, the cursor in it; Escape gives the pencil back.
    await p.key('Enter');
    await until(() => p.evaluate("document.activeElement?.id==='ol-new-topic-w1'"), 'Return on the pencil opens the New topic line, the cursor in it');
    assert.equal(await placeOf(p).then(at => at.search), '?topic=t1', 'and the page stays where it was');
    await p.key('Escape');
    await until(() => p.evaluate("!document.getElementById('ol-new-topic-w1') && document.activeElement?.id==='ol-pencil-w1'"), 'Escape closes the line and gives the pencil the keys');
    // The next → goes on into the messages; ← comes back to the topic being read.
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^message:/, 'the next → goes into the messages');
    assert.equal(await expanded(), 'true', 'and leaves the outcome open');
    await p.key('ArrowLeft');
    assert.equal(await keyedAt(p), 'topic:t1', '← from the messages comes back to the topic being read');
    // ↑ from the first outcome lands on the Outcomes heading's pencil, shown and ringed; ↓ goes back.
    const first = (await outcomeOrder(p))[0];
    for (let n = 0; n < 40 && await keyedAt(p) !== 'name:' + first; ++n) await p.key('ArrowUp');
    assert.equal(await keyedAt(p), 'name:' + first, '↑ reaches the first outcome');
    await p.key('ArrowUp');
    assert.deepEqual(await keyed(), { id: 'outline-new-outcome', ring: 'solid', shown: 1 }, '↑ from the first outcome lands on the Outcomes pencil, shown and ringed');
    assert.deepEqual((await keyTree(p)).rows[0], 'outline:outline-new-outcome', 'the first row of the outline\'s tree');
    await p.key('ArrowDown');
    assert.equal(await keyedAt(p), 'name:' + first, '↓ goes back to the first outcome');
    await p.key('ArrowUp');
    // Return there opens the New outcome line under the heading, the cursor in it.
    await p.key('Enter');
    await until(() => p.evaluate("document.activeElement?.id==='outline-new-outcome-title'"), 'Return on the Outcomes pencil opens the New outcome line, the cursor in it');
    assert.equal(await p.evaluate("document.getElementById('outline-new-outcome').getAttribute('aria-expanded')"), 'true');
    await p.key('Escape');
    await until(() => p.evaluate("!document.getElementById('outline-new-outcome-title') && document.activeElement?.id==='outline-new-outcome'"), 'Escape closes it and gives the pencil the keys');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail on a laptop each pencil is quiet until the pointer is on its row or heading: then it shows, and a press opens the New topic line under the row, opening and folding nothing, and Return starts the topic in that outcome; no + New topic row is left, and the outcome page keeps its own New topic, light and dark', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-pencil', title: 'Pencil outcome', topic: { id: 'rail-pencil-t', title: 'Pencil topic' } });
    const titles = Object.fromEntries((await view('workspaces', { limit: 100 })).items.map(item => [item.id, item.title]));
    const showing = drawn => [...(drawn.heading.shown ? ['heading'] : []), ...Object.entries(drawn.outcomes).filter(([, pen]) => pen.shown).map(([id]) => id)];
    const hover = async selector => { await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`); await p.point(selector, 'move'); };
    const opened = () => p.evaluate(`({search:location.search,open:[...document.querySelectorAll('#outline .ol-outcome')].filter(li=>li.hasAttribute('data-open')).map(li=>li.dataset.workspaceId)})`);
    const lineUnder = id => p.evaluate(`(()=>{const l=document.getElementById('ol-new-topic-${id}');return Boolean(l)&&document.activeElement===l&&document.querySelector('.ol-outcome[data-workspace-id="${id}"] .ol-row').nextElementSibling===l.closest('.one-line')})()`);
    let p;
    for (const theme of ['light', 'dark']) {
      p = await open('rail-pencil-' + theme, '/?topic=t1', 'laptop', theme);
      await settled(p, theme + ': the topic is up');
      await until(() => p.evaluate("Boolean(document.querySelector('#outline .ol-outcome[data-workspace-id=rail-pencil]'))"), theme + ': the outline lists the second outcome');
      // The pointer off the outline and the keys in none of it: no pencil shows, though each is there, 44px, and named.
      await p.point('#topic-title', 'move');
      let drawn = await pencils(p);
      assert.ok(drawn.heading && drawn.outcomes.w1 && drawn.outcomes['rail-pencil'], theme + ': the heading and each outcome have a pencil: ' + JSON.stringify(drawn));
      assert.deepEqual(showing(drawn), [], theme + ': with the pointer off the outline and the keys elsewhere, no pencil shows: ' + JSON.stringify(drawn));
      assert.deepEqual([drawn.plusRows, drawn.pageButton], [0, false], theme + ': no + New topic row is left in the outline, nor the page\'s own New topic');
      for (const [id, pen] of [['heading', drawn.heading], ...Object.entries(drawn.outcomes)]) {
        assert.deepEqual([pen.width >= 44, pen.height >= 44, pen.glyph, pen.inRail], [true, true, true, true], `${theme}: ${id}'s pencil is 44px, New message's glyph, in the rail: ${JSON.stringify(pen)}`);
        if (id !== 'heading') assert.deepEqual([pen.besideName, pen.label, pen.tip], [true, `New topic in ${titles[id]}`, null], `${theme}: ${id}'s pencil sits beside its name, with its accessible name: ${JSON.stringify(pen)}`);
      }
      assert.deepEqual([drawn.heading.label, drawn.heading.tip], ['New outcome', null], theme + ': the heading\'s pencil is New outcome');
      assert.equal((await keyTree(p)).stops, 1, theme + ': the pencils, a folded outcome\'s too, leave the outline one Tab stop');
      // The pointer on a folded outcome's row shows its pencil, and only its; on the heading, the heading's.
      await hover('.ol-outcome[data-workspace-id="rail-pencil"] .ol-name');
      assert.deepEqual(showing(await pencils(p)), ['rail-pencil'], theme + ': the pointer on a folded outcome shows its pencil, and only its');
      await shot(p, 'rail-pencil-hover-' + theme);
      await hover('#outline-heading');
      assert.deepEqual(showing(await pencils(p)), ['heading'], theme + ': the pointer on the heading shows its pencil, and only its');
      await shot(p, 'rail-pencil-heading-' + theme);
      // A press on the open outcome's pencil opens its line under its row; it stays open, and a second press closes the line.
      const before = await opened();
      assert.deepEqual(before, { search: '?topic=t1', open: ['w1'] }, theme + ': only the outcome being read is open');
      await press(p, '#ol-pencil-w1');
      await until(() => lineUnder('w1'), theme + ': a press on the open outcome\'s pencil opens its New topic line under its row, focused');
      assert.deepEqual(await opened(), before, theme + ': and folds nothing');
      await press(p, '#ol-pencil-w1');
      await until(() => p.evaluate("!document.getElementById('ol-new-topic-w1')"), theme + ': a second press closes the line');
      assert.deepEqual(await opened(), before, theme + ': and still folds nothing');
      // A press on a folded outcome's pencil opens its line under its row; it stays folded and the page stays.
      await press(p, '#ol-pencil-rail-pencil');
      await until(() => lineUnder('rail-pencil'), theme + ': a press on the folded outcome\'s pencil opens its New topic line under its row, focused');
      assert.deepEqual(await opened(), before, theme + ': and opens nothing');
      // With the pointer gone, the pencil shows while its line is open.
      await p.point('#topic-title', 'move');
      drawn = await pencils(p);
      assert.deepEqual([showing(drawn), drawn.outcomes['rail-pencil'].expanded], [['rail-pencil'], 'true'], theme + ': the pencil whose line is open shows, and only it');
      await shot(p, 'rail-pencil-line-' + theme);
      // Return starts the topic in that outcome, in place.
      const title = 'Started from the pencil ' + theme;
      await p.send('Input.insertText', { text: title }); await p.key('Enter');
      const at = await until(async () => { const now = await placeOf(p).catch(() => null); return now?.ready && now.title === title && now; }, theme + ': the new topic opens');
      assert.equal((await view('topic', { topic_id: new URLSearchParams(at.search).get('topic') })).topic.workspace_id, 'rail-pencil', theme + ': in the outcome whose pencil was pressed');
      assert.deepEqual(p.errors, []); await p.close();
    }
    // The outcome's own page keeps its own New topic.
    p = await open('rail-pencil-outcome-page', '/?workspace=w1');
    await until(() => p.evaluate('document.body.dataset.ready==="true" && !document.getElementById("new-topic").disabled && document.getElementById("new-topic").getClientRects().length > 0'), 'the outcome page shows its own New topic');
    assert.equal(await p.evaluate('document.getElementById("new-topic").textContent'), 'New topic');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail ↑ from the top message reaches the buttons at the top of the feed, with a ring: ← and → move along them and on to the outline and the right rail, ↓ comes back, Return presses one', async () => {
    // A check before this one leaves t1 Ready for review, which puts ✅ Done
    // among the header's buttons; this one walks a plainly Active topic's two.
    await control({ method: 'topic_state', operation_id: 'rail-header-keys-active', topic_id: 't1', args: { state: 'active', note: '' } });
    const p = await open('rail-header-keys', '/?topic=t1');
    await settled(p, 'the topic is up');
    await until(() => p.evaluate("document.querySelectorAll('#messages [data-id]').length > 1"), 'the messages are drawn');
    const titleActions = await p.evaluate(`[...document.querySelectorAll('#main > .topic-header .title-row button')]
      .filter(button => !button.hidden && ['new-message', 'topic-menu'].includes(button.id)).map(button => button.id)`);
    assert.deepEqual(titleActions, ['new-message', 'topic-menu']);
    const inHeader = () => p.evaluate(`Boolean(document.activeElement.closest('.topic-header, .topic-header-bar, #outline-elsewhere, .feed-filters'))`);
    const inTitle = () => p.evaluate(`Boolean(document.activeElement.closest('.topic-header'))`);
    const firstId = await p.evaluate("[...document.querySelectorAll('#messages [data-id]')].find(e=>e.checkVisibility()).dataset.id");
    await tabToOutline(p);
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^message:/, '→ goes into the messages');
    // Up through the messages to the first: ↑ from the second goes to the first, not the header.
    for (let n = 0; n < 40 && await keyedAt(p) !== 'message:' + firstId; ++n) await p.key('ArrowUp');
    assert.equal(await keyedAt(p), 'message:' + firstId, '↑ reaches the message at the top');
    await p.key('ArrowDown');
    const second = await keyedAt(p);
    await p.key('ArrowUp');
    assert.equal(await keyedAt(p), 'message:' + firstId, '↑ from the second message goes to the first, not to the header');
    await p.key('ArrowUp');
    assert.equal(await inHeader(), true, '↑ from the top message reaches the lowest header row');
    assert.equal(await ringed(p), 'solid', 'the header control wears the keys’ ring');
    const lowest = await keyedAt(p);
    await p.key('ArrowDown');
    assert.equal(await keyedAt(p), 'message:' + firstId, '↓ from the lowest row returns to the message');
    await p.key('ArrowUp');
    assert.equal(await keyedAt(p), lowest, '↑ returns to the header control last used');
    for (let n = 0; n < 4 && !await inTitle(); n++) await p.key('ArrowUp');
    assert.equal(await inTitle(), true, '↑ reaches the title row through the header rows');
    await p.evaluate("document.getElementById('new-message').focus()");
    await p.key('ArrowRight');
    assert.equal(await keyedAt(p), 'topic-menu', '→ from New message reaches the topic menu');
    assert.equal(await ringed(p), 'solid');
    for (let n = 0; n < 12 && await inTitle(); n++) await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^things:/, '→ past the title controls goes to the right rail');
    await p.evaluate("document.getElementById('topic-menu').focus()");
    await p.key('ArrowLeft');
    assert.equal(await keyedAt(p), 'new-message', '← from the topic menu reaches New message');
    for (let n = 0; n < 12 && await inTitle(); n++) await p.key('ArrowLeft');
    assert.equal(await keyedAt(p), 'topic:t1', '← past the title controls goes to the outline');
    assert.notEqual(second, 'message:' + firstId);
    await p.evaluate("document.getElementById('new-message').focus()");
    await p.key('ArrowRight');
    await p.key('Enter');
    await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(topicSettingsChoice)}))`), 'Return opens the topic menu');
    await p.point(topicSettingsChoice);
    await until(() => p.evaluate("document.getElementById('topic-settings').open"), 'the menu opens Topic settings');
    await p.key('Escape');
    await until(() => p.evaluate("!document.getElementById('topic-settings').open"), 'Escape closes it');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail in the right rail → and ← open and fold a section without ⌘: → opens a folded one and goes to its first row, ← goes from a row to its section, folds it, and from a folded section goes back to the messages', async () => {
    const pipeline = (operation, kind, target, args) => control({ method: 'pipeline', kind, operation_id: 'rail-things-arrows-' + operation, target, args });
    await pieceTopic(control, facts, 'rail-arrows-t', 'Arrows piece topic');
    await pipeline('on', 'pipeline.configure', { workspace_id: 'w1' }, { enabled: true });
    try {
      await pipeline('stages', 'pipeline.stages_set', { workspace_id: 'w1' }, { stages: [{ stage_id: 'build', name: 'Build' }] });
      const { result: { number } } = await pipeline('item', 'pipeline.item_add', { workspace_id: 'w1' }, { title: 'Arrows piece', section: 'now', size: 'small', sources: [{ note: 'the check' }] });
      await pipeline('start', 'pipeline.piece_start', { workspace_id: 'w1' }, { numbers: [number], topic_id: 'rail-arrows-t', stage_id: 'build' });
      const p = await open('rail-things-arrows', '/?conversation=w1');
      await settled(p, 'the Conversation is up');
      await until(() => p.evaluate(`Boolean(document.querySelector('#things [data-key=pipeline] a.row[href="?topic=rail-arrows-t"]')?.checkVisibility())`), 'the right rail lists the piece');
      const opened = () => p.evaluate("document.querySelector('#things .things-sec[data-key=pipeline]').open");
      await p.key('ArrowRight');
      assert.match(await keyedAt(p), /^things:/, '→ from the page goes to the right rail');
      await p.key('Home');
      assert.equal(await keyedAt(p), 'things:pipeline', 'Home is the Pipeline section');
      if (!await opened()) { await p.key('ArrowRight'); await until(opened, '→ opens it'); }
      await p.key('ArrowLeft');
      await until(async () => !await opened(), '← folds the open section');
      assert.equal(await keyedAt(p), 'things:pipeline', 'the keys stay on the section');
      await p.key('ArrowRight');
      await until(opened, '→ opens the folded section');
      assert.equal(await keyedAt(p), 'things:pipeline', 'the keys stay on it');
      await p.key('ArrowRight');
      assert.match(await keyedAt(p), /^things:pipeline:/, '→ on the open section goes to its first row');
      await p.key('ArrowLeft');
      assert.equal(await keyedAt(p), 'things:pipeline', '← on a row goes to its section');
      assert.equal(await opened(), true, 'and leaves it open');
      // ⌘← and ⌘→ still fold and open it.
      await p.key('ArrowLeft', 4);
      await until(async () => !await opened(), '⌘← folds it');
      await p.key('ArrowRight', 4);
      await until(opened, '⌘→ opens it');
      // Folded, ← goes back to the messages.
      await p.key('ArrowLeft');
      await until(async () => !await opened(), '← folds it');
      await p.key('ArrowLeft');
      assert.doesNotMatch(await keyedAt(p), /^things:/, '← on the folded section leaves the right rail');
      assert.match(await keyedAt(p), /^(message:|main$)/, 'for the messages');
      assert.deepEqual(p.errors, []); await p.close();
    } finally {
      await pipeline('off', 'pipeline.configure', { workspace_id: 'w1' }, { enabled: false });
    }
  });

  await check('rail ⌘Return starts a new message in the place the keys are on: the page, an outline topic, the right rail, an outcome\'s Conversation; in writing it sends and opens no second box', async () => {
    await control({ method: 'navigation_topics', topics: [{ id: 'rail-write-t', title: 'Write second' }] });
    const p = await open('rail-write', '/?topic=t1');
    await settled(p, 'the topic is up');
    const start = await placeOf(p);
    const box = () => p.evaluate(`({open:document.getElementById('new-message-sheet').open,focus:document.activeElement?.id??null,dialogs:document.querySelectorAll('dialog[open]').length,
      to:document.getElementById('inline-destination')?.textContent??null,search:location.search})`);
    const writes = async (search, to, what) => {
      const seen = await until(async () => { const now = await box(); return now.open && now.focus === 'inline-writing-body' && now.search === search && now; }, what);
      assert.equal(seen.dialogs, 1, what + ': one box');
      if (to) assert.equal(seen.to, 'To ' + to, what + ': in that topic');
      assert.equal((await placeOf(p)).origin, start.origin, what + ': in place, with no load');
    };
    const closes = async what => { await p.key('Escape'); await until(async () => !(await box()).open, what + ': Escape puts the box away'); };
    // On the page itself: this topic.
    await p.key('Enter', 4);
    await writes('?topic=t1', null, '⌘Return on the page opens New message with the cursor in it');
    await closes('the page');
    // On the topic being read in the outline: this topic, no move.
    await keysTo(p, 'topic:t1');
    await p.key('Enter', 4);
    await writes('?topic=t1', null, '⌘Return on the topic being read opens its New message');
    await closes('the row');
    // On another topic's row: that topic, in place, its box open once it is up.
    await keysTo(p, 'topic:rail-write-t');
    await p.key('Enter', 4);
    await arrived(p, '?topic=rail-write-t', 'Write second', '⌘Return on another topic opens it');
    await writes('?topic=rail-write-t', 'Write second', '⌘Return on another topic opens its New message');
    // In writing ⌘Return is Send: the message goes, and no second box opens.
    await p.send('Input.insertText', { text: 'Written after Command Return' });
    await p.key('Enter', 4);
    await until(() => p.evaluate("[...document.querySelectorAll('#messages [data-id]')].some(e=>e.textContent.includes('Written after Command Return'))"), '⌘Return in the box sends');
    const after = await box();
    assert.ok(after.dialogs <= 1, 'no second box opens');
    assert.equal(after.search, '?topic=rail-write-t', 'and nothing moves');
    if (after.open) await closes('after sending');
    await settled(p, 'the topic is up');
    // In the right rail: this topic.
    await p.evaluate('document.activeElement?.blur()');
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^things:/, '→ goes to the right rail');
    await p.key('Enter', 4);
    await writes('?topic=rail-write-t', 'Write second', '⌘Return in the right rail opens this topic\'s New message');
    await closes('the right rail');
    // On the outcome's row: its Conversation.
    await keysTo(p, 'name:w1');
    await p.key('Enter', 4);
    await arrived(p, '?conversation=w1', null, '⌘Return on the outcome opens its Conversation');
    await writes('?conversation=w1', null, '⌘Return on the outcome opens its Conversation\'s New message');
    await closes('the Conversation');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail a press on the row of the page being read moves nothing and keeps the keys on the row, without a ring: ↑ and ↓ go on from it and → into the messages; Return on it keeps the keys there; on a Conversation its own row the same', async () => {
    const p = await open('rail-stayed', '/?topic=t1');
    await settled(p, 'the topic is up');
    const start = await placeOf(p);
    await press(p, '#outline a[data-topic-id="t1"]');
    await pressedRow(p, 'topic:t1', 'the topic being read');
    assert.deepEqual([(await placeOf(p)).origin, (await placeOf(p)).search], [start.origin, '?topic=t1'], 'nothing moved');
    await stepsFrom(p, 'topic:t1', 'the topic being read');
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^message:/, '→ goes into its messages');
    // Return on it from the keys keeps them on the row, with its ring.
    await keysTo(p, 'topic:t1');
    await p.key('Enter');
    assert.equal(await keyedAt(p), 'topic:t1', 'Return keeps the keys on the row');
    assert.equal(await ringed(p), 'solid', 'with its ring');
    assert.deepEqual(p.errors, []); await p.close();
    // On a Conversation, a press on its own outcome's row: it folds its topics (item 320) and moves nothing, the keys on the row.
    const c = await open('rail-stayed-conversation', '/?conversation=w1');
    await settled(c, 'the Conversation is up');
    const conversation = await placeOf(c);
    await press(c, '.ol-outcome[data-workspace-id="w1"] .ol-name');
    await pressedRow(c, 'name:w1', 'the Conversation being read');
    assert.deepEqual([(await placeOf(c)).origin, (await placeOf(c)).search], [conversation.origin, '?conversation=w1'], 'nothing moved');
    // Folded, its row is the outline's only one beside the Outcomes heading's pencil (item 305): → opens it again, the keys still on it, and ↑ ↓ go on from there.
    await c.key('ArrowRight');
    await until(async () => (await keyTree(c)).rows.filter(row => row !== 'outline:outline-new-outcome').length > 1, '→ opens the outcome pressed, its topics under it');
    assert.equal(await keyedAt(c), 'name:w1', 'the keys still on its row');
    await stepsFrom(c, 'name:w1', 'the Conversation being read');
    assert.deepEqual(c.errors, []); await c.close();
  });

  await check('rail a press on a row whose move the page refuses keeps the keys on the row pressed, without a ring: the page says why it stayed and moves nothing, ↑ and ↓ go on from the row and → into the messages', async () => {
    await control({ method: 'navigation_topics', topics: [{ id: 'rail-refused-a', title: 'Refusing topic A' }, { id: 'rail-refused-b', title: 'Refusing topic B' }] });
    const asked = await seedMessage(control, { method: 'agent_message', operation_id: 'rail-refused-ask', topic_id: 'rail-refused-a', join: true, source: 'topic', addressees: [facts.actor], body: 'A question answered while the page is offline.' });
    const words = `#messages .message-card[data-id="${asked.result.message_id}"] > .message-preview`, row = '#outline a[data-topic-id="rail-refused-b"]';
    const p = await open('rail-refused', '/?topic=rail-refused-a');
    await settled(p, 'the topic is up');
    const start = await placeOf(p);
    await until(() => p.evaluate(`document.querySelector(${JSON.stringify(row)})?.getClientRects().length>0`), 'the outline is ready');
    await until(() => p.evaluate(`document.querySelector(${JSON.stringify(words)})?.getClientRects().length>0`), 'its message is shown');
    await press(p, words);
    await until(() => readerOpen(p), 'the message opens in the Reader');
    // Offline, the reply cannot be confirmed saved, so the page refuses to leave it.
    const network = offline => p.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await p.point('#writing-body');
    await network(true);
    await p.send('Input.insertText', { text: 'Written while the page refuses to move' });
    await p.key('Escape');
    await until(async () => !await readerOpen(p), 'Escape puts the Reader away, its writing kept');
    await press(p, row);
    await until(() => p.evaluate("document.getElementById('topic-navigation-status').textContent.includes('not confirmed saved')"), 'the page refuses the move and says why');
    await pressedRow(p, 'topic:rail-refused-b', 'a refused move');
    assert.deepEqual([(await placeOf(p)).origin, (await placeOf(p)).search], [start.origin, '?topic=rail-refused-a'], 'the page stayed, in place, with no load');
    await stepsFrom(p, 'topic:rail-refused-b', 'a refused move');
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^message:/, '→ goes into the messages of the page that stayed');
    await network(false);
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail a press in the outline on what opens there keeps its own way: an outcome\'s pencil opens its New topic line with the focus in it and Escape gives the pencil the focus back; a press on a message after a row leaves nothing in the rails ringed', async () => {
    const p = await open('rail-press-own', '/?topic=t1');
    await settled(p, 'the topic is up');
    // The outcome's pencil is the outline's New topic (item 305).
    await press(p, '#ol-pencil-w1');
    await until(() => p.evaluate(`document.activeElement?.id==='ol-new-topic-w1' && Boolean(document.activeElement.closest('#outline'))`), 'the pencil opens its New topic line in the outline, the focus in it');
    await p.key('Escape');
    await until(() => p.evaluate(`!document.querySelector('#ol-new-topic-w1') && document.activeElement?.id==='ol-pencil-w1'`), 'Escape closes the line and gives the pencil the focus');
    assert.deepEqual(p.errors, []); await p.close();
    // A row pressed, then a message: the message takes the pointer's place, and nothing in the rails wears a ring.
    // On a fresh page, so New topic, at the foot of a long outline, leaves it scrolled nowhere in particular.
    const q = await open('rail-press-own-row', '/?topic=t1');
    await settled(q, 'the topic is up again');
    await press(q, '#outline a[data-topic-id="t1"]');
    await pressedRow(q, 'topic:t1', 'the topic being read');
    const shownMessage = await q.evaluate(`[...document.querySelectorAll('#messages .message-card[data-id] > .message-preview')].find(el => el.getClientRects().length && el.getBoundingClientRect().height > 0)?.parentElement.dataset.id ?? null`);
    assert.ok(shownMessage, 'a message is shown to press');
    await press(q, `#messages .message-card[data-id="${shownMessage}"] > .message-preview`);
    await until(() => q.evaluate(`!document.activeElement?.closest('#rail, #things')`), 'the focus leaves the outline');
    assert.equal((await pressRing(q)).rails, 0, 'nothing in the rails wears a ring');
    if (await readerOpen(q)) { await q.key('Escape'); await until(async () => !await readerOpen(q), 'Escape closes the Reader'); }
    assert.deepEqual(q.errors, []); await q.close();
  });

  // Items 148 and 320 come last: their outcomes, and the questions left waiting in them,
  // would change what the checks before them count and push their rows down the outline.
  await check('rail outcome clicks toggle topics and waiting opens the exact unloaded question; item 654 phone opens Conversation without folding', async () => {
    for (const size of ['laptop', 'phone']) {
      const oid='rail-toggle-'+size, tid=oid+'-topic';
      await control({method:'light_outcome',outcome:oid,title:'Outcome toggle '+size,topic:{id:tid,title:'Question beyond the first page'}});
      const question = 'Which notebook should the agent use?';
      const ask = await control({ method: 'agent_message', operation_id: oid + '-ask', body: question, topic_id: tid,
        whole_topic: true, post_args: { divergence_reason: 'A new question for the waiting control.',
          addressees: [facts.actor], intent: 'ask', ask_wait: { root_id: null, cover_revision: 0, questions: [
            { actor_id: facts.actor, text: question, options: ['First', 'Second'], default: 'First', reason: null }
          ] } } });
      assert.equal(ask.status, 'committed');
      for (let n = 0; n < 8; n++) await control({ method: 'agent_message', operation_id: oid + '-later-' + n,
        body: 'Later coordination ' + n, topic_id: tid, whole_topic: true,
        post_args: { divergence_reason: 'Unrelated update to move the question off the first page.' } });
      const p=await open(oid,'/?topic='+tid,size);
      const name=`#outline .ol-outcome[data-workspace-id="${oid}"] .ol-name`;
      await until(() => p.evaluate(`document.body?.dataset.ready === 'true' && !document.documentElement.hasAttribute('data-rails-reading')
        && Boolean(document.querySelector(${JSON.stringify(name)}))`).catch(() => false), 'the outline has the outcome');
      const waiting=`#outline .ol-outcome[data-workspace-id="${oid}"] .ol-waiting`;
      // Brought into view and held there: the outline may still be settling its own scroll as the page comes up.
      // In view and uncovered (the drawer may still be coming in over the page), naming what covers it when it stays covered.
      const cover=selector=>p.evaluate(`(e=>{e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();if(b.top<0||b.bottom>innerHeight)return 'out of view';
        const at=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return e.contains(at)?null:at?(at.id||at.className||at.tagName):'nothing'})(document.querySelector(${JSON.stringify(selector)}))`);
      const press=async selector=>{try{await until(async()=>await cover(selector)===null,selector+' is in view, uncovered');}catch(error){throw Error(`${error.message}: ${await cover(selector)}`);}
        return size==='phone'?tap(p,selector):p.point(selector);};
      // What lies on the middle of "☰ Outcomes", brought into view (the page scrolls to a question it opens), once the Reader closing has gone from over it.
      const onControl=()=>p.evaluate(`(()=>{const c=document.getElementById('rail-open');c.scrollIntoView({block:'nearest'});const b=c.getBoundingClientRect(),e=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return c.contains(e)?'control':e?(e.id||e.className||e.tagName):null})()`);
      const showRail=async()=>{if(size!=='phone'||(await drawer(p)).open)return;
        try{await until(async()=>await onControl()==='control','nothing covers "☰ Outcomes"');}catch(error){throw Error(`${error.message}: ${await onControl()} does`);}
        await tap(p,'#rail-open');};
      await showRail();
      await p.evaluate(`document.querySelector(${JSON.stringify(name)}).scrollIntoView({block:'center'})`);
      await press(name);
      await until(async()=>(await outline(p)).outcomes[oid]?.current==='page' && (await outline(p)).outcomes[oid]?.open,
        'the name opens the Conversation and unfolds its topics');
      await showRail();
      for (const open of [false, true, false]) {
        await press(name);
        await until(async()=>(await outline(p)).outcomes[oid]?.open === open, 'the current name toggles topics');
        assert.equal((await outline(p)).outcomes[oid].current, 'page');
        if (size === 'phone') assert.equal((await drawer(p)).open, true);
      }
      await pressedRow(p,'name:'+oid,size+': the current outcome name');
      if (size === 'laptop') {
        assert.equal(await p.evaluate(`document.querySelector(${JSON.stringify(waiting)}) === null`), true,
          'the separate question control is phone-only');
        assert.deepEqual(p.errors, []); await p.close();
        continue;
      }
      await until(()=>p.evaluate(`Boolean(document.querySelector(${JSON.stringify(waiting)})?.getClientRects().length)`),'waiting control is visible even with topics folded');
      await press(waiting);
      await until(()=>p.evaluate('document.querySelector("#reader").open'),'the exact question opens in the Reader');
      assert.match(await p.evaluate('document.querySelector("#reader").textContent'),/Which notebook should the agent use/,'not a recent unrelated message');
      await shot(p,'waiting-question-'+size);
      // On the question's own topic, a press on Waiting on you opens it in the Reader over the page, the keys
      // on the row pressed as Return on it leaves them: closing the Reader gives them back to that row without a ring.
      await p.key('Escape');
      await until(async()=>!await readerOpen(p),size+': Escape closes the Reader');
      await showRail();
      await until(()=>p.evaluate(`Boolean(document.querySelector(${JSON.stringify(waiting)})?.getClientRects().length)`),size+': waiting control is visible on the question\'s topic');
      const waitingRow=await p.evaluate(`'outline:'+document.querySelector(${JSON.stringify(waiting)}).textContent.trim()`);
      await press(waiting);
      await until(()=>p.evaluate('document.querySelector("#reader").open'),size+': the question opens in the Reader again');
      // Tap the phone's close button with the drawer still open underneath.
      await tap(p, '#reader-close');
      await until(async()=>!await readerOpen(p),size+': the Reader closes again');
      await pressedRow(p,waitingRow,size+': Waiting on you');
      await stepsFrom(p,waitingRow,size+': Waiting on you');
      await p.key('Enter');
      await until(() => readerOpen(p), 'the keyboard reopens the waiting question');
      await tap(p, '#reader-close');
      await until(async () => !await readerOpen(p), 'the Reader closes after a keyboard opening');
      assert.equal(await keyedAt(p), waitingRow);
      assert.equal((await pressRing(p)).ring, 'solid', 'the button gets its keyboard ring back');
      assert.deepEqual(p.errors,[]);await p.close();
    }
  });

  // Item 148: only the phone drawer cycles through the whole outcome. Desktop
  // opens a specific topic or the Conversation, even from a different outcome.
  await check('rail Waiting on you opens the oldest question first and wraps in the phone drawer, and opens desktop topic and Conversation waits', async () => {
    const oid = 'rail-148', a = oid + '-a', b = oid + '-b';
    await control({ method: 'light_outcome', outcome: oid, title: 'Oldest first', topic: { id: a, title: 'Topic A older ask' } });
    await control({ method: 'light_outcome', outcome: oid, exists: true, topic: { id: b, title: 'Topic B newer ask' } });
    const c = (await view('conversation', { workspace_id: oid })).conversation.topic_id;
    const ask = async (key, topic, body) => {
      const sent = await seedAsk(control, { operation_id: oid + '-ask-' + key, body, topic_id: topic }, facts.actor, ['First', 'Second']);
      assert.equal(sent.status, 'committed');
      return { topic, body, id: sent.result.message_id, seq: sent.result.seq };
    };
    const first = await ask('a', a, 'OLDEST question in A');
    const second = await ask('b', b, 'NEWER question in B');
    const third = await ask('c1', c, 'OLDEST question in C');
    const fourth = await ask('c2', c, 'NEWER question in C');
    const asks = (await view('outcome_light', { workspace_id: oid })).facts.filter(fact => fact.kind === 'ask');
    assert.deepEqual(asks.map(fact => fact.message_id), [fourth.id, third.id, second.id, first.id],
      'Core lists newest first, so the drawer must choose the oldest itself');

    const group = `#outline .ol-outcome[data-workspace-id="${oid}"]`;
    const cycle = group + ' > .ol-row > .ol-waiting';
    const reach = (p, selector) => until(() => p.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el?.checkVisibility()) return false;
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })()`), selector + ' is visible and uncovered');
    // An exact message can open in the Reader or light its card in the feed.
    // Seeing the words somewhere else in the same Conversation is insufficient.
    const landed = async (p, q, phone) => {
      const surface = await until(() => p.evaluate(`(() => {
        const url = new URL(location.href);
        if (url.searchParams.get('topic') !== ${JSON.stringify(q.topic)}) return false;
        const reader = document.querySelector('#reader[open] #source-body');
        // On the current topic the Reader can open above the still-open drawer.
        if (!reader && document.getElementById('rail').classList.contains('open')) return false;
        const target = reader || document.querySelector(
          '#messages .waiting-landing:is(.message-card[data-id="${q.id}"], [data-question-source="${q.id}"])');
        const words = ${JSON.stringify(q.body)};
        const visible = el => el?.checkVisibility({ opacityProperty: true, visibilityProperty: true });
        if (!visible(target) || !target.textContent.includes(words)) return false;
        // Check the actual question where the app left it. A lit card's padding
        // can be visible while its words are clipped or behind a sticky bar.
        const text = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
        for (let node; (node = text.nextNode());) {
          const at = node.data.indexOf(words);
          if (at < 0 || node.parentElement.closest('[hidden], .sr-only') || !visible(node.parentElement)) continue;
          const range = new Range();
          range.setStart(node, at);
          range.setEnd(node, at + words.length);
          const lines = [...range.getClientRects()];
          if (lines.length && lines.every(r => {
            if (!r.width || !r.height || r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) return false;
            return [0.1, 0.5, 0.9].every(f => {
              const hit = document.elementFromPoint(r.left + f * r.width, r.top + r.height / 2);
              return target.contains(hit) && hit.contains(node);
            });
          })) return reader ? 'reader' : 'feed';
        }
        return false;
      })()`).catch(() => false), 'land on ' + q.body + ' in ' + q.topic);
      if (surface === 'reader') {
        if (phone) await tap(p, '#reader-close');
        else await p.key('Escape');
        await until(() => p.evaluate("!document.querySelector('#reader[open]')"), 'the Reader closes');
      }
      // The phone's closed Things drawer defers its own reads.
      if (phone) await outlineAtRest(p, q.body + ' is up');
      else await settled(p, q.body + ' is up');
    };
    // Start on the outcome page. Its old standing panel is hidden. The drawer
    // owns the outcome cycle, and the Conversation has its own topic card.
    const home = '/?workspace=' + oid;
    const conversationCard = `#outcome-page a.outcome-topic-card[data-topic-id="${c}"]`;
    // Regular and Compact hide the phone cycle. Use the saved Roomy setting
    // for this page, then restore the shared profile before opening desktop.
    const phone = await open(oid + '-outline', home, 'phone');
    const spacing = await phone.evaluate("localStorage.getItem('theseus-rail-spacing')");
    try {
      await phone.evaluate("localStorage.setItem('theseus-rail-spacing', 'roomy')");
      await phone.send('Page.reload');
      await until(() => phone.evaluate(`document.documentElement.hasAttribute('data-rail-roomy') && document.body.dataset.ready === 'true' &&
        document.querySelector(${JSON.stringify(conversationCard)})?.checkVisibility()`).catch(() => false), 'the phone outcome page is up');
      for (const q of [first, second, third, fourth, first]) {
        if (!(await drawer(phone)).open) {
          await reach(phone, '#rail-open');
          await tap(phone, '#rail-open');
          await until(async () => (await drawer(phone)).open, 'the drawer opens');
        }
        await reach(phone, cycle);
        assert.equal(await phone.evaluate(`document.querySelector(${JSON.stringify(cycle)}).textContent.trim()`), 'Waiting on you · 4 questions');
        await tap(phone, cycle);
        await landed(phone, q, true);
        assert.equal(await phone.evaluate(`JSON.parse(sessionStorage.getItem('waiting-question:outcome:${oid}'))?.message_id`), q.id,
          'the drawer advanced to this exact question');
      }
      await shot(phone, 'waiting-oldest-first');
    } finally {
      await phone.evaluate(spacing == null ? "localStorage.removeItem('theseus-rail-spacing')" :
        `localStorage.setItem('theseus-rail-spacing', ${JSON.stringify(spacing)})`);
    }
    assert.deepEqual(phone.errors, []); await phone.close();

    // The balloon gives unread messages priority. Clear only those deliveries,
    // leaving both questions open so the first Conversation wait is unambiguous.
    const { fixtureCommand } = await import('./posting_seed.mjs');
    await fixtureCommand(facts, oid + '-seen-c', 'topic.read_through', { topic_id: c }, { seq: fourth.seq });
    assert.equal((await view('topic_unread', { topic_id: c })).oldest_unread, null);
    const outcome = await open(oid + '-conversation-card', home);
    await reach(outcome, conversationCard);
    const link = new URL(await outcome.evaluate(`document.querySelector(${JSON.stringify(conversationCard)}).href`));
    assert.equal(link.searchParams.get('topic'), c);
    assert.equal(link.searchParams.get('message'), third.id, 'the card targets the oldest Conversation question');
    assert.equal(link.searchParams.get('land'), 'waiting');
    await outcome.point(conversationCard);
    await landed(outcome, third, false);
    assert.deepEqual(outcome.errors, []); await outcome.close();

    for (const [start, questions] of [[a, [first, second, third]], ['t1', [second]]]) {
      const desktop = await open(oid + '-from-' + start, '/?topic=' + start);
      await settled(desktop, 'the desktop topic is up');
      const origin = await loaded(desktop);
      assert.equal(await desktop.evaluate(`document.querySelector(${JSON.stringify(cycle)}) === null`), true, 'no desktop cycle control');
      await press(desktop, '#outline-only-waiting');
      await until(async () => (await outline(desktop)).waiting.pressed === 'true', 'Waiting is on');
      if (!(await outline(desktop)).outcomes[oid].open) await press(desktop, group + ' > .ol-row > .ol-disclosure');
      for (const q of questions) {
        const selector = group + (q.topic === c ? ' .ol-conversation-control' :
          ` .ol-topics a[data-topic-id="${q.topic}"] .rail-need[data-lands="waiting"]`);
        await reach(desktop, selector);
        await desktop.point(selector);
        await landed(desktop, q, false);
        assert.equal(await loaded(desktop), origin, 'desktop waiting navigation stays in place');
      }
      assert.deepEqual(desktop.errors, []); await desktop.close();
    }
  });

  // Item 148, from the outcome's page: each press there loads the topic, and
  // Back loads the outcome's page again, so where the presses have got to is
  // kept for the tab. Press, Back (a real load), press again: the next question.
  await check('rail Waiting on you goes on to the next question across the loads the outcome page makes: press, Back, press again, from the light, the outline and the Conversation row', async () => {
    const oid = 'rail-148-back', a = oid + '-a', b = oid + '-b';
    await control({ method: 'light_outcome', outcome: oid, title: 'Press, back, press', topic: { id: a, title: 'Back topic A' } });
    await control({ method: 'light_outcome', outcome: oid, exists: true, topic: { id: b, title: 'Back topic B' } });
    await seedAsk(control, { operation_id: oid + '-ask-a', body: 'OLDEST question in A', topic_id: a }, facts.actor, ['First', 'Second']);
    await seedAsk(control, { operation_id: oid + '-ask-b', body: 'NEWER question in B', topic_id: b }, facts.actor, ['First', 'Second']);
    const conversation = (await view('conversation', { workspace_id: oid })).conversation;
    await seedAsk(control, { operation_id: oid + '-ask-c1', body: 'OLDEST question in C', topic_id: conversation.topic_id }, facts.actor, ['First', 'Second']);
    await seedAsk(control, { operation_id: oid + '-ask-c2', body: 'NEWER question in C', topic_id: conversation.topic_id }, facts.actor, ['First', 'Second']);
    const shown = p => p.evaluate(`(r=>({open:Boolean(r?.open),text:r?.textContent??'',origin:(window.documentOrigin??=performance.timeOrigin)}))(document.querySelector('#reader'))`).catch(() => null);
    // A press, the question the Reader shows (on a page loaded since the press, when it says so), then Escape.
    const asked = async (p, selector, words, { loads = true } = {}) => {
      const before = (await shown(p)).origin;
      // The page up and both rails read, then the control brought into view and held there: the page may still be settling its scroll.
      await until(() => p.evaluate(`document.body?.dataset.ready==='true' && !document.documentElement.hasAttribute('data-rails-reading')`).catch(() => false), words + ': the page is up');
      await until(() => p.evaluate(`(e=>{e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return b.top>=0&&b.bottom<=innerHeight})(document.querySelector(${JSON.stringify(selector)}))`), words + ': ' + selector + ' is in view');
      await p.point(selector);
      const seen = await until(async () => { const at = await shown(p); return at?.open && /question in [ABC]/.test(at.text) && at; }, words + ': a question opens in the Reader');
      if (loads) assert.ok(seen.origin > before, words + ': the press loaded the page of the question');
      await p.key('Escape');
      await until(async () => (await shown(p))?.open === false, words + ': Escape closes the Reader');
      return seen.text.match(/(OLDEST|NEWER) question in [ABC]/)?.[0] ?? null;
    };
    // Back to the outcome's page, a real load: a new document, up and showing its controls.
    const back = async (p, ready, words) => {
      const before = (await shown(p)).origin;
      await p.evaluate('history.back()');
      await until(async () => { const at = await shown(p); return at && at.origin > before && await p.evaluate(`new URL(location.href).searchParams.get('workspace')===${JSON.stringify(oid)}&&Boolean(document.querySelector(${JSON.stringify(ready)})?.getClientRects().length)`).catch(() => false); }, words + ': Back loads the outcome\'s page again');
    };
    const light = '#outcome-standing .state-line button.state-question';
    const o = await open(oid + '-light', '/?workspace=' + oid);
    await until(() => o.evaluate(`document.querySelector(${JSON.stringify(light)})?.textContent==='Waiting on you · 4 questions'`), 'the outcome light says four questions, and is a control');
    const lit = [await asked(o, light, 'first press')];
    for (const n of [2, 3, 4, 5]) { await back(o, light, 'before press ' + n); lit.push(await asked(o, light, 'press ' + n)); }
    assert.deepEqual(lit.slice(0, 2), ['OLDEST question in A', 'NEWER question in B'], 'after Back the light opens the next question, not the oldest again');
    assert.deepEqual(lit.slice(2, 4), ['OLDEST question in C', 'NEWER question in C'], 'both Conversation questions once');
    assert.equal(lit[4], 'OLDEST question in A', 'and round to the oldest');
    // The light's last press opened A; the outline on A's page goes on from there, to B, not A again.
    const waiting = `#outline .ol-outcome[data-workspace-id="${oid}"] .ol-waiting`;
    await until(() => o.evaluate(`Boolean(document.querySelector(${JSON.stringify(waiting)})?.getClientRects().length)`), 'the outline shows Waiting on you');
    assert.equal(await asked(o, waiting, 'the outline after the light', { loads: false }), 'NEWER question in B', 'the outline goes on from the light\'s press');
    assert.deepEqual(o.errors, []); await o.close();
    // The Conversation row: each press leaves the outcome's page for the Conversation.
    const row = '#conversation-row a';
    const c = await open(oid + '-row', '/?workspace=' + oid);
    await until(() => c.evaluate(`Boolean(document.querySelector(${JSON.stringify(row)})?.querySelector('.topic-state'))`), 'the Conversation row says Waiting on you');
    const rowed = [await asked(c, row, 'first row press')];
    for (const n of [2, 3]) { await back(c, row + ' .topic-state', 'before row press ' + n); rowed.push(await asked(c, row, 'row press ' + n)); }
    assert.deepEqual(rowed, ['OLDEST question in C', 'NEWER question in C', 'OLDEST question in C'], 'after Back the row opens the Conversation\'s next question, then round to its oldest');
    assert.deepEqual(c.errors, []); await c.close();
    // The outcome's topic list takes a waiting row to the exact question in its feed.
    const t = await open(oid + '-topics', '/?workspace=' + oid);
    const listed = `#topics a[data-topic-id="${b}"]`;
    await until(() => t.evaluate(`Boolean(document.querySelector(${JSON.stringify(listed)})?.getClientRects().length)`), 'the outcome\'s page lists topic B');
    const rowRoute = new URL(await t.evaluate(`document.querySelector(${JSON.stringify(listed)}).href`));
    const pending = rowRoute.searchParams.get('message');
    assert.ok(pending, 'the link names the exact question');
    assert.equal(rowRoute.searchParams.get('land'), 'waiting');
    await t.point(listed);
    await until(() => t.evaluate(`Boolean(document.querySelector(${JSON.stringify('#messages .message-card.waiting-landing[data-id="' + pending + '"]')})) && !document.querySelector('#reader[open]')`).catch(() => false), 'the question is lit in the feed');
    assert.equal(await t.evaluate(`new URL(location.href).searchParams.get('topic')`), b);
    assert.deepEqual(t.errors, []); await t.close();
  });

  await check('rail what the keys select comes into view with a tenth of its pane beyond it: the outline\'s rows under ↓ ↑ and ← back to them, the header\'s buttons under ↑ → ←, and the message → and ↓ come back to', async () => {
    // A topic of fourteen long messages, and twenty-four more topics, so the outline is taller than the window.
    const place = 'rail-margin';
    await control({ method: 'navigation_topics', topics: [{ id: place, title: 'Margin' }, ...Array.from({ length: 24 }, (_, k) => ({ id: `${place}-${k}`, title: `Margin topic ${k + 1}` }))] });
    const seeded = [];
    for (let k = 0; k < 14; k++) {
      const sent = await control({ method: 'agent_message', operation_id: `${place}-m${k}`, topic_id: place,
        sender: 'person', whole_topic: true, body: `Message ${k} of a long topic. ` + 'Words to read, enough for a card of a few lines. '.repeat(3) });
      seeded.push(sent.result.message_id);
    }
    assert.equal(new Set(seeded).size, 14, 'fourteen distinct messages were posted');
    const p = await open(place, '/?topic=' + place);
    await settled(p, 'the topic is up');
    // What has the keys, as it shows selected (a message's entry, else the element itself): its box against the
    // area it scrolls in, the rail it is in or else the window, and how far that area is and can be scrolled.
    // The rail reserves space for its footer and the feed for the pinned
    // view bar. The title row itself sits above that bar in the document.
    const AREA = `const a=document.activeElement,e=a.closest('#messages [data-id]')??a,rail=a.closest('.rail'),
      s=rail?rail.getBoundingClientRect():{top:0,bottom:innerHeight},style=getComputedStyle(rail??document.documentElement),
      areaTop=Math.max(s.top,0)+(a.closest('#main > .topic-header')?0:parseFloat(style.scrollPaddingTop)||0),
      areaBottom=Math.min(s.bottom,innerHeight)-(parseFloat(style.scrollPaddingBottom)||0),
      scroll=by=>rail?rail.scrollBy({top:by,behavior:'instant'}):scrollBy({top:by,behavior:'instant'});`;
    const keyed = () => p.evaluate(`(()=>{${AREA}const r=e.getBoundingClientRect();
      return {at:a.id||a.dataset.topicId||e.dataset.id||a.textContent.trim().slice(0,30),top:r.top-areaTop,bottom:r.bottom-areaTop,h:areaBottom-areaTop,
        y:rail?rail.scrollTop:scrollY,max:rail?rail.scrollHeight-rail.clientHeight:document.documentElement.scrollHeight-innerHeight}})()`);
    // The keys' rule (docs/interaction.md): whole, with a tenth of the area below and above it, unless the area is
    // scrolled as far as it goes that way. from: where it was before the key, when it was there to measure.
    const roomy = async words => {
      const a = await keyed(), room = a.h * 0.1, said = `${words}: ${JSON.stringify(a)}`;
      assert.ok(a.top >= -0.5 && a.bottom <= a.h + 0.5, `${said}: it shows whole`);
      if (a.y < a.max - 0.5) assert.ok(a.bottom <= a.h - room + 1.5, `${said}: a tenth of its area shows below it`);
      if (a.y > 0.5) assert.ok(a.top >= room - 1.5, `${said}: a tenth of its area shows above it`);
      return a;
    };
    // Before a key: the area what will have the keys scrolls in scrolled so it stands 4px inside the area's top
    // edge, or its bottom one where the top cannot be reached, whole, where scrolling only as far as it needs
    // would leave it. el: an expression for that element, run with the keys still where they are.
    const edge = async (el, words) => {
      const side = await p.evaluate(`(()=>{const t=${el};${AREA.replace('const a=document.activeElement', 'const a=t')}
        const r=()=>t.getBoundingClientRect();scroll(r().top-areaTop-4);if(Math.abs(r().top-areaTop-4)<=1)return 'top';
        scroll(r().bottom-(areaBottom-4));return Math.abs(r().bottom-(areaBottom-4))<=1?'bottom':null})()`);
      assert.ok(side, `${words}: before the key, what it goes to stands 4px inside its area's top or bottom edge`);
    };
    // ↓ or ↑ along the outline from where the keys are to its end, each row by the rule; one already a tenth
    // inside scrolls nothing.
    // Once what the key set off is still: the area's scroll and height the same three frames running.
    const calm = () => p.evaluate("new Promise(done=>{let last='',same=0;const f=()=>{const r=document.activeElement?.closest('.rail'),now=(r?r.scrollTop+','+r.scrollHeight:'')+'|'+scrollY+','+document.documentElement.scrollHeight;if(now===last){if(++same>=3)return done(true)}else{same=0;last=now}requestAnimationFrame(f)};requestAnimationFrame(f)})");
    const inTree = () => p.evaluate("Boolean(document.activeElement?.closest('#outline [role=tree]'))");
    const walk = async (key, words) => {
      const ys = [];
      await calm();
      let before = await keyed();
      for (let n = 0; n < 80; n++) {
        await p.key(key);
        await calm();
        // Past the outline's end the arrows go on in the side rail (item 301): back to its end, where the walk stops.
        if (!(await inTree())) { await p.key(key === 'ArrowDown' ? 'ArrowUp' : 'ArrowDown'); await calm(); assert.equal((await keyed()).at, before.at, `${words}: the key back from past the outline's end comes back to its end row`); break; }
        const now = await keyed();
        if (now.at === before.at) break;
        const moved = now.y - before.y, room = now.h * 0.1, was = { top: now.top + moved, bottom: now.bottom + moved };
        await roomy(`${words}, onto ${now.at}`);
        if (was.top >= room + 1.5 && was.bottom <= now.h - room - 1.5) assert.equal(moved, 0, `${words}, onto ${now.at}: a row already a tenth inside scrolls nothing: ${JSON.stringify({ was, now })}`);
        ys.push(now.y); before = now;
      }
      assert.ok(new Set(ys).size >= 3, `${words}: the outline scrolled as the keys went: ${JSON.stringify(ys)}`);
    };
    // Only the first page of dossiers is drawn on entry. Wheel down the
    // feed in overlapping steps, counting each seeded card as it comes
    // into view. No single DOM snapshot has to contain the whole topic.
    const unseen = new Set(seeded);
    const wheel = async dy => {
      const { x, y } = await p.evaluate(`(()=>{const b=document.getElementById('messages').getBoundingClientRect();
        return {x:b.left+b.width/2,y:innerHeight*0.65}})()`);
      await p.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy });
      await calm();
    };
    const stride = await p.evaluate('Math.floor(innerHeight * 0.45)');
    await until(async () => {
      if (await p.evaluate('scrollY <= 0.5')) return true;
      await wheel(-stride);
    }, 'the feed starts at the top');
    await until(async () => {
      const visible = await p.evaluate(`[...document.querySelectorAll('#messages .message-card[data-id]')].filter(card=>{
        const b=card.getBoundingClientRect();
        return card.checkVisibility({visibilityProperty:true}) && b.height>0 && b.bottom>0 && b.top<innerHeight;
      }).map(card=>card.dataset.id)`);
      for (const id of visible) unseen.delete(id);
      if (!unseen.size) return true;
      await wheel(stride);
    }, 'native scrolling reaches all fourteen seeded messages');
    const outcome = '#outline .ol-outcome[data-workspace-id="w1"]';
    if (!await p.evaluate(`document.querySelector('${outcome}').hasAttribute('data-open')`))
      await press(p, outcome + ' .ol-disclosure');
    await until(() => p.evaluate(`Boolean(document.querySelector('${outcome} a[data-topic-id="${place}"]')?.getClientRects().length)`),
      'the active topic row is drawn in the expanded outline');
    await tabToOutline(p);
    assert.equal(await keyedAt(p), 'topic:' + place, 'Tab reaches the outline on the topic being read');
    // The seven-row fold and More topics are separate. Expose the long
    // list only after checking where Tab lands on a fresh visit.
    const expand = outcome + ' .ol-topic-more[aria-expanded=false]';
    const more = outcome + ' .ol-core-more:not([disabled])';
    const drawn = selector => p.evaluate(`Boolean(document.querySelector('${selector}')?.getClientRects().length)`);
    const rows = () => p.evaluate(`[...document.querySelectorAll('${outcome} a[data-topic-id^="${place}"]')].filter(e=>e.checkVisibility()).length`);
    await until(async () => await rows() >= 20 || await drawn(expand), 'the quiet topic fold has settled');
    if (await drawn(expand)) await press(p, expand);
    await until(async () => await rows() >= 25 || await drawn(more), 'the outline offers the remaining topics');
    if (await rows() < 25) await press(p, more);
    await until(async () => await rows() >= 25, 'the full set of seeded topic rows is available to the keys');
    // More topics can disappear after loading the last page.
    await p.evaluate(`document.querySelector('${outcome} a[data-topic-id="${place}"]').focus({preventScroll:true})`);
    await p.key('Home');
    await walk('ArrowDown', '↓ down the outline');
    await walk('ArrowUp', '↑ up the outline');
    // → into the messages and ← back: the outline takes the keys to the topic's row, scrolled to the rule.
    await p.key('End'); await p.key('Home');
    for (let n = 0; n < 80 && await keyedAt(p) !== 'topic:' + place; ++n) await p.key('ArrowDown');
    assert.equal(await keyedAt(p), 'topic:' + place, 'the keys returned to the seeded topic');
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^message:/, '→ goes into the messages');
    const message = await keyedAt(p);
    await edge(`document.querySelector('#outline a[data-topic-id="${place}"]')`, '←');
    await p.key('ArrowLeft');
    assert.equal(await keyedAt(p), 'topic:' + place, '← comes back to the topic\'s row');
    await roomy('← back to the outline, from its rail\'s edge');
    // → back into the messages, the message the keys left standing at the window's edge.
    await edge(`document.querySelector('#messages [data-id="${message.slice(8)}"]')`, '→');
    await p.key('ArrowRight');
    assert.equal(await keyedAt(p), message, '→ comes back to the message the keys left');
    await roomy('→ back into the messages, from the window\'s edge');
    // Up to the message at the top, then ↑ onto the header's buttons, each standing at the window's top edge.
    const first = await p.evaluate("[...document.querySelectorAll('#messages [data-id]')].find(e=>e.checkVisibility()).dataset.id");
    for (let n = 0; n < 40 && await keyedAt(p) !== 'message:' + first; ++n) await p.key('ArrowUp');
    assert.equal(await keyedAt(p), 'message:' + first, '↑ reaches the message at the top');
    // Unpin the view bar before choosing its first control. The compact
    // title disappears when we place the row just inside the scrolling area.
    await p.evaluate("scrollTo({top:0,behavior:'instant'})");
    await until(() => p.evaluate("!document.querySelector('#main > .topic-header-bar[data-pinned]')"), 'the full header is visible');
    const lowestHeaderControl = `(() => {
      const selectors = ['#main > .feed-filters button', '#main > #outline-elsewhere',
        '#main > .topic-header-bar :is(button, a[href])', '#main > .topic-header :is(button, a[href])'];
      return selectors.flatMap(selector => [...document.querySelectorAll(selector)])
        .find(control => control.checkVisibility() && !control.disabled && !control.closest('[inert]'));
    })()`;
    await edge(lowestHeaderControl, '↑ onto the lowest header row');
    await p.key('ArrowUp');
    assert.equal(await p.evaluate(`document.activeElement === ${lowestHeaderControl}`), true,
      '↑ reaches the first control in the lowest header row');
    await roomy('↑ onto the lowest header row, from the window’s top edge');
    // New dossier lives in the Dock. Rename and This topic are neighbors
    // in the title row, above the sticky view tabs.
    await p.evaluate("document.getElementById('topic-title-rename').focus({preventScroll:true})");
    assert.equal(await keyedAt(p), 'topic-title-rename', 'the Rename pencil has the keys');
    await edge("document.getElementById('topic-menu')", '→ along the header');
    await p.key('ArrowRight');
    assert.equal(await keyedAt(p), 'topic-menu', '→ goes to the next button');
    await roomy('→ along the header\'s buttons, from the window\'s top edge');
    await edge("document.getElementById('topic-title-rename')", '← along the header');
    await p.key('ArrowLeft');
    assert.equal(await keyedAt(p), 'topic-title-rename', '← goes to the button before');
    await roomy('← along the header\'s buttons, from the window\'s top edge');
    // ↓ from the lowest row returns to the first message at the window's top edge.
    await p.evaluate(`${lowestHeaderControl}.focus({preventScroll:true})`);
    await edge(`document.querySelector('#messages [data-id="${first}"]')`, '↓ from the header');
    await p.key('ArrowDown');
    assert.equal(await keyedAt(p), 'message:' + first, '↓ from the header goes to the message at the top');
    await roomy('↓ from the header\'s buttons, from the window\'s top edge');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // Item 384: on the Outcomes home a press on an outcome opens its Conversation, and the home has no heading of its own.
  // Last, so the outcome it adds lengthens no outline the cases before it press in.
  await check('rail on the Outcomes home a press on an outcome opens its Conversation, and so does Return on its row; one with no Conversation opens its page, and the home has no Outcomes heading', async () => {
    await control({ method: 'older_outcome', workspace_id: 'rail-home-older', title: 'Home older outcome', topic_id: 'rail-home-older-topic', topic_title: 'Home older topic' });
    const row = id => `#workspaces a[data-workspace-id="${id}"]`;
    const press = async (p, size, selector) => {
      await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
      if (SIZES[size].mobile) await tap(p, selector); else await p.point(selector);
    };
    // The home lists twenty outcomes at a time, and the cases before this one made many: More until each is listed.
    const listed = async (p, size, ids, label) => {
      for (let page = 0; page < 20; page++) {
        const missing = await until(() => p.evaluate(`document.body?.dataset.ready==="true" && document.querySelector('#workspaces a') ? ${JSON.stringify(ids.map(row))}.filter(s=>!document.querySelector(s)).length + (document.querySelector('#more-workspaces')?.hidden === false ? ':more' : ':end') : null`).catch(() => null), label);
        if (missing.startsWith('0:')) return;
        assert.ok(missing.endsWith(':more'), `${label}: ${ids} are not all on the list, and it has no more`);
        const shown = await p.evaluate(`document.querySelectorAll('#workspaces a').length`);
        await press(p, size, '#more-workspaces');
        await until(() => p.evaluate(`document.querySelectorAll('#workspaces a').length > ${shown}`), label + ': More lists more');
      }
      assert.fail(label + ': never listed');
    };
    const landed = (p, search) => until(() => p.evaluate(`document.body?.dataset.ready==="true" && location.search===${JSON.stringify(search)}`).catch(() => false), 'the page reached is ' + search);
    for (const size of ['laptop', 'phone']) {
      let h = await open(`rail-home-press-${size}`, '/', size);
      await listed(h, size, ['w1', 'rail-home-older'], size + ': the outcomes are listed');
      const heading = await h.evaluate(`(()=>{const shown=e=>Boolean(e)&&e.getClientRects().length>0;return {header:shown(document.querySelector('#main > .topic-header')),title:shown(document.getElementById('topic-title')),
        line:shown(document.getElementById('topic-description')),list:document.getElementById('outcomes-heading').textContent}})()`);
      assert.deepEqual(heading, { header: false, title: false, line: false, list: 'Your outcomes' }, size + ': no Outcomes heading or line under it; the list is the page');
      assert.deepEqual(await h.evaluate(`[${JSON.stringify(row('w1'))},${JSON.stringify(row('rail-home-older'))}].map(s=>document.querySelector(s).getAttribute('href'))`),
        ['?conversation=w1', '?workspace=rail-home-older'], size + ': each row\'s link names where a press goes');
      await shot(h, `rail-home-press-${size}`);
      await press(h, size, row('w1'));
      await landed(h, '?conversation=w1');
      assert.equal(await h.evaluate(`document.body.classList.contains('conversation-page') && document.getElementById('topic-title').textContent`), 'Conversation', size + ': a press on an outcome opens its Conversation');
      assert.deepEqual(h.errors, []); await h.close();
      h = await open(`rail-home-older-${size}`, '/', size);
      await listed(h, size, ['rail-home-older'], size + ': the older outcome is listed');
      await press(h, size, row('rail-home-older'));
      await landed(h, '?workspace=rail-home-older');
      assert.equal(await h.evaluate(`document.getElementById('topic-title').textContent`), 'Home older outcome', size + ': an outcome with no Conversation opens its page');
      assert.deepEqual(h.errors, []); await h.close();
    }
    // The keys: Return on a focused row opens the outcome's Conversation too.
    const k = await open('rail-home-return', '/', 'laptop');
    await listed(k, 'laptop', ['w1'], 'the outcomes are listed');
    await k.evaluate(`document.querySelector(${JSON.stringify(row('w1'))}).focus()`);
    await k.key('Enter');
    await landed(k, '?conversation=w1');
    assert.deepEqual(k.errors, []); await k.close();
  });

  // Item 464: the outcome's Notebook leaves the side rail, pencil and all. The right rail lists it on a topic and a
  // Conversation (notebook_pages_native.mjs), and the outcome's own page after its topics. Two outcomes of the
  // person's: one with a page (which the side rail listed under its topics), one with none (where it kept its heading
  // and its pencil for the person, who may write it).
  const notebookOutcomes = async () => {
    for (const [outcome, topic] of [['rail-nb-o', 'rail-nb-t'], ['rail-nb-none', 'rail-nb-none-t']]) {
      await control({ method: 'light_outcome', outcome, title: outcome === 'rail-nb-o' ? 'Notebook outcome' : 'Empty Notebook outcome', topic: { id: topic, title: topic === 'rail-nb-t' ? 'Notebook topic' : 'Empty Notebook topic' } });
    }
    await control({ method: 'outcome_reference', operation_id: 'rail-nb-page', item_id: 'rail-nb-page', workspace_id: 'rail-nb-o', title: 'Rail plan', body: 'The plan the rail no longer lists.' });
  };
  // Whatever of the outcome's Notebook the side rail holds: its section, a pencil, a page's row, the heading's words
  // anywhere in it, and the page's title shown in it.
  const sideNotebook = p => p.evaluate(`(()=>{const r=document.getElementById('rail'),v=e=>e.checkVisibility();
    return {parts:r.querySelectorAll('#outcome-references, .notebook-create, .reference, .ol-notes').length,
      words:[...r.querySelectorAll('*')].filter(e=>v(e)&&[...e.childNodes].some(n=>n.nodeType===3&&/Outcome Notebook|Rail plan|More pages/.test(n.textContent))).length}})()`);
  // Every transition and animation on the page that ends has run its course (each one's finished promise); one that
  // repeats for ever (a light's pulse) never finishes and is left out.
  const settledMotion = p => p.evaluate('Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime !== Infinity).map(a => a.finished.catch(() => null))).then(() => true)');
  const SIZE_464 = { laptop: SIZES.laptop, 390: SIZES.phone, 375: { width: 375, height: 760, deviceScaleFactor: 2, mobile: true }, 320: { width: 320, height: 700, deviceScaleFactor: 2, mobile: true } };
  const openAt = (name, url, size, theme) => page(name, null, true, { url: facts.origin + url, beforeNavigate: async q => {
    await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await q.send('Emulation.setDeviceMetricsOverride', SIZE_464[size]);
    if (SIZE_464[size].mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  } });

  // The header's pills in each state "☰ Outcomes" has (item 516), its count hidden or shown and its waiting light off or
  // on: nothing new and nothing waiting, a one-digit count, a one-digit count with the light, a two-digit count with the
  // light, a two-digit count without it, and the light alone. On a phone the
  // two rail buttons share the action row and the outcome name is below them.
  // The medium desktop width keeps the right rail button beside the name.
  await check('rail the header at 320, 375, 390, a narrow laptop and a laptop, light and dark, keeps both rails reachable and fits the viewport as unread counts and waits change', async () => {
    const send = (operation, words, options = {}) => control({ method: 'agent_message',
      operation_id: operation, body: words, topic_id: 'rail-head-t',
      divergence_reason: 'Separate fixture message for measuring the header.', ...options });
    const news = async (from, to) => {
      for (let n = from; n < to; n++) {
        await send(`rail-head-${n}`, `News ${n} for the header`, {
          whole_topic: true, post_args: { intent: 'tell', addressees: [facts.actor],
            divergence_reason: 'A new fixture message for measuring the header count.' }
        });
      }
    };
    const ask = (operation, words, read = false) => send(operation, words, { whole_topic: true, read,
      post_args: { intent: 'ask', addressees: [facts.actor], go_ahead: false,
        divergence_reason: 'Separate fixture question for measuring the header.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{
          actor_id: facts.actor, text: words, options: ['Yes', 'No'], default: 'No', reason: null
        }] }
      }
    });
    const answer = (operation, words, question) => control({ method: 'agent_message',
      operation_id: operation, body: words, topic_id: 'rail-head-t', sender: 'person',
      reply_to: question.result.message_id, reply_without_quote: 'Answers the fixture question.' });
    const SIZE_HEAD = { ...SIZE_464, 1024: { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false } };
    const openHead = (name, size, theme, { path = '/?topic=t1', highlight = null, greyPills = false } = {}) => page(name, null, true, { url: facts.origin + path, beforeNavigate: async q => {
      await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      await q.send('Emulation.setDeviceMetricsOverride', SIZE_HEAD[size]);
      if (SIZE_HEAD[size].mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      if (highlight !== null) await q.send('Page.addScriptToEvaluateOnNewDocument', { source: `
        localStorage.setItem('theseus-highlight', ${JSON.stringify(String(highlight))});
        ${greyPills ? "localStorage.setItem('theseus-agent-pills', 'grey');" : "localStorage.removeItem('theseus-agent-pills');"}
      ` });
    } });
    // Earlier checks leave news and questions in other outcomes, and "☰ Outcomes" totals every outcome the outline has
    // read; so the case starts by having the person read them. Each open topic with news, and then the Conversation of
    // an outcome that still has some, gets a post from the person that reads it through (and answers its asks). Then
    // each question an outcome's light still names, one at a time: an ask gets the person's reply (a Conversation's
    // next ask then waits), and a wait someone said is said otherwise. Each question is handled once; one that comes
    // back fails the case, naming it.
    const asks = item => item?.light?.light === 'waiting' && item.light.short?.kind === 'asks' ? item.light.short.count : 0;
    const busy = async () => { const listed = await view('workspaces', { limit: 100 });
      assert.equal(listed.next_cursor ?? null, null, 'every outcome is on one page of the list');
      return listed.items.filter(item => item.unread > 0 || asks(item) > 0); };
    const settle = async () => {
      const read = topic => control({ method: 'agent_message', operation_id: `rail-head-read-${topic}`, sender: 'person', topic_id: topic, whole_topic: true, read: true, body: 'Read, thanks.' });
      for (const item of await busy()) for (const topic of (await view('workspace_topics', { workspace_id: item.id, limit: 100 })).items)
        if (topic.unread > 0) await read(topic.id);
      for (const item of await busy()) if (item.unread > 0) await read((await view('conversation', { workspace_id: item.id })).conversation.topic_id);
      const handled = new Set();
      for (let [item] = await busy(); item; [item] = await busy()) {
        const question = (await view('outcome_light', { workspace_id: item.id })).facts.find(fact => fact.kind === 'ask');
        assert.ok(question, `${item.id} has nothing new and nothing waiting once read (${JSON.stringify(item)})`);
        const key = question.message_id ?? `said ${question.topic_id}`;
        assert.ok(!handled.has(key), `${item.id}: the question ${key} still waits once handled`);
        handled.add(key);
        if (question.message_id) await control({ method: 'agent_message', operation_id: `rail-head-answer-${question.message_id}`, sender: 'person', topic_id: question.topic_id, reply_to: question.message_id, read: true, body: 'Answered.' });
        else await control({ method: 'topic_state', operation_id: `rail-head-active-${question.topic_id}`, topic_id: question.topic_id, args: { state: 'active' } });
      }
    };
    // The actual control boxes and the visible number of text lines.
    const header = p => p.evaluate(`(()=>{const el=id=>document.getElementById(id),c=el('rail-open');
      const lines=e=>{const mids=[];const walk=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);for(let n=walk.nextNode();n;n=walk.nextNode()){
        if(!n.textContent.trim())continue;const r=document.createRange();r.selectNodeContents(n);for(const b of r.getClientRects())if(b.width>0)mids.push(b.top+b.height/2);}
        mids.sort((a,b)=>a-b);return mids.filter((m,i)=>i===0||m-mids[i-1]>8).length;};
      const part=e=>{if(!e||!e.getClientRects().length)return null;const b=e.getBoundingClientRect();
        return {left:b.left,right:b.right,top:Math.round(b.top),bottom:Math.round(b.bottom),mid:Math.round(b.top+b.height/2),
          width:b.width,half:b.height/2,clipped:e.scrollWidth>e.clientWidth+1,lines:lines(e)};};
      const badge=c.querySelector('.unread-count'), lamp=c.querySelector('.outcome-light');
      const railLamp=document.querySelector('#outline-only-waiting .outcome-light');
      const line=el('outline-elsewhere');
      return {fresh:Number(document.querySelector('#outline-only-new .n')?.textContent??0),
        waiting:Number(document.querySelector('#outline-only-waiting .n')?.textContent??0),
        dot:part(badge), dotTextSize:badge&&getComputedStyle(badge).fontSize,
        waitBadge:part(lamp), waitText:lamp&&getComputedStyle(lamp,'::before').content,
        waitFill:lamp&&getComputedStyle(lamp).backgroundColor, waitInk:lamp&&getComputedStyle(lamp).color,
        highlight:document.documentElement.dataset.highlight,
        railWaitFill:railLamp&&getComputedStyle(railLamp).backgroundColor,
        label:c.getAttribute('aria-label'), elsewhere:line&&!line.hidden?line.textContent:'',
        rows:[...document.querySelectorAll('#outline .ol-outcome')].map(li=>li.dataset.workspaceId),
        outcomes:part(c),pages:part(el('things-open')),name:part(el('workspace-name')),
        phoneRow:part(document.querySelector('.phone-header-controls')),scroll:document.documentElement.scrollWidth,width:innerWidth};})()`);
    // The element whose box ends furthest right, each box cut at the right edge of every box around it (below the
    // body) that clips its overflow, as it is drawn.
    const rightmost = p => p.evaluate(`(()=>{const cut=e=>{let r=Infinity;for(let a=e.parentElement;a&&a!==document.body;a=a.parentElement)
        if(getComputedStyle(a).overflowX!=='visible')r=Math.min(r,a.getBoundingClientRect().right);return r;};
      let far={right:-Infinity,what:null};for(const e of document.body.querySelectorAll('*')){
        if(!e.getClientRects().length||getComputedStyle(e).visibility==='hidden')continue;const right=Math.min(e.getBoundingClientRect().right,cut(e));
        if(right>far.right)far={right,what:e.tagName.toLowerCase()+(e.id?'#'+e.id:'')+(e.classList[0]?'.'+e.classList[0]:'')};}
      return far;})()`);
    const sameLine = (a, b) => Math.abs(a.mid - b.mid) < Math.min(a.half, b.half);
    const failed = [];
    // Wait for the outline to read these outcomes before measuring counts.
    const measure = async ({ state, is, rows = ['w1', 'rail-head-o'] }) => {
      for (const size of [320, 375, 390, 1024, 'laptop']) for (const theme of ['light', 'dark']) {
        const at = `${state}, ${size} ${theme}`, phone = SIZE_HEAD[size].mobile;
        const p = await openHead(`rail-head-${state.replace(/\W+/g, '-')}-${size}-${theme}`, size, theme);
        // Wait for the expanded counts before checking the compact badge.
        let last = null;
        const seen = await until(async () => { const h = last = await header(p); return is(h) && rows.every(id => h.rows.includes(id)) && (size === 'laptop' || h.pages) && h; }, `${at}: "☰ Outcomes" shows ${state}, and the header is drawn`)
          .catch(error => { throw Error(`${error.message} (last drawn: ${JSON.stringify(last)})`); });
        const far = await rightmost(p);
        const drawn = JSON.stringify({ ...seen, far }), screen = SIZE_HEAD[size].width;
        try {
          assert.ok(far.right <= screen + 0.5, `${at}: nothing scrolls sideways: ${far.what} ends at ${far.right}, past the right edge of the ${screen}px screen (scrollWidth ${seen.scroll}, innerWidth ${seen.width}) (${drawn})`);
          assert.ok(seen.scroll <= screen && seen.width <= screen, `${at}: no sideways scroll (${seen.scroll}, ${seen.width}, ${screen})`);
          if (phone) {
            const { outcomes, pages, name, phoneRow } = seen;
            assert.ok(outcomes && pages && phoneRow, `${at}: both rail buttons show in the phone row (${drawn})`);
            for (const button of [outcomes, pages]) {
              assert.ok(button.left >= 0 && button.right <= screen, `${at}: the button fits on screen (${drawn})`);
              assert.equal(button.width, 44, `${at}: both rail buttons keep their size (${drawn})`);
            }
            assert.equal(outcomes.mid, pages.mid, `${at}: both rail buttons stay on the same line (${drawn})`);
            assert.ok(phoneRow.bottom <= name.top, `${at}: the outcome name is below the controls (${drawn})`);
            const { fresh, waiting, dot, dotTextSize, waitBadge, waitText, label, elsewhere } = seen;
            assert.equal(Boolean(waitBadge), waiting > 0, `${at}: waiting shows its count`);
            assert.equal(Boolean(dot), fresh > 0 && waiting === 0, `${at}: New shows its dot when nothing waits`);
            if (waitBadge) assert.equal(waitText, JSON.stringify(String(waiting)), `${at}: the badge prints the waiting count`);
            if (dot) assert.deepEqual([dot.width, dot.half * 2, dotTextSize], [8, 8, '0px'], `${at}: the New mark is an unnumbered dot`);
            assert.equal(label, ['Outcomes and topics', fresh ? `${fresh} new` : '', waiting ? `${waiting} waiting on you` : '']
              .filter(Boolean).join(', '), `${at}: the accessible name includes both counts`);
            if (fresh) assert.ok(elsewhere.includes(`${fresh} new in`), `${at}: the line retains the New count`);
            if (waiting) assert.ok(elsewhere.includes(`${waiting} waiting on you`), `${at}: the line retains the waiting count`);
          } else if (size === 1024) {
            assert.equal(seen.outcomes, null, `${at}: no "☰ Outcomes" with the outline beside the page (${drawn})`);
            assert.ok(seen.pages.right <= screen && !seen.pages.clipped && seen.pages.lines === 1 && sameLine(seen.pages, seen.name), `${at}: "Pipeline & pages" is whole on the name's line (${drawn})`);
            assert.equal(seen.name.clipped, false, `${at}: with room, the outcome's name is whole (${drawn})`);
          } else {
            assert.deepEqual([seen.outcomes, seen.pages], [null, null], `${at}: neither pill with both rails beside the page (${drawn})`);
            assert.equal(seen.name.clipped, false, `${at}: the outcome's name is whole (${drawn})`);
          }
          assert.ok(seen.name && seen.name.width > 0, `${at}: the outcome's name keeps a place in the header (${drawn})`);
          assert.deepEqual(p.errors, [], `${at}: no page errors`);
        } catch (error) {
          if (!(error instanceof assert.AssertionError)) throw error;
          failed.push(error.message);
        }
        await shot(p, `rail-head-${state.replace(/\W+/g, '-')}-${size}-${theme}`);
        await p.close();
      }
    };
    await settle();
    await measure({ state: 'nothing', is: h => h.fresh === 0 && h.waiting === 0, rows: ['w1'] });
    await control({ method: 'light_outcome', outcome: 'rail-head-o', title: 'Header outcome', topic: { id: 'rail-head-t', title: 'Header topic' } });
    await news(0, 3);
    await measure({ state: 'New alone', is: h => h.fresh >= 1 && h.fresh <= 9 && h.waiting === 0 });
    const question = await ask('rail-head-ask', 'Which header do we keep?');
    await measure({ state: 'New and waiting', is: h => h.fresh >= 1 && h.fresh <= 9 && h.waiting === 1 });
    await news(3, 10);
    await measure({ state: 'two digits of New and waiting', is: h => h.fresh >= 10 && h.fresh <= 99 && h.waiting === 1 });
    await answer('rail-head-answer', 'This one.', question);
    await measure({ state: 'two digits of New alone', is: h => h.fresh >= 10 && h.fresh <= 99 && h.waiting === 0 });
    // A second question, which the person reads through and has not answered: the light with the count hidden.
    const readQuestion = await ask('rail-head-ask-read', 'And which footer?', true);
    await measure({ state: 'waiting alone', is: h => h.fresh === 0 && h.waiting === 1 });
    const livePhone = await openHead('rail-head-live-badge', 390, 'light', { highlight: 4 });
    await news(10, 11);
    const both = await until(async () => {
      const h = await header(livePhone);
      return h.fresh === 1 && h.waiting === 1 && h.waitBadge && !h.dot && h;
    }, 'a directed message updates New while the waiting badge stays visible');
    assert.equal(both.label, 'Outcomes and topics, 1 new, 1 waiting on you');
    assert.equal(both.highlight, 'blue');
    assert.deepEqual([both.waitFill, both.waitInk], ['rgb(76, 154, 255)', 'rgb(27, 20, 4)']);
    await shot(livePhone, 'rail-head-topic-waiting-blue');
    await tap(livePhone, '#rail-open');
    await until(async () => (await drawer(livePhone)).open, 'the outline opens with both counts');
    assert.equal(await livePhone.evaluate(`document.querySelector('#outline-only-new').textContent.trim()`), '1 new');
    assert.equal(await livePhone.evaluate(`document.querySelector('#outline-only-waiting').textContent.trim()`), '1 waiting on you');
    await answer('rail-head-answer-read', 'The short one.', readQuestion);
    await until(async () => {
      const h = await header(livePhone);
      return h.fresh === 1 && h.waiting === 0 && h.dot && !h.waitBadge;
    }, 'answering the Ask reveals the New dot without reopening the page');
    await send('rail-head-live-clear', 'Read, thanks.', { sender: 'person', whole_topic: true, read: true });
    await until(async () => {
      const h = await header(livePhone);
      return h.fresh === 0 && h.waiting === 0 && !h.dot && !h.waitBadge;
    }, 'reading the message clears the dot without reopening the page');
    assert.deepEqual(livePhone.errors, []);
    await livePhone.close();
    const outcomeAsk = await ask('rail-head-outcome-ask', 'Which outcome?', true);
    await news(11, 12);
    const swatches = [
      ['red', 0], ['orange', 1], ['yellow', 2], ['green', 3], ['violet', 5], ['white', 6],
      ['salmon', 0, true], ['apricot', 1, true], ['butter', 2, true], ['sage', 3, true],
      ['sky', 4, true], ['lavender', 5, true],
    ];
    for (const [name, highlight, greyPills] of swatches) {
      const swatch = await openHead(`rail-head-${name}`, 390, 'dark', { path: '/?workspace=w1', highlight, greyPills });
      const seen = await until(async () => {
        const h = await header(swatch);
        return h.highlight === name && h.fresh === 1 && h.waiting === 1 && h.waitBadge && !h.dot && h;
      }, `the outcome home shows its ${name} waiting badge`);
      assert.equal(seen.waitFill, seen.railWaitFill, `${name} matches the waiting light in the rail`);
      assert.equal(seen.waitInk, 'rgb(27, 20, 4)', `${name} has legible waiting badge digits`);
      observations.push({ name: 'phone outline waiting badge', highlight: name, fill: seen.waitFill, ink: seen.waitInk });
      if (name === 'butter' || name === 'red' || name === 'white') await shot(swatch, `rail-head-workspace-waiting-${name}`);
      assert.deepEqual(swatch.errors, []);
      await swatch.close();
    }
    const workspacePhone = await openHead('rail-head-workspace-badge', 390, 'dark', { path: '/?workspace=w1', highlight: 4 });
    const workspaceBoth = await until(async () => {
      const h = await header(workspacePhone);
      return h.fresh === 1 && h.waiting === 1 && h.waitBadge && !h.dot && h;
    }, 'the outcome home shows the same waiting badge ahead of New');
    assert.equal(workspaceBoth.label, 'Outcomes, 1 new, 1 waiting on you');
    assert.equal(workspaceBoth.highlight, 'blue');
    assert.deepEqual([workspaceBoth.waitFill, workspaceBoth.waitInk], ['rgb(76, 154, 255)', 'rgb(27, 20, 4)']);
    observations.push({ name: 'phone outline waiting badge', highlight: 'blue', fill: workspaceBoth.waitFill, ink: workspaceBoth.waitInk });
    await shot(workspacePhone, 'rail-head-workspace-waiting-blue');
    await answer('rail-head-outcome-answer', 'This outcome.', outcomeAsk);
    await until(async () => {
      const h = await header(workspacePhone);
      return h.fresh === 1 && h.waiting === 0 && h.dot && !h.waitBadge;
    }, 'the outcome home also reveals the New dot');
    await shot(workspacePhone, 'rail-head-workspace-new-blue');
    await send('rail-head-outcome-clear', 'Read, thanks.', { sender: 'person', whole_topic: true, read: true });
    await until(async () => {
      const h = await header(workspacePhone);
      return h.fresh === 0 && h.waiting === 0 && !h.dot && !h.waitBadge;
    }, 'reading the message also clears the dot from the outcome home');
    assert.deepEqual(workspacePhone.errors, []);
    await workspacePhone.close();
    assert.equal(failed.length, 0, `${failed.length} of 60 measurements failed:\n${failed.join('\n')}`);
  });

  await check('rail the side rail shows no Outcome Notebook on a topic, a Conversation, a pipeline page or the outcome\'s page, with pages or none, at 320 375 390 and a laptop, light and dark', async () => {
    await notebookOutcomes();
    await control({ method: 'pipeline', kind: 'pipeline.configure', operation_id: 'rail-nb-pipeline', target: { workspace_id: 'rail-nb-o' }, workspace_id: 'rail-nb-o', args: { enabled: true } });
    const places = [['topic', '/?topic=rail-nb-t'], ['conversation', '/?conversation=rail-nb-o'], ['empty', '/?topic=rail-nb-none-t'], ['pipeline', '/?pipeline=rail-nb-o'], ['outcome', '/?workspace=rail-nb-o']];
    for (const size of ['laptop', 390, 375, 320]) for (const theme of ['light', 'dark']) for (const [kind, url] of places) {
      // The pipeline page and the outcome's page, which keep the side rail they had, at the widest and narrowest.
      if (['pipeline', 'outcome'].includes(kind) && ![ 'laptop', 320].includes(size)) continue;
      const at = `${kind} ${size} ${theme}`, phone = SIZE_464[size].mobile;
      const p = await openAt(`rail-nb-${kind}-${size}-${theme}`, url, size, theme);
      // Drawn as far as it goes: a feed page's outline holds its topics; the pipeline page's rail its topics; the
      // outcome's page lists its pages after its topics in the page itself.
      await until(() => p.evaluate(kind === 'outcome' ? `document.body?.dataset.ready==='true' && Boolean(document.querySelector('#outcome-page #outcome-references-list .reference'))`
        : kind === 'pipeline' ? `document.body?.dataset.ready==='true' && Boolean(document.querySelector('#rail #topics a[data-topic-id=rail-nb-t]'))`
        : `document.body?.dataset.ready==='true' && Boolean(document.querySelector('#topic-navigation a[data-topic-id]')) && (!matchMedia('(min-width: 1181px)').matches || document.querySelector('#things .things-sections')?.getAttribute('aria-busy')!=='true')`).catch(() => false), at + ': the page is drawn');
      if (phone && kind !== 'outcome') {
        await tap(p, '#rail-open');
        await until(async () => (await drawer(p)).open, at + ': the side rail opens over the page');
      }
      assert.deepEqual(await sideNotebook(p), { parts: 0, words: 0 }, at + ': the side rail holds nothing of the outcome\'s Notebook');
      const width = await p.evaluate('[document.documentElement.scrollWidth, innerWidth]');
      assert.ok(width[0] <= width[1], `${at}: no sideways scroll (${width})`);
      if (['topic', 'conversation'].includes(kind)) {
        // The outcome's page is on the right rail instead: on the Conversation from the start, on a topic one tap away.
        if (phone) {
          await tap(p, '#rail-close');
          await until(async () => !(await drawer(p)).open, at + ': the side rail closes');
          await settledMotion(p);
        }
        if (!await p.evaluate("matchMedia('(min-width: 1181px)').matches")) {
          await (phone ? tap(p, '#things-open') : p.point('#things-open'));
          await until(() => p.evaluate("document.documentElement.hasAttribute('data-things-open')"), at + ': the right rail opens');
          // The sheet slides up from the bottom: a finger aims once it has come to rest.
          await settledMotion(p);
        }
        if (kind === 'topic') {
          const chip = '#things .things-scope .chip:last-child';
          await until(() => p.evaluate("!document.querySelector('#things .things-scope').hidden && document.querySelector('#things .things-sections')?.getAttribute('aria-busy')!=='true'"), at + ': the right rail has read');
          await (phone ? tap(p, chip) : p.point(chip));
          await until(() => p.evaluate(`document.querySelector(${JSON.stringify(chip)}).getAttribute('aria-pressed')==='true'`), at + ': All of this outcome');
        }
        await until(() => p.evaluate(`Boolean(document.querySelector('#things .things-sec[data-key="notebook"] a.row[href$="page=rail-nb-page"]')?.checkVisibility())`), at + ': the right rail lists the page');
        await shot(p, `rail-nb-${kind}-${size}-${theme}-things`);
      } else if (kind === 'outcome') {
        assert.equal(await p.evaluate(`document.querySelector('#topic-navigation').compareDocumentPosition(document.querySelector('#outcome-references'))===Node.DOCUMENT_POSITION_FOLLOWING && !document.querySelector('#rail').contains(document.querySelector('#outcome-references'))`),
          true, at + ': the outcome\'s own page lists its pages after its topics, outside any rail');
      }
      await shot(p, `rail-nb-${kind}-${size}-${theme}`);
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  await check('rail ↑ and ↓ in the outline step from the last row under an open outcome straight to the next outcome and back, with no Notebook row between, on a topic and after a move to its Conversation', async () => {
    await notebookOutcomes();
    const p = await open('rail-nb-keys', '/?topic=rail-nb-t');
    await settled(p, 'the topic is up');
    // The rows under rail-nb-o as the tree lists them, and the outcome after it.
    const span = async () => {
      const rows = (await keyTree(p)).rows, from = rows.indexOf('name:rail-nb-o');
      const next = rows.findIndex((row, n) => n > from && row.startsWith('name:'));
      assert.ok(from >= 0 && next > from, 'the outline lists the outcome and one after it: ' + rows);
      return { under: rows.slice(from, next), next: rows[next] };
    };
    // Where the keys are, and whether what holds the focus is a row on show in the outline.
    const keyed = async () => ({ at: await keyedAt(p), live: await p.evaluate("(e=>Boolean(e&&e.isConnected&&e.checkVisibility()&&e.closest('#outline')&&e.getAttribute('role')==='treeitem'))(document.activeElement)") });
    const walk = async (start, label) => {
      const { under, next } = await span();
      assert.deepEqual(under.filter(row => /^outline:(|Rail plan|More pages|.*Notebook.*)$/.test(row)), [], `${label}: no Notebook row under the outcome: ${under}`);
      // ↓ from where the keys are visits every row after it in turn, skipping none, to the next outcome.
      const seen = [];
      for (let n = 0; n <= under.length && (await keyedAt(p)) !== next; n++) { await p.key('ArrowDown'); const k = await keyed(); assert.ok(k.live, `${label}: ↓ lands on a row on show, not ${k.at}`); seen.push(k.at); }
      assert.deepEqual(seen, [...under.slice(under.indexOf(start) + 1), next], `${label}: ↓ visits each row in turn and then the next outcome`);
      // ↑ from the next outcome comes back to the last row under this one.
      await p.key('ArrowUp');
      assert.deepEqual(await keyed(), { at: under.at(-1), live: true }, `${label}: ↑ comes back to the last row under the outcome`);
      return under;
    };
    await tabToOutline(p);
    assert.equal(await keyedAt(p), 'topic:rail-nb-t', 'the keys start on the topic being read');
    await walk('topic:rail-nb-t', 'on the topic');
    // Return on the outcome's row opens its Conversation in place; the keys stay in the outline and walk the same.
    for (let n = 0; n < 12 && (await keyedAt(p)) !== 'name:rail-nb-o'; n++) await p.key('ArrowUp');
    assert.equal(await keyedAt(p), 'name:rail-nb-o');
    await p.key('Enter');
    await arrived(p, '?conversation=rail-nb-o', null, 'Return on the outcome opens its Conversation in place');
    await until(async () => (await keyedAt(p)) === 'name:rail-nb-o', 'the keys stay on the outcome');
    await settled(p, 'the Conversation is up');
    await walk('name:rail-nb-o', 'on the Conversation');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // ---- Build topics show once, in the right rail (item 297) ----
  // An outcome with a pipeline and four topics: one plain, and three a piece is
  // built in. rb-now's piece is in Now, with two new messages there, one sent
  // to the person by name; rb-review's piece is done and the topic is Ready for
  // review; rb-wait's piece is done and its agent asks the person something.
  const BUILD_AGENT = 'fixture-notebook-agent';
  const buildPipe = (operation, kind, target, args) => control({ method: 'pipeline', kind, operation_id: 'rail-build-' + operation, target, workspace_id: 'rail-build-o', args });
  let buildMade = null;
  const buildOutcome = () => (buildMade ??= (async () => {
    await control({ method: 'navigation_workspaces', workspaces: [{ id: 'rail-build-o', title: 'Build topics', team: [BUILD_AGENT] }] });
    await control({ method: 'navigation_topics', topics: [['rb-plain', 'Plain talk'], ['rb-now', 'Built now'], ['rb-review', 'Built and live'], ['rb-wait', 'Built, asking you']]
      .map(([id, title]) => ({ id, title, workspace_id: 'rail-build-o', sender: BUILD_AGENT, participants: [facts.actor] })) });
    await buildPipe('on', 'pipeline.configure', { workspace_id: 'rail-build-o' }, { enabled: true });
    await buildPipe('stages', 'pipeline.stages_set', { workspace_id: 'rail-build-o' }, { stages: [{ stage_id: 'build', name: 'Build' }] });
    const pieces = {};
    for (const topic of ['rb-now', 'rb-review', 'rb-wait']) {
      const { result: { number } } = await buildPipe('item-' + topic, 'pipeline.item_add', { workspace_id: 'rail-build-o' }, { title: 'Item for ' + topic, section: 'now', size: 'small', sources: [{ note: 'the check' }] });
      pieces[topic] = (await buildPipe('start-' + topic, 'pipeline.piece_start', { workspace_id: 'rail-build-o' }, { numbers: [number], topic_id: topic, stage_id: 'build' })).result.piece_id;
    }
    for (const topic of ['rb-review', 'rb-wait']) await buildPipe('finish-' + topic, 'pipeline.piece_finish', { piece_id: pieces[topic] }, {});
    await control({ method: 'topic_state', operation_id: 'rail-build-review', topic_id: 'rb-review', args: { state: 'review', note: 'Live in release 5' } });
    await control({ method: 'topic_state', operation_id: 'rail-build-wait-active', topic_id: 'rb-wait', args: { state: 'active', note: '' } });
    await seedMessage(control, { method: 'agent_message', operation_id: 'rail-build-new-1', sender: BUILD_AGENT, topic_id: 'rb-now', whole_topic: true, body: 'Built the first part' });
    await seedMessage(control, { method: 'agent_message', operation_id: 'rail-build-new-2', sender: BUILD_AGENT, topic_id: 'rb-now', whole_topic: true, body: 'This one is for you', post_args: { addressees: [facts.actor], intent: 'tell' } });
    await seedAsk(control, { operation_id: 'rail-build-ask', sender: BUILD_AGENT, topic_id: 'rb-wait', body: 'Which one should ship first?' }, facts.actor, ['First', 'Second']);
  })());
  // The right rail's Build topics as drawn, each with its group, its marks, the
  // line under it and its size; and the outline's topic rows of the outcome,
  // whether or not the drawer that holds them is open, with their marks.
  const buildRail = (p, outcome = 'rail-build-o') => p.evaluate(`(()=>{const shown=e=>Boolean(e)&&e.checkVisibility();
    const marks=a=>{const badge=a.querySelector('.unread-count'),state=a.querySelector('.topic-state');
      return {unread:badge?Number(badge.textContent):0,byName:Boolean(badge?.classList.contains('addressed')),state:state?state.textContent:null,mine:Boolean(state?.classList.contains('mine'))}};
    const rows=[...document.querySelectorAll('#things .things-sec[data-key=pipeline] .pipe-builds a.row')].filter(shown).map(a=>{const box=a.getBoundingClientRect();
      return {id:new URLSearchParams(a.getAttribute('href')).get('topic'),group:a.closest('ul').previousElementSibling?.textContent??null,...marks(a),
        stage:a.querySelector('.sub')?.textContent??null,current:a.getAttribute('aria-current'),height:Math.round(box.height),right:Math.round(box.right)}});
    const li=document.querySelector('#outline .ol-outcome[data-workspace-id="${outcome}"]'),outcome=li?.querySelector('.ol-adopted')??li,done=outcome?.querySelector('details.topic-group');
    const listed=[...(outcome?.querySelectorAll('.ol-topics a[data-topic-id]')??[])];
    return {rows,outline:listed.filter(a=>!a.closest('details.topic-group')).map(a=>({id:a.dataset.topicId,...marks(a)})),
      done:listed.filter(a=>a.closest('details.topic-group')===done&&shown(a)).map(a=>a.dataset.topicId),doneLabel:done&&!done.hidden?done.querySelector('summary').textContent:null,
      groups:[...document.querySelectorAll('#things .things-sec[data-key=pipeline] .pipe-label')].filter(shown).map(e=>e.textContent),
      busy:document.querySelector('#things .things-sections')?.getAttribute('aria-busy')==='true',
      things:(t=>t?[t.scrollWidth,t.clientWidth,Math.round(t.getBoundingClientRect().right)]:null)(document.getElementById('things')),scroll:[document.documentElement.scrollWidth,innerWidth],
      wide:[...document.querySelectorAll('#things *')].filter(e=>e.checkVisibility()&&e.getBoundingClientRect().right>innerWidth).slice(-4).map(e=>e.tagName.toLowerCase()+(e.id?'#'+e.id:'')+'.'+[...e.classList].join('.')+':'+e.getBoundingClientRect().right)}})()`);
  const BUILD_ROWS = [
    { id: 'rb-now', group: 'Now', unread: 2, byName: true, state: null, mine: false },
    { id: 'rb-review', group: 'Ready for review', unread: 0, byName: false, state: 'Ready for review', mine: false },
    { id: 'rb-wait', group: 'Other Build topics', unread: 1, byName: true, state: 'Waiting on you', mine: true },
  ];
  const marksOf = rows => rows.map(({ id, group, unread, byName, state, mine }) => ({ id, group, unread, byName, state, mine }));
  // The page up with its right rail on screen: beside the page on a laptop, opened from "Pipeline & pages" on a phone.
  const buildRailShown = async (p, at, phone) => {
    await until(() => p.evaluate(`document.body?.dataset.ready==='true' && Boolean(document.querySelector('#outline #topic-navigation'))`).catch(() => false), at + ': the page is up');
    if (!await p.evaluate("matchMedia('(min-width: 1181px)').matches")) {
      await (phone ? tap(p, '#things-open') : p.point('#things-open'));
      await until(() => p.evaluate("document.documentElement.hasAttribute('data-things-open')"), at + ': "Pipeline & pages" opens the right rail');
      await settledMotion(p);
    }
  };

  await check('rail on an outcome with a pipeline a Build topic shows once, in the right rail, carrying its unread count, the sent-by-name badge, Waiting on you and its state mark, and not in the outline; at 320 375 390 and a laptop, light and dark', async () => {
    await buildOutcome();
    for (const size of ['laptop', 390, 375, 320]) for (const theme of ['light', 'dark']) {
      const at = `${size} ${theme}`, phone = SIZE_464[size].mobile;
      const p = await openAt(`rail-build-${size}-${theme}`, '/?conversation=rail-build-o', size, theme);
      await buildRailShown(p, at, phone);
      const seen = await until(async () => { const now = await buildRail(p); return !now.busy && now.rows.length === 3 && now.outline.some(row => row.id === 'rb-plain') && now; }, at + ': the right rail lists the Build topics, and the outline the rest');
      assert.deepEqual(marksOf(seen.rows), BUILD_ROWS, at + ': each Build topic once, in its group, with what its outline row would carry');
      assert.match(seen.rows[0].stage, /^Build · since /, at + ': the piece in Now says its stage');
      assert.deepEqual(seen.outline.map(row => row.id), ['rb-plain'], at + ': the outline lists the outcome\'s other topic, and no Build topic');
      assert.deepEqual(seen.groups, ['Live', 'Now', 'Ready for review', 'Other Build topics'], at + ': the pipeline\'s groups');
      if (phone) for (const row of seen.rows) assert.ok(row.height >= 44, `${at}: ${row.id} is at least 44px to touch (${row.height})`);
      // The page's own header is not this case's (at 320 a two-digit count beside ☰ Outcomes can push "Pipeline & pages" past the edge in WebKit).
      assert.deepEqual(seen.wide, [], `${at}: nothing in the right rail passes the page's edge (the page is ${seen.scroll})`);
      assert.ok(seen.things[0] <= seen.things[1] && seen.rows.every(row => row.right <= seen.things[2]), `${at}: nothing in the right rail is cut or scrolls sideways (${seen.things})`);
      await shot(p, `rail-build-${size}-${theme}`);
      assert.deepEqual(p.errors, []); await p.close();
    }
    // From another outcome's topic, opened for a look with ⌘→, its topics in the outline are the outline's own list: no Build topic there either.
    const peek = await open('rail-build-peek', '/?topic=t1');
    await settled(peek, 'another outcome\'s topic is up');
    await keysTo(peek, 'name:rail-build-o');
    await peek.key('ArrowRight', 4);
    const looked = await until(async () => { const now = await buildRail(peek); return now.outline.some(row => row.id === 'rb-plain') && now; }, '⌘→ opens the outcome\'s topics in the outline');
    assert.deepEqual(looked.outline.map(row => row.id), ['rb-plain'], 'its own list in the outline leaves the Build topics to the right rail');
    assert.deepEqual(peek.errors, []); await peek.close();
    // Off, the outcome has no pipeline to show them in: every topic is back in the outline, carrying what the rail's row did, and the rail lists them not.
    const p = await openAt('rail-build-off', '/?conversation=rail-build-o', 'laptop', 'light');
    await buildRailShown(p, 'off', false);
    await until(async () => (await buildRail(p)).rows.length === 3, 'the Build topics are in the right rail');
    await buildPipe('off', 'pipeline.configure', { workspace_id: 'rail-build-o' }, { enabled: false });
    try {
      const off = await until(async () => { const now = await buildRail(p); return now.outline.length === 4 && !now.busy && !now.groups.includes('Ready for review') && now; }, 'turned off, the outline lists every topic, live');
      for (const row of BUILD_ROWS) {
        const { id, unread, byName, state, mine } = row;
        assert.deepEqual(off.outline.find(each => each.id === id), { id, unread, byName, state, mine }, `${id}: the outline's row carries what the right rail's did`);
      }
      assert.ok(!off.groups.includes('Other Build topics'), 'and the right rail shows no Build topics');
      assert.ok(off.rows.every(row => row.unread === 0 && row.state === null), 'what the pipeline still lists in Now carries no topic\'s marks, as before');
    } finally {
      await buildPipe('on-again', 'pipeline.configure', { workspace_id: 'rail-build-o' }, { enabled: true });
    }
    await until(async () => { const now = await buildRail(p); return now.rows.length === 3 && now.outline.length === 1 && now; }, 'on again, they are the right rail\'s again, live');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail a Build topic Ready for review stays in the right rail until it is marked Done, then folds into the outline\'s Done group; reopened, it is the right rail\'s again', async () => {
    await buildOutcome();
    const p = await openAt('rail-build-done', '/?conversation=rail-build-o', 'laptop', 'light');
    await buildRailShown(p, 'done', false);
    const before = await until(async () => { const now = await buildRail(p); return !now.busy && now.rows.length === 3 && now.outline.length && now; }, 'the right rail lists the Build topics');
    assert.equal(before.rows.find(row => row.id === 'rb-review')?.group, 'Ready for review', 'Ready for review, it is in the right rail');
    assert.equal(before.doneLabel, null, 'the outcome has no Done topic yet');
    await control({ method: 'topic_state', operation_id: 'rail-build-done-1', topic_id: 'rb-review', args: { state: 'done' } });
    const done = await until(async () => { const now = await buildRail(p); return !now.rows.some(row => row.id === 'rb-review') && now.doneLabel === 'Done (1)' && now; }, 'marked Done, it leaves the right rail and the outline counts it Done, live');
    assert.deepEqual(done.outline.map(row => row.id), ['rb-plain'], 'it is not among the outline\'s open topics');
    await outlineAtRest(p, 'marked Done');
    await p.point('#outline .ol-outcome[data-workspace-id="rail-build-o"] details.topic-group > summary');
    await until(async () => (await buildRail(p)).done.includes('rb-review'), 'the outline\'s Done group lists it');
    await shot(p, 'rail-build-done');
    // Reopened, it is a Build topic not Done again.
    await control({ method: 'topic_state', operation_id: 'rail-build-done-reopen', topic_id: 'rb-review', args: { state: 'active', note: '' } });
    const back = await until(async () => { const now = await buildRail(p); return now.rows.some(row => row.id === 'rb-review') && now.doneLabel === null && now; }, 'reopened, it is in the right rail again and out of the Done group');
    assert.equal(back.rows.find(row => row.id === 'rb-review').group, 'Other Build topics');
    assert.deepEqual(back.outline.map(row => row.id), ['rb-plain'], 'and still not in the outline');
    await control({ method: 'topic_state', operation_id: 'rail-build-done-review', topic_id: 'rb-review', args: { state: 'review', note: 'Live in release 5' } });
    await until(async () => (await buildRail(p)).rows.find(row => row.id === 'rb-review')?.group === 'Ready for review', 'Ready for review again');
    // The Done line is kept open on this browser for every outcome; put it back as it was.
    await p.evaluate("(()=>{for (const key of Object.keys(sessionStorage)) if (key.startsWith('aim-next.topic-lists.')) sessionStorage.removeItem(key); return true})()");
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail the keys reach a Build topic from the right rail: ↓ to its row, Return opens it in place and the keys stay on its row, marked as the topic being read, with every Build topic still listed', async () => {
    await buildOutcome();
    const p = await openAt('rail-build-keys', '/?conversation=rail-build-o', 'laptop', 'light');
    await settled(p, 'the Conversation is up');
    await until(async () => (await buildRail(p)).rows.length === 3, 'the right rail lists the Build topics');
    const start = await placeOf(p);
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^things:/, '→ from the page goes to the right rail');
    await p.key('Home');
    const name = 'things:pipeline:?topic=rb-review';
    const rows = await p.evaluate("[...document.querySelectorAll('#things [role=treeitem]')].filter(e=>e.checkVisibility()).length");
    for (let n = 0; n < rows && await keyedAt(p) !== name; ++n) await p.key('ArrowDown');
    assert.equal(await keyedAt(p), name, '↓ reaches the Build topic Ready for review');
    await p.key('Enter');
    assert.equal((await arrived(p, '?topic=rb-review', 'Built and live', 'Return opens it')).origin, start.origin, 'in place, with no load');
    await settled(p, 'the topic is up');
    await until(async () => await keyedAt(p) === name, 'the keys stay on its row');
    const there = await until(async () => { const now = await buildRail(p); return now.rows.length === 3 && now; }, 'on the topic, the right rail lists every Build topic still');
    assert.deepEqual(there.rows.map(row => [row.id, row.current]), [['rb-now', null], ['rb-review', 'page'], ['rb-wait', null]], 'its row is marked as the topic being read');
    assert.deepEqual(there.outline.map(row => row.id), ['rb-plain'], 'and the outline lists it not');
    // ↑ to the piece in Now and Return opens that one.
    await p.key('ArrowUp');
    assert.equal(await keyedAt(p), 'things:pipeline:?topic=rb-now', '↑ reaches the piece in Now');
    await p.key('Enter');
    await arrived(p, '?topic=rb-now', 'Built now', 'Return opens it');
    await until(async () => await keyedAt(p) === 'things:pipeline:?topic=rb-now', 'the keys stay on its row');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // What is new in a Build topic remains in the right rail (docs/rails.md,
  // "Counts" and "Chips"). New includes its outcome, but an expanded outcome
  // has no unread badge (1164). On a phone "Pipeline & pages" carries the
  // Build count to the sheet; each topic there keeps its own count.
  // Each count is read from Core as it stands when the case runs.
  const buildNews = async (operation, n) => {
    for (let at = 0; at < n; ++at) await seedMessage(control, { method: 'agent_message', operation_id: `rail-build-news-${operation}-${at}`, sender: BUILD_AGENT, topic_id: 'rb-now', whole_topic: true, body: `News ${operation} ${at}` });
  };
  // Core's counts: what is new in an outcome's open Build topics, summed from their own rows, and in its Conversation.
  const buildCounts = async id => {
    const builds = (await view('workspace_topics', { workspace_id: id, build: true, limit: 100 })).items;
    const conversation = (await view('conversation', { workspace_id: id })).conversation;
    return { build: builds.reduce((sum, item) => sum + (item.unread ?? 0), 0), conversation: conversation?.unread ?? 0 };
  };
  // A phone's page up: its right rail reads only once it is opened, so its sections are not waited on.
  const phoneUp = (p, what) => until(() => p.evaluate(`document.body?.dataset.ready==='true' && Boolean(document.querySelector('#outline #topic-navigation'))`).catch(() => false), what);
  // "Pipeline & pages" as drawn: its badge, its name for a screen reader, its size and its edge.
  const thingsButton = p => p.evaluate(`(()=>{const b=document.getElementById('things-open');if(!b)return null;const badge=b.querySelector('.unread-count'),box=b.getBoundingClientRect();
    return {shown:b.checkVisibility(),badge:badge&&badge.checkVisibility()?Number(badge.textContent):0,label:b.getAttribute('aria-label'),height:Math.round(box.height),right:Math.round(box.right),
      badgeRight:badge&&badge.checkVisibility()?Math.round(badge.getBoundingClientRect().right):0,
      width:innerWidth,scroll:document.documentElement.scrollWidth,sum:document.querySelector('#things .things-sec[data-key=pipeline] > summary .sum')?.textContent??null}})()`);

  await check('rail "N new" includes an outcome with Build unread without an expanded outcome badge, and the right rail keeps the Build counts', async () => {
    await buildOutcome();
    await buildNews('chip', 3);
    const p = await openAt('rail-build-chip', '/?topic=t1', 'laptop', 'light');
    await settled(p, 'another outcome\'s topic is up');
    await until(() => p.evaluate(`!document.getElementById('outline-only-new').disabled`), 'something is new');
    await p.point('#outline-only-new');
    const want = await buildCounts('rail-build-o');
    assert.ok(want.build >= 3, `Core counts the Build topic's new messages apart (${JSON.stringify(want)})`);
    const shown = await until(async () => { const now = await outline(p); return now.outcomes['rail-build-o']?.open && now.outcomes['rail-build-o'].count === 0 && now; },
      `"N new" includes the expanded outcome without an unread count despite positive Build facts (${JSON.stringify(want)})`);
    assert.ok(!shown.outcomes['rail-build-o'].topics.some(row => row.id.startsWith('rb-') && row.id !== 'rb-plain'), 'and still no Build topic among its rows');
    assert.equal(await p.evaluate(`Boolean(document.querySelector('#outline .ol-outcome[data-workspace-id="rail-build-o"] .ol-title .unread-count'))`), false, '1164: no badge node remains');
    // Other expanded outcomes follow the same rule, whatever their counts.
    for (const [id, row] of Object.entries(shown.outcomes)) {
      if (id === 'rail-build-o' || !row.open) continue;
      const other = await buildCounts(id);
      assert.equal(row.count, 0, `${id}: no expanded outcome count (${JSON.stringify(other)})`);
    }
    const spoken = await p.evaluate(`document.querySelector('#outline .ol-outcome[data-workspace-id="rail-build-o"] .ol-title .sr-only')?.textContent ?? ''`);
    assert.equal(spoken, '', '1164: no residual spoken unread count or Build-count suffix');
    await shot(p, 'rail-build-chip');
    await outlineAtRest(p, 'only what is new');
    await p.point('#outline .ol-outcome[data-workspace-id="rail-build-o"] .ol-name');
    await arrived(p, '?conversation=rail-build-o', null, 'a press on the row opens its Conversation');
    await settled(p, 'the Conversation is up');
    const there = await until(async () => { const now = await buildRail(p); return now.rows.find(row => row.id === 'rb-now')?.unread >= 3 && now; }, 'beside it, the right rail lists the Build topic with its new messages');
    assert.equal(there.rows.reduce((sum, row) => sum + row.unread, 0), want.build, 'the right rail\'s rows retain the positive Build unread facts');
    assert.equal((await thingsButton(p)).sum, `${there.groups.includes('Now') ? 1 : 0} in Now · ${want.build} new`, 'folded, the Pipeline section would still say what is new');
    await shot(p, 'rail-build-chip-arrived');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail on a phone, an expanded outcome has no badge while "Pipeline & pages" carries Build unread to its rows; at 320 375 390, light and dark', async () => {
    await buildOutcome();
    await buildNews('phone', 2);
    const want = await buildCounts('rail-build-o');
    assert.ok(want.build >= 2, JSON.stringify(want));
    for (const size of [390, 375, 320]) for (const theme of ['light', 'dark']) {
      const at = `${size} ${theme}`;
      const p = await openAt(`rail-build-phone-${size}-${theme}`, '/?conversation=rail-build-o', size, theme);
      await phoneUp(p, at + ': the Conversation is up');
      const button = await until(async () => { const now = await thingsButton(p); return now?.badge === want.build && now; }, at + ': "Pipeline & pages" carries the Build topics\' count');
      assert.equal(button.label, `Pipeline & pages, ${want.build} new in Build topics`, at + ': and says so to a screen reader');
      // Against the width the phone has: a page wider than it can widen what the page itself measures.
      const edge = SIZE_464[size].width;
      assert.ok(button.height >= 44 && button.right <= edge && button.badgeRight <= edge && button.scroll <= edge, `${at}: it is 44px to touch, its count inside the ${edge}px screen, with no sideways scroll (${JSON.stringify(button)})`);
      await shot(p, `rail-build-phone-${size}-${theme}`);
      await tap(p, '#rail-open');
      await until(async () => (await drawer(p)).open, at + ': the drawer opens');
      const row = await until(async () => { const now = (await outline(p)).outcomes['rail-build-o']; return now?.open && now.count === 0 && now; }, at + ': the expanded outcome has no unread count');
      assert.equal(await p.evaluate(`Boolean(document.querySelector('#outline .ol-outcome[data-workspace-id="rail-build-o"] .ol-title .unread-count'))`), false, at + ': no outcome badge node despite positive Build unread');
      assert.ok(!row.topics.some(each => ['rb-now', 'rb-review', 'rb-wait'].includes(each.id)), at + ': and lists none of them');
      await shot(p, `rail-build-phone-drawer-${size}-${theme}`);
      await p.key('Escape');
      await until(async () => !(await drawer(p)).open, at + ': Escape closes the drawer');
      await tap(p, '#things-open');
      await until(() => p.evaluate("document.documentElement.hasAttribute('data-things-open')"), at + ': "Pipeline & pages" opens the right rail');
      await settledMotion(p);
      const rail = await until(async () => { const now = await buildRail(p); return !now.busy && now.rows.length === 3 && now; }, at + ': the sheet lists the Build topics');
      assert.equal(rail.rows.reduce((sum, each) => sum + each.unread, 0), want.build, at + ': its rows hold what the button counted');
      assert.match((await thingsButton(p)).sum, new RegExp(` · ${want.build} new$`), at + ': and the Pipeline section says it');
      assert.deepEqual(p.errors, []); await p.close();
    }
    // Where no Build topic holds anything new, "Pipeline & pages" carries no count.
    const quiet = await openAt('rail-build-phone-quiet', '/?conversation=w1', 390, 'light');
    await phoneUp(quiet, 'another outcome\'s Conversation is up');
    assert.equal((await buildCounts('w1')).build, 0);
    await until(async () => { const now = (await outline(quiet)).outcomes; return now.w1?.open && Boolean(now['rail-build-o']); }, 'the outline has read the outcomes, the Build topics\' outcome among them');
    const none = await thingsButton(quiet);
    assert.deepEqual([none.badge, none.label], [0, 'Pipeline & pages'], 'the icon keeps its accessible name with no count');
    assert.deepEqual(quiet.errors, []); await quiet.close();
  });

  // More topics (docs/rails.md, Pipeline): an outcome with more Build topics
  // than a page, each piece done, so every one is among Other Build topics.
  const MANY = 23;
  let manyMade = null;
  const manyOutcome = () => (manyMade ??= (async () => {
    const pipe = (operation, kind, target, args) => control({ method: 'pipeline', kind, operation_id: 'rail-many-' + operation, target, workspace_id: 'rail-many-o', args });
    await control({ method: 'navigation_workspaces', workspaces: [{ id: 'rail-many-o', title: 'Many Build topics', team: [BUILD_AGENT] }] });
    await control({ method: 'navigation_topics', topics: Array.from({ length: MANY }, (_, n) => ({ id: `rm-${String(n).padStart(2, '0')}`, title: `Built ${n}`, workspace_id: 'rail-many-o', sender: BUILD_AGENT, participants: [facts.actor] })) });
    await pipe('on', 'pipeline.configure', { workspace_id: 'rail-many-o' }, { enabled: true });
    await pipe('stages', 'pipeline.stages_set', { workspace_id: 'rail-many-o' }, { stages: [{ stage_id: 'build', name: 'Build' }] });
    for (let n = 0; n < MANY; ++n) {
      const topic = `rm-${String(n).padStart(2, '0')}`;
      const { result: { number } } = await pipe('item-' + topic, 'pipeline.item_add', { workspace_id: 'rail-many-o' }, { title: 'Item for ' + topic, section: 'now', size: 'small', sources: [{ note: 'the check' }] });
      const { result: { piece_id } } = await pipe('start-' + topic, 'pipeline.piece_start', { workspace_id: 'rail-many-o' }, { numbers: [number], topic_id: topic, stage_id: 'build' });
      await pipe('finish-' + topic, 'pipeline.piece_finish', { piece_id }, {});
    }
  })());
  const moreTopics = p => p.evaluate(`(()=>{const b=[...document.querySelectorAll('#things .things-sec[data-key=pipeline] .things-more')].find(e=>e.checkVisibility());
    return b?{text:b.textContent,height:Math.round(b.getBoundingClientRect().height)}:null})()`);

  await check('rail More topics in the right rail brings 20 more Build topics, and Return on it hands the keys to the first one it brought; a tap on a phone brings them too', async () => {
    await manyOutcome();
    const order = (await view('workspace_topics', { workspace_id: 'rail-many-o', build: true, limit: MANY })).items.map(item => item.id);
    assert.equal(order.length, MANY, 'Core lists every Build topic');
    const p = await openAt('rail-many-keys', '/?conversation=rail-many-o', 'laptop', 'light');
    await settled(p, 'the Conversation is up');
    const first = await until(async () => { const now = await buildRail(p); return !now.busy && now.rows.length === 20 && now; }, 'the right rail lists the first 20 Build topics');
    assert.deepEqual(first.rows.map(row => row.id), order.slice(0, 20), 'in Core\'s order');
    assert.equal((await moreTopics(p))?.text, 'More topics', 'and offers More topics');
    await p.key('ArrowRight');
    assert.match(await keyedAt(p), /^things:/, '→ from the page goes to the right rail');
    await p.key('Home');
    const rows = await p.evaluate("[...document.querySelectorAll('#things [role=treeitem]')].filter(e=>e.checkVisibility()).length");
    for (let n = 0; n < rows && await keyedAt(p) !== 'things:pipeline:More topics'; ++n) await p.key('ArrowDown');
    assert.equal(await keyedAt(p), 'things:pipeline:More topics', '↓ reaches More topics');
    await p.key('Enter');
    const all = await until(async () => { const now = await buildRail(p); return now.rows.length === MANY && now; }, 'Return brings the rest');
    assert.deepEqual(all.rows.map(row => row.id), order, 'every Build topic, once, in Core\'s order');
    await until(async () => await keyedAt(p) === `things:pipeline:?topic=${order[20]}`, 'the keys are on the first row it brought');
    assert.equal(await moreTopics(p), null, 'and with none left, no More topics');
    await shot(p, 'rail-many-more');
    assert.deepEqual(p.errors, []); await p.close();
    // On a phone, by touch.
    const t = await openAt('rail-many-tap', '/?conversation=rail-many-o', 320, 'dark');
    await phoneUp(t, '320: the Conversation is up');
    await tap(t, '#things-open');
    await until(() => t.evaluate("document.documentElement.hasAttribute('data-things-open')"), '320: the right rail opens');
    await settledMotion(t);
    await until(async () => (await buildRail(t)).rows.length === 20, '320: the first 20');
    const more = await moreTopics(t);
    assert.ok(more && more.height >= 44, `320: More topics is 44px to touch (${JSON.stringify(more)})`);
    await t.evaluate("document.querySelector('#things .things-sec[data-key=pipeline] .things-more').scrollIntoView({block:'center'})");
    await tap(t, '#things .things-sec[data-key=pipeline] .things-more');
    await until(async () => (await buildRail(t)).rows.length === MANY, '320: a tap brings the rest');
    await shot(t, 'rail-many-more-320-dark');
    assert.deepEqual(t.errors, []); await t.close();
    // An outcome with fewer Build topics than a page offers no More topics.
    await buildOutcome();
    const few = await openAt('rail-many-few', '/?conversation=rail-build-o', 'laptop', 'light');
    await settled(few, 'the outcome with three Build topics is up');
    await until(async () => (await buildRail(few)).rows.length === 3, 'its three Build topics');
    assert.equal(await moreTopics(few), null, 'no More topics');
    assert.deepEqual(few.errors, []); await few.close();
  });

  await check('rail a Build topic waiting on the reader opens at the question from its row in the right rail, and one waiting on nobody opens at the topic', async () => {
    await buildOutcome();
    const listed = (await view('workspace_topics', { workspace_id: 'rail-build-o', build: true, limit: 10 })).items;
    const ask = listed.find(item => item.id === 'rb-wait').asks.find(each => each.actor_id === facts.actor)?.message_id;
    assert.ok(ask, 'Core says rb-wait waits on the reader\'s answer');
    const p = await openAt('rail-build-question', '/?conversation=rail-build-o', 'laptop', 'light');
    await settled(p, 'the Conversation is up');
    await until(async () => (await buildRail(p)).rows.length === 3, 'the right rail lists the Build topics');
    const hrefs = Object.fromEntries(await p.evaluate(`[...document.querySelectorAll('#things .things-sec[data-key=pipeline] .pipe-builds a.row')].map(a=>{const q=new URLSearchParams(a.getAttribute('href'));return [q.get('topic'),q.get('message')]})`));
    assert.deepEqual(hrefs, { 'rb-now': null, 'rb-review': null, 'rb-wait': ask }, 'the row waiting on the reader names the question; the others name none');
    await p.point('#things .pipe-builds a.row[href*="topic=rb-wait"]');
    const reader = await until(async () => { const seen = await p.evaluate(`(r=>({open:r.open,text:r.textContent,topic:new URL(location.href).searchParams.get('topic')}))(document.querySelector('#reader'))`); return seen.open && seen.topic === 'rb-wait' && seen; }, 'a press opens the topic with the question in the Reader');
    assert.match(reader.text, /Which one should ship first\?/, 'the question itself');
    await shot(p, 'rail-build-question');
    await p.key('Escape');
    await until(() => p.evaluate(`!document.querySelector('#reader').open`), 'Escape closes the Reader');
    // The move to the topic redrew the right rail for it: its rows are pressed once they are drawn for the topic now up.
    let drawn = null;
    await until(async () => { drawn = await buildRail(p); return !drawn.busy && drawn.rows.find(row => row.id === 'rb-wait')?.current === 'page' && drawn.rows.some(row => row.id === 'rb-review'); },
      'the right rail lists the Build topics again for the topic now up, its row marked')
      .catch(error => { throw Error(`${error.message} (${JSON.stringify({ rows: drawn?.rows.map(row => [row.id, row.current]), groups: drawn?.groups, busy: drawn?.busy })})`); });
    await p.point('#things .pipe-builds a.row[href*="topic=rb-review"]');
    await arrived(p, '?topic=rb-review', 'Built and live', 'a row waiting on nobody opens its topic');
    assert.equal(await p.evaluate(`document.querySelector('#reader').open`), false, 'with no Reader over it');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // A topic shows in one place as what makes it a Build topic changes under
  // the page reading it (item 297): the pipeline turned off or on, or a piece
  // started in it. rf-built's piece is in Now; rf-plain has none yet, and an
  // item waits in Now for one.
  const flagPipe = (operation, kind, target, args) => control({ method: 'pipeline', kind, operation_id: 'rail-flag-' + operation, target, workspace_id: 'rail-flag-o', args });
  let flagMade = null;
  const flagOutcome = () => (flagMade ??= (async () => {
    await control({ method: 'navigation_workspaces', workspaces: [{ id: 'rail-flag-o', title: 'Flagged Build topics', team: [BUILD_AGENT] }] });
    await control({ method: 'navigation_topics', topics: [{ id: 'rf-built', title: 'Built here', workspace_id: 'rail-flag-o', sender: BUILD_AGENT, participants: [facts.actor] }, { id: 'rf-plain', title: 'Plain here', workspace_id: 'rail-flag-o', sender: BUILD_AGENT, participants: [facts.actor] }] });
    await flagPipe('on', 'pipeline.configure', { workspace_id: 'rail-flag-o' }, { enabled: true });
    await flagPipe('stages', 'pipeline.stages_set', { workspace_id: 'rail-flag-o' }, { stages: [{ stage_id: 'build', name: 'Build' }] });
    const item = async name => (await flagPipe('item-' + name, 'pipeline.item_add', { workspace_id: 'rail-flag-o' }, { title: 'Item ' + name, section: 'now', size: 'small', sources: [{ note: 'the check' }] })).result.number;
    await flagPipe('start-built', 'pipeline.piece_start', { workspace_id: 'rail-flag-o' }, { numbers: [await item('built')], topic_id: 'rf-built', stage_id: 'build' });
    return { later: await item('later') };
  })());
  // Where a topic shows: its rows in the right rail and in the outline's open topics.
  const placesOf = (seen, id) => ({ rail: seen.rows.filter(row => row.id === id).map(row => [row.group, row.current]), outline: seen.outline.filter(row => row.id === id).length });

  await check('rail turned off while a Build topic is read, the topic moves live from the right rail to the outline, and turned on, back: it is never in neither', async () => {
    await flagOutcome();
    const p = await openAt('rail-flag-off', '/?topic=rf-built', 'laptop', 'light');
    await settled(p, 'the Build topic is up');
    let seen = null;
    const shows = (what, test) => until(async () => { seen = await buildRail(p, 'rail-flag-o'); return !seen.busy && test(placesOf(seen, 'rf-built')); }, what)
      .catch(error => { throw Error(`${error.message} (${JSON.stringify(placesOf(seen, 'rf-built'))})`); });
    await shows('the right rail lists the topic being read in Now, marked, and the outline lists it not', at => at.outline === 0 && JSON.stringify(at.rail) === '[["Now","page"]]');
    await flagPipe('off', 'pipeline.configure', { workspace_id: 'rail-flag-o' }, { enabled: false });
    try {
      await shows('turned off, the outline lists the topic being read, live', at => at.outline === 1);
      assert.ok(!seen.groups.includes('Other Build topics') && !seen.groups.includes('Ready for review'), 'and the right rail lists no Build topics');
      await shot(p, 'rail-flag-off');
    } finally {
      await flagPipe('on-again', 'pipeline.configure', { workspace_id: 'rail-flag-o' }, { enabled: true });
    }
    await shows('on again, the right rail lists it, marked, and the outline no longer, live', at => at.outline === 0 && JSON.stringify(at.rail) === '[["Now","page"]]');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail a piece started in the topic being read moves it live from the outline to the right rail\'s Now: it is never in both', async () => {
    const { later } = await flagOutcome();
    const p = await openAt('rail-flag-start', '/?topic=rf-plain', 'laptop', 'light');
    await settled(p, 'the plain topic is up');
    let seen = null;
    const shows = (what, test) => until(async () => { seen = await buildRail(p, 'rail-flag-o'); return !seen.busy && seen.rows.some(row => row.id === 'rf-built') && test(placesOf(seen, 'rf-plain')); }, what)
      .catch(error => { throw Error(`${error.message} (${JSON.stringify(placesOf(seen, 'rf-plain'))})`); });
    await shows('the outline lists the topic being read, and the right rail lists it not', at => at.outline === 1 && at.rail.length === 0);
    await flagPipe('start-plain', 'pipeline.piece_start', { workspace_id: 'rail-flag-o' }, { numbers: [later], topic_id: 'rf-plain', stage_id: 'build' });
    await shows('a piece started in it, the right rail lists it in Now, marked, and the outline no longer, live', at => at.outline === 0 && JSON.stringify(at.rail) === '[["Now","page"]]');
    await shot(p, 'rail-flag-start');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // A topic marked Done while its piece is still under way (item 297): Done
  // decides, so it folds into the outline's Done group and leaves Now.
  let doneMade = null;
  const doneOutcome = () => (doneMade ??= (async () => {
    const pipe = (operation, kind, target, args) => control({ method: 'pipeline', kind, operation_id: 'rail-done-' + operation, target, workspace_id: 'rail-done-o', args });
    await control({ method: 'navigation_workspaces', workspaces: [{ id: 'rail-done-o', title: 'Done while building', team: [BUILD_AGENT] }] });
    await control({ method: 'navigation_topics', topics: [{ id: 'rd-built', title: 'Built, then Done', workspace_id: 'rail-done-o', sender: BUILD_AGENT, participants: [facts.actor] }, { id: 'rd-plain', title: 'Plain talk', workspace_id: 'rail-done-o' }] });
    await pipe('on', 'pipeline.configure', { workspace_id: 'rail-done-o' }, { enabled: true });
    await pipe('stages', 'pipeline.stages_set', { workspace_id: 'rail-done-o' }, { stages: [{ stage_id: 'build', name: 'Build' }] });
    const { result: { number } } = await pipe('item', 'pipeline.item_add', { workspace_id: 'rail-done-o' }, { title: 'Item for rd-built', section: 'now', size: 'small', sources: [{ note: 'the check' }] });
    await pipe('start', 'pipeline.piece_start', { workspace_id: 'rail-done-o' }, { numbers: [number], topic_id: 'rd-built', stage_id: 'build' });
  })());

  await check('rail a Build topic marked Done while its piece is still under way leaves the right rail\'s Now and folds into the outline\'s Done group; reopened, it is in Now again', async () => {
    await doneOutcome();
    const p = await openAt('rail-done-building', '/?conversation=rail-done-o', 'laptop', 'light');
    await buildRailShown(p, 'done while building', false);
    let seen = null;
    const shows = (what, test) => until(async () => { seen = await buildRail(p, 'rail-done-o'); return !seen.busy && test(seen); }, what)
      .catch(error => { throw Error(`${error.message} (${JSON.stringify({ rows: seen?.rows.map(row => [row.id, row.group]), outline: seen?.outline.map(row => row.id), done: seen?.done, doneLabel: seen?.doneLabel })})`); });
    await shows('the right rail lists the topic in Now', now => now.rows.some(row => row.id === 'rd-built' && row.group === 'Now') && now.outline.some(row => row.id === 'rd-plain'));
    await control({ method: 'topic_state', operation_id: 'rail-done-building-done', topic_id: 'rd-built', args: { state: 'done' } });
    try {
      await shows('marked Done, it leaves the right rail and the outline counts it Done, live', now => !now.rows.some(row => row.id === 'rd-built') && now.doneLabel === 'Done (1)');
      await outlineAtRest(p, 'marked Done while building');
      await p.point('#outline .ol-outcome[data-workspace-id="rail-done-o"] details.topic-group > summary');
      await shows('the outline\'s Done group lists it', now => now.done.includes('rd-built'));
      assert.deepEqual([seen.rows.filter(row => row.id === 'rd-built').length, seen.outline.filter(row => row.id === 'rd-built').length, seen.done.filter(id => id === 'rd-built').length], [0, 0, 1],
        'it shows once, in the Done group');
      await shot(p, 'rail-done-building');
    } finally {
      await control({ method: 'topic_state', operation_id: 'rail-done-building-reopen', topic_id: 'rd-built', args: { state: 'active', note: '' } });
      await p.evaluate("(()=>{for (const key of Object.keys(sessionStorage)) if (key.startsWith('aim-next.topic-lists.')) sessionStorage.removeItem(key); return true})()");
    }
    await shows('reopened, with its piece still under way, it is in Now again and out of the Done group', now => now.rows.some(row => row.id === 'rd-built' && row.group === 'Now') && now.doneLabel === null);
    assert.deepEqual(p.errors, []); await p.close();
  });

  // More Build topics than a page (item 297): ro-now's piece is in Now and
  // its agent asks the person something there, before 21 more Build topics,
  // each piece finished, are made, so ro-now falls past the first page.
  const OLDER = 21;
  let olderMade = null;
  const olderOutcome = () => (olderMade ??= (async () => {
    const pipe = (operation, kind, target, args) => control({ method: 'pipeline', kind, operation_id: 'rail-older-' + operation, target, workspace_id: 'rail-older-o', args });
    const item = async name => (await pipe('item-' + name, 'pipeline.item_add', { workspace_id: 'rail-older-o' }, { title: 'Item for ' + name, section: 'now', size: 'small', sources: [{ note: 'the check' }] })).result.number;
    await control({ method: 'navigation_workspaces', workspaces: [{ id: 'rail-older-o', title: 'Older Build topic', team: [BUILD_AGENT] }] });
    await control({ method: 'navigation_topics', topics: [{ id: 'ro-now', title: 'Built long ago', workspace_id: 'rail-older-o', sender: BUILD_AGENT, participants: [facts.actor] }] });
    await pipe('on', 'pipeline.configure', { workspace_id: 'rail-older-o' }, { enabled: true });
    await pipe('stages', 'pipeline.stages_set', { workspace_id: 'rail-older-o' }, { stages: [{ stage_id: 'build', name: 'Build' }] });
    await pipe('start-ro-now', 'pipeline.piece_start', { workspace_id: 'rail-older-o' }, { numbers: [await item('ro-now')], topic_id: 'ro-now', stage_id: 'build' });
    await seedAsk(control, { operation_id: 'rail-older-ask', sender: BUILD_AGENT, topic_id: 'ro-now', body: 'Which one first?' }, facts.actor, ['First', 'Second']);
    const topics = Array.from({ length: OLDER }, (_, n) => `ro-${String(n).padStart(2, '0')}`);
    await control({ method: 'navigation_topics', topics: topics.map(id => ({ id, title: 'Built ' + id, workspace_id: 'rail-older-o', sender: BUILD_AGENT, participants: [facts.actor] })) });
    for (const topic of topics) {
      const { result: { piece_id } } = await pipe('start-' + topic, 'pipeline.piece_start', { workspace_id: 'rail-older-o' }, { numbers: [await item(topic)], topic_id: topic, stage_id: 'build' });
      await pipe('finish-' + topic, 'pipeline.piece_finish', { piece_id }, {});
    }
  })());

  await check('rail with more than 20 Build topics, the piece in Now whose topic is older than the first 20 carries its unread count, the sent-by-name badge and Waiting on you', async () => {
    await olderOutcome();
    const listed = (await view('workspace_topics', { workspace_id: 'rail-older-o', build: true, limit: 20 })).items.map(item => item.id);
    assert.ok(listed.length === 20 && !listed.includes('ro-now'), `the first 20 Build topics Core lists leave out the older one (${listed})`);
    const p = await openAt('rail-older-now', '/?conversation=rail-older-o', 'laptop', 'light');
    await buildRailShown(p, 'older', false);
    const seen = await until(async () => { const now = await buildRail(p, 'rail-older-o'); return !now.busy && now.rows.length === 21 && now; }, 'the right rail lists the piece in Now and the first 20 Build topics');
    assert.deepEqual(marksOf(seen.rows.filter(row => row.id === 'ro-now')), [{ id: 'ro-now', group: 'Now', unread: 1, byName: true, state: 'Waiting on you', mine: true }],
      'its row in Now, once, with what its outline row would carry');
    assert.deepEqual(seen.rows.filter(row => row.group !== 'Now').map(row => row.id).sort(), [...listed].sort(), 'and the first 20 under it');
    await shot(p, 'rail-older-now');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail the right rail\'s Build topics follow the reader\'s own order of the outcome\'s topics, as the outline does', async () => {
    await olderOutcome();
    const core = (await view('workspace_topics', { workspace_id: 'rail-older-o', build: true, limit: 100 })).items.map(item => item.id);
    // The reader's own order: Core's, turned round.
    await control({ method: 'order_as', operation_id: 'rail-older-order', workspace_id: 'rail-older-o', ids: [...core].reverse() });
    const p = await openAt('rail-older-order', '/?conversation=rail-older-o', 'laptop', 'light');
    await buildRailShown(p, 'order', false);
    const first = core.slice(0, 20).filter(id => id !== 'ro-now');
    let seen = null;
    await until(async () => { seen = await buildRail(p, 'rail-older-o'); return !seen.busy && seen.rows.length === 21; }, 'the right rail lists the Build topics');
    const groups = [...new Set(seen.rows.map(row => row.group))];
    for (const group of groups) {
      const shown = seen.rows.filter(row => row.group === group).map(row => row.id);
      assert.deepEqual(shown, [...shown].sort((a, b) => core.indexOf(b) - core.indexOf(a)), `${group}: in the reader's order, Core's turned round (${shown})`);
    }
    assert.deepEqual(seen.rows.filter(row => row.group !== 'Now').map(row => row.id).sort(), [...first].sort(), 'the first 20 Core lists, each once');
    assert.ok(seen.rows.filter(row => row.group !== 'Now').length > 1, 'more than one row to order');
    await shot(p, 'rail-older-order');
    assert.deepEqual(p.errors, []); await p.close();
  });

  // The outline's waiting mark takes precedence over New. The right rail's
  // Build count still needs room for one digit and then two.
  const edgePipe = (operation, kind, target, args) => control({ method: 'pipeline', kind, operation_id: 'rail-edge-' + operation, target, workspace_id: 'rail-edge-o', args });
  const edgeNews = async (topic, from, to) => {
    for (let at = from; at < to; ++at) await control({
      method: 'agent_message', operation_id: `rail-edge-${topic}-${at}`, sender: BUILD_AGENT,
      topic_id: topic, whole_topic: true, body: `News ${at}`,
      post_args: { addressees: [facts.actor], intent: 'tell', divergence_reason: 'Separate news for measuring the header.' },
    });
  };
  // The header as drawn: each count, and every part of it that runs past the phone's edge.
  const headerEdge = (p, edge) => p.evaluate(`(()=>{const shown=e=>e.checkVisibility();
    const badge=id=>{const b=document.querySelector('#'+id+' .unread-count');return b&&shown(b)?b.textContent:''};
    const box=e=>{const r=e?.getBoundingClientRect();return r?[Math.round(r.left*100)/100,Math.round(r.right*100)/100,Math.round(r.top)]:null};
    const header=document.querySelector('#main .topic-header');
    const lamp=document.querySelector('#rail-open .outcome-light');
    return {outcomes:badge('rail-open'),waiting:lamp&&shown(lamp)?lamp.dataset.count:'',things:badge('things-open'),scroll:document.documentElement.scrollWidth,
      boxes:Object.fromEntries(['rail-open','workspace-name','things-open'].map(id=>[id,box(document.getElementById(id))])),
      past:[...header.querySelectorAll('*')].filter(shown).map(e=>[(e.id?'#'+e.id:'')+(typeof e.className==='string'&&e.className?'.'+e.className.split(' ').join('.'):'')||e.tagName.toLowerCase(),
        Math.round(e.getBoundingClientRect().right*100)/100]).filter(([,right])=>right>${edge})}})()`);

  await check('rail on a phone at 320 375 390, with the outline waiting badge and a count on "Pipeline & pages", nothing in the header runs past the page\'s edge', async () => {
    await control({ method: 'navigation_workspaces', workspaces: [{ id: 'rail-edge-o', title: 'Edge of the phone', team: [BUILD_AGENT] }] });
    await control({ method: 'navigation_topics', topics: [
      { id: 're-build', title: 'Built at the edge', workspace_id: 'rail-edge-o', sender: BUILD_AGENT },
      { id: 're-plain', title: 'Plain at the edge', workspace_id: 'rail-edge-o' },
    ] });
    await edgePipe('on', 'pipeline.configure', { workspace_id: 'rail-edge-o' }, { enabled: true });
    await edgePipe('stages', 'pipeline.stages_set', { workspace_id: 'rail-edge-o' }, { stages: [{ stage_id: 'build', name: 'Build' }] });
    const { result: { number } } = await edgePipe('item', 'pipeline.item_add', { workspace_id: 'rail-edge-o' }, { title: 'Item at the edge', section: 'now', size: 'small', sources: [{ note: 'the check' }] });
    await edgePipe('start', 'pipeline.piece_start', { workspace_id: 'rail-edge-o' }, { numbers: [number], topic_id: 're-build', stage_id: 'build' });
    await edgeNews('re-plain', 0, 9);
    await control({
      method: 'agent_message', operation_id: 'rail-edge-ask', sender: BUILD_AGENT,
      topic_id: 're-plain', whole_topic: true, body: 'Which edge?',
      post_args: { addressees: [facts.actor], intent: 'ask', divergence_reason: 'Separate question for measuring the header.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: 'Which edge?',
          options: ['Left', 'Right'], default: 'Left', reason: null }] } },
    });
    let sent = 0;
    for (const [built, digits] of [[5, 1], [12, 2]]) {
      await edgeNews('re-build', sent, built);
      sent = built;
      const want = (await view('workspaces', { limit: 100 })).items.find(item => item.id === 'rail-edge-o').build.unread;
      assert.equal(String(want).length, digits, `Core counts ${want} new in the Build topics`);
      for (const size of [390, 375, 320]) {
        const at = `${size}, "Pipeline & pages" at ${want}`, edge = SIZE_464[size].width;
        const p = await openAt(`rail-edge-${size}-${digits}`, '/?conversation=rail-edge-o', size, 'light');
        let seen = null;
        await until(async () => { seen = await headerEdge(p, edge); return seen.things === String(want) && Number(seen.waiting) > 0 && !seen.outcomes; }, at + ': the rail waits and Build counts are drawn')
          .catch(error => { throw Error(`${error.message} (${JSON.stringify(seen)})`); });
        assert.deepEqual(seen.past, [], `${at}, ☰ Outcomes at ${seen.outcomes}: nothing in the header runs past the ${edge}px edge (${JSON.stringify(seen.boxes)})`);
        assert.ok(seen.scroll <= edge, `${at}: the page does not scroll sideways (${seen.scroll})`);
        await shot(p, `rail-edge-${size}-${digits}`);
        assert.deepEqual(p.errors, []); await p.close();
      }
    }
  });

  // The arrows everywhere (item 301; docs/interaction.md, "The arrows
  // everywhere"): from anywhere outside writing an arrow lands the focus on a
  // control, and the arrows reach what a click reaches, at 320, 375 and 390
  // wide and a laptop. Where the focus is: its pane (rail, main, things, a
  // dialog, the message bar) and the control, or 'page' when nothing holds it.
  const ARROW_SIZES = { 320: { width: 320, height: 640, deviceScaleFactor: 2, mobile: true }, 375: { width: 375, height: 760, deviceScaleFactor: 2, mobile: true },
    390: SIZES.phone, laptop: SIZES.laptop,
    // An iPad with a keyboard, upright and on its side: the same keys work there (docs/interaction.md).
    820: { width: 820, height: 1180, deviceScaleFactor: 2, mobile: true }, 1024: { width: 1024, height: 1366, deviceScaleFactor: 2, mobile: true } };
  const arrowsAt = (name, url, size, theme = 'light') => page(name, null, true, { url: facts.origin + url, beforeNavigate: async q => {
    await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await q.send('Emulation.setDeviceMetricsOverride', ARROW_SIZES[size]);
    if (ARROW_SIZES[size].mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  } });
  const focusAt = p => p.evaluate(`(()=>{const e=document.activeElement;if(!e||e===document.body||e===document.documentElement)return 'page';
    const pane=e.closest('dialog[open]')?'dialog':e.closest('.message-bar')?'bar':e.closest('#rail')?'rail':e.closest('#things')?'things':e.closest('#main')?'main':'elsewhere';
    const m=e.closest('#messages [data-id]');if(m&&pane==='main')return 'message:'+m.dataset.id;
    if(e.getAttribute('role')==='treeitem')return pane+':row:'+(e.dataset?.topicId||e.textContent.trim().replace(/\\s+/g,' ').slice(0,40));
    return pane+':'+(e.id||e.dataset?.act||e.dataset?.topicId||(e.getAttribute('aria-label')??e.textContent).trim().replace(/\\s+/g,' ').slice(0,40))})()`);
  // Whether the focused control shows in the window, whole enough to see.
  const focusInView = p => p.evaluate(`(()=>{const e=document.activeElement;if(!e||e===document.body)return false;const b=e.getBoundingClientRect();return b.bottom>0&&b.top<innerHeight&&b.right>0&&b.left<innerWidth&&b.width>0})()`);
  // The topic is up with its messages drawn, at any width (the outline's own list waits for a laptop's rail).
  const topicUp = (p, what) => until(() => p.evaluate(`document.body?.dataset.ready==='true' && document.querySelectorAll('#messages [data-id]').length > 1`).catch(() => false), what);
  // Where the page and the focus's scrolling boxes stand: an arrow that moves
  // no focus while the next control is out of sight scrolls toward it instead.
  const scrolled = p => p.evaluate(`(()=>{const at=[];for(let e=document.activeElement;e;e=e.parentElement)if(e.scrollHeight>e.clientHeight||e.scrollWidth>e.clientWidth)at.push(Math.round(e.scrollTop)+','+Math.round(e.scrollLeft));return at.join(' ')+'|'+Math.round(scrollY)+','+Math.round(scrollX)})()`);
  // Where they stand once still: a box the browser scrolls for the key (a long message in the Reader) moves
  // smoothly over the next frames, so the place is read when three frames in a row leave it as it was.
  const SIGNATURE = "(()=>{const at=[];for(let e=document.activeElement;e;e=e.parentElement)if(e.scrollHeight>e.clientHeight||e.scrollWidth>e.clientWidth)at.push(Math.round(e.scrollTop)+','+Math.round(e.scrollLeft));return at.join(' ')+'|'+Math.round(scrollY)+','+Math.round(scrollX)})()";
  const still = p => p.evaluate(`new Promise(done=>{const sign=()=>${SIGNATURE};let last=sign(),same=0;const frame=()=>{const now=sign();if(now===last){if(++same>=3)return done(now)}else{same=0;last=now}requestAnimationFrame(frame)};requestAnimationFrame(frame)})`);
  // One press: where the focus lands, and whether the press scrolled toward a
  // control out of sight instead (arrow-reach.mjs scrolls at once, in the press),
  // or scrolled the focused box on (the browser's own, over the next frames).
  const arrowPress = async (p, key) => {
    const before = await scrolled(p);
    await p.key(key);
    return { at: await focusAt(p), scrolled: await still(p) !== before };
  };
  // Presses the arrow up to n times, until the focus stays at the end of what
  // can scroll, or stop; the places the focus was.
  const walk = async (p, key, n = 30, stop = () => false) => {
    const seen = [await focusAt(p)];
    for (let step = 0; step < n; step++) {
      const { at, scrolled: on } = await arrowPress(p, key);
      if (on && at === seen.at(-1)) continue;
      if (at === seen.at(-1) || stop(at)) { if (at !== seen.at(-1)) seen.push(at); break; }
      seen.push(at);
    }
    return seen;
  };

  // Whether the arrows reach every control on show in scope: each one is
  // marked, a tree's rows standing as one ('tree', its one stop); from each
  // (but a box with words in it, whose arrows are the writing's) each arrow is
  // pressed, natively, and where the focus lands is read; from a tree, ↑ above
  // its first row and ↓ below its last. What the arrows reach from start, and
  // every press that lost the focus to the page. start: a mark ('tree'), or a
  // step whose landing is the start. skip: controls left out (a deck's cards,
  // which key their own arrows).
  // The topic's reply with nothing written: an earlier case may leave a draft in it, and an arrow goes on from a field
  // only when it is empty (or one line); emptied by the keys, so the page's draft follows.
  const emptyReply = async (p, label) => {
    const y = await p.evaluate("(f=>{const y=scrollY;f.focus({preventScroll:true});f.select();return y})(document.getElementById('inline-writing-body'))");
    await p.key('Backspace');
    await until(() => p.evaluate("document.getElementById('inline-writing-body').value===''"), label + ': the reply is empty');
    await p.evaluate(`(document.activeElement?.blur(), scrollTo(0, ${y}))`);
  };
  // A closure's start: the stop of the tree in scope (its row the keys are on, else its first shown).
  // The controls lying straight the way of key from the focused one (overlapping it across, past it along),
  // in the layer the focus is in (the open modal dialog, else the dialog, sheet or menu it is in, else the
  // page): a press that leaves the focus where it was while one lies there is a dead end. Not from where the
  // arrow is the control's own: in words (← and → in a line with words in it, any arrow in a box with words, a
  // number or a date), ↑ and ↓ in a select, which choose among its options, and in a radio group or a slider.
  // Not a control a box that takes the focus and does not hold it has clipped wholly out of sight (a link scrolled
  // up out of the Reader's message box lies above nothing in the header): it is reached from the box. One out of
  // sight only by the page, by a box the focus is in, or by a box that takes no focus (the versions in a reply's
  // review), does lie that way, and the arrows scroll toward it. The focus scrolled out of its own box is judged
  // where it went out, on the box's edge.
  const LIES = key => `(e=>{if(!e||e===document.body||e===document.documentElement)return [];const key=${JSON.stringify(key)},vertical=key==='ArrowUp'||key==='ArrowDown';
    const line=e.tagName==='INPUT'&&['text','search','email','url','tel','password'].includes(e.type),typed=e.matches('textarea,[contenteditable]:not([contenteditable=false])')||(e.tagName==='INPUT'&&!['checkbox','radio','button','submit','reset','file','color','image','range'].includes(e.type));
    const suggests=e.matches('[role=combobox],[aria-autocomplete]')||Boolean(e.list);
    if(typed&&(suggests||!((e.value===''&&(line||e.tagName==='TEXTAREA'))||(line&&vertical))))return [];
    if((e.tagName==='SELECT'&&vertical)||e.matches('input[type=radio],input[type=range],[role=slider],[role=radio]'))return [];
    const modal=[...document.querySelectorAll('dialog[open]')].filter(d=>d.matches(':modal')).at(-1),layer=modal??e.closest('dialog[open],[role=dialog]:not([hidden]),[role=menu]:not([hidden])')??document.body;
    const area=(x,holding,only)=>{let a={top:-Infinity,left:-Infinity,bottom:Infinity,right:Infinity};for(let at=x.parentElement;at&&at!==document.body&&at!==document.documentElement&&!(holding&&at.contains(holding));at=at.parentElement){const s=getComputedStyle(at);if((s.overflowX==='visible'&&s.overflowY==='visible')||(only&&!only(at)))continue;const k=at.getBoundingClientRect();a={top:Math.max(a.top,k.top),left:Math.max(a.left,k.left),bottom:Math.min(a.bottom,k.bottom),right:Math.min(a.right,k.right)}}return a};
    const focusable=at=>at.matches('a[href],button,summary,input,select,textarea,[tabindex],[contenteditable]:not([contenteditable=false])')&&at.tabIndex>=0&&!at.disabled&&at.checkVisibility({visibilityProperty:true});
    const clipped=x=>{const c=x.getBoundingClientRect(),a=area(x,e,focusable);return !(c.bottom>a.top&&c.top<a.bottom&&c.right>a.left&&c.left<a.right)};
    const r=e.getBoundingClientRect(),o=area(e,null),cl=(v,lo,hi)=>Math.min(Math.max(v,lo),hi),b={top:cl(r.top,o.top,o.bottom),bottom:cl(r.bottom,o.top,o.bottom),left:cl(r.left,o.left,o.right),right:cl(r.right,o.left,o.right)};
    const shown=x=>x.checkVisibility({visibilityProperty:true})&&!x.disabled&&!x.closest('[inert],[aria-hidden=true]')&&x.getBoundingClientRect().width>0;
    return [...layer.querySelectorAll('a[href],button,summary,input:not([type=hidden]),select,textarea,[tabindex]')].filter(x=>x!==e&&!x.contains(e)&&!e.contains(x)&&(x.tabIndex>=0||x.getAttribute('role')==='treeitem')&&shown(x)&&!clipped(x)).filter(x=>{const c=x.getBoundingClientRect();
      if(key==='ArrowDown')return c.top>=b.bottom-1&&c.left<b.right&&c.right>b.left;if(key==='ArrowUp')return c.bottom<=b.top+1&&c.left<b.right&&c.right>b.left;
      if(key==='ArrowRight')return c.left>=b.right-1&&c.top<b.bottom&&c.bottom>b.top;return c.right<=b.left+1&&c.top<b.bottom&&c.bottom>b.top})
      .slice(0,3).map(x=>(x.id||x.dataset.key||x.getAttribute('aria-label')||x.textContent.trim().replace(/\\s+/g,' ').slice(0,30)||x.tagName)+'<'+x.tagName.toLowerCase()+(x.type&&x.tagName==='INPUT'?' '+x.type:'')+'>')})(document.activeElement)`;
  // What a press may change in place of moving the focus (a section opened or folded, a stack shown, a message
  // folded to its row): a press that changed it acted, and is no dead end.
  // (A stack switched to latest and unread hides its earlier replies: the messages that show are counted. One
  // whose replies all show either way changes nothing seen, and says so in its live region: what a live region
  // is told is counted too.)
  const ACTED = "(window.__spoken??=(o=>(new MutationObserver(ms=>{for(const m of ms)if((m.target.nodeType===1?m.target:m.target.parentElement)?.closest('[aria-live]'))o.n++}).observe(document.body,{subtree:true,childList:true,characterData:true}),o))({n:0})).n+'|'+[...document.querySelectorAll('[aria-expanded],details,[data-head-open],[aria-pressed]')].map(e=>(e.getAttribute('aria-expanded')??'')+(e.open?'o':'')+(e.dataset.headOpen??'')+(e.getAttribute('aria-pressed')??'')).join('')+'|'+document.querySelectorAll('.fold-line').length+'|'+[...document.querySelectorAll('#messages [data-id]')].filter(e=>e.checkVisibility()).length+'|'+document.querySelectorAll('#messages [hidden]').length";
  const treeStart = (p, scope) => () => p.evaluate(`(rows=>(rows.find(e=>e.tabIndex===0)??rows[0])?.focus())([...document.querySelectorAll('${scope} [role=treeitem]')].filter(e=>e.checkVisibility()))`);
  // A control a redraw replaced (a message drawn again as a stack switched) is the same node as before: known by
  // its message and its place among that message's controls, or by its id; each step marks such a control again.
  const SIG = "(e=>{const m=e.closest('#messages [data-id]');if(m)return 'm:'+m.dataset.id+':'+(e===m?'self':[...m.querySelectorAll('a[href],button,summary,input,select,textarea,[tabindex]')].indexOf(e));return e.id?'id:'+e.id:null})";
  const REMARK = `(()=>{const sig=${SIG},known=window.__arrowSig??={};for(const e of document.querySelectorAll('a[href],button,summary,input,select,textarea,[tabindex]')){const k=sig(e);if(!k)continue;if(e.dataset.arrowNode&&!e.dataset.arrowNode.startsWith('tree')){known[k]??=e.dataset.arrowNode}else if(!e.dataset.arrowNode&&known[k])e.dataset.arrowNode=known[k]}})()`;
  // A tree is one node: its rows as they are drawn now, by the tree's place on the page.
  const treeRows = id => `[...(document.querySelectorAll('[role=tree]')[${Number(id.slice(4))}]?.querySelectorAll('[role=treeitem]')??[])].filter(e=>e.checkVisibility())`;
  // through: a control inside skip that the pane's own arrows start from (a deck's picked card): from it ↑ and ↓ are
  // pressed until the focus leaves the pane, so what lies past the pane's ends (the rail's foot under a deck, item
  // 628) is reached through it, as a person's arrows reach it.
  const arrowClosure = async (p, scope, start, skip = null, through = null) => {
    const resized = [];
    const nodes = await p.evaluate(`(()=>{const root=document.querySelector(${JSON.stringify(scope)}),skip=${JSON.stringify(skip)};
      const shown=e=>e.checkVisibility({visibilityProperty:true})&&!e.disabled&&!e.closest('[inert],[aria-hidden=true]')&&e.getBoundingClientRect().width>0;
      const all=[...root.querySelectorAll('a[href],button,summary,input:not([type=hidden]),select,textarea,[tabindex]')].filter(e=>(e.tabIndex>=0||e.getAttribute('role')==='treeitem')&&shown(e)&&!(skip&&e.closest(skip)));
      const trees=[...document.querySelectorAll('[role=tree]')],tree=e=>e.getAttribute('role')==='treeitem'?'tree'+Math.max(0,trees.indexOf(e.closest('[role=tree]'))):null;
      const out=[];all.forEach((e,i)=>{const id=tree(e)??'n'+i;e.dataset.arrowNode=id;
        if(!out.some(o=>o.id===id))out.push({id,label:id.startsWith('tree')?'the tree '+(e.closest('[role=tree]')?.getAttribute('aria-label')??''):(e.id||(e.getAttribute('aria-label')??e.textContent).trim().replace(/\\s+/g,' ').slice(0,40)||e.tagName)})});return out})()`);
    await p.evaluate(REMARK);
    const label = id => nodes.find(node => node.id === id)?.label ?? id;
    // Where a press lands; a control that was not marked (the feed itself, a row drawn since, a tree whose rows
    // took their tree words since) is marked as it is found, and the arrows are pressed from it too.
    const landed = async () => { await p.evaluate(REMARK); const at = await p.evaluate(`(e=>{if(!e||e===document.body||e===document.documentElement)return 'page';const skip=${JSON.stringify(skip)};if(skip&&e.closest(skip))return 'out';if(e.getAttribute('role')==='treeitem')return 'tree'+Math.max(0,[...document.querySelectorAll('[role=tree]')].indexOf(e.closest('[role=tree]')));
      if(!e.dataset.arrowNode){window.__arrowFound=(window.__arrowFound??0)+1;e.dataset.arrowNode='found'+window.__arrowFound;const k=${SIG}(e);if(k)(window.__arrowSig??={})[k]??=e.dataset.arrowNode}return e.dataset.arrowNode})(document.activeElement)`);
      if (at !== 'page' && at !== 'out' && !explore.some(node => node.id === at)) explore.push({ id: at, label: await p.evaluate("(e=>e.id||e.tagName)(document.activeElement)"), via });
      return at; };
    const explore = [...nodes];
    // How a control found as it was landed on was reached ({ from, key }): one drawn only while the keys are by it (a
    // reply a stack shows while one of its messages is lit) is gone by the time its own presses come, and is
    // reached again the same way first.
    let via = null;
    const focusNode = id => p.evaluate(`(e=>{if(!e||!e.isConnected)return false;e.focus();return document.activeElement===e})(document.querySelector('[data-arrow-node="${id}"]'))`);
    // Each way it was reached is tried in turn, the first first.
    const reachAgain = async (node, depth = 0) => {
      if (!node?.via || depth > 4) return false;
      const ways = [node.via, ...edges.filter(edge => edge.to === node.id && !(edge.from === node.via.from && edge.key === node.via.key)).map(({ from, key }) => ({ from, key }))];
      for (const way of ways) {
        await p.evaluate(REMARK);
        if (!await focusNode(way.from) && !await reachAgain(explore.find(each => each.id === way.from), depth + 1)) continue;
        await arrowPress(p, way.key);
        const got = await p.evaluate(`(e=>{if(!e||e===document.body)return 'page';if(!e.dataset.arrowNode)e.dataset.arrowNode=${JSON.stringify(node.id)};return e.dataset.arrowNode})(document.activeElement)`);
        if (got === node.id) return true;
        // Where that press lands now is a press like any other (the reply it reached was read, and no longer shows).
        edges.push({ from: way.from, key: way.key, to: got });
        console.log('arrow closure', 'reaching', node.id, 'again by', label(way.from), way.key, 'landed on', label(got));
      }
      return false;
    };
    // A start given as a step: where that step, taken once the controls are marked, lands.
    if (typeof start === 'function') { await start(); start = await landed(); }
    const edges = [], dead = [], skipped = new Set();
    for (let i = 0; i < explore.length; i++) {
      const node = explore[i];
      if (node.id.startsWith('tree')) {
        for (const [home, key] of [['Home', 'ArrowUp'], ['End', 'ArrowDown']]) {
          via = null;
          const on = await p.evaluate(`(rows=>{const row=rows.find(e=>e.tabIndex===0)??rows[0];row?.focus();return Boolean(row)&&document.activeElement===row})(${treeRows(node.id)})`);
          assert.equal(on, true, `${label(node.id)}: the keys are put on one of its rows`);
          await p.key(home); await p.key(key);
          const to = await landed();
          edges.push({ from: node.id, key, to });
          if (to === node.id) { const lies = await p.evaluate(LIES(key)); if (lies.length) dead.push(`${label(node.id)} ${home} then ${key} stays; lies that way: ${lies.join(' | ')}`); }
        }
        // → from its first row: the outline's is the Outcomes heading's pencil (item 305), a row with nothing under it,
        // so → goes on into the messages, as from a topic; the side rail's one way to the page, now New outcome is a row.
        via = null;
        await p.evaluate(`(rows=>{const row=rows.find(e=>e.tabIndex===0)??rows[0];row?.focus()})(${treeRows(node.id)})`);
        await p.key('Home'); await p.key('ArrowRight');
        edges.push({ from: node.id, key: 'ArrowRight', to: await landed() });
        // → from each open row that holds a control of its own (the Notebook row's pencil).
        const holders = await p.evaluate(`${treeRows(node.id)}.filter(e=>e.getAttribute('aria-expanded')!=='false'&&[...e.querySelectorAll('button,a[href]')].some(b=>b.checkVisibility())).length`);
        for (let n = 0; n < holders; n++) {
          await p.evaluate(`${treeRows(node.id)}.filter(e=>e.getAttribute('aria-expanded')!=='false'&&[...e.querySelectorAll('button,a[href]')].some(b=>b.checkVisibility()))[${n}]?.focus()`);
          await p.key('ArrowRight');
          edges.push({ from: node.id, key: 'ArrowRight', to: await landed() });
        }
        continue;
      }
      // ↓ last: through a box that scrolls it reads to the end, and ← and → are pressed where it stood when reached.
      // A select's ↑ and ↓ are its own, choosing among its options (and opening its menu on a Mac): only ← and →.
      for (const key of ['ArrowUp', 'ArrowLeft', 'ArrowRight', 'ArrowDown']) {
        await p.evaluate(REMARK);
        via = { from: node.id, key };
        const press = () => p.evaluate(`(e=>{if(!e||!e.isConnected||(e.matches('textarea,[contenteditable]')&&(e.value??e.textContent)!=='')||(e.matches('select')&&${key === 'ArrowUp' || key === 'ArrowDown'}))return false;e.focus();return document.activeElement===e})(document.activeElement?.dataset?.arrowNode==='${node.id}'?document.activeElement:[...document.querySelectorAll('[data-arrow-node="${node.id}"]')].find(x=>x.checkVisibility())??null)`);
        let ok = await press();
        if (!ok && node.via && await reachAgain(node)) ok = await press();
        if (!ok) { skipped.add(node.id); continue; }
        // The Reader's side grips resize both edges around the centre. A
        // horizontal press must keep focus on the grip, even at a width limit.
        if (scope === '#reader' && (key === 'ArrowLeft' || key === 'ArrowRight')) {
          const grip = await p.evaluate(`(e=>e.matches('#reader > .composer-edge') && ({
            side:e.dataset.edge, width:e.parentElement.getBoundingClientRect().width,
            min:Number(e.getAttribute('aria-valuemin')), max:Number(e.getAttribute('aria-valuemax'))
          }))(document.activeElement)`);
          if (grip) {
            await arrowPress(p, key);
            const to = await landed();
            edges.push({ from: node.id, key, to });
            assert.equal(to, node.id, `${key} keeps focus on the ${grip.side} resize grip`);
            resized.push(grip.side + ' ' + key);
            const inward = grip.side === 'left' ? key === 'ArrowRight' : key === 'ArrowLeft';
            const expected = Math.max(grip.min, Math.min(grip.max, grip.width + (inward ? -32 : 32)));
            const width = await p.evaluate("document.getElementById('reader').getBoundingClientRect().width");
            assert.ok(Math.abs(width - expected) <= 1, `${grip.side} grip ${key} resized Reader to ${width}, expected ${expected}`);
            continue;
          }
        }
        // While the next control is out of sight the arrow scrolls toward it; pressed on, it lands there.
        let to = node.id;
        const before = await p.evaluate(ACTED);
        // On as long as each press scrolls: a long message in the Reader's box is read a line at a time first.
        for (let n = 0; n < 400 && to === node.id; n++) {
          const step = await arrowPress(p, key);
          to = await landed();
          if (!step.scrolled) break;
        }
        edges.push({ from: node.id, key, to });
        if (to === node.id && await p.evaluate(ACTED) === before) { const lies = await p.evaluate(LIES(key)); if (lies.length) dead.push(`${label(node.id)} ${key} stays; lies that way: ${lies.join(' | ')}`); }
      }
      // → from the message enters its first visible control. Try it
      // again after ↓ has brought the phone's end buttons into view.
      if (scope === '#reader' && node.label === 'source-body' &&
          await p.evaluate("!!document.querySelector('#source-body .end-step:enabled')")) {
        assert.ok(await focusNode(node.id), 'the message can take focus at its end');
        via = { from: node.id, key: 'ArrowRight' };
        await p.key(via.key);
        assert.ok(await p.evaluate("document.activeElement === document.querySelector('#source-body .end-step:enabled')"),
          '→ reaches the first enabled step at the end of the message');
        edges.push({ ...via, to: await landed() });
      }
    }
    if (scope === '#reader') assert.deepEqual(resized.sort(), [
      'left ArrowLeft', 'left ArrowRight', 'right ArrowLeft', 'right ArrowRight'
    ], 'both Reader grips receive both horizontal keys');
    if (through) for (const key of ['ArrowUp', 'ArrowDown']) {
      via = null;
      const on = await p.evaluate(`(e=>{e?.focus();return Boolean(e)&&document.activeElement===e})(document.querySelector(${JSON.stringify(through)}))`);
      assert.equal(on, true, `the keys are put on ${through}`);
      let to = 'out';
      for (let n = 0; n < 40 && to === 'out'; n++) { await arrowPress(p, key); to = await landed(); }
      edges.push({ from: 'out', key, to });
    }
    const reached = new Set(), queue = [start];
    while (queue.length) { const at = queue.shift(); if (reached.has(at)) continue; reached.add(at); for (const edge of edges) if (edge.from === at) queue.push(edge.to); }
    // A control that stopped showing while the arrows were pressed (More outcomes, once every outcome is drawn)
    // is none the arrows must reach; it is named in the evidence as gone.
    await p.evaluate(REMARK);
    const unreached = nodes.filter(node => !reached.has(node.id));
    const showing = await p.evaluate(`${JSON.stringify(unreached.map(node => node.id))}.map(id=>id.startsWith('tree')?${'true'}:[...document.querySelectorAll('[data-arrow-node="'+id+'"]')].some(e=>e.checkVisibility({visibilityProperty:true})&&!e.closest('[inert]')))`);
    const gone = unreached.filter((node, at) => !showing[at]).map(node => node.label);
    const missing = unreached.filter((node, at) => showing[at]).map(node => node.label);
    if (gone.length) console.log('arrow closure', scope, 'gone while pressed', JSON.stringify(gone));
    // What each arrow did, for the evidence when a control is missed.
    if (missing.length || dead.length) console.log('arrow closure', scope, JSON.stringify({ start, missing, dead, skipped: [...skipped].map(label), edges: edges.map(edge => `${label(edge.from)} ${edge.key} → ${label(edge.to)}`) }));
    return { missing, gone, marked: nodes.map(node => node.label), lost: edges.filter(edge => edge.to === 'page').map(edge => `${label(edge.from)} ${edge.key}`), dead, count: nodes.length };
  };

  await check('rail arrows ↑ above the outline\'s first row goes on up the side rail to New outcome, the chips and the logo block, ↓ below its last row reaches Keys and then the rail\'s foot, and the arrows reach every control in the side rail', async () => {
    for (const theme of ['light', 'dark']) {
      const p = await arrowsAt('rail-arrows-outline-' + theme, '/?topic=t1', 'laptop', theme);
      await settled(p, 'the topic is up');
      await tabToOutline(p);
      // The outline's first row is the Outcomes heading's pencil, New outcome (item 305): Home lands on it, and it is
      // just above the first outcome.
      await p.key('Home');
      assert.equal(await keyedAt(p), 'outline:outline-new-outcome', 'Home is the outline\'s first row, New outcome');
      await p.key('ArrowDown');
      assert.match(await keyedAt(p), /^(name|topic):/, '↓ from New outcome is the first outcome');
      await p.key('ArrowUp');
      assert.equal(await keyedAt(p), 'outline:outline-new-outcome', '↑ above the first outcome is New outcome, just above it');
      const up = await walk(p, 'ArrowUp');
      assert.ok(!up.includes('page'), 'no arrow loses the focus to the page: ' + up.join(' → '));
      assert.ok(up.length > 2 && up.slice(1).every(at => at.startsWith('rail:') && !at.startsWith('rail:row:')), '↑ above New outcome goes on up the side rail, out of the outline: ' + up.join(' → '));
      assert.ok(up.some(at => /^rail:(Theseus Outcomes|health-link|How Theseus answers)/.test(at)), '↑ reaches the logo block: ' + up.join(' → '));
      await shot(p, 'rail-arrows-logo-laptop-' + theme);
      // Back down, into the outline's one stop.
      const down = await walk(p, 'ArrowDown', 30, at => at.startsWith('rail:row:'));
      assert.ok(!down.includes('page'), 'no arrow loses the focus coming down: ' + down.join(' → '));
      assert.match(await keyedAt(p), /^(name:|topic:|outline:outline-new-outcome$)/, '↓ comes back into the outline: ' + down.join(' → '));
      // → from New outcome, a row with nothing under it, goes on into the messages (docs/interaction.md, "Between the
      // panes"): the side rail's way on to the page. ← comes back.
      await p.key('Home');
      assert.equal(await keyedAt(p), 'outline:outline-new-outcome', 'Home is New outcome again');
      await p.key('ArrowRight');
      assert.match(await keyedAt(p), /^message:/, '→ from New outcome goes on into the messages');
      await p.key('ArrowLeft');
      assert.match(await keyedAt(p), /^(name|topic):/, '← from the messages comes back to the outline');
      // Below the last row: Keys, and ↑ from it back to the outline.
      await p.key('End');
      const last = await keyedAt(p);
      await p.key('ArrowDown');
      assert.equal(await keyedAt(p), 'outline:Keys', `↓ below the last row (${last}) reaches Keys`);
      assert.equal(await focusInView(p), true, 'Keys comes into view');
      // Below Keys, the rail's foot (item 628): the guide's ?, then Health under it; ↑ goes back the same way.
      await p.key('ArrowDown');
      assert.match(await focusAt(p), /^rail:How Theseus answers/, '↓ below Keys reaches the guide\'s ? at the rail\'s foot');
      assert.equal(await focusInView(p), true, 'the guide\'s ? comes into view');
      await p.key('ArrowDown');
      assert.equal(await focusAt(p), 'rail:health-link', '↓ again reaches Health, under it');
      await p.key('ArrowUp'); await p.key('ArrowUp');
      assert.equal(await keyedAt(p), 'outline:Keys', '↑ twice comes back to Keys');
      await p.key('ArrowUp');
      assert.ok((await focusAt(p)).startsWith('rail:row:'), '↑ from Keys comes back to the outline');
      if (theme === 'light') {
        const { missing, lost, dead, count } = await arrowClosure(p, '#rail', treeStart(p, '#outline'));
        assert.ok(count > 5, 'the side rail has its controls: ' + count);
        assert.deepEqual(missing, [], 'the arrows reach every control in the side rail from the outline');
        assert.deepEqual(lost, [], 'and no arrow there loses the focus to the page');
        assert.deepEqual(dead, [], 'and none stays put where a control lies that way');
      }
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  await check('rail arrows on a phone, in the side rail\'s drawer, ↑ above the outline\'s first row goes on up to New outcome and the logo block, and the arrows reach every control in the drawer and never the page behind, at 390, 375 and 320', async () => {
    for (const size of ['390', '375', '320']) {
      const p = await arrowsAt('rail-arrows-drawer-' + size, '/?topic=t1', size, size === '390' ? 'dark' : 'light');
      await topicUp(p, size + ': the topic is up');
      await until(() => p.evaluate("(b=>{b?.focus();return Boolean(b)&&document.activeElement===b})(document.getElementById('rail-open'))"), size + ': ☰ Topics takes the focus');
      // Each focus move from Return on, for the evidence if the focus does not end in the drawer.
      await p.evaluate("(()=>{const d=e=>e?(e.id||e.tagName+':'+(e.getAttribute('aria-label')||e.textContent||'').trim().slice(0,24))+(e.isConnected?'':' (gone)'):'none';window.__focusMoves=[];for(const t of ['focusin','focusout'])document.addEventListener(t,e=>window.__focusMoves.push(t+' '+d(e.target)+' → '+d(e.relatedTarget)+' @'+Math.round(performance.now())),true);document.addEventListener('keydown',e=>{if(e.key==='Enter')window.__focusMoves.push('Return: the open topic in the rail '+JSON.stringify([...document.querySelectorAll('#rail a[aria-current=page]')].map(a=>[a.textContent.trim().slice(0,20),a.checkVisibility(),Boolean(a.closest('[inert]')),a.parentElement?.id||a.parentElement?.className])))},true)})()");
      await p.key('Enter');
      await until(() => p.evaluate("document.getElementById('rail-open').getAttribute('aria-expanded')==='true' && Boolean(document.activeElement?.closest?.('#rail'))"), size + ': Return on ☰ Topics opens the drawer, the focus in it')
        .catch(async error => { throw Error(error.message + ': ' + await p.evaluate("JSON.stringify({expanded:document.getElementById('rail-open').getAttribute('aria-expanded'),open:document.getElementById('rail').classList.contains('open'),active:(e=>e&&(e.id||e.tagName+':'+(e.textContent||'').trim().slice(0,30)))(document.activeElement),current:[...document.querySelectorAll('#rail a[aria-current=page]')].map(e=>[e.textContent.trim().slice(0,30),e.isConnected,e.checkVisibility(),Boolean(e.closest('[inert]'))]),moves:window.__focusMoves})")); });
      await until(() => p.evaluate("[...document.querySelectorAll('#outline [role=treeitem]')].some(e=>e.checkVisibility())"), size + ': the outline shows in the drawer')
        .catch(async error => { await shot(p, 'rail-arrows-drawer-missing-' + size); throw Error(error.message + ': ' + await p.evaluate("JSON.stringify({rows:[...document.querySelectorAll('#outline [role=treeitem]')].map(e=>[e.textContent.trim().slice(0,30),e.checkVisibility()]),outline:document.getElementById('outline')?.innerHTML.length,open:document.getElementById('rail').className})")); });
      await p.evaluate("(rows=>(rows.find(e=>e.tabIndex===0)??rows[0]).focus())([...document.querySelectorAll('#outline [role=treeitem]')].filter(e=>e.checkVisibility()))");
      // The outline's first row is New outcome (item 305): Home lands on it, just above the first outcome, and ↑ goes on
      // up out of the outline from it.
      await p.key('Home');
      assert.equal(await keyedAt(p), 'outline:outline-new-outcome', `${size}: Home is the outline's first row, New outcome`);
      await p.key('ArrowDown'); await p.key('ArrowUp');
      assert.equal(await keyedAt(p), 'outline:outline-new-outcome', `${size}: ↑ above the first outcome is New outcome`);
      // → from it, the page behind the drawer taking no keys, stays in the drawer.
      await p.key('ArrowRight');
      assert.match(await focusAt(p), /^rail:/, `${size}: → from New outcome stays in the drawer, never the page behind`);
      await p.evaluate("document.getElementById('outline-new-outcome').focus()");
      const up = await walk(p, 'ArrowUp');
      assert.ok(!up.includes('page'), `${size}: no arrow loses the focus: ${up.join(' → ')}`);
      assert.ok(up.length > 1 && up.slice(1).every(at => !at.startsWith('rail:row:')), `${size}: ↑ above New outcome goes on up, out of the outline: ${up.join(' → ')}`);
      assert.ok(up.every(at => at.startsWith('rail:')), `${size}: the arrows stay in the drawer: ${up.join(' → ')}`);
      if (size === '390') await shot(p, 'rail-arrows-drawer-390-dark');
      const { missing, lost, dead, count } = await arrowClosure(p, '#rail', treeStart(p, '#outline'));
      assert.ok(count > 5, `${size}: the drawer has its controls (${count})`);
      assert.deepEqual(missing, [], `${size}: the arrows reach every control in the drawer`);
      assert.deepEqual(lost, [], `${size}: and none loses the focus to the page`);
      assert.deepEqual(dead, [], `${size}: and none stays put where a control lies that way`);
      assert.match(await focusAt(p), /^rail:/, `${size}: the focus is still in the drawer`);
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  await check('rail arrows ↓ past the last message goes on down the page to the People row and the reply, ↑ comes back to the last message, at 1280, 390, 375 and 320', async () => {
    for (const size of ['laptop', '390', '375', '320']) {
      const p = await arrowsAt('rail-arrows-feed-' + size, '/?topic=t1', size);
      await topicUp(p, size + ': the topic is up, its messages drawn');
      await emptyReply(p, size);
      const lastId = await p.evaluate("[...document.querySelectorAll('#messages [data-id]')].filter(e=>e.checkVisibility()).at(-1).dataset.id");
      // Into the messages with the keys, as a person does: ↓ from the page lights one.
      await p.evaluate("document.activeElement?.blur()");
      await p.key('ArrowDown');
      assert.match(await focusAt(p), /^message:/, size + ': ↓ from the page lights a message');
      const down = await walk(p, 'ArrowDown', 60, at => !at.startsWith('message:'));
      const below = down.at(-1);
      assert.ok(down.includes('message:' + lastId), `${size}: ↓ goes down the feed to the last message: ${down.join(' → ')}`);
      assert.ok(below.startsWith('main:'), `${size}: ↓ past the last message goes on down the page, not ${below}: ${down.join(' → ')}`);
      assert.equal(await p.evaluate("Boolean(document.querySelector('#messages')?.compareDocumentPosition(document.activeElement) & Node.DOCUMENT_POSITION_FOLLOWING)"), true,
        `${size}: to what lies below the messages (${below})`);
      assert.equal(await focusInView(p), true, size + ': which comes into view');
      if (size === 'laptop' || size === '390') await shot(p, 'rail-arrows-below-' + size);
      // On down to the reply, never lost.
      const more = await walk(p, 'ArrowDown', 20);
      assert.ok(!more.includes('page'), `${size}: no arrow loses the focus below the messages: ${more.join(' → ')}`);
      assert.ok(more.some(at => /^main:(topic-people|participants|people|inline-|new-message-sheet)/.test(at) || /^main:.*(Remove|People|reply|message)/i.test(at)), `${size}: ↓ reaches the People row or the reply: ${more.join(' → ')}`);
      // Back up to the last message.
      const up = await walk(p, 'ArrowUp', 30, at => at.startsWith('message:'));
      assert.equal(up.at(-1), 'message:' + lastId, `${size}: ↑ comes back to the last message: ${up.join(' → ')}`);
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  await check('rail arrows on a message\'s bar ← and → move along its buttons, and ↑ and ↓ go on from its message as from the message itself', async () => {
    const p = await arrowsAt('rail-arrows-bar', '/?topic=t1', 'laptop');
    await topicUp(p, 'the topic is up, its messages drawn');
    const lastId = await p.evaluate("[...document.querySelectorAll('#messages [data-id]')].filter(e=>e.checkVisibility()).at(-1).dataset.id");
    // The keys on the last message: what ↑ from it reaches, and back.
    await p.evaluate("document.activeElement?.blur()");
    await p.key('ArrowDown');
    await walk(p, 'ArrowDown', 60, at => at === 'message:' + lastId);
    assert.equal(await focusAt(p), 'message:' + lastId, 'the keys are on the last message');
    await p.key('ArrowUp');
    const above = await focusAt(p);
    await p.key('ArrowDown');
    assert.equal(await focusAt(p), 'message:' + lastId, '↓ comes back to the last message');
    const toBar = async () => { for (let n = 0; n < 4 && !(await focusAt(p)).startsWith('bar:'); n++) await p.key('Tab'); return focusAt(p); };
    const first = await toBar();
    assert.match(first, /^bar:/, 'Tab reaches the message\'s bar');
    const along = await walk(p, 'ArrowRight', 8);
    assert.ok(along.length > 1 && along.every(at => at.startsWith('bar:')), '→ moves along the bar\'s buttons: ' + along.join(' → '));
    assert.equal(along.at(-1), 'bar:more', '→ reaches ⋯, the bar\'s last');
    const back = await walk(p, 'ArrowLeft', 8);
    assert.equal(back.at(-1), first, '← comes back along them to the first: ' + back.join(' → '));
    await shot(p, 'rail-arrows-bar-laptop');
    await p.key('ArrowUp');
    assert.equal(await focusAt(p), above, '↑ from the bar goes where ↑ from its message goes');
    await p.key('ArrowDown');
    assert.equal(await focusAt(p), 'message:' + lastId, '↓ comes back to the last message');
    assert.match(await toBar(), /^bar:/, 'Tab reaches its bar again');
    await p.key('ArrowDown');
    assert.match(await focusAt(p), /^main:/, '↓ from the last message\'s bar goes on down the page, as from the message');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail arrows ↑ above the right rail reach Clear tag, ↓ returns to Dossiers, and the keys reach the current topic’s Notebook and every rail control', async () => {
    // A topic normally shows the Dock alone. A real tag filter draws the
    // Notebook here with a control above the first section. The same tag
    // on a sibling topic must never bring that topic’s page into this tree.
    const [a, b] = await railPair('rail-keys');
    const tag = (id, target) => fixtureCommand(facts, 'rail-tag-' + id, 'stack.tag', target,
      { name: 'Fieldwork', applied: true }, { tag_revision: 0 });
    await tag('opening', { message_id: a.root });
    for (const { id } of [a, b]) {
      const page = id + '-page';
      const receipt = await control({ method: 'agent_page', operation_id: 'create-' + page, topic_id: id,
        item_id: page, title: 'Field notes', body: 'Observations in ' + id });
      assert.equal(receipt.status, 'committed');
      await tag(page, { topic_id: id, page_id: page });
    }
    // The agent opened this topic. Start with it read so the separate unread
    // action cannot disappear between the two Down presses.
    await fixtureCommand(facts, 'rail-keys-read', 'topic.read_through', { topic_id: a.id }, { seq: Number.MAX_SAFE_INTEGER });
    const p = await arrowsAt('rail-arrows-things', '/?topic=' + a.id, 'laptop');
    await settled(p, 'the topic is up');
    await noScope(p);
    const filter = '#things .tag-switch[data-tag-key=fieldwork]';
    const first = dock + ' > summary', opening = dock + ` button[data-open-dossier="${a.root}"]`;
    const notebook = '#things details[data-key=notebook]', heading = notebook + ' > summary';
    const create = heading + ' .notebook-create', note = notebook + ' a[data-page-id]';
    const drawn = selector => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility({visibilityProperty:true}))`);
    await until(() => drawn(filter), 'the topic offers the seeded tag');
    await press(p, filter);
    await until(async () => await drawn(filter + '[aria-pressed=true]') && await drawn(opening) &&
      await drawn(create) && await drawn(note + '[role=treeitem]'), 'the tag shows its dossier, Notebook action and page');
    await settled(p, 'tagged sections have finished reading');
    await until(async () => !(await drawn(dock + ' [data-open-dossier-unread]')), 'the opening has no unread stop');
    await noScope(p);
    assert.deepEqual(await p.evaluate(`[...document.querySelectorAll('${note}')].map(e=>[e.dataset.pageId,e.getAttribute('href')])`),
      [[a.id + '-page', '?topic=' + a.id + '&page=' + a.id + '-page']], 'only this topic’s page, with the right destination');

    const on = selector => p.evaluate(`document.activeElement.matches(${JSON.stringify(selector)})`);
    const step = async (key, selector, why) => {
      await p.key(key);
      assert.ok(await on(selector), `${why}, got ${await focusAt(p)}`);
      assert.ok(await focusInView(p), why + ': focus is in view');
    };
    const reachRail = async () => {
      for (let n = 0; n < 3; n++) {
        await p.key('ArrowRight');
        if ((await focusAt(p)).startsWith('things:')) break;
      }
      assert.match(await keyedAt(p), /^things:/, '→ reaches the right rail');
      assert.ok(await focusInView(p), 'the rail receives visible focus');
    };
    const start = await revealRailTopic(p, a);
    await p.evaluate(`document.querySelector('${start}').focus()`);
    assert.equal(await keyedAt(p), 'topic:' + a.id, 'the keys start on this topic in the outline');
    assert.ok(await focusInView(p), 'the outline topic is in view');
    await reachRail();
    await step('Home', first, 'Home reaches Dossiers');
    await step('ArrowUp', '#things .rail-tag-clear', '↑ above the first heading reaches Clear tag');
    await step('ArrowDown', first, '↓ returns to the first heading');
    await step('ArrowRight', first + ' .things-disclosure', '→ reaches the separate disclosure');
    await step('ArrowDown', opening, '↓ from the disclosure reaches the tagged opening');
    await step('ArrowDown', heading, '↓ reaches the Notebook heading');
    const toCreate = async () => {
      await step('ArrowRight', heading + ' .things-disclosure', '→ on open Notebook reaches its disclosure');
      await step('ArrowRight', create, '→ reaches New page');
    };
    await toCreate();
    await step('ArrowUp', opening, '↑ from New page goes to the preceding dossier');
    await step('ArrowDown', heading, '↓ returns to Notebook');
    await toCreate();
    await step('ArrowDown', note, '↓ from New page reaches the page below');
    await step('ArrowUp', heading, '↑ from the page returns to the section');
    await toCreate();
    await step('ArrowRight', note, '→ from New page enters the first page');
    assert.deepEqual(await pressRing(p), { visible: true, ring: 'solid', rails: 1 }, 'only the page has the keyboard ring');
    await step('ArrowUp', heading, 'back on the heading');
    await p.key('ArrowLeft', 4);
    await until(() => on(heading + '[aria-expanded=false]'), '⌘← folds Notebook in place');
    assert.equal(await drawn(note), false, 'the folded page is out of the tree');
    await step('ArrowRight', heading, '→ opens the folded section without moving the focus');
    await until(() => drawn(note + '[role=treeitem]'), 'the page is a tree row again');
    await toCreate();
    await step('ArrowLeft', '#messages [data-id], #messages [data-id] *', '← from New page returns to the messages');
    await reachRail();
    await step('End', filter, 'End reaches the last row, the only tag');
    await step('Home', first, 'Home returns from the last row');
    // Left into the feed and Right back were checked above. Following
    // the other panes' arrows here can change the topic and discard the
    // Dock controls before we check whether the right rail reached them.
    const { missing, gone, marked, lost, dead } = await arrowClosure(p, '#things', treeStart(p, '#things'), '#main, #rail');
    for (const label of ['One dossier at a time', 'Every dossier in the feed', 'Hide quiet'])
      assert.ok(marked.includes(label), label + ' was a visible keyboard stop at the start of the traversal');
    assert.deepEqual(gone, [], 'no unreached right rail control disappeared during traversal');
    assert.deepEqual(missing, [], 'the arrows reach every control in the right rail from its sections');
    assert.deepEqual(lost, [], 'and no arrow there loses the focus to the page');
    assert.deepEqual(dead, [], 'and none stays put where a control lies that way');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail arrows on the Outcomes home, an outcome\'s page, its pipeline and its Conversation, with nothing focused ↓ lands on a control in view, and the arrows go on from it, never to the page, at 1280, 390, 375 and 320', async () => {
    await control({ method: 'pipeline', kind: 'pipeline.configure', operation_id: 'rail-arrows-pipeline', target: { workspace_id: 'w1' }, args: { enabled: true } });
    try {
      for (const size of ['laptop', '390', '375', '320']) for (const [name, url, reaches] of [
        ['home', '/', /^main:w1$|Isolated wiring|outcome\d|topic/i], ['outcome', '/?workspace=w1', /topic|t1|New topic/i], ['pipeline', '/?pipeline=w1', /./], ['conversation', '/?conversation=w1', /./]]) {
        const p = await arrowsAt(`rail-arrows-${name}-${size}`, url, size, size === '390' ? 'dark' : 'light');
        await until(() => p.evaluate('document.body?.dataset.ready==="true"').catch(() => false), `${size} ${name}: the page is up`);
        await p.evaluate("document.activeElement?.blur()");
        await p.key('ArrowDown');
        const first = await focusAt(p);
        assert.notEqual(first, 'page', `${size} ${name}: ↓ with nothing focused lands on a control`);
        assert.equal(await focusInView(p), true, `${size} ${name}: one in view (${first})`);
        const down = await walk(p, 'ArrowDown', 25);
        assert.ok(!down.includes('page'), `${size} ${name}: ↓ never loses the focus: ${down.join(' → ')}`);
        assert.ok(down.length > 1, `${size} ${name}: ↓ goes on from the first control: ${down.join(' → ')}`);
        if (!down.some(at => reaches.test(at))) assert.fail(`${size} ${name}: ↓ reaches what the page lists: ${down.join(' → ')}; it stopped on ${await p.evaluate(`(e=>{const r=e.getBoundingClientRect(),near=[...document.querySelectorAll('#main a[href],#main button')].filter(x=>x!==e&&x.checkVisibility()).map(x=>{const b=x.getBoundingClientRect();return [x.textContent.trim().slice(0,20),Math.round(b.top),Math.round(b.bottom),Math.round(b.left),Math.round(b.right),Boolean(x.closest('[inert]'))]}).filter(b=>b[2]>r.top-10);return JSON.stringify({html:e.outerHTML.slice(0,240),box:[Math.round(r.top),Math.round(r.bottom),Math.round(r.left),Math.round(r.right)],scrollY,inner:innerHeight,doc:document.documentElement.scrollHeight,below:near.slice(0,12)})})(document.activeElement)`)}`);
        if (size === 'laptop' || size === '320') {
          // From the first control ↓ lands on with nothing focused, the arrows reach every control on the page.
          const first = async () => { await p.evaluate("document.activeElement?.blur()"); await p.key('ArrowDown'); return p.evaluate("document.activeElement?.dataset?.arrowNode ?? 'none'"); };
          const { missing, lost, dead, count } = await arrowClosure(p, 'body', first);
          assert.ok(count > 2, `${size} ${name}: the page has its controls (${count})`);
          assert.deepEqual(missing, [], `${size} ${name}: the arrows reach every control on the page from the first`);
          assert.deepEqual(lost, [], `${size} ${name}: and no arrow loses the focus to the page`);
          assert.deepEqual(dead, [], `${size} ${name}: and none stays put where a control lies that way`);
        }
        const up = await walk(p, 'ArrowUp', 25);
        assert.ok(!up.includes('page'), `${size} ${name}: ↑ never loses the focus: ${up.join(' → ')}`);
        for (const key of ['ArrowRight', 'ArrowLeft']) { await p.key(key); assert.notEqual(await focusAt(p), 'page', `${size} ${name}: ${key} keeps a control focused`); }
        if (size === 'laptop' || size === '390') await shot(p, `rail-arrows-${name}-${size}`);
        if (name === 'pipeline') {
          // A one-line field the arrows land in never holds them: ← and → move its cursor, ↑ and ↓ go on.
          await p.evaluate("(()=>{const f=document.querySelector('[data-key=\"add:next\"] input');f.scrollIntoView({block:'center'});f.focus();return true})()");
          await p.send('Input.insertText', { text: 'Half a title' });
          await p.key('ArrowLeft');
          assert.deepEqual(await p.evaluate("(f=>[document.activeElement===f,f.selectionStart])(document.querySelector('[data-key=\"add:next\"] input'))"), [true, 11], `${size}: ← in the line moves its cursor, the focus staying`);
          await p.key('ArrowDown');
          const left = await focusAt(p);
          assert.ok(left !== 'page' && !(await p.evaluate("document.activeElement===document.querySelector('[data-key=\"add:next\"] input')")), `${size}: ↓ in the one-line field goes on to the control below, not ${left}`);
          assert.equal(await p.evaluate("document.querySelector('[data-key=\"add:next\"] input').value"), 'Half a title', `${size}: and the line keeps its words`);
        }
        assert.deepEqual(p.errors, []); await p.close();
      }
    } finally {
      await control({ method: 'pipeline', kind: 'pipeline.configure', operation_id: 'rail-arrows-pipeline-off', target: { workspace_id: 'w1' }, args: { enabled: false } });
    }
  });

  await check('rail arrows a control out of sight is scrolled toward a third of a window at a time, the words between read on the way, and once it shows the next press lands on it', async () => {
    const SCROLLED = "(()=>{let t=scrollY;for(let e=document.getElementById('far-button').parentElement;e&&e!==document.body;e=e.parentElement)t+=e.scrollTop;return t})()";
    for (const size of ['laptop', '390', '375', '320']) {
      const p = await arrowsAt('rail-arrows-far-' + size, '/', size);
      await until(() => p.evaluate('document.body?.dataset.ready==="true"').catch(() => false), size + ': the home page is up');
      // Words a long way below the last control, then one more control.
      await p.evaluate(`(()=>{const main=document.getElementById('main'),words=document.createElement('div'),far=document.createElement('button');
        words.id='far-words';words.style.height=(innerHeight*3)+'px';words.textContent='Words to read on the way.';far.id='far-button';far.type='button';far.textContent='Far below';
        main.append(words,far);return true})()`);
      // On the last control above the words; a list the page draws again meanwhile takes the focus with the old one, so until it holds.
      await until(() => p.evaluate("(c=>{const e=c.at(-1);if(document.activeElement!==e){e.focus();e.scrollIntoView({block:'end'})}return document.activeElement===e})([...document.querySelectorAll('#main button, #main a[href]')].filter(e=>e.id!=='far-button'&&e.checkVisibility()))"),
        size + ': the last control above the words takes the focus');
      const from = await focusAt(p), h = await p.evaluate('innerHeight');
      const steps = [];
      for (let n = 0; n < 30 && await focusAt(p) !== 'main:far-button'; n++) {
        const y = await p.evaluate(SCROLLED);
        const { at } = await arrowPress(p, 'ArrowDown');
        steps.push({ at, by: await p.evaluate(SCROLLED) - y });
      }
      const said = `${size}: ${from} → ${JSON.stringify(steps)}`;
      assert.equal(steps.at(-1)?.at, 'main:far-button', said + ': ↓ reaches the control far below');
      const scrolls = steps.slice(0, -1);
      assert.ok(scrolls.length >= 3, said + ': it is not reached in one press, the words between scrolled past first');
      assert.ok(scrolls.every(step => step.at === from && step.by > 0 && step.by <= h / 3 + 1), said + ': each press before it scrolls down a third of a window at most, the focus staying on ' + from);
      assert.equal(await focusInView(p), true, said + ': and it shows');
      // So inside a box that scrolls, from a control in that box: what the box holds out of sight lies that way of
      // the focus in it (what a box has scrolled away lies no way only of a control outside it). The words and the
      // control far below go first, so nothing but the box's own lies below the control in it.
      await p.evaluate(`(()=>{document.getElementById('far-words').remove();document.getElementById('far-button').remove();const box=document.createElement('div'),near=document.createElement('button'),words=document.createElement('div'),far=document.createElement('button');
        box.id='far-box';box.style.cssText='overflow:auto;height:'+Math.round(innerHeight/2)+'px';near.id='box-near';near.type='button';near.textContent='Near';
        words.style.height=(innerHeight*2)+'px';words.textContent='Words in the box.';far.id='box-far';far.type='button';far.textContent='Far in the box';
        box.append(near,words,far);document.getElementById('main').append(box);box.scrollIntoView({block:'center'});near.focus({preventScroll:true});return true})()`);
      const inBox = [];
      for (let n = 0; n < 30 && await focusAt(p) !== 'main:box-far'; n++) {
        const y = await p.evaluate("document.getElementById('far-box').scrollTop");
        const { at } = await arrowPress(p, 'ArrowDown');
        inBox.push({ at, by: await p.evaluate("document.getElementById('far-box').scrollTop") - y });
      }
      const boxSaid = `${size}: in the box ${JSON.stringify(inBox)}`;
      assert.equal(inBox.at(-1)?.at, 'main:box-far', boxSaid + ': ↓ from the control in the box reaches the one out of sight in it');
      assert.ok(inBox.slice(0, -1).length >= 2 && inBox.slice(0, -1).every(step => step.at === 'main:box-near' && step.by > 0), boxSaid + ': the box scrolled toward it first, the focus staying in the box');
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  await check('rail arrows on a Notebook page\'s cards ↑ above the first card goes on to the page\'s controls, ↓ comes back to the cards, and the arrows reach every control on the page, at 1280, 390, 375 and 320 and in the composer\'s sheet', async () => {
    await control({ method: 'outcome_reference', operation_id: 'rail-arrows-deck', item_id: 'rail-arrows-deck', title: 'Arrow deck', body: '## A card\n\nWords.\n\n## Another card\n\nMore words.\n' });
    const inDeck = p => p.evaluate("Boolean(document.activeElement?.closest?.('.deck-card'))");
    // ↑ from the cards until the focus leaves them: where it went at each press.
    // (On a phone a pick moves no focus: from nothing, ↑ picks the card above until the first, then goes on.)
    const outOfDeck = async p => { const seen = []; for (let n = 0; n < 10 && (await inDeck(p) || await focusAt(p) === 'page'); n++) { await arrowPress(p, 'ArrowUp'); seen.push(await focusAt(p)); } return seen; };
    for (const [size, url] of [['laptop', '/?cards=rail-arrows-deck'], ['390', '/?cards=rail-arrows-deck'], ['375', '/?cards=rail-arrows-deck'], ['320', '/?cards=rail-arrows-deck'], ['laptop', '/?topic=t1&page=rail-arrows-deck']]) {
      const where = `${size} ${url}`;
      const p = await arrowsAt('rail-arrows-deck-' + size, url, size, size === '390' ? 'dark' : 'light');
      await until(() => p.evaluate("document.body?.dataset.ready==='true' && [...document.querySelectorAll('.deck-card')].some(e=>e.checkVisibility())").catch(() => false), where + ': the cards are up');
      // At a laptop on a card, as the page puts the keys there (or ↓ from nothing picks it); on a phone, with
      // nothing focused, the card in view is the one picked.
      if (size === 'laptop') {
        if (!await inDeck(p)) { await p.evaluate("document.activeElement?.blur()"); await p.key('ArrowDown'); }
        assert.equal(await inDeck(p), true, where + ': the keys are on a card');
      } else await p.evaluate("document.activeElement?.blur()");
      const up = await outOfDeck(p);
      const out = await p.evaluate("(e=>e&&e!==document.body&&!e.closest('.deck-card'))(document.activeElement)");
      assert.equal(out, true, `${where}: ↑ above the first card goes on out of the cards: ${up.join(' → ')}`);
      assert.ok(!up.includes('page'), `${where}: and never to the page: ${up.join(' → ')}`);
      assert.equal(await focusInView(p), true, where + ': to a control in view');
      const above = await focusAt(p);
      await p.key('ArrowDown');
      assert.equal(await inDeck(p), true, `${where}: ↓ from ${above} comes back to the cards`);
      if (size === 'laptop' || size === '390') await shot(p, `rail-arrows-deck-${size}${url.includes('page=') ? '-sheet' : ''}`);
      // Every control on the page (in the sheet, the sheet's) is reached from the one above the cards.
      const scope = url.includes('page=') ? '#new-message-sheet' : 'body';
      const first = async () => { await p.evaluate("document.querySelector('.deck-card[tabindex=\"0\"]').focus()"); await outOfDeck(p); return p.evaluate("document.activeElement?.dataset?.arrowNode ?? 'none'"); };
      const { missing, lost, dead, count } = await arrowClosure(p, scope, first, '.deck-cards', '.deck-card[tabindex="0"]');
      assert.ok(count > 2, `${where}: the page has its controls (${count})`);
      assert.deepEqual(missing, [], `${where}: the arrows reach every control from the cards`);
      assert.deepEqual(lost, [], `${where}: and none loses the focus to the page`);
      assert.deepEqual(dead, [], `${where}: and none stays put where a control lies that way`);
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  await check('rail arrows in Topic settings and the Reader move between their controls and never leave the pop-up for the page behind', async () => {
    // Keep the keyboard target independent of earlier cases that post in
    // t1. Both devices read the same person's own, distinct long messages.
    const topic = 'rail-reader-keys';
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Reader keys' }] });
    const messages = new Map();
    for (const name of ['First', 'Second']) {
      const body = name + ' rail message. ' + 'A line to read in the Reader. '.repeat(80);
      const sent = await control({ method: 'agent_message', operation_id: topic + name, topic_id: topic,
        sender: 'person', whole_topic: true, body });
      messages.set(sent.result.message_id, body.trim());
    }
    const p = await arrowsAt('rail-arrows-popups', '/?topic=' + topic, 'laptop');
    await settled(p, 'the topic is up');
    await pointTopicSettings(p, until);
    await until(() => p.evaluate("document.getElementById('topic-settings')?.open"), 'Topic settings is open');
    await p.evaluate("document.querySelector('#topic-settings button:not([disabled])').focus()");
    const start = await focusAt(p);
    const seen = new Set([start]);
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowDown', 'ArrowDown']) {
      await p.key(key);
      const at = await focusAt(p);
      assert.match(at, /^dialog:/, `${key} keeps the focus in Topic settings, not ${at}`);
      seen.add(at);
    }
    assert.ok(seen.size > 1, 'the arrows move between Topic settings\' controls: ' + [...seen].join(', '));
    await shot(p, 'rail-arrows-settings-laptop');
    const first = async () => { await p.evaluate("document.querySelector('#topic-settings [data-arrow-node]').focus()"); return p.evaluate("document.activeElement?.dataset?.arrowNode ?? 'none'"); };
    const { missing, lost, dead } = await arrowClosure(p, '#topic-settings', first);
    assert.deepEqual(missing, [], 'the arrows reach every control in Topic settings');
    assert.deepEqual(lost, [], 'and none loses the focus to the page');
    assert.deepEqual(dead, [], 'and none stays put where a control lies that way');
    assert.match(await focusAt(p), /^dialog:/, 'the focus is still in Topic settings');
    await p.key('Escape');
    await until(() => p.evaluate("!document.getElementById('topic-settings').open"), 'Escape closes it');
    const enterReader = async (q, size) => {
      await q.evaluate("document.activeElement?.blur()");
      await q.key('ArrowDown');
      assert.match(await focusAt(q), /^message:/, size + ': ↓ lights a message');
      // The automatically created topic opening can precede the two posts.
      if (!messages.has((await keyedAt(q)).slice(8))) await q.key('ArrowDown');
      const at = await keyedAt(q);
      assert.match(at, /^message:/, size + ': the selected row is a message');
      const id = at.slice(8), card = `#messages .message-card[data-id="${id}"]`;
      assert.ok(messages.has(id), size + ': a seeded message has the keys');
      assert.ok(await q.evaluate(`document.activeElement.matches('${card}')`), size + ': the card itself has focus');

      // Plain Return on your own editable message opens its in-card editor.
      await q.key('Enter');
      await until(() => q.evaluate(`document.activeElement.matches('${card} #card-edit-field')`),
        size + ': Return edits that message in place');
      assert.equal(await q.evaluate("document.getElementById('reader').open"), false, size + ': Return left Reader closed');
      await q.key('Escape');
      await until(() => q.evaluate(`!document.getElementById('card-edit-field') && document.activeElement.matches('${card}')`),
        size + ': Escape returns from editing to the same card');

      // A native context press on the padding avoids selecting a word or
      // invoking the double-click edit gesture in the message body.
      // Closing the editor can leave the feed scrolling. Check the card
      // itself across polls. Moving its anchor dismisses the context menu.
      await q.evaluate(`document.querySelector('${card}').scrollIntoView({block:'center',behavior:'instant'})`);
      let last;
      await until(async () => {
        const box = await q.box(card);
        const stable = box && last && ['x', 'y', 'width', 'height'].every(key => box[key] === last[key]);
        last = box;
        return stable;
      }, size + ': the selected card holds its place');
      const { x, y } = await until(() => q.evaluate(`(()=>{const c=document.querySelector('${card}'),r=c.getBoundingClientRect();
        const x=r.left+10,y=(Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2;
        return c.contains(document.elementFromPoint(x,y)) && {x,y}})()`), size + ': the selected card owns the press');
      for (const type of ['mousePressed', 'mouseReleased'])
        await q.send('Input.dispatchMouseEvent', { type, x, y, button: 'right', clickCount: 1 });
      const item = '.message-menu-list [data-menu-key=open-reader]';
      await until(() => q.evaluate(`Boolean(document.querySelector('${item}')?.getClientRects().length)`),
        size + ': the message offers Open in Reader');
      // Press the menu where it opened. Scrolling the underlying feed dismisses it.
      if (size === '390') await tap(q, item); else await q.point(item);
      await until(async () => await q.evaluate("document.querySelector('#reader[open]:not([data-editor-pending]) #source-body')?.textContent.trim()") === messages.get(id),
        size + ': Reader shows the exact message chosen');
      assert.ok(await q.evaluate("document.getElementById('reader').contains(document.activeElement)"), size + ': focus entered Reader');
      return card;
    };
    const closeReader = async (q, size, card) => {
      assert.ok(await q.evaluate("document.querySelector('#reader[open]')?.contains(document.activeElement)"),
        size + ': the last arrow still leaves focus in Reader');
      await q.key('Escape');
      await until(() => q.evaluate(`!document.getElementById('reader').open && document.activeElement.matches('${card}')`),
        size + ': Escape closes Reader and gives the keys back to its own opener');
    };
    const opener = await enterReader(p, 'laptop');
    await p.evaluate("document.getElementById('reader-parent').focus()");
    const along = await walk(p, 'ArrowRight', 8);
    assert.ok(along.length > 2 && along.every(at => at.startsWith('dialog:')), '→ moves along the Reader\'s header: ' + along.join(' → '));
    assert.ok(along.includes('dialog:reader-close'), '→ reaches ✕: ' + along.join(' → '));
    const down = await walk(p, 'ArrowDown', 12);
    assert.ok(down.every(at => at.startsWith('dialog:')), '↓ stays in the Reader: ' + down.join(' → '));
    assert.ok(down.length > 1, '↓ goes on from the header: ' + down.join(' → '));
    // Every control in the Reader, its reply's + and 👍 and Send among them, by the arrows from its header.
    const readerClosure = async (q, size) => {
      // A link in the message's words, as a message with one has: → from the words reaches it, ← comes back.
      await q.evaluate("(b=>{const a=document.createElement('a');a.href='#arrow-link';a.id='arrow-link';a.textContent='a link in the words';b.prepend(a,' ')})(document.getElementById('source-body'))");
      await q.evaluate("(b=>{b.scrollTop=0;b.focus()})(document.getElementById('source-body'))");
      await q.key('ArrowRight');
      assert.equal(await focusAt(q), 'dialog:arrow-link', size + ': → from the message\'s words reaches the link in them');
      await q.key('ArrowLeft');
      assert.equal(await focusAt(q), 'dialog:source-body', size + ': ← from the link comes back to the words');
      // ↓ from the top of a long message reads it a step at a time to its end, then goes on to the reply below.
      const end = await q.evaluate("(b=>{b.scrollTop=0;b.focus();return b.scrollHeight-b.clientHeight})(document.getElementById('source-body'))");
      const through = await walk(q, 'ArrowDown', 80, at => size === '390' && at === 'dialog:writing-body');
      assert.ok(through.every(at => at.startsWith('dialog:')), size + ': ↓ stays inside Reader');
      // On the phone, entering the one-line reply field unfolds
      // the composer and places the recipient directly above the field.
      const reply = size === '390' ? 'dialog:writing-body' : 'dialog:who-chip';
      assert.equal(through[1], reply, `${size}: ↓ through the message enters the reply: ${through.join(' → ')}`);
      if (size === '390') {
        // Opening the composer shortens the viewport. Use its reading height.
        const readTo = await q.evaluate("document.getElementById('source-body').scrollTop");
        assert.ok(end > 0 && readTo >= end - 1, '↓ read to the end before the reply expanded');
        assert.ok(await q.evaluate("document.querySelector('#source-body .end-step:enabled')?.getClientRects().length"),
          'the phone offers a step to the other message');
        assert.equal(await focusAt(q), 'dialog:writing-body', 'the phone reply field has focus before ↑');
        await q.key('ArrowUp');
        assert.equal(await focusAt(q), 'dialog:who-chip', '↑ reaches the recipient of the expanded phone reply');
      }
      // Read to its end, the message's box has scrolled its link up out of sight, above the header on the page but
      // inside the box below it: ↑ from the header lands on nothing there, and leaves the message where it was read to.
      // (At a laptop's width the message fits its box: words are added below for this, and taken away after.)
      const was = await q.evaluate("(b=>{const was=b.scrollTop,more=document.createElement('div');more.id='arrow-more';more.textContent='More words.\\n'.repeat(120);b.append(more);return was})(document.getElementById('source-body'))");
      const read = await q.evaluate("(b=>{b.scrollTop=b.scrollHeight;const l=document.getElementById('arrow-link').getBoundingClientRect(),k=b.getBoundingClientRect();return {top:b.scrollTop,hidden:l.bottom<=k.top,at:[Math.round(l.top),Math.round(l.bottom),Math.round(k.top),b.scrollTop,b.scrollHeight,b.clientHeight].join(' ')}})(document.getElementById('source-body'))");
      assert.equal(read.hidden, true, `${size}: the link in the words is scrolled up out of the message's box (link top, bottom, box top, scrolled, height, shows: ${read.at})`);
      const heads = await q.evaluate("[...document.querySelectorAll('#reader .reader-header a[href],#reader .reader-header button')].filter(e=>e.checkVisibility()).length");
      assert.ok(heads > 2, `${size}: the header's controls show (${heads})`);
      for (let n = 0; n < heads; n++) {
        const from = await q.evaluate(`(e=>(e.focus(),e.id||e.textContent.trim()))([...document.querySelectorAll('#reader .reader-header a[href],#reader .reader-header button')].filter(e=>e.checkVisibility())[${n}])`);
        await q.key('ArrowUp');
        assert.notEqual(await focusAt(q), 'dialog:arrow-link', `${size}: ↑ from ${from} never lands on the link scrolled out of the message's box`);
        assert.equal(await q.evaluate("document.getElementById('source-body').scrollTop"), read.top, `${size}: ↑ from ${from} leaves the message scrolled where it was read to, not back up toward the link out of sight in its box`);
      }
      await q.evaluate(`(b=>{document.getElementById('arrow-more').remove();b.scrollTop=${was}})(document.getElementById('source-body'))`);
      const readerFirst = async () => { await q.evaluate("document.getElementById('reader-parent').focus()"); return q.evaluate("document.activeElement?.dataset?.arrowNode ?? 'none'"); };
      const ranges = await q.evaluate(`[...document.querySelectorAll('#reader > .composer-edge')].map(e =>
        [Number(e.getAttribute('aria-valuemin')), Number(e.getAttribute('aria-valuemax'))])`);
      assert.equal(ranges.length, 2, size + ': both Reader grips are present');
      for (const [min, max] of ranges) {
        if (size === '390') assert.deepEqual([min, max], [280, 390], 'phone Reader can narrow and return to full width');
        else assert.ok(min === 760 && max > min && max <= ARROW_SIZES[size].width - 48, 'laptop Reader has room to resize');
      }
      const { missing, lost, dead } = await arrowClosure(q, '#reader', readerFirst);
      assert.deepEqual(missing, [], size + ': the arrows reach every control in the Reader');
      assert.deepEqual(lost, [], size + ': and none loses the focus to the page');
      assert.deepEqual(dead, [], size + ': and none stays put where a control lies that way');
    };
    await readerClosure(p, 'laptop');
    await closeReader(p, 'laptop', opener);
    assert.deepEqual(p.errors, []); await p.close();
    const phone = await arrowsAt('rail-arrows-reader-390', '/?topic=' + topic, '390');
    await topicUp(phone, '390: the topic is up');
    const phoneOpener = await enterReader(phone, '390');
    await readerClosure(phone, '390');
    await shot(phone, 'rail-arrows-reader-390');
    await closeReader(phone, '390', phoneOpener);
    assert.deepEqual(phone.errors, []); await phone.close();
  });

  await check('rail arrows in writing are the writing\'s: in the topic\'s composer every arrow moves the cursor and never the focus', async () => {
    for (const size of ['laptop', '320']) {
      const p = await arrowsAt('rail-arrows-writing-' + size, '/?topic=t1', size);
      await topicUp(p, size + ': the topic is up');
      await emptyReply(p, size);
      await p.evaluate("(()=>{const f=document.getElementById('inline-writing-body');f.scrollIntoView({block:'center'});f.focus();return true})()");
      await p.send('Input.insertText', { text: 'One line\nTwo line' });
      await until(() => p.evaluate("document.getElementById('inline-writing-body').value==='One line\\nTwo line'"), size + ': the two lines are written');
      for (const key of ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowUp']) {
        await p.key(key);
        assert.equal(await focusAt(p), 'main:inline-writing-body', `${size}: ${key} in the writing leaves the focus there`);
      }
      assert.equal(await p.evaluate("document.getElementById('inline-writing-body').selectionStart"), 0, size + ': ↑ moved the cursor to the start');
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  // A form control the arrows leave (item 301): a checkbox is pressed, not typed in, so every arrow goes on
  // from it, as from a button; the reach box's "Mark it reached anyway" (web/targets.mjs), on an outcome to
  // reach that nothing checks yet, its box for why below it.
  await check('rail arrows from the reach box\'s checkbox, Mark it reached anyway, ↑ ↓ ← and → go on to the controls that way, and none in the target panel stays put where a control lies that way, at 1280, 390, 375 and 320, light and dark', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-arrows-reach', title: 'Arrow reach', topic: { id: 'rail-arrows-reach-plan', title: 'Plan' } });
    const keyOf = p => p.evaluate("(e=>!e||e===document.body?'page':e.dataset?.key??e.id??e.tagName)(document.activeElement)");
    const ANYWAY = '[data-key="reach-anyway"]';
    for (const [size, theme] of [['laptop', 'light'], ['laptop', 'dark'], ['390', 'dark'], ['375', 'light'], ['320', 'light']]) {
      const where = `${size} ${theme}`;
      const p = await arrowsAt(`rail-arrows-reach-${size}-${theme}`, '/?workspace=rail-arrows-reach', size, theme);
      await until(() => p.evaluate('document.body?.dataset.ready==="true" && Boolean(document.querySelector(\'[data-key="kind:reach"]\'))').catch(() => false), where + ': the kind chips show');
      if (await p.evaluate(`document.querySelector('[data-key="kind:reach"]').getAttribute('aria-pressed')`) !== 'true') {
        await p.evaluate(`document.querySelector('[data-key="kind:reach"]').scrollIntoView({block:'center'})`);
        await p.point('[data-key="kind:reach"]');
      }
      await until(() => p.evaluate(`Boolean(document.querySelector('[data-key="say-reached"]'))`), where + ': an outcome to reach offers Say it is reached');
      await p.evaluate(`document.querySelector('[data-key="say-reached"]').scrollIntoView({block:'center'})`);
      await p.point('[data-key="say-reached"]');
      await until(async () => (await keyOf(p)) === 'reach-words', where + ': the reach box opens with the caret in its box for why');
      assert.equal(await p.evaluate(`Boolean(document.querySelector('${ANYWAY}'))`), true, where + ': nothing checks it, so it asks to mark it reached anyway');
      const from = await p.evaluate(`(e=>{e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return {top:b.top,bottom:b.bottom}})(document.querySelector('${ANYWAY}'))`);
      const went = {};
      for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
        await p.evaluate(`document.querySelector('${ANYWAY}').focus()`);
        const lies = await p.evaluate(LIES(key));
        await p.key(key);
        went[key] = { to: await keyOf(p), lies, box: await p.evaluate("(b=>({top:b.top,bottom:b.bottom}))(document.activeElement.getBoundingClientRect())") };
      }
      const said = `${where}: ${JSON.stringify(went)}`;
      assert.equal(went.ArrowDown.to, 'reach-words', said + ': ↓ from the checkbox goes on to the box for why below it');
      assert.notEqual(went.ArrowUp.to, 'reach-anyway', said + ': ↑ from the checkbox goes on');
      assert.ok(went.ArrowUp.box.bottom <= from.top + 1, said + ': to a control above it');
      for (const key of ['ArrowLeft', 'ArrowRight']) {
        assert.notEqual(went[key].to, 'page', `${said}: ${key} never loses the focus to the page`);
        if (went[key].lies.length) assert.notEqual(went[key].to, 'reach-anyway', `${said}: ${key} goes on to what lies that way`);
      }
      // A checkbox still ticks with Space, the arrows having taken nothing from it.
      await p.evaluate(`document.querySelector('${ANYWAY}').focus()`);
      await p.key(' ');
      assert.equal(await p.evaluate(`document.querySelector('${ANYWAY}').checked`), true, where + ': Space ticks it');
      if (theme === 'light' || size === '390') await shot(p, `rail-arrows-reach-${size}-${theme}`);
      const first = async () => { await p.evaluate(`document.querySelector('${ANYWAY}').focus()`); return p.evaluate("document.activeElement?.dataset?.arrowNode ?? 'none'"); };
      const { missing, lost, dead } = await arrowClosure(p, '#target-panel', first);
      assert.deepEqual(missing, [], where + ': the arrows reach every control in the target panel from the checkbox');
      assert.deepEqual(lost, [], where + ': and none loses the focus to the page');
      assert.deepEqual(dead, [], where + ': and none stays put where a control lies that way');
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  // A select keeps ↑ and ↓, which choose among its options, and ← and → go on from it: the agent a card's ask goes
  // to (web/deck-page.mjs), which the ask form draws as a select in a topic with two agents taking part.
  await check('rail arrows in a card\'s ask form, ← and → from the agent it goes to go on along its line, → to Ask and ← back, at 1280 and 390', async () => {
    await control({ method: 'light_outcome', outcome: 'rail-arrows-ask', title: 'Arrow ask', topic: { id: 'rail-arrows-ask-plan', title: 'Plan' } });
    await control({ method: 'topic_state', operation_id: 'rail-arrows-ask-team', topic_id: 'rail-arrows-ask-plan', participants: ['fixture-planning-agent'], args: { state: 'active', note: '' } });
    const item = (await control({ method: 'seed', topic_id: 'rail-arrows-ask-plan', memory_items: 1 })).item_ids[0];
    const revised = await control({ method: 'memory_revise', operation_id: 'rail-arrows-ask-card', item_id: item, title: 'Ask deck', expected_revision: 1, body: '## A card to ask about\n\nWords.\n' });
    assert.equal(revised.status, 'committed', JSON.stringify(revised));
    for (const size of ['laptop', '390']) {
      const p = await arrowsAt('rail-arrows-ask-' + size, '/?cards=' + item, size, size === '390' ? 'dark' : 'light');
      await until(() => p.evaluate("document.body?.dataset.ready==='true' && Boolean(document.querySelector('#deck-page .deck-ask'))").catch(() => false), size + ': the card has its speech bubble, to ask an agent about it')
        .catch(async error => { throw Error(error.message + ': ' + await p.evaluate("JSON.stringify({ready:document.body?.dataset.ready,cards:[...document.querySelectorAll('#deck-page .deck-card')].map(c=>c.textContent.trim().slice(0,40)),bubbles:document.querySelectorAll('#deck-page .deck-bubble').length,status:document.querySelector('#deck-page [role=status]')?.textContent,deck:document.getElementById('deck-page')?.innerHTML.slice(0,600)})")); });
      // The bubble is the card's own: Return on it asks, as a press does.
      await p.evaluate("document.querySelector('#deck-page .deck-ask').focus()");
      await p.key('Enter');
      await until(() => p.evaluate("Boolean(document.querySelector('#deck-page .deck-ask-to')?.checkVisibility())"), size + ': the ask opens with the agent it goes to, of two, as a select');
      const at = () => p.evaluate("(e=>e.matches('.deck-ask-to')?'select':e.textContent.trim()||e.tagName)(document.activeElement)");
      await p.evaluate("document.querySelector('#deck-page .deck-ask-to').focus()");
      await p.key('ArrowRight');
      assert.equal(await at(), 'Ask', size + ': → from the agent it goes to goes on to Ask beside it');
      await p.key('ArrowLeft');
      assert.equal(await at(), 'select', size + ': ← from Ask comes back to the agent it goes to');
      const lies = await p.evaluate(LIES('ArrowLeft'));
      await p.key('ArrowLeft');
      if (lies.length) assert.notEqual(await at(), 'select', `${size}: ← from it goes on to what lies that way (${lies.join(' | ')}), never held`);
      assert.equal(await p.evaluate("document.querySelector('#deck-page .deck-ask-to').value"), await p.evaluate("document.querySelector('#deck-page .deck-ask-to option').value"), size + ': and the arrows chose no other agent');
      if (size === 'laptop' || size === '390') await shot(p, 'rail-arrows-ask-' + size);
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  // The panes' keys answer first on a topic and a Conversation; what they leave unused goes on to the nearest
  // control that way (item 301): ↑ from the header's top row (on a phone, the right rail's button above Topic
  // settings and New message), and ← and → with nothing focused where no pane shows that way (a phone; → below
  // 1181px, where the right rail is behind its button). Pressed last: ← on a message folds it.
  await check('rail arrows on a topic and a Conversation, ↑ from the header\'s top row goes on to what lies above it, ← and → with nothing focused land on a control, and no arrow from any control stays put where a control lies that way, at 320, 375, 390, 820, 1024 and 1280', async () => {
    // A question waits in another outcome, so on a phone the line under the header says so.
    await control({ method: 'light_outcome', outcome: 'rail-arrows-panes-o', title: 'Panes elsewhere', topic: { id: 'rail-arrows-panes-t', title: 'Panes elsewhere topic' } });
    await seedAsk(control, { operation_id: 'rail-arrows-panes-elsewhere', body: 'Anything new?', topic_id: 'rail-arrows-panes-t' }, facts.actor, ['Yes', 'No']);
    const elsewhere = [];
    for (const size of ['320', '375', '390', '820', '1024', 'laptop']) for (const [name, url] of [['topic', '/?topic=t1'], ['conversation', '/?conversation=w1']]) {
      const where = `${size} ${name}`;
      const p = await arrowsAt(`rail-arrows-panes-${name}-${size}`, url, size, size === '390' || size === '1024' ? 'dark' : 'light');
      if (name === 'topic') { await topicUp(p, where + ': the topic is up, its messages drawn'); await emptyReply(p, where); }
      else await until(() => p.evaluate('document.body?.dataset.ready==="true"').catch(() => false), where + ': the page is up');
      const nothing = {};
      for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight']) {
        await p.evaluate('(document.activeElement?.blur(), scrollTo(0, 0))');
        await p.key(key);
        nothing[key] = await focusAt(p);
      }
      // Each press that went wrong, so a failure names every one.
      const wrong = Object.entries(nothing).filter(([, at]) => at === 'page').map(([key]) => `${key} with nothing focused leaves the focus on the page`);
      if (ARROW_SIZES[size].width <= 760) for (const id of ['topic-menu', 'new-message']) {
        if (!(await p.evaluate(`(e=>Boolean(e)&&e.checkVisibility()&&!e.closest('[inert]'))(document.getElementById('${id}'))`))) continue;
        const top = await p.evaluate(`(e=>{scrollTo(0,0);e.focus();return e.getBoundingClientRect().top})(document.getElementById('${id}'))`);
        const lies = await p.evaluate(LIES('ArrowUp'));
        await p.key('ArrowUp');
        const at = await focusAt(p), above = await p.evaluate(`document.activeElement.getBoundingClientRect().bottom <= ${top} + 1`);
        if (!lies.length) wrong.push(`no control lies above ${id}`);
        else if (at === 'main:' + id) wrong.push(`↑ from ${id} stays, though ${lies.join(' | ')} lies above it`);
        else if (!above) wrong.push(`↑ from ${id} lands on ${at}, not above it`);
      }
      // On a phone the line under the header saying what is new elsewhere is a row of the header's keys: ↓ from the
      // header's buttons comes to it, ↓ from it goes on into the feed, and ↑ from it goes back up to the buttons.
      if (ARROW_SIZES[size].width <= 760 && name === 'topic' && await p.evaluate("(e=>Boolean(e)&&e.checkVisibility()&&!e.closest('[inert]'))(document.getElementById('outline-elsewhere'))")) {
        elsewhere.push(size);
        await p.evaluate("(scrollTo(0,0),document.getElementById('topic-menu').focus())");
        await p.key('ArrowDown');
        if (await p.evaluate("Boolean(document.querySelector('#main > .topic-header-bar')?.checkVisibility())")) {
          if (!await p.evaluate("Boolean(document.activeElement.closest('#main > .topic-header-bar'))")) wrong.push('↓ from the topic menu misses the topic bar');
          await p.key('ArrowDown');
        }
        if (await focusAt(p) !== 'main:outline-elsewhere') wrong.push(`↓ from the header lands on ${await focusAt(p)}, not the line under it`);
        await p.evaluate("document.getElementById('outline-elsewhere').focus()");
        await p.key('ArrowUp');
        if (!await p.evaluate("Boolean(document.activeElement.closest('#main > .topic-header, #main > .topic-header-bar'))")) wrong.push(`↑ from the line under the header lands on ${await focusAt(p)}, not the header's buttons`);
        await p.evaluate("document.getElementById('outline-elsewhere').focus()");
        await p.key('ArrowDown');
        if (!await p.evaluate("Boolean(document.activeElement.closest('#messages, #main > .feed-filters'))")) wrong.push(`↓ from the line under the header lands on ${await focusAt(p)}, not the feed`);
      }
      assert.deepEqual(wrong, [], `${where}: every arrow lands on a control (nothing focused: ${JSON.stringify(nothing)})`);
      if (size === '390' || size === '1024') await shot(p, `rail-arrows-panes-${name}-${size}`);
      const first = async () => { await p.evaluate('(document.activeElement?.blur(), scrollTo(0, 0))'); await p.key('ArrowDown'); return p.evaluate("document.activeElement?.dataset?.arrowNode ?? 'none'"); };
      // Links and buttons in a message's words are the message's, reached by Tab from it (message-menu.mjs), as a
      // deck's cards are the deck's: left out here.
      const { missing, lost, dead, count } = await arrowClosure(p, 'body', first, '#messages .message-preview, #messages .message-reply-to');
      assert.ok(count > 5, `${where}: the page has its controls (${count})`);
      assert.deepEqual(missing, [], `${where}: the arrows reach every control on the page from the first`);
      assert.deepEqual(lost, [], `${where}: and no arrow loses the focus to the page`);
      assert.deepEqual(dead, [], `${where}: and none stays put where a control lies that way`);
      assert.deepEqual(p.errors, []); await p.close();
    }
    assert.ok(elsewhere.length > 0, 'the line under the header shows on a phone at least once, so its keys were pressed');
  });

  // Item 547: requests the check picks, held at the network to drop, let through or answer: in Chrome with the
  // harness's interception, in Safari's engine with Playwright's routing. before: held before Core sees them.
  // always(test, status, body): each request test picks is answered so at once, until always(null).
  // after(): from now on what is held is held once Core has answered it.
  const network547 = async (p, before = false) => {
    const take = (list, entry) => list.splice(list.indexOf(entry), 1);
    let test = null, auto = null;
    if (!p.pw) {
      if (before) await p.send('Fetch.enable', { patterns: [{ urlPattern: facts.origin + '/api/command', requestStage: 'Request' }, { urlPattern: facts.origin + '/api/view', requestStage: 'Response' }] });
      p.intercept(async (payload, event) => {
        if (!auto?.test(payload)) return Boolean(test?.(payload));
        event.answered = true;
        await p.send('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: auto.status, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(auto.body)).toString('base64') });
        return true;
      });
      for (const entry of p.held.filter(each => each.event.answered)) take(p.held, entry);
      return { hold: given => { test = given; }, always: (given, status, body) => { auto = given && { test: given, status, body }; },
        after: () => p.send('Fetch.enable', { patterns: [{ urlPattern: facts.origin + '/api/*', requestStage: 'Response' }] }),
        held: () => { for (const entry of p.held.filter(each => each.event.answered)) take(p.held, entry); return p.held; },
        drop: entry => { take(p.held, entry); return p.fail(entry); },
        pass: entry => { take(p.held, entry); return entry.event.responseStatusCode === undefined ? p.send('Fetch.continueRequest', { requestId: entry.event.requestId }) : p.release(entry); },
        answer: (entry, status, body) => { take(p.held, entry); return p.send('Fetch.fulfillRequest', { requestId: entry.event.requestId, responseCode: status, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') }); } };
    }
    const held = [];
    await p.pw.route(facts.origin + '/api/*', async route => {
      let payload = null; try { payload = route.request().postDataJSON(); } catch { /* not JSON */ }
      if (auto?.test(payload)) return route.fulfill({ status: auto.status, contentType: 'application/json', body: JSON.stringify(auto.body) });
      if (!test?.(payload)) return route.continue();
      held.push({ payload, route, response: before ? null : await route.fetch() });
    });
    return { hold: given => { test = given; }, always: (given, status, body) => { auto = given && { test: given, status, body }; }, held: () => held,
      after: () => { before = false; },
      drop: entry => { take(held, entry); return entry.route.abort('connectionreset'); },
      pass: entry => { take(held, entry); return entry.response ? entry.route.fulfill({ response: entry.response }) : entry.route.continue(); },
      answer: (entry, status, body) => { take(held, entry); return entry.route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }); } };
  };
  // The rail's notices as drawn: each one shown, its box, and whether it is what shows at its own middle.
  const notices547 = p => p.evaluate(`(()=>{const r=document.getElementById('rail'),rb=r.getBoundingClientRect();
    return {scroll:r.scrollTop,room:r.scrollHeight-r.clientHeight,overflow:document.documentElement.scrollWidth>innerWidth,
      shown:['app-status','wakes-status','updates-status','topic-navigation-status'].map(id=>document.getElementById(id)).filter(n=>!n.hidden&&n.getClientRects().length).map(n=>{
        const b=n.getBoundingClientRect(),x=b.left+b.width/2,y=b.top+Math.min(b.height/2,12);
        return {id:n.id,box:[b.left,b.top,b.right,b.bottom].map(Math.round),inRail:b.top>=rb.top-1&&b.bottom<=rb.bottom+1,ownMiddle:n.contains(document.elementFromPoint(x,y))}})}})()`);
  // The phone's drawer, opened by a tap on "☰ Outcomes" at the top of the page, the writing put down first
  // and the control at rest, so the tap lands on it.
  const openDrawer547 = async (p, at) => {
    await p.evaluate('(document.activeElement?.blur(),scrollTo(0,0))');
    await until(() => p.evaluate(`new Promise(done=>{const box=()=>JSON.stringify(document.getElementById('rail-open').getBoundingClientRect());const first=box();
      requestAnimationFrame(()=>requestAnimationFrame(()=>done(first===box()&&scrollY===0)))})`), at + ': "☰ Outcomes" is at rest at the top');
    await tap(p, '#rail-open');
    await until(async () => (await drawer(p)).open, at + ': the drawer opens');
  };
  const apart547 = (seen, at) => {
    const boxes = seen.shown.map(item => item.box);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      assert.ok(a[3] <= b[1] || b[3] <= a[1] || a[2] <= b[0] || b[2] <= a[0], `${at}: ${seen.shown[i].id} and ${seen.shown[j].id} never draw over each other: ${JSON.stringify(seen)}`);
    }
    // What is in sight shows itself: nothing draws over it. (In the phone's drawer scrolled down they are out of sight, above.)
    for (const item of seen.shown.filter(each => each.inRail)) assert.ok(item.ownMiddle, `${at}: nothing draws over ${item.id}: ${JSON.stringify(seen)}`);
  };

  await check('rail the page\'s notices stack and never draw over each other: an act not settled and why a move stayed, in the rail scrolled at a laptop\'s width and in the drawer at 320 375 and 390, light and dark', async () => {
    const topic = 'rail-notices-t';
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Notices topic' }, ...Array.from({ length: 24 }, (_, k) => ({ id: `${topic}-${k}`, title: `Notices neighbour ${k + 1}` }))] });
    const faults = [];
    let sent = 0;
    for (const [size, theme] of [['laptop', 'light'], ['laptop', 'dark'], ['phone', 'light'], ['phone', 'dark'], ['w375', 'dark'], ['w320', 'light']]) {
      const at = `${size} ${theme}`, laptop = size === 'laptop';
      // A card of its own each time, not starred yet.
      const message = (await seedMessage(control, { method: 'agent_message', operation_id: `${topic}-${size}-${theme}`, topic_id: topic, join: true, addressees: [facts.actor], body: `A card whose star is not settled (${at}).` })).result.message_id;
      const p = await page('rail-notices-' + size + theme, null, true, { url: facts.origin + '/?topic=' + topic, beforeNavigate: async q => {
        await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        await q.send('Emulation.setDeviceMetricsOverride', laptop ? { ...SIZES.laptop, height: 560 } : SIZES[size]);
        if (SIZES[size].mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      } });
      const card = `#messages .message-card[data-id="${message}"]`;
      await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(card)})) && Boolean(document.getElementById('inline-writing-body'))`), at + ': the card and the writing box are up');
      await outlineAtRest(p, at);
      const net = await network547(p, true), stars = payload => payload?.kind === 'message.star', sends = payload => payload?.kind === 'message.send';
      net.hold(payload => stars(payload) || sends(payload));
      // A star Theseus is too busy to take, as in item 547 (its command lane full while the reader's own reply
      // goes), its next try held: the status line says so.
      await p.evaluate(`document.querySelector(${JSON.stringify(card)}).scrollIntoView({block:'center'})`);
      const words = card + ' > .message-preview', star = card + ' > .message-author > .card-star';
      // Scrolled into view, the card's middle is its own once the page is at rest (WebKit scrolls after the call returns).
      if (!laptop) await until(() => p.evaluate(`(e=>{const b=e.getBoundingClientRect();return e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})(document.querySelector(${JSON.stringify(words)}))`), at + ': the card is at rest, its words uncovered');
      if (laptop) await p.point(words, 'move'); else await tap(p, words);
      await until(() => p.evaluate(`document.querySelector(${JSON.stringify(star)})?.getClientRects().length > 0`), at + ': the card is lit, with its star');
      if (laptop) await p.point(star); else await tap(p, star);
      await net.answer(await until(() => net.held().find(entry => stars(entry.payload)), at + ': the star is on its way'), 503,
        { error: { code: 'SERVER_BUSY', message: 'This request lane is busy; retain its operation.' } });
      await until(() => p.evaluate("(n=>!n.hidden&&n.textContent.length>0)(document.getElementById('app-status'))"), at + ': the status line says what became of the star');
      // A send held on its way: a move now waits, and the rail says why.
      await p.evaluate("document.getElementById('inline-writing-body').scrollIntoView({block:'center'})");
      if (laptop) await p.point('#inline-writing-body'); else await tap(p, '#inline-writing-body');
      await p.send('Input.insertText', { text: 'Sent while the page is asked to move' });
      await p.evaluate("document.getElementById('inline-send').scrollIntoView({block:'center'})");
      if (laptop) await p.point('#inline-send'); else await tap(p, '#inline-send');
      await until(() => net.held().find(entry => sends(entry.payload)), at + ': the send is on its way');
      const row = `#outline a[data-topic-id="${topic}-23"]`;
      if (!laptop) await openDrawer547(p, at);
      await p.evaluate(`document.querySelector(${JSON.stringify(row)}).scrollIntoView({block:'center'})`);
      if (laptop) await p.point(row); else await tap(p, row);
      await until(() => p.evaluate("document.getElementById('topic-navigation-status').textContent.includes('Wait for the send to finish')"), at + ': the rail says why the page stays');
      // The phone's drawer closes as a row is tapped; the notices are read in it, opened again.
      if (!laptop && !(await drawer(p)).open) await openDrawer547(p, at + ' again');
      const both = await until(async () => { const seen = await notices547(p); return seen.shown.length === 2 ? seen : null; }, at + ': both notices show').catch(async error => {
        throw Error(`${error.message}: ${JSON.stringify(await notices547(p))} ${await p.evaluate("JSON.stringify({status:document.getElementById('app-status').outerHTML.slice(0,300),drawer:document.getElementById('rail').className})")}`); });
      assert.ok(both);
      // The rail scrolled a little, so the second notice would pass under the first where only the first was
      // pinned (Tony's screenshot); scrolled to its end (where a laptop pins its notices); and at its top.
      // (Where the first is pinned at the rail's top, the second's top would then be at its middle.)
      const partly = await p.evaluate(`(()=>{const r=document.getElementById('rail');r.scrollTop=0;
        const a=document.getElementById('app-status').getBoundingClientRect(),t=document.getElementById('topic-navigation-status').getBoundingClientRect();
        return Math.max(1,Math.round(t.top-r.getBoundingClientRect().top-a.height/2))})()`);
      // Each look is pictured first, and what it finds wrong is kept, so every size and theme is seen and pictured.
      const fault = check => { try { check(); } catch (error) { faults.push(error.message); } };
      for (const where of ['partly', 'scrolled', 'top']) {
        await p.evaluate(`(()=>{const r=document.getElementById('rail');r.scrollTop=${where === 'top' ? 0 : where === 'partly' ? partly : 'r.scrollHeight'}})()`);
        await p.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
        await shot(p, `rail-notices-${size}-${theme}-${where}`);
        const seen = await notices547(p);
        fault(() => {
          if (where !== 'top') assert.ok(seen.room > 0 && seen.scroll > 0, `${at}: the rail is scrolled: ${JSON.stringify(seen)}`);
          assert.deepEqual(seen.shown.map(item => item.id), ['app-status', 'topic-navigation-status'], `${at} ${where}: the status line, then why the move stayed`);
          if (laptop || where === 'top') for (const item of seen.shown) assert.ok(item.inRail, `${at} ${where}: ${item.id} is in sight in the rail: ${JSON.stringify(seen)}`);
          apart547(seen, `${at} ${where}`);
          // In sight, they share the rail's edges.
          const inSight = seen.shown.filter(item => item.inRail);
          assert.ok(inSight.every(item => item.box[0] === inSight[0].box[0] && item.box[2] === inSight[0].box[2]), `${at} ${where}: the notices line up: ${JSON.stringify(seen)}`);
          assert.equal(seen.overflow, false, `${at}: nothing scrolls sideways`);
        });
      }
      const said = await p.evaluate("document.getElementById('app-status').textContent");
      fault(() => assert.match(said, /^Starring “A card whose star is not settled[^”]*” is not saved yet: Theseus was busy\. The page sends it again\.$/, `${at}: the line names the act and its card, and says busy, never a lost connection: ${said}`));
      net.hold(null);
      for (const entry of [...net.held()]) await net.pass(entry);
      await until(() => p.evaluate("document.getElementById('app-status').hidden"), at + ': once Core takes the star, the status line goes').catch(error => faults.push(error.message));
      // The send let through has landed in Core before the page closes: on its way still, it would write the topic while
      // the next size's card joins its agent there, and that join would meet a topic changed under it (REVISION_CONFLICT).
      sent += 1;
      await until(async () => (await view('topic_messages', { topic_id: topic, direction: 'before', limit: 50 })).items.filter(item => item.body === 'Sent while the page is asked to move').length === sent, at + ': the send let through is in Core');
      assert.deepEqual(p.errors, []); await p.close();
    }
    assert.deepEqual(faults, [], 'every size and theme');
  });

  await check('rail a thumbs-up Theseus was too busy to take is said with its card in the rail at a laptop\'s width and in the drawer at 320 375 and 390, light and dark, never as a lost connection, and goes once its reactions read again land', async () => {
    const topic = 'rail-thumb-busy-t';
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Busy thumbs-up topic' }] });
    const faults = [];
    for (const [size, theme] of [['laptop', 'light'], ['laptop', 'dark'], ['phone', 'light'], ['phone', 'dark'], ['w375', 'dark'], ['w320', 'light']]) {
      const at = `${size} ${theme}`, laptop = size === 'laptop';
      const message = (await seedMessage(control, { method: 'agent_message', operation_id: `${topic}-${size}-${theme}`, topic_id: topic, join: true, addressees: [facts.actor], body: `A card whose thumbs-up was not taken (${at}).` })).result.message_id;
      const p = await page('rail-thumb-busy-' + size + theme, null, true, { url: facts.origin + '/?topic=' + topic, beforeNavigate: async q => {
        await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
        await q.send('Emulation.setDeviceMetricsOverride', SIZES[size]);
        if (SIZES[size].mobile) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      } });
      const card = `#messages .message-card[data-id="${message}"]`, words = card + ' > .message-preview', thumb = '.message-bar [data-act=thumb]';
      await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(card)}))`), at + ': the card is up');
      await outlineAtRest(p, at);
      const net = await network547(p, true), thumbs = payload => payload?.kind === 'message.thumb';
      const reactions = payload => payload?.name === 'reactions' && payload.args?.message_id === message;
      net.hold(payload => thumbs(payload) || reactions(payload));
      await p.evaluate(`document.querySelector(${JSON.stringify(card)}).scrollIntoView({block:'center'})`);
      if (!laptop) await until(() => p.evaluate(`(e=>{const b=e.getBoundingClientRect();return e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})(document.querySelector(${JSON.stringify(words)}))`), at + ': the card is at rest, its words uncovered');
      if (laptop) await p.point(words, 'move'); else await tap(p, words);
      await until(() => p.evaluate(`document.querySelector(${JSON.stringify(thumb)})?.getClientRects().length > 0`), at + ': the card is lit, with its bar\'s 👍');
      if (laptop) await p.point(thumb); else await tap(p, thumb);
      // The server's own answer when its command lane is full (aim_next/server.py), as when the reader's own reply holds it.
      await net.answer(await until(() => net.held().find(entry => thumbs(entry.payload)), at + ': the thumbs-up is on its way'), 503,
        { error: { code: 'SERVER_BUSY', message: 'This request lane is busy; retain its operation.' } });
      const read = await until(() => net.held().find(entry => reactions(entry.payload)), at + ': its reactions are read again; that read is held');
      await until(() => p.evaluate("(n=>!n.hidden&&n.textContent.length>0)(document.getElementById('app-status'))"), at + ': the status line says what became of the thumbs-up');
      if (!laptop) await openDrawer547(p, at);
      await p.evaluate("(()=>{document.getElementById('rail').scrollTop=0})()");
      await p.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
      await shot(p, `rail-thumb-busy-${size}-${theme}`);
      const seen = await notices547(p), said = await p.evaluate("document.getElementById('app-status').textContent");
      const fault = check => { try { check(); } catch (error) { faults.push(error.message); } };
      fault(() => {
        assert.match(said, /^The thumbs-up on “A card whose thumbs-up was not taken[^”]*” was not saved: Theseus was busy\. Press again: Core keeps one of each\.$/, `${at}: the line names the act and its card, and says busy, never a lost connection: ${said}`);
        assert.deepEqual(seen.shown.map(item => item.id), ['app-status'], `${at}: the status line shows: ${JSON.stringify(seen)}`);
        assert.ok(seen.shown[0].inRail && seen.shown[0].ownMiddle, `${at}: in sight in the rail, nothing over it: ${JSON.stringify(seen)}`);
        assert.equal(seen.overflow, false, `${at}: nothing scrolls sideways`);
      });
      net.hold(null); await net.pass(read);
      await until(() => p.evaluate("document.getElementById('app-status').hidden"), at + ': once the reactions read again land, the status line goes').catch(error => faults.push(error.message));
      await shot(p, `rail-thumb-busy-${size}-${theme}-gone`);
      assert.deepEqual(p.errors, []); await p.close();
    }
    assert.deepEqual(faults, [], 'every size and theme');
  });

  await check('rail a reply whose send is not confirmed holds no move: it is kept through a reload, the page moves at the first press with nothing said, and its Review button is there on coming back; one Core took, its answer lost, is settled on coming back by its own send, never by its words', async () => {
    const [topic, other] = ['rail-doubt-t', 'rail-doubt-u'];
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Doubt topic' }, { id: other, title: 'Elsewhere topic' }] });
    const p = await open('rail-doubt', '/?topic=' + topic);
    await until(() => p.evaluate(`Boolean(document.querySelector('#outline a[data-topic-id="${other}"]')) && Boolean(document.getElementById('inline-writing-body'))`), 'the outline and the writing box are ready');
    const net = await network547(p, true), sends = payload => payload?.kind === 'message.send';
    net.hold(sends);
    await p.evaluate("document.getElementById('inline-writing-body').scrollIntoView({block:'center'})"); await p.point('#inline-writing-body');
    await p.send('Input.insertText', { text: 'A reply whose send is lost' });
    await p.evaluate("document.getElementById('inline-send').scrollIntoView({block:'center'})"); await p.point('#inline-send');
    // The send never reaches Core: nobody can say it went.
    await net.drop(await until(() => net.held().find(entry => sends(entry.payload)), 'the send is on its way'));
    const review = () => p.evaluate("[...document.querySelectorAll('#inline-pending button, #topic-pending button')].map(b=>b.textContent)");
    await until(async () => (await review()).includes('Review 1 reply'), 'the reply is in doubt: its Review button shows');
    net.hold(null);
    await reloaded(p, 'the page loads again');
    await until(async () => (await review()).includes('Review 1 reply'), 'after a reload the reply is still in doubt, and its Review button shows');
    const row = `#outline a[data-topic-id="${other}"]`;
    await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(row)}))`), 'the outline is up again');
    await outlineAtRest(p, 'after the reload');
    await p.evaluate(`document.querySelector(${JSON.stringify(row)}).scrollIntoView({block:'center'})`);
    await p.point(row);
    await arrived(p, '?topic=' + other, 'Elsewhere topic', 'the first press moves the page');
    assert.equal(await p.evaluate("document.getElementById('topic-navigation-status').hidden"), true, 'nothing is said about leaving');
    await p.evaluate('history.back()');
    await arrived(p, '?topic=' + topic, 'Doubt topic', 'back');
    await until(async () => (await review()).includes('Review 1 reply'), 'the reply is kept: its Review button is there on coming back');
    const said = async () => (await view('topic_messages', { topic_id: topic, direction: 'before', limit: 20 })).items.filter(item => item.body === 'A reply whose send is lost').length;
    assert.equal(await said(), 0, 'and it was not sent');
    // The same words again, sent: Core takes this one, and its answer is lost.
    await net.after(); net.hold(sends);
    await p.evaluate("document.getElementById('inline-writing-body').scrollIntoView({block:'center'})"); await p.point('#inline-writing-body');
    await p.send('Input.insertText', { text: 'A reply whose send is lost' });
    await p.evaluate("document.getElementById('inline-send').scrollIntoView({block:'center'})"); await p.point('#inline-send');
    const lost = await until(() => net.held().find(entry => sends(entry.payload)), 'Core took the second send; its answer is held');
    assert.equal(await said(), 1, 'Core holds it');
    await net.drop(lost); net.hold(null);
    await until(async () => (await review()).includes('Review 2 replies'), 'both are in doubt now');
    await outlineAtRest(p, 'back on the topic');
    await p.evaluate(`document.querySelector(${JSON.stringify(row)}).scrollIntoView({block:'center'})`);
    await p.point(row);
    await arrived(p, '?topic=' + other, 'Elsewhere topic', 'the first press moves the page again');
    await p.evaluate('history.back()');
    await arrived(p, '?topic=' + topic, 'Doubt topic', 'back again');
    // Read again, the one Core took is settled by its own send; the one with the same words that never went is not.
    await until(async () => { const now = await review(); return now.includes('Review 1 reply') && !now.includes('Review 2 replies'); }, 'the one Core took is settled; the other, word for word the same, stays in doubt')
      .catch(async error => { throw Error(`${error.message}: ${JSON.stringify(await review())}`); });
    assert.equal(await said(), 1, 'sent once, never again');
    assert.equal(p.calls.filter(call => sends(call.payload) && call.payload.operation_id === lost.payload.operation_id).length, 1, 'its send went once');
    assert.deepEqual(p.errors, []); await p.close();
  });

  await check('rail a star Theseus was too busy to take and a reply whose send is lost, together as on live: the line says the star with its card, no notice draws over another, nothing holds the move, the star is made once after the page has gone, and on coming back the card shows it and the reply its Review button', async () => {
    for (const [size, theme] of [['laptop', 'light'], ['phone', 'dark']]) {
      const at = `${size} ${theme}`, laptop = size === 'laptop', topic = `rail-together-${size}`, other = `rail-together-${size}-away`;
      await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Together ' + size }, { id: other, title: 'Away ' + size }] });
      const message = (await seedMessage(control, { method: 'agent_message', operation_id: topic + '-m', topic_id: topic, join: true, addressees: [facts.actor], body: 'The card starred while Theseus is busy.' })).result.message_id;
      const p = await open('rail-together-' + size, '/?topic=' + topic, size, theme);
      const card = `#messages .message-card[data-id="${message}"]`, row = `#outline a[data-topic-id="${other}"]`;
      await until(() => p.evaluate(`Boolean(document.querySelector(${JSON.stringify(card)})) && Boolean(document.getElementById('inline-writing-body')) && Boolean(document.querySelector(${JSON.stringify(row)}))`), at + ': the card, the writing box and the outline are up');
      await outlineAtRest(p, at);
      const net = await network547(p, true), stars = payload => payload?.kind === 'message.star', sends = payload => payload?.kind === 'message.send';
      // The star: Theseus too busy to take it, each time it goes, until the page has moved on.
      const lane = { error: { code: 'SERVER_BUSY', message: 'This request lane is busy; retain its operation.' } };
      net.hold(sends); net.always(stars, 503, lane);
      await p.evaluate(`document.querySelector(${JSON.stringify(card)}).scrollIntoView({block:'center'})`);
      const words = card + ' > .message-preview', star = card + ' > .message-author > .card-star';
      // Scrolled into view, the card's middle is its own once the page is at rest (WebKit scrolls after the call returns).
      if (!laptop) await until(() => p.evaluate(`(e=>{const b=e.getBoundingClientRect();return e.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));})(document.querySelector(${JSON.stringify(words)}))`), at + ': the card is at rest, its words uncovered');
      if (laptop) await p.point(words, 'move'); else await tap(p, words);
      await until(() => p.evaluate(`document.querySelector(${JSON.stringify(star)})?.getClientRects().length > 0`), at + ': the card is lit, with its star');
      if (laptop) await p.point(star); else await tap(p, star);
      const busy = 'Starring “The card starred while Theseus is busy.” is not saved yet: Theseus was busy. The page sends it again.';
      await until(() => p.evaluate(`document.getElementById('app-status').textContent===${JSON.stringify(busy)}`), at + ': the line says the star, its card, and busy')
        .catch(async error => { throw Error(`${error.message}: ${await p.evaluate("document.getElementById('app-status').textContent")}`); });
      const starTries = () => p.calls.filter(call => stars(call.payload)).length;
      await until(() => starTries() >= 2, at + ': the star goes again as Theseus answers');
      // The reply: its send lost before Core saw it, so it is in doubt.
      await p.evaluate("document.getElementById('inline-writing-body').scrollIntoView({block:'center'})");
      if (laptop) await p.point('#inline-writing-body'); else await tap(p, '#inline-writing-body');
      await p.send('Input.insertText', { text: 'A reply sent while Theseus is busy' });
      await p.evaluate("document.getElementById('inline-send').scrollIntoView({block:'center'})");
      if (laptop) await p.point('#inline-send'); else await tap(p, '#inline-send');
      await net.drop(await until(() => net.held().find(entry => sends(entry.payload)), at + ': the send is on its way'));
      const review = () => p.evaluate("[...document.querySelectorAll('#inline-pending button, #topic-pending button')].map(b=>b.textContent)");
      await until(async () => (await review()).includes('Review 1 reply'), at + ': the reply is in doubt: its Review button shows');
      if (!laptop) await openDrawer547(p, at);
      const seen = await notices547(p);
      assert.deepEqual(seen.shown.map(item => item.id), ['app-status'], `${at}: the status line alone: ${JSON.stringify(seen)}`);
      apart547(seen, at);
      await shot(p, `rail-together-${size}-${theme}`);
      // The first press on another topic moves the page, with nothing said.
      await p.evaluate(`document.querySelector(${JSON.stringify(row)}).scrollIntoView({block:'center'})`);
      if (laptop) await p.point(row); else await tap(p, row);
      await arrived(p, '?topic=' + other, 'Away ' + size, at + ': the first press moves the page')
        .catch(async error => { throw Error(`${error.message}: ${await p.evaluate("document.getElementById('topic-navigation-status').textContent")}`); });
      assert.equal(await p.evaluate("document.getElementById('topic-navigation-status').hidden"), true, `${at}: nothing is said about leaving`);
      // Theseus takes the star now, at its next try from the page that has gone: it is made once.
      const tries = starTries();
      net.hold(null); net.always(null);
      await seedMessage(control, { method: 'agent_message', operation_id: topic + '-later', topic_id: other, join: true, addressees: [facts.actor], body: 'Something new, so Theseus answers.' });
      await until(() => starTries() > tries, at + ': the page that has gone sends the star again as Theseus answers');
      await until(async () => (await view('message_acts', { topic_id: topic })).items.find(item => item.message_id === message)?.acts?.starred === true, at + ': Core holds the star');
      assert.equal((await view('message_acts', { topic_id: topic })).items.find(item => item.message_id === message).acts.star_revision, 1, `${at}: made once`);
      assert.equal(await p.evaluate("document.getElementById('app-status').hidden"), true, `${at}: the page reached says nothing of it`);
      await p.evaluate('history.back()');
      await arrived(p, '?topic=' + topic, 'Together ' + size, at + ': back');
      await until(() => p.evaluate(`document.querySelector(${JSON.stringify(star)})?.textContent === '★'`), at + ': the card shows its star');
      await until(async () => (await review()).includes('Review 1 reply'), at + ': and the reply its Review button');
      assert.equal(await p.evaluate("document.getElementById('app-status').hidden"), true, `${at}: nothing is said of the star`);
      assert.deepEqual(p.errors, []); await p.close();
    }
  });

  // ---- Skills and tools (item 17; docs/skills-and-tools.md, section 1) ----
  // Invented records (tests/fixtures/ui_http.py, tools_seed): Kite club homes Spool winder (its check passed, and one
  // version went back) and Knot guide (a skill with no check); w1 homes Wind meter, whose check has not run; Glider
  // bench, which the person is not on, homes Glide timer. Every state at 320, 375, 390 and on a laptop, light and dark.
  const TOOL_WIDTHS = [[320, 'light'], [320, 'dark'], [375, 'light'], [375, 'dark'], [390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']];
  const sized = (key, url, width, theme, more = async () => {}) => page(key, null, true, { url: facts.origin + url, beforeNavigate: async q => {
    await q.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await q.send('Emulation.setDeviceMetricsOverride', width < SIZES.laptop.width ? { ...SIZES.phone, width } : SIZES.laptop);
    if (width < SIZES.laptop.width) await q.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await more(q);
  } });
  // A press as the size presses: a finger on a phone, the mouse on a laptop.
  const pressAt = async (p, width, selector) => {
    await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'})`);
    if (width < SIZES.laptop.width) await tap(p, selector); else await p.point(selector);
  };
  // A page as drawn: the tool page's lines, the outcome page's Skills and tools, the rail's list, and what a finger
  // or a screen reader needs (every button 44px tall on a phone, every glyph named, with a tooltip).
  const toolsDrawn = p => p.evaluate(`(()=>{const shown=e=>Boolean(e)&&e.getClientRects().length>0,text=(r,s)=>[...r.querySelectorAll(s)].filter(shown).map(e=>e.textContent);
    const page=document.getElementById('tool-page'),uses=document.getElementById('outcome-tools'),status=page.querySelector('.tool-status'),brand=document.querySelector('.brand');
    const buttons=[...document.querySelectorAll('#tool-page button,#outcome-tools button,#topic-tools button')].filter(shown);
    return {ready:document.body.dataset.ready==='true',eyebrow:document.getElementById('workspace-name').textContent,title:document.getElementById('topic-title').textContent,
      description:document.getElementById('topic-description').textContent,lines:text(page,'.tool-line'),went:text(page,'.tool-went-back li'),topics:text(page,'.tool-topic a'),
      empty:text(page,'.empty'),hidden:text(page,'.tool-topics ~ .muted'),link:shown(page.querySelector('.finder-open')),files:page.querySelector('.tool-files')?.open??null,
      timed:Boolean(page.querySelector('.tool-word time')),status:shown(status)?status.textContent:null,pageShown:shown(page),rail:shown(document.querySelector('.rail')),
      skills:[...document.querySelectorAll('#skills-links a')].filter(shown).map(a=>a.textContent+(a.getAttribute('aria-current')?'*':'')),
      brandIn:brand.parentElement.id||brand.parentElement.className,home:shown(document.getElementById('outcomes-home')),
      uses:shown(uses)?{rows:text(uses,'.tool-row'),names:text(uses,'.tool-name'),used:text(uses,'h3'),add:shown(uses.querySelector('.finder-open')),offs:text(uses,'.glyph-button').length}:null,
      small:buttons.filter(b=>innerWidth<761&&b.getBoundingClientRect().height<43.5).map(b=>b.textContent),
      unnamed:buttons.filter(b=>b.classList.contains('glyph-button')&&!b.getAttribute('aria-label')).length,
      scroll:document.documentElement.scrollWidth<=innerWidth}})()`);
  // A command held before the server has it: Chrome's Fetch, or WebKit's own route.
  const holdTool = async (p, kind) => {
    if (!p.pw) return holdCommands(p, kind);
    const held = [], url = facts.origin + '/api/command';
    const handler = route => { const payload = route.request().postDataJSON(); if (payload?.kind === kind) held.push({ route, payload }); else route.continue(); };
    await p.pw.route(url, handler);
    return {
      first: what => until(() => held[0], what),
      answer: (entry, receipt) => entry.route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(receipt) }),
      stop: () => p.pw.unroute(url, handler),
    };
  };
  // A topic page up with its outline, at any width (on a phone the right rail is not drawn, so it is not waited for).
  const toolTopicUp = (p, what) => until(() => p.evaluate(`document.body?.dataset.ready==='true' && !document.documentElement.hasAttribute('data-rails-reading')
    && Boolean(document.querySelector('#outline #topic-navigation'))`).catch(() => false), what);
  // The topics linked to Spool winder: the topic its version that went back opened is one from the start.
  const spoolTopics = async () => (await view('tool', { tool_id: 'spool-winder' })).topics.map(topic => topic.title).sort();
  const toolUp = (p, what, ready = seen => seen.ready) => until(async () => { const seen = await toolsDrawn(p).catch(() => null); return seen && ready(seen) && seen; }, what);

  await check('rail skills and tools: a tool\'s page at 320, 375, 390 and on a laptop, light and dark: Tool, its name and summary, Home, its check passed with its count and time, Used by, Went back with its topic, Topics about it with Link a topic, the files folded; in its home\'s rail; its outcome page lists it beside a skill with no check, which reads Not evaluated yet', async () => {
    await control({ method: 'tools_seed' });
    for (const [width, theme] of TOOL_WIDTHS) {
      const at = `${width} ${theme}`, phone = width < SIZES.laptop.width;
      const p = await sized(`tools-page-${width}-${theme}`, '/?workspace=kites&tool=spool-winder', width, theme);
      const seen = await toolUp(p, at + ': the tool page is up', drawn => drawn.ready && drawn.lines.length === 3);
      assert.deepEqual([seen.eyebrow, seen.title, seen.description], ['Tool', 'Spool winder', 'Winds a kite line back without a tangle'], at + ': the word Tool, its name and its summary');
      assert.equal(seen.lines[0], 'Home: Kite club', at);
      assert.match(seen.lines[1], /^Its check passed: 12 of 12 · \S/, at + ': the pass with its count and its time');
      assert.equal(seen.timed, true, at + ': its time is a time');
      assert.equal(seen.lines[2], 'Used by: No outcome says it uses this yet.', at);
      assert.equal(seen.went.length, 1, at + ': the one version that went back');
      assert.match(seen.went[0], /: a new version failed its check \(3 of 12 failed: test_winds_back, test_no_tangle, test_line_end\) and went back to its live version\. Topic: Spool winder went back to its live version\.$/, at);
      assert.deepEqual([seen.link, seen.files, seen.status], [true, false, null], at + ': Link a topic, the files folded, nothing wrong');
      assert.deepEqual([seen.small, seen.unnamed, seen.scroll], [[], 0, true], at + ': every button a finger can hit, every glyph named, no sideways scroll');
      if (!phone) assert.deepEqual([seen.rail, seen.brandIn, seen.skills], [true, 'rail', ['Knot guide', 'Spool winder*']], at + ': the home\'s rail, its Skills and tools, this one marked');
      await shot(p, `tools-page-${width}-${theme}`);
      assert.deepEqual(p.errors, []); await p.close();
      const o = await sized(`tools-outcome-${width}-${theme}`, '/?workspace=kites', width, theme);
      const outcome = await toolUp(o, at + ': the outcome page is up', drawn => drawn.ready && drawn.uses?.rows.length === 2);
      assert.deepEqual(outcome.uses.names, ['Knot guide', 'Spool winder'], at + ': its own skills and tools');
      assert.match(outcome.uses.rows[0], /^Knot guide · SkillNot evaluated yet: it has no check$/, at + ': a skill with no check is never a pass');
      assert.match(outcome.uses.rows[1], /^Spool winder · ToolIts check passed: 12 of 12 · \S/, at + ': the same words as its page');
      assert.deepEqual([outcome.uses.used, outcome.uses.add, outcome.uses.offs], [[], true, 0], at + ': nothing used here yet, and + Uses a tool');
      assert.deepEqual([outcome.small, outcome.scroll], [[], true], at);
      await shot(o, `tools-outcome-${width}-${theme}`);
      assert.deepEqual(o.errors, []); await o.close();
    }
  });

  await check('rail skills and tools: empty, read-only and error, each at 320, 375, 390 and on a laptop, light and dark: a skill nothing uses or is about; a tool whose home the reader is not on, with no rail and no Link a topic; a tool that is not there, in the server\'s words', async () => {
    await control({ method: 'tools_seed' });
    for (const [width, theme] of TOOL_WIDTHS) {
      const at = `${width} ${theme}`;
      const e = await sized(`tools-empty-${width}-${theme}`, '/?workspace=kites&tool=knot-guide', width, theme);
      const empty = await toolUp(e, at + ': the skill\'s page is up', drawn => drawn.ready && drawn.lines.length === 3);
      assert.deepEqual([empty.eyebrow, empty.title], ['Skill', 'Knot guide'], at);
      assert.deepEqual(empty.lines, ['Home: Kite club', 'Not evaluated yet: it has no check', 'Used by: No outcome says it uses this yet.'], at + ': Not evaluated yet, never a pass');
      assert.deepEqual([empty.went, empty.topics, empty.empty, empty.timed], [[], [], ['No topics about it yet.'], false], at + ': nothing went back and no topic is about it, said');
      assert.deepEqual([empty.small, empty.scroll], [[], true], at);
      await shot(e, `tools-empty-${width}-${theme}`);
      assert.deepEqual(e.errors, []); await e.close();
      const r = await sized(`tools-outside-${width}-${theme}`, '/?workspace=gliders&tool=glide-timer', width, theme);
      const outside = await toolUp(r, at + ': the page of a tool homed outside the reader\'s outcomes is up', drawn => drawn.ready && drawn.lines.length === 3);
      assert.deepEqual(outside.lines, ['Home: an outcome you are not on', 'Its check has not run on this version yet', 'Used by: No outcome says it uses this yet.'], at + ': its home unnamed; not run, never a pass');
      assert.deepEqual([outside.link, outside.rail, outside.brandIn, outside.home], [false, false, 'main', true], at + ': no Link a topic and no rail; the logo block and ← Outcomes head the page');
      assert.deepEqual([outside.small, outside.scroll], [[], true], at);
      await shot(r, `tools-outside-${width}-${theme}`);
      assert.deepEqual(r.errors, []); await r.close();
      const x = await sized(`tools-missing-${width}-${theme}`, '/?workspace=kites&tool=no-such-tool', width, theme);
      const missing = await toolUp(x, at + ': the page of a tool that is not there is up', drawn => drawn.ready && drawn.status !== null);
      assert.deepEqual([missing.status, missing.lines, missing.rail, missing.home], ['That tool is not on this Theseus.', [], false, true], at + ': the server\'s words, nothing made up, and the way back');
      assert.equal(missing.scroll, true, at);
      await shot(x, `tools-missing-${width}-${theme}`);
      assert.deepEqual(x.errors, []); await x.close();
    }
  });

  // Item 628: who you are on which instance, the guide's "? Pointer, keys and taps" and Health are the rail's foot,
  // below the side rail's last section, in that order and with the looks they had at its top; the logo block (the
  // wordmark with its presence dot) stays first, and no section of the rail moves. In the phone's drawer they end the
  // drawer; on a page with no rail (the outcome's own page, the Outcomes home) they end the page. Read from the page as
  // drawn: the column that holds the three (the rail or main), its children on show in order, the three lines, whether
  // they sit below everything else on show in that column, how each line stands to the one before it (under it, or
  // beside it on the same row), inside the screen, and their looks. The looks are the ones the logo block gave them:
  // on a laptop one under the other; on a phone the guide's ? and Health side by side on one row, here under the name.
  const footDrawn = p => p.evaluate(`(()=>{
    const shown = e => Boolean(e) && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
    const name = e => e.id || e.classList[0] || e.tagName.toLowerCase(), box = e => e.getBoundingClientRect();
    const label = document.getElementById('instance-label'), foot = label.parentElement, column = foot.parentElement, brand = document.querySelector('.brand');
    const lines = [...foot.children].filter(shown), others = [...column.children].filter(e => e !== foot && shown(e)), guide = foot.querySelector('.guide-open');
    const swatch = document.createElement('span'); swatch.style.color = 'var(--muted)'; document.body.append(swatch); const muted = getComputedStyle(swatch).color; swatch.remove();
    return { column: column.id || column.tagName.toLowerCase(), order: [...column.children].filter(shown).map(name), lines: lines.map(name),
      below: others.length > 0 && others.every(e => box(foot).top >= box(e).bottom - 0.5),
      layout: lines.slice(1).map((e, at) => { const a = box(lines[at]), b = box(e);
        return b.top >= a.bottom - 0.5 ? 'under' : Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < 2 && b.left >= a.right - 0.5 ? 'beside' : 'overlapping'; }),
      inside: lines.every(e => box(e).left >= -0.5 && box(e).right <= Math.min(innerWidth, box(column).right) + 0.5),
      brand: [...brand.children].filter(shown).map(name), dot: Boolean(brand.querySelector('.wordmark .presence-dot')), brandIn: brand.parentElement === column,
      name: label.textContent, quiet: [label, guide].every(e => e && getComputedStyle(e).color === muted),
      guide: guide ? { named: Boolean(guide.getAttribute('aria-label')), height: box(guide).height } : null,
      scroll: document.documentElement.scrollWidth <= innerWidth };
  })()`);
  // The page at the top of the column that holds the three, then at its end, for the review.
  const footShots = async (p, name) => {
    await p.evaluate("(()=>{const r=document.getElementById('rail');r.scrollTop=0;scrollTo(0,0)})()");
    await shot(p, name + '-top');
    await p.evaluate("(()=>{const r=document.getElementById('rail');r.scrollTop=r.scrollHeight;scrollTo(0,document.documentElement.scrollHeight)})()");
    await shot(p, name + '-end');
  };
  // The rail's own sections, top to bottom, as the pages with a rail of their own place them (outcome-scope.mjs RAIL_ORDER).
  const RAIL_SEQUENCE = ['brand', 'outcomes-home', 'conversation-navigation', 'pipeline-navigation', 'topic-navigation', 'skills-navigation'];
  await check('rail the rail\'s foot: who you are on which instance, the guide\'s ? and Health sit below the side rail\'s last section, in that order, the wordmark still first and every section in its place, on a topic, a tool\'s page and the pages with no rail, at 320, 375, 390 and on a laptop, light and dark; the guide\'s ? there opens the guide', async () => {
    await control({ method: 'tools_seed' });
    // A Notebook page shown as cards, a page with no rail whose cards keep their own arrows.
    await control({ method: 'outcome_reference', operation_id: 'rail-foot-deck', item_id: 'rail-foot-deck', title: 'Kite knots', body: '## Bowline\n\nA loop that holds.\n\n## Clove hitch\n\nQuick to tie.\n' });
    // Every page is read and drawn before anything is judged, so each one's shots are kept.
    const seen = [];
    for (const [width, theme] of TOOL_WIDTHS) {
      const at = `${width} ${theme}`, phone = width < SIZES.laptop.width;
      // A topic page: the outline is the rail's section, in the drawer on a phone.
      const t = await sized(`foot-topic-${width}-${theme}`, '/?topic=t1', width, theme);
      // On a laptop the page settles its things first; a phone keeps them behind a sheet, and its outline in the drawer.
      if (phone) {
        await until(() => t.evaluate('document.body?.dataset.ready==="true"').catch(() => false), at + ': the topic is up');
        await tap(t, '#rail-open');
        await until(async () => (await drawer(t)).open, at + ': "☰ Outcomes" opens the drawer');
        await outlineAtRest(t, at + ': in the drawer');
      } else await settled(t, at + ': the topic is up');
      await footShots(t, `foot-topic-${width}-${theme}`);
      const topic = await footDrawn(t);
      // The guide's ? there, pressed as the size presses, opens the guide; ✕ closes it.
      await pressAt(t, width, '#instance-label ~ .guide-open');
      const opened = await until(() => t.evaluate("Boolean(document.querySelector('dialog.interaction-guide')?.open)"), at + ': the guide\'s ? opens the guide');
      await pressAt(t, width, 'dialog.interaction-guide [aria-label=Close]');
      await until(() => t.evaluate("document.querySelector('dialog.interaction-guide')?.open === false"), at + ': ✕ closes the guide');
      seen.push({ at, phone, page: 'topic', drawn: topic, opened, errors: t.errors }); await t.close();
      // A tool's page, whose rail ends with Skills and tools.
      const s = await sized(`foot-tool-${width}-${theme}`, '/?workspace=kites&tool=spool-winder', width, theme);
      await toolUp(s, at + ': the tool page is up', drawn => drawn.ready && drawn.lines.length === 3);
      if (phone) {
        await tap(s, '#rail-open');
        await until(() => s.evaluate("document.getElementById('rail').classList.contains('open')"), at + ': "☰ Topics" opens the rail');
      }
      await toolUp(s, at + ': the rail lists the outcome\'s skills and tools', drawn => drawn.skills.length === 2);
      await footShots(s, `foot-tool-${width}-${theme}`);
      seen.push({ at, phone, page: 'tool', drawn: await footDrawn(s), errors: s.errors }); await s.close();
      // The outcome's own page and the Outcomes home, which have no rail.
      const o = await sized(`foot-outcome-${width}-${theme}`, '/?workspace=w1', width, theme);
      await until(() => o.evaluate('document.body?.dataset.ready==="true"').catch(() => false), at + ': the outcome page is up');
      await footShots(o, `foot-outcome-${width}-${theme}`);
      seen.push({ at, phone, page: 'outcome', drawn: await footDrawn(o), errors: o.errors }); await o.close();
      const h = await sized(`foot-home-${width}-${theme}`, '/', width, theme);
      await until(() => h.evaluate('document.body?.dataset.ready==="true" && Boolean(document.querySelector("#workspaces a[data-workspace-id]"))').catch(() => false), at + ': the outcomes are listed');
      await footShots(h, `foot-home-${width}-${theme}`);
      seen.push({ at, phone, page: 'home', drawn: await footDrawn(h), errors: h.errors }); await h.close();
      const k = await sized(`foot-cards-${width}-${theme}`, '/?cards=rail-foot-deck', width, theme);
      await until(() => k.evaluate("document.body?.dataset.ready==='true' && [...document.querySelectorAll('.deck-card')].some(e=>e.checkVisibility())").catch(() => false), at + ': the cards are up');
      await footShots(k, `foot-cards-${width}-${theme}`);
      const cards = await footDrawn(k);
      // On a laptop, ↓ below the last card goes on out of the cards to the guide's ? under them, and ↑ comes back.
      let below = null;
      if (!phone) {
        await k.evaluate("document.querySelector('.deck-card[tabindex=\"0\"]').focus()");
        const on = () => k.evaluate("(e=>e?.matches('#instance-label ~ .guide-open')?'guide':e?.closest('.deck-card')?'card:'+e.closest('.deck-card').dataset.index:e?.id||e?.tagName||'page')(document.activeElement)");
        const path = [await on()];
        for (let n = 0; n < 4 && path.at(-1) !== 'guide'; n++) { await k.key('ArrowDown'); path.push(await on()); }
        await k.key('ArrowUp'); path.push(await on());
        below = path;
      }
      seen.push({ at, phone, page: 'cards', drawn: cards, below, errors: k.errors }); await k.close();
    }
    for (const { at, phone, page: kind, drawn, opened, below, errors } of seen) {
      const where = `${at} ${kind}`;
      assert.deepEqual(drawn.lines, ['instance-label', 'guide-open', 'health-link'], where + ': the workspace name, the guide\'s ? under it, then Health');
      assert.deepEqual([drawn.below, drawn.inside, drawn.scroll], [true, true, true],
        where + ': below everything else in its column, inside the screen, and nothing sideways');
      // As the logo block drew them: one under the other on a laptop; on a phone the guide's ? and Health on one row.
      assert.deepEqual(drawn.layout, phone ? ['under', 'beside'] : ['under', 'under'],
        where + (phone ? ': the guide\'s ? under the name, Health beside it on its row' : ': one under the other'));
      assert.equal(drawn.order.at(-1), 'rail-foot', where + ': the three end their column: ' + drawn.order.join(' '));
      assert.equal(drawn.order[0], 'brand', where + ': the logo block still heads it: ' + drawn.order.join(' '));
      assert.deepEqual([drawn.brandIn, drawn.brand[0], drawn.dot], [true, 'wordmark', true], where + ': the logo block starts with the wordmark and its presence dot');
      assert.deepEqual(drawn.brand.filter(name => drawn.lines.includes(name)), [], where + ': and holds none of the three: ' + drawn.brand.join(' '));
      assert.match(drawn.name, new RegExp('^' + facts.actor + ' · '), where + ': the workspace name is filled in');
      assert.equal(drawn.quiet, true, where + ': the name and the guide\'s ? keep their quiet colour');
      assert.equal(drawn.guide.named, true, where + ': the guide\'s ? has an accessible name');
      if (phone) assert.ok(drawn.guide.height >= 44, where + `: the guide's ? is a finger's target (${drawn.guide.height}px)`);
      if (kind === 'topic') {
        assert.deepEqual([drawn.column, drawn.order], ['rail', ['brand', 'outline', 'rail-foot']], where + ': in the rail, under the outline' + (phone ? ', at the drawer\'s end' : ''));
        assert.equal(opened, true, where + ': the guide\'s ? opened the guide');
      } else if (kind === 'tool') {
        const sections = drawn.order.slice(0, -1);
        assert.deepEqual([drawn.column, sections.at(-1)], ['rail', 'skills-navigation'], where + ': in the rail, under its last section, Skills and tools: ' + drawn.order.join(' '));
        assert.deepEqual(sections, RAIL_SEQUENCE.filter(name => sections.includes(name)), where + ': every section keeps its place: ' + drawn.order.join(' '));
      } else assert.equal(drawn.column, 'main', where + ': with no rail, at the page\'s end');
      if (kind === 'cards' && below) assert.deepEqual([below.at(-2), below.at(-1).startsWith('card:')], ['guide', true],
        where + ': ↓ below the last card reaches the guide\'s ? at the page\'s foot, and ↑ comes back to the cards: ' + below.join(' → '));
      assert.deepEqual(errors, [], where);
    }
  });

  // One quiet line's state: shown, what it holds, whether it has the cursor and is busy, what it says.
  const finderState = (p, host) => p.evaluate(`(()=>{const h=document.querySelector(${JSON.stringify(host)}),line=h?.querySelector('.finder'),input=line?.querySelector('.finder-input'),say=line?.querySelector('.notice');
    return {open:Boolean(line)&&!line.hidden,value:input?.value??null,focused:document.activeElement===input,button:document.activeElement===h?.querySelector('.finder-open'),
      busy:input?.getAttribute('aria-busy')??null,said:say&&!say.hidden?say.textContent:null,options:[...(line?.querySelectorAll('.finder-option')??[])].map(o=>o.textContent),
      tall:input?input.getBoundingClientRect().height>=43.5:null,inside:input?input.getBoundingClientRect().right<=innerWidth:null}})()`);

  await check('rail skills and tools: Link a topic on a tool\'s page and + Uses a tool on an outcome page, typed and chosen with Return; Escape leaves things as they were; a × takes it off again', async () => {
    await control({ method: 'tools_seed' });
    for (const [width, theme] of [[390, 'light'], [1280, 'light']]) {
      const at = `${width} ${theme}`;
      const p = await sized(`tools-link-${width}`, '/?workspace=kites&tool=spool-winder', width, theme);
      const before = await toolUp(p, at + ': the tool page is up', drawn => drawn.ready && drawn.link);
      const linkedBefore = await spoolTopics();
      assert.deepEqual([before.topics, linkedBefore], [['Spool winder went back to its live version'], ['Spool winder went back to its live version']],
        at + ': the topic its version that went back opened is about it from the start');
      // Escape: the line closes, nothing is linked, and the keys are back on Link a topic.
      await pressAt(p, width, '#tool-page .finder-open');
      await until(async () => (await finderState(p, '#tool-page')).focused, at + ': Link a topic opens one line, the cursor in it');
      await until(async () => (await finderState(p, '#tool-page')).options.length === 2, at + ': the outcome\'s open topics are offered');
      await p.send('Input.insertText', { text: 'tangled' });
      assert.deepEqual((await finderState(p, '#tool-page')).options, ['Tangled lines'], at + ': typing finds a topic');
      await p.key('Escape');
      const closed = await until(async () => { const seen = await finderState(p, '#tool-page'); return !seen.open && seen; }, at + ': Escape closes the line');
      assert.equal(closed.button, true, at + ': and gives Link a topic the keys');
      assert.deepEqual(await spoolTopics(), linkedBefore, at + ': nothing was linked');
      // Return links the topic typed.
      await pressAt(p, width, '#tool-page .finder-open');
      await until(async () => (await finderState(p, '#tool-page')).options.length === 2, at + ': the line again');
      await p.send('Input.insertText', { text: 'tangled' });
      await p.key('Enter');
      const linked = await toolUp(p, at + ': Return links it, and the page lists it', drawn => drawn.topics.length === 2);
      assert.deepEqual(linked.topics, ['Spool winder went back to its live version', 'Tangled lines'], at);
      assert.deepEqual(await spoolTopics(), [...linkedBefore, 'Tangled lines'].sort(), at + ': Core has the link');
      await shot(p, `tools-linked-${width}`);
      // × takes it off.
      await pressAt(p, width, '#tool-page .tool-topic:nth-child(2) .glyph-button');
      await toolUp(p, at + ': × takes the topic off', drawn => drawn.topics.length === 1);
      assert.deepEqual(await spoolTopics(), linkedBefore, at + ': Core has it off');
      assert.deepEqual(p.errors, []); await p.close();
      // + Uses a tool on w1's page: Wind meter is its own; Spool winder, homed in Kite club, is offered.
      const o = await sized(`tools-uses-${width}`, '/?workspace=w1', width, theme);
      await toolUp(o, at + ': w1\'s page is up', drawn => drawn.ready && drawn.uses?.names.length === 1);
      await pressAt(o, width, '#outcome-tools .finder-open');
      await until(async () => (await finderState(o, '#outcome-tools')).options.length >= 2, at + ': + Uses a tool offers the tools homed elsewhere');
      assert.ok(!(await finderState(o, '#outcome-tools')).options.includes('Wind meter'), at + ': never its own');
      await o.send('Input.insertText', { text: 'spool' });
      await o.key('Escape');
      await until(async () => !(await finderState(o, '#outcome-tools')).open, at + ': Escape closes the line');
      assert.deepEqual((await view('tools', { workspace_id: 'w1' })).used, [], at + ': nothing said');
      await pressAt(o, width, '#outcome-tools .finder-open');
      await until(async () => (await finderState(o, '#outcome-tools')).options.length >= 2, at + ': the line again');
      await o.send('Input.insertText', { text: 'spool' });
      await o.key('Enter');
      const used = await toolUp(o, at + ': Return says w1 uses it', drawn => drawn.uses?.used.length === 1);
      assert.deepEqual([used.uses.names, used.uses.offs], [['Wind meter', 'Spool winder'], 1], at + ': under Used here, with a ×');
      assert.deepEqual((await view('tool', { tool_id: 'spool-winder' })).used_by.map(user => user.workspace_id), ['w1'], at + ': its page will say w1 uses it');
      await shot(o, `tools-used-${width}`);
      await pressAt(o, width, '#outcome-tools .glyph-button');
      await toolUp(o, at + ': × says it no longer does', drawn => drawn.uses?.used.length === 0);
      assert.deepEqual((await view('tools', { workspace_id: 'w1' })).used, [], at + ': Core has it off');
      assert.deepEqual(o.errors, []); await o.close();
    }
  });

  // Saving and refused, with the way back: the command held before the server has it (holdCommands), so the busy
  // line is seen and a refusal given in its place leaves nothing made; Return again then saves it.
  for (const [surface, url, host, kind, typed] of [['link', '/?workspace=kites&tool=spool-winder', '#tool-page', 'tool.link', 'faster'], ['uses', '/?workspace=w1', '#outcome-tools', 'tool.use', 'knot']]) {
    const REFUSED = 'Kite club was reached; its topics are kept to read.';
    const run = async (width, theme, upTo) => {
      const at = `${surface} ${width} ${theme}`;
      const p = await sized(`tools-${surface}-${upTo}-${width}-${theme}`, url, width, theme);
      await toolUp(p, at + ': the page is up', drawn => drawn.ready && (surface === 'link' ? drawn.link : drawn.uses?.add));
      await pressAt(p, width, `${host} .finder-open`);
      await until(async () => (await finderState(p, host)).options.length >= 1, at + ': the line, with what it offers');
      await p.send('Input.insertText', { text: typed });
      const hold = await holdTool(p, kind);
      await p.key('Enter');
      const held = await hold.first(at + ': Return sends the command');
      const busy = await until(async () => { const seen = await finderState(p, host); return seen.busy === 'true' && seen; }, at + ': the line is busy while it saves');
      assert.deepEqual([busy.open, busy.value, busy.tall, busy.inside], [true, typed, true, true], at + ': still open, the words as typed, 44px tall, inside the page');
      if (upTo === 'saving') {
        await shot(p, `tools-${surface}-saving-${width}-${theme}`);
        await hold.answer(held, { instance_id: held.payload.instance_id, operation_id: held.payload.operation_id, kind, status: 'rejected', recorded: false,
          result: null, affected: [], error: { code: 'FORBIDDEN', message: REFUSED, retryable: false } });
        await hold.stop();
        assert.deepEqual(p.errors, []); await p.close();
        return;
      }
      await hold.answer(held, { instance_id: held.payload.instance_id, operation_id: held.payload.operation_id, kind, status: 'rejected', recorded: false,
        result: null, affected: [], error: { code: 'FORBIDDEN', message: REFUSED, retryable: false } });
      const refused = await until(async () => { const seen = await finderState(p, host); return seen.said === REFUSED && seen; }, at + ': the refusal in the server\'s words');
      assert.deepEqual([refused.open, refused.value, refused.focused, refused.busy], [true, typed, true, null], at + ': the line stays, the words as typed, the cursor in it, no longer busy');
      await shot(p, `tools-${surface}-refused-${width}-${theme}`);
      await hold.stop();
      // The way back: Return again saves it.
      await p.key('Enter');
      if (surface === 'link') {
        await toolUp(p, at + ': Return again links it', drawn => drawn.topics.includes('Faster spools'));
        const row = await p.evaluate(`[...document.querySelectorAll('#tool-page .tool-topic')].findIndex(row=>row.querySelector('a').textContent==='Faster spools')+1`);
        await pressAt(p, width, `#tool-page .tool-topic:nth-child(${row}) .glyph-button`);
        await toolUp(p, at + ': and × takes it off', drawn => !drawn.topics.includes('Faster spools'));
      } else {
        await toolUp(p, at + ': Return again says w1 uses it', drawn => drawn.uses?.used.length === 1);
        await pressAt(p, width, '#outcome-tools .glyph-button');
        await toolUp(p, at + ': and × says it no longer does', drawn => drawn.uses?.used.length === 0);
      }
      assert.deepEqual(p.errors, []); await p.close();
    };
    await check(`rail skills and tools: ${surface === 'link' ? 'Link a topic' : '+ Uses a tool'} saving, at 320, 375, 390 and on a laptop, light and dark: the line busy, open, the words as typed`, async () => {
      await control({ method: 'tools_seed' });
      for (const [width, theme] of TOOL_WIDTHS) await run(width, theme, 'saving');
    });
    await check(`rail skills and tools: ${surface === 'link' ? 'Link a topic' : '+ Uses a tool'} refused, at 320, 375, 390 and on a laptop, light and dark: the server's words, the line kept as typed with the cursor in it, and Return again saves it`, async () => {
      await control({ method: 'tools_seed' });
      for (const [width, theme] of TOOL_WIDTHS) await run(width, theme, 'refused');
    });
  }

  await check('rail skills and tools: Topic settings\' Tools this topic improves links by a tap and by the keys and unlinks by a second; the right rail lists the topic\'s tools, the Conversation the outcome\'s, and hides the section when there are none', async () => {
    await control({ method: 'tools_seed' });
    const chips = p => p.evaluate(`(()=>{const h=document.getElementById('topic-tools');return {shown:Boolean(h)&&h.getClientRects().length>0,heading:h?.querySelector('h3')?.textContent??null,
      chips:[...(h?.querySelectorAll('.tool-chip')??[])].map(c=>c.textContent+':'+c.getAttribute('aria-pressed')+(c.getAttribute('aria-disabled')==='true'?':saving':'')),
      focused:document.activeElement?.classList.contains('tool-chip')?document.activeElement.textContent:null,tall:[...(h?.querySelectorAll('.tool-chip')??[])].every(c=>innerWidth>760||c.getBoundingClientRect().height>=43.5)}})()`);
    const linkedHere = async () => (await view('topic_tools', { topic_id: 'kite-spools' })).linked.map(tool => tool.tool_id);
    for (const [width, theme] of TOOL_WIDTHS) {
      const at = `${width} ${theme}`, phone = width < SIZES.laptop.width;
      const p = await sized(`tools-settings-${width}-${theme}`, '/?topic=kite-spools', width, theme);
      await toolTopicUp(p, at + ': the topic is up');
      await pointTopicSettings(p, until, selector => pressAt(p, width, selector));
      const open = await until(async () => { const seen = await chips(p); return seen.shown && seen.chips.length === 2 && seen; }, at + ': Topic settings shows Tools this topic improves');
      assert.deepEqual([open.heading, open.chips, open.tall], ['Tools this topic improves', ['Knot guide:false', 'Spool winder:false'], true], at + ': the home\'s tools as chips, none pressed, each a finger\'s size');
      await shot(p, `tools-settings-${width}-${theme}`);
      if (width === 390 || width === 1280) {
        // A tap (a press on a laptop) links; Core has it at once.
        await pressAt(p, width, '#topic-tools .tool-chip:nth-child(2)');
        await until(async () => (await chips(p)).chips[1] === 'Spool winder:true', at + ': a tap links it');
        await until(async () => JSON.stringify(await linkedHere()) === '["spool-winder"]', at + ': saved at once');
        // The keys: from Knot guide, Tab to Spool winder, Return unlinks it, and the chip keeps the keys.
        await p.evaluate(`document.querySelector('#topic-tools .tool-chip').focus()`);
        await p.key('Tab');
        await until(async () => (await chips(p)).focused === 'Spool winder', at + ': Tab reaches the next chip');
        await p.key('Enter');
        const unlinked = await until(async () => { const seen = await chips(p); return seen.chips[1] === 'Spool winder:false' && seen; }, at + ': Return on it unlinks it');
        assert.equal(unlinked.focused, 'Spool winder', at + ': the chip keeps the keys');
        await until(async () => (await linkedHere()).length === 0, at + ': saved at once');
      }
      await p.key('Escape');
      assert.deepEqual(p.errors, []); await p.close();
    }
    // The right rail, on a laptop: the topic's own tools, the Conversation's, and none on w1's topic.
    const p = await sized('tools-things', '/?topic=kite-spools', 1280, 'light');
    await settled(p, 'the topic is up');
    const rail = () => p.evaluate(`(()=>{const d=document.querySelector('#things .things-sec[data-key=tools]');return d&&d.getClientRects().length>0?[...d.querySelectorAll('.things-list a.row')].map(a=>a.textContent+' '+a.getAttribute('href')):null})()`);
    assert.equal(await rail(), null, 'a topic about no tool shows no Skills and tools');
    await pointTopicSettings(p, until, selector => pressAt(p, 1280, selector));
    await until(async () => (await chips(p)).chips.length === 2, 'Topic settings is open');
    await pressAt(p, 1280, '#topic-tools .tool-chip:nth-child(1)');
    await until(async () => (await chips(p)).chips[0] === 'Knot guide:true', 'Knot guide is linked');
    await p.key('Escape');
    const listed = await until(async () => { const seen = await rail(); return seen?.length === 1 && seen; }, 'the right rail lists the topic\'s tool');
    assert.deepEqual(listed, ['Knot guide ?workspace=kites&tool=knot-guide'], 'by name, opening its page');
    await shot(p, 'tools-things-topic');
    await outlineAtRest(p, 'before the press on Kite club\'s row');
    await press(p, '.ol-outcome[data-workspace-id="kites"] .ol-name');
    await arrived(p, '?conversation=kites', null, 'the Conversation opens in place');
    const outcome = await until(async () => { const seen = await rail(); return seen?.length === 2 && seen; }, 'the Conversation lists the outcome\'s tools');
    assert.deepEqual(outcome, ['Knot guide ?workspace=kites&tool=knot-guide', 'Spool winder ?workspace=kites&tool=spool-winder']);
    await shot(p, 'tools-things-conversation');
    await press(p, '#things .things-sec[data-key=tools] .things-list a.row');
    await arrived(p, '?workspace=kites&tool=knot-guide', 'Knot guide', 'a row opens the tool\'s page');
    assert.deepEqual(p.errors, []); await p.close();
    await control({ method: 'tools_seed' });
    const q = await sized('tools-things-none', '/?topic=t1', 1280, 'light');
    await settled(q, 'w1\'s topic is up');
    assert.equal(await (async () => q.evaluate(`(()=>{const d=document.querySelector('#things .things-sec[data-key=tools]');return d&&d.getClientRects().length>0})()`))(), false, 'a topic about no tool shows no Skills and tools');
    assert.deepEqual(q.errors, []); await q.close();
  });
}
