// OUT chromium|webkit [--before | --combined] [1280-black 390-paper ...]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), combined = flags.includes('--combined');
const only = flags.filter(flag => !flag.startsWith('--'));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-knowledge.mjs', 'wiki-links.mjs', 'team-page.css', 'wiki-header-actions.mjs',
  'topic-pins.mjs', ...before ? [] : ['wiki-tile-menu.mjs']]);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function check(width, look) {
  const key = [engine, width, look].join('-'), phone = width === 390;
  const row = { key, before, combined, version: browser.version(), errors: [], writes: [], dialogs: [] };
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness',
    '--live', '--wiki-research-home-fixture', '--wiki-picture-fixture', '--wiki-frame-fixture']);
  const { control, exit, errors } = fixtureControl(fixture);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
    isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
  let page;
  context.setDefaultTimeout(12000);
  const press = target => phone ? target.tap() : target.click();
  const capture = async name => {
    await page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  try {
    const { origin, token } = await control({ method: 'ready' });
    const { wiki, home, intro } = await control({ method: 'wiki_research_home_setup', concept_details: true });
    const title = 'Estuary ' + 'x'.repeat(292);
    assert.equal((await control({ method: 'wiki_research_home_rename', wiki, name: title })).status, 'committed');
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const topic = { topic_id: 't1' };
    const pinned = async () => (await api.view('topic_pins', topic)).pins.some(p => p.kind === 'wiki_page' && p.id === home);
    assert.equal(await pinned(), true);
    await context.addInitScript(theme => {
      localStorage.setItem('theseus-look', theme);
      Object.defineProperty(navigator.clipboard, 'writeText', { value: async url => { window.copied = url; } });
      Object.defineProperty(navigator, 'share', { value: async data => { window.shared = data; } });
    }, look);
    let tile, more, menu, strip;
    const visit = async (url, id = 't1') => {
      // A fresh page for each account and surface keeps WebKit from reporting
      // the previous app's cancelled background reads against a new origin.
      await page?.close();
      page = await context.newPage();
      page.on('pageerror', error => row.errors.push(error.message));
      tile = page.locator('.topic-wiki-choice[data-wiki-id="' + wiki + '"]');
      more = page.locator('.topic-wiki-tile').filter({ has: tile }).locator('.topic-wiki-menu');
      menu = page.getByRole('menu', { name: 'This wiki', exact: true });
      strip = page.locator('#topic-pins .topic-pin[data-kind=wiki_page]');
      await page.goto(url + '/?topic=' + id);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      await press(page.getByRole('tab', { name: /^Knowledge/ }));
      await tile.waitFor();
    };
    const root = await control({ method: 'wiki_frame_discuss', fact_id: intro.fact_id });
    assert.equal(root.status, 'committed');
    await visit(origin);
    assert.equal(await page.locator('[data-wiki-id="' + wiki + '"]').count(), 1);
    row.served = await verifyPencilBuild(page, build);
    assert.equal(await tile.getAttribute('aria-label'), title + ' Learns');
    if (before) {
      assert.equal(await more.count(), 0);
      await capture('control');
      await press(tile);
      await page.locator('.research-home').waitFor();
      assert.deepEqual(row.errors, []);
      console.log(key, 'control has no menu and still opens');
      return;
    }
    await control({ method: 'wiki_frame_cli_reply', parent: root.result.message_id, body: 'This survey is ready.' });
    const mark = tile.locator('.discussion-unread');
    await mark.waitFor();
    row.unread = await mark.innerText();
    assert.equal(row.unread, '1 new');
    assert.equal(await more.getAttribute('aria-label'), 'Menu for ' + title);
    if (!phone) {
      await page.mouse.move(1, 1);
      assert.equal(await more.evaluate(el => getComputedStyle(el).opacity), '0');
      await tile.focus();
      assert.equal(await more.evaluate(el => getComputedStyle(el).opacity), '1');
      await tile.hover();
    }
    assert.equal(await more.evaluate(el => getComputedStyle(el).opacity), '1');
    const btn = await more.boundingBox(), body = await tile.boundingBox(), badge = await mark.boundingBox();
    row.geometry = { btn, body, badge };
    if (phone) assert.ok(btn.width >= 44 && btn.height >= 44 && btn.y >= body.y + body.height - 1);
    else assert.ok(btn.x + btn.width <= body.x + body.width + 1 && btn.y <= body.y + 1);
    assert.ok(badge.x + badge.width <= btn.x || badge.y + badge.height <= btn.y);
    await capture('tile');
    const copy = 'Copy link to this wiki', links = [copy, ...phone ? ['Share…'] : []];
    const edits = ['Rename…', 'Wiki settings…', 'Archive wiki…'];
    const item = (name, parent = menu) => parent.getByRole('menuitem', { name, exact: true });
    const checkMenu = async (pin, editor = true) => {
      await menu.waitFor();
      assert.equal(await menu.locator('.menu-heading').textContent(), title);
      assert.equal(await menu.evaluate(el => el.classList.contains('menu-sheet')), phone);
      const labels = await menu.getByRole('menuitem').allTextContents();
      assert.deepEqual(labels, [...pin ? [pin] : [], ...links, ...editor ? edits : []]);
      assert.ok(await menu.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      return labels;
    };
    const set = async (target, value) => {
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/api/command') && res.request().postDataJSON().kind === 'topic_pin.set'),
        press(target),
      ]);
      const { target: destination, args } = response.request().postDataJSON();
      assert.equal((await response.json()).status, 'committed');
      assert.deepEqual(destination, { ...topic, page_id: home });
      assert.deepEqual(args, { kind: 'wiki_page', pinned: value });
      await strip.waitFor({ state: value ? 'attached' : 'detached' });
      assert.equal(await pinned(), value);
      row.writes.push({ destination, args });
    };
    if (!phone) {
      await tile.click({ button: 'right' });
      await checkMenu('Unpin');
      await page.keyboard.press('Escape');
      assert.ok(await more.evaluate(el => el === document.activeElement));
      await tile.press('Shift+F10');
      await checkMenu('Unpin');
      await page.keyboard.press('Escape');
      row.context = 'secondary click and Shift+F10';
    } else if (engine === 'chromium') {
      const session = await context.newCDPSession(page);
      const point = { x: body.x + body.width / 2, y: body.y + 25 };
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await menu.waitFor();
      assert.equal(await page.evaluate(() => getSelection().isCollapsed), true);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await checkMenu('Unpin');
      await capture('hold');
      row.hold = await menu.evaluate(el => ({
        collapsed: getSelection().isCollapsed, selected: getSelection().toString(),
        rowSelection: getComputedStyle(el.querySelector('button')).userSelect,
      }));
      assert.deepEqual(row.hold, { collapsed: true, selected: '', rowSelection: 'none' });
      await session.detach();
      assert.equal(await page.locator('.wiki-page-frame').count(), 0);
      row.context = 'touch hold and release';
      await page.keyboard.press('Escape');
    }
    await press(more);
    row.editor = await checkMenu('Unpin');
    await capture('menu');
    if (phone && engine === 'chromium') {
      row.tap = await more.evaluate(button => ({
        collapsed: getSelection().isCollapsed,
        highlights: [...button.parentElement.children].map(el => getComputedStyle(el).webkitTapHighlightColor),
      }));
      assert.deepEqual(row.tap, { collapsed: true, highlights: ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'] });
    }
    await press(item(copy));
    await page.waitForFunction(() => window.copied);
    row.link = await page.evaluate(() => window.copied);
    const query = new URL(row.link).searchParams;
    assert.equal(query.get('topic'), 't1');
    assert.equal(query.get('wiki'), wiki);
    assert.equal(query.has('wiki_page'), false);
    if (phone) {
      await press(more);
      await press(item('Share…'));
      assert.deepEqual(await page.evaluate(() => window.shared), { url: row.link, title });
    }
    const back = page.locator('.wiki-contents-back');
    const header = page.getByRole('button', { name: 'Wiki actions', exact: true });
    const headerMenu = page.getByRole('menu', { name: 'Wiki actions', exact: true });
    for (let pass = 0; pass < 2; pass++) {
      await press(more);
      await checkMenu('Unpin');
      await set(item('Unpin'), false);
      await press(more);
      await checkMenu('Pin to top');
      if (combined && pass === 1) {
        await page.keyboard.press('Escape');
        await press(tile);
        await press(header);
        await set(item('Pin to top', headerMenu), true);
        await press(header);
        await item('Unpin', headerMenu).waitFor();
        await capture('home');
        await page.keyboard.press('Escape');
        await press(back);
        await press(more);
        await checkMenu('Unpin');
        await page.keyboard.press('Escape');
      } else {
        await set(item('Pin to top'), true);
        await press(tile);
        await page.locator('.research-home').waitFor();
        if (combined) {
          await press(header);
          await item('Unpin', headerMenu).waitFor();
          await page.keyboard.press('Escape');
        }
        await press(back);
      }
    }
    for (const action of edits) {
      await press(more);
      await press(item(action));
      const form = page.locator('.wiki-header-form');
      await form.waitFor();
      const label = await form.getAttribute('aria-label');
      assert.equal(label, action.startsWith('Wiki') ? 'Wiki settings' : action.split(/[ …]/)[0] + ' ' + title);
      row.dialogs.push(action);
      await press(form.getByRole('button', { name: 'Cancel', exact: true }));
      await press(back);
    }
    await press(page.getByRole('tab', { name: /^Feed/ }));
    await strip.waitFor();
    assert.equal(await strip.locator('.topic-pin-kind').innerText(), 'Wiki');
    await capture('strip');
    const { conversation } = await api.view('conversation', { workspace_id: 'w1' });
    let accessReads = 0;
    await visit(origin, conversation.topic_id);
    page.on('request', request => {
      if (request.url().endsWith('/api/view') && request.postDataJSON().name === 'knowledge_wiki') accessReads++;
    });
    await press(more);
    row.outcome = await checkMenu(null);
    if (!phone) {
      const previous = accessReads;
      assert.ok(previous > 0);
      await press(more);
      await menu.waitFor({ state: 'detached' });
      assert.equal(accessReads, previous);
      await press(more);
      await checkMenu(null);
    }
    await press(item(copy));
    await page.waitForFunction(() => window.copied);
    assert.equal(await page.evaluate(() => window.copied), row.link);
    const reader = await control({ method: 'wiki_picture_agent_reader' });
    await visit(reader.origin);
    await press(more);
    row.reader = await checkMenu(null, false);
    await capture('reader');
    assert.deepEqual(row.errors, []);
    console.log(key, 'passed');
  } catch (error) {
    console.error(key, row.errors, await page?.locator('body').innerText().then(s => s.slice(-520)).catch(() => ''));
    await capture('failed').catch(() => {});
    throw error;
  } finally {
    await writeFile(join(out, key + '.json'), JSON.stringify(row, null, 2));
    await context.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const width of [390, 1280]) for (const look of ['black', 'paper']) {
    if (!only.length || only.includes(width + '-' + look)) await check(width, look);
  }
} finally { await browser.close(); }
