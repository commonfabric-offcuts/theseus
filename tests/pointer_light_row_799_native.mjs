import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pngPixels } from './png-bands.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
const short = 'I recommend yes.';
const sentence = 'Take the map.';
const noteTail = 'Bring a field guide.';
const shared = sentence + ' ' + noteTail;
const wrapped = 'Start with a trail map and a printed handout for each group, ' +
  'then make sure everyone knows where to meet at the start of the walk and how to find the trail again at the end.';
const body = [short, wrapped, shared, '- The first list item.\n- The second list item.',
  '| Area | Result |\n| --- | --- |\n| North | Ready |\n| South | Ready |', '> Keep the path clear.', '---'].join('\n\n');

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'pointer-light-row';
  const designs = [
    { family: 'broadsheet', face: 'playfair-display', ground: '#161315', ink: '#f5efe7', accent: '#e4b8a7' },
    { family: 'night', face: 'dm-serif-display', ground: '#161315', ink: '#f5efe7', accent: '#e4b8a7', layer: '.design-night-copy' },
    { family: 'clipping', face: 'caveat', ground: '#f5efe7', ink: '#161315', accent: '#7d352b' },
    { family: 'riso', face: 'archivo-black', ground: '#f5efe7', ink: '#161315', accent: '#7d352b', layer: '.designed-riso' },
  ].map(design => ({ ...design, topic: topic + '-' + design.family }));
  await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Pointer light' }, ...designs.map(({ topic: id, family }) => ({ id, title: family + ' field report' })),
  ] });
  const commit = async envelope => {
    const receipt = await control(envelope);
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (operation, sender, text, args) => commit({ method: 'agent_message', topic_id: topic, source: 'topic',
    operation_id: 'row-799-' + operation, sender, body: text, read: true, ...args });
  const { message_id: cardId } = await post('message', agent, body, { join: true, divergence_reason: 'Pointer light fixture' });
  const { message_id: coverId } = await post('root', actor, 'Pointer light cover', { divergence_reason: 'Cover fixture' });
  const { message_id: reply } = await post('reply', agent, 'Ready for review.', { reply_to: coverId, reply_without_quote: 'Fixture setup' });
  await commit({ method: 'stack_act', kind: 'stack.birth', operation_id: 'row-799-birth', sender: agent, message_id: coverId,
    args: { reply_id: reply, nature: 'Fix', stands: shared, done_when: 'The light reaches the row edge.' } });
  await commit({ method: 'stack_act', kind: 'stack.cover', operation_id: 'row-799-cover-link', sender: agent, message_id: coverId,
    args: { sections: { how: '| Slot | Work |\n| --- | --- |\n| Now | [Read the plan](https://example.org/plan) |\n| Next | Open the gate |' } } });
  for (const [index, specimen] of designs.entries()) {
    const { topic: designTopic, family, face, ground, ink, accent } = specimen;
    const recipient = await control({ method: 'emoji_reactor', topic_id: designTopic, register: index === 0 });
    const words = family === 'broadsheet' ? shared + '\n\n| Area | State |\n| --- | --- |\n| North | Ready |' : short;
    const { message_id: id } = await post(family, 'person', words, {
      topic_id: designTopic, whole_topic: true,
      post_args: { addressees: [recipient], intent: 'tell',
        design: { family, face, palette: { ground, ink, accent }, crop: 'whole', loudness: 1, seed: 4 } },
    });
    specimen.id = id;
  }
  const note = await control({ method: 'agent_view', name: 'memory_current', args: { item_id: 'fixture-notebook' } });
  await commit({ method: 'memory_revise', operation_id: 'row-799-note', item_id: 'fixture-notebook',
    expected_revision: note.source_ref.revision, title: 'Pointer light notebook', body: '## Card\n\n' + shared });
  for (const engine of (process.env.POINTER_LIGHT_ENGINES ?? 'chromium,webkit').split(',')) {
    browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    for (const scheme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: scheme, reducedMotion: 'reduce' });
      const look = scheme === 'light' ? 'paper' : 'black';
      await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      const faults = [];
      let page;
      // A new page avoids navigating through a previous draft's refresh in WebKit.
      const open = async url => {
        await page?.close();
        page = await context.newPage();
        page.setDefaultTimeout(6000);
        page.on('pageerror', error => faults.push(error.message));
        await page.goto(url);
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(await page.locator('html').getAttribute('data-look'), look);
      };
      const key = `${engine}-${scheme}`;
      try {
        await open(origin + '/?topic=' + topic);
        const card = page.locator(`#messages .message-card[data-id="${cardId}"]`);
        const preview = card.locator(':scope > .message-preview');
        const cover = page.locator(`#messages > .reply-stack[data-stack="${coverId}"] > .dossier-cover`);
        const lit = name => page.evaluate(name => [...(CSS.highlights.get(name) ?? [])].map(range => range.toString().trim()), name);
        const positions = async line => {
          await line.scrollIntoViewIfNeeded();
          return line.evaluate(block => {
            const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
            let text;
            while ((text = walk.nextNode()) && !text.data.trim()) { /* first visible words */ }
            const range = document.createRange();
            range.selectNodeContents(text);
            const lines = [...range.getClientRects()].filter(rect => rect.width > 0);
            while (getComputedStyle(block).display === 'inline') block = block.parentElement;
            const box = block.getBoundingClientRect(), style = getComputedStyle(block);
            const left = box.left + block.clientLeft + parseFloat(style.paddingLeft);
            const edge = box.left + block.clientLeft + block.clientWidth - parseFloat(style.paddingRight);
            return { left, edge, lineHeight: parseFloat(style.lineHeight),
              rem: parseFloat(getComputedStyle(document.documentElement).fontSize), lines: lines.map(rect => ({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom })) };
          });
        };
        const midpoint = line => (line.top + line.bottom) / 2;
        const tail = async (line, at = 0) => {
          const geometry = await positions(line), rect = geometry.lines.at(at);
          assert.ok(geometry.edge - 5 > rect.right, JSON.stringify({ geometry, rect }));
          await page.mouse.move(geometry.edge - 5, midpoint(rect));
          return geometry;
        };
        const pixel = (image, x, y) => image.pixel(Math.floor(x), Math.floor(y));
        const field = scheme === 'dark' ? [94, 97, 96] : [0, 0, 0];
        const screenshot = async name => pngPixels(await page.screenshot({ path: join(output, `${key}-${name}.png`) }));
        const band = (image, geometry) => {
          // Some lines use the entire measure. Sample the last columns so
          // antialiasing on a letter at the edge cannot hide the field.
          const reachesEdge = y => [1, 2, 3].some(inset =>
            pixel(image, geometry.edge - inset, y).every((channel, i) => channel === field[i]));
          for (let y = Math.ceil(midpoint(geometry.lines[0])); y <= Math.floor(midpoint(geometry.lines.at(-1))); y++) {
            assert.ok(reachesEdge(y), `field reaches the far edge at row ${y}`);
          }
        };
        const paddedEdge = (image, geometry, color = field, tolerance = 0) => {
          const painted = (x, y) => pixel(image, x, y).every((channel, i) => Math.abs(channel - color[i]) <= tolerance);
          const middle = midpoint(geometry.lines[0]), top = Math.round(middle - geometry.lineHeight / 2);
          const left = geometry.left - .3 * geometry.rem, right = geometry.edge + .3 * geometry.rem;
          assert.ok(painted(left + 1.25, middle), 'the band starts before the first glyph');
          assert.ok(painted(right - 1.25, middle), 'the band extends beyond the words on the right');
          assert.ok(!painted(left - 1.5, middle), 'the band stops inside the left padding');
          assert.ok(!painted(right + 1.5, middle), 'the band stops inside the right padding');
          assert.ok(!painted(left + 1.25, top), 'the top-left corner curves inward');
          assert.ok(!painted(right - 1.25, top), 'the top-right corner curves inward');
          const bottom = Math.round(midpoint(geometry.lines.at(-1)) + geometry.lineHeight / 2) - 1;
          assert.ok(!painted(left + 1.25, bottom), 'the bottom-left corner curves inward');
          assert.ok(!painted(right - 1.25, bottom), 'the bottom-right corner curves inward');
          let previousLeft = -Infinity, previousRight = Infinity;
          for (let y = bottom - Math.ceil(.2 * geometry.rem); y <= bottom; y++) {
            const columns = [];
            for (let x = Math.floor(left); x <= Math.ceil(right); x++) {
              if (painted(x, y)) columns.push(x);
            }
            assert.ok(columns.length && columns[0] >= previousLeft && columns.at(-1) <= previousRight,
              'the bottom corners taper without a break in the edge');
            [previousLeft, previousRight] = [columns[0], columns.at(-1)];
          }
          for (let y = Math.ceil(middle); y <= Math.floor(midpoint(geometry.lines.at(-1))); y++) {
            assert.ok(painted(right - 1.25, y), 'the outside edge stays joined through a wrap');
          }
        };
        const crop = (name, geometry) => page.screenshot({ path: join(output, `${key}-${name}-crop.png`), clip: {
          x: Math.floor(geometry.left - 12), y: Math.floor(geometry.lines[0].top - 9),
          width: Math.ceil(geometry.edge - geometry.left + 24), height: Math.ceil(geometry.lines[0].bottom - geometry.lines[0].top + 18),
        } });
        // Both sentences share the painted row. Only the first is under the pointer.
        const sharedRow = async (line, name) => {
          const geometry = await positions(line);
          const glyph = geometry.lines[0];
          await page.mouse.move(glyph.left + 3, midpoint(glyph));
          assert.deepEqual(await lit(name), [sentence], name);
          assert.deepEqual(await lit(name + '-quote'), [sentence], name);
          assert.deepEqual(await lit(name + '-ink'), [noteTail], name);
          const styles = await line.evaluate((node, name) => ['', '-quote', '-ink'].map(suffix => {
            const style = getComputedStyle(node, '::highlight(' + name + suffix + ')');
            return [style.textDecorationLine, style.color];
          }), name);
          assert.deepEqual(styles.map(([decoration]) => decoration), ['none', 'none', 'none'], name);
          assert.equal(styles[1][1], styles[2][1], name + ' keeps both sentences in the same ink');
          await crop(name, geometry);
          return geometry;
        };
        const quoteFirst = async (field = page.locator('#reader[open] #writing-body')) => {
          await page.keyboard.press('Enter');
          await field.waitFor();
          assert.equal((await field.inputValue()).trimEnd(), '> ' + sentence, 'Return quotes only the hovered sentence');
          // Let the cleared draft reach the fixture before navigating away.
          const cleared = page.waitForResponse(response => {
            if (!response.url().endsWith('/api/command')) return false;
            const command = response.request().postDataJSON();
            return command.kind === 'draft.save' && command.args.body === '';
          });
          const [response] = await Promise.all([cleared, field.fill('')]);
          assert.equal((await response.json()).status, 'committed');
        };
        const first = preview.locator('.md-p').first(), second = preview.locator('.md-p').nth(1);
        const firstGeometry = await tail(first);
        assert.deepEqual(await lit('lit-passage'), [short], `${key} feed whitespace`);
        const feedImage = await screenshot('feed');
        band(feedImage, firstGeometry);
        paddedEdge(feedImage, firstGeometry);
        await crop('feed', firstGeometry);
        const wrap = await positions(second);
        assert.ok(wrap.lines.length >= 2);
        const gap = (firstGeometry.lines[0].bottom + wrap.lines[0].top) / 2;
        await page.mouse.move(firstGeometry.edge - 5, gap);
        assert.deepEqual(await lit('lit-passage'), [short], 'a paragraph gap keeps the existing light');
        const gapImage = await screenshot('paragraph-gap');
        assert.notDeepEqual(pixel(gapImage, firstGeometry.edge - 5, gap), field, 'the gap receives no paint');
        await page.keyboard.down('Shift');
        await tail(second, -1);
        await page.keyboard.up('Shift');
        assert.deepEqual(await lit('lit-passage'), [short + wrapped], 'Shift includes both passages in source order');
        const wrappedGeometry = await tail(second, -1);
        await page.mouse.move(wrappedGeometry.edge - 10, midpoint(wrappedGeometry.lines.at(-1)));
        assert.deepEqual(await lit('lit-passage'), [wrapped]);
        const wrappedImage = await screenshot('wrapped');
        band(wrappedImage, wrappedGeometry);
        paddedEdge(wrappedImage, wrappedGeometry);
        await page.setViewportSize({ width: 850, height: 900 });
        const resized = await positions(second);
        assert.notEqual(resized.edge - resized.left, wrap.edge - wrap.left, 'the browser reflowed the passage');
        assert.deepEqual(await lit('lit-passage'), [wrapped], 'resize keeps the lit passage');
        band(await screenshot('resized'), resized);
        await page.setViewportSize({ width: 1280, height: 900 });

        const list = preview.locator('.md-item').first();
        await list.hover({ position: { x: (await list.boundingBox()).width - 5, y: 10 } });
        assert.ok(await list.evaluate(row => row.classList.contains('light-list-item')), 'the whole list row still lights');
        const tableRow = preview.locator('.md-table tbody tr').first();
        await tableRow.locator('td').last().hover();
        assert.ok(await tableRow.evaluate(row => row.classList.contains('light-table-row')), 'the whole table row still lights');
        const quote = preview.locator('.md-quote .md-p');
        const quoteGeometry = await tail(quote);
        assert.deepEqual(await lit('lit-passage'), ['Keep the path clear.']);
        band(await screenshot('quote'), quoteGeometry);

        await sharedRow(preview.locator('.md-p').filter({ hasText: sentence }), 'lit-passage');
        await quoteFirst();
        const source = page.locator('#reader[open] #source-body');
        await source.waitFor();
        const readerLine = source.locator(':scope > [data-start]').filter({ hasText: short });
        const readerGeometry = await tail(readerLine);
        assert.deepEqual(await lit('reader-lit-passage'), [short], 'Reader whitespace');
        band(await screenshot('reader'), readerGeometry);
        const rule = source.locator('.md-rule');
        await rule.hover();
        assert.ok(await rule.evaluate(node => node.classList.contains('hover-quote')), 'Reader still lights a non-prose passage');
        assert.deepEqual(await lit('reader-lit-passage'), [], 'the old prose quote is cleared at the rule');
        await sharedRow(source.locator(':scope > [data-start]').filter({ hasText: sentence }), 'reader-lit-passage');
        await quoteFirst();
        await page.locator('#reader-close').click();

        await card.locator('.message-author').hover();
        await card.getByRole('button', { name: 'Pop out message', exact: true }).click();
        const window = page.locator(`[data-window-message="${cardId}"]`);
        const windowGeometry = await tail(window.locator('.message-preview .md-p').first());
        assert.deepEqual(await lit('lit-passage'), [short], 'message window whitespace');
        band(await screenshot('window'), windowGeometry);
        await window.locator('.message-window-close').click();

        await cover.locator('.cover-deep-toggle').click();
        const stands = cover.locator('.cover-stands');
        await stands.scrollIntoViewIfNeeded();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const coverGeometry = await tail(stands);
        assert.deepEqual(await lit('cover-lit-passage'), [noteTail], 'cover whitespace');
        const coverImage = await screenshot('cover');
        band(coverImage, coverGeometry);
        paddedEdge(coverImage, coverGeometry);
        await crop('cover', coverGeometry);
        const how = cover.locator('.cover-structured-section').filter({ has: page.getByText('How', { exact: true }) });
        if (!await how.evaluate(section => section.open)) await how.locator('summary').click();
        await stands.click(); // Return on a focused summary toggles the section.
        const slot = how.locator('.cover-slot-box').first();
        await slot.locator('.cover-slot-label').hover();
        assert.equal(await slot.evaluate(row => row.classList.contains('cover-light-row')), true);
        assert.equal(await slot.getByRole('link', { name: 'Read the plan' }).evaluate(link =>
          getComputedStyle(link).color), await slot.evaluate(row => getComputedStyle(row).color),
        'a link on a lit cover row uses the row ink');
        await sharedRow(stands, 'cover-lit-passage');
        await quoteFirst(page.locator(`#reply-${coverId}-writing-body`));

        for (const specimen of scheme === 'dark' ? designs : designs.slice(0, 1)) {
          const { family, topic: designTopic, id, layer, ink, ground } = specimen;
          const rgb = color => color.slice(1).match(/../g).map(channel => parseInt(channel, 16));
          await open(origin + '/?topic=' + designTopic + '&message=' + id);
          const designedWords = page.locator('#reader[open] #source-body .designed-card [data-designed-words]');
          const designedLine = designedWords.locator('.md-p');
          const parent = layer && page.locator('#reader[open] #source-body').locator(layer);
          let backing = null;
          if (parent) {
            await parent.waitFor();
            await page.waitForFunction(layer => {
              const box = document.querySelector('#reader[open] #source-body ' + layer);
              return box && getComputedStyle(box).backgroundImage.includes('gradient');
            }, layer);
            backing = await parent.evaluate(node => getComputedStyle(node).backgroundImage);
          }
          await page.evaluate(() => document.fonts.ready);
          const designGeometry = await tail(designedLine);
          assert.deepEqual(await lit('reader-designed-passage'), [family === 'broadsheet' ? noteTail : short],
            family + ' whitespace takes the last sentence');
          if (parent) assert.equal(await parent.evaluate(node => getComputedStyle(node).backgroundImage), backing,
            family + ' keeps its authored gradient while a passage lights');
          const designImage = await screenshot(family + '-designed-reader');
          assert.deepEqual(pixel(designImage, designGeometry.edge - 5, midpoint(designGeometry.lines[0])),
            rgb(ink), family + ' uses the selected design ink for the painted band');
          assert.equal(await designedLine.evaluate(node =>
            getComputedStyle(node, '::highlight(reader-designed-passage)').color),
          'rgb(' + rgb(ground).join(', ') + ')', family + ' uses the paper colour for the glyphs');
          const designGlyph = designGeometry.lines[0], background = rgb(ink);
          let legible = false;
          for (let y = Math.ceil(designGlyph.top + 2); y < Math.floor(designGlyph.bottom - 2) && !legible; y++) {
            for (let x = Math.ceil(designGlyph.left + 1); x < Math.floor(designGlyph.right - 1) && !legible; x++) {
              legible = pixel(designImage, x, y).every((channel, i) => Math.abs(channel - background[i]) > 95);
            }
          }
          assert.ok(legible, family + ' has visible letters on the painted band');
          if (family === 'broadsheet') {
            const cell = designedWords.locator('.md-table tbody td').first();
            await cell.hover();
            assert.equal(await cell.evaluate(td => td.closest('tr').classList.contains('light-table-row')), true);
            const table = await cell.locator('.md-cell').evaluate(words => ({
              ink: getComputedStyle(words).color,
              fill: getComputedStyle(words.closest('td')).backgroundColor,
              backing: getComputedStyle(words).backgroundColor,
            }));
            assert.deepEqual(table, { ink: 'rgb(' + rgb(ground).join(', ') + ')',
              fill: 'rgb(' + rgb(ink).join(', ') + ')', backing: 'rgba(0, 0, 0, 0)' },
            'whole table rows keep the designed paper colour for the ink');
            await sharedRow(designedLine, 'reader-designed-passage');
            await quoteFirst();
          }
        }

        await open(origin + '/?cards=fixture-notebook&view=cards');
        const notebook = page.locator('.deck-card.notebook-reading-words .deck-words').filter({ hasText: sentence });
        const noteLine = notebook.locator('.md-p');
        const noteGeometry = await sharedRow(noteLine, 'notebook-lit-passage');
        await tail(noteLine);
        assert.deepEqual(await lit('notebook-lit-passage'), [noteTail], 'space at the end of the line selects its last sentence');
        assert.deepEqual(await lit('notebook-lit-passage-ink'), [sentence], 'the first sentence keeps legible ink');
        const glyphBoxes = await page.evaluate(() => ['notebook-lit-passage', 'notebook-lit-passage-ink'].map(name => {
          const rect = [...CSS.highlights.get(name)][0].getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
        }));
        const notebookImage = await screenshot('notebook');
        // Chromium dithers Paper's mixed Notebook color by one level per channel.
        const noteField = pixel(notebookImage, noteGeometry.edge - 5, midpoint(noteGeometry.lines[0]));
        paddedEdge(notebookImage, noteGeometry, noteField, look === 'paper' ? 1 : 0);
        for (const box of glyphBoxes) {
          let visible = false;
          for (let y = Math.ceil(box.top + 2); y < Math.floor(box.bottom - 2) && !visible; y++) {
            const background = pixel(notebookImage, noteGeometry.edge - 5, y);
            for (let x = Math.ceil(box.left + 1); x < Math.floor(box.right - 1) && !visible; x++) {
              visible = pixel(notebookImage, x, y).every((channel, i) => Math.abs(channel - background[i]) > 95);
            }
          }
          assert.ok(visible, 'the quoted and adjacent words both have readable ink in the screenshot');
        }
        await page.evaluate(() => { document.documentElement.dataset.pointerLight = 'off'; });
        await tail(noteLine);
        assert.deepEqual(await lit('notebook-lit-passage'), [], 'Light off clears the row');
        assert.equal(await page.locator('[data-pointer-light-ink]').count(), 0, 'Light off releases the styled text');
        await page.evaluate(() => { delete document.documentElement.dataset.pointerLight; });
        await sharedRow(noteLine, 'notebook-lit-passage');
        await quoteFirst();
        assert.deepEqual(faults, []);
        console.log('PASS', key);
      } catch (error) {
        await page?.screenshot({ path: join(output, `${key}-failure.png`) }).catch(() => {});
        throw error;
      } finally {
        await context.close();
      }
    }
    const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      const page = await touch.newPage();
      page.setDefaultTimeout(6000);
      await page.addInitScript(() => {
        window.lightPresses = [];
        document.addEventListener('pointerdown', event => window.lightPresses.push([event.pointerType, event.isTrusted]), true);
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const preview = page.locator(`#messages .message-card[data-id="${cardId}"] > .message-preview .md-p`).first();
      await preview.tap();
      assert.deepEqual(await page.evaluate(() => window.lightPresses), [['touch', true]]);
      assert.equal(await page.evaluate(() => [...CSS.highlights.values()].reduce((sum, highlight) => sum + highlight.size, 0)), 0,
        'a native tap does not paint Pointer Light');
    } finally { await touch.close(); }
    if (engine === 'chromium') {
      const fallback = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
      try {
        await fallback.addInitScript(() => Object.defineProperty(CSS, 'highlights', { value: undefined }));
        const page = await fallback.newPage();
        await page.goto(origin + '/?topic=' + topic + '&message=' + cardId);
        const first = page.locator('#reader[open] #source-body > [data-start]').filter({ hasText: short });
        await first.hover();
        const colors = await first.evaluate(node => {
          const style = getComputedStyle(node);
          return { ink: style.color, fill: style.backgroundColor, lineField: node.parentElement.classList.contains('reader-line-field') };
        });
        assert.deepEqual(colors, { ink: 'rgb(255, 255, 255)', fill: 'rgb(0, 0, 0)', lineField: false });
      } finally { await fallback.close(); }
    }
    await browser.close();
    browser = null;
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
assert.equal(errors(), '');
