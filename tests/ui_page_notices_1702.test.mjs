import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { Removals } from '../web/message-removal.mjs';
import { Withdrawals } from '../web/question-withdrawal.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { connectionRow, showLine } from '../web/lines.mjs';
import { PageToasts } from '../web/page-notices.mjs';
import { Api, AttemptError, follow } from '../web/api.mjs';

function fixture(t) {
  const doc = miniDocument(), page = new PageToasts(doc);
  doc.body = doc.byId('body');
  const line = doc.byId('app-status'), reports = [];
  line.ownerDocument = doc;
  line.parentElement = doc.byId('page-notices');
  line.hidden = true;
  line.parentElement.append(line);
  connectionRow(line, (...args) => reports.push(args), (words, options) => page.show(words, options));
  t.after(() => { connectionRow(line, null); page.dispose(); });
  return { doc, page, line, reports, rows: () => doc.body.querySelectorAll('.page-toast') };
}

test('1702 a retry owns only its refusal and other failures survive a transient confirmation', t => {
  const { line, rows, page } = fixture(t);
  for (let i = 0; i < 2; ++i) {
    showLine(line, Error('Not available.'));
    showLine(line, 'Could not copy.', { owner: 'link' });
  }
  assert.deepEqual(rows().map(row => row.text), ['Not available.×', 'Could not copy.×']);
  showLine(line, 'Link copied.', { owner: 'link', tone: 'done' });
  showLine(line, '');
  assert.deepEqual(rows().map(row => row.dataset.tone), ['trouble', 'done']);
  assert.equal(line.hidden, true);
  rows()[0].querySelector('button').onclick();
  assert.deepEqual(rows().map(row => row.text), ['Link copied.']);
  page.dispose();
  assert.equal(rows().length, 0);
});

test('1702 boot controls and the runtime banner survive later transient and connection notices', t => {
  const { line, doc, rows, reports } = fixture(t);
  const reload = doc.createElement('button');
  showLine(line, [Error('Cannot start.'), reload]);
  assert.equal(line.hidden, false);
  assert.ok(line.contains(reload));
  showLine(line, 'Review your saved writing.', { inline: true });
  showLine(line, 'This message was removed.', { tone: 'note' });
  follow({ state: 'down', listen() {} });
  t.after(() => follow(null));
  showLine(line, new AttemptError('Not connected.'));
  assert.ok(reports.some(([words]) => words === 'Not connected.'));
  assert.deepEqual(rows().map(row => row.dataset.tone), ['note']);
  assert.equal(line.textContent, 'Review your saved writing.');
  assert.equal(line.hidden, false);
});

test('1702 refresh failures reach Connection, command refusals go to a toast in the active dialog', async t => {
  const { line, doc, rows, reports, page } = fixture(t);
  const dialog = doc.createElement('dialog');
  doc.body.append(dialog);
  doc.querySelector = selector => selector === 'dialog:modal' ? dialog : null;
  const api = new Api('test', () => new Response(JSON.stringify({ error: {
    code: 'REQUEST_UNCONFIRMED', message: 'Private server detail',
  } }), { status: 503 }), async () => {});
  await api.view('topic').catch(error => showLine(line, error));
  assert.ok(reports.some(([words, kind]) => words && kind === 'refresh'));
  assert.equal(rows().length, 0);
  showLine(line, Error('Try again.'));
  assert.equal(dialog.querySelector('.page-toast').text, 'Try again.×');
  assert.equal(line.hidden, true);
  dialog.listeners.close();
  assert.equal(dialog.querySelector('.page-toast'), null);
  assert.equal(rows().length, 1);
  page.dispose();
  assert.equal(doc.body.querySelector('.toast-tray'), null);
});

test('1702 an unknown outcome persists until retry, while the current Reader keeps its own feedback', async t => {
  const { rows, line } = fixture(t);
  const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const handler = source.match(/^function removalNotice\([\s\S]*?^\}/m)[0];
  const inline = [], reader = { dialog: { open: false }, notice: words => inline.push(words) };
  const say = vm.runInNewContext('(' + handler + ')', {
    status: (words, tone, owner) => showLine(line, words, { tone, owner }),
    reader, registry: { current: { source: { source_ref: { id: 'question' } } } },
  });
  for (const [Control, act, id, done] of [[Removals, 'remove', 'reply', 'Message unsent.'],
    [Withdrawals, 'withdraw', 'question', 'Question withdrawn.']]) {
    const calls = [];
    const control = new Control({ authority: () => ({}), say, api: { command: async request => {
      calls.push(request);
      if (calls.length === 1) throw Error('Lost response');
      return { status: 'committed', result: { message_id: id, removal: { kind: 'unsent' }, withdrawal: {} } };
    } } });
    const item = { id, removal_action: 'unsend' };
    const pending = control[act](item);
    assert.equal(rows().length, 0, 'no progress notice');
    await pending;
    assert.match(rows()[0].text, /^Whether the .* is unknown\. Press .* again\./);
    assert.equal(rows()[0].dataset.tone, 'trouble');
    await control[act]({ ...item });
    assert.equal(calls[0], calls[1]);
    assert.deepEqual(rows().map(row => row.text), [done]);
    assert.equal(rows()[0].dataset.tone, 'done');
    showLine(line, '', { owner: 'removal:' + id });
  }
  reader.dialog.open = true;
  say('Question withdrawn.', { id: 'question' }, 'withdrawn');
  assert.deepEqual(inline, ['Question withdrawn.']);
  assert.equal(rows().length, 0);
});
