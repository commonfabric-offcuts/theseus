import test from 'node:test';
import assert from 'node:assert/strict';
import { bubbleReply, chatRuns, chatWindow, paintChatReplies } from '../web/dossier-chat.mjs';
import { DossierFill, EVICTED, chatPlace, missingReplies, rememberEarlier } from '../web/dossier-fill.mjs';
import { defaultChoices, defaultRequest, learnDefaults, receiveDefault } from '../web/dossier-settings.mjs';
import { TopicOpeningTiming } from '../web/action-timing.mjs';
import { stackMenuItems } from '../web/stack-menu-items.mjs';
import { laterActs } from '../web/stack-order.mjs';

test('1907 classify by the current words and content, never by pixel width', () => {
  const item = { body: '🟢'.repeat(600) };
  assert.ok(bubbleReply(item));
  item.body += 'x';
  assert.equal(bubbleReply(item), false);
  item.body = '> **quoted**\n\nA [link](https://example.com) and a word.';
  assert.ok(bubbleReply(item));
  for (const body of ['# Title', '- bullet\n- another', '1. numbered\n2. list', '> - nested',
    '~~~js\nlet a\n~~~', '| Key | Value |\n| --- | --- |\n| a | 1 |'])
    assert.equal(bubbleReply({ body }), false, body);
  for (const extra of [{ attachments: [{}] }, { record: {} }, { design: {} }, { preview: true },
    { question: {} }, { removal: {} }, { withheld: true }])
    assert.equal(bubbleReply({ ...item, ...extra }), false);
  assert.equal(bubbleReply(Object.assign(item, { attachments: [{}] })), false);
});

test('1907 addresses, quoted parent and viewer decide the side independently of the speaker run', () => {
  const to = { author_id: 'agent', author_kind: 'agent', addressees: ['peer'] };
  const result = chatRuns([to, { ...to, reply_to_author: 'me' }, null, { ...to, addressees: ['me'] },
    { author_id: 'me' }, { author_id: 'human' }], 'me');
  assert.deepEqual(result.map(run => run?.side), ['outline', 'peer', undefined, 'peer', 'own', 'peer']);
  assert.equal(result[0].end, false);
  assert.equal(result[1].start, false);
  assert.equal(result[3].start, true);
});

test('1907 keeping an editor open preserves the outgoing bubble and source on repaint', () => {
  const item = { id: 'own', author_id: 'me', body: 'Meet at ten.' };
  const state = { viewer: 'me', recordRows: new Set(), earlierRows: new Set(), folded: new Set(), writing: new Set(['own']) };
  const context = { state, messages: new Map([[item.id, item]]), nameOf: id => id };
  const card = { dataset: { id: item.id }, getAttribute: name => name === 'data-card-edit' ? '' : null,
    ownerDocument: { createElement: () => ({ setAttribute() {}, remove() {} }) },
    append(child) { child.parentElement = this; this.surface = child; } };
  paintChatReplies([card], context, true);
  const surface = card.surface;
  assert.equal(card.dataset.chatBubble, 'own');
  assert.ok(surface);
  paintChatReplies([card], context, true);
  assert.equal(card.surface, surface);
  state.writing.clear();
  item.body = 'Meet at noon.';
  paintChatReplies([card], context, true);
  assert.equal(card.dataset.chatBubble, 'own');
  assert.equal(card.surface, surface);
  paintChatReplies([card], context, false);
  assert.equal(card.dataset.chatBubble, undefined);
});

test('2097 a handoff starts a new byline without changing whose side the reply is on', () => {
  const direct = { author_id: 'me' };
  const a = { ...direct, writer_id: 'guide' }, b = { ...direct, writer_id: 'navigator' };
  const peer = { ...b, author_id: 'other' };
  const runs = chatRuns([a, direct, a, a, b, peer, direct, { ...direct, writer_id: null }], 'me');
  assert.deepEqual(runs.map(({ side, start, end }) => [side, start, end]), [
    ['own', true, true], ['own', true, true], ['own', true, false], ['own', false, true],
    ['own', true, true], ['peer', true, true], ['own', true, false], ['own', false, true],
  ]);
});

