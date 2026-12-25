import assert from 'node:assert/strict';
import test from 'node:test';
import { configureAskChoices, AskChoices } from '../web/ask-choice-controls.mjs';
import { startAnswerFeedback, finishAnswerFeedback } from '../web/answer-feedback.mjs';
import { configureCoverAnswers } from '../web/cover-answers.mjs';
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
  configureCoverAnswers(() => ({ reactions: { answer: async () => ({ status: 'committed' }) }, changed() {} }));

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

// Retain the original case name for release comparisons. Item 862 replaces the corner's ✕ with a question mark.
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

  // 1. Under 4 hours (4h - 1ms) and a 2-day Ask edited 10m ago: question-mark corner right after .agent-card-wait-meta.
  for (const root of ['root-ask-fresh', 'root-ask-edited']) {
    const r = rowOf(root);
    const corner = r.querySelector('.for-you-check-corner');
    assert.ok(corner, `${root} has the Still needed? corner`);
    const icon = corner.querySelector('svg');
    assert.ok(icon, 'the corner shows the circled question mark');
    assert.equal(icon.getAttribute('data-glyph'), 'still-needed');
    assert.equal(icon.getAttribute('aria-hidden'), 'true');
    assert.equal(icon.getAttribute('width'), '14');
    assert.equal(icon.getAttribute('height'), '14');
    assert.equal(corner.getAttribute('title'), null);
    assert.equal(corner.getAttribute('aria-label'), 'Ask if still needed');
    assert.equal(r.querySelector('.agent-card-wait-meta').nextElementSibling, corner);
    assert.equal(r.querySelector('.for-you-still-needed'), null);
    assert.equal(r.querySelector('.for-you-dismiss'), null);
  }

  // 2. 4 to 24 hours (exact 4h boundary): outlined "Still needed?" pill immediately after Reply….
  const r6h = rowOf('root-ask-6h');
  const pill6h = r6h.querySelector('button.ask-choice-chip.for-you-still-needed');
  assert.ok(pill6h);
  assert.equal(pill6h.textContent, 'Still needed?');
  assert.equal(pill6h.classList.contains('for-you-still-needed-aged'), false);
  const reply6h = r6h.querySelector('.ask-choice-other');
  assert.equal(reply6h.nextElementSibling, r6h.querySelector('.ask-snooze'));
  assert.equal(reply6h.nextElementSibling.nextElementSibling, pill6h, 'Still needed? sits immediately after Snooze inside choice group');
  assert.equal(r6h.querySelector('.for-you-check-corner'), null);
  assert.equal(r6h.querySelector('.for-you-dismiss'), null);

  // 3. A day or more (exact 24h boundary): yellow "Still needed?" pill immediately after Reply…, no Stale? tag, no ✕
  const r2d = rowOf('root-ask-2d');
  const pill2d = r2d.querySelector('button.ask-choice-chip.for-you-still-needed.for-you-still-needed-aged');
  assert.ok(pill2d);
  assert.equal(pill2d.textContent, 'Still needed?');
  const reply2d = [...r2d.querySelectorAll('button.ask-choice-chip')].find(b => b.textContent === 'Reply…');
  assert.equal(reply2d.nextElementSibling, r2d.querySelector('.ask-snooze'));
  assert.equal(reply2d.nextElementSibling.nextElementSibling, pill2d, 'yellow Still needed? sits immediately after Snooze');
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

