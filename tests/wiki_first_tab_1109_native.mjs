import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', mode = 'standard'] = process.argv.slice(2);
const minimal = mode === 'minimal';
const sparse = mode === 'sparse';
const interaction = mode === 'interaction';
const configuredFirst = mode === 'configured' || mode === 'line-only';
const measureAtTop = mode === 'top';
const liveChange = mode === 'live-layout' || mode === 'refresh-refusal';
await mkdir(output, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-first-tab-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
const report = { engine, checks: [], pageErrors: [] };
try {
  const { origin } = await control({ method: 'ready' });
  const seed = await control({ method: 'wiki_first_tab_setup', mode: measureAtTop || liveChange ? 'standard' : mode });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const looks = liveChange ? [['black', Number(process.env.AIM_WIDTH ?? 1280)]] : sparse ? [['black', 1280], ['paper', 390]] : mode === 'extended' || configuredFirst ? [['black', 390]] : interaction ? [['black', 1280]] : minimal ? [['black', 1280], ['paper', 390]] :
    [['black', 1280], ['black', 390], ['paper', 1280], ['paper', 320]];
  for (const [look, width] of looks) {
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    try {
      const context = await browser.newContext({
        viewport: { width, height: width === 1280 ? 800 : 844 },
        colorScheme: look === 'black' ? 'dark' : 'light',
        reducedMotion: 'reduce', hasTouch: width < 500,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const calls = [];
      const errorsBefore = report.pageErrors.length;
      page.on('pageerror', error => report.pageErrors.push(error.message));
      await page.route('**/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (name === 'knowledge_page_view' && args.preview) {
          assert.equal(args.limit, ['Recent depths', 'Depth history'].includes(args.section) ? 100 : 6);
          calls.push(args.section);
          await wait;
        }
        await route.continue();
      });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.deepEqual(calls, []);
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      await page.getByRole('button', { name: 'Harbor records', exact: true }).click();
      assert.deepEqual(calls, []);
      const frame = page.locator('.wiki-page-frame');
      if (width < 500) await frame.getByRole('button', { name: /^Contents/ }).click();
      await frame.getByRole('link', { name: new RegExp('^' + seed.title) }).click();
      if (configuredFirst) {
        await frame.locator('.wiki-timeline').waitFor();
        assert.deepEqual(calls, []);
        assert.equal(await frame.locator('.wiki-first-tab-previews').count(), 0);
        if (mode === 'line-only') assert.equal(await frame.getByRole('tab', { name: 'About', exact: true }).count(), 0);
        report.checks.push({ mode, width, previewCalls: calls });
        assert.equal(await frame.getByRole('tab', { name: 'Milestones', exact: true }).getAttribute('aria-selected'), 'true');
        await context.close();
        continue;
      }
      const firstSentence = frame.locator('.wiki-section-prose .wiki-prose-sentence').first();
      if (!minimal) {
        await firstSentence.waitFor();
        const question = frame.locator('[data-wiki-open-question]').filter({ hasText: 'When do the east gates open?' });
        if (mode !== 'extended') await question.waitFor();
        const docs = frame.getByRole('region', { name: 'Documents' });
        await docs.getByRole('button', { name: 'East Harbor permit.pdf', exact: true }).waitFor();
        if (mode !== 'extended') {
          const [sentenceBox, questionBox, docsBox] = await Promise.all([
            firstSentence.boundingBox(), question.boundingBox(), docs.boundingBox(),
          ]);
          assert.ok(sentenceBox.y < questionBox.y && questionBox.y < docsBox.y);
        }
      }
      await frame.getByRole('link', { name: 'Milestones', exact: true }).waitFor();
      await frame.getByRole('link', { name: 'Records we need', exact: true }).waitFor();
      await frame.locator('.wiki-first-tab-preview-body[aria-busy]:visible').first().waitFor();
      if (mode === 'extended') {
        await frame.getByRole('button', { name: 'More facts', exact: true }).click();
        await frame.locator('[data-wiki-open-question]').waitFor();
      }
      if (sparse) {
        const heading = frame.getByRole('link', { name: 'Records we need', exact: true });
        const count = frame.getByRole('link', { name: '1 open question ›', exact: true });
        await count.waitFor();
        assert.equal(await frame.getByRole('link', { name: 'Future work', exact: true }).count(), 0);
        const before = await heading.evaluate(element => element.getBoundingClientRect().top);
        release();
        const fact = frame.locator('.wiki-first-tab-preview').getByRole('button', { name: 'One dated event' });
        await fact.waitFor();
        await frame.locator('.wiki-first-tab-preview .wiki-table-view').waitFor();
        const after = await heading.evaluate(element => element.getBoundingClientRect().top);
        assert.ok(Math.abs(after - before) <= 2, JSON.stringify({ width, before, after }));
        assert.deepEqual(calls, ['Milestones', 'Short work log', 'Records we need']);
        const short = frame.locator('.wiki-first-tab-preview').filter({ has: page.getByRole('link', {
          name: 'Short work log', exact: true,
        }) });
        assert.ok((await short.boundingBox()).height < 210);
        const compactTable = frame.locator('.wiki-first-tab-preview').filter({ has: page.getByRole('link', {
          name: 'Records we need', exact: true,
        }) });
        assert.ok((await compactTable.boundingBox()).height < 240);
        report.checks.push({ mode, width, previewCalls: calls, before, after });
        await context.close();
        continue;
      }
      const position = () => firstSentence.evaluate(element => element.getBoundingClientRect().top);
      const nextHeading = frame.getByRole('link', { name: 'Records we need', exact: true });
      const headingPosition = () => nextHeading.evaluate(element => element.getBoundingClientRect().top);
      if (!measureAtTop) await firstSentence.evaluate(element => element.scrollIntoView({ block: 'center' }));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const before = measureAtTop ? await headingPosition() : await position();
      if (measureAtTop) assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
      release();
      const dates = frame.getByRole('link', {
        name: minimal ? 'All 25 dates ›' : 'All 25 dates · 1 open question ›', exact: true,
      });
      await dates.waitFor();
      const records = frame.locator('.wiki-first-tab-preview').filter({ has: page.getByRole('link', {
        name: 'Records we need', exact: true,
      }) });
      try {
        await records.getByRole('link', { name: 'All 8 ›', exact: true }).waitFor();
        await records.locator('.wiki-table-view').waitFor();
        await frame.locator('.wiki-first-tab-preview .wiki-timeline-fact').first().waitFor();
      } catch (error) {
        report.unfilled = { mode, look, width, calls, labels: await frame.locator('.wiki-first-tab-preview').allTextContents() };
        throw error;
      }
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const after = measureAtTop ? await headingPosition() : await position();
      if (measureAtTop) assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0);
      if (mode === 'extended') {
        const checklist = frame.locator('.wiki-first-tab-preview').filter({ has: page.getByRole('link', {
          name: 'Safety tasks', exact: true,
        }) });
        const tick = checklist.getByRole('checkbox').first();
        await tick.waitFor();
        assert.deepEqual(calls, ['Milestones', 'Records we need', 'Safety tasks', 'Access tasks']);
        assert.equal(await checklist.getByRole('checkbox').count(), 3);
        assert.equal(await frame.getByRole('link', { name: 'Later tasks', exact: true }).count(), 0);
        const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
          response.request().postDataJSON().kind === 'knowledge.task_done_set');
        await tick.check();
        assert.equal((await (await saved).json()).status, 'committed');
        await frame.getByRole('tab', { name: 'Safety tasks', exact: true }).click();
        await frame.locator('.wiki-checklist input:checked').waitFor();
        report.checks.push({ mode, width, previewCalls: calls, tickPersisted: true });
        await context.close();
        continue;
      }
      if (mode === 'live-layout') {
        const sentence = frame.locator('.wiki-section-prose .wiki-prose-sentence').nth(2);
        await sentence.evaluate(node => node.scrollIntoView({ block: 'center' }));
        const watch = await sentence.evaluateHandle(node => {
          const samples = [];
          let frame;
          const sample = () => {
            samples.push(node.getBoundingClientRect().top);
            frame = requestAnimationFrame(sample);
          };
          sample();
          return { stop() { cancelAnimationFrame(frame); return samples; } };
        });
        await control({ method: 'wiki_first_tab_add_view', page: seed.page, day: seed.refresh_day });
        const crew = frame.locator('.wiki-first-tab-preview').filter({
          has: page.getByRole('link', { name: 'Crew log', exact: true }),
        });
        await crew.getByRole('button', { name: 'Crew entry 5' }).waitFor();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const tops = await watch.evaluate(state => state.stop());
        await watch.dispose();
        const movement = Math.max(...tops.map(top => Math.abs(top - tops[0])));
        assert.ok(movement <= 2, JSON.stringify({ width, movement, tops }));
        assert.equal(report.pageErrors.length, errorsBefore);
        report.checks.push({ mode, width, movement, samples: tops.length });
        await context.close();
        continue;
      }
      if (mode === 'refresh-refusal') {
        const timeline = frame.locator('.wiki-first-tab-preview .wiki-timeline');
        const oldRows = await timeline.locator('.wiki-timeline-fact').allTextContents();
        let refused = false;
        await page.route('**/api/view', async route => {
          const { name, args } = route.request().postDataJSON();
          if (refused || name !== 'knowledge_page_view' || !args.preview || args.section !== 'Milestones') {
            return route.fallback();
          }
          refused = true;
          return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_BUSY', message: 'Busy' } } });
        });
        const busy = page.waitForResponse(response => new URL(response.url()).pathname === '/api/view' &&
          response.status() === 503 && response.request().postDataJSON().args.section === 'Milestones');
        await control({ method: 'wiki_first_tab_add', page: seed.page, day: seed.refresh_day });
        await (await busy).finished();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.deepEqual(await timeline.locator('.wiki-timeline-fact').allTextContents(), oldRows);
        assert.equal(await frame.getByRole('button', { name: 'Couldn’t load. Try again', exact: true }).count(), 0);
        await control({ method: 'wiki_first_tab_add', page: seed.page, day: seed.refresh_day + 86_400_000,
          key: 'first-tab-refresh-next', words: 'Calibration verified' });
        await timeline.getByRole('button', { name: 'Calibration verified', exact: true }).waitFor();
        assert.equal(report.pageErrors.length, errorsBefore);
        report.checks.push({ mode, width, retainedRows: oldRows.length, recovered: true });
        await context.close();
        continue;
      }
      if (interaction) {
        assert.deepEqual(calls, ['Milestones', 'Records we need', 'Recent depths', 'Depth history']);
        const recent = frame.locator('.wiki-first-tab-preview').filter({
          has: page.getByRole('link', { name: 'Recent depths', exact: true }),
        });
        const fullChart = recent.locator('.wiki-chart');
        await fullChart.waitFor();
        assert.equal(await fullChart.locator('.wiki-chart-dot').count(), 3);
        assert.equal(await recent.getByRole('link', { name: 'Open the chart ›' }).count(), 0);
        const history = frame.locator('.wiki-first-tab-preview').filter({
          has: page.getByRole('link', { name: 'Depth history', exact: true }),
        });
        const openChart = history.getByRole('link', { name: 'Open the chart ›', exact: true });
        await openChart.waitFor();
        await history.locator('.wiki-first-tab-preview-body[aria-busy]').waitFor({ state: 'hidden' });
        assert.equal(await history.locator('.wiki-chart').count(), 0);
        assert.equal(new URL(await openChart.getAttribute('href'), origin).searchParams.get('section'), 'Depth history');

        const lastFact = frame.getByRole('button', { name: seed.milestones.at(-1), exact: true });
        const newFact = frame.getByRole('button', { name: 'Tide gauge calibrated', exact: true });
        const isTimelinePreview = request => {
          if (new URL(request.url()).pathname !== '/api/view') return false;
          const { name, args } = request.postDataJSON();
          return name === 'knowledge_page_view' && args.preview && args.section === 'Milestones';
        };
        const allowRefresh = Promise.withResolvers();
        const holdRefresh = async route => {
          if (!isTimelinePreview(route.request())) return route.fallback();
          await allowRefresh.promise;
          await route.fallback();
        };
        await page.route('**/api/view', holdRefresh);
        try {
          await Promise.all([
            page.waitForRequest(isTimelinePreview),
            control({ method: 'wiki_first_tab_add', page: seed.page, day: seed.refresh_day }),
          ]);
          await lastFact.scrollIntoViewIfNeeded();
          const box = await lastFact.boundingBox();
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.down();
          try {
            const refresh = page.waitForResponse(response => isTimelinePreview(response.request()));
            allowRefresh.resolve();
            await (await refresh).finished();
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            assert.equal(await newFact.count(), 0, 'a held press defers repainting the preview');
          } finally {
            await page.mouse.up();
          }
        } finally {
          allowRefresh.resolve();
          await page.unroute('**/api/view', holdRefresh);
        }
        await newFact.waitFor();
        const card = frame.locator('.wiki-fact-card-host .knowledge-card');
        await card.getByText(seed.milestones.at(-1), { exact: true }).waitFor();
        await card.getByRole('button', { name: 'Close', exact: true }).click();

        await openChart.click();
        await frame.getByRole('tab', { name: 'Depth history', exact: true })
          .and(frame.locator('[aria-selected=true]')).waitFor();
        await frame.locator('.wiki-view-body .wiki-chart').waitFor();
        assert.equal(await frame.locator('.wiki-view-body .wiki-chart-dot').count(), 101);
        assert.equal(await frame.locator('.wiki-first-tab-previews').count(), 0);
        assert.equal(report.pageErrors.length, errorsBefore);
        report.checks.push({ mode, width, fullChartPoints: 3, historyPoints: 101, heldFactOpenedAcrossRefresh: true });
        await context.close();
        continue;
      }
      assert.deepEqual(calls, ['Milestones', 'Records we need']);
      assert.deepEqual(await frame.locator('.wiki-timeline-fact').allTextContents(), width <= 760 ? seed.milestones.slice(-3) : seed.milestones);
      assert.equal(await frame.getByRole('tab', { name: minimal ? 'About' : /^Repairs and access/ })
        .getAttribute('aria-selected'), 'true');
      if (minimal) {
        assert.equal(await frame.locator('.wiki-pinned-facts:visible').count(), 0);
        assert.equal(await frame.locator('.wiki-section-prose .wiki-prose-sentence').count(), 1);
        assert.equal(await firstSentence.textContent(), 'The east quay is open again.');
      }
      const selected = page.locator('.wiki-page');
      await page.evaluate(() => document.scrollingElement.scrollTo(0, 0));
      await selected.screenshot({ path: join(output, look + '-' + width + '.png') });
      report.checks.push({ look, width, previewCalls: calls, measured: measureAtTop ? 'table heading at top' : 'sentence after scroll',
        before, after,
        retainedPosition: Math.abs(after - before) <= 2 });
      assert.equal(report.pageErrors.length, errorsBefore);
      assert.ok(Math.abs(after - before) <= 2, JSON.stringify(report.checks.at(-1)));
      assert.equal(await frame.locator('.wiki-first-tab-preview .wiki-table-count:visible').count(), 0);
      if (measureAtTop && width === 1280) {
        const facts = frame.locator('.wiki-timeline-fact');
        await page.setViewportSize({ width: 390, height: 844 });
        await facts.nth(3).waitFor({ state: 'detached' });
        assert.equal(await facts.count(), 3);
        const timelineBlock = frame.locator('.wiki-first-tab-preview[data-preview-kind="timeline"]').first();
        assert.ok((await timelineBlock.boundingBox()).height < 550);
        await page.setViewportSize({ width, height: 800 });
        await facts.nth(5).waitFor();
        assert.deepEqual(calls, ['Milestones', 'Records we need']);
      }
      if (!minimal) {
        const href = await dates.getAttribute('href');
        assert.equal(new URL(href, origin).searchParams.get('section'), 'Milestones');
        const anotherTab = await context.newPage();
        anotherTab.setDefaultTimeout(9000);
        await anotherTab.goto(new URL(href, origin).href);
        await anotherTab.getByRole('tab', { name: 'Milestones', exact: true }).and(anotherTab.locator('[aria-selected=true]')).waitFor();
        await anotherTab.locator('.wiki-view-body .wiki-timeline-fact').first().waitFor();
        assert.equal(await anotherTab.locator('.wiki-first-tab-previews').count(), 0);
        await anotherTab.close();
        await dates.click();
        await frame.getByRole('tab', { name: 'Milestones', exact: true }).and(frame.locator('[aria-selected=true]')).waitFor();
        assert.equal(await frame.locator('.wiki-first-tab-previews').count(), 0);
      }
      await context.close();
    } finally {
      release();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  assert.equal(report.fixture.code, 0, report.fixtureErrors);
  await writeFile(join(output, 'preview.json'), JSON.stringify(report, null, 2));
}
