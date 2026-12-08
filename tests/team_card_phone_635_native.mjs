import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, select = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--long-location', '--long-card-copy']);
const { control, exit, errors } = fixtureControl(fixture);

try {
  const { origin } = await control({ method: 'ready' });
  for (const [engine, width] of [[webkit, 390], [chromium, 1280]]) {
    if (!new RegExp(select).test(engine.name())) continue;
    const phone = engine === webkit;
    const browser = await engine.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
    try {
      for (const colorScheme of ['light', 'dark']) {
        const variant = engine.name() + '-' + colorScheme;
        const page = await browser.newPage({
          viewport: { width, height: 850 }, isMobile: phone, hasTouch: phone, colorScheme, reducedMotion: 'reduce',
        });
        page.setDefaultTimeout(8_000);
        const pageErrors = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        const press = target => phone ? target.tap() : target.click();
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await press(page.locator('#topic-team-link'));
        const card = page.locator('.topic-agents-page .team-grid [data-team-actor="agent-a"]');
        const topics = card.locator('.agent-card-topic-link');
        await topics.nth(2).waitFor();
        const outputs = card.locator('.agent-output-body > .agent-output-grid');
        await outputs.locator('.file-tile').nth(2).waitFor();
        const queue = card.getByRole('button', { name: /^1 ask ·/ });
        await queue.waitFor();
        await card.scrollIntoViewIfNeeded();
        const measured = await card.evaluate(card => {
          const box = card.getBoundingClientRect();
          const overflowing = [...card.querySelectorAll('*')].filter(node => {
            if (node.closest('.file-tile')) return false;
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && (rect.right > box.right + 0.5 || rect.left < box.left - 0.5);
          }).map(node => node.getAttribute('class'));
          const rows = [...card.querySelectorAll('.agent-card-topic-link')];
          const topicsEnd = card.querySelector('.agent-card-outputs').getBoundingClientRect().top;
          return {
            innerWidth, scrollWidth: document.documentElement.scrollWidth, scale: visualViewport.scale,
            overflowing,
            rowOverlap: rows.some((row, index) => {
              const title = row.querySelector('.agent-card-topic-title').getBoundingClientRect();
              const preview = row.querySelector('.agent-card-topic-preview').getBoundingClientRect();
              const nextTop = rows[index + 1]?.getBoundingClientRect().top ?? topicsEnd;
              return title.bottom > preview.top + 0.5 || preview.bottom > nextTop + 0.5;
            }),
            sizes: [...card.querySelectorAll('.agent-card-topic-preview')].map(node => getComputedStyle(node).fontSize),
          };
        });
        console.log(variant, JSON.stringify(measured));
        await page.screenshot({ path: join(output, variant + '-grid.png') });
        assert.equal(measured.scrollWidth, width);
        assert.equal(measured.innerWidth, width);
        assert.equal(measured.scale, 1);
        assert.deepEqual(measured.overflowing, []);
        assert.equal(measured.rowOverlap, false);
        assert.deepEqual([...new Set(measured.sizes)], ['12px']);
        const previews = await card.locator('.agent-card-opening').allTextContents();
        assert.deepEqual(previews, ['3467c029', '1ff10753', 'a11edc42'].map(sha => `Approved, on ${sha}. The checks passed.`));
        assert.match(await queue.textContent(), /^1 ask · “Please check the revised layout/);
        assert.ok((await queue.textContent()).length >= 150);
        assert.equal(await queue.evaluate(button => getComputedStyle(button).textOverflow), 'ellipsis');
        const queueSection = card.locator('.agent-card-queue');
        assert.equal(await queueSection.getByRole('heading').textContent(), 'Its queue');
        const queueLines = await queueSection.getByRole('listitem').allTextContents();
        assert.equal(queueLines.length, 3);
        assert.match(queueLines[0], /^\d+ messages to handle$/);
        assert.match(queueLines[1], /^1 ask · “Please check/);
        assert.equal(queueLines[2], 'Build item 230');
        const activity = card.locator('.agent-card-activity');
        assert.match(await activity.textContent(), /^Wrote (just now|.+ ago) · Hosted$/);
        assert.equal(await activity.evaluate(node => node.scrollWidth <= node.clientWidth), true);
        await press(queue);
        const asks = page.getByRole('dialog', { name: 'Open asks · Builder' });
        await asks.getByRole('link').waitFor();
        await press(asks.getByRole('button', { name: 'Close' }));
        await asks.waitFor({ state: 'hidden' });
        if (phone) {
          assert.equal(await outputs.evaluate(row => {
            row.scrollLeft = row.scrollWidth;
            return row.scrollLeft > 0 && getComputedStyle(row).overflowX === 'auto';
          }), true, 'the output tiles scroll within their row');
        }
        await press(card.getByRole('button', { name: 'Builder', exact: true }));
        const day = page.locator('[data-agent-view="agent-a"]');
        await day.locator('.agent-calendar').waitFor();
        const dayOutputs = day.locator('.agent-output-body > .agent-output-grid');
        await dayOutputs.locator('.file-tile').nth(5).waitFor();
        assert.equal(await dayOutputs.evaluate(grid => {
          const tiles = [...grid.querySelectorAll('.file-tile')].map(node => node.getBoundingClientRect());
          return grid.scrollWidth <= grid.clientWidth && tiles[2].top === tiles[0].top && tiles[3].top > tiles[0].top;
        }), true, 'the one-agent view keeps all six outputs in two rows');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        assert.equal(await page.evaluate(() => visualViewport.scale), 1);
        await page.screenshot({ path: join(output, variant + '-day.png') });
        assert.deepEqual(pageErrors, []);
        await page.close();
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
