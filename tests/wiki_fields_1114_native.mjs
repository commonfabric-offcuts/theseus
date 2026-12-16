import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: browserType } = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
await mkdir(output, { recursive: true });
const report = { engine, cases: [] };
let browser, stopFixture;
try {
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, look] of [[1280, 'black'], [390, 'paper']]) {
    const fixture = spawn('/usr/bin/python3',
      ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-fields-fixture']);
    const { control, exit, errors } = fixtureControl(fixture);
    stopFixture = async () => {
      fixture.stdin.end();
      assert.equal((await exit).code, 0, errors());
    };
    const { origin } = await control({ method: 'ready' });
    const seed = await control({ method: 'wiki_fields_setup' });
    const phone = width === 390;
    const result = { width, look, reads: [], writes: [], pageErrors: [] };
    report.cases.push(result);
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: look === 'black' ? 'light' : 'dark' });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => result.pageErrors.push(error.message));
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/view') result.reads.push(request.postDataJSON());
      if (path === '/api/command' && request.postDataJSON().kind === 'knowledge.field_add') {
        result.writes.push(request.postDataJSON());
      }
    });
    const press = locator => phone ? locator.tap() : locator.click();
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.ok(!result.reads.some(read => read.name.startsWith('knowledge_')));
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    await press(page.getByRole('button', { name: 'Harbor inspection', exact: true }));
    const frame = page.locator('.wiki-page-frame');
    await press(frame.locator(`[data-page-key="${seed.page}"]`));
    await press(frame.getByRole('tab', { name: 'Repairs and access', exact: true }));
    assert.ok(!result.reads.some(read => read.args?.fields));
    await press(frame.getByRole('button', { name: 'Fields', exact: true }));
    const fields = frame.locator('.wiki-fields');
    const count = fields.locator('.wiki-fields-count');
    const rows = fields.locator('.wiki-fields-row');
    const waitCount = words => count.filter({ hasText: new RegExp('^' + words + '$') }).waitFor();
    const find = label => rows.filter({ has: page.locator('.wiki-fields-label').filter({ hasText: label }) });
    const filter = fields.getByRole('searchbox');
    await waitCount('7 facts in 6 fields');
    assert.equal(await rows.count(), 7);
    assert.equal(await result.reads.filter(read => read.name === 'knowledge_page' && read.args.fields).at(-1).args.section,
      'Repairs and access');
    assert.ok(await find('Budget').getByText('Validated', { exact: true }).isVisible());
    assert.ok(await find('Report').getByText('Disputed', { exact: true }).isVisible());
    const gates = find('East gates open');
    assert.ok(await gates.getByText('Not known yet', { exact: true }).isVisible());
    const budget = find('Budget');
    if (phone) {
      const [known, unknown] = await Promise.all(
        [budget, gates].map(row => row.locator('.wiki-fields-chip').boundingBox()));
      assert.ok(Math.abs(known.x + known.width - unknown.x - unknown.width) <= 1);
      result.statusRight = { withSource: known.x + known.width, withoutSource: unknown.x + unknown.width };
    } else {
      result.baseline = [];
      for (const row of [budget, find('Report'), find('Passport records')]) {
        const geometry = await row.evaluate(element => {
          const top = selector => {
            const words = document.createRange();
            words.selectNodeContents(element.querySelector(selector));
            return words.getClientRects()[0].top;
          };
          const value = top('.wiki-fields-lines');
          const metrics = ['.wiki-fields-citation', '.wiki-fields-chip', '.wiki-fields-updated'].map(selector => top(selector) - value);
          return { height: element.getBoundingClientRect().height, metrics,
            decoration: getComputedStyle(element.querySelector('.wiki-fields-citation')).textDecorationStyle };
        });
        assert.ok(geometry.metrics.every(difference => Math.abs(difference) <= 6), JSON.stringify(geometry));
        assert.equal(geometry.decoration, 'dotted');
        result.baseline.push(geometry);
      }
      assert.ok(result.baseline[0].height <= 70, JSON.stringify(result.baseline[0]));
    }
    assert.equal(await fields.getByRole('button', { name: /Add another contact/i }).count(), 1);
    assert.equal(await fields.getByRole('button', { name: /Add another budget/i }).count(), 0);
    const long = find('Report').locator('.wiki-value-words');
    await long.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `${engine}-${width}-long.png`) });
    const clamping = await find('Report').locator('.wiki-fields-lines').evaluate(node => {
      const style = getComputedStyle(node);
      const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      const width = node.clientWidth;
      const unclamped = node.cloneNode(true);
      Object.assign(unclamped.style, { position: 'absolute', visibility: 'hidden',
        width: width + 'px', webkitLineClamp: 'unset' });
      node.after(unclamped);
      const full = unclamped.scrollHeight - padding;
      unclamped.remove();
      return { height: node.clientHeight - padding, full, line: parseFloat(style.lineHeight),
        width, page: innerWidth, valueLength: node.textContent.length };
    });
    assert.ok(clamping.full > clamping.height && clamping.height <= Math.ceil(clamping.line * 3) + 2, JSON.stringify(clamping));
    const card = frame.getByRole('dialog', { name: 'Fact card' });
    await press(long);
    await card.getByText(/End of report$/).waitFor();
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    await press(gates.getByRole('button', { name: 'Not known yet', exact: true }));
    await card.getByRole('button', { name: 'Answer', exact: true }).waitFor();
    await card.getByRole('button', { name: /^Ask / }).waitFor();
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.ok(await fields.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
    const contrast = async () => fields.evaluate(element => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const paint = canvas.getContext('2d', { willReadFrequently: true });
      const channels = color => {
        paint.clearRect(0, 0, 1, 1);
        paint.fillStyle = color;
        paint.fillRect(0, 0, 1, 1);
        return paint.getImageData(0, 0, 1, 1).data;
      };
      const light = color => {
        const linear = [...color].slice(0, 3).map(channel => {
          const srgb = channel / 255;
          return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
      };
      let minimum = Infinity;
      for (const node of element.querySelectorAll('.wiki-fields-chip, .wiki-fields-citation, .wiki-fields-updated')) {
        const ink = light(channels(getComputedStyle(node).color));
        let surface = node, background;
        while (surface && (!background || background[3] === 0)) {
          background = channels(getComputedStyle(surface).backgroundColor);
          surface = surface.parentElement;
        }
        const paper = light(background);
        minimum = Math.min(minimum, (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05));
      }
      return Number(minimum.toFixed(2));
    });
    result.contrast = [];
    for (const theme of ['black', 'paper']) {
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.evaluate(value => { document.documentElement.dataset.look = value; }, theme);
        const minimum = await contrast();
        const reportContrast = { theme, scheme, minimum };
        result.contrast.push(reportContrast);
        assert.ok(minimum >= 4.5, JSON.stringify(reportContrast));
      }
    }
    await page.evaluate(value => { document.documentElement.dataset.look = value; }, look);
    await page.emulateMedia({ colorScheme: look === 'black' ? 'light' : 'dark' });
    const heading = fields.locator('.wiki-fields-heading');
    assert.equal(await heading.isVisible(), !phone);
    if (phone) {
      const mobile = fields.getByLabel('Sort fields');
      assert.ok((await mobile.boundingBox()).height >= 44);
      await mobile.selectOption('source-desc');
    } else {
      const source = fields.getByRole('button', { name: 'Source', exact: true });
      await source.click();
      await heading.locator('[aria-sort=ascending]').getByRole('button', { name: 'Source', exact: true }).waitFor();
      await source.click();
      await heading.locator('[aria-sort=descending]').getByRole('button', { name: 'Source', exact: true }).waitFor();
    }
    await rows.first().filter({ hasText: 'Passport records' }).waitFor();
    assert.equal(await fields.getByRole('button', { name: /Add another/i }).count(), 0);
    assert.ok(await find('Contact').last().locator('.wiki-fields-label').isVisible());
    await filter.fill('PASS');
    await waitCount('2 of 7 facts');
    await fields.locator('mark').filter({ hasText: /pass/i }).first().waitFor();
    assert.equal(await rows.count(), 2);
    await page.screenshot({ path: join(output, `${engine}-${width}-filtered.png`) });
    await filter.fill('SUPPLEMENT');
    await waitCount('1 of 7 facts');
    const url = fields.getByRole('link', { name: 'Permit supplement' });
    assert.equal(await url.getAttribute('href'), 'https://example.test/permit');
    assert.equal(await url.locator('mark').textContent(), 'supplement');
    await filter.press('Escape');
    await waitCount('7 facts in 6 fields');
    await filter.fill('will the');
    await waitCount('0 of 7 facts');
    await filter.fill('not known');
    await waitCount('1 of 7 facts');
    await gates.locator('mark').filter({ hasText: /not known/i }).waitFor();
    await filter.press('Escape');
    await waitCount('7 facts in 6 fields');
    await filter.fill('nothing matches this');
    await fields.getByText('No facts match “nothing matches this”', { exact: true }).waitFor();
    await press(fields.getByRole('button', { name: 'Clear', exact: true }));
    await waitCount('7 facts in 6 fields');
    if (phone) await fields.getByLabel('Sort fields').selectOption('field-asc');
    else await fields.getByRole('button', { name: 'Field · value', exact: true }).click();
    await fields.getByRole('button', { name: /Add another contact/i }).waitFor();
    await page.screenshot({ path: join(output, `${engine}-${width}-table.png`) });

    const contact = fields.locator('.wiki-fields-row[data-fact-row="' + seed.contact + '"]');
    if (!phone) await contact.hover();
    const comments = contact.getByRole('button', { name: /Discuss Contact/ });
    assert.equal(await comments.evaluate(node => getComputedStyle(node).opacity), '1');
    if (phone) assert.ok((await comments.boundingBox()).height >= 44);
    await press(comments);
    const thread = contact.getByRole('region', { name: 'Discussion about Contact' });
    await thread.waitFor();
    const [outer, inner] = await Promise.all([contact.boundingBox(), thread.boundingBox()]);
    assert.ok(inner.width >= outer.width - 32 && inner.width <= outer.width, JSON.stringify({ outer, inner }));
    result.thread = { outer: outer.width, inner: inner.width };
    await thread.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `${engine}-${width}-thread.png`) });
    await press(comments);
    await thread.waitFor({ state: 'detached' });

    const lose = async route => {
      if (route.request().postDataJSON().kind !== 'knowledge.field_add') return route.continue();
      const response = await route.fetch();
      assert.equal((await response.json()).status, 'committed');
      await route.abort();
    };
    const unique = 'New contact ' + width;
    await press(fields.getByRole('button', { name: /Add another contact/i }));
    const editor = page.getByRole('dialog', { name: 'Add another Contact' });
    await editor.getByLabel('Value', { exact: true }).fill(unique);
    await page.route('**/api/command', lose);
    try {
      await press(editor.getByRole('button', { name: 'Add', exact: true }));
      await editor.getByRole('button', { name: 'Retry add', exact: true }).waitFor();
      await editor.getByRole('button', { name: 'Retry add', exact: true }).evaluate(button => {
        if (button.disabled) return new Promise(resolve => {
          const watching = new MutationObserver(() => { if (!button.disabled) { watching.disconnect(); resolve(); } });
          watching.observe(button, { attributes: true, attributeFilter: ['disabled'] });
        });
      });
    } finally {
      await page.unroute('**/api/command', lose);
    }
    await press(editor.getByRole('button', { name: 'Retry add', exact: true }));
    await editor.waitFor({ state: 'hidden' });
    await fields.getByRole('button', { name: unique, exact: true }).waitFor();
    assert.equal(await fields.getByRole('button', { name: unique, exact: true }).count(), 1);
    assert.ok(result.writes.length >= 2);
    for (const retry of result.writes.slice(1)) assert.deepEqual(retry, result.writes[0]);

    const addField = fields.getByRole('button', { name: '＋ Field', exact: true });
    await press(addField);
    const newField = page.getByRole('dialog', { name: 'Add a field' });
    await newField.getByLabel('Field', { exact: true }).fill('Budget');
    await newField.getByLabel('Value', { exact: true }).fill('$1');
    await press(newField.getByRole('button', { name: 'Add', exact: true }));
    await press(newField.getByRole('button', { name: 'Open existing value', exact: true }));
    await card.getByText('$18,400', { exact: true }).waitFor();
    await press(card.getByRole('button', { name: 'Close', exact: true }));
    await waitCount('8 facts in 6 fields');

    await press(addField);
    await newField.getByLabel('Field', { exact: true }).fill('Survey plans');
    await newField.getByLabel('Value', { exact: true }).fill('The next visit is on Friday.');
    await press(newField.getByRole('button', { name: 'Add', exact: true }));
    await waitCount('9 facts in 7 fields');
    await fields.getByRole('button', { name: '＋ Add another survey plans', exact: true }).waitFor();

    await press(frame.getByRole('tab', { name: 'Crew', exact: true }));
    await waitCount('12 facts in 1 field');
    assert.equal(await rows.count(), 12);
    await press(frame.getByRole('tab', { name: 'Survey', exact: true }));
    await waitCount('100 facts in 1 field');
    assert.equal(await rows.count(), 20);
    await filter.fill('marker 99');
    await waitCount('1 of 100 facts');
    await fields.getByRole('button', { name: 'Marker 99', exact: true }).waitFor();
    assert.equal(await rows.count(), 1);
    await filter.press('Escape');
    await waitCount('100 facts in 1 field');
    await press(frame.getByRole('button', { name: 'More facts', exact: true }));
    await fields.getByRole('button', { name: 'Marker 20', exact: true }).waitFor();
    assert.equal(await rows.count(), 40);
    await press(frame.getByRole('tab', { name: 'Questions', exact: true }));
    const question = find('Gate schedule');
    await press(question.getByRole('button', { name: 'Answer', exact: true }));
    const answer = question.getByRole('textbox', { name: 'Answer value' });
    await answer.fill('The inspector will arrive on Tuesday.');
    assert.equal(await answer.inputValue(), 'The inspector will arrive on Tuesday.');
    const [questionBox, answerBox] = await Promise.all([question.boundingBox(), answer.boundingBox()]);
    assert.ok(answerBox.x >= questionBox.x && answerBox.x + answerBox.width <= questionBox.x + questionBox.width);
    result.answerBox = { row: questionBox.width, input: answerBox.width };
    await answer.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(output, `${engine}-${width}-answer.png`) });
    await press(question.getByRole('button', { name: 'Cancel', exact: true }));
    await answer.waitFor({ state: 'detached' });
    if (phone && await frame.locator('.wiki-contents-toggle').getAttribute('aria-expanded') === 'false') {
      await press(frame.locator('.wiki-contents-toggle'));
    }
    await press(frame.locator(`[data-page-key="${seed.empty}"]`));
    await press(frame.getByRole('button', { name: 'Fields', exact: true }));
    await fields.getByText('No facts in this section.', { exact: true }).waitFor();
    assert.deepEqual(result.pageErrors, []);
    await page.close();
    await stopFixture();
    stopFixture = null;
  }
} finally {
  await writeFile(join(output, `wiki-fields-${engine}.json`), JSON.stringify(report, null, 2));
  await browser?.close();
  await stopFixture?.();
}
