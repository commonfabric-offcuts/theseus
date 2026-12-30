import assert from 'node:assert/strict';
import test from 'node:test';
import { startAnswerFeedback, finishAnswerFeedback } from '../web/answer-feedback.mjs';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { MessageWindows } from '../web/message-windows.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';

function makeEnv(items, live) {
  const doc = escapeDocument();
  doc.visibilityState = 'visible';
  let timerId = 1;
  const timers = new Map();
  const win = doc.defaultView;
  Object.assign(win, {
    innerWidth: 1280,
    innerHeight: 880,
    Element: doc.body.constructor,
    CSS: { escape: value => String(value) },
    getSelection: () => ({ rangeCount: 0, isCollapsed: true, removeAllRanges() {} }),
    matchMedia: query => ({
      matches: query.includes('pointer: fine') || query.includes('reduce'),
      addEventListener() {},
      removeEventListener() {},
    }),
    setTimeout: (fn, ms) => { const id = timerId++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => { timers.delete(id); },
    requestAnimationFrame: fn => { fn(0); return 1; },
    cancelAnimationFrame() {},
  });
  const layer = doc.createElement('div');
  layer.id = 'message-windows';
  layer.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1280, bottom: 880, width: 1280, height: 880 });
  doc.body.append(layer);

  const popped = new Set();
  const answered = new Set();
  const cachedThumb = new Set();
  const unclassified = new Set();
  const calls = [];
  let readImpl = async () => answer;
  let answer = { count: items.length, next_cursor: null, items };
  const fy = new ForYouWindow({
    layer, live,
    read: (...args) => readImpl(...args),
    reader: 'tony',
    nameOf: id => id,
    colorOf: () => 'blue',
    current: () => true,
    boundary: () => ({ right: 1268, bottom: 868, observe: [], below: null }),
    navigate: (target, title) => calls.push({ kind: 'navigate', target, title }),
    accept: async () => true,
    reply: async () => {},
    keepReply: async () => true,
    popOut: async (item, detail) => {
      calls.push({ kind: 'popOut', item, detail });
      if (item.topic_id === 't1') {
        popped.add(item.wait.ask_id ?? item.wait.message_id);
        fy.syncPoppedOut();
        return true;
      }
      return true;
    },
    isPoppedOut: item => item.topic_id === 't1' && popped.has(item.wait.ask_id ?? item.wait.message_id),
    raisePoppedOut: item => calls.push({ kind: 'raise', item }),
    isAnswered: (item, { ignoreThumb = false, listReadPending = false } = {}) => {
      const id = item.wait.ask_id ?? item.wait.message_id;
      return item.topic_id === 't1' && (answered.has(id) || (!ignoreThumb && cachedThumb.has(id)) ||
        (listReadPending && unclassified.has(id)));
    },
    changed: () => {},
    dismissed: new Map(),
    notice: error => { throw error; },
  });
  return { doc, win, layer, fy, popped, answered, cachedThumb, unclassified, calls, timers, setAnswer: next => { answer = next; }, setRead: fn => { readImpl = fn; } };
}

function dispatch(target, type, props = {}) {
  let defaultPrevented = false, stopped = false;
  const event = {
    type,
    target,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    ...props,
    preventDefault() { defaultPrevented = true; },
    stopPropagation() { stopped = true; },
    stopImmediatePropagation() { stopped = true; },
    get defaultPrevented() { return defaultPrevented; },
  };
  for (let current = target; current && !stopped; current = current.parent ?? (current !== target.ownerDocument ? target.ownerDocument : null)) {
    event.currentTarget = current;
    for (const entry of current.events?.get(type) ?? []) {
      if (entry.signal?.aborted) continue;
      entry.fn(event);
      if (stopped) break;
    }
  }
  return event;
}

const sampleItems = () => [
  {
    root_id: 'r1', topic_id: 't1', topic_title: 'Here', workspace_id: 'w1', outcome_color: 'blue',
    title: 'Same-topic wait', cover_revision: 1,
    wait: { kind: 'ask', message_id: 'm1', ask_id: 'm1', revision: 1, author_id: 'agent-a', sent_ms: 1000,
      text: 'Ship tonight?', options: ['Tonight', 'Tomorrow'], default: 'Tonight' },
  },
  {
    root_id: 'r2', topic_id: 't2', topic_title: 'Elsewhere', workspace_id: 'w1', outcome_color: 'violet',
    title: 'Other-topic wait', cover_revision: 1,
    wait: { kind: 'preview', message_id: 'm2-reply', revision: 1, author_id: 'agent-b', sent_ms: 900,
      text: 'Review the preview' },
  },
];

test('only the folded For you preview puts OUTSIDE before the name that can truncate', async () => {
  const items = sampleItems();
  Object.assign(items[0].wait, { outside: true, outside_owner: 'Gideon', text: '**Ship** tonight?' });
  const { fy } = makeEnv(items);
  try {
    await fy.load();
    const { byline, state } = fy.frame;
    assert.equal(state.folded, true);
    const warning = 'OUTSIDEGideon’s agent';
    for (let cycle = 0; cycle < 2; cycle++) {
      assert.equal(byline.text, `${warning} agent-a: Ship tonight?`);
      state.folded = false;
      fy.paint();
      assert.equal(byline.text, ` — agent-a${warning}: Ship tonight?`);
      state.folded = true;
      fy.paint();
    }
  } finally {
    fy.dispose();
  }
});

test('moving an open topic sheet to desktop immediately shows the expanded byline', async () => {
  const items = sampleItems();
  Object.assign(items[0].wait, { outside: true, outside_owner: 'Gideon' });
  const { fy, doc } = makeEnv(items);
  try {
    fy.chip = doc.createElement('button');
    fy.phone.matches = true;
    fy.desktop.matches = false;
    fy.setTopic('t1', 'Here', 1);
    await fy.load();
    fy.sheet = fy.makeSheet();
    fy.sheet.showModal = () => { fy.sheet.open = true; };
    fy.sheet.close = () => { fy.sheet.open = false; };
    assert.equal(fy.openTopic(fy.chip), true);
    fy.phone.matches = false;
    fy.desktop.matches = true;
    fy.switchSurface();
    assert.equal(fy.frame.state.folded, false);
    assert.equal(fy.frame.byline.text, ' — agent-aOUTSIDEGideon’s agent: Ship tonight?');
  } finally {
    fy.dispose();
  }
});

test('a deadline can leave a kept outcome through the drawer without reactivating reads or following a stale link', async () => {
  for (const stale of [false, true]) {
    const { fy, doc, calls } = makeEnv([]);
    try {
      fy.chip = doc.createElement('button');
      fy.phone.matches = true;
      fy.desktop.matches = false;
      let samePage = true;
      fy.current = ({ railAction = false } = {}) => samePage && (railAction || Boolean(fy.resumeRail));
      fy.sheet = fy.makeSheet();
      fy.sheet.showModal = () => { fy.sheet.open = true; };
      fy.sheet.close = () => { fy.sheet.open = false; if (stale) samePage = false; };
      assert.equal(fy.openRail(doc.createElement('button'), () => assert.fail('following a link reopened the drawer')), true);
      const entry = fy.drawDeadline({ title: 'Tide', topic_id: 't2',
        wiki_deadline: { id: 'd1', date_ms: 1805155200000, fact_id: 'f1' } });
      fy.rows.set(entry.element.dataset.noticeId, entry);
      fy.list.append(entry.element);
      await entry.element.querySelector('a').onclick({ preventDefault() {} });
      assert.equal(fy.sheet.open, false);
      assert.equal(fy.available(), false);
      assert.deepEqual(calls, stale ? [] : [{ kind: 'navigate', title: 'Tide',
        target: { kind: 'topic', id: 't2', act: 'wiki-deadline-fact', choice: 'f1' } }]);
    } finally {
      fy.dispose();
    }
  }
});

// Start the rail with no local waits. A previous wide list remains readable
// while openRail is waiting for its own first page.
async function railSheet(t) {
  const item = sampleItems()[0];
  const env = makeEnv([item]);
  const { fy, doc } = env;
  t.after(() => fy.dispose());
  fy.chip = doc.createElement('button');
  fy.phone.matches = true;
  fy.desktop.matches = false;
  fy.workspace = 'w2';
  fy.setTopic('t2', 'Here', 0);
  fy.sheet = fy.makeSheet();
  fy.sheet.showModal = () => { fy.sheet.open = true; };
  fy.sheet.close = () => { fy.sheet.open = false; };
  fy.everywhere = true;
  await fy.load();
  assert.equal(fy.openRail(doc.createElement('button'), () => {}), true);
  assert.equal(fy.loaded, false);
  return { ...env, item, row: fy.rows.get('r1') };
}

