import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, only] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  for (const [surface, launcher, width] of [['desktop', chromium, 1280], ['phone', webkit, 390]]) {
    if (only && only !== surface) continue;
    const phone = surface === 'phone';
    const browser = await launcher.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      for (const dismiss of [false, true]) {
        const label = surface + (dismiss ? '-hidden-preview' : '-last-ask');
        const topic_id = 'answer-counts-' + label;
        await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Workshop plans' }] });
        const post = async (words, post_args) => {
          const result = await control({ method: 'agent_message', operation_id: topic_id + '-' + words,
            topic_id, sender: agent, join: true, read: true, whole_topic: true, body: words,
            post_args: { divergence_reason: 'A separate dossier in the workshop.', ...post_args } });
          assert.equal(result.status, 'committed', JSON.stringify(result));
          return result.result.message_id;
        };
        let preview;
        if (dismiss) {
          preview = await post('Review the older drawing');
          const covered = await control({ method: 'stack_act', operation_id: topic_id + '-cover',
            sender: actor, kind: 'stack.cover', message_id: preview,
            args: { payload: { kind: 'preview', message_id: preview, text: 'Review the older drawing' } } });
          assert.equal(covered.status, 'committed', JSON.stringify(covered));
          for (let i = 1; i <= 32; i++) await post('Workshop note ' + i);
        }
        const question = 'Which plan should we send?';
        const ask = await post(question, { intent: 'ask', addressees: [actor], ask_wait: {
          root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text: question,
            options: ['Ship', 'Wait'], default: 'Wait', reason: null }],
        } });
        const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone,
          reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light' });
        page.setDefaultTimeout(9000);
        const faults = [];
        page.on('pageerror', error => faults.push(error.message));
        let hold = false, release, releaseCounts, deferred = 0, deferredCounts = 0;
        const gate = new Promise(resolve => { release = resolve; });
        const countsGate = new Promise(resolve => { releaseCounts = resolve; });
        const readsWithCounts = new Set(['topic_dossier_counts', 'topic_dossiers', 'topic_unread', 'topic_opening']);
        await page.route('**/api/view', async route => {
          if (hold && readsWithCounts.has(route.request().postDataJSON()?.name)) {
            deferredCounts++;
            await countsGate;
          } else if (hold) {
            deferred++;
            await gate;
          }
          return route.continue();
        });
        try {
          await page.goto(origin + '/?topic=' + topic_id);
          await page.locator('body[data-ready=true]').waitFor();
          const chip = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
          const press = target => phone ? target.tap() : target.click();
          const waiting = n => chip.and(page.locator(`[aria-label="${phone ? `For you · ${n}` : `${n} for you`}"]`)).waitFor();
          await waiting(dismiss ? 2 : 1);
          if (dismiss) {
            if (phone) await chip.and(page.locator('[aria-haspopup=dialog]')).waitFor();
            await press(chip);
            const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
            await press(panel.locator(`[data-dossier="${preview}"] .for-you-dismiss`));
            await waiting(1);
            if (!phone) await press(panel.getByRole('button', { name: 'Minimize', exact: true }));
            await press(panel.getByRole('button', { name: phone ? 'Close For you' : 'Close window', exact: true }));
            await panel.waitFor({ state: 'hidden' });
          }
          const group = page.locator('#messages .dossier-cover').getByRole('group', { name: question, exact: true });
          const button = group.getByRole('button', { name: 'Ship', exact: true });
          await button.waitFor();
          const saved = page.waitForResponse(response => {
            const request = response.request();
            if (!request.url().endsWith('/api/command')) return false;
            const command = request.postDataJSON();
            return command?.kind === 'message.choose' && command.target.message_id === ask;
          });
          const countRead = page.waitForRequest(request => request.url().endsWith('/api/view') &&
            readsWithCounts.has(request.postDataJSON()?.name)).catch(() => null);
          hold = true;
          await press(button);
          assert.equal((await (await saved).json()).status, 'committed');
          await chip.waitFor({ state: 'hidden', timeout: 2500 });
          const updatedTopic = page.waitForResponse(async response => {
            if (!response.ok() || !response.url().endsWith('/api/view') ||
                response.request().postDataJSON()?.name !== 'topic') return false;
            const { topic } = await response.json();
            return topic?.id === topic_id && !topic.asks.some(entry => entry.message_id === ask);
          });
          release();
          await updatedTopic;
          assert.ok(await countRead, 'the page requests a separate count refresh');
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await chip.isVisible(), false, 'a fresh topic cannot revive the held count');
          assert.ok(deferredCounts > 0, 'at least one count read is still held');
          assert.deepEqual(faults, []);
          await page.screenshot({ path: join(output, label + '.png') });
          results.push({ label, ask, preview, deferred, deferredCounts, hiddenAfterTopicRefresh: true });
          await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
          console.log(label + ' passed');
        } finally {
          hold = false;
          release();
          releaseCounts();
          await page.close();
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
