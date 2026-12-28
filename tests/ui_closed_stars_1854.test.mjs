// Real address, selection and restoration handlers. Native checks cover layout and gestures.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { SingleDossierView } from '../web/single-dossier.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { checkedView, readFailure } from '../web/freshness.mjs';

const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
function between(start, end) {
  const from = app.indexOf(start), to = app.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return app.slice(from, to);
}
const landing = between('async function landOnMessage(', '// An explicit wait jump');
const guard = between('async function followDossierJump(', 'async function jumpOpenDossier(');
const selection = between('function prepareSingleDossier(', 'async function openSingleDossier(');

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function fixture({ previous = 'first', closed = true, ask = false, keep = false, onReply = false } = {}) {
  const messages = new Map(), cards = new Map(), calls = [], document = {};
  function add(id, root = id) {
    const position = { root_id: root, at: { messages: 10 }, below: root === 'middle' && closed,
      aside_revision: 2, trash_revision: 1, starred: [root === 'middle' && onReply ? 'reply' : root] };
    if (root === 'middle' && ask) position.aside_done = { ask_id: root, reply_id: 'answer' };
    if (root === 'middle' && keep) position.aside_keep = true;
    messages.set(id, { id, stack_position: position });
    cards.set(id, { dataset: { id }, getClientRects: () => view.root === root ? [{}] : [],
      focus() { document.activeElement = this; calls.push(['focus', id]); } });
  }
  for (const id of ['first', 'middle', 'last']) add(id);
  if (onReply) add('reply', 'middle');
  const view = new SingleDossierView({
    dock: { hasFullRows: true }, preference: { enabled: true, revision: 1 },
    position: () => ({ atTop: true }), section: () => cards.get(view.root),
    paint: () => calls.push(['paint', view.root]), dossierRecord: id => messages.get(id),
    open: async id => { calls.push(['restore', id]); view.select(id); return true; },
  });
  view.workflow = { changed() {}, next: rows => rows.find(row => !row.kept)?.root_id };
  view.root = previous;
  const reads = { address: async () => true, members: async () => true, reader: async () => true };
  const paging = { replies: new Map([...messages.keys()].map(id => [id, null])) };
  const env = {
    views: { messages, dossierPaging: paging }, topic: { id: 'topic' }, registry: { generation: 1 },
    windowReadSerial: 0, landingSerial: 0, listAccessEpoch: 0, retired: false, topicUnavailable: false,
    readFailure, feedMessages: () => messages, messageEntries: cards, messageWindows: null, shell: {},
    stackFeed: { landingEntry: id => cards.get(id) }, document, singleDossier: view, NOTICE_DOCK_ROOT: 'notices',
    singleDossierPlace: () => view.position(), paintSingleDossier: view.paint,
    startSingleDossier: async ({ explicit }) => {
      calls.push(['queue', explicit]);
      if (view.canCenter(explicit)) view.select(explicit);
    },
    loadAnchoredMessagePage: (...args) => reads.address(...args),
    openSource(ref, opener, act, mode, card, { still, admitArchive }) {
      calls.push(['reader', ref, act, mode, Boolean(admitArchive)]);
      return reads.reader(still, admitArchive);
    },
    loadDossierMembers: (...args) => reads.members(...args),
    bootstrap: { actor: 'person', instance_id: 'i' }, ownWithdrawnQuestion: () => false,
    coveredLanding: () => null, feedAddresses: new WeakMap(), lightWaitingCard() {},
    landOn: (id, { windowOnly }) => windowOnly ? null : cards.get(id),
  };
  const land = new Function(...Object.keys(env), guard + selection + landing + '\nreturn landOnMessage;')(...Object.values(env));
  return { calls, view, document, reads, paging, messages, position: messages.get('middle').stack_position,
    open: (id = 'middle', readClosed = true) => land(id, { dossier: true, readClosed }),
    reply: current => land('reply', { current, starRoot: 'middle', exact: true, cardOnly: true, highlight: true }) };
}

for (const [kind, options] of Object.entries({ plain: {}, kept: { keep: true }, answered: { ask: true } })) {
  for (const previous of ['first', 'last', null]) {
    test(kind + ' closed star replaces ' + (previous ?? 'an empty center') + ' without a queue search', async () => {
      const f = fixture({ ...options, previous });
      const before = structuredClone(f.position);
      for (let i = 0; i < 2; i++) {
        assert.equal(await f.open(), true);
        assert.equal(f.view.root, 'middle');
        assert.equal(f.view.inspectingKept, true);
        assert.equal(f.document.activeElement.dataset.id, 'middle');
        assert.equal(f.view.canCenter('middle'), false);
        assert.deepEqual(f.position, before);
      }
      assert.equal(f.calls.some(([kind]) => kind === 'queue'), false);
    });
  }
}

