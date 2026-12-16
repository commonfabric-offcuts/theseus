import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-picture-fixture', '--wiki-research-home-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const alt = 'Map of the fictional estuary';
const results = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), engine, cases: [] };

const paint = button => button.evaluate(node => {
  const style = getComputedStyle(node);
  return { background: style.backgroundColor, image: style.backgroundImage,
    hovered: node.matches(':hover'), active: node.matches(':active') };
});

async function loaded(image) {
  await image.and(image.page().locator('img[src]')).waitFor();
  await image.evaluate(node => node.decode());
}

let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const seed = await control({ method: 'wiki_picture_setup' });
  await control({ method: 'wiki_picture_offer', variant: 'first', alt, ...seed });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

  for (const look of ['black', 'paper']) for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 960 }, colorScheme });
    const result = { look, colorScheme, errors: [] };
    results.cases.push(result);
    try {
      page.on('pageerror', error => result.errors.push(error.message));
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      await page.getByRole('button', { name: 'Tidal ecology Learns' }).click();
      const stage = page.locator('.research-home .wiki-picture-stage').first();
      const image = stage.getByRole('img', { name: alt });
      await loaded(image);
      await stage.scrollIntoViewIfNeeded();
      const open = stage.getByRole('button', { name: 'Open the map full size' });
      const pin = stage.getByRole('button', { name: '2, Finding 2' });
      const photo = await image.boundingBox();
      const point = { x: photo.width * 0.15, y: photo.height * 0.5 };

      result.buttons = [];
      for (const [button, position] of [[open, point], [pin, undefined]]) {
        await button.hover(position ? { position } : {});
        const hover = await paint(button);
        await page.mouse.down();
        let press;
        try {
          press = await paint(button);
          await page.mouse.move(1, 1);
        } finally {
          await page.mouse.up();
        }
        result.buttons.push({ label: await button.getAttribute('aria-label'), hover, press });
        assert.equal(hover.hovered, true);
        assert.equal(press.active, true);
      }

      await open.click({ position: point });
      const dialog = page.getByRole('dialog', { name: alt });
      await dialog.waitFor();
      await loaded(dialog.getByRole('img', { name: alt }));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await open.and(page.locator(':focus')).waitFor();
      // Switch to keyboard modality before measuring either focus outline.
      await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
      for (const button of [pin, open]) {
        await button.focus();
        await button.and(page.locator(':focus-visible')).waitFor();
        const outline = await button.evaluate(node => {
          const { outlineStyle, outlineWidth } = getComputedStyle(node);
          return { outlineStyle, outlineWidth };
        });
        assert.deepEqual(outline, { outlineStyle: 'solid', outlineWidth: '2px' });
      }
      await page.keyboard.press('Enter');
      await dialog.waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await open.and(page.locator(':focus-visible')).waitFor();
      result.dialogAndFocus = true;
      await open.hover({ position: point });
      await stage.screenshot({ path: join(output, `${look}-${colorScheme}-hover.png`) });
      // WebKit may defer ResizeObserver delivery around dialog layout. Keep the
      // notice in the receipt and still fail for other page errors.
      const errors = engine === 'webkit' ? result.errors.filter(message =>
        message !== 'ResizeObserver loop completed with undelivered notifications.') : result.errors;
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  if (errors()) process.stderr.write(errors());
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
  assert.equal(status.code, 0, JSON.stringify(status));
}

for (const { look, colorScheme, buttons } of results.cases) for (const { label, hover, press } of buttons) {
  for (const [state, style] of Object.entries({ hover, press })) {
    assert.equal(style.background, 'rgba(0, 0, 0, 0)', `${look} ${colorScheme}, ${label}, ${state}`);
    assert.equal(style.image, 'none', `${look} ${colorScheme}, ${label}, ${state}`);
  }
}
