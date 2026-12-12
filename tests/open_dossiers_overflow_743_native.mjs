import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, only = '.'] = process.argv.slice(2);
assert.ok(out);
await mkdir(out, { recursive: true });
const cases = ['chromium', 'webkit'].flatMap(engine => ['light', 'dark'].map(theme => ({ engine, theme })))
  .filter(({ engine, theme }) => new RegExp(only).test(engine + '-' + theme));
assert.ok(cases.length);
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const fixture = fixtureControl(child);
const results = [];
const long = 'open-dossiers-84', short = 'open-dossiers-10';
let sequence = 0;

async function commit(request) {
  const result = await fixture.control({ ...request, operation_id: 'open-dossiers-overflow-' + ++sequence });
  assert.equal(result.status, 'committed', JSON.stringify(result));
  return result.result;
}

async function seed({ agent, actor }, topic, count, kept) {
  for (let index = 0; index < count - 1; index++) {
    const { message_id, seq } = await commit({ method: 'agent_message', sender: agent, topic_id: topic,
      source: 'topic', join: index === 0, body: 'Dossier ' + (index + 1), read: true,
      divergence_reason: 'Independent fixture dossier.' });
    if (index < kept) {
      const act = { method: 'stack_act', sender: actor, topic_id: topic, message_id };
      await commit({ ...act, kind: 'message.star', args: { starred: true } });
      await commit({ ...act, kind: 'stack.aside', args: { through: seq } });
    }
  }
  const read = cursor => fixture.control({ method: 'agent_view', actor, name: 'topic_open_dossiers',
    args: { topic_id: topic, limit: 40, ...(cursor && { cursor }) } });
  const answer = await read();
  assert.equal(answer.counts.open, count - kept);
  assert.equal(answer.counts.open_dossiers ?? answer.counts.open, count);
  let keptRows = 0;
  for (let page = answer; page; page = page.next_cursor ? await read(page.next_cursor) : null)
    keptRows += page.items.filter(item => item.kept).length;
  assert.equal(keptRows, kept);
  return answer;
}