test('a confirmed Ask starts its age tiers at the confirmation', async t => {
  const items = [4 * HOUR - 1, 4 * HOUR, DAY].map((age, index) => {
    const item = makeAsk('confirmed-' + index, { sentMs: BASE_NOW - 3 * DAY, editedMs: BASE_NOW - 1 });
    item.wait.confirmed_ms = BASE_NOW - age;
    return item;
  });
  const env = setupEnv(items);
  t.after(() => env.fy.dispose());
  await env.fy.load();
  const [fresh, outlined, yellow] = items.map(item => env.fy.rows.get(item.root_id).element);
  assert.ok(fresh.querySelector('.for-you-check-corner'));
  assert.equal(fresh.querySelector('.for-you-still-needed'), null);
  assert.ok(outlined.querySelector('.for-you-still-needed:not(.for-you-still-needed-aged)'));
  assert.equal(outlined.querySelector('.for-you-check-corner'), null);
  assert.ok(yellow.querySelector('.for-you-still-needed-aged'));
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
  assert.equal(env.fy.frame.name.text, 'For you · 3');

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
    assert.equal(env.fy.frame.name.text, nextTitle);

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

  // Live age timer upgrades the <4h corner to a 4–24h outlined pill without server reload.
  assert.ok(env.fy.rows.get('root-a-live').element.querySelector('.for-you-check-corner'));
  env.setNow(BASE_NOW + 100);
  env.fy.redrawAgedRows();
  const upgraded = env.fy.rows.get('root-a-live').element;
  assert.equal(upgraded.querySelector('.for-you-check-corner'), null);
  const pill = upgraded.querySelector('.for-you-still-needed');
  assert.ok(pill);

  // Cancelling the save for a reply hosted in For you aborts the check.
  const composer = upgraded.ownerDocument.createElement('div');
  composer.className = 'card-reply-composer';
  upgraded.querySelector('.for-you-reply').append(composer);
  env.setKeepReply(async () => false);
  await pill.onclick();
  assert.equal(env.checkCalls.length, 0);
  composer.remove();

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
  assert.deepEqual(chips.map(labelOf), ['Approve\u00a0· default', 'Hold', 'Reply…', 'Snooze', 'Still needed?']);

  // Roving ArrowRight passes through Snooze before Still needed?
  chips[2].focus();
  chips[2].onkeydown({ key: 'ArrowRight', stopPropagation() {}, preventDefault() {} });
  assert.equal(env.doc.activeElement, chips[3]);
  chips[3].onkeydown({ key: 'ArrowRight', stopPropagation() {}, preventDefault() {} });
  assert.equal(env.doc.activeElement, chips[4]);

  // Answer in flight ('sending' / 'uncertain') disables and dims Still needed?
  const fb = startAnswerFeedback(env.doc, 'a-race', 'tony', 1, 0, () => {}, row);
  assert.equal(chips[3].disabled, true);
  assert.equal(chips[4].disabled, true);
  assert.equal(chips[4].dataset.result, 'other');
  finishAnswerFeedback(fb, 'uncertain');
  assert.equal(chips[3].disabled, true);
  assert.equal(chips[4].disabled, true);
  finishAnswerFeedback(fb, 'clear');
  assert.equal(chips[3].disabled, false);
  assert.equal(chips[4].disabled, false);
  assert.equal(chips[4].dataset.result, undefined);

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
  const checkPromise = liveRow.querySelector('.for-you-check-corner').onclick();
  await new Promise(r => setImmediate(r));
  env.setAnswer({ count: 0, next_cursor: null, items: [] });
  await env.fy.load();
  assert.equal(env.fy.rows.has('root-a-race'), true, 'in-flight checking row survives racing empty load()');
  resolveCheck(true);
  await checkPromise;
  assert.equal(liveRow.querySelector('.for-you-result')?.textContent, "✓ Asked Builder if it's still needed");
});

