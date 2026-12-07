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
    let releaseReport, releaseEditedReport;
    const staleReadCase = label === '390-light' && process.argv.includes('--stale-read');
    const held = new Promise(resolve => { releaseReport = resolve; });
    const editedHeld = new Promise(resolve => { releaseEditedReport = resolve; });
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
          if (staleReadCase && command.args.seen_revisions?.[id] === 2) await editedHeld;
          else await held;
        }
        await route.continue();
      });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.setDefaultTimeout(12_000);
      const sighting = staleReadCase ? page.waitForRequest(request =>
        request.url() === origin + '/api/command' &&
        request.postDataJSON()?.args?.seen_revisions?.[id] === 1) : null;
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
      if (sighting) {
        const old = await sighting, report = old.postDataJSON();
        // A second reader settles the first revision before the author edits.
        const headers = await old.allHeaders();
        const read = await context.request.post(origin + '/api/command', { headers,
          data: { ...report, operation_id: topic + '-other-tab', args: { seq: sent.result.seq } } });
        const otherTab = await read.json();
        assert.equal(otherTab.status, 'committed', JSON.stringify(otherTab));
        assert.equal(otherTab.result.acknowledged, 1);
        const edit = await control({ method: 'agent_edit', operation_id: topic + '-edit',
          sender: agent, message_id: id, body: 'The next connection is at 3 PM.' });
        assert.equal(edit.status, 'committed', JSON.stringify(edit));
        assert.equal(edit.result.unread_again, 1);
        const response = page.waitForResponse(response =>
          response.url() === origin + '/api/command' &&
          response.request().postDataJSON()?.operation_id === report.operation_id);
        releaseReport();
        const answer = await (await response).json();
        assert.deepEqual(answer.result.seen_revisions, {});
        assert.equal(answer.result.acknowledged, 0);
        const item = await control({ method: 'agent_view', actor, name: 'topic_messages',
          args: { topic_id: topic, message_ids: [id] } });
        assert.equal(item.items[0].unread, true, 'the edit is still pending in Core');
        releaseEditedReport();
      } else releaseReport();
      await badge.waitFor({ state: 'detached' });
      if (sighting) {
        assert.ok(reports.some(report => report.args.seen_revisions?.[id] === 2), 'painted revision reported without another gesture');
        console.log(label + ': stale in-flight sighting left the edited delivery pending until the new words painted');
      }
      assert.equal(await card.getAttribute('data-read'), null, 'seeing it keeps the visit look');
      assert.ok(reports.length, 'the existing on-screen report ran');
      assert.deepEqual(pageErrors, []);
      console.log(label + ': one count, confirmed on-screen read clears it, card appearance retained');
    } finally {
      releaseEditedReport();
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
