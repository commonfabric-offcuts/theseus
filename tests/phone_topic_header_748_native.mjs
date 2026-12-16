import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const results = [];
const browser = await webkit.launch();

try {
  for (const [width, colorScheme] of [[390, 'light'], [390, 'dark'], [360, 'dark'], [834, 'light']]) {
    const label = `${width}-${colorScheme}`;
    if (!label.includes(filter)) continue;
    const context = await browser.newContext({ viewport: { width, height: 844 }, colorScheme,
      hasTouch: true, isMobile: width <= 760, reducedMotion: 'reduce' });
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
    const fixture = fixtureControl(child);
    try {
      const { origin } = await fixture.control({ method: 'ready' });
      const { last } = await fixture.control({ method: 'desktop-topic-header' });
      const { title, target } = await fixture.control({ method: 'pinned-topic-header' });
      await fixture.control({ method: 'desktop-header-ask', actor: last, words: 'Which notes should we include next?' });
      await fixture.control({ method: 'desktop-header-review' });
      const page = await context.newPage(), errors = [];
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      const header = page.locator('#main > .topic-header');
      const bar = page.locator('.topic-header-bar[data-phone]');
      const tray = header.locator('.topic-header-roster');
      const pinned = page.locator('.topic-header-bar[data-pinned]');
      const more = tray.getByRole('button', { name: /more in this topic/ });
      const people = tray.locator('#participants > .chips');
      const topics = header.locator('#rail-open');
      assert.equal(await bar.count(), 1, 'the phone has the topic action bar');
      assert.ok(title.length > 300);
      const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      await more.waitFor();
      assert.ok(await noSideways(), 'the long title and the folded roster fit');
      const heading = await header.locator('#topic-title').evaluate(node => {
        const cs = getComputedStyle(node);
        return { content: node.textContent, titleAttribute: node.getAttribute('title'), clamp: cs.webkitLineClamp, size: cs.fontSize,
          weight: cs.fontWeight, clipped: node.scrollHeight > node.clientHeight };
      });
      assert.deepEqual(heading, { content: title, titleAttribute: null, clamp: '2', size: '24px', weight: '800', clipped: true });
      assert.ok(await topics.isVisible());
      const eyebrow = await header.evaluate(node => {
        const controls = node.querySelector('.phone-header-controls').getBoundingClientRect();
        const outcome = node.querySelector('#workspace-name').getBoundingClientRect();
        const title = node.querySelector('#topic-title').getBoundingClientRect();
        return controls.bottom <= outcome.top && outcome.bottom <= title.top;
      });
      assert.ok(eyebrow, 'the outcome name sits between the controls and the title');
      assert.equal(await header.locator('#settings-open').count(), 0);
      for (const selector of ['#new-message', '#topic-menu']) {
        const box = await header.locator(selector).boundingBox();
        assert.ok(box?.width >= 44 && box.height >= 44, selector);
      }
      assert.equal((await bar.boundingBox()).height, 48);
      for (const tab of await bar.getByRole('tab').all()) {
        const box = await tab.boundingBox();
        assert.ok(box?.width >= 44 && box.height >= 44);
      }
      const wait = bar.locator('.topic-header-wait');
      const done = bar.getByRole('button', { name: 'Mark done' });
      await wait.waitFor();
      await done.waitFor();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await pinned.waitFor({ state: 'detached' });
      assert.equal((await wait.boundingBox()).height, 40);
      assert.equal(await bar.getByText('Ready for review', { exact: true }).isVisible(), false);
      assert.match(await wait.innerText(), /for you/);
      const controlsFit = () => bar.evaluate(node => {
        const bounds = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const left = bounds.left + parseFloat(style.paddingLeft);
        const right = bounds.right - parseFloat(style.paddingRight);
        const buttons = Array.from(node.querySelectorAll(
          '[role="tab"], .topic-header-wait, .mark-done, .topic-header-compact'))
          .map(item => item.getBoundingClientRect()).filter(box => box.width > 0).sort((a, b) => a.left - b.left);
        const words = node.querySelector('.topic-header-wait').lastElementChild;
        return words.clientWidth >= words.scrollWidth && buttons.every((box, index) => box.left >= left - 0.5 &&
          box.right <= right + 0.5 && (!index || buttons[index - 1].right <= box.left));
      });
      assert.ok(await controlsFit(), 'the tabs, wait count and Done all fit without overlapping');
      await page.screenshot({ path: join(output, label + '-rest.png') });

      await topics.tap();
      await page.locator('#rail.open').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#rail.open').waitFor({ state: 'detached' });

      const pill = people.locator(':scope > .person-pill').first();
      assert.equal((await pill.boundingBox()).height, 34);
      assert.deepEqual(await pill.evaluate(node => [getComputedStyle(node).borderRadius, getComputedStyle(node).fontSize]),
        ['8px', '13.5px']);
      assert.equal((await more.boundingBox()).height, 44);
      assert.deepEqual(await more.evaluate(node => {
        const outline = getComputedStyle(node, '::before');
        return [outline.top, outline.bottom];
      }), ['5px', '5px']);
      const edgeOf = control => control.evaluate(button => {
        const box = button.getBoundingClientRect(), row = button.closest('.topic-header-roster').getBoundingClientRect();
        const x = box.left + box.width / 2, y = row.bottom - 1;
        const hit = document.elementFromPoint(x, y);
        return { x, y, hit: button.contains(hit), belowPaint: y > box.bottom - 5, height: box.height };
      });
      const moreEdge = await edgeOf(more);
      assert.ok(moreEdge.hit && moreEdge.belowPaint, JSON.stringify(moreEdge));
      await page.touchscreen.tap(moreEdge.x, moreEdge.y);
      const popup = tray.getByRole('dialog');
      await popup.waitFor();
      const [rowBox, popupBox] = await Promise.all([tray.boundingBox(), popup.boundingBox()]);
      assert.ok(Math.abs(rowBox.x - popupBox.x) < 1 && Math.abs(rowBox.width - popupBox.width) < 1);
      await page.screenshot({ path: join(output, label + '-more.png') });
      await page.keyboard.press('Escape');
      await popup.waitFor({ state: 'hidden' });

      const gap = await people.evaluate(chips => {
        const [one, two] = Array.from(chips.children).map(node => node.getBoundingClientRect());
        const row = chips.closest('.topic-header-roster').getBoundingClientRect();
        const x = (one.right + two.left) / 2, y = row.bottom - 1;
        const hit = document.elementFromPoint(x, y);
        return { x, y, clear: !!hit?.closest('.topic-header-roster') && !hit?.closest('button, #messages') };
      });
      assert.ok(gap.clear, 'the space between two touch targets belongs to the roster');
      await page.touchscreen.tap(gap.x, gap.y);
      assert.ok(await bar.getByRole('tab', { name: 'Feed', selected: true }).isVisible());
      assert.equal(await popup.isVisible(), false);

      const name = people.locator('button.pill-name[data-topic-agent]').first();
      const nameEdge = await edgeOf(name);
      assert.ok(nameEdge.hit && nameEdge.belowPaint && nameEdge.height === 44, JSON.stringify(nameEdge));
      await page.touchscreen.tap(nameEdge.x, nameEdge.y);
      const sheet = page.locator('#new-message-sheet[open]');
      await sheet.waitFor();
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'detached' });
      await bar.getByRole('tab', { name: 'Feed', selected: true }).waitFor();

      await page.evaluate(() => window.scrollTo({ top: 1250, behavior: 'instant' }));
      await pinned.waitFor();
      assert.ok(await tray.evaluate(row => row.getBoundingClientRect().bottom <= 0),
        'people scroll away with the title');
      const compact = bar.getByRole('button', { name: `Back to top: ${title}` });
      assert.ok((await compact.boundingBox()).width <= 112);
      assert.equal(await bar.getByRole('tab', { name: 'Feed' }).locator('svg').isVisible(), false);
      assert.equal(await wait.locator('.topic-header-wait-detail').isVisible(), false);
      assert.ok(await done.isVisible());
      assert.ok(await controlsFit(), 'the pinned title yields room to the full wait count and Done');
      const barBox = await pinned.boundingBox();
      const clearance = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop));
      assert.equal(barBox.height + barBox.y, clearance);
      assert.ok(await noSideways());
      await page.screenshot({ path: join(output, label + '-pinned.png') });

      const waitBox = await wait.boundingBox();
      await page.touchscreen.tap(waitBox.x + 3, waitBox.y + 2);
      await page.locator(`#for-you-sheet [data-dossier="${target}"] a.for-you-dossier`).tap();
      const landed = page.locator(`[data-question-source="${target}"]:focus, .message-card[data-id="${target}"]:focus`);
      await landed.waitFor();
      assert.ok((await landed.boundingBox()).y >= clearance - 1, 'the For you question lands clear of the bar');
      assert.deepEqual(errors, []);
      results.push({ label, titleClamped: true, paintedPill: 34, touchRow: rowBox.height, clearance, forYouQuestion: true });
      console.log(`PASS ${label}`);
    } finally {
      await context.close();
      child.stdin.end();
      assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
    }
  }
} finally { await browser.close(); }

assert.ok(results.length);
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
