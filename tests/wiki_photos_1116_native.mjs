import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), verified: [] };
let browser, page;
await mkdir(output, { recursive: true });

function contrast(locator) {
  return locator.evaluate(node => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const paint = value => { ctx.fillStyle = value; ctx.fillRect(0, 0, 1, 1); };
    const lum = () => Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), channel => channel / 255)
      .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
    const layers = [];
    for (let layer = node; layer; layer = layer.parentElement) layers.unshift(layer);
    for (const layer of layers) paint(getComputedStyle(layer).backgroundColor);
    const background = lum();
    paint(getComputedStyle(node).color);
    const foreground = lum();
    return (Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05);
  });
}

const openPage = async (frame, title, width) => {
  const row = frame.locator('.wiki-contents-row').filter({ has: frame.page().getByText(title, { exact: true }) });
  await row.waitFor({ state: 'attached' });
  if (width < 760 && !await row.isVisible()) await frame.getByRole('button', { name: /Contents/ }).click();
  await row.click();
  await frame.getByRole('heading', { name: title, exact: true }).waitFor();
};

const mediaVisible = (page, selector) => page.locator(selector + '[src]').first().evaluate(image => image.decode());

function headingOffset(frame) {
  return frame.getByRole('heading', { name: 'West Pier', exact: true }).evaluate(
    node => node.getBoundingClientRect().top - node.closest('.wiki-page-body').getBoundingClientRect().top);
}