test('a star on a reply inspects its answered dossier and focuses the reply', async () => {
  const f = fixture({ ask: true, onReply: true });
  assert.ok(await f.reply());
  assert.equal(f.view.root, 'middle');
  assert.equal(f.document.activeElement.dataset.id, 'reply');
  assert.equal(f.view.inspectingKept, true);
});

test('an open star in an empty center keeps the ordinary initial selection', async () => {
  const f = fixture({ closed: false, previous: null });
  assert.ok(await f.open());
  assert.deepEqual(f.calls[0], ['queue', 'middle']);
  assert.equal(f.view.inspectingKept, false);
});

test('a closed star never wins an unaddressed saved-place return', async () => {
  const f = fixture({ ask: true, previous: null });
  const saved = { root: 'middle', single: true };
  const rows = [{ root_id: 'middle', kept: true }, { root_id: 'last' }];
  assert.equal(f.view.openingRoot({ dossiers: rows }, { saved }), null);
  await f.view.restore(rows, { saved, still: () => true });
  assert.deepEqual(f.calls[0], ['restore', 'last']);
  assert.equal(f.view.root, 'last');
});

test('an answered Ask without a star stays closed even with a retained flag or snooze', () => {
  const f = fixture({ ask: true, keep: true });
  f.position.starred = [];
  f.position.aside_until_ms = 100;
  assert.equal(f.view.canCenter('middle', true), false);
});

test('a newer Ask answer keeps the reader’s star eligible until a newer Trash receipt', async () => {
  const f = fixture({ closed: false });
  const record = f.messages.get('middle');
  record.acts = { aside_revision: 3, aside: 10, aside_done: { ask_id: 'middle' } };
  assert.equal(f.view.canCenter('middle'), false);
  assert.equal(f.view.canCenter('middle', true), true);
  record.acts.trash_revision = 2;
  record.acts.trashed = true;
  assert.equal(f.view.canCenter('middle', true), false);
  assert.equal(await f.open(), false);
  assert.equal(f.view.root, null);
  assert.equal(f.view.addressRefused, true);
  f.position.trash_revision = 3;
  assert.ok(await f.open());
  assert.equal(f.view.addressRefused, false);
});

test('a trashed target clears the previous center without restoring the saved neighbor', async () => {
  const f = fixture();
  f.position.trashed = true;
  f.view.returning = { place: { root: 'first' } };
  assert.equal(await f.open(), false);
  assert.equal(f.view.root, null);
  assert.equal(f.view.returning, null);
  assert.equal(f.view.addressRefused, true);
  assert.ok(await f.open('last'));
  assert.equal(f.view.root, 'last');
  assert.equal(f.view.addressRefused, false);
});

for (const code of ['NOT_FOUND', 'FORBIDDEN']) for (const stage of ['address', 'members']) {
  const error = Object.assign(Error(code), { details: { error: { code } } });
  test(stage + ' ' + code + ' replaces the old center with an unavailable notice', async () => {
    const f = fixture();
    f.paging.replies.delete('middle');
    f.reads[stage] = async () => { throw error; };
    assert.equal(await f.open(), false);
    assert.equal(f.view.root, null);
    assert.equal(f.view.addressRefused, true);
  });

  test('a late ' + stage + ' ' + code + ' cannot clear the new choice', async () => {
    const f = fixture();
    f.paging.replies.delete('middle');
    const pending = deferred(), entered = deferred();
    f.reads[stage] = async id => {
      if (id !== 'middle') return true;
      entered.resolve();
      return pending.promise;
    };
    const first = f.open();
    await entered.promise;
    assert.ok(await f.open('last'));
    pending.reject(error);
    assert.equal(await first, false);
    assert.equal(f.view.root, 'last');
    assert.equal(f.view.addressRefused, false);
    assert.equal(f.document.activeElement.dataset.id, 'last');
  });
}

test('a slow success cannot steal the newer selection and a transport failure is not a refusal', async () => {
  const f = fixture();
  const held = deferred(), entered = deferred();
  f.paging.replies.delete('middle');
  f.reads.members = async () => { entered.resolve(); return held.promise; };
  const first = f.open();
  await entered.promise;
  assert.ok(await f.open('last'));
  held.resolve(true);
  assert.equal(await first, false);
  assert.equal(f.view.root, 'last');
  f.reads.address = async () => { throw Error('temporary network failure'); };
  await assert.rejects(f.open(), /temporary network failure/);
  assert.equal(f.view.root, 'last');
});

