// Run from the tree being compared with OUT chromium|webkit [--control].
// Only the isolated HTTP fixture is stopped. Accelerate the browser clock,
// leaving the live connection, release observations and retry owners intact.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, cp, mkdtemp, appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, mode] = process.argv.slice(2);
const before = mode === '--control';
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['release-toasts.mjs', 'read-notices.mjs', 'lines.mjs', 'aim.css',
  ...before ? [] : ['connection-panel.mjs']]);
const report = { engine, before, build, cases: [], errors: [] };
await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), 'connection-1522-'));
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
let browser, page;

async function compare(origin, width, look, scheme) {
  const phone = width < 760;
  const key = [look, width, scheme].join('-');
  const result = { key, states: [] };
  report.cases.push(result);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: scheme, reducedMotion: 'reduce' });
  page = await context.newPage();
  page.setDefaultTimeout(8500);
  page.on('pageerror', e => report.errors.push(e.message));
  let requests = 0;
  page.on('request', r => { if (new URL(r.url()).pathname.startsWith('/api/')) requests++; });
  await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  await page.clock.install();
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.waitForLoadState('networkidle');
  result.served = await verifyPencilBuild(page, build);
  const shot = state => page.screenshot({ path: join(output, key + '-' + state + '.png') });
  const dot = page.locator('button.connection-dot'), panel = page.locator('.connection-panel');
  const press = locator => phone ? locator.tap() : locator.click();
  const state = async tone => {
    await page.locator('.connection-dot[data-state=' + tone + ']').waitFor();
    const sample = await dot.evaluate(button => {
      const core = button.firstElementChild, css = getComputedStyle(core);
      const rect = button.getBoundingClientRect();
      return { label: button.getAttribute('aria-label'), pixels: [rect.width, rect.height],
        wordmarkGap: rect.left - button.previousElementSibling.getBoundingClientRect().right,
        outline: css.outlineStyle, color: css.backgroundColor, halo: css.boxShadow, core: core.offsetWidth, motion: css.animationName,
        rail: getComputedStyle(document.querySelector('#rail')).backgroundColor };
    });
    result.states.push(sample);
    assert.equal(sample.core, 8);
    assert.ok(sample.wordmarkGap >= 0);
    assert.equal(sample.outline, look === 'paper' && scheme === 'light' && tone === 'warn' ? 'solid' : 'none');
    assert.doesNotMatch(await page.locator('#rail').innerText(), /Starred .* could not be read|Retry starred/);
    assert.deepEqual(sample.pixels, Array(2).fill(phone ? 44 : 24));
    assert.equal(sample.motion, 'none');
    assert.equal(await page.locator('.connection-toast').count(), 0);
    assert.doesNotMatch(await page.locator('#page-notices').innerText(), /Reconnecting|Still catching up|Updates delayed|Couldn’t refresh/);
    assert.equal(await page.locator('.connection-brand > a.wordmark + button.connection-dot').count(), 1);
    await shot(tone);
  };
  if (phone) await press(page.locator('#rail-open'));
  if (!before) {
    await state('good');
    const prior = requests;
    await press(dot);
    await panel.getByText('No warnings.').waitFor();
    assert.equal(prior, requests);
    await page.keyboard.press('Escape');
    assert.equal(await dot.evaluate(node => node === document.activeElement), true);
  }
  await control({ method: 'server_stop' });
  await page.locator('html[data-reconnecting]').waitFor({ state: 'attached' });
  await page.clock.fastForward(3200);
  if (before) {
    await page.locator('.connection-toast').waitFor();
    await shot('warn');
  } else {
    await state('warn');
    await press(dot);
    await panel.getByText('Reconnecting to Theseus', { exact: true }).waitFor();
    await shot('warning-panel');
    await page.mouse.click(width - 15, 10);
    assert.equal(await dot.evaluate(node => node === document.activeElement), true);
  }
  await page.clock.fastForward(58000);
  if (before) {
    await page.locator('.connection-toast').getByText('Try now').waitFor();
    await shot('red');
  } else {
    await state('red');
    await press(dot);
    const action = panel.getByRole('button', { name: 'Try now' });
    await action.waitFor();
    await shot('red-panel');
    if (phone) assert.ok((await action.boundingBox()).height >= 44);
    await press(action);
  }
  await control({ method: 'server_start', web: join(temp, 'web') });
  await page.clock.fastForward(31000);
  await page.locator('html:not([data-reconnecting])').waitFor({ state: 'attached', timeout: 32000 });
  if (!before) {
    await panel.getByText(/Last interruption/).waitFor();
    const label = panel.getByText('Theseus updated', { exact: true });
    await label.waitFor();
    assert.equal(await label.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    }), 1);
    assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth));
    // A single Reload can fit beside the timestamp. Allow wrapping when
    // needed, but the label, timestamp and action must never overlap.
    const reload = panel.getByRole('button', { name: 'Reload' });
    await reload.waitFor();
    const stamp = panel.locator('li[data-kind=info] time');
    const boxes = await Promise.all([label, stamp, reload].map(node => node.boundingBox()));
    for (const [index, box] of boxes.entries()) {
      assert.ok(box && box.width > 0 && box.height > 0);
      for (const prior of boxes.slice(0, index))
        assert.ok(box.x >= prior.x + prior.width || box.y >= prior.y + prior.height);
    }
    assert.equal(await panel.getByRole('link').count(), 0);
    assert.equal(await dot.getAttribute('data-state'), 'good');
    await shot('updated');
    await press(panel.locator('.connection-close'));
  } else await shot('updated');
  await context.close();
  console.log(key, 'passed');
}

try {
  const { origin } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  await cp('web', join(temp, 'web'), { recursive: true });
  await appendFile(join(temp, 'web/rails.css'), '\n/* fixture update */\n');
  for (const [look, scheme] of [['black', 'dark'], ['paper', 'light'], ['black', 'light'], ['paper', 'dark']]) {
    for (const width of [1280, 390]) {
      if (report.cases.length) {
        await control({ method: 'server_stop' });
        await control({ method: 'server_start' });
      }
      await compare(origin, width, look, scheme);
    }
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  await exit;
  await rm(temp, { recursive: true, force: true });
  await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, fixture: errors() }, null, 2));
}