test('a reached outcome allows foreground recovery only while its drawer is open', async t => {
  const { fy, doc, item, setRead } = await railSheet(t);
  let open = true;
  const openingRail = () => open;
  fy.current = ({ railAction = false } = {}) => railAction || Boolean(fy.resumeRail);
  fy.fence();
  assert.equal(fy.sheet.open, false);
  assert.equal(fy.available(), false);
  const gate = Promise.withResolvers();
  let reads = 0;
  const answer = { count: 1, items: [item] };
  setRead((_args, _signal, foreground) => {
    assert.equal(foreground, true);
    return ++reads === 1 ? gate.promise : answer;
  });
  const closing = fy.refreshNow({ openingRail });
  assert.equal(reads, 1);
  assert.equal(fy.available(), false);
  open = false;
  gate.resolve(answer);
  await closing;
  assert.equal(fy.fenced, true, 'a reply after the drawer closes must be ignored');
  await fy.refreshNow({ openingRail });
  assert.equal(reads, 1);
  open = true;
  await fy.refreshNow({ openingRail });
  assert.equal(fy.fenced, false);
  assert.equal(fy.openRail(doc.createElement('button'), () => {}), true);
  await fy.closeSheet();
  await fy.refreshNow();
  await fy.load();
  assert.equal(fy.available(), false);
  assert.equal(reads, 2);
});

test('a phone Reply survives a metadata refresh and repeat taps share the pending open', async t => {
  const { fy, row, item, setAnswer } = await railSheet(t);
  const gate = Promise.withResolvers();
  let calls = 0;
  fy.reply = async (_item, host, _opener, canOpen) => {
    calls++;
    await gate.promise;
    assert.ok(host.isConnected && canOpen());
    const composer = fy.doc.createElement('div');
    composer.className = 'card-reply-composer';
    host.append(composer);
    return true;
  };
  const pending = row.replyButton.onclick();
  assert.equal(row.status.textContent, 'Opening reply…');
  await row.replyButton.onclick();
  setAnswer({ count: 1, items: [{ ...item, topic_title: 'New topic name' }] });
  await fy.load();
  assert.ok(fy.rows.get('r1') === row, 'the pending reply keeps its original host');
  assert.equal(calls, 1);
  gate.resolve();
  await pending;
  assert.equal(row.status.textContent, '');
  row.element.querySelector('.card-reply-composer').remove();
  await fy.load();
  assert.equal(fy.rows.get('r1').item.topic_title, 'New topic name');
});

test('a replaced Ask or a closed sheet cannot inherit a pending phone Reply', async t => {
  for (const changed of ['edited', 'gone', 'closed']) {
    const { fy, row, item, setAnswer, doc } = await railSheet(t);
    const gate = Promise.withResolvers();
    let allowed;
    fy.reply = async (_item, _host, _opener, canOpen) => {
      await gate.promise;
      allowed = canOpen();
      return allowed;
    };
    const pending = row.replyButton.onclick();
    if (changed === 'closed') {
      await fy.closeSheet();
      fy.openRail(doc.createElement('button'), () => {});
    } else {
      setAnswer(changed === 'gone' ? { count: 0, items: [] }
        : { count: 1, items: [{ ...item, wait: { ...item.wait, revision: 2 } }] });
      await fy.load();
    }
    gate.resolve();
    await pending;
    assert.equal(allowed, false);
    if (changed === 'closed') assert.equal(fy.sheetFeedback.hidden, true);
    else assert.match(fy.sheetError.textContent, /request changed/);
  }
});

test('a refused or parked list read leaves a usable Retry above the sheet controls', async t => {
  const { fy, row, setRead, item } = await railSheet(t);
  setRead(async () => { throw Object.assign(Error('refused'), { code: 'INVALID_ARGUMENT' }); });
  await fy.load();
  assert.ok(!fy.sheetFeedback.hidden && !fy.sheetFooter.hidden && !row.element.hidden);
  assert.equal(fy.empty.hidden, true);
  let attempts = 0;
  fy.refresh = () => { attempts++; };
  fy.sheetRetry.onclick();
  assert.equal(attempts, 1);
  const resumed = Promise.withResolvers();
  setRead((_args, _signal, _foreground, _owns, parked) => {
    parked(() => resumed.resolve({ count: 1, items: [item] }));
    return resumed.promise;
  });
  const reading = fy.load();
  fy.sheetRetry.onclick();
  await reading;
  assert.equal(attempts, 1, 'Retry resumed the suspended read without queuing behind it');
  assert.ok(fy.loaded && fy.sheetFeedback.hidden);
  fy.reply = async () => false;
  await row.replyButton.onclick();
  assert.match(row.status.textContent, /try again/);
  fy.current = () => false;
  await row.replyButton.onclick();
  assert.equal(fy.sheet.open, false);
});

test('For you can open a reply even when its dossier is already open', async () => {
  const env = makeEnv(sampleItems());
  const opened = [];
  env.fy.reply = async (item, host, opener) => opened.push({ id: item.root_id, host, opener });
  try {
    await env.fy.load();
    env.fy.frame.state.folded = false;
    env.fy.setCurrent('r1');
    const row = env.fy.rows.get('r1');
    const composer = row.element.querySelector('.for-you-reply');
    row.replyButton.onclick();
    env.popped.add('m1');
    env.fy.syncPoppedOut();
    row.replyButton.onclick();
    assert.deepEqual(opened, Array.from({ length: 2 }, () => ({ id: 'r1', host: composer, opener: row.replyButton })));
  } finally {
    env.fy.dispose();
  }
});

test('a popped-out row still counts and brings its existing window forward', async () => {
  const items = sampleItems();
  const env = makeEnv(items);
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();
  assert.equal(env.fy.frame.name.text, 'For you · 2');

  const row1 = env.fy.rows.get('r1').element;
  const pop = row1.querySelector('.for-you-pop');
  assert.ok(pop, 'renders the ⧉ pop-out button');
  assert.equal(pop.textContent, '⧉');
  assert.equal(pop.getAttribute('title'), null);
  assert.equal(pop.getAttribute('aria-description'), 'You can also drag the header');
  assert.equal(pop.getAttribute('aria-label'), 'Pop out message');

  pop.onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].kind, 'popOut');
  assert.equal(env.calls[0].item.root_id, 'r1');
  assert.equal(row1.hidden, false);
  assert.equal(row1.hasAttribute('data-popped-out'), true);
  assert.equal(env.fy.frame.name.text, 'For you · 2');
  const raise = row1.querySelector('.for-you-popped-out');
  assert.equal(raise.textContent, 'popped out');
  await raise.onclick();
  assert.deepEqual(env.calls.map(call => call.kind), ['popOut', 'raise']);
  assert.equal(env.calls[1].item, env.calls[0].item);

  raise.focus();
  env.setAnswer({ count: 2, next_cursor: null, items: [{ ...items[0], title: 'Revised dossier title' }, items[1]] });
  await env.fy.load();
  const redrawn = env.fy.rows.get('r1').element;
  assert.notEqual(redrawn, row1);
  assert.equal(env.doc.activeElement, redrawn.querySelector('.for-you-popped-out'));

  // Bringing the window back unanswered restores the row and count.
  env.popped.delete('m1');
  env.fy.syncPoppedOut();
  assert.equal(redrawn.hidden, false, 'unanswered row returns when its message window closes');
  assert.equal(redrawn.hasAttribute('data-popped-out'), false);
  assert.equal(env.fy.frame.name.text, 'For you · 2');
  env.fy.dispose();
});

test('an earlier For you response cannot restore a locally dismissed row', async () => {
  const items = sampleItems();
  const env = makeEnv(items);
  try {
    await env.fy.load();
    const response = Promise.withResolvers();
    env.setRead(() => response.promise);
    const prior = env.fy.load();
    const pendingTimers = new Set(env.timers.keys());
    await env.fy.rows.get('r2').element.querySelector('.for-you-dismiss').onclick();
    await new Promise(resolve => setImmediate(resolve));
    for (let phase = 0; phase < 2; phase++) {
      const [id, timer] = [...env.timers].find(([key, value]) => !pendingTimers.has(key) && value.ms === 0);
      env.timers.delete(id);
      timer.fn();
    }
    assert.equal(env.fy.rows.has('r2'), false);

    response.resolve({ count: 2, next_cursor: null, items });
    await prior;
    assert.equal(env.fy.rows.has('r2'), false);
    assert.equal(env.fy.frame.name.text, 'For you · 1');

    env.setRead(async options => {
      assert.equal(options.dismissed.r2, 1);
      return { count: 2, next_cursor: null, items: [items[0], { ...items[1], cover_revision: 2 }] };
    });
    await env.fy.load();
    assert.equal(env.fy.rows.has('r2'), true);
    assert.equal(env.fy.frame.name.text, 'For you · 2');
  } finally { env.fy.dispose(); }
});

