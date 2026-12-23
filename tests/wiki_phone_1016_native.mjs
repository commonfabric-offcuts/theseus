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
let browser;

async function checkPhone(origin, seed, width, look) {
  const key = [engine, width, look].join('-');
  const height = { 320: 568, 375: 667, 390: 844 }[width];
  const result = { key, taps: 0, targets: [], failures: [] };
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
        const { x, y, width, height } = node.getBoundingClientRect();
        const reach = Math.min(21, height / 2 - 1);
        const reachable = [-reach, 0, reach].every(offset =>
          node.contains(document.elementFromPoint(x + width / 2, y + height / 2 + offset)));
        const name = node.getAttribute('aria-label') || node.innerText?.trim() || node.className || node.tagName;
        found.push({ name: name.slice(0, 50), x, y, width, height, reachable });
      }
      return found;
    });
    assert.ok(sizes.length, step);
    for (const box of sizes) {
      check(box.width >= 44 && box.height >= 44, step + ' small ' + box.name + ' ' + box.width + '×' + box.height);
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
        const pair = frame.locator('.wiki-prose-sentence[role=button]');
        await pair.nth(1).waitFor();
        await targets(frame.locator('.wiki-section-prose'), 'adjacent facts');
        const first = await pair.first().boundingBox(), next = await pair.nth(1).boundingBox();
        check(first.y + first.height <= next.y || first.x + first.width <= next.x, 'distinct fact hit areas');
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
        await snapshot('fact');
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
  const { origin } = await control({ method: 'ready' });
  const seed = await control({ method: 'wiki_frame_setup', discussions: true, second_wiki: true, records_contents: true });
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
