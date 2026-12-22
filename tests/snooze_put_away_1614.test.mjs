import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { OneDossierQueue, OneDossierWorkflow } from '../web/one-dossier-workflow.mjs';
import { AskChoices } from '../web/ask-choice-controls.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';
import { clock } from '../web/times.mjs';
import { keepSnoozeUndos, openSnooze, resumeSnoozeUndos, wakeAsk } from '../web/ask-snooze.mjs';

function scenario({ waits = Promise.resolve(false), saving = Promise.resolve(20), next = 'next' } = {}) {
  const events = [];
  let selection = 0;
  const row = root_id => ({ root_id, waits: true, wait_counts: { questions: 1 }, unread: 0 });
  const view = {
    enabled: true, root: 'ask', dock: { refreshedWait(root) { events.push(['refresh', root]); return waits; } },
    rows: () => ['ask', next].filter(Boolean).map(row),
    lastMessage: () => 'last',
    open(root) { selection++; this.root = root; events.push(['open', root]); },
    clear() { selection++; this.root = null; events.push(['clear']); },
    notify() {},
  };
  const flow = new OneDossierWorkflow({
    view, topic: 'here', queue: new OneDossierQueue(),
    sameSelection: () => { const mark = selection; return () => selection === mark; },
    clearNew(root, through) { events.push(['read', root, through]); return saving; },
    leaving(root, flight) { events.push(['leave', root, flight]); },
    undo: () => events.push(['extra Undo']),
    failed: error => events.push(['error', error.message]),
  });
  const wake = flow.snoozed('ask', () => 'flight');
  return { view, flow, events, wake };
}

test('1614 the Snooze toast owns Undo at the next dossier and at Caught up', async () => {
  for (const next of ['next', null]) {
    const { view, flow, events, wake } = scenario({ next });
    await settle();
    assert.equal(view.root, next);
    assert.deepEqual(events, [['refresh', 'ask'], ['read', 'ask', 'last'],
      next ? ['open', next] : ['clear'], ['leave', 'ask', 'flight']]);
    assert.equal(flow.choices().next.root_id, 'ask', 'the row is eligible as soon as it wakes');
    wake();
    assert.equal(view.root, 'ask');
  }
});

test('1614 a second awake Ask or an unconfirmed queue row keeps the current dossier', async () => {
  for (const waits of [true, undefined, null]) {
    const { events, wake } = scenario({ waits: Promise.resolve(waits) });
    await settle();
    wake();
    assert.deepEqual(events, [['refresh', 'ask']]);
  }
});

test('1614 a later selection owns the center even after reopening the automatic destination', async () => {
  for (const destination of ['another', 'next']) {
    const { view, events, wake } = scenario();
    await settle();
    view.open('another');
    view.open(destination);
    wake();
    assert.equal(view.root, destination);
    assert.deepEqual(events.at(-1), ['open', destination]);
  }
});

test('1614 Undo or a later selection can supersede either the Core refresh or a pending clear', async () => {
  for (const stage of ['waits', 'saving']) for (const action of ['wake', 'reopen', 'leave']) {
    const pending = Promise.withResolvers();
    const { view, flow, events, wake } = scenario({ [stage]: pending.promise });
    await settle();
    if (action === 'wake') wake();
    if (action === 'reopen') view.open('ask');
    if (action === 'leave') flow.dispose();
    pending.resolve(stage === 'waits' ? false : 20);
    await settle();
    assert.equal(view.root, 'ask');
    assert.ok(!view.putAwayRoot);
    assert.deepEqual(events.filter(([kind]) => kind === 'leave' || kind === 'extra Undo' || kind === 'error'), []);
    assert.equal(events.filter(([kind]) => kind === 'read').length, stage === 'saving' ? 1 : 0);
  }
});

test('1614 failed Put-away keeps the dossier and leaves Undo free to wake it', async () => {
  const { view, events, wake } = scenario({ saving: Promise.resolve(null) });
  await settle();
  assert.equal(events.at(-1)[0], 'error');
  wake();
  assert.equal(view.root, 'ask');
  assert.equal(events.some(([kind]) => kind === 'open'), false);
});

test('1614 navigation can only restore an unexpired offer for the same reader and authority', async t => {
  let now = Date.now();
  t.mock.method(clock, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', () => 0);
  const identity = { viewer: 'reader', instanceId: 'here', authority: () => ({ authority_id: 'a', authority_epoch: 1 }) };
  for (const change of [{ viewer: 'another' }, { instanceId: 'there' }, { human: false },
    { authority: () => ({ authority_id: 'a', authority_epoch: 2 }) }, { expired: true }, {}]) {
    const doc = escapeDocument(), create = doc.createElement, find = doc.querySelector;
    doc.querySelector = selector => selector === 'dialog:modal' ? null : find(selector);
    doc.createElement = tag => {
      const node = create(tag);
      if (tag === 'dialog') {
        node.showModal = () => { node.open = true; };
        node.close = () => { node.open = false; node.onclose(); };
      }
      return node;
    };
    const calls = [];
    const old = { ...identity, current: () => true, review: async () => true,
      snoozed: () => () => calls.push('old selection') };
    openSnooze(create('button'), 'ask', old);
    await doc.querySelector('.ask-snooze-menu').querySelector('button').onclick();
    keepSnoozeUndos(doc, old);
    doc.body.replaceChildren();
    if (change.expired) now += 7000;
    const next = new AskChoices({ ...identity, ...change, woke: id => calls.push(id) });
    next.review = async () => true;
    resumeSnoozeUndos(doc, next);
    const offer = doc.querySelector('.kept-dossier-toast');
    if (Object.keys(change).length) assert.equal(offer, null);
    else {
      await offer.querySelector('button').onclick();
      assert.deepEqual(calls, ['ask']);
    }
  }
});

test('1614 only a confirmed wake restores the associated selection', async () => {
  const calls = [];
  const owner = new AskChoices({ instanceId: 'is', authority: () => ({ authority_id: 'a', authority_epoch: 1 }),
    woke: id => calls.push(id), api: { command: async req => ({ ...req, recorded: true, status: 'committed',
      result: { message_id: req.args.if_until_ms === 1 ? 'mismatch' : 'ask' } }) } });
  const restore = () => calls.push('restore');
  await wakeAsk(null, owner, 'ask', 1, restore);
  assert.deepEqual(calls, []);
  await wakeAsk(null, owner, 'ask', 2, restore);
  assert.deepEqual(calls, ['ask', 'restore']);
});

test('1614 a pre-Snooze read must finish and refill before the rail can decide', async () => {
  const first = Promise.withResolvers();
  const page = { busy: true, dirty: false, items: new Map([['ask', { waits: false }]]) };
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    singleDossier: true, unfiltered: page, seen: () => true, shown() {},
    async load() {
      if (page.busy) {
        await first.promise;
        page.busy = false;
        return;
      }
      page.dirty = false;
      page.items.set('ask', { waits: true });
    },
  });
  const state = dock.refreshedWait('ask');
  assert.equal(page.dirty, true);
  first.resolve();
  assert.equal(await state, true);
  assert.equal(await dock.refreshedWait('unavailable'), undefined);
  dock.seen = () => false;
  assert.equal(await dock.refreshedWait('ask'), undefined);
});
