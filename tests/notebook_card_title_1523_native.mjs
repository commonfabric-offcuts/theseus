// A card title and its first body line keep their geometry when the editor opens.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_BROWSER ?? 'chromium';
const type = process.env.AIM_TYPE ?? '';
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2], filter = new RegExp(process.env.AIM_FILTER ?? '');
await mkdir(out, {recursive: true});
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const {control, exit, errors} = fixtureControl(fixture);
const results = [];
let browser;
try {
  const facts = await control({method: 'ready'});
  browser = await browserType.launch(engine === 'chromium' ? {executablePath: process.env.AIM_CHROME} : {});
  const cases = [];
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) for (const kind of ['page', 'note']) for (const shape of ['leaf', 'parent']) {
    cases.push({width, look, kind, shape});
  }
  cases.push(
    {width: 1440, look: 'black', kind: 'page', shape: 'reply'},
    {width: 1024, look: 'black', kind: 'page', shape: 'wide-touch'},
    {width: 760, look: 'black', kind: 'page', shape: 'resize'},
  );
  for (const {width, look, kind, shape} of cases) {
    const key = [engine, width, look, kind, shape].join('-');
    if (!filter.test(key)) continue;
    let context, rest, edit, widened;
    try {
      const item = 'editor-title-' + key;
      const title = width === 390 ? 'Morning walk along the waterfront before breakfast' : 'Morning walk';
      const words = 'Bring **water** and comfortable shoes.';
      const child = shape === 'parent' ? '\n\n### Lunch\n\nBring lunch.' : '';
      const reply = shape === 'reply'
        ? '\n\n[Reply stack](' + facts.origin + '/?topic=' + facts.topic_id + '&message=' + facts.sources[0].id + ')'
        : '';
      const original = '## ' + title + '\n\n' + words + reply + child + '\n\n## Meeting point\n\nWait by the *east* gate.';
      const created = await control({...(kind === 'page' ? {method: 'outcome_reference'} : {method: 'agent_page', topic_id: 't1'}),
        item_id: item, operation_id: item, title: kind === 'page' ? 'Harbor walk' : 'Tide notes', body: original});
      assert.equal(created.status, 'committed', JSON.stringify(created));
      const read = () => control({method: 'agent_view', actor: facts.actor, name: 'memory_current', args: {item_id: item}});
      async function saved(expected) {
        for (let n = 0; n < 80; n++) {
          if ((await read()).body === expected) return;
          await delay(80);
        }
        assert.equal((await read()).body, expected);
      }

      context = await browser.newContext({viewport: {width, height: width === 390 ? 844 : 900},
        colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce',
        isMobile: width === 390, hasTouch: width === 390 || shape === 'wide-touch'});
      await context.addInitScript(({look, type}) => {
        localStorage.setItem('theseus-look', look);
        localStorage.setItem('theseus-type', type);
      }, {look, type});
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      const pending = new Set();
      page.on('request', request => {
        if (new URL(request.url()).pathname.startsWith('/api/')) pending.add(request);
      });
      for (const event of ['requestfinished', 'requestfailed']) page.on(event, request => pending.delete(request));

      const host = page.locator('#deck-page'), row = host.locator('.deck-card').first();
      const field = row.locator('.deck-editor');
      const open = async () => {
        const heading = row.locator('.deck-title');
        await (width === 390 ? heading.tap() : heading.click());
        await field.waitFor();
        assert.ok(await field.evaluate(el => el.isContentEditable));
      };
      const measure = () => row.evaluate((card, title) => {
        function text(word) {
          const nodes = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = nodes.nextNode())) {
            const index = node.data.indexOf(word);
            if (index < 0) continue;
            const range = document.createRange();
            range.setStart(node, index);
            range.setEnd(node, index + word.length);
            const rects = [...range.getClientRects()];
            if (!rects.length) continue;
            const {fontFamily, fontSize, fontWeight, lineHeight} = getComputedStyle(node.parentElement);
            const lines = new Set(rects.map(rect => rect.top)).size;
            return {font: [fontFamily, fontSize, fontWeight, lineHeight], lines,
              top: rects[0].top, bottom: rects.at(-1).bottom, left: rects[0].left};
          }
          throw Error('Could not measure ' + word);
        }
        const heading = text(title), body = text('Bring'), bounds = card.getBoundingClientRect();
        return {titleFont: heading.font, titleLines: heading.lines, titleTop: heading.top - bounds.top,
          titleLeft: heading.left - bounds.left, gap: body.top - heading.bottom, bodyFont: body.font};
      }, title);
      const shot = name => row.screenshot({path: out + '/' + key + '-' + name + '.png', animations: 'disabled'});

      await page.goto(facts.origin + '/?cards=' + item + '&view=cards');
      await page.locator('body[data-ready=true]').waitFor();
      await row.locator('.deck-title').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-type') ?? '', type);
      await page.evaluate(() => document.fonts.ready);
      if (shape === 'wide-touch') {
        assert.ok(await page.evaluate(() => matchMedia('(pointer: coarse)').matches));
      }
      if (reply) {
        await row.locator('.notebook-card-actions > a').waitFor({state: 'attached'});
        const height = await row.locator('.notebook-card-actions').evaluate(el => el.getBoundingClientRect().height);
        assert.ok(height >= 64, 'The resting actions wrap before editing');
      }
      rest = await measure();
      await shot('rest');
      await open();
      edit = await measure();
      await shot('editing');
      if (reply) assert.equal(await row.locator('.notebook-card-actions > a').count(), 0);
      assert.deepEqual(edit.titleFont, rest.titleFont, 'Title typography');
      assert.equal(edit.bodyFont[2], rest.bodyFont[2], 'The title weight stays on the title');
      assert.equal(edit.titleLines, rest.titleLines, 'Wrapped title lines');
      for (const metric of ['titleTop', 'titleLeft', 'gap']) {
        assert.ok(Math.abs(edit[metric] - rest[metric]) <= 1, metric + ' differs: ' + JSON.stringify({rest, edit}));
      }
      assert.equal(await field.evaluate(el => el.value), title + '\n' + words);
      assert.equal(await field.locator('strong').innerText(), 'water');

      if (shape === 'resize') {
        const initialWidth = await field.evaluate(el => {
          el.setSelectionRange(el.value.indexOf('\n'), el.value.indexOf('\n'));
          return el.getBoundingClientRect().width;
        });
        await page.setViewportSize({width: 761, height: 900});
        widened = await field.evaluate(el => ({
          width: el.getBoundingClientRect().width,
          caret: el.selectionStart,
          desktop: !matchMedia('(max-width: 760px)').matches,
        }));
        await shot('after-widening');
        assert.ok(widened.desktop);
        assert.ok(widened.width > initialWidth / 2, 'The editor keeps room for text after widening: ' + JSON.stringify({initialWidth, ...widened}));
        assert.equal(widened.caret, title.length);
      }

      const selectWalk = () => field.evaluate(el => {
        const start = el.value.indexOf('walk');
        el.setSelectionRange(start, start + 4);
      });
      const edited = original.replace('Morning walk', 'Morning hike');
      await selectWalk();
      await page.keyboard.insertText('hike');
      assert.equal(await field.evaluate(el => el.value), title.replace('walk', 'hike') + '\n' + words);
      const toolbar = row.locator('.notebook-editor-bar');
      await toolbar.getByRole('button', {name: 'Undo', exact: true}).click();
      assert.equal(await field.evaluate(el => el.value), title + '\n' + words);
      await toolbar.getByRole('button', {name: 'Redo', exact: true}).click();
      await saved(edited);
      await page.keyboard.press('Escape');
      await field.waitFor({state: 'hidden'});
      await saved(original);
      await open();
      await field.evaluate(el => el.setSelectionRange(0, el.value.indexOf('\n')));
      await page.keyboard.insertText('## ');
      const heading = field.locator('.deck-editor-title');
      assert.equal(await heading.textContent(), '## ');
      await page.keyboard.press('Backspace');
      assert.equal(await field.evaluate(el => el.value), '##\n' + words);
      await page.keyboard.press('Backspace');
      assert.equal(await field.evaluate(el => el.value), '#\n' + words);
      await page.keyboard.press('Escape');
      await field.waitFor({state: 'hidden'});
      await saved(original);
      await open();
      await selectWalk();
      await page.keyboard.insertText('hike');
      await toolbar.getByRole('button', {name: 'Done', exact: true}).click();
      await field.waitFor({state: 'hidden'});
      await saved(edited);
      for (let n = 0; pending.size && n < 60; n++) await delay(50);
      assert.equal(pending.size, 0, 'Notebook requests settled');
      results.push({key, passed: true, rest, edit, widened});
      console.log('PASS', key);
    } catch (error) {
      results.push({key, error: String(error.stack), passed: false, rest, edit, widened});
      console.log('FAIL', key, error.message);
    } finally {
      await context?.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(out + '/results.json', JSON.stringify({engine, type: type || 'system', errors: errors(), results}, null, 2));
}
assert.ok(results.length && results.every(row => row.passed), 'The selected browser cases passed');
