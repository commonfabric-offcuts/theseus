import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = [], errors = [], navigationCancellations = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topics = [{ id: 'moon-north', title: 'North trail' }, { id: 'moon-south', title: 'South trail' }];
  await control({ method: 'navigation_topics', topics });
  for (const topic of topics) {
    const receipt = await control({ method: 'agent_message', topic_id: topic.id, sender: agent,
      source: 'topic', join: true, read: true, addressees: [actor], operation_id: topic.id,
      body: topic.title + ' survey complete', divergence_reason: 'A separate trail observation.' });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    topic.root = receipt.result.message_id;
  }
  const [north, south] = topics;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    window.moon = { frames: 0, exposed: 0, visible: 0 };
    function sample() {
      const buttons = document.querySelectorAll('.open-dossiers-hide');
      if (buttons.length === 2) moon.frames++;
      for (const button of buttons) {
        if (!button.hidden) moon.exposed++;
        if (button.getClientRects().length) moon.visible++;
      }
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  // See docs/device-evidence.md. Only the departing document's outstanding
  // reads are cancelled this way in WebKit.
  let leaving = false;
  const main = request => request.isNavigationRequest() && request.frame() === page.mainFrame();
  page.on('request', request => { if (main(request)) leaving = true; });
  page.on('requestfailed', request => { if (main(request)) leaving = false; });
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) leaving = false; });
  const cancelled = new Set(['/api/view', '/api/bootstrap'].flatMap(path =>
    [origin, origin.slice('http:/'.length)].map(host => host + path + ' due to access control checks.')));
  page.on('pageerror', error => {
    if (engine === 'webkit' && leaving && cancelled.has(error.message.replace(/^Fetch API cannot load /, '')))
      navigationCancellations.push(error.message);
    else errors.push(error.message);
  });
  const rail = page.locator('#things'), popup = page.locator('#open-dossiers-popup');
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const open = async topic => {
    await page.goto(origin + '/?topic=' + topic.id);
    await ready();
  };
  const command = kind => page.waitForResponse(response => response.url() === origin + '/api/command' &&
    response.request().postDataJSON().kind === kind);
  const choose = async mode => {
    const [response] = await Promise.all([command('dossier_order.set'),
      rail.locator('button[data-view=' + mode + ']').click()]);
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed');
    assert.equal(receipt.result.enabled, mode === 'one');
    await rail.locator('button[data-view=' + mode + '][aria-pressed=true]').waitFor();
  };
  const record = async phase => {
    await page.waitForFunction(start => moon.frames >= start + 3, await page.evaluate(() => moon.frames));
    const counts = await page.evaluate(() => {
      const result = window.moon;
      window.moon = { frames: 0, exposed: 0, visible: 0 };
      return result;
    });
    report.push({ phase, ...counts });
  };
  const single = async phase => {
    await rail.locator('button[data-view=one][aria-pressed=true]').waitFor();
    await page.locator('#messages[data-single-dossier-view]').waitFor({ state: 'attached' });
    await record(phase);
  };
  await open(north);
  await choose('one');
  await open(north);
  await single('load');
  await page.reload();
  await ready();
  await single('reload');
  for (const topic of [south, north]) {
    await page.evaluate(() => { window.sameDocument = true; });
    const target = 'a[data-topic-id="' + topic.id + '"]';
    const link = page.locator('#rail').locator(target).first();
    await link.waitFor({ state: 'attached' });
    if (!await link.isVisible())
      await page.locator('.ol-outcome').filter({ has: page.locator(target) })
        .locator('.ol-disclosure').click();
    await link.click();
    await page.waitForURL(url => url.searchParams.get('topic') === topic.id);
    await ready();
    assert.equal(await page.evaluate(() => window.sameDocument), true);
    await single('switch to ' + topic.id);
  }

  // Exercise a bootstrap without a preference. Give the Dock real frames
  // to paint before the opening capabilities read supplies the saved mode.
  const latePreference = async mode => {
    let release;
    const delay = new Promise(resolve => { release = resolve; });
    await page.route('**/api/bootstrap', async route => {
      const response = await route.fetch(), json = await response.json();
      delete json.steady_dossier_order;
      await route.fulfill({ response, json });
    }, { times: 1 });
    const delayView = async route => {
      if (route.request().postDataJSON().name === 'capabilities') await delay;
      await route.continue();
    };
    await page.route('**/api/view', delayView);
    try {
      await open(north);
      await record('pending ' + mode);
      assert.equal(await rail.locator('.dock-view-switch').count(), 0);
    } finally { release(); }
    await rail.locator('button[data-view=' + mode + '][aria-pressed=true]').waitFor();
    await page.unroute('**/api/view', delayView);
  };
  await latePreference('one');
  await single('confirmed one');
  await page.locator('#open-dossiers-count').click();
  await popup.waitFor();
  await single('one popup');
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  await page.screenshot({ path: join(out, 'one.png') });

  const hide = async (dock, topic, phase) => {
    const button = dock.getByRole('button', { name: 'Hide quiet', exact: true });
    await button.waitFor();
    await page.screenshot({ path: join(out, phase + '.png') });
    for (const first of [true, false]) {
      const [response] = await Promise.all([command('stack.hide'), button.click()]);
      assert.equal(response.request().postDataJSON().args.quiet, true);
      const receipt = await response.json();
      assert.equal(receipt.status, 'committed');
      if (first) {
        assert.ok(receipt.result.hidden > 0);
        assert.ok(receipt.result.changes.some(change => change.message_id === topic.root));
      } else assert.equal(receipt.result.hidden, 0);
      const answer = first ? receipt.result.hidden + ' hidden' : 'Nothing quiet';
      await button.filter({ hasText: answer }).waitFor();
      if (first) await dock.locator('.open-dossiers-hide:not([data-answered])').waitFor();
      report.push({ phase, hidden: receipt.result.hidden });
    }
  };
  await choose('feed');
  await rail.getByRole('button', { name: 'Hide quiet', exact: true }).waitFor();
  await latePreference('feed');
  await hide(rail, north, 'feed-rail');
  await open(south);
  await rail.locator('[data-open-dossier="' + south.root + '"]').waitFor();
  await page.locator('#open-dossiers-count').click();
  await popup.locator('[data-open-dossier="' + south.root + '"]').waitFor();
  assert.equal(await page.locator('[data-single-dossier-dock]').count(), 0, 'both Docks stay in Feed');
  await hide(popup, south, 'feed-popup');
  await context.close();
  assert.deepEqual(errors, []);
  assert.deepEqual(report.filter(row => row.exposed || row.visible), []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, report, errors, navigationCancellations }, null, 2));
}
