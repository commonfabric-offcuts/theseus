// Trusted desktop browser input on scratch Core and the stamped startup build.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['menu-door.mjs', 'archive-shelf.mjs', 'archive-trash.mjs', 'dossier-tag-folds.mjs',
  'outline-menus.mjs', 'open-dossiers.mjs', 'workspace-links.mjs', 'image-rail-menu.mjs',
  'things-rail.mjs', 'dossier-selection.mjs', 'dossier-set-menu.mjs', 'dossier-tag-picker.mjs', 'message-menu.mjs', 'stack-feed.mjs', 'notebook-delete-ui.mjs',
  'aim.css', 'rails.css']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--images', '--media']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, build, observations: [], cleanup: {} };
let browser;

async function titlePoint(locator, select = false) {
  await locator.scrollIntoViewIfNeeded();
  return locator.evaluate((node, select) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const word = text.textContent.match(/\p{L}{3,}/u);
      if (!word) continue;
      const range = document.createRange();
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      const box = range.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      if (select) {
        document.getSelection().removeAllRanges();
        document.getSelection().addRange(range);
      }
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, word: String(range) };
    }
    throw new Error('Expected a visible title');
  }, select);
}

try {
  const { origin, actor, instance_id, token } = await control({ method: 'ready' });
  const topic = 't1', notebook = 'secondary-menu-notebook', notebookToDelete = 'notebook-undo-target';
  const link = origin + '/?topic=t1&link=secondary';
  let operation = 0;
  const commit = async args => {
    const receipt = await control({ topic_id: topic, sender: actor, operation_id: '218-' + ++operation, ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (body, other) => commit({ method: 'agent_message', source: 'topic', body, read: true,
    divergence_reason: 'Separate secondary-menu fixture dossier', ...other });
  const act = (kind, result, args) => commit({ method: 'stack_act', kind, message_id: result.message_id, args });
  const view = (name, args = {}) => control({ method: 'agent_view', actor, name, args: { topic_id: topic, ...args } });
  const tagged = await post('Tagged route');
  await act('stack.tag', tagged, { name: 'Trail', applied: true });
  const inFeed = await post('Dossier to open');
  const archived = await post('Archived field notes');
  const recent = await view('topic_messages', { direction: 'before', limit: 30 });
  await act('stack.aside', archived, { through: recent.items.find(item => item.id === archived.message_id).seq });
  const trashed = await post('Trashed field notes');
  await act('stack.trash', trashed, { trashed: true });
  await post('Photo for the menus', { attachments: [{ name: 'rail-secondary.png', image: 'screen.png' }] });
  await commit({ method: 'agent_page', item_id: notebook, title: 'Route notebook', body: 'Notes for the trail.' });
  await commit({ method: 'agent_page', item_id: notebookToDelete, title: 'Undo target notebook', body: 'These words return.' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init?.headers, Origin: origin } }));
  const boot = await api.bootstrap();
  const linkReceipt = await api.command({ v: 1, instance_id, operation_id: '218-link', kind: 'workspace.link_set',
    target: { workspace_id: 'w1' }, expected: { authority: { authority_id: boot.authority.authority_id,
      authority_epoch: boot.authority.authority_epoch }, link_revision: 0 },
    args: { url: link, title: 'Trail reference', removed: false } });
  assert.equal(linkReceipt.status, 'committed', JSON.stringify(linkReceipt));

  const cases = [
    { name: 'Tags', selector: `#things a[data-tag-dossier="${tagged.message_id}"]`, text: true,
      fold: '#things details[data-tag-fold="name:trail"]' },
    { name: 'Notebook', selector: `#things a[href*="${notebook}"]`, text: true },
    { name: 'Images', selector: '#things a[data-rail-image][title*="rail-secondary.png"]', needsTab: true },
    { name: 'Links', selector: `#things a[data-outcome-link][href="${link}"]`, text: true, needsTab: true },
    { name: 'Open Dossiers', selector: `#things button[data-open-dossier="${inFeed.message_id}"]`, text: true,
      fold: '#things details[data-key=dossiers]' },
    { name: 'Trash', selector: `#things li[data-id="${trashed.message_id}"] .archive-trash-action`, text: true,
      fold: '#things .archive-trash' },
    { name: 'Archived', selector: `#things button.shelf-dossier[data-id="${archived.message_id}"]`, text: true },
  ];
  browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  report.version = browser.version();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  await context.addInitScript(() => {
    window.railObservation = { events: [], menus: [] };
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async text => { window.copiedDossierLinks = text; },
    } });
    const active = new Map();
    const add = document.addEventListener.bind(document);
    const remove = document.removeEventListener.bind(document);
    const track = (kind, listener, options, adding) => {
      const key = kind + Boolean(typeof options === 'object' ? options.capture : options);
      const listeners = active.get(key) ?? new Set();
      if (adding) listeners.add(listener);
      else listeners.delete(listener);
      active.set(key, listeners);
    };
    document.addEventListener = (kind, listener, options) => { track(kind, listener, options, true); return add(kind, listener, options); };
    document.removeEventListener = (kind, listener, options) => { track(kind, listener, options, false); return remove(kind, listener, options); };
    window.menuListenerCount = () => ['pointerdowntrue', 'scrolltrue', 'focusinfalse'].flatMap(key =>
      [...active.get(key) ?? []].filter(listener => ['cancelPendingSet', 'outside', 'scrolled', 'unfocused'].includes(listener.name))
        .map(listener => key + ':' + listener.name));
    for (const kind of ['pointerdown', 'contextmenu', 'pointerup', 'click']) {
      document.addEventListener(kind, event => {
        const { type, button, ctrlKey, metaKey, shiftKey, pointerId, detail, isTrusted, target } = event;
        const note = { type, button, ctrlKey, metaKey, shiftKey, pointerId, detail, isTrusted,
          target: target.localName + '.' + target.className, inRow: Boolean(window.railTestSelector && target.closest(window.railTestSelector)),
          selection: String(document.getSelection()) };
        window.railObservation.events.push(note);
        setTimeout(() => { note.prevented = event.defaultPrevented; }, 0);
      }, true);
    }
    new MutationObserver(mutations => {
      for (const mutation of mutations) for (const node of mutation.addedNodes) {
        if (node.matches?.('.message-menu-list')) window.railObservation.menus.push(node.getAttribute('aria-label'));
      }
    }).observe(document, { subtree: true, childList: true });
  });
  const page = await context.newPage(), pageErrors = [], commands = [], documents = [], selections = [], batches = [], pageSelections = [];
  page.setDefaultTimeout(4500);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
    const path = new URL(request.url()).pathname;
    if (path === '/api/command') {
      const body = request.postDataJSON();
      commands.push(body?.kind);
      if (body?.kind.startsWith('stack.batch')) batches.push(body);
    }
    if (path === '/api/view') {
      const body = request.postDataJSON();
      if (body?.name === 'dossier_selection') selections.push(body.args);
      if (body?.name === 'memory_selection') pageSelections.push(body.args);
    }
  });
  const menu = page.locator('.message-menu-list[role=menu]');
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const commandAfter = async (press, matches) => {
    const waiting = page.waitForResponse(reply => reply.request().url().endsWith('/api/command') &&
      matches(reply.request().postDataJSON()), { timeout: 4500 });
    await press();
    const reply = await waiting;
    const receipt = await reply.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return { request: reply.request().postDataJSON(), receipt };
  };
  const start = async () => {
    await page.goto(origin + '/?topic=' + topic);
    await ready();
  };
  await start();
  report.served = await verifyPencilBuild(page, build);
  const idleListeners = await page.evaluate(() => window.menuListenerCount());
  {
    const rail = page.locator('#things');
    const notebookRows = rail.locator('a[data-page-id]');
    const fileRows = rail.locator('.things-sec[data-key=images] a:is([data-rail-image],[data-rail-file])');
    const linkRows = rail.locator('a[data-outcome-link]');
    const selected = rail.locator('a[aria-selected=true]');
    const count = key => rail.locator(`.things-sec[data-key=${key}] .sum`);
    const observedClick = async (row, options) => {
      const at = await page.evaluate(() => window.railObservation.events.length);
      await row.click(options);
      await page.waitForFunction(at => typeof window.railObservation.events.slice(at)
        .find(event => event.type === 'click')?.prevented === 'boolean', at);
      return page.evaluate(at => window.railObservation.events.slice(at).find(event => event.type === 'click')?.prevented, at);
    };
    const clear = async () => {
      await page.keyboard.press('Escape');
      assert.equal(await rail.getAttribute('aria-multiselectable'), null);
    };
    const startSet = async row => {
      await row.focus();
      await page.keyboard.press('Shift+ArrowDown');
    };
    const picture = index => ({ name: `selection-file-${index}.png`, image: 'screen.png' });
    await post('Files for row selection', { attachments: Array.from({ length: 7 }, (_, i) => picture(i)) });
    const setLink = async (url, title, revision = 0, removed = false) => {
      const receipt = await api.command({ v: 1, instance_id, operation_id: '244-link-' + ++operation,
        kind: 'workspace.link_set', target: { workspace_id: 'w1' },
        expected: { authority: { authority_id: boot.authority.authority_id,
          authority_epoch: boot.authority.authority_epoch }, link_revision: revision },
        args: { url, title, removed } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.link.revision;
    };
    const linkURLs = Array.from({ length: 101 }, (_, i) => origin + '/?topic=t1&selection-link=' + i);
    let lastRevision;
    for (const [i, url] of linkURLs.entries()) lastRevision = await setLink(url, 'Selection link ' + i);
    const links = rail.locator('a[data-outcome-link][href*="selection-link="]');
    await links.nth(100).waitFor();
    assert.deepEqual(await page.evaluate(() => window.menuListenerCount()), idleListeners, 'idle redraw installs no document listener');
    assert.equal(await rail.locator('[aria-selected]').count(), 0);
    const idleSelectionReads = selections.length;
    const narrowDown = { modifiers: ['Shift'] };
    for (const row of [notebookRows.first(), fileRows.first(), links.first()]) {
      assert.equal(await observedClick(row, narrowDown), false,
        'idle Shift-click belongs to the browser for ' + await row.getAttribute('href'));
      for (const tab of context.pages().filter(tab => tab !== page)) await tab.close();
      const opened = context.waitForEvent('page', { timeout: 4500 });
      await row.click({ modifiers: ['Meta'] });
      const tab = await opened;
      await tab.close();
      assert.equal(await rail.getAttribute('aria-multiselectable'), null);
    }
    await startSet(notebookRows.first());
    assert.equal(await count('notebook').getAttribute('data-dossier-selection-count'), '2 selected');
    await notebookRows.nth(1).click({ modifiers: ['Meta'] });
    assert.equal(await selected.count(), 1);
    assert.equal(await page.locator('#notebook-sheet-dialog[open]').count(), 0);
    await clear();

    await fileRows.nth(6).waitFor();
    const columns = await fileRows.evaluateAll(rows => rows.filter(row =>
      Math.abs(row.getBoundingClientRect().top - rows[0].getBoundingClientRect().top) < .5).length);
    assert.ok(columns > 1 && await fileRows.count() >= 2 * columns);
    await startSet(fileRows.first());
    assert.equal(await selected.count(), 2 * columns, 'Shift+Down selects two complete visual file rows');
    assert.equal(await fileRows.nth(columns).evaluate(row => row === document.activeElement), true);
    await page.keyboard.press('Shift+ArrowUp');
    assert.equal(await selected.count(), columns, 'Shift+Up shrinks the selection by a full file row');
    await clear();

    const identity = await links.first().getAttribute('href');
    assert.equal(identity, linkURLs.at(-1));
    await startSet(links.first());
    assert.equal(await count('previews').getAttribute('data-dossier-selection-count'), '2 selected');
    const tabsBefore = context.pages().length, documentsBefore = documents.length;
    assert.equal(await observedClick(links.nth(99), narrowDown), true);
    assert.equal(await selected.count(), 100);
    assert.equal(await count('previews').getAttribute('data-dossier-selection-count'), '100 selected · limit 100');
    assert.equal(await observedClick(links.nth(100), { modifiers: ['Meta'] }), true);
    assert.equal(await links.nth(100).getAttribute('aria-selected'), 'false', '101st distinct target is refused');
    assert.equal(await selected.count(), 100);
    assert.equal(context.pages().length, tabsBefore);
    assert.equal(documents.length, documentsBefore);
    const revision = await setLink(identity, 'Renamed selected link', lastRevision);
    const renamed = page.getByRole('treeitem', { name: 'Renamed selected link' });
    await renamed.waitFor();
    assert.equal(await renamed.getAttribute('aria-selected'), 'true', 'a new DOM row keeps its URL selection');
    await setLink(identity, 'Renamed selected link', revision, true);
    await renamed.waitFor({ state: 'detached' });
    assert.equal(await selected.count(), 99, 'a removed URL drops out of the set');
    const selectedLink = links.first();
    await selectedLink.focus();
    await page.keyboard.press('Shift+F10');
    await menu.getByText('99 links selected', { exact: true }).waitFor();
    await menu.getByRole('menuitem', { name: 'Remove 99 from Links (for everyone)', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await rail.getAttribute('aria-multiselectable'), 'true');
    const middle = context.waitForEvent('page', { timeout: 4500 });
    await selectedLink.click({ button: 'middle' });
    await (await middle).close();
    assert.equal(await rail.getAttribute('aria-multiselectable'), 'true');
    await clear();
    assert.equal(selections.length, idleSelectionReads, 'secondary selection and the Links menu do not query dossier capabilities');
    assert.deepEqual(await page.evaluate(() => window.menuListenerCount()), idleListeners, 'selection and menu teardown release document listeners');
    // WebKit can deliver the idle Shift windows after their click observer has
    // fired. Close those owned pages before the ordinary menu checks below.
    for (const tab of context.pages().filter(tab => tab !== page)) await tab.close();
    await page.bringToFront();

    if (engine === 'chromium') {
      for (const width of [1280, 390]) {
        for (const colorScheme of ['light', 'dark']) {
          await page.setViewportSize({ width, height: 900 });
          await page.emulateMedia({ colorScheme });
          await page.evaluate(light => {
            if (light) document.documentElement.dataset.look = 'paper';
            else delete document.documentElement.dataset.look;
          }, colorScheme === 'light');
          if (width === 390 && !await page.locator('html[data-things-open]').count())
            await page.locator('#things-open').click();
          for (const [key, label, rows] of [['notebook', 'notebook', notebookRows],
            ['images', 'files', fileRows], ['previews', 'links', links]]) {
            await startSet(rows.first());
            await count(key).scrollIntoViewIfNeeded();
            await rail.screenshot({ path: `${output}/selection-${label}-${width}-${colorScheme}.png` });
            await clear();
          }
        }
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    report.observations.push({ surface: 'Notebook, Files and Links selection',
      gesture: 'idle modified clicks, active range and toggle, file-grid rows, redraw, 100 limit, secondary menu Escape and middle-click' });
  }
  const prepare = async ({ selector, fold }) => {
    if (fold) {
      const section = page.locator(fold);
      await section.waitFor();
      await section.scrollIntoViewIfNeeded();
      if (!await section.evaluate(node => node.open)) {
        await section.locator(':scope > summary').click();
      }
    }
    const row = page.locator(selector).first();
    await row.waitFor();
    return row;
  };
  const state = () => page.evaluate(() => ({
    href: location.href, initiation: performance.timeOrigin,
    current: [...document.querySelectorAll('#things [aria-current], #outline a[aria-current]')]
      .map(node => [node.dataset.openDossier, node.getAttribute('href'), node.getAttribute('aria-current')]),
    sheet: Boolean(document.querySelector('#notebook-sheet-dialog[open]')),
    archived: [...document.querySelectorAll('.shelf-dossier')].map(row => row.dataset.id),
    trashed: [...document.querySelectorAll('.archive-trash li[data-id]')].map(row => row.dataset.id),
  }));
  const closeMenu = async () => {
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
  };
  const observe = async (test, gesture, expectedSelection) => {
    const result = { surface: test.name, gesture };
    report.observations.push(result);
    try {
      const row = await prepare(test);
      await page.evaluate(() => document.getSelection().removeAllRanges());
      const point = test.text ? await titlePoint(row, expectedSelection) : null;
      if (expectedSelection) assert.equal(await page.evaluate(() => String(document.getSelection())), point.word);
      if (gesture === 'Shift+F10') await row.focus();
      const before = await state(), requestCount = commands.length, documentCount = documents.length;
      await page.evaluate(selector => {
        window.railTestSelector = selector;
        window.railObservation = { events: [], menus: [] };
      }, test.selector);
      if (gesture === 'Shift+F10') await page.keyboard.press('Shift+F10');
      else {
        if (gesture === 'Control-click') await page.keyboard.down('Control');
        try {
          const button = gesture === 'secondary' ? 'right' : 'left';
          if (point) await page.mouse.click(point.x, point.y, { button });
          else await row.click({ button });
        } finally {
          if (gesture === 'Control-click') await page.keyboard.up('Control');
        }
      }
      if (!expectedSelection) await menu.waitFor({ state: 'visible', timeout: 1500 }).catch(() => {});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      Object.assign(result, await page.evaluate(() => ({
        ...window.railObservation, selection: String(document.getSelection()),
      })), {
        before, after: await state(), commands: commands.slice(requestCount),
        documents: documents.slice(documentCount), tabs: context.pages().length, openMenus: await menu.count(),
      });
      assert.deepEqual(result.after, before, 'same route, selection and dossier state');
      assert.deepEqual(result.commands, [], 'no row command');
      assert.deepEqual(result.documents, [], 'no document navigation');
      assert.equal(result.tabs, 1, 'no new tab');
      assert.equal(result.openMenus, expectedSelection ? 0 : 1);
      assert.equal(result.menus.length, expectedSelection ? 0 : 1, 'exact menu opening count');
      assert.equal(result.selection, expectedSelection ? point.word : '');
      if (gesture !== 'Shift+F10') {
        const delivered = result.events.filter(event => event.type === 'contextmenu');
        assert.equal(delivered.length, 1);
        assert.equal(delivered[0].isTrusted, true);
        assert.equal(delivered[0].prevented, !expectedSelection);
        if (gesture === 'Control-click' && engine === 'webkit') {
          const trailing = result.events.find(event => event.type === 'click');
          assert.ok(trailing?.isTrusted, 'WebKit delivered a trailing click');
          assert.ok(!trailing.inRow || trailing.prevented, 'the trailing click could not activate the row');
        }
      }
      if (!expectedSelection) await closeMenu();
    } catch (error) {
      result.error = error.stack;
      for (const extra of context.pages().filter(extra => extra !== page)) await extra.close();
      await start();
    }
  };
  for (const test of cases) {
    for (const gesture of ['secondary', 'Shift+F10', 'Control-click']) await observe(test, gesture, false);
  }

  if (!report.observations.some(entry => entry.error)) {
    await page.evaluate(() => document.getSelection().removeAllRanges());
    for (const test of cases.filter(entry => entry.needsTab)) {
      const row = await prepare(test);
      const opened = context.waitForEvent('page');
      await row.click({ modifiers: ['Meta'] });
      const tab = await opened;
      await tab.waitForLoadState();
      report.observations.push({ surface: test.name, gesture: 'Cmd-click', opened: tab.url() });
      await tab.close();
    }
    await (await prepare(cases[1])).click();
    await page.locator('#notebook-sheet-dialog[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#notebook-sheet-dialog[open]').waitFor({ state: 'hidden' });
    report.observations.push({ surface: 'Notebook', gesture: 'primary', opened: 'page sheet' });
    await (await prepare(cases.at(-1))).click();
    await page.locator(`#messages .reply-stack[data-stack="${archived.message_id}"]`).waitFor();
    report.observations.push({ surface: 'Archived', gesture: 'primary', restored: archived.message_id });
  }
  for (const selectingNotebook of [false, true]) {
    const foldCard = page.locator(`#messages .message-card[data-id="${inFeed.message_id}"]`);
    const readFold = async () => (await view('topic_messages', { message_ids: [inFeed.message_id] })).items[0].acts.folded;
    const readPage = () => control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: notebookToDelete } });
    const rail = page.locator('#things');
    const deleteRow = rail.locator(`a[data-page-id="${notebookToDelete}"]`);
    const sheet = page.locator('#notebook-sheet-dialog[open]');
    await foldCard.focus();
    const fold = await commandAfter(() => page.keyboard.press('x'), request => request.kind === 'message.fold');
    assert.equal(fold.receipt.result.message_id, inFeed.message_id);
    assert.equal(await readFold(), true);
    await deleteRow.focus();
    await page.keyboard.press('Shift+F10');
    const remove = await commandAfter(() => menu.getByRole('menuitem', { name: 'Delete page', exact: true }).click(),
      request => request.kind === 'memory.delete');
    assert.equal(remove.request.target.item_id, notebookToDelete);
    assert.equal(remove.request.args.deleted, true);
    await deleteRow.waitFor({ state: 'detached' });
    assert.equal(await rail.locator('[aria-selected=true]').count(), 0);
    if (selectingNotebook) {
      await rail.locator('a[data-page-id]').first().focus();
      await page.keyboard.press('Shift+ArrowDown');
      assert.equal(await rail.locator('a[data-page-id][aria-selected=true]').count(), 2);
      assert.equal(await rail.locator('a[data-page-id][aria-selected=true]:focus').count(), 1);
    } else {
      await page.locator(cases[1].selector).focus();
    }
    const restored = await commandAfter(() => page.keyboard.press('Meta+z'),
      request => ['memory.delete', 'message.fold'].includes(request.kind));
    const kind = selectingNotebook ? 'selected' : 'idle';
    assert.equal(restored.request.kind, 'memory.delete', `the ${kind} Notebook row dispatches to Notebook Undo`);
    assert.equal(restored.request.target.item_id, notebookToDelete);
    assert.equal(restored.request.args.deleted, false);
    assert.equal(await readFold(), true, 'Notebook Undo leaves the earlier feed fold alone');
    assert.equal((await readPage()).body, 'These words return.');
    await sheet.waitFor();
    if (selectingNotebook) await sheet.getByRole('button', { name: 'Close, keeping your writing' }).click();
    else await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    if (await rail.getAttribute('aria-multiselectable') === 'true') {
      await rail.locator('a[data-page-id][aria-selected=true]').first().focus();
      await page.keyboard.press('Escape');
      assert.equal(await rail.getAttribute('aria-multiselectable'), null);
    }
    await foldCard.focus();
    await commandAfter(() => page.keyboard.press('Meta+z'), request => request.kind === 'message.fold');
    assert.equal(await readFold(), false, 'the feed can still undo its own fold');
    report.observations.push({ surface: selectingNotebook ? 'Selected Notebook Undo' : 'Idle Notebook Undo',
      gesture: 'native delete then rail Undo restores the page before the earlier feed fold' });
  }
  assert.deepEqual(selections, [], 'ordinary menus and navigation never read a selection');
  assert.deepEqual(pageSelections, [], 'ordinary menus and navigation never read a page selection');
  assert.deepEqual(await page.evaluate(() => window.menuListenerCount()), idleListeners,
    'ordinary menus leave no extra document listeners');
  {
    const rail = page.locator('#things'), ownPages = ['245-first-page', '245-second-page'];
    const notebookAgent = 'fixture-notebook-agent';
    const row = id => rail.locator(`a[data-page-id="${id}"]`);
    const status = item_id => control({ method: 'agent_view', actor, name: 'memory_status', args: { item_id } });
    const foldCard = page.locator(`#messages .message-card[data-id="${inFeed.message_id}"]`);
    const readFold = async () => (await view('topic_messages', { message_ids: [inFeed.message_id] })).items[0].acts.folded;
    const selected = rail.locator('a[data-page-id][aria-selected=true]');
    const notice = rail.locator('.dossier-set-notice');
    for (const [index, item_id] of ownPages.entries()) {
      const receipt = await api.command({ v: 1, instance_id, operation_id: '245-own-' + index, kind: 'memory.create',
        target: { item_id, owner_scope: { kind: 'topic', id: topic } },
        expected: { authority: { authority_id: boot.authority.authority_id, authority_epoch: boot.authority.authority_epoch },
          item_revision: 0 },
        args: { title: ['Walk notes', 'Route checklist'][index], body: 'A page to keep or remove.', attachments: [], references: [] } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      await row(item_id).waitFor();
    }
    await commit({ method: 'outcome_change', workspace_id: 'w1', member: notebookAgent, present: true });
    await commit({ method: 'outcome_change', workspace_id: 'w1', owner: notebookAgent });
    assert.equal((await status(notebookToDelete)).reader_may_delete, false);
    assert.equal((await status(ownPages[0])).reader_may_delete, true);

    const openPageSet = async () => {
      const pages = rail.locator('a[data-page-id]');
      if (await selected.count()) {
        await selected.first().focus();
        await page.keyboard.press('Escape');
      }
      await pages.last().focus();
      await page.keyboard.press('Shift+ArrowUp');
      await page.keyboard.press('Shift+ArrowUp');
      const ids = await selected.evaluateAll(nodes => nodes.map(node => node.dataset.pageId));
      assert.equal(ids.length, 3);
      assert.ok(ownPages.every(id => ids.includes(id)), JSON.stringify(ids));
      await page.keyboard.press('Shift+F10');
      await menu.getByText('3 pages selected', { exact: true }).waitFor();
      await menu.getByRole('menuitem', { name: 'Delete 2 of 3', exact: true }).waitFor();
      assert.deepEqual(new Set(pageSelections.at(-1).item_ids), new Set(ids));
      return ids;
    };
    const ids = await openPageSet();
    await menu.getByRole('menuitem', { name: 'Copy links', exact: true }).click();
    const copied = await page.evaluate(() => window.copiedDossierLinks);
    assert.deepEqual(new Set(copied.split('\n').map(link => new URL(link).searchParams.get('page'))), new Set(ids));
    await openPageSet();
    await commandAfter(() => menu.getByRole('menuitem', { name: 'Star 3', exact: true }).click(),
      request => request.kind === 'memory.batch' && request.args.act === 'memory.star');
    for (const id of ids) assert.equal((await status(id)).starred, true);
    await openPageSet();
    await menu.getByRole('menuitem', { name: 'Unstar 3', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await commandAfter(() => notice.getByRole('button', { name: 'Undo', exact: true }).click(),
      request => request.kind === 'memory.batch_undo');
    for (const id of ids) assert.equal((await status(id)).starred, false);

    for (const keyboard of [true, false]) {
      await foldCard.focus();
      await commandAfter(() => page.keyboard.press('x'), request => request.kind === 'message.fold');
      const set = await openPageSet();
      const survivor = set.find(id => !ownPages.includes(id));
      const removed = await commandAfter(() => menu.getByRole('menuitem', { name: 'Delete 2 of 3', exact: true }).click(),
        request => request.kind === 'memory.batch' && request.args.act === 'memory.delete');
      assert.deepEqual(new Set(removed.request.args.targets.map(each => each.item_id)), new Set(ownPages));
      for (const id of ownPages) await row(id).waitFor({ state: 'detached' });
      assert.equal(await row(survivor).getAttribute('aria-selected'), 'true');
      if (keyboard) await row(survivor).focus();
      const restored = await commandAfter(() => keyboard ? page.keyboard.press('Meta+z')
        : notice.getByRole('button', { name: 'Undo', exact: true }).click(),
      request => ['memory.batch_undo', 'message.fold'].includes(request.kind));
      assert.equal(restored.request.kind, 'memory.batch_undo');
      assert.equal(restored.request.target.operation_id, removed.request.operation_id);
      assert.equal(await readFold(), true);
      for (const id of ownPages) await row(id).waitFor();
      await foldCard.focus();
      await commandAfter(() => page.keyboard.press('Meta+z'), request => request.kind === 'message.fold');
      assert.equal(await readFold(), false);
      report.observations.push({ surface: 'Selected Notebook pages', gesture: keyboard ? 'Command-Z' : 'Undo button',
        restored: ownPages, nextFeedUndo: 'earlier fold' });
    }
    if (engine === 'chromium') {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        if (width === 390) await page.locator('#things-open').click();
        await openPageSet();
        for (const colorScheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme });
          await page.evaluate(light => {
            if (light) document.documentElement.dataset.look = 'paper';
            else delete document.documentElement.dataset.look;
          }, colorScheme === 'light');
          await page.screenshot({ path: `${output}/notebook-menu-${width}-${colorScheme}.png` });
        }
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    await rail.locator('a[data-page-id]').first().focus();
    await page.keyboard.press('Escape');
    await commit({ method: 'outcome_change', workspace_id: 'w1', sender: notebookAgent, owner: actor });
    await commit({ method: 'outcome_change', workspace_id: 'w1', member: notebookAgent, present: false });
    assert.deepEqual(await page.evaluate(() => window.menuListenerCount()), idleListeners);
  }
  {
    const first = await post('Range first');
    const second = await post('Range second');
    const third = await post('Range third');
    await act('stack.tag', first, { name: 'Trail', applied: true });
    await act('stack.tag', first, { name: 'Path', applied: true });
    await act('stack.tag', second, { name: 'Path', applied: true });
    await act('stack.tag', second, { name: 'Trail', applied: true });
    const unusedTag = await post('Another dossier holds Camp');
    await act('stack.tag', unusedTag, { name: 'Camp', applied: true });
    for (const item of [first, second, third]) await act('stack.tag', item, { name: 'Map', applied: true });
    const archiveLeft = await post('Archived selection left');
    const archiveRight = await post('Archived selection right');
    const records = await view('topic_messages', { direction: 'before', limit: 30 });
    for (const item of [archiveLeft, archiveRight]) {
      await act('stack.aside', item, { through: records.items.find(row => row.id === item.message_id).seq });
    }
    const openFold = page.locator('#things details[data-key=dossiers]');
    if (!await openFold.evaluate(node => node.open)) await openFold.locator(':scope > summary').click();
    const open = id => page.locator('#things button[data-open-dossier="' + id + '"]');
    const archive = id => page.locator('#things .shelf-dossier[data-id="' + id + '"]');
    const tag = id => page.locator('#things [data-tag-dossier="' + id + '"]');
    const selected = page.locator('#things [aria-selected=true]');
    const counts = page.locator('#things [data-dossier-selection-count]');
    const expectSelection = async (rows, count = rows) => {
      try { await selected.nth(rows - 1).waitFor(); } catch (error) {
        report.selectionFailure = await page.evaluate(() => ({
          events: window.railObservation.events.slice(-12),
          counts: [...document.querySelectorAll('[data-dossier-selection-count]')].map(row => row.dataset.dossierSelectionCount),
        }));
        throw error;
      }
      assert.equal(await selected.count(), rows);
      assert.equal(await counts.getAttribute('data-dossier-selection-count'), count + ' selected');
      assert.equal(await page.locator('#things').getAttribute('aria-multiselectable'), 'true');
    };
    const clear = async () => {
      await page.keyboard.press('Escape');
      await counts.waitFor({ state: 'detached' });
      assert.equal(await page.locator('#things [aria-selected]').count(), 0);
      assert.equal(await page.locator('#things').getAttribute('aria-multiselectable'), null);
    };
    for (const item of [first, second, third, unusedTag]) await open(item.message_id).waitFor();
    assert.equal(await page.locator('#things [aria-selected]').count(), 0);
    assert.equal(await page.locator('#things').getAttribute('aria-multiselectable'), null);
    await page.evaluate(() => { window.railTestSelector = '#things button[data-open-dossier]'; });
    const openRows = openFold.locator('button[data-open-dossier]');
    const labels = await openRows.evaluateAll(nodes => nodes.map(node => node.dataset.openDossier));
    const ids = [first, second, third].map(row => row.message_id).sort((a, b) => labels.indexOf(a) - labels.indexOf(b));
    await open(ids[0]).click();
    const startedCommands = commands.length;
    await open(ids[2]).click({ modifiers: ['Shift'] });
    await expectSelection(3);
    if (engine === 'chromium') {
      await page.setViewportSize({ width: 1280, height: 990 });
      await page.getByRole('button', { name: 'Paper', exact: true }).click();
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: output + '/1280-' + colorScheme + '.png' });
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }
    assert.equal(await page.evaluate(() => String(document.getSelection())), '');
    await open(ids[1]).click({ modifiers: ['Meta'] });
    await expectSelection(2);
    await page.keyboard.press('Space');
    await expectSelection(3);
    assert.equal(commands.length, startedCommands, 'row selection does not write to Core');
    const idle = await page.evaluate(() => window.menuListenerCount()), readsAtSelection = selections.length;
    const openSet = async (row, size, gesture = 'Shift+F10') => {
      if (gesture === 'secondary') await row.click({ button: 'right' });
      else if (gesture === 'Control-click') await row.click({ modifiers: ['Control'] });
      else {
        await row.focus();
        await page.keyboard.press(gesture);
      }
      const label = size === 1 ? '1 dossier selected' : size + ' dossiers selected';
      await menu.getByText(label, { exact: true }).waitFor();
      assert.equal(await menu.count(), 1);
      assert.equal(await menu.getAttribute('aria-label'), label);
      return menu;
    };
    const setView = (message_ids = ids) => view('dossier_selection', { message_ids });
    const moveMenu = await openSet(open(ids[1]), 3, 'secondary');
    assert.deepEqual(await moveMenu.getByRole('menuitem').allTextContents(),
      ['Star 3', 'Tags…', 'Copy links', 'Move 3 below More', 'Move 3 to Trash']);
    assert.deepEqual(selections.at(-1), { topic_id: topic, message_ids: [ids[0], ids[2], ids[1]] });
    if (engine === 'chromium') {
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: output + '/menu-1280-' + colorScheme + '.png' });
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }
    await moveMenu.getByRole('menuitem', { name: 'Copy links', exact: true }).click();
    await page.getByText('Copied 3 links.', { exact: true }).waitFor();
    const links = await page.evaluate(() => window.copiedDossierLinks.split('\n'));
    assert.deepEqual(links, [ids[0], ids[2], ids[1]].map(id => origin + '/?topic=' + topic + '&message=' + id + '&land=dossier'));
    if (engine === 'webkit') {
      await openSet(open(ids[1]), 3, 'Control-click');
      await closeMenu();
    }
    await openSet(open(ids[1]), 3, 'ContextMenu');
    await menu.getByRole('menuitem', { name: 'Tags…' }).click();
    const picker = page.getByRole('dialog', { name: 'Tags' });
    const trailChip = picker.getByRole('button', { name: 'Trail', exact: true });
    await trailChip.waitFor();
    assert.equal(await trailChip.getAttribute('aria-pressed'), 'mixed');
    assert.equal(await trailChip.evaluate(node => getComputedStyle(node).borderTopStyle), 'dashed');
    assert.equal(await picker.getByRole('button', { name: 'Camp', exact: true }).getAttribute('aria-pressed'), 'false');
    assert.equal(await picker.getByRole('button', { name: 'Map', exact: true }).getAttribute('aria-pressed'), 'true');
    await picker.getByText('✓ on all · – on some', { exact: true }).waitFor();
    if (engine === 'chromium') {
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: output + '/tags-1280-' + colorScheme + '.png' });
      }
      await page.emulateMedia({ colorScheme: 'light' });
    }
    await trailChip.click();
    await picker.getByText('Tagged “Trail”.', { exact: true }).waitFor();
    assert.equal(await trailChip.getAttribute('aria-pressed'), 'true');
    assert.equal((await setView()).tags.find(tag => tag.name === 'Trail').state, 'all');
    await trailChip.click();
    await picker.getByText('Removed “Trail”.', { exact: true }).waitFor();
    assert.equal((await setView()).tags.find(tag => tag.name === 'Trail')?.state ?? 'none', 'none');
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    await expectSelection(3);
    const undo = page.locator('#things .dossier-set-notice').getByRole('button', { name: 'Undo' });
    await undo.click();
    await page.getByText('Put back the dossier set.', { exact: true }).waitFor();
    assert.equal((await setView()).tags.find(tag => tag.name === 'Trail').state, 'all');
    assert.equal(await undo.count(), 0);
    assert.equal(batches.at(-1).target.operation_id, batches.at(-2).operation_id);
    assert.equal(batches.at(-1).kind, 'stack.batch_undo');
    await expectSelection(3);

    const ordinary = page.locator(`#messages .message-card[data-id="${unusedTag.message_id}"]`);
    const confirmedCommand = async (kind, press) =>
      (await commandAfter(press, request => request.kind === kind)).receipt;
    const foldOrdinary = async () => {
      await ordinary.focus();
      const receipt = await confirmedCommand('message.fold', () => page.keyboard.press('x'));
      assert.equal(receipt.result.message_id, unusedTag.message_id);
      assert.equal(receipt.result.folded, true);
    };
    const starSelection = async () => {
      await openSet(open(ids[1]), 3);
      const receipt = await confirmedCommand('stack.batch', () => menu.getByRole('menuitem', { name: 'Star 3', exact: true }).click());
      assert.equal(receipt.result.act, 'message.star');
      await undo.waitFor();
      return receipt.operation_id;
    };
    const unfoldBy = async press => {
      const receipt = await confirmedCommand('message.fold', press);
      assert.equal(receipt.result.message_id, unusedTag.message_id);
      assert.equal(receipt.result.folded, false);
    };
    await foldOrdinary();
    const firstStar = await starSelection();
    await confirmedCommand('stack.batch_undo', () => undo.click());
    assert.equal(batches.at(-1).target.operation_id, firstStar);
    await page.getByText('Put back the dossier set.', { exact: true }).waitFor();
    await page.locator(`#messages .message-card[data-id="${ids[1]}"]`).focus();
    await unfoldBy(() => page.keyboard.press('Meta+z'));

    const secondStar = await starSelection();
    await foldOrdinary();
    await open(ids[1]).focus();
    const beforeRailUndo = batches.length;
    await unfoldBy(() => page.keyboard.press('Meta+z'));
    assert.equal(batches.length, beforeRailUndo, 'rail Undo takes the newer fold before the set');
    await open(ids[1]).focus();
    await confirmedCommand('stack.batch_undo', () => page.keyboard.press('Meta+z'));
    assert.equal(batches.at(-1).target.operation_id, secondStar);
    await page.getByText('Put back the dossier set.', { exact: true }).waitFor();
    assert.ok((await setView()).items.every(item => !item.starred));
    report.observations.push({ surface: 'Dossier set Undo', gesture: 'button and native feed and rail keys with a single-message fold in both orders' });

    // Hold the selection response in the fixture after Core has read it.
    const holdId = 'held-dossier-set';
    const { next: after } = await control({ method: 'admission_events' });
    await control({ method: 'read_hold', hold_id: holdId, name: 'dossier_selection', phase: 'close', read_class: 'foreground' });
    const response = page.waitForResponse(reply => reply.request().postDataJSON()?.name === 'dossier_selection', { timeout: 5500 });
    try {
      await open(ids[1]).focus();
      await page.keyboard.press('Shift+F10');
      let held;
      const deadline = performance.now() + 4500;
      while (!held && performance.now() < deadline) {
        const { events } = await control({ method: 'admission_events', after });
        held = events.some(event => event.event === 'hold-enter' && event.hold_id === holdId);
        if (!held) await delay(20);
      }
      assert.ok(held, 'Core held the old selection reply');
      assert.ok((await page.evaluate(() => window.menuListenerCount())).some(key => key.endsWith(':cancelPendingSet')));
      await open(ids[0]).click({ modifiers: ['Meta'] });
      await expectSelection(2);
    } finally {
      await control({ method: 'read_release', hold_id: holdId });
      await response;
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await menu.count(), 0, 'a stale selection read exposes no menu');
    await expectSelection(2);
    await open(ids[0]).click({ modifiers: ['Meta'] });
    await expectSelection(3);
    // Change one revision after the menu read but before Core receives the batch.
    let refused = false;
    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      if (!refused && request.kind === 'stack.batch' && request.args.act === 'message.star') {
        refused = true;
        await act('message.fold', { message_id: ids[0] }, { folded: true });
      }
      return route.continue();
    });
    await openSet(open(ids[1]), 3);
    const past = batches.length;
    await menu.getByRole('menuitem', { name: 'Star 3', exact: true }).click();
    await menu.getByText('Nothing changed. 1 dossier could not be used.', { exact: true }).waitFor();
    assert.ok(refused);
    assert.equal(batches.length, past + 1, 'no automatic partial batch');
    assert.ok((await setView()).items.every(item => !item.starred), 'Core refused all three');
    await menu.getByRole('menuitem', { name: 'Star 3', exact: true }).click();
    await page.getByText('Changed 3 dossiers.', { exact: true }).waitFor();
    assert.ok((await setView()).items.every(item => item.starred));
    assert.equal(batches.length, past + 2, 'one new explicit batch');
    assert.notEqual(batches.at(-1).operation_id, batches.at(-2).operation_id);
    await page.unrouteAll({ behavior: 'wait' });
    // Wait until the previous act has reached the rail, then remove a non-anchor.
    await page.locator('#things button[data-open-dossier="' + ids[0] + '"][data-title-star]').waitFor();
    await openSet(open(ids[1]), 3);
    assert.equal(await menu.getByRole('menuitem', { name: 'Unstar 3' }).count(), 1);
    await act('stack.trash', { message_id: ids[0] }, { trashed: true });
    await open(ids[0]).waitFor({ state: 'detached' });
    await menu.waitFor({ state: 'hidden' });
    await expectSelection(2);
    await act('stack.trash', { message_id: ids[0] }, { trashed: false });
    for (const id of ids) await act('message.star', { message_id: id }, { starred: false });
    await open(ids[0]).waitFor();
    await clear();
    assert.ok(selections.length > readsAtSelection);
    assert.deepEqual(await page.evaluate(() => window.menuListenerCount()), idle,
      'selection overlays release their document listeners');
    report.observations.push({ surface: 'Dossier set menu', gesture: 'three doors, tag states, receipt Undo, read race, atomic refusal, non-anchor removal' });

    await open(ids[0]).focus();
    await page.keyboard.press('Shift+ArrowDown');
    await expectSelection(2);
    await page.keyboard.press('Shift+ArrowDown');
    await expectSelection(3);
    await page.keyboard.press('Shift+ArrowUp');
    await expectSelection(2);
    await act('stack.trash', { message_id: ids[0] }, { trashed: true });
    await open(ids[0]).waitFor({ state: 'detached' });
    await expectSelection(1);
    await clear();

    const surviving = [first, second].find(row => row.message_id !== ids[0]);
    for (const name of ['trail', 'path']) {
      const fold = page.locator('#things details[data-tag-fold="name:' + name + '"]');
      if (!await fold.evaluate(node => node.open)) await fold.locator(':scope > summary').click();
    }
    const twins = tag(surviving.message_id);
    await twins.nth(1).waitFor();
    await twins.first().click({ modifiers: ['Shift'] });
    await expectSelection(2, 1);
    if (engine === 'chromium') await page.screenshot({ path: output + '/1280-tags.png' });
    await openSet(twins.first(), 1);
    assert.deepEqual(selections.at(-1).message_ids, [surviving.message_id], 'tag replicas count once');
    await closeMenu();
    await clear();

    const extra = await post('Earlier row in anchor A');
    const onlyA = await post('Anchor A only');
    const onlyB = await post('Anchor B only');
    const duplicate = await post('Both anchor folds');
    for (const item of [extra, onlyA, duplicate]) await act('stack.tag', item, { name: 'Anchor A', applied: true });
    for (const item of [onlyB, duplicate]) await act('stack.tag', item, { name: 'Anchor B', applied: true });
    const folds = page.locator('#things details[data-tag-fold="name:anchor a"], #things details[data-tag-fold="name:anchor b"]');
    await page.locator('#things details[data-tag-fold="name:anchor a"] .tag-fold-count').filter({ hasText: /^3$/ }).waitFor();
    await page.locator('#things details[data-tag-fold="name:anchor b"] .tag-fold-count').filter({ hasText: /^2$/ }).waitFor();
    const keys = await folds.evaluateAll(nodes => nodes.map(node => node.dataset.tagFold));
    const anchorA = page.locator('#things details[data-tag-fold="' + keys[0] + '"]');
    const anchorB = page.locator('#things details[data-tag-fold="' + keys[1] + '"]');
    const followingOnly = keys[1] === 'name:anchor a' ? onlyA : onlyB;
    const foldRow = (fold, item) => fold.locator('[data-tag-dossier="' + item.message_id + '"]');
    const alternate = foldRow(anchorA, duplicate), pressed = foldRow(anchorB, duplicate);
    const target = foldRow(anchorB, followingOnly);
    await anchorA.locator(':scope > summary').click();
    await alternate.waitFor();
    await anchorB.locator(':scope > summary').click();
    await pressed.waitFor();
    await open(surviving.message_id).click();
    const expectIds = async (items, label) => {
      const ids = await selected.evaluateAll(nodes => [...new Set(nodes.map(node => node.dataset.tagDossier))].sort());
      assert.deepEqual(ids, items.map(item => item.message_id).sort(), label);
    };
    const redrawPressed = async () => {
      const summary = anchorB.locator(':scope > summary');
      const old = await pressed.elementHandle();
      await summary.click();
      await pressed.waitFor({ state: 'detached' });
      assert.equal(await alternate.getAttribute('aria-selected'), 'true');
      await summary.click();
      await pressed.waitFor();
      assert.equal(await old.evaluate(node => node.isConnected), false);
      await old.dispose();
    };
    await pressed.click({ modifiers: ['Shift'] });
    await redrawPressed();
    await target.click({ modifiers: ['Shift'] });
    await expectIds([duplicate, followingOnly], 'Shift-click keeps the exact fold-qualified anchor');
    await clear();

    await pressed.focus();
    await page.keyboard.press('Shift+ArrowDown');
    await expectIds([duplicate, followingOnly], 'Shift-arrow starts in the pressed fold');
    await redrawPressed();
    await target.focus();
    await page.keyboard.press('Shift+ArrowUp');
    await expectIds([duplicate], 'Shift-arrow keeps its anchor after the fold redraw');
    await clear();

    await archive(archiveLeft.message_id).click({ modifiers: ['Shift'] });
    await expectSelection(1);
    await archive(archiveRight.message_id).click({ modifiers: ['Meta'] });
    await expectSelection(2);
    if (engine === 'chromium') await page.screenshot({ path: output + '/1280-archived.png' });
    await openSet(archive(archiveRight.message_id), 2);
    await menu.getByRole('menuitem', { name: 'Move 2 to Trash', exact: true }).click();
    await page.getByText('Changed 2 dossiers.', { exact: true }).waitFor();
    await counts.waitFor({ state: 'detached' });
    assert.equal(batches.at(-1).args.act, 'stack.trash');
    assert.deepEqual(batches.at(-1).args.targets.map(item => item.message_id), [archiveLeft.message_id, archiveRight.message_id]);
    await undo.click();
    await page.getByText('Put back the dossier set.', { exact: true }).waitFor();
    await archive(archiveLeft.message_id).waitFor();
    await archive(archiveLeft.message_id).click();
    await archive(archiveLeft.message_id).waitFor({ state: 'detached' });
    assert.equal(await counts.count(), 0);
    await archive(archiveRight.message_id).click({ modifiers: ['Meta'] });
    await archive(archiveRight.message_id).waitFor({ state: 'detached' });
    assert.equal(await counts.count(), 0, 'idle Cmd-click keeps the restore behavior');
    await open(archiveLeft.message_id).click({ modifiers: ['Shift'] });
    await expectSelection(1);
    await open(archiveRight.message_id).click({ modifiers: ['Meta'] });
    await expectSelection(2);
    await openSet(open(archiveRight.message_id), 2);
    await menu.getByRole('menuitem', { name: 'Move 2 below More', exact: true }).click();
    await page.getByText('Changed 2 dossiers.', { exact: true }).waitFor();
    assert.equal(batches.at(-1).args.act, 'stack.aside');
    assert.equal(batches.at(-1).args.clear_new, true);
    await counts.waitFor({ state: 'detached' });
    await archive(archiveLeft.message_id).waitFor();
    await archive(archiveRight.message_id).waitFor();
    await undo.click();
    await page.getByText('Put back the dossier set.', { exact: true }).waitFor();
    // A large set uses actual browser presses against test rows in the same rail.
    await openFold.locator('ul.open-dossiers-rows').evaluate(list => {
      for (let index = 0; index < 101; index++) {
        const row = document.createElement('li'), button = document.createElement('button');
        button.type = 'button';
        button.dataset.openDossier = 'limit-' + index;
        button.textContent = 'Limit fixture ' + index;
        row.append(button);
        list.append(row);
      }
    });
    const expectLimit = async () => {
      assert.equal(await selected.count(), 100);
      assert.equal(await counts.getAttribute('data-dossier-selection-count'), '100 selected · limit 100');
    };
    await open('limit-0').click();
    await open('limit-99').click({ modifiers: ['Shift'] });
    await expectLimit();
    await open('limit-100').click({ modifiers: ['Meta'] });
    await expectLimit();
    assert.equal(await open('limit-100').getAttribute('aria-selected'), 'false');
    await clear();
    await open('limit-0').click();
    await open('limit-100').click({ modifiers: ['Shift'] });
    await expectLimit();
    await clear();
    await openFold.locator('button[data-open-dossier^=limit-]').evaluateAll(rows =>
      rows.forEach(row => row.parentElement.remove()));

    await page.setViewportSize({ width: 390, height: 844 });
    const sheet = page.locator('html[data-things-open]');
    await page.locator('#things-open').click();
    if (!await openFold.evaluate(node => node.open)) await openFold.locator(':scope > summary').click();
    const phone = openFold.locator('button[data-open-dossier]').nth(1);
    await phone.focus();
    await page.keyboard.press('Shift+ArrowDown');
    await expectSelection(2);
    if (engine === 'chromium') {
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: output + '/390-' + colorScheme + '.png' });
      }
    }
    await phone.focus();
    await page.keyboard.press('Shift+F10');
    await menu.getByText('2 dossiers selected', { exact: true }).waitFor();
    if (engine === 'chromium') {
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: output + '/menu-390-' + colorScheme + '.png' });
      }
    }
    await menu.getByRole('menuitem', { name: 'Tags…' }).click();
    await picker.getByText('✓ on all · – on some', { exact: true }).waitFor();
    if (engine === 'chromium') {
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await page.screenshot({ path: output + '/tags-390-' + colorScheme + '.png' });
      }
    }
    await page.keyboard.press('Escape');
    await picker.waitFor({ state: 'hidden' });
    await clear();
    assert.equal(await sheet.count(), 1);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
    report.observations.push({ surface: 'Dossier selection', gesture: 'click, range keys, redraw, menu Escape, Archived restore' });
  }
  {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await start();
    const rail = page.locator('#things'), files = rail.locator('a:is([data-rail-image],[data-rail-file])');
    const chosen = rail.locator('a:is([data-rail-image],[data-rail-file])[aria-selected=true]');
    const foldSource = await post('Earlier feed fold for file archive Undo');
    const foldCard = page.locator(`#messages .message-card[data-id="${foldSource.message_id}"]`);
    const notice = rail.locator('.dossier-set-notice');
    const shared = await post('Image in the dossier', {
      attachments: [{ name: '246-snapshot.png', image: 'screen.png' }],
    });
    const replyFile = await post('PDF on a reply in the same dossier', { reply_to: shared.message_id,
      reply_without_quote: 'This fixture reply carries a PDF.',
      attachments: [{ name: '246-field-guide.pdf', pdf: '%PDF-1.4\n%%EOF\n' }],
    });
    const download = await post('A file from another dossier', {
      attachments: [{ name: '246-walk-notes.txt', text: 'A plain download.' }],
    });
    const photo = rail.locator('a[data-rail-image][title*="246-snapshot.png"]');
    const pdf = rail.getByRole('treeitem', { name: '246-field-guide.pdf', exact: true });
    const textFile = rail.getByRole('treeitem', { name: '246-walk-notes.txt', exact: true });
    const fileKey = row => row.getAttribute('data-rail-image').then(id => id ?? row.getAttribute('data-rail-file'));
    const readFold = async () => (await view('topic_messages', { message_ids: [foldSource.message_id] })).items[0].acts.folded;
    const readPosition = async id => (await view('topic_messages', { message_ids: [id] })).items[0].stack_position;
    const picked = await Promise.all([photo, pdf, textFile].map(async row => {
      await row.waitFor();
      return fileKey(row);
    }));
    const openFileSet = async anchor => {
      if (await chosen.count()) {
        await chosen.first().focus();
        await page.keyboard.press('Escape');
      }
      await files.first().focus();
      await page.keyboard.press('Shift+ArrowDown');
      for (const row of [photo, pdf, textFile]) {
        if (await row.getAttribute('aria-selected') !== 'true') await row.click({ modifiers: ['Meta'] });
      }
      const selectedIds = await chosen.evaluateAll(nodes => nodes.map(row => row.dataset.railImage ?? row.dataset.railFile));
      for (const id of selectedIds) if (!picked.includes(id)) {
        await rail.locator(`a:is([data-rail-image="${id}"],[data-rail-file="${id}"])`).click({ modifiers: ['Meta'] });
      }
      assert.equal(await chosen.count(), 3);
      await anchor.focus();
      await page.keyboard.press('Shift+F10');
      await menu.getByText('3 files selected', { exact: true }).waitFor();
      await menu.getByRole('menuitem', { name: 'Archive 2 dossiers', exact: true }).waitFor();
    };
    await openFileSet(pdf);
    await menu.getByRole('menuitem', { name: 'Copy links', exact: true }).click();
    const copied = (await page.evaluate(() => window.copiedDossierLinks)).split('\n').map(url => new URL(url).searchParams);
    assert.equal(copied.length, 3);
    assert.equal(copied.find(link => link.has('image')).get('image'), picked[0]);
    assert.equal(copied.filter(link => link.get('message') === shared.message_id).length, 1);
    assert.equal(copied.filter(link => link.get('message') === replyFile.message_id).length, 1);
    assert.equal(copied.filter(link => link.get('message') === download.message_id).length, 1);

    for (const keyboard of [true, false]) {
      await foldCard.focus();
      await commandAfter(() => page.keyboard.press('x'), request => request.kind === 'message.fold');
      const before = (await view('topic_messages', { direction: 'before', limit: 1 })).items[0].seq;
      await openFileSet(keyboard ? textFile : photo);
      if (keyboard) await post('Reply after the file archive menu captured its boundary', {
        reply_to: shared.message_id, sender: 'fixture-notebook-agent', read: false,
        reply_without_quote: 'This fixture reply arrives after the menu opened.',
      });
      const archivedFiles = await commandAfter(() => menu.getByRole('menuitem', { name: 'Archive 2 dossiers', exact: true }).click(),
        request => request.kind === 'stack.batch' && request.args.act === 'stack.aside');
      assert.deepEqual(new Set(archivedFiles.request.args.targets.map(target => target.message_id)),
        new Set([shared.message_id, download.message_id]));
      assert.equal(archivedFiles.request.args.clear_new, true);
      assert.ok(archivedFiles.request.args.targets.every(target => target.through === before));
      const position = await readPosition(shared.message_id);
      assert.equal(position.through, before);
      assert.equal(position.below, !keyboard, 'a visible reply after the observed boundary stays above More');
      assert.equal((await readPosition(download.message_id)).below, true);
      if (keyboard) await photo.focus();
      const restored = await commandAfter(() => keyboard ? page.keyboard.press('Meta+z')
        : notice.getByRole('button', { name: 'Undo', exact: true }).click(),
      request => ['stack.batch_undo', 'message.fold'].includes(request.kind));
      assert.equal(restored.request.kind, 'stack.batch_undo');
      assert.equal(restored.request.target.operation_id, archivedFiles.request.operation_id);
      assert.equal(await readFold(), true);
      assert.equal((await readPosition(shared.message_id)).below, false);
      assert.equal((await readPosition(download.message_id)).below, false);
      await foldCard.focus();
      await commandAfter(() => page.keyboard.press('Meta+z'), request => request.kind === 'message.fold');
      assert.equal(await readFold(), false);
      report.observations.push({ surface: 'Selected files', gesture: keyboard ? 'Command-Z' : 'Undo button',
        targets: 2, files: 3, nextFeedUndo: 'earlier fold' });
    }
    if (engine === 'chromium') {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        if (width === 390) await page.locator('#things-open').click();
        await openFileSet(pdf);
        for (const colorScheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme });
          await page.evaluate(light => {
            if (light) document.documentElement.dataset.look = 'paper';
            else delete document.documentElement.dataset.look;
          }, colorScheme === 'light');
          await page.screenshot({ path: `${output}/files-menu-${width}-${colorScheme}.png` });
        }
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    if (await chosen.count()) {
      await chosen.first().focus();
      await page.keyboard.press('Escape');
    }
    assert.deepEqual(await page.evaluate(() => window.menuListenerCount()), idleListeners);
  }
  {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const rail = page.locator('#things');
    const links = rail.locator('a[data-outcome-link]');
    const selected = rail.locator('a[data-outcome-link][aria-selected=true]');
    const notice = rail.locator('.dossier-set-notice');
    const urls = ['river', 'field', 'trail%5Eguide'].map(path => origin + '/selected-links/' + path);
    const rows = urls.map(url => links.and(rail.locator(`[href="${url}"]`)));
    const { authority_id, authority_epoch } = boot.authority;
    for (const [index, title] of ['River Notes', 'Field Journal'].entries()) {
      const receipt = await api.command({ v: 1, instance_id, operation_id: '249-link-' + ++operation,
        kind: 'workspace.link_set', target: { workspace_id: 'w1' },
        expected: { authority: { authority_id, authority_epoch }, link_revision: 0 },
        args: { url: urls[index], title, removed: false } });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    }
    await post(`[Trail Guide](${origin}/selected-links/trail^guide)`);
    const fold = await post('Earlier feed fold for selected Links Undo');
    const foldCard = page.locator(`#messages .message-card[data-id="${fold.message_id}"]`);
    const readFold = async () => (await view('topic_messages', { message_ids: [fold.message_id] })).items[0].acts.folded;
    const removeAction = () => menu.getByRole('menuitem', { name: 'Remove 3 from Links (for everyone)', exact: true });
    const openSet = async () => {
      for (const row of rows) await row.waitFor();
      if (await selected.count()) await page.keyboard.press('Escape');
      await rows[0].focus();
      await page.keyboard.press('Shift+ArrowDown');
      for (const row of rows) if (await row.getAttribute('aria-selected') !== 'true')
        await row.click({ modifiers: ['Meta'] });
      for (const url of await selected.evaluateAll(nodes => nodes.map(row => row.dataset.outcomeLink))) {
        if (!urls.includes(url)) await links.and(rail.locator(`[href="${url}"]`)).click({ modifiers: ['Meta'] });
      }
      assert.equal(await selected.count(), 3);
      await rows[0].focus();
      await page.keyboard.press('Shift+F10');
      await menu.getByText('3 links selected', { exact: true }).waitFor();
      await removeAction().waitFor();
    };
    await openSet();
    await menu.getByRole('menuitem', { name: 'Copy links', exact: true }).click();
    const copied = await page.evaluate(() => window.copiedDossierLinks);
    assert.deepEqual(new Set(copied.split('\n')), new Set(urls));

    for (const keyboard of [true, false]) {
      await foldCard.focus();
      await commandAfter(() => page.keyboard.press('x'), request => request.kind === 'message.fold');
      await openSet();
      const removed = await commandAfter(() => removeAction().click(), request => request.kind === 'workspace.link_batch_remove');
      assert.deepEqual(new Set(removed.request.args.targets.map(row => row.url)), new Set(urls));
      assert.equal(removed.receipt.result.changes.length, 3);
      for (const row of rows) await row.waitFor({ state: 'detached' });
      assert.equal(await selected.count(), 0);
      if (keyboard) {
        await links.first().focus();
        await page.keyboard.press('Shift+ArrowDown');
        assert.equal(await selected.count(), 2);
      }
      const restored = await commandAfter(() => keyboard ? page.keyboard.press('Meta+z')
        : notice.getByRole('button', { name: 'Undo', exact: true }).click(),
      request => ['workspace.link_batch_undo', 'message.fold'].includes(request.kind));
      assert.equal(restored.request.kind, 'workspace.link_batch_undo');
      assert.equal(restored.request.target.operation_id, removed.request.operation_id);
      assert.equal(await readFold(), true);
      for (const row of rows) await row.waitFor();
      await foldCard.focus();
      await commandAfter(() => page.keyboard.press('Meta+z'), request => request.kind === 'message.fold');
      assert.equal(await readFold(), false);
      report.observations.push({ surface: 'Selected Links', gesture: keyboard ? 'Command-Z' : 'Undo button', links: 3,
        preview: true, nextFeedUndo: 'earlier fold' });
    }
    if (engine === 'chromium') {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        if (width === 390) await page.locator('#things-open').click();
        await openSet();
        for (const colorScheme of ['light', 'dark']) {
          await page.emulateMedia({ colorScheme });
          await page.evaluate(light => {
            if (light) document.documentElement.dataset.look = 'paper';
            else delete document.documentElement.dataset.look;
          }, colorScheme === 'light');
          await page.screenshot({ path: `${output}/links-menu-${width}-${colorScheme}.png` });
        }
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.emulateMedia({ colorScheme: 'light' });
    }
  }
  // Native context menus can capture subsequent pointer input. Run this case last.
  if (!report.observations.some(entry => entry.error)) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    const selectionRow = engine === 'webkit' ? cases[4] : cases[1];
    await observe(selectionRow, 'secondary', true);
  }
  report.pageErrors = pageErrors;
  assert.deepEqual(pageErrors, []);
  const failures = report.observations.filter(entry => entry.error);
  assert.deepEqual(failures.map(({ surface, gesture }) => surface + ' ' + gesture), []);
  await context.close();
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: !browser?.isConnected(), fixtureExit: await exit, fixtureErrors: errors() };
  await writeFile(output + '/results.json', JSON.stringify(report, null, 2));
  assert.equal(report.cleanup.browserClosed, true);
  assert.deepEqual(report.cleanup.fixtureExit, { code: 0, signal: null });
  assert.equal(report.cleanup.fixtureErrors, '');
}
console.log(engine + ' passed ' + report.observations.length + ' right-rail checks');
