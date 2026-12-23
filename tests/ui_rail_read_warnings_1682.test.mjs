import test from 'node:test';
import assert from 'node:assert/strict';
import { Api, AttemptError, follow, readMessage, unreached } from '../web/api.mjs';
import { connectionRow, showLine } from '../web/lines.mjs';
import { ReleaseToasts } from '../web/release-toasts.mjs';
import { ReadNotices } from '../web/read-notices.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const response = (status, code) => new Response(JSON.stringify(code
  ? { error: { code, message: 'Private server detail' } } : { instance_id: 'fixture' }), { status });
const api = (status, code) => new Api('fixture', () => response(status, code), async () => {});
const failure = promise => promise.then(() => assert.fail('Expected a failure'), error => error);
const read = (view = 'pipeline', status = 500, code = 'REQUEST_UNCONFIRMED') =>
  failure(api(status, code).view(view));

function setup(t) {
  const doc = miniDocument();
  doc.body = doc.byId('body');
  doc.documentElement = doc.byId('html');
  const panel = new ReleaseToasts({ doc, instanceId: 'fixture', actor: 'reader', retry: () => {} });
  const lines = ['app-status', 'topic-navigation-status'].map(id => doc.byId(id));
  const host = doc.byId('page-notices');
  host.ownerDocument = doc;
  for (const line of lines) {
    line.ownerDocument = doc;
    line.parentElement = host;
    host.append(line);
    line.hidden = true;
    connectionRow(line, (text, kind) => panel.transport(line, text, undefined, kind));
  }
  follow({ state: 'live', listen() {} });
  t.after(() => {
    for (const line of lines) connectionRow(line, null);
    panel.dispose();
    follow(null);
  });
  return { doc, host, panel, lines, messages: () => panel.panel.view.rows.map(row => row.children[0].textContent) };
}

for (const [name, status, code, subject] of [
  ['topic', 500, 'REQUEST_UNCONFIRMED', 'this topic'],
  ['person_shared', 500, 'REQUEST_UNCONFIRMED', 'shared items'],
  ['pipeline', 500, 'REQUEST_UNCONFIRMED', 'the pipeline'],
  ['person_shared', 503, 'SERVER_BUSY', 'shared items'],
  ['people', 429, 'DATABASE_BUSY', 'People'],
  ['person', 503, 'AUTHORITY_BUSY', 'this person’s page'],
  ['topic_pins', 503, 'UNAVAILABLE', 'pinned messages'],
  ['wakes', 200, 'REQUEST_UNCONFIRMED', 'agent wakes'],
  ['topic_pulse', 502, 'REQUEST_UNCONFIRMED', 'this topic’s activity'],
  ['outcome_pulse', 500, 'REQUEST_UNCONFIRMED', 'this outcome’s activity'],
]) {
  test('1682 ' + name + ' ' + code + ' read moves to Connection even with a live feed', async t => {
    const { panel, lines, messages } = setup(t);
    for (const line of lines) {
      const error = await read(name, status, code);
      assert.equal(unreached(error), false);
      showLine(line, Error('Caller words', { cause: error }));
      assert.equal(line.hidden, true);
      assert.equal(panel.panel.view.tone, 'warn');
      assert.deepEqual(messages(), ['Couldn’t refresh ' + subject + '.']);
      showLine(line, error);
      assert.equal(messages().length, 1);
      await api(200).view('workspace');
      assert.deepEqual(messages(), []);
      assert.equal(panel.panel.view.tone, 'good');
      showLine(line, error);
      assert.deepEqual(messages(), [], 'a late handler cannot revive a recovered read');
      assert.equal(line.hidden, true);
    }
  });
}

test('1682 a live feed with only failed reads does not claim to be reconnecting', async t => {
  const { lines: [app], panel } = setup(t);
  showLine(app, await read());
  panel.panel.open();
  assert.equal(panel.panel.title.textContent, 'A refresh didn’t finish');
  assert.match(panel.panel.detail.textContent, /Live updates are on\./);
  assert.match(panel.panel.dot.title, /refresh failed/);
  assert.equal(panel.panel.dot.getAttribute('aria-label'), panel.panel.dot.title);
  panel.start(false);
  const later = panel.gap.began + 4000;
  panel.now = () => later;
  panel.paint();
  assert.equal(panel.panel.title.textContent, 'Reconnecting to Theseus');
  assert.doesNotMatch(panel.panel.detail.textContent, /Live updates are on/);
  panel.recovered();
  await api(200).view('workspace');
  assert.equal(panel.panel.title.textContent, 'All good');
});

