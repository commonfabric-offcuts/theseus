import test from 'node:test';
import assert from 'node:assert/strict';
import { coverSheet, copyOfCover, coverQuoteSource } from '../web/dossier-cover.mjs';
import { AskChoices, choiceControls, configureAskChoices, hasDismissOnlyChat, paintChoiceRows } from '../web/ask-choice-controls.mjs';
import { MessageMenu } from '../web/message-menu.mjs';
import { returnInput } from '../web/pane-keys.mjs';
import { Reader } from '../web/reader.mjs';
import { MessageWindows } from '../web/message-windows.mjs';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { TopicWheelhouse } from '../web/wheelhouse.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { question, statusWords, showGroupChats, bindChatAsk } from '../web/imessage-chats.mjs';

const agent = 'Kalyan';
const chat = {
  ask_id: 'ask', alias: 'g-abcdef123456', digest: 'abcdef123456'.padEnd(64, '0'), seq: 1, state: 'asked',
  display_name: 'Family', first_seen_ms: 1700000000000, applied_ms: 1700000060000,
  members: [{ label: 'Owner', owner: true }, { label: '+1 ··· 0012', owner: false }],
};

function fixture(initial = chat) {
  const doc = miniDocument(), timers = [], calls = [];
  doc.defaultView = { setTimeout: (callback, delay) => timers.push({ callback, delay }) };
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  const host = doc.byId('chat');
  const owner = {
    current: () => true, instanceId: 'instance',
    api: { view: async name => {
      assert.equal(name, 'imessage_chats');
      return { instance_id: 'instance', agent, chats: [owner.item] };
    } },
    item: initial,
    review: async (_key, kind, target, args, expected, confirmed) => {
      assert.equal(kind, 'imessage_chat.change');
      assert.deepEqual(target, { alias: chat.alias, digest: chat.digest });
      assert.deepEqual(expected, { chat_seq: owner.item.seq });
      assert.equal(confirmed({ result: { seq: owner.item.seq } }), false);
      calls.push(args);
      owner.item = { ...owner.item, state: { approve: 'approved', decline: 'declined', stop: 'stopping' }[args.action],
        seq: owner.item.seq + 1 };
      assert.equal(confirmed({ result: { seq: owner.item.seq } }), true);
      return true;
    },
  };
  return { host, doc, owner, timers, calls };
}

function ask(item, feed = false) {
  const f = fixture(item), { doc, host, owner } = f;
  const card = { heading: doc.createElement('strong'), hold: value => { f.held = value; } };
  const buttons = (item.members.length === 2 ? ['Read this chat', 'Not now'] : ['Dismiss']).map(words => {
    const button = doc.createElement('button');
    for (const [suffix, textContent] of [['label', words], ['suffix', '']]) {
      button.append(Object.assign(doc.createElement('span'), { className: 'ask-choice-' + suffix, textContent }));
    }
    host.append(button);
    return button;
  });
  if (feed) delete card.hold;
  f.ready = bindChatAsk(host, chat, owner, () => true, buttons, card);
  return { ...f, buttons, card, press: index => buttons[index].onclick({ stopPropagation() {} }) };
}

test('1810 enrollment names the chat, shows the masked guest and pins each greeting choice', async () => {
  assert.equal(question({ ...chat, display_name: null }, agent), 'Kalyan was added to a group chat with +1 ··· 0012');
  assert.equal(question({ ...chat, changed: true }, agent), 'Members changed in Family. Read this chat?');
  for (const greet of [true, false]) {
    const f = ask(chat);
    f.host.root = false; // The phone sheet attaches the row after the first read.
    await f.ready;
    assert.equal(f.card.heading.textContent, 'Kalyan was added to a group chat · Family');
    assert.match(f.host.text, /\+1 ··· 0012 · not in Theseus, no access/);
    const check = f.host.querySelector('input');
    assert.equal(check.checked, true);
    assert.equal(f.buttons[0].text, 'Read and say hello');
    check.checked = greet;
    check.onchange();
    assert.equal(f.buttons[0].text, greet ? 'Read and say hello' : 'Read this chat');
    await f.press(0);
    assert.deepEqual(f.calls, []);
    f.host.root = true;
    await Promise.all([f.press(0), f.press(0)]);
    assert.deepEqual(f.calls, [{ action: 'approve', greet }]);
    assert.equal(f.host.querySelector('.chat-state').text, 'Setting up…');
    assert.equal(f.timers.length, 1);
  }
});

