import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { WritingInput } from '../web/writing-input.mjs';
import { addressedTo } from '../web/at-names.mjs';

const person = { id: 'p-' + '1'.repeat(32), name: 'Cynthia', preferName: true };
const agent = { id: 'fixture-notebook-agent' };

function setup(members = [agent, person]) {
  const doc = miniDocument(), host = doc.createElement('div'), field = doc.createElement('textarea');
  host.append(field);
  field.id = 'body';
  field.ownerDocument = doc;
  field.after = node => host.append(node);
  field.focus();
  const editor = {
    draft: { body: '', addressees: [] },
    edit(patch) { Object.assign(this.draft, patch); },
    offerAddressees() {},
  };
  let reads = 0;
  const report = () => addressedTo(editor.draft.body, members, editor.draft.addressees,
    (problem, start) => input.paintMentionProblem(problem, () => {}, start));
  const input = new WritingInput({ field, editor: () => editor, members: () => { ++reads; return members; }, changed: report });
  const type = (text, at = text.length) => {
    field.value = text;
    field.selectionStart = field.selectionEnd = at;
    field.listeners.input({ inputType: 'insertText' });
  };
  const status = () => input.mentionStatus && !input.mentionStatus.hidden ? input.mentionWords.textContent : '';
  return { type, field, input, editor, status, report, reads: () => reads };
}

test('1430 matching prefixes stay quiet only while the picker offers a choice', () => {
  const f = setup();
  for (const prefix of ['@fix', '@cy']) {
    f.type(prefix);
    assert.equal(f.input.mentions.open, true);
    assert.equal(f.status(), '');
    const reads = f.reads();
    f.report();
    assert.equal(f.reads(), reads, 'painting the warning does not ask the picker for the roster again');
    f.input.mentions.key({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    assert.equal(f.status(), prefix + ' isn’t anyone in this topic.');
    f.field.listeners.click();
    assert.equal(f.status(), '');
    f.field.listeners.blur({ relatedTarget: null });
    assert.equal(f.status(), prefix + ' isn’t anyone in this topic.');
  }
  f.type('@zz');
  assert.equal(f.status(), '@zz isn’t anyone in this topic.');
  f.type('@Cynthia ');
  assert.equal(f.status(), '');
  assert.deepEqual(f.report(), [person.id]);
});

test('1430 the unresolved occurrence matters even when two prefixes spell the same thing', () => {
  const f = setup();
  f.type('@cy @cy');
  assert.equal(f.input.mentions.open, true);
  assert.equal(f.status(), '@cy isn’t anyone in this topic.');
  f.field.selectionStart = f.field.selectionEnd = 3;
  f.field.listeners.keyup({ key: 'Home' });
  assert.equal(f.status(), '');
  f.field.selectionStart = f.field.selectionEnd = 4;
  f.field.listeners.selectionchange();
  assert.equal(f.status(), '@cy isn’t anyone in this topic.');
  f.type('  @Cynthia, @Cy');
  assert.equal(f.status(), '', 'a complete earlier name is not the prefix being edited');
  f.type('  @Cynthia, @Cy ');
  assert.equal(f.status(), '@Cy isn’t anyone in this topic.');
});

test('1430 a late roster can supply or withdraw a match without editing the draft', () => {
  const members = [agent], f = setup(members);
  f.type('@cy');
  assert.equal(f.status(), '@cy isn’t anyone in this topic.');
  members.push(person);
  f.input.mentions.refresh();
  assert.equal(f.status(), '');
  members.pop();
  f.input.mentions.refresh();
  assert.equal(f.status(), '@cy isn’t anyone in this topic.');
  assert.equal(f.editor.draft.body, '@cy');
});

test('1430 a matching picker never hides an ambiguous name or overrides an explicit choice', () => {
  const other = { id: 'p-' + '2'.repeat(32), name: 'cYnThIa', preferName: true };
  const f = setup([person, other, { id: 'cynthia-guide' }]);
  f.type('@Cynthia');
  assert.equal(f.input.mentions.open, true);
  assert.equal(f.status(), 'More than one person matches @Cynthia.');
  assert.equal(f.input.mentionButton.hidden, false);
  assert.equal(f.input.chooseMention(other.id), true);
  assert.deepEqual(f.report(), [other.id]);
  f.input.mentions.close();
  assert.equal(f.status(), '');
});