test('raising a popped-out wait respects the sheet close guard', async () => {
  const env = makeEnv(sampleItems());
  try {
    env.popped.add('m1');
    await env.fy.load();
    const raise = env.fy.rows.get('r1').poppedOut;
    const sheet = env.doc.createElement('dialog');
    sheet.open = true;
    env.fy.sheet = sheet;
    env.fy.closeSheet = async () => false;
    await raise.onclick();
    assert.deepEqual(env.calls, []);
    assert.equal(sheet.open, true);

    env.fy.closeSheet = async () => {
      assert.deepEqual(env.calls, []);
      sheet.open = false;
      return true;
    };
    await raise.onclick();
    assert.equal(sheet.open, false);
    assert.deepEqual(env.calls.map(call => call.kind), ['raise']);
  } finally {
    env.fy.sheet = null;
    env.fy.dispose();
  }
});

test('the dossier name and footer share the Ask or dossier target and preserve modified clicks', async () => {
  const env = makeEnv(sampleItems());
  try {
    await env.fy.load();
    for (const [root, target] of [['r1', 'm1'], ['r2', 'r2']]) {
      const row = env.fy.rows.get(root).element;
      const title = row.querySelector('.agent-card-wait-dossier'), footer = row.querySelector('.for-you-dossier');
      assert.equal(title.href, footer.href);
      assert.ok(title.href.includes(target));
      await title.onclick({ currentTarget: title, ctrlKey: true, preventDefault: () => assert.fail('native link') });
      const event = { currentTarget: title, preventDefault() {} };
      await title.onclick(event);
      await footer.onclick({ ...event, currentTarget: footer });
      assert.deepEqual(env.calls.at(-1).target, env.calls.at(-2).target);
      assert.equal(env.calls.at(-1).target.land, root === 'r1' ? 'question' : 'dossier');
    }
    assert.equal(env.calls.length, 4);
  } finally { env.fy.dispose(); }
});

test('the sole popped-out row keeps For you open and counted', async () => {
  const env = makeEnv([sampleItems()[0]]);
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();
  assert.equal(env.fy.frame.panel.hidden, false);
  assert.equal(env.fy.empty.hidden, true);

  const row1 = env.fy.rows.get('r1').element;
  row1.querySelector('.for-you-pop').onclick();
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(env.fy.frame.panel.hidden, false);
  assert.equal(env.fy.frame.state.folded, false);
  assert.equal(row1.hasAttribute('data-popped-out'), true);
  assert.equal(env.fy.frame.name.text, 'For you · 1');

  env.popped.delete('m1');
  env.fy.syncPoppedOut();
  assert.equal(env.fy.frame.panel.hidden, false, 'window reappears when the unanswered wait is brought back');
  assert.equal(env.fy.frame.state.folded, false);
  assert.equal(row1.hidden, false);
  assert.equal(env.fy.frame.name.text, 'For you · 1');
  env.fy.dispose();
});

test('dragging a row header inside For you does nothing, while dragging it outside pops out at the drop point', async () => {
  const env = makeEnv(sampleItems());
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();
  env.fy.frame.panel.getBoundingClientRect = () => ({ left: 916, top: 500, right: 1260, bottom: 860, width: 344, height: 360 });
  const row2 = env.fy.rows.get('r2').element;
  row2.getBoundingClientRect = () => ({ left: 924, top: 640, right: 1252, bottom: 740, width: 328, height: 100 });
  const meta = row2.querySelector('.agent-card-wait-meta');

  // Drag ending inside the For you panel does nothing.
  dispatch(meta, 'pointerdown', { clientX: 980, clientY: 652 });
  dispatch(env.doc, 'pointermove', { clientX: 960, clientY: 670 });
  assert.ok(env.layer.querySelector('.for-you-drag-ghost'), 'creates drag ghost after >6px movement');
  assert.equal(env.layer.querySelector('.for-you-drag-ghost').hasAttribute('data-out'), false);
  dispatch(env.doc, 'pointerup', { clientX: 960, clientY: 670 });
  assert.equal(env.layer.querySelector('.for-you-drag-ghost'), null, 'removes ghost on release');
  assert.equal(env.calls.length, 0, 'release inside For you triggers no pop-out');

  // Drag ending outside the For you panel calls popOut with the drop coordinates.
  dispatch(meta, 'pointerdown', { clientX: 980, clientY: 652 });
  dispatch(env.doc, 'pointermove', { clientX: 540, clientY: 680 });
  const ghost = env.layer.querySelector('.for-you-drag-ghost');
  assert.ok(ghost?.hasAttribute('data-out'), 'marks ghost data-out once outside For you');
  dispatch(env.doc, 'pointerup', { clientX: 540, clientY: 680 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(env.layer.querySelector('.for-you-drag-ghost'), null);
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].item.root_id, 'r2');
  assert.deepEqual(env.calls[0].detail.point, { x: 540, y: 680, grabX: 56, grabY: 12 });
  env.fy.dispose();
});

test('MessageWindows.beside places For you pop-outs beside the For you panel and at least 12px above the composer, shifting left when needed', () => {
  const host = {
    list: { getBoundingClientRect: () => ({ left: 264, right: 980, top: 80, bottom: 800 }) },
    win: { innerWidth: 1280, innerHeight: 880 },
    windows: new Map(),
  };
  const placed = MessageWindows.prototype.beside.call(
    host,
    { top: 560 },
    { width: 400, height: 220 },
    {},
    { left: 916, right: 1260, top: 500, bottom: 860 },
    { left: 315, right: 940, top: 468, height: 140 }
  );
  assert.equal(placed.x, 504, 'places 400px window 12px to the left of For you (916 - 400 - 12)');
  assert.equal(placed.y, 236, 'lifts window so bottom edge sits 12px above composer top (468 - 220 - 12)');

  // When there is no vertical room above the composer, shifts left of the composer first if room exists.
  const shifted = MessageWindows.prototype.beside.call(
    host,
    { top: 300 },
    { width: 320, height: 260 },
    {},
    { left: 916, right: 1260, top: 500, bottom: 860 },
    { left: 480, right: 900, top: 200, height: 140 }
  );
  assert.equal(shifted.x, 148, 'shifts 12px left of the composer (480 - 320 - 12) when vertical room above composer is insufficient');
});

test('explicit Close For you stays closed across feed pop-out/return and settling never says Nothing needs you while a wait is popped out', async () => {
  const env = makeEnv([
    sampleItems()[0],
    {
      root_id: 'r3', topic_id: 't1', topic_title: 'Here', workspace_id: 'w1', outcome_color: 'blue',
      title: 'Second same-topic wait', cover_revision: 1,
      wait: { kind: 'ask', message_id: 'm3', ask_id: 'm3', revision: 1, author_id: 'agent-b', sent_ms: 950,
        text: 'Keep second?', options: ['Keep', 'Drop'], default: 'Keep' },
    },
  ]);
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();

  // Pop out r1, then settle r3: header byline must not claim Nothing needs you while r1 is popped out.
  env.popped.add('m1');
  env.fy.syncPoppedOut();
  await env.fy.settle(env.fy.rows.get('r3'), 'Keep');
  assert.notEqual(env.fy.frame.byline.textContent, ' — Nothing needs you');
  assert.equal(env.fy.empty.hidden, true);

  // Now with only r1 remaining and unpopped, explicitly close For you, then pop/return r1 from the feed: For you stays closed.
  env.fy.rows.delete('r3');
  env.setAnswer({ count: 1, next_cursor: null, items: [sampleItems()[0]] });
  env.popped.delete('m1');
  await env.fy.load();
  assert.equal(env.fy.frame.panel.hidden, false);
  await env.fy.close();
  assert.equal(env.fy.frame.panel.hidden, true);

  env.popped.add('m1');
  env.fy.syncPoppedOut();
  assert.equal(env.fy.frame.panel.hidden, true);
  env.popped.delete('m1');
  env.fy.syncPoppedOut();
  assert.equal(env.fy.frame.panel.hidden, true, 'explicitly closed For you does not reopen on unchanged feed Bring back');
  env.fy.closed = null;
  env.fy.paint();
  const second = { ...sampleItems()[1], topic_id: 't1' };
  env.setAnswer({ count: 2, next_cursor: null, items: [sampleItems()[0], second] });
  await env.fy.load();
  env.popped.add('m1');
  env.fy.syncPoppedOut();
  await env.fy.close();
  env.popped.delete('m1');
  env.fy.syncPoppedOut();
  assert.equal(env.fy.frame.panel.hidden, true, 'closing while a row is peeled remembers that row too');
  env.fy.dispose();
});

