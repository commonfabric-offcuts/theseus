// Serve the checkout in cwd. Use --control to record the former vertical list.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, mode] = process.argv.slice(2);
const before = mode === '--control';
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['notebook-page.mjs', 'aim.css']);
const report = { engine, before, cases: [], errors: [] };
const png = await readFile(new URL('fixtures/media/one.png', import.meta.url));
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
let browser, page;

try {
  const { origin } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1440]) for (const look of ['paper', 'black']) {
    const phone = width === 390, id = 'notebook-' + width + '-' + look;
    const record = { width, look, cancelledOnExit: [] };
    report.cases.push(record);
    const names = ['Morning walk by the harbor.v2', 'Garden', 'Ridge', 'Beach', 'Field', 'Orchard', 'Path', 'Pond'];
    const seed = async (key, count) => {
      const saved = await control({ method: 'agent_page', item_id: key, operation_id: key, topic_id: 't1',
        title: 'Field notes', body: 'Shoreline observations\n\n' + 'Follow the coast from the orchard to the lighthouse.\n'.repeat(90),
        attachments: names.slice(0, count).map((name, i) => ({ name: name + '.png', png: [150 + i, 100] })) });
      assert.equal(saved.status, 'committed', JSON.stringify(saved));
    };
    await seed(id, 8);
    page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
      hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    page.setDefaultTimeout(7500);
    let leaving = false;
    page.on('pageerror', error => {
      // WebKit reports document replacement cancelling in-flight view reads.
      // Keep the exact diagnostics and fail on any error during interaction.
      const line = (error.stack ?? error.message).split('\n')[0];
      if (engine === 'webkit' && leaving &&
          line === 'Fetch API cannot load ' + origin + '/api/view due to access control checks.') {
        record.cancelledOnExit.push(line);
      } else report.errors.push(line);
    });
    const replacePage = async (key, topic = 't1') => {
      leaving = true;
      try { await page.goto(origin + '/?topic=' + topic + '&page=' + key, { waitUntil: 'commit' }); }
      finally { leaving = false; }
    };
    const press = locator => phone ? locator.tap() : locator.click();
    const shot = key => page.screenshot({ path: join(output, look + '-' + width + '-' + key + '.png') });
    const sheet = page.locator('.notebook-sheet-page:not([hidden])');
    const head = sheet.locator('.notebook-image-fold');
    const tiles = sheet.locator('.notebook-image');
    const strip = sheet.locator('.notebook-image-rows');
    const folded = async () => {
      assert.equal(await head.getAttribute('aria-expanded'), 'false');
      assert.equal(await strip.isVisible(), false);
      assert.equal(await sheet.locator('.notebook-images>button:visible').count(), 1);
      const previews = head.locator('img:visible');
      if (!phone) await previews.nth(4).waitFor();
      assert.equal(await previews.count(), phone ? 0 : 5);
      if (phone) assert.equal(await head.locator('img').count(), 0);
      assert.ok(await head.evaluate(el => el.offsetHeight) >= (phone ? 44 : 32));
      const dimensions = await sheet.evaluate(host => {
        const note = host.querySelector('.notebook-text');
        note.scrollTop = 100;
        return { note: note.clientHeight, overflow: host.scrollHeight - host.clientHeight, scroll: note.scrollTop };
      });
      assert.equal(dimensions.overflow, 0);
      assert.ok(dimensions.scroll > 0);
      if (!phone) assert.ok(dimensions.note >= 600, JSON.stringify(dimensions));
      return dimensions;
    };
    await page.goto(origin + '/?topic=t1&page=' + id);
    await tiles.nth(7).waitFor({ state: 'attached' });
    record.served = await verifyPencilBuild(page, build);
    await page.waitForLoadState('networkidle');
    record.initial = await sheet.evaluate(host => ({ height: host.querySelector('.notebook-text').clientHeight,
      overflow: host.scrollHeight - host.clientHeight, look: document.documentElement.dataset.look }));
    assert.equal(record.initial.look, look);
    if (before) {
      assert.equal(await head.count(), 0);
      assert.equal(await tiles.locator('img:visible').count(), 8);
      await shot('before');
      await page.close();
      continue;
    }
    assert.equal((await head.textContent()).trim(), '▶ IMAGES · 8');
    record[phone ? 'sheet' : 'docked'] = await folded();
    await shot('folded');
    for (let i = 0; i < 2; ++i) {
      if (i === 1 && !phone) {
        await head.press('Space');
        assert.equal(await head.evaluate(el => getComputedStyle(el).outlineOffset), '-2px');
        await shot('focus');
      } else await press(head);
      assert.equal(await head.getAttribute('aria-expanded'), 'true');
      await tiles.nth(7).locator('img').waitFor();
      await sheet.getByRole('button', { name: 'Add image', exact: true }).waitFor();
      const remove = tiles.first().locator('.notebook-image-remove span');
      const diameter = phone ? 32 : 26;
      assert.deepEqual(await remove.evaluate(el => [el.offsetWidth, el.offsetHeight]), [diameter, diameter]);
      assert.equal((await head.textContent()).trim(), '▼ IMAGES · 8');
      assert.equal(await tiles.first().locator('.notebook-image-name').textContent(), names[0]);
      assert.equal(await tiles.first().getAttribute('title'), names[0] + '.png');
      record.row = await strip.evaluate(el => {
        const pictures = Array.from(el.querySelectorAll('.notebook-image img'), img => img.getBoundingClientRect());
        return { scroll: el.scrollWidth - el.clientWidth, rows: new Set(pictures.map(r => r.top)).size,
          size: [pictures[0].width, pictures[0].height] };
      });
      assert.ok(record.row.scroll > 0);
      assert.equal(record.row.rows, 1);
      assert.deepEqual(record.row.size, [120, 80]);
      if (!i) await shot('open');
      await press(tiles.first().locator('img'));
      await page.getByRole('menuitem', { name: 'Copy image' }).waitFor();
      await page.keyboard.press('Escape');
      await press(head);
      await folded();
    }
    if (!phone) {
      await press(page.locator('.notebook-sheet-dock:visible'));
      await page.locator('dialog.notebook-sheet-dialog:not(.notebook-docked)[open]').waitFor();
      record.sheet = await folded();
      await shot('sheet');
      await press(head);
      await shot('sheet-open');
      assert.equal(await sheet.getByRole('button', { name: 'Add image', exact: true }).isVisible(), true);
      await press(page.locator('.notebook-sheet-dock:visible'));
      assert.equal(await head.getAttribute('aria-expanded'), 'true');
    } else await press(head);
    if (phone) await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    else {
      await strip.hover();
      await page.mouse.wheel(1100, 0);
      await page.waitForFunction(() => document.querySelector('.notebook-image-rows').scrollLeft > 0);
    }
    await press(sheet.getByRole('button', { name: 'Remove Pond.png', exact: true }));
    await tiles.nth(7).waitFor({ state: 'detached' });
    assert.deepEqual(await tiles.evaluateAll(rows => rows.map(row => row.title)), names.slice(0, 7).map(n => n + '.png'));
    await press(head);
    const release = Promise.withResolvers();
    page.once('close', release.resolve);
    await page.route('**/api/media/upload', async route => {
      await release.promise;
      await route.abort().catch(() => {});
    }, { times: 1 });
    await press(page.locator('.notebook-sheet-head .notebook-menu:visible'));
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), press(page.locator('[data-notebook-action=image]:visible'))]);
    await picker.setFiles({ name: 'Sunrise.png', mimeType: 'image/png', buffer: png });
    await strip.getByText('Uploading…', { exact: true }).waitFor();
    assert.equal(await head.getAttribute('aria-expanded'), 'true');
    await shot('upload');
    await press(head);
    release.resolve();
    const retry = strip.getByRole('button', { name: 'Retry image' });
    await retry.waitFor();
    assert.equal(await head.getAttribute('aria-expanded'), 'true');
    await shot('retry');
    await press(retry);
    await retry.waitFor({ state: 'hidden' });
    await tiles.last().locator('[aria-haspopup=menu]').waitFor();
    await page.waitForLoadState('networkidle');
    await replacePage(id);
    await tiles.nth(7).waitFor({ state: 'attached' });
    await folded();
    assert.equal(await tiles.last().getAttribute('title'), 'Sunrise.png');
    await page.waitForLoadState('networkidle');
    await seed(id + '-empty', 0);
    await replacePage(id + '-empty');
    await sheet.locator('.notebook-text').waitFor();
    await page.waitForLoadState('networkidle');
    await press(sheet.locator('.notebook-text'));
    assert.equal(await head.count(), 0);
    // Synthetic clipboard data exercises the editor's paste handler on an
    // empty page and again with the first picture folded out of sight.
    for (let i = 0; i < 2; i++) {
      const handled = await sheet.locator('.notebook-text').evaluate((editor, { bytes, i }) => {
        const data = new DataTransfer();
        data.items.add(new File([Uint8Array.from(bytes)], 'Paste-' + i + '.png', { type: 'image/png' }));
        const paste = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(paste, 'clipboardData', { value: data });
        return !editor.dispatchEvent(paste);
      }, { bytes: [...png], i });
      assert.equal(handled, true);
      await tiles.nth(i).locator('[aria-haspopup=menu]').waitFor();
      assert.equal(await head.getAttribute('aria-expanded'), 'true');
      assert.equal(await tiles.nth(i).getAttribute('title'), 'Paste-' + i + '.png');
      await press(head);
    }
    await page.waitForLoadState('networkidle');
    // A read-only page can contain both a file and an image. Only the
    // picture contributes a thumbnail and neither tile may be removed.
    const reader = await control({ method: 'agent_topic', operation_id: id + '-reader', title: 'Visitor log',
      body: 'Reading the field notes.', team: true, watching: true });
    const mixed = id + '-mixed';
    const saved = await control({ method: 'agent_page', item_id: mixed, operation_id: mixed, topic_id: reader.topic_id,
      title: 'Visitor log', body: 'A walk along the coast.',
      attachments: [{ name: 'Tides.txt', text: 'Tide log.' }, { name: 'Coast.png', png: [120, 80] }] });
    assert.equal(saved.status, 'committed');
    await replacePage(mixed, reader.topic_id);
    await head.waitFor();
    await page.waitForLoadState('networkidle');
    assert.equal((await head.textContent()).trim(), '▶ FILES · 2');
    assert.equal(await head.locator('img:visible').count(), phone ? 0 : 1);
    await shot('files-folded');
    await press(head);
    assert.equal((await head.textContent()).trim(), '▼ FILES · 2');
    await sheet.getByRole('button', { name: 'Open Tides.txt in a new tab' }).waitFor();
    await tiles.nth(1).locator('img').waitFor();
    assert.equal(await sheet.locator('.notebook-text').evaluate(el => el.readOnly), true);
    assert.equal(await sheet.locator('.notebook-image-remove:visible,.notebook-image-retry:visible').count(), 0);
    assert.equal(await sheet.getByRole('button', { name: 'Add image', exact: true }).count(), 0);
    await shot('files-open');
    await page.waitForLoadState('networkidle');
    leaving = true;
    await page.close();
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ ...report, fixture: errors() }, null, 2));
  console.log(report.cases.map(({served, ...rest}) => rest));
}
