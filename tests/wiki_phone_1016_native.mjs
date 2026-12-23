// node tests/wiki_phone_1016_native.mjs OUTPUT [webkit|chromium] [width] [look]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'webkit', widthFilter, lookFilter] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const build = pencilBuild(['wiki-page-frame.css', 'wiki-new-page.css', 'wiki-new-wiki.css']);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  engine, cases: [], errors: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--wiki-frame-fixture', '--wiki-keeper-fixture', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const observations = [
  'Milo watches the boats from the pier while the crew unloads the morning catch.',
  'On windy days he waits beneath the blue bench beside the harbor office.',
];
let browser;

async function checkPhone(origin, seed, width, look) {
  const key = [engine, width, look].join('-');
  const height = { 320: 568, 375: 667, 390: 844 }[width];
  const result = { key, taps: 0, targets: [], proseTaps: [], failures: [] };
  report.cases.push(result);
  const page = await browser.newPage({ viewport: { width, height }, isMobile: true, hasTouch: true,
    colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push([key, error.message]));
  const views = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/view') views.push(request.postDataJSON().name);
  });
  const check = (value, message) => { if (!value) result.failures.push(message); };
  const frame = page.locator('.wiki-page-frame');
  const toggle = frame.locator('.wiki-contents-toggle');
  const tell = frame.locator('.wiki-page-actions .wiki-tell');
  const snapshot = async name => page.screenshot({ path: join(output, key + '-' + name + '.png') });
  const tap = async target => { await target.tap(); result.taps++; };
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  // Test actual reachable areas. A large box can still sit behind a sticky
  // footer. Radio labels, including their captions, are the native hit area.
  async function targets(root, step) {
    const sizes = await root.evaluate(async root => {
      const found = [];
      for (const node of root.querySelectorAll('button, [role=button], [role=tab], a[href], select, summary, ' +
        'input:not([type=file],[type=radio]), textarea:not([aria-hidden=true]), label:has(input[type=radio])')) {
        if (!node.getClientRects().length || getComputedStyle(node).visibility !== 'visible') continue;
        node.scrollIntoView({ block: 'center', behavior: 'instant' });
        await new Promise(requestAnimationFrame);
        // An inline link or sentence can end partway through a line. Its
        // bounding rectangle includes words belonging to adjacent actions.
        const inline = getComputedStyle(node).display === 'inline';
        const boxes = Array.from(node.getClientRects()).filter(rect => rect.width && rect.height);
        const { x, y, width, height } = boxes.reduce((a, b) => a.width > b.width ? a : b);
        const reachable = inline
          ? boxes.every(rect => node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)))
          : [-21, 0, 21].every(offset =>
            node.contains(document.elementFromPoint(x + width / 2, y + height / 2 + offset)));
        const name = node.getAttribute('aria-label') || node.innerText?.trim() || node.className || node.tagName;
        const prose = inline && node.matches('.wiki-prose-paragraph .wiki-prose-sentence[role=button]');
        found.push({ name: name.slice(0, 50), x, y, width, height, reachable, prose });
      }
      return found;
    });
    assert.ok(sizes.length, step);
    for (const box of sizes) {
      if (!box.prose) check(box.width >= 44 && box.height >= 44, step + ' small ' + box.name + ' ' + box.width + '×' + box.height);
      check(box.x >= -1 && box.x + box.width <= width + 1 && box.reachable, step + ' covered ' + box.name);
    }
    result.targets.push({ step, sizes });
    check(await page.evaluate(() => document.scrollingElement.scrollWidth <= innerWidth), step + ' page overflow');
  }
  async function creation(trigger, selector, name) {
    const sheet = page.locator(selector + '[open]');
    for (let attempt = 0; attempt < 2; attempt++) {
      await tap(trigger);
      await sheet.waitFor();
      const box = await sheet.boundingBox();
      check(box.x === 0 && box.y === 0 && box.width === width && box.height === height, name + ' full screen');
      if (!attempt) {
        await snapshot(name);
        await targets(sheet, name);
        if (name === 'new-page') {
          check(await sheet.locator('.wiki-new-access a').evaluate(link => getComputedStyle(link).display === 'inline'),
            'settings link stays in the visibility sentence');
        }
        await snapshot(name + '-end');
      }
      await tap(button(sheet, 'Cancel'));
      await sheet.waitFor({ state: 'hidden' });
    }
  }
  async function openPage(name) {
    await tap(toggle);
    const row = frame.locator('.wiki-contents-row').filter({ has: page.getByText(name, { exact: true }) });
    await tap(row);
    await frame.getByRole('heading', { name, exact: true }).waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await frame.locator('.wiki-contents-list').isVisible(), false);
  }
  try {
    await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.deepEqual(views.filter(name => name.startsWith('knowledge_')), []);
    report.served ??= await verifyPencilBuild(page, build);
    await tap(page.getByRole('tab', { name: /^Knowledge/ }));
    const wiki = button(page, 'Harbor Field Guide Learns');
    await wiki.waitFor();
    await creation(page.locator('.knowledge-new-wiki'), '.new-wiki', 'new-wiki');
    await tap(wiki);
    const overviewTell = frame.locator('.wiki-overview-tell');
    await overviewTell.waitFor();
    await frame.locator('.wiki-contents-list a').first().waitFor({ state: 'attached' });
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    const name = await frame.locator('.wiki-overview-header .wiki-page-title').boundingBox();
    check((await overviewTell.boundingBox()).y >= name.y + name.height, 'Tell below Wiki name');
    check(await toggle.locator('.wiki-contents-caret').isVisible(), 'Contents caret visible');
    check(await toggle.evaluate(node => node.scrollWidth <= node.clientWidth), 'Contents fits');
    await snapshot('wiki');
    await targets(frame.locator('.wiki-overview-header'), 'overview');
    await tap(toggle);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    await snapshot('contents');
    await targets(frame.locator('.wiki-contents'), 'contents');
    await tap(toggle);
    await creation(frame.locator('.wiki-contents-new'), '.wiki-new-page', 'new-page');
    for (const title of ['Milo', seed.project_name]) {
      await openPage(title);
      const heading = frame.locator('.wiki-page-header .wiki-page-title');
      const box = await heading.boundingBox();
      await tell.waitFor();
      const action = await tell.boundingBox();
      check(action.y >= box.y + box.height, 'Tell below ' + title);
      check(await tell.evaluate(node => node.textContent.includes('Avery') && node.scrollWidth <= node.clientWidth),
        'Tell fits ' + title);
      await heading.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await snapshot(title === 'Milo' ? 'short' : 'wrapped');
      await targets(frame.locator('.wiki-page-header'), 'header');
      if (title === 'Milo') {
        const paragraph = frame.locator('.wiki-prose-paragraph').first();
        const facts = paragraph.locator('.wiki-prose-sentence[role=button]');
        await facts.nth(3).waitFor();
        await targets(paragraph, 'adjacent facts');
        check(await facts.evaluateAll(nodes => nodes.every(node => getComputedStyle(node).display === 'inline') &&
          nodes.some(node => node.getClientRects().length > 1)), 'long facts wrap in a running paragraph');
        await paragraph.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await snapshot('prose');
        // Measure the text itself. Padding on the inline span can cover a
        // neighbour's glyphs while the middle of every fragment still works.
        const card = page.locator('.wiki-fact-card-host[open]');
        for (const fact of await facts.all()) {
          const words = (await fact.textContent()).trim();
          const lines = await fact.evaluate(node => {
            const range = document.createRange();
            const text = node.firstChild;
            range.selectNodeContents(text);
            const boxes = Array.from(range.getClientRects());
            const word = text.data.indexOf('harbor');
            if (word >= 0) {
              range.setStart(text, word);
              range.setEnd(text, word + 'harbor'.length);
              boxes.push(range.getBoundingClientRect());
            }
            return boxes.map(rect => ({ x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height * .72) }));
          });
          assert.ok(lines.length, words);
          for (const { x, y } of lines) {
            await page.touchscreen.tap(x, y);
            result.taps++;
            const opened = await card.locator('.knowledge-card-words').textContent();
            result.proseTaps.push({ words, x, y, opened });
            check(opened === words, 'lower glyph at ' + x + ',' + y + ' opened ' + opened + ' instead of ' + words);
            await tap(button(card, 'Close'));
            await card.waitFor({ state: 'hidden' });
          }
        }
      }
    }
    const menu = page.getByRole('menu', { name: 'Page actions', exact: true });
    await tap(button(frame, 'Page actions'));
    await menu.waitFor();
    const scrolled = await page.evaluate(async () => {
      const root = document.scrollingElement;
      const before = scrollY;
      const down = root.scrollHeight - innerHeight - before > 40;
      window.scrollBy({ top: down ? 40 : -40, behavior: 'instant' });
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Math.abs(scrollY - before);
    });
    check(scrolled === 40 && await menu.isVisible(), 'page scroll keeps actions open');
    await targets(menu, 'actions');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await openPage(seed.name);
    const sentence = frame.getByRole('button', { name: /^Harbor health facts[.]?$/ });
    await sentence.waitFor();
    check((await tell.boundingBox()).height <= 60, 'long title does not repeat in full inside Tell');
    await targets(frame.locator('.wiki-page'), 'page');
    const card = page.locator('.wiki-fact-card-host[open]');
    for (let i = 0; i < 2; i++) {
      await tap(sentence);
      await card.getByText('Who reads', { exact: true }).waitFor();
      const sheet = await card.boundingBox();
      check(sheet.x >= 0 && sheet.x + sheet.width <= width && sheet.height <= height * .7 + 1 &&
        sheet.y + sheet.height <= height - 7 && sheet.y + sheet.height >= height - 40, 'bottom fact card');
      if (!i) {
        check(await card.evaluate(node => getComputedStyle(node).overscrollBehaviorY === 'contain'),
          'scrolling stops at the bottom of the fact sheet');
        await snapshot('fact');
        if (width === 320) {
          // Check the end before targets() can scroll any control into view.
          const background = await page.evaluate(() => scrollY);
          const last = button(card, 'Link into…');
          await card.evaluate(node => node.scrollBy({ top: node.clientHeight, behavior: 'instant' }));
          const bounds = await last.boundingBox();
          check(bounds.y >= sheet.y && bounds.y + bounds.height <= sheet.y + sheet.height,
            'last action fully inside the fact sheet');
          check(await page.evaluate(() => scrollY) === background, 'fact sheet scroll leaves page in place');
          await snapshot('fact-end');
          // A locator tap can scroll the button into view and mask clipping.
          await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
          result.taps++;
          const link = page.getByRole('dialog', { name: 'Link fact into an outcome' });
          await link.waitFor();
          await tap(button(link, 'Cancel'));
          await link.waitFor({ state: 'hidden' });
        }
        await targets(card, 'fact');
      }
      await tap(button(card, 'Close'));
      await card.waitFor({ state: 'hidden' });
    }
    await tap(frame.getByRole('tab', { name: 'About', exact: true }));
    await tap(button(frame, 'Fields'));
    const discuss = button(frame, 'Discuss Work');
    const reply = frame.getByRole('textbox', { name: 'Reply about Work…' });
    for (let i = 0; i < 2; i++) {
      await tap(discuss);
      await reply.waitFor();
      const row = await discuss.boundingBox();
      check((await reply.boundingBox()).y >= row.y + row.height, 'inline reply below its row');
      if (!i) {
        await reply.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await snapshot('thread');
        await targets(frame.locator('.wiki-page'), 'thread');
      }
      await tap(discuss);
      await reply.waitFor({ state: 'hidden' });
    }
  } catch (error) {
    await snapshot('failure');
    throw error;
  } finally {
    await page.close();
    console.log(key, result.taps, 'taps', result.failures);
  }
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  const seed = await control({ method: 'wiki_frame_setup', discussions: true, second_wiki: true, records_contents: true });
  const contents = await control({ method: 'agent_view', actor, name: 'knowledge_wiki_contents',
    args: { wiki_id: seed.wiki } });
  const milo = contents.items.find(item => item.name === 'Milo');
  for (const [index, words] of observations.entries()) {
    const placed = await control({ method: 'wiki_panels_neighbor', key: 'phone-prose-' + index,
      place: 'prose', page: milo.id, section: 'About', words });
    assert.equal(placed.status, 'committed');
  }
  await control({ method: 'wiki_keeper_setup' });
  const changed = await control({ method: 'wiki_keeper_change', wiki_id: seed.wiki, keeper_id: 'fixture-keeper-a' });
  assert.equal(changed.status, 'committed');
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of widthFilter ? [Number(widthFilter)] : [320, 375, 390]) {
    for (const look of lookFilter ? [lookFilter] : ['black', 'paper']) await checkPhone(origin, seed, width, look);
  }
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.cases.flatMap(c => c.failures), []);
  report.passed = true;
} finally {
  await browser?.close();
  await control({ method: 'stop' }).catch(() => fixture.stdin.end());
  await exit;
  if (errors()) process.stderr.write(errors());
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
}
