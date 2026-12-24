import test from 'node:test';
import assert from 'node:assert/strict';
import { Api, AttemptError, Deadline, answered, follow } from '../web/api.mjs';
import { RecoveryCleanup } from '../web/cleanup.mjs';
import { ReadNotices } from '../web/read-notices.mjs';
import { ReleaseToasts } from '../web/release-toasts.mjs';
import { showLine } from '../web/lines.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const failure = promise => promise.then(() => assert.fail('expected failure'), error => error);
const reply = (status, code) => new Response(JSON.stringify({ error: { code, message: 'private detail' } }), { status });
const read = fetcher => failure(new Api('fixture', fetcher, async () => {}).view('topic_messages'));
function setup(t) {
  const doc = miniDocument();
  doc.body = doc.byId('body');
  doc.documentElement = doc.byId('html');
  const owner = new ReleaseToasts({ doc, instanceId: 'fixture', actor: 'reader', retry() {} });
  const notices = ['reader-notice', 'inline-notice', 'card-reply-1-notice'].map(id => {
    const el = doc.byId(id);
    el.ownerDocument = doc;
    el.matches = selector => selector === '.composer > .notice';
    el.hidden = true;
    return el;
  });
  follow({ state: 'live', listen() {}, reopen() {} });
  owner.panel.open();
  t.after(() => { owner.dispose(); follow(null); });
  return { owner, panel: owner.panel, notices };
}

for (const [label, fetcher, reason] of [
  ['server', () => reply(500, 'INTERNAL_ERROR'), 'Unexpected reply'],
  ['busy', () => reply(503, 'UNAVAILABLE'), 'Theseus was busy'],
  ['database', () => reply(429, 'DATABASE_BUSY'), 'Theseus was busy'],
  ['unconfirmed', () => reply(200, 'REQUEST_UNCONFIRMED'), 'Not confirmed'],
  ['network', () => { throw new TypeError('private detail'); }, 'No answer from Theseus'],
  ['non-JSON', () => new Response('<html>', { status: 502 }), 'Unexpected reply'],
]) {
  test('1715 ' + label + ' reads stay out of Reader, inline and cloned composers', async t => {
    const { panel, notices } = setup(t);
    const error = await read(fetcher);
    for (const line of notices) {
      showLine(line, ['Failed to open.', Error('outer words', { cause: error })]);
      assert.equal(line.hidden, true, line.id);
    }
    assert.equal(panel.view.tone, 'warn');
    assert.equal(panel.view.rows.length, 1);
    assert.equal(panel.view.rows[0].children[0].textContent, 'Couldn’t refresh the feed.');
    const last = panel.problem.textContent;
    assert.match(last, /^Last problem · .+ · /);
    assert.ok(last.endsWith(reason), last);
    assert.doesNotMatch(last, /private|outer|Failed/);
    answered();
    assert.equal(panel.view.tone, 'good');
    showLine(notices[0], error);
    assert.equal(panel.view.tone, 'good', 'late handler cannot restore a warning');
    assert.equal(panel.problem.textContent, last);
    panel.close(); panel.open();
    assert.equal(panel.problem.textContent, last);
  });
}

test('1715 Reader deadlines are distinct from cancelled reads and survive recovery', async t => {
  const { notices, owner, panel } = setup(t);
  const stalled = (url, { signal }) => new Promise((_, reject) =>
    signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const api = new Api('fixture', stalled);
  const cleanup = new RecoveryCleanup({ api, bootstrap: {}, runtime: { readTimeoutMs: 35 } });
  const fg = cleanup.foreground();
  const timeout = await failure(fg.read(options => api.view('source', {}, options)));
  fg.release();
  showLine(notices[0], timeout);
  assert.equal(notices[0].hidden, true);
  assert.equal(panel.view.tone, 'warn');
  const last = panel.problem.textContent;
  assert.match(last, / · Took too long$/);
  answered();
  for (const signalOwner of [new AbortController(), new Deadline(100, 'aborted').controller]) {
    const pending = failure(api.view('source', {}, { signal: signalOwner.signal }));
    await new Promise(r => setImmediate(r));
    signalOwner.abort();
    showLine(notices[1], await pending);
    assert.equal(notices[1].hidden, true);
    assert.equal(panel.problem.textContent, last);
    assert.equal(panel.view.tone, 'good');
  }
  owner.start(false, true);
  owner.now = () => owner.gap.began + 61000;
  owner.paint();
  assert.equal(panel.view.tone, 'red');
  assert.equal(panel.problem.textContent, last);
  assert.equal(panel.tryNow.hidden, false);
  await read(() => reply(503, 'SERVER_BUSY'));
  assert.match(panel.problem.textContent, / · Theseus was busy$/);
  assert.doesNotMatch(panel.problem.textContent, /Took too long/);
});

test('1715 failed reads never displace message retries, access or conflict errors', async t => {
  const { notices, panel } = setup(t);
  const refresh = await read(() => reply(500, 'REQUEST_UNCONFIRMED'));
  for (const line of notices) {
    for (const status of [403, 409]) {
      const error = await read(() => reply(status, status === 403 ? 'FORBIDDEN' : 'CONFLICT'));
      showLine(line, error);
      assert.equal(line.textContent, 'private detail');
      showLine(line, refresh);
      assert.equal(line.textContent, 'private detail');
    }
    const retry = line.ownerDocument.createElement('button');
    retry.textContent = 'Retry';
    showLine(line, [new AttemptError('Not sent', 503, { error: { code: 'REFUSED' } }), retry]);
    assert.match(line.textContent, /Not sent/);
    showLine(line, new Deadline(1, 'Reader request timed out. Your writing is kept.').failure());
    assert.equal(retry.parent, line);
    assert.equal(line.hidden, false);
    answered();
    assert.equal(retry.parent, line);
  }
  assert.equal(panel.view.tone, 'good');
});

test('1715 a nested background deadline keeps its reason when the transport aborts', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { panel } = setup(t);
  const api = new Api('fixture', () => new Promise(() => {}));
  const read = failure(api.view('topic_messages', {}, { readClass: 'background' }));
  await new Promise(r => setImmediate(r));
  t.mock.timers.tick(20000);
  await read;
  assert.match(panel.problem.textContent, / · Took too long$/);
  assert.equal(panel.view.tone, 'good', 'history alone never changes the dot');
});

