import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const results = [];

for (const [engine, launcher, width] of [['chromium', chromium, 1280], ['webkit', webkit, 390]]) {
  const schemes = ['light', 'dark'].filter(scheme => `${engine}-${width}-${scheme}`.includes(only));
  if (!schemes.length) continue;
  const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    for (const colorScheme of schemes) {
      const id = `${engine}-${width}-${colorScheme}`;
      const desktop = width > 760;
      const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme,
        hasTouch: !desktop, reducedMotion: 'reduce' });
      const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
      const fixture = fixtureControl(child);
      try {
        const page = await context.newPage();
        page.setDefaultTimeout(12000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const { origin } = await fixture.control({ method: 'ready' });
        const { title, target, words, tall } = await fixture.control({ method: 'pinned-topic-header' });
        await page.goto(`${origin}/?topic=t1&message=${target}&land=question`);
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(await page.locator('#topic-title').textContent(), title);
        const bar = page.locator('.topic-header-bar');
        const pinned = page.locator('.topic-header-bar[data-pinned]');
        const padding = () => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0);
        const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
        assert.equal(await noSideways(), true);
        const landed = page.locator(`[data-question-source="${target}"]:focus, [data-id="${target}"]:focus`);
        await landed.waitFor();
        const clearance = await padding(), box = await landed.boundingBox();
        assert.ok(box.y >= clearance - 1 && box.y < 880, `${id} linked card top ${box.y}, clearance ${clearance}`);
        assert.equal(await noSideways(), true);
        await page.screenshot({ path: join(output, `${id}-linked.png`) });
        if (desktop) {
          const compact = bar.getByRole('button', { name: `Back to top: ${title}` });
          await bar.waitFor();
          await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          await compact.waitFor({ state: 'hidden' });
          const fullTitle = await page.locator('.title-row').boundingBox();
          const initialBar = await bar.boundingBox();
          assert.equal(initialBar.y - (fullTitle.y + fullTitle.height), 12);
          await page.mouse.move(width / 2, 480);
          await page.mouse.wheel(0, 1500);
          await pinned.waitFor();
          const y = await page.evaluate(() => scrollY);
          assert.ok(y > 0);
          assert.ok(await page.locator('.title-row').evaluate(row => row.getBoundingClientRect().bottom <= 0));
          assert.equal(await bar.locator('.topic-header-roster').isVisible(), false);
          assert.equal(await bar.getByRole('tab', { name: 'Feed', selected: true }).isVisible(), true);
          const geometry = await compact.evaluate(node => {
            const style = getComputedStyle(node);
            return { clipped: node.scrollWidth > node.clientWidth, max: node.clientWidth, font: style.fontSize,
              ellipsis: style.textOverflow, noWrap: style.whiteSpace };
          });
          assert.ok(geometry.clipped && geometry.max <= 230);
          assert.deepEqual([geometry.font, geometry.ellipsis, geometry.noWrap], ['15px', 'ellipsis', 'nowrap']);
          const barBox = await pinned.boundingBox();
          assert.ok(barBox.y >= 0 && barBox.y < 2);
          assert.equal(await padding(), barBox.y + barBox.height);
          assert.equal(await noSideways(), true);
          await page.screenshot({ path: join(output, `${id}-pinned.png`) });

          const wait = bar.locator('.topic-header-wait');
          const question = page.locator(`[data-question-source="${target}"]:visible, [data-id="${target}"]:focus`);
          await question.evaluate(node => scrollBy({ top: node.getBoundingClientRect().top - 10, behavior: 'instant' }));
          assert.ok((await question.boundingBox()).y < barBox.height - 1, 'the question starts behind the bar');
          await wait.click();
          const scoped = page.locator('.for-you-window .for-you-scope button[aria-pressed="true"]');
          await scoped.waitFor();
          assert.match(await scoped.textContent(), /Workshop schedule and room assignments/);
          assert.equal(await pinned.isVisible(), true);
          await page.locator('.for-you-window').getByRole('button', { name: 'Close For you' }).click();
          await compact.click();
          await page.waitForFunction(() => scrollY === 0);
          await pinned.waitFor({ state: 'detached' });
          assert.equal(await compact.isVisible(), false);
          assert.equal(await bar.locator('.topic-header-roster').isVisible(), true);
          await bar.getByRole('tab', { name: 'Feed', selected: true }).focus();
          await page.keyboard.press('ArrowDown');
          await page.waitForFunction(() => !document.activeElement.closest('.topic-header-bar') &&
            Boolean(document.activeElement.closest('.feed-filters, #messages')));

          const detail = await context.newPage();
          detail.on('pageerror', error => errors.push(error.message));
          detail.setDefaultTimeout(12000);
          await detail.goto(`${origin}/?topic=t1&message=${tall}&land=only`);
          const exact = detail.locator(`.message-card[data-id="${tall}"]:focus`);
          await exact.waitFor();
          const longCard = await exact.boundingBox();
          assert.ok(longCard.height > 880);
          assert.ok(longCard.y >= clearance - 1 && longCard.y <= clearance + 1,
            `The tall message starts at ${longCard.y}, with ${clearance}px clearance`);
          await exact.evaluate(() => scrollBy({ top: 28, behavior: 'instant' }));
          await detail.mouse.move(longCard.x + 40, 140);
          const toolbar = detail.getByRole('toolbar', { name: 'This message' });
          await toolbar.waitFor();
          const dock = await toolbar.boundingBox();
          assert.ok((await exact.boundingBox()).y < clearance);
          assert.ok(dock.y >= clearance + 4, `The toolbar docks at ${dock.y}, below the ${clearance}px bar`);
          await detail.screenshot({ path: join(output, `${id}-tall-card.png`) });
          await exact.evaluate(node => scrollBy({ top: node.getBoundingClientRect().bottom - 10, behavior: 'instant' }));
          assert.ok((await exact.boundingBox()).y + longCard.height < clearance);
          await toolbar.waitFor({ state: 'hidden' });
          await detail.close();
        } else {
          assert.equal(await bar.getAttribute('data-phone'), '');
          assert.equal(await padding(), 48);
        }

        assert.deepEqual(errors, [], id);
        results.push({ id, clearance, linkedCardTop: box.y, passed: true });
        console.log(`PASS ${id}`);
      } catch (error) {
        await context.pages()[0]?.screenshot({ path: join(output, `${id}-failure.png`) }).catch(() => {});
        throw error;
      } finally {
        await context.close();
        child.stdin.end();
        assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
      }
    }
  } finally { await browser.close(); }
}

assert.ok(results.length, 'Select at least one browser case');
await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2) + '\n');
