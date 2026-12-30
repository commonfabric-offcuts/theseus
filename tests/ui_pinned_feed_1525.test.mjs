import assert from 'node:assert/strict';
import test from 'node:test';
import { returnIntent } from '../web/pane-keys.mjs';
import { TopicPins } from '../web/topic-pins.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

async function panel(t, kind = 'message') {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc, style: { setProperty() {} } });
  const host = doc.byId('topic-pins');
  const pin = { kind, id: 'a', root_id: 'a', title: 'Docks' };
  const painted = [], dropped = [];
  const pins = new TopicPins({
    host, topicId: 'harbor', current: () => true, run: task => task(),
    bootstrap: { instance_id: 'test', actor: 'reader' }, nameOf: id => id, displayRules: () => [],
    read: async () => ({ instance_id: 'test', topic_id: 'harbor', pins: [pin] }),
    paintCard(card, item, current) {
      painted.push({ card, item, current });
      return () => dropped.push(card);
    },
  });
  t.after(() => pins.dispose());
  await pins.start();
  const [row] = pins.rows.values();
  row.open = {};
  const draw = (...items) => {
    row.items = new Map(items.map(item => [item.id, item]));
    pins.paintPanel(row, null, () => Boolean(row.open));
  };
  return { row, draw, painted, dropped, pins };
}
const message = { id: 'a', author_id: 'writer', seq: 1, revision: 1, body: 'Port plan', attachments: [{ id: 'map' }] };

test('2118 the live message copy follows a Chat bubble, preserving selection, links and Cards', async t => {
  const { row, draw, painted, pins } = await panel(t);
  const jumps = [];
  pins.openMessage = (id, card, current) => jumps.push([id, current()]);
  draw(message);
  const { card } = painted[0];
  const click = (target = card, extra = {}) => card.onclick({ target, ...extra });
  click();
  pins.isChatBubble = item => item === message;
  click(card, { metaKey: true });
  const link = card.ownerDocument.createElement('a'), button = card.ownerDocument.createElement('button');
  card.append(link, button);
  click(link);
  click(button);
  card.ownerDocument.getSelection = () => ({ isCollapsed: false });
  click();
  assert.deepEqual(jumps, []);
  card.ownerDocument.getSelection = () => ({ isCollapsed: true });
  click();
  click();
  // A change of view can reuse the same DOM copy without a revision bump.
  draw({ ...message, stack_position: { view: 'cards' } });
  assert.equal(painted.length, 1);
  click();
  draw(message);
  pins.close(row);
  click();
  assert.deepEqual(jumps, [['a', true], ['a', true]]);
});

test('pins share the feed painter without taking the feed entry or repainting unchanged pictures', async t => {
  const { row, draw, painted, dropped, pins } = await panel(t);
  draw(message);
  assert.equal(painted.length, 1);
  const first = painted[0];
  assert.equal(first.item, message);
  assert.equal(first.card.dataset.pinMessage, 'a');
  assert.equal(first.card.dataset.id, undefined);
  assert.ok(first.current());
  const visible = [];
  pins.forEachCard((card, item) => visible.push([card, item]));
  assert.deepEqual(visible, [[first.card, message]]);
  draw(structuredClone(message));
  assert.equal(painted.length, 1);
  assert.equal(row.panel.children.at(-1).textContent, 'Open in topic ›');
  pins.close(row);
  assert.equal(first.current(), false);
  assert.deepEqual(dropped, [first.card]);
});

test('Return after a pointer press belongs to the pinned change or history control outside the feed', () => {
  for (const selector of ['.message-changes-toggle', '.message-edit-history-button', '.message-edit-history button']) {
    const target = { matches: query => query.split(', ').includes(selector), closest: () => null };
    const doc = { activeElement: target, querySelector: () => null };
    assert.equal(returnIntent({ key: 'Enter', target }, doc, { contains: () => false }, undefined, false), null);
  }
});

test('a pin repaints when redlines arrive or clear at the same revision', async t => {
  const { draw, painted, dropped } = await panel(t);
  const clean = { ...message, revision: 2 };
  const edited = { ...clean, struck: { revision: 1, cuts: [{ at: 0, words: 'old ' }], added: [] } };
  draw(clean);
  draw(edited);
  draw(structuredClone(edited));
  assert.deepEqual(painted.map(paint => paint.item), [clean, edited]);
  draw(clean);
  assert.deepEqual(painted.map(paint => paint.item), [clean, edited, clean]);
  assert.deepEqual(dropped, [painted[0].card, painted[1].card]);
  assert.ok(painted[2].current());
});