test('2097 only other speakers keep a face when a reused Chat row changes sides', () => {
  const item = { id: 'last', author_id: 'me', body: 'See you there.' };
  const state = { viewer: 'someone', recordRows: new Set(), earlierRows: new Set(), folded: new Set(), writing: new Set() };
  const context = { state, messages: new Map([[item.id, item]]), nameOf: () => 'Mira Ellis' };
  const card = { dataset: { id: item.id },
    ownerDocument: { createElement: () => ({ setAttribute() {}, remove() {} }) },
    append(child) { child.parentElement = this; } };
  paintChatReplies([card], context, true);
  assert.equal(card.dataset.chatFace, 'ME');
  state.viewer = 'me';
  paintChatReplies([card], context, true);
  assert.equal(card.dataset.chatBubble, 'own');
  assert.equal(card.dataset.chatRun, 'only');
  assert.ok(!('chatFace' in card.dataset));
  state.viewer = 'someone';
  paintChatReplies([card], context, true);
  assert.equal(card.dataset.chatFace, 'ME');
});

test('2111 structured replies keep their card, take the owner’s side and clear stale Chat decoration', () => {
  const item = { id: 'r', author_id: 'peer', body: 'Our agenda', attachments: [{}] };
  const state = { viewer: 'me', recordRows: new Set(), earlierRows: new Set(), folded: new Set(), writing: new Set() };
  const context = { state, messages: new Map([[item.id, item]]), nameOf: () => 'Mira Ellis' };
  const card = { dataset: { id: item.id },
    ownerDocument: { createElement: () => ({ setAttribute() {}, remove() { delete card.surface; } }) },
    append(child) { child.parentElement = this; this.surface = child; } };
  function check(expected, active = true) {
    paintChatReplies([card], context, active);
    assert.deepEqual(card.dataset, { id: item.id, ...expected });
    assert.equal(Boolean(card.surface), Boolean(expected.chatBubble));
  }
  const peer = { chatCard: 'peer', chatFace: 'ME' };
  check(peer);
  item.attachments = [];
  check({ chatBubble: 'peer', chatRun: 'only', chatFace: 'ME' });
  item.body = 'x'.repeat(601);
  check(peer);
  state.viewer = 'peer';
  item.writer_id = 'delegate';
  check({ chatCard: 'own' });
  check({}, false);
  state.viewer = 'me';
  for (const rows of [state.recordRows, state.earlierRows]) {
    check(peer);
    rows.add(item.id);
    check({});
    rows.clear();
  }
  check(peer);
  card.hidden = true;
  check({});
});

