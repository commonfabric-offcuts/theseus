import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const [sample, output, mode] = process.argv.slice(2);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const { fixtureControl } = await import(pathToFileURL(resolve('tests/fixture_control.mjs')));
await mkdir(output, { recursive: true });

function chunk(kind, data) {
  const body = Buffer.concat([Buffer.from(kind), data]);
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  body.copy(result, 4);
  result.writeUInt32BE(crc32(body), result.length - 4);
  return result;
}

function pngCompanions(marked) {
  const physical = Buffer.alloc(9);
  physical.writeUInt32BE(2835, 0);
  physical.writeUInt32BE(2835, 4);
  physical[8] = 1;
  const kept = [marked.subarray(0, 8)];
  for (let at = 8; at + 12 <= marked.length;) {
    const next = at + 12 + marked.readUInt32BE(at);
    if (marked.toString('ascii', at + 4, at + 8) !== 'pHYs') kept.push(marked.subarray(at, next));
    at = next;
  }
  const unmarked = Buffer.concat(kept);
  const oneX = Buffer.concat([...kept.slice(0, 2), chunk('pHYs', physical), ...kept.slice(2)]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1800);
  header.writeUInt32BE(300, 4);
  header[8] = 8;
  const wide = Buffer.concat([kept[0], chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(1801 * 300))), chunk('IEND', Buffer.alloc(0))]);
  return { unmarked, oneX, wide };
}

