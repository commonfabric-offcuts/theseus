import assert from 'node:assert/strict';
import test from 'node:test';
import { configureAskChoices, AskChoices } from '../web/ask-choice-controls.mjs';
import { startAnswerFeedback, finishAnswerFeedback } from '../web/answer-feedback.mjs';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BASE_NOW = 1_800_000_000_000;

function setupEnv(items, { reducedMotion = false, initialNow = BASE_NOW } = {}) {
  const doc = escapeDocument();
  doc.body.constructor.prototype.animate ??= () => ({ finished: Promise.resolve() });
  doc.visibilityState = 'visible';
  let now = initialNow;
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
      matches: query.includes('pointer: fine') || (reducedMotion && query.includes('reduce')),
      addEventListener() {},
      removeEventListener() {},
    }),
    setTimeout: (fn, ms) => {
      const id = timerId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout: id => { timers.delete(id); },
    requestAnimationFrame: fn => { fn(0); return 1; },
    cancelAnimationFrame() {},
  });

  const choices = new AskChoices({
    api: { command: async () => ({ status: 'committed' }), view: async () => ({}) },
    instanceId: 'inst-781',
    authority: () => ({ authority_id: 'a1', authority_epoch: 1 }),
  });
  configureAskChoices(() => choices);

  const layer = doc.createElement('div');
  layer.id = 'message-windows';
  layer.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1280, bottom: 880, width: 1280, height: 880 });
  doc.body.append(layer);

  const checkCalls = [];
  let checkImpl = async (askId, operation) => {
    checkCalls.push({ askId, operation });
    return true;
  };
  let keepReplyImpl = async () => true;
  let answer = { count: items.length, next_cursor: null, items };

  const fy = new ForYouWindow({
    layer,
    read: async () => answer,
    reader: 'tony',
    nameOf: id => ({ 'agent-a': 'Builder', 'agent-b': 'Designer', 'agent-c': 'Auditor' }[id] ?? id),
    colorOf: () => 'blue',
    current: () => true,
    now: () => now,
    boundary: () => ({ composerRight: 800, composerTop: 820, composerBottom: 860, observe: [], below: null }),
    navigate: () => {},
    accept: async () => true,
    acknowledge: async () => true,
    checkAsk: (askId, op) => checkImpl(askId, op),
    reply: async () => {},
    keepReply: item => keepReplyImpl(item),
    popOut: async () => true,
    changed: () => {},
    dismissed: new Map(),
    notice: error => { throw error; },
  });

  return {
    doc,
    win,
    layer,
    fy,
    timers,
    checkCalls,
    setNow: next => { now = next; },
    setAnswer: next => { answer = next; },
    setCheck: fn => { checkImpl = fn; },
    setKeepReply: fn => { keepReplyImpl = fn; },
    fireTimersWhere: predicate => {
      for (const [id, entry] of [...timers.entries()]) {
        if (predicate(entry)) {
          timers.delete(id);
          entry.fn();
        }
      }
    },
  };
}

function makeAsk(id, { sentMs, editedMs = undefined, author = 'agent-a', options = ['Approve', 'Hold'], goAhead = false } = {}) {
  return {
    root_id: `root-${id}`,
    topic_id: 't1',
    topic_title: 'Today',
    workspace_id: 'w1',
    outcome_color: 'blue',
    title: `Dossier ${id}`,
    cover_revision: 2,
    wait: {
      kind: goAhead ? 'go-ahead' : 'ask',
      message_id: id,
      ask_id: id,
      actor_id: 'tony',
      revision: editedMs ? 2 : 1,
      author_id: author,
      sent_ms: sentMs,
      ...(editedMs !== undefined ? { edited_ms: editedMs } : {}),
      text: `Question ${id}?`,
      ...(goAhead
        ? { go_ahead: true, go_ahead_changed: false, answer_revision: 0 }
        : { options, can_choose: options.length > 0, default: options[0] ?? null }),
    },
  };
}

