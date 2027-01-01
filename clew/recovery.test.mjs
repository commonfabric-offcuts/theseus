import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { pieceFailed, takeReturn, watchPieces } from './src/recovery.mjs';

const reader = { instance_id: 'orchard', actor: 'reader' };

function visit(t, keep, updated = async () => true) {
  const lifetime = new AbortController();
  const doc = new EventTarget();
  doc.createElement = () => ({
    children: [], append(node) { this.children.push(node); }, setAttribute() {}, remove() { this.removed = true; },
  });
  doc.getElementById = () => ({ dataset: { threadId: 'thread' } });
  const page = { ownerDocument: doc, querySelectorAll: () => [], hasAttribute: () => false,
    notes: [], append(note) { this.notes.push(note); } };
  globalThis.history = { state: { place: 25 }, replaceState(state) { this.state = state; } };
  globalThis.location = { href: '/clew/?topic=orchard', reload() { page.reloaded = true; } };
  t.after(() => {
    lifetime.abort();
    delete globalThis.history;
    delete globalThis.location;
  });
  watchPieces(page, { updated, api: {}, bootstrap: reader }, lifetime.signal, keep);
  return page;
}

test('Reload waits for a successful save, then restores once without overwriting the reading place', async t => {
  let saved = false;
  const page = visit(t, async () => saved);
  pieceFailed('Team', new AbortController().signal);
  await turn();
  const reload = page.notes[0].children[1];
  await reload.onclick();
  assert.equal(reload.disabled, false);
  assert.equal(page.notes[0].children[0].textContent, 'Couldn’t keep your draft. Check it, then press Reload.');
  assert.deepEqual(history.state, { place: 25 });
  assert(!page.reloaded);
  saved = true;
  await reload.onclick();
  assert(page.reloaded);
  const state = history.state;
  assert.equal(takeReturn(reader).piece.name, 'Team');
  assert.equal(takeReturn(reader), undefined);
  assert.deepEqual(history.state, { place: 25 });
  history.state = state;
  assert.equal(takeReturn({ ...reader, actor: 'another' }), undefined);
  assert.deepEqual(history.state, { place: 25 });
  history.state = state;
  location.href += '&message=another';
  assert.equal(takeReturn(reader), undefined);
});

test('leaving during either the build check or the save cancels recovery', async t => {
  const page = visit(t, async () => true);
  const first = new AbortController(), second = new AbortController();
  pieceFailed('Reader', first.signal);
  first.abort();
  await turn();
  assert.equal(page.notes.length, 0);
  pieceFailed('Settings', second.signal);
  await turn();
  const saving = page.notes[0].children[1].onclick();
  second.abort();
  await saving;
  assert(page.notes[0].removed);
  assert(!page.reloaded);
  assert.deepEqual(history.state, { place: 25 });
});
