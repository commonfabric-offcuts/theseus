import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser, page;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'fixture-image-windows';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Illustrations' }] });
  const commit = async request => {
    const result = await control({ sender: agent, ...request });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result;
  };
  const post = (id, data) => commit({ method: 'agent_message', operation_id: '710-' + id, topic_id: topic,
    source: 'topic', addressees: [actor], intent: 'tell', ...data });
  const { message_id: root } = await post('root', {
    join: true, member: true, divergence_reason: 'Separate image-window test dossier.', body: 'Illustrations for a garden shed.',
  });
  const { message_id: reply } = await post('image', { reply_to: root, reply_without_quote: 'Share its images.',
    body: 'The exhibition photo and its detail.', attachments: [
      { name: 'Exhibition.png', png: [1600, 1100] }, { name: 'Detail.png', png: [900, 600] },
    ],
  });
  await commit({ method: 'stack_act', kind: 'stack.name', message_id: root, operation_id: '710-title',
    args: { name: 'Illustrations' } });
  await commit({ method: 'stack_act', kind: 'stack.cover', message_id: root, operation_id: '710-cover',
    args: { nature: 'Build', stands: 'Ready to show.', payload: {
      text: 'Exhibition photo', kind: 'preview', message_id: reply, link: origin + '/preview',
    } } });
  const href = origin + '/?topic=' + topic;
  const imageURL = new RegExp('image=710-image-media-0&message=' + reply + '$');
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const mode of ['light', 'dark', 'drawer', 'phone', 'coarse']) {
    const small = mode === 'phone', touch = small || mode === 'coarse';
    const width = small ? 390 : mode === 'drawer' ? 1024 : 1280, height = small ? 844 : 950;
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: mode === 'light' ? 'light' : 'dark',
      hasTouch: touch, isMobile: small, reducedMotion: 'reduce' });
    const pageErrors = [];
    page = await context.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    page.setDefaultTimeout(10_000);
    const ready = () => page.locator('body[data-ready=true]').waitFor();
    await page.goto(href);
    await ready();
    const card = page.locator('.message-card[data-id="' + reply + '"]');
    const thumb = card.locator('.card-image img').first();
    const window = page.locator('.image-window').filter({ has: page.getByText('Exhibition.png', { exact: true }) });
    if (touch) {
      await thumb.tap();
      await page.waitForURL(imageURL);
      await page.locator('#image-page img').waitFor();
      assert.equal(await page.locator('.image-window').count(), 0);
      await page.screenshot({ path: out + '/' + mode + '-viewer.png' });
    } else {
      await thumb.click();
      const image = window.locator('.floating-window-body img');
      await image.waitFor();
      assert.equal(await window.getByText('1600 × 1100', { exact: true }).count(), 1);
      const bounds = () => window.boundingBox();
      const style = await window.evaluate(node => {
        const rules = getComputedStyle(node);
        return [rules.backgroundColor, rules.borderColor, rules.borderRadius, rules.boxShadow,
          getComputedStyle(node.querySelector('footer')).backgroundColor];
      });
      assert.deepEqual(style.slice(0, 2), ['rgb(0, 0, 0)', 'rgb(86, 91, 92)']);
      assert.equal(style[4], 'rgb(8, 9, 9)');
      await page.screenshot({ path: out + '/' + mode + '-fit.png' });
      const title = window.locator('.floating-window-title');
      await page.evaluate(() => {
        const selection = new Range();
        selection.selectNodeContents(document.querySelector('#topic-title'));
        document.getSelection().addRange(selection);
      });
      await title.click();
      await image.waitFor({ state: 'hidden' });
      assert.equal(await title.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
      assert.equal(await page.evaluate(() => document.getSelection().toString()), '');
      await page.screenshot({ path: out + '/' + mode + '-folded.png' });
      await title.click();
      await image.waitFor();
      async function drag(point, dx, dy) {
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        await page.mouse.move(point.x + dx, point.y + dy, { steps: 9 });
        await page.mouse.up();
      }
      const before = await bounds();
      const handle = await title.boundingBox();
      await drag({ x: handle.x + 26, y: handle.y + 12 }, -160, -48);
      const moved = await bounds();
      assert.equal(await window.getAttribute('data-folded'), 'false');
      assert.ok(moved.x < before.x - 120 && moved.y < before.y - 35);
      const grip = () => window.locator('.floating-window-grip').boundingBox();
      let corner = await grip();
      await drag({ x: corner.x + 8, y: corner.y + 8 }, -450, -400);
      const smallest = await bounds();
      assert.ok(Math.abs(smallest.width - 288) <= 1);
      corner = await grip();
      await drag({ x: corner.x + 8, y: corner.y + 8 }, 900, 620);
      const larger = await bounds();
      assert.ok(larger.width >= 500 && larger.x >= 8 && larger.y >= 8 &&
        larger.x + larger.width <= width - 7 && larger.y + larger.height <= height - 7);
      const body = window.locator('.floating-window-body');
      const stage = await body.boundingBox();
      const fitted = await image.boundingBox();
      assert.ok(Math.abs(fitted.width / fitted.height - 1600 / 1100) < .02);
      assert.ok(fitted.width <= stage.width + 1 && fitted.height <= stage.height + 1);
      await body.dblclick({ position: { x: stage.width * .55, y: stage.height * .52 } });
      assert.equal(await window.getByText('100%', { exact: true }).count(), 1);
      const left = await image.evaluate(node => node.getBoundingClientRect().x);
      await drag({ x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 }, 76, 0);
      assert.ok((await image.evaluate(node => node.getBoundingClientRect().x)) > left + 40);
      await page.screenshot({ path: out + '/' + mode + '-pan.png' });
      assert.equal(await window.getByRole('button', { name: 'Screen size' }).getAttribute('aria-pressed'), 'true');
      const fit = window.getByRole('button', { name: 'Fit', exact: true });
      await fit.click();
      assert.equal(await fit.getAttribute('aria-pressed'), 'true');
      await title.click();
      const saved = await bounds();
      await page.reload();
      await ready();
      await window.waitFor();
      await window.getByText('1600 × 1100', { exact: true }).waitFor({ state: 'attached' });
      assert.equal(await window.getAttribute('data-folded'), 'true');
      const restored = await bounds();
      for (const coordinate of ['x', 'y', 'width']) assert.ok(Math.abs(saved[coordinate] - restored[coordinate]) <= 1);
      await window.getByRole('button', { name: 'Close window' }).click();
      await window.waitFor({ state: 'detached' });

      const cover = page.locator('#messages .cover-payload-image img');
      await cover.click();
      await image.waitFor();
      await window.getByRole('button', { name: 'More image actions' }).click();
      const menu = page.getByRole('menu', { name: 'Image', exact: true });
      assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),
        ['Ask for update', 'Copy image', 'Copy link', 'Download', 'Star picture', 'Open in new tab⌘-click', 'Open message ›',
          'Previous picture←', 'Next picture→', 'Full height', 'Fit0', 'Screen size1', 'Zoom in+', 'Zoom out−', 'Bring all windows to front', 'CloseEsc']);
      await page.keyboard.press('Escape');
      const sourceLink = window.getByRole('link', { name: 'Open message ›' });
      await sourceLink.click();
      const reader = page.locator('#reader[open]');
      await reader.waitFor();
      const readerImage = reader.locator('.reader-picture img[alt="Detail.png"]').first();
      await readerImage.click();
      await reader.waitFor({ state: 'hidden' });
      const readerWindow = page.locator('.image-window').filter({ has: page.getByText('Detail.png', { exact: true }) });
      await readerWindow.locator('.floating-window-body img').waitFor();
      await page.keyboard.press('Escape');
      await readerWindow.waitFor({ state: 'detached' });
      assert.equal(await sourceLink.evaluate(node => node === document.activeElement), true, 'image close returns to the Reader’s opener');
      await window.getByRole('button', { name: 'Close window' }).click();

      // Files now live in the Knowledge tab.
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      const file = page.locator('.knowledge-resources a[data-rail-image="710-image-media-0"]');
      await file.locator('img').click();
      await image.waitFor();
      const detail = page.locator('.knowledge-resources a[data-rail-image="710-image-media-1"]');
      // The first window can cover the next file, so open it by keyboard.
      await detail.press('Enter');
      const second = page.locator('.image-window').filter({ has: page.getByText('Detail.png', { exact: true }) });
      await second.locator('.floating-window-body img').waitFor();
      const stack = () => page.locator('#message-windows .image-window').evaluateAll(panels =>
        panels.sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex)).map(node => node.getAttribute('aria-label')));
      assert.deepEqual(await stack(), ['Exhibition.png', 'Detail.png']);
      await file.press('Enter');
      assert.deepEqual(await stack(), ['Detail.png', 'Exhibition.png'], 'a second press raises the existing image');
      await window.getByRole('button', { name: 'Close window' }).click();
      assert.ok(await file.evaluate(node => node === document.activeElement));
      await second.getByRole('button', { name: 'Close window' }).click();
      await page.getByRole('tab', { name: 'Feed', exact: true }).click();
      await thumb.evaluate(node => {
        window.modifiedImagePresses = [];
        for (const type of ['click', 'auxclick', 'contextmenu']) {
          node.addEventListener(type, event => window.modifiedImagePresses.push([type, event.button, event.ctrlKey, event.metaKey]));
        }
      });
      for (const [target, options] of [
        [thumb, { modifiers: ['Meta'] }], [thumb, { modifiers: ['Control'] }], [thumb, { button: 'middle' }],
        [thumb, { modifiers: ['Shift'] }], [thumb, { modifiers: ['Alt'] }],
        ...(mode === 'drawer' ? [] : [[cover, { modifiers: ['Shift'] }], [cover, { modifiers: ['Alt'] }]]),
      ]) {
        await page.bringToFront();
        const tab = context.waitForEvent('page', { timeout: 8000 }).then(value => ({ value }), error => ({ error }));
        await target.click(options);
        const { value: popup, error } = await tab;
        assert.ok(popup, 'Modified image opens a tab: ' + JSON.stringify(options) + ' ' + error?.message);
        await popup.waitForURL(imageURL);
        await popup.locator('#image-page img').waitFor();
        assert.equal(await popup.evaluate(() => window.opener), null);
        await popup.close();
      }

      const dossier = page.locator('#messages .dossier-cover[data-cover-window-source=' + root + ']');
      await dossier.hover();
      await dossier.getByRole('button', { name: 'Pop out cover' }).click();
      const floated = page.locator('.message-window[data-window-cover]');
      await floated.waitFor();
      await floated.locator('.cover-payload-image img').click();
      await image.waitFor();
      const depth = locator => locator.evaluate(node => Number(node.style.zIndex));
      assert.ok(await depth(window) > await depth(floated), 'image opens in front of the floating dossier');
      await floated.locator('.message-window-title').focus();
      assert.ok(await depth(floated) > await depth(window), 'raising the dossier takes it in front of the image');
      await window.locator('.floating-window-title').focus();
      assert.ok(await depth(window) > await depth(floated), 'raising the image takes it in front of the dossier');

      await page.goto(origin + '/?team=w1');
      await ready();
      const tile = page.locator('[data-team-actor="' + agent + '"] .agent-output-grid .file-tile')
        .filter({ hasText: 'Exhibition.png' });
      await tile.click();
      await image.waitFor();
      assert.equal(await window.getByText('1600 × 1100', { exact: true }).count(), 1);
      await page.screenshot({ path: out + '/' + mode + '-outputs.png' });
    }
    assert.deepEqual(pageErrors, []);
    report.push({ mode, passed: true });
    await context.close();
  }

  const extraTopic = 'fixture-image-window-limit';
  await control({ method: 'navigation_topics', topics: [{ id: extraTopic, title: 'Seven pictures' }] });
  const { message_id: extraMessage } = await post('seven', {
    topic_id: extraTopic, join: true, divergence_reason: 'Separate window limit fixture.',
    body: 'Seven pictures for a window limit check.',
    attachments: Array.from({ length: 7 }, (_, index) => ({ name: 'Study ' + (index + 1) + '.png', png: [64, 48] })),
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 950 }, reducedMotion: 'reduce' });
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(origin + '/?topic=' + extraTopic);
  await page.locator('body[data-ready=true]').waitFor();
  const openStudy = async index => {
    const picture = page.locator('.message-card[data-id="' + extraMessage + '"] .card-image img').nth(index);
    await picture.focus();
    await page.keyboard.press('Enter');
  };
  const studies = page.locator('.image-window');
  for (let index = 0; index < 6; index += 1) {
    await openStudy(index);
    await studies.nth(index).locator('.floating-window-body img').waitFor();
  }
  const names = () => studies.evaluateAll(panels => panels.map(panel => panel.getAttribute('aria-label')));
  const open = await names();
  await openStudy(6);
  await page.locator('#app-status').filter({ hasText: 'Bring something back before opening another window.' }).waitFor();
  await page.screenshot({ path: out + '/window-limit.png' });
  assert.deepEqual(await names(), open, 'every open picture remains when a seventh is refused');
  await studies.first().getByRole('button', { name: 'Close window' }).focus();
  await page.keyboard.press('Enter');
  await openStudy(6);
  await studies.last().getByText('Study 7.png', { exact: true }).waitFor();
  assert.equal(await studies.count(), 6);
  report.push({ mode: 'window limit', passed: true });
  await context.close();
} catch (error) {
  report.push({ error: error.stack, route: page?.url(), modified: await page?.evaluate(() => window.modifiedImagePresses) });
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(out + '/report.json', JSON.stringify({ report, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
