// Thumbs-up and go-ahead answers on a card (docs/thumbs.md), below the browser:
// what the page takes from Core's reactions, and the line each card carries.
// tests/topic_reading_native.mjs presses the same line and the message bar in
// Chrome and WebKit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { Reactions, reactionsOf, paintReactions, mayThumb, mayAnswer, learnReactions } from '../web/reactions.mjs';
import { revisionOf } from '../web/message-edit-writing.mjs';
import { MessageMenu } from '../web/message-menu.mjs';
import { adoptWordsRevision } from '../web/message-format.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { AttemptError } from '../web/api.mjs';
import { emojiMatches, refreshEmojiPicker } from '../web/emoji-picker.mjs';
import { categories } from '../web/data/emoji-picker-data.mjs';

const reactions = more => ({ version: 3, thumbs: [], answers: [], thumb_revision: 1, answer_revision: 0, ...more });

test('reaction repaint needs no picker on the reader’s own message', () => {
  assert.doesNotThrow(() => refreshEmojiPicker());
});

test('emoji search uses name and CLDR word prefixes across the nine categories', () => {
  const catalog = categories.flatMap(([, emoji]) => emoji);
  assert.equal(categories.length, 9);
  assert.equal(new Set(catalog.map(([emoji]) => emoji)).size, catalog.length);
  assert.ok(catalog.every(([emoji]) => !/[🏻-🏿]/u.test(emoji)));
  assert.deepEqual(emojiMatches(catalog, 'TADA').map(([emoji]) => emoji), ['🎉']);
  assert.ok(emojiMatches(catalog, 'laugh tears').some(([emoji]) => emoji === '😂'));
  assert.ok(!emojiMatches(catalog, 'ada').some(([emoji]) => emoji === '🎉'), 'a substring inside a keyword is not a prefix');
  assert.deepEqual(emojiMatches(catalog, '❤').map(([emoji]) => emoji), ['❤️']);
});