test('closing a popped-out window after a confirmed answer while the for_you view read is held keeps the row hidden and the count down, while unconfirmed answers return immediately', async () => {
  const env = makeEnv(sampleItems());
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();
  const row1 = env.fy.rows.get('r1').element;

  // Peel r1 (m1). It stays counted until the answer commits.
  row1.querySelector('.for-you-pop').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(row1.hidden, false);
  assert.equal(env.fy.frame.name.text, 'For you · 2');

  // A pending choice stays hidden across windows until a refusal or unknown outcome.
  const sending = startAnswerFeedback(env.doc, 'm1', 'tony', 1, 0);
  env.popped.delete('m1');
  env.fy.syncPoppedOut();
  assert.equal(row1.hidden, true, 'the in-flight choice stays hidden when the window closes early');
  assert.equal(env.fy.frame.name.text, 'For you · 1');
  finishAnswerFeedback(sending, 'refused', null, 'Refused');
  env.fy.syncPoppedOut();
  assert.equal(row1.hidden, false);
  assert.equal(env.fy.frame.name.text, 'For you · 2');
  finishAnswerFeedback(sending, 'clear');

  // Peel r1 again, hold the next for_you read, confirm the choice, and close the window while the read is pending.
  env.popped.add('m1');
  env.fy.syncPoppedOut();
  assert.equal(row1.hidden, false);
  assert.equal(env.fy.frame.name.text, 'For you · 2');

  let releaseRead;
  const heldRead = new Promise(resolve => { releaseRead = resolve; });
  env.setRead(() => heldRead);
  const loadPending = env.fy.load();

  const confirmed = startAnswerFeedback(env.doc, 'm1', 'tony', 1, 0);
  finishAnswerFeedback(confirmed, 'saved', 'reply-m1');
  env.fy.syncPoppedOut();
  assert.equal(env.fy.frame.name.text, 'For you · 1', 'count is not double-decremented while still popped out');

  // Close the window while the for_you read is still pending: row stays hidden and count stays at 1.
  env.popped.delete('m1');
  env.fy.syncPoppedOut();
  assert.equal(row1.hidden, true, 'confirmed answer stays out of For you on window close while read is pending');
  assert.equal(env.fy.frame.name.text, 'For you · 1', 'count stays at 1 while read is pending');

  // Even after acts clears answerFeedback into feed state while for_you is still held, isAnswered keeps it out.
  env.answered.add('m1');
  finishAnswerFeedback(confirmed, 'clear');
  env.fy.syncPoppedOut();
  assert.equal(row1.hidden, true, 'confirmed answer stays out after acts clears feedback while for_you is still held');
  assert.equal(env.fy.frame.name.text, 'For you · 1');

  // Release the held for_you read: count remains 1 and r1 is removed cleanly.
  releaseRead({ count: 1, next_cursor: null, items: [sampleItems()[1]] });
  await loadPending;
  assert.equal(env.fy.rows.has('r1'), false);
  assert.equal(env.fy.frame.name.text, 'For you · 1');
  env.fy.dispose();
});

test('committed thumb with answered:true keeps a popped-out Ask out of For you while for_you is pending, and clears on undo or a newer wait', async () => {
  const items = [
    { ...sampleItems()[0], wait: { ...sampleItems()[0].wait, stale_generation: 0 } },
    {
      root_id: 'r-go', topic_id: 't1', topic_title: 'Here', workspace_id: 'w1', outcome_color: 'blue',
      title: 'Go-ahead wait', cover_revision: 1,
      wait: { kind: 'ask', message_id: 'm-go', ask_id: 'm-go', revision: 1, author_id: 'agent-a', sent_ms: 990,
        text: 'Proceed?', go_ahead: true, answer_revision: 0 },
    },
  ];
  const env = makeEnv(items);
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();
  const row1 = env.fy.rows.get('r1').element;
  const rowGo = env.fy.rows.get('r-go').element;

  // A plain thumb on a go-ahead Ask (answered: false) does not answer the wait: closing returns it immediately.
  env.popped.add('m-go');
  env.fy.syncPoppedOut();
  assert.equal(env.fy.frame.name.text, 'For you · 2');
  env.fy.noteThumb({ message_id: 'm-go', thumbed: true, thumb_revision: 1, answered: false, settled: true }, 1);
  env.popped.delete('m-go');
  env.fy.syncPoppedOut();
  assert.equal(rowGo.hidden, false, 'non-answering thumb on a go-ahead Ask returns when window closes');
  assert.equal(env.fy.frame.name.text, 'For you · 2');

  // Peel r1 (m1), hold for_you read, commit thumb with answered: true, and close the window before read completes.
  env.popped.add('m1');
  env.fy.syncPoppedOut();
  assert.equal(env.fy.frame.name.text, 'For you · 2');

  env.fy.noteThumb({ message_id: 'm1', thumbed: true, thumb_revision: 1, answered: true, settled: true }, 1);
  assert.equal(env.fy.frame.name.text, 'For you · 1', 'no double decrement while still popped out');

  env.popped.delete('m1');
  env.fy.syncPoppedOut();
  assert.equal(row1.hidden, true, 'confirmed answering thumb keeps row hidden on close while for_you read is pending');
  assert.equal(env.fy.frame.name.text, 'For you · 1');

  // The feed still carries the older thumb answer while the receipt takes it back.
  env.cachedThumb.add('m1');
  env.fy.noteThumb({ message_id: 'm1', thumbed: false, thumb_revision: 2, answered: false, settled: false }, 1);
  assert.equal(row1.hidden, false, 'undoing the thumb restores the Ask immediately');
  assert.equal(env.fy.frame.name.text, 'For you · 2');
  env.cachedThumb.clear();

  // Re-thumb with answered: true while a pre-thumb read is already in flight, then verify a newer wait revision clears suppression immediately.
  let releaseRead;
  env.setRead(() => new Promise(resolve => { releaseRead = resolve; }));
  const preThumbLoad = env.fy.load();
  env.fy.noteThumb({ message_id: 'm1', thumbed: true, thumb_revision: 3, answered: true, settled: true }, 1);
  assert.equal(row1.hidden, true);
  assert.equal(env.fy.frame.name.text, 'For you · 1');

  const editedWait = { ...items[0], cover_revision: 2, wait: { ...items[0].wait, revision: 2, text: 'Edited question?' } };
  releaseRead({ count: 2, next_cursor: null, items: [editedWait, items[1]] });
  await preThumbLoad;
  assert.equal(env.fy.rows.get('r1').element.hidden, false, 'newer wait revision clears prior thumb suppression');
  assert.equal(env.fy.frame.name.text, 'For you · 2');
  assert.equal(env.fy.thumbAnswers.has('m1'), false);
  env.fy.dispose();
});

test('a thumb between two For you pages keeps 81 waits until the queued refresh replaces the list', async t => {
  for (const openAll of [true, false]) {
    await t.test(openAll ? 'all pages open' : 'Show more queued during refresh', async () => {
      const template = sampleItems()[0];
      const items = Array.from({ length: 82 }, (_, index) => {
        const id = 'wait-' + index;
        return { ...template, root_id: id, wait: { ...template.wait, message_id: id, ask_id: id, sent_ms: 1000 - index } };
      });
      const first = items[0].root_id;
      const env = makeEnv(items);
      const { fy } = env;
      const page = (rows, cursor) => {
        const start = cursor ? rows.findIndex(item => -item.wait.sent_ms === cursor[0]) + 1 : 0;
        const current = rows.slice(start, start + 6);
        return {
          count: rows.length,
          items: current,
          next_cursor: start + current.length < rows.length ? [-current.at(-1).wait.sent_ms, 0, 0] : null,
        };
      };
      env.setRead(async ({ cursor }) => page(items, cursor));
      try {
        await fy.load();
        const opened = openAll ? items.length : 12;
        while (fy.cursor && fy.rows.size < opened) await fy.load(fy.cursor, true);
        assert.deepEqual([...fy.rows.keys()], items.slice(0, opened).map(item => item.root_id));
        assert.equal(fy.frame.name.text, 'For you · 82');

        let holdSecondPage;
        const secondPageStarted = new Promise(resolve => { holdSecondPage = resolve; });
        let holdReplacement;
        const replacementStarted = new Promise(resolve => { holdReplacement = resolve; });
        const remaining = items.slice(1);
        let firstPageReads = 0;
        env.setRead(({ cursor }, _signal, foreground) => {
          if (foreground) return page(remaining, cursor);
          if (!cursor && ++firstPageReads === 1) return page(items);
          if (!cursor) return new Promise(resolve => holdReplacement(() => resolve(page(remaining))));
          if (firstPageReads === 1 && cursor[0] === -items[5].wait.sent_ms) {
            return new Promise(resolve => holdSecondPage(() => resolve(page(remaining, cursor))));
          }
          return page(remaining, cursor);
        });

        const counts = [];
        const paint = fy.paint.bind(fy);
        fy.paint = (...args) => {
          paint(...args);
          counts.push(fy.frame.name.text);
        };
        fy.refreshPending = true;
        const work = fy.reload();
        const releaseSecondPage = await secondPageStarted;
        fy.noteThumb({ message_id: first, thumbed: true, thumb_revision: 1, answered: true, settled: true }, 1);
        assert.equal(fy.rows.get(first).element.hidden, true);
        assert.equal(fy.frame.name.text, 'For you · 81');

        const replacementTimer = env.timers.get(fy.refreshTimer);
        assert.equal(replacementTimer.ms, 0);
        env.timers.delete(fy.refreshTimer);
        replacementTimer.fn();
        const showMore = openAll ? null : fy.moreRows.onclick();
        releaseSecondPage();
        const releaseReplacement = await replacementStarted;
        const headingWhileWaiting = fy.frame.name.text;
        const loadedWhileWaiting = fy.rows.size;
        releaseReplacement();
        await work;
        await showMore;

        assert.equal(headingWhileWaiting, 'For you · 81', 'an obsolete page cannot double-subtract the answered wait');
        assert.deepEqual(counts, Array(openAll ? 2 : 3).fill('For you · 81'));
        const expectedRows = openAll ? remaining : remaining.slice(0, 18);
        assert.deepEqual([...fy.rows.keys()], expectedRows.map(item => item.root_id));
        assert.equal(loadedWhileWaiting, openAll ? 82 : 18, 'a queued Show more extends the list while refresh waits');
        assert.equal(fy.cursor === null, openAll);
        assert.equal(fy.allPagesOpen, openAll);
      } finally {
        fy.dispose();
      }
    });
  }
});

