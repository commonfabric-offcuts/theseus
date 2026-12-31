import {setTimeout as delay} from 'node:timers/promises';
import {installProbe, weight} from './clew_probe.mjs';

// Run the same check on both drivers. In particular, Safari's click does
// not wait for a reply box that mounts after the first message.
export async function waitForComposer(js, box, side, mode, now = () => performance.now(), sleep = delay) {
  const start = now();
  for (;;) {
    const waitMs = now() - start;
    const state = await js(({box, side, expired}) => {
      const marks = window.speedtest;
      if (![marks?.press, marks?.answer, marks?.shown].every(Number.isFinite)) return null;
      const field = document.querySelector(box);
      if (field?.disabled === false) return 'ready';
      if (!expired) return null;
      const visible = node => node?.getClientRects().length && getComputedStyle(node).visibility === 'visible';
      const line = node => visible(node) ? [...node.innerText.trim()].slice(0, 300).join('') : '';
      if (side === 'today' && field?.disabled === true) {
        return {notice:line(document.querySelector('#inline-notice')),
          saveState:line(document.querySelector('#inline-save-state')),
          retryVisible:!!visible(document.querySelector('#inline-retry'))};
      }
      const reply = document.querySelector('#reply[data-journal="unavailable"]');
      if (side === 'clew' && reply) return {notice:line(reply)};
      return null;
    }, {box, side, expired:waitMs >= 11000});
    if (state === 'ready') return;
    if (waitMs >= 11000) {
      if (state && (mode === 'dry' || mode === 'compare')) return {kind:'composer', waitMs, ...state};
      throw new Error('Timeout waiting for target rendered');
    }
    await sleep(25);
  }
}

export async function runCase(browser, info, topic, side, send, result, options = {}) {
  const {js, click, go, key} = browser;
  const wait = async (name, fn, arg, timeout = 11000) => {
    const until = Date.now() + timeout;
    do {
      if (await js(fn, arg)) return;
      await delay(25);
    } while (Date.now() < until);
    throw new Error('Timeout waiting for ' + name);
  };
  const {card = '#messages .message-card[data-id]', box = '#inline-writing-body',
    fold = '#messages button.stack-run', rail = '#outline a[data-topic-id]'} = options;
  const link = rail + '[data-topic-id="' + topic + '"]';
  const from = topic === 'trail' ? 'harbor' : 'trail';
  const entry = new URL(side === 'today' ? '/' : options.path, info.origin);
  if (entry.origin !== info.origin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(info.origin)) throw Error('Local fixture only');
  entry.searchParams.set('topic', from);
  // Setting the rail preference on a non-HTML endpoint keeps the first page load cold.
  await go(info.origin + '/api/bootstrap');
  await js(({instance,actor}) => {
    localStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance,actor]), JSON.stringify({every:true,marks:{}}));
  }, {instance: info.instance, actor: info.actor});
  await go(entry.href);
  await wait('initial page', c => document.querySelector(c)?.getBoundingClientRect().height, card);
  // Capture every served asset, even on engines which cap or omit Resource
  // Timing entries. Reject the wrong bundle before any interaction.
  const assets = async () => (await send('assets')).resources;
  result.resources = await assets();
  result.weight = weight(result.resources, side, result.build);
  for (let i = 0; ; i++) {
    await delay(300);
    const latest = await assets();
    if (latest.length === result.resources.length) break;
    if (i >= 12) throw Error('Initial assets never settled');
    result.resources = latest;
    result.weight = weight(latest, side, result.build);
  }
  await wait('topic link', s => document.querySelector(s)?.getBoundingClientRect().width, link);
  if (result.mode === 'stress') result.stress = await js(loadHistory, info);
  await js(installProbe, {topic, link, box, card, fold, side, reader:info.actor});
  result.scriptedKeys = 0;
  const press = letter => {
    ++result.scriptedKeys;
    return key(box, letter);
  };
  const type = async text => {
    for (const letter of text) {
      await press(letter);
      await delay(60);
    }
  };
  const refocus = async () => {
    await click(box);
    await js(selector => {
      const el = document.querySelector(selector);
      el.setSelectionRange(el.value.length, el.value.length);
    }, box);
  };
  // The last key may still be between the probe's two animation frames.
  // A scripted scroll then hides its target before the sample is complete.
  const paintedKeys = () => wait('last key paint', () => window.speedtest.keys.every(k => k.missing || Number.isFinite(k.ms)));
  const position = selector => js(s => document.querySelector(s).scrollIntoView({block:'center', behavior:'instant'}), selector);
  const toggle = async (open, n) => {
    let selector = fold + '[aria-expanded="' + !open + '"]';
    if (open) {
      const loaded = selector + ':not(:has(.stack-run-until:not(:empty)))';
      if (await js(s => !!document.querySelector(s), loaded)) selector = loaded;
    } else selector = await js(() => window.speedtest.opened());
    await wait('fold button', s => !!document.querySelector(s), selector);
    await paintedKeys();
    await position(selector);
    // Let the scroll finish its 250 ms idle handling on both pages before
    // the measured press. A slow read should not race our own positioning.
    await delay(400);
    await click(selector);
    await wait('folded row frame', i => window.speedtest.folds[i]?.settled, n);
  };
  let nextBody = info.nextBody;
  const update = async typing => {
    const n = typing ? 0 : 1;
    await js(args => window.speedtest.arm(...args), [nextBody, typing]);
    if (typing) {
      await type('ty');
      await wait('typing before reply', () => window.speedtest.keys.length === 64);
    }
    const [posted] = await Promise.all([send(topic), (async () => {
      if (!typing) return;
      await type('pingasupdatesarrive');
      for (let i = 0; !(await js(() => window.speedtest.updates.length)); i++) {
        if (i >= 100) throw Error('Live response missed typing');
        await type('x');
      }
    })()]);
    if (posted.body !== nextBody) throw Error('Unexpected synthetic reply');
    nextBody = posted.nextBody;
    await wait('live reply frame', i => window.speedtest.updates[i]?.settled, n);
    if (await js(i => window.speedtest.updates[i].id, n) !== posted.id) throw Error('Wrong live reply');
  };
  try {
    await click(link);
    const failure = await waitForComposer(js, box, side, result.mode);
    if (failure) {
      result.pageFailure = failure;
      result.finalResources = await assets();
      return;
    }
    await click(box);
    await press('x');
    await wait('first input', () => window.speedtest.ready || window.speedtest.keys[0]?.missing, null, 2500);
    await delay(100);
    const letters = 'abcdefghijklmnopqrstuvwxyzabcd';
    await type(letters);
    await toggle(true, 0);
    await refocus();
    await type(letters);
    await toggle(false, 1);
    await refocus();
    await press('j');
    await delay(100);
    await update(true);
    await paintedKeys();
    await js(() => window.speedtest.reading());
    await delay(400);
    await update(false);
    await js(() => window.speedtest.scroll());
    await wait('five seconds of scrolling', () => !!window.speedtest.scrollResult);
    await wait('committed topic_open', () => window.speedtest.committed, null, 15000);
    result.finalResources = await assets();
    weight(result.finalResources, side, result.build);
  } finally {
    result.probe = await js(() => window.speedtest?.snapshot());
  }
}

