// Run this same driver from each checkout, with --before on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode] = process.argv.slice(2);
const before = mode === '--before';
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const build = pencilBuild(['menu-door.mjs', 'outline-menus.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [];

// Aim at the text, where WebKit can select the link during the secondary press.
async function word(locator, text, select = false) {
  await locator.scrollIntoViewIfNeeded();
  return locator.evaluate((element, { text, select }) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const start = node.data.indexOf(text);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + text.length);
      const box = range.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      if (select) {
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      }
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, left: box.left, right: box.right };
    }
    throw Error('Missing visible text ' + text);
  }, { text, select });
}

async function exercise(browser, engine, one, facts) {
  const label = engine + (one ? '-one' : '-multi');
  const result = { label, version: browser.version(), events: [], errors: [] };
  cases.push(result);
  // Use a fresh page after each native menu. WebKit can consume the next
  // secondary press while dismissing a browser-owned context menu.
  const url = facts.origin + '/?topic=t1';
  let reads = 0;
  const open = async () => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => result.errors.push(error.message));
    await page.addInitScript(({ instance, actor, one }) => {
      sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
      if (one) localStorage.setItem('theseus-one-outcome', 'on');
      window.presses = [];
      for (const type of ['pointerdown', 'contextmenu', 'click']) window.addEventListener(type, event => {
        const row = event.target.closest('a[data-topic-id]');
        if (!row) return;
        const selection = getSelection();
        window.presses.push({ event, type, topic: row.dataset.topicId, text: selection.rangeCount ? String(selection.getRangeAt(0)) : '',
          inside: !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(row) });
      }, true);
    }, { instance: facts.instance_id, actor: facts.actor, one });
    await page.goto(url);
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    const other = one ? '.ol-tile' : '.ol-outcome';
    await page.locator(other + '[data-workspace-id=second]').waitFor();
    assert.equal(await page.locator('.ol-tile[data-workspace-id=w1]').isVisible(), one);
    result.served = await verifyPencilBuild(page, build);
    page.on('request', request => {
      if (!request.url().endsWith('/api/view')) return;
      const view = request.postDataJSON();
      if (view?.name === 'topic' && view.args?.topic_id === 'alpha') reads++;
    });
    return page;
  };
  let page = await open();
  const alpha = () => page.locator('#outline a[data-topic-id=alpha]');
  const feed = page.locator('#messages .message-card .message-preview').filter({ hasText: 'Distinctive passage' });
  const menu = name => page.getByRole('menu', { name, exact: true });
  const press = async (stage, expected, select = false) => {
    const topic = menu('This topic');
    const point = await word(alpha(), 'Alpha', select);
    const initial = reads;
    await page.evaluate(() => { window.presses = []; });
    if (stage === 'control') {
      await page.keyboard.down('Control');
      try { await page.mouse.click(point.x, point.y); }
      finally { await page.keyboard.up('Control'); }
    } else await page.mouse.click(point.x, point.y, { button: 'right' });
    const events = await page.evaluate(() => window.presses.map(({ event, ...item }) =>
      ({ ...item, trusted: event.isTrusted, handled: event.defaultPrevented })));
    const [down, context, trailing] = events;
    const entry = { stage, down, context, trailing };
    result.events.push(entry);
    assert.deepEqual([down?.type, context?.type], ['pointerdown', 'contextmenu']);
    if (trailing) assert.ok(stage === 'control' && trailing.type === 'click' && trailing.handled);
    assert.ok(events.every(e => e.trusted && e.topic === 'alpha'));
    assert.equal(context.handled, expected, label + ' ' + stage);
    if (expected) {
      await topic.waitFor();
      entry.linkSelected = await alpha().evaluate(row => {
        const selection = getSelection();
        return !selection.isCollapsed && selection.getRangeAt(0).intersectsNode(row);
      });
      assert.equal(entry.linkSelected, false);
      await page.screenshot({ path: join(out, label + '-' + stage + '.png') });
      await page.keyboard.press('Escape');
      await topic.waitFor({ state: 'hidden' });
    } else {
      assert.equal(await topic.count(), 0);
      await page.keyboard.press('Escape');
    }
    entry.reads = reads - initial;
    assert.equal(entry.reads, expected ? 1 : 0);
    assert.equal(page.url(), url);
    return down;
  };
  await press('initial', true);
  const passage = await word(feed, 'Distinctive');
  await page.mouse.move(passage.left + 1, passage.y);
  await page.mouse.down();
  await page.mouse.move(passage.right - 1, passage.y, { steps: 8 });
  await page.mouse.up();
  const down = await press('feed', !before);
  assert.equal(down.text.trim(), 'Distinctive');
  assert.equal(down.inside, false);
  await page.close();
  page = await open();
  await press('control', true);
  const deliberate = await press('selected-row', false, true);
  assert.ok(deliberate.inside && deliberate.text === 'Alpha');
  assert.equal(await page.evaluate(() => String(getSelection().getRangeAt(0))), 'Alpha');
  await page.close();
  page = await open();
  const row = alpha();
  const modifier = await page.evaluate(() => /mac/i.test(navigator.platform) ? 'Meta' : 'Control');
  await row.click({ modifiers: [modifier] });
  await page.locator('#outline a[data-topic-id=beta]').click({ modifiers: [modifier] });
  await row.click({ button: 'right' });
  await menu('Selected topics').getByRole('menuitem', { name: 'Topic actions', exact: true }).click();
  await menu('Topic actions').getByText('2 topics selected').waitFor();
  assert.equal(page.url(), url);
  assert.deepEqual(result.errors, []);
  result.batch = true;
  await page.close();
  console.log(label, before ? 'reproduced' : 'passed');
}

try {
  const facts = await control({ method: 'ready' });
  const [second] = await control({ method: 'navigation_workspaces',
    workspaces: [{ id: 'second', title: 'Other projects' }] });
  assert.equal(second.status, 'committed');
  const topics = ['Alpha', 'Beta'].map(title => ({ id: title.toLowerCase(), title: title + ' project' }));
  for (const item of await control({ method: 'navigation_topics', topics })) assert.equal(item.status, 'committed');
  const post = await control({ method: 'agent_message', operation_id: 'words-1575', sender: facts.agent,
    topic_id: 't1', divergence_reason: 'A separate passage for the menu check.',
    body: 'Distinctive passage for selection.', source: 'topic', join: true, read: true });
  assert.equal(post.status, 'committed');
  for (const [engine, driver, executablePath] of [
    ['chromium', chromium, process.env.AIM_CHROME], ['webkit', webkit, process.env.AIM_WEBKIT],
  ]) {
    const browser = await driver.launch({ executablePath });
    try {
      for (const one of [false, true]) await exercise(browser, engine, one, facts);
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify({ before, cases }, null, 2));
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
