import test from 'node:test';
import assert from 'node:assert/strict';
import { bubbleReply, chatItem, chatParentQuote, chatPinTarget, chatRuns, chatWindow, paintChatReplies } from '../web/dossier-chat.mjs';
import { CHECK_UNREAD, DossierFill, EVICTED, chatPlace, missingReplies, rememberEarlier,
  rememberUnreadPreviews, resolveUnreadFloor, unreadGap } from '../web/dossier-fill.mjs';
import { applyReadingSettings, defaultChoices, defaultRequest, learnDefaults, matchesDefault, readingSettings, receiveDefault, settingsRequest } from '../web/dossier-settings.mjs';
import { GLYPH_NAMES } from '../web/glyphs.mjs';
import { TopicOpeningTiming } from '../web/action-timing.mjs';
import { stackMenuItems } from '../web/stack-menu-items.mjs';
import { laterActs } from '../web/stack-order.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

test('2118 only live message pins label Chat bubbles, including the middle of a run', () => {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.defineProperty(create(tag), 'parentElement', { get() { return this.parent; } });
  const items = ['one', 'two', 'three'].map(id => ({ id, author_id: 'me', body: id, stack_position: { root_id: 'root' } }));
  const cards = items.map(({ id }) => {
    const card = doc.createElement('article');
    card.ownerDocument = doc;
    card.dataset.id = id;
    card.append(Object.assign(doc.createElement('header'), { className: 'message-author' }));
    return card;
  });
  const state = { viewer: 'me', recordRows: new Set(), earlierRows: new Set(), folded: new Set(), writing: new Set(),
    messagePins: new Map([['one', 'old-root'], ['two', 'root']]) };
  const draw = (active = true) => paintChatReplies(cards, { state, messages: new Map(items.map(m => [m.id, m])) }, active, 'root');
  const pin = () => cards[1].querySelector('.chat-pin');
  const badge = () => cards[1].querySelector('.chat-star');
  items[1].acts = { starred: true };
  draw();
  assert.equal(cards[1].dataset.chatRun, 'middle');
  assert.equal(cards[0].querySelector('.chat-pin'), null);
  assert.equal(cards[2].querySelector('.chat-pin'), null);
  const label = pin();
  const star = badge();
  assert.equal(star.getAttribute('aria-hidden'), 'true');
  assert.equal(star.textContent, '★');
  assert.equal(cards[0].querySelector('.chat-star'), null);
  assert.ok(label);
  assert.match(label.text, /Pinned\s*·/);
  assert.equal(label.querySelector('svg').getAttribute('data-glyph'), 'pin');
  draw();
  assert.equal(pin(), label);
  assert.equal(badge(), star);
  items[1].acts.starred = false;
  draw();
  assert.equal(badge(), null);
  assert.equal(pin(), label);
  items[1].acts.starred = true;
  state.messagePins.clear();
  draw();
  assert.equal(pin(), null);
  assert.equal(badge().getAttribute('aria-hidden'), 'false');
  assert.equal(badge().getAttribute('role'), 'img');
  assert.equal(badge().getAttribute('aria-label'), 'Starred');
  state.messagePins.set('two', 'root');
  draw();
  assert.ok(pin());
  assert.equal(badge().getAttribute('aria-hidden'), 'true');
  draw(false);
  assert.equal(pin(), null);
  assert.equal(badge(), null);
});

test('2118 an unloaded pinned reply follows the latest Chat view, excluding roots and full cards', () => {
  const position = { root_id: 'root', view: 'chat', level_revision: 2 };
  const item = { id: 'one', body: 'Overnight', stack_position: position };
  const saved = new Map();
  assert.equal(chatPinTarget(item, undefined, saved), true);
  assert.equal(chatPinTarget({ ...item, body: '# Heading' }, null, saved, 'reader'), true);
  assert.equal(chatPinTarget({ ...item, author_id: 'reader', question: {} }, null, saved, 'reader'), true);
  assert.equal(chatPinTarget({ ...item, id: 'root' }, null, saved), false);
  assert.equal(chatPinTarget({ ...item, record: {} }, null, saved), false);
  saved.set('root', { view: 'cards', revision: 3 });
  assert.equal(chatPinTarget(item, undefined, saved), false);
  position.level_revision = 4;
  assert.equal(chatPinTarget(item, undefined, saved), true);
});

