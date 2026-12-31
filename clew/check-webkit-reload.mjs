// Exercise real WebKit request failures on two disposable loopback origins.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { watchPage } from './check-page-errors.mjs';

const { webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const board = createServer((request, response) => {
  if (request.url === '/api/view') return; // Leave this read pending until unload.
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<!doctype html><title>Reload</title>');
});
let refusals = 0;
const refused = createServer((request, response) => {
  if (request.url === '/api/view') refusals++;
  response.writeHead(403);
  response.end();
});
async function origin(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

const browser = await webkit.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const visits = watchPage(page);
  const here = await origin(board), there = await origin(refused);
  await visits.goto(here);
  for (let n = 1; n <= 20; n++) {
    const started = page.waitForRequest(here + '/api/view');
    // Clew handles the fetch rejection. WebKit can separately report a pageerror.
    await page.evaluate(() => { fetch('/api/view', { method: 'POST', body: '{}' }).catch(() => {}); });
    const request = await started;
    const cancelled = page.waitForEvent('requestfailed', r => r === request);
    await visits.reload();
    assert.equal((await cancelled).failure().errorText, 'cancelled');
    assert.deepEqual(visits.failures(), []);
  }
  const { requests, ignored, navigations } = visits.trace();
  const reads = requests.filter(r => r.endpoint === '/api/view');
  assert.equal(reads.filter(r => r.cancelled).length, 20);
  assert.equal(navigations.length, 21);
  console.log(JSON.stringify({ reloads: 20, navigations, ignored, reads }));

  // No access-control headers on the second origin. Require both events,
  // even if WebKit reports the error before Playwright reports the failure.
  const error = page.waitForEvent('pageerror');
  const denial = page.waitForEvent('requestfailed', r => r.url() === there + '/api/view');
  await page.evaluate(url => { fetch(url).catch(() => {}); }, there + '/api/view');
  await Promise.all([error, denial]);
  assert.equal(refusals, 1);
  const failures = visits.failures();
  assert.equal(failures.length, 1);
  assert.equal(failures[0].requests.at(-1)?.endpoint, '/api/view');
  assert.equal(failures[0].requests.at(-1).cancelled, false);
  console.log(JSON.stringify({ refused: failures }));
} finally {
  await browser.close();
  for (const server of [board, refused]) {
    server.close();
    server.closeAllConnections();
  }
}
