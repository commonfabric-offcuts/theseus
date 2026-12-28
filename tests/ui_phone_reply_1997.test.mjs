import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { TopicWheelhouse } from '../web/wheelhouse.mjs';
import { animateRecordFolds, recordFoldAnchor } from '../web/fold-motion.mjs';

// The card above the live reply is already in the Record. Its empty slot
// collapses by 140px during the animation, without moving the frame's top.
function fixture() {
  let frame, slot;
  const view = {
    scrollY: 300,
    requestAnimationFrame(next) { frame = next; return 1; },
    cancelAnimationFrame() { frame = null; },
  };
  const doc = { createElement: () => ({ style: {}, setAttribute() {}, remove() { slot = null; } }) };
  const height = () => parseFloat(slot?.style.height ?? 0);
  const node = (id, y) => ({
    isConnected: true, dataset: { id }, getClientRects: () => [1],
    getBoundingClientRect: () => ({ height: 100, top: y() - view.scrollY }),
  });
  const opening = node('frame', () => 380), reply = node('reply', () => 540 + height());
  const farther = node('farther', () => 1120 + height());
  const parent = { insertBefore(next) { slot = next; } };
  const list = { animate() {}, contains: child => child === parent || child?.isConnected };
  const old = node('old', () => 540);
  const before = { list, doc, view, parents: new Map([[parent, [old]]]),
    rows: new Map([[old, { rect: { height: 140 } }]]),
    anchors: [{ node: reply, top: 380, seq: 42 }], replyOpening: { node: opening, top: 80 },
    readingAfterScroll: () => farther };
  const done = [], writes = [];
  const run = () => animateRecordFolds(before, new Set(['old']), (node, top) => {
    const delta = node.getBoundingClientRect().top - top;
    if (delta) { writes.push([node.dataset.id, delta]); view.scrollY += delta; }
  }, () => true, () => false, completed => done.push(completed));
  return { before, opening, reply, farther, run, tick: ms => frame(ms), height, done, writes };
}

test('a phone reply keeps the frame opening as the row below it folds', () => {
  const { run, tick, opening, height, writes, done } = fixture();
  run();
  for (const ms of [0, 150, 305, 450]) {
    tick(ms);
    assert.equal(opening.getBoundingClientRect().top, 80);
  }
  assert.equal(height(), 0);
  assert.deepEqual(writes, []);
  assert.deepEqual(done, [true]);
});

test('the New line wins, detached frames and feeds without an opening fall back to the surviving reply', () => {
  const { before, opening, farther, reply } = fixture();
  before.preferred = { node: farther, top: 42 };
  assert.equal(recordFoldAnchor(before), before.preferred);
  before.preferred = null;
  opening.isConnected = false;
  assert.equal(recordFoldAnchor(before).node, reply);
  delete before.replyOpening;
  assert.equal(recordFoldAnchor(before).node, reply);
});

for (const end of ['frame', 'arrival']) {
  test('a scroll without a gesture keeps the new reading place at the next ' + end, () => {
    const { before, run, tick, farther, height, writes, done } = fixture();
    const finish = run();
    tick(0);
    before.view.scrollY = 1150;
    const top = farther.getBoundingClientRect().top;
    if (end === 'frame') tick(70);
    else finish();
    assert.equal(height(), 0);
    assert.equal(farther.getBoundingClientRect().top, top);
    assert.deepEqual(writes, [['farther', -140]]);
    assert.deepEqual(done, [false]);
    finish();
    assert.equal(writes.length, 1);
  });
}

test('a panel redraw that keeps the opening in place does not cut the fold short', () => {
  const { before, run, tick, opening, height, done } = fixture();
  run();
  tick(0);
  before.view.scrollY += 44;
  opening.getBoundingClientRect = () => ({ height: 100, top: 80 });
  tick(200);
  assert.ok(height() > 0 && height() < 140);
  tick(410);
  assert.deepEqual(done, [true]);
});

test('the feed measures the previous Wheelhouse before its More button moves', async () => {
  const doc = miniDocument(), host = doc.byId('feed'), make = doc.createElement;
  doc.createElement = tag => Object.assign(make(tag), { ownerDocument: doc });
  Object.assign(host, { ownerDocument: doc, childNodes: [] });
  const authority = { authority_id: 'a', authority_epoch: 1 };
  const held = [];
  const summary = new TopicWheelhouse({ topicId: 'a', bootstrap: { authority }, authority: () => authority,
    current: feed => feed, context: () => ({ readOnly: true }),
    read: async () => ({ topic_id: 'a', pulse: null, asks: [] }),
    feedRows: async () => [{ root_id: 'quiet' }],
    hold: paint => { held.push(host.querySelector('.wh-more')); paint(); } });
  const turn = () => new Promise(resolve => setImmediate(resolve));
  try {
    summary.showFeed(host);
    await turn();
    const more = host.querySelector('.wh-more');
    assert.ok(more);
    summary.refresh();
    await turn();
    assert.equal(held.length, 2);
    assert.ok(held[1] === more, 'the old summary has its full height at capture');
    assert.ok(host.querySelector('.wh-more') === more, 'the Dock opener survives the redraw');
  } finally {
    summary.clear();
  }
});
