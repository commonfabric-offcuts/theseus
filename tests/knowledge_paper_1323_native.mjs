import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const rows = { notebook: 'a.row', images: 'a.thumb', previews: 'a.outcome-link' };
const readings = {};
const issues = [];

function luminance(color) {
  assert.match(color, /^rgb\(\d+, \d+, \d+\)$/, 'expected opaque text and surface');
  const [r, g, b] = color.match(/\d+/g).map(value => {
    const n = Number(value) / 255;
    return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}

const paper = 'rgb(247, 244, 238)', panel = 'rgb(255, 253, 248)', line = 'rgb(214, 208, 196)';
const current = 'rgb(233, 227, 213)';

async function inspect(browser, origin, conversation, look, colorScheme, phone = false) {
  const hover = colorScheme === 'light' ? 'rgb(235, 235, 231)' : 'rgb(236, 231, 220)';
  const name = [look || 'bookends', colorScheme, phone ? 'phone' : 'desktop'].join('-');
  const report = readings[name] = {};
  const context = await browser.newContext({ colorScheme, reducedMotion: 'reduce', deviceScaleFactor: 2,
    hasTouch: phone, isMobile: phone, viewport: { width: phone ? 390 : look === 'black' ? 1280 : 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => issues.push(name + ' ' + error.message));
  await page.route('https://example.invalid/**', route => route.abort());
  await page.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
  const shelf = page.locator('.knowledge-resources');
  const links = shelf.locator('[data-key=previews]');
  const form = links.locator('.link-form');
  const menu = page.getByRole('menu');
  const photo = (locator, state) => locator.screenshot({ path: join(output, name + '-' + state + '.png') });
  // Older WebKit can move focus after Shift+Arrow without matching :focus-visible.
  // Selection alone must never force the keyboard ring onto a mouse click.
  async function checkRing(key, row, input) {
    const { visible, outline, teal } = await row.evaluate(el => {
      const style = getComputedStyle(el);
      return { visible: el.matches(':focus-visible'), outline: style.outlineStyle !== 'none',
        teal: style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2 &&
          style.outlineColor === 'rgb(35, 105, 94)' };
    });
    const wantsRing = input === 'keyboard' && (visible || engine === 'chromium');
    if (wantsRing ? !teal : outline) issues.push(name + ' ' + key + ' unexpected ' + input + ' focus ring');
    console.log(name, key, input, { visible, outline, teal });
  }
  let rootPanel;
  async function open(topic) {
    if (page.url() !== 'about:blank') await page.waitForLoadState('networkidle');
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    await links.locator('.link-create').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.look || ''), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    rootPanel = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel').trim());
  }
  async function check(key, locator, expected = {}, pseudo) {
    // The Files counter has zero-size text. Its ::after draws the selection.
    await locator.waitFor({ state: pseudo === '::after' ? 'attached' : 'visible' });
    const sample = report[key] = await locator.evaluate((el, pseudo) => {
      const style = getComputedStyle(el, pseudo);
      if (pseudo === '::after' && (style.content === 'none' || style.fontSize === '0px'))
        throw Error('Missing selected count');
      let background = style.backgroundColor;
      for (let node = el; node && background === 'rgba(0, 0, 0, 0)'; node = node.parentElement)
        background = getComputedStyle(node).backgroundColor;
      return { ink: style.color, background, line: style.borderBottomColor, scheme: style.colorScheme,
        focus: style.getPropertyValue('--focus').trim(), panel: style.getPropertyValue('--panel').trim(),
        inMenu: Boolean(el.closest('[role=menu]')), inCard: Boolean(el.closest('.things-sec')),
        inLinks: Boolean(el.closest('.things-sec[data-key=previews]')) };
    }, pseudo);
    const l1 = luminance(sample.ink), l2 = luminance(sample.background);
    sample.contrast = (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05);
    const verify = (ok, reason) => { if (!ok) issues.push(name + ' ' + key + ' ' + reason); };
    // Context and batch menus mount under body and use its foreground/background pair.
    if (sample.inMenu) verify(!sample.inCard, 'unexpected menu host');
    if (look === 'paper' && !sample.inMenu) {
      for (const [field, value] of Object.entries({ scheme: 'light', panel: '#fffdf8', focus: '#23695e', ...expected }))
        verify(sample[field] === value, field + ' was ' + sample[field]);
    } else {
      verify(sample.panel === rootPanel, 'must retain the page palette');
    }
    if (look === 'paper' || sample.inMenu || colorScheme === 'dark' || (look === 'black' && sample.inLinks))
      verify(sample.contrast >= 4.5, 'contrast ' + sample.contrast.toFixed(2));
  }
  async function checkForm(state) {
    await check(state + ' label', form.locator('label').first(), { background: paper });
    for (const type of ['url', 'text', 'submit', 'button']) {
      const control = form.locator('[type=' + type + ']');
      await check(state + ' ' + type, control, { background: panel });
      if (look === 'black' && (type === 'submit' || type === 'button')) {
        await control.hover();
        await check(state + ' ' + type + ' hover', control);
        await page.mouse.move(0, 0);
      }
    }
    assert.equal(await form.locator('[type=submit]').textContent(), state === 'add' ? 'Add link' : 'Save');
    await photo(links, state);
    if (state === 'add') {
      await form.locator('[type=url]').fill('ftp://example.invalid/path');
      await form.locator('[type=submit]').click();
      await check('warning', form.locator('.link-notice'));
    }
    // Keep focus inside Edit. A blur outside it accepts a rename.
    await form.getByRole('button', { name: 'Cancel' }).press('Enter');
    await form.waitFor({ state: 'hidden' });
  }
  try {
    if (!phone) {
      await open('empty-paper');
      if (look === 'black') {
        const add = links.locator('.link-create');
        await add.hover();
        await check('add link hover', add);
        await page.mouse.move(0, 0);
      }
      await links.locator('.link-create').click();
      await form.locator('[type=url]').fill('https://www.google.com/search?q=housing&sourceid=chrome&ie=UTF-8');
      await check('placeholder', form.locator('[type=text]'), { background: panel }, '::placeholder');
      for (const key of Object.keys(rows)) {
        const card = shelf.locator('[data-key=' + key + ']');
        await check(key + ' heading', card.locator('summary'), { background: paper, line });
        await check(key + ' add', card.locator('.notebook-create'));
        await check(key + ' empty', card.locator('.things-quiet, .things-empty').first());
      }
      await checkForm('add');
      await links.locator('.link-create').click();
      await check('reopened URL', form.locator('[type=url]'), { background: panel });
      await form.getByRole('button', { name: 'Cancel' }).click();
    }
    await open('t1');
    if (phone && look === 'black') {
      const row = links.locator('a.outcome-link').first();
      await check('add link', links.locator('.link-create'));
      await check('link title rest', row.locator('.link-title'));
      await check('link site rest', row.locator('.knowledge-link-site'));
      await photo(links, 'links');
      await links.locator('.link-create').tap();
      await check('add submit', form.locator('[type=submit]'));
      await check('add button', form.locator('[type=button]'));
      await photo(links, 'add');
      return;
    }
    for (const [key, selector] of Object.entries(rows)) {
      const card = shelf.locator('[data-key=' + key + ']');
      const row = card.locator(selector).first();
      await row.waitFor();
      if (!phone) {
        const checkLinkWords = async state => {
          if (look !== 'black' || key !== 'previews') return;
          await check('link title ' + state, row.locator('.link-title'));
          await check('link site ' + state, row.locator('.knowledge-link-site'));
        };
        await checkLinkWords('rest');
        await row.hover();
        await check(key + ' hover', row, { background: hover });
        await checkLinkWords('hover');
        if (look === 'black' && key === 'previews') await photo(links, 'hover');
        const moreRows = card.locator('.knowledge-resource-more');
        if (await moreRows.isVisible()) await check(key + ' expand', moreRows);
        if (key === 'previews') {
          const more = card.locator('.link-menu').first();
          await more.hover();
          await check('ellipsis', more, { background: hover });
          await more.click();
        } else await row.click({ button: 'right' });
        await menu.waitFor();
        await check(key + ' popup', menu.getByRole('menuitem').first());
        if (key === 'previews') {
          await menu.getByRole('menuitem', { name: /Rename/ }).click();
          await checkForm('edit');
        } else await page.keyboard.press('Escape');
        await page.mouse.move(0, 0);
      }
      await row.press('Shift+ArrowDown');
      const selected = card.locator('[aria-selected=true]');
      assert.equal(await selected.count(), 2);
      await check(key + ' selected', selected.first(), { background: current });
      const focused = card.locator('[aria-selected=true]:focus');
      await check(key + ' focus', focused, { background: current });
      if (look === 'paper' && !phone) {
        await checkRing(key, focused, 'keyboard');
        if (key === 'images') await photo(shelf, 'focus');
      }
      const counter = card.locator('[data-dossier-selection-count]');
      assert.equal(await counter.getAttribute('data-dossier-selection-count'), '2 selected');
      if (look === 'paper' && await counter.evaluate(el => getComputedStyle(el).fontSize !== '0px'))
        issues.push(name + ' ' + key + ' total runs into the selected count');
      await check(key + ' selected count', counter, { background: paper }, '::after');
      if (phone) {
        const bar = page.locator('.knowledge-materials > .things-selection-bar');
        await check(key + ' count', bar.locator('.things-selection-count'), { background: paper });
        await check(key + ' done', bar.getByRole('button'));
        if (key === 'notebook') await photo(page.locator('.knowledge-materials'), 'selection');
        await bar.getByRole('button').tap();
        await bar.waitFor({ state: 'hidden' });
      } else {
        if (look === 'paper') {
          await card.locator(selector).nth(2).click({ modifiers: ['Meta'] });
          assert.equal(await selected.count(), 3);
          await checkRing(key, focused, 'mouse');
          if (key === 'images') await photo(shelf, 'mouse');
        }
        await selected.first().click({ button: 'right' });
        await check(key + ' batch', menu.getByRole('menuitem').first());
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
      }
    }
    if (!phone && look === 'paper') {
      await open(conversation);
      const pages = shelf.locator('.outcome-knowledge-pages');
      await check('outcome heading', pages.locator('.rail-heading'), { background: paper, line });
      const first = pages.locator('.outcome-knowledge-page-row').first();
      await first.hover();
      await check('outcome hover', first, { background: hover });
      await check('outcome date', first.locator('.outcome-knowledge-page-edit'));
    }
    console.log(name, Object.keys(report).length, 'readings');
  } catch (error) {
    await page.screenshot({ path: join(output, name + '-failure.png') });
    throw error;
  } finally {
    await context.close();
  }
}

let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const { conversation } = await control({ method: 'item_757', action: 'outcome_knowledge_setup' });
  await control({ method: 'navigation_topics', topics: [{ id: 'empty-paper', title: 'Empty resources' }] });
  await control({ method: 'item_757', action: 'knowledge_resource_pages', topic: 't1', count: 3 });
  for (const index of [1, 2, 3, 4]) await control({ method: 'agent_message', sender: 'person', source: 'topic',
    operation_id: 'knowledge-resource-file-' + index, topic_id: 't1',
    body: '[Resource link ' + index + '](https://example.invalid/preview/resource-' + index + ')',
    attachments: [{ name: 'File ' + index + '.txt', text: 'File contents' }] });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const scheme of ['dark', 'light']) {
    await inspect(browser, origin, conversation, 'paper', scheme);
    await inspect(browser, origin, conversation, 'paper', scheme, true);
    await inspect(browser, origin, conversation, 'black', scheme, true);
    for (const look of ['black', '']) await inspect(browser, origin, conversation, look, scheme);
  }
  assert.deepEqual(issues, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const { code } = await exit;
  assert.equal(code, 0, errors());
  await writeFile(join(output, 'colors.json'), JSON.stringify(readings, null, 2));
}