test('1907 six kinds of changes match a fresh walk after every paint and do no redundant writes', () => {
  let seed = 1907, sequence = 0, writes = 0;
  const random = size => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % size;
  const messages = new Map(), rows = [];
  const state = { viewer: 'me', recordRows: new Set(), earlierRows: new Set(), folded: new Set(), writing: new Set() };
  const context = { messages, state, nameOf: id => id };
  function add(earlier) {
    const id = String(++sequence), author_id = ['alice', 'bob', 'me'][random(3)];
    messages.set(id, { id, author_id, body: random(5) ? 'hello' : '# Longer', fresh: !random(2) });
    const dataset = new Proxy({ id }, {
      set(obj, k, v) { writes++; obj[k] = v; return true; },
      deleteProperty(obj, k) { writes++; return delete obj[k]; },
    });
    rows[earlier ? 'unshift' : 'push']({ dataset,
      ownerDocument: { createElement: () => ({ setAttribute() {}, remove() { writes++; } }) },
      append(child) { child.parentElement = this; writes++; },
    });
  }
  for (let i = 0; i < 12; i++) add(false);
  let open = true;
  for (let step = 0; step < 600; step++) {
    const index = random(rows.length), id = rows[index].dataset.id;
    switch (random(6)) {
      case 0: add(false); break;
      case 1: add(true); break;
      case 2: if (!state.folded.delete(id)) state.folded.add(id); break;
      case 3: open = !open; break;
      case 4: state.only = state.only ? null : item => item.fresh; break;
      case 5: if (rows.length > 1) { rows.splice(index, 1); messages.delete(id); } break;
    }
    paintChatReplies(rows, context, open);
    const expected = new Map();
    let group = [];
    const flush = () => {
      group.forEach(({ id, author_id }, i) => expected.set(id, {
        chatBubble: author_id === 'me' ? 'own' : 'peer',
        chatRun: group.length === 1 ? 'only' : i === 0 ? 'first' : i === group.length - 1 ? 'last' : 'middle',
        ...(author_id !== state.viewer && i === group.length - 1 && { chatFace: author_id.slice(0, 2).toUpperCase() }),
      }));
      group = [];
    };
    if (open) for (const row of rows) {
      const item = messages.get(row.dataset.id);
      if (state.only && !item.fresh) continue;
      if (state.folded.has(item.id) || item.body !== 'hello') {
        flush();
        expected.set(item.id, item.author_id === state.viewer ? { chatCard: 'own' } :
          { chatCard: 'peer', chatFace: item.author_id.slice(0, 2).toUpperCase() });
        continue;
      }
      if (group.length && group[0].author_id !== item.author_id) flush();
      group.push(item);
    }
    flush();
    for (const { dataset } of rows) assert.deepEqual({ ...dataset }, { id: dataset.id, ...expected.get(dataset.id) });
    writes = 0;
    paintChatReplies(rows, context, open);
    assert.equal(writes, 0);
  }
});

test('1907 a named older ask does not shrink the contiguous tail or inflate its earlier count', () => {
  const rows = [4, 59, 60].map(seq => ({ seq }));
  for (const n of [5, 7, 15, 30]) assert.equal(missingReplies(rows, 59, n, 58), n - 2);
  assert.equal(missingReplies(rows, 59, 30, 5), 5);
  assert.equal(missingReplies(rows, 59, 30, 13), 13);
  assert.equal(missingReplies(rows, null, 7, 0), 0);
});

const tick = () => new Promise(resolve => setImmediate(resolve));

test('1907 newest selection hides older resident pages, preserves arrivals and reveals at most twelve', () => {
  const replies = Array.from({ length: 30 }, (_, i) => ({ seq: i + 1 }));
  const full = chatWindow(replies, 30);
  const short = chatWindow(replies, 5, null, full);
  assert.equal(short.hidden.length, 25);
  replies.push({ seq: 31 });
  let held = chatWindow(replies, 5, null, short);
  assert.equal(held.hidden.length, 25);
  for (const n of [13, 1, 0]) {
    held = chatWindow(replies, 5, null, held.reveal());
    assert.equal(held.hidden.length, n);
  }
  assert.equal(chatWindow(replies, 7, 19).hidden.length, 6);
});

test('1907 cursor and earlier count never move back in either response order, even after the last page', () => {
  for (const cursors of [[47, 31], [31, 47]]) {
    const paging = { replies: new Map(), earlierCounts: new Map() };
    rememberEarlier(paging, 'r', 59, 58);
    for (const cursor of cursors) rememberEarlier(paging, 'r', cursor, cursor - 1);
    assert.equal(paging.replies.get('r'), 31);
    assert.equal(paging.earlierCounts.get('r'), 30);
    rememberEarlier(paging, 'r', null, 0);
    rememberEarlier(paging, 'r', 47, 46);
    assert.equal(paging.replies.get('r'), null);
    assert.equal(paging.earlierCounts.has('r'), false);
  }
});

