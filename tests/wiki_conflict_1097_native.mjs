import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, scenario] = process.argv.slice(2);
assert.ok(['keeps', 'keeper'].includes(scenario));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-proposed-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = {
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  scenario, engine, pageErrors: [], attempts: [],
};
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  const notebook = 'wiki-conflict-notebook';
  const note = await control({ method: 'agent_page', operation_id: notebook, item_id: notebook, topic_id: 't1',
    title: 'Travel notes', body: 'Planning\nThe earlier trip took a train.' });
  assert.equal(note.status, 'committed');
  const { wiki, keeper } = await control({ method: 'wiki_proposed_setup', notebook });
  const settings = () => control({ method: 'agent_view', actor, name: 'knowledge_wiki', args: { wiki_id: wiki } });
  const initial = await settings();
  const keeperName = initial.wiki.keeper_name;
  assert.ok(keeperName);

  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  const panel = page.locator('#topic-knowledge');
  await panel.getByRole('button', { name: 'Rivera household', exact: true }).click();
  const picker = panel.locator('.wiki-keeper').getByRole('button', { name: 'Kept by ' + keeperName });
  const noKeeper = page.getByRole('menu', { name: 'Choose Wiki keeper' })
    .getByRole('menuitemcheckbox', { name: 'No one' });

  const updateWith = (request, field) => request.url().endsWith('/api/command') &&
    request.method() === 'POST' && request.postDataJSON().kind === 'wiki.update' &&
    Object.hasOwn(request.postDataJSON().args, field);

  async function update(field, gesture) {
    const response = page.waitForResponse(response => updateWith(response.request(), field));
    await gesture();
    const received = await response;
    const result = await received.json();
    report.attempts.push({ field, request: received.request().postDataJSON(), status: result.status,
      code: result.error?.code });
    assert.equal(result.recorded, true);
    return result;
  }

  async function chooseNoKeeper() {
    await picker.click();
    await noKeeper.click();
  }

  if (scenario === 'keeps') {
    const keeps = panel.locator('.wiki-keeps');
    const input = keeps.getByRole('textbox', { name: 'What this Wiki keeps' });
    const save = keeps.getByRole('button', { name: 'Save', exact: true });
    const draft = 'Winter travel notes and maintenance records';
    await keeps.getByRole('button', { name: 'Edit Keeps' }).click();
    await input.fill(draft);
    assert.equal((await update('keeper_id', chooseNoKeeper)).status, 'committed');
    assert.equal((await settings()).wiki.keeper_id, null);

    const refused = await update('keeps', () => save.click());
    assert.equal(refused.error?.code, 'REVISION_CONFLICT');
    const status = keeps.getByRole('status').filter({ hasText: /changed/ });
    await status.waitFor();
    assert.equal(await status.textContent(), 'The wiki changed while you were editing. Your words are still here; press Save again.');
    assert.equal(await input.inputValue(), draft);
    assert.equal(await input.evaluate(field => field.readOnly), false);
    assert.equal((await settings()).wiki.keeps, initial.wiki.keeps);

    const saved = await update('keeps', () => save.click());
    assert.equal(saved.status, 'committed');
    await input.waitFor({ state: 'detached' });
    assert.equal((await settings()).wiki.keeps, draft);
  } else {
    let moveRevision = true;
    await page.route('**/api/command', async route => {
      if (moveRevision && updateWith(route.request(), 'keeper_id')) {
        moveRevision = false;
        const changed = await control({ method: 'wiki_proposed_refresh', wiki, run: 1097 });
        assert.equal(changed.status, 'committed');
      }
      await route.continue();
    });

    const refused = await update('keeper_id', chooseNoKeeper);
    assert.equal(refused.error?.code, 'REVISION_CONFLICT');
    const status = panel.locator('.wiki-keeper-status').filter({ hasText: /changed/ });
    await status.waitFor();
    assert.equal(await status.textContent(), 'The wiki changed. Choose again.');
    assert.equal((await settings()).wiki.keeper_id, keeper);

    assert.equal((await update('keeper_id', chooseNoKeeper)).status, 'committed');
    await panel.locator('.wiki-keeper').getByRole('button', { name: /No one keeps/ }).waitFor();
    assert.equal((await settings()).wiki.keeper_id, null);
  }

  const [first, second] = report.attempts.slice(-2).map(attempt => attempt.request);
  assert.notEqual(second.operation_id, first.operation_id);
  assert.ok(second.expected.topic_revision > first.expected.topic_revision);
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  if (result.code !== 0) throw Error(errors());
}