try {
  const facts = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'navigation_topics', topics: [
    { id: long, title: 'Field notes' }, { id: short, title: 'Ten field notes' },
  ] });
  const first = await seed(facts, long, 84, 83);
  assert.equal(first.items.length, 40);
  await seed(facts, short, 10, 0);

  for (const { engine, theme } of cases) {
    const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 1200 }, colorScheme: theme, reducedMotion: 'reduce' });
      page.setDefaultTimeout(9000);
      const key = engine + '-' + theme;
      const pageErrors = [], dossierReads = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        if (!request.url().endsWith('/api/view') || request.method() !== 'POST') return;
        const query = request.postDataJSON();
        if (query.name === 'topic_open_dossiers') dossierReads.push(query.args);
      });
      const rail = page.locator('#things .things-sec[data-key=dossiers]');
      const heading = rail.locator('summary .sum');
      const box = rail.locator('.open-dossiers-list');
      const rows = box.locator('button[data-open-dossier]');
      const cue = rail.locator('button.open-dossiers-below');
      const more = box.locator('.open-dossiers-more');
      const screenshot = name => page.screenshot({ path: join(out, key + '-' + name + '.png') });
      const cursorReads = () => dossierReads.filter(read => read.cursor).length;
      const loaded = count => page.waitForFunction(n =>
        document.querySelectorAll('#things .open-dossiers-list [data-open-dossier]').length === n, count);
      const open = async topic => {
        await page.goto(facts.origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
        if (!(await rail.evaluate(el => el.open))) await rail.locator('summary button.things-disclosure').click();
      };
      const scrollToLast = async () => {
        const bounds = await box.boundingBox();
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await page.mouse.wheel(0, 10000);
        await page.waitForFunction(() => {
          const port = document.querySelector('#things .open-dossiers-list');
          return port.scrollHeight - port.scrollTop - port.clientHeight <= 1;
        });
      };
      try {
        await open(long);
        await loaded(40);
        assert.equal(await heading.textContent(), '84');
        // Set the real viewport: the list's 62dvh then shows eleven rows.
        const height = await rows.nth(11).evaluate(row => {
          const port = row.closest('.open-dossiers-list');
          return Math.floor((row.getBoundingClientRect().top - port.getBoundingClientRect().top - 1) / .62);
        });
        await page.setViewportSize({ width: 1280, height });
        await cue.getByText('29 more below ↓', { exact: true }).waitFor();
        assert.notEqual(await box.evaluate(el => getComputedStyle(el).maskImage), 'none');
        const before = cursorReads();
        await screenshot('29-below');
        const lastRow = rows.nth(39);
        await lastRow.evaluate(row => { row.parentElement.hidden = true; });
        await cue.getByText('28 more below ↓', { exact: true }).waitFor();
        // The rail's fold changes this flag before Core settles the archive.
        await lastRow.evaluate(row => { row.parentElement.hidden = false; });
        await cue.getByText('29 more below ↓', { exact: true }).waitFor();
        const shown = await rows.nth(0).evaluate(row => row.getBoundingClientRect().top);
        await cue.click();
        await rows.nth(11).and(page.locator(':focus')).waitFor();
        assert.ok(Math.abs(await rows.nth(11).evaluate(row => row.getBoundingClientRect().top) - shown) < 3);
        await cue.getByText('18 more below ↓', { exact: true }).waitFor();
        await cue.press('Enter');
        await rows.nth(22).and(page.locator(':focus')).waitFor();
        assert.equal(cursorReads(), before);

        await lastRow.evaluate(row => {
          const port = row.closest('.open-dossiers-list');
          port.scrollTop += row.getBoundingClientRect().bottom - port.getBoundingClientRect().top - port.clientHeight + 1;
        });
        await cue.getByText('44 more to show ↓', { exact: true }).waitFor();
        assert.notEqual(await box.evaluate(el => getComputedStyle(el).maskImage), 'none');
        await screenshot('44-below');
        await cue.press('Enter');
        await more.and(page.locator(':focus')).waitFor();
        await cue.waitFor({ state: 'hidden' });
        assert.equal(cursorReads(), before, 'revealing the pager does not fetch the next page');
        assert.equal(await box.evaluate(el => getComputedStyle(el).maskImage), 'none');
        assert.equal(await more.textContent(), 'Show 44 more');
        assert.equal(await more.evaluate(button => {
          const list = button.parentElement.querySelector('.open-dossiers-rows');
          const row = list.lastElementChild.getBoundingClientRect();
          const port = button.parentElement.getBoundingClientRect();
          const control = button.getBoundingClientRect();
          return row.top >= port.top && row.bottom <= control.top && control.bottom <= port.bottom;
        }), true, 'the last loaded row is visible before the paging button in the same scroll box');
        await screenshot('44-to-load');
        await more.click();
        await loaded(80);
        assert.equal(await heading.textContent(), '84');
        assert.ok(cursorReads() > before);
        await scrollToLast();
        assert.equal(await more.textContent(), 'Show 4 more');
        const popup = page.locator('#open-dossiers-popup');
        const popupCue = popup.locator('.open-dossiers-below');
        await page.locator('#open-dossiers-count').click();
        await popupCue.waitFor();
        assert.match(await popupCue.textContent(), /^\d+ more below ↓$/);
        await screenshot('title-popup');
        await popupCue.press('Enter');
        await popup.locator('[data-open-dossier]:focus').waitFor();
        await page.keyboard.press('Escape');
        await popupCue.waitFor({ state: 'detached' });
        await page.locator('#open-dossiers-count').click();
        await popupCue.waitFor();
        await page.keyboard.press('Escape');
        await popupCue.waitFor({ state: 'detached' });

        await open(short);
        await loaded(10);
        assert.equal(await heading.textContent(), '10');
        await cue.waitFor({ state: 'hidden' });
        await more.waitFor({ state: 'hidden' });
        assert.equal(await box.evaluate(el => getComputedStyle(el).maskImage), 'none');
        await screenshot('10-fit');
        await page.locator('#open-dossiers-count').click();
        await popup.waitFor();
        await popupCue.waitFor({ state: 'hidden' });
        assert.deepEqual(pageErrors, []);
        if (engine === 'webkit') {
          const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: theme,
            isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
          phone.setDefaultTimeout(9000);
          phone.on('pageerror', error => pageErrors.push(error.message));
          try {
            await phone.goto(facts.origin + '/?topic=' + long);
            await phone.locator('body[data-ready=true]').waitFor();
            await phone.getByRole('button', { name: '83 closed · in the Dock →', exact: true }).tap();
            const sheet = phone.locator('#open-dossiers-popup:modal');
            const below = sheet.getByRole('button', { name: /^\d+ more below ↓$/ });
            await below.waitFor();
            await phone.screenshot({ path: join(out, key + '-phone-popup.png') });
            await below.tap();
            await sheet.locator('[data-open-dossier]:focus').waitFor();
            await phone.keyboard.press('Escape');
            await sheet.waitFor({ state: 'hidden' });
            await phone.locator('#open-dossiers-count').tap();
            await below.waitFor();
          } finally {
            await phone.close();
          }
          assert.deepEqual(pageErrors, []);
        }
        results.push({ engine, theme, height, total: 84, initial: 40, below: 29, loaded: 80, short: 10 });
      } catch (error) {
        await screenshot('failure').catch(() => {});
        results.push({ engine, theme, error: error.stack, pageErrors });
        throw error;
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  child.stdin.end();
  const exit = await fixture.exit;
  await writeFile(join(out, 'overflow-results.json'), JSON.stringify({ results, exit }, null, 2) + '\n');
  assert.deepEqual(exit, { code: 0, signal: null }, fixture.errors());
}
