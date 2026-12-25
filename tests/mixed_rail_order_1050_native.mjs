import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { waitForRail } from './wait_for_rail.mjs';

const { chromium } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const [out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', out + '/teardown.jsonl']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), orders: [], pageErrors: [] };
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser, page;
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  committed(await control({ method: 'outcome_change', sender: actor, workspace_id: 'w1',
    member: agent, present: true, operation_id: 'mixed-1050-other-member' }));
  const [alpha, beta, filed] = [
    { id: 'mixed-alpha', title: 'First top-level topic' },
    { id: 'mixed-beta', title: 'Second top-level topic' },
    { id: 'mixed-filed', title: 'Topic inside Projects' },
  ];
  for (const result of await control({ method: 'navigation_topics', topics: [alpha, beta, filed] })) committed(result);
  let serial = 0;
  const makeFolder = args => control({ method: 'folder', kind: 'folder.create', args,
    target: { workspace_id: 'w1' }, operation_id: 'mixed-1050-' + ++serial })
    .then(committed).then(result => result.folder.id);
  const folder = await makeFolder({ name: 'Projects', topic_ids: [filed.id] });
  const child = await makeFolder({ name: 'Reference', parent_id: folder });
  committed(await control({ method: 'folder', kind: 'folder.place',
    args: { mode: 'alias', dest: folder, topic_ids: [beta.id] },
    target: { workspace_id: 'w1' }, operation_id: 'mixed-1050-alias' }));
  const view = (who, parent = null) => control({ method: 'agent_view', actor: who, name: 'workspace_topics',
    args: { workspace_id: 'w1', order_scope: 'level', ...(parent ? { folder_id: parent } : { scope: 'root' }) } });
  const initialOther = (await view(agent)).order;
  assert.deepEqual(initialOther.entries, []);

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  const outcome = page.locator('#outline .ol-outcome[data-workspace-id=w1]');
  const root = outcome.locator('.ol-topic-list');
  const box = id => outcome.locator(`.ol-folder[data-folder-id="${id}"]`);
  const heading = id => box(id).locator(':scope > .ol-folder-name');
  const nested = box(folder).locator(':scope > .ol-folder-body .ol-folder-children').first();
  const link = (list, topic) => list.locator(`:scope > a[data-topic-id="${topic.id}"]`);
  const open = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    const disclosure = outcome.locator('.ol-disclosure');
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    await heading(folder).waitFor();
  };
  const expected = async (list, ids) => {
    await waitForRail(page, ({ list, ids }) => {
      const rows = [...document.querySelector(list).children].map(node => node.dataset.topicId ?? node.dataset.folderId);
      return JSON.stringify(rows.filter(id => ids.includes(id))) === JSON.stringify(ids);
    }, { list: list === root ? '#outline .ol-outcome[data-workspace-id=w1] .ol-topic-list'
      : `#outline .ol-folder[data-folder-id="${folder}"] > .ol-folder-body .ol-folder-children`, ids });
  };
  const command = async (kind, act) => {
    const reply = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === kind);
    await act();
    const response = await reply;
    const envelope = response.request().postDataJSON(), result = committed(await response.json());
    if (kind === 'outline.order_set') report.orders.push({ target: envelope.target, entries: result.entries, revision: result.order_revision });
    return [envelope, result];
  };
  const selectOrder = (entries, ids) => entries.filter(entry => ids.includes(entry.id)).map(entry => entry.id);
  await page.goto(`${origin}/?topic=${beta.id}`);
  await open();
  await expected(root, [folder, beta.id, alpha.id]);
  const mod = await page.evaluate(() => /Mac/.test(navigator.platform) ? 'Meta' : 'Control');
  await link(root, beta).focus();
  const [topicMove] = await command('outline.order_set', () => page.keyboard.press(mod + '+ArrowUp'));
  assert.deepEqual(topicMove.target, { workspace_id: 'w1', scope: 'root' });
  assert.equal(topicMove.args.entries.find(entry => entry.id === folder).kind, 'folder');
  await expected(root, [beta.id, folder, alpha.id]);
  assert.equal(await link(root, beta).evaluate(el => document.activeElement === el), true);
  await page.reload();
  await open();
  await expected(root, [beta.id, folder, alpha.id]);

  await heading(folder).focus();
  await command('outline.order_set', () => page.keyboard.press(mod + '+ArrowDown'));
  await expected(root, [beta.id, alpha.id, folder]);
  assert.equal(await heading(folder).evaluate(el => document.activeElement === el), true);
  const dragBetweenTopics = async (preview = false) => {
    const from = await heading(folder).boundingBox(), to = await link(root, alpha).boundingBox();
    assert(from && to);
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
    await page.mouse.move(to.x + to.width / 2, to.y + 2, { steps: 12 });
    await page.mouse.move(to.x + to.width / 2 + 1, to.y + 2);
    await page.locator('.ol-topic-drop-line').waitFor();
    if (preview) await page.screenshot({ path: out + '/folder-between-topics.png' });
    await command('outline.order_set', () => page.mouse.up());
  };
  await dragBetweenTopics(true);
  const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo' });
  await command('outline.order_set', () => undo.click());
  await expected(root, [beta.id, alpha.id, folder]);
  await dragBetweenTopics();
  await expected(root, [beta.id, folder, alpha.id]);
  assert.deepEqual(selectOrder((await view(actor)).order.entries, [alpha.id, beta.id, folder]), [beta.id, folder, alpha.id]);
  assert.deepEqual((await view(agent)).order, initialOther);

  await heading(folder).click();
  await expected(nested, [child, filed.id, beta.id]);
  await heading(child).focus();
  const [insideMove] = await command('outline.order_set', () => page.keyboard.press(mod + '+ArrowDown'));
  assert.deepEqual(insideMove.target, { workspace_id: 'w1', folder_id: folder });
  await expected(nested, [filed.id, child, beta.id]);
  await link(nested, beta).click({ button: 'right' });
  const [aliasMove] = await command('outline.order_set', () =>
    page.getByRole('menuitem', { name: 'Move up', exact: true }).click());
  assert.deepEqual(aliasMove.target, { workspace_id: 'w1', folder_id: folder });
  await expected(nested, [filed.id, beta.id, child]);
  await expected(root, [beta.id, folder, alpha.id]);

  let conflict;
  const raceCreationOrder = async route => {
    const request = route.request().postDataJSON();
    if (conflict || request?.kind !== 'outline.order_set' || request.target.folder_id !== folder) return route.continue();
    const entries = [row('topic', beta.id), row('topic', filed.id), row('folder', child)];
    const concurrent = await route.fetch({ postData: { ...request, operation_id: 'mixed-1050-concurrent-order', args: { entries } } });
    committed(await concurrent.json());
    const stale = await route.fetch();
    conflict = (await stale.json()).error?.code;
    await route.fulfill({ response: stale });
  };
  const row = (kind, id) => ({ kind, id });
  await page.route('**/api/command', raceCreationOrder);
  await heading(folder).click({ button: 'right' });
  const [, creation] = await command('folder.create', () =>
    page.getByRole('menuitem', { name: 'New folder inside', exact: true }).click());
  const created = creation.folder.id;
  await box(created).getByRole('textbox', { name: 'Folder name' }).waitFor();
  assert.equal(conflict, 'REVISION_CONFLICT');
  await page.unroute('**/api/command', raceCreationOrder);
  const inside = [created, beta.id, filed.id, child];
  await expected(nested, inside);
  assert.deepEqual(selectOrder((await view(actor, folder)).order.entries, inside), inside);
  await box(created).getByRole('textbox', { name: 'Folder name' }).press('Escape');
  await page.screenshot({ path: out + '/mixed-siblings.png' });
  await outcome.locator(':scope > .ol-row').hover();
  await page.locator('#ol-pencil-w1').click();
  const title = page.locator('#ol-new-topic-w1');
  await title.fill('New top-level topic');
  const [, started] = await command('opening.publish', () => title.press('Enter'));
  const top = [started.topic.id, beta.id, folder, alpha.id];
  await expected(root, top);
  assert.deepEqual(selectOrder((await view(actor)).order.entries, [beta.id, folder, alpha.id]), [beta.id, folder, alpha.id]);
  await page.waitForURL(url => url.searchParams.get('topic') === started.topic.id);
  await page.reload();
  await open();
  if (await heading(folder).getAttribute('aria-expanded') === 'false') await heading(folder).click();
  await expected(nested, inside);
  await expected(root, top);

  await outcome.locator(':scope > .ol-row').hover();
  await page.locator('#ol-pencil-w1').click();
  await title.fill('New topic saved beside another row');
  const [, background] = await command('opening.publish', () => link(root, beta).click());
  await page.waitForURL(url => url.searchParams.get('topic') === beta.id);
  await title.waitFor({ state: 'detached' });
  const withBackground = [background.topic.id, ...top];
  await expected(root, withBackground);
  await page.reload();
  await open();
  await expected(root, withBackground);
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2));
}
