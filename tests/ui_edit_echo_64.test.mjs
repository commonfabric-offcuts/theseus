import assert from 'node:assert/strict';
import test from 'node:test';
import { activateEditEcho, makeDossierEditEcho, makeEditEcho, paintCardEditHistory, placeDossierEditEcho } from '../web/edit-echo.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const target = { id: 'm1', seq: 17, topic_id: 't1', revision: 4 };
const currentEcho = { group_revision: 4, revision: 4 };
const historicalEcho = { group_revision: 2, revision: 3 };

function fixture() {
  const doc = miniDocument();
  const row = makeEditEcho(doc, 'echo-fixture', doc.createElement('button'));
  row.root = true;
  const [controls, panel] = row.children;
  panel.ownerDocument = doc;
  Object.defineProperty(panel, 'firstChild', { get: () => panel.children[0] });
  return { row, button: controls.children[1], panel };
}

function source(echo, diff, extra = {}) {
  return { source_ref: { kind: 'message', id: target.id }, topic_id: target.topic_id,
    revision: target.revision, body: 'Saturday.', edit_echo: { ...echo, diff }, ...extra };
}

test('an edit echo fetches one named historical diff when opened and renders its own bounded words', async () => {
  const { row, button, panel } = fixture(), reads = [];
  activateEditEcho(row, target, historicalEcho, false, async ref => {
    reads.push(ref);
    return source(historicalEcho, { cuts: [{ words: 'Monday' }],
      added: [{ start: 31, end: 40, words: 'Wednesday' }], to_revision: 3 });
  });
  assert.deepEqual(reads, []);
  await button.onclick();
  assert.deepEqual(reads, [{ kind: 'message', id: 'm1', edit_echo_revision: 3 }]);
  assert.equal(panel.querySelector('del').textContent, 'Monday');
  assert.equal(panel.querySelector('ins').textContent, 'Wednesday');
  await button.onclick();
  assert.equal(panel.hidden, true);
  assert.equal(panel.children.length, 0);
  assert.equal(reads.length, 1);
});

test('a late diff cannot repopulate an edit row after a quick re-edit', async () => {
  const { row, button, panel } = fixture();
  let complete;
  activateEditEcho(row, target, currentEcho, true, () => new Promise(resolve => { complete = resolve; }));
  const old = button.onclick();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  activateEditEcho(row, { ...target, revision: 5 }, { ...currentEcho, revision: 5 }, true, async () => null);
  complete(source(currentEcho, { cuts: [{ words: 'Thursday' }], added: [], to_revision: 4 }));
  await old;
  assert.equal(panel.hidden, true);
  assert.equal(panel.querySelector('del'), null);
  assert.match(button.getAttribute('aria-label'), /revision 5$/);
});

test('a held, moved or mismatched source cannot paint differences into a row', async () => {
  for (const extra of [{ withheld: true }, { topic_id: 't2' }, { revision: 5 }]) {
    const { row, button, panel } = fixture();
    activateEditEcho(row, target, currentEcho, true, async () =>
      source(currentEcho, { cuts: [{ words: 'Private words' }], added: [], to_revision: 4 }, extra));
    await button.onclick();
    assert.equal(panel.querySelector('del'), null);
    assert.equal(panel.textContent, 'Changes for this revision are unavailable.');
  }
});

test('dossier history follows an edited reply through a floating window and back to a folded row', async () => {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => {
    const node = create(tag);
    node.ownerDocument = doc;
    Object.defineProperties(node, {
      parentElement: { get() { return this.parent; } },
      nextElementSibling: { get() { return this.parent?.children[this.parent.children.indexOf(this) + 1]; } },
      previousElementSibling: { get() { return this.parent?.children[this.parent.children.indexOf(this) - 1]; } },
    });
    node.after = sibling => node.parent.insertBefore(sibling, node.nextElementSibling);
    return node;
  };
  const open = doc.createElement('section'), folded = doc.createElement('section'), floating = doc.createElement('div');
  open.className = folded.className = 'reply-stack';
  open.root = folded.root = floating.root = true;
  const card = doc.createElement('article'), author = doc.createElement('div'), windowControls = doc.createElement('span');
  const update = doc.createElement('span');
  update.className = 'message-update';
  windowControls.className = 'message-window-controls';
  author.append(update);
  card.append(author);
  open.append(card);
  const edited = { ...target, revision: 2, edited_ms: 1797440000000, stack_position: { root_id: 'another' } };
  const read = async () => ({ source_ref: { id: edited.id }, topic_id: edited.topic_id, revision: 2,
    edit_history: { items: [[2, edited.edited_ms]], before: null } });
  const panel = makeDossierEditEcho(doc, 'dossier-panel');
  open.append(panel);
  placeDossierEditEcho(author, open, panel, edited, read, () => {});
  const dossierControl = author.querySelector('.message-edit-history-button');
  assert.equal(dossierControl.getAttribute('aria-controls'), panel.id);
  assert.equal(dossierControl.nextElementSibling, update);

  floating.append(card);
  update.remove();
  author.append(windowControls);
  paintCardEditHistory(author, edited, read);
  const floatingControl = author.querySelector('.message-edit-history-button');
  assert.ok(floatingControl, 'an edited reply still has Changes without a moved edit position');
  assert.equal(author.children.indexOf(floatingControl) + 1, author.children.indexOf(windowControls));
  floatingControl.onclick({ preventDefault() {}, stopPropagation() {} });
  const floatingPanel = card.querySelector('.message-edit-history');
  assert.equal(floatingPanel.hidden, false);

  folded.append(card);
  placeDossierEditEcho(author, folded, null, edited, read);
  paintCardEditHistory(author, edited, read);
  assert.equal(author.querySelector('.message-edit-history-button'), null);
  assert.equal(card.querySelector('.message-edit-history'), null);
  assert.equal(floatingPanel.isConnected, false);

  open.append(card);
  placeDossierEditEcho(author, open, panel, edited, read, () => {});
  assert.equal(author.querySelector('.message-edit-history-button'), dossierControl);
  folded.append(card);
  placeDossierEditEcho(author, folded, null, edited, read);
  assert.equal(dossierControl.isConnected, false);
});
