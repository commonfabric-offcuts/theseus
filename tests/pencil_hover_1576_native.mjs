// Run the same driver in each checkout. Pass --before on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode] = process.argv.slice(2);
const before = mode === '--before';
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const build = pencilBuild(['panes.mjs', 'topic-navigation.mjs', 'outline-rail.mjs', 'outcome-topic-cards.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [];

async function exercise(browser, engine, origin, home) {
  const label = engine + (home ? '-outcome' : '-feed');
  const result = { label, version: browser.version(), gestures: [], errors: [], posts: [] };
  cases.push(result);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => result.errors.push(error.message));
  page.on('request', request => {
    if (!request.url().endsWith('/api/command')) return;
    const { kind } = request.postDataJSON();
    if (['message.post', 'message.send', 'memory.create'].includes(kind)) result.posts.push(kind);
  });
  await page.addInitScript(() => {
    window.enters = [];
    window.addEventListener('keydown', event => {
      if (event.key === 'Enter') window.enters.push(event);
    }, true);
  });
  const url = origin + (home ? '/?workspace=w1' : '/?topic=station');
  await page.goto(url);
  await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
  result.served = await verifyPencilBuild(page, build);
  const rail = page.locator('#outline .ol-outcome[data-workspace-id=w1]');
  const toggle = rail.locator('.ol-disclosure');
  if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  const topic = rail.locator('a[data-topic-id=route]');
  const conversation = rail.locator('a.ol-conversation-control');
  const sheet = page.locator('#new-message-sheet[open]');
  const field = sheet.locator('#inline-writing-body:focus:not([readonly])');
  const chip = sheet.locator('#inline-post-destination');
  const close = async () => {
    // Native dialog dismissal may restore focus before the app's close
    // handler runs. Wait for both before setting up the next gesture.
    await sheet.evaluate(node => {
      window.pencilClosed = new Promise(resolve => {
        const timeout = setTimeout(() => resolve(false), 8000);
        node.addEventListener('close', () => { clearTimeout(timeout); resolve(true); }, { once: true });
      });
    });
    await page.keyboard.press('Escape');
    assert.ok(await page.evaluate(() => window.pencilClosed), 'Pencil close event');
    assert.equal(await sheet.count(), 0);
  };
  const focusBody = () => page.evaluate(() => document.activeElement.blur());
  const press = async (name, keys = 'Shift+Meta+Enter') => {
    await page.keyboard.press(keys);
    const receipt = await page.evaluate(() => {
      const e = window.enters.pop();
      return { trusted: e.isTrusted, prevented: e.defaultPrevented, shift: e.shiftKey, meta: e.metaKey };
    });
    result.gestures.push({ name, ...receipt });
    assert.ok(receipt.trusted && receipt.shift === keys.includes('Shift') && receipt.meta === keys.includes('Meta'));
    return receipt.prevented;
  };
  const address = async (link, destination, focus, click = false) => {
    if (focus) await focus.focus();
    else await focusBody();
    await link.hover();
    assert.ok(await link.evaluate(node => node.matches(':hover')));
    assert.ok(focus ? await focus.evaluate(node => node === document.activeElement)
      : await page.evaluate(() => document.activeElement === document.body));
    if (!click) {
      assert.equal(await press(destination), !before, label + ' ' + destination);
      if (before) assert.equal(await sheet.count(), 0);
    }
    if (click || before) {
      await link.click({ modifiers: ['Shift', 'Meta'] });
      result.gestures.push({ name: destination + ' click' });
    }
    const receipt = result.gestures.at(-1);
    await field.waitFor();
    await chip.waitFor();
    const expected = 'Clear destination Isolated wiring › ' + destination;
    assert.equal(await chip.getAttribute('aria-label'), expected);
    const action = click || before ? 'click' : focus ? 'prior-focus' : 'body';
    await page.screenshot({ path: join(out, label + '-' + destination + '-' + action + '.png') });
    // A second shortcut in the writing box must not retarget the open sheet.
    await press('open Pencil');
    assert.equal(await sheet.count(), 1);
    assert.equal(await chip.getAttribute('aria-label'), expected);
    assert.equal(page.url(), url);
    await close();
    const opener = !before && !click && focus ? focus : link;
    assert.ok(await opener.evaluate(node => document.activeElement === node), label + ' return to opener');
    receipt.returned = true;
  };
  await topic.waitFor();
  await focusBody();
  await page.locator('#settings-open').hover();
  assert.equal(await page.locator('a:hover').count(), 0);
  assert.equal(await press('no hover'), false);
  assert.equal(await sheet.count(), 0);
  if (home) {
    const card = page.locator('a.outcome-topic-card[data-topic-id=route]');
    await address(card, 'Timetable');
    if (!before) await address(card, 'Timetable', null, true);
  } else {
    // The other Return gestures still belong to the current page.
    for (const keys of ['Enter', 'Meta+Enter']) {
      await focusBody();
      await topic.hover();
      await press(keys, keys);
      await field.waitFor();
      assert.equal(await chip.isVisible(), false);
      await close();
    }
    const point = await topic.boundingBox();
    await page.locator('#settings-open').click();
    const settings = page.locator('#settings-dialog[open]');
    await settings.waitFor();
    await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
    await press('Settings');
    assert.equal(await sheet.count(), 0);
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });
    const source = rail.locator('a[data-topic-id=station]');
    await source.locator('.topic-rail-title').dblclick({ delay: 30 });
    const input = page.getByRole('textbox', { name: 'Topic name', exact: true });
    await input.waitFor();
    await topic.hover();
    await press('rename input');
    assert.equal(await sheet.count(), 0);
    if (await input.isVisible()) await input.press('Escape');
    await address(topic, 'Timetable');
    await address(conversation, 'Conversation', page.locator('#new-message'));
    await address(topic, 'Timetable', page.locator('#new-message'));
    if (!before) {
      await address(topic, 'Timetable', null, true);
      await address(conversation, 'Conversation', null, true);
    }
  }
  assert.equal(page.url(), url);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.posts, []);
  assert.equal(page.context().pages().length, 1);
  await page.close();
  console.log(label, before ? 'shortcut absent, click passed' : 'shortcut passed');
}

try {
  const { origin, token, instance_id, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const workspace = { workspace_id: 'w1' };
  let version = (await api.view('workspace', workspace)).workspace.version;
  for (const [kind, args] of [['workspace.member_set', { actor_id: agent, present: true }],
    ['workspace.coordinator_set', { actor_id: agent }]]) {
    const receipt = await api.command({ v: 1, instance_id, operation_id: kind, kind, target: workspace, args,
      expected: { authority: { authority_id, authority_epoch }, workspace_revision: version } });
    assert.equal(receipt.status, 'committed');
    version = receipt.result.version;
  }
  await api.view('conversation', workspace);
  const topics = [{ id: 'route', title: 'Timetable' }, { id: 'station', title: 'Station notes' }];
  for (const created of await control({ method: 'navigation_topics', topics })) assert.equal(created.status, 'committed');
  for (const [engine, driver, executablePath] of [
    ['chromium', chromium, process.env.AIM_CHROME], ['webkit', webkit, process.env.AIM_WEBKIT],
  ]) {
    const browser = await driver.launch({ executablePath });
    try {
      for (const home of [false, true]) await exercise(browser, engine, origin, home);
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify({ before, cases }, null, 2));
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
