import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [evidence] = process.argv.slice(2);
await mkdir(evidence, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);

let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const appearance of ['paper', 'bookends', 'reduced-motion']) {
    const reduced = appearance === 'reduced-motion';
    const topicId = 'desktop-pull-' + appearance;
    await control({ method: 'navigation_topics', topics: [{ id: topicId, title: 'Archive gestures' }] });
    const receipt = await control({
      method: 'agent_message', sender: 'person', source: 'topic', topic_id: topicId,
      body: ['A dossier for the desktop pull.', '', '```', 'wide'.repeat(180), '```'].join('\n'), read: true, operation_id: topicId + '-post',
      divergence_reason: 'An independent browser swipe fixture.',
    });
    assert.equal(receipt.status, 'committed');
    const root = receipt.result.message_id;
    const named = await control({
      method: 'stack_act', sender: actor, kind: 'stack.name', topic_id: topicId,
      message_id: root, args: { name: 'Weather log' }, operation_id: topicId + '-name',
    });
    assert.equal(named.status, 'committed');
    const context = await browser.newContext({
      viewport: { width: 1280, height: 870 },
      colorScheme: appearance === 'paper' ? 'light' : 'dark',
      reducedMotion: reduced ? 'reduce' : 'no-preference',
    });
    try {
      await context.addInitScript(appearance => {
        localStorage.setItem('theseus-look', appearance === 'paper' ? 'paper' : '');
      }, appearance);
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      const archives = [], errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (request.url().endsWith('/api/command') && request.postDataJSON()?.kind === 'stack.aside') {
          archives.push(request.postDataJSON());
        }
      });
      await page.goto(origin + '/?topic=' + topicId);
      await page.locator('body[data-ready=true]').waitFor();
      const dossier = page.locator(`#messages > .reply-stack[data-dossier="${root}"]`);
      const tab = dossier.locator('.stack-head-card > .stack-head');
      const band = dossier.locator(':scope > .feed-dossier-swipe-band');
      const code = dossier.locator('.md-pre');
      await code.scrollIntoViewIfNeeded();
      const codeBox = await code.boundingBox();
      assert.ok(codeBox);
      await page.mouse.move(codeBox.x + 30, codeBox.y + codeBox.height / 2);
      await page.mouse.wheel(160, 0);
      await page.waitForFunction(root => document.querySelector('[data-dossier="' + root + '"] .md-pre').scrollLeft > 0, root);
      const scrolled = await code.evaluate(node => node.scrollLeft);
      assert.ok(scrolled > 0);
      await page.mouse.wheel(-100, 0);
      await page.waitForFunction(({ root, scrolled }) =>
        document.querySelector('[data-dossier="' + root + '"] .md-pre').scrollLeft < scrolled, { root, scrolled });
      assert.equal(archives.length, 0, 'the code block owns rightward scrolling');
      assert.equal(await band.count(), 0);

      await tab.scrollIntoViewIfNeeded();
      const rest = await tab.boundingBox();
      await page.mouse.move(rest.x + 12, rest.y + rest.height / 2);
      await page.evaluate(() => {
        window.lastWheel = null;
        document.addEventListener('wheel', event => queueMicrotask(() => {
          window.lastWheel = { deltaY: event.deltaY, prevented: event.defaultPrevented };
        }), { capture: true });
      });
      await page.mouse.wheel(-2, 70);
      await page.waitForFunction(() => window.lastWheel?.deltaY === 70);
      assert.equal(await page.evaluate(() => window.lastWheel.prevented), false);
      assert.equal(await band.count(), 0, 'a vertically dominant wheel event leaves the tab at rest');
      const restingTab = await tab.boundingBox();
      await page.mouse.move(restingTab.x + 12, restingTab.y + restingTab.height / 2);
      await page.mouse.wheel(-68, 0);

      if (reduced) {
        await page.waitForFunction(() => window.lastWheel?.deltaY === 0);
        assert.equal(await band.count(), 0);
        assert.equal((await tab.boundingBox()).x, restingTab.x);
      } else {
        await band.waitFor();
        assert.equal(await band.textContent(), 'Archive');
        assert.equal(await band.getAttribute('data-ready'), null);
        assert.equal((await tab.boundingBox()).x - restingTab.x, 68);
        await page.screenshot({ path: join(evidence, appearance + '-partial.png'), timeout: 2000 });
        await band.waitFor({ state: 'detached' });
        assert.equal((await tab.boundingBox()).x, restingTab.x);
      }
      assert.equal(archives.length, 0, 'a partial pull does not archive');
      await page.evaluate(() => {
        window.sawPullFlight = false;
        new MutationObserver(records => {
          for (const record of records) {
            if ([...record.addedNodes].some(node => node.matches?.('.feed-dossier-swipe-flight'))) {
              window.sawPullFlight = true;
            }
          }
        }).observe(document.body, { childList: true });
      });

      const archived = page.waitForResponse(response => {
        if (!response.url().endsWith('/api/command')) return false;
        const command = response.request().postDataJSON();
        return command?.kind === 'stack.aside' && command.target.message_id === root;
      }).then(response => response.json());
      await page.mouse.wheel(-90, 0);
      if (!reduced) {
        await page.locator('.feed-dossier-swipe-flight').waitFor();
        await page.screenshot({ path: join(evidence, appearance + '-flight.png'), timeout: 2000 });
      }
      const result = await archived;
      assert.equal(result.status, 'committed');
      assert.equal(archives.length, 1);
      assert.equal(await page.evaluate(() => window.sawPullFlight), !reduced);
      await page.locator('.feed-dossier-swipe-flight').waitFor({ state: 'detached' });
      assert.deepEqual(errors, []);
      console.log(appearance, 'partial pull returned, full pull archived once');
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  fixture.kill();
  await exit;
}