test('an answered cross-topic scheduled Ask leaves the count while its draft stays mounted', async () => {
  const [manual, remote] = sampleItems();
  const scheduled = { ...remote, wait: { ...manual.wait, ask_id: 'review', message_id: 'review',
    scheduled: { kind: 'action', source_title: 'Post the watch list', what_ran: 'Cover action',
      source_target: { topic_id: 't2', root_id: 'r2', action_id: 'post' },
      changes_target: { topic_id: 't2', root_id: 'r2', action_id: 'post' } } } };
  const { fy, doc, setAnswer } = makeEnv([manual, scheduled]);
  try {
    await fy.load();
    const { element, actions, status } = fy.rows.get('r2');
    const editor = doc.createElement('textarea');
    editor.className = 'card-reply-composer';
    editor.value = 'Keep this reply';
    element.append(editor);
    assert.equal(fy.schedules.toggle.textContent, 'From schedules · 1');
    setAnswer({ count: 1, items: [manual], scheduled_count: 0, next_cursor: null });
    await fy.load();
    assert.equal(fy.schedules.toggle.textContent, 'From schedules · 0');
    assert.equal(fy.count, 1);
    assert.equal(element.hidden, false);
    assert.equal(actions.inert, true);
    assert.equal(status.textContent, 'Close this reply to update the wait.');
    fy.schedules.toggle.onclick();
    assert.equal(element.hidden, true);
    fy.schedules.toggle.onclick();
    assert.equal(element.hidden, false);
    assert.equal(fy.rows.get('r2').element.querySelector('.card-reply-composer'), editor);
    assert.equal(editor.value, 'Keep this reply');

    // The draft still owns its row while a revision or a manual successor
    // takes the same dossier slot, including during a paged refresh.
    const revised = { ...scheduled, wait: { ...scheduled.wait, revision: 2 } };
    setAnswer({ count: 3, items: [manual, revised], scheduled_count: 2, next_cursor: [500, 0, 1] });
    await fy.load();
    assert.equal(fy.schedules.toggle.textContent, 'From schedules · 2');
    setAnswer({ count: 2, items: [manual, revised], scheduled_count: 1, next_cursor: null });
    await fy.load();
    assert.equal(fy.schedules.toggle.textContent, 'From schedules · 1');
    setAnswer({ count: 2, items: [manual, remote], scheduled_count: 0, next_cursor: null });
    await fy.load();
    assert.equal(fy.schedules.toggle.textContent, 'From schedules · 0');
    assert.equal(fy.rows.get('r2').element, element);
    editor.remove();
    setAnswer({ count: 1, items: [manual], scheduled_count: 0, next_cursor: null });
    await fy.load();
    assert.equal(fy.rows.has('r2'), false);
    assert.equal(fy.list.contains(fy.schedules.heading), false);
  } finally { fy.dispose(); }
});

test('peeling the last wait leaves an open draft for an answered wait visible', async () => {
  const [first, other] = sampleItems();
  const second = { ...other, topic_id: first.topic_id };
  const env = makeEnv([first, second]);
  try {
    await env.fy.load();
    const { element } = env.fy.rows.get(first.root_id);
    const editor = env.doc.createElement('div');
    editor.className = 'card-reply-composer';
    element.append(editor);
    env.answered.add(first.wait.ask_id);
    env.setAnswer({ count: 1, next_cursor: null, items: [second] });
    await env.fy.load();
    assert.equal(element.hidden, false);
    env.popped.add(second.wait.message_id);
    env.fy.syncPoppedOut();
    assert.equal(env.fy.frame.panel.hidden, false);
    assert.equal(element.hidden, false);
  } finally {
    env.fy.dispose();
  }
});

test('undoing a thumb preserves a confirmed written answer while For you is held', async () => {
  const items = sampleItems();
  const env = makeEnv(items);
  await env.fy.load();
  const row = env.fy.rows.get('r1').element;
  env.popped.add('m1');
  let releaseRead;
  env.setRead(() => new Promise(resolve => { releaseRead = resolve; }));
  const pending = env.fy.load();
  env.fy.noteThumb({ message_id: 'm1', thumbed: true, thumb_revision: 1, answered: true }, 1);
  env.cachedThumb.add('m1');
  env.answered.add('m1');
  env.fy.noteThumb({ message_id: 'm1', thumbed: false, thumb_revision: 2, answered: false }, 1);
  env.popped.delete('m1');
  env.fy.syncPoppedOut();
  assert.equal(row.hidden, true, 'the written answer keeps the returned row out while the list read is held');
  assert.equal(env.fy.frame.name.text, 'For you · 1');
  releaseRead({ count: 1, next_cursor: null, items: [items[1]] });
  await pending;
  assert.equal(env.fy.rows.has('r1'), false);
  env.fy.dispose();
});

test('a refreshed list can restore the wait after Undo even when the topic still shows the old thumb answer', async () => {
  const items = sampleItems();
  const env = makeEnv(items);
  await env.fy.load();
  env.popped.add('m1');
  env.fy.noteThumb({ message_id: 'm1', thumbed: true, thumb_revision: 1, answered: true }, 1);
  env.cachedThumb.add('m1');
  env.setAnswer({ count: 1, next_cursor: null, items: [items[1]] });
  await env.fy.load();
  assert.equal(env.fy.thumbAnswers.has('m1'), false);

  env.fy.noteThumb({ message_id: 'm1', thumbed: false, thumb_revision: 2, answered: false }, 1);
  env.popped.delete('m1');
  env.setAnswer({ count: 2, next_cursor: null, items });
  await env.fy.load();
  assert.equal(env.fy.rows.get('r1').element.hidden, false);
  assert.equal(env.fy.frame.name.text, 'For you · 2');
  env.fy.dispose();
});

test('the open dossier keeps its waiting row and count across a list refresh', async () => {
  const items = sampleItems();
  const env = makeEnv(items);
  await env.fy.load();
  const row = env.fy.rows.get('r1').element;
  env.fy.setCurrent('r1');
  assert.equal(row.hidden, false);
  assert.equal(row.hasAttribute('data-open-now'), true);
  assert.equal(env.fy.frame.name.text, 'For you · 2');
  assert.equal(Object.hasOwn(env.fy.readArgs(null), 'exclude_root'), false);
  await env.fy.load();
  assert.equal(env.fy.rows.get('r1').element, row);
  assert.equal(env.fy.frame.name.text, 'For you · 2');
  env.fy.setCurrent('r3');
  assert.equal(row.hasAttribute('data-open-now'), false);
  env.fy.dispose();
});

test('a read issued after Undo can confirm that an unclassified reply left the wait open', async () => {
  const items = sampleItems();
  const env = makeEnv(items);
  await env.fy.load();
  env.popped.add('m1');
  env.fy.noteThumb({ message_id: 'm1', thumbed: true, thumb_revision: 1, answered: true }, 1);
  env.unclassified.add('m1');
  env.fy.noteThumb({ message_id: 'm1', thumbed: false, thumb_revision: 2, answered: false }, 1);
  env.popped.delete('m1');
  env.fy.syncPoppedOut();
  assert.equal(env.fy.rows.get('r1').element.hidden, true);
  assert.equal(env.fy.frame.name.text, 'For you · 1');

  await env.fy.load();
  assert.equal(env.fy.rows.get('r1').element.hidden, false, 'the fresh list can confirm the Ask still waits');
  assert.equal(env.fy.frame.name.text, 'For you · 2');
  env.fy.dispose();
});

test('For you corner and Escape follow title folds and dismiss only the folded bar', async () => {
  const { fy } = makeEnv(sampleItems());
  try {
    await fy.load();
    const { panel, state, title, closeButton } = fy.frame;
    const check = folded => {
      assert.equal(state.folded, folded);
      assert.equal(title.getAttribute('aria-expanded'), String(!folded));
      assert.equal(closeButton.getAttribute('aria-label'), folded ? 'Close window' : 'Minimize');
      assert.equal(closeButton.textContent, folded ? '✕' : '−');
      assert.equal(panel.hidden, false);
    };
    check(true);
    dispatch(title, 'click');
    check(false);
    closeButton.onclick();
    check(true);
    dispatch(title, 'click');
    check(false);
    const event = dispatch(title, 'keydown', { key: 'Escape' });
    assert.equal(event.defaultPrevented, true);
    check(true);
    await closeButton.onclick();
    assert.equal(panel.hidden, true);
  } finally { fy.dispose(); }
});

