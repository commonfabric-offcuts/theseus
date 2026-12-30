import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { notebookActionEnvelope } from '../web/notebook-writing.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['outline-menus.mjs', 'rails.mjs']);
const notebook = 'notebook-168', results = [];
const rows = [
  ['outcome', '#outline a.ol-name[data-workspace-id=w1] .ol-title'],
  ['topic', '#outline a[data-topic-id=t1]'],
  ['page', '#outline a.ol-page[data-page-id=' + notebook + ']'],
];

async function start(context, facts) {
  const { instance_id, actor, origin } = facts;
  await context.addInitScript(({ instance, actor }) => {
    sessionStorage.setItem(`aim-next.outline-open.${JSON.stringify([instance, actor])}`, JSON.stringify({ w1: true }));
    window.contextEvents = [];
    window.addEventListener('contextmenu', event => {
      const selected = String(document.getSelection());
      setTimeout(() => window.contextEvents.push({ selected, trusted: event.isTrusted, handled: event.defaultPrevented }), 0);
    }, true);
  }, { instance: instance_id, actor });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await verifyPencilBuild(page, build);
  return page;
}

async function words(row, select = false) {
  await row.scrollIntoViewIfNeeded();
  return row.evaluate((element, select) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const match = node.textContent.match(/\S{3,}/);
      if (!match) continue;
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + 3);
      const box = range.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      if (select) {
        document.getSelection().removeAllRanges();
        document.getSelection().addRange(range);
      }
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, text: String(range) };
    }
    throw Error('Expected visible text on this rail row');
  }, select);
}

async function contextEvent(page, click) {
  const before = await page.evaluate(() => window.contextEvents.length);
  await click();
  await page.waitForFunction(before => window.contextEvents.length === before + 1, before);
  return page.evaluate(() => window.contextEvents.at(-1));
}

try {
  const facts = await control({ method: 'ready' });
  const created = await control({ method: 'agent_page', operation_id: '168-page', item_id: notebook,
    topic_id: 't1', title: 'Notebook context fixture', body: 'Notebook words.' });
  assert.equal(created.status, 'committed', JSON.stringify(created));
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const boot = await api.bootstrap();
  const state = await api.view('memory_current', { item_id: notebook });
  const starred = await api.command(notebookActionEnvelope(boot, notebook, state, 'memory.star', { starred: true }));
  assert.equal(starred.status, 'committed', JSON.stringify(starred));
  for (const [engine, launcher, executablePath] of [
    ['webkit', webkit, process.env.AIM_WEBKIT], ['chromium', chromium, process.env.AIM_CHROME],
  ]) {
    const browser = await launcher.launch({ executablePath });
    try {
      for (const [name, selector] of rows) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
        const page = await start(context, facts);
        const pageErrors = [];
        page.on('pageerror', error => pageErrors.push(error.message));
        const row = page.locator(selector).first(), menu = page.getByRole('menu', { name: 'This ' + name, exact: true });
        const point = await words(row);
        const original = page.url();
        assert.equal(await page.evaluate(() => document.getSelection().isCollapsed), true);
        const event = await contextEvent(page, () => page.mouse.click(point.x, point.y, { button: 'right' }));
        assert.ok(event.trusted && event.handled, engine + ' ' + name + ' handles a native right-click');
        try { await menu.waitFor(); }
        catch (error) {
          results.push({ engine, name, event, pageErrors, outline: await page.locator('#outline').innerText() });
          throw error;
        }
        assert.equal(await page.evaluate(() => document.getSelection().isCollapsed), true);
        assert.equal(page.url(), original);
        if (engine === 'webkit' && name === 'outcome')
          await page.screenshot({ path: output + '/webkit-outcome-1280-light.png', animations: 'disabled' });
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        const selected = await words(row, true);
        const retained = await contextEvent(page, () => page.mouse.click(selected.x, selected.y, { button: 'right' }));
        assert.ok(retained.trusted && !retained.handled, engine + ' ' + name + ' leaves the selected words to the browser');
        assert.equal(await menu.count(), 0);
        assert.equal(await page.evaluate(() => String(document.getSelection())), selected.text);
        assert.deepEqual(pageErrors, []);
        results.push({ engine, name, rightClick: event, previousSelection: retained });
        await context.close();
      }
      if (engine === 'webkit') {
        const compact = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
        const phone = await start(compact, facts);
        await phone.locator('#rail-open').click();
        const row = phone.locator('#outline a.ol-name[data-workspace-id=w1]');
        await row.focus();
        await phone.keyboard.press('Shift+F10');
        await phone.getByRole('menu', { name: 'This outcome', exact: true }).waitFor();
        await phone.screenshot({ path: output + '/webkit-outcome-390-dark.png', animations: 'disabled' });
        await compact.close();
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  await writeFile(output + '/results.json', JSON.stringify({ build, results }, null, 2));
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
console.log(results.length + ' native rail context checks passed');