test('1907 a panel arriving before fill retains the queued reply until a scroll or gesture', () => {
  let top = 559.5625, y = 0, current = true;
  const node = { isConnected: true, getClientRects: () => [{}], getBoundingClientRect: () => ({ top }) };
  const place = chatPlace(node, () => current, () => y);
  top = 605.578125;
  assert.equal(place.valid(), true);
  assert.equal(top - place.top, 46.015625);
  y = 46;
  place.restored();
  assert.equal(place.valid(), true);
  y++;
  assert.equal(place.valid(), false);
  y--;
  current = false;
  assert.equal(place.valid(), false);
  current = true;
  node.isConnected = false;
  assert.equal(place.valid(), false);
  assert.equal(chatPlace(null), null);
});

test('1907 decoded Chat siblings share one paint and skip a root changed during the wait', async () => {
  const jobs = new Map(['a', 'b', 'c'].map(id => [id, { cursor: 9, limit: 5 }]));
  const admitted = [], paints = [], replies = new Map();
  const queue = new DossierFill(() => true, () => jobs, async (root, cursor, limit, valid) => {
    await new Promise(resolve => replies.set(root, resolve));
    await queue.group();
    await Promise.resolve(); // press released
    if (!valid()) return;
    admitted.push(root);
    jobs.delete(root);
    await queue.repaint(() => paints.push([...admitted]));
  }, assert.fail);
  await queue.ready();
  await tick();
  replies.get('a')();
  replies.get('b')();
  jobs.delete('b');
  queue.changed();
  await Promise.resolve();
  assert.deepEqual(paints, []);
  replies.get('c')();
  await tick();
  assert.deepEqual(paints, [['a', 'c']]);
  assert.equal(queue.active.size, 0);
});

test('1907 a stalled sibling cannot block the first paint or draw into a different topic', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let live = true, paints = 0;
  const queue = new DossierFill(() => live);
  queue.active.set('a', {});
  queue.active.set('slow', {});
  const first = queue.group().then(() => queue.repaint(() => paints++));
  t.mock.timers.tick(32);
  await first;
  assert.equal(paints, 1);
  const late = queue.repaint(() => paints++);
  live = false;
  await late;
  assert.equal(paints, 1);
});

test('1907 one Earlier press waits for the automatic fill and continues from the accepted cursor', async () => {
  const calls = [];
  let release, cursor = 59;
  const queue = new DossierFill(() => true, () => cursor === 59 ? new Map([['r', { cursor, limit: 28 }]]) : new Map(),
    async (_, before) => {
      calls.push(before);
      await new Promise(resolve => { release = resolve; });
      cursor = 31;
    }, assert.fail);
  await queue.ready();
  await tick();
  const manual = () => queue.earlier('r', () => calls.push(cursor));
  const first = manual();
  await manual();
  assert.deepEqual(calls, [59]);
  release();
  await first;
  assert.deepEqual(calls, [59, 31]);
});

test('1907 eviction reschedules once while genuine failed reads stay manual', async () => {
  const runs = [];
  const jobs = new Map(['evicted', 'refused'].map(id => [id, { cursor: 9, limit: 5 }]));
  const queue = new DossierFill(() => true, () => jobs, async id => {
    runs.push(id);
    return id === 'evicted' ? EVICTED : false;
  }, assert.fail);
  await queue.ready();
  await tick();
  queue.changed();
  await tick();
  assert.deepEqual(runs, ['evicted', 'refused', 'evicted']);
});
test('1907 same clock samples in either order, no fill until first card and ready', async t => {
  const key = Symbol.for('theseus.dossierMilestone'), previous = globalThis[key];
  t.after(() => { if (previous) globalThis[key] = previous; else delete globalThis[key]; });
  for (const cardFirst of [true, false]) {
    let clock = 0;
    const events = [], frames = [];
    globalThis[key] = (...args) => events.push(args);
    const timing = new TopicOpeningTiming('switch', { clock: () => ++clock, paint: f => frames.push(f), later: () => {} });
    const queue = new DossierFill(() => true, () => new Map([['a', { cursor: 9, limit: 5 }]]),
      (id, cursor, limit) => events.push([id, cursor, limit]), assert.fail);
    timing.cardsShown('topic');
    const paint = () => { frames.shift()(); frames.shift()(); };
    const ready = () => {
      timing.finish({ topicId: 'topic', current: () => false });
      void queue.ready(timing.firstCard);
    };
    (cardFirst ? paint : ready)();
    queue.changed();
    await tick();
    assert.equal(events.length, 1);
    (cardFirst ? ready : paint)();
    await tick();
    assert.deepEqual(events, [['topic', cardFirst ? 'first_card' : 'ready', 1, 2],
      ['topic', cardFirst ? 'ready' : 'first_card', 1, 3], ['a', 9, 5]]);
  }
});

