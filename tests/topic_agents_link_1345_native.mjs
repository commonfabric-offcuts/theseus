import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { watchAgentsReport } from './topic_agents_timing.mjs';

const [output, engine] = process.argv.slice(2);
const tool = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-agents-730']);
const fixture = fixtureControl(child);
const report = { engine, gestures: [], runs: [], errors: [] };
let browser;
try {
  const { origin } = await fixture.control({ method: 'ready' });
  const feed = origin + '/?topic=t1', agents = feed + '&view=agents', knowledge = feed + '&view=knowledge';
  browser = await tool[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const tab = page => page.locator('#topic-team-link');
  const loaded = async page => {
    await page.waitForURL(agents);
    await page.locator('#team-page .team-grid [data-team-actor="agent-a"]').waitFor();
    assert.equal(await tab(page).getAttribute('aria-selected'), 'true');
    assert.equal(await tab(page).getAttribute('aria-expanded'), 'true');
    assert.equal(await tab(page).getAttribute('aria-controls'), 'team-page');
    assert.equal(await tab(page).evaluate(link => link.href), agents);
  };
  for (const width of [1280, 390]) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: phone ? 'dark' : 'light', reducedMotion: 'reduce' });
    context.setDefaultTimeout(12000);
    context.on('page', p => p.on('pageerror', error => report.errors.push({ url: p.url(), message: error.message, stack: error.stack })));
    const page = await context.newPage();
    const link = tab(page), feedTab = page.getByRole('tab', { name: 'Feed', exact: true });
    const wiki = page.getByRole('tab', { name: /^Knowledge/ });
    const press = target => phone ? target.tap() : target.click();
    const selected = async (url, target) => {
      await page.waitForURL(url);
      await page.waitForFunction(() => document.querySelectorAll('.topic-header-tabs [aria-selected=true]').length === 1);
      assert.equal(await target.getAttribute('aria-selected'), 'true');
      assert.equal(await page.evaluate(() => window.originalFeed === document.getElementById('messages')), true);
    };
    try {
      await page.goto(feed);
      await feedTab.waitFor();
      await page.evaluate(() => { window.originalFeed = document.getElementById('messages'); });
      await selected(feed, feedTab);
      assert.equal(await link.evaluate(node => node.tagName), 'A');
      assert.equal(await link.evaluate(node => node.href), agents);
      const initial = await page.evaluate(() => history.length);
      await press(link);
      await loaded(page);
      await press(link);
      await loaded(page);
      assert.equal(await page.evaluate(() => history.length), initial + 1);
      await page.screenshot({ path: join(output, width + '-agents.png') });
      await press(wiki);
      await selected(knowledge, wiki);
      assert.equal(await page.evaluate(() => history.length), initial + 2);
      await page.goBack();
      await loaded(page);
      await page.goBack();
      await selected(feed, feedTab);
      await page.goForward();
      await loaded(page);
      await page.goForward();
      await selected(knowledge, wiki);
      await press(link);
      await loaded(page);
      await press(feedTab);
      await selected(feed, feedTab);
      if (!phone) {
        await link.press('Space');
        await loaded(page);
        await link.press('ArrowLeft');
        await selected(feed, feedTab);
        await feedTab.press('ArrowRight');
        await loaded(page);
        await link.press('End');
        await selected(knowledge, wiki);
        await wiki.press('Home');
        await selected(feed, feedTab);
        await link.press('Enter');
        await loaded(page);
        await press(feedTab);
        await selected(feed, feedTab);
        for (const gesture of ['Meta', 'Control', 'middle', 'right']) {
          // Some native combinations stay in the OS or automation shell. Observe
          // the browser event after the app handled it, without canceling it.
          const probe = await context.newPage();
          await probe.goto(feed);
          const anchor = tab(probe);
          await probe.getByRole('tab', { name: 'Agents', exact: true }).waitFor();
          const href = await anchor.evaluate(node => node.href);
          const events = [];
          await probe.exposeFunction('recordPress', detail => events.push(detail));
          await anchor.evaluate(node => {
            for (const type of ['click', 'auxclick', 'contextmenu', 'mousedown', 'mouseup'])
              node.addEventListener(type, event => window.recordPress({ type, meta: event.metaKey, ctrl: event.ctrlKey,
                button: event.button, prevented: event.defaultPrevented }));
          });
          const requireTab = process.platform === 'darwin' && gesture === 'Meta' ||
            engine === 'chromium' && (gesture === 'middle' || process.platform !== 'darwin' && gesture === 'Control');
          await probe.waitForLoadState('networkidle');
          const [opened] = await Promise.all([
            context.waitForEvent('page', { timeout: requireTab ? 12000 : 800 }).catch(error => {
              if (requireTab || error.name !== 'TimeoutError') throw error;
              return null;
            }),
            anchor.click(gesture === 'middle' || gesture === 'right' ? { button: gesture } : { modifiers: [gesture] }),
          ]);
          const destination = opened ?? await context.newPage();
          if (opened || gesture === 'Meta' || gesture === 'right') assert.equal(probe.url(), feed);
          if (!opened) await destination.goto(href);
          await loaded(destination);
          if (probe.url() === agents) await loaded(probe);
          const actions = events.filter(e => ['click', 'auxclick', 'contextmenu'].includes(e.type));
          assert.ok(actions.some(e => gesture === 'Meta' ? e.meta : gesture === 'Control' ? e.ctrl : e.button === (gesture === 'middle' ? 1 : 2)));
          assert.deepEqual(actions.filter(e => e.prevented), []);
          report.gestures.push({ gesture, nativeTab: Boolean(opened), events, source: probe.url(), destination: destination.url() });
          await Promise.all([destination, probe].map(p => p.waitForLoadState('networkidle')));
          await destination.close();
          await probe.close();
        }
      }
      const direct = await context.newPage();
      const finishReport = watchAgentsReport(direct);
      await direct.goto(agents);
      await loaded(direct);
      await finishReport();
      await direct.waitForLoadState('networkidle');
      await direct.reload();
      await loaded(direct);
      await press(direct.getByRole('tab', { name: 'Feed', exact: true }));
      await direct.waitForURL(feed);
      await direct.goBack();
      await loaded(direct);
      assert.equal(await direct.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await direct.waitForLoadState('networkidle');
      report.runs.push({ width, ok: true });
    } catch (error) {
      report.failure = { width, url: page.url(), error: error.stack };
      await page.screenshot({ path: join(output, width + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  child.stdin.end();
  report.fixture = await fixture.exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null }, fixture.errors());
}
