// Trusted desktop browser input on scratch Core and the stamped startup build.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['menu-door.mjs', 'archive-shelf.mjs', 'archive-trash.mjs', 'dossier-tag-folds.mjs',
  'outline-menus.mjs', 'open-dossiers.mjs', 'workspace-links.mjs', 'image-rail-menu.mjs']);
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
  const topic = 't1', notebook = 'secondary-menu-notebook', link = origin + '/?topic=t1&link=secondary';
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
    for (const kind of ['pointerdown', 'contextmenu', 'pointerup', 'click']) {
      document.addEventListener(kind, event => {
        const { type, button, ctrlKey, metaKey, pointerId, detail, isTrusted, target } = event;
        const note = { type, button, ctrlKey, metaKey, pointerId, detail, isTrusted,
          target: target.localName + '.' + target.className, inRow: Boolean(target.closest(window.railTestSelector)),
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
  const page = await context.newPage(), pageErrors = [], commands = [], documents = [];
  page.setDefaultTimeout(4500);
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
    if (/\/api\/command$/.test(new URL(request.url()).pathname)) commands.push(request.postDataJSON()?.kind);
  });
  const menu = page.locator('.message-menu-list[role=menu]');
  const ready = () => page.locator('body[data-ready=true]').waitFor();
  const start = async () => {
    await page.goto(origin + '/?topic=' + topic);
    await ready();
  };
  await start();
  report.served = await verifyPencilBuild(page, build);
  const prepare = async ({ selector, fold }) => {
    if (fold) {
      const section = page.locator(fold);
      await section.waitFor();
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
    // An uncancelled contextmenu can leave the browser's native menu open.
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
