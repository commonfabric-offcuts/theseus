import assert from 'node:assert/strict';
import { test } from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { renderView } from '../web/wiki-checklist-view.mjs';

const now = Date.UTC(2026, 11, 13);
const due = Date.UTC(2026, 11, 20);

function fixture() {
  const doc = miniDocument();
  doc.head = doc.createElement('head');
  const host = doc.byId('task-list');
  host.ownerDocument = doc;
  const first = { fact_id: 'first', fact_revision: 4, words: 'Send the quote', owner_id: 'agent-a', date_ms: due, done_ms: null,
    sources: [{ kind: 'message', ref: 'm-source' }] };
  const second = { fact_id: 'second', fact_revision: 2, words: 'Find the vendor', date_ms: due, done_ms: now };
  const render = (actions = {}) => renderView({
    host, now, items: [first, second], actorName: id => id === 'agent-a' ? 'Robin' : '',
    openFact: () => {}, openSource: () => {}, ...actions,
  });
  return { doc, host, render, first };
}

test('Checklist announces the open rows, owners, dates and exact message source', () => {
  const { host, render } = fixture();
  const opened = [];
  render({ openSource: (source, opener) => opened.push({ source, opener }) });
  assert.equal(host.querySelector('.wiki-checklist-count').text, 'Tasks · 1 open');
  const [open, done] = host.querySelectorAll('li');
  assert.equal(open.querySelector('.wiki-task-owner').text, 'Robin');
  assert.equal(open.querySelector('time').dateTime, '2026-12-20');
  assert.equal(done.querySelector('time').text, 'done today');
  assert.equal(done.querySelector('input').checked, true);
  assert.ok(done.getAttribute('data-done') != null);
  const opener = open.querySelector('.wiki-task-source');
  opener.onclick();
  assert.deepEqual(opened, [{ source: { kind: 'message', ref: 'm-source' }, opener }]);
});

test('Refused completion restores the original check and preserves the revision', async () => {
  const { host, render, first } = fixture();
  const changes = [];
  render({ setDone: async (task, done) => {
    changes.push([task.fact_id, task.fact_revision, done]);
    throw Error('This task changed on another device.');
  } });
  const row = host.querySelector('li');
  const check = row.querySelector('input');
  check.checked = true;
  await check.onchange();
  assert.deepEqual(changes, [[first.fact_id, 4, true]]);
  assert.equal(check.checked, false);
  assert.equal(check.disabled, false);
  assert.equal(row.querySelector('.wiki-task-status').text, 'This task changed on another device.');
});

test('Add task reveals the field and submits trimmed words', async () => {
  const { host, render } = fixture();
  const added = [];
  render({ addTask: async words => { added.push(words); } });
  const form = host.querySelector('form');
  const input = form.querySelector('input');
  assert.equal(input.hidden, true);
  form.querySelector('button').onclick();
  assert.equal(input.hidden, false);
  input.value = '  Send a reply  ';
  await form.onsubmit({ preventDefault() {} });
  assert.deepEqual(added, ['Send a reply']);
  assert.equal(input.value, '');
});
