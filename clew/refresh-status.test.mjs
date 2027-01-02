import test from 'node:test';
import assert from 'node:assert/strict';
import { refreshState, elapsed, refreshLines } from './src/refresh-status.mjs';
import { clewRequest, currentCover, pinRequest, refreshActions } from './src/refresh-action.mjs';
import { configureCoverRefresh } from '../web/cover-refresh.mjs';

const min = 60_000, hour = min * 60;
const asked = { state: 'pending', phase: 'asked', recipient: 'robin', at_ms: 100,
  request_id: 'r1', observed_revision: 2, quiet_at_ms: 100 + 20 * min };
const state = (request, age, actor = 'reader', revision = 2) =>
  refreshState(request, revision, actor, asked.at_ms + age);

test('only the hosted turn counts as updating, and turn end restarts the quiet deadline', () => {
  assert.equal(state(asked, 0).phase, 'asked');
  assert.equal(state({ ...asked, acknowledged: true }, min).phase, 'asked');
  const live = { ...asked, phase: 'updating', quiet_at_ms: null };
  assert.equal(state(live, hour).phase, 'updating');
  assert.equal(state(live, hour).retry, false);
  const ended = { ...asked, last_turn_ms: 100 + hour, quiet_at_ms: 100 + hour + 20 * min };
  assert.equal(state(ended, 80 * min - 1).phase, 'asked');
  assert.equal(state(ended, 80 * min).phase, 'quiet');
  assert.equal(state(ended, 80 * min).at, 100);
});

test('quiet is visible to the recipient, but only another reader can ask again', () => {
  assert.equal(state(asked, 20 * min).retry, true);
  assert.equal(state(asked, 20 * min, 'robin').retry, false);
  assert.equal(state({ ...asked, phase: 'quiet' }, min).phase, 'quiet');
  assert.equal(state(asked, 20 * min, 'reader', 3), null);
  assert.equal(state({ ...asked, state: 'completed' }, min), null);
});

test('no-change confirmation runs from completion until expiry or a new revision', () => {
  const checked = Object.freeze({ ...asked, state: 'completed', completion: 'unchanged',
    phase: 'up_to_date', completed_ms: 100 + hour, expires_ms: 100 + 25 * hour });
  assert.deepEqual(state(checked, 25 * hour - 1), { phase: 'up_to_date', at: checked.completed_ms, retry: false });
  assert.equal(state(checked, 25 * hour), null);
  assert.equal(state(checked, hour, 'reader', 3), null);
  assert.equal(state(null, hour), null);
  assert.deepEqual([-1, 59999, 60000, 24 * min, hour, 3 * 24 * hour].map(elapsed),
    ['just now', 'just now', '1 min', '24 min', '1 hr', '3 days']);
});

test('side and gallery pins use one admitted target, including an image carrier and a joined dossier', () => {
  const pin = { id: 'reply', root_id: 'root', refresh: asked, refresh_revision: 4, sent_ms: 100 };
  assert.deepEqual(pinRequest({ ...pin, kind: 'message' }),
    { type: 'message', id: 'reply', revision: 2, refresh: asked, refresh_revision: 4 });
  for (const kind of ['cover', 'dossier']) assert.deepEqual(pinRequest({ ...pin, kind }),
    { type: 'cover', id: 'root', refresh: asked, refresh_revision: 4 });
  assert.deepEqual(pinRequest({ kind: 'picture', update_message: { id: 'carrier', revision: 2,
    acts: { message_refresh: asked, message_refresh_revision: 5 } } }),
    { type: 'message', id: 'carrier', revision: 2, refresh: asked, refresh_revision: 5 });
  assert.equal(pinRequest({ ...pin, kind: 'message', sent_ms: undefined }), null);
  assert.equal(pinRequest({ ...pin, kind: 'message', moved: true }), null);
});

