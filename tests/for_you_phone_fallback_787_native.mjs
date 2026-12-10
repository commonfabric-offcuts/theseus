import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, quietFilter] = process.argv.slice(2);
if (output) await mkdir(output, { recursive: true });

const results = [];
const phoneSizes = [[390, webkit], [320, chromium]];
for (const [width, engine] of quietFilter ? [] : phoneSizes) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { here } = await fixture.control({ method: 'for-you-topic-header' });
    const options = { viewport: { width, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' };
    const page = await browser.newPage(options);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    let heldForYou;
    const firstList = new Promise(resolve => { heldForYou = resolve; });
    let releaseReads;
    const gate = new Promise(resolve => { releaseReads = resolve; });
    await page.route('**/api/view', async route => {
      const { name } = route.request().postDataJSON();
      if (name === 'for_you' || name === 'workspaces') {
        if (name === 'for_you') heldForYou();
        await gate;
        await route.fulfill({ status: 500, json: {} });
        return;
      }
      await route.continue();
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor({ timeout: 10000 });
    const chip = page.getByRole('button', { name: 'For you · 2', exact: true });
    await chip.waitFor();
    await firstList;
    assert.equal(await page.locator('.topic-header-wait:visible').count(), 0);
    await chip.tap();
    const first = page.locator(`[data-question-source="${here[0]}"]:focus, #messages [data-id="${here[0]}"]:focus`);
    await first.waitFor();
    assert.equal(await page.locator('#for-you-sheet[open]').count(), 0);
    const failed = page.waitForResponse(response => response.url().endsWith('/api/view') &&
      response.request().postDataJSON()?.name === 'for_you' && response.status() === 500);
    releaseReads();
    await failed;
    await chip.tap();
    await first.waitFor();
    assert.equal(await page.locator('#for-you-sheet[open]').count(), 0);
    if (output) await page.screenshot({ path: join(output, `current-topic-${width}.png`) });
    assert.deepEqual(errors, []);
    await page.close();

    // A reader without a sheet still reaches the oldest wait elsewhere in the outcome.
    await fixture.control({ method: 'for-you-paging', count: 4 });
    const fallback = await browser.newPage(options);
    await fallback.addInitScript(() => { HTMLDialogElement.prototype.showModal = undefined; });
    const requests = [];
    fallback.on('request', request => {
      if (request.url().endsWith('/api/view')) requests.push(request.postDataJSON());
    });
    await fallback.goto(origin + '/?topic=t-for-you-paging-elsewhere');
    await fallback.locator('body[data-ready=true]').waitFor();
    const outcomeChip = fallback.locator('#phone-for-you[data-waits]:visible');
    await outcomeChip.waitFor();
    const oldest = fallback.waitForResponse(response => response.url().endsWith('/api/view') &&
      response.request().postDataJSON()?.args?.oldest_wait === true);
    await outcomeChip.tap();
    const answer = await (await oldest).json();
    // The first fixture's oldest wait precedes the second fixture's new waits.
    assert.equal(answer.oldest_wait.message_id, here[0]);
    assert.ok(requests.some(request => request.name === 'outcome_light' &&
      request.args.workspace_id === 'w1' && request.args.oldest_wait === true));
    await fallback.waitForURL(url => url.searchParams.get('topic') === answer.oldest_wait.topic_id);
    assert.equal(await fallback.locator('#for-you-sheet[open]').count(), 0);
    if (output) await fallback.screenshot({ path: join(output, `outcome-${width}.png`) });
    results.push({ width, topicWaitsWhileBlocked: 2, failedReadJump: true, noSheetOutcomeJump: true });
    await fallback.close();
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
for (const [width, engine] of phoneSizes) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    for (const kind of ['quiet-wait', 'quiet-paged', 'quiet-release']) {
      if (quietFilter && kind !== quietFilter) continue;
      const release = kind === 'quiet-release';
      const paged = kind === 'quiet-paged';
      const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
      const fixture = fixtureControl(child);
      try {
        const { origin } = await fixture.control({ method: 'ready' });
        const seed = await fixture.control(release ? { method: 'for-you-outcome', release_only: true }
          : { method: 'for-you-quiet-wait', sibling_waits: paged });
        const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true,
          reducedMotion: 'reduce' });
        page.setDefaultTimeout(8000);
        await page.addInitScript(() => { HTMLDialogElement.prototype.showModal = undefined; });
        let heldOutline = false;
        if (paged) await page.route('**/api/view', route => {
          if (route.request().postDataJSON()?.name !== 'workspaces') return route.continue();
          heldOutline = true;
        });
        await page.goto(origin + '/?topic=' + (release ? seed.other_topic : 't1'));
        const name = release ? 'For you: 1 release notice elsewhere' : 'For you: 1 elsewhere';
        const chip = page.getByRole('button', { name, exact: true });
        await chip.waitFor();
        assert.equal(await chip.getAttribute('aria-haspopup'), null);
        assert.equal(await page.locator('.topic-header-wait:visible').count(), 0);
        const read = page.waitForResponse(response => {
          if (!response.url().endsWith('/api/view')) return false;
          const view = response.request().postDataJSON();
          return view?.name === 'for_you' && view.args.window && !view.args.workspace_id;
        });
        await chip.tap();
        const response = await read;
        assert.equal(response.request().headers()['x-aim-read-class'], 'foreground');
        const { items } = await response.json();
        const destination = release ? items.find(row => row.release?.item === seed.item) : items[0];
        assert.ok(destination, 'the foreground read returns the advertised work');
        if (!release) assert.equal(destination.wait.ask_id, seed.source,
          'the outside question is chosen even when newer sibling waits fill an unfiltered page');
        if (paged) assert.equal(heldOutline, true);
        const { args } = response.request().postDataJSON();
        assert.equal(args.exclude_workspace_id, release ? 'for-you-build' : 'w1');
        if (release) assert.equal(args.release_only, true);
        const message = release ? destination.root_id : seed.source;
        await page.waitForURL(url => url.searchParams.get('topic') === destination.topic_id &&
          url.searchParams.get('message') === message && url.searchParams.get('land') === (release ? 'dossier' : 'question'));
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(await page.locator('#for-you-sheet[open]').count(), 0);
        if (output) await page.screenshot({ path: join(output, `${kind}-${width}.png`) });
        results.push({ width, kind, route: release ? 'release dossier' : 'question', foreground: true });
        await page.close();
      } finally {
        child.stdin.end();
        assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
      }
    }
  } finally {
    await browser.close();
  }
}
if (output) await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
