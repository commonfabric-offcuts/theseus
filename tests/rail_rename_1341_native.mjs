import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE));
const engine = process.env.AIM_ENGINE ?? 'chromium', output = process.argv[2];
const regression = process.argv.includes('--regression');
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser, failure;
const results = [];
try {
  const { actor, origin } = await control({ method: 'ready' });
  const truth = id => control({ method: 'agent_view', actor, name: 'topic', args: { topic_id: id } }).then(({ topic }) => topic);
  const topics = [{ id: 'rename-1341', title: 'Field recordings' }, { id: 'adjacent-1341', title: 'Reading log' }];
  assert((await control({ method: 'navigation_topics', topics })).every(each => each.status === 'committed'));
  const [owned, organized, other] = await Promise.all([
    control({ method: 'own_topic', operation_id: '1341-own', title: 'A topic I created' }),
    control({ method: 'agent_topic', operation_id: '1341-organized', coordinator: true, title: 'A topic I organize', body: 'A first note.' }),
    control({ method: 'agent_topic', operation_id: '1341-other', team: true, title: 'A topic I can read', body: 'A first note.' }),
  ]);
  const made = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
    args: { name: 'Recordings', topic_ids: [topics[1].id] }, operation_id: '1341-folder' });
  assert.equal(made.status, 'committed');
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1300, height: 960 } });
  page.setDefaultTimeout(7500);
  const faults = [], writes = [], openings = [];
  page.on('pageerror', error => faults.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/command') {
      const act = request.postDataJSON();
      if (act.kind === 'topic.update' && act.args.title || act.kind === 'folder.rename') writes.push(act);
    } else if (path === '/api/view') {
      const query = request.postDataJSON();
      if (query.name === 'topic_opening') openings.push(query.args.topic_id);
    }
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const outcome = id => page.locator(`#outline .ol-outcome[data-workspace-id="${id}"]`);
  const ensureOpen = async id => {
    const disclosure = outcome(id).locator(':scope > .ol-row > .ol-disclosure');
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  };
  await ensureOpen('w1');
  const row = id => page.locator(`#outline a.nav-item[data-topic-id="${id}"]`).first();
  const name = id => row(id).locator('.topic-rail-title');
  const topic = topics[0].id, original = topics[0].title;
  const folder = outcome('w1').locator(`[data-folder-id="${made.result.folder.id}"] > .ol-folder-name`);
  const folderName = folder.locator('.ol-folder-title');
  const topicInput = page.getByRole('textbox', { name: 'Topic name', exact: true });
  const folderInput = page.getByRole('textbox', { name: 'Folder name', exact: true });
  await name(topic).waitFor();
  await folderName.waitFor();
  if (regression) {
    await name(topic).dblclick();
    await topicInput.waitFor({ timeout: 1200 });
  } else {
    await name(topic).dblclick();
    await page.waitForURL(url => url.searchParams.get('topic') === topic);
    await page.locator('body[data-ready=true] #topic-title').filter({ hasText: original }).waitFor();
    await topicInput.waitFor();
    await topicInput.press('Escape');
    await topicInput.waitFor({ state: 'detached' });
    results.push('Double-click opens the topic and opens its retained row editor');
    const rect = item => item.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    });
    for (const density of ['compact', 'regular', 'roomy']) {
      await page.evaluate(density => {
        document.documentElement.toggleAttribute('data-rail-roomy', density === 'roomy');
        document.documentElement.toggleAttribute('data-rail-regular', density === 'regular');
      }, density);
      for (const [trigger, input] of [[name(topic), topicInput], [folderName, folderInput]]) {
        const before = [await rect(row(topic)), await rect(folder)];
        const location = page.url(), nav = openings.length, expanded = await folder.getAttribute('aria-expanded');
        await trigger.dblclick({ delay: 30 });
        await input.waitFor();
        assert.equal(page.url(), location);
        assert.equal(openings.length, nav);
        assert.equal(await folder.getAttribute('aria-expanded'), expanded);
        assert.deepEqual([await rect(row(topic)), await rect(folder)], before);
        assert.equal(await input.evaluate(el => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length), true);
        await page.screenshot({ path: `${output}/${density}-${input === topicInput ? 'topic' : 'folder'}.png` });
        await input.fill('An unsaved name');
        await input.press('Escape');
        await input.waitFor({ state: 'detached' });
        assert.deepEqual([await rect(row(topic)), await rect(folder)], before);
      }
      results.push(`${density} bounds, focus and cancel`);
    }
    assert.equal(writes.length, 0);
    await name('t1').click();
    await page.waitForURL(url => url.searchParams.get('topic') === 't1');
    await page.locator('body[data-ready=true] #topic-title').filter({ hasText: 'Read here' }).waitFor();
    await name(topic).click();
    await page.waitForURL(url => url.searchParams.get('topic') === topic);
    await page.locator('body[data-ready=true] #topic-title').filter({ hasText: original }).waitFor();
    await name(topic).dblclick();
    await topicInput.fill('New recordings');
    await topicInput.press('Enter');
    await topicInput.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.getElementById('topic-title').textContent.trim() === 'New recordings');
    assert.equal(await name(topic).textContent(), 'New recordings');
    assert.equal(writes.at(-1).expected.topic_fields.title, original);
    assert.equal((await truth(topic)).title, 'New recordings');

    await name(topic).dblclick();
    await topicInput.fill('Outside-save recordings');
    await page.locator('#topic-title').click();
    await topicInput.waitFor({ state: 'detached' });
    assert.equal((await truth(topic)).title, 'Outside-save recordings');

    await name(topic).dblclick();
    await topicInput.fill('My kept title');
    const otherSave = await control({ method: 'topic_state', topic_id: topic, args: { title: 'A newer title' }, operation_id: 'competing-1341' });
    assert.equal(otherSave.status, 'committed');
    await topicInput.press('Enter');
    await page.getByText('The topic is now named “A newer title”. Your text is still here. Press Return to save it.').waitFor();
    assert.equal(await topicInput.inputValue(), 'My kept title');
    assert.equal((await truth(topic)).title, 'A newer title');
    await topicInput.press('Enter');
    await topicInput.waitFor({ state: 'detached' });
    assert.equal((await truth(topic)).title, 'My kept title');
    results.push('Single click, Return, outside click, immediate title and conflict retry');

    await folderName.click();
    await page.waitForFunction(id => document.querySelector(`[data-folder-id="${id}"] > .ol-folder-name`).getAttribute('aria-expanded') === 'true', made.result.folder.id);
    await folderName.dblclick();
    await folderInput.fill('Renamed folder');
    await folderInput.press('Enter');
    await folderInput.waitFor({ state: 'detached' });
    assert.equal(await folder.getAttribute('aria-expanded'), 'true');
    assert.equal(await folderName.textContent(), 'Renamed folder');
    results.push('Standalone folder toggle then open-folder rename');

    for (const allowed of [owned, organized]) {
      await ensureOpen(allowed.workspace_id);
      await name(allowed.topic_id).dblclick();
      await topicInput.waitFor();
      await topicInput.fill(' ');
      await topicInput.press('Enter');
      await topicInput.waitFor({ state: 'detached' });
      await page.waitForURL(url => url.searchParams.get('topic') === allowed.topic_id);
      await page.locator('body[data-ready=true] #topic-title').filter({ hasText: (await truth(allowed.topic_id)).title }).waitFor();
    }
    await ensureOpen(other.workspace_id);
    await name(other.topic_id).dblclick();
    await page.waitForURL(url => url.searchParams.get('topic') === other.topic_id);
    assert.equal(await topicInput.count(), 0);
    await outcome('w1').locator(':scope > .ol-row > .ol-conversation-control').dblclick();
    assert.equal(await topicInput.count(), 0);
    assert.deepEqual(faults, []);
    results.push('Creator, coordinator, forbidden topic and Conversation');
  }
} catch (error) {
  failure = error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(`${output}/report.json`, JSON.stringify({ engine, regression, results, failure: failure?.stack ?? null, ended, fixtureErrors: errors() }, null, 2));
  assert.deepEqual(ended, { code: 0, signal: null });
  assert.equal(errors(), '');
}
if (failure) throw failure;
console.log(JSON.stringify({ engine, results }));
