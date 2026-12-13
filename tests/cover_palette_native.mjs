import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', width = '1280', mode] = process.argv.slice(2);
const baseline = mode === '--baseline';
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py',
  '--freshness', '--live', '--agent-colors', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, width: Number(width), cases: [], recolors: [], mismatches: [], pageErrors: [] };
let browser;

const contrast = (a, b) => {
  const luminance = color => {
    const components = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/)?.slice(1).map(Number);
    assert.ok(components, color);
    return components.reduce((sum, channel, index) => {
      const linear = channel / 255;
      return sum + [0.2126, 0.7152, 0.0722][index] *
        (linear <= 0.04045 ? linear / 12.92 : ((linear + 0.055) / 1.055) ** 2.4);
    }, 0);
  };
  const colors = [luminance(a), luminance(b)].sort((a, b) => b - a);
  return (colors[0] + 0.05) / (colors[1] + 0.05);
};

try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const topic = 'cover-palette-sample';
  const author = 'aim-lead';
  const sentence = 'These quiet words show the passage color.';
  const listItem = 'Put the trays by the gate.';
  // Phone tables with five columns use the live scrollable table layout.
  // Keep the desktop fixture's two-column layout for the original guard.
  const columns = Number(width) < 761 ? 5 : 2;
  const tableWords = columns === 5
    ? '| Work | Plan | Who | At | Done |\n| --- | --- | --- | --- | --- |\n| Seed | Gate | Lee | 6 | No |'
    : '| Work | Plan |\n| --- | --- |\n| Seeds | Six trays by Friday |';
  const words = sentence + '\n\n- ' + listItem + '\n\n' + tableWords;
  const how = '| Slot | Work |\n| --- | --- |\n| Now | Check the tray label |\n| Next | File the register |';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Cover palette fixture' }] });
  const committed = async envelope => {
    const receipt = await control(envelope);
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const seed = async (name, sender) => {
    const post = (key, from, body, extra) => committed({ method: 'agent_message', topic_id: topic, source: 'topic',
      operation_id: 'palette-' + name + '-' + key, sender: from, body, read: true, join: true, ...extra });
    const root = (await post('root', sender, words, { divergence_reason: 'Create the sample dossier.' })).message_id;
    await post('reply', agent, 'A reply to keep the dossier open.', { reply_to: root, reply_without_quote: 'Fixture reply.' });
    await committed({ method: 'stack_act', kind: 'stack.cover', sender, message_id: root,
      operation_id: 'palette-' + name + '-cover', args: { nature: 'Tracking', stands: words, sections: { how } } });
    return root;
  };
  const colored = await seed('agent', author);
  const neutral = await seed('neutral', 'fixture-other-person');
  const own = await seed('own', actor);

  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME, headless: true } : { headless: true });
  report.browserVersion = browser.version();
  for (const scheme of ['dark', 'light']) {
    const context = await browser.newContext({ viewport: { width: Number(width), height: 1100 }, colorScheme: scheme, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => report.pageErrors.push(error.message));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const stack = id => page.locator(`#messages .reply-stack[data-stack="${id}"]`);
      const cover = id => stack(id).locator('.dossier-cover').first();
      const message = id => stack(id).locator(`.message-card[data-id="${id}"] .message-preview`);
      await cover(colored).waitFor();
      await cover(neutral).waitFor();
      await cover(own).waitFor();
      assert.notEqual(await stack(neutral).getAttribute('data-color'), 'agent');
      const recolor = async hue => {
        const before = await cover(colored).elementHandle();
        const folderFill = () => stack(colored).evaluate(node => getComputedStyle(node).backgroundColor);
        const originalFill = await folderFill();
        try {
          const participant = page.locator(`#participants [data-topic-agent="${author}"]`);
          await participant.click({ button: 'right' });
          await page.locator(`.color-picker [aria-label="${hue}"]`).click();
          await stack(colored).and(page.locator('.agent-' + hue)).waitFor();
          assert.equal(await cover(colored).evaluate((cover, previous) => cover === previous, before), true,
            'The existing cover repaints in place after recoloring');
          const changedFill = await folderFill();
          assert.notEqual(changedFill, originalFill, 'The open dossier folder takes the newly selected color');
          report.recolors.push({ scheme, hue, originalFill, changedFill });
        } finally {
          await before.dispose();
        }
      };
      if (!(await stack(colored).and(page.locator('.agent-blue')).count())) await recolor('blue');
      const look = (look, agentColors, lightColour, pointerLight = '') =>
        page.evaluate(choices => {
          for (const [name, value] of Object.entries(choices)) {
            if (value) document.documentElement.dataset[name] = value;
            else delete document.documentElement.dataset[name];
          }
        }, { look, agentColors, lightColour, pointerLight });
      const place = async target => {
        await target.scrollIntoViewIfNeeded();
        // The readers clear Light on scroll. Let that event finish before aiming.
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      };
      const prose = async (surface, name, selector = '.md-p', text = sentence) => {
        const paragraph = surface.locator(selector).first();
        await place(paragraph);
        const pointAt = part => paragraph.evaluate((node, part) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const { x, y, width, height } = range.getBoundingClientRect();
          return { x: x + width * part, y: y + height / 2 };
        }, part);
        for (const part of [0.25, 0.45, 0.65]) {
          const point = await pointAt(part);
          await page.mouse.move(point.x, point.y);
          const painted = await paragraph.evaluate((node, { name, sentence }) => {
            const ranges = [...(CSS.highlights.get(name) ?? [])];
            if (!ranges.some(range => range.intersectsNode(node) && range.toString().endsWith(sentence))) return null;
            const style = getComputedStyle(node, '::highlight(' + name + ')');
            const host = node.closest('.dossier-cover, .message-card');
            const boxes = [host, node, ...node.querySelectorAll('*')];
            for (let parent = node.parentElement; parent && parent !== host; parent = parent.parentElement) boxes.push(parent);
            const images = boxes.map(box => getComputedStyle(box).backgroundImage).join(';');
            const field = images.match(/linear-gradient\(((?:rgba?|color)\([^)]*\))/)?.[1] ?? style.backgroundColor;
            return { field, words: style.color };
          }, { name, sentence: text });
          if (painted) return painted;
        }
        report.hoverProbe = await paragraph.evaluate((node, { name, point }) => {
          const position = document.caretPositionFromPoint?.(point.x, point.y);
          const range = document.caretRangeFromPoint?.(point.x, point.y);
          return {
            name, point, target: document.elementFromPoint(point.x, point.y)?.outerHTML.slice(0, 400),
            ranges: [...(CSS.highlights.get(name) ?? [])].map(range => range.toString()),
            selection: getSelection().toString(), scroll: scrollY, text: node.textContent,
            caretNode: position?.offsetNode.nodeName ?? range?.startContainer.nodeName,
            caretOffset: position?.offset ?? range?.startOffset,
          };
        }, { name, point: await pointAt(0.65) });
        await page.screenshot({ path: join(output, 'hover-failure.png') });
        assert.fail(`Native pointer did not light ${name}`);
      };
      const row = surface => surface.locator('tbody > tr').first();
      const table = async surface => {
        const line = row(surface);
        const cells = line.locator('td');
        assert.equal(await cells.count(), columns);
        const last = cells.last();
        await place(last);
        const before = await line.boundingBox();
        // The palette probe starts with no keyboard control owning Return.
        await page.evaluate(() => document.activeElement?.blur());
        await last.hover({ position: { x: 4, y: 7 } });
        await line.and(page.locator('.light-table-row')).waitFor();
        const after = await line.boundingBox();
        assert.deepEqual(after, before, 'Lighting leaves the row geometry unchanged');
        return line.evaluate((row, geometry) => {
          const { left, right } = row.getBoundingClientRect();
          const cells = [...row.cells];
          const paint = cells.map(cell => {
            const { color, backgroundColor, borderRightColor } = getComputedStyle(cell);
            return { field: backgroundColor, words: color, edge: borderRightColor };
          });
          const bounds = cells.map(cell => {
            const rect = cell.getBoundingClientRect();
            return [rect.left, rect.right];
          });
          const fullWidth = bounds.every(([start], index) =>
            Math.abs(start - (index ? bounds[index - 1][1] : left)) <= 1)
            && Math.abs(bounds.at(-1)[1] - right) <= 1;
          return { paint, geometry, edges: { row: [left, right], cells: bounds }, fullWidth };
        }, [before.height, after.height]);
      };
      const neutralFill = 'rgb(26, 29, 30)';
      const check = async (id, variant, neutralCover) => {
        const coverWords = await prose(cover(id), 'cover-lit-passage');
        const messageWords = id === own ? null : await prose(message(id), 'lit-passage');
        const coverRow = await table(cover(id));
        const messageRow = id === own ? null : await table(message(id));
        const measured = { scheme, variant, coverWords, messageWords, coverRow, messageRow, neutralCover };
        if (neutralCover) {
          const how = cover(id).locator('details.cover-structured-section').filter({
            has: page.locator('[data-cover-quote-part="section.how"]'),
          });
          const heading = how.locator('summary');
          if (!await how.evaluate(section => section.open)) await heading.click();
          await heading.focus();
          const slot = how.locator('.cover-slot-box').first();
          const label = slot.locator('.cover-slot-label');
          await place(label);
          await label.hover();
          await slot.and(page.locator('.cover-light-row')).waitFor();
          measured.how = await slot.evaluate(row => {
            const style = getComputedStyle(row);
            return { field: style.backgroundColor, ring: style.outlineColor, width: style.outlineWidth };
          });
          measured.list = await prose(cover(id), 'cover-lit-passage', '.md-item-words', listItem);
        }
        report.cases.push(measured);
        const ratio = contrast(coverWords.field, coverWords.words);
        assert.ok(ratio >= 4.5, `Cover contrast ${ratio} for ${scheme} ${variant}`);
        assert.ok(coverRow.fullWidth, 'Light spans the full cover table row');
        if (messageRow) {
          assert.ok(messageRow.fullWidth, 'Light spans the full message table row');
          assert.ok(messageRow.paint.every(cell => cell.field === messageWords.field && cell.edge === cell.field),
            'Every cell through the far edge uses the message passage fill');
        }
        assert.ok(coverRow.paint.every(cell => cell.edge === cell.field && contrast(cell.field, cell.words) >= 4.5));
        if (neutralCover && !baseline) {
          assert.equal(coverWords.field, neutralFill);
          if (messageWords) assert.notEqual(messageWords.field, neutralFill);
          assert.equal(measured.list.field, neutralFill);
          assert.ok(coverRow.paint.every(cell => cell.field === neutralFill));
          assert.equal(measured.how.field, neutralFill);
          assert.equal(measured.how.width, '1px');
          assert.equal(measured.how.ring, 'rgb(141, 152, 150)');
        } else if (!neutralCover && !baseline && (JSON.stringify(coverWords) !== JSON.stringify(messageWords) ||
            JSON.stringify(coverRow.paint) !== JSON.stringify(messageRow.paint))) report.mismatches.push(measured);
        return messageWords?.field;
      };

      let vividBlue;
      for (const choices of [['', '', ''], ['', 'vivid', 'darker'], ['', '', 'darker'],
        ['', 'vivid', 'lighter'], ['paper', 'vivid', 'darker'], ...(baseline ? [] : [['black', 'vivid', 'darker']])]) {
        await look(...choices);
        const variant = choices.map(choice => choice || 'default').join('-');
        const neutralCover = choices[1] === 'vivid' && choices[2] === 'darker';
        if (choices[0] === 'black') {
          const blackCover = await cover(colored).evaluate(node => {
            const style = getComputedStyle(node);
            return [style.backgroundColor, style.borderTopColor, style.getPropertyValue('--on-accent').trim()];
          });
          assert.deepEqual(blackCover, ['rgb(0, 0, 0)', 'rgb(42, 42, 42)', '#000']);
        }
        const blue = await check(colored, 'blue-' + variant, neutralCover);
        const plain = await check(neutral, 'neutral-' + variant, neutralCover);
        if (neutralCover) {
          await check(own, 'own-' + variant, true);
          if (!choices[0]) vividBlue = blue;
          if (blue === plain) report.mismatches.push({ scheme, variant, blue, neutral: plain });
        }
      }
      await look('', 'vivid', 'darker');
      await recolor('rose');
      const rose = await check(colored, 'recolored-rose', true);
      if (!vividBlue || rose === vividBlue) report.mismatches.push({ scheme, blue: vividBlue, rose });
      await row(message(colored)).screenshot({ path: join(output, `message-${scheme}-rose.png`) });
      await table(cover(colored));
      await row(cover(colored)).screenshot({ path: join(output, `cover-${scheme}-rose.png`) });
      const phone = Number(width) < 761;
      if (phone) await page.locator('#rail-open').click();
      await page.getByRole('button', { name: 'Light off', exact: true }).first().click();
      if (phone) await page.keyboard.press('Escape');
      await row(cover(colored)).locator('td').first().hover();
      assert.equal(await row(cover(colored)).and(page.locator('.light-table-row')).count(), 0);
      assert.deepEqual(await page.evaluate(() => [...(CSS.highlights.get('cover-lit-passage') ?? [])]), []);
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(report.pageErrors, []);
  assert.equal(report.mismatches.length, 0, 'Other passage settings still match the corresponding message');
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null }, errors());
  assert.equal(errors(), '');
}
