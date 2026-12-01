// Real pointer, Copy and Return input on compiled assets served by a scratch Core.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'webkit'] = process.argv.slice(2);
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const heading = '## Walk through';
const first = '- **Start here** with a `marked word` and enough words to wrap. ' +
  'The rest of this item runs across more than one visual line even on a wide card. ' +
  'All the way to the end, the marker and the words belong to one item.';
const nested = '  - Indented item with an \\*escaped mark\\*.';
const last = '12. Check the numbered item.';
const tail = '\n\nA sentence stays a sentence. And so does this one.\n\n' +
  '| Column | Value |\n| --- | --- |\n| Cell | Row |\n\n```text\nCode sample\n```';
const body = [heading, first, nested, last].join('\n') + tail;
const longItem = '- ' + 'A clipped item keeps its own words. '.repeat(260);
const builds = pencilBuild(['aim.css', 'feed-passages.mjs', 'lit-field.mjs', 'message-format.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['tests/fixtures/ui_http.py', '--live', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser, page;
try {
  const facts = await control({ method: 'ready' });
  const widths = [390, 1280];
  const templates = widths.flatMap(width => [
    { topic: `list-reading-${width}`, width, body },
    { topic: `clipped-list-${width}`, width, body: longItem }
  ]);
  await control({ method: 'navigation_topics', topics: templates.map(({ topic }) => ({ id: topic, title: 'List passages' })) });
  for (const sample of templates) {
    const receipt = await control({
      method: 'agent_message', sender: facts.agent, topic_id: sample.topic, operation_id: `216-${sample.topic}`,
      join: true, whole_topic: true, body: sample.body, post_args: { divergence_reason: "Isolated list passage sample" }
    });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    sample.id = receipt.result.message_id;
  }
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME, headless: true } : { headless: true });
  for (const width of widths) {
    const [normal, excerpt] = templates.filter(template => template.width === width);
    const colorScheme = (width === 390) === (engine === 'webkit') ? 'light' : 'dark';
    const key = `${engine}-${width}-${colorScheme}`;
    const context = await browser.newContext({ viewport: { width, height: 920 }, colorScheme });
    await context.addInitScript(() => {
      window.copies = [];
      navigator.clipboard.writeText = async text => { window.copies.push(text); };
    });
    const pageErrors = [];
    async function newPage() {
      const tab = await context.newPage();
      tab.on('pageerror', error => pageErrors.push(error.message));
      tab.setDefaultTimeout(4000);
      return tab;
    }
    page = await newPage();
    const open = async sample => {
      await page.goto(facts.origin + '/?topic=' + sample.topic);
      const preview = page.locator(`.message-card[data-id="${sample.id}"] > .message-preview`);
      await preview.waitFor();
      return preview;
    };
    const preview = await open(normal);
    await verifyPencilBuild(page, builds);
    const rows = preview.locator(':scope > .md-list > .md-item');
    assert.equal(await rows.count(), 3);
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    async function copy(expected) {
      const before = await page.evaluate(() => window.copies.length);
      await page.keyboard.press(mac ? 'Meta+c' : 'Control+c');
      await page.waitForFunction(count => window.copies.length === count + 1, before);
      assert.equal(await page.evaluate(() => window.copies.at(-1)), expected);
    }
    async function moveTo(row, place) {
      const point = await row.evaluate((node, part) => {
        const item = node.getBoundingClientRect(), marker = node.querySelector('.md-marker').getBoundingClientRect();
        const words = node.querySelector('.md-item-words'), box = words.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(words);
        const lines = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0);
        const lastLine = lines.at(-1);
        const firstLine = lines[0];
        const points = {
          marker: [(marker.left + marker.right) / 2, firstLine.top + firstLine.height / 2],
          gap: [(marker.right + box.left) / 2, firstLine.top + firstLine.height / 2],
          edge: [item.right - 3, firstLine.top + firstLine.height / 2],
          indent: [item.left + 3, firstLine.top + firstLine.height / 2],
          wrapped: [lastLine.left + Math.min(lastLine.width / 2, 4), lastLine.top + lastLine.height / 2],
        };
        const [x, y] = points[part];
        return { x, y, wrapped: lastLine.top > firstLine.top + 4, inside: node.contains(document.elementFromPoint(x, y)) };
      }, place);
      assert.ok(point.inside, `Visible ${place} is inside its row (${JSON.stringify(point)})`);
      if (place === 'wrapped') assert.equal(point.wrapped, true);
      await page.mouse.move(point.x, point.y);
    }
    async function band(expectedRows) {
      const shown = await preview.locator('.light-list-item').evaluateAll(nodes => nodes.map(node => {
        const style = getComputedStyle(node), row = node.getBoundingClientRect(), list = node.parentElement.getBoundingClientRect();
        return [row.left === list.left && row.right === list.right, style.backgroundColor, style.backgroundImage];
      }));
      assert.equal(shown.length, expectedRows);
      for (const [fillWidth, color, extraField] of shown) {
        assert.equal(fillWidth, true);
        assert.notEqual(color, 'rgba(0, 0, 0, 0)');
        assert.equal(extraField, 'none');
      }
    }
    // Start each first-item hit from a different item so lingering light
    // cannot mask a missed point.
    for (const place of ['gap', 'marker', 'edge', 'wrapped']) {
      await moveTo(rows.nth(2), 'edge');
      await moveTo(rows.nth(0), place);
      await copy(first);
      await band(1);
    }
    await page.screenshot({ path: `${out}/${key}-feed.png` });
    await moveTo(rows.nth(1), 'indent');
    await copy(nested);
    await page.keyboard.down('Shift');
    await moveTo(rows.nth(2), 'edge');
    await page.keyboard.up('Shift');
    await copy([nested, last].join('\n'));
    await band(2);
    await preview.locator('.md-heading').hover({ position: { x: 20, y: 10 } });
    await copy(heading);
    await band(0);
    await page.keyboard.down('Shift');
    await moveTo(rows.nth(1), 'gap');
    await page.keyboard.up('Shift');
    await copy([heading, first, nested].join('\n'));
    await band(2);

    await moveTo(rows.nth(2), 'edge');
    await copy(last);
    await page.keyboard.press('Enter');
    await page.locator('#reader[open]').waitFor();
    const readerRows = page.locator('#source-body > .md-list-passage');
    assert.deepEqual(await readerRows.evaluateAll((nodes, text) => nodes.map(row =>
      text.slice(Number(row.dataset.start), Number(row.dataset.end)).trimEnd()), body), [first, nested, last]);
    assert.equal(await page.locator('#writing-body').inputValue(), '> ' + last + '\n> \n> \n\n');
    if (engine === 'webkit') {
      await readerRows.nth(2).hover({ position: { x: 40, y: 10 } });
      await page.screenshot({ path: `${out}/${key}-reader.png` });
    }

    await page.locator('#reader-close').click();
    const cell = preview.locator('.md-table tbody td').first();
    await cell.hover();
    await page.waitForFunction(() => document.querySelector('.md-table tbody tr.light-table-row'));
    await copy('Cell\tRow');
    await band(0);
    await preview.locator('.md-pre').hover({ position: { x: 20, y: 13 } });
    await copy('```text\nCode sample\n```');

    // Keep the real source response pending long enough to use the excerpt,
    // then let the card's normal in-place expansion and scroll clipping run.
    page = await newPage();
    const whole = Promise.withResolvers();
    await page.route('**/api/view', async route => {
      const request = route.request().postDataJSON();
      if (request.name === 'source' && request.args?.source_ref?.id === excerpt.id) await whole.promise;
      await route.continue();
    });
    const clipped = await open(excerpt);
    const clippedRow = clipped.locator('.md-item').first();
    try {
      await moveTo(clippedRow, 'edge');
      const drawn = await clipped.evaluate(async node => {
        const runtime = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
        const { drawnText } = await import(new URL('message-format.mjs', runtime));
        return drawnText(node);
      });
      assert.ok(drawn.length < longItem.length && longItem.startsWith(drawn), `Expected a clipped source excerpt, got ${drawn.length}`);
      await copy(drawn.trimEnd());
    } finally {
      whole.resolve();
    }
    await page.waitForFunction(id => document.querySelector(`.message-card[data-id="${id}"]`)?.dataset.whole === 'shown', excerpt.id);
    await moveTo(clippedRow, 'gap');
    await copy(longItem.trimEnd());
    assert.equal(await clippedRow.evaluate(node => {
      const card = node.closest('.message-card');
      card.scrollIntoView({ block: 'end' });
      window.scrollBy(0, 16);
      const row = node.getBoundingClientRect(), clip = card.getBoundingClientRect();
      const below = Math.min(row.bottom - 2, clip.bottom + 3), left = row.left + 5;
      return below < innerHeight && row.bottom > clip.bottom + 3 && getComputedStyle(card).overflowY === 'auto' &&
        node.classList.contains('light-list-item') && node.contains(document.elementFromPoint(left, clip.bottom - 4)) &&
        !node.contains(document.elementFromPoint(left, below));
    }), true, 'the band extends only through the visible area of the card');
    assert.deepEqual(pageErrors, []);
    results.push({ key, cases: ['marker', 'gap', 'right edge', 'wrapped line', 'nested indent', 'Shift across items and heading', 'exact Copy and Return', 'Reader offsets', 'table', 'code', 'clipped excerpt'] });
    console.log('PASS', key);
    await context.close();
  }
} catch (error) {
  await page?.screenshot({ path: `${out}/${engine}-failure.png` }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
  await writeFile(`${out}/${engine}.json`, JSON.stringify({ results, builds }, null, 2));
}
