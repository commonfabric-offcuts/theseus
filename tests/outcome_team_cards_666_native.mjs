import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const report = [];

for (const [engine, launcher] of [['chromium', chromium], ['webkit', webkit]]) {
  const cases = [390, 1280].flatMap(width => ['light', 'dark'].map(theme => ({ width, theme })))
    .filter(({ width, theme }) => `${engine}-${width}-${theme}`.includes(filter));
  if (!cases.length) continue;
  const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    for (const { width, theme } of cases) {
      const id = `${engine}-${width}-${theme}`;
      const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme: theme, hasTouch: width === 390 });
      const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
      const fixture = fixtureControl(child);
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        const reads = [], errors = [], outstanding = new Set();
        page.on('request', request => {
          if (request.method() !== 'POST') return;
          if (request.url().endsWith('/api/view')) reads.push(request.postDataJSON());
          if (/\/api\/(view|command)$/.test(request.url())) outstanding.add(request);
        });
        page.on('requestfinished', request => outstanding.delete(request));
        page.on('requestfailed', request => outstanding.delete(request));
        page.on('pageerror', error => errors.push({ page: page.url(), message: error.message }));
        const go = async address => {
          // Scripted jumps should not retire a page during its fixture reads.
          await Promise.all([...outstanding].map(async request => (await request.response())?.finished()));
          await page.goto(address);
        };
        const press = target => width === 390 ? target.tap() : target.click();
        const { origin } = await fixture.control({ method: 'ready' });
        const { first, local, conversation } = await fixture.control({ method: 'outcome-team-waits' });
        await go(origin + '/?workspace=w1');
        await page.locator('body[data-ready=true]').waitFor();
        if (width === 390) await press(page.getByRole('tab', { name: /^Agents/ }));
        await press(page.locator('#outcome-team').getByRole('link', { name: 'Team page ›', exact: true }));
        await page.waitForURL('**/?team=w1');
        const grid = page.locator('[data-team-page] #team-page > .team-grid');
        const builder = grid.locator('[data-team-actor=agent-a]');
        const ended = grid.locator('[data-ended-agent]');
        const pill = builder.getByRole('button', { name: 'Builder', exact: true });
        const wait = builder.getByRole('button', { name: '2 for you', exact: true });
        await builder.locator('[role=list].agent-card-queue-actions').waitFor();
        await builder.locator('.agent-calendar-bars').waitFor();
        await wait.waitFor();
        assert.equal(await builder.getAttribute('data-card-look'), 'agent');
        assert.equal(await builder.locator('.agent-card-avatar').count(), 0);
        assert.equal(await builder.locator('.agent-card-waits').count(), 0);
        assert.equal(await grid.locator('[data-team-actor=watcher] .agent-card-for-you').count(), 0);
        assert.equal(await grid.locator(':scope > article').first().getAttribute('data-team-actor'), 'agent-a');
        assert.equal(await grid.locator(':scope > article').last().getAttribute('data-ended-agent'), '');
        assert.equal(await grid.locator('[data-team-actor=owner] .agent-card-avatar').isVisible(), true);
        assert.equal(await ended.getByRole('heading', { name: 'Ended seat', exact: true }).isVisible(), true);
        const columns = await grid.evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length);
        assert.equal(columns, width === 390 ? 1 : 3);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        assert.equal(reads.filter(read => read.name === 'workspace_team' && read.args.workspace_waits).length, 1);
        const filterBar = page.getByRole('group', { name: 'Filter Team' });
        await filterBar.waitFor();
        assert.equal(await page.getByRole('button', { name: '+ New agent', exact: true }).isVisible(), true);
        const hosted = filterBar.getByRole('button', { name: /^Hosted ·/ });
        await press(hosted);
        assert.equal(await hosted.getAttribute('aria-pressed'), 'true');
        assert.equal(await grid.locator('[data-team-actor=owner]').count(), 0);
        await press(filterBar.getByRole('button', { name: /^Everyone ·/ }));
        for (const card of await grid.locator(':scope > [data-card-look="agent"]').all()) {
          await card.locator('h2').scrollIntoViewIfNeeded();
          await card.locator('.agent-card-topic-list[aria-busy=false]').waitFor();
        }
        await builder.locator('h2').scrollIntoViewIfNeeded();
        let cardColor = await builder.evaluate(node => getComputedStyle(node).backgroundColor);
        if (width === 390) {
          const controls = builder.locator('.agent-card-topic-link, .agent-card-location, [data-team-action=card-outputs]');
          assert.ok(await controls.count() > 2);
          assert.equal(await controls.evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().height >= 44)), true);
        }
        await page.screenshot({ path: join(output, `${id}-team.png`), fullPage: true });
        await press(builder.getByRole('button', { name: 'Setup for Builder', exact: true }));
        const setup = builder.locator('.team-inline-setup');
        await setup.waitFor();
        if (id === 'chromium-1280-light') {
          let resume, inFlight;
          const pending = new Promise(resolve => { resume = resolve; });
          const slowSave = route => {
            if (route.request().postDataJSON()?.kind !== 'color.set') return route.continue();
            inFlight = pending.then(() => route.continue());
            return inFlight;
          };
          await page.route('**/api/command', slowSave);
          try {
            const started = page.waitForRequest(request => request.url().endsWith('/api/command') &&
              request.postDataJSON()?.kind === 'color.set');
            await press(setup.getByRole('button', { name: 'blue', exact: true }));
            await started;
            await press(grid.getByRole('button', { name: 'Reviewer', exact: true }));
            await setup.getByText('Wait for Setup to finish saving.', { exact: true }).waitFor();
            assert.equal(new URL(page.url()).searchParams.get('team'), 'w1');
          } finally {
            resume();
            await inFlight;
            await page.unroute('**/api/command', slowSave);
          }
          await setup.getByRole('button', { name: 'blue', exact: true, pressed: true }).waitFor();
          cardColor = await builder.evaluate(node => getComputedStyle(node).backgroundColor);
        }
        await press(setup.getByRole('button', { name: 'Done', exact: true }));
        await setup.waitFor({ state: 'detached' });

        await press(pill);
        await page.waitForURL(url => url.searchParams.get('conversation') === 'w1' && url.searchParams.get('member') === 'agent-a');
        const day = page.locator('[data-agent-view=agent-a]');
        const message = day.getByRole('textbox', { name: 'Message Builder', exact: true });
        await message.waitFor();
        await day.locator(`[data-dossier="${local}"]`).waitFor();
        const dayRead = reads.find(read => read.name === 'workspace_team_agent_dossiers');
        assert.equal(dayRead?.args.topic_id, conversation);
        const words = 'A dossier started in the outcome Conversation.';
        await message.fill(words);
        await press(day.getByRole('button', { name: /^Tell/ }));
        await day.getByText('Sent.', { exact: true }).waitFor();
        const sent = (await fixture.control({ method: 'agent-day-messages' })).filter(row => row.body === words);
        assert.deepEqual(sent, [{ body: words, to: ['agent-a'], reply_to: null, topic: conversation }]);
        await page.screenshot({ path: join(output, `${id}-day.png`), fullPage: true });

        const back = day.getByRole('button', { name: '‹ Team', exact: true });
        await press(back);
        await page.waitForURL(url => url.searchParams.get('team') === 'w1');
        await wait.waitFor();
        await press(wait);
        const focused = day.locator(`[data-dossier="${first}"]`);
        await focused.waitFor();
        await page.waitForFunction(root => document.activeElement?.dataset.dossier === root, first);
        assert.equal(await day.locator('.agent-day-cover').first().getAttribute('data-dossier'), first);
        assert.equal(reads.some(read => read.name === 'workspace_team_agent_dossiers' && read.args.focus_wait === first &&
          read.args.topic_id === conversation), true);
        await page.screenshot({ path: join(output, `${id}-wait.png`), fullPage: true });

        await go(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await press(page.locator('#topic-team-link'));
        const topicCard = page.locator('.topic-agents-list [data-team-actor=agent-a]');
        await topicCard.locator('.agent-card-queue').waitFor();
        assert.equal(await topicCard.evaluate(node => getComputedStyle(node).backgroundColor), cardColor);
        assert.equal(await topicCard.locator('.agent-card-for-you').count(), 0);
        await topicCard.locator('.agent-card-waits').getByText('Oldest across the outcome?', { exact: true }).waitFor();

        await go(origin + '/?team=w1');
        await wait.waitFor();
        await wait.focus();
        await fixture.control({ method: 'outcome-team-answer', first });
        await builder.getByRole('button', { name: '1 for you', exact: true }).waitFor();
        await go(origin + '/?' + new URLSearchParams({ conversation: 'w1', member: 'agent-a', wait: first }));
        await day.getByText('This dossier is no longer waiting for you.', { exact: true }).waitFor();
        assert.equal(await day.locator('.agent-day-cover:focus').count(), 0);
        assert.equal(await day.locator(`[data-dossier="${local}"]`).isVisible(), true);
        if (id === 'chromium-1280-light') {
          await press(page.locator('#topic-team-link'));
          await page.waitForURL(url => url.searchParams.get('topic') === conversation && !url.searchParams.has('member'));
          await go(origin + '/?team=w1');
          const lastWait = builder.getByRole('button', { name: '1 for you', exact: true });
          await lastWait.focus();
          await fixture.control({ method: 'outcome-team-answer', first: local });
          await lastWait.waitFor({ state: 'detached' });
          assert.equal(await pill.evaluate(node => document.activeElement === node), true);
          await fixture.control({ method: 'outcome-team-remove' });
          await go(origin + '/?conversation=w1&member=watcher');
          await page.getByText('This agent is unavailable.', { exact: true }).waitFor();
          assert.equal(await page.getByRole('button', { name: 'Builder', exact: true }).count(), 0);
          await press(page.getByRole('button', { name: '‹ Team', exact: true }));
          await page.waitForURL(url => url.searchParams.get('team') === 'w1');
        }
        assert.deepEqual(errors, []);
        report.push({ engine, width, theme, columns, conversation, focusedOldestWait: true });
        console.log(id);
      } catch (error) {
        await context.pages()[0]?.screenshot({ path: join(output, `${id}-failure.png`), fullPage: true }).catch(() => {});
        throw error;
      } finally {
        await context.close();
        child.stdin.end();
        assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
      }
    }
  } finally { await browser.close(); }
}

await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
