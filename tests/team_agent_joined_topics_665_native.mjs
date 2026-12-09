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
      const errors = [], reads = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/view') {
          const query = request.postDataJSON();
          reads.push(query.view ?? query.name);
        }
      });
      const press = locator => width === 390 ? locator.tap() : locator.click();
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
      if (control) {
        assert.deepEqual(await other.locator('a').allTextContents(), ['Written topic']);
      } else {
        const links = ['Written topic', 'Joined topic 5', 'Joined topic 4', 'Joined topic 3', 'Joined topic 2'];
        assert.deepEqual(await other.locator('a').allTextContents(), links);
        assert.equal((await other.textContent()).match(/\(added, not yet active\)/g)?.length, 4);
        assert.match(await other.textContent(), /\+1 more$/);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        await other.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(output, `${width}-joined-topics.png`), fullPage: true });

        await fixture.control({ method: 'agent-day-first-public-reply', root });
        await other.getByRole('link', { name: 'Joined topic 1', exact: true }).waitFor();
        assert.deepEqual(await other.locator('a').allTextContents(),
          ['Joined topic 5', 'Written topic', 'Joined topic 4', 'Joined topic 3', 'Joined topic 2', 'Joined topic 1']);
        assert.match(await other.textContent(), /Joined topic 5 · Written topic/);
        assert.doesNotMatch(await other.textContent(), /\+1 more/);
        await press(other.getByRole('link', { name: 'Joined topic 4', exact: true }));
        await page.waitForURL(url => url.searchParams.get('topic') === 'joined-topic-4');
      }
      assert.deepEqual(errors, []);
      report.push({ width, times });
      console.log(JSON.stringify(report.at(-1)));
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
