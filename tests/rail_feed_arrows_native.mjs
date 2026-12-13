import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, ...options] = process.argv.slice(2);
assert.ok(out);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { cases: [] };
let browser;

try {
  const { origin, agent } = await control({ method: 'ready' });
  const workspace = 'rail-feed-arrows';
  const topics = Array.from({ length: 14 }, (_, i) => ({
    id: `rail-arrows-${i + 1}`, title: `Field notes ${i + 1}`, workspace_id: workspace,
  }));
  await control({ method: 'navigation_workspaces', workspaces: [{ id: workspace, title: 'Field survey', purpose: 'Native pane navigation fixture' }] });
  await control({ method: 'navigation_topics', topics });
  const phone = options.includes('--phone');
  const projected = phone || options.includes('--projected');
  const start = topics[4], target = projected ? start : topics[7], roots = [];
  for (const body of ['Creek crossing', 'Trail conditions', 'Bridge inspection', 'Equipment returns', 'Water level']) {
    const result = await control({ method: 'agent_message', operation_id: `arrow-case-${roots.length}`,
      topic_id: target.id, sender: agent, source: 'topic', join: true, read: true, body,
      divergence_reason: 'A distinct observation.' });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    roots.push(result.result.message_id);
  }
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  report.browser = browser.version();
  for (const colorScheme of options.includes('--quick') ? ['light'] : ['light', 'dark']) {
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      colorScheme, isMobile: phone, hasTouch: phone });
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const trace = [], pageErrors = [];
    const outcome = page.locator(`#outline .ol-outcome[data-workspace-id="${workspace}"]`);
    const list = outcome.locator('.ol-topic-list');
    const area = outcome.locator('.ol-own');
    const foldBtn = area.locator('button.ol-topic-more');
    const topicRow = id => list.locator(`a[data-topic-id="${id}"]`);
    const snap = name => page.screenshot({ path: join(out, `${colorScheme}-${name}.png`), animations: 'disabled' });
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.addInitScript(() => {
      window.arrowCaseInput = [];
      for (const type of ['click', 'keydown']) window.addEventListener(type, event => {
        window.arrowCaseInput.push({ type, trusted: event.isTrusted, key: event.key,
          topic: event.target.closest('a[data-topic-id]')?.dataset.topicId });
      }, true);
    });
    const record = async action => {
      const state = await page.evaluate(() => {
        const at = document.activeElement;
        const rect = at.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const list = at.closest('.ol-topic-list');
        return { topic: at.closest('#outline a[data-topic-id]')?.dataset.topicId,
          foldToggle: at.matches?.('button.ol-topic-more') ?? false,
          message: at.closest('#messages [data-id]')?.dataset.id,
          focused: at.className, ring: at.matches(':focus-visible'), tabIndex: at.tabIndex,
          lit: [...document.querySelectorAll('#messages [data-id].lit')].map(el => el.dataset.id),
          current: document.querySelector('#outline a[data-topic-id][aria-current=page]')?.dataset.topicId,
          visible: Boolean(hit && at.contains(hit)),
          overflow: list && getComputedStyle(list).overflow };
      });
      trace.push({ action, ...state });
      return state;
    };
    try {
      await page.goto(origin + '/?topic=' + start.id);
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await page.locator('#rail-open').tap();
      await outcome.waitFor();
      if (await outcome.locator('.ol-topics').evaluate(node => node.hidden)) {
        const disclosure = outcome.locator('.ol-disclosure');
        if (phone) await disclosure.tap();
        else await disclosure.click();
      }
      await foldBtn.waitFor({ state: 'visible' });
      assert.equal(await foldBtn.getAttribute('aria-expanded'), 'false');
      // Open the topic fold button so all topics are in the key tree for full-list arrow traversal.
      if (phone) {
        await foldBtn.tap();
        assert.equal(await foldBtn.getAttribute('aria-expanded'), 'true');
        assert.equal(await page.evaluate(() => document.activeElement?.matches('button.ol-topic-more')), true);
        // Step up from "− Show fewer" to target inside the open phone drawer.
        for (let step = 0; step < 20 && await page.evaluate(id => document.activeElement?.dataset.topicId !== id, target.id); step++) {
          await page.keyboard.press('ArrowUp');
        }
      } else {
        await foldBtn.click();
        assert.equal(await foldBtn.getAttribute('aria-expanded'), 'true');
        await topicRow(target.id).click();
      }
      await page.waitForURL(url => url.searchParams.get('topic') === target.id);
      await page.waitForFunction(title => document.querySelector('#topic-title')?.textContent.trim() === title, target.title);
      await page.waitForFunction(({ id, message }) =>
        document.querySelector(`#outline a[data-topic-id="${id}"][aria-current="page"]`) &&
        document.querySelector(`#messages [data-id="${message}"]`), { id: target.id, message: roots.at(-1) });
      await page.waitForFunction(id => document.activeElement?.dataset.topicId === id, target.id);
      const ids = await list.locator(':scope > a[data-topic-id]').evaluateAll(rows => rows.map(row => row.dataset.topicId));
      const index = ids.indexOf(target.id);
      assert.equal(index, projected ? 9 : 6);
      const clicked = await record(phone ? 'tap' : 'click');
      for (const [key, expected] of [['ArrowDown', ids[index + 1]], ['ArrowDown', ids[index + 2]],
        ['ArrowDown', ids[index + 3]], ['ArrowUp', ids[index + 2]]]) {
        await page.keyboard.press(key);
        const state = await record(key);
        assert.equal(state.topic, expected, `${key} reaches the next topic in list order`);
        assert.equal(state.ring, true);
        assert.equal(state.overflow, 'visible', 'the focused topic’s outline is clear');
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await snap('rail-focus');
      if (phone) {
        assert.ok(await page.locator('#rail.open').count(), 'the arrow keys stay within the open drawer');
        for (const state of trace.slice(1)) assert.equal(state.visible, true, `${state.action} keeps the phone topic in view`);
        assert.deepEqual(pageErrors, []);
        continue;
      }
      await page.keyboard.press('ArrowRight');
      const first = await record('enter feed');
      const feedOrder = await page.locator('#messages .reply-stack > [data-id]').evaluateAll(
        entries => entries.filter(entry => entry.getClientRects().length).map(entry => entry.dataset.id));
      const at = feedOrder.indexOf(first.message);
      assert.ok(at >= 0, 'Right enters the feed on a message');
      assert.deepEqual(first.lit, [first.message]);
      const stop = at >= 2 ? -1 : 1;
      const step = stop < 0 ? 'ArrowUp' : 'ArrowDown';
      const opposite = stop < 0 ? 'ArrowDown' : 'ArrowUp';
      for (const [key, offset] of [[step, stop], [step, 2 * stop], [opposite, stop]]) {
        await page.keyboard.press(key);
        const state = await record(key);
        assert.equal(state.message, feedOrder[at + offset], `${key} uses the next consecutive message`);
        assert.deepEqual(state.lit, [state.message]);
        assert.equal(state.ring, true);
      }
      const kept = feedOrder[at + stop];
      await snap('feed-focus');
      await page.keyboard.press('ArrowLeft');
      const back = await record('return to outline');
      assert.equal(back.topic, target.id);
      assert.equal(back.current, target.id);
      assert.equal(back.ring, true);
      assert.equal(back.tabIndex, 0);
      assert.deepEqual(back.lit, []);
      await snap('rail-return');
      await page.keyboard.press('ArrowRight');
      const again = await record('return to feed');
      assert.equal(again.message, kept);
      assert.deepEqual(again.lit, [kept]);
      assert.equal(clicked.ring, true, 'the clicked topic gets the keyboard focus ring');
      assert.equal(clicked.visible, true, 'the clicked topic stays in view as the focus ring appears');
      assert.equal(await page.evaluate(() => window.arrowCaseInput.findLast(event => event.type === 'click')?.topic), target.id,
        'the trusted click reaches the topic itself');
      for (const state of trace.filter(state => state.topic && state.action !== 'click'))
        assert.equal(state.visible, true, `${state.action} keeps ${state.topic} in view`);
      assert.deepEqual(pageErrors, []);
    } catch (error) {
      await snap('failure').catch(() => {});
      report.failure = { colorScheme, error: error.stack };
      throw error;
    } finally {
      const input = await page.evaluate(() => window.arrowCaseInput).catch(() => []);
      report.cases.push({ width: phone ? 390 : 1280, projected, colorScheme, trace, input, pageErrors });
      await context.close();
      assert.ok(input.every(event => event.trusted), 'clicks and arrow presses are native');
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: browser ? !browser.isConnected() : null, fixture: await exit, errors: errors() };
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
