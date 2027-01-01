import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from '../web/api.mjs';
import { mountOutcomes, waiting } from './src/outcomes.mjs';

const turn = () => new Promise(resolve => setImmediate(resolve));
const total = (unread, questions = 0, to_accept = 0) =>
  ({ unread, addressed: 0, wait_counts: { questions, to_accept } });
const flagged = id => ({ workspace_ids: [id], folder_counts: true });

async function setup(t) {
  const frames = [], tasks = [], calls = [], replies = [], optionsSeen = [];
  const element = () => ({
    hidden: true, firstChild: {}, dataset: {}, classList: { toggle() {} },
    append(first, last) { this.firstChild = first; this.lastChild = last; },
    setAttribute() {}, removeAttribute() {}, addEventListener() {}, scrollIntoView() {},
    insertBefore() {}, remove() {}, replaceChildren() {},
  });
  const retry = element(), labels = new Map();
  retry.textContent = 'Directory unavailable. Retry';
  retry.addEventListener = (event, listener) => { if (event === 'click') retry.click = listener; };
  globalThis.document = { getElementById: id => id === 'retry-outcomes' ? retry : element(), createElement() {
    return { ...element(), setAttribute(name, value) {
      if (name === 'aria-label') labels.set(this.dataset.outcome, value);
    } };
  } };
  globalThis.window = { requestAnimationFrame: fn => frames.push(fn), setTimeout: fn => tasks.push(fn) };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const bootstrap = { instance_id: 'here', limits: { page_max: 2 } };
  const api = { async view(name, args, options) {
    assert.equal(options.readClass, 'background');
    if (name === 'workspaces') return { instance_id: 'here',
      items: (args.cursor ? ['c', 'd'] : ['a', 'b']).map(id => ({ id, title: id })),
      next_cursor: args.cursor ? null : 'second' };
    assert.equal(name, 'workspace_counts');
    calls.push(args);
    optionsSeen.push(options);
    const items = args.workspace_ids.map(id => ({ id }));
    const result = args.folder_counts && await replies.shift();
    if (result instanceof Error) throw result;
    return { instance_id: 'here', items, ...result };
  } };
  const session = new AbortController();
  const directory = mountOutcomes({ api, bootstrap }, session.signal, () => {}, () => {}, () => false, () => {});
  await directory.first();
  const paint = async id => {
    directory.select(id);
    directory.painted(id);
    frames.splice(0).forEach(fn => fn());
    tasks.splice(0).forEach(fn => fn());
    await turn();
  };
  return { directory, paint, calls, replies, session, optionsSeen, api, retry, labels };
}

test('first paint precedes counts and only the first batch gets the folder flag', async t => {
  const { directory, paint, calls, replies } = await setup(t);
  directory.select('c');
  directory.painted('c');
  directory.painted('c');
  await turn();
  assert.deepEqual(calls, []);
  replies.push({ folder_counts: { c: { parent: total(2), child: total(2, 0, 1) } } });
  await paint('c');
  assert.deepEqual(calls.splice(0), [flagged('c')]);
  assert.equal(directory.counts('c').get('parent').unread, 2);
  assert.equal(waiting(directory.counts('c').get('child')), 1);
  directory.changed([{ resource_kind: 'delivery' }]);
  await turn();
  assert.deepEqual(calls.splice(0), [{ workspace_ids: ['c', 'a'], folder_counts: true }, { workspace_ids: ['b', 'd'] }]);
  directory.changed([{ resource_kind: 'workspace' }]);
  await turn();
  assert.deepEqual(calls.splice(0), [flagged('c')]);
  directory.painted(null);
  directory.changed([{ resource_kind: 'mark' }]);
  await turn();
  assert.deepEqual(calls, [{ workspace_ids: ['a', 'b'] }, { workspace_ids: ['c', 'd'] }]);
});

