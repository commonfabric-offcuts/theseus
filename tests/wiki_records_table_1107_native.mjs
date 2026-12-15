import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engines = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-table-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, reads: [], writes: [], pageErrors: [] };
let browser;

try {
  const { origin } = await control({ method: 'ready' });
  const setup = await control({ method: 'wiki_records_table_setup' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true, colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => report.pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view' && request.postDataJSON().name.startsWith('knowledge')) report.reads.push(request.postDataJSON());
    if (path === '/api/command' && request.postDataJSON().kind.startsWith('knowledge.')) report.writes.push(request.postDataJSON());
  });
  const command = kind => page.waitForResponse(response => {
    return response.url().endsWith('/api/command') && response.request().postDataJSON().kind === 'knowledge.' + kind;
  });
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.deepEqual(report.reads, []);
  await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await page.getByRole('button', { name: 'Pier project', exact: true }).click();
  const frame = page.locator('.wiki-page-frame');
  assert.ok(!report.reads.some(read => read.name === 'knowledge_page_view' || read.args.page_subject));
  await frame.getByRole('button', { name: /^Supplier comparison/ }).click();
  await frame.getByRole('tab', { name: setup.section }).click();

  const table = frame.getByRole('table');
  const row = name => table.getByRole('row').filter({
    has: page.getByText(name, { exact: true }).and(page.locator('.wiki-record-name')),
  });
  const inspection = row(/^Final inspection letter$/i);
  const warranty = row('Panel warranty');
  await inspection.getByText('Not here yet', { exact: true }).waitFor();
  await warranty.getByText('Asked Jun 15', { exact: true }).waitFor();
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(), ['Record', 'From', 'It settles', 'Status']);
  const sentence = frame.locator('.wiki-table-sentences').getByText('The project is waiting for two records.');
  await sentence.waitFor();
  assert.equal(await table.getByRole('rowheader', { name: 'Supplier comparison' }).count(), 0);
  assert.equal(await warranty.getByText('—', { exact: true }).getByRole('button').count(), 0);
  const card = frame.locator('.knowledge-card');
  const close = card.getByRole('button', { name: 'Close', exact: true });
  await inspection.getByRole('button', { name: 'That the work is approved' }).click();
  await card.getByText('That the work is approved', { exact: true }).waitFor();
  await card.getByText('Sources', { exact: true }).waitFor();
  await close.click();
  await table.scrollIntoViewIfNeeded();
  const tableFrame = frame.locator('.wiki-records-table');
  await page.waitForFunction(element => getComputedStyle(element).maxInlineSize === '610px',
    await tableFrame.elementHandle());
  const desktopWidth = (await tableFrame.boundingBox()).width;
  assert.ok(desktopWidth <= 610, 'the visible desktop table is ' + desktopWidth + 'px wide');
  const desktopOverflow = await tableFrame.locator('.wiki-table-scroll').evaluate(element =>
    element.scrollWidth - element.clientWidth);
  assert.ok(desktopOverflow <= 1, 'the sample records need ' + desktopOverflow + 'px of horizontal scrolling');
  const desktopStatus = warranty.getByRole('button', { name: 'Asked Jun 15', exact: true });
  assert.ok((await desktopStatus.boundingBox()).height <= 26, 'the short status fits on one line');
  await page.screenshot({ path: join(output, 'desktop-black.png') });
  const look = name => page.getByRole('button', { name, exact: true });
  await look('Paper').click();
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'desktop-paper.png') });
  await look('Black').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'phone-black.png') });
  await page.setViewportSize({ width: 1280, height: 900 });
  // WebKit on a headless Mac may not draw its next frame until asked.
  await page.screenshot();
  const mobileDetail = await table.locator('.wiki-record-mobile-detail').first().elementHandle();
  await page.waitForFunction(element => getComputedStyle(element).display === 'none', mobileDetail);

  const openOffer = frame.locator('.wiki-table-offer > summary');
  await openOffer.click();
  const offer = name => frame.locator('.wiki-table-offer-option').filter({ hasText: name });
  const replace = offer(/final inspection letter/i).getByRole('button', { name: /^Record changes:/ });
  await replace.and(page.locator(':enabled')).waitFor();
  await warranty.evaluate(element => { element.dataset.nativeIdentity = 'warranty'; });
  let recorded = command('record_proposed');
  await replace.click();
  assert.equal((await (await recorded).json()).status, 'committed');
  await inspection.getByText('Shortlisted', { exact: true }).waitFor();
  assert.equal(await inspection.getByText('Not here yet', { exact: true }).count(), 0);
  assert.equal(await warranty.getAttribute('data-native-identity'), 'warranty');
  await warranty.getByText('Asked Jun 15', { exact: true }).waitFor();

  const add = offer('Payback estimate').getByRole('button', { name: /^Record changes:/ });
  await add.and(page.locator(':enabled')).waitFor();
  recorded = command('record_proposed');
  await add.click();
  assert.equal((await (await recorded).json()).status, 'committed');
  await row('Payback estimate').getByText('Needs the rest', { exact: true }).waitFor();
  const undoing = command('record_undo');
  await page.locator('.kept-dossier-toast').filter({ hasText: 'Payback estimate' }).getByRole('button', { name: 'Undo' }).click();
  assert.equal((await (await undoing).json()).status, 'committed');
  await row('Payback estimate').waitFor({ state: 'detached' });
  await inspection.getByText('Shortlisted', { exact: true }).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot();
  const phoneInspection = row(/^Final inspection letter/i);
  const rowName = phoneInspection.getByRole('button', { name: /Final inspection letter From City/i });
  const city = rowName.locator('.wiki-record-mobile-detail');
  const status = phoneInspection.getByRole('button', { name: 'Shortlisted' });
  await rowName.scrollIntoViewIfNeeded();
  const [nameBox, labelBox, cityBox, statusBox] = await Promise.all([
    rowName.boundingBox(), rowName.locator('.wiki-record-name').boundingBox(), city.boundingBox(), status.boundingBox(),
  ]);
  assert.ok(cityBox.y >= labelBox.y + labelBox.height, 'the From value sits beneath the record name');
  assert.ok(Math.abs(cityBox.x - nameBox.x) < 3 && statusBox.x > cityBox.x, 'the status stays at the right');
  const reach = button => button.evaluate(node => {
    const box = node.getBoundingClientRect(), area = getComputedStyle(node, '::after');
    return { width: box.width - parseFloat(area.left) - parseFloat(area.right),
      height: box.height - parseFloat(area.top) - parseFloat(area.bottom) };
  });
  for (const button of [rowName, status]) {
    const area = await reach(button);
    assert.ok(area.width >= 44 && area.height >= 44, JSON.stringify(area));
  }
  assert.ok((await phoneInspection.boundingBox()).height <= 74, 'a short record stays short');
  assert.equal(await phoneInspection.getByRole('button').count(), 2);
  assert.equal(await phoneInspection.getByText('That the work is approved').isVisible(), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.touchscreen.tap(cityBox.x + cityBox.width / 2, cityBox.y + cityBox.height / 2);
  await card.getByText('City', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'It settles: That the work is approved' }).tap();
  await card.getByText('That the work is approved', { exact: true }).waitFor();
  await close.tap();
  assert.ok(await rowName.evaluate(button => document.activeElement === button));
  await rowName.tap();
  await card.getByRole('button', { name: 'It settles: That the work is approved' }).waitFor();
  const update = await control({ method: 'wiki_record_update', fact_id: setup.settles, source: setup.source });
  assert.equal(update.status, 'committed');
  await card.waitFor({ state: 'hidden' });
  await rowName.tap();
  await card.getByRole('button', { name: 'It settles: That the permit is signed' }).waitFor();
  await close.tap();
  await sentence.waitFor();

  await control({
    method: 'wiki_record_touch_setup', page: setup.page, section: setup.section, source: setup.source,
  });
  await phoneInspection.getByRole('button', { name: /Final inspection letter From City/i }).waitFor();
  const sitePlan = row('Site plan');
  await sitePlan.getByRole('rowheader', { name: 'Site plan' }).waitFor();
  assert.equal(await sitePlan.locator('.wiki-record-mobile-detail').count(), 0);
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(), ['Record', 'Status']);
  const chips = await sitePlan.getByRole('cell').getByRole('button').all();
  assert.equal(chips.length, 2);
  await sitePlan.evaluate(row => row.scrollIntoView({ block: 'center' }));
  const touchChips = await Promise.all(chips.map(chip => chip.evaluate(node => {
    const box = node.getBoundingClientRect(), area = getComputedStyle(node, '::after');
    return { x: box.x + box.width / 2, top: box.top + parseFloat(area.top),
      bottom: box.bottom - parseFloat(area.bottom),
      width: box.width - parseFloat(area.left) - parseFloat(area.right) };
  })));
  for (const chip of touchChips) {
    assert.ok(chip.bottom - chip.top >= 44 && chip.width >= 44, JSON.stringify(chip));
  }
  assert.ok(touchChips[0].bottom <= touchChips[1].top, JSON.stringify(touchChips));
  const firstChip = await chips[0].textContent();
  const { x, bottom } = touchChips[0];
  const y = bottom - 2;
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent, { x, y });
  assert.equal(hit, firstChip, 'the extended part of the chip receives the press');
  await chips[0].tap();
  await card.getByText(firstChip, { exact: true }).waitFor();
  await close.tap();
  await control({ method: 'wiki_records_without_status', page: setup.page, section: setup.section });
  const fromCell = phoneInspection.getByRole('cell').getByRole('button', { name: 'City', exact: true });
  await fromCell.waitFor();
  const fromArea = await reach(fromCell);
  assert.ok(fromArea.width >= 44 && fromArea.height >= 44, JSON.stringify(fromArea));
  assert.deepEqual(report.pageErrors, []);
  report.passed = true;
} catch (error) {
  report.error = String(error.stack || error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
