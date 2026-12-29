import test from 'node:test';
import assert from 'node:assert/strict';
import { OutlineMenus } from '../web/outline-menus.mjs';
import { renderer799 } from './fixtures/renderer799.mjs';

function fixture(touch = false) {
  const { list } = renderer799(), doc = list.ownerDocument, calls = [], shown = [];
  doc.addEventListener = () => {};
  doc.defaultView = { open: (...args) => calls.push(args) };
  const topic = { id: 't 1', reader_may_say: true, state: 'active' };
  const workspace = { id: 'w', title: 'An outcome' };
  const item = { id: 'm', topic_id: topic.id, stack_position: { root_id: 'm' } };
  const handles = { bootstrap: { instance_id: 'i', actor: 'reader' },
    view: async () => ({ instance_id: 'i', workspace, topic, items: [item] }),
    dossierMenu: () => [{ key: 'reply', label: 'Reply', glyph: 'reply' }] };
  const outline = { doc, list, handles, drawerMedia: { matches: touch }, outcomes: new Map(),
    message: doc.createElement('p') };
  const menus = new OutlineMenus(outline, { show: ({ items }) => {
    shown.push(items);
    return { close() {}, settle: next => shown.push(next) };
  } });
  const link = (className, href) => {
    const row = doc.createElement('a');
    row.className = className;
    row.href = href;
    row.matches = selector => selector === 'a.' + className;
    list.append(row);
    return row;
  };
  return { menus, doc, outline, link, shown, calls, topic, workspace };
}

for (const touch of [false, true]) test('1631 single links open their own destination immediately on ' + (touch ? 'touch' : 'desktop'), async () => {
  const { menus, doc, link, calls, topic, workspace, shown } = fixture(touch);
  const outcome = link('ol-name', '?topic=conversation&at=waiting');
  outcome.dataset.workspaceId = workspace.id;
  const conversation = link('ol-conversation-control', '?conversation=w');
  const star = link('ol-dossier', '?topic=t+1&message=m&land=dossier');
  star.pageTarget = { kind: 'topic', id: topic.id, message: 'm', land: 'dossier' };
  star.dataset.dossierId = 'm';
  const rail = link('nav-item', '?topic=t+1&at=unread');
  rail.dataset.topicId = topic.id;
  const header = doc.createElement('button');
  header.id = 'topic-menu';
  header.dataset.topicId = topic.id;
  menus.outline.list.append(header);
  const expected = [];
  for (const row of [outcome, conversation, star, rail, header]) {
    await menus.open(row);
    assert.equal(shown.length, expected.length + 1);
    const [first, next] = shown.at(-1);
    assert.equal(first.label, 'Open in new tab');
    assert.equal(first.glyph, 'openpage');
    assert.equal(first.keys, touch ? undefined : '⌘-click');
    if (row !== conversation) assert.equal(next.separator, true);
    if (row === rail || row === header) assert.equal(next.label, 'Mark Done');
    assert.deepEqual(calls, expected);
    first.act();
    expected.push([row === header ? '?topic=t+1' : row.href, '_blank', 'noopener']);
    assert.deepEqual(calls, expected);
  }
  menus.reset();
  shown.at(-1)[0].act();
  assert.deepEqual(calls, expected, 'a retired menu cannot open a tab');
});

test('1716 an outcome groups Open in new tab with its rail action before the separator', async () => {
  for (const touch of [false, true]) {
    const { menus, outline, link, workspace, shown } = fixture(touch);
    const outcome = link('ol-name', '?topic=conversation&at=waiting');
    outcome.dataset.workspaceId = workspace.id;
    for (const key of ['hide-rail', 'show-rail', 'expand', 'collapse']) {
      outline.outcomeVisibility = id => id === workspace.id && { key };
      await menus.open(outcome);
      const [open, control, next] = shown.at(-1);
      assert.equal(open.key, 'open-link-tab');
      assert.equal(control.key, key);
      assert.equal(control.separator, false);
      assert.equal(next.separator, true);
    }
  }
});

test('1631 an immediate topic action does not wait for the permissions read or change slots', async () => {
  const { menus, outline, link, calls, topic, shown } = fixture();
  const row = link('nav-item', '?topic=t+1');
  row.dataset.topicId = topic.id;
  outline.loadedTopic = () => topic;
  const opening = menus.open(row);
  assert.equal(shown[0][0].awaiting, false);
  assert.equal(shown[0][1].awaiting, true);
  shown[0][0].act();
  assert.deepEqual(calls, [[row.href, '_blank', 'noopener']]);
  await opening;
  assert.equal(shown[1][0].key, shown[0][0].key);
  assert.equal(shown[1][1].separator, true);
});

test('1631 a batch of selected topics never offers to open a tab', () => {
  const { menus, outline, link, shown } = fixture();
  const row = link('nav-item', '?topic=t1');
  const outcome = { id: 'w', folders: { rows: new Map() } };
  const selection = outline.folderSelection = { ids: new Set(['t1']), folderIds: new Set(), outcome,
    get size() { return this.ids.size; }, ready: () => true };
  menus.selectionMenu(row, null, outcome, () => true);
  assert.equal(shown[0][0].key, 'open-link-tab');
  selection.ids.add('t2');
  menus.selectionMenu(row, null, outcome, () => true);
  assert.equal(shown[1].some(item => item.key === 'open-link-tab'), false);
});

test('1631 lifting a held rail link cannot click the sheet before a separate tap', t => {
  const { menus, outline, link, shown, calls } = fixture(true);
  const row = link('ol-conversation-control', '?conversation=w');
  menus.row = target => target === row ? row : null;
  const events = outline.list.listeners;
  let held;
  t.mock.method(globalThis, 'setTimeout', callback => { held = callback; return 1; });
  t.mock.method(globalThis, 'clearTimeout', () => { held = null; });
  const press = type => {
    const event = { type, target: row, pointerType: 'touch', isPrimary: true,
      clientX: 40, clientY: 300, preventDefault() { this.prevented = true; } };
    events[type]?.(event);
    return Boolean(event.prevented);
  };
  press('pointerdown');
  press('pointerup');
  assert.equal(press('touchend'), false, 'ordinary taps still follow the link');
  press('pointerdown');
  held();
  press('pointerup');
  assert.equal(press('touchend'), true, 'the release cannot generate a compatibility click');
  assert.deepEqual(calls, []);
  assert.equal(shown.length, 1);
  shown[0][0].act();
  assert.deepEqual(calls, [[row.href, '_blank', 'noopener']]);
});
