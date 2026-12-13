import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py',
  '--freshness', '--media', '--knowledge-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];

async function compactSource(chip, label) {
  assert.equal(await chip.getAttribute('title'), label);
  assert.equal(await chip.textContent(), label);
  const layout = await chip.evaluate(node => ({
    height: node.getBoundingClientRect().height,
    clipped: node.scrollWidth > node.clientWidth,
    overflow: getComputedStyle(node).textOverflow,
    whiteSpace: getComputedStyle(node).whiteSpace,
  }));
  assert.deepEqual(layout, { height: 19, clipped: true, overflow: 'ellipsis', whiteSpace: 'nowrap' });
}

async function fits(page, width) {
  const measured = await page.locator('.topic-knowledge').evaluate(panel => {
    const box = panel.getBoundingClientRect();
    const root = document.scrollingElement;
    root.scrollLeft = 100;
    return { left: box.left, right: box.right, width: root.clientWidth, scrollLeft: root.scrollLeft };
  });
  assert.equal(measured.width, width);
  assert.equal(measured.scrollLeft, 0);
  assert.ok(measured.left >= 0 && measured.right <= width, JSON.stringify(measured));
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  const seeded = await control({ method: 'knowledge_seed' });
  const currentCount = async () => (await control({
    method: 'agent_view', actor, name: 'knowledge', args: { topic_id: 't1' },
  })).current_count;
  for (const [engine, width] of [['chromium', 1280], ['webkit', 390]]) {
    const phone = width < 760;
    const initialCount = await currentCount();
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme: 'dark',
        isMobile: phone, hasTouch: phone });
      await context.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const reads = [], writes = [], pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/view' && request.method() === 'POST') {
          const view = request.postDataJSON();
          if (view.name?.startsWith('knowledge')) reads.push(view);
        }
      });
      await page.goto(origin + '/?topic=t1');
      await page.locator('#messages .message-card').first().waitFor();
      const tab = page.getByRole('tab', { name: /^Knowledge/ });
      await tab.waitFor();
      assert.equal(await tab.getAttribute('aria-selected'), 'false');
      assert.equal(reads.length, 0, 'Feed opening requested a Knowledge read');
      await tab.click();
      await page.getByRole('heading', { name: 'All facts' }).waitFor();
      assert.equal(await tab.getAttribute('aria-selected'), 'true');
      await page.locator('.knowledge-summary', { hasText: String(initialCount) + ' facts' }).waitFor();
      const replacement = page.locator('.knowledge-row').filter({ hasText: seeded.facts[2] });
      await replacement.getByRole('button', { name: seeded.facts[1] }).waitFor();
      assert.equal(await replacement.locator('.knowledge-in-context').count(), 1);
      await replacement.getByRole('button', { name: 'Earlier versions ›' }).click();
      await replacement.getByRole('button', { name: seeded.facts[0] }).waitFor();
      assert.equal(await replacement.locator('.knowledge-history').count(), 2);
      const byline = await replacement.locator('.knowledge-fact-meta').evaluate(line => {
        return [...line.querySelectorAll('.knowledge-source')].map(chip => {
          const style = getComputedStyle(chip);
          const rect = chip.getBoundingClientRect();
          return { fontSize: style.fontSize, lineHeight: style.lineHeight, height: rect.height, top: rect.top };
        });
      });
      assert.equal(byline.length, 2);
      for (const chip of byline) {
        assert.equal(chip.fontSize, '11px');
        assert.equal(chip.lineHeight, '17px');
        assert.equal(chip.height, 19);
      }
      if (!phone) assert.equal(byline[0].top, byline[1].top);
      await fits(page, width);
      await page.screenshot({ path: join(output, 'all-facts-' + width + '.png') });

      const more = page.getByRole('button', { name: 'More facts' });
      await more.click();
      await more.waitFor({ state: 'hidden' });
      assert.equal(await page.locator('.knowledge-row').count(), initialCount);
      assert.equal(await page.getByRole('heading', { name: /^Wildlife/ }).count(), 1);
      assert.equal(reads.filter(view => view.name === 'knowledge' && view.args.cursor).length, 1);
      const longFile = 'Estuary survey and tide observations at the site.html';
      await compactSource(page.getByRole('button', { name: longFile, exact: true }), longFile);
      await replacement.getByRole('button', { name: seeded.facts[2], exact: true }).click();
      const card = page.getByRole('complementary', { name: 'Fact card' });
      await card.getByText(seeded.facts[2], { exact: true }).waitFor();
      const staticPath = card.getByText('/survey/estuary/reports/field-records/winter-notes.md:860', { exact: true });
      assert.deepEqual(await staticPath.evaluate(node => {
        const style = getComputedStyle(node);
        return { overflow: style.overflow, whiteSpace: style.whiteSpace };
      }), { overflow: 'visible', whiteSpace: 'normal' });
      const popup = page.waitForEvent('popup');
      await card.getByRole('button', { name: 'Survey map' }).click();
      const file = await popup;
      const download = file.getByRole('link', { name: 'Download' });
      await download.waitFor();
      assert.equal(await download.getAttribute('download'), 'document.html');
      await card.getByRole('button', { name: 'Close' }).click();
      await file.getByText('File no longer available').waitFor();
      await file.close();
      await replacement.getByRole('button', { name: seeded.facts[2], exact: true }).click();
      await card.getByText(seeded.facts[2], { exact: true }).waitFor();
      await card.getByRole('button', { name: 'Survey notes' }).click();
      await page.locator('#reader[open]').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#reader').waitFor({ state: 'hidden' });
      if (phone) await page.keyboard.press('Escape');
      else await card.getByRole('button', { name: 'Close' }).click();
      await card.waitFor({ state: 'hidden' });

      let dropFirst = !phone;
      await page.route('**/api/command', async route => {
        const command = route.request().postDataJSON();
        if (command.kind !== 'knowledge.add') return route.continue();
        writes.push(command);
        if (!dropFirst) return route.continue();
        dropFirst = false;
        const response = await route.fetch();
        assert.equal((await response.json()).status, 'committed');
        await route.abort();
      });
      await page.getByRole('button', { name: '＋ Add a fact' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a fact' });
      await dialog.getByLabel('Subject').fill('Tides');
      await dialog.getByLabel('Fact').fill(phone ? 'The phone survey recorded a spring tide.' : 'The desktop survey recorded an ebb tide.');
      if (phone) {
        await dialog.getByLabel('Source type').selectOption('file');
        await dialog.getByLabel('Find a file').fill('document');
        await dialog.getByRole('button', { name: 'document.html' }).click();
      } else {
        await dialog.getByLabel('Source type').selectOption('message');
        await dialog.getByLabel('Find a message or paste its link').fill('exact passage');
        await dialog.locator('.knowledge-pick-result').first().click();
        await dialog.getByLabel('Source type').selectOption('url');
        await dialog.getByLabel('Source URL').fill('https://example.com/survey');
        await dialog.getByRole('button', { name: 'Use URL' }).click();
      }
      await dialog.getByRole('button', { name: 'Add fact' }).click();
      if (!phone) {
        await dialog.getByRole('button', { name: 'Retry save' }).click();
        assert.equal(writes.length, 2);
        assert.deepEqual(writes[0], writes[1], 'the response was lost, so retry must use the same operation');
      }
      await dialog.waitFor({ state: 'hidden' });
      await page.locator('.knowledge-summary', { hasText: String(initialCount + 1) + ' facts' }).waitFor();
      assert.equal(writes[0].args.sources[0].kind, phone ? 'file' : 'message');
      if (!phone) assert.equal(writes[0].args.sources[1].kind, 'url');
      const longUrl = 'https://example.com/survey';
      await compactSource(page.getByRole('link', { name: longUrl, exact: true }), longUrl);
      assert.equal(await currentCount(), initialCount + 1);
      if (!phone) {
        const item = page.getByRole('button', { name: 'Survey observation 18.', exact: true });
        await item.click();
        await card.getByRole('button', { name: 'Correct…' }).click();
        const correction = page.getByRole('dialog', { name: 'Correct fact' });
        const words = correction.getByLabel('Fact', { exact: true });
        const newWords = 'We rechecked survey observation 18.';
        await words.fill(newWords);
        await correction.getByLabel('Source type').selectOption('url');
        await correction.getByLabel('Source URL').fill('https://example.com/rechecked');
        const id = await item.getAttribute('data-fact-id');
        await control({ method: 'knowledge_pin', fact_id: id, operation_id: 'knowledge-fixture-stale-pin' });
        await correction.getByRole('button', { name: 'Save correction' }).click();
        await correction.getByText('This fact changed. Review your correction and save again.').waitFor();
        assert.equal(await words.inputValue(), newWords);
        await correction.getByRole('button', { name: 'Save correction' }).click();
        await correction.waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: newWords, exact: true }).waitFor();
      }
      const cliAdd = await control({ method: 'knowledge_cli', operation_id: 'cli-add-' + width,
        subject: 'Harbor ' + width, words: 'The CLI added a harbor observation.' });
      await page.locator('.knowledge-summary', { hasText: String(initialCount + 2) + ' facts' }).waitFor();
      await page.getByRole('heading', { name: new RegExp('^Harbor ' + width) }).waitFor();
      assert.equal(await tab.locator('.topic-knowledge-count').innerText(), String(initialCount + 2));
      await page.locator('[data-fact-id="' + cliAdd.fact_id + '"]').click();
      await card.getByText('Current', { exact: true }).waitFor();
      const cliReplacement = await control({ method: 'knowledge_cli', operation_id: 'cli-replace-' + width,
        replaces: cliAdd.fact_id, subject: 'Harbor ' + width, words: 'The CLI corrected the harbor observation.' });
      await card.locator('.knowledge-state', { hasText: 'Replaced' }).waitFor();
      await card.getByRole('button', { name: 'The CLI corrected the harbor observation.', exact: true }).waitFor();
      assert.equal(await page.locator('.knowledge-row [data-fact-id="' + cliReplacement.fact_id + '"]').count(), 1);
      if (!phone) {
        await card.getByRole('button', { name: 'The CLI corrected the harbor observation.', exact: true }).click();
        let releaseReceipt;
        const holdReceipt = new Promise(resolve => { releaseReceipt = resolve; });
        await page.route('**/api/command', async route => {
          if (route.request().postDataJSON().kind !== 'knowledge.pin') return route.fallback();
          const response = await route.fetch();
          assert.equal((await response.json()).status, 'committed');
          await holdReceipt;
          await route.fulfill({ response });
        });
        try {
          await card.getByRole('button', { name: 'Pin', exact: true }).click();
          const pending = card.getByRole('button', { name: 'Retry pin', exact: true });
          await pending.waitFor();
          assert.equal(await pending.isDisabled(), true);
          await card.getByRole('button', { name: 'Close' }).click();
          await page.getByRole('tab', { name: 'Feed' }).click();
          await tab.click();
          await page.locator('.knowledge-row [data-fact-id="' + cliReplacement.fact_id + '"]').click();
          await pending.waitFor();
          assert.equal(await pending.isDisabled(), true);
        } finally {
          releaseReceipt();
        }
        await card.getByRole('button', { name: 'Unpin', exact: true }).waitFor();
      }
      await card.getByRole('button', { name: 'Close' }).click();
      const duringKnowledge = reads.length;
      await page.getByRole('tab', { name: 'Feed' }).click();
      await page.locator('#messages .message-card').first().waitFor();
      await control({ method: 'knowledge_cli', operation_id: 'cli-hidden-' + width,
        subject: 'Harbor ' + width, words: 'Another observation while Feed was open.' });
      await tab.locator('.topic-knowledge-count').waitFor({ state: 'hidden' });
      assert.equal(reads.length, duringKnowledge);
      assert.deepEqual(pageErrors, []);
      results.push({ engine, width, knowledgeReadsOnOpening: 0, replacementVersions: 2,
        writeAttempts: writes.length, cliAddAndSupersede: true, knowledgeReadsAfterFeedWrite: 0,
        finalCount: await currentCount() });
      await context.close();
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'observations.json'), JSON.stringify({ results, fixtureExit }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null }, errors());
}
