import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
if (output) await mkdir(output, { recursive: true });
const results = [];

for (const [width, engine, colorScheme] of [[390, webkit, 'light'], [320, chromium, 'dark']]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  for (const fixtureMode of ['four-here', 'mixed', 'release-only']) {
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const fixture = fixtureControl(child);
    const options = { viewport: { width, height: 844 }, hasTouch: true, isMobile: true, colorScheme, reducedMotion: 'reduce' };
    try {
      const { origin } = await fixture.control({ method: 'ready' });
      const page = await browser.newPage(options);
      page.setDefaultTimeout(15000);
      const errors = [], reads = [];
      let leaving = false;
      page.on('pageerror', error => {
        if (engine === webkit && leaving && /\/api\/view due to access control checks\.$/.test(error.message)) return;
        errors.push(error.message);
      });
      page.on('request', request => {
        if (!request.url().endsWith('/api/view')) return;
        const body = request.postDataJSON();
        if (body?.name === 'for_you' && body.args.window) reads.push(body.args);
      });
      const chip = page.locator('#phone-for-you');
      const openSheet = () => page.locator('#phone-for-you[aria-haspopup=dialog]').tap();
      const sheet = page.locator('#for-you-sheet[open]');
      const rows = sheet.locator('.for-you-list-row:visible');
      const footer = sheet.locator('.for-you-sheet-footer');
      const count = number => sheet.getByRole('heading', { name: `For you · ${number}`, exact: true }).waitFor();
      const open = async (topic, workspace = 'w1') => {
        const list = page.waitForResponse(response => response.url().endsWith('/api/view') &&
          response.request().postDataJSON()?.name === 'for_you' &&
          response.request().postDataJSON()?.args?.workspace_id === workspace);
        leaving = true;
        try {
          await page.goto(origin + '/?topic=' + topic);
          await page.locator('body[data-ready=true]').waitFor();
          await (await list).finished();
        } finally { leaving = false; }
      };
      const snap = async name => {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        if (output) await page.screenshot({ path: join(output, `${width}-${name}.png`) });
      };
      const close = async () => {
        await sheet.getByRole('button', { name: 'Close For you' }).tap();
        await sheet.waitFor({ state: 'hidden' });
        assert.equal(await chip.evaluate(button => document.activeElement === button), true);
      };

      if (fixtureMode === 'release-only') {
        await open('t1');
        // The empty scoped response has landed, and there is no chip or header wait.
        await page.waitForFunction(() => document.querySelector('#outline-only-waiting')?.disabled === true);
        assert.equal(await chip.isVisible(), false);
        assert.equal(await page.locator('.topic-header-wait:visible').count(), 0);
        const seed = await fixture.control({ method: 'for-you-outcome', phone: true, release_only: true,
          external_release_source: true });
        await open(seed.other_topic + '&message=' + seed.note + '&land=dossier', 'for-you-build');
        await page.getByRole('button', { name: 'For you: 1 release notice elsewhere', exact: true }).waitFor();
        assert.equal(await chip.textContent().then(words => words.trim().endsWith('For you')), true);
        assert.equal(await chip.getAttribute('data-waits'), null);
        assert.equal(await page.locator('.topic-header-wait:visible').count(), 0);
        await openSheet();
        await sheet.locator(`[data-release-item="${seed.item}"]`).waitFor();
        await footer.getByRole('button', { name: 'Only this outcome ›', exact: true }).waitFor();
        await snap('release-elsewhere');
        await close();

        await open('t1');
        await page.getByRole('button', { name: 'For you: 1 release notice', exact: true }).waitFor();
        assert.equal(await chip.getAttribute('data-waits'), null);
        assert.equal(await chip.evaluate(button => getComputedStyle(button).backgroundColor),
          await page.locator('#rail-open').evaluate(button => getComputedStyle(button).backgroundColor));
        await openSheet();
        const notice = sheet.locator(`[data-release-item="${seed.item}"]`);
        await notice.getByText(`Live: Ship the Design work (${seed.item})`, { exact: true }).waitFor();
        assert.equal(await notice.locator('.for-you-agent').textContent(), 'Release 9');
        await snap('release-shipping-outcome');
        await close();
        results.push({ width, colorScheme, releaseElsewhere: true, releaseInShippingOutcome: true, empty: true });
      } else if (fixtureMode === 'mixed') {
        await fixture.control({ method: 'for-you-outcome', phone: true, split: true });
        await open('t1');
        await page.getByRole('button', { name: 'For you · 4', exact: true }).waitFor();
        await openSheet();
        await count(2);
        assert.equal(await rows.count(), 2);
        const widen = footer.getByRole('button', { name: '2 more in this outcome ›', exact: true });
        await widen.waitFor();
        await snap('mixed-topic');
        const since = reads.length;
        await widen.tap();
        await count(4);
        assert.equal(await rows.count(), 4);
        assert.ok(reads.slice(since).every(args => args.workspace_id === 'w1'));
        await footer.getByRole('button', { name: '78 more in other outcomes ›', exact: true }).tap();
        await count(82);
        assert.ok(reads.slice(since).some(args => !args.workspace_id && !args.cursor));
        await close();
        results.push({ width, colorScheme, topic: 2, siblingTopics: 2, outcome: 4, everywhere: 82 });
      } else {
        await fixture.control({ method: 'for-you-outcome', phone: true });
        await open('t1');
        await page.getByRole('button', { name: 'For you · 4', exact: true }).waitFor();
        assert.equal(await page.locator('.topic-header-wait:visible').count(), 0);
        assert.equal(await chip.getAttribute('aria-controls'), null);
        await openSheet();
        await count(4);
        assert.equal(await chip.getAttribute('aria-controls'), 'for-you-sheet');
        await footer.getByRole('button', { name: '78 more in other outcomes ›', exact: true }).waitFor();
        assert.equal(await rows.count(), 4);
        assert.equal(await sheet.getAttribute('data-topic-scope'), '');
        assert.ok(reads.some(args => args.workspace_id === 'w1' && !args.cursor));
        await snap('topic');
        const since = reads.length;
        await footer.getByRole('button', { name: '78 more in other outcomes ›', exact: true }).tap();
        await count(82);
        await footer.getByRole('button', { name: 'Only this outcome ›', exact: true }).waitFor();
        const firstPage = await rows.count();
        assert.ok(firstPage > 4);
        await sheet.getByRole('button', { name: 'Show more', exact: true }).tap();
        await rows.nth(firstPage).waitFor();
        assert.ok(reads.slice(since).some(args => !args.workspace_id && !args.cursor));
        assert.ok(reads.slice(since).some(args => !args.workspace_id && args.cursor));
        await snap('everywhere');
        await footer.getByRole('button', { name: 'Only this outcome ›', exact: true }).tap();
        await count(4);
        await footer.getByRole('button', { name: '78 more in other outcomes ›', exact: true }).waitFor();
        assert.equal(await rows.count(), 4);
        await close();

        await open('for-you-design-empty');
        await page.getByRole('button', { name: 'For you · 4', exact: true }).waitFor();
        await openSheet();
        await count(4);
        assert.equal(await sheet.getAttribute('data-topic-scope'), null);
        assert.equal(await rows.count(), 4);
        await snap('outcome');
        await close();

        await open('for-you-empty-topic', 'for-you-empty');
        await page.getByRole('button', { name: 'For you: 82 elsewhere', exact: true }).waitFor();
        assert.equal(await chip.getAttribute('data-waits'), null);
        assert.equal(await page.locator('.topic-header-wait:visible').count(), 0);
        await openSheet();
        await count(82);
        await footer.getByRole('button', { name: 'Only this outcome ›' }).tap();
        const emptyWords = footer.getByText('Nothing here needs you', { exact: true });
        const otherOutcomes = footer.getByRole('button', { name: '82 in other outcomes ›', exact: true });
        await emptyWords.waitFor();
        await otherOutcomes.waitFor();
        const wordsBox = await emptyWords.boundingBox(), linkBox = await otherOutcomes.boundingBox();
        assert.ok(wordsBox.y + wordsBox.height <= linkBox.y + 1, 'the link follows the empty words on its own line');
        assert.equal(await rows.count(), 0);
        await snap('other-outcomes');
        await close();
        results.push({ width, colorScheme, topic: 4, outcome: 4, elsewhere: 78, everywhere: 82 });
      }
      assert.deepEqual(errors, []);
      await page.close();
    } finally {
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
  await browser.close();
}
if (output) await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
