// Run against each checkout's web build and isolated Core. Supply OUT [control|candidate] [filter].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode = 'candidate', filter = ''] = process.argv.slice(2);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = fileURLToPath(new URL('./fixtures/scheduled_asks_1756.py', import.meta.url));
const build = pencilBuild(['for-you-window.mjs', 'dossier-cover.mjs', 'stack-look.css', 'wiki-page-frame.mjs']);
await mkdir(out, { recursive: true });

async function exercise(browser, key, width, look) {
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', fixture]);
  const { control, exit, errors } = fixtureControl(child);
  const snapshot = () => control({ method: 'snapshot' });
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 980 },
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
  page.setDefaultTimeout(8000);
  const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window');
  const fold = panel.locator('.for-you-snoozed');
  const shot = tag => page.screenshot({ path: join(out, key + '-' + tag + '.png') });
  let navigating = false;
  const report = { mode, key, errors: [], commands: [], leaving: [] };
  page.on('pageerror', error => {
    // WebKit reports interrupted background requests as the old document unloads.
    if (key.startsWith('webkit-') && navigating && /\/api\/(?:view|command) due to access control checks\.$/.test(error.message))
      report.leaving.push(error.message);
    else report.errors.push(error.message);
  });
  const press = el => phone ? el.tap() : el.click();
  const place = (el, block = 'center') => el.evaluate((e, block) => e.scrollIntoView({ block }), block);
  const opener = page.locator(phone ? '#phone-for-you[aria-haspopup=dialog]' : '.topic-header-wait');
  const notices = panel.locator('.for-you-action-notice');
  page.on('request', req => {
    if (req.url().endsWith('/api/command')) {
      const cmd = req.postDataJSON();
      if (/^(action[.]|wiki[.]|ask[.]unsnooze|message[.]choose)/.test(cmd.kind)) report.commands.push(cmd);
    }
  });
  try {
    const { origin, ids, waiting } = report.initial = await snapshot();
    assert.equal(waiting, 4);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const heading = panel.locator('.for-you-schedules button');
    const summary = panel.locator('.for-you-schedule-summary');
    const manual = panel.locator('[data-dossier="' + ids.manual + '"]');
    const review = panel.locator('[data-dossier="' + ids.review.ask + '"]');
    const action = panel.locator('[data-dossier="' + ids.confirm + '"]');
    const coming = fold.locator('h3 button');
    const load = async () => {
      navigating = page.url() !== 'about:blank';
      try { await page.goto(origin + '/?topic=t1'); }
      finally { navigating = false; }
      await page.locator('body[data-ready=true]').waitFor();
      if (!await coming.isVisible()) await press(opener);
      await coming.waitFor();
      await panel.locator('.for-you-arrival-count').filter({ hasText: /^ · 4$/ }).waitFor({ state: 'attached' });
    };
    await load();
    report.build = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await notices.count(), 2);
    assert.equal(await manual.locator('.scheduled-ask').count(), 0);
    if (mode === 'control') {
      assert.equal(await heading.count(), 0);
      assert.equal(await panel.locator('.scheduled-ask').count(), 0);
      await shot('before');
      return;
    }
    await heading.waitFor();
    assert.equal(await heading.textContent(), 'From schedules · 3');
    const order = await panel.locator('.for-you-list > :is(.for-you-list-row,.for-you-schedules)').evaluateAll(nodes =>
      nodes.map(n => n.dataset.dossier || (n.dataset.noticeId ? 'result' : 'group')));
    assert.deepEqual(order.slice(0, 2), [ids.manual, 'group']);
    assert.deepEqual(order.slice(-2), ['result', 'result']);
    assert.equal(await panel.locator('.scheduled-ask').count(), 3);
    assert.equal(await action.locator('[data-option]').count(), 2);
    assert.equal(await review.locator('[data-option]').count(), 3);
    assert.equal(await panel.evaluate(n => n.scrollWidth <= n.clientWidth + 1), true);
    report.targets = await panel.locator('.scheduled-ask a, .for-you-schedules button').evaluateAll(nodes =>
      nodes.map(n => [n.textContent, n.offsetWidth, n.offsetHeight]));
    if (phone) for (const [, width, height] of report.targets) assert.ok(width >= 44 && height >= 44, JSON.stringify(report.targets));
    await place(heading, 'start');
    await shot('open');
    await press(heading);
    await summary.waitFor();
    assert.match(await summary.textContent(), /Harbor routes/);
    assert.match(await summary.textContent(), /Check the lamp timers/);
    assert.match(await summary.textContent(), /2 results$/);
    assert.equal(await notices.first().isVisible(), false);
    assert.equal(await manual.isVisible(), true);
    assert.equal(await coming.getAttribute('aria-expanded'), 'true');
    await place(manual, 'start');
    await shot('folded');
    await load();
    await summary.waitFor();
    await press(heading);
    await press(coming);
    assert.equal(await heading.getAttribute('aria-expanded'), 'true');
    await press(coming);
    await place(review, 'start');
    await shot('review');
    await press(review.locator('.scheduled-changes'));
    const title = page.locator('.wiki-page-title').filter({ hasText: 'What changed' });
    await title.waitFor();
    const pageLink = page.locator('.wiki-run-pages a').filter({ hasText: 'Pier 3' });
    await pageLink.waitFor();
    if (phone) for (const [width, height] of await page.locator('.wiki-run-actions button, .wiki-run-pages a')
      .evaluateAll(links => links.map(link => [link.offsetWidth, link.offsetHeight]))) assert.ok(width >= 44 && height >= 44);
    await shot('changes');
    await press(pageLink);
    await page.locator('.wiki-page-title').filter({ hasText: 'Pier 3' }).waitFor();
    await load();
    await press(review.locator('.scheduled-source'));
    await page.waitForURL(url => url.searchParams.get('wiki') === ids.review.wiki);
    await page.locator('#topic-knowledge:visible').waitFor();
    await load();
    await press(action.locator('.scheduled-changes'));
    const chip = page.locator('[data-schedule-action="check"]:focus');
    await chip.waitFor();
    const cover = page.locator('.cover-scheduled:visible').filter({ hasText: 'Check the lamp timers' }).first();
    await cover.waitFor();
    await place(cover, 'start');
    await shot('cover');
    await press(cover.locator('.scheduled-source'));
    await chip.waitFor();
    await load();
    await press(review.locator('.for-you-dossier'));
    const reviewCover = page.locator('.cover-scheduled:visible').filter({ hasText: 'Harbor routes' }).first();
    await reviewCover.waitFor();
    await place(reviewCover, 'start');
    await shot('review-cover');
    await press(reviewCover.locator('.scheduled-changes'));
    await title.waitFor();
    assert.equal(report.commands.length, 0);
    assert.equal((await snapshot()).waiting, 4);
    assert.equal((await snapshot()).notices.length, 2);
    assert.deepEqual(report.errors, []);
    console.log(key, 'passed');
  } catch (error) {
    report.problem = error.message;
    report.panel = await panel.allInnerTexts();
    report.current = await snapshot();
    await shot('failed');
    throw error;
  } finally {
    await writeFile(join(out, key + '.json'), JSON.stringify(report, null, 2));
    await page.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

for (const engine of ['chromium', 'webkit']) {
  const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
      const key = [engine, width, look].join('-');
      if (new RegExp(filter).test(key)) await exercise(browser, key, width, look);
    }
  } finally { await browser.close(); }
}