test('a pin uses the current revision after Done and never retries another request or root', () => {
  const target = pinRequest({ kind: 'dossier', root_id: 'root', refresh: asked, refresh_revision: 4 });
  const answer = { topic_id: 'topic', message_id: 'root', root_id: 'root',
    cover_revision: 3, refresh: asked, refresh_revision: 4 };
  assert.equal(currentCover(target, answer, 'topic').revision, 3);
  for (const change of [{ root_id: 'new' }, { topic_id: 'new' }, { message_id: 'other' },
    { refresh: null }, { refresh: { ...asked, request_id: 'replaced' } }, { cover_revision: null }]) {
    assert.equal(currentCover(target, { ...answer, ...change }, 'topic'), null);
  }
});

const agent = { actor_id: 'robin', kind: 'agent', enabled: true, receiving: true };
const bootstrap = { actor: 'reader', instance_id: 'my-board', authority: { authority_id: 'one', authority_epoch: 2 } };
test('topic readers keep permissions across unrelated headers without a workspace read', async () => {
  const view = { topic: { id: 'garden' }, participants: [agent] };
  const controller = new AbortController();
  const calls = [], request = { ...asked, phase: 'quiet' };
  const api = { async view(name, args, options) {
    calls.push({ name, args, options });
    const actors = [{ id: 'robin', kind: 'agent', reachable: true }];
    const items = [{ message_id: 'root', cover_refresh_eligible: true, cover_revision: 2 }];
    return { instance_id: bootstrap.instance_id, topic_id: 'garden', items, actors };
  } };
  const { permitted } = refreshActions(controller.signal, { api, bootstrap }, () => view, assert.fail, () => {});
  const message = { type: 'message', id: 'reply', refresh: request };
  const cover = { type: 'cover', id: 'root', refresh: request };
  assert.equal(permitted(message, agent), true);
  for (const change of [{ enabled: false }, { receiving: false }, { seat_ended: true }, { kind: 'human' }]) {
    assert.equal(permitted(message, { ...agent, ...change }), false);
  }
  assert.equal(calls.length, 0);
  assert.equal(permitted(cover), false);
  assert.equal(permitted(cover), false);
  assert.equal(permitted(message), false);
  await new Promise(resolve => setImmediate(resolve));
  view.topic = { ...view.topic, version: 2 };
  assert.equal(permitted(cover), true);
  assert.equal(permitted(message), true);
  assert.deepEqual(calls.map(c => c.name), ['dossier_selection', 'topic_mention_recipients']);
  assert(calls.every(c => c.options.readClass === 'background' && c.options.retryBusy === false));
  view.topic.archived = true;
  assert.equal(permitted(cover), false);
  assert.equal(permitted(message, agent), false);
  view.topic.archived = false;
  view.outcomeTarget = { word: 'reached' };
  assert.equal(permitted(message, agent), false);
  controller.abort();
});

test('a busy pin read is bounded and a checked message menu cannot bypass revocation', async () => {
  const view = { topic: { id: 'garden' }, participants: [agent] };
  const controller = new AbortController(), notices = [], calls = [];
  const api = { async view(name, args, options) {
    calls.push({ name, options });
    throw Error('Busy');
  } };
  const signal = controller.signal, session = { api, bootstrap };
  const { send } = refreshActions(signal, session, () => view, text => notices.push(text), assert.fail);
  await send({}, { type: 'cover', id: 'root', refresh: asked }, () => true);
  assert.equal(calls[0].name, 'dossier_cover');
  assert.equal(calls[0].options.retryBusy, 'opening');
  assert.equal(calls[0].options.readClass, 'foreground');
  assert.equal(notices.length, 1);
  const lines = refreshLines(signal, session, () => view, assert.fail);
  const item = { id: 'message', revision: 2, acts: { message_refresh: { ...asked, state: 'completed',
    completion: 'unchanged', completed_ms: Date.now(), expires_ms: Date.now() + 24 * hour } } };
  assert.equal(lines.canAsk(item, 'update'), true);
  view.participants = [{ ...agent, enabled: false }];
  assert.equal(lines.canAsk(item, 'update'), false);
  assert.equal(lines.menu({}, item, 'update'), undefined);
  view.participants = [agent];
  view.topic.archived = true;
  assert.equal(lines.canAsk(item, 'update'), false);
  item.acts.message_refresh.expires_ms = 0;
  assert.equal(lines.canAsk(item, 'update'), false);
  assert.equal(lines.canAsk({ ...item, acts: {} }, 'update'), false);
  controller.abort();
});