test('1810 an ambiguous pair cannot greet and a larger group offers only dismissal', async () => {
  const pair = ask({ ...chat, ambiguous: true });
  await pair.ready;
  assert.equal(pair.host.querySelector('input'), null);
  assert.match(pair.host.text, /Same people as another chat/);
  await pair.press(0);
  assert.deepEqual(pair.calls, [{ action: 'approve', greet: false }]);
  const large = ask({ ...chat, members: [...chat.members, { label: 'another' }] });
  await large.ready;
  assert.equal(large.card.heading.textContent, 'Kalyan reads chats with you and one other person for now.');
  assert.equal(large.host.querySelector('input'), null);
  await large.press(0);
  assert.deepEqual(large.calls, [{ action: 'decline', greet: false }]);
});

test('1810 reading survives every greeting outcome without a retry button', async () => {
  for (const [greeting, message] of [['uncertain', 'The hello may not have sent. Check Messages.'],
    ['refused', "Couldn't say hello."], ['ambiguous', "Couldn't say hello: two chats with the same people"], ['sent', '']]) {
    const item = { ...chat, state: 'applied', greeting };
    const f = ask(item);
    await f.ready;
    assert.ok(f.buttons.every(b => b.disabled));
    assert.ok(f.host.querySelector('.chat-state').text.endsWith(message));
    assert.match(statusWords(item, agent, true), /^Reading · with \+1 ··· 0012 · since /);
    assert.doesNotMatch(statusWords(item, agent, true), /hello/);
    assert.equal(f.timers.length, 1);
  }
});

test('1810 Settings distinguishes same-name chats before consent and binds the chosen guest', async () => {
  const { host, owner } = fixture();
  const other = { ...chat, alias: 'g-123456abcdef', digest: '123456abcdef'.padEnd(64, '0'),
    members: [chat.members[0], { label: '+1 ··· 0085', owner: false }] };
  const unnamed = { ...chat, display_name: null };
  owner.api.view = async () => ({ instance_id: 'instance', agent, chats: [chat, other, unnamed] });
  const targets = [];
  owner.review = async (_key, _kind, target) => { targets.push(target); throw Error('offline'); };
  await showGroupChats(host, owner, () => true);
  const rows = host.querySelectorAll('.chat-setting');
  assert.equal(rows[2].querySelector('strong').text, 'Chat with +1 ··· 0012');
  assert.match(rows[2].querySelector('.chat-state').text, /^Not now · first seen /);
  for (const [index, item] of [chat, other].entries()) {
    const row = rows[index], line = row.querySelector('.chat-state'), guest = item.members[1].label;
    assert.equal(row.querySelector('strong').text, 'Family');
    assert.ok(line.text.startsWith('Not now · with ' + guest + ' · first seen '));
    const press = row.querySelector('button').onclick();
    assert.ok(line.text.startsWith('Setting up… · with ' + guest + ' · first seen '));
    await press;
    assert.ok(line.text.includes(guest));
    assert.deepEqual(targets[index], { alias: item.alias, digest: item.digest });
  }
  assert.match(statusWords({ ...chat, members: [chat.members[0], { label: 'Sam' }] }, agent, true),
    /^Not now · with Sam · first seen /);
});

