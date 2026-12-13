import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && process.env.AIM_CHROME && process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
let browser;

const commit = reply => {
  assert.equal(reply.status, 'committed', JSON.stringify(reply));
  return reply.result;
};

try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = engine === 'webkit' ? await webkit.launch()
    : await chromium.launch({ executablePath: process.env.AIM_CHROME });

  for (const [name, count] of [['short', 2], ['long', 6], ['note', 2], ['design', 2]]) {
    const topic = 'floating-composer-985-' + name;
    for (const receipt of await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Shipping notes' }] })) commit(receipt);
    for (let number = 1; number < count; number++) {
      const short = 'A brief record for the shift.';
      const body = name === 'long' ? Array.from({ length: 8 }, () => short).join('\n\n') : short;
      commit(await control({ method: 'agent_message', sender: actor, topic_id: topic, whole_topic: true,
        body, operation_id: topic + '-' + number, post_args: { divergence_reason: 'Separate records for the feed check.' } }));
    }
    const context = await browser.newContext({ viewport: { width: 1400, height: 800 }, deviceScaleFactor: 1 });
    const run = { name, pageErrors: [] };
    report.cases.push(run);
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => run.pageErrors.push(error.message));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const cards = page.locator('#messages > .reply-stack');
      await cards.nth(count - 1).waitFor({ state: 'attached' });
      assert.equal(await cards.count(), count);
      if (name === 'long') assert(await page.evaluate(() => document.scrollingElement.scrollHeight > innerHeight + 200));
      run.resting = await cards.first().evaluate(card => ({
        top: card.getBoundingClientRect().top, y: scrollY, padding: card.parentElement.style.paddingTop,
      }));
      assert.equal(run.resting.y, 0);
      assert.equal(run.resting.padding, '');
      assert(run.resting.top >= 0 && run.resting.top < 800);
      await page.keyboard.press('Meta+Enter');
      const sheet = page.locator('#new-message-sheet[open]');
      const field = sheet.locator('#inline-writing-body');
      await field.waitFor();
      if (name === 'note') {
        await page.keyboard.press('Alt+n');
        assert.equal(await sheet.locator('#inline-kind-note-card').getAttribute('aria-selected'), 'true');
      }
      if (name === 'design') {
        const design = sheet.locator('#inline-design');
        await design.click();
        assert.equal(await design.getAttribute('aria-pressed'), 'true');
        await field.click();
      }
      assert.equal(await field.inputValue(), '', 'start with an empty composer and no retained height');
      assert.equal(await field.evaluate(node => node === document.activeElement), true);
      await pause(350);

      const measure = () => field.evaluate(node => {
        const feed = document.getElementById('messages');
        const card = feed.querySelector(':scope > .reply-stack');
        return { top: card.getBoundingClientRect().top, y: scrollY,
          padding: feed.style.paddingTop, fieldHeight: node.getBoundingClientRect().height,
          sheetHeight: node.closest('dialog').getBoundingClientRect().height, value: node.value,
          caret: node.selectionEnd, focused: document.activeElement === node };
      });
      run.before = await measure();
      await page.screenshot({ path: join(output, name + '-before.png') });

      // No pointer or resetting key is used once the field owns the keys.
      const words = 'the next shipment is due at the station before the morning shift ';
      const requireGrowth = name === 'short' || name === 'long';
      let writing = '';
      for (let chunk = 0; chunk < 7; chunk++) {
        writing += words;
        await page.keyboard.type(words, { delay: 12 });
        await pause(140);
        run.afterWriting = await measure();
        run.grew = run.afterWriting.fieldHeight > run.before.fieldHeight + 10 &&
          run.afterWriting.sheetHeight > run.before.sheetHeight + 10;
        // Note and Design use different sheet layouts. Exercise the same
        // uninterrupted passage even if the sheet has room for it already.
        if (run.grew || !requireGrowth && chunk === 4) break;
      }
      if (requireGrowth) assert.ok(run.grew, 'the field and floating sheet both grew after wrapping');
      const later = 'the gate is still open';
      writing += later;
      await page.keyboard.type(later, { delay: 22 });
      await pause(180);
      run.after = await measure();
      await page.screenshot({ path: join(output, name + '-after.png') });
      assert.equal(run.after.value, writing);
      assert.equal(run.after.caret, writing.length);
      assert.equal(run.after.focused, true);
      run.steady = [run.before, run.afterWriting, run.after].every(sample => sample.padding === '' &&
        Math.abs(sample.top - run.resting.top) <= 1 && sample.y === 0);
    } finally { await context.close(); }
  }
  assert.ok(report.cases.every(run => run.steady),
    JSON.stringify(report.cases.map(({ name, resting, before, afterWriting, after }) => ({
      name, card: [resting.top, before.top, afterWriting.top, after.top], page: [before.y, afterWriting.y, after.y],
      padding: [before.padding, afterWriting.padding, after.padding],
    }))));
  assert.deepEqual(report.cases.flatMap(run => run.pageErrors), []);
  report.passed = true;
} catch (error) {
  report.failure = error.message;
  throw error;
} finally {
  try { await browser?.close(); }
  finally {
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
    await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
}
