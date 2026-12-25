import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { PeopleAdminPage } from '../web/people-admin-page.mjs';
import { WikiNewPage } from '../web/wiki-new-page.mjs';
import { NewWikiSheet } from '../web/wiki-new-wiki.mjs';
import { TopicKnowledge } from '../web/topic-knowledge.mjs';

test('1754 dismissing a page as its journal clears cannot navigate or close the replacement', async () => {
  const clearing = Promise.withResolvers(), started = Promise.withResolvers();
  const callbacks = [];
  const sheet = Object.assign(Object.create(WikiNewPage.prototype), {
    api: {}, bootstrap: {}, current: () => true, abort: new AbortController(),
    name: { value: 'Bay' }, instructions: { value: '' }, wiki: { id: 'wiki' }, images: [],
    pending: { operation_id: 'create', instance_id: 'instance', kind: 'knowledge.wiki_page_create' },
    create: {}, status: {}, paintCreate() {}, save: async () => {},
    store: { delete() { started.resolve(); return clearing.promise; } },
    dispose() { callbacks.push('dispose'); this.abort.abort(); },
    made() { callbacks.push('navigate'); }, focusOpener() { callbacks.push('focus'); },
  });
  sheet.api.command = async command => ({ ...command, status: 'committed', recorded: true,
    result: { wiki_id: 'wiki', page_id: 'page', notes_page_id: 'notes' } });
  const running = sheet.submit();
  await started.promise;
  await sheet.dismiss();
  assert.deepEqual(callbacks, ['dispose', 'focus']);
  clearing.resolve();
  await running;
  assert.deepEqual(callbacks, ['dispose', 'focus']);
});

for (const status of ['committed', 'rejected']) {
  test('1754 detached New wiki ' + status + ' cannot replace the next draft or start questions', async () => {
    const receipt = Promise.withResolvers(), work = [];
    const sheet = Object.assign(Object.create(NewWikiSheet.prototype), {
      current: () => true, row: { form: {}, create: { args: { purpose: 'learns', name: 'Tides' } } },
      topic: { id: 'topic' }, receipt: () => receipt.promise,
      save: async () => work.push('save'), saveQuestions: async () => work.push('questions'),
    });
    const running = sheet.createWiki();
    sheet.disposed = true;
    receipt.resolve({ status, result: { wiki_id: 'made' } });
    await running;
    assert.deepEqual(work, []);
    assert.ok(sheet.row.create);
  });
}

test('1754 a late correction conflict read cannot unlock a replacement editor or take its focus', async () => {
  const doc = miniDocument(), host = doc.byId('editor'), reads = Promise.withResolvers();
  doc.defaultView = { crypto: globalThis.crypto };
  const create = doc.createElement;
  doc.createElement = tag => {
    const node = create(tag);
    if (tag === 'dialog') node.showModal = () => { node.open = true; };
    return node;
  };
  const checking = Promise.withResolvers();
  const card = Object.assign(Object.create(TopicKnowledge.prototype), {
    doc, host, active: () => true, pendingActions: new Map(), topic: { id: 'topic' },
    envelope: command => command, write: async () => ({ conflict: true, message: 'Changed' }),
    readFact: () => { checking.resolve(); return reads.promise; },
  });
  card.edit({ fact_id: 'fact', fact_revision: 4, subject: 'Tide', words: 'Noon' });
  const old = card.dialog, picker = old.querySelector('select');
  picker.value = 'url';
  picker.listeners.change();
  const input = old.querySelectorAll('input')[2];
  input.value = 'https://example.invalid/tide';
  input.listeners.input();
  const submit = old.querySelector('form').onsubmit({ preventDefault() {} });
  await checking.promise;
  old.open = false; // Native close event has not yet run.
  card.edit();
  const next = card.dialog;
  assert.notEqual(next, old);
  const subject = next.querySelector('input');
  subject.value = 'Next draft';
  old.listeners.close();
  reads.resolve({ state: 'current', fact_revision: 5 });
  await submit;
  assert.equal(card.dialog, next);
  assert.equal(subject.value, 'Next draft');
  assert.equal(doc.activeElement, subject);
  assert.doesNotMatch(next.text, /Review your correction/);
});

test('1754 People can leave a delayed operation read and never send another setup link', async () => {
  const pending = new Map(), calls = [], gate = Promise.withResolvers(), checking = Promise.withResolvers();
  function open() {
    const doc = miniDocument(), host = doc.byId('directory'), add = doc.byId('add');
    host.ownerDocument = doc;
    const page = new PeopleAdminPage({ host, add, pending, instanceId: 'instance',
      send: async (...args) => { calls.push(args); throw Error('No answer'); },
      readReceipt: id => { checking.resolve(id); return gate.promise; } });
    add.disabled = false;
    page.openAdd();
    return page;
  }
  const first = open(), { node, operation } = first.open;
  const input = node.querySelector('input');
  input.value = 'Robin';
  await first.commit({ action: { kind: 'people.register' }, target: {}, input,
    confirm: node.querySelector('button'), error: node.querySelector('.people-error') });
  first.leave();
  const second = open();
  assert.equal(await checking.promise, operation);
  assert.equal(second.keepOpen(true), false);
  second.leave();
  gate.resolve({ operation_id: operation, instance_id: 'instance', kind: 'people.register',
    status: 'committed', recorded: true, result: { person_id: 'p', setup_url: 'https://example.invalid/secret' } });
  await gate.promise;
  await Promise.resolve();
  assert.equal(calls.length, 1);
  assert.equal(second.link, null);
  assert.equal(second.list.childElementCount, 0);
  assert.doesNotMatch(JSON.stringify([...pending]), /secret/u);
});

test('1754 fact editors retain the original command on inexact or unconfirmed answers', async () => {
  const operation = { instance_id: 'here', kind: 'knowledge.add', operation_id: 'once' };
  const result = { fact_id: 'fact' };
  for (const change of [{ instance_id: 'away' }, { kind: 'knowledge.link' }, { operation_id: 'other' },
    { recorded: false }, { status: 'rejected', error: { code: 'REQUEST_UNCONFIRMED' } }]) {
    const card = Object.assign(Object.create(TopicKnowledge.prototype), {
      pendingActions: new Map(),
      send: async () => ({ ...operation, recorded: true, status: 'committed', result, ...change }),
    });
    const answer = await card.editorWrite('add', operation, () => true);
    assert.equal(answer.retry, true);
    assert.equal(card.pendingActions.get('add').command, operation);
    assert.equal(card.pendingActions.get('add').completion, null);
  }
});

test('1754 a signed-out session cannot finish an open knowledge dialog', () => {
  const api = { signedOut: false };
  const card = Object.assign(Object.create(TopicKnowledge.prototype), {
    abort: new AbortController(), current: () => true, wikiWriting: { api },
    dialog: { open: true, addEventListener() {} },
  });
  const current = card.watchEditor(card.dialog);
  assert.ok(current());
  api.signedOut = true;
  assert.equal(current(), false);
});
