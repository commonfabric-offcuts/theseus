import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1,
  `${label}: expected ${expected}, got ${actual}`);
const drag = async (page, x, y, dx, dy) => {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
};
const afterLayout = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));

try {
  const { origin } = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'agent-card-waits' });
  const results = {};
  for (const width of [1280, 1100]) {
    const page = await browser.newPage({ viewport: { width, height: 880 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const panel = page.locator('.for-you-window');
    await panel.waitFor();
    const title = panel.locator('.floating-window-title');
    const measure = () => panel.evaluate(element => ({
      panel: element.getBoundingClientRect().toJSON(),
      composer: document.querySelector('#inline-composer').getBoundingClientRect().toJSON(),
      scroll: window.scrollY,
    }));
    const showComposer = top => page.locator('#inline-composer').evaluate((element, top) =>
      scrollBy(0, element.getBoundingClientRect().top - top), top).then(() => afterLayout(page));
    if (width === 1100) await page.locator('#main').evaluate(main => { main.style.paddingBottom = '800px'; });
    await showComposer(width === 1280 ? 360 : 540);
    const folded = await measure();
    assert.ok(folded.composer.top >= 0 && folded.composer.top < 600, JSON.stringify(folded));

    if (width === 1280) {
      const besideWidth = Math.min(344, width - 24 - folded.composer.right);
      assert.ok(besideWidth >= 280 && besideWidth < 344);
      const corner = (box, label) => {
        near(box.right, width - 12, label + ' right');
        near(box.bottom, 868, label + ' bottom');
        near(box.width, besideWidth, label + ' width');
      };
      corner(folded.panel, 'folded');
      await title.click();
      const opened = (await measure()).panel;
      corner(opened, 'opened');
      near(opened.height, 300, 'first click height');
      await page.locator('#inline-writing-body').fill('One line\nTwo lines\nThree lines');
      await afterLayout(page);
      const typed = await measure();
      corner(typed.panel, 'three lines');
      assert.ok(typed.composer.height > folded.composer.height);
      await page.evaluate(() => scrollTo(0, 0));
      await afterLayout(page);
      const offscreen = await measure();
      assert.notEqual(offscreen.scroll, typed.scroll);
      corner(offscreen.panel, 'after scrolling');
      await page.locator('#new-message').click();
      await page.locator('#new-message-sheet[open]').waitFor();
      await afterLayout(page);
      const sheet = await measure();
      corner(sheet.panel, 'pencil sheet open');
      await page.screenshot({ path: join(output, '1280-pencil.png') });
      await page.keyboard.press('Escape');
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'detached' });

      const handle = await title.boundingBox();
      await drag(page, handle.x + 36, handle.y + 18, -180, -145);
      const moved = (await measure()).panel;
      assert.ok(moved.left < opened.left - 100 && moved.top < opened.top - 100);
      const grip = await panel.locator('.floating-window-grip').boundingBox();
      await drag(page, grip.x + 8, grip.y + 8, 0, 68);
      const resized = (await measure()).panel;
      near(resized.height, 368, 'grip changes height');
      await title.click();
      const bar = (await measure()).panel;
      near(bar.bottom, resized.bottom, 'the undocked window folds toward its bottom edge');
      const foldedHandle = await title.boundingBox();
      await drag(page, foldedHandle.x + 36, foldedHandle.y + 18, 0, -32);
      const movedBar = (await measure()).panel;
      near(movedBar.bottom, bar.bottom - 32, 'the folded bar follows the pointer');
      await title.click();
      const reopened = (await measure()).panel;
      near(reopened.height, resized.height, 'floating reopens to dragged height');
      near(reopened.bottom, movedBar.bottom, 'floating opens upward from the moved bar');
      await panel.getByRole('button', { name: 'For you window actions' }).click();
      await page.getByText('Snap back', { exact: true }).click();
      await title.click();
      await title.click();
      const snapped = (await measure()).panel;
      corner(snapped, 'snapped');
      near(snapped.height, resized.height, 'docked reopens to dragged height');
      await page.reload();
      await title.click();
      near((await measure()).panel.height, resized.height, 'reopens to dragged height after reload');
      results.wide = { folded: folded.panel, opened, typed: typed.panel, offscreen: offscreen.panel, sheet: sheet.panel,
        resized, bar, movedBar, reopened, snapped };
    } else {
      near(folded.panel.bottom, folded.composer.top - 8, 'narrow folded clearance');
      await title.click();
      const opened = await measure();
      near(opened.panel.bottom, opened.composer.top - 8, 'narrow open clearance');
      near(opened.panel.height, 300, 'narrow click height');
      await showComposer(100);
      const high = await measure();
      assert.ok(high.composer.top < 300);
      near(high.panel.height, 300, 'composer does not cap height');
      near(high.panel.bottom, 868, 'full height fits in the corner below a high composer');
      assert.ok(await page.locator('#inline-send').evaluate(button => {
        const box = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), 'opening the window leaves the inline Send button clickable');
      await showComposer(40);
      const higher = await measure();
      assert.ok(higher.composer.top < high.composer.top - 40);
      near(higher.panel.bottom, high.panel.bottom, 'scrolling a high composer leaves the corner fixed');
      await page.evaluate(() => scrollTo(0, 0));
      await afterLayout(page);
      const offscreen = await measure();
      near(offscreen.panel.bottom, 868, 'narrow with composer out of view');
      results.narrow = { folded, opened, high, higher, offscreen };
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
}
