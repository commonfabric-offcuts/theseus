import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const topic = 'fixture-floating-picture-1257';
const checks = [];
let browser, page;
let unblockSource = () => {};

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Floating picture links' }] });
  const message = await control({ method: 'agent_message', sender: agent, operation_id: '1257-picture',
    topic_id: topic, source: 'topic', join: true, member: true, divergence_reason: 'Native picture gesture fixture.',
    addressees: [actor], intent: 'tell', body: 'A wide picture to inspect.',
    attachments: [{ name: 'Exhibition.png', png: [1600, 1100] }] });
  assert.equal(message.status, 'committed');
  const source = message.result.message_id;
  const original = origin + '/?topic=' + topic;
  const viewer = new URL('/?image=1257-picture-media-0&message=' + source, origin).href;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page = await context.newPage();
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  page.setDefaultTimeout(8000);
  await page.goto(original);
  await page.locator('body[data-ready=true]').waitFor();

  const thumbnail = page.locator('.message-card[data-id="' + source + '"] .card-image img');
  const window = page.locator('.image-window');
  const body = window.locator('.floating-window-body');
  const image = body.locator('img');
  const zoomButton = window.getByRole('button', { name: 'Screen size' });
  const closeButton = window.getByRole('button', { name: 'Close window' });

  await thumbnail.click();
  await image.waitFor();
  await image.evaluate(element => {
    const open = globalThis.open.bind(globalThis);
    globalThis.pictureTabOpens = [];
    globalThis.picturePresses = [];
    for (const type of ['click', 'auxclick', 'contextmenu']) element.addEventListener(type, event => {
      globalThis.picturePresses.push({ type, button: event.button, ctrl: event.ctrlKey, trusted: event.isTrusted });
    });
    globalThis.open = (...args) => {
      globalThis.pictureTabOpens.push(args);
      return open(...args);
    };
  });
  const center = async () => {
    const box = await body.boundingBox();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    assert.ok(await image.evaluate((element, { x, y }) => document.elementFromPoint(x, y) === element, point),
      'the native gesture hits the visible picture');
    return point;
  };
  const clickWith = async (action, modifier) => {
    if (modifier) await page.keyboard.down(modifier);
    try { await action(); }
    finally { if (modifier) await page.keyboard.up(modifier); }
  };
  const tabs = [];
  context.on('page', tab => tabs.push(tab));
  const settle = () => page.evaluate(() => new Promise(done =>
    requestAnimationFrame(() => requestAnimationFrame(done))));
  const noTab = async action => {
    const before = tabs.length;
    const called = await page.evaluate(() => globalThis.pictureTabOpens.length);
    await action();
    await settle();
    assert.equal(tabs.length, before, 'the gesture opens no tab');
    assert.equal(await page.evaluate(() => globalThis.pictureTabOpens.length), called, 'no attempt to open a tab');
    assert.equal(page.url(), original);
  };

  for (const actual of [false, true]) {
    assert.equal(await zoomButton.getAttribute('aria-pressed'), String(actual));
    for (const [name, button, modifier] of [
      ['Command-click', 'left', 'Meta'], ['Control-click', 'left', 'Control'],
      ['Second Control-click', 'left', 'Control'],
      ['Shift-click', 'left', 'Shift'], ['Alt-click', 'left', 'Alt'], ['Middle-click', 'middle'],
    ]) {
      await page.bringToFront();
      const { x, y } = await center();
      const before = tabs.length;
      await page.evaluate(() => { globalThis.pictureTabOpens.length = globalThis.picturePresses.length = 0; });
      const popup = context.waitForEvent('page', { timeout: 5000 }).catch(error => error);
      await clickWith(() => page.mouse.click(x, y, { button }), modifier);
      const tab = await popup;
      assert.ok(!(tab instanceof Error), name + ' opens a new tab in ' + (actual ? '100%' : 'Fit'));
      await tab.waitForURL(viewer);
      const shown = tab.locator('#image-page img');
      await shown.waitFor();
      const dimensions = await shown.evaluate(async element => {
        await element.decode();
        return [element.naturalWidth, element.naturalHeight];
      });
      assert.deepEqual(dimensions, [1600, 1100]);
      assert.equal(await tab.evaluate(() => globalThis.opener), null);
      assert.equal(tabs.length, before + 1, name + ' opens exactly one tab');
      const attempt = await page.evaluate(() => ({
        opens: globalThis.pictureTabOpens,
        presses: globalThis.picturePresses,
      }));
      assert.deepEqual(attempt.opens, [[new URL(viewer).search, '_blank', 'noopener']]);
      assert.ok(attempt.presses.length && attempt.presses.every(event => event.trusted), 'the gestures were native');
      if (engine === 'webkit' && modifier === 'Control') {
        assert.ok(attempt.presses.some(event => event.type === 'contextmenu' && event.ctrl),
          'WebKit delivered the Control context menu event');
      }
      assert.equal(page.url(), original);
      await tab.close();
      await image.waitFor();
      assert.equal(await window.count(), 1);
      assert.equal(await zoomButton.getAttribute('aria-pressed'), String(actual));
      checks.push({ mode: actual ? '100%' : 'Fit', gesture: name, destination: new URL(viewer).search, presses: attempt.presses });
    }

    const { x, y } = await center();
    await noTab(() => page.mouse.click(x, y));
    await noTab(() => body.dispatchEvent('dblclick', { button: 0, metaKey: true, clientX: x, clientY: y }));
    assert.equal(await zoomButton.getAttribute('aria-pressed'), String(actual), 'modified double-click keeps zoom');
    if (!actual) {
      await noTab(() => page.mouse.dblclick(x, y));
      assert.equal(await zoomButton.getAttribute('aria-pressed'), 'true', 'plain double-click opens 100%');
    }
  }

  const { x, y } = await center();
  const pictureLeft = () => image.evaluate(element => element.getBoundingClientRect().left);
  const beforePan = await pictureLeft();
  for (const modifier of ['Meta', 'Control']) {
    await noTab(() => clickWith(async () => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 82, y, { steps: 8 });
      await page.mouse.move(x, y, { steps: 8 });
      await page.mouse.up();
    }, modifier));
    assert.equal(await pictureLeft(), beforePan, 'a modified drag neither pans nor opens the picture');
  }
  await noTab(async () => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 82, y, { steps: 8 });
    await clickWith(() => page.mouse.up(), 'Meta');
  });
  assert.ok(await pictureLeft() > beforePan + 40,
    'plain primary drag still pans at 100%');
  assert.equal(await zoomButton.getAttribute('aria-pressed'), 'true');
  await window.getByRole('button', { name: 'Fit', exact: true }).click();
  assert.equal(await zoomButton.getAttribute('aria-pressed'), 'false');
  await page.screenshot({ path: join(out, 'floating-picture-fit.png') });
  checks.push({ gesture: 'plain click, double-click, and pan', passed: true });
  await closeButton.click();
  await window.waitFor({ state: 'detached' });

  // Hold the verified source read while a person presses the still-empty window,
  // then make the source unavailable and check the same inert gestures.
  const sourceRead = new Promise(resolve => { unblockSource = resolve; });
  await page.route('**/api/view', async route => {
    const request = route.request().postDataJSON();
    if (request?.name !== 'source' || request.args?.source_ref?.id !== source) return route.continue();
    await sourceRead;
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });
  await thumbnail.click();
  await window.getByText('Opening image…').waitFor();
  const checkEmpty = async () => {
    assert.equal(await image.isVisible(), false);
    const box = await body.boundingBox();
    await noTab(() => clickWith(() => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2), 'Meta'));
    await noTab(() => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'middle' }));
    await noTab(() => image.dispatchEvent('click', { button: 0, metaKey: true }));
  };
  await checkEmpty();
  unblockSource();
  await window.getByText('This image is no longer available in its message.').waitFor();
  await checkEmpty();
  checks.push({ gesture: 'loading and unavailable picture', passed: true });
  assert.deepEqual(faults, []);
  await context.close();
} catch (error) {
  checks.push({ error: error.stack });
  await page?.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  unblockSource();
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, checks, fixtureExit, errors: errors() }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null }, errors());
}
