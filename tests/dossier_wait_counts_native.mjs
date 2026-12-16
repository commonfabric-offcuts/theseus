import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const results = [];
try {
  for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const label = `${width}-${colorScheme}`;
    if (!label.includes(filter)) continue;
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const fixture = fixtureControl(child);
    const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme, hasTouch: width === 390 });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const press = locator => width === 390 ? locator.tap() : locator.click();
    const screenshot = stage => page.screenshot({ path: join(output, `${label}-${stage}.png`) });
    try {
      const { origin } = await fixture.control({ method: 'ready' });
      const { first, go, preview, item } = await fixture.control({ method: 'dossier-wait-counts' });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const title = page.locator('#topic-description .topic-state.mine');
      const rail = page.locator('#outline-only-waiting');
      const pill = page.locator('#participants [data-topic-team="agent-a"]');
      for (const accepts of [3, 2]) {
        const total = 2 + accepts;
        const words = `2 questions · ${accepts} to accept`;
        await page.locator(`#participants [data-topic-team="agent-a"][data-agent-waiting="${total}"]`).waitFor();
        assert.ok((await pill.getAttribute('title')).includes(words));
        assert.match(await title.textContent(), /^Waiting on you\b/);
        assert.ok(!(await title.textContent()).includes(words));
        assert.ok((await title.getAttribute('title')).includes(`For you · ${words}`));
        await page.waitForFunction(words => document.querySelector('#outline-only-waiting')?.getAttribute('aria-description') === words, words);
        assert.equal(await rail.getAttribute('title'), null);
        assert.equal(await rail.getAttribute('aria-description'), words);
        assert.equal((await rail.textContent()).trim(), `${total} waiting on you`);
        await title.scrollIntoViewIfNeeded();
        await screenshot(`feed-${accepts}`);
        await press(page.locator('#open-dossiers-count'));
        const list = page.locator('#open-dossiers-popup[open]');
        const row = list.locator(`[data-open-dossier="${go}"]`);
        await row.waitFor();
        assert.match(await row.getAttribute('aria-label'), /1 question\b/);
        assert.equal((await row.locator('.open-dossier-detail').textContent()).includes('1 question'), false);
        const payload = list.locator(`[data-open-dossier="${preview}"]`);
        const payloadLabel = await payload.getAttribute('aria-label');
        assert.equal(payloadLabel.includes('1 to accept'), accepts === 3);
        assert.equal(payloadLabel.includes('Live in Release 9'), accepts === 2);
        assert.equal((await payload.locator('.open-dossier-detail').textContent()).includes('1 to accept'), false);
        await page.waitForFunction(() => {
          const popup = document.querySelector('#open-dossiers-popup[open]');
          return popup && getComputedStyle(popup).opacity === '1' &&
            popup.getAnimations({ subtree: true }).every(animation =>
              animation.playState !== 'running' || animation.effect?.getTiming().iterations === Infinity);
        });
        await screenshot(`dossiers-${accepts}`);
        await page.keyboard.press('Escape');
        await press(page.locator('#topic-team-link'));
        const card = page.locator('.topic-agents-list [data-team-actor="agent-a"]');
        await card.getByRole('heading', { name: `For you · ${words}`, exact: true }).waitFor();
        await screenshot(`card-${accepts}`);
        await press(card.getByRole('button', { name: `+${total - 1} more ›`, exact: true }));
        const day = page.locator('[data-agent-view="agent-a"]');
        await day.getByRole('heading', { name: `Waiting on you · ${words}`, exact: true }).waitFor();
        const cards = day.locator('.agent-day-group').first().locator('.agent-day-cover');
        assert.equal(await cards.count(), total);
        const roots = await cards.evaluateAll(items => items.map(card => card.dataset.dossier));
        assert.ok(roots.includes(first) && roots.includes(go));
        assert.equal(roots.includes(preview), accepts === 3);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
        await screenshot(`waiting-${accepts}`);
        if (accepts === 3) {
          await page.goto(origin + '/?topic=t1');
          const dossier = page.locator(`#messages .reply-stack[data-dossier="${preview}"]`);
          await dossier.getByRole('button', { name: 'Accept', exact: true }).waitFor();
          for (const [method, flag, hide] of [
            ['move-dossier-preview', 'bring_back', false],
            ['trash-dossier-preview', 'trashed', true],
          ]) {
            await fixture.control({ method, root: preview, [flag]: hide });
            await page.waitForFunction(() => document.querySelector('#outline-only-waiting')?.title === '2 questions · 2 to accept');
            await page.locator('#participants [data-topic-team="agent-a"][data-agent-waiting="4"]').waitFor();
            await fixture.control({ method, root: preview, [flag]: !hide });
            await page.waitForFunction(() => document.querySelector('#outline-only-waiting')?.title === '2 questions · 3 to accept');
            await page.locator('#participants [data-topic-team="agent-a"][data-agent-waiting="5"]').waitFor();
            await dossier.getByRole('button', { name: 'Accept', exact: true }).waitFor();
          }
          const recorded = await fixture.control({ method: 'record-dossier-preview-release', item });
          assert.equal(recorded.recorded, true);
          await dossier.getByText('Live in Release 9', { exact: true }).waitFor();
          assert.equal(await dossier.getByRole('button', { name: 'Accept', exact: true }).count(), 0);
          await dossier.scrollIntoViewIfNeeded();
          await screenshot('released');
        }
      }
      results.push(label);
    } catch (error) {
      await screenshot('failure').catch(() => {});
      throw error;
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally {
  await browser.close();
}
assert.ok(results.length);
await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2) + '\n');
