import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only] = process.argv.slice(2);
if (output) await mkdir(output, { recursive: true });
const results = [];
for (const width of [1280, 390]) {
  if (only && Number(only) !== width) continue;
  const phone = width === 390, engine = phone ? webkit : chromium;
  const browser = await engine.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const { control, exit, errors } = fixtureControl(child);
  try {
    const { origin } = await control({ method: 'ready' });
    const seeded = await control({ method: 'for-you-paging' });
    assert.equal(seeded.rows.length, 82);
    const page = await browser.newPage({ viewport: { width, height: 880 }, hasTouch: phone, reducedMotion: 'reduce' });
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    const press = target => phone ? target.tap() : target.click();
    const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const heading = phone ? page.locator('.for-you-chip') : panel.locator('.floating-window-title');
    const scroll = panel.locator(phone ? '.for-you-sheet-body' : '.floating-window-body');
    const more = panel.getByRole('button', { name: 'Show more', exact: true });
    const row = id => panel.locator('.for-you-list-row[data-dossier="' + id + '"]');
    const ids = () => panel.locator('.for-you-list-row').evaluateAll(rows => rows.map(row => row.dataset.dossier));
    const offset = id => row(id).evaluate((element, selector) =>
      element.getBoundingClientRect().top - element.closest(selector).getBoundingClientRect().top,
    phone ? '.for-you-sheet-body' : '.floating-window-body');
    const nextPage = async () => {
      const before = (await ids()).length;
      await press(more);
      await page.waitForFunction(({ before, selector }) =>
        document.querySelector(selector).querySelectorAll('.for-you-list-row').length > before,
      { before, selector: phone ? '#for-you-sheet' : '.for-you-window' });
    };
    const update = async (change, source) => {
      const pending = page.waitForResponse(response => {
        if (response.request().method() !== 'POST' || !response.url().endsWith('/api/view')) return false;
        const request = response.request().postDataJSON();
        return request.name === 'for_you' && request.args?.window && !request.args.cursor;
      });
      const [result, response] = await Promise.all([
        control({ method: 'for-you-paging-update', change, source }), pending,
      ]);
      await response.finished();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return result;
    };

    await page.goto(origin + '/?topic=t1');
    await heading.waitFor();
    await press(heading);
    await nextPage();
    await nextPage();
    const loaded = await ids();
    assert.ok(loaded.length > 12 && loaded.length < seeded.rows.length);
    const held = loaded.at(-4);
    await row(held).scrollIntoViewIfNeeded();
    const before = await offset(held);
    assert.ok(await scroll.evaluate(node => node.scrollTop > 0));
    if (output) await page.screenshot({ path: join(output, width + '-before.png') });

    await update('unrelated');
    assert.deepEqual(await ids(), loaded, 'an unrelated commit keeps all opened pages');
    assert.ok(Math.abs(await offset(held) - before) <= 1);
    if (output) await page.screenshot({ path: join(output, width + '-after.png') });

    const newest = await update('new');
    await row(newest).waitFor({ state: 'attached' });
    const idsAfterArrival = new Set(await ids());
    assert.equal(idsAfterArrival.values().next().value, newest);
    assert.ok(loaded.every(id => idsAfterArrival.has(id)), 'a new row keeps the loaded tail');
    assert.ok(Math.abs(await offset(held) - before) <= 1, 'the arrival leaves the reading position in place');
    assert.doesNotMatch(await row(newest).locator('.for-you-context').textContent(), /\*\*/);
    if (!phone) assert.doesNotMatch(await panel.locator('.floating-window-byline').textContent(), /\*\*/);

    const deeper = [...idsAfterArrival].at(-2);
    assert.ok(!loaded.includes(deeper), 'the arrival opened a fourth page');
    await row(deeper).scrollIntoViewIfNeeded();
    const deeperOffset = await offset(deeper);
    await update('answer', newest);
    await row(newest).waitFor({ state: 'detached' });
    const afterAnswer = new Set(await ids());
    assert.ok([...idsAfterArrival].every(id => id === newest || afterAnswer.has(id)),
      'answering the new arrival keeps every other displayed row');
    const fourthPageDrift = await offset(deeper) - deeperOffset;
    assert.ok(Math.abs(fourthPageDrift) <= 1, 'the fourth-page row stays where the reader left it');
    if (output) await page.screenshot({ path: join(output, width + '-fourth-page-after-answer.png') });
    for (let pageNumber = 0; pageNumber < seeded.rows.length && await more.isVisible(); pageNumber++) await nextPage();
    assert.equal(await more.isVisible(), false, 'Show more only leaves when the last page is loaded');
    const finished = await ids();
    assert.equal(finished.length, 82);
    assert.equal(new Set(finished).size, finished.length);
    const arrivalAtEnd = await update('new');
    await row(arrivalAtEnd).waitFor({ state: 'attached' });
    assert.deepEqual(await ids(), [arrivalAtEnd, ...finished], 'refresh keeps the complete last page open');
    assert.equal(await more.isVisible(), false);
    await update('answer', arrivalAtEnd);
    await row(arrivalAtEnd).waitFor({ state: 'detached' });
    assert.deepEqual(await ids(), finished);
    assert.deepEqual(faults, []);
    results.push({ width, seeded: seeded.rows.length, loaded: loaded.length, finished: finished.length,
      offset: before, fourthPageDrift, expanded: idsAfterArrival.size, afterAnswer: afterAnswer.size });
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
if (output) await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