test('1907 classify by the current words and content, never by pixel width', () => {
  const item = { author_id: 'me', body: '🟢'.repeat(600) };
  assert.ok(bubbleReply(item, 'me'));
  item.body += 'x';
  assert.ok(bubbleReply(item, 'me'));
  assert.equal(bubbleReply(item), false);
  assert.ok(bubbleReply(item, 'other'));
  item.body = '> **quoted**\n\nA [link](https://example.com) and a word.';
  assert.ok(bubbleReply(item, 'me'));
  for (const body of ['# Title', '- bullet\n- another', '1. numbered\n2. list', '> - nested',
    '~~~js\nlet a\n~~~', '| Key | Value |\n| --- | --- |\n| a | 1 |', 'Long text '.repeat(200)]) {
    assert.equal(bubbleReply({ ...item, body }, 'me'), true, body);
    assert.equal(bubbleReply({ ...item, body }), false, body);
    assert.equal(bubbleReply({ ...item, body }, 'other'), true, body);
  }
  for (const extra of [{ record: {} }, { record_card: true }, { design: {} },
    { release: {} }, { preview: true }, { question: {} }, { options: ['Yes'] }, { withdrawal: {} },
    { removal: {} }, { withheld: true }])
    assert.equal(bubbleReply({ ...item, ...extra }, 'other'), false);
  assert.equal(bubbleReply({ ...item, body: '', attachments: [] }, 'other'), false);
});

test('2114 pictures and files stay with Chat replies, including a reply with no words', () => {
  const photo = { name: 'map.png', content_type: 'image/png' };
  const file = { name: 'notes.txt', content_type: 'text/plain' };
  for (const attachments of [[photo], [file], [photo, file]]) {
    for (const body of ['Meet here.', '']) {
      const row = { author_id: 'me', body, attachments };
      assert.ok(bubbleReply(row, 'me'));
      assert.ok(bubbleReply(row, 'other'));
      assert.equal(chatParentQuote(row, { body: 'Meet here.' }), null);
      for (const extra of [{ design: {} }, { withdrawal: {} }, { options: ['Yes'] }, { record: {} }])
        assert.equal(bubbleReply({ ...row, ...extra }, 'other'), false);
    }
  }
});

test('2115 a fold never promotes a record, earlier row or unavailable reply into Chat', () => {
  const item = { id: 'r', body: '# Summary', author_id: 'peer' };
  const state = { folded: new Set(['r']), recordRows: new Set(), earlierRows: new Set(), writing: new Set(), viewer: 'me' };
  assert.equal(chatItem(null, item, state), true);
  for (const extra of [{ record: {} }, { record_card: true }, { removal: {} }, { withdrawal: {} }, { withheld: true }])
    assert.equal(chatItem(null, { ...item, ...extra }, state), false);
  for (const key of ['recordRows', 'earlierRows'])
    assert.equal(chatItem(null, item, { ...state, [key]: new Set(['r']) }), false);
});

test('2113 rich bubbles do not need a cached quote, and edits recheck the cited words', () => {
  const item = { author_id: 'peer', body: '# Title' }, parent = { body: 'Before and after' };
  for (const body of ['# Title', 'x'.repeat(601), 'x'.repeat(1201)]) {
    item.body = body;
    assert.ok(bubbleReply(item, 'me'));
    assert.equal(chatParentQuote(item, parent), null);
  }
  item.body = '> Before\n\nMy reply';
  assert.equal(chatParentQuote(item, parent), 'Before');
  item.body = '> Before\n\n# Heading';
  assert.equal(chatParentQuote(item, parent), null);
  item.body = '> Unrelated\n\nMy reply';
  assert.equal(chatParentQuote(item, parent), null);
});