// Report-only heap stress. Keep 5,700 distinct records in the actual client
// model in this tab while driving the normal capped page. Do not manufacture
// a 5,700-card DOM, change the product's cap or use this run in either score.
async function loadHistory({instance, actor, build}) {
  const {imports} = JSON.parse(document.querySelector('script[type="importmap"]').textContent);
  if (imports['/'] !== '/b/' + build + '/') throw Error('Unexpected history build');
  // The document maps this to its content URL or, on older builds, its stamped root.
  const {TopicViews} = await import('/topic-views.mjs');
  const model = new TopicViews({instanceId:instance, topicId:'harbor', reader:actor});
  const token = document.querySelector('meta[name="aim-next-session"]').content;
  const start = performance.now();
  let pages = 0;
  while (model.messages.size < 5700) {
    const cursor = model.olderCursor;
    const args = {topic_id:'harbor', direction:'before', limit:Math.min(100,5700-model.messages.size)};
    if (pages) args.cursor = cursor;
    const res = await fetch('/api/view', {method:'POST', redirect:'error', headers:{
      'Content-Type':'application/json', 'Authorization':'Bearer ' + token, 'X-AIM-Read-Class':'foreground',
    }, body:JSON.stringify({name:'topic_messages', args})});
    if (!res.ok) throw Error('Stress read ' + res.status);
    const page = await res.json();
    if (!page.items?.length || !model.messagesPage(page, {initial:!pages, cursor, draw:false}) ||
        (pages && model.olderCursor >= cursor)) throw Error('Stress paging stopped');
    ++pages;
  }
  window.stressHistory = model;
  return {records:model.messages.size, pages, loadMs:performance.now() - start};
}