test('an addressed refresh can learn that the selected star just closed elsewhere', async () => {
  const f = fixture({ previous: 'middle' });
  f.view.inspectingKept = false;
  assert.ok(await f.open());
  assert.equal(f.view.inspectingKept, true);
  f.position.below = false;
  assert.ok(await f.open());
  assert.equal(f.view.inspectingKept, false);
});

test('a denied address also reports an empty center, then clears on the next success', async () => {
  const f = fixture({ previous: null });
  f.reads.address = async () => { throw Object.assign(Error('missing'), { details: { error: { code: 'NOT_FOUND' } } }); };
  assert.equal(await f.open(), false);
  assert.equal(f.view.addressRefused, true);
  f.reads.address = async () => true;
  assert.ok(await f.open());
  assert.equal(f.view.addressRefused, false);
});

test('a Trash receipt arriving during member loading prevents selection', async () => {
  const f = fixture();
  f.paging.replies.delete('middle');
  f.reads.members = async () => {
    f.messages.get('middle').acts = { trash_revision: 3, trashed: true };
    return true;
  };
  assert.equal(await f.open(), false);
  assert.equal(f.view.root, null);
  assert.equal(f.view.addressRefused, true);
});

test('a member repaint that retires the current root cannot let the unread queue interrupt the click', async () => {
  const f = fixture({ previous: 'middle', closed: false });
  const auto = [];
  f.view.workflow.changed = () => {
    const selected = f.view.root;
    if (!selected || f.view.canCenter(selected, f.view.inspectingKept)) return;
    Promise.resolve().then(() => {
      if (f.view.root !== selected || f.view.canCenter(selected, f.view.inspectingKept)) return;
      f.view.clear();
      if (!f.view.pendingJump) auto.push(f.open('last'));
    });
  };
  f.reads.address = async id => {
    if (id === 'middle') {
      f.position.below = true;
      f.view.notify();
    }
    return true;
  };
  assert.ok(await f.open());
  await Promise.all(auto);
  assert.equal(auto.length, 0);
  assert.equal(f.view.root, 'middle');
  assert.equal(f.view.inspectingKept, true);
  assert.equal(f.view.pendingJump, null);
});

test('a cold reply that loses star membership on Trash clears only the still-current address', async () => {
  for (const supersede of [false, true]) {
    const f = fixture({ onReply: true });
    f.messages.delete('reply');
    let present = true;
    f.reads.address = async id => {
      if (id !== 'reply') return true;
      if (supersede) assert.ok(await f.open('last'));
      f.position.trashed = true;
      present = false;
      return false;
    };
    assert.equal(await f.reply(() => present), false);
    assert.equal(f.view.root, supersede ? 'last' : null);
    assert.equal(f.view.addressRefused, !supersede);
  }
});

test('grouped Notices clear an unavailable address with an already empty center', async () => {
  const f = fixture();
  f.position.trashed = true;
  assert.equal(await f.open(), false);
  assert.equal(f.view.addressRefused, true);
  const changes = [];
  f.view.workflow.changed = () => changes.push(f.view.addressRefused);
  f.view.clear();
  await Promise.resolve();
  assert.deepEqual(changes, [false]);
});

const sourceRead = between("  const anchored = route.kind === 'topic'", '  if (anchored || pageAnchor');
const arrive = between('    if (anchored && anchoredLand) {', '    } else if (anchored) {') + '}';
async function cold(code, { active = true, enabled = true, land = 'dossier' } = {}) {
  const f = fixture({ previous: null });
  const tasks = [];
  const env = {
    route: { kind: 'topic', id: 'topic', message: 'middle', land }, readingGesture: 0, topicId: 'topic',
    // A missing prepared opening exercises the fallback source read.
    openingId: null, retired: false, supersededOpening: () => false,
    api: { view: async () => ({ error: { code, message: code } }) },
    checkedView, readFailure, bootstrap: { instance_id: 'fixture', steady_dossier_order: { enabled } },
    singleDossier: f.view, firstReading: Promise.resolve(), still: () => active,
    run: task => tasks.push(task()), finishDossierArrival() {},
  };
  const run = new Function(...Object.keys(env), landing + '\nreturn (async () => {' + sourceRead + arrive + '})();');
  await run(...Object.values(env));
  await Promise.all(tasks);
  return f.view;
}