function suggestionFixture() {
  const storage = () => {
    const values = new Map();
    return { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  };
  const win = { localStorage: storage(), sessionStorage: storage() };
  const doc = { defaultView: win }, reads = [];
  const api = { view(name, args, options) {
    assert.equal(name, 'emoji_suggestions');
    assert.equal(options.readClass, 'background');
    const gate = Promise.withResolvers();
    reads.push(gate);
    return gate.promise;
  } };
  const owner = options => new Reactions({ viewer: 'me', instanceId: 'one', doc, api, ...options });
  const settle = async (index, emoji, instance_id = 'one') => {
    reads[index].resolve({ instance_id, emoji });
    await new Promise(setImmediate);
  };
  return { win, reads, owner, settle };
}

test('first picker open loads suggestions once across topics and reloads, scoped to this viewer session', async () => {
  const { win, reads, owner, settle } = suggestionFixture();
  const first = owner(), second = owner();
  assert.equal(reads.length, 0, 'topic loads do not read suggestions');
  assert.deepEqual(first.suggestions(), []);
  assert.deepEqual(second.suggestions(), []);
  assert.equal(reads.length, 1, 'both pickers share the first read');
  await settle(0, ['🐙', '❤', '❤️', 'bogus']);
  const saved = [['🐙', 'octopus'], ['❤️', 'red heart']];
  assert.deepEqual(second.suggestions(), saved);
  assert.deepEqual(owner({ doc: { defaultView: win } }).suggestions(), saved);
  assert.equal(reads.length, 1);
  assert.deepEqual(owner({ session: () => 'new-login' }).suggestions(), saved);
  assert.equal(reads.length, 2, 'another login uses the device row and refreshes once');
  assert.deepEqual(owner({ viewer: 'someone-else' }).suggestions(), []);
  assert.deepEqual(owner({ instanceId: 'two' }).suggestions(), []);
  assert.equal(reads.length, 4);
});

test('a delayed suggestion answer cannot seed another login on the same page', async () => {
  const { owner, reads, settle } = suggestionFixture();
  let login = 'first';
  const reader = owner({ session: () => login });
  reader.suggestions();
  login = 'second';
  await settle(0, ['🐙']);
  assert.deepEqual(reader.suggestions(), []);
  await settle(1, ['🌻']);
  assert.deepEqual(reader.suggestions(), [['🌻', 'sunflower']]);
  assert.equal(reads.length, 2);
});

test('a retired picker cannot replace the new row, even with storage blocked', async () => {
  const { win, owner, reads, settle } = suggestionFixture();
  for (const key of ['localStorage', 'sessionStorage']) Object.defineProperty(win, key, { get() { throw Error('Blocked'); } });
  let active = true;
  const old = owner({ current: () => active });
  old.suggestions();
  active = false;
  const next = owner();
  assert.deepEqual(next.suggestions(), []);
  await settle(1, ['🌻']);
  await settle(0, ['🐙']);
  assert.deepEqual(owner().suggestions(), [['🌻', 'sunflower']]);
  assert.equal(reads.length, 2);
});

test('invalid or wrong-instance suggestions retry on next open, valid empty rows stay cached', async () => {
  const { win, reads, owner, settle } = suggestionFixture();
  win.localStorage.getItem = () => '{';
  const reader = owner();
  assert.deepEqual(reader.suggestions(), []);
  await settle(0, ['🐙'], 'other');
  assert.deepEqual(reader.suggestions(), []);
  await settle(1, [1]);
  assert.deepEqual(reader.suggestions(), []);
  await settle(2, []);
  assert.deepEqual(owner().suggestions(), []);
  assert.equal(reads.length, 3);
});

test('only recorded changes after the first open refresh the row, with retry on failure', async () => {
  const { owner, reads, settle, win } = suggestionFixture();
  const item = { id: 'm', reactions: reactions({ emoji_revisions: {} }) };
  let committed = true;
  const client = owner({ authority: () => ({ authority_id: 'a', authority_epoch: 1 }) });
  const view = client.api.view;
  client.api.view = (name, ...args) => name === 'reactions' ? Promise.reject(Error('Lost confirmation read')) : view(name, ...args);
  let revision = 0;
  client.api.command = async request => ({ ...request, recorded: true, status: committed ? 'committed' : 'refused',
    result: { message_id: 'm', emoji: '🌻', reacted: request.args.reacted, emoji_revision: ++revision } });
  await client.react(item, '🌻', true);
  assert.equal(reads.length, 0, 'an existing chip does not start a picker session');
  assert.deepEqual(client.suggestions(), []);
  await client.react(item, '🌻', false);
  assert.equal(reads.length, 2);
  await settle(1, ['🌻']);
  await settle(0, ['🐙']);
  assert.deepEqual(client.suggestions(), [['🌻', 'sunflower']]);
  committed = false;
  await assert.rejects(client.react(item, '🌻', true));
  assert.equal(reads.length, 2, 'refused writes do not refresh');
  committed = true;
  await client.react(item, '🌻', true);
  reads[2].reject(Error('Busy'));
  await new Promise(setImmediate);
  const reload = owner({ doc: { defaultView: win } });
  assert.deepEqual(reload.suggestions(), [['🌻', 'sunflower']]);
  assert.equal(reads.length, 4, 'a failed refresh retries at the next open after reload');
});

test('an acknowledged emoji stays painted through a lost confirmation read and supplies its revision to the next press', async () => {
  const authority = { authority_id: 'a', authority_epoch: 1 };
  const item = { id: 'm', reactions: reactions({ emoji: [], emoji_revisions: {} }) };
  const requests = [];
  const gate = Promise.withResolvers();
  const acts = new Reactions({ instanceId: 'i', viewer: 'tony', authority: () => authority, api: {
    command: async request => {
      requests.push(request);
      if (requests.length === 1) await gate.promise;
      return { instance_id: 'i', operation_id: request.operation_id, kind: request.kind, recorded: true,
        status: 'committed', result: { message_id: 'm', emoji: '🎉', reacted: request.args.reacted, emoji_revision: requests.length } };
    },
    view: async () => { throw Error('Lost reactions response'); },
  } });
  const adding = acts.react(item, '🎉', true);
  assert.equal(acts.emojiFeedback(item)[0].reacted, true);
  assert.equal(acts.emojiFeedback(item)[0].revision, null);
  gate.resolve();
  await adding;
  assert.equal(acts.emojiFeedback(item)[0].revision, 1);
  await acts.react(item, '🎉', false);
  assert.deepEqual(requests.map(request => request.expected.emoji_revision), [0, 1]);
  assert.equal(acts.emojiFeedback(item)[0].reacted, false);
  assert.deepEqual(acts.emojiFeedback({ ...item, reactions: reactions({ emoji_revisions: { '🎉': 2 } }) }), []);
});

test('a message\'s reactions are what Core said, none when it said nothing, and a malformed answer is refused', () => {
  assert.deepEqual(reactionsOf({}), { version: 0, thumbs: [], answers: [], thumb_revision: 0, answer_revision: 0 });
  assert.equal(Object.isFrozen(reactionsOf(undefined)), true, 'the empty value is shared, so frozen');
  const said = reactions({ thumbs: [{ actor_id: 'dan' }] });
  assert.equal(reactionsOf({ reactions: said }), said);
  for (const bad of [null, {}, reactions({ version: -1 }), reactions({ version: 1.5 }), reactions({ thumbs: null }), reactions({ answers: {} }),
    reactions({ thumb_revision: '1' }), reactions({ answer_revision: undefined })]) {
    assert.throws(() => reactionsOf({ reactions: bad }), /malformed/, JSON.stringify(bad));
  }
});

test('anyone thumbs up another\'s message, and only a person it asks answers a go-ahead', () => {
  assert.equal(mayThumb({ author_id: 'aim-core' }, 'tony'), true);
  assert.equal(mayThumb({ author_id: 'tony' }, 'tony'), false, 'never one\'s own');
  assert.equal(mayThumb(null, 'tony'), false);
  const ask = { author_id: 'aim-core', go_ahead: true, addressees: ['tony'] };
  assert.equal(mayAnswer(ask, 'tony', 'human'), true);
  assert.equal(mayAnswer(ask, 'tony', 'agent'), false, 'an agent never answers');
  assert.equal(mayAnswer(ask, 'dan', 'human'), false, 'a person it does not ask');
  assert.equal(mayAnswer({ ...ask, go_ahead: false }, 'tony', 'human'), false, 'not a go-ahead ask');
  assert.equal(mayAnswer({ ...ask, addressees: undefined }, 'tony', 'human'), false, 'asks no one');
});

const card = () => { const doc = miniDocument(); return { doc, card: doc.createElement('button') }; };
const line = c => c.querySelector(':scope > .message-reactions');
const parts = c => line(c)?.children.map(part => [part.className, part.text, part.dataset.react ?? null]) ?? null;

test('a card\'s line counts its thumbs-up, names who, and offers the reader\'s own 👍 as a press', () => {
  const { doc, card: c } = card();
  const item = { id: 'm', author_id: 'aim-core', reactions: reactions({ thumbs: [{ actor_id: 'dan' }, { actor_id: 'tony' }] }) };
  paintReactions(c, item, 'tony', 'human', doc);
  assert.deepEqual(parts(c), [['reaction-count mine', '👍 2dan, You', 'thumb']]);
  assert.equal(line(c).children[0].getAttribute('aria-label'), 'Thumbs-up: dan, you. Press to take yours off.');
  assert.equal(line(c).children[0].tagName, 'BUTTON');
  assert.equal(line(c).children[0].getAttribute('aria-pressed'), 'true');
  assert.equal(line(c).children[0].getAttribute('aria-label'), 'Thumbs-up: dan, you. Press to take yours off.');
  // Read by someone who has not thumbed it: not theirs.
  const { doc: d2, card: other } = card();
  paintReactions(other, item, 'eve', 'human', d2);
  assert.deepEqual(parts(other), [['reaction-count', '👍 2dan, tony', 'thumb']]);
  assert.equal(line(other).children[0].getAttribute('aria-label'), 'Thumbs-up: dan, tony. Press to add yours.');
  assert.equal(line(other).children[0].getAttribute('aria-pressed'), 'false');
  // The author's own message: the count reads, but is no press.
  const { doc: d3, card: own } = card();
  paintReactions(own, item, 'aim-core', 'agent', d3);
  assert.deepEqual(parts(own), [['reaction-count', '👍 2dan, tony', null]]);
  assert.equal(line(own).children[0].getAttribute('aria-label'), 'Thumbs-up: dan, tony.');
  assert.equal(line(own).children[0].tagName, 'SPAN');
});

test('compact thumb chips use registered names for reactors missing from the page roster', () => {
  const { doc, card: c } = card();
  const archived = { actor_id: 'archived-reviewer', actor_name: 'Archive reviewer' };
  const item = { id: 'm', author_id: 'aim-core', reactions: reactions({ thumbs: [archived] }) };
  const options = { nameOf: () => 'Someone' };
  paintReactions(c, item, 'tony', 'human', doc, null, options);
  assert.equal(line(c).children[0].querySelector('.reaction-who').textContent, 'Archive reviewer');
  assert.equal(line(c).children[0].getAttribute('aria-label'), 'Thumbs-up: Archive reviewer. Press to add yours.');

  const theirThumb = { actor_id: 'tony' };
  const updated = { ...item, reactions: reactions({ version: 4, thumbs: [archived, theirThumb] }) };
  paintReactions(c, updated, 'tony', 'human', doc, null, options);
  assert.equal(line(c).children[0].querySelector('.reaction-who').textContent, 'Archive reviewer, You');
  assert.equal(line(c).children[0].getAttribute('aria-label'), 'Thumbs-up: Archive reviewer, you. Press to take yours off.');
});

test('a go-ahead ask offers the person it asks ✅ and 🚫, marks their answer, and says what others answered', () => {
  const ask = more => ({ id: 'a', author_id: 'aim-core', go_ahead: true, addressees: ['tony', 'dan'], reactions: reactions(more) });
  const paint = (item, viewer, kind = 'human') => {
    const { doc, card: c } = card();
    paintReactions(c, item, viewer, kind, doc);
    return parts(c).filter(([name]) => name.startsWith('reaction-choice') || name === 'reaction-said');
  };
  assert.deepEqual(paint(ask(), 'tony'), [['reaction-choice', '✅ Go ahead', 'yes'], ['reaction-choice', "🚫 Don't", 'no']]);
  assert.deepEqual(paint(ask({ answers: [{ actor_id: 'tony', answer: 'no' }] }), 'tony'),
    [['reaction-choice', '✅ Go ahead', 'yes'], ['reaction-choice mine', '✓ Don’t', 'no']], 'their own answer marked, not listed');
  assert.deepEqual(paint(ask({ answers: [{ actor_id: 'dan', answer: 'yes' }, { actor_id: 'tony', answer: 'yes' }] }), 'tony'),
    [['reaction-choice mine', '✓ Go ahead', 'yes'], ['reaction-choice', "🚫 Don't", 'no'], ['reaction-said', '✅ dan', null]]);
  // Someone it does not ask sees what was said, or that it asks, and no choice.
  assert.deepEqual(paint(ask(), 'eve'), [['reaction-said', 'Asks for a go-ahead', null]]);
  assert.deepEqual(paint(ask({ answers: [{ actor_id: 'tony', answer: 'no' }] }), 'eve'), [['reaction-said', '🚫 tony', null]]);
  assert.deepEqual(paint(ask(), 'tony', 'agent'), [['reaction-said', 'Asks for a go-ahead', null]], 'an agent it names is offered no choice');
});

test('a card with nothing to say carries no line, and a line already showing what it says is left as it is', () => {
  const { doc, card: c } = card();
  const item = { id: 'm', author_id: 'aim-core', reactions: reactions({ thumbs: [{ actor_id: 'dan' }] }) };
  paintReactions(c, item, 'tony', 'human', doc);
  const painted = line(c), count = painted.children[0];
  paintReactions(c, { ...item }, 'tony', 'human', doc);
  assert.equal(line(c).children[0], count, 'the same reactions paint nothing again');
  paintReactions(c, { ...item, reactions: reactions({ version: 4, thumbs: [{ actor_id: 'dan' }, { actor_id: 'eve' }] }) }, 'tony', 'human', doc);
  assert.equal(line(c), painted, 'one line per card');
  assert.notEqual(line(c).children[0], count, 'a new version paints again');
  assert.equal(line(c).children[0].text, '👍 2dan, eve');
  paintReactions(c, { ...item, reactions: reactions({ version: 5 }) }, 'tony', 'human', doc);
  assert.deepEqual(parts(c), [['reaction-first', '👍', 'thumb']]);
  assert.equal(line(c).children[0].getAttribute('aria-pressed'), 'false');
  assert.equal(line(c).children[0].getAttribute('aria-label'), 'Thumbs-up: none yet. Press to mark it read and understood.');
  assert.equal(line(c).children[0].getAttribute('aria-label'), line(c).children[0].getAttribute('aria-label'));
  paintReactions(c, { id: 'm', author_id: 'tony' }, 'tony', 'human', doc);
  assert.equal(c.children.length, 0, 'an own message with no thumbs carries no offer or line');
});

test('an edit splits the thumbs using loaded timestamps and marks the reader’s earlier chip unpressed', () => {
  const { doc, card: c } = card();
  const item = { id: 'm', author_id: 'aim-core', reactions: reactions({
    thumbs: [{ actor_id: 'tony', at_ms: 100 }, { actor_id: 'dan', at_ms: 300 }]
  }) };
  paintReactions(c, item, 'tony', 'human', doc);
  assert.deepEqual(parts(c), [['reaction-count mine', '👍 2You, dan', 'thumb']]);
  paintReactions(c, { ...item, revision: 2, edited_ms: 200 }, 'tony', 'human', doc);
  assert.deepEqual(parts(c), [['reaction-count', '👍 1dan', 'thumb'], ['reaction-count reaction-stale', '👍 1', 'thumb-again']]);
  assert.equal(line(c).children[1].getAttribute('aria-label'), 'Thumbed before the latest edit: you');
  assert.equal(line(c).children[1].getAttribute('aria-label'), 'Thumbed before the latest edit: you');
  assert.equal(line(c).children[1].getAttribute('aria-pressed'), 'false');
  assert.equal(line(c).children[1].querySelector('.reaction-stale-emoji').textContent, '👍');
  paintReactions(c, { ...item, revision: 3, edited_ms: 400 }, 'tony', 'human', doc);
  assert.deepEqual(parts(c), [['reaction-count reaction-stale', '👍 2', 'thumb-again']]);
});

test('the Reader renews for the visible revision even when its feed card is ahead', () => {
  const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const itemStart = app.indexOf('function readerItem()'), itemEnd = app.indexOf('\n}', itemStart) + 2;
  const actionStart = app.indexOf('function thumbFromReader('), actionEnd = app.indexOf('\n}', actionStart) + 2;
  const source = { source_ref: { kind: 'message', id: 'm' }, revision: 2, edited_ms: 200 };
  const latestReactions = reactions({ thumbs: [{ actor_id: 'tony', at_ms: 100 }] });
  const loaded = { id: 'm', revision: 3, edited_ms: 300, reactions: latestReactions };
  const registry = { current: { source } }, renewed = [];
  const { readerItem, thumbFromReader } = runInNewContext(
    app.slice(itemStart, itemEnd) + '\n' + app.slice(actionStart, actionEnd) + '\n({ readerItem, thumbFromReader })', {
    registry, views: { messages: new Map([['m', loaded]]) }, revisionOf, run: task => task(),
    thumbMessage: item => renewed.push(item), paintReaderThumb$: () => {}, reader: { notice: assert.fail }
  });

  const displayed = readerItem();
  assert.equal(displayed.revision, 2);
  assert.equal(displayed.edited_ms, 200);
  assert.equal(displayed.reactions, latestReactions);
  thumbFromReader(false, displayed);
  assert.deepEqual(renewed.map(item => item.revision), [2]);
  Object.assign(source, { revision: 3, edited_ms: 300 });
  thumbFromReader(false, displayed);
  assert.deepEqual(renewed.map(item => item.revision), [2], 'a stale click cannot renew for a newly painted source');
});

test('a card whose new words are held cannot renew a thumb for the unseen revision', () => {
  const { doc, card: c } = card();
  const preview = doc.createElement('span');
  preview.className = 'message-preview';
  c.append(preview);
  const item = { id: 'm', author_id: 'aim-core', revision: 3, edited_ms: 300,
    reactions: reactions({ thumbs: [{ actor_id: 'tony', at_ms: 100 }] }) };
  const renewed = [];
  const menu = { lit: c, viewer: 'tony', item: () => item, acted() {},
    thumb: (message, on) => renewed.push([message.revision, on]) };
  adoptWordsRevision(preview, 2);
  MessageMenu.prototype.act.call(menu, 'thumb-again');
  assert.deepEqual(renewed, []);
  adoptWordsRevision(preview, 3);
  MessageMenu.prototype.act.call(menu, 'thumb-again');
  assert.deepEqual(renewed, [[3, true]]);
});

test('both card decisions send the revision painted on the card while a newer edit is cached', async () => {
  const { doc, card: c } = card(), calls = [];
  const preview = doc.createElement('span');
  preview.className = 'message-preview';
  c.append(preview);
  const item = { id: 'm', revision: 2, go_ahead: true, addressees: ['tony'] };
  const acts = new Reactions({
    instanceId: 'i', viewer: 'tony', authority: () => ({ authority_id: 'a', authority_epoch: 1 }),
    api: {
      command: async request => {
        calls.push(request);
        return { status: 'committed', result: { message_id: 'm' } };
      },
      view: async () => ({ instance_id: 'i', message_id: 'm', reactions: reactions() })
    }
  });
  const menu = { lit: c, viewer: 'tony', kind: 'human', item: () => item, acted() {},
    answer: (message, answer) => acts.answer(message, answer) };
  await MessageMenu.prototype.act.call(menu, 'yes');
  assert.equal(calls.length, 0, 'a card without painted words sends no decision');
  adoptWordsRevision(preview, 1);
  await MessageMenu.prototype.act.call(menu, 'yes');
  await MessageMenu.prototype.act.call(menu, 'no');
  adoptWordsRevision(preview, 2);
  await MessageMenu.prototype.act.call(menu, 'yes');
  assert.deepEqual(calls.map(({ args, expected }) => [args.answer, expected.message_revision]),
    [['yes', 1], ['no', 1], ['yes', 2]]);
});

test('giving a thumb to the current words uses the existing reaction read and fences the message revision', async () => {
  const calls = [], item = { id: 'm', revision: 2, edited_ms: 200,
    reactions: reactions({ thumbs: [{ actor_id: 'tony', at_ms: 100 }] }) };
  const acts = new Reactions({ instanceId: 'i', viewer: 'tony', authority: () => ({ authority_id: 'a', authority_epoch: 'e' }),
    api: {
      command: async request => { calls.push(request); return { status: 'committed', result: { message_id: 'm' } }; },
      view: async (name, args) => {
        calls.push([name, args]); return { instance_id: 'i', message_id: 'm', reactions: reactions({ thumb_revision: 3 }) };
      }
    }
  });
  await acts.thumb(item, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].expected, { thumb_revision: 1, message_revision: 2, authority: { authority_id: 'a', authority_epoch: 'e' } });
  assert.deepEqual(calls[1], ['reactions', { message_id: 'm' }]);
});