test('1810 look-alikes block consent and retry in every view while preserving Not now and Stop', async () => {
  for (const label of ['+1 ··· 0012', 'a···@e···.test']) for (const display_name of ['Family', null]) {
    const item = { ...chat, display_name, members: [chat.members[0], { label, owner: false }], lookalike: 'candidate' };
    assert.equal(statusWords({ ...item, lookalike: 'absent' }, agent), 'This chat is no longer available.');
    for (const state of ['asked', 'declined', 'stopped', 'failed', 'applied']) {
      const row = { ...item, state, at_ms: chat.first_seen_ms, error: 'write_failed' };
      const settings = fixture(row);
      await showGroupChats(settings.host, settings.owner, () => true);
      assert.match(settings.host.text, /first seen .*\d:\d\d/);
      assert.ok(settings.host.text.includes(label));
      if (state === 'applied') {
        const stop = settings.host.querySelector('button');
        assert.equal(stop.text, 'Stop reading');
        await stop.onclick();
        assert.deepEqual(settings.calls, [{ action: 'stop', greet: false }]);
        continue;
      }
      assert.equal(settings.host.querySelector('button'), null);
      assert.match(settings.host.text, /remove Kalyan from the other in Messages/);
      if (!['asked', 'failed'].includes(state)) continue;
      for (const feed of [true, false]) {
        const f = ask(row, feed);
        await f.ready;
        assert.equal(f.host.querySelector('input'), null);
        assert.equal(f.buttons[0].hidden, true);
        assert.equal(f.buttons[0].disabled, true);
        assert.match(f.host.text, /First seen .*\d:\d\d/);
        assert.match(f.host.text, /remove Kalyan from the other in Messages/);
        await f.press(0);
        assert.deepEqual(f.calls, []);
        if (state === 'asked') {
          assert.equal(f.buttons[1].disabled, false);
          await f.press(1);
          assert.deepEqual(f.calls, [{ action: 'decline', greet: false }]);
        }
      }
    }
  }
});

test('1810 a missing chat removes Read, Retry and hello after a stale tap in Settings or an Ask', async () => {
  for (const [display_name, label] of [['Family', '+1 ··· 0012'], [null, 'a···@e···.test']]) {
    for (const state of ['asked', 'declined', 'stopped', 'failed']) {
      const row = { ...chat, display_name, state, members: [chat.members[0], { label, owner: false }],
        error: state === 'failed' ? 'reader_not_ready' : null };
      const disappear = owner => async () => {
        owner.item = { ...row, lookalike: 'absent' };
        throw Object.assign(Error('stale'), { code: 'REVISION_CONFLICT' });
      };
      const settings = fixture(row);
      settings.owner.review = disappear(settings.owner);
      await showGroupChats(settings.host, settings.owner, () => true);
      const button = settings.host.querySelector('button');
      assert.equal(button.text, state === 'failed' ? 'Try again' : 'Read this chat');
      await button.onclick();
      assert.equal(settings.host.querySelector('button'), null);
      assert.ok(settings.host.text.includes(label));
      assert.ok(settings.host.text.includes('This chat is no longer available.'));
      if (!['asked', 'failed'].includes(state)) continue;
      for (const feed of [false, true]) {
        const f = ask(row, feed);
        await f.ready;
        f.owner.review = disappear(f.owner);
        await f.press(0);
        assert.equal(f.host.querySelector('.chat-state').text, 'This chat is no longer available.');
        assert.equal(f.buttons[0].hidden, true);
        assert.equal(f.buttons[0].disabled, true);
        assert.equal(f.host.querySelector('input'), null);
        assert.ok(f.host.text.includes(label));
        if (state === 'asked') assert.equal(f.buttons[1].disabled, false);
      }
    }
  }
});

test('1810 a new look-alike blocks a stale Ask even if its own sequence did not change', async () => {
  const f = ask(chat);
  await f.ready;
  f.owner.review = async () => {
    f.owner.item = { ...chat, lookalike: 'reading' };
    throw Object.assign(Error('stale'), { code: 'REVISION_CONFLICT' });
  };
  await f.press(0);
  assert.equal(f.buttons[0].hidden, true);
  assert.equal(f.host.querySelector('input'), null);
  assert.match(f.host.text, /Stop that one in Settings › Group chats/);
  assert.equal(f.buttons[1].disabled, false);
});