test('an empty For you window folds once at 600 ms and stays open if deliberately reopened', async () => {
  const { fy, timers, setAnswer } = makeEnv(sampleItems().slice(0, 1));
  let now = 200;
  fy.now = () => now;
  try {
    await fy.load();
    const { panel, state, title, closeButton } = fy.frame;
    dispatch(title, 'click');
    await fy.settle(fy.rows.get('r1'), '', 'chip');
    const timer = fy.emptyTimer;
    assert.equal(timers.get(timer).ms, 600);
    now += 100;
    fy.paint();
    assert.equal(fy.emptyTimer, timer);
    now += 500;
    timers.get(timer).fn();
    assert.equal(state.folded, true);
    assert.equal(panel.hidden, false);
    assert.equal(closeButton.getAttribute('aria-label'), 'Close window');
    assert.equal(fy.frame.byline.textContent, ' — Nothing needs you');
    dispatch(title, 'click');
    setAnswer({ count: 0, items: [], next_cursor: null });
    await fy.load();
    assert.equal(fy.emptyTimer, null);
    assert.equal(state.folded, false);
  } finally { fy.dispose(); }
});

test('draining a desktop outcome folds with just the nonzero counts, then manual reopen stays open', async () => {
  const { fy, timers, setAnswer } = makeEnv(sampleItems());
  fy.workspace = 'w1';
  fy.now = () => 0;
  try {
    await fy.load();
    const { title, state, byline } = fy.frame;
    dispatch(title, 'click');
    const empty = { count: 0, items: [], next_cursor: null, elsewhere: 9, elsewhere_deadlines: 1 };
    setAnswer(empty);
    await fy.load();
    const fold = timers.get(fy.emptyTimer);
    assert.equal(fold?.ms, 600);
    fold.fn();
    assert.equal(state.folded, true);
    assert.deepEqual(byline.children.map(part => part.textContent), [' — Nothing here ·', ' 9 elsewhere ·', ' 1 deadline']);
    setAnswer({ ...empty, elsewhere: 0, elsewhere_releases: 1, elsewhere_deadlines: 2 });
    await fy.load();
    assert.deepEqual(byline.children.map(part => part.textContent), [' — Nothing here ·', ' 1 release ·', ' 2 deadlines']);
    dispatch(title, 'click');
    await fy.load();
    assert.equal(fy.emptyTimer, null);
    assert.equal(state.folded, false);
    assert.equal(fy.outcomeScopeButton.hidden, false);
  } finally { fy.dispose(); }
});

test('a folded topic shows elsewhere counts only after the whole outcome reads empty', async () => {
  const { fy, doc, setAnswer, timers } = makeEnv(sampleItems().slice(0, 1));
  fy.workspace = 'w1';
  fy.now = () => 0;
  try {
    fy.setTopic('t1', 'Here', 1);
    await fy.load();
    assert.equal(fy.openTopic(doc.createElement('button')), true);
    timers.get(fy.refreshTimer).fn();
    await fy.reload();
    const empty = { count: 0, items: [], next_cursor: null, elsewhere_releases: 1 };
    setAnswer(empty);
    await fy.load();
    const fold = timers.get(fy.emptyTimer);
    assert.equal(fold?.ms, 600);
    fold.fn();
    const { byline, state } = fy.frame;
    assert.equal(state.folded, true);
    assert.equal(byline.children.map(part => part.textContent).join(''), ' — Nothing here · 1 release');
    // The topic still has zero waits, but another topic in this outcome has one.
    setAnswer({ ...empty, count: 1, items: sampleItems().slice(1) });
    await fy.load();
    assert.equal(byline.classList.contains('for-you-empty-byline'), false);
    // A page of notices can have zero counted waits and a continuation.
    setAnswer({ ...empty, next_cursor: [100, 0, 1] });
    await fy.load();
    assert.equal(byline.classList.contains('for-you-empty-byline'), false);
  } finally { fy.dispose(); }
});

test('returning to an empty outcome arms a fresh fold that new rows can cancel', async () => {
  const { fy, timers, setAnswer } = makeEnv([]);
  fy.workspace = 'w1';
  fy.now = () => 0;
  const empty = { count: 0, items: [], next_cursor: null, elsewhere_releases: 2 };
  const switchTo = async answer => {
    setAnswer(answer);
    fy.changeOutcomeScope();
    timers.get(fy.refreshTimer).fn();
    await fy.reload();
  };
  try {
    setAnswer(empty);
    await fy.load();
    dispatch(fy.frame.title, 'click');
    assert.equal(fy.emptyTimer, null);
    for (const cancel of [true, false]) {
      await switchTo({ count: 1, items: sampleItems().slice(1), next_cursor: null });
      await switchTo(empty);
      const id = fy.emptyTimer;
      assert.equal(timers.get(id)?.ms, 600);
      if (cancel) {
        setAnswer({ count: 1, items: sampleItems().slice(0, 1), next_cursor: null });
        await fy.load();
        assert.equal(timers.has(id), false);
        assert.equal(fy.frame.state.folded, false);
      } else {
        timers.get(id).fn();
        assert.equal(fy.frame.state.folded, true);
        assert.deepEqual(fy.frame.byline.children.map(part => part.textContent), [' — Nothing here ·', ' 2 releases']);
      }
    }
  } finally { fy.dispose(); }
});

test('an empty desktop outcome still waits for a complete successful read and Done confirmation', async () => {
  const { fy, timers, setAnswer } = makeEnv(sampleItems());
  fy.workspace = 'w1';
  fy.now = () => 0;
  try {
    await fy.load();
    dispatch(fy.frame.title, 'click');
    const done = fy.rows.get('r1');
    const empty = { count: 0, items: [], next_cursor: null, elsewhere: 3 };
    setAnswer({ ...empty, next_cursor: [1, 0, 1] });
    await fy.load();
    assert.equal(fy.emptyTimer, null, 'an unread page could still contain a wait');
    setAnswer({ count: 2, items: sampleItems(), next_cursor: null });
    await fy.load();
    setAnswer(empty);
    await fy.load();
    const fold = timers.get(fy.emptyTimer);
    assert.equal(fold?.ms, 600);
    for (const flag of ['readFailed', 'readingList', 'refreshPending', 'wantsMore', 'wantsCheckingMore']) {
      fy[flag] = true;
      assert.equal(fy.canMinimizeEmpty(), false, flag);
      fy[flag] = false;
    }
    done.donePosition = 0;
    fy.rows.set('r1', done);
    fold.fn();
    assert.equal(fy.frame.state.folded, false, 'Done is still visible');
    fy.rows.delete('r1');
    fy.paint();
    assert.equal(timers.get(fy.emptyTimer)?.ms, 600);
  } finally { fy.dispose(); }
});

test('new asks, reply drafts, refreshes, close and dispose interrupt a pending For you fold', async () => {
  for (const interrupt of ['arrival', 'draft', 'refresh', 'close', 'dispose']) {
    const { fy, timers, setAnswer, doc } = makeEnv(sampleItems().slice(0, 1));
    fy.now = () => 0;
    try {
      await fy.load();
      dispatch(fy.frame.title, 'click');
      setAnswer({ count: 0, items: [], next_cursor: null });
      await fy.load();
      const timer = fy.emptyTimer;
      assert.equal(timers.get(timer)?.ms, 600, interrupt);
      if (interrupt === 'arrival') {
        setAnswer({ count: 1, items: sampleItems().slice(1), next_cursor: null });
        await fy.load();
      } else if (interrupt === 'draft') {
        const composer = doc.createElement('div');
        composer.className = 'card-reply-composer';
        fy.frame.body.append(composer);
        fy.replyChanged();
      } else if (interrupt === 'refresh') fy.refresh();
      else if (interrupt === 'close') await fy.close();
      else fy.dispose();
      assert.equal(timers.has(timer), false, interrupt);
      assert.equal(fy.frame.state.folded, false, interrupt);
    } finally { if (interrupt !== 'dispose') fy.dispose(); }
  }
});

test('a new ask in the settling dossier also cancels the fold while its saved mark is visible', async () => {
  const [item] = sampleItems();
  const { fy, setAnswer, timers } = makeEnv([item]);
  try {
    await fy.load();
    dispatch(fy.frame.title, 'click');
    await fy.settle(fy.rows.get('r1'), '', 'chip');
    const timer = fy.emptyTimer;
    assert.ok(timers.has(timer));
    const next = { ...item, wait: { ...item.wait, ask_id: 'second', message_id: 'second' } };
    setAnswer({ count: 1, items: [next], next_cursor: null });
    await fy.load();
    assert.equal(timers.has(timer), false);
    assert.equal(fy.emptyTimer, null);
    assert.equal(fy.frame.state.folded, false);
  } finally { fy.dispose(); }
});

