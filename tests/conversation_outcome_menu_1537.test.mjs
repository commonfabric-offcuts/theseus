import assert from 'node:assert/strict';
import test from 'node:test';
import { outcomeMenuItems } from '../web/outcome-menu-items.mjs';
import { OutcomeTitle } from '../web/outcome-title.mjs';

const workspace = { id: 'w', title: 'Outings', version: 3, owner_id: 'owner', coordinator_id: 'helper' };

test('Conversation preserves outcome choices and captured follow revision, omitting only rail moves', () => {
  for (const actor of ['owner', 'helper', 'reader']) for (const end of [null, { state: 'completed' }]) {
    const actions = [], record = { ...workspace, end };
    const following = { has: id => id === workspace.id, revision: 8 };
    const options = { actor, following, dimmed: false, act: (...args) => actions.push(args) };
    const all = outcomeMenuItems(record, options);
    const header = outcomeMenuItems(record, { ...options, reorder: false });
    const describe = ({ key, label, glyph }) => [key, label, glyph];
    assert.deepEqual(header.map(describe), all.filter(item => !['up', 'down'].includes(item.key)).map(describe));
    assert.ok(header.every(item => !item.keys));
    assert.equal(header.some(item => item.key === 'rename'), actor !== 'reader');
    assert.equal(header.some(item => item.key === 'onboarding'), actor === 'owner');
    assert.equal(header.some(item => item.key === 'open'), actor === 'owner' && Boolean(end));
    following.revision++;
    header.find(item => item.key === 'follow').act();
    assert.deepEqual(actions, [['follow', 8]]);
  }
});

function editor(save) {
  let active, changes = 0;
  const doc = { createElement: () => ({
    ownerDocument: doc, setAttribute() {}, removeAttribute() {}, replaceChildren() {},
    focus() { active = this; }, select() { this.selected = true; },
  }) };
  const host = doc.createElement(), title = doc.createElement(), menuButton = doc.createElement();
  const line = new OutcomeTitle({ host, title, menuButton, save, current: () => true, changed: () => changes++ });
  line.paint(workspace, true);
  const key = key => line.input.onkeydown({ key, preventDefault() {}, stopPropagation() {} });
  return { line, host, title, menuButton, key, active: () => active, changes: () => changes };
}

test('Menu-only title has no direct title shortcut and returns focus to the menu after save or Escape', async () => {
  const f = editor(async (title, start) => {
    assert.equal(start, workspace);
    return { status: 'committed', result: { workspace_id: 'w', title, version: 4 } };
  });
  assert.equal(f.title.onclick, undefined);
  assert.equal(f.title.onkeydown, undefined);
  assert.ok(f.line.edit());
  assert.ok(f.line.input.selected);
  assert.equal(f.active(), f.line.input);
  f.line.input.value = 'Trip';
  assert.ok(f.line.hasUnprotectedWriting);
  f.key('Escape');
  assert.equal(f.active(), f.menuButton);
  assert.equal(f.title.textContent, workspace.title);
  assert.equal(f.changes(), 0);
  assert.ok(f.line.edit());
  f.line.input.value = 'Short walks';
  await f.line.commit();
  assert.equal(f.title.textContent, 'Short walks');
  assert.equal(f.changes(), 1);
  assert.ok(f.host.hidden);
  assert.equal(f.active(), f.menuButton);
  assert.equal(f.line.hasUnprotectedWriting, false);
});

test('A later workspace read never changes the revision being edited or replaces unsaved words', async () => {
  const f = editor(async (title, start) => {
    assert.equal(start.version, 3);
    assert.equal(title, 'Mountain paths');
    return { status: 'refused', error: { code: 'REVISION_CONFLICT' } };
  });
  f.line.edit();
  f.line.input.value = 'Mountain paths';
  f.line.paint({ ...workspace, title: 'Shore trails', version: 4 }, true);
  await f.line.commit();
  assert.equal(f.changes(), 1);
  assert.equal(f.line.input.value, 'Mountain paths');
  assert.match(f.line.notice.textContent, /changed while you were editing/);
  assert.equal(f.active(), f.line.input);
  f.key('Escape');
  assert.equal(f.title.textContent, 'Shore trails');
  assert.equal(f.active(), f.menuButton);
  f.line.paint(null, false);
  assert.equal(f.line.edit(), false);
});