test('781: age-boundary redraws at 4h and 24h preserve focused Reply…, answer choice, or check control and carry pending retry operation_id', async t => {
  const mkChoice = (id, sentMs) => makeAsk(id, { sentMs });
  const mkGoAhead = (id, sentMs) => ({
    root_id: 'root-' + id,
    topic_id: 't1',
    topic_title: 'Topic',
    workspace_id: 'ws',
    title: 'Go-ahead ' + id,
    cover_revision: 1,
    outcome_color: 'cobalt',
    wait: {
      kind: 'question',
      actor_id: 'tony',
      author_id: 'agent-a',
      ask_id: id,
      message_id: id,
      text: 'Proceed with deploy?',
      options: [],
      default: null,
      reason: 'Go-ahead required.',
      go_ahead: true,
      go_ahead_changed: false,
      answer_revision: 0,
      revision: 1,
      sent_ms: sentMs,
      edited_ms: null,
      can_choose: false,
      can_close_stale: true,
    },
  });

  // 1. Focus Reply… on fresh (<4h) Ask -> crosses 4h -> stays on Reply… -> crosses 24h -> stays on Reply…
  {
    const item = mkChoice('a-focus-reply', BASE_NOW - (4 * HOUR - 50));
    const env = setupEnv([item]);
    t.after(() => env.fy.dispose());
    await env.fy.load();
    env.fy.frame.state.folded = false;
    env.fy.paint();

    const r0 = env.fy.rows.get('root-a-focus-reply');
    r0.replyButton.focus();
    assert.equal(env.doc.activeElement, r0.replyButton);

    env.setNow(BASE_NOW + 100);
    env.fy.redrawAgedRows();
    const r4 = env.fy.rows.get('root-a-focus-reply');
    assert.equal(r4.checkTier, 'outlined');
    assert.equal(env.doc.activeElement, r4.replyButton, 'Reply… keeps focus across 4h boundary');
    assert.notEqual(env.doc.activeElement, r4.checkControl);

    env.setNow(BASE_NOW + 20 * HOUR + 200);
    env.fy.redrawAgedRows();
    const r24 = env.fy.rows.get('root-a-focus-reply');
    assert.equal(r24.checkTier, 'yellow');
    assert.equal(env.doc.activeElement, r24.replyButton, 'Reply… keeps focus across 24h boundary');
  }

  // 2. Focus an answer choice (multi-option chip and Go-ahead cover answer) across 4h and 24h boundaries
  {
    const choiceItem = mkChoice('a-focus-choice', BASE_NOW - (4 * HOUR - 50));
    const goItem = mkGoAhead('a-focus-go', BASE_NOW - (4 * HOUR - 50));
    const env = setupEnv([choiceItem, goItem]);
    t.after(() => env.fy.dispose());
    await env.fy.load();
    env.fy.frame.state.folded = false;
    env.fy.paint();

    // Focus second option ('Hold') on choiceItem across 4h & 24h
    const hold0 = [...env.fy.rows.get('root-a-focus-choice').element.querySelectorAll('.ask-choice-group button.ask-choice-chip')][1];
    hold0.focus();
    env.setNow(BASE_NOW + 100);
    env.fy.redrawAgedRows();
    const hold4 = [...env.fy.rows.get('root-a-focus-choice').element.querySelectorAll('.ask-choice-group button.ask-choice-chip')][1];
    assert.equal(hold4.dataset.option, 'Hold');
    assert.equal(env.doc.activeElement, hold4, 'selected option chip keeps focus across 4h boundary');

    env.setNow(BASE_NOW + 20 * HOUR + 200);
    env.fy.redrawAgedRows();
    const hold24 = [...env.fy.rows.get('root-a-focus-choice').element.querySelectorAll('.ask-choice-group button.ask-choice-chip')][1];
    assert.equal(env.doc.activeElement, hold24, 'selected option chip keeps focus across 24h boundary');

    // Focus Go-ahead ('no') button on goItem across background load() age change
    const goItem2 = mkGoAhead('a-focus-go-2', BASE_NOW - (4 * HOUR - 50));
    env.setNow(BASE_NOW);
    env.setAnswer({ count: 1, next_cursor: null, items: [goItem2] });
    await env.fy.load();
    const noBtn0 = [...env.fy.rows.get('root-a-focus-go-2').element.querySelectorAll('button.cover-answer')]
      .find(b => b.dataset.answer === 'no');
    noBtn0.focus();
    env.setNow(BASE_NOW + 100);
    await env.fy.load();
    const noBtn4 = [...env.fy.rows.get('root-a-focus-go-2').element.querySelectorAll('button.cover-answer')]
      .find(b => b.dataset.answer === 'no');
    assert.equal(env.doc.activeElement, noBtn4, 'cover-answer button keeps focus across load() age change');
  }

  // 3. Focus moves to the replacement Still needed? across 4h and 24h and carries the uncertain operation_id.
  {
    const item = mkChoice('a-focus-check', BASE_NOW - (4 * HOUR - 50));
    const env = setupEnv([item]);
    t.after(() => env.fy.dispose());
    await env.fy.load();
    env.fy.frame.state.folded = false;
    env.fy.paint();

    const ops = [];
    let shouldFail = true;
    env.setCheck(async (_id, op) => {
      ops.push(op);
      if (shouldFail) throw Error('Connection lost.');
      return true;
    });

    const r0 = env.fy.rows.get('root-a-focus-check');
    r0.checkControl.focus();
    await r0.checkControl.onclick();
    assert.equal(ops.length, 1);
    assert.equal(r0.status.textContent, 'Connection lost.');
    assert.equal(env.doc.activeElement, r0.checkControl);

    // Cross 4h boundary via timer redraw
    env.setNow(BASE_NOW + 100);
    env.fy.redrawAgedRows();
    const r4 = env.fy.rows.get('root-a-focus-check');
    assert.equal(r4.checkTier, 'outlined');
    assert.equal(env.doc.activeElement, r4.checkControl, 'focus moves from the corner to the outlined Still needed?');
    assert.equal(r4.status.textContent, 'Connection lost.');

    // Cross 24h boundary via background load()
    env.setNow(BASE_NOW + 20 * HOUR + 200);
    await env.fy.load();
    const r24 = env.fy.rows.get('root-a-focus-check');
    assert.equal(r24.checkTier, 'yellow');
    assert.equal(env.doc.activeElement, r24.checkControl, 'focus moves from outlined to yellow Still needed?');

    // Retry on the yellow pill reuses the exact operation_id from the fresh <4h attempt
    shouldFail = false;
    await r24.checkControl.onclick();
    assert.equal(ops.length, 2);
    assert.equal(ops[1], ops[0], 'pending uncertain operation_id survives 4h and 24h age redraws');
  }

  // 4. Edited Ask revision does NOT carry stale checkOperation
  {
    const item = mkChoice('a-rev-change', BASE_NOW - (4 * HOUR - 50));
    const env = setupEnv([item]);
    t.after(() => env.fy.dispose());
    await env.fy.load();
    env.fy.frame.state.folded = false;
    env.fy.paint();

    const ops = [];
    let failFirst = true;
    env.setCheck(async (_id, op) => {
      ops.push(op);
      if (failFirst) { failFirst = false; throw Error('Timeout.'); }
      return true;
    });
    await env.fy.rows.get('root-a-rev-change').checkControl.onclick();
    env.setNow(BASE_NOW + 100);
    env.setAnswer({
      count: 1,
      next_cursor: null,
      items: [{ ...item, wait: { ...item.wait, revision: 2, edited_ms: BASE_NOW + 50 } }],
    });
    await env.fy.load();
    await env.fy.rows.get('root-a-rev-change').checkControl.onclick();
    assert.equal(ops.length, 2);
    assert.notEqual(ops[1], ops[0], 'edited Ask revision mints a new operation_id');
  }

  // 5. Replacement Ask or edited Ask revision in the same dossier never transfers committing focus; links match by destination
  {
    const firstAsk = {
      ...mkChoice('a-old-ask', BASE_NOW - 10 * 60 * 1000),
      root_id: 'root-shared-dossier',
      wait: {
        ...mkChoice('a-old-ask', BASE_NOW - 10 * 60 * 1000).wait,
        options: ['Hold', 'Approve'],
        default: 'Hold',
        text: 'Check https://example.test/one and https://example.test/two',
      },
    };
    const env = setupEnv([firstAsk]);
    t.after(() => env.fy.dispose());
    await env.fy.load();
    env.fy.frame.state.folded = false;
    env.fy.paint();

    // Focus "Hold" (index 0) on firstAsk, then deliver a newer Ask in the same dossier with ["Approve", "Hold"]
    const firstChoices = [...env.fy.rows.get('root-shared-dossier').element.querySelectorAll('.ask-choice-group button.ask-choice-chip')]
      .filter(c => !c.classList.contains('ask-choice-other') && !c.classList.contains('for-you-still-needed'));
    assert.equal(firstChoices[0].dataset.option, 'Hold');
    firstChoices[0].focus();
    assert.equal(env.doc.activeElement, firstChoices[0]);

    const newerAsk = {
      ...firstAsk,
      wait: {
        ...firstAsk.wait,
        ask_id: 'a-newer-ask',
        message_id: 'a-newer-ask',
        options: ['Approve', 'Hold'],
        default: 'Approve',
        text: 'Check https://example.test/zero and https://example.test/two',
      },
    };
    env.setAnswer({ count: 1, next_cursor: null, items: [newerAsk] });
    await env.fy.load();
    const updatedRow = env.fy.rows.get('root-shared-dossier');
    assert.equal(
      env.doc.activeElement,
      updatedRow.element.querySelector('.for-you-dossier'),
      'newer Ask in same dossier focuses stable dossier link instead of new choice or Reply…'
    );

    // Focus inline link https://example.test/two (index 1) -> update row keeping /two at index 0 -> matches by destination!
    const linksBefore = [...updatedRow.element.querySelectorAll('a')].filter(a => !a.classList.contains('for-you-dossier'));
    const linkTwo = linksBefore.find(a => (a.getAttribute('href') || a.href) === 'https://example.test/two');
    assert.ok(linkTwo);
    linkTwo.focus();

    const reorderedLinksAsk = {
      ...newerAsk,
      wait: {
        ...newerAsk.wait,
        revision: 2,
        text: 'Now only https://example.test/two remains',
      },
    };
    env.setAnswer({ count: 1, next_cursor: null, items: [reorderedLinksAsk] });
    await env.fy.load();
    const rowAfterReorder = env.fy.rows.get('root-shared-dossier');
    assert.equal(
      env.doc.activeElement?.getAttribute?.('href') || env.doc.activeElement?.href,
      'https://example.test/two',
      'inline link matches by destination href even at a new position'
    );

    // When that link destination disappears, focus falls back to stable .for-you-dossier
    const noLinkAsk = {
      ...reorderedLinksAsk,
      wait: {
        ...reorderedLinksAsk.wait,
        revision: 3,
        text: 'No links remain here',
      },
    };
    env.setAnswer({ count: 1, next_cursor: null, items: [noLinkAsk] });
    await env.fy.load();
    assert.equal(
      env.doc.activeElement,
      env.fy.rows.get('root-shared-dossier').element.querySelector('.for-you-dossier'),
      'removed link falls back to stable dossier link instead of positional link'
    );
  }
});