test('omission, malformed totals and refusal keep the last map, an empty map clears it', async t => {
  const { directory, paint, replies, calls } = await setup(t);
  replies.push({ folder_counts: { b: { parent: total(2, 1) } } });
  await paint('b');
  const previous = directory.counts('b');
  assert.equal(waiting(previous.get('parent')), 1);
  for (const reply of [{}, { folder_counts: {} }, { folder_counts: { b: { parent: total(-1) } } },
    new Error('busy'), { instance_id: 'elsewhere', folder_counts: { b: {} } }]) {
    replies.push(reply);
    directory.changed([{ resource_kind: 'folder' }]);
    await turn();
    assert.equal(directory.counts('b'), previous);
  }
  replies.push({ folder_counts: { b: {} } });
  directory.changed([{ resource_kind: 'folder' }]);
  await turn();
  assert.equal(directory.counts('b').size, 0);
  assert.deepEqual(calls, Array(7).fill(flagged('b')));
});

test('a late response cannot follow an outcome change or sign-out', async t => {
  const { directory, paint, replies, session } = await setup(t);
  const held = Promise.withResolvers();
  replies.push(held.promise, { folder_counts: { b: { same: total(4) } } });
  await paint('a');
  await paint('b');
  held.resolve({ folder_counts: { a: { same: total(12) } } });
  await turn();
  assert.equal(directory.counts('a'), undefined);
  assert.equal(directory.counts('b').get('same').unread, 4);
  session.abort();
  assert.equal(directory.counts('b'), undefined);
});

test('a busy first count retries quietly and cannot hold or replace a new batch', async t => {
  const { directory, paint, calls, replies, optionsSeen } = await setup(t);
  const first = Promise.withResolvers();
  replies.push(first.promise, { folder_counts: { b: { parent: total(3) } } });
  await paint('b');
  assert.equal(optionsSeen[0].quietBusy, true);
  assert.equal(optionsSeen[0].whileBusy(), true);
  directory.changed([{ resource_kind: 'delivery' }]);
  await turn();
  assert.equal(calls.length, 3);
  assert.equal(optionsSeen[0].whileBusy(), false);
  first.resolve({ folder_counts: { b: {} } });
  await turn();
  assert.equal(directory.counts('b').get('parent').unread, 3);
});

test('the first count survives four server refusals without another event or a directory warning', async t => {
  const { directory, paint, api, retry } = await setup(t);
  const requests = [], pauses = [];
  const transport = new Api('fixture', async (_, init) => {
    requests.push(JSON.parse(init.body));
    if (requests.length <= 4)
      return Response.json({ recorded: false, error: { code: 'SERVER_BUSY' } }, { status: 503 });
    return Response.json({ instance_id: 'here', items: [{ id: 'a' }], folder_counts: { a: { parent: total(4) } } });
  }, async ms => { pauses.push(ms); });
  api.view = transport.view.bind(transport);
  await paint('a');
  assert.equal(requests.length, 5);
  assert(requests.every(r => r.name === 'workspace_counts' && r.args.folder_counts));
  assert.equal(pauses.length, 4);
  assert.equal(retry.hidden, true);
  assert.equal(directory.counts('a').get('parent').unread, 4);
});

test('an older batch cannot replace a newer folder-only update', async t => {
  const { directory, paint, replies } = await setup(t);
  await paint('a');
  const batch = Promise.withResolvers();
  replies.push(batch.promise, { folder_counts: { a: { inside: total(4) } } });
  directory.changed([{ resource_kind: 'mark' }]);
  await turn();
  directory.changed([{ resource_kind: 'folder' }]);
  await turn();
  batch.resolve({ folder_counts: { a: {} } });
  await turn();
  assert.equal(directory.counts('a').get('inside').unread, 4);
});

const refused = { error: { code: 'SERVER_BUSY' } };
const arrival = [{ resource_kind: 'delivery' }];

test('a failed directory reload still recovers a blank folder without another event', async t => {
  const { directory, paint, calls, replies, api, retry, optionsSeen } = await setup(t);
  replies.push({ folder_counts: { b: {} } }, { folder_counts: { b: { inside: total(1) } } });
  await paint('b');
  const original = api.view;
  api.view = async name => {
    assert.equal(name, 'workspaces');
    api.view = original;
    return refused;
  };
  directory.changed([{ resource_kind: 'workspace' }]);
  await turn();
  assert.deepEqual(calls, [flagged('b'), flagged('b')]);
  assert.equal(optionsSeen.at(-1).quietBusy, true);
  assert.equal(directory.counts('b').get('inside').unread, 1);
  assert.equal(retry.hidden, false);
  assert.equal(retry.textContent, 'Directory unavailable. Retry');
});

