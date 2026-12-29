// Real actions and two separate device contexts on the same isolated account.
// Run from either checkout with node /path/to/this/file OUT webkit|chromium.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'))[engine];
await mkdir(out, { recursive: true });
const report = { engine, build: pencilBuild(['dossier-settings.mjs', 'reply-stacks.mjs', 'settings.css']), cases: [], errors: [] };
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser, serial = 0;
const stack = root => '#messages > .reply-stack[data-dossier="' + root + '"]';
async function exercise({ origin, agent, actor }, look) {
  const topic = 'reading-' + look;
  const row = { look, openings: [], writes: [], tails: [], navigation: [] };
  report.cases.push(row);
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'The garden' }] });
  const post = async (body, root) => {
    const receipt = await control({ method: 'agent_message', operation_id: 'grow-' + ++serial,
      topic_id: topic, sender: agent, join: true, read: true, whole_topic: true, body,
      post_args: root ? { reply_to: root, reply_without_quote: 'The whole planting plan.' }
        : { divergence_reason: 'A separate garden project.' } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    return receipt.result.message_id;
  };
  const old = await post('Plan the spring beds.');
  await post('I will bring the seedlings.', old);
  const devices = [];
  async function open(width) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
      isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    devices.push(page);
    page.setDefaultTimeout(6500);
    let reloading = false;
    page.on('pageerror', error => {
      // WebKit reports requests cancelled by navigation as access checks.
      const viewError = origin + '/api/view due to access control checks.';
      const message = error.message.replace(/^Fetch API cannot load /, '');
      if (engine === 'webkit' && reloading && (message === viewError || message === viewError.slice('http:/'.length)))
        row.navigation.push({ width, error: error.message });
      else report.errors.push(String(error));
    });
    await page.addInitScript(theme => {
      localStorage.setItem('theseus-look', theme);
      window.readingFrames = {};
      // Record transitions starting with the first frame that can show a
      // dossier. Waiting for body[data-ready] alone would miss a flash.
      function sample() {
        for (const node of document.querySelectorAll('#messages > .reply-stack[data-dossier]')) {
          if (!node.getClientRects().length || getComputedStyle(node).visibility === 'hidden') continue;
          const seen = window.readingFrames[node.dataset.dossier] ??= [];
          if (seen.at(-1) !== node.dataset.view || !seen.length) seen.push(node.dataset.view);
        }
        requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    }, look);
    const ready = async () => {
      await page.locator('body[data-ready=true]').waitFor();
      await page.locator(stack(old)).waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    await page.goto(origin + '/?topic=' + topic);
    await ready();
    report.served ??= await verifyPencilBuild(page, report.build);
    const press = loc => phone ? loc.tap() : loc.click();
    const panel = page.locator('#settings-dialog');
    const button = (key, value) => panel.locator('[data-switch="' + key + '"] button[data-value="' + value + '"]');
    const openReading = async (view, count) => {
      if (phone) await press(page.locator('#rail-open'));
      await press(page.locator('#settings-open'));
      await press(panel.locator('[data-section="Reading"]'));
      await button('newDossiers', view).waitFor();
      assert.match(await panel.locator('.prefs-footer').textContent(), /Dossier defaults sync across devices/);
      const keys = await panel.locator('[aria-label=Reading] .pref-row').evaluateAll(rows => rows.map(r => r.dataset.pref));
      assert.deepEqual(keys.slice(keys.indexOf('paragraphs'), keys.indexOf('paragraphs') + 3),
        ['paragraphs', 'newDossiers', 'chatReplies']);
      for (const [key, value] of [['newDossiers', view], ['chatReplies', count]])
        assert.equal(await button(key, value).getAttribute('aria-pressed'), 'true');
      assert.equal(await panel.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      if (phone) assert.ok(await panel.locator('[data-switch=chatReplies] button').evaluateAll(buttons =>
        buttons.every(b => b.getBoundingClientRect().height >= 44)));
    };
    const closeReading = async () => {
      await press(panel.locator('.settings-close:visible'));
      if (phone && await page.locator('#rail-close').isVisible()) await press(page.locator('#rail-close'));
    };
    const write = async (target, kind, args) => {
      const [response] = await Promise.all([page.waitForResponse(r =>
        r.url() === origin + '/api/command' && r.request().postDataJSON().kind === kind), press(target)]);
      const request = response.request().postDataJSON(), receipt = await response.json();
      assert.deepEqual(request.args, args);
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      row.writes.push({ kind, args, result: receipt.result });
    };
    const change = async (field, value) => {
      const key = field === 'view' ? 'newDossiers' : 'chatReplies';
      await write(button(key, value), 'dossier_settings.set', { [field]: value });
      await panel.locator('[data-switch="' + key + '"] button[data-value="' + value + '"][aria-pressed=true]').waitFor();
    };
    const pick = async (checked, choice, args) => {
      await press(page.locator('#topic-menu'));
      await press(page.getByRole('menuitem', { name: 'Dossier views…', exact: true }));
      const menu = page.getByRole('menu', { name: 'My dossier views in this topic' });
      const item = label => menu.getByRole('menuitemcheckbox', { name: label, exact: true });
      await menu.waitFor();
      assert.equal(await item(checked).getAttribute('aria-checked'), 'true');
      if (!row.menu) {
        await page.screenshot({ path: join(out, look + '-' + width + '-menu.png') });
        row.menu = await menu.innerText();
      }
      await write(item(choice), 'dossier_defaults.set', args);
      await menu.waitFor({ state: 'hidden' });
    };
    const reload = async expected => {
      reloading = true;
      try { await page.reload(); } finally { reloading = false; }
      await ready();
      for (const root of Object.keys(expected)) await page.locator(stack(root)).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const frames = await page.evaluate(() => window.readingFrames);
      row.openings.push({ width, frames, expected });
      for (const [root, mode] of Object.entries(expected)) assert.deepEqual(frames[root], [mode]);
    };
    const tail = async (root, count) => {
      const section = page.locator(stack(root));
      const label = (9 - count) + ' earlier replies';
      await section.locator('.stack-earlier:visible').filter({ hasText: label }).waitFor();
      const bubbles = section.locator('.stack-replies [data-chat-bubble]:visible');
      await bubbles.nth(count - 1).waitFor();
      const visible = await bubbles.allInnerTexts();
      row.tails.push({ width, count, label, visible });
      assert.equal(visible.length, count);
      for (const [i, words] of visible.entries()) assert.ok(words.includes('Planting suggestion ' + (10 - count + i)), words);
    };
    return { page, openReading, closeReading, change, pick, reload, tail,
      shot: name => page.screenshot({ path: join(out, look + '-' + width + '-' + name + '.png') }) };
  }
  try {
    const desk = await open(1280), phone = await open(390);
    await desk.openReading('cards', 7);
    await desk.change('view', 'chat');
    await desk.change('count', 5);
    await desk.shot('reading');
    await desk.closeReading();
    const chat = await post('Pick a date for the seed exchange.');
    for (let i = 1; i <= 9; i++) await post('Planting suggestion ' + i, chat);
    // Pin only the open level. The view still has to come from Settings.
    const openChat = await control({ method: 'stack_act', sender: actor, kind: 'stack.level',
      message_id: chat, operation_id: topic + '-open', args: { level: 'open' } });
    assert.equal(openChat.status, 'committed');
    const initial = { [old]: 'cards', [chat]: 'chat' };
    await phone.reload(initial);
    await phone.tail(chat, 5);
    await phone.openReading('chat', 5);
    await phone.shot('reading');
    await phone.closeReading();
    await desk.reload(initial);
    await desk.tail(chat, 5);
    await desk.pick('New dossiers as Chat', 'New dossiers as Cards', { view: 'cards' });
    await desk.pick('Show 5 recent replies in Chat', 'Show 7 recent replies in Chat', { count: 7 });
    const cards = await post('Plan the harvest party.');
    const overridden = { ...initial, [cards]: 'cards' };
    await phone.reload(overridden);
    await phone.tail(chat, 7);
    await phone.shot('topic');
    await desk.pick('New dossiers as Cards', 'New dossiers as Chat', { view: null });
    await desk.pick('Show 7 recent replies in Chat', 'Show 5 recent replies in Chat', { count: null });
    const following = await post('Make a list of winter crops.');
    const modes = { ...overridden, [following]: 'chat' };
    await desk.reload(modes);
    await desk.tail(chat, 5);
    await desk.shot('topic');
    await desk.openReading('chat', 5);
    await desk.change('view', 'cards');
    await desk.change('count', 7);
    await desk.closeReading();
    await phone.reload(modes);
    await phone.tail(chat, 7);
    await phone.openReading('cards', 7);
    console.log(look, 'passed');
  } catch (error) {
    for (const page of devices) await page.screenshot({ path: join(out, look + '-' + page.viewportSize().width + '-failure.png') });
    throw error;
  } finally {
    for (const page of devices) await page.close();
  }
}
try {
  const facts = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['black', 'paper']) await exercise(facts, look);
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