test('a design or answer change updates the open card without a text revision', async t => {
  const { pins, row, draw, painted, dropped } = await panel(t);
  const designed = { ...message, design: { revision: 1 } };
  draw(message);
  for (const [resource_kind, next] of [['message_design', designed], ['question', { ...designed, question: { state: 'answered' } }]]) {
    row.refreshPanel = false;
    pins.changed({ resource_kind, resource_id: 'a' });
    assert.ok(row.refreshPanel);
    draw(next);
  }
  assert.equal(painted.length, 3);
  assert.deepEqual(painted.map(p => p.current()), [false, false, true]);
  assert.deepEqual(dropped, painted.slice(0, 2).map(p => p.card));
  pins.dispose();
  assert.deepEqual(dropped, painted.map(p => p.card));
});

test('an open pin drops and restores a Wiki receipt without a message revision', async t => {
  const { pins, row, draw, painted, dropped } = await panel(t);
  const completed = { ...message, wiki_done: { wiki_id: 'routes', topic_id: 'harbor', workspace_id: 'w1',
    name: 'Harbor routes', pages: 2, facts: 3, proposed: 1 } };
  draw(completed);
  for (const next of [message, completed]) {
    const prior = painted.at(-1);
    row.refreshPanel = false;
    pins.changed({ resource_kind: 'topic', resource_id: 'harbor' });
    assert.ok(row.refreshPanel);
    draw(next);
    assert.equal(painted.at(-1).item.wiki_done, next.wiki_done);
    assert.equal(prior.current(), false);
    assert.equal(dropped.at(-1), prior.card);
    assert.ok(painted.at(-1).current());
  }
  draw(structuredClone(completed));
  assert.equal(painted.length, 3);
  assert.equal(dropped.length, 2);
});

test('a cross-dossier answer refreshes just the matching open pin without a text revision', async t => {
  const { pins, row, draw, painted, dropped } = await panel(t, 'dossier');
  const reply = { ...message, id: 'b', seq: 2 };
  draw(message, reply);
  row.refreshPanel = false;
  pins.changed({ resource_kind: 'answered_in', resource_id: 'elsewhere' });
  assert.equal(row.refreshPanel, false);
  pins.changed({ resource_kind: 'answered_in', resource_id: reply.id });
  assert.equal(row.refreshPanel, true);
  const answered = { ...reply, answered_in: [{ topic_id: 'harbor', message_id: 'c' }] };
  draw(message, answered);
  assert.equal(painted.length, 3);
  assert.equal(painted[2].item, answered);
  assert.deepEqual(dropped, [painted[1].card]);
  assert.ok(painted[0].current());
});

test('dossier replies have independent lifetimes and withdrawn or removed messages never render content', async t => {
  const { pins, draw, painted, dropped, row } = await panel(t, 'dossier');
  const reply = { ...message, id: 'b', seq: 2 };
  draw(message, reply);
  assert.equal(painted.length, 2);
  draw({ ...message, withdrawal: {} }, reply);
  assert.equal(painted.length, 2);
  assert.equal(painted[0].current(), false);
  assert.ok(painted[1].current());
  draw({ ...message, removal: { kind: 'retracted' } });
  assert.equal(painted.length, 2);
  assert.deepEqual(dropped, painted.map(p => p.card));
  draw(reply);
  pins.changed({ resource_kind: 'removal', resource_id: 'b' });
  assert.equal(row.nodes.size, 0);
  assert.equal(painted[2].current(), false);
  assert.equal(dropped.length, 3);
});

test('a failed dossier render releases earlier copies before showing the error', async t => {
  const { row, pins, painted, dropped } = await panel(t, 'dossier');
  const paint = pins.paintCard;
  pins.paintCard = (...args) => {
    if (args[1].id === 'b') throw Error('Unable to draw the reply');
    return paint(...args);
  };
  pins.read = async () => ({ instance_id: 'test', topic_id: 'harbor', next_cursor: null,
    items: ['a', 'b'].map((id, seq) => ({ ...message, id, seq, topic_id: 'harbor', stack_position: { root_id: 'a' } })) });
  await pins.load(row, null, () => true);
  assert.match(row.panel.text, /Unable to draw the reply/);
  assert.equal(painted.length, 1);
  assert.deepEqual(dropped, [painted[0].card]);
  assert.equal(row.nodes.size, 0);
});
