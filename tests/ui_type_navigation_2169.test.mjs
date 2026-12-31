import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { watchNavigation } from './fixtures/type_navigation.mjs';

const origin = 'http://localhost:4567';
function fixture(engine = 'webkit') {
  const page = new EventEmitter(), errors = [];
  const navigate = watchNavigation(page, engine, origin, errors);
  const access = (path = 'command', host = origin) => {
    const message = 'Fetch API cannot load ' + host + '/api/' + path + ' due to access control checks.';
    page.emit('pageerror', { stack: message + '\n    at fetch', message });
  };
  const fail = (kind = 'performance.record', errorText = 'cancelled', path = 'command') =>
    page.emit('requestfailed', { url: () => origin + '/api/' + path,
      failure: () => ({ errorText }), postDataJSON: () => path === 'view' ? { name: kind } : { kind } });
  return { page, errors, access, fail, go(fn) { page.goto = fn; return navigate(origin); } };
}

test('Type navigation pairs each WebKit error with a cancellation on that endpoint and navigation', async () => {
  const { errors, access, fail, go } = fixture();
  await go(() => { access(); fail(); fail('read', 'cancelled', 'view'); access('view'); });
  assert.deepEqual(errors, []);
  await go(() => fail());
  await assert.rejects(go(() => access()), /unmatched/);
  await assert.rejects(go(() => { fail(); access('view'); }), /unmatched/);
  await assert.rejects(go(() => { fail(); access(); access(); }), /unmatched/);
});

test('Type navigation retains content command failures, real network errors and unrelated page errors', async () => {
  const { page, errors, access, fail, go } = fixture();
  await go(() => {
    page.emit('response', { url: () => origin + '/api/command', ok: () => false, status: () => 403 });
    fail('topic.read_through');
    fail('performance.record', 'access denied');
  });
  assert.deepEqual(errors, [{ commandStatus: 403 }, { kind: 'topic.read_through', failure: 'cancelled' },
    { kind: 'performance.record', failure: 'access denied' }]);
  await go(() => { fail(); access('command', 'http://localhost:9999'); });
  access();
  assert.equal(errors.length, 5);
  const chrome = fixture('chromium');
  await chrome.go(() => { chrome.access(); chrome.fail(); });
  assert.equal(chrome.errors.length, 1);
});

test('a cancelled read cannot mask a failed read on the same Type navigation', async () => {
  const { page, errors, access, fail, go } = fixture();
  await go(() => {
    fail('for_you', 'cancelled', 'view');
    fail('editor_state', 'access denied', 'view');
    access('view');
  });
  assert.deepEqual(errors, [{ view: 'editor_state', failure: 'access denied' }]);
  await go(() => {
    fail('for_you', 'cancelled', 'view');
    page.emit('response', { url: () => origin + '/api/view', ok: () => false, status: () => 403 });
    access('view');
  });
  assert.deepEqual(errors[1], { viewStatus: 403 });
});
