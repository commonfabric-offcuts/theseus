import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const label = width + '-' + colorScheme;
    const topic = 'dossier-attention-' + label;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station transfer' }] });
    const sent = await control({
      method: 'agent_message', operation_id: topic + '-root', topic_id: topic,
      source: 'topic', join: true, sender: agent, addressees: [actor], intent: 'tell',
      divergence_reason: 'A separate dossier for the transfer fixture.',
      body: 'The afternoon crew cleared the platform for your transfer. The next connection is at 2 PM.',
    });
    assert.equal(sent.status, 'committed', JSON.stringify(sent));
    const id = sent.result.message_id;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, reducedMotion: 'reduce' });
    let releaseReport;
    const held = new Promise(resolve => { releaseReport = resolve; });
    const reports = [];
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      await context.route('**/*', async route => {
        const request = route.request();
        if (new URL(request.url()).origin !== origin) return route.abort();
        let command;
        try { command = request.postDataJSON(); } catch {}
        if (command?.kind === 'topic.read_through' && command.target.topic_id === topic) {
          reports.push(command);
          await held;
        }
        await route.continue();
      });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.setDefaultTimeout(12_000);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const dossier = page.locator(`#messages .reply-stack[data-stack="${id}"]`);
      const badge = dossier.locator('.stack-head .stack-new-action');
      const card = dossier.locator(`.message-card[data-id="${id}"]`);
      await badge.waitFor();
      assert.equal(await badge.count(), 1);
      assert.equal((await badge.textContent()).trim(), '· 1 for you');
      assert.equal(await card.getAttribute('data-read'), null);
      await page.screenshot({ path: join(output, label + '-count.png') });
      await card.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.hasFocus() && document.visibilityState === 'visible');
      releaseReport();
      await badge.waitFor({ state: 'detached' });
      assert.equal(await card.getAttribute('data-read'), null, 'seeing it keeps the visit look');
      assert.ok(reports.length, 'the existing on-screen report ran');
      assert.deepEqual(pageErrors, []);
      console.log(label + ': one count, confirmed on-screen read clears it, card appearance retained');
    } finally {
      releaseReport();
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  if (result.code !== 0) process.stderr.write(errors());
}
