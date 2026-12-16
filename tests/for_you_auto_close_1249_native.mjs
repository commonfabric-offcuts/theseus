import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine] = process.argv.slice(2);
const { [engine]: launcher } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const afterTimer = 1850;
const results = [];
await mkdir(output, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const isForYou = request => request.method() === 'POST' && request.url().endsWith('/api/view') &&
  request.postDataJSON()?.name === 'for_you';

async function signsOfClear(panel) {
  const empty = panel.locator('.for-you-empty');
  await empty.waitFor();
  assert.equal(await panel.isVisible(), true, 'the empty floater stays visible for a moment');
  const started = performance.now();
  await panel.waitFor({ state: 'hidden', timeout: 5000 });
  const waited = performance.now() - started;
  assert.ok(waited >= 1150, `the floater waited only ${Math.round(waited)} ms after it showed empty`);
  return Math.round(waited);
}

try {
  for (const entry of ['global', 'topic', 'outcome', 'topic-draft', 'outcome-draft']) {
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const { control, exit, errors } = fixtureControl(child);
    const team = entry === 'outcome';
    const fromAgents = team || entry === 'outcome-draft';
    const draftCase = entry.endsWith('-draft');
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 },
      reducedMotion: fromAgents ? 'no-preference' : 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const result = { entry, errors: [] };
    const faults = result.errors;
    results.push(result);
    let releaseRead;
    try {
      page.on('pageerror', error => faults.push(error.message));
      const { origin } = await control({ method: 'ready' });
      const ask = label => control({ method: 'for-you-auto-close-ask', label });
      const count = fromAgents ? 4 : entry === 'global' || draftCase ? 1 : 2;
      const ids = [];
      for (let i = 0; i < count; ++i) ids.push(await ask(i + 1));
      if (entry === 'topic') await control({ method: 'for-you-auto-close-ask', label: 'another topic', other: true });
      await page.goto(origin + (team ? '/?team=w1' : '/?topic=t1'));
      await page.locator('body[data-ready=true]').waitFor();
      const panel = page.locator('.for-you-window');
      const row = id => panel.locator(`.for-you-list-row[data-dossier="${id}"]`);
      const answer = async id => {
        const item = row(id);
        // If the dossier is already open, For you leaves its answer controls there.
        const target = await item.locator('.for-you-open-now').isVisible()
          ? page.locator(`#messages .reply-stack[data-dossier="${id}"] > .dossier-cover .cover-wait`)
          : item;
        await target.getByRole('button', { name: 'Yes', exact: true }).click();
      };
      let opener;
      if (fromAgents) {
        if (!team) await page.getByRole('tab', { name: 'Agents', exact: true }).click();
        opener = page.locator('.team-agent-card[data-team-actor="agent-a"]')
          .getByRole('button', { name: /more in For you/ });
      } else opener = entry === 'global' ? panel.locator('.floating-window-title') : page.locator('.topic-header-wait');
      await opener.click();
      await row(ids[0]).waitFor();
      if (entry !== 'global') assert.equal(await opener.getAttribute('aria-expanded'), 'true');

      if (draftCase) {
        const held = ids.at(-1);
        for (const id of ids.slice(0, -1)) {
          await answer(id);
          await row(id).waitFor({ state: 'detached' });
        }
        const source = row(held);
        await source.getByRole('button', { name: 'Reply…', exact: true }).click();
        const field = source.getByRole('textbox', { name: 'Reply', exact: true });
        const text = 'This unsent reply stays in For you.';
        await field.fill(text);
        await control({ method: 'outcome-team-answer', first: held });
        await source.getByText('Close this reply to update the wait.').waitFor();
        await page.waitForTimeout(afterTimer);
        assert.equal(await panel.isVisible(), true);
        assert.equal(await field.inputValue(), text);
        result.draftPreserved = true;
      } else {
        for (const id of ids.slice(0, -1)) {
          await answer(id);
          await row(id).waitFor({ state: 'detached' });
        }
        if (ids.length > 1) {
          await page.waitForTimeout(afterTimer);
          assert.equal(await row(ids.at(-1)).isVisible(), true, 'another item keeps the floater open');
          result.remainingKept = true;
        }
        if (entry === 'global') {
          await answer(ids[0]);
        } else {
          const { promise: gate, resolve: onRelease } = Promise.withResolvers();
          releaseRead = onRelease;
          const hold = async route => {
            if (isForYou(route.request())) await gate;
            await route.continue();
          };
          await page.route('**/api/view', hold);
          await Promise.all([page.waitForRequest(isForYou), answer(ids.at(-1))]);
          await panel.locator('.for-you-empty').waitFor();
          await page.waitForTimeout(afterTimer);
          assert.equal(await panel.isVisible(), true, 'a pending read keeps the empty floater open');
          result.pendingKept = true;
          const arrived = await ask('a new arrival');
          releaseRead();
          await row(arrived).waitFor();
          await page.waitForTimeout(afterTimer);
          assert.equal(await row(arrived).isVisible(), true, 'a new arrival keeps the floater open');
          result.arrivalKept = true;
          await answer(arrived);
          await panel.locator('.for-you-empty').waitFor();
          const incoming = await ask('before the empty timer fires');
          await row(incoming).waitFor();
          await page.waitForTimeout(afterTimer);
          assert.equal(await row(incoming).isVisible(), true, 'a new wait cancels the armed empty timer');
          result.emptyTimerCanceled = true;
          await answer(incoming);
        }
        result.closeDelayMs = await signsOfClear(panel);
        if (entry === 'topic') {
          const [refreshed] = await Promise.all([
            page.waitForResponse(response => isForYou(response.request()) && response.ok()),
            control({ method: 'for-you-auto-close-note' }),
          ]);
          await refreshed.finished();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await panel.isVisible(), false, 'a refresh does not reopen the floater for an old, out-of-scope item');
          result.oldOutOfScopeStayedClosed = true;
          const fresh = await ask('after close');
          await opener.click();
          await row(fresh).waitFor();
          result.freshWaitReopened = true;
        }
      }
      assert.deepEqual(faults.filter(message =>
        engine !== 'webkit' || message !== 'ResizeObserver loop completed with undelivered notifications.'), []);
      result.passed = true;
    } catch (error) {
      result.failure = String(error);
      result.passed = false;
      await page.screenshot({ path: join(output, entry + '-failed.png'), timeout: 2000 }).catch(() => {});
    } finally {
      releaseRead?.();
      await context.close();
      child.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null }, errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'results.json'), JSON.stringify({ head, engine, results }, null, 2) + '\n');
}
assert.ok(results.every(result => result.passed), JSON.stringify(results));
