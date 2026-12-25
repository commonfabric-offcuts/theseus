import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2).filter(arg => arg !== '--layout-only');
const layoutOnly = process.argv.includes('--layout-only');
await mkdir(output, { recursive: true });
const report = [];

async function actionLayout(card) {
  return card.evaluate(card => {
    const header = card.querySelector('.agent-card-header');
    const name = header.querySelector('.pill-name');
    const button = header.querySelector('.agent-card-for-you');
    const nameChildren = [...name.childNodes];
    const inlineSize = card.style.inlineSize;
    try {
      name.textContent = 'Build-master';
      const heights = [name, button].map(node => node.getBoundingClientRect().height);
      const title = name.closest('.person-pill');
      const widest = Math.max(title.offsetWidth, button.offsetWidth);
      const { paddingLeft, paddingRight, borderLeftWidth, borderRightWidth } = getComputedStyle(card);
      const edges = [paddingLeft, paddingRight, borderLeftWidth, borderRightWidth].map(parseFloat);
      card.style.inlineSize = Math.ceil(widest + edges.reduce((sum, edge) => sum + edge, 4)) + 'px';
      const letters = document.createRange();
      letters.selectNodeContents(name);
      const wrapped = button.getBoundingClientRect();
      return { heights, lines: letters.getClientRects().length,
        underneath: wrapped.top >= title.getBoundingClientRect().bottom,
        fits: wrapped.right <= header.getBoundingClientRect().right + 0.5 };
    } finally {
      card.style.inlineSize = inlineSize;
      name.replaceChildren(...nameChildren);
    }
  });
}

async function minActionContrast(card, look) {
  return card.evaluate((card, look) => {
    const hues = ['green', 'blue', 'indigo', 'violet', 'rose', 'peach', 'cyan', 'olive'];
    const colors = hues.map(hue => 'agent-' + hue);
    const root = document.documentElement;
    const previous = [root.getAttribute('data-look'), root.getAttribute('data-agent-colors')];
    const originalClasses = card.className;
    const button = card.querySelector('.agent-card-for-you');
    const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    function luminance(color) {
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = color;
      pixel.fillRect(0, 0, 1, 1);
      const rgb = [...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
    }
    try {
      root.dataset.look = look;
      const ratios = ['quiet', 'vivid'].flatMap(tint => {
        root.dataset.agentColors = tint;
        return colors.map(color => {
          card.classList.remove(...colors);
          card.classList.add(color);
          const style = getComputedStyle(button);
          const [lower, higher] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => a - b);
          return (higher + 0.05) / (lower + 0.05);
        });
      });
      return Math.min(...ratios);
    } finally {
      for (const [index, attr] of ['data-look', 'data-agent-colors'].entries()) {
        if (previous[index] === null) root.removeAttribute(attr);
        else root.setAttribute(attr, previous[index]);
      }
      card.className = originalClasses;
    }
  }, look);
}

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
        let page, grid, builder, pill, wait, day;
        const reads = [], errors = [];
        const go = async address => {
          // Open deep links in a fresh tab, as someone following a shared link would.
          if (page) {
            assert.deepEqual(errors, []);
            page.removeAllListeners('pageerror');
            await page.close();
          }
          page = await context.newPage();
          page.setDefaultTimeout(12000);
          page.on('request', request => {
            if (request.method() === 'POST' && request.url().endsWith('/api/view')) reads.push(request.postDataJSON());
          });
          page.on('pageerror', error => errors.push({ page: page.url(), message: error.message }));
          await page.goto(address);
          grid = page.locator('[data-team-page] #team-page > .team-grid, [data-team-page] #team-page > .team-filter-panel > .team-grid');
          builder = grid.locator('[data-team-actor=agent-a]');
          pill = builder.getByRole('button', { name: 'Builder', exact: true });
          wait = builder.getByRole('button', { name: '2 for you', exact: true });
          day = page.locator('[data-agent-view=agent-a]');
        };
        const press = target => width === 390 ? target.tap() : target.click();
        const { origin } = await fixture.control({ method: 'ready' });
        const { first, local, conversation } = await fixture.control({ method: 'outcome-team-waits' });
        await go(origin + '/?workspace=w1');
        await page.locator('body[data-ready=true]').waitFor();
        if (width === 390) await press(page.getByRole('tab', { name: /^Agents/ }));
        await press(page.locator('#outcome-team').getByRole('link', { name: 'Team page ›', exact: true }));
        await page.waitForURL('**/?team=w1');
        const ended = grid.locator('[data-ended-agent]');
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
        const filterBar = page.locator('.team-filters');
        await filterBar.waitFor();
        assert.equal(await page.getByRole('button', { name: '+ New agent', exact: true }).isVisible(), true);
        const hosted = filterBar.locator('.team-filter').filter({ hasText: /^Hosted/ });
        await press(hosted);
        assert.equal(await hosted.getAttribute('aria-selected') ?? await hosted.getAttribute('aria-pressed'), 'true');
        assert.equal(await grid.locator('[data-team-actor=owner]').count(), 0);
        await press(filterBar.locator('.team-filter').filter({ hasText: /^Everyone/ }));
        for (const card of await grid.locator(':scope > [data-card-look="agent"]').all()) {
          await card.locator('h2').scrollIntoViewIfNeeded();
          await card.locator('.agent-card-topic-list[aria-busy=false]').waitFor();
        }
        await builder.locator('h2').scrollIntoViewIfNeeded();
        await page.waitForFunction(() => [...document.styleSheets].some(sheet => sheet.href?.endsWith('/team-agent-cards.css')));
        const height = width === 390 ? 44 : 28;
        const layout = await actionLayout(builder);
        assert.deepEqual(layout, { heights: [height, height], lines: 1, underneath: true, fits: true },
          'action matches the name height and wraps beneath a one-line name in a narrow header');
        const look = theme === 'dark' ? 'black' : 'paper';
        if (width !== 390) await page.mouse.move(0, 0);
        const restingContrast = await minActionContrast(builder, look);
        let hoverContrast = null;
        if (width !== 390) {
          await wait.hover();
          hoverContrast = await minActionContrast(builder, look);
          await page.mouse.move(0, 0);
        }
        assert.ok(restingContrast >= 4.5, 'agent action text meets 4.5:1 across card colors');
        if (hoverContrast !== null) assert.ok(hoverContrast >= 4.5, 'agent action hover text meets 4.5:1 across card colors');
        const actionChecks = { actionHeight: height, restingContrast, hoverContrast };
        if (layoutOnly) {
          report.push({ engine, width, theme, ...actionChecks });
          console.log(id);
          continue;
        }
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
        await topicCard.locator('.agent-card-wait-source').filter({ hasText: 'Oldest across the outcome?' }).waitFor();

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
        report.push({ engine, width, theme, columns, conversation, focusedOldestWait: true, ...actionChecks });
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
