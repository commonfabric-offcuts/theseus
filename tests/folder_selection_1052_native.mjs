import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const out = process.argv[2];
const checkDim = process.argv.includes('--with-folder-dim');
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', out + '/teardown.jsonl']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), commands: [], errors: [] };
const committed = answer => {
  assert.equal(answer.status, 'committed', JSON.stringify(answer));
  return answer.result;
};
let browser, operation = 0;

try {
  const facts = await control({ method: 'ready' });
  const folder = (name, parent_id) => control({ method: 'folder', kind: 'folder.create',
    args: parent_id ? { name, parent_id } : { name }, target: { workspace_id: 'w1' },
    operation_id: 'selection1052-' + ++operation }).then(committed).then(result => result.folder);
  const earlier = await folder('Earlier folder');
  const selectedFolder = await folder('Selected folder');
  const child = await folder('Child folder', selectedFolder.id);
  const destination = await folder('Destination');
  // A public opening can have the same ID as a folder.
  const topicId = selectedFolder.id;
  for (const answer of await control({ method: 'navigation_topics', topics: [
    { id: topicId, title: 'Selected topic' }, { id: 'current-1052', title: 'Current topic' },
    { id: 'earlier-1052', title: 'Earlier topic' },
  ] })) committed(answer);
  committed(await control({ method: 'folder', kind: 'folder.place', target: { workspace_id: 'w1' },
    args: { mode: 'move', dest: earlier.id, topic_ids: ['current-1052', 'earlier-1052'] },
    operation_id: 'selection1052-' + ++operation }));

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => report.errors.push(error.stack));
  page.on('request', request => {
    if (!request.url().endsWith('/api/command')) return;
    const { kind, args, target, operation_id } = request.postDataJSON();
    if (kind.startsWith('folder.')) report.commands.push({ kind, args, target, operation_id });
  });
  const read = args => control({ method: 'agent_view', actor: facts.actor, name: 'workspace_topics',
    args: { workspace_id: 'w1', limit: 20, ...args } });
  const positions = async () => {
    const root = await read({ scope: 'root' });
    const topic = (await read({})).items.find(item => item.id === topicId);
    return { topic: topic.home, folder: root.folders.find(item => item.id === selectedFolder.id).parent_id,
      child: root.folders.find(item => item.id === child.id).parent_id };
  };
  const heading = id => page.locator(`#outline .ol-folder[data-folder-id="${id}"] .ol-folder-name`).first();
  const topic = page.locator(`#outline a[data-topic-id="${topicId}"]`);
  const bar = page.locator('.ol-selection-bar');
  const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
  const run = async (kind, invoke) => {
    const response = page.waitForResponse(candidate => candidate.url().endsWith('/api/command') &&
      candidate.request().postDataJSON().kind === kind);
    await invoke();
    return committed(await (await response).json());
  };
  const selectMixed = async () => {
    const folderRow = heading(selectedFolder.id);
    assert.equal(await folderRow.getAttribute('aria-expanded'), 'false');
    await folderRow.click({ modifiers: ['Meta'] });
    assert.equal(await folderRow.getAttribute('aria-expanded'), 'false');
    assert.equal(await folderRow.getAttribute('aria-selected'), 'true');
    assert.equal(await topic.getAttribute('aria-selected'), null);
    await topic.click({ modifiers: ['Meta'] });
    await page.mouse.move(800, 100);
    assert.equal(await bar.locator('strong').textContent(), '2 selected');
    assert.equal(await topic.getAttribute('aria-selected'), 'true');
    const style = locator => locator.evaluate(node => {
      const computed = getComputedStyle(node);
      return [computed.color, computed.backgroundColor, computed.boxShadow];
    });
    assert.deepEqual(await style(folderRow), await style(topic));
    if (checkDim) {
      assert.equal(await folderRow.getAttribute('data-dimmed'), 'true');
      assert.equal(await folderRow.locator('.ol-folder-title').evaluate(node => getComputedStyle(node).color),
        await topic.evaluate(node => getComputedStyle(node).color));
      assert.equal(await folderRow.locator('.ol-folder-marks').evaluate(node => getComputedStyle(node).visibility), 'visible');
    }
    const alias = bar.getByRole('button', { name: 'Alias in…' });
    assert.equal(await alias.isDisabled(), true);
    assert.equal(await alias.getAttribute('title'), 'Aliases are for topics.');
  };

  await page.goto(facts.origin + '/?topic=current-1052');
  await page.locator('body[data-ready=true]').waitFor();
  const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] .ol-disclosure');
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  await heading(selectedFolder.id).waitFor();
  if (checkDim) {
    const selected = heading(selectedFolder.id);
    await run('rail.dimming_set', () => selected.locator('.ol-folder-title').click({ modifiers: ['Alt'] }));
    await selected.and(page.locator('[data-dimmed=true]')).waitFor();
    await page.mouse.move(800, 100);
    assert.equal(await selected.locator('.ol-folder-marks').evaluate(node => getComputedStyle(node).visibility), 'hidden');
  }
  const original = await positions();

  // An ordinary folder click supplies the range anchor even with another topic open.
  if (await heading(earlier.id).getAttribute('aria-expanded') === 'false') await heading(earlier.id).click();
  const openTopic = page.locator('#outline a[data-topic-id="current-1052"]');
  const earlierTopic = page.locator('#outline a[data-topic-id="earlier-1052"]');
  await openTopic.waitFor();
  await earlierTopic.waitFor();
  await heading(destination.id).click();
  await bar.waitFor({ state: 'hidden' });
  await topic.click({ modifiers: ['Shift'] });
  assert.equal(await bar.locator('strong').textContent(), '2 selected');
  assert.equal(await heading(destination.id).getAttribute('aria-selected'), 'true');
  assert.equal(await topic.getAttribute('aria-selected'), 'true');
  assert.equal(await openTopic.getAttribute('aria-selected'), null);
  assert.equal(await earlierTopic.getAttribute('aria-selected'), null);
  await bar.getByRole('button', { name: 'Clear selection' }).click();
  await bar.waitFor({ state: 'hidden' });
  await heading(destination.id).click();

  await selectMixed();
  await page.screenshot({ path: out + '/mixed-selection.png' });

  const created = await run('folder.create', () => bar.getByRole('button', { name: 'New folder' }).click());
  const name = page.getByRole('textbox', { name: 'Folder name' });
  await name.waitFor();
  assert.equal(await name.evaluate(node => node.selectionEnd - node.selectionStart), 'New folder'.length);
  assert.deepEqual(await positions(), { ...original, topic: created.folder.id, folder: created.folder.id });
  await run('folder.place_undo', () => undo.click());
  await heading(selectedFolder.id).waitFor();
  await topic.waitFor();
  assert.deepEqual(await positions(), original);

  await selectMixed();
  await bar.getByRole('button', { name: 'Move to…' }).click();
  const chooser = page.getByRole('dialog', { name: 'Move to' });
  assert.deepEqual(await chooser.locator('option').evaluateAll(options => options.map(option => option.value)),
    [earlier.id, destination.id, '']);
  await chooser.locator('select').selectOption(destination.id);
  await run('folder.place', () => chooser.getByRole('button', { name: 'Move', exact: true }).click());
  assert.deepEqual(await positions(), { ...original, topic: destination.id, folder: destination.id });
  await run('folder.place_undo', () => undo.click());
  await heading(selectedFolder.id).waitFor();
  await topic.waitFor();
  assert.deepEqual(await positions(), original);

  await heading(destination.id).click({ modifiers: ['Meta'] });
  await topic.click({ modifiers: ['Shift'] });
  assert.equal(await heading(destination.id).getAttribute('aria-selected'), 'true');
  assert.equal(await topic.getAttribute('aria-selected'), 'true');
  assert.equal(await heading(selectedFolder.id).getAttribute('aria-selected'), null);
  await bar.getByRole('button', { name: 'Clear selection' }).click();
  await bar.waitFor({ state: 'hidden' });

  await selectMixed();
  await heading(selectedFolder.id).locator('.ol-folder-title').dblclick();
  const inlineRename = page.getByRole('textbox', { name: 'Folder name' });
  await inlineRename.waitFor();
  await inlineRename.press('Escape');
  assert.equal(await heading(selectedFolder.id).getAttribute('aria-expanded'), 'false');
  await bar.waitFor({ state: 'hidden' });

  await selectMixed();
  await heading(selectedFolder.id).click({ button: 'right' });
  const folderMenu = page.getByRole('menu', { name: 'This folder' });
  await run('folder.delete', () => folderMenu.getByRole('menuitem', { name: 'Delete folder' }).click());
  await heading(selectedFolder.id).waitFor({ state: 'detached' });
  assert.equal(await bar.locator('strong').textContent(), '1 selected');
  assert.equal(await topic.getAttribute('aria-selected'), 'true');
  assert.equal(await bar.getByRole('button', { name: 'Alias in…' }).isDisabled(), false);

  assert.deepEqual(report.commands.map(command => command.kind),
    ['folder.create', 'folder.place_undo', 'folder.place', 'folder.place_undo', 'folder.delete']);
  for (const command of report.commands.filter(command => command.args.folder_ids)) {
    assert.deepEqual(command.args.folder_ids, [selectedFolder.id]);
    assert.deepEqual(command.args.topic_ids, [topicId]);
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} catch (error) {
  report.error = String(error.stack || error);
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const { code } = await exit;
  assert.equal(code, 0, errors());
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
  if (report.error) console.error(report.error);
}
