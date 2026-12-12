import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output, selected] = process.argv.slice(2);
await mkdir(output, { recursive: true });
for (const phone of [false, true]) {
  const device = phone ? 'phone' : 'desktop';
  if (selected && selected !== device) continue;
  const browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
  try {
    for (const manager of [true, false]) {
      const label = device + (manager ? '-manager' : '-reader');
      const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', ...manager ? [] : ['--setup-topics-reader']]);
      const fixture = fixtureControl(child);
      const context = await browser.newContext({ viewport: { width: phone ? 390 : 1280, height: 890 },
        isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      const errors = [], reads = [], removals = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (request.method() !== 'POST') return;
        const payload = request.postDataJSON();
        if (payload?.name === 'workspace_team_agent_topics') reads.push(payload.args);
        if (payload?.kind === 'participation.set' && payload.args?.present === false) removals.push(payload);
      });
      const press = control => phone ? control.tap() : control.click();
      const card = page.locator('.team-grid [data-team-actor="agent-a"]');
      const setup = page.locator('.team-inline-setup');
      const dialog = page.getByRole('dialog', { name: 'Topics Builder is in', exact: true });
      const row = title => dialog.locator('.agent-setup-topic').filter({ has: page.getByRole('link', { name: title, exact: true }) });
      const remove = title => dialog.getByRole('button', { name: `Remove Builder from ${title}`, exact: true });
      const activePill = page.locator('.topic-header-roster [data-topic-team="agent-a"]:not(.topic-header-measure *)');
      try {
        const { origin } = await fixture.control({ method: 'ready' });
        await page.goto(origin + (manager ? '/?topic=t1' : '/?team=w1'));
        await page.locator('body[data-ready=true]').waitFor();
        if (manager) {
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          await activePill.waitFor({ state: 'attached' });
          await press(page.getByRole('tab', { name: /^Agents/ }));
          await press(card.getByRole('button', { name: 'Builder', exact: true }));
          await press(page.locator('[data-agent-view="agent-a"]').getByRole('button', { name: 'Agent setup', exact: true }));
        } else {
          await press(card.getByRole('button', { name: 'All topics for Builder', exact: true }));
          const activity = page.locator('dialog[aria-labelledby="agent-card-all-title"][open]');
          await activity.getByRole('heading', { name: /^Topics(?: \(\d+\))? · Builder$/ }).waitFor();
          await press(activity.getByRole('button', { name: 'Close', exact: true }));
          await activity.waitFor({ state: 'detached' });
          await press(card.getByRole('button', { name: 'Setup for Builder', exact: true }));
        }
        const topics = setup.getByRole('button', { name: 'Topics…', exact: true });
        await topics.waitFor();
        assert.deepEqual(reads, [], 'the new read starts when the sheet is requested');
        await press(topics);
        await dialog.waitFor();
        await row('Topic').waitFor();
        await row('Prepare the next build').waitFor();
        assert.deepEqual(reads, [{ workspace_id: 'w1', actor_id: 'agent-a' }]);
        assert.equal(await dialog.getAttribute('aria-labelledby'), 'agent-setup-topics-title');
        const href = await row('Topic').getByRole('link').getAttribute('href');
        assert.equal(new URL(href, origin).searchParams.get('topic'), 't1');
        assert.equal(await row('Topic').locator('time').count(), 1);
        await page.screenshot({ path: join(output, label + '.png') });
        if (manager) {
          const joinedTopic = page.locator('[id$="-joined-topics"] a[href^="?topic=t1"]');
          await joinedTopic.waitFor({ state: 'attached' });
          let refuse = true, releaseTopic;
          const topicGate = new Promise(resolve => { releaseTopic = resolve; });
          let holdTopic = false;
          await page.route('**/api/command', async route => {
            const req = route.request().postDataJSON();
            if (!refuse || req?.kind !== 'participation.set') return route.continue();
            refuse = false;
            return route.fulfill({ status: 403, json: { instance_id: req.instance_id, operation_id: req.operation_id,
              kind: req.kind, recorded: true, status: 'rejected', error: { code: 'FORBIDDEN', message: 'This topic is managed elsewhere.' } } });
          });
          await page.route('**/api/view', async route => {
            const req = route.request().postDataJSON();
            if (holdTopic && (req?.name === 'workspace_team_agent_dossiers' ||
                req?.name === 'topic' && req.args?.topic_id === 't1')) await topicGate;
            return route.continue();
          });
          try {
            await press(remove('Topic'));
            await dialog.getByRole('status').filter({ hasText: 'This topic is managed elsewhere.' }).waitFor();
            await row('Topic').waitFor();
            holdTopic = true;
            await press(remove('Topic'));
            await row('Topic').waitFor({ state: 'detached' });
            await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
            await page.locator('.topic-header-bar[data-pinned]').waitFor({ state: 'detached' });
            await activePill.waitFor({ state: 'detached' });
            await page.locator('.topic-agent-roster button[aria-label="Add Builder"]').waitFor({ state: 'attached' });
            assert.equal(await dialog.isVisible(), true, 'removing from the open topic keeps the sheet open');
            await press(dialog.getByRole('button', { name: 'Close', exact: true }));
            await dialog.waitFor({ state: 'detached' });
            assert.equal(await joinedTopic.count(), 0, 'the agent page forgets the membership before its next read');
            await page.screenshot({ path: join(output, label + '-after-close.png') });
            await press(topics);
            await row('Prepare the next build').waitFor();
          } finally {
            holdTopic = false;
            releaseTopic();
          }
          const versions = await fixture.control({ method: 'setup-topics-concurrent-update' });
          await press(remove('Prepare the next build'));
          await dialog.getByRole('status').filter({ hasText: 'Not in any topics' }).waitFor();
          assert.deepEqual(removals.filter(req => req.target.topic_id === 'build-topic').map(req => req.expected.topic_revision),
            [versions.previous, versions.current]);
          await page.screenshot({ path: join(output, label + '-empty.png') });
        } else {
          assert.equal(await dialog.getByRole('button', { name: /^Remove/ }).count(), 0);
          assert.deepEqual(removals, []);
        }
        await press(dialog.getByRole('button', { name: 'Close', exact: true }));
        await dialog.waitFor({ state: 'detached' });
        assert.deepEqual(errors, []);
        console.log(`PASS ${label}`);
      } catch (error) {
        await page.screenshot({ path: join(output, label + '-failure.png') }).catch(() => {});
        throw error;
      } finally {
        await context.close();
        child.stdin.end();
        assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
      }
    }
  } finally { await browser.close(); }
}