test('781: Ask rows render <4h corner ✕, 4–24h outlined pill after Reply…, >=24h yellow pill after Reply…, use edited_ms for age, and keep plain ✕ on previews & message waits', async t => {
  const items = [
    makeAsk('ask-fresh', { sentMs: BASE_NOW - (4 * HOUR - 1) }),
    makeAsk('ask-6h', { sentMs: BASE_NOW - 4 * HOUR }),
    makeAsk('ask-2d', { sentMs: BASE_NOW - DAY, author: 'agent-b', options: [] }),
    makeAsk('ask-edited', { sentMs: BASE_NOW - 2 * DAY, editedMs: BASE_NOW - 10 * 60 * 1000 }),
    {
      root_id: 'root-preview', topic_id: 't1', topic_title: 'Today', workspace_id: 'w1', outcome_color: 'green',
      title: 'Day-old preview', cover_revision: 3,
      wait: { kind: 'preview', message_id: 'm-prev', author_id: 'agent-b', sent_ms: BASE_NOW - 2 * DAY, text: 'Review mock' },
    },
    {
      root_id: 'root-msg', topic_id: 't1', topic_title: 'Today', workspace_id: 'w1', outcome_color: 'violet',
      title: 'Day-old message wait', cover_revision: 4,
      wait: { kind: 'message', message_id: 'm-msg', author_id: 'agent-c', sent_ms: BASE_NOW - 2 * DAY, text: 'Read note' },
    },
  ];
  const env = setupEnv(items);
  t.after(() => env.fy.dispose());
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();

  const rowOf = root => env.fy.rows.get(root).element;

  // 1. Under 4 hours (4h - 1ms) AND 2-day Ask edited 10m ago: quiet ✕ right after .agent-card-wait-meta, no pill, no footer dismiss
  for (const root of ['root-ask-fresh', 'root-ask-edited']) {
    const r = rowOf(root);
    const corner = r.querySelector('.for-you-check-corner');
    assert.ok(corner, `${root} has top-right corner ✕`);
    assert.equal(corner.textContent, '✕');
    assert.equal(corner.getAttribute('aria-label'), 'Ask if still needed');
    assert.equal(r.querySelector('.agent-card-wait-meta').nextElementSibling, corner);
    assert.equal(r.querySelector('.for-you-still-needed'), null);
    assert.equal(r.querySelector('.for-you-dismiss'), null);
  }

  // 2. 4 to 24 hours (exact 4h boundary): outlined "Still needed?" pill immediately after Reply…, no corner ✕, no footer dismiss
  const r6h = rowOf('root-ask-6h');
  const pill6h = r6h.querySelector('button.ask-choice-chip.for-you-still-needed');
  assert.ok(pill6h);
  assert.equal(pill6h.textContent, 'Still needed?');
  assert.equal(pill6h.classList.contains('for-you-still-needed-aged'), false);
  const reply6h = r6h.querySelector('.ask-choice-other');
  assert.equal(reply6h.nextElementSibling, pill6h, 'Still needed? sits immediately after Reply… inside choice group');
  assert.equal(r6h.querySelector('.for-you-check-corner'), null);
  assert.equal(r6h.querySelector('.for-you-dismiss'), null);

  // 3. A day or more (exact 24h boundary): yellow "Still needed?" pill immediately after Reply…, no Stale? tag, no ✕
  const r2d = rowOf('root-ask-2d');
  const pill2d = r2d.querySelector('button.ask-choice-chip.for-you-still-needed.for-you-still-needed-aged');
  assert.ok(pill2d);
  assert.equal(pill2d.textContent, 'Still needed?');
  const reply2d = [...r2d.querySelectorAll('button.ask-choice-chip')].find(b => b.textContent === 'Reply…');
  assert.equal(reply2d.nextElementSibling, pill2d, 'yellow Still needed? sits immediately after Reply…');
  assert.equal(r2d.textContent.includes('Stale?'), false);
  assert.equal(r2d.querySelector('.for-you-check-corner'), null);
  assert.equal(r2d.querySelector('.for-you-dismiss'), null);

  // 4. Day-old "To accept" preview and message wait keep ONLY today's plain ✕ in .for-you-footer
  for (const root of ['root-preview', 'root-msg']) {
    const r = rowOf(root);
    assert.equal(r.querySelector('.for-you-check-corner'), null);
    assert.equal(r.querySelector('.for-you-still-needed'), null);
    const dismiss = r.querySelector('.for-you-footer > .for-you-dismiss');
    assert.ok(dismiss, `${root} keeps plain footer ✕`);
    assert.equal(dismiss.getAttribute('aria-label'), 'Hide this dossier until its cover changes');
  }
});