test('a menu retry cannot follow a live completion during its permission read', async () => {
  const controller = new AbortController(), notices = [];
  const view = { topic: { id: 'garden' }, participants: [agent] };
  const { promise, resolve } = Promise.withResolvers();
  const api = { view: () => promise };
  const lines = refreshLines(controller.signal, { api, bootstrap }, () => view, text => notices.push(text));
  let latest = { id: 'message', revision: 2, acts: { message_refresh: { ...asked, phase: 'quiet' },
    message_refresh_revision: 4 } };
  let reads = 0;
  const pending = lines.menu({}, latest, 'update', () => { reads++; return latest; });
  assert.equal(reads, 1);
  latest = { ...latest, acts: { message_refresh: { ...asked, state: 'completed', completion: 'unchanged',
    completed_ms: Date.now(), expires_ms: Date.now() + 24 * hour }, message_refresh_revision: 5 } };
  assert.equal(lines.canAsk(latest, 'update'), true);
  resolve({ instance_id: bootstrap.instance_id, actors: [{ id: 'robin', kind: 'agent', reachable: true }] });
  await pending;
  assert.equal(reads, 2);
  assert.deepEqual(notices, []);
  controller.abort();
});

test('cover menus recheck a quiet act after permission, including an opener outside the live map', async () => {
  for (const paged of [false, true]) for (const completed of [false, true]) {
    const controller = new AbortController();
    const view = { topic: { id: 'garden' }, participants: [agent] };
    const id = 'root-' + paged + '-' + completed, calls = [], writes = [];
    const item = { id, acts: { cover_revision: 2, cover_refresh_revision: 4,
      cover_refresh: { ...asked, phase: 'quiet' } } };
    const result = { instance_id: bootstrap.instance_id, topic_id: 'garden',
      items: [{ message_id: id, cover_refresh_eligible: true, cover_revision: 2 }] };
    const { promise, resolve } = Promise.withResolvers();
    const api = {
      view(name, args, options) {
        calls.push([name, args.message_ids, options.readClass]);
        return options.readClass === 'background' ? result : promise;
      },
      async command(envelope) {
        writes.push(envelope);
        return { ...envelope, recorded: true, status: 'committed', result: { refresh_revision: 5, refresh: asked } };
      },
    };
    const storage = new Map();
    const doc = { defaultView: { localStorage: { getItem: k => storage.get(k),
      removeItem: k => storage.delete(k), setItem: (k, v) => storage.set(k, v) } }, querySelectorAll: () => [] };
    configureCoverRefresh(() => ({ bootstrap, api, changed() {} }));
    const lines = refreshLines(controller.signal, { api, bootstrap }, () => view, assert.fail);
    if (paged) await lines.prepareCoverMenu(item);
    else {
      assert.equal(lines.canAsk(item, 'cover'), false);
      await new Promise(done => setImmediate(done));
    }
    assert.equal(lines.canAsk(item, 'cover'), true);
    let live = item, opener = item, reads = 0;
    const reload = paged && (async () => { reads++; opener = live; return true; });
    const pending = lines.menu(doc, item, 'cover', () => paged ? opener : live, reload);
    assert.deepEqual(calls, ['background', 'foreground'].map(kind => ['dossier_selection', [id], kind]));
    assert.equal(reads, 0);
    if (completed) live = { id, acts: { cover_revision: 2, cover_refresh_revision: 5,
      cover_refresh: { ...asked, state: 'completed', completion: 'unchanged',
        completed_ms: Date.now(), expires_ms: Date.now() + 24 * hour } } };
    resolve(result);
    await pending;
    assert.equal(reads, Number(paged));
    assert.deepEqual(writes.map(request => [request.kind, request.target.message_id, request.expected.cover_revision]),
      completed ? [] : [['stack.cover_refresh', id, 2]]);
    controller.abort();
  }
});