test('ending an active draft after another surface answers cannot restart the empty timer', async () => {
  const { fy, doc, answered, setAnswer } = makeEnv(sampleItems().slice(0, 1));
  fy.workspace = 'w1';
  let now = 0;
  fy.now = () => now;
  try {
    await fy.load();
    dispatch(fy.frame.title, 'click');
    const composer = doc.createElement('div');
    composer.className = 'card-reply-composer';
    fy.rows.get('r1').element.append(composer);
    fy.replyChanged('m1');
    answered.add('m1');
    setAnswer({ count: 0, items: [], next_cursor: null, elsewhere: 3 });
    await fy.load();
    assert.equal(fy.rows.get('r1').superseded, true);
    assert.equal(fy.emptyTimer, null);
    now += 2000;
    composer.remove();
    fy.replyChanged();
    await fy.load();
    assert.equal(fy.emptyTimer, null);
    assert.equal(fy.frame.state.folded, false);
  } finally { fy.dispose(); }
});

test('1634 For you offers Snooze after Reply for a preview and never for an OK notice', async t => {
  const { configureAskChoices } = await import('../web/ask-choice-controls.mjs');
  t.after(() => configureAskChoices(null));
  const preview = sampleItems()[1];
  for (const human of [true, false]) {
    configureAskChoices(() => ({ human }));
    for (const kind of ['preview', 'page', 'release']) {
      const { fy } = makeEnv([{ ...preview, wait: { ...preview.wait, payload_kind: kind } }]);
      try {
        await fy.load();
        fy.frame.state.folded = false;
        fy.paint();
        const actions = fy.rows.get('r2').actions;
        const snooze = actions.querySelector('.ask-snooze');
        assert.equal(Boolean(snooze), human && kind !== 'release');
        assert.equal(actions.querySelector('.cover-accept').text, kind === 'release' ? 'OK' : '👍 Accept');
        if (snooze) assert.match(actions.text, /👍 AcceptReply…Snooze/);
      } finally { fy.dispose(); }
    }
  }
});

test('expanded outcomes keep empty copy and the folded breakdown of waits, releases and deadlines', async () => {
  const { fy, setAnswer } = makeEnv(sampleItems());
  fy.workspace = 'w1';
  fy.setOutcomes([{ id: 'w1', title: 'First' }, { id: 'w2', title: 'Second' }]);
  try {
    await fy.load();
    const { byline, state } = fy.frame;
    const empty = { count: 0, counts: { w1: 0, w2: 0 }, items: [], next_cursor: null };
    setAnswer(empty);
    await fy.load();
    assert.equal(state.folded, true);
    assert.equal(byline.textContent, ' — Nothing here needs you');
    setAnswer({ ...empty, elsewhere: 5, elsewhere_releases: 2, elsewhere_deadlines: 1 });
    await fy.load();
    assert.deepEqual(byline.children.map(part => part.textContent),
      [' — Nothing here ·', ' 5 elsewhere ·', ' 2 releases ·', ' 1 deadline']);
    setAnswer({ ...empty, elsewhere_deadlines: 2 });
    await fy.load();
    assert.deepEqual(byline.children.map(part => part.textContent), [' — Nothing here ·', ' 2 deadlines']);
  } finally { fy.dispose(); }
});

test('when the current topic accounts for its whole outcome, only the topic has a heading', async () => {
  const { fy, setAnswer } = makeEnv([]);
  fy.workspace = 'w1';
  fy.setTopic('t1', 'Here', 1);
  fy.setOutcomes([{ id: 'w1', title: 'First' }, { id: 'w2', title: 'Second' }]);
  const [one, two] = sampleItems();
  try {
    for (const next_cursor of [[90, 0, 1], null]) {
      setAnswer({ count: 2, counts: { w1: 1, w2: 1 }, items: [one, { ...two, workspace_id: 'w2' }], next_cursor });
      await fy.load();
      assert.deepEqual(fy.list.children.filter(el => el.classList.contains('for-you-group')).map(el => el.textContent),
        ['Here · 1', 'Second · 1']);
    }
    fy.everywhere = true;
    assert.equal(fy.outcomeScope([], 0).label, 'Show open outcomes ›');
  } finally { fy.dispose(); }
});

for (const path of ['Show', 'Show more', 'Show then live refresh']) {
  test(path + ' keeps a focused wait beyond the first six through refresh and a rail change', async () => {
    const { fy, setRead, doc } = makeEnv([]);
    const [topic, other] = sampleItems();
    const build = Array.from({ length: 6 }, (_, i) => ({ ...other, workspace_id: 'w2', root_id: 'build' + i }));
    const open = [{ id: 'w1', title: 'First' }, { id: 'w2', title: 'Build' }];
    const empty = { id: 'w3', title: 'No waits' };
    fy.workspace = 'w1';
    fy.setTopic('t1', 'Here', 1);
    fy.setOutcomes(open);
    const reads = [];
    let current = topic, edge = [-500, 0, -5];
    setRead(async args => {
      reads.push(args);
      const selected = args.workspace_ids ?? [args.workspace_id];
      const counts = { w1: current ? 1 : 0, w2: 6, w3: 0 };
      const count = selected.reduce((sum, id) => sum + counts[id], 0);
      const first = selected.includes('w2') && !args.cursor;
      return { counts, count, items: first ? build : current ? [current] : [],
        next_cursor: first && count > 6 ? edge : null };
    });
    try {
      await fy.load();
      fy.frame.state.folded = false;
      fy.paint();
      assert.equal(fy.rows.size, 6);
      if (path === 'Show more') await fy.load(fy.cursor);
      else {
        const show = fy.list.querySelector('.for-you-group-show');
        show.focus();
        await show.onclick();
      }
      assert.equal(fy.rows.size, 7);
      const row = fy.rows.get('r1');
      const link = row.element.querySelector('.for-you-dossier');
      if (path === 'Show more') link.focus();
      else assert.ok(doc.activeElement === link, 'Show skips the date heading and focuses the loaded wait');
      const retained = () => {
        assert.equal(fy.rows.get('r1')?.element === row.element, true, 'replaced the opened topic row');
        assert.equal(doc.activeElement === link && link.isConnected, true, 'lost row focus');
        assert.equal(fy.readRows.get('r1'), 't1');
        assert.equal(fy.rows.size, 7);
        assert.equal(fy.count, 7);
      };
      if (path === 'Show then live refresh') {
        await fy.load();
        retained();
      }
      for (const selection of [[...open, empty], open]) {
        edge = [-400, 0, -4];
        reads.length = 0;
        fy.setOutcomes(selection);
        assert.equal(fy.cursor, null);
        await fy.load();
        assert.equal(reads.length, 1);
        assert.ok(!reads[0].cursor);
        assert.deepEqual(fy.cursor, edge);
        retained();
      }
      current = { ...topic, title: 'Revised topic wait' };
      await fy.load();
      assert.equal(fy.rows.get('r1')?.item.title, current.title);
      assert.equal(fy.rows.size, 7);
      assert.deepEqual(fy.cursor, edge);
      current = null;
      await fy.load();
      assert.equal(fy.rows.has('r1'), false);
      assert.equal(fy.count, 6);
    } finally { fy.dispose(); }
  });
}

test('one Show more advances past retained pages, and a late group refresh cannot put back a folded outcome', async () => {
  const { fy, setRead } = makeEnv([]);
  const [one, two] = sampleItems();
  const build = { ...two, root_id: 'build', workspace_id: 'w2' };
  const last = { ...one, root_id: 'last' };
  const open = [{ id: 'w1', title: 'First' }, { id: 'w2', title: 'Build' }];
  const first = { count: 4, counts: { w1: 3, w2: 1 }, items: [one], next_cursor: [-300, 0, -3] };
  const second = { ...first, items: [build, two], next_cursor: [-200, 0, -2] };
  const third = { ...first, items: [last], next_cursor: null };
  fy.workspace = 'w1';
  fy.setOutcomes(open);
  setRead(async args => {
    return !args.cursor ? first : args.cursor[0] === -300 ? second : third;
  });
  try {
    await fy.load();
    await fy.load(fy.cursor);
    fy.setOutcomes([...open, { id: 'w3', title: 'Empty' }]);
    await fy.load();
    assert.deepEqual([...fy.rows.keys()], ['r1', 'build', 'r2']);
    await fy.load(fy.cursor);
    assert.deepEqual([...fy.rows.keys()], ['r1', 'build', 'r2', 'last']);
    assert.equal(fy.cursor, null);
    assert.equal(fy.pages, 3);

    fy.setOutcomes(open);
    await fy.load();
    const { promise: requested, resolve: started } = Promise.withResolvers();
    const { promise: delayed, resolve: release } = Promise.withResolvers();
    setRead(async args => {
      if (!args.cursor) return first;
      started(args);
      return delayed;
    });
    const pending = fy.load();
    const args = await requested;
    assert.deepEqual(args.workspace_ids, ['w1', 'w2']);
    assert.deepEqual(args.cursor, first.next_cursor);
    fy.setOutcomes([open[0]]);
    setRead(async () => ({ count: 3, items: [one, two, last], next_cursor: null }));
    await fy.load();
    release(second);
    await pending;
    assert.deepEqual([...fy.rows.keys()], ['r1', 'r2', 'last']);
    assert.equal(fy.count, 3);
    assert.equal(fy.cursor, null);
  } finally { fy.dispose(); }
});