test('1810 Settings offers retry for exactly two reader errors and stop only after activation', async () => {
  for (const [state, error, expected] of [['applied', null, 'Stop reading'], ['stopping'], ['approved'],
    ['stopped', null, 'Read this chat'], ['asked', null, 'Read this chat'], ['declined', null, 'Read this chat'],
    ['failed', 'write_failed', 'Try again'], ['failed', 'reader_not_ready', 'Try again'],
    ['failed', 'digest_mismatch'], ['failed', 'candidate_gone'], ['failed', 'too_many_members'], ['failed', 'not_enrolled']]) {
    const f = fixture({ ...chat, state, error, at_ms: 1700000060000 });
    await showGroupChats(f.host, f.owner, () => true);
    const button = f.host.querySelector('button');
    assert.equal(button?.text, expected);
    assert.match(f.host.querySelector('.chat-state').text, / · with \+1 ··· 0012/);
    assert.doesNotMatch(f.host.text, /undefined/);
    if (!button) continue;
    await button.onclick();
    assert.deepEqual(f.calls, [{ action: state === 'applied' ? 'stop' : 'approve', greet: false }]);
    assert.match(f.host.text, /Setting up…/);
  }
});

test('1810 Not now confirms no reading or greeting and points to Settings without a new action', async () => {
  const f = ask(chat);
  await f.ready;
  await f.press(1);
  assert.deepEqual(f.calls, [{ action: 'decline', greet: false }]);
  assert.equal(f.host.querySelector('.chat-state').text,
    'Not now. Nothing was read or sent. You can change this in Settings › Group chats.');
  assert.equal(f.host.querySelector('.chat-state').querySelector('button'), null);
  assert.match(statusWords(f.owner.item, agent, true), /^Not now · with \+1 ··· 0012 · first seen /);
  assert.doesNotMatch(statusWords({ ...f.owner.item, members: [...chat.members, { label: 'another' }] }, agent), /Settings/);
});

test('1810 a stale card redraws the current chat and waits for another explicit choice', async () => {
  const f = ask({ ...chat, changed: true });
  await f.ready;
  const hello = f.host.querySelector('input');
  hello.checked = false;
  hello.onchange();
  const review = f.owner.review;
  f.owner.review = async () => {
    f.owner.item = { ...chat, seq: 2, changed: false };
    throw Object.assign(Error('stale'), { code: 'REVISION_CONFLICT' });
  };
  await f.press(0);
  assert.equal(f.card.heading.textContent, 'Kalyan was added to a group chat · Family');
  assert.equal(f.host.querySelector('.chat-state').text, 'This chat changed. Check it and choose again.');
  assert.equal(f.host.querySelector('input').checked, false);
  assert.equal(f.buttons[0].text, 'Read this chat');
  assert.ok(f.buttons.every(b => !b.disabled));
  assert.deepEqual(f.calls, []);
  f.owner.review = review;
  await f.press(0);
  assert.deepEqual(f.calls, [{ action: 'approve', greet: false }]);
});

test('1810 a transport failure does not look like a fresh choice', async () => {
  const f = ask(chat);
  await f.ready;
  f.owner.review = async () => { throw Error('offline'); };
  await f.press(0);
  assert.match(f.host.querySelector('.chat-state').text, /Couldn’t confirm the change/);
  assert.ok(f.buttons.every(b => b.disabled));
});