test('1715 two slow foreground reads share a warning until both finish', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { panel, owner } = setup(t);
  const readNotices = new ReadNotices(owner.doc.byId('page-notices'), () => true);
  readNotices.connect(owner);
  const cleanup = new RecoveryCleanup({ api: { readNotices }, bootstrap: {}, runtime: { readTimeoutMs: 15000 } });
  const fg = cleanup.foreground();
  const a = Promise.withResolvers(), b = Promise.withResolvers();
  const first = fg.read(() => a.promise), second = fg.read(() => b.promise);
  t.mock.timers.tick(2999);
  assert.equal(panel.view.tone, 'good');
  t.mock.timers.tick(1);
  assert.equal(panel.view.tone, 'warn');
  assert.equal(panel.view.rows.length, 1);
  assert.match(panel.dot.title, /slow request/);
  a.resolve(); await first;
  assert.equal(panel.view.tone, 'warn');
  b.resolve(); await second;
  assert.equal(panel.view.tone, 'good');
  fg.release();
  readNotices.dispose();
});

test('1715 a busy HTTP 200 Reader view keeps its type without changing command receipts', async t => {
  const { panel, notices } = setup(t);
  const api = new Api('fixture', () => reply(200, 'DATABASE_BUSY'));
  const fg = new RecoveryCleanup({ api, bootstrap: {}, runtime: { readTimeoutMs: 1000 } }).foreground();
  const error = await failure(fg.read(options => api.view('topic_messages', {}, options)));
  fg.release();
  showLine(notices[0], error);
  assert.equal(notices[0].hidden, true);
  assert.equal(panel.view.tone, 'warn');
  assert.match(panel.problem.textContent, / · Theseus was busy$/);
  const receipt = await api.command({ kind: 'message.send' });
  assert.equal(receipt.error.code, 'DATABASE_BUSY');
  showLine(notices[0], receipt.error);
  assert.equal(notices[0].hidden, false);
});

test('1715 interrupted connections show a single time only within the same minute', t => {
  const { owner, panel } = setup(t);
  const start = Date.UTC(2026, 5, 3, 18, 25, 10);
  owner.last = { start, end: start + 2000 };
  owner.paint();
  assert.doesNotMatch(panel.detail.textContent, /–/);
  assert.match(panel.detail.textContent, /^Last interruption .+/);
  owner.last = { start, end: start + 60000 };
  owner.paint();
  assert.match(panel.detail.textContent, /^Last interruption .+–.+/);
});

test('1715 a lost write or upload stays by its composer even with a live feed', async t => {
  const { panel, notices } = setup(t);
  const api = new Api('fixture', () => { throw new TypeError('network detail'); });
  const command = await failure(api.command({ kind: 'message.send' }));
  const upload = await failure(api.upload({ kind: 'media.upload' }, new Blob(['image'])));
  for (const line of notices) {
    for (const error of [command, upload]) {
      assert.equal(error.status, 0);
      assert.ok(!error.view && !error.timedOut);
      showLine(line, error);
      assert.equal(line.hidden, false);
      assert.equal(line.textContent, error.message);
      assert.equal(panel.view.rows.length, 0);
      answered();
      assert.equal(line.textContent, error.message);
    }
    const lostRead = await read(() => { throw new TypeError('lost read'); });
    showLine(line, [lostRead, Error('Keep the selected file.', { cause: upload })]);
    assert.equal(line.textContent, 'Keep the selected file.');
    assert.equal(panel.view.rows.length, 1);
    answered();
  }
});
