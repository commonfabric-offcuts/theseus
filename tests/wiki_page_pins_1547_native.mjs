// Run in either checkout with OUT chromium|webkit [--before] [WIDTH-LOOK].
import { openPinMenu } from './pin_action_controls.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), only = flags.find(flag => !flag.startsWith('--'));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css', 'pin-panel.mjs', 'notebook-page.mjs', 'wiki-header-actions.mjs']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const committed = answer => {
  assert.equal(answer.status, 'committed', JSON.stringify(answer));
  return answer.result;
};

async function check(width, look) {
  const phone = width === 390;
  const key = [engine, width, look].join('-');
  const row = { key, before, version: browser.version(), writes: [], errors: [] };
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
  const { control, exit, errors } = fixtureControl(fixture);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
    hasTouch: phone, isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light',
    reducedMotion: look === 'paper' ? 'reduce' : 'no-preference' });
  const page = await context.newPage();
  page.setDefaultTimeout(8500);
  const onError = error => row.errors.push(error.message);
  const press = target => phone ? target.tap() : target.click();
  const capture = async name => {
    await page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  };
  try {
    const { origin, token, instance_id } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const seed = await control({ method: 'wiki_photos', action: 'setup' });
    const { conversation: { topic_id: conversation } } = await api.view('conversation', { workspace_id: 'w1' });
    const command = async (kind, target, args, operation_id = crypto.randomUUID(), expected = {}) =>
      committed(await api.command({ v: 1, instance_id, operation_id, kind, target, args,
        expected: { authority: { authority_id, authority_epoch }, ...expected } }));
    const target = { page_id: seed.place };
    const visit = async path => {
      // Close the previous app before starting the next capture. WebKit
      // reports its cancelled in-flight views on document unload.
      page.off('pageerror', onError);
      await page.goto('about:blank');
      page.on('pageerror', onError);
      await page.goto(origin + '/?' + path);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    const frame = page.locator('.wiki-page-frame:visible');
    const header = frame.locator('.wiki-page .wiki-header-more:visible');
    const tile = page.locator('#topic-pins .topic-pin[data-kind=wiki_page]');
    const panel = tile.locator('.topic-pin-panel');
    const sheet = page.locator('.wiki-notes-editor');
    const firstAction = async (anchor, expected, next, name) => {
      await press(anchor);
      const items = page.locator('.message-menu-list:visible [role=menuitem]');
      await items.first().waitFor();
      const labels = await items.evaluateAll(buttons => buttons.map(el => el.ariaLabel || el.textContent.trim()));
      row[name] = labels;
      await capture(name);
      if (before && name !== 'notebook') assert.ok(!labels.includes(expected));
      else {
        assert.equal(labels[0], expected);
        assert.ok(labels.some(label => label.startsWith(next)), JSON.stringify(labels));
      }
      return items.first();
    };
    const change = async (topic_id, pinned, button, kind = 'wiki_page') => {
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith('/api/command') && res.request().postDataJSON()?.kind === 'topic_pin.set'),
        press(button),
      ]);
      const request = response.request().postDataJSON();
      assert.equal(committed(await response.json()).changed, true);
      assert.deepEqual(request.args, { kind, pinned });
      assert.deepEqual(request.target, kind === 'page' ? { topic_id, item_id: seed.note } : { topic_id, ...target });
      row.writes.push({ target: request.target, args: request.args });
      await page.locator('#topic-pins .topic-pin[data-kind=' + kind + ']').waitFor({ state: pinned ? 'attached' : 'detached' });
    };
    const feed = () => press(page.getByRole('tab', { name: /^Feed/ }));
    const open = async () => {
      await press(tile.locator('.topic-pin-open'));
      await panel.getByText('The tide exposed the new pier footings').waitFor();
      assert.doesNotMatch(await panel.innerText(), /Notes from the pier/);
    };
    const wiki = async path => {
      await visit(path);
      await press(page.getByRole('tab', { name: /^Knowledge/ }));
      await press(page.locator('.topic-wiki-choice').filter({ hasText: 'Photo Field Guide' }));
      const place = frame.locator('.wiki-contents-row').filter({ hasText: 'West Pier' });
      await place.waitFor({ state: 'attached' });
      if (phone && !await place.isVisible()) await press(frame.getByRole('button', { name: /Contents/ }));
      await press(place);
      await frame.getByRole('heading', { name: 'West Pier', exact: true }).waitFor();
    };
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await wiki('topic=t1');
    row.served = await verifyPencilBuild(page, build);
    const headerChoice = await firstAction(header, 'Pin to top', 'Copy link', 'header');
    if (before) {
      await page.keyboard.press('Escape');
    } else {
      await change('t1', true, headerChoice);
      await change('t1', false, await firstAction(header, 'Unpin', 'Copy link', 'unpin'));
    }
    await press(frame.getByRole('tab', { name: 'Notes', exact: true }));
    await sheet.getByLabel('Notebook writing', { exact: true }).waitFor();
    if (!phone) await press(sheet.getByRole('button', { name: 'Pop out into a window', exact: true }));
    const notes = phone ? sheet : page.locator('.floating-window[data-notebook-page]');
    const windowChoice = await firstAction(notes.getByRole('button', { name: 'This page', exact: true }),
      'Pin to top', 'Copy text', 'notes');
    if (!before) {
      await change('t1', true, windowChoice);
      if (!phone) {
        await press(notes.getByRole('button', { name: 'Close, keeping your writing' }));
        await notes.waitFor({ state: 'hidden' });
      }
      let reads = 0;
      page.on('request', req => {
        if (req.url().endsWith('/api/view') && req.method() === 'POST' && req.postDataJSON()?.name === 'knowledge_page') reads++;
      });
      await visit('topic=t1');
      await tile.locator('.topic-pin-thumbnail img[data-pin-picture-ready]').waitFor();
      assert.equal(await tile.locator('.topic-pin-kind').innerText(), 'Place');
      assert.equal(reads, 0);
      await capture('strip');
      // The API editor deletes and restores the only pinned page. Keep
      // this same Feed visible, without ever clicking into Knowledge.
      const strip = page.locator('#topic-pins');
      const feedDocument = await page.evaluateHandle(() => document);
      row.restores = [];
      for (let cycle = 1; cycle <= 2; cycle++) {
        const operation = crypto.randomUUID();
        const deleted = await command('knowledge.page_retire', target, {}, operation);
        assert.equal(deleted.changed, true);
        await tile.waitFor({ state: 'detached' });
        await strip.waitFor({ state: 'hidden' });
        assert.equal(await strip.locator('.topic-pin').count(), 0);
        await capture('deleted-' + cycle);
        const restored = await command('knowledge.page_restore', { ...target, operation_id: operation }, {},
          crypto.randomUUID(), { page_revision: deleted.page_revision });
        assert.equal(restored.changed, true);
        await tile.locator('.topic-pin-thumbnail img[data-pin-picture-ready]').waitFor();
        assert.equal(await tile.locator('.topic-pin-title').innerText(), 'West Pier');
        assert.ok(await feedDocument.evaluate(doc => doc === document && doc.visibilityState === 'visible'));
        assert.equal(reads, 0);
        await capture('restored-' + cycle);
        row.restores.push(restored.page_id);
      }
      await feedDocument.dispose();
      await open();
      assert.equal(reads, 1);
      await tile.locator('.topic-pin-line').waitFor({ state: 'hidden' });
      await capture('panel');
      await press(panel.locator('.topic-pin-fold'));
      await open();
      await openPinMenu(panel, press);
      await change('t1', false, page.getByRole('menuitem', { name: 'Unpin', exact: true }));
      await change('t1', true, page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true }));
      await open();
      await press(panel.getByText('Open page ›'));
      await frame.getByRole('heading', { name: 'West Pier', exact: true }).waitFor();
    }
    // The same Notes page opened independently is a Notebook item.
    assert.deepEqual(row.errors, []);
    await visit('conversation=w1');
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    if (phone) await press(page.getByRole('button', { name: /^Show all 9$/ }));
    await press(page.locator('#knowledge-grid [data-page-id="' + seed.note + '"]'));
    await press(page.locator('.knowledge-panels').getByText('Open page ›', { exact: true }));
    const source = page.locator('.notebook-sheet:visible, .floating-window[data-notebook-page]:visible');
    await change(conversation, true, await firstAction(source.getByRole('button', { name: 'This page', exact: true }),
      'Pin to top', 'Copy text', 'notebook'), 'page');
    await press(source.locator('.notebook-sheet-close:visible, [aria-label="Close, keeping your writing"]:visible').first());
    await source.waitFor({ state: 'hidden' });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await wiki('conversation=w1');
    const conversationChoice = await firstAction(header, 'Pin to top', 'Copy link', 'conversation');
    if (before) {
      await page.keyboard.press('Escape');
      await feed();
    } else {
      await change(conversation, true, conversationChoice);
      await feed();
      await open();
      await capture('conversation-panel');
      await command('knowledge.page_rename', target, { name: 'North Pier' });
      await panel.locator('.topic-pin-heading').filter({ hasText: 'North Pier' }).waitFor();
      await press(panel.locator('.topic-pin-fold'));
      await tile.locator('.topic-pin-title').filter({ hasText: 'North Pier' }).waitFor();
      await capture('renamed');
      const note = await api.view('memory_current', { item_id: seed.note });
      committed(await control({ method: 'wiki_photos', action: 'remove_hero', note: seed.note, revision: note.source_ref.revision }));
      await tile.locator('.topic-pin-thumbnail').waitFor({ state: 'hidden' });
      await tile.locator('.topic-pin-icon > .glyph').waitFor();
      await capture('glyph');
      await command('knowledge.page_retire', target, {});
      await tile.waitFor({ state: 'detached' });
      await page.locator('#topic-pins .topic-pin[data-kind=page] .topic-pin-title').waitFor();
      row.live = 'Renamed, lost hero, and retired in Conversation. Notebook remains.';
    }
    // WebKit may report one delayed dock resize while returning from the
    // standalone Notebook to Conversation (see knowledge_shelf_1510_native).
    // Preserve that exact notice in both reports. Fail any other error.
    if (engine === 'webkit' && !phone && row.errors.length) {
      assert.deepEqual(row.errors, ['ResizeObserver loop completed with undelivered notifications.']);
      row.dockNotice = row.errors.pop();
    }
    assert.deepEqual(row.errors, []);
    console.log(key, 'passed');
  } catch (error) {
    console.error(key, row.errors, await page.locator('body').innerText().then(text => text.slice(0, 650)));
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
  for (const width of [390, 1440]) for (const look of ['black', 'paper']) {
    if (!only || only === width + '-' + look) await check(width, look);
  }
} finally { await browser.close(); }
