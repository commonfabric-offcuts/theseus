import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { watchWindowReloads } from './dossier_window_reload.mjs';

const origin = 'http://127.0.0.1:51106';
const view = '/127.0.0.1:51106/api/view due to access control checks.';
const command = origin + '/api/command due to access control checks.';

function setup(engine = 'webkit') {
  const report = { errors: [], interrupted: [], trace: [] };
  const page = new EventEmitter();
  page.mainFrame = () => page;
  const error = message => page.emit('pageerror', new Error(message));
  const reload = watchWindowReloads(page, { engine, origin, report });
  return { page, report, error, reload };
}

test('only the departing WebKit document gets the two exact fixture errors, on either reload', async () => {
  const { page, report, error, reload } = setup();
  page.reload = async options => {
    assert.equal(options.waitUntil, 'commit');
    page.emit('framenavigated', {}); // Subframe.
    error(view);
    error(command);
    page.emit('framenavigated', page.mainFrame());
    error(view); // New document, before reload resolves.
  };
  page.waitForLoadState = async state => {
    assert.equal(state, 'load');
    error(command);
  };
  error(view);
  for (const phase of ['restore', 'after arrivals']) await reload(phase, { waitFor: async () => error('ready') });
  error(command);
  assert.deepEqual(report.interrupted, [view, command, view, command]);
  assert.deepEqual(report.errors, [view, view, command, 'ready', view, command, 'ready', command]);
  const interruptions = report.trace.filter(entry => entry.interrupted);
  assert.deepEqual(interruptions.map(e => [e.phase, e.documentNumber, e.errorIndex]), [
    ['restore', 0, 0], ['restore', 0, 1], ['after arrivals', 1, 2], ['after arrivals', 1, 3],
  ]);
  assert.ok(interruptions.every(e => e.departing && e.ms >= 0));
});

test('other engines, origins, paths, errors and a rejected reload stay strict', async () => {
  for (const engine of ['webkit', 'chromium']) {
    const { page, report, error, reload } = setup(engine);
    const fatal = ['TypeError: Load failed', view.replace('51106', '51107'), view.replace('view', 'other'),
      'unexpected ' + command, view + ' extra'];
    if (engine === 'chromium') fatal.push(view, command);
    page.reload = async () => {
      fatal.forEach(error);
      throw new Error('reload failed');
    };
    await assert.rejects(reload('restore'), /reload failed/);
    error(view);
    assert.deepEqual(report.interrupted, []);
    assert.deepEqual(report.errors, [...fatal, view]);
  }
});

test('HTTP denials fail independently and failed requests can be traced without payloads', async () => {
  const { page, report, error, reload } = setup();
  const request = { url: () => origin + '/api/command', failure: () => ({ errorText: 'cancelled' }),
    postDataJSON: () => ({ kind: 'message.fold', args: { body: 'private text' } }) };
  page.emit('request', request);
  page.reload = async () => {
    error(command);
    page.emit('requestfailed', request);
    for (const status of [401, 403]) {
      const denied = { url: () => origin + '/api/view', postDataJSON: () => ({ name: 'topic' }) };
      page.emit('request', denied);
      page.emit('response', { request: () => denied, status: () => status });
      page.emit('requestfinished', denied);
    }
  };
  page.waitForLoadState = async () => {};
  await reload('restore', { waitFor: async () => {} });
  assert.deepEqual(report.errors, ['HTTP 401 on request 2', 'HTTP 403 on request 3']);
  const [start, requested, failure, failed] = report.trace;
  assert.equal(start.operation, 'message.fold');
  assert.deepEqual(requested.pending, [start.request]);
  assert.deepEqual(failure.pending, [start.request]);
  assert.equal(failed.event, 'requestfailed');
  assert.equal(failed.request, start.request);
  assert.equal(failed.reason, 'cancelled');
  assert.equal(failed.phase, 'restore');
  assert.ok(failed.ms >= failure.ms);
  assert.ok(!JSON.stringify(report).includes('private text'));
});

test('a failed API request stays fatal even if the application catches it', async () => {
  const { page, report, reload } = setup();
  const fail = reason => {
    const request = { url: () => origin + '/api/view', failure: () => ({ errorText: reason }),
      postDataJSON: () => ({ name: 'topic' }) };
    page.emit('request', request);
    page.emit('requestfailed', request);
  };
  page.reload = async () => {
    fail('cancelled');
    fail('net::ERR_CONNECTION_RESET');
    page.emit('framenavigated', page.mainFrame());
    fail('cancelled');
  };
  page.waitForLoadState = async () => {};
  await reload('restore', { waitFor: async () => fail('net::ERR_CONNECTION_RESET') });
  assert.deepEqual(report.errors, ['Request 2 failed: net::ERR_CONNECTION_RESET',
    'Request 3 failed: cancelled', 'Request 4 failed: net::ERR_CONNECTION_RESET']);
});
