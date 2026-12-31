// Run against both checkouts with the same driver. Pass ENGINE OUT [--control].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [engine, out] = process.argv.slice(2);
const before = process.argv.includes('--control');
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE || 'playwright-core')[engine];
await mkdir(out, { recursive: true });
const build = pencilBuild(['topic-header-bar.mjs', 'for-you-window.mjs', 'stack-look.css']);
const report = { engine, before, results: [], differences: [], errors: [], rail: [], served: {} };
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
report.version = browser.version();

async function check(width, scenario, owner, ids, otherAsk) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: phone, isMobile: phone,
    colorScheme: phone ? 'dark' : 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push({ width, scenario, message: error.message }));
  const chip = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
  const press = target => phone ? target.tap() : target.click();
  const future = scenario !== 'action';
  const visible = scenario === 'ask' || scenario === 'mixed';
  const label = scenario === 'mixed' ? '1 for you · 1 answer' : phone ? 'For you · 1' : '1 for you';
  const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window[role=dialog]');
  const shot = tag => page.screenshot({ path: join(out, width + '-' + scenario + '-' + tag + '.png') });
  // Keep the Core waits and real snoozes. Vary the other projections independently
  // so an unrelated wait or a scheduled event cannot satisfy the live check.
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    const readerPage = name === 'coming_up' && args.scope === 'reader';
    const counts = ['answer', 'mixed'].includes(scenario) &&
      ['topic_opening', 'topic_dossiers', 'topic_dossier_counts', 'topic_unread'].includes(name);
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
      const tally = name === 'topic_opening' ? json.feed?.counts : json.counts ?? json.agent_attention;
      if (tally) tally.answer_count = 1;
      if (scenario === 'mixed') {
        // Core cannot enumerate the answers for a dossier with a manual wait and an Ask.
        for (const root of tally?.waiting_roots ?? []) root.answers = null;
      }
    } else {
      if (!future || scenario === 'scheduled') delete json.snoozed;
      if (['action', 'failed', 'other-outcome'].includes(scenario)) {
        json.action_notices = [{ workspace_id: scenario === 'other-outcome' ? 'w2' : 'w1',
          topic_id: scenario === 'action' ? 't1' : 't2', root_id: ids.go, reply_id: ids.short, owner: 'agent-a', action_id: 'catalogue',
          text: 'Send the catalogue', outcome: scenario === 'failed' ? 'failed' : 'done' }];
      } else if (scenario === 'checking') {
        json.checking_count = 1;
        json.checking = [{ topic_id: 't2', text: 'Print the catalogue?', question_id: ids.go, ask_id: ids.short,
          author_id: 'agent-a', sent_ms: Date.now() - 60000 }];
      } else if (scenario === 'deadline') {
        json.wiki_deadline_count = 1;
        json.items.push({ workspace_id: 'w1', topic_id: 't2', title: 'Exhibition',
          wait: { kind: 'release', text: 'Comment by today' },
          wiki_deadline: { id: 'deadline', date_ms: Date.now(), fact_id: 'catalogue' } });
      } else if (scenario === 'other-ask') {
        json.items.push({ ...otherAsk, topic_id: 't2', topic_title: 'Elsewhere' });
        json.count++;
      } else if (scenario === 'answer' || scenario === 'mixed') {
        json.answer_count = 1;
        json.answers = [{ message_id: ids.short, revision: 1, author_id: 'agent-a', workspace_id: 'w1',
          topic_id: 't1', topic_title: 'Spring exhibition', question: 'Where is the catalogue?',
          excerpt: 'The catalogue is on the shelf.', label: 'Archive' }];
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
    report.served[width] ??= await verifyPencilBuild(page, build);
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
      if (!visible && !before) {
        await chip.evaluate(element => element.click());
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
        assert.equal(await panel.isVisible(), false);
        assert.notEqual(await chip.getAttribute('aria-expanded'), 'true');
      }
      if (!shown || !visible) continue;
      if (phone) {
        step.tap = await chip.evaluate(button => {
          const { x, y, width, height } = button.getBoundingClientRect();
          const hit = [1, height / 2, height - 1].every(offset =>
            button.contains(document.elementFromPoint(x + width / 2, y + offset)));
          return { width, height, hit };
        });
        assert.ok(step.tap.hit && step.tap.width >= 44 && step.tap.height >= 44, JSON.stringify(step));
      }
      await press(chip);
      await panel.waitFor();
      if (!phone) await panel.and(page.locator('[data-folded=false]')).waitFor();
      assert.equal(await chip.getAttribute('aria-expanded'), 'true');
      await panel.locator(`[data-dossier="${ids.go}"]`).waitFor();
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
    if (!visible && scenario !== 'other-outcome') {
      if (phone) {
        await press(page.locator('#rail-open'));
        await press(page.locator('#rail .ol-for-you'));
      } else {
        await press(page.locator('.wh-upcoming-more').first());
      }
      await panel.waitFor();
      if (scenario === 'snoozed' || scenario === 'scheduled') {
        const fold = panel.locator('.for-you-snoozed');
        const total = scenario === 'scheduled' ? 1 : 5;
        await fold.locator('h3 button[aria-expanded=true]').filter({ hasText: 'Coming up · ' + total }).waitFor();
        assert.equal(await fold.locator('.snoozed-row:visible').count(), total);
        assert.equal(await panel.locator('.for-you-list-row').count(), 0);
      }
      if (scenario === 'action' || scenario === 'failed') await panel.locator('.for-you-action-notice').waitFor();
      if (scenario === 'checking') await panel.locator('.for-you-checking summary').waitFor();
      if (scenario === 'deadline') await panel.locator('.for-you-deadline').waitFor();
      if (scenario === 'answer') await panel.locator('.for-you-answer').filter({ hasText: 'on the shelf' }).waitFor();
      if (scenario === 'other-ask') await panel.locator(`[data-dossier="${otherAsk.root_id}"]`).waitFor();
      if (!before) assert.equal(await chip.isHidden(), true);
      report.rail.push({ width, scenario });
      await shot('rail');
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
      const otherAsk = (await control({ method: 'view' })).items.find(row => row.root_id === ids.go);
      assert.ok(otherAsk);
      const until = await control({ method: 'snooze', card: 'go', hours: 2 });
      assert.equal(await control({ method: 'rest' }), 5);
      for (const scenario of ['snoozed', 'scheduled', 'other-outcome', 'action', 'failed', 'checking', 'deadline', 'answer', 'other-ask'])
        await check(width, scenario, owner, ids, otherAsk);
      await control({ method: 'wake', card: 'go', until });
      await check(width, 'ask', owner, ids);
      await check(width, 'mixed', owner, ids);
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
