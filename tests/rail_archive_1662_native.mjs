import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [engine, out, side = 'candidate'] = process.argv.slice(2);
const build = pencilBuild(['aim.css', 'outline-menus.mjs', 'folder-selection.mjs', 'pane-keys.mjs',
  ...(side.startsWith('base') ? [] : ['rail-archive.mjs'])]);
const playwright = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser, page;
const commands = [], errors = [];
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

try {
  const { origin, actor } = await control({ method: 'ready' });
  const topics = ['Alpine', 'Beacon', 'Cedar', 'Departures', 'Errors'].map(title => ({ id: 'rail-' + title.toLowerCase(), title }));
  (await control({ method: 'navigation_topics', topics })).forEach(committed);
  const make = async (name, args = {}) => committed(await control({ method: 'folder', kind: 'folder.create',
    target: { workspace_id: 'w1' }, operation_id: 'rail-' + name, args: { name, ...args } })).folder.id;
  const root = await make('Trips');
  const child = await make('Bookings', { parent_id: root, topic_ids: [topics[3].id] });
  const shortcutFolder = await make('Shortcuts');
  committed(await control({ method: 'folder', kind: 'folder.place', target: { workspace_id: 'w1' },
    operation_id: 'place-shortcut', args: { mode: 'alias', dest: shortcutFolder, topic_ids: [topics[3].id] } }));
  const longName = 'SeptemberReservationsAndTravelItinerary'.padEnd(40, 's');
  assert.equal(longName.length, 40);
  const longFolder = await make(longName, { topic_ids: [topics[4].id] });
  const read = async index => (await control({ method: 'agent_view', actor, name: 'topic',
    args: { topic_id: topics[index].id } })).topic.archived;
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  if (engine === 'webkit') await page.addInitScript(() => {
    localStorage.setItem('theseus-look', 'black');
  });
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => errors.push(error.message));
  const observeCommand = request => {
    if (!request.url().endsWith('/api/command')) return;
    const { kind, args, target } = request.postDataJSON();
    if (['folder.delete','folder.edit_undo','topic.update'].includes(kind)) commands.push({ kind, args, target });
  };
  page.on('request', observeCommand);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const served = await verifyPencilBuild(page, build);
  const rail = page.locator('#outline .ol-outcome[data-workspace-id=w1]');
  const disclosure = rail.locator('.ol-disclosure').first();
  if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  const row = index => rail.locator('a.nav-item[data-topic-id="' + topics[index].id + '"]').first();
  const folder = id => rail.locator('.ol-folder[data-folder-id="' + id + '"] > .ol-folder-name');
  const modifier = await page.evaluate(() => /mac/i.test(navigator.userAgentData?.platform || navigator.platform) ? 'Meta' : 'Control');
  const shortcut = modifier + '+Backspace';
  const toast = page.locator('.kept-dossier-toast').filter({ has: page.getByRole('button', { name: 'Undo', exact: true }) }).last();
  const fits = async status => {
    await status.waitFor();
    assert.ok(await status.evaluate(el => {
      const box = el.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 &&
        box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
    }), await status.innerText());
  };
  const check = async (words, shot) => {
    await toast.getByText(words, { exact: true }).waitFor();
    if (['folder', 'keyboard-folder', 'mixed', 'phone-folder'].includes(shot)) await folder(root).waitFor({ state: 'detached' });
    await fits(toast.getByRole('status'));
    if (shot === 'keyboard-folder') {
      await focus(folder(shortcutFolder));
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      assert.ok(await folder(shortcutFolder).evaluate(el => el.matches(':focus-visible') &&
        getComputedStyle(el).outlineStyle !== 'none'), 'The next folder has a visible keyboard ring');
    }
    await page.screenshot({ path: out + '/' + shot + '.png' });
  };
  const undo = async () => toast.getByRole('button', { name: 'Undo', exact: true }).click();
  const focus = async target => {
    await target.waitFor();
    await target.and(page.locator(':focus')).waitFor();
  };
  const menu = page.getByRole('menu', { name: 'This folder', exact: true });
  const checkDescriptions = async () => {
    await menu.getByText('Its topics and subfolders move up to the top level.', { exact: true }).waitFor();
    await menu.getByText('Also archives the topics inside.', { exact: true }).waitFor();
  };
  const checkLong = async layout => {
    await folder(longFolder).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: /^Delete folder/ }).click();
    await folder(longFolder).waitFor({ state: 'detached' });
    await check('Deleted “' + longName + '” · archived 1 topic', layout + '-long');
    await undo();
    await folder(longFolder).waitFor();
    await folder(longFolder).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: /^Ungroup/ }).click();
    await folder(longFolder).waitFor({ state: 'detached' });
    await check('Ungrouped “' + longName + '” · 1 topic moved up', layout + '-ungroup');
    await undo();
    await folder(longFolder).waitFor();
    assert.equal(await read(4), false);
  };
  await row(0).waitFor();
  await folder(root).waitFor();
  if (side.startsWith('base')) {
    await row(0).press(shortcut);
    await folder(root).click({ button: 'right' });
    await menu.waitFor();
    assert.equal(await menu.getByRole('menuitem', { name: /^Ungroup/ }).count(), 0);
    assert.equal(await read(0), false);
    assert.deepEqual(commands, []);
    await page.screenshot({ path: out + '/before.png' });
    console.log(engine, 'Control left the topic unarchived and lacked Ungroup.');
  } else {
    await row(0).press((modifier === 'Meta' ? 'Control' : 'Meta') + '+Backspace');
    await row(0).press(modifier + '+Shift+Backspace');
    await folder(root).click({ button: 'right' });
    await menu.waitFor();
    await row(0).press(shortcut);
    await page.keyboard.press('Escape');
    await folder(root).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Rename folder' }).click();
    await rail.locator('input:focus').press(shortcut);
    await page.keyboard.press('Escape');
    assert.deepEqual(commands, []);
    await row(0).press(shortcut);
    await check('Archived “Alpine”', 'single');
    await row(0).waitFor({ state: 'hidden' });
    await focus(rail.locator('a.nav-item[data-topic-id=t1]').first());
    assert.equal(await read(0), true);
    const archived = rail.locator('.ol-footer-control[aria-label^="Archived"]:visible').last();
    await archived.click();
    const old = rail.locator('[data-topic-group="archived"] a[data-topic-id="rail-alpine"]');
    await old.waitFor();
    const beforeOld = commands.length;
    await old.press(shortcut);
    await check('Archived “Alpine”', 'archived-row');
    assert.equal(commands.length, beforeOld);
    await archived.click();
    await undo();
    await focus(row(0));
    assert.equal(await read(0), false);

    await folder(root).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: /^Ungroup/ }).waitFor();
    await menu.getByText(modifier === 'Meta' ? '⌘⌫' : 'Ctrl+Backspace', { exact: true }).waitFor();
    await checkDescriptions();
    await page.screenshot({ path: out + '/folder-menu.png' });
    await menu.getByRole('menuitem', { name: /^Delete folder/ }).click();
    await check('Deleted “Trips” · archived 1 topic', 'folder');
    assert.equal(await read(3), true);
    assert.deepEqual(commands.at(-1).args, { archive_topics: true });
    await undo();
    await focus(folder(root));
    assert.equal(await read(3), false);

    await folder(root).press(shortcut);
    await check('Deleted “Trips” · archived 1 topic', 'keyboard-folder');
    await undo();
    await focus(folder(root));
    assert.equal(await read(3), false);

    // Hold the inverse while the person starts writing. Check keyboard
    // input after the restored row renders, without refocusing the editor.
    await folder(root).press(shortcut);
    await folder(root).waitFor({ state: 'detached' });
    await focus(folder(shortcutFolder));
    const isInverse = request => request.url().endsWith('/api/command') &&
      request.postDataJSON().kind === 'folder.edit_undo';
    let resume;
    const held = new Promise(resolve => { resume = resolve; });
    const delay = async route => {
      if (isInverse(route.request())) await held;
      await route.continue();
    };
    await page.route('**/api/command', delay);
    const composer = page.locator('#inline-writing-body');
    try {
      await Promise.all([page.waitForRequest(isInverse), undo()]);
      if (!await composer.isVisible()) await page.locator('#new-message').click();
      await composer.fill('Still writing');
    } finally {
      resume();
    }
    await folder(root).waitFor();
    await page.getByText('Restored.', { exact: true }).last().waitFor();
    await page.unroute('**/api/command', delay);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await page.keyboard.insertText(' after Undo');
    assert.equal(await composer.inputValue(), 'Still writing after Undo');
    assert.ok(await composer.evaluate(el => el === document.activeElement));
    assert.equal(await read(3), false);
    await page.screenshot({ path: out + '/undo-composer.png' });
    await composer.fill('');
    console.log(engine, 'A delayed folder inverse preserved typing in the composer.');

    await row(1).click({ modifiers: [modifier] });
    await row(2).click({ modifiers: [modifier] });
    await row(2).press(shortcut);
    await check('Archived 2 topics', 'topics');
    assert.equal(await read(1), true);
    assert.equal(await read(2), true);
    await undo();
    await focus(row(2));
    assert.equal(await read(1), false);
    assert.equal(await read(2), false);

    await folder(root).click({ modifiers: [modifier] });
    await row(1).click({ modifiers: [modifier] });
    assert.equal(await folder(root).getAttribute('aria-selected'), 'true');
    await row(1).press(shortcut);
    await check('Archived 2 topics, deleted 2 folders', 'mixed');
    assert.equal(await read(1), true);
    assert.equal(await read(3), true);
    await undo();
    await focus(row(1));
    assert.deepEqual(commands.slice(-2).map(c => c.kind), ['folder.edit_undo', 'topic.update']);
    assert.equal(await read(1), false);
    assert.equal(await read(3), false);
    await folder(root).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: /^Ungroup/ }).click();
    await folder(child).waitFor();
    await check('Ungrouped “Trips” · 1 folder moved up', 'ungroup');
    assert.deepEqual(commands.at(-1).args, {});
    assert.equal(await read(3), false);
    await undo();
    await folder(root).waitFor();
    console.log(engine, 'Single, multi, nested folder twice, mixed archive, ordered Undo and Ungroup passed.');
    await page.locator('#settings-open').click();
    await page.locator('button[data-section="Keyboard shortcuts"]').click();
    await page.locator('#keyboard-shortcuts').getByText('⌘⌫ · Ctrl+Backspace', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: out + '/help.png' });
    await page.keyboard.press('Escape');

    await folder(root).press('ArrowRight');
    await folder(child).waitFor();
    await folder(child).press('ArrowRight');
    await row(3).waitFor();
    await row(3).press(shortcut);
    await check('Archived “Departures”', 'nested-topic');
    await row(3).waitFor({ state: 'hidden' });
    await undo();
    await focus(row(3));
    console.log(engine, 'Nested topic focus and help passed.');

    await row(2).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
    await check('Archived “Cedar”', 'context');
    await undo();
    await focus(row(2));

    await row(1).click();
    await page.waitForURL(url => url.searchParams.get('topic') === topics[1].id);
    await page.locator('body[data-ready=true]').waitFor();
    await row(1).press(shortcut);
    await page.waitForURL(url => !url.searchParams.has('topic'));
    await check('Archived “Beacon”', 'active');
    await undo();
    await focus(row(1));
    assert.equal(await read(1), false);
    console.log(engine, 'Single context menu and archiving the active topic passed.');

    await checkLong('desktop');
    await page.setViewportSize({ width: 390, height: 844 });
    if (!await rail.isVisible()) await page.locator('#rail-open').click();
    const beforePhone = commands.length;
    await folder(root).press(shortcut);
    await folder(root).click({ button: 'right' });
    await menu.waitFor();
    assert.equal(commands.length, beforePhone);
    assert.doesNotMatch(await menu.innerText(), /⌘⌫|Ctrl\+Backspace/);
    await checkDescriptions();
    await page.screenshot({ path: out + '/phone-menu.png' });
    await menu.getByRole('menuitem', { name: /^Delete folder/ }).click();
    await check('Deleted “Trips” · archived 1 topic', 'phone-folder');
    await undo();
    await folder(root).waitFor();
    assert.equal(await read(3), false);
    await checkLong('phone');
    console.log(engine, 'Phone menu and 40-character names fit at both widths.');

    // Exercise the web platform branch even on a Mac test host.
    const other = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    other.on('pageerror', error => errors.push(error.message));
    other.setDefaultTimeout(9000);
    await other.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Linux' } });
      Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64' });
    });
    other.on('request', observeCommand);
    await other.goto(origin + '/?topic=' + topics[3].id);
    await other.locator('body[data-ready=true]').waitFor();
    const otherRail = other.locator('#outline .ol-outcome[data-workspace-id=w1]');
    const open = otherRail.locator('.ol-disclosure').first();
    if (await open.getAttribute('aria-expanded') === 'false') await open.click();
    const otherTrips = otherRail.locator('.ol-folder[data-folder-id="' + root + '"] > .ol-folder-name');
    const start = commands.length;
    await otherTrips.press('Control+Backspace');
    await other.waitForURL(url => url.searchParams.get('workspace') === 'w1');
    const notice = other.locator('.kept-dossier-toast');
    await fits(notice.getByText('Deleted “Trips” · archived 1 topic', { exact: true }));
    await other.screenshot({ path: out + '/open-folder.png' });
    assert.deepEqual(commands.slice(start).map(command => command.kind), ['folder.delete']);
    await notice.getByRole('button', { name: 'Undo', exact: true }).click();
    await otherTrips.and(other.locator(':focus')).waitFor();
    assert.equal(await read(3), false);
    console.log(engine, 'An open home closed into its outcome and retained one folder Undo.');
    await otherTrips.click({ button: 'right' });
    await other.getByRole('menu').getByText('Ctrl+Backspace', { exact: true }).waitFor();
    await other.screenshot({ path: out + '/off-mac-menu.png' });
    await other.keyboard.press('Escape');
    const alpine = otherRail.locator('a.nav-item[data-topic-id=rail-alpine]').first();
    await alpine.press('Control+Backspace');
    await notice.getByText('Archived “Alpine”', { exact: true }).waitFor();
    await other.screenshot({ path: out + '/off-mac.png' });
    await notice.getByRole('button', { name: 'Undo', exact: true }).click();
    await alpine.and(other.locator(':focus')).waitFor();
    assert.equal(await read(0), false);
    console.log(engine, 'Ctrl+Backspace and Undo under a Linux platform override passed.');

    await page.setViewportSize({ width: 1280, height: 900 });
    await folder(root).click({ modifiers: [modifier] });
    await folder(shortcutFolder).click({ modifiers: [modifier] });
    await folder(root).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Delete selected folders', exact: true }).click();
    await check('Archived 1 topic, deleted 3 folders', 'shared');
    const refused = commands.at(-2).target.folder_id === root ? 'Trips' : 'Shortcuts';
    await undo();
    await page.getByText('Restored 1 of 2 changes. Couldn’t restore “' + refused + '”.', { exact: true }).waitFor();
    await fits(page.locator('.kept-dossier-toast').getByRole('status').filter({ hasText: 'Restored 1 of 2 changes.' }));
    await page.screenshot({ path: out + '/partial.png' });
    assert.deepEqual(commands.slice(-2).map(command => command.kind), ['folder.edit_undo', 'folder.edit_undo']);
    console.log(engine, 'The shared placement conflict named the refused folder.');
  }
  assert.deepEqual(errors, []);
  await writeFile(out + '/results.json', JSON.stringify({ engine, version: browser.version(), side, served, commands, errors }, null, 2));
} catch (error) {
  console.error(commands, errors);
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
