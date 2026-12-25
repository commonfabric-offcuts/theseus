// Real topic, both Dossiers headers, and the composer they share with keyboard entry.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const browserType = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser, page;
try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [
    { id: 'garden', title: 'Garden plans' }, { id: 'shed', title: 'Garden shed' },
  ] });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390, cell = { width, look, headers: [] };
    report.push(cell);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 950 }, hasTouch: phone,
      isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    const faults = [];
    page = await context.newPage();
    page.on('pageerror', error => faults.push(error.message));
    page.setDefaultTimeout(8000);
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    await page.goto(origin + '/?topic=garden');
    const press = button => phone ? button.tap() : button.click();
    const rail = page.locator('#things [data-key=dossiers] > summary');
    const drawer = page.locator('#things-open');
    const pinned = page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first();
    const popup = page.locator('#open-dossiers-popup');
    const sheet = page.locator('#new-message-sheet[open]');
    const writing = sheet.locator('#inline-kind-message[aria-selected=true]');
    const checkPage = async () => {
      await page.locator('body[data-ready=true]').waitFor();
      await rail.waitFor({ state: 'attached' });
      assert.equal(await page.locator('.topic-header #new-message').count(), 0);
      assert.equal(await page.locator('#new-message').count(), 1);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.equal(await rail.locator('#new-message > [data-pencil-glyph]').count(), 1);
      assert.equal(await rail.locator('#new-message > [data-pencil-glyph]').isVisible(), false);
    };
    const close = async (escape = false) => {
      await writing.waitFor();
      assert.equal(await page.locator('dialog:modal').count(), 1);
      assert.equal(await page.locator('#main').evaluate(main => main.inert), false);
      if (escape) await page.keyboard.press('Escape');
      else await press(sheet.locator('#new-message-close'));
      await sheet.waitFor({ state: 'hidden' });
      await page.locator('#messages #new-message-sheet:not([open]) #inline-composer').waitFor({ state: 'attached' });
    };
    await checkPage();
    const draft = 'Which plants belong near the shed?';
    const fromHeader = async (header, name) => {
      await header.locator('.dock-view-switch').waitFor();
      assert.equal(await header.locator('.dock-heading').textContent(), 'Dossiers');
      const button = header.getByRole('button', { name: 'New dossier', exact: true });
      await button.locator('[data-folder-plus-glyph]').waitFor();
      const geometry = await button.evaluate(button => {
        const row = button.parentElement, box = button.getBoundingClientRect();
        const next = button.nextElementSibling;
        return { width: box.width, height: box.height, fits: box.left >= 0 && row.scrollWidth <= row.clientWidth + 1,
          beforeSwitch: next.matches('.dock-view-switch') && box.right <= next.getBoundingClientRect().left + 1,
          center: document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('button') === button };
      });
      cell.headers.push({ name, geometry });
      assert.ok(geometry.fits && geometry.beforeSwitch && geometry.center, JSON.stringify(geometry));
      assert.ok(geometry.width >= (phone ? 44 : 28) && geometry.height >= (phone ? 44 : 28));
      await page.screenshot({ path: out + '/' + look + '-' + width + '-' + name + '.png' });
      const quiet = header.getByRole('button', { name: 'Hide quiet' });
      assert.ok(await quiet.evaluate((button, phone) => {
        const header = button.closest('summary,.open-dossiers-head'), box = button.getBoundingClientRect();
        const view = header.querySelector('.dock-view-switch').getBoundingClientRect();
        const count = header.querySelector('.sum, .dock-popup-count').getBoundingClientRect();
        return box.left >= view.right - 1 && (phone ? box.top >= count.bottom - 1 : box.right <= count.left + 1);
      }, phone), 'Hide quiet follows the switch in the correct control row');
      await press(quiet);
      await quiet.locator('.open-dossiers-hide-answer').filter({ hasText: /^(1 hidden|Nothing quiet)$/ }).waitFor();
      const feedback = await header.evaluate(row => {
        const answer = row.querySelector('.open-dossiers-hide-answer');
        return { width: row.clientWidth, content: row.scrollWidth, answer: answer.textContent,
          fits: row.scrollWidth <= row.clientWidth + 1 && answer.scrollWidth <= answer.clientWidth + 1 };
      });
      cell.headers.at(-1).feedback = feedback;
      assert.ok(feedback.fits, JSON.stringify(feedback));
      if (!phone && name === 'rail') await page.screenshot({ path: out + '/' + look + '-feedback.png' });
      const folded = await rail.evaluate(row => row.parentElement.open);
      await press(button);
      await writing.waitFor();
      assert.equal(await popup.isVisible(), false);
      assert.equal(await rail.evaluate(row => row.parentElement.open), folded);
      const field = sheet.locator('#inline-writing-body');
      await field.waitFor();
      if (name === 'rail') await field.fill(draft);
      else assert.equal(await field.inputValue(), draft);
      await close(name === 'sheet');
      const opener = name === 'sheet' ? pinned : phone ? drawer : button;
      await page.waitForFunction(node => node === document.activeElement, await opener.elementHandle(), { timeout: 2500 });
    };
    if (phone) await press(drawer);
    await fromHeader(rail, 'rail');
    if (phone) assert.equal(await drawer.getAttribute('aria-expanded'), 'false');
    await press(pinned);
    assert.equal(await popup.getAttribute('aria-label'), 'Dossiers');
    await fromHeader(popup.locator('.open-dossiers-head'), 'sheet');
    await page.keyboard.press('Meta+n');
    await writing.waitFor();
    assert.equal(await sheet.locator('#inline-writing-body').inputValue(), draft);
    await sheet.locator('#inline-writing-body').fill('');
    await close();
    await page.keyboard.press('Alt+d');
    await close();
    if (phone) await press(page.locator('#rail-open'));
    const next = page.locator('#outline a[data-topic-id=shed]').first();
    if (!await next.isVisible()) await press(page.locator('#outline .ol-outcome > .ol-row > .ol-disclosure').first());
    await press(next);
    await page.locator('#topic-title').filter({ hasText: 'Garden shed' }).waitFor();
    await checkPage();
    if (phone) await press(drawer);
    await press(rail.locator('[data-view=one]'));
    await page.locator('#messages[data-single-dossier-view]').waitFor({ state: 'attached' });
    if (phone && await drawer.getAttribute('aria-expanded') === 'false') await press(drawer);
    await press(rail.locator('#new-message'));
    await writing.waitFor();
    assert.equal(await sheet.locator('#inline-writing-body').inputValue(), '');
    await close();
    if (phone) await press(drawer);
    await press(rail.locator('[data-view=feed]'));
    await page.locator('#messages:not([data-single-dossier-view])').waitFor({ state: 'attached' });
    cell.singleDossier = true;
    assert.deepEqual(faults, []);
    cell.passed = true;
    await context.close();
  }
} catch (error) {
  report.push({ error: error.stack, route: page?.url() });
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(out + '/report.json', JSON.stringify({ report, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