test('1810 a feed heading owns the full title and the selected chip shows the posted label', async () => {
  const f = ask(chat, true);
  await f.ready;
  assert.equal(f.card.heading.textContent, 'Kalyan was added to a group chat · Family');
  assert.equal(f.host.querySelector('.chat-title'), null);
  await f.press(0);
  assert.deepEqual(f.calls, [{ action: 'approve', greet: true }]);
  const group = choiceControls(f.doc, {
    ask_id: 'ask', actor_id: 'owner', revision: 1, text: 'Kalyan was added to a group chat.',
    options: ['Read this chat', 'Not now'], default: 'Read this chat',
    answer: { kind: 'choice', ordinal: 0, option: 'Read and say hello' },
  }, { readOnly: true });
  assert.equal(group.querySelector('.ask-choice-label').text, '✓ Read and say hello');
});

test('1810 the dossier shows one private heading without making it a shared quote or copy', async () => {
  const { doc, owner } = fixture();
  doc.getSelection = () => null;
  const text = 'Kalyan was added to a group chat.';
  const wait = { ask_id: chat.ask_id, actor_id: 'owner', revision: 1, text, can_choose: true,
    group_chat: true, options: ['Read this chat', 'Not now'], default: 'Read this chat' };
  const cover = { root_id: chat.ask_id, owner: 'owner', revision: 1, waiting: [wait] };
  const context = { viewer: 'owner', topicId: 'topic', nameOf: id => id,
    choices: { ...owner, human: false, learn() {} } };
  const sheet = coverSheet(doc, cover, context);
  await new Promise(resolve => setImmediate(resolve));
  const heading = sheet.querySelector('.cover-wait-question');
  assert.equal(heading.textContent, 'Kalyan was added to a group chat · Family');
  assert.equal(sheet.querySelector('.chat-title'), null);
  assert.equal(coverQuoteSource(heading), null);
  assert.equal(wait.text, text);
  assert.doesNotMatch(copyOfCover(sheet)(), /Family/);
  const ordinary = coverSheet(doc, { ...cover, waiting: [{ ...wait, group_chat: false }] },
    { ...context, readOnly: true });
  assert.equal(ordinary.querySelector('.cover-wait-question').dataset.coverQuotePart, 'wait.0');
  assert.doesNotMatch(ordinary.text, /Family/);
});

const turn = () => new Promise(resolve => setImmediate(resolve));
const notice = { ...chat, members: [...chat.members, { label: 'another' }] };
function noticeFixture(t, item, group = true) {
  const { owner, calls } = fixture(item);
  const choices = new AskChoices(owner);
  choices.review = owner.review;
  configureAskChoices(() => choices);
  t.after(() => configureAskChoices(null));
  const options = item === notice ? ['Dismiss'] : ['Read this chat', 'Not now'];
  const wait = { kind: 'ask', ask_id: 'ask', message_id: 'ask', actor_id: 'owner', author_id: 'agent',
    revision: 1, text: 'Kalyan was added to a group chat.', sent_ms: chat.first_seen_ms,
    can_choose: true, group_chat: group, options, default: options[0] };
  const doc = escapeDocument();
  doc.defaultView.setTimeout = () => {};
  return { doc, wait, calls, choices };
}

function checkActions(host, wait) {
  const buttons = host.querySelectorAll('button[data-option]');
  assert.deepEqual(buttons.map(button => button.dataset.option), wait.options);
  assert.ok(buttons.every(button => !button.disabled && !button.hidden && typeof button.onclick === 'function'));
  const only = wait.group_chat && wait.options.length === 1;
  assert.equal(host.querySelectorAll('.ask-snooze').length, only ? 0 : 1);
  assert.equal(host.querySelectorAll('.ask-choice-other:not(.ask-snooze)').length, only ? 0 : 1);
  assert.equal(host.querySelector('.wh-reply, .cover-wait-reply'), null);
  if (only) {
    assert.deepEqual(host.querySelectorAll('button.ask-choice-chip'), buttons);
    assert.equal(buttons[0].querySelector('.ask-choice-label').textContent, 'Dismiss');
    assert.equal(host.querySelector('input, .for-you-check-corner, .for-you-still-needed, .ask-review-trigger'), null);
  }
}

