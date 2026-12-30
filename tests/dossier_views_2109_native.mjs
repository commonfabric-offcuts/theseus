// From each checkout, run this driver with OUT ENGINE [--before].
// Use only the disposable loopback server and Chrome for Testing or WebKit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: driver } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-palette.mjs', 'stack-menu-items.mjs', 'menu-palette.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, cases: [] };
let browser;

async function seed({ actor, agent }, topic) {
  const [created] = await control({ method: 'navigation_topics', topics: [
    { id: topic, title: 'Field reports', workspace_id: 'garden', participants: [agent] },
  ] });
  assert.equal(created.status, 'committed');
  let i = 0;
  const commit = async request => {
    const receipt = await control({ operation_id: topic + '-' + ++i, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result.message_id;
  };
  const post = (sender, body, post_args) => commit({ method: 'agent_message', sender, topic_id: topic,
    body, post_args, read: true, whole_topic: true });
  const root = await post(agent, 'The seedlings are covered.', { divergence_reason: 'A fresh report.' });
  await post(actor, 'How cold did it get?', { reply_to: root });
  await post(agent, 'It stayed above freezing.', { reply_to: root, reply_without_quote: 'Answer to the group.' });
  const act = (kind, args) => commit({ method: 'stack_act', sender: actor, message_id: root, kind, args });
  await act('stack.name', { name: 'Overnight summary' });
  await act('stack.level', { view: 'cards', level: 'open' });
  await act('message.star', { starred: true });
  return root;
}

async function run(facts, width, look, colorScheme) {
  const phone = width === 390;
  const topic = [engine, width, look, colorScheme].join('-');
  const root = await seed(facts, topic);
  const result = { topic, root, presses: [], writes: [], errors: [] };
  report.cases.push(result);
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => result.errors.push(error.message));
  const command = request => {
    if (request.url() !== facts.origin + '/api/command') return;
    const data = request.postDataJSON();
    if (data.kind === 'stack.level' && data.args.view) return data;
  };
  page.on('request', request => {
    const data = command(request);
    if (data) result.writes.push([data.target.message_id, data.args.view]);
  });
  const press = node => phone ? node.tap() : node.click();
  const frame = page.locator('#messages > .reply-stack[data-dossier="' + root + '"]:visible').first();
  const more = frame.locator(':scope > .stack-tools [data-tool=menu]');
  const dock = page.locator('#open-dossiers-popup[open]');
  const menu = page.locator('.message-menu-list.menu-palette:visible');
  const button = view => menu.locator('[data-dossier-view="' + view + '"]');
  const shot = name => page.screenshot({ path: join(out, topic + '-' + name + '.png') });
  let current = 'cards';
  async function open(source) {
    if (source === 'title') {
      if (phone && await more.evaluate(node => getComputedStyle(node).opacity === '0'))
        await frame.locator('.stack-who:visible').first().tap();
      if (!phone) await more.focus();
      await press(more);
    } else if (source === 'list') {
      if (!await dock.isVisible()) await press(page.locator('#open-dossiers-count'));
      const row = dock.locator('button[data-open-dossier="' + root + '"]');
      if (phone) await row.press('Shift+F10');
      else await row.click({ button: 'right' });
    } else if (source === 'context') {
      await frame.locator('.stack-head:visible').first().click({ button: 'right' });
    } else {
      if (phone) await press(page.locator('#rail-open'));
      const group = page.locator('#outline .ol-outcome[data-workspace-id=garden]');
      const toggle = group.locator('.ol-disclosure').first();
      if (await toggle.getAttribute('aria-expanded') !== 'true') await press(toggle);
      await group.locator('a[data-dossier-id="' + root + '"]').press('Shift+F10');
    }
    await menu.waitFor();
    assert.equal(await menu.getAttribute('aria-label'), source === 'star' ? 'This message' : 'This dossier');
    assert.equal(await menu.evaluate(el => el.classList.contains('menu-sheet')), phone);
  }
  async function choose(source, next, keyboard = false) {
    result.step = { source, current, next, keyboard };
    await open(source);
    const choice = button(next);
    const data = { ...result.step };
    if (before) {
      assert.equal(await menu.locator('[data-dossier-view]').count(), 1);
      assert.equal(await choice.textContent(), next === 'chat' ? 'Show as Chat' : 'Show as Cards');
    } else {
      const pair = menu.getByRole('group', { name: 'Show as', exact: true });
      assert.equal(await pair.locator('.palette-pair-words [data-glyph=all]').count(), 1);
      assert.deepEqual(await pair.getByRole('menuitemradio').allTextContents(), ['Cards', 'Chat']);
      assert.equal(await pair.evaluate(el => el.nextElementSibling?.getAttribute('aria-label')), 'Pin to top');
      assert.equal(await menu.locator('[data-dossier-view]').count(), 2);
      assert.equal(await button(current).getAttribute('aria-checked'), 'true');
      assert.equal(await button(current === 'chat' ? 'cards' : 'chat').getAttribute('aria-checked'), 'false');
      data.boxes = await pair.locator('button').evaluateAll(nodes => nodes.map(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height, fill: getComputedStyle(node).backgroundColor };
      }));
      const [a, b] = data.boxes;
      const words = await pair.locator('.palette-pair-words').boundingBox();
      assert.ok(words.x + words.width <= a.x && words.y < a.y + a.height && words.y + words.height > a.y);
      assert.ok(a.x + a.width <= b.x && Math.abs(a.y - b.y) < 1 && b.x + b.width <= width);
      assert.notEqual(a.fill, b.fill);
      if (phone) assert.ok(data.boxes.every(box => box.height >= 44 && box.width >= 44));
    }
    if (!keyboard && (source === 'title' || source === 'list')) await shot(source);
    const count = result.writes.length;
    if (keyboard) {
      await page.keyboard.press('Home');
      const target = before ? choice : button('cards');
      const buttons = await menu.locator('button').count();
      for (let i = 0; i < buttons && !await target.evaluate(e => document.activeElement === e); i++)
        await page.keyboard.press('ArrowDown');
      assert.ok(await target.evaluate(e => document.activeElement === e));
      if (!before) {
        await page.keyboard.press('ArrowRight');
        assert.ok(await button('chat').evaluate(e => document.activeElement === e));
        if (next === 'cards') await page.keyboard.press('ArrowLeft');
      }
      assert.ok(await choice.evaluate(e => document.activeElement === e));
    }
    const saved = current !== next && page.waitForResponse(r => command(r.request())?.args.view === next);
    if (keyboard) await page.keyboard.press(next === 'chat' ? 'Enter' : 'Space');
    else await press(choice);
    await menu.waitFor({ state: 'detached' });
    if (saved) assert.equal((await (await saved).json()).status, 'committed');
    await frame.and(page.locator('[data-view="' + next + '"]')).waitFor();
    assert.deepEqual(result.writes.slice(count), current === next ? [] : [[root, next]]);
    result.presses.push(data);
    current = next;
    if (await dock.isVisible()) await page.keyboard.press('Escape');
  }
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(facts.origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await frame.waitFor();
    await page.evaluate(() => document.fonts.ready);
    report.served ??= await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    await choose('title', 'chat');
    await choose('list', 'cards');
    await choose('title', 'chat', true);
    await choose('list', 'cards', true);
    if (!before) {
      await choose(phone ? 'title' : 'context', 'cards', true);
      await choose('star', 'cards');
    }
    assert.deepEqual(result.writes.map(([, value]) => value), ['chat', 'cards', 'chat', 'cards']);
    assert.deepEqual(result.errors, []);
    delete result.step;
    console.log(topic, result.presses.length, 'presses passed');
  } catch (error) {
    result.error = error.stack;
    await shot('failure').catch(() => {});
    throw error;
  } finally { await page.close(); }
}

try {
  const facts = await control({ method: 'ready' });
  assert.equal(new URL(facts.origin).hostname, '127.0.0.1');
  await control({ method: 'navigation_workspaces', workspaces: [{ id: 'garden', title: 'Garden' }] });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [390, 1280]) for (const look of ['paper', 'black'])
    for (const scheme of ['light', 'dark']) await run(facts, width, look, scheme);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const stopped = await exit;
  await writeFile(join(out, 'results.json'), JSON.stringify({ ...report, stopped }, null, 2) + '\n');
  assert.equal(stopped.code, 0, errors());
}
