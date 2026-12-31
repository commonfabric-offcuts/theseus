import { modulePattern } from './served_modules.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
const endpoint = (request, path) => new URL(request.url()).pathname === path;
const view = request => endpoint(request, '/api/view') ? request.postDataJSON() : null;
const command = request => endpoint(request, '/api/command') ? request.postDataJSON() : null;
const agentPath = modulePattern('team-agent-cards.js');
const agentModule = request => agentPath.test(new URL(request.url()).pathname);
let browser, failure;

try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const save of ['return', 'outside click']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(12000);
    const trace = { save, saves: [], publishes: [], pageErrors: [] };
    report.cases.push(trace);
    const firstTitle = 'First topic before Agents load for ' + save;
    const prefix = 'Second topic with a lon';
    const suffix = 'g title saved by ' + save;
    const fullTitle = prefix + suffix;
    const holdOpening = Promise.withResolvers();
    const holdAgents = Promise.withResolvers();
    let firstId;
    try {
      page.on('pageerror', error => trace.pageErrors.push(error.message));
      page.on('request', request => {
        const write = command(request);
        if (write?.kind === 'opening.save') {
          trace.saves.push(write.args.title);
          if (write.args.title === firstTitle) firstId = write.args.topic_id;
        }
        if (write?.kind === 'opening.publish') trace.publishes.push(write.target.opening_id);
      });
      const initialRead = request => {
        const read = view(request);
        return firstId && ['topic', 'topic_opening'].includes(read?.name) && read.args.topic_id === firstId;
      };
      await page.route('**/api/view', async route => {
        if (initialRead(route.request())) {
          await holdOpening.promise;
          await delay(250);
        }
        await route.continue();
      });
      await page.route(agentPath, async route => {
        await holdAgents.promise;
        await route.continue();
      });

      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const pencil = page.locator('#ol-pencil-w1');
      const box = page.locator('#ol-new-topic-w1');
      await pencil.click();
      await box.fill(firstTitle);
      const openingRequested = page.waitForRequest(initialRead);
      openingRequested.catch(() => {});
      await box.press('Enter', { noWaitAfter: true });
      await openingRequested;

      await pencil.click();
      await box.pressSequentially(prefix);
      assert.deepEqual(trace.saves, [firstTitle]);
      assert.equal(trace.publishes.length, 1);

      const agentsRequested = page.waitForRequest(agentModule);
      agentsRequested.catch(() => {});
      holdOpening.resolve();
      await agentsRequested;
      assert.equal(await box.evaluate(node => node === document.activeElement), true,
        'the second title owns focus when Agents starts loading');
      trace.beforeAgents = await box.inputValue();
      assert.equal(trace.beforeAgents, prefix);

      await delay(250);
      holdAgents.resolve();
      const agentsHeading = page.getByRole('heading', { name: 'Agents and people', exact: true });
      await agentsHeading.waitFor();
      trace.afterAgents = await page.evaluate(() => ({
        focus: document.activeElement?.id,
        title: document.getElementById('ol-new-topic-w1')?.value ?? null,
      }));
      assert.deepEqual(trace.afterAgents, { focus: 'ol-new-topic-w1', title: prefix },
        'Agents finishing must leave the second title and its focus intact');
      await page.keyboard.type(suffix);
      assert.equal(await box.inputValue(), fullTitle);
      assert.deepEqual(trace.saves, [firstTitle], 'typing in the focused box sends no save');
      assert.equal(trace.publishes.length, 1, 'Agents and typing publish no second topic');

      const beforeSave = page.url();
      const saved = page.waitForResponse(response => command(response.request())?.kind === 'opening.publish');
      saved.catch(() => {});
      if (save === 'return') await box.press('Enter', { noWaitAfter: true });
      else await agentsHeading.click();
      const receipt = await (await saved).json();
      assert.equal(receipt.status, 'committed');
      assert.deepEqual(trace.saves, [firstTitle, fullTitle]);
      assert.equal(trace.publishes.length, 2);
      const { topic } = await control({ method: 'agent_view', actor, name: 'topic',
        args: { topic_id: receipt.result.topic.id } });
      assert.equal(topic.title, fullTitle);
      if (save === 'outside click') assert.equal(page.url(), beforeSave);
      trace.savedTitle = topic.title;
      assert.deepEqual(trace.pageErrors, []);
    } finally {
      holdOpening.resolve();
      holdAgents.resolve();
      await page.close();
    }
  }
} catch (error) {
  failure = error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  report.failure = failure?.stack ?? null;
  await writeFile(output + '/report.json', JSON.stringify(report, null, 2) + '\n');
  assert.equal(status.code, 0, errors());
}
if (failure) throw failure;