test('a reader cannot send a retry after the off-roster writer loses topic access', async () => {
  const controller = new AbortController();
  const notices = [], calls = [];
  const view = { topic: { id: 'garden' }, participants: [] };
  const api = { async view(name, args, options) {
    calls.push([name, args.tokens, options.readClass]);
    return { instance_id: bootstrap.instance_id,
      actors: [{ id: 'robin', kind: 'agent', reachable: calls.length === 1 }] };
  } };
  const target = { id: 'message', type: 'message', revision: 2, refresh: asked };
  const { permitted, send } = refreshActions(controller.signal, { api, bootstrap }, () => view,
    words => notices.push(words), () => {});
  assert.equal(permitted(target), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(permitted(target), true);
  await send({}, target, () => true);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /writer changed/);
  assert.deepEqual(calls, ['background', 'foreground'].map(c => ['topic_mention_recipients', ['robin'], c]));
  controller.abort();
});

test('quiet retries reuse a saved envelope through revision changes and share a single flight', async () => {
  const key = 'aim-next-cover-refresh:["my-board","reader","root"]';
  const saved = { v: 1, kind: 'stack.cover_refresh', target: { message_id: 'root' }, args: {},
    operation_id: 'original', instance_id: bootstrap.instance_id,
    expected: { authority: bootstrap.authority, cover_revision: 2 } };
  const storage = new Map([[key, JSON.stringify(saved)]]);
  const doc = { defaultView: { localStorage: { getItem: k => storage.get(k),
    removeItem: k => storage.delete(k), setItem: (k, v) => storage.set(k, v) } }, querySelectorAll: () => [] };
  const writes = [];
  const api = { async command(envelope) {
    writes.push(envelope);
    if (writes.length === 1) throw Error('Lost receipt');
    return { ...envelope, recorded: true, status: 'committed', result: { refresh_revision: 5, refresh: asked } };
  } };
  configureCoverRefresh(() => ({ bootstrap, api, changed() {} }));
  const target = { type: 'cover', id: 'root', revision: 3, refresh: { ...asked, phase: 'quiet' }, refresh_revision: 4 };
  const first = clewRequest(doc, target);
  assert(first.state().pending);
  await Promise.all([first.send(), clewRequest(doc, target).send()]);
  assert.deepEqual(writes, [saved]);
  assert.match(first.state().error, /not confirmed/);
  assert.deepEqual(JSON.parse(storage.get(key)), saved);
  await clewRequest(doc, target).send();
  assert.deepEqual(writes, [saved, saved]);
  assert.equal(storage.size, 0);
});

test('expiry of a first cover removes the line before rechecking the held title and panel', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 });
  const controller = new AbortController();
  const host = { isConnected: true, classList: new Set(),
    ownerDocument: { createElement: () => ({ dataset: {}, append() {}, setAttribute() {},
      remove() { host.line = null; } }) },
    append(line) { this.line = line; line.parentNode = this; } };
  host.classList.remove = host.classList.delete;
  const lines = refreshLines(controller.signal, { bootstrap }, () => ({ topic: { id: 'garden' }, participants: [agent] }), assert.fail);
  let closed = 0;
  lines.cover(host, 'root', { revision: 0, refresh: { ...asked, observed_revision: 0, state: 'completed',
    completion: 'unchanged', completed_ms: 100, expires_ms: 100 + 24 * hour } }, () => {
    assert.equal(host.line, null);
    assert.equal(host.classList.has('has-refresh'), false);
    closed++;
  });
  assert(host.line);
  t.mock.timers.tick(24 * hour);
  assert.equal(closed, 1);
  controller.abort();
});
