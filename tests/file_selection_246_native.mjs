import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['dossier-set-menu.mjs', 'things-rail.mjs', 'image-rail-menu.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--images', '--media']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, build };
let browser;

try {
  const { origin, actor, topic_id } = await control({ method: 'ready' });
  let operation = 0;
  const commit = async request => {
    const receipt = await control({ topic_id, sender: actor, operation_id: '246-large-' + ++operation, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (body, args = {}) => commit({ method: 'agent_message', source: 'topic', body, read: true,
    divergence_reason: 'Independent file selection fixture', ...args });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args: { topic_id, ...args } });
  const { message_id: root } = await post('A dossier with five file replies');
  const names = Array.from({ length: 5 }, (_, index) => `246-large-cover-${index}.png`);
  const ids = [];
  for (const name of names) {
    const reply = await post('A file in the same dossier', { reply_to: root, reply_without_quote: 'Fixture attachment.',
      attachments: [{ name, image: 'screen.png' }] });
    ids.push(reply.message_id);
  }
  const stands = 'A long cover for this dossier. '.repeat(1000).slice(0, 28319).replace(/ $/, 'a');
  await commit({ method: 'stack_act', kind: 'stack.cover', message_id: root, args: { nature: 'Tracking', stands } });
  assert.equal((await view('topic_messages', { message_ids: ids })).error?.code, 'VIEW_TOO_LARGE');

  browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copiedFileLinks = text; } } });
  });
  const page = await context.newPage();
  await page.goto(origin + '/?topic=' + topic_id);
  await page.locator('body[data-ready=true]').waitFor();
  report.served = await verifyPencilBuild(page, build);
  const rail = page.locator('#things');
  const rows = names.map(name => rail.locator(`a[data-rail-image][title*="${name}"]`));
  const selected = rail.locator('a[data-rail-image][aria-selected=true]');
  for (const row of rows) await row.waitFor();
  const menu = page.locator('.message-menu-list[role=menu]');
  await rail.locator('a[data-rail-image]').first().focus();
  await page.keyboard.press('Shift+ArrowDown');
  for (const row of rows) {
    if (await row.getAttribute('aria-selected') !== 'true') await row.click({ modifiers: ['Meta'] });
  }
  const expected = new Set(await Promise.all(rows.map(row => row.getAttribute('data-rail-image'))));
  for (const id of await selected.evaluateAll(nodes => nodes.map(row => row.dataset.railImage))) {
    if (!expected.has(id)) await rail.locator(`a[data-rail-image="${id}"]`).click({ modifiers: ['Meta'] });
  }
  assert.equal(await selected.count(), 5);
  const sourceReads = [];
  const capture = request => {
    if (!new URL(request.url()).pathname.endsWith('/api/view')) return;
    const query = request.postDataJSON();
    if (query?.name !== 'topic_messages' || query.args.topic_id !== topic_id) return;
    if (query.args.message_ids?.some(id => ids.includes(id))) sourceReads.push(query.args.message_ids);
    else if (query.args.audience === 'all' && query.args.direction === 'before' && query.args.limit === 1)
      sourceReads.push('archive boundary');
  };
  page.on('request', capture);
  const open = async () => {
    await rows[0].focus();
    await page.keyboard.press('Shift+F10');
    await menu.getByText('5 files selected', { exact: true }).waitFor({ timeout: 8000 });
    await menu.getByRole('menuitem', { name: 'Archive 1 dossier', exact: true }).waitFor();
  };
  await open();
  page.off('request', capture);
  assert.deepEqual(sourceReads.map(read => Array.isArray(read) ? read.length : read), [5, 2, 3, 'archive boundary']);
  assert.deepEqual(new Set(sourceReads.slice(1, 3).flat()), new Set(ids));
  await menu.getByRole('menuitem', { name: 'Copy links', exact: true }).click();
  const copied = (await page.evaluate(() => window.copiedFileLinks)).split('\n').map(url => new URL(url).searchParams);
  assert.equal(copied.length, 5);
  assert.deepEqual(new Set(copied.map(link => link.get('image'))), expected);
  assert.deepEqual(new Set(copied.map(link => link.get('message'))), new Set(ids));

  await open();
  const archive = page.waitForResponse(response => response.request().postDataJSON()?.kind === 'stack.batch');
  await menu.getByRole('menuitem', { name: 'Archive 1 dossier', exact: true }).click();
  const response = await archive;
  const [target] = response.request().postDataJSON().args.targets;
  const receipt = await response.json();
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  assert.equal(target.message_id, root);
  assert.equal(receipt.result.changes.length, 1);
  assert.equal((await view('topic_messages', { message_ids: [root] })).items[0].stack_position.below, true);
  Object.assign(report, { coverCharacters: stands.length, namedReadSizes: [5, 2, 3],
    archiveBoundaryReads: 1, copiedFiles: 5, archivedDossiers: 1, passed: true });
  await context.close();
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: !browser?.isConnected(), fixtureExit: await exit, fixtureErrors: errors() };
  await writeFile(output + '/results.json', JSON.stringify(report, null, 2));
  assert.equal(report.cleanup.browserClosed, true);
  assert.deepEqual(report.cleanup.fixtureExit, { code: 0, signal: null });
  assert.equal(report.cleanup.fixtureErrors, '');
}
console.log(engine + ' passed the five-file long-cover case');
