// Cold assets on one disposable board. This is a validity check, never a speed score.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { mkdtemp, readFile, readdir, rmdir } from 'node:fs/promises';
import { join } from 'node:path';

const [fixture, scratch, ...options] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const checkout = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(join(scratch, 'entry-'));
const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', directory, ...options],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();

async function visit(browser, origin, build, clew) {
  const context = await browser.newContext({ colorScheme: 'dark' });
  try {
    const page = await context.newPage();
    const requests = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      const url = new URL(request.url());
      if (/\.(?:m?js|css)$/.test(url.pathname)) requests.push(request);
    });
    const response = await page.goto(origin + (clew ? '/clew/' : '/') + '?topic=trail');
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['cache-control'], 'no-store');
    if (clew) await page.locator('#clew[data-ready="true"]').waitFor({ state: 'attached' });
    else await page.waitForFunction(() => performance.getEntriesByType('resource')
      .some(entry => entry.name.endsWith('/startup-app.mjs')));
    await page.waitForLoadState('networkidle');
    assert.deepEqual(errors, []);
    const totals = { script: { requests: 0, bytes: 0, encoded: 0 }, css: { requests: 0, bytes: 0, encoded: 0 } };
    const assets = [];
    for (const request of requests) {
      const { pathname } = new URL(request.url());
      const asset = await request.response();
      assert.equal(asset?.status(), 200, pathname);
      const result = totals[pathname.endsWith('.css') ? 'css' : 'script'];
      const bytes = (await asset.body()).length;
      const encoded = Number(asset.headers()['content-length']);
      assert(bytes && encoded, pathname);
      result.requests++;
      result.bytes += bytes;
      result.encoded += encoded;
      assets.push({ pathname, bytes, encoded });
    }
    const paths = assets.map(asset => asset.pathname);
    assert.equal(paths.some(path => path.endsWith('/startup-app.mjs')), !clew);
    assert(totals.css.requests && totals.script.requests);
    const stamp = paths.find(path => path.endsWith('/app.mjs'))?.split('/')[2];
    assert(stamp);
    if (clew) {
      assert.notEqual(stamp, build);
      assert(paths.every(path => path.startsWith('/b/' + stamp + '/')));
    } else assert.equal(stamp, build);
    return { stamp, totals, assets };
  } finally {
    await context.close();
  }
}

// The fixture is loopback only. Exercise the phone page's browser wiring
// with synthetic options and a stub credential, never a real authenticator.
async function signIn(browser, origin, stamp) {
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const template = await readFile(new URL('./public/passkey-sign-in.html', import.meta.url), 'utf8');
    const topic = 't-' + '1'.repeat(32), message = 'm-' + '2'.repeat(32);
    const link = '/?topic=' + topic + '&message=' + message;
    let returned;
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'credentials', { value: {
        get: async () => ({ toJSON: () => ({ id: 'synthetic' }) })
      } });
    });
    await page.route(origin + '/clew/', route => route.fulfill({ contentType: 'text/html',
      body: template.replaceAll('__THESEUS_BUILD__', stamp) }));
    await page.route(origin + '/api/auth/sign-in/options', route => route.fulfill({
      json: { challenge_ticket: 'fixture', options: { challenge: 'AA' } }
    }));
    await page.route(origin + '/api/auth/sign-in/verify', route => {
      returned = route.request().postDataJSON().return;
      return route.fulfill({ json: { location: returned } });
    });
    await page.goto(origin + '/clew/');
    await page.locator('#passkey-action:enabled').waitFor();
    await page.route(url => url.pathname === '/clew/' && url.search === link.slice(1),
      route => route.fulfill({ contentType: 'text/html', body: template.replaceAll('__THESEUS_BUILD__', stamp) }),
      { times: 1 });
    await page.goto(origin + '/clew' + link);
    await page.locator('#passkey-action').click();
    await page.locator('#clew[data-ready="true"]').waitFor({ state: 'attached' });
    assert.equal(returned, link);
    assert.equal(page.url(), origin + '/clew' + link);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

try {
  const { origin, build, topics, instance } = JSON.parse((await lines.next()).value);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      const today = await visit(browser, origin, build, false);
      const clew = await visit(browser, origin, build, true);
      await signIn(browser, origin, clew.stamp);
      console.log(JSON.stringify({ signIn: 'synthetic pass', engine: engine.name(), version: browser.version(), topics, today, clew }));
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end('stop\n');
  const [code] = await exited;
  assert.equal(code, 0);
  assert.deepEqual(await readdir(directory), []);
  await rmdir(directory);
}
