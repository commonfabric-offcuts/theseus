// From either checkout: node .../wiki_page_attachments_1511_native.mjs OUT [control|smoke]
// AIM_PLAYWRIGHT_CORE is the Playwright ESM entry. AIM_CHROME is Chrome for Testing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode] = process.argv.slice(2);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const baseline = mode === 'control';
const build = pencilBuild(['wiki-page-frame.css', 'wiki-page-photos.mjs', 'wiki-page-documents.mjs',
  'wiki-page-frame.mjs', ...(baseline ? [] : ['wiki-page-attachments.mjs'])]);
const picture = await readFile('tests/fixtures/media/screen.png');
const photo = name => ({ name, mimeType: 'image/png', buffer: picture });
const report = { engine, build, cases: [], errors: [] };
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
let page, browser;
try {
  const { origin, token } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const seed = await control({ method: 'wiki_photos', action: 'setup' });
  const note = () => api.view('memory_current', { item_id: seed.note });
  const initial = await note();
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const cases = mode === 'smoke' ? [[1440, 'paper']] : [1440, 390].flatMap(w => ['black', 'paper'].map(t => [w, t]));
  for (const [width, look] of cases) {
    const phone = width < 760;
    const key = look + '-' + width;
    const checked = { key };
    report.cases.push(checked);
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
      isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light' });
    page = await context.newPage();
    page.setDefaultTimeout(12000);
    const onError = error => report.errors.push({ key, message: error.message });
    page.on('pageerror', onError);
    const press = locator => phone ? locator.tap() : locator.click();
    const frame = page.locator('.wiki-page-frame');
    const tab = name => frame.getByRole('tab', { name, exact: true });
    const button = name => frame.getByRole('button', { name, exact: true });
    const grid = frame.locator('.wiki-photo-grid');
    const capture = async label => {
      await page.screenshot({ path: join(out, key + '-' + label + '.png') });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    };
    const openPage = async name => {
      const row = frame.locator('.wiki-contents-row').filter({ has: page.getByText(name, { exact: true }) });
      await row.waitFor({ state: 'attached' });
      if (phone && !await row.isVisible()) await press(frame.getByRole('button', { name: /Contents/ }));
      await press(row);
      await frame.getByRole('heading', { name, exact: true }).waitFor();
    };
    const select = async (kind, files) => {
      const picker = page.waitForEvent('filechooser');
      await press(button('Add ' + kind));
      const chooser = await picker;
      assert.ok(chooser.isMultiple());
      await chooser.setFiles(files);
    };
    const openAttachment = async (target, name, picture) => {
      const popup = page.waitForEvent('popup');
      await press(target);
      const opened = await popup;
      await opened.getByRole('heading', { name, exact: true }).waitFor();
      await opened.getByRole('link', { name: 'Download', exact: true }).waitFor();
      assert.equal(await opened.locator('.attachment-file-picture').count(), Number(picture));
      await opened.close();
    };
    const undo = async () => {
      await press(frame.locator('.wiki-attachment-notice:visible').getByRole('button', { name: 'Undo' }));
      await frame.locator('.wiki-attachment-notice:visible').getByText('Addition undone.', { exact: true }).waitFor();
    };
    const photos = async count => {
      const tiles = grid.locator('.wiki-photo');
      if (count) await tiles.nth(count - 1).waitFor();
      await tiles.nth(count).waitFor({ state: 'detached' });
      if (!baseline) await button('Add photo').waitFor();
      await grid.locator('button:last-child').scrollIntoViewIfNeeded();
      const bounds = await grid.evaluate(host => Array.from(host.children).map(node => {
        const box = node.getBoundingClientRect();
        return [box.width, box.height, box.right <= host.getBoundingClientRect().right + 1];
      }));
      assert.ok(bounds.every(([w, h, fits]) => w >= 44 && h >= 44 && fits), JSON.stringify(bounds));
      assert.equal(bounds.length, count + (baseline ? 0 : 1));
    };
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    if (!report.served) report.served = await verifyPencilBuild(page, build);
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    await press(page.getByRole('button', { name: 'Photo Field Guide', exact: true }));
    await frame.getByRole('button', { name: /New page/ }).waitFor();
    await openPage('West Pier');
    const docs = frame.locator('.wiki-page-documents');
    await docs.locator('.wiki-document-card').first().waitFor();
    await docs.scrollIntoViewIfNeeded();
    await capture('documents');
    if (!baseline) {
      const file = { name: 'Pier report.txt', mimeType: 'text/plain', buffer: Buffer.from('Morning inspection') };
      if (!phone && look === 'paper') {
        // The hero already occupies one of the eight slots in this fixture.
        await select('file', Array.from({ length: 8 }, (_, i) => ({ ...file, name: 'Report-' + i + '.txt' })));
        await docs.getByText('Notes has room for 7 more attachments.', { exact: true }).waitFor();
        await docs.locator('.wiki-add-file:enabled').waitFor();
        assert.equal(await docs.getByRole('button', { name: 'Retry' }).count(), 0);
        assert.deepEqual((await note()).attachments, initial.attachments);
        checked.capacityReleased = true;
      }
      await select('file', [file]);
      await button(file.name).waitFor();
      await button(file.name).scrollIntoViewIfNeeded();
      await docs.getByText('File added ·', { exact: true }).waitFor();
      await capture('file');
      if (!phone) await openAttachment(button(file.name), file.name, false);
      assert.equal((await note()).attachments.at(-1).name, file.name);
      await undo();
      await button(file.name).waitFor({ state: 'detached' });
      assert.deepEqual((await note()).attachments, initial.attachments);
    }
    await press(tab('Photos'));
    await photos(4);
    await capture('four');
    if (!baseline) {
      const requests = [];
      const intercept = async route => {
        requests.push(JSON.parse(route.request().headers()['x-aim-command']).operation_id);
        if (requests.length === 1) await route.fulfill({ status: 503, json: { error: { message: 'Upload interrupted.' } } });
        else await route.continue();
      };
      await page.route('**/api/media/upload', intercept);
      await select('photo', [photo('Boats.png')]);
      const notice = frame.locator('.wiki-page-photos .wiki-attachment-notice');
      const retry = notice.getByRole('button', { name: 'Retry' });
      await retry.waitFor();
      await retry.scrollIntoViewIfNeeded();
      await capture('retry');
      assert.deepEqual((await note()).attachments, initial.attachments);
      if (!phone && look === 'paper') {
        await openPage('Mira Wang');
        await openPage('West Pier');
        await press(tab('Photos'));
        await retry.waitFor();
        checked.recoveredAfterNavigation = true;
      }
      await press(retry);
      await photos(5);
      await grid.getByText('from you · just now', { exact: true }).waitFor();
      await page.unroute('**/api/media/upload', intercept);
      assert.equal(requests.length, 2);
      assert.equal(requests[0], requests[1]);
      await notice.getByText('Photo added ·', { exact: true }).waitFor();
      await capture('five');
      if (!phone) await openAttachment(grid.getByText('Boats.png', { exact: true }), 'Boats.png', true);
      await undo();
      await photos(4);
      const restored = await note();
      for (const field of ['title', 'body', 'references', 'draft', 'attachments'])
        assert.deepEqual(restored[field], initial[field]);
      checked.retriedSameUpload = true;
      checked.undone = true;
      if (!phone && look === 'paper') {
        requests.length = 0;
        await page.route('**/api/media/upload', intercept);
        await select('photo', [photo('Cancelled.png')]);
        await retry.waitFor();
        const second = await context.newPage();
        second.setDefaultTimeout(12000);
        await second.goto(await frame.locator('.wiki-contents-row[aria-current=page]').evaluate(link => link.href));
        const other = second.locator('.wiki-page-frame');
        await other.getByRole('tab', { name: 'Photos', exact: true }).click();
        const cancel = other.locator('.wiki-attachment-notice').getByRole('button', { name: 'Cancel' });
        await cancel.click();
        // The notice loses its buttons immediately. Wait for the device
        // transaction to finish before closing this tab.
        await other.locator('.wiki-add-photo:enabled').waitFor();
        assert.equal(await cancel.count(), 0);
        await second.close();
        await press(retry);
        await notice.getByText(/handled in another tab/).waitFor();
        await page.unroute('**/api/media/upload', intercept);
        assert.equal(requests.length, 1);
        assert.deepEqual((await note()).attachments, initial.attachments);
        checked.cancelInAnotherTab = true;
      }
    }
    await openPage('Mira Wang');
    await frame.locator('.wiki-page-avatar img[src]').waitFor();
    if (!baseline) await button('Add file').waitFor();
    await capture('empty');
    if (!baseline) {
      await press(tab('Photos'));
      await photos(0);
      await select('photo', [photo('First visit.png')]);
      await photos(1);
      await grid.locator('.wiki-photo img[src]').first().evaluate(image => image.decode());
      await frame.getByText('Photo added ·', { exact: true }).waitFor();
      await capture('one');
      await press(button('Fields'));
      await button('Add photo').waitFor({ state: 'detached' });
      assert.equal(await button('Add file').count(), 0);
      await press(button('Read'));
      await undo();
      await photos(0);
      for (const action of ['drop', 'paste']) {
        // DataTransfer injection checks the same handlers where the OS has no fixture clipboard.
        await grid.evaluate((node, [action, bytes]) => {
          const transfer = new DataTransfer();
          transfer.items.add(new File([new Uint8Array(bytes)], action + '.png', { type: 'image/png' }));
          const event = new Event(action, { bubbles: true, cancelable: true });
          Object.defineProperty(event, action === 'paste' ? 'clipboardData' : 'dataTransfer', { value: transfer });
          if (node.dispatchEvent(event)) throw Error('Input was not consumed.');
        }, [action, [...picture]]);
        await photos(1);
        await grid.getByText(action + '.png').waitFor();
        await undo();
        await photos(0);
      }
      checked.pasteAndDrop = true;
    }
    if (!baseline && report.cases.length === cases.length) {
      await openPage('West Pier');
      await press(tab('Photos'));
      await select('photo', [photo('New survey.png')]);
      await photos(5);
      const latest = await note();
      const changed = await control({ method: 'wiki_photos', action: 'restore_hero', note: seed.note, revision: latest.version });
      assert.equal(changed.status, 'committed');
      await press(frame.locator('.wiki-attachment-notice:visible').getByRole('button', { name: 'Undo' }));
      await frame.getByText(/Notes changed/).waitFor();
      assert.equal((await note()).version, latest.version + 1);
      checked.protectedLaterEdit = true;
      const pageLink = await frame.locator('.wiki-contents-row[aria-current=page]').evaluate(link => link.href);
      const result = await control({ method: 'item_738_end', state: 'completed', operation_id: crypto.randomUUID() });
      assert.equal(result.status, 'committed');
      // Check a fresh reader without cancelling the writer’s in-flight
      // refresh when the outcome is completed.
      page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror', onError);
      await page.goto(pageLink);
      const reader = page.locator('.wiki-page-frame');
      await reader.getByRole('heading', { name: 'West Pier', exact: true }).waitFor();
      await press(reader.getByRole('tab', { name: 'Photos', exact: true }));
      await photosForReader(reader);
      await reader.locator('.wiki-photo').last().scrollIntoViewIfNeeded();
      await capture('reader');
      checked.reader = true;
    }
    console.log(JSON.stringify(checked));
    await context.close();
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) {
    console.error((await page.locator('.wiki-page-frame').allTextContents()).join(' ').slice(-600), report.errors);
    await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {});
  }
  throw error;
} finally {
  await browser?.close();
  fixture.kill();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ ...report, fixture: errors() }, null, 2));
}

async function photosForReader(frame) {
  await frame.locator('.wiki-photo').first().waitFor();
  assert.equal(await frame.locator('.wiki-add-photo, .wiki-add-file').count(), 0);
}
