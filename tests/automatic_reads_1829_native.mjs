// An isolated Core, with just the first sighting and its two receipt reads
// lost. Run with the control as cwd and --control to capture the old notice.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, ...flags] = process.argv.slice(2);
const baseline = flags.includes('--control');
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const unconfirmed = { status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED', message: 'Unconfirmed' } } };
const results = [];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const name = look + '-' + width, topic = 'read-' + name;
    const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop', participants: [agent] }] });
    const root = created.result.message_id;
    const post = async (operation, body) => {
      const saved = await control({ method: 'agent_message', sender: agent, topic_id: topic, source: 'topic',
        operation_id: topic + '-' + operation, reply_to: root, reply_without_quote: 'Fixture observation.',
        body, addressees: [actor] });
      assert.equal(saved.status, 'committed');
      return saved.result.message_id;
    };
    const original = await post('first', 'The reading room is open.');
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      reducedMotion: 'reduce', hasTouch: width === 390, isMobile: width === 390 });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const result = { name, writes: [], reads: 0, confirmed: [], errors: [] };
    results.push(result);
    page.on('pageerror', error => result.errors.push(error.message));
    const capture = phase => page.screenshot({ path: join(out, name + '-' + phase + '.png'), animations: 'disabled' });
    const release = Promise.withResolvers();
    try {
      await page.addInitScript(look => {
        localStorage.setItem('theseus-look', look);
        window.readNotices = [];
        new MutationObserver(records => {
          for (const row of records) for (const node of row.addedNodes) {
            if (node.matches?.('.command-check') || node.textContent?.includes('Couldn’t confirm marking the topic read'))
              window.readNotices.push(node.textContent);
          }
        }).observe(document, { childList: true, subtree: true });
      }, look);
      await page.route('**/api/command*', async route => {
        const request = route.request().postDataJSON();
        if (request.kind !== 'topic.read_through' || request.target.topic_id !== topic ||
            !request.args.seen_revisions) return route.continue();
        result.writes.push(request);
        if (result.writes.length === 1) return route.fulfill(unconfirmed);
        await release.promise;
        const response = await route.fetch();
        const receipt = await response.json();
        result.confirmed.push(receipt);
        return route.fulfill({ response });
      });
      await page.route('**/api/view*', async route => {
        const { name, args } = route.request().postDataJSON();
        if (name === 'operation' && args.operation_id === result.writes[0]?.operation_id) {
          ++result.reads;
          return route.fulfill(unconfirmed);
        }
        return route.continue();
      });
      const failedTwice = page.waitForResponse(response => response.url().includes('/api/view') &&
        response.request().postDataJSON().name === 'operation' && result.reads === 2);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const stack = page.locator('#messages .reply-stack[data-dossier="' + root + '"]');
      const show = async id => {
        const toggle = stack.locator(':scope > .stack-toggle');
        if (await toggle.getAttribute('data-state') !== 'open') await toggle.click();
        const preview = stack.locator('.message-card[data-id="' + id + '"] .message-preview').first();
        await preview.waitFor();
        await preview.scrollIntoViewIfNeeded();
      };
      await show(original);
      await failedTwice;
      assert.equal(result.writes[0].args.seen_revisions[original], 1);
      const check = page.getByRole('button', { name: 'Check again', exact: true });
      if (baseline) await page.getByText(/Check again to see whether it saved/).first().waitFor();
      await capture('unconfirmed');
      assert.equal(await check.count(), baseline ? 1 : 0);
      const next = await post('second', 'A new lamp arrived.');
      release.resolve();
      await show(next);
      const editor = page.locator('#inline-writing-body');
      await editor.fill('A draft for the workshop');
      if (await page.locator('#rail-open').isVisible()) await page.locator('#rail-open').click();
      await page.locator('#settings-open').click();
      await page.locator('#settings-dialog[open]').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#settings-dialog').waitFor({ state: 'hidden' });
      if (width === 390) await page.keyboard.press('Escape');
      assert.equal(await editor.inputValue(), 'A draft for the workshop');
      const messages = async () => (await control({ method: 'agent_view', actor, name: 'topic_messages',
        args: { topic_id: topic, limit: 50 } })).items;
      for (const id of [original, next]) {
        // The old notice takes up enough phone space to push a reply offscreen.
        // Wait for Core's receipt after actual exposure, independent of UI speed.
        await show(id);
        const receipt = () => result.confirmed.find(answer => answer.result?.seen_revisions?.[id] === 1);
        if (!receipt()) await page.waitForResponse(response =>
          response.url().includes('/api/command') && Boolean(receipt()));
        const answer = receipt();
        assert.equal(answer?.status, 'committed', id);
        assert.notEqual(answer.operation_id, result.writes[0].operation_id);
        assert.equal((await messages()).find(item => item.id === id).unread, false);
      }
      result.notices = await page.evaluate(() => window.readNotices);
      assert.equal(Boolean(result.notices.length), baseline);
      assert.equal(await check.count(), baseline ? 1 : 0);
      assert.equal(result.reads, 2);
      await capture('confirmed');
      if (!await page.locator('#settings-open').isVisible()) await page.locator('#rail-open').click();
      const disclosure = page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]');
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
      await page.locator('#outline a[data-topic-id="t1"]').click();
      await page.waitForURL(url => url.searchParams.get('topic') === 't1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.deepEqual(result.errors, []);
      console.log(name, 'passed');
    } catch (error) {
      result.failure = error.stack;
      await capture('failed');
      throw error;
    } finally {
      release.resolve();
      await context.close();
    }
  }
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ version, results, ended, stderr: errors() }, null, 2));
}
