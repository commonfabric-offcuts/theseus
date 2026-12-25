import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, engineName = 'chromium', phase = 'candidate'] = process.argv.slice(2);
const engine = engineName === 'webkit' ? webkit : chromium;
const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);
const reads = [], errors = [];
await mkdir(output, { recursive: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 },
  colorScheme: engine === chromium ? 'light' : 'dark', reducedMotion: 'reduce' });
page.setDefaultTimeout(10000);
page.on('pageerror', error => errors.push(error.message));
page.on('request', request => {
  if (!request.url().endsWith('/api/view')) return;
  const body = request.postDataJSON();
  if (body?.name === 'for_you') reads.push(body.args);
});
const panel = page.locator('.for-you-window');
const title = panel.locator('.floating-window-title');
const rows = panel.locator('.for-you-list-row:visible');
const headings = panel.locator('.for-you-list > .for-you-group');
const tile = id => page.locator('.ol-tile[aria-controls="ol-topics-' + id + '"]');
const toggle = id => tile(id).click({ modifiers: ['Meta'] });
const count = number => panel.getByText('For you · ' + number, { exact: true }).waitFor();
const capture = name => page.screenshot({ path: join(output, name + '.png') });

try {
  const { origin } = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'for-you-outcome', phone: true, split: true });
  await page.addInitScript(() => localStorage.setItem('theseus-one-outcome', 'on'));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await count(4);
  await title.click();
  await rows.nth(3).waitFor();
  assert.equal(await headings.count(), 0);
  assert.equal(reads.at(-1).workspace_id, 'w1');
  await capture('single');
  const start = reads.length;
  await toggle('for-you-build');
  const build = ['for-you-build', 'w1'];
  const all = ['for-you-build', 'for-you-empty', 'w1'];
  const pair = ['Topic · 2', 'Release work · 4', 'Build · 78'];
  const headingTexts = () => headings.allTextContents();
  const waitNames = () => rows.locator('.for-you-dossier-name').allTextContents();
  const buildRows = n => Array.from({ length: n }, (_, index) => 'Wait ' + (82 - index));
  const more = panel.getByRole('button', { name: 'Show more', exact: true });
  const scopeLink = panel.locator('.for-you-scope-link');
  const grouped = phase === 'candidate';
  if (grouped) await count(82);
  else await page.waitForTimeout(600);
  await capture('expanded');
  if (grouped) {
    assert.equal(reads.length, start + 1);
    assert.deepEqual(reads.at(-1).workspace_ids, build);
    assert.deepEqual(await headingTexts(), pair);
    const show = panel.locator('.for-you-group-show');
    // The four waits already on screen remain above the first six Build
    // rows. The combined stream will eventually reach those waits again.
    const local = ['Wait 2', 'Wait 1', 'Wait 4', 'Wait 3'];
    assert.equal(await show.count(), 0);
    assert.deepEqual(await waitNames(), [...local, ...buildRows(6)]);
    await more.click();
    await rows.nth(10).waitFor();
    assert.deepEqual(await headingTexts(), pair);
    assert.deepEqual(await waitNames(), [...local, ...buildRows(await rows.count() - local.length)]);
    assert.deepEqual(reads.at(-1).workspace_ids, build);
    assert.ok(reads.at(-1).cursor);
    while (await more.isVisible()) {
      const length = await rows.count();
      await more.click();
      if (length === 82) await more.waitFor({ state: 'hidden' });
      else await rows.nth(length).waitFor();
    }
    assert.deepEqual(await headingTexts(), pair);
    assert.deepEqual(await waitNames(), ['Wait 2', 'Wait 1', 'Wait 4', 'Wait 3', ...buildRows(78)]);
    await rows.first().evaluate(e => e.closest('.for-you-list').parentElement.scrollTop = 0);
    await capture('more');

    // Open the zero-wait outcome, then change the set again before Core responds.
    // Keep the real response to exercise the stale-page guard.
    let intercept, resolved;
    await page.route('**/api/view', async route => {
      const body = route.request().postDataJSON();
      if ((!intercept && !resolved) || body?.name !== 'for_you' || !body.args.window) return route.continue();
      const receive = intercept;
      intercept = null;
      const response = await route.fetch();
      const reply = { response };
      // Simulate a wait resolved by another reader without altering the fixture.
      if (resolved && (body.args.workspace_ids?.includes('w1') || body.args.workspace_id === 'w1')) {
        const data = await response.json();
        data.items = data.items.filter(item => item.root_id !== resolved);
        data.count--;
        if (data.counts) data.counts.w1--;
        reply.json = data;
      }
      if (receive) receive(() => route.fulfill(reply));
      else await route.fulfill(reply);
    });
    const pauseNext = () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Missing For you read')), 10000);
      intercept = resume => { clearTimeout(timer); resolve(resume); };
    });
    // Move focus and the pointer back into the list while a refresh is in flight.
    // The same dossier stays under them until the Build outcome is folded.
    const dossier = name => panel.locator('.for-you-dossier').filter({ has: page.getByText(name, { exact: true }) });
    const mark = dossier('Wait 80');
    const hold = async (id, target = mark) => {
      const pending = pauseNext();
      await toggle(id);
      const resume = await pending;
      await target.focus();
      await target.hover();
      await page.waitForTimeout(550);
      const top = (await target.boundingBox()).y;
      await resume();
      return top;
    };
    const checkRetained = async label => {
      const target = dossier('Wait 2');
      const original = await target.elementHandle();
      const before = await waitNames();
      for (const ids of [all, build]) {
        const start = reads.length;
        const top = await hold('for-you-empty', target);
        await page.waitForTimeout(300);
        assert.equal(reads.length, start + 1);
        assert.deepEqual(reads.at(-1).workspace_ids, ids);
        assert.ok(!reads.at(-1).cursor);
        assert.deepEqual(await waitNames(), before);
        assert.ok(await original.evaluate(e => e.isConnected && document.activeElement === e));
        assert.ok(Math.abs((await target.boundingBox()).y - top) < 1);
        if (ids === all) await capture(label);
      }
    };
    await checkRetained('more-retained');
    const stale = pauseNext();
    await toggle('for-you-empty');
    const release = await stale;
    assert.deepEqual(reads.at(-1).workspace_ids, all);
    await toggle('for-you-build');
    await release();
    await count(4);
    await panel.getByText('· 78 elsewhere', { exact: true }).waitFor();
    assert.deepEqual(await headingTexts(), ['Topic · 2', 'Release work · 4']);
    assert.deepEqual(reads.at(-1).workspace_ids, ['for-you-empty', 'w1']);
    await capture('folded');

    // Simultaneous rail changes coalesce to one request.
    const burst = reads.length;
    await page.keyboard.down('Meta');
    try {
      await tile('for-you-build').click();
      await tile('for-you-empty').click();
    } finally { await page.keyboard.up('Meta'); }
    await count(82);
    await page.waitForTimeout(350);
    assert.equal(reads.length, burst + 1);
    assert.deepEqual(reads.at(-1).workspace_ids, build);

    const top = await hold('for-you-empty');
    await page.waitForTimeout(300);
    assert.deepEqual(reads.at(-1).workspace_ids, all);
    assert.deepEqual(await headingTexts(), pair);
    assert.ok(await mark.evaluate(e => e === document.activeElement));
    assert.ok(Math.abs((await mark.boundingBox()).y - top) < 1);
    const fold = reads.length;
    await hold('for-you-build');
    await count(4);
    assert.equal(reads.length, fold + 1);
    assert.ok(await title.evaluate(e => e === document.activeElement));

    // Removing the last extra outcome removes two headings above this row.
    const retained = dossier('Wait 4');
    const priorTop = await hold('for-you-empty', retained);
    await headings.first().waitFor({ state: 'detached' });
    assert.equal(reads.at(-1).workspace_id, 'w1');
    assert.ok(await retained.evaluate(e => e === document.activeElement));
    assert.ok(Math.abs((await retained.boundingBox()).y - priorTop) < 1);
    await scopeLink.click();
    await count(82);
    assert.ok(!reads.at(-1).workspace_ids && !reads.at(-1).workspace_id);
    const global = reads.length;
    await toggle('for-you-build');
    await page.waitForTimeout(350);
    assert.equal(reads.length, global);
    assert.equal(await headings.count(), 0);
    await capture('everywhere');
    await scopeLink.getByText('Show open outcomes ›').click();
    await show.nth(1).waitFor();
    assert.deepEqual(await show.allTextContents(), ['Show 2 ›', 'Show 2 ›']);
    await capture('cold');
    const beforeShow = reads.length;
    const firstBuildPage = await waitNames();
    await panel.getByRole('button', { name: 'Show 2 in Topic' }).click();
    await show.first().waitFor({ state: 'detached' });
    assert.equal(reads.length, beforeShow + 1);
    assert.equal(reads.at(-1).workspace_id, 'w1');
    assert.deepEqual(await waitNames(), ['Wait 2', 'Wait 1', 'Wait 4', 'Wait 3', ...firstBuildPage]);
    await capture('show-topic');
    const opened = dossier('Wait 2');
    await opened.focus();
    const original = await opened.elementHandle();
    // The visibility handler uses the same refresh as unrelated live events.
    const reread = page.waitForResponse(response => {
      if (!response.url().endsWith('/api/view')) return false;
      const body = response.request().postDataJSON();
      return body?.name === 'for_you' && body.args.workspace_id === 'w1' && body.args.cursor;
    });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await reread;
    await page.waitForTimeout(300);
    assert.ok(await original.evaluate(e => e.isConnected && document.activeElement === e));
    assert.deepEqual(await waitNames(), [...local, ...firstBuildPage]);
    await checkRetained('show-retained');
    // A resolution shares the rail timer. Only the second wait survives.
    resolved = await opened.evaluate(e => e.closest('.for-you-list-row').dataset.dossier);
    assert.ok(resolved);
    const survivor = await dossier('Wait 1').elementHandle();
    const pending = pauseNext();
    await toggle('for-you-empty');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const resume = await pending;
    await survivor.focus();
    await resume();
    await count(81);
    assert.deepEqual(await waitNames(), [...local.slice(1), ...firstBuildPage]);
    assert.ok(await survivor.evaluate(e => e.isConnected && document.activeElement === e));
    assert.equal((await headingTexts())[1], 'Release work · 3');
    await capture('overlap');

    // A targeted read must not replace the combined cursor or duplicate
    // the same rows when an ordinary More page eventually catches up.
    while (await more.isVisible()) {
      await more.click();
      await page.waitForFunction(() => !document.querySelector('.for-you-list + .for-you-more')?.disabled);
    }
    assert.deepEqual(await waitNames(), [...local.slice(1), ...buildRows(78)]);
    console.log('Passed concurrent resolution, paging, totals, topic order, zero waits, stale selection, burst, focus, scroll, folding, Everywhere, direct Show and retained waits after both rail and live refreshes');
  } else {
    assert.equal(await rows.count(), 4);
    assert.equal(reads.length, start);
    await toggle('for-you-empty');
    await toggle('for-you-build');
    await capture('folded');
  }
  assert.deepEqual(errors, []);
} catch (error) {
  console.error(reads.slice(-3), errors);
  await capture('failure');
  throw error;
} finally {
  await writeFile(join(output, 'reads.json'), JSON.stringify(reads, null, 2));
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
}
