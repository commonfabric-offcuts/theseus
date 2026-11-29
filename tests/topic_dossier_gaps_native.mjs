import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, ...options] = process.argv.slice(2);
const interrupt = options.includes('--interrupt'), widths = options.includes('--desktop') ? [1280] : [1280, 390];
assert.ok(out);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit } = fixtureControl(fixture);
const report = { cases: [] };
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const topic = 'field-records';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Field records' }] });
  const seeded = [];
  for (let n = 1; n <= 300; n++) {
    const answer = await control({ method: 'agent_message', operation_id: 'dossier-gap-note-' + n, topic_id: topic,
      sender: 'person', whole_topic: true, body: 'Field note ' + String(n).padStart(3, '0') + '\n\nNotes from the site visit.' });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    seeded.unshift(answer.result.message_id);
  }
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of widths) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
      colorScheme: 'light', isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(14000);
    const errors = [];
    let windowConnectionLost = interrupt, lost = 0;
    await page.route('**/api/view', async route => {
      const query = route.request().postDataJSON();
      if (windowConnectionLost && query.name === 'topic_dossier_counts' && query.args.window?.through === null) {
        lost++;
        await route.abort('connectionreset');
      } else await route.continue();
    });
    page.on('pageerror', error => errors.push(error.message));
    const dossiers = id => page.locator('#messages .reply-stack[data-stack="' + id + '"]');
    const responseTo = (name, args) => page.waitForResponse(response => {
      if (new URL(response.url()).pathname !== '/api/view') return false;
      const request = response.request().postDataJSON();
      return request.name === name && args(request.args);
    });
    const press = control => phone ? control.tap() : control.click();
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const earlier = page.getByRole('button', { name: 'Show earlier dossiers', exact: true });
      assert.equal(await page.locator('.topic-dossier-gap').count(), 0);
      let pages = 0, terminal = null;
      while (await earlier.count()) {
        const answered = responseTo('topic_dossiers', args => Array.isArray(args.cursor) && !args.through);
        await press(earlier);
        const pageAnswer = await (await answered).json();
        assert.ok(pageAnswer.dossiers.length > 0);
        await dossiers(pageAnswer.dossiers[0].root_id).waitFor();
        terminal = pageAnswer.next_cursor;
        assert.ok(++pages <= 41, 'the earlier-dossier cursor reaches the end');
      }
      assert.equal(terminal, null);
      assert.ok(pages >= 37);
      if (interrupt) {
        const retry = page.getByRole('button', { name: 'Retry finding missing dossiers', exact: true });
        await retry.waitFor();
        assert.equal(lost, 1, 'the first gap projection response lost its connection');
        assert.equal(await page.locator('.topic-dossier-count').textContent(), '300 of 301 shown');
        assert.equal(await page.locator('.topic-dossier-gap').count(), 0);
        assert.equal(await earlier.count(), 0);
        await retry.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(out, width + '-retry-missing-dossiers.png'), animations: 'disabled' });
        const rechecked = responseTo('topic_dossier_counts', args => args.window?.through === null);
        windowConnectionLost = false;
        await press(retry);
        assert.ok((await (await rechecked).json()).gaps.length);
        await retry.waitFor({ state: 'detached' });
      }
      await page.waitForFunction(() => document.querySelector('.topic-dossier-gap')?.isConnected);
      assert.equal(await page.locator('.topic-dossier-count').textContent(), '300 of 301 shown');
      const gap = page.locator('#messages > .topic-dossier-gap');
      assert.equal(await gap.count(), 1, 'one control for the single evicted dossier');
      assert.match(await gap.textContent(), /^Show 1 dossier from /);
      const anchor = await gap.evaluate(button => button.previousElementSibling?.dataset.stack ?? null);
      assert.equal(await gap.getAttribute('data-dossier-gap'), anchor ?? '');
      assert.ok(anchor === null || seeded.includes(anchor));
      const missing = seeded[anchor === null ? 0 : seeded.indexOf(anchor) + 1];
      assert.ok(missing, 'the gap is against a known neighboring dossier');
      assert.equal(await dossiers(missing).count(), 0, 'the requested dossier left the working set');
      await gap.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(out, width + '-evicted-range.png'), animations: 'disabled' });
      const recovered = responseTo('topic_dossiers', args => Array.isArray(args.through));
      await press(gap);
      const restored = await (await recovered).json();
      assert.deepEqual(restored.dossiers.map(row => row.root_id), [missing]);
      await dossiers(missing).waitFor();
      await page.waitForFunction(id => {
        const box = document.querySelector('#messages .reply-stack[data-stack="' + id + '"]')?.getBoundingClientRect();
        return box && box.bottom > 0 && box.top < innerHeight;
      }, missing);
      assert.equal(await earlier.count(), 0, 'recovery preserves the completed earlier frontier');
      const records = await page.evaluate(() => window[Symbol.for('theseus.topicWorkingSet')]());
      assert.ok(records.fullRecords <= 300, JSON.stringify(records));
      assert.deepEqual(errors, []);
      report.cases.push({ width, pages, anchor, recovered: missing, fullRecords: records.fullRecords, lost });
    } catch (error) {
      await page.screenshot({ path: join(out, width + '-failure.png') }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
