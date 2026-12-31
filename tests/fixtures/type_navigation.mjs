import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

// WebKit sometimes reports a cancelled fetch as an access-control error on the
// departing page. Require a separate cancelled request on that same navigation
// and endpoint for each such error. Never excuse a failed content command.
export function watchNavigation(page, engine, origin, errors) {
  const view = origin + '/api/view', command = origin + '/api/command';
  const pending = new Set();
  let departing, lastActivity = 0;
  page.on('request', request => {
    if (request.url() === view || request.url() === command) pending.add(request);
  });
  const finished = request => {
    if (pending.delete(request)) lastActivity = Date.now();
  };
  page.on('requestfinished', finished);
  page.on('response', response => {
    if (response.ok()) return;
    if (response.url() === command) errors.push({ commandStatus: response.status() });
    if (response.url() === view) errors.push({ viewStatus: response.status() });
  });
  page.on('requestfailed', request => {
    finished(request);
    const failure = request.failure()?.errorText;
    const cancelled = ['cancelled', 'net::ERR_ABORTED'].includes(failure);
    if (request.url() === command) {
      const kind = request.postDataJSON()?.kind;
      if (departing && cancelled && kind === 'performance.record') departing.timing++;
      else errors.push({ kind, failure });
    } else if (request.url() === view) {
      if (!cancelled) errors.push({ view: request.postDataJSON()?.name, failure });
      else if (departing) departing.reads++;
    }
  });
  page.on('pageerror', error => {
    if (engine === 'webkit') {
      if (error.message === 'ResizeObserver loop completed with undelivered notifications.') return;
      const detail = error.stack?.split('\n')[0];
      if (departing && detail === 'Fetch API cannot load ' + view + ' due to access control checks.') {
        departing.views++;
        return;
      }
      if (departing && detail === 'Fetch API cannot load ' + command + ' due to access control checks.') {
        departing.commands++;
        return;
      }
    }
    errors.push(error.message);
  });

  return async url => {
    // Let automatic read-through commands finish before leaving the document.
    const start = Date.now();
    while (pending.size || Date.now() - lastActivity < 200) {
      assert.ok(Date.now() - start < 12000, 'fixture API requests did not settle');
      await delay(25);
    }
    const counts = departing = { views: 0, commands: 0, reads: 0, timing: 0 };
    try { await page.goto(url); } finally { departing = null; }
    assert.ok(counts.commands <= counts.timing && counts.views <= counts.reads,
      'unmatched WebKit access error on navigation: ' + JSON.stringify(counts));
    return counts;
  };
}
