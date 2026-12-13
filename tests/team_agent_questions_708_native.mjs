import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const results = [];
try {
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const caseName = `${width}-${theme}`;
    if (only && !caseName.includes(only)) continue;
    const touch = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme: theme, hasTouch: touch });
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const fixture = fixtureControl(child);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    const press = locator => touch ? locator.tap() : locator.click();
    try {
      const { origin } = await fixture.control({ method: 'ready' });
      const { first } = await fixture.control({ method: 'agent-questions' });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const name = page.locator('#participants [data-topic-team="agent-a"]');
      const badge = name.locator('..').locator('button.pill-wait-count');
      const day = page.locator('[data-agent-view="agent-a"]');
      const waiting = day.locator('section').filter({ has: page.getByRole('heading', { name: /^Waiting on you ·/ }) });
      const card = source => waiting.locator(`[data-wait-source="${source}"]`);
      const openDay = async () => {
        await press(page.getByRole('tab', { name: /^Agents/ }));
        await press(page.locator('.topic-agents-list [data-team-actor=agent-a] button[data-team-action=agent]'));
      };
      const back = async () => {
        await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
        await press(page.getByRole('tab', { name: 'Feed', exact: true }));
      };
      const count = async number => {
        await waiting.getByRole('heading', { name: `Waiting on you · ${number}`, exact: true }).waitFor();
        if (number) await badge.getByText(String(number), { exact: true }).waitFor();
        else await badge.waitFor({ state: 'hidden' });
      };
      const badgeBox = await badge.boundingBox();
      assert.ok(badgeBox && (!touch || badgeBox.width >= 44 && badgeBox.height >= 44));
      assert.equal(await badge.getAttribute('title'), 'Go to Builder’s oldest question to you');
      await openDay();
      await count(1);
      await card(first).getByRole('heading', { name: 'Keep the release order?' }).waitFor();
      await card(first).getByRole('cell', { name: 'Ready', exact: true }).waitFor();
      const cardText = await card(first).innerText();
      assert.match(cardText, /Context line 8/);
      assert.doesNotMatch(cardText, /Context line 9|Host chart context|Reviewer’s separate question/);
      assert.equal(await waiting.locator('.dossier-cover, .dev-release-charts').count(), 0);
      assert.equal(await waiting.locator('.agent-day-question').count(), 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      await page.screenshot({ path: join(output, `${caseName}-one.png`), fullPage: true });

      async function exact(source) {
        await day.waitFor({ state: 'detached' });
        const focused = page.locator(`[data-question-source="${source}"]:focus, [data-id="${source}"]:focus`);
        await focused.waitFor();
        return focused;
      }

      await back();
      if (touch) await press(badge);
      else await badge.press('Enter');
      await exact(first);

      const { second, third } = await fixture.control({ method: 'agent-questions-more' });
      await openDay();
      await count(2);
      assert.deepEqual(await waiting.locator('.agent-day-question').evaluateAll(cards => cards.map(node => node.dataset.waitSource)),
        [first, second, third]);
      await page.screenshot({ path: join(output, `${caseName}-three.png`), fullPage: true });

      await press(card(third).getByRole('link', { name: /in The follow-up dossier/ }));
      await exact(third);
      await press(badge);
      const firstWait = await exact(first);
      await press(firstWait.getByRole('button', { name: /Keep.*default/ }).first());
      await badge.getByText('1', { exact: true }).waitFor();

      await openDay();
      await count(1);
      await card(first).waitFor({ state: 'detached' });
      await press(card(second).getByRole('button', { name: /Keep.*default/ }));
      await card(second).waitFor({ state: 'detached' });
      await count(1);
      await press(card(third).getByRole('button', { name: 'Change', exact: true }));
      await card(third).waitFor({ state: 'detached' });
      await count(0);

      const { source: preview, topic: previewTopic } = await fixture.control({ method: 'agent-question-distant-preview' });
      await waiting.getByRole('heading', { name: 'Waiting on you · 1', exact: true }).waitFor();
      await badge.waitFor({ state: 'hidden' });
      const accepted = page.waitForResponse(response => {
        if (!response.url().endsWith('/api/command')) return false;
        const request = response.request().postDataJSON();
        return request?.kind === 'message.thumb' && request.target?.message_id === preview;
      });
      await press(card(preview).getByRole('button', { name: 'Accept', exact: true }));
      const receipt = await (await accepted).json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.result.topic_id, previewTopic);
      assert.equal(receipt.result.message_id, preview);
      await card(preview).waitFor({ state: 'detached' });
      await count(0);
      assert.equal(new URL(page.url()).searchParams.get('topic'), 't1');

      const { source: privateWait } = await fixture.control({ method: 'agent-question-private-wait' });
      await count(1);
      assert.equal(await badge.getAttribute('title'), 'Go to Builder’s oldest wait to you');
      await card(privateWait).getByRole('heading', { name: /Please check the private plan\./ }).waitFor();
      await press(card(privateWait).getByRole('button', { name: 'Reply', exact: true }));
      const reader = page.locator('#reader:modal');
      await reader.waitFor();
      await reader.locator('#writing-body').waitFor();
      await reader.locator('#intent-row [data-intent=whisper][aria-pressed=true]').waitFor({ state: 'attached' });
      await page.keyboard.press('Escape');
      await reader.waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
      results.push({ width, theme, touch, one: first, multi: [first, second, third], badgeBox });
    } catch (error) {
      await page.screenshot({ path: join(output, `${caseName}-failure.png`), fullPage: true }).catch(() => {});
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
await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2) + '\n');
