import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { mountToast } from '../web/toast-tray.mjs';
import { showDossierUndo } from '../web/dossier-undo-notice.mjs';

function fixture() {
  const doc = miniDocument();
  doc.body = doc.byId('body');
  const scheduled = new Map();
  let time = 0, serial = 0;
  const timers = {
    setTimeout(run, delay) {
      const token = ++serial;
      scheduled.set(token, { run, at: time + delay });
      return token;
    },
    clearTimeout(token) { scheduled.delete(token); },
  };
  return {
    doc,
    advance(next) {
      time = next;
      for (const [token, task] of scheduled) {
        if (task.at <= time) {
          scheduled.delete(token);
          task.run();
        }
      }
    },
    show(name, options) {
      const node = doc.createElement('div');
      node.textContent = name;
      const toast = mountToast(doc, node, { duration: 100, ...options, timers, now: () => time });
      return { node, ...toast };
    },
    shown(host = doc.body) { return host.querySelector('.toast-tray')?.children.map(node => node.text) ?? []; },
  };
}

test('the newest three Undo notices show, and cleanup keeps its original deadline', () => {
  const f = fixture();
  let expired = 0;
  f.show('Archive', { undo: true, expire: () => expired++ });
  f.show('Trash', { undo: true });
  f.show('Reply cleared', { undo: true });
  f.advance(40);
  f.show('Fourth', { undo: true });
  f.show('Fifth', { undo: true });
  assert.deepEqual(f.shown(), ['Reply cleared', 'Fourth', 'Fifth']);
  f.advance(99);
  assert.equal(expired, 0);
  f.advance(100);
  assert.equal(expired, 1);
  assert.deepEqual(f.shown(), ['Fourth', 'Fifth']);
  f.advance(140);
  assert.deepEqual(f.shown(), []);
});

test('an Undo waits when failure, hover and focus protect all three slots', () => {
  const f = fixture();
  const failure = f.show('Could not archive', { tone: 'trouble' });
  const hovered = f.show('Trash', { undo: true });
  const focused = f.show('Reply cleared', { undo: true });
  hovered.node.listeners.pointerenter();
  focused.node.listeners.focusin();
  let presentations = 0;
  f.show('Waiting Undo', { undo: true, whenShown: () => presentations++ });
  f.show('Already at top', { tone: 'note' });
  assert.deepEqual(f.shown(), ['Could not archive', 'Trash', 'Reply cleared']);
  assert.equal(presentations, 0);
  failure.dismiss();
  assert.deepEqual(f.shown(), ['Trash', 'Reply cleared', 'Waiting Undo']);
  assert.equal(presentations, 1);
});

test('the time left follows a toast out of a dialog and pauses under pointer and keyboard', () => {
  const f = fixture();
  const dialog = f.doc.createElement('dialog');
  f.doc.body.append(dialog);
  const toast = f.show('Undo', { host: dialog, undo: true });
  const control = f.doc.createElement('button');
  toast.node.append(control);
  f.advance(30);
  toast.node.listeners.pointerenter();
  f.advance(300);
  assert.deepEqual(f.shown(dialog), ['Undo']);
  dialog.listeners.close();
  assert.deepEqual(f.shown(dialog), []);
  assert.deepEqual(f.shown(), ['Undo']);
  f.advance(350);
  toast.node.listeners.focusin();
  f.advance(600);
  toast.node.listeners.focusout({ relatedTarget: control });
  assert.deepEqual(f.shown(), ['Undo']);
  toast.node.listeners.focusout({ relatedTarget: f.doc.body });
  f.advance(619);
  assert.deepEqual(f.shown(), ['Undo']);
  f.advance(620);
  assert.deepEqual(f.shown(), []);
});

test('a new page can make a tray after in-place navigation removed the old one', () => {
  const f = fixture();
  let removed = 0;
  f.show('Returned to Proposed', { removed: () => removed++ });
  f.show('Archive', { undo: true, removed: () => removed++ });
  f.doc.body.querySelector('.toast-tray').remove();
  f.show('Filed 1 fact', { undo: true });
  assert.deepEqual(f.shown(), ['Filed 1 fact']);
  assert.equal(removed, 2);
  f.advance(100);
  assert.deepEqual(f.shown(), []);
});

test('a connection notice can move to the page after its tray was removed', () => {
  const f = fixture();
  f.show('Old notice');
  const connection = f.show('Connecting', { duration: Infinity, persistent: true });
  f.doc.body.querySelector('.toast-tray').remove();
  connection.move(f.doc.body);
  assert.deepEqual(f.shown(), ['Connecting']);
  f.advance(100);
  assert.deepEqual(f.shown(), ['Connecting']);
  connection.dismiss();
  assert.deepEqual(f.shown(), []);
});

test('waiting notices are released if a detached tray empties on its own', () => {
  const f = fixture();
  let removed = 0, shown = false;
  for (const name of ['First', 'Second', 'Third']) f.show(name, { tone: 'trouble' });
  f.show('Fourth', { undo: true, removed: () => removed++, whenShown: () => { shown = true; } });
  f.doc.body.querySelector('.toast-tray').remove();
  f.advance(100);
  assert.equal(removed, 1);
  assert.equal(shown, false);
});

test('a failure replaces the oldest Undo and survives a newer note', () => {
  const f = fixture();
  f.show('Archive', { undo: true });
  f.show('Trash', { undo: true });
  f.show('Reply cleared', { undo: true });
  f.show('Could not archive the fourth dossier', { tone: 'trouble' });
  assert.deepEqual(f.shown(), ['Trash', 'Reply cleared', 'Could not archive the fourth dossier']);
  f.show('Already at top', { tone: 'note' });
  assert.deepEqual(f.shown(), ['Reply cleared', 'Could not archive the fourth dossier', 'Already at top']);
});

test('a draft restore keeps its notice until the pending Undo settles', async () => {
  const f = fixture();
  let settle;
  const pending = new Promise(resolve => { settle = resolve; });
  const clear = showDossierUndo(f.doc, 'Draft discarded', () => pending, undefined, 'Undo',
    { duration: Infinity, dismissOnUndo: false });
  try {
    const notice = f.doc.body.querySelector('.kept-dossier-toast');
    const restoring = notice.querySelector('button').onclick();
    for (const name of ['Second', 'Third', 'Fourth']) f.show(name);
    assert.equal(notice.isConnected, true, 'the pending restore keeps its notice in the tray');
    settle();
    await restoring;
    f.show('Fifth');
    assert.deepEqual(f.shown(), ['Third', 'Fourth', 'Fifth']);
  } finally {
    clear();
  }
});
