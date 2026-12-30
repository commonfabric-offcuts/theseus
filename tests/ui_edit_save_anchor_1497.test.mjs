import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
function actual(name) {
  const start = source.indexOf('function ' + name + '(');
  const end = source.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start, name);
  return source.slice(start, end + 2);
}

// Exercise the app's save callback and closing paint with the field below
// the card top and an independently movable window around the scroll port.
function fixture({ floating = false, offset = 300, shift = 0 } = {}) {
  let origin = floating ? 140 : 0, position = offset + 200;
  const scrolls = [];
  const port = {
    scrollTop: offset, clientHeight: 600, isConnected: true,
    getBoundingClientRect: () => ({ top: origin }),
    contains: node => node === card && card.isConnected,
    scrollBy({ top }) {
      scrolls.push(top);
      this.scrollTop = Math.min(700, Math.max(0, this.scrollTop + top));
    },
  };
  const panel = { querySelector: () => port };
  const card = {
    isConnected: true, dataset: { cardEdit: '' },
    closest: selector => floating && selector === '.message-window' ? panel : null,
    getClientRects: () => [{}], querySelector: () => null,
    getBoundingClientRect: () => ({ top: origin + position - port.scrollTop }),
  };
  const field = { ...card, getBoundingClientRect: () => ({ top: card.getBoundingClientRect().top + 90 }) };
  const topic = { id: 't1' }, receipts = [];
  const views = {
    learnEditReceipt(id, fields) {
      receipts.push([id, fields.body, fields.revision, fields.preview]);
      return true;
    },
    paint(reason) { receipts.push(reason); },
  };
  const session = {
    id: 'edited', topicId: topic.id, opener: card,
    writing: { result: { body: 'Saved', revision: 2 }, cancelDraft() {}, close() {} },
    host: { isConnected: true, contains: () => false, remove() {} },
  };
  const context = vm.createContext({
    card, session, messageEdit: session, menu: null, freshness: null, shell: { messageEdited() {} },
    document: { scrollingElement: floating ? null : port, body: {} }, window: {}, $: () => port,
    reducedWritingViewport: () => null, readingGesture: 0, listAccessEpoch: 1, topic, views, registry: {},
    topicUnavailable: false, retired: false, authorityReviewPending: () => false,
    keepListAnchor: paint => paint(),
    stackMessages() { position += shift; if (floating) origin += 35; },
    takeWritingPlace() { assert.fail('an edit must not acquire or replace a send anchor'); },
  });
  for (const name of ['captureWritingPlace', 'leaveEdit', 'finishEdit', 'restoreEditPlace']) {
    if (source.includes('function ' + name + '(')) vm.runInContext(actual(name), context);
  }
  const callback = source.match(/beforeSave: (.*),\n\s*cancel: \(\) => leaveEdit\(session\)/)[1];
  vm.runInContext('(' + callback + ')', context)(field);
  return { card, port, scrolls, receipts, context, session, finish: () => context.finishEdit(session, 'saved') };
}

for (const floating of [false, true]) {
  const surface = floating ? 'window' : 'feed';
  test(`1497 ${surface} saves keep the card at the natural top without borrowing send room`, () => {
    const f = fixture({ floating, offset: 0 });
    f.finish();
    assert.equal(f.context.messageEdit, null);
    assert.deepEqual(f.receipts, [['edited', 'Saved', 2, false], 'edited']);
    assert.deepEqual(f.scrolls, []);
  });
  test(`1497 ${surface} restores only the card's local shift in the closing paint`, () => {
    const f = fixture({ floating, shift: -57 });
    f.finish();
    assert.deepEqual(f.scrolls, [-57]);
    assert.equal(f.port.scrollTop, 243);
  });
  test(`1497 ${surface} clamps a shorter document without adding any spacer`, () => {
    const f = fixture({ floating, offset: 21, shift: -57 });
    f.finish();
    assert.equal(f.port.scrollTop, 0);
  });
}

for (const [reason, change] of Object.entries({
  gesture: f => f.context.readingGesture++,
  navigation: f => { f.context.views = { ...f.context.views }; },
  disconnected: f => { f.card.isConnected = false; },
  hidden: f => { f.card.getClientRects = () => []; },
  unmounted: f => { f.session.host.isConnected = false; },
  replaced: f => { f.context.messageEdit = {}; },
})) test('1497 a late save leaves reading position alone after ' + reason, () => {
  const f = fixture({ shift: 86 });
  change(f);
  f.finish();
  assert.deepEqual(f.scrolls, []);
});