for (const code of ['NOT_FOUND', 'FORBIDDEN']) {
  test('a fresh dossier link handles a ' + code + ' source only while the arrival is current', async () => {
    assert.equal((await cold(code)).addressRefused, true);
    assert.ok(!(await cold(code, { active: false })).addressRefused);
    await assert.rejects(cold(code, { enabled: false }), new RegExp(code));
    await assert.rejects(cold(code, { land: 'question' }), new RegExp(code));
  });
}

// A Search cover match and the person page's Shared row address the root.
// The same dossier may be opened in the center only after it is kept.
for (const ask of [false, true]) for (const previous of ['first', null]) {
  test('unstarred ' + (ask ? 'answer' : 'archive') + ' opens Reader from ' + (previous ?? 'a cold link'), async () => {
    const f = fixture({ ask, previous });
    f.position.starred = [];
    const before = structuredClone(f.position);
    f.reads.members = () => assert.fail('a closed address never needs a refill');
    for (let i = 0; i < 2; i++) {
      assert.equal(await f.open(), true);
      assert.equal(f.view.root, null);
      assert.ok(!f.view.addressRefused);
      assert.equal(f.view.canCenter('middle', true), false);
      assert.deepEqual(f.position, before);
    }
    assert.deepEqual(f.calls.filter(([kind]) => kind !== 'paint'),
      Array(2).fill(['reader', { kind: 'message', id: 'middle' }, null, 'reply', true]));
    f.position.starred.push('middle');
    assert.ok(await f.open());
    assert.equal(f.view.root, 'middle');
  });
}

test('a saved place skips an unstarred archive and a kept neighbor', async () => {
  const f = fixture({ previous: null });
  f.position.starred = [];
  const saved = { root: 'middle', single: true };
  const rows = [{ root_id: 'first', kept: true }, { root_id: 'last' }];
  await f.view.restore(rows, { saved, still: () => true });
  assert.equal(f.view.root, 'last');
  assert.deepEqual(f.calls[0], ['restore', 'last']);
});

test('only a confirmed archive opens Reader, respecting newer reopen and trash receipts', async () => {
  const f = fixture();
  f.position.starred = [];
  const record = f.messages.get('middle');
  record.acts = { aside_revision: 3, aside: null };
  assert.ok(await f.open());
  assert.equal(f.view.root, 'middle');
  record.acts = { aside_revision: 4, aside: 10, trash_revision: 2, trashed: true };
  assert.equal(await f.open(), false);
  assert.equal(f.view.addressRefused, true);
  assert.equal(f.calls.some(([kind]) => kind === 'reader'), false);
  record.acts.trashed = false;
  assert.ok(await f.open());
  assert.equal(f.view.addressRefused, false);
  assert.equal(f.calls.filter(([kind]) => kind === 'reader').length, 1);
});

test('a failed Reader or a late success cannot clear another selection', async () => {
  const f = fixture();
  f.position.starred = [];
  f.reads.reader = async () => null;
  assert.equal(await f.open(), false);
  assert.equal(f.calls.at(-1)?.[0], 'reader');
  assert.equal(f.view.root, 'first');
  const entered = deferred(), held = deferred();
  f.reads.reader = still => { entered.resolve(still); return held.promise; };
  const pending = f.open();
  const still = await entered.promise;
  assert.ok(await f.open('last'));
  assert.equal(still(), false);
  held.resolve(true);
  assert.equal(await pending, false);
  assert.equal(f.view.root, 'last');
});

test('an archived answer newer than a neighbor is history, while a live reply is still dealt with', () => {
  const f = fixture({ ask: true });
  f.position.starred = [];
  f.view.pendingJump = {};
  const deals = [];
  const feed = { newestSeen: 1, viewer: 'person', singleDossierWorkflow: { view: f.view },
    state: { kept: new Set() }, arrange() {}, deal: item => deals.push(item.id) };
  const item = { id: 'answer', seq: 10, reply_to: 'middle', author_id: 'person', stack_position: f.position };
  StackFeed.prototype.arrived.call(feed, [item]);
  assert.deepEqual(deals, []);
  assert.equal(feed.state.kept.size, 0);
  assert.equal(feed.newestSeen, 10);
  StackFeed.prototype.arrived.call(feed, [item], null, null, new Set(['answer']));
  assert.deepEqual(deals, ['answer']);
  const open = { ...item, id: 'live', seq: 11, stack_position: f.messages.get('last').stack_position, reply_to: 'last' };
  StackFeed.prototype.arrived.call(feed, [open]);
  assert.deepEqual(deals, ['answer', 'live']);
});

test('a menu or composer loading a closed dossier does not open the Reader', async () => {
  const f = fixture();
  f.position.starred = [];
  assert.equal(await f.open('middle', false), false);
  assert.equal(f.view.root, 'first');
  assert.deepEqual(f.calls, []);
});

