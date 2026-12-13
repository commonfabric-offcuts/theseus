import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--research-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];

try {
  const { origin } = await control({ method: 'ready' });
  assert.equal((await control({ method: 'research_setup' })).status, 'committed');
  for (const [engine, width, word] of [['chromium', 1280, 'Tern migration'], ['webkit', 390, 'Otter habitat']]) {
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: 'dark',
        isMobile: width < 761, hasTouch: width < 761 });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const writes = [], reads = [], faults = [];
      page.on('pageerror', error => faults.push(error.message));
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/view') reads.push(request.postDataJSON().name);
        if (path === '/api/command' && request.postDataJSON().kind === 'knowledge.research') writes.push(request.postDataJSON());
      });
      const ready = () => page.locator('body[data-ready=true]').waitFor();
      const sheet = page.locator('#new-message-sheet');
      const pencil = async () => {
        await page.locator('#new-message').click();
        await sheet.getByRole('tab', { name: 'Search' }).click();
        return sheet.getByRole('combobox');
      };
      const row = (words, checking = false) => sheet.getByRole('option').filter({
        hasText: (checking ? 'Check Research' : 'Research') + ` “${words}”`,
      });
      const use = locator => width < 761 ? locator.tap() : locator.click();

      await page.goto(origin + '/?topic=t1');
      await ready();
      assert.equal(reads.some(name => /^(search|knowledge)/.test(name)), false);
      const baseline = await control({ method: 'agent_view', actor: 'researcher', name: 'deliveries', args: {} });
      await (await pencil()).fill(word);
      await use(row(word));
      await sheet.getByText('No permission for this workspace', { exact: true }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get('topic'), 't1');
      const before = await control({ method: 'agent_view', actor: 'researcher', name: 'deliveries', args: {} });
      assert.deepEqual(before.items, baseline.items);

      await page.goto(origin + '/?workspace=research-outcome');
      await ready();
      const query = await pencil();
      await query.fill(word);
      await row(word).getByText('Estuary project · Findings as facts and one Notebook page').waitFor();
      await row(word).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, `research-row-${width}.png`) });
      if (width > 761) {
        let dropped = false;
        await page.route('**/api/command', async route => {
          if (dropped || route.request().postDataJSON().kind !== 'knowledge.research') return route.continue();
          dropped = true;
          const recorded = await route.fetch();
          assert.equal((await recorded.json()).status, 'committed');
          await route.abort('failed');
        });
        await query.press('ArrowUp');
        await query.press('Enter');
        await row(word, true).waitFor();
        await page.reload();
        await ready();
        const newQuery = await pencil();
        await newQuery.fill('Different subject');
        await newQuery.press('Enter');
        await sheet.getByText('Nothing matches "Different subject".', { exact: true }).waitFor();
        assert.equal(writes.length, 2);
        await row(word, true).click();
      } else {
        await row(word).tap();
      }
      await page.waitForURL(url => url.searchParams.has('topic') && url.searchParams.get('topic') !== 't1');
      await ready();
      const url = new URL(page.url());
      const [started] = writes.slice(1);
      assert.equal(started.target.workspace_id, 'research-outcome');
      assert.equal(started.args.query, word);
      if (width > 761) assert.deepEqual(writes[2], started);
      else assert.equal(writes.length, 2);
      const { items } = await control({ method: 'agent_view', actor: 'researcher', name: 'deliveries', args: {} });
      const deliveries = items.filter(item => item.topic.id === url.searchParams.get('topic'));
      assert.equal(deliveries.length, 1, JSON.stringify(items));
      assert.equal(deliveries[0].message.body.split('\n')[0], word);
      const { topic } = await control({ method: 'agent_view', actor: 'researcher', name: 'topic',
        args: { topic_id: url.searchParams.get('topic') } });
      assert.equal(topic.title, 'Find out: ' + word);
      assert.equal(topic.workspace_id, 'research-outcome');
      await page.getByText(word, { exact: true }).filter({ visible: true }).first().waitFor();
      if (width > 761) {
        const dock = page.locator(`[data-open-dossier="${deliveries[0].message.id}"] .open-dossier-title`);
        await dock.filter({ hasText: word }).first().waitFor({ state: 'attached' });
      }
      await page.screenshot({ path: join(output, `find-out-${width}.png`) });
      await page.goto(origin + '/?workspace=research-outcome');
      await ready();
      const preview = page.locator(`.outcome-topic-card[data-topic-id="${topic.id}"] .outcome-topic-latest`);
      await preview.filter({ hasText: `You ${word}` }).waitFor();
      await pencil();
      assert.equal(await sheet.getByRole('option').filter({ hasText: /^(Check|Open) Research/ }).count(), 0);
      assert.deepEqual(faults, []);
      report.push({ engine, width, writes, topic: topic.id, usedSameOperationAfterReload: width > 761 });
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  const stopped = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ report, fixture: stopped, errors: errors() }, null, 2));
  assert.equal(stopped.code, 0, errors());
}