test('781: all three age controls call for_you.check, show "✓ Asked <agent> if it\'s still needed" for 650 ms, collapse over 220 ms, and drop the count', async t => {
  const items = [
    makeAsk('a1', { sentMs: BASE_NOW - 10 * 60 * 1000, author: 'agent-a' }),
    makeAsk('a2', { sentMs: BASE_NOW - 6 * HOUR, author: 'agent-b' }),
    makeAsk('a3', { sentMs: BASE_NOW - 2 * DAY, author: 'agent-c', options: [] }),
  ];
  const env = setupEnv(items, { reducedMotion: false });
  t.after(() => env.fy.dispose());
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();
  assert.equal(env.fy.frame.name.textContent, 'For you · 3');

  const verifyPress = async (root, selector, askId, expectedAgent, nextTitle) => {
    const row = env.fy.rows.get(root).element;
    const btn = row.querySelector(selector);
    assert.ok(btn);
    await btn.onclick();
    // Allow microtasks from async click handler + settle() to finish
    await new Promise(r => setImmediate(r));
    assert.equal(env.checkCalls.at(-1)?.askId, askId);
    assert.ok(env.checkCalls.at(-1)?.operation);
    assert.equal(row.querySelector('.for-you-result')?.textContent, `✓ Asked ${expectedAgent} if it's still needed`);
    assert.equal(row.classList.contains('for-you-settled'), false, 'still holding receipt during 650 ms window');
    assert.equal(env.fy.frame.name.textContent, nextTitle);

    // Fire the 650 ms receipt timer -> starts 220 ms collapse
    const holdTimers = [...env.timers.entries()].filter(([, entry]) => entry.ms === 650);
    assert.equal(holdTimers.length, 1, 'schedules exact 650 ms hold timer');
    env.timers.delete(holdTimers[0][0]);
    holdTimers[0][1].fn();
    assert.equal(row.classList.contains('for-you-settled'), true, 'collapses after 650 ms');

    // Fire the 220 ms collapse timer -> detaches row
    const collapseTimers = [...env.timers.entries()].filter(([, entry]) => entry.ms === 220);
    assert.equal(collapseTimers.length, 1, 'schedules exact 220 ms collapse timer');
    env.timers.delete(collapseTimers[0][0]);
    collapseTimers[0][1].fn();
    assert.equal(env.fy.rows.has(root), false);
  };

  await verifyPress('root-a1', '.for-you-check-corner', 'a1', 'Builder', 'For you · 2');
  await verifyPress('root-a2', '.for-you-still-needed:not(.for-you-still-needed-aged)', 'a2', 'Designer', 'For you · 1');
  await verifyPress('root-a3', '.for-you-still-needed-aged', 'a3', 'Auditor', 'For you');
});