test('the page keeps the newest reactions Core answered for a loaded message, and none for another', () => {
  const messages = new Map([['m', { id: 'm', reactions: reactions({ version: 5 }) }]]);
  assert.equal(learnReactions(messages, { message_id: 'm', reactions: reactions({ version: 4 }), go_ahead: false }), false, 'an older answer');
  assert.equal(messages.get('m').reactions.version, 5);
  assert.equal(learnReactions(messages, { message_id: 'other', reactions: reactions({ version: 9 }) }), false, 'not loaded');
  assert.equal(learnReactions(messages, { message_id: 'm', reactions: reactions({ version: 6, thumbs: [{ actor_id: 'dan' }] }), go_ahead: true }), true);
  assert.deepEqual([messages.get('m').reactions.version, messages.get('m').go_ahead], [6, true]);
  learnReactions(messages, { message_id: 'm', reactions: reactions({ version: 7 }), go_ahead: false });
  assert.equal('go_ahead' in messages.get('m'), false, 'no longer asks');
});

test('a 👍 or an answer that cleared the person\'s mark tells the page before it paints, and nothing else does (item 327)', async () => {
  // Core's receipt for one act on message m: committed with the result given, or refused.
  const page = receipt => {
    const heard = [];
    const api = { command: async envelope => ({ ...receipt, operation_id: envelope.operation_id }),
      view: async (name, args) => ({ instance_id: 'i', message_id: args.message_id, go_ahead: false, reactions: reactions({ version: 4 }) }) };
    const r = new Reactions({ api, instanceId: 'i', authority: () => ({ authority_id: 'a', authority_epoch: 1 }),
      cleared: result => heard.push(['cleared', result.message_id, result.mark_revision, result.topic_id, result.seq]),
      learned: () => heard.push(['learned']), recorded: () => heard.push(['recorded']) });
    return { r, heard };
  };
  const item = { id: 'm', author_id: 'aim-core', reactions: reactions({ thumb_revision: 0 }) };
  const done = result => ({ status: 'committed', recorded: true, result: { message_id: 'm', topic_id: 't', seq: 7, ...result } });
  let { r, heard } = page(done({ thumbed: true, settled: true, mark_revision: 4 }));
  await r.thumb(item, true);
  assert.deepEqual(heard, [['cleared', 'm', 4, 't', 7], ['learned'], ['recorded']], 'the cleared mark is known before the card is painted');
  ({ r, heard } = page(done({ answer: 'yes', mark_revision: 2 })));
  await r.answer({ ...item, go_ahead: true }, 'yes');
  assert.deepEqual(heard[0], ['cleared', 'm', 2, 't', 7], 'an answer that cleared a mark says so too');
  ({ r, heard } = page(done({ thumbed: true, settled: true })));
  await r.thumb(item, true);
  assert.deepEqual(heard, [['learned'], ['recorded']], 'a 👍 that cleared no mark clears none here');
  ({ r, heard } = page(done({ message_id: 'other', mark_revision: 4 })));
  await r.thumb(item, true);
  assert.deepEqual(heard, [['learned'], ['recorded']], 'a result for another message clears nothing');
  ({ r, heard } = page({ status: 'rejected', recorded: true, error: { code: 'REVISION_CONFLICT' }, result: { message_id: 'm', mark_revision: 4 } }));
  await assert.rejects(r.thumb(item, true));
  assert.deepEqual(heard, [['learned']], 'a refused act clears nothing');
});

