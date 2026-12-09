import assert from 'node:assert/strict';
import test from 'node:test';
import { teamCardReader, WindowAgentCard } from '../web/window-agent-card.mjs';

const cards = 'workspace_team_cards';
const outputs = 'workspace_team_card_outputs';
const args = (actor_ids, workspace_id = 'workspace') => ({ workspace_id, actor_ids, allow_missing: true });

test('a roster-grid batch can supply a later single-card read in the same live scope', async () => {
  let version = 'topic:1', sends = 0;
  const read = teamCardReader(async (name, { actor_ids }) => {
    sends += 1;
    return { items: actor_ids.map(actor_id => ({ actor_id, name, version })) };
  }, () => version);
  const first = await read(cards, args(['a', 'b']));
  assert.deepEqual(await read(cards, args(['b']), { preferCached: true }), { items: [first.items[1]] });
  assert.equal(sends, 1);
  await read(outputs, args(['b']), { preferCached: true });
  await read(cards, args(['b'], 'elsewhere'), { preferCached: true });
  await read(cards, args(['b']));
  assert.equal(sends, 4);

  version = 'topic:2';
  assert.equal((await read(cards, args(['b']), { preferCached: true })).items[0].version, version);
  assert.equal(sends, 5);
});

test('a read settling after the live scope changes cannot paint or warm that scope', async () => {
  let version = 'before', finish;
  const read = teamCardReader(async (name, { actor_ids }) => {
    if (version === 'before') return new Promise(resolve => { finish = resolve; });
    return { items: actor_ids.map(actor_id => ({ actor_id, version })) };
  }, () => version);
  const pending = read(cards, args(['a']), { preferCached: true });
  version = 'after';
  finish({ items: [{ actor_id: 'a', version: 'before' }] });
  assert.equal(await pending, null);
  assert.deepEqual(await read(cards, args(['a']), { preferCached: true }), { items: [{ actor_id: 'a', version: 'after' }] });
});

test('a disconnected scope reads the current entry and a reconnect has its own cache', async () => {
  let version = 'connection:1', sends = 0;
  const read = teamCardReader(async (name, { actor_ids }) => {
    sends += 1;
    return { items: actor_ids.map(actor_id => ({ actor_id, sends })) };
  }, () => version);
  await read(outputs, args(['a']));
  version = null;
  assert.equal((await read(outputs, args(['a']), { preferCached: true })).items[0].sends, 2);
  version = 'connection:2';
  assert.equal((await read(outputs, args(['a']), { preferCached: true })).items[0].sends, 3);
});

function placedCard(surface, viewport = { innerWidth: 1280, innerHeight: 900 },
  position = { left: 124, top: 110, bottom: 134 }) {
  const anchor = {
    closest: selector => selector === '.message-window' ? surface : null,
    getBoundingClientRect: () => position,
  };
  const panel = {
    style: {},
    get offsetWidth() { return parseFloat(this.style.width) || 340; },
    scrollHeight: 328,
    get offsetHeight() { return Math.min(330, parseFloat(this.style.maxHeight) || Infinity); },
    get clientHeight() { return this.offsetHeight - 2; },
    toggleAttribute(name, enabled) { if (name === 'data-window-agent-capped') this.capped = enabled; },
  };
  const action = { offsetHeight: 24 };
  WindowAgentCard.prototype.place.call({ anchor: () => anchor, panel, action, win: viewport, current: () => true });
  return { ...panel.style, capped: panel.capped };
}

function windowAt(clientWidth, clientHeight, left = 112) {
  return { clientWidth, clientHeight, clientLeft: 1, clientTop: 1,
    getBoundingClientRect: () => ({ left, top: 100 }) };
}

test('the name-pill card follows the open message or cover window edges and height', () => {
  for (const width of [288, 400, 560]) {
    const style = placedCard(windowAt(width - 2, 300));
    assert.equal(style.width, (width - 2) + 'px');
    assert.equal(style.left, '113px');
    assert.equal(style.top, '138px');
    assert.equal(style.maxHeight, '263px');
    assert.equal(style.capped, true);
    assert.equal(style.scrollPaddingBlockEnd, 'calc(24px + 1.2rem)');
  }
});

test('a short source window uses the viewport height and placement', () => {
  const style = placedCard(windowAt(286, 160), { innerWidth: 500, innerHeight: 400 });
  assert.equal(style.width, '286px');
  assert.equal(style.left, '113px');
  assert.equal(style.top, '8px');
  assert.equal(style.maxHeight, '');
});

test('a windowed card clamps to the viewport and a feed card keeps its placement', () => {
  const clamped = placedCard(windowAt(558, 300, 420), { innerWidth: 500, innerHeight: 430 });
  assert.equal(clamped.left, '8px');
  assert.equal(clamped.width, '484px');
  const feed = placedCard(null);
  assert.equal(feed.left, '124px');
  assert.equal(feed.top, '138px');
  assert.ok(!feed.width && !feed.maxHeight);
});

test('a low pill opens the whole card above when it fits inside the window', () => {
  const style = placedCard(windowAt(286, 500), undefined, { left: 124, top: 480, bottom: 504 });
  assert.equal(style.left, '113px');
  assert.equal(style.top, '146px');
  assert.equal(style.maxHeight, '');
  assert.equal(style.capped, false);
});

test('a card that fits below stays under the pill with no sticky action', () => {
  const style = placedCard(windowAt(286, 520));
  assert.equal(style.top, '138px');
  assert.equal(style.maxHeight, '');
  assert.equal(style.capped, false);
});

test('a short window keeps the action available when the card is capped by the viewport', () => {
  const style = placedCard(windowAt(286, 160), { innerWidth: 500, innerHeight: 300 });
  assert.equal(style.top, '8px');
  assert.equal(style.maxHeight, '');
  assert.equal(style.capped, true);
  assert.equal(style.scrollPaddingBlockEnd, 'calc(24px + 1.2rem)');
});

test('the capped card uses the larger space when neither side fits the whole card', () => {
  const style = placedCard(windowAt(286, 564), undefined, { left: 124, top: 410, bottom: 433 });
  assert.equal(style.top, '101px');
  assert.equal(style.maxHeight, '305px');
  assert.equal(style.capped, true);
});
