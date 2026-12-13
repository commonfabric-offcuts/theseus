import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode = 'verify'] = process.argv.slice(2);
assert.ok(output && ['verify', 'trace'].includes(mode));
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const fixture = fixtureControl(child);
const results = [];

async function traceFile(session, path) {
  const completed = new Promise(resolve => session.once('Tracing.tracingComplete', resolve));
  await session.send('Tracing.end');
  const { stream } = await completed;
  const file = createWriteStream(path);
  try {
    let done = false;
    while (!done) {
      const { data, eof, base64Encoded } = await session.send('IO.read', { handle: stream });
      if (!file.write(Buffer.from(data, base64Encoded ? 'base64' : 'utf8'))) await once(file, 'drain');
      done = eof;
    }
  } finally {
    file.end();
    await once(file, 'finish');
    await session.send('IO.close', { handle: stream });
  }
}

try {
  const { origin } = await fixture.control({ method: 'ready' });
  for (const pickerOpen of [false, true]) {
    const topic = 'agents-arrivals-907-' + (pickerOpen ? 'picker' : 'normal');
    const report = { pickerOpen, operations: [], errors: [] };
    results.push(report);
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    let trace;
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.addInitScript(() => {
      const longTasks = [];
      const observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) longTasks.push({ start: entry.startTime, duration: entry.duration });
      });
      observer.observe({ type: 'longtask', buffered: true });
      const resizeErrors = [];
      window.addEventListener('error', event => {
        if (/ResizeObserver/i.test(event.message)) resizeErrors.push(event.message);
      });
      window.rosterArrivalProbe = { longTasks, resizeErrors };
    });
    try {
      await fixture.control({ method: 'navigation_topics', topics: [{
        id: topic, title: 'Topic roster and new dossiers', participants: ['aim-core', 'aim-ux'],
      }] });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await page.getByRole('tab', { name: /^Agents/ }).click();
      await page.locator('body[data-topic-agents]').waitFor();
      await page.locator('#messages').waitFor({ state: 'hidden' });
      const card = id => page.locator(`#team-page .team-grid [data-team-actor="${id}"]`);
      await card('aim-core').waitFor();
      await card('aim-ux').waitFor();

      const picker = page.locator('.topic-header-roster .topic-add-row');
      if (pickerOpen) {
        await page.getByRole('button', { name: 'Add to this topic', exact: true }).click();
        await picker.waitFor();
      }
      if (mode === 'trace') {
        trace = await context.newCDPSession(page);
        await trace.send('Tracing.start', { transferMode: 'ReturnAsStream',
          categories: 'devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline' });
      }
      const started = await page.evaluate(() => performance.mark('rank-907-start').startTime);
      const roster = async (member, present) => {
        const receipt = await fixture.control({ method: 'topic_participation', topic_id: topic, member, present,
          operation_id: topic + '-' + member + '-' + present });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        report.operations.push({ member, present });
      };
      await roster('aim-lead', true);
      if (!pickerOpen) {
        await roster('aim-spec', true);
        await roster('aim-ux', false);
      }
      const { result, status } = await fixture.control({ method: 'agent_message', topic_id: topic, sender: 'aim-core',
        source: 'topic', body: 'A new independent dossier just arrived.', operation_id: topic + '-dossier',
        divergence_reason: 'Isolated fixture for the Agents arrival.' });
      assert.equal(status, 'committed');
      const root = result.message_id;
      if (pickerOpen) {
        await roster('aim-ux', false);
        await roster('aim-spec', true);
      }
      await card('aim-lead').waitFor();
      await card('aim-spec').waitFor();
      await card('aim-ux').waitFor({ state: 'detached' });
      assert.equal(await page.locator('#messages').isVisible(), false);
      const arrival = page.getByRole('button', { name: /Read 1 new message.*in Feed/ });
      await arrival.waitFor();
      if (pickerOpen) assert.equal(await picker.isVisible(), true);
      await page.screenshot({ path: join(output, (pickerOpen ? 'picker' : 'normal') + '-agents.png') });
      await page.evaluate(() => performance.mark('rank-907-return-to-feed'));
      await page.getByRole('tab', { name: 'Feed', exact: true }).click();
      const dossier = page.locator(`#messages .message-card[data-id="${root}"]`);
      await dossier.waitFor();
      const mark = dossier.locator('.message-visit-new, .stack-new-action').or(
        page.locator(`#messages [data-stack="${root}"] .stack-new-action`)).first();
      await mark.waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const metrics = await page.evaluate(since => {
        const { longTasks, resizeErrors } = window.rosterArrivalProbe;
        return { longTasks: longTasks.filter(entry => entry.start >= since), resizeErrors };
      }, started);
      Object.assign(report, metrics, { root, mark: await mark.textContent() });
      assert.deepEqual(report.errors, []);
      assert.deepEqual(metrics.resizeErrors, []);
      assert.ok(metrics.longTasks.every(task => task.duration <= 200), JSON.stringify(metrics.longTasks));
    } finally {
      if (trace) await traceFile(trace, join(output, (pickerOpen ? 'picker' : 'normal') + '-trace.json'));
      await context.close();
    }
  }
} finally {
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  await browser.close();
  child.stdin.end();
  await fixture.exit;
}
