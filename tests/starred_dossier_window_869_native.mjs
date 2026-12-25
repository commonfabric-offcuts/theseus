import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { reads: [], openings: [], errors: [] };
let browser, page;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const current = 'star-window-current', sourceA = 'star-window-a', sourceB = 'star-window-b';
  await control({ method: 'navigation_topics', topics: [
    { id: current, title: 'Current notes' },
    { id: sourceA, title: 'Source A', participants: [agent] },
    { id: sourceB, title: 'Source B', participants: [agent] },
  ] });
  let sequence = 0;
  const commit = async action => {
    const receipt = await control({ ...action, operation_id: 'star-window-' + ++sequence });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (topic_id, body, extra = {}) => commit({ method: 'agent_message', topic_id, body, whole_topic: true,
    ...(extra.reply_to ? { sender: agent, post_args: { addressees: [actor], intent: 'tell', ...extra } }
      : { sender: actor, read: true }) });
  const named = async (topic, title) => {
    const { message_id } = await post(topic, title);
    await commit({ method: 'stack_act', sender: actor, message_id, kind: 'message.star', args: { starred: true } });
    return { id: message_id, topic, title };
  };
  const covered = await named(current, 'Earlier starred dossier');
  await commit({ method: 'stack_act', sender: actor, message_id: covered.id,
    kind: 'stack.cover', args: { nature: 'Tracking', stands: 'Earlier dossier cover' } });
  for (let index = 0; index < 42; index++) await post(current, 'Newer field notes ' + index);
  const local = await named(current, 'Current starred dossier');
  const remotes = [
    await named(sourceA, 'First starred dossier from A'),
    await named(sourceA, 'Second starred dossier from A'),
    await named(sourceB, 'Starred dossier from B'),
  ];
  const fourth = await named(sourceB, 'Fourth starred dossier');

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  page = await browser.newPage({ viewport: { width: 1560, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(error.message));
  page.on('request', request => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/view') return;
    const { name, args } = request.postDataJSON();
    report.reads.push({ name, args, priority: request.headers()['x-aim-read-class'] });
  });
  await page.goto(origin + '/?topic=' + current);
  await page.locator('body[data-ready=true]').waitFor();
  const disclosure = page.getByRole('button', { name: 'Open topics in Isolated wiring', exact: true });
  const parent = page.locator(`#outline a[data-topic-id="${current}"]`);
  await parent.or(disclosure).first().waitFor();
  if (await disclosure.isVisible()) await disclosure.click();
  await parent.waitFor();
  const row = root => page.locator(`#outline .ol-dossier[data-dossier-id="${root.id}"]`);
  const remote = root => page.locator(`[data-cross-topic-window="${root.topic}"][data-window-dossier="${root.id}"]`);
  const optionClick = root => row(root).click({ modifiers: ['Alt'] });
  const allRemote = page.locator('[data-cross-topic-window]');
  await row(local).waitFor();
  await optionClick(local);
  const localWindow = page.locator(`.message-window:not([data-cross-topic-window])[data-window-dossier="${local.id}"]`);
  await localWindow.getByText(local.title, { exact: true }).first().waitFor();
  await optionClick(local);
  assert.equal(await localWindow.count(), 1);
  await page.keyboard.press('Escape');
  await localWindow.waitFor({ state: 'detached' });

  await row(covered).waitFor();
  assert.equal(await page.locator(`#messages .message-card[data-id="${covered.id}"]`).count(), 0);
  const coldRead = report.reads.length;
  await optionClick(covered);
  const coverWindow = page.locator(`.message-window[data-window-cover="${covered.id}"]`);
  await coverWindow.getByText('Earlier dossier cover', { exact: true }).waitFor();
  assert.deepEqual(report.reads.slice(coldRead).filter(({ name, args }) => name === 'topic_messages' && args.topic_id === current)
    .map(({ args }) => args.dossier_id), [covered.id]);
  await optionClick(covered);
  assert.equal(await coverWindow.count(), 1);
  await page.keyboard.press('Escape');
  await coverWindow.waitFor({ state: 'detached' });

  for (const root of [...remotes, fourth]) await row(root).waitFor();
  const firstRead = report.reads.length;
  await page.evaluate(() => document.activeElement.blur());
  for (const root of remotes) {
    const start = performance.now();
    await optionClick(root);
    const window = remote(root);
    await window.getByText(root.title, { exact: true }).first().waitFor();
    report.openings.push({ topic: root.topic, root: root.id, elapsedMs: performance.now() - start });
    assert.match(await window.locator('.message-window-origin').textContent(), /From Source [AB]/);
    await window.getByRole('link', { name: 'Go to topic ›' }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('topic'), current);
  }
  assert.equal(await allRemote.count(), 3);
  await optionClick(fourth);
  assert.equal(new URL(page.url()).searchParams.get('topic'), current);
  assert.equal(await allRemote.count(), 3);
  assert.equal(await remote(fourth).count(), 0);
  const openings = report.reads.slice(firstRead);
  assert.deepEqual(openings.filter(({ name, args }) => name === 'topic_messages' && args.window_snapshot)
    .map(({ args }) => args.dossier_id), remotes.map(root => root.id));
  assert.ok(openings.filter(({ args }) => args.window_snapshot).every(({ priority }) => priority === 'background'));
  assert.deepEqual(openings.filter(({ name, args }) => name === 'changes' && !args.cursor && [sourceA, sourceB].includes(args.scope?.id))
    .map(({ args }) => args.scope.id).sort(), [sourceA, sourceB]);
  assert.ok(!openings.some(({ name, args }) => ['topic_opening', 'topic_messages'].includes(name) && args.topic_id === current));
  await page.screenshot({ path: join(out, 'starred-dossier-windows.png') });

  const start = report.reads.length;
  const newReply = 'A newer reply in the first window';
  await post(sourceA, newReply, { reply_to: remotes[0].id, reply_without_quote: 'This fixture follows the whole dossier.' });
  await remote(remotes[0]).getByText(newReply, { exact: true }).waitFor();
  assert.equal(await allRemote.getByText(newReply, { exact: true }).count(), 1);
  const changes = report.reads.slice(start).filter(({ name, args }) => name === 'changes' && args.cursor && args.scope?.id === sourceA);
  assert.equal(changes.length, 1, 'both windows from Source A share its change read');
  await row(remotes[1]).click();
  await page.waitForURL(url => url.searchParams.get('topic') === sourceA);

  // The popped pencil is a native modal. Use the real backdrop gesture
  // while its writing field holds focus, then raise that same window.
  await page.goto(origin + '/?topic=' + current);
  await page.locator('body[data-ready=true]').waitFor();
  await parent.or(disclosure).first().waitFor();
  if (await disclosure.isVisible()) await disclosure.click();
  const source = remotes[0];
  await row(source).scrollIntoViewIfNeeded();
  await page.locator('#new-message').click();
  const field = page.locator('#inline-writing-body');
  const draft = 'A draft kept in the current topic';
  await field.fill(draft);
  assert.equal(await field.evaluate(node => node === document.activeElement), true);
  const star = await row(source).boundingBox();
  assert.ok(star);
  await page.keyboard.down('Alt');
  try { await page.mouse.click(star.x + star.width / 2, star.y + star.height / 2); }
  finally { await page.keyboard.up('Alt'); }
  const focusedWindow = remote(source);
  await focusedWindow.getByText(source.title, { exact: true }).first().waitFor();
  assert.equal(await page.locator('#new-message-sheet').evaluate(sheet => sheet.open), false);
  assert.equal(await field.inputValue(), draft);
  assert.equal(await focusedWindow.evaluate(panel => panel.contains(document.activeElement)), true);
  assert.equal(new URL(page.url()).searchParams.get('topic'), current);
  await page.screenshot({ path: join(out, 'first-click-from-composer.png') });
  await optionClick(source);
  assert.equal(await allRemote.count(), 1);
  assert.equal(await focusedWindow.evaluate(panel => panel.contains(document.activeElement)), true);

  await page.setViewportSize({ width: 750, height: 900 });
  await page.goto(origin + '/?topic=' + current);
  await page.locator('body[data-ready=true]').waitFor();
  await page.locator('#rail-open').click();
  await parent.or(disclosure).first().waitFor();
  if (await disclosure.isVisible()) await disclosure.click();
  await optionClick(remotes[2]);
  const unavailable = page.locator('.press-note[role=status]').filter({ hasText: 'Widen this page to open dossier windows.' });
  await unavailable.waitFor();
  const bounds = await unavailable.boundingBox();
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 900);
  assert.equal(new URL(page.url()).searchParams.get('topic'), current);
  assert.equal(await allRemote.count(), 0);
  assert.deepEqual(report.errors, []);
} catch (error) {
  if (page) {
    report.outline = await page.locator('#outline').textContent();
    await page.screenshot({ path: join(out, 'failure.png') });
  }
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  await writeFile(join(out, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
}
