import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', pattern = '.'] = process.argv.slice(2);
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await playwright[engine].launch({ headless: true,
  ...(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {}) });
const results = [];
await mkdir(out, { recursive: true });

try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const key = width + '-' + look;
    if (!new RegExp(pattern).test(key)) continue;
    const phone = width === 390;
    const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/outcome_balloon_1239.py', '--handover']);
    const { control, exit } = fixtureControl(child);
    const contexts = [], result = { key, writes: [], errors: [], phase: 'setup' };
    results.push(result);
    let page, other;
    try {
      const { origin } = await control({ method: 'ready' });
      await control({ method: 'asks', wideUnreadCount: 3 });
      const visit = async route => {
        const context = await browser.newContext({ viewport: { width, height: 890 }, isMobile: phone, hasTouch: phone });
        contexts.push(context);
        await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        const tab = await context.newPage();
        tab.setDefaultTimeout(10000);
        tab.on('pageerror', e => result.errors.push(e.message));
        tab.on('request', request => {
          if (!request.url().endsWith('/api/command')) return;
          const body = request.postDataJSON();
          if (body.kind === 'outcome.unfollow_set') result.writes.push({
            id: body.target.workspace_id, value: body.args.unfollowed, agent: body.args.stand_in ?? null,
            revision: body.expected.unfollow_revision });
        });
        await tab.goto(origin + '/?' + route);
        await tab.locator('body[data-ready=true]').waitFor();
        return tab;
      };
      const press = locator => phone ? locator.tap() : locator.click();
      const outcome = tab => tab.locator('.ol-outcome[data-workspace-id="wide"]');
      const row = tab => outcome(tab).locator(':scope > .ol-row');
      const mark = tab => row(tab).locator('.ol-unfollowed');
      const waitForCount = (tab, fresh, waiting) => tab.waitForFunction(([n, w]) =>
        document.querySelector('#outline-only-new .n')?.textContent === String(n) &&
        document.querySelector('#outline-only-waiting .n')?.textContent === String(w), [fresh, waiting]);
      const global = async (tab, fresh, waits, unread = fresh) => {
        await waitForCount(tab, fresh, waits);
        await tab.waitForFunction(n => document.title.startsWith('(' + n + ') '), unread);
        // The phone chip is for the open topic. We switched the desktop window to all outcomes.
        if (!phone) await tab.waitForFunction(n =>
          document.querySelector('.for-you-window .for-you-arrival-count')?.textContent === (n ? ' · ' + n : ''), waits);
        assert.equal(await control({ method: 'global_waits' }), waits);
      };
      const showRail = async tab => {
        const open = tab.locator('#rail-open');
        if (phone && await open.getAttribute('aria-expanded') === 'false') await open.tap();
        await row(tab).waitFor();
      };
      const menu = async (label, id = 'wide') => {
        const name = page.locator('a.ol-name[data-workspace-id="' + id + '"]');
        await name.scrollIntoViewIfNeeded();
        if (phone) { await name.focus(); await page.keyboard.press('Shift+F10'); }
        else await name.click({ button: 'right' });
        const choice = page.getByRole('menuitem', { name: label, exact: true });
        await choice.waitFor();
        assert.equal(await choice.getAttribute('title'), null);
        return choice;
      };
      const choose = async (tab, choice) => {
        const [response] = await Promise.all([
          tab.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON().kind === 'outcome.unfollow_set'),
          press(choice),
        ]);
        const receipt = await response.json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        assert.equal(receipt.result.changed, true);
      };
      page = await visit('topic=t1');
      other = await visit('workspace=wide');
      result.phase = 'initial counts';
      await showRail(page);
      await row(page).locator('.ol-conversation-waiting').waitFor();
      const original = Number(await page.locator('#outline-only-new .n').textContent());
      const removed = Number(await row(page).locator('.unread-count').textContent());
      assert.ok(removed >= 3 && original > removed);
      result.counts = [original, original - removed];
      if (!phone) {
        const panel = page.locator('.for-you-window');
        await press(panel.locator('.floating-window-title'));
        await press(panel.locator('.for-you-scope-link'));
        await panel.getByText('Only this outcome ›', { exact: true }).waitFor();
      }
      await global(page, original, 2);
      await waitForCount(other, original, 2);
      result.phase = 'Dim is separate';
      await press(await menu('Dim'));
      await page.locator('.ol-outcome[data-workspace-id="wide"][data-dimmed=true]').waitFor();
      await waitForCount(page, original, 2);
      result.phase = 'Unfollow in the rail';
      const off = await menu('Unfollow…');
      await page.screenshot({ path: join(out, key + '-menu.png') });
      await press(off);
      const sheet = page.locator('dialog.question-handover[open]');
      const summary = sheet.locator('summary'), waiting = sheet.locator('[role=status]');
      const pick = name => press(sheet.getByRole('button', { name, exact: true }));
      await sheet.waitFor();
      assert.equal(await summary.textContent(), 'Morgan (coordinator)');
      assert.equal(await waiting.textContent(), '2 questions already wait on you here. Morgan will see them.');
      assert.equal(await sheet.locator('.handover-fallback').textContent(), 'Questions Morgan asks you itself still reach you.');
      assert.equal(await sheet.locator('[title]').count(), 0);
      const box = await sheet.boundingBox();
      assert.ok(box.height < 400 && Math.abs(box.x + box.width / 2 - width / 2) <= 1, JSON.stringify(box));
      await page.screenshot({ path: join(out, key + '-preview.png'), animations: 'disabled' });
      await press(summary);
      const long = sheet.getByRole('button', { name: 'L'.repeat(300), exact: true });
      await long.scrollIntoViewIfNeeded();
      assert.equal(await long.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
        el.scrollHeight <= el.clientHeight + 1 && el.getBoundingClientRect().right <= innerWidth), true);
      await page.screenshot({ path: join(out, key + '-agents.png') });
      await pick('Robin');
      assert.equal(await waiting.textContent(), '2 questions already wait on you here. Robin will see them.');
      assert.equal(await sheet.locator('.handover-fallback').textContent(), 'Questions Robin asks you go to Morgan.');
      await pick('Cancel');
      await sheet.waitFor({ state: 'hidden' });
      await press(await menu('Unfollow…'));
      await sheet.waitFor();
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'hidden' });
      await row(page).waitFor();
      assert.equal(result.writes.length, 0);
      result.phase = 'No agents';
      await press(await menu('Unfollow…', 'empty'));
      assert.equal(await waiting.textContent(), 'No agent here can take your questions, so they still reach you.');
      assert.equal(await summary.isVisible(), false);
      assert.equal(await sheet.locator('.primary').isEnabled(), true);
      await page.screenshot({ path: join(out, key + '-no-agents.png'), animations: 'disabled' });
      await pick('Cancel');
      result.phase = 'Unfollow';
      await press(await menu('Unfollow…'));
      await choose(page, sheet.getByRole('button', { name: 'Unfollow', exact: true }));
      await mark(page).waitFor();
      await mark(page).filter({ hasText: 'Unfollowed · Morgan' }).waitFor();
      await global(page, original - removed, 0);
      await waitForCount(other, original - removed, 0);
      await mark(other).filter({ hasText: 'Unfollowed · Morgan' }).waitFor({ state: 'attached' });
      assert.equal(await outcome(page).getAttribute('data-dimmed'), 'true');
      assert.equal(await row(page).locator('[title],.unread-count,.ol-conversation-waiting:visible,.outcome-light[data-light=waiting]').count(), 0);
      assert.doesNotMatch(await row(page).locator('.ol-conversation-control').getAttribute('aria-label'), /waiting/);
      assert.equal(await mark(page).evaluate(el => el.getBoundingClientRect().right <= el.closest('a').getBoundingClientRect().right + 1), true);
      await press(await menu('Undim'));
      await page.locator('.ol-outcome[data-workspace-id="wide"][data-dimmed=false]').waitFor();
      await mark(page).waitFor();
      result.phase = 'direct topic activity';
      await press(row(page).locator('.ol-disclosure'));
      const topic = outcome(page).locator('a[data-topic-id="wide-topic"]');
      await topic.locator('.unread-count').waitFor();
      await topic.locator('.topic-state.mine').waitFor();
      assert.ok(await mark(page).evaluate(el =>
        el.getBoundingClientRect().top >= el.previousElementSibling.getBoundingClientRect().bottom - 1),
        'The expanded outcome keeps the Unfollowed mark on its own line');
      await page.screenshot({ path: join(out, key + '-unfollowed.png') });
      result.phase = 'Change the stand-in';
      await press(await menu('Change who gets questions…'));
      assert.equal(await summary.textContent(), 'Morgan (coordinator)');
      await press(summary);
      await pick('Robin');
      await choose(page, sheet.getByRole('button', { name: 'Save', exact: true }));
      await mark(page).filter({ hasText: 'Unfollowed · Robin' }).waitFor();
      await mark(other).filter({ hasText: 'Unfollowed · Robin' }).waitFor({ state: 'attached' });
      result.phase = 'New filter';
      const before = Number(await topic.locator('.unread-count').textContent());
      await press(page.locator('#outline-only-new'));
      await outcome(page).waitFor({ state: 'hidden' });
      await page.locator('.ol-outcome[data-workspace-id="short"]').waitFor();
      await control({ method: 'while_hidden' });
      await press(page.locator('.ol-outcome[data-workspace-id="short"] > .ol-row .ol-disclosure'));
      await topic.locator('.unread-count').filter({ hasText: String(before + 1) }).waitFor();
      await global(page, original - removed, 0);
      await press(page.locator('#outline-only-new'));
      await outcome(page).waitFor({ state: 'hidden' });
      result.phase = 'Follow on another device';
      await press(other.locator('#outcome-menu'));
      const on = other.getByRole('menuitem', { name: 'Follow', exact: true });
      await on.waitFor();
      assert.equal(await on.getAttribute('title'), null);
      await other.screenshot({ path: join(out, key + '-follow.png') });
      await choose(other, on);
      await outcome(page).waitFor();
      await global(page, original + 1, 2);
      await waitForCount(other, original + 1, 2);
      await mark(page).waitFor({ state: 'hidden' });
      await row(page).locator('.ol-conversation-waiting').waitFor();
      await topic.locator('.unread-count').waitFor();
      await press(page.locator('#outline-only-new'));
      result.phase = 'Reuse the last choice';
      await press(await menu('Unfollow…'));
      assert.equal(await summary.textContent(), 'Robin');
      await pick('Cancel');
      result.phase = 'Coordinator only';
      await press(await menu('Unfollow…', 'short'));
      assert.equal(await summary.textContent(), 'fixture-agent (coordinator)');
      assert.equal(await waiting.textContent(), '');
      await press(summary);
      assert.equal(await sheet.locator('[role=group] button').count(), 1);
      await page.screenshot({ path: join(out, key + '-only.png') });
      await choose(page, sheet.getByRole('button', { name: 'Unfollow', exact: true }));
      await global(page, removed + 1, 2);
      result.phase = 'Uncovered question';
      await control({ method: 'uncovered' });
      await global(page, removed + 1, 3, removed + 2);
      await waitForCount(other, removed + 1, 3);
      await press(page.locator('#outline-only-waiting'));
      await page.locator('.ol-outcome[data-workspace-id="short"][data-dimmed=false]').waitFor();
      assert.equal(await page.locator('.ol-outcome[data-workspace-id="short"] > .ol-row .ol-conversation-waiting:visible').count(), 0);
      await page.screenshot({ path: join(out, key + '-uncovered.png') });
      result.phase = 'Unfollow and follow again with no agent';
      await press(page.locator('#outline-only-waiting'));
      await press(await menu('Unfollow…', 'empty'));
      await choose(page, sheet.locator('.primary'));
      const plain = tab => tab.locator('.ol-outcome[data-workspace-id="empty"] .ol-unfollowed');
      for (const tab of [page, other]) {
        await plain(tab).filter({ hasText: /^Unfollowed$/ }).waitFor({ state: 'attached' });
        assert.equal(await plain(tab).evaluate(el => el.hidden), false);
      }
      await page.screenshot({ path: join(out, key + '-empty-mark.png') });
      await choose(page, await menu('Follow', 'empty'));
      for (const tab of [page, other]) await plain(tab).filter({ hasText: /^Unfollowed$/ }).waitFor({ state: 'detached' });
      await global(page, removed + 1, 3, removed + 2);
      assert.deepEqual(result.writes, [
        { id: 'wide', value: true, agent: 'lead', revision: 0 },
        { id: 'wide', value: true, agent: 'helper', revision: 1 },
        { id: 'wide', value: false, agent: null, revision: 2 },
        { id: 'short', value: true, agent: 'fixture-agent', revision: 3 },
        { id: 'empty', value: true, agent: null, revision: 4 },
        { id: 'empty', value: false, agent: null, revision: 5 },
      ]);
      assert.deepEqual(result.errors, []);
      result.phase = 'passed';
      console.log(key, 'passed');
    } catch (error) {
      result.error = error.stack;
      for (const [i, tab] of [page, other].entries()) if (tab) {
        await tab.screenshot({ path: join(out, key + '-failure-' + i + '.png') }).catch(() => {});
        result['debug' + i] = await tab.evaluate(() => ({
          title: document.title, rail: document.querySelector('#outline')?.innerText,
          outcome: document.querySelector('.ol-outcome[data-workspace-id="wide"]')?.innerText,
          bar: document.querySelector('#phone-for-you')?.outerHTML,
          panel: document.querySelector('.for-you-window .floating-window-title')?.outerHTML,
          status: document.querySelector('#status')?.textContent,
        })).catch(() => null);
      }
      throw error;
    } finally {
      for (const context of contexts) await context.close();
      child.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null });
    }
  }
  assert.ok(results.length);
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, results }, null, 2));
}
