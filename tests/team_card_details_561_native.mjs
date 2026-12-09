import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_card_details_561.py']);
const fixture = fixtureControl(child);
const cases = [];
const batchViews = new Set(['workspace_team_cards', 'workspace_team_card_calendar', 'workspace_team_card_outputs']);
let browser;
try {
  const { origin, actors, page_date: pageDate, release_date: releaseDate, post_date: postDate,
    empty_date: emptyDate, release } = await fixture.control({ method: 'ready' });
  assert.equal(actors.length, 7);
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const theme of ['paper', 'bookends']) {
    const context = await browser.newContext({ viewport: { width, height: 920 }, hasTouch: width === 390,
      timezoneId: 'UTC', locale: 'en-US', colorScheme: theme === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors = [], batches = new Map();
    let dayReads = 0;
    try {
      if (theme === 'paper') await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/view', async route => {
        const request = route.request().postDataJSON();
        const name = request?.name ?? request?.view;
        if (name === 'workspace_team_card_day') dayReads += 1;
        if (!batchViews.has(name) || batches.has(name)) return route.continue();
        batches.set(name, null);
        const response = await route.fetch({
          postData: { ...request, args: { ...request.args, actor_ids: [...actors, 'missing-agent'] } },
        });
        const answer = await response.json();
        batches.set(name, { status: response.status(), ids: answer.items?.map(item => item.actor_id) });
        await route.fulfill({ response });
      });
      await page.goto(origin + '/?team=w1');
      await page.getByRole('heading', { name: 'Team', exact: true }).waitFor();
      const card = page.locator('[data-team-actor="agent-a"]');
      const calendar = card.locator('.agent-calendar');
      const button = (container, name) => container.getByRole('button', { name, exact: true });
      const press = locator => width === 390 ? locator.tap() : locator.click();
      await card.scrollIntoViewIfNeeded();
      await button(card, 'All topics for Builder').waitFor();
      await button(card, 'Setup for Builder').waitFor();
      await button(calendar, 'Today').waitFor();
      const releaseTile = card.locator('.file-tile').filter({ has: page.getByText('RELEASE', { exact: true }) });
      await releaseTile.waitFor();
      assert.equal(await releaseTile.count(), 1);
      assert.equal(await releaseTile.locator('.file-name').textContent(), String(release));
      await calendar.locator('.agent-calendar-days[aria-busy="false"]').waitFor();
      const day = date => calendar.locator(`[data-calendar-date="${date}"]`);
      const pageDay = day(pageDate);
      const releaseDay = day(releaseDate);
      const postDay = day(postDate);
      const emptyDay = day(emptyDate);
      assert.match(await postDay.getAttribute('aria-label'), /, 1 post$/);
      assert.equal(await postDay.getAttribute('data-dot'), '1');
      assert.equal(await postDay.getAttribute('data-output-only'), null);
      assert.match(await pageDay.getAttribute('aria-label'), /, 1 output$/);
      assert.match(await releaseDay.getAttribute('aria-label'), /, 1 output$/);
      assert.ok(await pageDay.isEnabled() && await releaseDay.isEnabled());
      assert.ok(await emptyDay.isDisabled());
      assert.equal(await emptyDay.getAttribute('data-output-only'), null);
      const ring = await pageDay.locator('.agent-calendar-bar').evaluate(element => {
        const style = getComputedStyle(element);
        return [style.width, style.height, style.borderTopWidth, style.backgroundColor];
      });
      assert.deepEqual(ring, ['5px', '5px', '1px', 'rgba(0, 0, 0, 0)']);
      assert.equal(await emptyDay.locator('.agent-calendar-bar').evaluate(element => element.getBoundingClientRect().height), 0);
      assert.equal(dayReads, 0, 'Loading the calendar makes no separate day requests');
      await card.screenshot({ path: join(out, `${width}-${theme}-card.png`) });
      await postDay.focus();
      await page.keyboard.press('Tab');
      assert.ok(await pageDay.evaluate(element => element === document.activeElement), 'Tab skips the empty day');
      const dialog = page.locator('.agent-calendar-dialog');
      await press(pageDay);
      await dialog.getByText('Notes without posts', { exact: true }).waitFor();
      assert.equal(await dialog.locator('.agent-calendar-summary-count').textContent(), '0 posts');
      await page.screenshot({ path: join(out, `${width}-${theme}-page-day.png`) });
      await press(button(dialog, 'Close day summary'));
      await dialog.waitFor({ state: 'detached' });
      await press(releaseDay);
      await dialog.getByText(`Release ${release}`, { exact: true }).waitFor();
      assert.equal(await dialog.locator('.agent-calendar-summary-count').textContent(), '0 posts');
      assert.equal(await dialog.getByText(new RegExp(`Release ${release}$`)).count(), 1);
      await page.screenshot({ path: join(out, `${width}-${theme}-release-day.png`) });
      await press(button(dialog, 'Close day summary'));
      assert.equal(await page.locator('.team-agent-card:has(.agent-calendar)').count(), 7);
      const replies = Object.fromEntries(batches);
      assert.deepEqual(replies, Object.fromEntries([...batchViews].map(name => [name, { status: 200, ids: actors }])));
      assert.deepEqual(errors, []);
      cases.push({ width, theme, pageDate, releaseDate, batches: replies });
    } catch (error) {
      await page.screenshot({ path: join(out, `${width}-${theme}-failure.png`) });
      await writeFile(join(out, `${width}-${theme}-failure.json`), JSON.stringify({
        errors, batches: Object.fromEntries(batches),
        cards: await page.locator('[data-team-actor]').evaluateAll(rows => rows.map(row => ({
          actor: row.dataset.teamActor, name: row.querySelector('h2')?.textContent,
          controls: [...row.querySelectorAll('button[aria-label]')].map(button => button.getAttribute('aria-label')),
        }))),
      }, null, 2) + '\n');
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  child.stdin.end();
  const fixtureExit = await fixture.exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ cases, fixtureExit, fixtureErrors: fixture.errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null }, fixture.errors());
}