const retina = await readFile(sample);
const { unmarked, oneX, wide } = pngCompanions(retina);
const photo = await readFile('tests/fixtures/media/progressive.jpg');
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, pending: [], pendingPainted: [], desktop: {}, phone: {} };
const faults = [];
let browser;
let resumeSend = () => {};
try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: 'fixture-retina', title: 'Picture size check' }] });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark',
    reducedMotion: 'reduce', deviceScaleFactor: 2 });
  await context.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const requests = new Map();
  page.on('pageerror', error => faults.push({ phase: report.phase, message: error.message }));
  page.on('request', request => {
    if (request.method() !== 'POST' || !['/api/view', '/api/command'].includes(new URL(request.url()).pathname)) return;
    let finish;
    const done = new Promise(resolveDone => { finish = resolveDone; });
    requests.set(request, { done, finish });
  });
  const settle = request => { requests.get(request)?.finish(); requests.delete(request); };
  page.on('requestfinished', settle);
  page.on('requestfailed', settle);
  await page.goto(origin + '/?topic=fixture-retina');
  await page.locator('body[data-ready=true]').waitFor();

  const messages = page.locator('#messages');
  const card = words => messages.locator('.message-card:not([data-pending-send])').filter({ hasText: words }).first();
  const picture = tile => tile.locator('img.image-thumb').first();
  const widths = async image => {
    await image.waitFor({ state: 'visible' });
    await image.evaluate(img => img.decode());
    return image.evaluate(img => ({ width: img.clientWidth, height: img.clientHeight,
      rawWidth: img.naturalWidth, available: img.parentElement.clientWidth }));
  };
  async function compose(words, buffer, name, mimeType = 'image/png') {
    report.phase = 'Open composer for ' + name;
    await page.locator('#new-message:visible').first().click();
    const field = page.locator('#new-message-sheet[open] #inline-writing-body');
    await field.fill(words);
    // Return sends from a composer button. Space activates the file controls.
    await page.locator('#inline-plus-button').press('Space');
    report.phase = 'Choose ' + name;
    const add = page.locator('#inline-plus-panel:not([hidden]) #inline-choose-image');
    await add.waitFor();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), add.press('Space')]);
    await chooser.setFiles({ name, mimeType, buffer });
    const done = page.locator('#inline-plus-done');
    if (await done.isVisible()) await done.press('Space');
    report.phase = 'Send ' + name;
    await page.waitForFunction(() => {
      const send = document.querySelector('#inline-send');
      return send && !send.disabled && send.getAttribute('aria-disabled') !== 'true';
    });
    await field.press('Meta+Enter');
  }

  const sendHeld = new Promise(resolveHeld => { resumeSend = resolveHeld; });
  const sends = request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/command' &&
    request.postDataJSON().kind === 'message.send';
  const heldRoute = async route => {
    if (sends(route.request())) await sendHeld;
    await route.continue();
  };
  await page.route('**/api/command', heldRoute);
  await page.evaluate(() => {
    window.retinaPendingWidths = [];
    window.retinaPendingPainted = [];
    const capture = () => {
      const tile = document.querySelector('#messages [data-pending-send] .card-images .card-image');
      if (tile) {
        const width = tile.style.getPropertyValue('--picture-width');
        if (width && window.retinaPendingWidths.at(-1) !== width) window.retinaPendingWidths.push(width);
        const image = tile.querySelector('img.image-thumb');
        if (image?.complete && image.naturalWidth && image.getClientRects().length && getComputedStyle(image).visibility === 'visible') {
          const painted = image.clientWidth;
          if (window.retinaPendingPainted.at(-1) !== painted) window.retinaPendingPainted.push(painted);
        }
      }
      requestAnimationFrame(capture);
    };
    requestAnimationFrame(capture);
  });
  const request = page.waitForRequest(sends);
  await compose('Marked Retina picture.', retina, 'small-2x.png');
  await request;
  // The card may move after the first paint. Use the recorded frames rather
  // than measuring a later card at its old location in the feed.
  await page.waitForFunction(() => window.retinaPendingWidths.length > 0 && window.retinaPendingPainted.length > 0);
  report.pending = await page.evaluate(() => window.retinaPendingWidths);
  report.pendingPainted = await page.evaluate(() => window.retinaPendingPainted);
  await page.screenshot({ path: join(output, 'pending-retina.png') });
  resumeSend();
  await card('Marked Retina picture.').waitFor();
  await page.unroute('**/api/command', heldRoute);

  const cases = [
    ['Unmarked picture.', unmarked, 'unmarked.png'],
    ['One-times picture.', oneX, 'one-x.png'],
    ['Wide screenshot.', wide, 'wide.png'],
    ['JPEG photo.', photo, 'photo.jpg', 'image/jpeg'],
  ];
  for (const [words, data, name, mime] of cases) {
    await compose(words, data, name, mime);
    await card(words).waitFor();
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
    const sizes = width < 500 ? report.phone : report.desktop;
    for (const words of ['Marked Retina picture.', ...cases.map(([text]) => text)]) {
      const item = card(words);
      await item.scrollIntoViewIfNeeded();
      sizes[words] = await widths(picture(item));
    }
  }

  report.phase = 'Settle message views before reload';
  await page.setViewportSize({ width: 1440, height: 1000 });
  let reloadTimer;
  try {
    await Promise.race([
      (async () => {
        do {
          await Promise.all([...requests.values()].map(({ done }) => done));
          await page.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
        } while (requests.size);
      })(),
      new Promise((_, reject) => { reloadTimer = setTimeout(() => reject(Error('Requests were still active before reload')), 12000); }),
    ]);
  } finally { clearTimeout(reloadTimer); }
  report.phase = 'Reload the topic';
  await page.reload();
  await page.locator('body[data-ready=true]').waitFor();
  report.phase = 'Read the reloaded card';
  const marked = card('Marked Retina picture.');
  await marked.scrollIntoViewIfNeeded();
  report.reloaded = await widths(picture(marked));
  async function openReader(item) {
    await item.locator('.message-preview').first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Open in Reader/ }).first().press('Enter');
  }
  await openReader(marked);
  report.phase = 'Open the reloaded Retina screenshot in Reader';
  const reader = page.locator('#reader[open] .reader-picture');
  report.reader = await widths(picture(reader));
  await page.screenshot({ path: join(output, 'reader-retina.png') });
  await page.locator('#reader-close').click();
  const photoCard = card('JPEG photo.');
  await photoCard.scrollIntoViewIfNeeded();
  await openReader(photoCard);
  report.phase = 'Check the JPEG control in Reader';
  report.readerPhoto = await widths(picture(reader));
  // WebKit may report a cancelled command from the document it just unloaded.
  // Keep that exact diagnostic for the control comparison.
  const reloadCancellation = '/' + new URL(origin).host + '/api/command due to access control checks.';
  const cancelled = fault => engine === 'webkit' && fault.phase === 'Reload the topic' && fault.message === reloadCancellation;
  assert.deepEqual(faults.filter(fault => !cancelled(fault)), []);
  assert.ok(faults.filter(cancelled).length <= 1);
  if (mode !== 'control') {
    assert.deepEqual(report.pending, ['371px'], 'the first pending picture layout reserves 371 CSS px');
    assert.deepEqual(report.pendingPainted, [371], 'the first visible pending image uses its logical width');
    assert.equal(report.desktop['Marked Retina picture.'].width, 371);
    assert.equal(report.reloaded.width, 371);
    assert.equal(report.reader.width, 371);
    assert.ok(report.readerPhoto.width > report.readerPhoto.rawWidth, 'Reader retains the normal photo layout');
    assert.equal(report.desktop['Unmarked picture.'].width, report.desktop['One-times picture.'].width);
    assert.ok(report.phone['Marked Retina picture.'].width < 371);
    assert.ok(report.phone['Wide screenshot.'].width < report.desktop['Wide screenshot.'].width);
  }
} finally {
  report.faults = faults;
  resumeSend();
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(output, 'sizes.json'), JSON.stringify(report, null, 2) + '\n');
  assert.equal(ended.code, 0, errors());
}