test('1907 bound background work, reject stale completions, keep failures manual', async () => {
  let live = true;
  const jobs = new Map(Array.from('abcdef', id => [id, { cursor: 10, limit: 5 }]));
  const pending = [], errors = [];
  const queue = new DossierFill(() => live, () => jobs, (id, cursor, limit, valid) =>
    new Promise((resolve, reject) => pending.push({ id, valid, resolve, reject })), e => errors.push(e));
  await queue.ready(Promise.resolve());
  await tick();
  assert.deepEqual(pending.map(r => r.id), ['a', 'b', 'c']);
  jobs.delete('b');
  queue.changed();
  await tick();
  assert.equal(pending[1].valid(), false);
  pending[0].reject('busy');
  pending[1].resolve();
  await tick();
  assert.deepEqual(errors, ['busy']);
  assert.deepEqual(pending.map(r => r.id), ['a', 'b', 'c', 'd', 'e']);
  live = false;
  for (const job of pending) { assert.equal(job.valid(), false); job.resolve(); }
  await tick();
  assert.equal(pending.length, 5);
});

test('1907 topic choices use a single revision, retain an unanswered operation, reject a stale read', () => {
  const paging = { topicId: 'topic' }, authority = { authority_id: 'a', authority_epoch: 2 };
  const initial = { default_revision: 0, default_view: 'cards', reply_count: 7 };
  assert.ok(learnDefaults(paging, initial));
  const selected = [];
  const choices = defaultChoices(paging.preferences, value => selected.push(value));
  for (const choice of choices) choice.act();
  assert.deepEqual(selected, [{ view: 'chat' }, { count: 5 }, { count: 15 }, { count: 30 }]);
  const request = defaultRequest(paging, selected[0], 'instance', authority, () => 'operation');
  assert.deepEqual(request.expected, { default_revision: 0, authority });
  assert.deepEqual(request.target, { topic_id: 'topic' });
  assert.equal(receiveDefault(paging, request, null), false);
  assert.equal(defaultRequest(paging, selected[0], 'instance', authority, assert.fail), request);
  const receipt = { instance_id: 'instance', operation_id: 'operation', kind: request.kind,
    status: 'committed', recorded: true, result: { ...initial, default_view: 'chat', default_revision: 1, changed: true } };
  assert.equal(receiveDefault(paging, request, { ...receipt, operation_id: 'other' }), false);
  assert.equal(receiveDefault(paging, request, receipt), true);
  assert.equal(learnDefaults(paging, initial), false);
  assert.equal(paging.preferences.default_view, 'chat');
  assert.equal(learnDefaults(paging, { ...initial, default_revision: 3, reply_count: 0 }), false);
});

test('1907 menu switches one dossier and a late fold receipt cannot reset its view', () => {
  const requests = [];
  for (const view of ['cards', 'chat']) {
    const { first, last } = stackMenuItems({ head: true, view }, (...args) => requests.push(args));
    const choice = [...first, ...last].find(row => row.key === 'dossier-view');
    assert.equal(choice.dossierView, view === 'cards' ? 'chat' : 'cards');
    choice.act();
  }
  assert.deepEqual(requests, [['dossier-view', 'chat'], ['dossier-view', 'cards']]);
  const known = { level: 'open', view: 'chat', level_revision: 5 };
  assert.deepEqual(laterActs(known, { level: 'folded', view: 'cards', level_revision: 4 }), known);
});
