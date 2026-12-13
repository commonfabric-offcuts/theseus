import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', scenario = 'combined'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const browsers = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, scenario, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), placements: [], errors: [] };
const ids = ['folder993-a', 'folder993-b', 'folder993-c'];
const [a, b, c] = ids;
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  for (const receipt of await control({ method: 'navigation_topics', topics: ids.map(id => ({ id, title: id })) })) committed(receipt);
  let serial = 0;
  const folder = (kind, args) => control({ method: 'folder', kind, args, target: { workspace_id: 'w1' },
    operation_id: 'folder993-' + ++serial }).then(committed);
  const dest = (await folder('folder.create', { name: 'Destination' })).folder.id;
  const alias = (await folder('folder.create', { name: 'Existing alias' })).folder.id;
  await folder('folder.place', { topic_ids: [a], dest: alias, mode: 'alias' });
  const places = async (wanted, home, aliases) => {
    const answer = await control({ method: 'agent_view', actor, name: 'workspace_topics', args: { workspace_id: 'w1', limit: 20 } });
    const item = answer.items.find(item => item.id === wanted);
    const placement = { id: wanted, home: item.home, aliases: item.aliases };
    report.placements.push(placement);
    assert.deepEqual(placement, { id: wanted, home, aliases });
  };

  browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page.setDefaultTimeout(6500);
  page.on('pageerror', error => report.errors.push(error.message));
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const outcome = page.locator('#outline .ol-outcome[data-workspace-id=w1]');
  const head = id => outcome.locator(`.ol-folder[data-folder-id="${id}"] > .ol-folder-name`);
  const open = async locator => { if (await locator.getAttribute('aria-expanded') === 'false') await locator.click(); };
  const rail = id => outcome.locator(`a.nav-item[data-topic-id="${id}"]`);
  const top = id => rail(id).and(outcome.locator('a.nav-item:not(.ol-folder a)'));
  const inside = (id, topic) => rail(topic).and(outcome.locator(`.ol-folder[data-folder-id="${id}"] a.nav-item`));
  const selected = locator => locator.and(outcome.locator('[aria-selected=true]'));
  const bar = page.getByRole('group', { name: 'Topic selection' });
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const count = async wanted => assert.equal(await bar.locator('strong').textContent(), `${wanted} selected`);
  const undo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
  const command = kind => page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON().kind === kind);
  const assertSelection = async () => {
    await top(b).click({ modifiers: [mod] });
    await count(2);
    for (const id of [a, b]) {
      const style = await selected(top(id)).evaluate(node => {
        const css = getComputedStyle(node);
        return { background: css.backgroundColor, hairline: css.boxShadow };
      });
      assert.equal(style.background, 'rgb(22, 75, 72)');
      assert.match(style.hairline, /inset/);
    }
    assert.equal(await top(a).getAttribute('aria-current'), 'page');
    await top(b).click({ modifiers: [mod] });
    await count(1);
    await selected(top(a)).waitFor();
    await top(a).click({ modifiers: [mod] });
    await bar.waitFor({ state: 'hidden' });
    await top(a).click({ modifiers: [mod] });
    await count(1);
    await page.keyboard.press('Escape');
    await top(c).click({ modifiers: ['Shift'] });
    await count(3);
    await page.keyboard.press('Escape');
    await bar.waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).searchParams.get('topic'), a);
  };
  const drag = async (from, to, kind = 'move') => {
    const start = await from.boundingBox();
    const x = start.x + start.width / 2, y = start.y + start.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 9, y, { steps: 3 });
    await page.locator('.ol-topic-drag-tag').waitFor();
    if (kind === 'alias') await page.keyboard.down('Alt');
    const end = await to.boundingBox();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 8 });
    await page.mouse.move(end.x + end.width / 2 + 1, end.y + end.height / 2);
    await to.and(outcome.locator('[data-folder-drop=inside]')).waitFor();
    const saved = command('folder.place');
    await page.mouse.up();
    if (kind === 'alias') await page.keyboard.up('Alt');
    const response = await saved;
    assert.equal(response.request().postDataJSON().args.mode, kind);
    return committed(await response.json());
  };
  const undoMove = async () => {
    const saved = command('folder.place_undo');
    await undo.click();
    committed(await (await saved).json());
  };
  const confirmMoved = async ids => {
    for (const id of ids) {
      assert.deepEqual(await inside(dest, id).getAttribute('data-folder-alias'), null);
      await top(id).waitFor({ state: 'detached' });
      await places(id, dest, id === a ? [alias] : []);
    }
    assert(await inside(alias, a).getAttribute('data-folder-alias') !== null);
  };
  await page.goto(origin + '/?topic=' + a);
  await ready();
  await open(outcome.locator('.ol-disclosure'));
  await open(head(dest));
  await open(head(alias));
  await inside(alias, a).waitFor();
  await top(a).waitFor();
  if (scenario !== 'move') await assertSelection();
  if (scenario !== 'selection') {
    const moved = scenario === 'move' ? [a] : [a, b];
    if (moved.length === 2) await top(b).click({ modifiers: [mod] });
    if (moved.length === 2) await page.screenshot({ path: out + '/selected.png' });
    assert.deepEqual((await drag(top(a), head(dest))).changes.map(change => change.topic_id).sort(), moved);
    await confirmMoved(moved);
    await page.screenshot({ path: out + '/moved.png' });
    await undoMove();
    for (const id of moved) {
      await top(id).waitFor();
      assert.equal(await top(id).count(), 1);
      await inside(dest, id).waitFor({ state: 'detached' });
      await places(id, null, id === a ? [alias] : []);
    }
    await drag(top(a), head(dest), 'alias');
    await inside(dest, a).waitFor();
    assert(await inside(dest, a).getAttribute('data-folder-alias') !== null);
    await top(a).waitFor();
    await places(a, null, [alias, dest].sort());
    await undoMove();
    await inside(dest, a).waitFor({ state: 'detached' });
    await drag(top(a), head(dest));
    await confirmMoved([a]);
    await page.reload();
    await ready();
    await open(outcome.locator('.ol-disclosure'));
    await open(head(dest));
    await open(head(alias));
    await confirmMoved([a]);
    await page.goto(origin + '/?workspace=w1');
    await ready();
    await open(outcome.locator('.ol-disclosure'));
    await open(head(dest));
    await open(head(alias));
    await confirmMoved([a]);
    await page.locator(`.outcome-topic-card[data-topic-id="${b}"]`).waitFor();
    assert.equal(await page.locator(`.outcome-topic-card[data-topic-id="${a}"]`).count(), 0);
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const { code } = await exit;
  await writeFile(out + '/report.json', JSON.stringify(report, null, 2) + '\n');
  assert.equal(code, 0, errors());
}
