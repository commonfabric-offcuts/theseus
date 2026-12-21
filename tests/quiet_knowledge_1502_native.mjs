// Run from each checkout with the same fixture. --before captures the old cards and row order.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-knowledge.mjs', 'topic-pins.mjs', 'outcome-knowledge.mjs',
  'team-page.css', 'stack-look.css', ...(before ? [] : ['pin-tile.mjs'])]);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser;

function bounds(home) {
  const find = selector => home.querySelector(selector);
  const rect = selector => find(selector).getBoundingClientRect();
  const css = selector => getComputedStyle(find(selector));
  const tiles = [...home.querySelectorAll('.topic-wiki-choice:not([hidden]),.knowledge-new-wiki:not([hidden])')];
  const labels = tiles.map(tile => tile.querySelector('.topic-wiki-label')).filter(Boolean);
  return {
    summary: find('.knowledge-summary').textContent,
    search: rect('.knowledge-search-field'), shelf: rect('.topic-wiki-grid'),
    shadow: css('.topic-wiki-grid').boxShadow, facts: rect('.knowledge-all-facts'),
    materials: rect('.knowledge-materials'), tags: find('#outcome-knowledge-tags') && rect('#outcome-knowledge-tags'),
    widths: tiles.map(tile => tile.getBoundingClientRect().width),
    height: Math.min(...tiles.map(tile => tile.getBoundingClientRect().height)),
    lines: Math.max(...labels.map(label => label.getBoundingClientRect().height / parseFloat(getComputedStyle(label).lineHeight))),
    borders: ['.knowledge-home-head', '.knowledge-search-field', '.topic-wiki-choice', '.knowledge-new-wiki',
      '.knowledge-all-facts', ...(find('.outcome-tag') ? ['.outcome-tag'] : [])].map(sel => css(sel).borderTopWidth),
    overflow: document.documentElement.scrollWidth - innerWidth,
  };
}

// Request a short real page so the first page fits even before More is used.
async function checkCursor(origin, topic, outcome) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const view = outcome ? 'outcome_knowledge_wikis' : 'knowledge_wikis';
  const count = outcome ? 4 : 3;
  try {
    await page.route('**/api/view', route => {
      const request = route.request().postDataJSON();
      if (request?.name !== view) return route.continue();
      return route.continue({ postData: JSON.stringify({ ...request, args: { ...request.args, limit: count - 1 } }) });
    });
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    const shelf = page.getByRole('navigation', { name: 'Wikis' });
    const more = shelf.getByRole('button', { name: 'More wikis' });
    const visible = shelf.locator('.topic-wiki-choice:visible');
    await more.waitFor();
    assert.equal(await visible.count(), count - 1);
    await more.press('Enter');
    await visible.nth(count - 1).waitFor();
    assert.equal(await more.isVisible(), false);
    assert.ok(await visible.last().evaluate(el => el === document.activeElement));
    console.log(engine, view, 'last page visible and focused in one press');
  } finally { await page.close(); }
}

async function checkShelf(origin, size) {
  const topic = 'quiet-shelf-' + size;
  const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Shelf ' + size }] });
  assert.equal(created.status, 'committed');
  const names = Array.from({ length: size }, (_, i) => i ? 'Book ' + i : 'A'.repeat(300));
  await control({ method: 'item_757', action: 'knowledge_shelf_setup', topic, names });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    let reads = 0;
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/view' &&
        request.postDataJSON().name === 'knowledge_wikis') reads++;
    });
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      const home = page.locator('.topic-knowledge-home');
      await home.locator('.knowledge-summary').filter({ hasText: ' · ' + size + (size === 1 ? ' wiki' : ' wikis') }).waitFor();
      const shelf = home.getByRole('navigation', { name: 'Wikis' });
      const add = shelf.getByRole('button', { name: 'New wiki', exact: true });
      const more = shelf.getByRole('button', { name: 'More wikis' });
      const visible = shelf.locator('.topic-wiki-choice:visible');
      await add.waitFor();
      if (size > 1) {
        await more.waitFor();
        const shown = await visible.count();
        assert.ok(shown > 0 && shown < size);
        const beforeReads = reads;
        await more.press('Enter');
        assert.equal(await visible.count(), size);
        assert.ok(await visible.nth(shown).evaluate(el => el === document.activeElement));
        assert.equal(reads, beforeReads);
      }
      assert.equal(await visible.count(), size);
      assert.equal(await more.isVisible(), false);
      if (size) {
        const long = shelf.getByRole('button', { name: names[0], exact: true });
        const label = long.locator('.topic-wiki-label');
        assert.ok(await label.evaluate(el => el.clientHeight <= 2 * parseFloat(getComputedStyle(el).lineHeight) + 1));
      }
      assert.ok(await home.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      await add.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'New wiki' });
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await dialog.waitFor({ state: 'hidden' });
      console.log(engine, width, size, 'wikis, New wiki opened and cancelled');
    } finally { await page.close(); }
  }
}