test('1682 concurrent failures survive each other until a successful read, never a pending read', async t => {
  const { lines: [app, navigation], panel, messages } = setup(t);
  const paused = Promise.withResolvers();
  const pending = new Api('fixture', () => paused.promise).view('topic');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.panel.view.tone, 'good');
  showLine(app, await read('people'));
  showLine(navigation, await read('topic_pins'));
  assert.equal(messages().length, 2);
  showLine(navigation, '');
  assert.deepEqual(messages(), ['Couldn’t refresh People.']);
  paused.resolve(response(200));
  await pending;
  assert.equal(panel.panel.view.tone, 'good');
});

test('1682 feed reconnect clears the warning, a commit or a failed request does not', async t => {
  const { lines: [app], messages } = setup(t);
  let notify;
  follow({ state: 'live', listen(fn) { notify = fn; } });
  const earlier = await read('topic');
  showLine(app, earlier);
  notify({ kind: 'commit' });
  await failure(api(500, 'REQUEST_UNCONFIRMED').command({ kind: 'draft.save' }));
  assert.deepEqual(messages(), ['Couldn’t refresh this topic.']);
  notify({ kind: 'state', state: 'down' });
  notify({ kind: 'state', state: 'live' });
  assert.deepEqual(messages(), []);
  showLine(app, await read('person_shared'));
  showLine(app, earlier);
  assert.deepEqual(messages(), ['Couldn’t refresh shared items.']);
  assert.equal(app.hidden, true);
});

test('1682 write errors, access refusals, local controls and mixed lists remain visible', async t => {
  const { doc, lines: [app], messages } = setup(t);
  const refresh = await read();
  const retry = doc.createElement('button');
  retry.textContent = 'Try saving';
  const write = await failure(api(503, 'REQUEST_UNCONFIRMED').command({ kind: 'draft.save' }));
  const operation = await read('operation');
  const denied = await read('people', 403, 'FORBIDDEN');
  const conflict = await read('topic', 409, 'CONFLICT');
  for (const what of [write, operation, denied, conflict, [denied, refresh], [refresh, retry], [write, retry]]) {
    showLine(app, what);
    assert.equal(app.hidden, false);
    assert.deepEqual(messages(), []);
    if (Array.isArray(what) && what.includes(retry)) assert.equal(retry.parent, app);
  }
  const prior = app.textContent;
  showLine(app, refresh);
  assert.equal(app.textContent, prior);
  assert.equal(app.hidden, false);
  assert.equal(retry.parent, app);
  await api(200).view('people');
  assert.equal(app.textContent, prior);
  assert.equal(app.hidden, false);
  const local = doc.byId('reader-notice');
  showLine(local, refresh);
  assert.equal(local.hidden, false);
  assert.equal(local.textContent, readMessage('pipeline'));
});

test('1682 opening read moves to the panel on connect, with one retry and no leftover line', async t => {
  const { host, panel, messages } = setup(t);
  const notices = new ReadNotices(host, () => true);
  let retries = 0;
  const row = notices.offer('opening', 'people', () => ++retries, () => {}, { immediate: true });
  assert.equal(row.line.parent, host);
  notices.connect(panel);
  assert.equal(row.line.parent, null);
  assert.deepEqual(messages(), ['Couldn’t refresh People.']);
  await row.button.onclick();
  assert.equal(retries, 1);
  notices.clear('opening');
  assert.deepEqual(messages(), []);
});

test('1682 plain local text and controls do not become connection failures by their wording', t => {
  const { lines: [line], messages } = setup(t);
  showLine(line, 'Couldn’t refresh this view.');
  assert.equal(line.hidden, false);
  assert.deepEqual(messages(), []);
  const error = new AttemptError('Try this again.', 500, { error: { code: 'REQUEST_UNCONFIRMED' } });
  showLine(line, error);
  assert.equal(line.hidden, false);
  assert.deepEqual(messages(), []);
});