for (const path of ['Show', 'Show more']) {
  for (const change of ['resolution', 'replacement before opening', 'resolution before notification',
    'newer arrival', 'replacement of an unseen wait']) {
    test(path + ' keeps the right wait when a rail refresh overlaps a ' + change, async () => {
      let notify;
      const { fy, doc, timers, setRead } = makeEnv([], { listen(fn) { notify = fn; } });
      const [a, b] = sampleItems();
      const build = Array.from({ length: 6 }, (_, i) => ({ ...a, workspace_id: 'build', root_id: 'build' + i }));
      const replacement = { ...a, root_id: 'new', title: 'New wait', wait: { ...a.wait, ask_id: 'added' } };
      const open = [{ id: 'w1', title: 'First' }, { id: 'build', title: 'Build' }];
      const reads = [];
      const unseen = change === 'replacement of an unseen wait';
      let current = [a, b], edge = [-500, 0, -5];
      fy.workspace = 'w1';
      fy.setOutcomes(open);
      setRead(async args => {
        reads.push(args);
        const tail = unseen && current.length === 2 ? [-100, 0, -1] : null;
        const total = current.length + Number(Boolean(tail));
        if (args.workspace_id === 'w1') return { count: total, items: current, next_cursor: tail };
        const counts = { w1: total, build: 6, empty: 0 };
        return { count: 6 + total, counts, items: args.cursor ? current : build,
          next_cursor: args.cursor ? tail : edge };
      });
      try {
        await fy.refreshNow();
        fy.frame.state.folded = false;
        fy.paint();
        if (path === 'Show') await fy.list.querySelector('.for-you-group-show').onclick();
        else await fy.load(fy.cursor);
        assert.equal(fy.rows.size, 8);
        const row = fy.rows.get(b.root_id);
        const link = row.element.querySelector('.for-you-dossier');
        link.focus();
        reads.length = 0;
        edge = [-350, 0, -3];
        const commit = () => notify({ kind: 'commit', contentChanged: true });
        if (change === 'replacement before opening') commit();
        fy.setOutcomes([...open, { id: 'empty', title: 'No waits' }]);
        current = change === 'replacement before opening' ? [replacement, b]
          : change === 'newer arrival' || unseen ? [replacement, a, b] : [b];
        if (change === 'resolution' || change === 'newer arrival' || unseen) commit();
        await timers.get(fy.refreshTimer).fn();
        const check = () => {
          assert.deepEqual([...fy.rows.keys()], [...build, ...current].map(item => item.root_id));
          assert.equal(fy.count, fy.rows.size);
          assert.equal(fy.rows.get(b.root_id)?.element === row.element, true);
          assert.ok(link.isConnected && doc.activeElement === link);
        };
        check();
        assert.equal(reads.length, 2);
        assert.deepEqual(reads[0].workspace_ids, ['build', 'empty', 'w1']);
        assert.ok(!reads[0].cursor);
        assert.equal(reads[1].workspace_id, 'w1');
        assert.deepEqual(reads[1].cursor, edge);
        await fy.load(fy.cursor);
        check();
        assert.equal(fy.cursor, null);
      } finally { fy.dispose(); }
    });
  }
}

for (const contentChanged of [false, true]) {
  test('a linked Tell leaves For you on another device’s read' + (contentChanged ? ' coalesced with a star' : ''), async () => {
    let notify;
    const item = { ...sampleItems()[0], wait: { kind: 'message', message_id: 'm1', revision: 1,
      author_id: 'agent-a', sent_ms: 1000, text: 'Read the update' } };
    const { fy, timers, setAnswer } = makeEnv([item], { listen(fn) { notify = fn; } });
    try {
      await fy.refreshNow();
      assert.equal(fy.count, 1);
      assert.ok(!fy.answerCount && !fy.hasActionNotices);
      notify({ kind: 'commit', contentChanged: true, readingChanged: false, forYouChanged: false });
      assert.equal(fy.refreshTimer, null, 'the star alone does not change the wait');
      setAnswer({ count: 0, next_cursor: null, items: [] });
      notify({ kind: 'commit', contentChanged, readingChanged: true, forYouChanged: false });
      assert.ok(timers.has(fy.refreshTimer), 'the read can settle the only wait');
      await timers.get(fy.refreshTimer).fn();
      assert.equal(fy.count, 0);
      assert.equal(fy.rows.size, 0);
    } finally {
      fy.dispose();
    }
  });
}

test('a read rechecks waits outside the selected outcome and leaves a known empty window alone', async () => {
  let notify;
  const { fy, timers, setAnswer } = makeEnv([], { listen(fn) { notify = fn; } });
  const read = () => notify({ kind: 'commit', contentChanged: false, readingChanged: true, forYouChanged: false });
  try {
    setAnswer({ count: 0, elsewhere: 1, next_cursor: null, items: [] });
    await fy.refreshNow();
    assert.equal(fy.elsewhere, 1);
    setAnswer({ count: 0, elsewhere: 0, next_cursor: null, items: [] });
    read();
    await timers.get(fy.refreshTimer).fn();
    assert.equal(fy.elsewhere, 0);
    read();
    assert.equal(fy.refreshTimer, null);
  } finally {
    fy.dispose();
  }
});

test('a stamped cold read absorbs unrelated commits and retries a failed read', async () => {
  let notify;
  const live = { forYouVersion: {}, listen(fn) { notify = fn; } };
  const { fy, timers, setRead } = makeEnv([], live);
  const answer = { items: [], count: 0, next_cursor: null };
  try {
    for (const success of [false, true]) {
      let finish;
      setRead(() => new Promise(resolve => { finish = resolve; }));
      const request = fy.refreshNow();
      for (let i = 0; i < 8; i++) notify({ kind: 'commit', contentChanged: true, forYouChanged: false });
      assert.equal(fy.refreshTimer, null);
      finish(success ? answer : {});
      await request;
      assert.equal(timers.has(fy.refreshTimer), !success);
    }
    assert.ok(fy.loaded);
    assert.ok(!fy.readFailed);
  } finally { fy.dispose(); }
});

test('a real change during a read keeps the first deadline and fetches the newest data once', async () => {
  let notify, finish, reads = 0;
  const live = { forYouVersion: {}, listen(fn) { notify = fn; } };
  const { fy, timers, setRead } = makeEnv([], live);
  const item = sampleItems()[0];
  const change = () => {
    live.forYouVersion = {};
    notify({ kind: 'commit', contentChanged: true, forYouChanged: true });
  };
  try {
    setRead(async () => ++reads === 1 ? new Promise(resolve => { finish = resolve; })
      : { items: [item], count: 1, next_cursor: null });
    const request = fy.refreshNow();
    change();
    const timer = fy.refreshTimer;
    assert.equal(timers.get(timer).ms, 180);
    for (let i = 0; i < 5; ++i) change();
    assert.equal(fy.refreshTimer, timer);
    const queued = timers.get(timer).fn();
    change();
    assert.equal(fy.refreshTimer, null);
    finish({ items: [], count: 0, next_cursor: null });
    await Promise.all([request, queued]);
    assert.equal(reads, 2);
    assert.equal(fy.count, 1);
    fy.refresh(0);
    change();
    assert.equal(timers.get(fy.refreshTimer).ms, 0, 'a live frame cannot delay a local change');
    await timers.get(fy.refreshTimer).fn();
    assert.equal(reads, 3);
  } finally { fy.dispose(); }
});

test('2042 painting the window twice never opens another page to fill a day', async () => {
  for (const shown of [1, 6]) for (const total of [20, 400]) {
    const { fy, setRead } = makeEnv([]);
    const calls = [], source = sampleItems()[1];
    const items = Array.from({ length: shown }, (_, i) => ({
      ...source, root_id: 'wait-' + i, wait: { ...source.wait, message_id: 'm-' + i, sent_ms: 1000 - i },
    }));
    setRead(async args => {
      calls.push(args);
      assert.equal(args.cursor, undefined, 'must not fetch older waits');
      return { items, count: total, next_cursor: [-100, 0, -1] };
    });
    try {
      for (let pass = 1; pass <= 2; pass++) {
        await fy.load();
        fy.frame.state.folded = false;
        fy.paint();
        assert.equal(calls.length, pass);
        assert.equal(fy.list.querySelectorAll('.for-you-list-row').length, shown);
        assert.equal(fy.list.querySelector('.dossier-calendar-count')?.textContent, String(shown));
      }
    } finally { fy.dispose(); }
  }
});
