import assert from 'node:assert/strict';
import test from 'node:test';
import { RailRenameClick, RailTopicRename, railRenameOverlay } from '../web/rail-rename.mjs';

function clicks() {
  const listeners = new Map();
  const click = new RailRenameClick({ addEventListener: (name, callback) => listeners.set(name, callback) });
  const row = { contains: target => target === row };
  const main = { closest: () => null };
  const calls = [];
  const choose = (detail, eligible = true, on = row) => click.choose(on, { detail }, {
    eligible, activate: () => calls.push('open'), rename: () => calls.push('rename'),
  });
  return { choose, row, main, calls, listeners };
}

test('a single click acts immediately and the browser’s second click renames the retained row', () => {
  const { choose, calls } = clicks();
  choose(1);
  assert.deepEqual(calls, ['open']);
  choose(2);
  assert.deepEqual(calls, ['open', 'rename']);
});

test('a main-pane pointer press disarms rename after the first click has acted', () => {
  const { choose, main, calls, listeners } = clicks();
  choose(1);
  listeners.get('pointerdown')({ target: main, pointerType: 'mouse', button: 0 });
  choose(2);
  assert.deepEqual(calls, ['open', 'open']);
});

test('a second click after an immediate separate control action still acts', () => {
  const { choose, calls } = clicks();
  choose(1, false);
  choose(2);
  assert.deepEqual(calls, ['open', 'open']);
});

test('a competing rename can close an idle topic editor and preserves a dirty one', () => {
  const rename = new RailTopicRename({ doc: {} });
  let dirty = true, closed = false;
  rename.editor = { writing: () => dirty, close: () => { closed = true; } };
  assert.equal(rename.closeIdle(), false);
  assert.equal(closed, false);
  dirty = false;
  assert.equal(rename.closeIdle(), true);
  assert.equal(closed, true);
});

test('a deferred rename opens only on its target route and can be cancelled before it is ready', () => {
  const bootstrap = { instance_id: 'i', actor: 'reader', authority: { authority_id: 'a', authority_epoch: 1 } };
  const rename = new RailTopicRename({ doc: {}, bootstrap });
  const topic = { id: 'b' }, outcome = { id: 'w1' }, starts = [];
  const row = { isConnected: true, contains: target => target === row };
  const handles = id => ({ bootstrap, route: { kind: 'topic', id } });
  rename.start = (...args) => starts.push(args);
  rename.request(outcome, topic, row);
  rename.resume(handles('c'));
  assert.deepEqual(starts, []);
  rename.request(outcome, topic, row);
  rename.cancelPending();
  rename.resume(handles('b'));
  assert.deepEqual(starts, []);
  rename.request(outcome, topic, row);
  rename.cancelPending({});
  rename.resume(handles('b'));
  assert.deepEqual(starts, []);
  rename.request(outcome, topic, row);
  rename.cancelPending(row);
  rename.resume(handles('b'));
  assert.deepEqual(starts, [[outcome, topic, row]]);
});

test('cancelled full-title reads never open a late editor or report a late error', async () => {
  const row = { contains: target => target === row, getClientRects: () => [{}] };
  const errors = [], outcome = { id: 'workspace', item: {} };
  const topic = { id: 'topic', creator_id: 'reader', workspace_id: outcome.id, title_truncated: true };
  const handles = { bootstrap: { instance_id: 'instance', actor: 'reader' }, view: null };
  const rename = new RailTopicRename({ doc: {}, handles, renameRowCurrent: () => () => true,
    folderSelection: { admits: () => true, closeIdleRename: () => true },
    tree: { say: error => errors.push(error) } });
  let finish;
  handles.view = () => new Promise(resolve => { finish = resolve; });
  const read = rename.start(outcome, topic, row);
  rename.cancelPending({});
  finish({ instance_id: 'instance', topic: { ...topic, title_truncated: false } });
  await read;
  assert.equal(rename.editor, undefined);
  handles.view = () => new Promise((_, reject) => { finish = reject; });
  const bad = rename.start(outcome, topic, row);
  rename.cancelPending();
  finish(Error('late refusal'));
  await bad;
  assert.deepEqual(errors, []);
});

test('a second click before navigation retires its old page waits for the new topic', () => {
  const bootstrap = { instance_id: 'i', actor: 'reader', authority: { authority_id: 'a', authority_epoch: 1 } };
  const here = id => ({ bootstrap, route: { kind: 'topic', id } });
  const outline = { doc: {}, bootstrap, handles: here('a') };
  const rename = new RailTopicRename(outline);
  const topic = { id: 'b' }, outcome = { id: 'w' }, row = { isConnected: true }, starts = [];
  rename.start = (...args) => starts.push(args);
  rename.request(outcome, topic, row);
  assert.deepEqual(starts, []);
  rename.begin(true);
  rename.resume(here('b'));
  assert.deepEqual(starts, [[outcome, topic, row]]);
  rename.request(outcome, topic, row);
  rename.begin(true);
  outline.handles = null;
  rename.begin(true);
  rename.resume(here('b'));
  assert.equal(starts.length, 1);
});

test('rename uses the scrolled padding box and keeps the original text inset', () => {
  // The field starts 1px before the title and is centered with translateY.
  const win = { getComputedStyle: () => ({ paddingInlineEnd: '8px' }) };
  const host = { ownerDocument: { defaultView: win }, append() {},
    getBoundingClientRect: () => ({ left: 40, top: 100 }),
    clientLeft: 3, clientTop: 2, scrollLeft: 12, scrollTop: 230 };
  const title = { getBoundingClientRect: () => ({
    left: 40 + 3 + 35 - host.scrollLeft, top: 100 + 2 + 285 - host.scrollTop, height: 19,
  }) };
  const row = { isConnected: true, dataset: {}, getClientRects: () => [{}],
    getBoundingClientRect: () => ({ height: 24, right: 260 - host.scrollLeft }),
    querySelector: () => title };
  const form = { classList: { add() {} }, style: {} };
  const overlay = railRenameOverlay(host, row, '.topic-rail-title', form);
  const coords = () => [form.style.left, form.style.top, form.style.width];
  assert.deepEqual(coords(), ['34px', '294.5px', '175px']);
  host.scrollTop = 253;
  host.scrollLeft = 0;
  overlay.position();
  assert.deepEqual(coords(), ['34px', '294.5px', '175px']);
});