test('1810 a signed-in owner gets only Dismiss on a large group, including after repaint', async t => {
  // The same single option on an ordinary Ask must keep its normal actions.
  for (const [item, group] of [[notice, true], [chat, true], [notice, false]]) {
    const { doc, wait, choices } = noticeFixture(t, item, group);
    assert.equal(hasDismissOnlyChat([wait], 'owner'), group && item === notice);
    assert.equal(hasDismissOnlyChat([wait], 'other'), false);
    const check = { author_id: 'agent', reader_id: 'owner', can_check: true, sent_ms: wait.sent_ms };
    const cover = { root_id: 'ask', owner: 'owner', revision: 1, waiting: [{ ...wait, check }] };
    const context = { viewer: 'owner', topicId: 'topic', nameOf: id => id, choices, reviewReply() {} };
    const record = doc.createElement('div');
    const ask = { id: 'ask', revision: 1, sent_ms: wait.sent_ms, body: wait.text,
      question: { state: 'waiting', waiting_on: ['owner'], can_answer_by_reply: true } };
    const feed = Object.assign(Object.create(ForYouWindow.prototype), {
      doc, reader: 'owner', nameOf: id => id, colorOf: () => null, available: () => true,
      rows: new Map(), readRows: new Map(), listeners: new AbortController(), now: Date.now,
    });
    let sheet;
    for (const tier of ['fresh', 'yellow']) {
      sheet = coverSheet(doc, cover, context, sheet);
      paintChoiceRows(record, [wait], context, { ask, checks: [check], showQuestion: tier === 'fresh' });
      const row = feed.drawRow({ root_id: 'ask', topic_id: 'topic', title: 'Chats', topic_title: 'Project', wait }, tier);
      feed.rows.set('ask', row);
      doc.body.replaceChildren(sheet, record, row.element);
      await turn();
      for (const host of [sheet, record, row.element]) checkActions(host, wait);
    }
  }
});

test('1810 topic and outcome summaries keep Dismiss through More, refresh, Less and depth changes', async t => {
  for (const [key, value] of Object.entries({
    localStorage: { getItem: () => null, setItem() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
  })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => prior ? Object.defineProperty(globalThis, key, prior) : delete globalThis[key]);
  }
  for (const outcome of [false, true]) {
    const { doc, wait, calls } = noticeFixture(t, notice);
    const page = doc.createElement('div');
    doc.body.append(page);
    const item = { id: 'ask', topic_id: 'topic', revision: 1, intent: 'ask', body: wait.text,
      question: { state: 'waiting', waiting_on: ['owner'], choice_rows: [wait] }, stack_position: { root_id: 'ask' } };
    const view = new TopicWheelhouse({
      ...(outcome ? { workspaceId: 'outcome' } : { topicId: 'topic' }), viewer: 'owner',
      bootstrap: { instance_id: 'instance', actor: 'owner', authority: {} }, authority: () => ({}),
      current: () => true, hold: paint => paint(), nameOf: id => id, pill: () => '', feedRows: async () => [],
      context: () => ({ topic: { id: 'topic' }, participants: [] }),
      read: async (name, args) => {
        if (name === 'topic_messages') return { items: [item] };
        if (name === 'source') return { ...item, source_ref: args };
        if (name === 'workspace_topics' || name === 'releases') return { items: [] };
        return { ...args, asks: [{ actor_id: 'owner', topic_id: 'topic', message_id: 'ask', by: 'agent' }],
          pulse: { writer_id: 'agent', written_ms: Date.now(), headline: 'Chats', moves: [] },
          activity: { start_ms: 0, end_ms: 86400000, buckets: Array(24).fill(0), dossier_births_ms: [] } };
      },
    });
    const check = async () => {
      await turn();
      checkActions(page.querySelector('.wh-wait'), wait);
    };
    view.showFeed(page);
    await check();
    if (!outcome) {
      page.querySelector('.wh-disclosure').click();
      await check();
      view.refresh();
      await check();
      assert.equal(page.querySelector('.wh-disclosure').textContent, 'Less');
      page.querySelector('.wh-disclosure').click();
      await check();
      assert.equal(page.querySelector('.wh-disclosure').textContent, 'More');
    }
    page.querySelector('.wh-depth').click();
    await check();
    assert.equal(page.querySelector('.wh-depth').getAttribute('aria-expanded'), String(!outcome));
    view.refresh();
    await check();
    await page.querySelector('button[data-option]').onclick({ stopPropagation() {} });
    assert.deepEqual(calls, [{ action: 'decline', greet: false }]);
    view.clear();
  }
});