test('1588 fresh For you choices include Snooze in arrow navigation and disable it while answering', async t => {
  const env = setupEnv([makeAsk('a-fresh', { sentMs: BASE_NOW - 1 })]);
  t.after(() => env.fy.dispose());
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();
  const row = env.fy.rows.get('root-a-fresh').element;
  const chips = [...row.querySelectorAll('button.ask-choice-chip')];
  assert.equal(chips.length, 4);
  assert.equal(row.querySelector('.ask-snooze'), chips[3]);
  chips[2].focus();
  for (const [key, index] of [['ArrowRight', 3], ['ArrowRight', 0], ['ArrowLeft', 3], ['ArrowLeft', 2]]) {
    env.doc.activeElement.onkeydown({ key, stopPropagation() {}, preventDefault() {} });
    assert.equal(chips.indexOf(env.doc.activeElement), index);
  }
  const fb = startAnswerFeedback(env.doc, 'a-fresh', 'tony', 1, 0, () => {}, row);
  assert.equal(chips[3].disabled, true);
  finishAnswerFeedback(fb, 'clear');
  assert.equal(chips[3].disabled, false);
});

test('1692 a stale refresh cannot restart the collapse of an in-flight choice', async t => {
  const item = makeAsk('pending', { sentMs: BASE_NOW - 1 });
  const env = setupEnv([item]);
  t.after(() => env.fy.dispose());
  await env.fy.load();
  env.fy.frame.state.folded = false;
  env.fy.paint();
  const row = () => env.fy.rows.get(item.root_id);
  const first = row();
  const fb = startAnswerFeedback(env.doc, 'pending', 'tony', 1, 0, () => {}, first.element);
  assert.ok(first.collapsing);
  env.fireTimersWhere(timer => timer.ms === 220);
  assert.equal(first.element.hidden, true);
  // Stale Ask data with an updated dossier title forces a fresh row node.
  env.setAnswer({ count: 1, next_cursor: null, items: [{ ...item, title: 'A new title' }] });
  await env.fy.load();
  assert.notEqual(row(), first);
  assert.equal(row().element.hidden, true);
  assert.equal(row().element.inert, true);
  assert.ok(!row().collapsing);
  finishAnswerFeedback(fb, 'uncertain');
  assert.equal(row().element.hidden, false);
  assert.equal(row().element.inert, false);
});
