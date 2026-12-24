import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { copyLinkWithNotice } from '../web/message-menu.mjs';
import { copyWordsChoice } from '../web/copy-words.mjs';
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
  say('Try withdrawing again.', { id: 'question' });
  assert.equal(rows().length, 1);
  reader.dialog.open = true;
  say('Question withdrawn.', { id: 'question' }, 'withdrawn');
  assert.deepEqual(inline, ['Question withdrawn.']);
  assert.equal(rows().length, 0);
});

test('1702 a toast or its settlement cannot acknowledge an outstanding refresh or transport failure', async t => {
  const { line, reports } = fixture(t);
  const api = new Api('test', () => new Response('{}', { status: 503 }), async () => {});
  await api.view('topic').catch(error => showLine(line, error));
  const refresh = reports.at(-1);
  assert.equal(refresh[1], 'refresh');
  showLine(line, 'Link copied.', { owner: 'link', tone: 'done' });
  showLine(line, '', { owner: 'removal:root' });
  assert.equal(reports.at(-1), refresh);
  await new Api('test', () => new Response('{}'), async () => {}).view('topic');
  assert.equal(reports.at(-1)[0], '');
  follow({ state: 'down', listen() {} });
  t.after(() => follow(null));
  showLine(line, new AttemptError('Not connected.'));
  showLine(line, '');
  showLine(line, Error('Cannot do that.'));
  assert.equal(reports.at(-1)[0], 'Not connected.');
});

test('1702 copying words replaces the clipboard refusal, including a retry on a visible menu button', async t => {
  const { doc, line, rows } = fixture(t);
  const status = (text, tone, owner) => showLine(line, text, { tone, owner });
  const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const keyboard = source.match(/^function copiedWords\([\s\S]*?^\}/m)[0];
  const copied = vm.runInNewContext('(' + keyboard + ')', { status, COPY_REFUSED: 'Clipboard denied' });
  const say = doc.createElement('button');
  doc.addEventListener = () => {};
  let refused = true, visible = false;
  say.getClientRects = () => visible ? [{}] : [];
  doc.defaultView = { navigator: { clipboard: { writeText() { if (refused) throw Error('Denied'); } } } };
  const choice = copyWordsChoice({ doc, say, status, contents: () => ({ plain: 'Garden' }),
    clearRefusal: () => copied(true) });
  await choice.act();
  assert.deepEqual(rows().map(row => row.dataset.tone), ['trouble']);
  refused = false;
  await choice.act();
  assert.deepEqual(rows().map(row => row.text), ['Text copied.']);
  refused = true;
  await choice.act();
  visible = true;
  refused = false;
  await choice.act();
  assert.equal(say.textContent, 'Text copied');
  assert.equal(rows().length, 0);
  refused = true;
  await choice.act();
  assert.equal(rows().length, 1);
  copied(true);
  assert.equal(rows().length, 0);
  copied(false);
  assert.deepEqual(rows().map(row => row.text), ['Clipboard denied×']);
});

test('1702 only a modal Reader takes navigation feedback and retires the previous page warning', t => {
  const { doc, line, page, rows } = fixture(t);
  const nav = doc.byId('topic-navigation-status'), notice = doc.byId('reader-notice');
  let modal = false;
  const reader = { open: true, matches: query => modal && query === ':modal' };
  const $ = id => ({ 'app-status': line, 'topic-navigation-status': nav, reader, 'reader-notice': notice })[id];
  const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('pageToasts = new PageToasts(document)');
  const code = source.slice(source.indexOf('  for (const id of', start), source.indexOf("  window.addEventListener('pagehide'", start));
  vm.runInNewContext(code, { $, connectionRow, showLine, pageToasts: page, releaseToasts: { transport() {} } });
  t.after(() => connectionRow(nav, null));
  showLine(nav, 'Open the dossier again.');
  assert.deepEqual(rows().map(row => row.text), ['Open the dossier again.×']);
  modal = true;
  showLine(nav, 'The dossier has moved.');
  assert.equal(notice.textContent, 'The dossier has moved.');
  assert.equal(rows().length, 0);
});

test('1702 only a current link refusal retires the previous copy confirmation, keeping other URLs', async t => {
  const { line, rows } = fixture(t);
  const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const handler = source.match(/^async function copyLinkOnPage\([\s\S]*?^\}/m)[0];
  const late = Promise.withResolvers();
  const copied = new Map([['A', true], ['late', late.promise]]);
  const copy = vm.runInNewContext('(' + handler + ')', {
    $: () => line, retired: false,
    status: (text, tone, owner) => showLine(line, text, { tone, owner }),
    copyLinkWithNotice: (link, options) => copyLinkWithNotice(link, { ...options, copy: key => copied.get(key) }),
  });
  const messages = () => rows().map(row => row.querySelector('span').textContent);
  const refusal = link => 'The link could not be copied here. Select it to copy it: ' + link;
  await copy('other');
  const pending = copy('late');
  await copy('A');
  late.resolve(false);
  await pending;
  assert.deepEqual(messages(), [refusal('other'), 'Link copied.']);
  await copy('B');
  assert.deepEqual(messages(), [refusal('other'), refusal('B')]);
  copied.set('B', true);
  await copy('B');
  assert.deepEqual(messages(), [refusal('other'), 'Link copied.']);
});