try {
  const { origin } = await control({ method: 'ready' });
  const seed = await control({ method: 'wiki_photos', action: 'setup' });
  let notesRevision = 1;
  const changeHero = async action => {
    const receipt = await control({ method: 'wiki_photos', action, note: seed.note, revision: notesRevision });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    notesRevision = receipt.result.revision;
  };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) {
    for (const look of ['black', 'paper']) {
      for (const colorScheme of ['light', 'dark']) {
        const label = [look, colorScheme, width].join('-');
        report.phase = label;
        page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width < 760, colorScheme });
        page.setDefaultTimeout(10000);
        const reads = [], media = [], pageErrors = [];
        page.on('pageerror', error => pageErrors.push(String(error)));
        page.on('request', request => {
          const path = new URL(request.url()).pathname;
          if (path === '/api/view') reads.push(request.postDataJSON());
          if (path === '/api/media/read') media.push(request.postDataJSON().media_id);
        });
        await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true]').waitFor();
        await page.getByRole('tab', { name: /^Knowledge/ }).click();
        await page.getByRole('button', { name: 'Photo Field Guide', exact: true }).click();
        const frame = page.locator('.wiki-page-frame');
        await frame.getByRole('button', { name: /New page/ }).waitFor();
        assert.equal(reads.some(read => read.name === 'knowledge_page_photos'), false);
        assert.deepEqual(media, []);
        await openPage(frame, 'West Pier', width);
        const banner = frame.locator('.wiki-page-photo-banner');
        await mediaVisible(page, '.wiki-page-photo-banner img');
        const bounds = await banner.boundingBox();
        assert.equal(bounds.height, 150);
        assert.ok(bounds.width > 250 && bounds.width <= 610, JSON.stringify(bounds));
        const photos = frame.getByRole('tab', { name: 'Photos', exact: true });
        await photos.waitFor();
        assert.deepEqual([...new Set(media)], ['photos-files-media-0']);
        if (width < 760) assert.ok((await photos.boundingBox()).height >= 44);
        if (colorScheme === 'light') {
          await frame.getByRole('button', { name: 'Open photo of West Pier', exact: true }).click();
          const notebook = page.locator('#notebook-sheet-dialog[open]');
          const text = notebook.locator('.notebook-text:focus');
          assert.equal(await text.evaluate(el => el.value), 'Notes from the pier.');
          await notebook.locator('.notebook-sheet-close').click();
          await notebook.waitFor({ state: 'hidden' });
        }
        if (width < 760) await photos.tap();
        else await photos.click();
        assert.equal(await photos.getAttribute('aria-selected'), 'true');
        const panel = frame.getByRole('tabpanel', { name: 'Photos' });
        const photo = panel.getByRole('button', { name: 'Low tide at the west pier from Files', exact: true });
        await photo.waitFor();
        assert.equal(await panel.locator('.wiki-photo').count(), 4);
        const gridFits = await panel.locator('.wiki-photo-grid').evaluate(grid => {
          const bounds = grid.getBoundingClientRect();
          const tiles = [...grid.querySelectorAll('.wiki-photo')];
          const boxes = tiles.map(tile => tile.getBoundingClientRect());
          const caption = grid.querySelector('[data-media-id="photos-files-media-5"] .wiki-photo-caption');
          return {
            columns: boxes.filter(box => Math.abs(box.top - boxes[0].top) < 1).length,
            wrapping: caption.getBoundingClientRect().height > parseFloat(getComputedStyle(caption).lineHeight),
            spill: tiles.some((tile, index) => boxes[index].right > bounds.right + 1 ||
              tile.querySelector('.wiki-photo-crop').getBoundingClientRect().right > boxes[index].right + 1 ||
              tile.scrollWidth > tile.clientWidth + 1),
          };
        });
        assert.deepEqual(gridFits, { columns: width < 760 ? 2 : 3, wrapping: true, spill: false });
        await mediaVisible(page, '.wiki-photo img');
        assert.ok((await photo.boundingBox()).height >= 44);
        const words = photo.getByText('from Files');
        const ratios = [await contrast(words), await contrast(photos.getByText('Photos'))];
        if (width >= 760) {
          await photo.hover();
          ratios.push(await contrast(words));
        }
        assert.ok(ratios.every(ratio => ratio >= 4.5), JSON.stringify(ratios));
        if (colorScheme === 'dark') await page.screenshot({ path: join(output, label + '.png') });

        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (width < 760) await photo.tap();
          else await photo.click();
          const card = page.getByRole('dialog', { name: 'Fact card' });
          await card.getByText('The tide exposed the new pier footings', { exact: true }).waitFor();
          await card.getByRole('button', { name: 'Close', exact: true }).click();
        }
        if (width === 1280 && look === 'paper' && colorScheme === 'dark') {
          const offset = await headingOffset(frame);
          await changeHero('remove_hero');
          await banner.getByText('WP', { exact: true }).waitFor();
          assert.equal((await banner.boundingBox()).height, 150);
          assert.equal(await headingOffset(frame), offset);
          await changeHero('restore_hero');
          await mediaVisible(page, '.wiki-page-photo-banner img');
          report.verified.push('Desktop live Notes removal and restoration keep the banner and heading in place');
        }
        await openPage(frame, 'Mira Wang', width);
        await mediaVisible(page, '.wiki-page-avatar img');
        assert.equal(await banner.isVisible(), false);
        await photos.waitFor();
        await photos.click();
        await frame.getByRole('button', { name: 'Add photo', exact: true }).waitFor();
        assert.equal(await frame.locator('.wiki-photo').count(), 0);
        const portrait = frame.getByRole('button', { name: 'Open photo of Mira Wang', exact: true });
        const portraitBox = await portrait.boundingBox();
        assert.equal(portraitBox.width, portraitBox.height);
        if (width < 760) assert.ok(portraitBox.height >= 44);
        assert.deepEqual(pageErrors, []);
        report.verified.push({ label, ratios, width: bounds.width, height: bounds.height });
        if (width !== 390 || look !== 'paper' || colorScheme !== 'dark') await page.close();
      }
    }
  }

  report.phase = 'live-removal';
  const frame = page.locator('.wiki-page-frame');
  await openPage(frame, 'West Pier', 390);
  await mediaVisible(page, '.wiki-page-photo-banner img');
  await frame.getByRole('tab', { name: 'Photos' }).click();
  const photo = frame.getByRole('button', { name: 'Low tide at the west pier from Files' });
  await photo.waitFor();
  await photo.scrollIntoViewIfNeeded();
  const button = await photo.elementHandle();
  const bounds = await photo.boundingBox();
  const offset = await headingOffset(frame);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  const changeReceived = page.waitForResponse(async response => {
    if (!response.url().endsWith('/api/view') || response.request().postDataJSON().name !== 'changes') return false;
    const change = await response.json();
    return change.items?.some(item => item.resource_kind === 'linked_knowledge') ?? false;
  });
  await changeHero('remove_hero');
  await changeReceived;
  assert.equal(await button.evaluate(node => node.isConnected), true);
  await page.mouse.up();
  const card = page.getByRole('dialog', { name: 'Fact card' });
  await card.getByText('The tide exposed the new pier footings', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Close', exact: true }).click();
  const banner = frame.locator('.wiki-page-photo-banner');
  await banner.getByText('WP', { exact: true }).waitFor();
  assert.equal((await banner.boundingBox()).height, 150);
  assert.equal(await headingOffset(frame), offset);
  assert.equal((await control({ method: 'wiki_photos', action: 'retire_citation', ...seed })).status, 'committed');
  await frame.locator('.wiki-photo').first().waitFor({ state: 'detached' });
  assert.equal(await frame.getByRole('tab', { name: 'Photos' }).getAttribute('aria-selected'), 'true');
  await frame.getByRole('button', { name: 'Add photo', exact: true }).waitFor();
  report.verified.push('Live Notes removal restores initials, a held photo opens its fact, and editors can add the next photo after the last citation retires');

  report.phase = 'leave-photos-during-initial-read';
  let paused = false, requestPaused, allowPhotos;
  const photoRequestReached = new Promise(resolve => { requestPaused = resolve; });
  const resumePhotos = new Promise(resolve => { allowPhotos = resolve; });
  await page.route('**/api/view', async route => {
    const request = route.request().postDataJSON();
    if (!paused && request.name === 'knowledge_page_photos' && request.args.page_id === seed.archive) {
      paused = true;
      requestPaused();
      await resumePhotos;
    }
    await route.continue();
  });
  try {
    await openPage(frame, 'Photo archive', 390);
    assert.equal(await frame.getByRole('tab', { name: 'Photos' }).getAttribute('aria-selected'), 'true');
    const missedRequest = new Promise((_, reject) => {
      setTimeout(() => reject(Error('The initial Photos request did not reach the gate.')), 10000).unref();
    });
    await Promise.race([photoRequestReached, missedRequest]);
    await frame.getByRole('tab', { name: 'Notes' }).click();
  } finally {
    allowPhotos();
  }
  await mediaVisible(page, '.wiki-page-photo-banner img');
  assert.ok(paused);
  assert.equal(await frame.getByRole('tab', { name: 'Notes' }).getAttribute('aria-selected'), 'true');
  report.verified.push('The banner still loads after leaving a page’s real Photos section during its first read');

  report.phase = 'replacement-photo-carrier';
  await page.unroute('**/api/view');
  const reads = [];
  let releaseCarrier;
  const keepFirstRead = new Promise(resolve => { releaseCarrier = resolve; });
  await page.route('**/api/media/read', async route => {
    const args = route.request().postDataJSON();
    if (args.media_id === 'photos-files-media-7') {
      reads.push(args.source_ref.id);
      if (args.source_ref.id === 'photos-carrier-first') await keepFirstRead;
    }
    await route.continue();
  });
  try {
    await openPage(frame, 'Wharf archive', 390);
    const firstRead = page.waitForRequest(request => request.url().endsWith('/api/media/read') &&
      request.postDataJSON().source_ref?.id === 'photos-carrier-first');
    await frame.getByRole('tab', { name: 'Photos', exact: true }).tap();
    const tile = frame.getByRole('button', { name: 'Recovery photo.png from Files', exact: true });
    await tile.scrollIntoViewIfNeeded();
    await firstRead;
    const original = await tile.elementHandle();
    const replacement = page.waitForResponse(async response => {
      if (!response.url().endsWith('/api/view') || response.request().postDataJSON().name !== 'knowledge_page_photos') return false;
      const answer = await response.json();
      return answer.items?.some(item => item.source_ref?.id === 'photos-carrier-second') ?? false;
    });
    assert.equal((await control({ method: 'wiki_photos', action: 'drop_first_carrier' })).status, 'committed');
    await replacement;
    releaseCarrier();
    await mediaVisible(page, '[data-media-id="photos-files-media-7"] img');
    assert.equal(await original.evaluate(node => node.isConnected), true);
    assert.deepEqual(reads, ['photos-carrier-first', 'photos-carrier-second']);
  } finally {
    releaseCarrier();
  }
  report.verified.push('A visible tile tries the readable replacement after its first carrier is withdrawn');
} catch (error) {
  report.error = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.kill();
  await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, fixtureErrors: errors() }, null, 2));
}
