import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const engine = process.env.AIM_ENGINE ?? 'chromium';
const width = Number(process.env.W ?? 1280);
const look = process.env.LOOK ?? 'black';
const touch = width === 390;
const output = process.argv[2];
const { [engine]: browserType } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);

let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  const { wiki, project_name: name } = await control({ method: 'wiki_frame_setup' });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const contents = async () => (await view('knowledge_wiki_contents', { wiki_id: wiki })).items
    .map(item => [item.id, item.position]);
  const original = await contents();
  const { items } = await view('knowledge_wiki_contents', { wiki_id: wiki });
  const id = items.find(item => item.name === name).id;
  const linkArgs = { wiki_id: wiki, page_id: id };
  const line = 'A short introduction to the surveys, field notes, and earlier repairs along the west side of the old harbor.';
  const edited = 'The project follows the western harbor survey.';
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({
    viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch,
    colorScheme: process.env.SCHEME ?? (look === 'black' ? 'dark' : 'light'), reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const reads = [], modules = [], pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') reads.push(request.postDataJSON().name);
    if (path.endsWith('/wiki-header-actions.mjs')) modules.push(path);
  });
  await page.addInitScript(look => {
    localStorage.setItem('theseus-look', look);
    Object.defineProperty(navigator.clipboard, 'writeText', { value: async words => { window.copiedLink = words; } });
    Object.defineProperty(navigator, 'share', { value: async data => { window.sharedLink = data.url; } });
  }, look);
  const press = locator => touch ? locator.tap() : locator.click();
  const frame = page.locator('.wiki-page-frame');
  const title = title => frame.getByRole('heading', { name: title, exact: true });
  const contentsRail = frame.getByRole('complementary', { name: 'Wiki Contents' });
  const pageActions = frame.getByRole('button', { name: 'Page actions', exact: true });
  const wikiActions = frame.getByRole('button', { name: 'Wiki actions', exact: true });
  const menu = page.getByRole('menu');
  const contrast = locator => locator.evaluate(node => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const computed = getComputedStyle(node);
    const luma = color => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map(value => {
        const scalar = value / 255;
        return scalar <= 0.04045 ? scalar / 12.92 : ((scalar + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ink = luma(computed.color), paper = luma(computed.getPropertyValue('--knowledge-paper'));
    return (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05);
  });
  const choose = async (button, option) => {
    await press(button);
    await menu.waitFor();
    assert.ok(await contrast(button) >= 4.5);
    if (touch) assert.equal(await menu.evaluate(node => node.classList.contains('menu-sheet')), true);
    if (option) await press(menu.getByRole('menuitem', { name: option, exact: true }));
  };
  const undo = () => press(page.locator('.wiki-undo-tray').getByRole('button', { name: 'Undo', exact: true }).last());
  const save = () => press(frame.locator('.wiki-header-form').getByRole('button', { name: 'Save', exact: true }));

  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  assert.deepEqual(reads.filter(name => name.startsWith('knowledge')), []);
  assert.deepEqual(modules, []);
  await press(page.getByRole('tab', { name: /^Knowledge/ }));
  await press(page.locator('#topic-knowledge').getByRole('button', { name: 'Harbor Field Guide Learns' }));
  await wikiActions.waitFor();
  const hasOneMenu = async (button, copyLabel) => {
    assert.equal(await button.count(), 1);
    const tools = await button.evaluate((node, label) => {
      const star = node.previousElementSibling?.matches('.wiki-page-star') ? node.previousElementSibling : null;
      return { hasStar: Boolean(star),
        correctOrder: (star ?? node).previousElementSibling?.getAttribute('aria-label') === label };
    }, copyLabel);
    assert.equal(tools.correctOrder, true, 'Copy link precedes the star and page menu');
    return tools.hasStar;
  };
  assert.equal(await hasOneMenu(wikiActions, 'Copy link to this wiki'), false, 'Wiki Home has no star button');
  await press(contentsRail.getByRole('link', { name: new RegExp(name) }));
  await title(name).waitFor();
  const hasStar = await hasOneMenu(pageActions, 'Copy link to this page');
  const subtitle = frame.locator('.wiki-description');
  assert.equal(await subtitle.count(), 1);
  assert.equal(await subtitle.isVisible(), false);
  const box = await pageActions.boundingBox();
  const minimumWidth = touch ? 44 : hasStar ? 28 : 36;
  const minimumHeight = touch ? 44 : 36;
  assert.ok(box.width >= minimumWidth && box.height >= minimumHeight, JSON.stringify(box));
  const kind = await frame.locator('.wiki-page-name .knowledge-small-caps').boundingBox();
  assert.ok(kind.y >= box.y - 2 && kind.y + kind.height / 2 <= box.y + box.height,
    JSON.stringify({ kind, box }));
  assert.ok(await contrast(pageActions) >= 4.5);
  if (!touch) {
    await pageActions.hover();
    assert.ok(await contrast(pageActions) >= 4.5);
  }
  await choose(pageActions, 'Add a line…');
  const lineInput = frame.getByRole('textbox', { name: 'The line about this page' });
  assert.equal(await lineInput.getAttribute('rows'), '2');
  const emptyHeight = (await lineInput.boundingBox()).height;
  await lineInput.fill(Array(6).fill(line).join(' '));
  assert.ok((await lineInput.boundingBox()).height > emptyHeight, 'the line editor grows as text wraps');
  await lineInput.fill(line);
  await save();
  await subtitle.and(page.getByText(line, { exact: true })).waitFor();
  const description = async () => (await view('knowledge_wiki_sections', linkArgs)).page.description;
  assert.equal((await description()).words, line);
  if (touch) assert.ok(await subtitle.evaluate(node => node.offsetHeight > parseFloat(getComputedStyle(node).fontSize) * 2));
  assert.ok(await contrast(subtitle) >= 4.5);
  await page.screenshot({ path: join(output, 'page-line.png') });
  await choose(pageActions);
  assert.equal(await page.locator('.wiki-undo-tray').isVisible(), false);
  await page.screenshot({ path: join(output, 'page-menu.png') });
  await press(menu.getByRole('menuitem', { name: 'Edit the line…', exact: true }));
  await page.screenshot({ path: join(output, 'edit-line.png') });
  await frame.getByRole('textbox', { name: 'The line about this page' }).fill(edited);
  await save();
  await subtitle.and(page.getByText(edited, { exact: true })).waitFor();
  const attemptedUndos = [];
  await page.route('**/api/command', async route => {
    const request = route.request().postDataJSON();
    if (request.kind !== 'knowledge.page_description_set' || request.args.words !== line) return route.continue();
    attemptedUndos.push(request.operation_id);
    if (attemptedUndos.length !== 1) return route.continue();
    // Core records the correction, and the browser loses that first receipt.
    const wire = await route.fetch();
    const receipt = await wire.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return route.abort();
  });
  await undo();
  await press(page.locator('.wiki-undo-tray').getByRole('button', { name: 'Check Undo', exact: true }));
  await subtitle.and(page.getByText(line, { exact: true })).waitFor();
  await page.getByText('Undone.', { exact: true }).last().waitFor();
  assert.equal((await description()).words, line);
  assert.equal(attemptedUndos.length, 2);
  assert.equal(attemptedUndos[0], attemptedUndos[1]);
  await page.unroute('**/api/command');

  await choose(pageActions, 'Rename…');
  await frame.getByLabel('Page name').fill('West Harbor Survey');
  await save();
  await title('West Harbor Survey').waitFor();

  if (width >= 1181) {
    const titleSize = await title('West Harbor Survey').evaluate(node => ({
      height: node.getBoundingClientRect().height,
      line: parseFloat(getComputedStyle(node).lineHeight),
    }));
    assert.ok(titleSize.height <= titleSize.line + 1, JSON.stringify(titleSize));
  }
  assert.equal(await subtitle.innerText(), line);
  await undo();
  await title(name).waitFor();

  await choose(pageActions);
  const markOpen = menu.getByRole('menuitem', { name: 'Mark open', exact: true });
  assert.equal(await markOpen.locator('[data-glyph="undo"]').count(), 1);
  await press(markOpen);
  await page.getByText('Marked open.', { exact: true }).waitFor();
  assert.equal((await view('knowledge_wiki_sections', linkArgs)).page.done_ms, null);
  const [doneUndo] = await Promise.all([
    page.waitForResponse(response => {
      if (new URL(response.url()).pathname !== '/api/command') return false;
      const request = response.request().postDataJSON();
      return request.kind === 'knowledge.page_done' && request.target.page_id === id && request.args.done === true;
    }),
    undo(),
  ]);
  assert.equal((await doneUndo.json()).status, 'committed');
  assert.notEqual((await view('knowledge_wiki_sections', linkArgs)).page.done_ms, null);

  await choose(pageActions, 'Copy link');
  await page.waitForFunction(() => window.copiedLink);
  const link = await page.evaluate(() => window.copiedLink);
  assert.deepEqual(Object.fromEntries(new URL(link).searchParams), { topic: 't1', wiki, page: id });
  const legacyLink = new URL(link);
  legacyLink.searchParams.delete('page');
  legacyLink.searchParams.set('wiki_page', id);
  for (const address of [link, legacyLink.href]) {
    const linkedPage = await context.newPage();
    linkedPage.on('pageerror', error => pageErrors.push(error.message));
    await linkedPage.goto(address);
    await linkedPage.getByRole('heading', { name, exact: true }).waitFor();
    const linkedFrame = linkedPage.locator('.wiki-page-frame');
    assert.equal(await linkedFrame.locator('.wiki-description').innerText(), line);
    await linkedFrame.locator('.wiki-section-reading').waitFor();
    assert.equal(await linkedFrame.locator('.wiki-section-prose').getByText(line, { exact: true }).count(), 0);
  }

  await page.bringToFront();

  await choose(pageActions, 'Delete page…');
  const form = frame.getByRole('form', { name: 'Delete ' + name });
  await form.getByText('Its one fact stays in Knowledge.', { exact: true }).waitFor();
  await page.screenshot({ path: join(output, 'delete-confirmation.png') });
  await press(form.getByRole('button', { name: 'Delete page' }));
  await page.getByText(name + ' deleted. Its facts stay in Knowledge.', { exact: true }).waitFor();
  assert.equal((await contents()).some(([page]) => page === id), false);
  await undo();
  await title(name).waitFor();
  assert.equal(await subtitle.innerText(), line);
  assert.deepEqual(await contents(), original);
  assert.equal((await description()).words, line);

  await press(contentsRail.getByRole('link', { name: 'Harbor Field Guide', exact: true }));
  await choose(wikiActions);
  await page.screenshot({ path: join(output, 'wiki-home-menu.png') });
  const homeLink = { topic: 't1', wiki };
  if (touch) {
    await press(menu.getByRole('menuitem', { name: 'Share…', exact: true }));
    assert.deepEqual(Object.fromEntries(new URL(await page.evaluate(() => window.sharedLink)).searchParams), homeLink);
    await choose(wikiActions);
  }
  await press(menu.getByRole('menuitem', { name: 'Copy link', exact: true }));
  await frame.getByText('Link copied', { exact: true }).waitFor();
  assert.deepEqual(Object.fromEntries(new URL(await page.evaluate(() => window.copiedLink)).searchParams), homeLink);
  await choose(wikiActions, 'Rename…');
  await frame.getByLabel('Wiki name').fill('Harbor Survey Guide');
  await save();
  await page.getByText('Harbor Survey Guide', { exact: true }).and(frame.locator('.wiki-overview-header .wiki-page-title')).waitFor();
  await undo();
  await page.getByText('Harbor Field Guide', { exact: true }).and(frame.locator('.wiki-overview-header .wiki-page-title')).waitFor();

  await choose(wikiActions, 'Wiki settings…');
  await frame.getByLabel('How often').selectOption('weekly');
  await save();
  await page.getByText('Wiki settings saved.', { exact: true }).waitFor();
  assert.equal((await view('knowledge_wiki', { wiki_id: wiki })).wiki.cadence, 'weekly');
  await choose(wikiActions, 'Archive wiki…');
  await press(frame.getByRole('form', { name: 'Archive Harbor Field Guide' }).getByRole('button', { name: 'Archive wiki' }));
  await frame.waitFor({ state: 'detached' });
  assert.equal((await view('knowledge_wikis', { topic_id: 't1' })).items.some(row => row.id === wiki), false);
  await undo();
  await wikiActions.waitFor();
  assert.deepEqual(await contents(), original);
  assert.deepEqual(pageErrors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  assert.equal(ended.code, 0, errors());
}