test('1810 repainting a notice removes Record and window Reply while keeping reactions and ordinary replies', t => {
  const { doc, wait } = noticeFixture(t, notice);
  const card = doc.createElement('article'), item = { id: 'ask', author_id: 'agent' };
  card.dataset.id = item.id;
  card.className = 'message-card lit';
  card.matches = selector => selector === '.message-card, .fold-line, .stack-toggle';
  doc.body.append(card);
  card.focus();
  const calls = [], menu = Object.assign(Object.create(MessageMenu.prototype), {
    returnInput: returnInput(doc),
    doc, viewer: 'owner', host: doc.body, lit: card, item: () => item, acted() {},
    buttons: { reply: doc.createElement('button') },
    inlineReply: () => calls.push('reply'), quote: () => calls.push('quote'),
    returnHost: () => ({ querySelectorAll: () => [card] }), passages: { chosen: () => null },
  });
  const win = { doc, viewer: 'owner', messages: () => new Map([[item.id, item]]) };
  const enter = { key: 'Enter', target: card, preventDefault() {}, stopPropagation() {} };
  for (const [row, allowed] of [[null, true], [wait, false], [{ ...wait, group_chat: false }, true],
    [wait, false], [{ ...wait, options: ['Read this chat', 'Not now'] }, true]]) {
    item.question = row && { state: 'waiting', choice_rows: [row] };
    menu.paintCardReactions(card, item);
    assert.equal(Boolean(card.querySelector('.message-card-reply')), allowed);
    assert.ok(card.querySelector('[data-react=thumb]'));
    const actions = MessageWindows.prototype.replyActions.call(win, item.id);
    assert.equal(actions.reply.hidden, !allowed);
    assert.equal(actions.footerActions.hidden, false);
    menu.act('reply');
    menu.passages.chosen = () => null;
    assert.equal(menu.returnKey(enter), true);
    menu.passages.chosen = () => ({ text: 'selected words' });
    assert.equal(menu.returnKey(enter), true);
    assert.deepEqual(calls.splice(0), allowed ? ['reply', 'reply', 'quote'] : []);
  }
});

test('1810 Reader refuses writing, selection and send only on the addressed group notice', async t => {
  const { doc, wait } = noticeFixture(t, notice);
  const ref = { kind: 'message', id: 'ask' }, dialog = doc.createElement('dialog');
  const reader = Object.assign(Object.create(Reader.prototype), {
    dialog, askChoicesHost: doc.createElement('div'), callbacks: { actor: () => 'owner', writes: () => true }, mode: 'reply', sessions: { reply: {} },
    field: doc.createElement('textarea'), held: { excerpt: 'selected words' },
  });
  reader.field.value = 'saved';
  for (const [row, blocked] of [[wait, true], [{ ...wait, actor_id: 'another' }, false],
    [wait, true], [{ ...wait, group_chat: false }, false], [null, false]]) {
    reader.source = { source_ref: ref, question: row && { choice_rows: [row] } };
    reader.paintAskChoices(reader.source);
    assert.equal(dialog.hasAttribute('data-dismiss-only-chat'), blocked);
    assert.equal(reader.writes(), !blocked);
    assert.equal(reader.reply(ref), !blocked);
    if (blocked) {
      assert.equal(reader.quotable, false);
      reader.quote('selected words');
      await reader.send(false);
      assert.equal(reader.field.value, 'saved');
    }
  }
});