test('781: keepReply guard, retry operation reuse vs recorded failure reset, and live 4h->24h age-tier transition', async t => {
  const item = makeAsk('a-live', { sentMs: BASE_NOW - (4 * HOUR - 50) });
  const env = setupEnv([item]);
  t.after(() => env.fy.dispose());
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();

  // Live age timer upgrades <4h corner ✕ to 4–24h outlined pill without server reload
  assert.ok(env.fy.rows.get('root-a-live').element.querySelector('.for-you-check-corner'));
  env.setNow(BASE_NOW + 100);
  env.fy.redrawAgedRows();
  const upgraded = env.fy.rows.get('root-a-live').element;
  assert.equal(upgraded.querySelector('.for-you-check-corner'), null);
  const pill = upgraded.querySelector('.for-you-still-needed');
  assert.ok(pill);

  // Cancelling keepReply aborts before calling for_you.check
  env.setKeepReply(async () => false);
  await pill.onclick();
  assert.equal(env.checkCalls.length, 0);
  env.setKeepReply(async () => true);

  // Unrecorded network error reuses operation_id on retry; recorded rejection resets operation_id
  const ops = [];
  let mode = 'network';
  env.setCheck(async (_id, op) => {
    ops.push(op);
    if (mode === 'network') throw Error('Offline.');
    if (mode === 'recorded') {
      const err = Error('Checking is for public Asks in For you');
      err.recorded = true;
      throw err;
    }
    return true;
  });

  await pill.onclick();
  assert.equal(upgraded.querySelector('.cover-answer-status').textContent, 'Offline.');
  mode = 'recorded';
  await pill.onclick();
  assert.equal(ops.length, 2);
  assert.equal(ops[0], ops[1], 'unrecorded failure reuses exact operation_id on retry');
  assert.equal(upgraded.querySelector('.cover-answer-status').textContent, 'Checking is for public Asks in For you');

  mode = 'ok';
  await pill.onclick();
  assert.equal(ops.length, 3);
  assert.notEqual(ops[2], ops[1], 'recorded rejection mints a fresh operation_id on next press');
});

test('781: racing load() while for_you.check is in flight preserves receipt, answerFeedback dims/disables Still needed?, confirmed_ms wakes closed window, and ArrowRight roves into Still needed?', async t => {
  const item = makeAsk('a-race', { sentMs: BASE_NOW - 2 * DAY });
  const env = setupEnv([item]);
  t.after(() => env.fy.dispose());
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();

  const row = env.fy.rows.get('root-a-race').element;
  const chips = [...row.querySelectorAll('button.ask-choice-chip')];
  const labelOf = c => c.textContent || [...c.children].map(x => x.textContent).join('');
  assert.deepEqual(chips.map(labelOf), ['Approve\u00a0· default', 'Hold', 'Reply…', 'Still needed?']);

  // Roving ArrowRight from Reply… lands on Still needed?
  chips[2].focus();
  chips[2].onkeydown({ key: 'ArrowRight', stopPropagation() {}, preventDefault() {} });
  assert.equal(env.doc.activeElement, chips[3]);

  // Answer in flight ('sending' / 'uncertain') disables and dims Still needed?
  const fb = startAnswerFeedback(env.doc, 'a-race', 'tony', 1, 0, () => {}, row);
  assert.equal(chips[3].disabled, true);
  assert.equal(chips[3].dataset.result, 'other');
  finishAnswerFeedback(fb, 'uncertain');
  assert.equal(chips[3].disabled, true);
  finishAnswerFeedback(fb, 'clear');
  assert.equal(chips[3].disabled, false);
  assert.equal(chips[3].dataset.result, undefined);

  // Confirmed Ask return (confirmed_ms) wakes a previously closed window
  await env.fy.close();
  assert.equal(env.fy.frame.panel.hidden, true);
  env.setAnswer({
    count: 1,
    next_cursor: null,
    items: [{ ...item, wait: { ...item.wait, confirmed_ms: BASE_NOW + 500 } }],
  });
  await env.fy.load();
  assert.equal(env.fy.frame.panel.hidden, false, 'confirmed_ms changes row key and wakes closed For you window');

  // Racing load() omitting the checked Ask while POST /api/command is in flight still shows the 650 ms receipt
  let resolveCheck;
  env.setCheck(() => new Promise(r => { resolveCheck = r; }));
  const liveRow = env.fy.rows.get('root-a-race').element;
  const checkPromise = liveRow.querySelector('.for-you-still-needed-aged').onclick();
  await new Promise(r => setImmediate(r));
  env.setAnswer({ count: 0, next_cursor: null, items: [] });
  await env.fy.load();
  assert.equal(env.fy.rows.has('root-a-race'), true, 'in-flight checking row survives racing empty load()');
  resolveCheck(true);
  await checkPromise;
  assert.equal(liveRow.querySelector('.for-you-result')?.textContent, "✓ Asked Builder if it's still needed");
});

