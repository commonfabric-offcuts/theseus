import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, control] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const report = [];
try {
  for (const width of [390, 1280]) {
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--long-agent']);
    const fixture = fixtureControl(child);
    const context = await browser.newContext({ viewport: { width, height: 880 }, hasTouch: width === 390 });
    try {
      const { origin } = await fixture.control({ method: 'ready' });
      await fixture.control({ method: 'agent-day' });
      const { root } = await fixture.control({ method: 'agent-day-joined' });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [], reads = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/view') {
          const query = request.postDataJSON();
          reads.push(query.view ?? query.name);
        }
      });
      const press = async locator => {
        if (width === 390) {
          await locator.evaluate(node => node.scrollIntoView({ block: 'center' }));
          await locator.tap();
        } else await locator.click();
      };
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await press(page.locator('#topic-team-link'));
      const open = page.locator('[data-team-actor="agent-a"]').getByRole('button', { name: 'Agent view ›', exact: true });
      const day = page.locator('[data-agent-view="agent-a"]');
      const other = day.locator('.agent-day-other');
      const times = [];
      for (let run = 0; run < 5; run++) {
        await open.evaluate(button => {
          window.agentPageOpen = null;
          button.addEventListener('click', () => {
            const start = performance.now(), timing = window.agentPageOpen = {};
            const observer = new MutationObserver(() => {
              const day = document.querySelector('[data-agent-view="agent-a"]');
              if (day?.querySelector('.agent-day-cover')) timing.firstCard ??= performance.now() - start;
              if (day?.querySelector('textarea:not([disabled])')) timing.composer ??= performance.now() - start;
              if (timing.firstCard !== undefined && timing.composer !== undefined) observer.disconnect();
            });
            observer.observe(document.body, { childList: true, subtree: true, attributes: true });
          }, { capture: true, once: true });
        });
        const startReads = reads.length;
        await press(open);
        await day.locator('.agent-day-cover').first().waitFor();
        await page.waitForFunction(() => window.agentPageOpen?.composer !== undefined);
        const timing = await page.evaluate(() => window.agentPageOpen);
        timing.dossierReads = reads.slice(startReads).filter(name => name === 'workspace_team_agent_dossiers').length;
        assert.equal(timing.dossierReads, 1, 'one dossier read per open');
        times.push(timing);
        if (run < 4) {
          await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
          await day.waitFor({ state: 'detached' });
        }
      }
      const writtenLinks = [7, 6, 5, 4, 3, 2].map(number => `Written topic ${number}`);
      if (control) {
        assert.deepEqual(await other.locator('a').allTextContents(), writtenLinks);
      } else {
        const written = other.locator('.agent-day-topic-group').filter({ hasText: 'Other topics:' });
        const joined = other.locator('.agent-day-topic-group').filter({ hasText: 'Added, not yet active:' });
        const joinedLinks = [5, 4, 3, 2].map(number => `Joined topic ${number}`);
        assert.deepEqual(await written.locator('a').allTextContents(), writtenLinks);
        assert.deepEqual(await joined.locator('a').allTextContents(), joinedLinks);
        assert.equal(await joined.getByText('Added, not yet active:', { exact: true }).count(), 1);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        await other.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(output, `${width}-joined-topics.png`), fullPage: true });

        const moreJoined = joined.getByRole('button', { name: '+1 more', exact: true });
        const moreWritten = written.getByRole('button', { name: '+1 more', exact: true });
        assert.equal(await moreJoined.evaluate(button => {
          const previous = button.previousElementSibling;
          return previous.lastElementChild.textContent === '·' &&
            previous.lastElementChild.getBoundingClientRect().left >= previous.firstElementChild.getBoundingClientRect().right;
        }), true, 'the separator follows its link');
        if (width === 390) {
          const touch = await moreJoined.evaluate(button => {
            button.scrollIntoView({ block: 'center' });
            const box = button.getBoundingClientRect();
            const after = getComputedStyle(button, '::after');
            return { line: box.height, hit: parseFloat(after.blockSize),
              reaches: document.elementFromPoint(box.x + box.width / 2, box.y + 42) === button };
          });
          assert.ok(touch.line < 30 && touch.hit >= 44 && touch.reaches, JSON.stringify(touch));
        }
        let resume, paused;
        const pending = new Promise(resolve => { resume = resolve; });
        const pauseJoinedRead = route => {
          if (route.request().postDataJSON()?.args?.section === 'joined_topics') {
            paused = pending.then(() => route.continue());
            return paused;
          }
          return route.continue();
        };
        await page.route('**/api/view', pauseJoinedRead);
        try {
          const requested = page.waitForRequest(request => request.url().endsWith('/api/view') &&
            request.postDataJSON()?.args?.section === 'joined_topics');
          await press(moreJoined);
          await requested;
          const collapse = joined.getByRole('button', { name: 'Show fewer', exact: true });
          await press(collapse);
          assert.equal(await joined.getByText('Loading…', { exact: true }).isVisible(), false);
        } finally {
          resume();
          await paused;
          await page.unroute('**/api/view', pauseJoinedRead);
        }
        await press(moreJoined);
        const longTopic = joined.getByRole('link', { name: /^Joined topic 1 with a long name/ });
        await longTopic.waitFor();
        assert.equal(await longTopic.evaluate(anchor => getComputedStyle(anchor).whiteSpace), 'nowrap');
        assert.ok(await longTopic.evaluate(anchor => anchor.scrollWidth > anchor.clientWidth));
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        assert.deepEqual(await written.locator('a').allTextContents(), writtenLinks);
        await press(moreWritten);
        await written.getByRole('link', { name: 'Written topic 1', exact: true }).waitFor();
        await page.screenshot({ path: join(output, `${width}-joined-topics-expanded.png`), fullPage: true });
        await press(written.getByRole('button', { name: 'Show fewer', exact: true }));
        await press(joined.getByRole('button', { name: 'Show fewer', exact: true }));
        await moreJoined.waitFor();
        await moreWritten.waitFor();
        assert.deepEqual(await joined.locator('a').allTextContents(), joinedLinks);
        assert.deepEqual(await written.locator('a').allTextContents(), writtenLinks);

        await press(moreJoined);
        await longTopic.waitFor();
        await joined.getByRole('button', { name: 'Show fewer', exact: true }).focus();
        await fixture.control({ method: 'agent-day-first-public-reply', root });
        await written.getByRole('link', { name: 'Joined topic 5', exact: true }).waitFor();
        assert.deepEqual(await written.locator('a').allTextContents(), ['Joined topic 5', ...writtenLinks.slice(0, 5)]);
        assert.deepEqual((await joined.locator('a').allTextContents()).slice(0, 3), joinedLinks.slice(1));
        assert.equal(await other.getByRole('link', { name: 'Joined topic 5', exact: true }).count(), 1);
        assert.equal(await moreJoined.count(), 0);
        assert.equal(await joined.getByRole('link', { name: 'Joined topic 4', exact: true })
          .evaluate(anchor => anchor === document.activeElement), true);
        await press(other.getByRole('link', { name: 'Joined topic 4', exact: true }));
        await page.waitForURL(url => url.searchParams.get('topic') === 'joined-topic-4');
      }
      assert.deepEqual(errors, []);
      report.push({ width, times });
      console.log(JSON.stringify(report.at(-1)));
    } catch (error) {
      await context.pages()[0]?.screenshot({ path: join(output, `${width}-failure.png`), fullPage: true }).catch(() => {});
      throw error;
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally {
  await browser.close();
}
await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
