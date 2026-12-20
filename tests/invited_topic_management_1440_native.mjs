import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE));
const engine = process.env.AIM_ENGINE ?? 'chromium', output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--other-person', '--as-actor', 'fixture-notebook-agent']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [], faults = [];
let browser, page, failure;
try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  const helper = 'fixture-writing-agent', member = 'fixture-other-person';
  const topic = () => control({ method: 'agent_view', actor, name: 'topic', args: { topic_id: 't1' } });
  assert.equal((await control({ method: 'outcome_change', workspace_id: 'w1', sender: actor, member: agent,
    present: true, operation_id: 'invite-agent-1440' })).status, 'committed');
  assert.equal((await control({ method: 'topic_participation', topic_id: 't1', member: helper, present: true,
    operation_id: 'attach-helper-1440' })).status, 'committed');
  const invitee = await control({ method: 'second_reader', workspace_id: 'w1', actor_id: member });
  assert(!(await topic()).participants.some(p => p.actor_id === member));
  assert.equal((await control({ method: 'navigation_topics', topics: [{ id: 'second-1440', title: 'Field notes' }] }))[0].status, 'committed');
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const [role, address] of [['agent', origin], ['person', invitee.origin]]) {
    const manages = role === 'person';
    page = await browser.newPage({ viewport: { width: 1380, height: 930 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6500);
    page.on('pageerror', error => faults.push(error.message));
    const saved = async (kind, action) => {
      const receipt = page.waitForResponse(res => new URL(res.url()).pathname === '/api/command' &&
        res.request().postDataJSON().kind === kind);
      const [response] = await Promise.all([receipt, action()]);
      const result = await response.json();
      assert.equal(result.status, 'committed', JSON.stringify(result.error));
    };
    const choice = name => page.getByRole('menuitem', { name, exact: true });
    const closeMenu = async () => {
      await page.keyboard.press('Escape');
      await page.getByRole('menu').waitFor({ state: 'hidden' });
    };
    const topicMenu = async () => {
      await page.locator('#topic-menu').click();
      await choice('Topic settings…').waitFor();
      await page.locator('.menu-check').waitFor({ state: 'hidden' });
    };
    const rename = async (input, title) => {
      await input.fill(title);
      await saved('topic.update', () => input.press('Enter'));
      await input.waitFor({ state: 'hidden' });
      assert.equal((await topic()).topic.title, title);
    };
    await page.goto(address + '/?topic=second-1440');
    await page.locator('body[data-ready=true]').waitFor();
    const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
    const disclosure = outcome.locator(':scope > .ol-row > .ol-disclosure');
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
    await outcome.locator('a.ol-name[data-workspace-id="w1"]').click({ button: 'right' });
    await page.getByRole('menu', { name: 'This outcome' }).waitFor();
    for (const label of ['Rename…', 'Archive…', 'Complete…']) assert.equal(await choice(label).count(), 0);
    await closeMenu();
    results.push(role + ' has no outcome management actions');
    const rail = page.locator('#outline a.nav-item[data-topic-id="t1"]').first();
    const railInput = page.getByRole('textbox', { name: 'Topic name', exact: true });
    await rail.locator('.topic-rail-title').dblclick();
    await page.waitForURL(url => url.searchParams.get('topic') === 't1');
    await page.locator('body[data-ready=true] #topic-title').filter({ hasText: 'Read here' }).waitFor();
    if (manages) await rename(railInput, 'First field log');
    else assert.equal(await railInput.count(), 0);
    const pencil = page.locator('#topic-title-rename'), title = page.locator('#topic-title');
    await title.hover();
    assert.equal(await pencil.isVisible(), manages);
    results.push(role + ' rail and header pencil');
    await topicMenu();
    for (const label of ['Rename', 'Archive']) assert.equal(await choice(label).count(), Number(manages), role + ' ' + label);
    const settings = page.locator('#topic-settings');
    await choice('Topic settings…').click();
    await settings.waitFor();
    for (const label of ['Rename', 'Archive']) {
      assert.equal(await settings.getByRole('button', { name: label, exact: true }).count(), Number(manages));
    }
    await page.locator('#settings-close').click();
    if (manages) {
      await title.hover();
      await pencil.click();
      await rename(page.locator('#topic-title-edit #topic-rename'), 'Second field log');
      await topicMenu();
      await choice('Rename').click();
      await rename(settings.locator('#topic-rename'), 'Final field log');
      await page.locator('#settings-close').click();
      await page.waitForLoadState('networkidle');
      await page.reload();
      await page.locator('body[data-ready=true] #topic-title').filter({ hasText: 'Final field log' }).waitFor();
    }
    results.push(role + ' menu and settings');
    const pill = page.locator('.topic-header-roster button[data-topic-agent="' + helper + '"]:not(.topic-header-measure *)').first();
    await page.locator('.topic-header-roster').waitFor();
    if (!await pill.isVisible()) await page.locator('.topic-header-roster .topic-header-more').click();
    await pill.click({ button: 'right' });
    await page.getByRole('menu', { name: 'People pill actions' }).waitFor();
    const remove = choice('Remove from topic');
    assert.equal(await remove.count(), Number(manages));
    if (!manages) await closeMenu();
    else {
      await saved('participation.set', () => remove.click());
      assert(!(await topic()).participants.some(p => p.actor_id === helper));
      await saved('participation.set', () => page.locator('.topic-participation-undo').getByRole('button', { name: 'Undo' }).click());
      assert((await topic()).participants.some(p => p.actor_id === helper));
      await topicMenu();
      await saved('topic.update', () => choice('Archive').click());
      assert.equal((await topic()).topic.archived, true);
    }
    results.push(role + ' participation and archive');
    await page.waitForLoadState('networkidle');
    assert.deepEqual(faults, []);
    await page.close();
  }
} catch (error) {
  failure = error;
  if (page && !page.isClosed()) await page.screenshot({ path: output + '/failure.png' }).catch(() => {});
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(output + '/report.json', JSON.stringify({ engine, results, faults, failure: failure?.stack ?? null,
    ended, fixtureErrors: errors() }, null, 2));
  assert.deepEqual(ended, { code: 0, signal: null });
  assert.equal(errors(), '');
}
if (failure) throw failure;
console.log(JSON.stringify({ engine, results }));