test('a single refused batch updates both the selected folder and another outcome without another event', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { directory, paint, calls, replies, retry, labels, optionsSeen } = await setup(t);
  replies.push({ folder_counts: { b: {} } }, refused, {
    items: [{ id: 'b' }, { id: 'a', unread: 1 }], folder_counts: { b: { inside: total(1) } },
  });
  await paint('b');
  directory.changed(arrival);
  await turn();
  assert.equal(labels.get('a'), 'a');
  assert.equal(directory.counts('b').size, 0);
  assert.equal(retry.hidden, true);
  t.mock.timers.tick(3000);
  await turn();
  const batch = { workspace_ids: ['b', 'a'], folder_counts: true };
  assert.deepEqual(calls, [flagged('b'), batch, batch, { workspace_ids: ['c', 'd'] }]);
  assert(optionsSeen.every(options => options.quietBusy));
  assert.equal(labels.get('a'), 'a, 1 new');
  assert.equal(directory.counts('b').get('inside').unread, 1);
  t.mock.timers.tick(30000);
  assert.equal(retry.hidden, true);
});

test('only the failed page repeats, and Retry wakes it after 30 seconds without a second timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { directory, paint, api, retry, labels } = await setup(t);
  await paint('a');
  let first = 0, last = 0, blocked = true;
  api.view = async (name, { workspace_ids }) => {
    if (workspace_ids[0] === 'a') first++;
    else { last++; if (blocked) return refused; }
    return { instance_id: 'here', items: workspace_ids.map(id => ({ id, unread: 2 })) };
  };
  directory.changed(arrival);
  await turn();
  for (let i = 0; i < 9; i++) { t.mock.timers.tick(3000); await turn(); }
  t.mock.timers.tick(2999);
  assert.equal(retry.hidden, true);
  t.mock.timers.tick(1);
  await turn();
  assert.equal(retry.hidden, false);
  assert.equal(retry.textContent, 'Retry');
  assert.equal(labels.get('c'), 'c');
  blocked = false;
  retry.click();
  retry.click();
  await turn();
  t.mock.timers.tick(30000);
  await turn();
  assert.equal(first, 1);
  assert.equal(last, 12);
  assert.equal(retry.hidden, true);
  assert.equal(labels.get('a'), 'a, 2 new');
  assert.equal(labels.get('c'), 'c, 2 new');
});

test('a newer change or sign-out cancels a sleeping batch and its warning', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { directory, paint, calls, replies, retry, session } = await setup(t);
  await paint('b');
  replies.push(refused, { folder_counts: { b: { inside: total(2) } } }, refused);
  directory.changed(arrival);
  await turn();
  directory.changed(arrival);
  await turn();
  t.mock.timers.tick(30000);
  await turn();
  assert.equal(calls.length, 4);
  assert.equal(directory.counts('b').get('inside').unread, 2);
  assert.equal(retry.hidden, true);
  directory.changed(arrival);
  await turn();
  session.abort();
  t.mock.timers.tick(30000);
  await turn();
  assert.equal(calls.length, 5);
  assert.equal(retry.hidden, true);
});

test('an obsolete response cannot clear a new warning or replace a newer outcome count', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { directory, paint, replies, retry, labels, optionsSeen } = await setup(t);
  await paint('b');
  const older = Promise.withResolvers();
  replies.push(older.promise, { items: [{ id: 'a' }, { id: 'a' }] },
    { items: [{ id: 'a', unread: 2 }, { id: 'b' }] });
  directory.changed(arrival);
  await turn();
  directory.changed(arrival);
  await turn();
  assert(optionsSeen[1].signal.aborted);
  assert.equal(retry.hidden, false);
  older.resolve({ items: [{ id: 'a', unread: 1 }, { id: 'b' }] });
  await turn();
  assert.equal(labels.get('a'), 'a');
  assert.equal(retry.hidden, false);
  retry.click();
  await turn();
  assert.equal(labels.get('a'), 'a, 2 new');
  assert.equal(retry.hidden, true);
});