test('unstarred kept and snoozed roots remain explicit center choices', async () => {
  for (const placement of [{ aside_keep: true }, { aside_until_ms: 500 }]) {
    const f = fixture();
    Object.assign(f.position, placement, { starred: [] });
    assert.equal(f.view.canCenter('middle'), false);
    assert.ok(await f.open());
    assert.equal(f.view.root, 'middle');
    assert.equal(f.view.inspectingKept, true);
    assert.equal(f.calls.some(([kind]) => kind === 'reader'), false);
  }
});

test('a newer source Trash refuses preview and a newer local Undo overrides an earlier source', async () => {
  const f = fixture();
  f.position.starred = [];
  const source = { instance_id: 'i', source_ref: { kind: 'message', id: 'middle' },
    acts: { trashed: true, trash_revision: 2 } };
  f.reads.reader = async (_, admit) => admit(source);
  assert.equal(await f.open(), false);
  assert.equal(f.view.addressRefused, true);
  assert.equal(f.view.root, null);
  f.messages.get('middle').acts = { trashed: false, trash_revision: 3 };
  assert.equal(await f.open(), true);
  assert.equal(f.view.addressRefused, false);
});

test('Trash between preview and presentation refuses the Reader but cannot replace a later choice', async () => {
  for (const superseded of [false, true]) {
    const f = fixture();
    f.position.starred = [];
    const source = { instance_id: 'i', source_ref: { kind: 'message', id: 'middle' },
      acts: { trashed: false, trash_revision: 1 } };
    f.reads.reader = async (_, admit) => {
      assert.equal(admit(source), true);
      f.messages.get('middle').acts = { trashed: true, trash_revision: 2 };
      if (superseded) assert.ok(await f.open('last'));
      return admit(source);
    };
    assert.equal(await f.open(), false);
    assert.equal(f.view.root, superseded ? 'last' : null);
    assert.equal(f.view.addressRefused, !superseded);
  }
});

test('a slow archived step cannot leave its dossier or show progress for a replacement', async () => {
  const f = fixture(), pending = deferred();
  const presentation = { source: { topic_id: 'topic', dossier: { root_id: 'middle' } } };
  const registry = { current: presentation }, offered = [], ref = { kind: 'message', id: 'reply' };
  let expire, verify, confirm, returned;
  const env = {
    registry, singleDossier: f.view, reader: { dialog: { open: true } },
    checkedView, bootstrap: { instance_id: 'instance' },
    api: { view: async (name, args) => {
      assert.equal(name, 'stack_positions');
      assert.deepEqual(args, { topic_id: 'topic', message_ids: ['reply'] });
      return { instance_id: 'instance', topic_id: 'topic', items: [{ message_id: 'reply', stack_position: returned }] };
    } },
    setTimeout: (run, delay) => { assert.equal(delay, 300); expire = run; return 12; },
    clearTimeout: timer => assert.equal(timer, 12),
    document: { createElement: () => ({ setAttribute() {} }) }, $: () => ({ append: cue => offered.push(cue) }),
    openSource(target, opener, act, mode, card, { admitArchive, confirmStep }) {
      confirm = confirmStep;
      assert.deepEqual(target, ref);
      verify = admitArchive;
      registry.pendingOpen = 2;
      return pending.promise;
    },
  };
  const step = new Function(...Object.keys(env),
    between('let archiveProgress =', '// The position includes stars') + '\nreturn stepArchive;')(...Object.values(env));
  const run = step(presentation, ref);
  const source = { ...presentation.source, source_ref: ref };
  assert.equal(verify(source), true);
  assert.equal(verify({ ...source, topic_id: 'elsewhere' }), false);
  assert.equal(verify({ ...source, dossier: { root_id: 'other' } }), false);
  returned = { root_id: 'other' };
  await assert.rejects(confirm(), /no longer available/);
  returned = { root_id: 'middle', trashed: true, trash_revision: 2 };
  await assert.rejects(confirm(), /no longer available/);
  returned = { root_id: 'middle', trashed: false, trash_revision: 3 };
  await confirm();
  f.messages.get('middle').acts = { trashed: true, trash_revision: 2 };
  assert.equal(verify(source), true, 'a newer Undo prevails');
  f.messages.get('middle').acts = { trashed: true, trash_revision: 4 };
  assert.equal(verify(source), false);
  registry.pendingOpen = 3;
  expire();
  assert.deepEqual(offered, []);
  pending.resolve();
  await run;
});
