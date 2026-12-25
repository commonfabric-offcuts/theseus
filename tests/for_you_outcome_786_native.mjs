import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const results = [];
const cases = [
  ['light', chromium, 'light', false],
  ['dark', webkit, 'dark', false],
  ['release-only', chromium, 'light', true],
  ['release-external-source', chromium, 'light', true],
  ['pop-last-local', chromium, 'light', true],
];
for (const [label, engine, colorScheme, releaseOnly] of cases.filter(([name]) => name.includes(filter))) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const externalSource = label === 'release-external-source';
    const seed = await fixture.control({ method: 'for-you-outcome', release_only: releaseOnly,
      external_release_source: externalSource,
      pop_last_local: label === 'pop-last-local' });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme, reducedMotion: 'reduce' });
    page.setDefaultTimeout(15000);
    const reads = [];
    const errors = [];
    let leaving = false;
    page.on('pageerror', error => {
      // WebKit reports the old document's aborted reads during navigation.
      if (engine === webkit && leaving && /\/api\/view due to access control checks\.$/.test(error.message)) return;
      errors.push(error.message);
    });
    page.on('request', request => {
      if (!request.url().endsWith('/api/view')) return;
      const body = request.postDataJSON();
      if (body?.name === 'for_you') reads.push(body.args);
    });
    const panel = page.locator('.for-you-window');
    const title = panel.locator('.floating-window-title');
    const rows = panel.locator('.for-you-list-row:visible');
    const scopeLink = panel.locator('.for-you-scope-link');
    const otherRelease = panel.getByRole('button', { name: '1 release notice elsewhere. Show every outcome', exact: true });
    const otherQuestions = panel.getByRole('button', { name: '78 waiting on you in other outcomes. Show every outcome', exact: true });
    const count = number => panel.getByText('For you · ' + number, { exact: true }).waitFor();
    const loadDocument = async action => {
      leaving = true;
      try {
        await action();
        await page.locator('body[data-ready=true]').waitFor();
      } finally { leaving = false; }
    };
    const open = route => loadDocument(() => page.goto(origin + route));

    if (releaseOnly) {
      await open('/?topic=' + seed.other_topic + (seed.note ? '&message=' + seed.note + '&land=dossier' : ''));
      if (externalSource) {
        const notice = panel.locator(`[data-release-item="${seed.item}"]`);
        try {
          await title.getByText('— Nothing here · 1 release', { exact: true }).waitFor();
        } catch (error) {
          throw new Error(JSON.stringify({ url: page.url(), panel: await panel.allTextContents(), reads, errors }), { cause: error });
        }
        await title.click();
        await otherRelease.waitFor();
        assert.equal(await notice.count(), 0);
        const omitReleaseTitle = async route => {
          const read = route.request().postDataJSON();
          if (read?.name !== 'for_you' || read.args.workspace_id) return route.continue();
          const response = await route.fetch();
          const answer = await response.json();
          const row = answer.items?.find(item => item.release?.item === seed.item);
          if (row) delete row.release.title;
          return route.fulfill({ response, json: answer });
        };
        await page.route('**/api/view', omitReleaseTitle);
        await scopeLink.click();
        await notice.getByText('Release 9', { exact: true }).waitFor();
        await notice.getByText(`Live: item ${seed.item}`, { exact: true }).waitFor();
        await page.unroute('**/api/view', omitReleaseTitle);
        await loadDocument(() => page.goto(origin + '/?topic=t1'));
        await title.getByText(`— Live: Ship the Design work (${seed.item})`, { exact: true }).waitFor();
        await title.click();
        await notice.waitFor();
        assert.equal(await notice.locator('.for-you-topic').textContent(), 'Build topic');
        const link = new URL(await notice.locator('.for-you-dossier').getAttribute('href'), origin);
        assert.equal(link.searchParams.get('topic'), seed.other_topic);
        assert.equal(link.searchParams.get('message'), seed.source);
        assert.deepEqual(errors, []);
        results.push({ label, shippingOutcome: true, sourceLink: true });
        continue;
      }
      if (seed.local) {
        await count(1);
        await title.click();
        const local = panel.locator(`[data-dossier="${seed.local}"]`);
        await local.getByRole('button', { name: 'Pop out message' }).click();
        await page.locator(`.message-window[data-window-message="${seed.local}"]`).waitFor();
        // Popping out keeps the local row and count. The scope button must still reach the outside release.
        await local.getByRole('button', { name: /^popped out/ }).waitFor();
        await count(1);
        await otherRelease.click();
        await panel.locator(`[data-release-item="${seed.item}"]`).waitFor();
        assert.deepEqual(errors, []);
        results.push({ label, lastLocalWaitPopped: true, releaseNoticeReached: true });
        continue;
      }
      const emptyByline = title.getByText('— Nothing here · 1 release', { exact: true });
      await emptyByline.waitFor();
      await title.click();
      await emptyByline.waitFor({ state: 'hidden' });
      await panel.locator('.for-you-empty').getByText('Nothing here needs you').waitFor();
      await otherRelease.waitFor();
      await page.screenshot({ path: join(output, 'release-only.png') });
      await title.click();
      await emptyByline.waitFor();
      await title.click();
      await emptyByline.waitFor({ state: 'hidden' });
      await scopeLink.click();
      await panel.locator(`[data-release-item="${seed.item}"]`).waitFor();
      await scopeLink.getByText('Only this outcome ›').waitFor();
      assert.deepEqual(errors, []);
      results.push({ label, releaseNoticeReached: true });
      continue;
    }

    await open('/?topic=t1');
    await count(4);
    assert.equal(await page.locator('.topic-header-wait').textContent().then(text => text.trim().includes('2')), true);
    await title.click();
    await otherQuestions.waitFor();
    assert.equal(await rows.count(), 4);
    assert.equal(await page.locator('#outline-only-waiting').textContent().then(text => text.trim()), '82 waiting on you');
    await page.screenshot({ path: join(output, label + '-outcome.png') });
    await scopeLink.click();
    await count(82);
    await scopeLink.getByText('Only this outcome ›').waitFor();
    const more = panel.getByRole('button', { name: 'Show more' });
    const firstPage = await rows.count();
    await more.click();
    await rows.nth(firstPage).waitFor();
    assert.ok(await rows.count() > firstPage);
    assert.ok(reads.some(args => !args.workspace_id && args.cursor));
    let switchAt = reads.length;
    await scopeLink.click();
    await count(4);
    await otherQuestions.waitFor();
    assert.equal(await rows.count(), 4);
    assert.ok(reads.slice(switchAt).every(args => args.workspace_id === 'w1' && !args.cursor));

    await page.locator('.topic-header-wait').click();
    await count(2);
    await scopeLink.getByText('2 more in this outcome ›').waitFor();
    await page.screenshot({ path: join(output, label + '-topic.png') });
    await scopeLink.click();
    await count(4);
    await otherQuestions.click();
    await count(82);
    await loadDocument(() => page.reload());
    await count(4);
    switchAt = reads.length;
    await open('/?topic=' + seed.other_topic);
    try {
      await count(78);
      const outcomeReads = reads.slice(switchAt).filter(args => args.workspace_id === 'for-you-build');
      assert.ok(outcomeReads.length);
      assert.ok(outcomeReads.every(args => !Object.hasOwn(args, 'exclude_root')));
    } catch (error) {
      await page.screenshot({ path: join(output, label + '-other-outcome-failure.png') });
      throw new Error(JSON.stringify({ url: page.url(), title: await page.locator('#topic-title').textContent(),
        panel: await panel.allTextContents(), reads: reads.slice(switchAt), errors }), { cause: error });
    }
    await open('/?workspace=for-you-build');
    await count(78);
    await open('/?workspace=w1');
    await count(4);
    await title.click();
    await otherQuestions.waitFor();
    await page.screenshot({ path: join(output, label + '-outcome-home.png') });
    switchAt = reads.length;
    await open('/');
    await page.locator('#waiting-on-you').getByRole('link', { name: 'Build topic' }).waitFor();
    await page.locator('#waiting-on-you').getByRole('link', { name: 'Second Design topic' }).waitFor();
    assert.ok(reads.slice(switchAt).every(args => !args.workspace_id));
    assert.deepEqual(errors, []);
    results.push({ label, topic: 2, outcome: 4, otherOutcome: 78, everywhere: 82, pagingRestarted: true });
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