try {
  const { origin } = await control({ method: 'ready' });
  const seed = await control({ method: 'item_757', action: 'outcome_knowledge_setup' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) for (const outcome of [false, true]) {
    const key = [engine, width, look, outcome ? 'outcome' : 'topic'].join('-');
    const result = { key, errors: [], reads: [] };
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
    report.push(result);
    page.setDefaultTimeout(8500);
    page.on('pageerror', error => result.errors.push(error.message));
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/view')
        result.reads.push(request.postDataJSON().name);
    });
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?topic=' + (outcome ? seed.conversation : 't1'));
      await page.locator('body[data-ready=true]').waitFor();
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      const home = page.locator('.topic-knowledge-home');
      const shelf = home.getByRole('navigation', { name: 'Wikis' });
      const long = shelf.getByRole('button', { name: seed.wiki_name, exact: true });
      const add = shelf.getByRole('button', { name: /New wiki/ });
      const facts = home.getByRole('button', { name: /^All facts/ });
      const search = home.getByRole('searchbox', { name: 'Search facts and pages' });
      const tell = home.locator('.knowledge-tell');
      await long.waitFor();
      await add.waitFor();
      await facts.waitFor();
      await home.locator('.knowledge-summary').filter({ hasText: /facts · [34] wikis/ }).waitFor();
      if (outcome) {
        await home.locator('.outcome-tag').first().waitFor();
        await home.locator('.outcome-knowledge-page-row').first().waitFor();
      } else await tell.waitFor();
      result.assets = await verifyPencilBuild(page, build);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(output, key + '.png'), animations: 'disabled', fullPage: true });
      const layout = result.layout = await home.evaluate(bounds);
      assert.equal(layout.widths.length, outcome ? 5 : 4);
      if (before) {
        assert.ok(layout.facts.bottom <= layout.materials.top);
        assert.equal(layout.shadow, 'none');
      } else {
        assert.match(layout.summary, outcome ? /^3 facts · 4 wikis$/ : /^3 facts · 3 wikis$/);
        assert.ok(layout.search.bottom <= layout.shelf.top && layout.shelf.bottom <= layout.materials.top);
        assert.ok(layout.materials.bottom <= layout.facts.top + 1);
        if (outcome) assert.ok(layout.facts.bottom <= layout.tags.top && layout.tags.height > 0);
        assert.match(layout.shadow, /inset/);
        assert.ok(layout.borders.every(value => value === '0px'), JSON.stringify(layout.borders));
        assert.ok(layout.height >= 44 && Math.min(...layout.widths) >= 44 && layout.lines <= 2.1 && layout.overflow <= 0);
        assert.equal(await shelf.locator('.topic-wiki-book').count(), outcome ? 4 : 3);
        assert.equal(await long.locator('.topic-wiki-book').getAttribute('data-initials'), 'RH');
        assert.equal(await shelf.locator('.topic-wiki-book[data-learns]').count(), 1);
        assert.match(await shelf.locator('.topic-wiki-purpose').textContent(), /Learns/);
        assert.match(await long.locator('.topic-wiki-meta').textContent(), / · \d+ facts?/);
        assert.equal(await add.getAttribute('title'), 'New wiki');
        assert.equal(await add.locator('.topic-pin-title').textContent(), 'New wiki');
        if (phone) {
          assert.ok((await facts.boundingBox()).height >= 44);
          if (!outcome) assert.ok((await tell.boundingBox()).height >= 44);
        }
        await search.focus();
        assert.equal(await search.evaluate(el => getComputedStyle(el.parentElement).outlineStyle), 'solid');
        await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
        assert.equal(await shelf.evaluate(nav => nav.contains(document.activeElement)), true);
        for (let pass = 0; pass < 2; pass++) {
          if (phone) await facts.tap();
          else await facts.press('Enter');
          const back = home.getByRole('button', { name: '‹ Knowledge' });
          await back.waitFor();
          if (outcome) assert.equal(await home.locator('#outcome-knowledge-tags').isVisible(), false);
          await back.click();
          assert.ok(await facts.evaluate(el => el === document.activeElement));
        }
        if (phone) await long.tap();
        else await long.press('Enter');
        await page.locator('.wiki-page-frame').waitFor();
        await page.getByRole('button', { name: '‹ Wikis', exact: true }).click();
        await long.waitFor();
        assert.ok(await long.evaluate(el => el === document.activeElement));
      }
      assert.deepEqual(result.errors, []);
      console.log(key, layout.summary, layout.widths.length, 'tiles');
    } catch (error) {
      result.failure = String(error);
      await page.screenshot({ path: join(output, key + '-failure.png'), fullPage: true });
      console.error(key, (await page.locator('body').innerText()).slice(-550));
      throw error;
    } finally { await page.close(); }
  }
  if (!before) {
    await checkCursor(origin, 't1', false);
    await checkCursor(origin, seed.conversation, true);
    for (const size of [0, 1, 15]) await checkShelf(origin, size);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(output, 'summary.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