test('2112 own replies keep rich content, files and questions without exposing unavailable messages', () => {
  const mine = { author_id: 'me', body: '# Heading' };
  for (const extra of [{}, { body: 'x'.repeat(3000) }, { preview: true },
    { attachments: [{}], body: '' }, { intent: 'ask', question: {}, options: ['Yes'] }]) {
    assert.ok(bubbleReply({ ...mine, ...extra }, 'me'));
  }
  for (const extra of [{ record: {} }, { record_card: {} }, { removal: {} }, { withdrawal: {} }, { withheld: true }])
    assert.equal(bubbleReply({ ...mine, ...extra }, 'me'), false);
  for (const viewer of ['someone', undefined])
    assert.equal(bubbleReply({ ...mine, question: {} }, viewer), false);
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

test('a pending edit splits and rejoins Chat runs without changing the saved source', () => {
  const item = { id: 'own', author_id: 'me', body: 'Meet at ten.' };
  let preview;
  const state = { viewer: 'me', recordRows: new Set(), earlierRows: new Set(), folded: new Set(),
    writing: new Set(['own']), on: { editPreview: id => id === 'own' && preview } };
  const context = { state, messages: new Map([['own', item]]), nameOf: id => id };
  const card = { dataset: { id: 'own' }, ownerDocument: { createElement: () => ({ setAttribute() {}, remove() {} }) },
    append(child) { child.parentElement = this; } };
  const expect = (edit, side) => {
    preview = edit;
    paintChatReplies([card], context, true);
    assert.equal(card.dataset.chatBubble, side);
  };
  expect(null, 'own');
  expect({ body: '- Bring lunch.' }, 'own');
  expect({ body: 'Meet at noon.', attachments: [{}] }, 'own');
  assert.equal(item.body, 'Meet at ten.');
  expect(null, 'own');
  item.body = '- Bring lunch.';
  expect({ body: 'Meet at noon.' }, 'own');
  assert.equal(item.body, '- Bring lunch.');
  expect(null, 'own');
  item.withheld = true;
  expect({ body: 'Meet at noon.' }, undefined);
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
  check({ chatBubble: 'peer', chatRun: 'only', chatFace: 'ME' });
  item.preview = true;
  check(peer);
  item.preview = false;
  item.attachments = [];
  check({ chatBubble: 'peer', chatRun: 'only', chatFace: 'ME' });
  item.body = 'x'.repeat(601);
  check({ chatBubble: 'peer', chatRun: 'only', chatFace: 'ME' });
  item.preview = true;
  check(peer);
  state.viewer = 'peer';
  item.writer_id = 'delegate';
  check({ chatBubble: 'own', chatRun: 'only' });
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
      // Both rich text and personal folds keep their place in the run.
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

function chatOpening(roots, count, preview) {
  const paging = { topicId: 'topic', replies: new Map(roots.map(root => [root, 29])) };
  const page = { counts: { unread_by_author: { agent: count } },
    dossiers: roots.map(root_id => ({ root_id, message_cursor: 29 })),
    items: roots.flatMap(root_id => [1, ...preview, 29, 30].map(seq => ({
      id: root_id + seq, seq, author_id: 'agent', stack_position: { root_id }, unread: preview.includes(seq),
    }))) };
  return { paging, page };
}

test('2119 a sliced opening keeps its unread boundary with zero through six previews and no Asks', async () => {
  for (let n = 0; n <= 6; n++) {
    const { paging, page } = chatOpening(['m'], 7, Array.from({ length: n }, (_, i) => i + 2));
    const first = { id: 'm2', seq: 2 };
    const gap = cursor => unreadGap(paging, 'm', cursor);
    rememberUnreadPreviews(paging, page, item => item.unread, async () => new Map([['m', 7]]));
    assert.equal(gap(29), CHECK_UNREAD);
    assert.ok(await resolveUnreadFloor(paging, 'm', () => true, async () => first, id => page.items.some(i => i.id === id && i.unread)));
    assert.deepEqual([gap(29), gap(17), gap(5), gap(2)], [12, 12, 3, 0]);
  }
});

test('2119 eight roots share one background list read, including a root displaced by a kept dossier', async () => {
  const roots = [...'abcdefgh'];
  const { paging, page } = chatOpening(roots, 56, [2]);
  page.oldest_unread = { id: 'a2', seq: 2 };
  page.unread_dossier_id = 'a';
  let counts = 0, reads = 0;
  rememberUnreadPreviews(paging, page, item => item.unread, async () => {
    counts++;
    return new Map(roots.slice(0, 7).map(root => [root, 7]));
  });
  assert.equal(counts, 0);
  await Promise.all(roots.map(root => resolveUnreadFloor(paging, root, () => true, async (topic, id) => {
    reads++;
    return { id: id + 2, seq: 2 };
  })));
  assert.equal(counts, 1);
  assert.equal(reads, 7);
  for (const root of roots) assert.equal(unreadGap(paging, root, 24), 12);
});

test('2119 no extra reads for a quiet topic or complete preview, no archive walk for a lone loaded mark', async () => {
  for (const preview of [[], [2], [2, 3, 4, 5, 6, 7]]) {
    const { paging, page } = chatOpening(['m'], preview.length, preview);
    rememberUnreadPreviews(paging, page, item => item.unread, assert.fail);
    assert.equal(unreadGap(paging, 'm', 29), 0);
  }
  const { paging, page } = chatOpening(['m'], 7, [2]);
  rememberUnreadPreviews(paging, page, () => false, async () => new Map([['m', 1]]));
  await resolveUnreadFloor(paging, 'm', () => true, async () => ({ id: 'm2', seq: 2 }));
  assert.equal(unreadGap(paging, 'm', 29), 0);
});

test('2119 a newer opening supersedes a late count and a waiting Ask cannot end recovery early', async () => {
  const { paging, page } = chatOpening(['m'], 7, [2, 3, 4, 5, 6]);
  page.items.push({ id: 'm23', seq: 23, unread: false, stack_position: { root_id: 'm' } });
  paging.waitingAsks = new Map([['m', [['m23', 1]]]]);
  const prepare = () => rememberUnreadPreviews(paging, page, item => item.unread, async () => new Map([['m', 7]]));
  prepare();
  const pending = resolveUnreadFloor(paging, 'm', () => true, assert.fail);
  prepare();
  assert.equal(await pending, false);
  await resolveUnreadFloor(paging, 'm', () => true, async () => ({ id: 'm2', seq: 2 }));
  assert.equal(unreadGap(paging, 'm', 17), 12);
});

test('2119 a receipt during the count read moves the oldest hint to the remaining hidden message', async () => {
  const { paging, page } = chatOpening(['m'], 2, [2]);
  page.unread_dossier_id = 'm';
  page.oldest_unread = { id: 'm2', seq: 2 };
  rememberUnreadPreviews(paging, page, item => item.unread, async () => new Map([['m', 1]]));
  let seen = false;
  const pending = resolveUnreadFloor(paging, 'm', () => true, async () => ({ id: 'm8', seq: 8 }),
    id => id === 'm2' && !seen);
  seen = true;
  assert.equal(await pending, true);
  assert.equal(unreadGap(paging, 'm', 17), 9);
});

test('2119 replacing the count lookup at the same cursor gets a fresh attempt', async () => {
  let probe = {}, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const jobs = [];
  const candidates = () => new Map([['m', { cursor: 29, limit: CHECK_UNREAD, probe }]]);
  const fill = new DossierFill(() => true, candidates, async (root, cursor, limit, valid) => {
    jobs.push(probe);
    if (jobs.length === 1) await waiting;
    return valid();
  }, assert.fail);
  await fill.ready();
  await tick();
  probe = {};
  fill.changed();
  await tick();
  release();
  await tick();
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1], probe);
  assert.equal(fill.active.size, 0);
});

test('2119 six waiting Asks can displace every new preview, including the first new reply', async () => {
  const asks = [18, 19, 20, 21, 22, 23];
  const paging = { topicId: 'topic', replies: new Map([['root', 29]]),
    waitingAsks: new Map([['root', asks.map(n => ['m' + n, 1])]]) };
  const preview = () => rememberUnreadPreviews(paging, {
    dossiers: [{ root_id: 'root', message_cursor: 29 }],
    items: [...asks, 29, 30].map(seq => ({ seq, id: 'm' + seq, stack_position: { root_id: 'root' } })),
  }, () => false);
  const gap = cursor => unreadGap(paging, 'root', cursor);
  preview();
  assert.equal(gap(29), CHECK_UNREAD);
  const read = async (topic, root) => {
    assert.deepEqual([topic, root], ['topic', 'root']);
    return { id: 'm2', seq: 2 };
  };
  assert.equal(await resolveUnreadFloor(paging, 'root', () => false, read), false);
  assert.equal(gap(29), CHECK_UNREAD);
  assert.equal(await resolveUnreadFloor(paging, 'root', () => true, read), true);
  assert.deepEqual([gap(29), gap(17), gap(5), gap(2)], [12, 12, 3, 0]);
  preview();
  assert.equal(await resolveUnreadFloor(paging, 'root', () => true, async () => null), true);
  assert.equal(gap(29), 0);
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
test('2119 a second eviction releases the count for this window only', async () => {
  const settled = [];
  let calls = 0;
  const jobs = new Map([['r', { cursor: 9, limit: 5 }]]);
  const queue = new DossierFill(() => true, () => jobs, async () => {
    assert.equal(queue.pending('r', 9, 5), true);
    calls++;
    return EVICTED;
  }, assert.fail, root => settled.push(root));
  await queue.ready();
  await tick();
  assert.equal(calls, 2);
  assert.deepEqual(settled, ['r']);
  assert.equal(queue.pending('r', 9, 5), false);
  assert.equal(queue.pending('r', 9, 3), true);
  assert.equal(queue.pending('r', 8, 5), true);
  assert.equal(queue.pending('r', 9, 0), false);
});

test('1907 same clock samples in either order, no fill until first card and ready', async t => {
  const key = Symbol.for('theseus.dossierMilestone'), previous = globalThis[key];
  t.after(() => { if (previous) globalThis[key] = previous; else delete globalThis[key]; });
  for (const cardFirst of [true, false]) {
    let clock = 1;
    const events = [], frames = [];
    globalThis[key] = (...args) => events.push(args);
    const timing = new TopicOpeningTiming('switch', { clock: () => clock, paint: f => frames.push(f), later: () => {} });
    const queue = new DossierFill(() => true, () => new Map([['a', { cursor: 9, limit: 5 }]]),
      (id, cursor, limit) => events.push([id, cursor, limit]), assert.fail);
    timing.cardsShown('topic');
    const paint = () => { frames.shift()(); frames.shift()(); };
    const ready = () => {
      timing.finish({ topicId: 'topic', current: () => false });
      void queue.ready(timing.firstCard);
    };
    clock = 2;
    (cardFirst ? paint : ready)();
    queue.changed();
    await tick();
    assert.equal(events.length, 1);
    clock = 3;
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

test('2098 topic menu clears matching overrides, including an already checked explicit choice', () => {
  const paging = { topicId: 'topic' }, selected = [];
  const settings = { revision: 2, view: 'chat', count: 15 };
  const opening = { default_revision: 1, default_view: 'cards', reply_count: 15,
    dossier_overrides: { view: 'cards', count: 15 }, dossier_settings: settings };
  assert.ok(learnDefaults(paging, opening, settings));
  assert.equal(matchesDefault(opening, { count: null }, settings), false);
  assert.equal(matchesDefault({ ...opening, dossier_overrides: { view: 'cards', count: null } }, { count: null }, settings), true);
  const choices = defaultChoices(paging.preferences, value => selected.push(value));
  assert.deepEqual(choices.filter(c => c.checked).map(c => c.key), ['new-cards', 'recent-15']);
  assert.deepEqual(choices.map(choice => choice.glyph), ['stack', 'conversation', 'latest', 'latest', 'latest', 'latest']);
  for (const choice of choices) choice.act();
  assert.deepEqual(selected, [{ view: null }, { count: 5 }, { count: 7 }, { count: null }, { count: 30 }]);
  const request = defaultRequest(paging, selected[0], 'instance', { authority_id: 'a', authority_epoch: 2 }, () => 'op');
  assert.deepEqual(request.args, { view: null });
  const answer = { ...request, recorded: true, status: 'committed',
    result: { default_revision: 2, default_view: 'cards', reply_count: 15, changed: true } };
  assert.equal(receiveDefault(paging, request, answer, settings), false);
  answer.result.default_view = 'chat';
  assert.ok(receiveDefault(paging, request, answer, settings));
  assert.deepEqual(paging.preferences.dossier_overrides, { view: null, count: 15 });
  applyReadingSettings(paging, { revision: 3, view: 'cards', count: 30 });
  assert.deepEqual([paging.preferences.default_view, paging.preferences.reply_count], ['cards', 15]);
});

test('2098 a late topic page uses the newer Reading settings for following fields only', () => {
  const paging = { topicId: 'topic' };
  const settings = { revision: 3, view: 'chat', count: 5 };
  const old = { default_view: 'cards', reply_count: 7, default_revision: 1,
    dossier_overrides: { view: 'cards', count: null }, dossier_settings: { revision: 1, view: 'cards', count: 7 } };
  assert.ok(learnDefaults(paging, old, settings));
  assert.equal(paging.preferences.default_view, 'cards');
  assert.equal(paging.preferences.reply_count, 5);
  assert.equal(paging.preferences.dossier_settings.revision, 3);
  applyReadingSettings(paging, { ...settings, revision: 2, count: 30 });
  assert.equal(paging.preferences.reply_count, 5);
});

test('2098 a topic newer than bootstrap chooses against the same snapshot as the checked rows', () => {
  const paging = { topicId: 'topic' }, writes = [];
  const stale = { revision: 1, view: 'cards', count: 7 };
  const latest = { revision: 2, view: 'chat', count: 5 };
  assert.ok(learnDefaults(paging, { default_revision: 0, default_view: 'chat', reply_count: 5,
    dossier_settings: latest, dossier_overrides: { view: null, count: null } }, stale));
  const items = defaultChoices(paging.preferences, args => writes.push(args));
  assert.deepEqual(items.filter(c => c.checked).map(c => c.key), ['new-chat', 'recent-5']);
  for (const key of ['new-cards', 'recent-7']) items.find(c => c.key === key).act();
  assert.deepEqual(writes, [{ view: 'cards' }, { count: 7 }]);
});

test('2098 a late topic receipt cannot undo a newer global reply count', () => {
  const paging = { topicId: 'topic' }, settings = { revision: 1, view: 'chat', count: 5 };
  const opening = { default_revision: 0, default_view: 'chat', reply_count: 5, dossier_settings: settings,
    dossier_overrides: { view: null, count: null } };
  learnDefaults(paging, opening, settings);
  const request = defaultRequest(paging, { view: 'cards' }, 'instance', { authority_id: 'a', authority_epoch: 1 }, () => 'op');
  const next = { ...settings, revision: 2, count: 30 };
  applyReadingSettings(paging, next);
  const result = { default_revision: 1, default_view: 'cards', reply_count: 5, changed: true };
  assert.ok(receiveDefault(paging, request, { ...request, recorded: true, status: 'committed', result }, next));
  assert.equal(paging.preferences.reply_count, 30);
  assert.equal(paging.preferences.default_view, 'cards');
  assert.ok(learnDefaults(paging, { ...opening, ...result, dossier_overrides: { view: 'cards', count: null } }, settings));
  assert.equal(paging.preferences.reply_count, 30);
});

test('2098 the Reading controls confirm lost replies, ignore stale results and retire with the reader', async () => {
  const element = () => ({
    dataset: {}, children: [], attrs: {},
    append(...children) { this.children.push(...children); },
    setAttribute(key, value) { this.attrs[key] = value; },
    querySelector() { return { textContent: 'Choice' }; },
    remove() { this.removed = true; },
  });
  const view = element(), count = element(), requests = [], learned = [];
  const doc = { createElement: element, querySelector: selector => selector.includes('newDossiers') ? view : count };
  const bootstrap = { instance_id: 'instance', dossier_settings: { revision: 2, view: 'cards', count: 7 } };
  let resolve, checked, fresh = { revision: 1, view: 'chat', count: 5 };
  const controller = readingSettings({ doc, bootstrap, current: () => true, changed: value => learned.push(value),
    authority: () => ({ authority_id: 'a', authority_epoch: 1 }), operationId: () => String(requests.length + 1),
    send(request, options) {
      requests.push(request);
      checked = options.onChecked;
      return new Promise(done => { resolve = done; });
    },
    refresh: async () => fresh });
  const [group, notice] = view.children, [cards, chat] = group.children;
  const five = count.children[0].children[0];
  const pending = chat.onclick();
  assert.equal(cards.attrs['aria-pressed'], 'true');
  await five.onclick();
  assert.equal(requests.length, 1);
  resolve({ ...requests[0], status: 'committed', recorded: true, operation_id: 'unrelated',
    result: { ...fresh, changed: true, revision: 3 } });
  await pending;
  assert.equal(learned.length, 0);
  assert.equal(notice.hidden, false);
  const retry = chat.onclick();
  assert.equal(requests[0], requests[1]);
  fresh = { revision: 3, view: 'chat', count: 7 };
  resolve(null);
  await retry;
  assert.equal(chat.attrs['aria-pressed'], 'true');
  assert.equal(notice.hidden, true);
  assert.deepEqual(learned, [fresh]);
  const lost = five.onclick();
  resolve(null);
  await lost;
  const confirmed = { ...fresh, revision: 4, count: 5 };
  checked({ ...requests[2], recorded: true, status: 'committed', result: { ...confirmed, changed: true } });
  assert.equal(five.attrs['aria-pressed'], 'true');
  assert.equal(count.children[1].hidden, true);
  const late = cards.onclick();
  controller.dispose();
  resolve({ ...requests[3], recorded: true, status: 'committed', result: { ...confirmed, revision: 5, view: 'cards', changed: true } });
  await late;
  assert.ok(group.removed);
  assert.deepEqual(learned.at(-1), confirmed);
});

test('2098 Reading retries retain the operation only for the same choice, authority and revision', () => {
  let serial = 0;
  const authority = { authority_id: 'a', authority_epoch: 3 }, settings = { revision: 1, view: 'cards', count: 7 };
  const send = (last, args, saved = settings, pin = authority) =>
    settingsRequest(last, saved, args, 'instance', pin, () => 'op-' + (++serial));
  const request = send(null, { count: 5 });
  assert.deepEqual(request, { v: 1, kind: 'dossier_settings.set', operation_id: 'op-1', instance_id: 'instance',
    args: { count: 5 }, expected: { authority, settings_revision: 1 }, target: {} });
  assert.equal(send(request, { count: 5 }), request);
  assert.notEqual(send(request, { view: 'chat' }).operation_id, request.operation_id);
  assert.notEqual(send(request, { count: 5 }, { ...settings, revision: 2 }).operation_id, request.operation_id);
  assert.notEqual(send(request, { count: 5 }, settings, { ...authority, authority_epoch: 4 }).operation_id, request.operation_id);
});

test('1907 topic choices use a single revision, retain an unanswered operation, reject a stale read', () => {
  const paging = { topicId: 'topic' }, authority = { authority_id: 'a', authority_epoch: 2 };
  const initial = { default_revision: 0, default_view: 'cards', reply_count: 7 };
  assert.ok(learnDefaults(paging, initial));
  for (const view of ['cards', 'chat']) for (const count of [5, 7, 15, 30]) {
    const rows = defaultChoices({ default_view: view, reply_count: count }, assert.fail);
    assert.deepEqual(rows.map(row => row.key), ['new-cards', 'new-chat', 'recent-5', 'recent-7', 'recent-15', 'recent-30']);
    for (const row of rows) assert.ok(GLYPH_NAMES.includes(row.glyph), row.key + ' needs a registered glyph');
    assert.deepEqual(rows.map(row => row.glyph), ['stack', 'conversation', 'latest', 'latest', 'latest', 'latest']);
    assert.deepEqual(rows.filter(row => row.checked).map(row => row.key), ['new-' + view, 'recent-' + count]);
  }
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
    const choices = [...first, ...last].filter(row => row.dossierView);
    assert.deepEqual(choices.map(row => [row.dossierView, row.checked]), [
      ['cards', view === 'cards'], ['chat', view === 'chat'],
    ]);
    for (const choice of choices) choice.act();
  }
  assert.deepEqual(requests, [['dossier-view', 'chat'], ['dossier-view', 'cards']]);
  const known = { level: 'open', view: 'chat', level_revision: 5 };
  assert.deepEqual(laterActs(known, { level: 'folded', view: 'cards', level_revision: 4 }), known);
});