// Item 547: a 👍 or an answer Theseus answered without taking is said as what
// it answered, never as a lost connection; with someone to say it on the
// card, it is told before the reactions are read again, so that read ends it.
test('a 👍 Theseus answered without taking is said as what it answered, told before its reactions are read again; only no answer at all is a lost connection', async () => {
  const item = { id: 'm', author_id: 'aim-core', reactions: reactions({ thumb_revision: 0 }) };
  const page = failure => {
    const heard = [];
    const api = { command: async () => { throw failure; },
      view: async (name, args) => { heard.push(['read', args.message_id]); return { instance_id: 'i', message_id: args.message_id, go_ahead: false, reactions: reactions({ version: 4 }) }; } };
    const r = new Reactions({ api, instanceId: 'i', authority: () => ({ authority_id: 'a', authority_epoch: 1 }), learned: () => heard.push(['learned']),
      reading: id => { heard.push(['reading', id]); return () => heard.push(['landed', id]); } });
    return { r, heard };
  };
  const busy = new AttemptError('This request lane is busy; retain its operation.', 503, { error: { code: 'SERVER_BUSY', message: 'This request lane is busy; retain its operation.' } });
  let { r, heard } = page(busy);
  await assert.rejects(r.thumb(item, true), error => {
    assert.equal(error.message, 'That was not saved: Theseus was busy. Press again: Core keeps one of each.');
    return true;
  }, 'with no one to say it on the card, it is thrown in words of what Theseus answered');
  ({ r, heard } = page(busy));
  assert.equal(await r.thumb(item, true, failure => heard.push(['said', failure.error === busy])), null, 'said on the card, nothing is thrown');
  assert.deepEqual(heard, [['said', true], ['reading', 'm'], ['read', 'm'], ['landed', 'm'], ['learned']], 'said before the reactions are read again, which then land');
  const restarted = new AttemptError('Session required.', 401, { error: { code: 'SESSION_REQUIRED', message: 'Session required.' } });
  ({ r } = page(restarted));
  await assert.rejects(r.answer({ ...item, go_ahead: true }, 'yes'), /^Error: That was not saved: Theseus restarted\./, 'a restart is no lost connection');
  const unconfirmedAnswer = new AttemptError('The request could not be confirmed; reconcile its operation.', 500, { error: { code: 'REQUEST_UNCONFIRMED' } });
  ({ r } = page(unconfirmedAnswer));
  await assert.rejects(r.thumb(item, true), /^Error: Not known whether that was saved: Theseus could not confirm it\./);
  // No answer at all is a lost connection, and goes to a connection line even with the card to say it on.
  const lost = new AttemptError('Connection interrupted. Confirmation is unknown; your writing is kept.');
  ({ r, heard } = page(lost));
  await assert.rejects(r.thumb(item, true, () => heard.push(['said'])), /Connection interrupted; whether that was saved is unknown/);
  assert.equal(heard.some(([what]) => what === 'said'), false, 'a lost connection is not said on the card');
});
