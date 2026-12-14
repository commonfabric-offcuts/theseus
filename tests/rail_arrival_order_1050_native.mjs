import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const [out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', out + '/teardown.jsonl']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), levels: [], pageErrors: [] };
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser, page;
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  const workspace = 'mixed-arrivals';
  for (const receipt of await control({ method: 'navigation_workspaces',
    workspaces: [{ id: workspace, title: 'Mixed arrivals' }] })) committed(receipt);
  committed(await control({ method: 'outcome_change', sender: actor, workspace_id: workspace,
    member: agent, present: true, operation_id: 'mixed-arrivals-member' }));
  const createTopic = async (id, title, sender) => {
    for (const receipt of await control({ method: 'navigation_topics',
      topics: [{ id, title, sender, workspace_id: workspace }] })) committed(receipt);
  };
  const createFolder = (args, operation_id) => control({ method: 'folder', kind: 'folder.create', args,
    target: { workspace_id: workspace }, operation_id }).then(committed).then(result => result.folder.id);
  const rootTopic = 'mixed-arrivals-root', folderTopic = 'mixed-arrivals-filed';
  await createTopic(rootTopic, 'Existing top-level topic', actor);
  await createTopic(folderTopic, 'Existing filed topic', actor);
  const parent = await createFolder({ name: 'Projects', topic_ids: [folderTopic] }, 'mixed-arrivals-parent');
  const child = await createFolder({ name: 'Reference', parent_id: parent }, 'mixed-arrivals-child');

  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  const outline = `#outline .ol-outcome[data-workspace-id="${workspace}"]`;
  const root = `${outline} .ol-topic-list`;
  const box = id => `${outline} .ol-folder[data-folder-id="${id}"]`;
  const nested = `${box(parent)} > .ol-folder-body > .ol-folder-topics > .ol-folder-children`;
  const heading = id => page.locator(`${box(id)} > .ol-folder-name`);
  const topic = (list, id) => page.locator(`${list} > a[data-topic-id="${id}"]`);
  const open = async () => {
    await page.locator('body[data-ready=true]').waitFor();
    const disclosure = page.locator(`${outline} .ol-disclosure`);
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    await heading(parent).waitFor();
    if (await heading(parent).getAttribute('aria-expanded') === 'false') await heading(parent).click();
  };
  const expectOrder = async (list, ids) => page.waitForFunction(({ list, ids }) => {
    const children = document.querySelector(list)?.children ?? [];
    const order = [...children].map(node => node.dataset.folderId ?? node.dataset.topicId);
    return JSON.stringify(order.filter(id => ids.includes(id))) === JSON.stringify(ids);
  }, { list, ids });
  const expectFirst = async (list, id) => page.waitForFunction(({ list, id }) => {
    const rows = [...(document.querySelector(list)?.children ?? [])];
    return rows.find(node => node.matches('.ol-folder, a[data-topic-id]'))?.dataset.topicId === id;
  }, { list, id });
  const levelOrder = parentId => control({ method: 'agent_view', actor, name: 'workspace_topics',
    args: { workspace_id: workspace, order_scope: 'level', ...(parentId ? { folder_id: parentId } : { scope: 'root' }) } })
    .then(answer => answer.order);
  const moveDown = async locator => {
    const receipt = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'outline.order_set');
    await locator.focus();
    await page.keyboard.press(mod + '+ArrowDown');
    committed(await (await receipt).json());
  };
  await page.goto(`${origin}/?topic=${rootTopic}`);
  await open();
  const mod = await page.evaluate(() => /Mac/.test(navigator.platform) ? 'Meta' : 'Control');
  await expectOrder(root, [parent, rootTopic]);
  await expectOrder(nested, [child, folderTopic]);
  await moveDown(heading(parent));
  await moveDown(heading(child));
  await expectOrder(root, [rootTopic, parent]);
  await expectOrder(nested, [folderTopic, child]);
  await page.mouse.move(950, 240);

  for (const [list, folderId, earlier, last] of [[root, null, rootTopic, parent], [nested, parent, folderTopic, child]]) {
    const newcomer = folderId ? 'mixed-arrivals-new-filed' : 'mixed-arrivals-new-root';
    const beforeArrival = await levelOrder(folderId);
    await createTopic(newcomer, 'Topic from another member', agent);
    if (folderId) {
      committed(await control({ method: 'folder', kind: 'folder.place', target: { workspace_id: workspace },
        args: { mode: 'move', dest: folderId, topic_ids: [newcomer] }, operation_id: 'mixed-arrivals-file-new-topic' }));
    }
    await expectFirst(list, newcomer);
    await expectOrder(list, [newcomer, earlier, last]);
    assert.deepEqual(await levelOrder(folderId), beforeArrival, 'arrival leaves personal order unchanged');
    await page.reload();
    await open();
    await expectFirst(list, newcomer);
    await expectOrder(list, [newcomer, earlier, last]);
    await page.screenshot({ path: out + (folderId ? '/folder-arrival.png' : '/outcome-arrival.png') });
    await moveDown(topic(list, newcomer));
    await expectOrder(list, [earlier, newcomer, last]);
    await page.reload();
    await open();
    await expectOrder(list, [earlier, newcomer, last]);
    report.levels.push(folderId ? 'folder' : 'outcome');
  }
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
