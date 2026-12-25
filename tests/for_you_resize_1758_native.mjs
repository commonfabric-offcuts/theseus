import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, engine = 'chromium'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const fixture = fixtureControl(child);
const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 1, what + ': ' + a + ' vs ' + b);
const results = [];
try {
  const { origin } = await fixture.control({ method: 'ready' });
  await fixture.control({ method: 'for-you-outcome' });
  for (const look of ['paper', 'black']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
    await page.goto(origin + '/?topic=t1');
    const panel = page.locator('.for-you-window');
    const title = panel.locator('.floating-window-title');
    const body = panel.locator('.floating-window-body');
    const grip = panel.getByRole('separator', { name: 'For you height' });
    const box = () => panel.evaluate(el => el.getBoundingClientRect().toJSON());
    const capture = name => page.screenshot({ path: join(output, look + '-' + name + '.png') });
    const ink = () => grip.evaluate(el => getComputedStyle(el, '::before').backgroundColor);
    const drag = async (handle, dx, dy, pressed) => {
      const rect = await handle.boundingBox();
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 8 });
      if (pressed) await pressed();
      await page.mouse.up();
      return box();
    };
    await panel.getByText('For you · 4', { exact: true }).waitFor();
    assert.equal(await grip.count(), 0);
    await title.click();
    await panel.locator('.for-you-list-row').first().waitFor();
    assert.equal(await grip.count(), 1, 'the expanded desktop window has a resize separator');
    assert.equal(await grip.getAttribute('aria-orientation'), 'horizontal');
    const initial = await box();
    near(initial.height, 300, 'opening height');
    const strip = await grip.boundingBox();
    near(strip.height, 12, 'hit height');
    near(strip.width, initial.width - 2, 'full inner width');
    near(strip.y + 12, (await panel.locator('.floating-window-header').boundingBox()).y, 'above header');
    assert.deepEqual(await grip.evaluate(el => {
      const pill = getComputedStyle(el, '::before');
      return [el.tabIndex, getComputedStyle(el).cursor, pill.width, pill.height];
    }), [0, 'ns-resize', '36px', '4px']);
    const idle = await ink();
    await capture('pinned');
    await grip.hover();
    const hover = await ink();
    assert.notEqual(hover, idle);
    const reader = body.locator('.for-you-list-row button:visible').first();
    const reading = () => reader.evaluate(button => [
      button.closest('.floating-window-body').scrollTop, scrollY, document.activeElement === button,
    ]);
    await reader.evaluate(button => button.focus({ preventScroll: true }));
    await body.evaluate(el => { el.scrollTop = 48; });
    const before = await reading();
    assert.ok(before[0] > 0 && before[2]);
    const taller = await drag(grip, -410, -56, async () => {
      assert.equal(await ink(), hover, 'drag remains active outside the strip');
      await capture('drag');
    });
    near(taller.height, initial.height + 56, 'pointer resize');
    near(taller.bottom, initial.bottom, 'pinned bottom');
    assert.deepEqual(await reading(), before, 'keeps list focus and scroll and feed scroll');
    await title.focus();
    await page.keyboard.press('Shift+Tab');
    assert.ok(await grip.evaluate(el => el === document.activeElement));
    await capture('keyboard');
    for (const key of ['ArrowUp', 'ArrowDown']) {
      await page.keyboard.press(key);
      const current = await box();
      near(current.height, taller.height + (key === 'ArrowUp' ? 24 : 0), key);
      near(current.bottom, initial.bottom, 'keyboard bottom');
      near(Number(await grip.getAttribute('aria-valuenow')), current.height, 'spoken height');
    }
    for (let i = 0; i < 2; i++) {
      await grip.dblclick();
      near((await box()).height, 884, 'full height');
      near((await box()).bottom, initial.bottom, 'full bottom');
      await grip.dblclick();
      near((await box()).height, taller.height, 'restored height');
    }
    await page.reload();
    await title.click();
    near((await box()).height, taller.height, 'reload after top resize');
    await drag(grip, 0, taller.height - 450);
    near((await box()).height, 450, 'chosen height before maximizing');
    await grip.dblclick();
    near((await box()).height, 884, 'maximized before reload');
    await page.reload();
    await title.click();
    near((await box()).height, 884, 'reload while maximized');
    await grip.dblclick();
    const restored = await box();
    near(restored.height, 450, 'restore the last height after reload');
    near(restored.bottom, initial.bottom, 'restored bottom after reload');
    const smallest = await drag(grip, 0, 700);
    near(smallest.bottom, initial.bottom, 'minimum bottom');
    near(smallest.height, Number(await grip.getAttribute('aria-valuemin')), 'minimum');
    const rowFits = await body.evaluate(el => {
      const row = el.querySelector('.for-you-list-row:not([hidden])');
      return row.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1;
    });
    assert.ok(rowFits);
    await capture('minimum');
    const exact = await drag(title, -120, 4 - smallest.top);
    near(exact.top, 4, 'row fits exactly at top limit');
    await grip.focus();
    await page.keyboard.press('ArrowDown');
    near((await box()).height, smallest.height, 'one-row window cannot shrink at the top limit');
    near((await box()).bottom, exact.bottom, 'one-row floating bottom');
    await capture('exact');
    await page.reload();
    await title.click();
    const largest = await drag(grip, 0, -900);
    near(largest.height, 884, 'maximum');
    near(largest.bottom, initial.bottom, 'maximum bottom');
    await drag(grip, 0, 500);
    const moved = await drag(title, -175, -125);
    near(moved.bottom, initial.bottom - 125, 'header move');
    near(moved.left, initial.left - 175, 'header x');
    const floating = await drag(grip, 0, -48);
    near(floating.height, moved.height + 48, 'floating drag');
    near(floating.bottom, moved.bottom, 'floating bottom');
    await capture('floating');
    await grip.dblclick();
    near((await box()).top, 4, 'floating top limit');
    near((await box()).bottom, moved.bottom, 'floating maximum bottom');
    await grip.dblclick();
    near((await box()).height, floating.height, 'floating restore');
    const corner = await drag(panel.locator('.floating-window-grip'), 25, 48);
    near(corner.height, floating.height + 48, 'corner height');
    near(corner.width, floating.width + 25, 'corner width');
    await title.click();
    assert.equal(await grip.count(), 0);
    near((await box()).height, 44, 'folded bar');
    await page.reload();
    await title.click();
    near((await box()).height, corner.height, 'corner reload');
    assert.deepEqual(errors, []);
    results.push({ look, idle, hover, before, initial, taller, restored, smallest, exact, largest, floating, corner });
    await page.close();
  }
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
}
