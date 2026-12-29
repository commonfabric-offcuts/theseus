// Run against both checkouts with the same driver. Pass ENGINE OUT [--control].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [engine, out] = process.argv.slice(2);
const before = process.argv.includes('--control');
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE || 'playwright-core')[engine];
await mkdir(out, { recursive: true });
const report = { engine, before, results: [], differences: [], errors: [] };
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
report.version = browser.version();

async function check(width, scenario, owner, ids) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: phone, isMobile: phone,
    colorScheme: phone ? 'dark' : 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push({ width, scenario, message: error.message }));
  const chip = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
  const press = target => phone ? target.tap() : target.click();
  const future = scenario !== 'action';
  const visible = !['snoozed', 'scheduled', 'other-outcome'].includes(scenario);
  const label = scenario === 'ask' ? (phone ? 'For you · 1' : '1 for you')
    : scenario === 'answer' ? '1 answer for you' : 'For you';
  const shot = tag => page.screenshot({ path: join(out, width + '-' + scenario + '-' + tag + '.png') });
  // Keep the Core waits and real snoozes. Vary the other projections independently
  // so an unrelated wait or a scheduled event cannot satisfy the live check.
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    const readerPage = name === 'coming_up' && args.scope === 'reader';
    const counts = scenario === 'answer' && ['topic_opening', 'topic_dossiers', 'topic_dossier_counts'].includes(name);
    if (!readerPage && !counts && !(name === 'for_you' && args.window && args.releases)) return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    if (readerPage) {
      if (scenario === 'scheduled' || (visible && future)) {
        const scheduled = { kind: 'action', workspace_id: 'w1', topic_id: 't1', topic_title: 'Spring exhibition',
          what: 'Send the catalogue', next_ms: Date.now() + 3600000, waiting: false,
          target: { root_id: ids.go, action_id: 'catalogue', cover_revision: 1 } };
        json.items = scenario === 'scheduled' ? [scheduled] : [...json.items, scheduled];
        json.total = json.items.length;
      } else if (!future) {
        json.items = [];
        json.total = 0;
      }
    } else if (counts) {
      const tally = name === 'topic_opening' ? json.feed?.counts : json.counts;
      if (tally) tally.answer_count = 1;
    } else {
      if (!future || scenario === 'scheduled') delete json.snoozed;
      if (['action', 'failed', 'other-outcome'].includes(scenario)) {
        json.action_notices = [{ workspace_id: scenario === 'other-outcome' ? 'w2' : 'w1',
          topic_id: 't1', root_id: ids.go, reply_id: ids.short, owner: 'agent-a', action_id: 'catalogue',
          text: 'Send the catalogue', outcome: scenario === 'failed' ? 'failed' : 'done' }];
      } else if (scenario === 'checking') {
        json.checking_count = 1;
        json.checking = [{ text: 'Print the catalogue?', question_id: ids.go, ask_id: ids.short,
          author_id: 'agent-a', sent_ms: Date.now() - 60000 }];
      } else if (scenario === 'deadline') {
        json.wiki_deadline_count = 1;
        json.items.push({ workspace_id: 'w1', topic_id: 't1', title: 'Exhibition',
          wait: { kind: 'release', text: 'Comment by today' },
          wiki_deadline: { id: 'deadline', date_ms: Date.now(), fact_id: 'catalogue' } });
      }
    }
    await route.fulfill({ response, json });
  });
  try {
    const [upcoming] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/view') &&
        r.request().postDataJSON().name === 'coming_up' && r.request().postDataJSON().args.scope === 'reader'),
      page.goto(owner + '/?topic=t1'),
    ]);
    await page.locator('body[data-ready=true]').waitFor();
    await chip.waitFor({ state: 'attached' });
    const data = await upcoming.json();
    assert.equal(data.total > 0, future);
    if (future) assert.equal(data.items[0].kind, scenario === 'scheduled' ? 'action' : 'snooze');
    if (future && visible) assert.equal(data.items.at(-1).kind, 'action');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (visible && !before) await chip.and(page.locator('[aria-label="' + label + '"]')).waitFor();
    for (const round of [1, 2]) {
      const shown = await chip.isVisible();
      const actual = shown ? await chip.getAttribute('aria-label') : null;
      const step = { width, scenario, round, shown, label: actual, expected: visible ? label : null };
      report.results.push(step);
      if (shown !== visible || actual !== step.expected) report.differences.push(step);
      if (round === 1) await shot('header');
      if (!visible && !before && phone) {
        await chip.evaluate(element => element.click());
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
        assert.equal(await page.locator('#for-you-sheet[open]').count(), 0);
      }
      if (!shown || !visible) continue;
      await press(chip);
      const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window[role=dialog]');
      await panel.waitFor();
      if (!phone) await panel.and(page.locator('[data-folded=false]')).waitFor();
      assert.equal(await chip.getAttribute('aria-expanded'), 'true');
      if (scenario === 'action' || scenario === 'failed') await panel.locator('.for-you-action-notice').waitFor();
      if (scenario === 'checking') await panel.locator('.for-you-checking summary').waitFor();
      if (scenario === 'deadline') await panel.locator('.for-you-deadline').waitFor();
      if (round === 1) await shot('opened');
      if (phone) {
        await press(panel.getByRole('button', { name: 'Close For you', exact: true }));
      } else {
        // Escape minimizes the desktop window. Its strip still owns the topic scope.
        await page.keyboard.press('Escape');
        const strip = panel.and(page.locator('[data-folded=true]'));
        await press(strip.getByRole('button', { name: 'Close window', exact: true }));
      }
      await panel.waitFor({ state: 'hidden' });
      assert.equal(await chip.getAttribute('aria-expanded'), 'false');
    }
    if (scenario === 'snoozed') {
      if (phone) {
        await press(page.locator('#rail-open'));
        await press(page.locator('#rail .ol-for-you'));
      } else {
        await press(page.locator('.wh-upcoming-more').first());
      }
      const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window[role=dialog]');
      const fold = panel.locator('.for-you-snoozed');
      await fold.locator('h3 button[aria-expanded=true]').filter({ hasText: 'Coming up · 5' }).waitFor();
      assert.equal(await fold.locator('.snoozed-row:visible').count(), 5);
      assert.equal(await panel.locator('.for-you-list-row').count(), 0);
      if (!before) assert.equal(await chip.isHidden(), true);
      await shot('coming-up');
    }
  } catch (error) {
    await shot('failure');
    throw error;
  } finally {
    // Closing For you can refresh its reader page. Let the intercepted reads
    // finish while the response bodies still belong to a live browser context.
    try { await page.unrouteAll({ behavior: 'wait' }); }
    finally { await page.close(); }
  }
}

try {
  for (const width of [1280, 390]) {
    const server = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ask_snooze_1588.py']);
    const { control, exit, errors } = fixtureControl(server);
    try {
      const { owner, ids } = await control({ method: 'ready' });
      const until = await control({ method: 'snooze', card: 'go', hours: 2 });
      assert.equal(await control({ method: 'rest' }), 5);
      for (const scenario of ['snoozed', 'scheduled', 'other-outcome', 'action', 'failed', 'checking', 'deadline', 'answer'])
        await check(width, scenario, owner, ids);
      await control({ method: 'wake', card: 'go', until });
      await check(width, 'ask', owner, ids);
    } finally {
      server.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null }, errors());
    }
  }
  assert.deepEqual(report.errors, []);
  if (!before) assert.deepEqual(report.differences, []);
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
