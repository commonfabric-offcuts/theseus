import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', version = 'candidate'] = process.argv.slice(2);
assert.ok(out);
await mkdir(out, { recursive: true });
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const baseline = version === 'baseline';
const initialMode = baseline ? 'Cards' : 'Text';
const targetCard = 'c-77777777777777777777777777777777';
const searchWords = 'Crimsonchartreuse';
const report = [];
const webkitTransportMessages = [];
let browser;

const sheet = page => page.locator('#notebook-sheet-dialog[open]');
const windowFor = (page, id) => page.locator(`.notebook-window[data-notebook-page="${id}"]`);
const textEditor = scope => scope.locator('.notebook-text');
const visibleCard = (scope, title) => scope.locator('.deck-title').getByText(title, { exact: true });
const ready = page => page.locator('body[data-ready=true]').waitFor();

async function knowledge(page) {
  const panel = page.locator('#topic-knowledge');
  if (!await panel.isVisible()) await page.getByRole('tab', { name: /^Knowledge/ }).click();
  await panel.waitFor();
  return panel;
}

async function openRow(page, id) {
  const section = (await knowledge(page)).locator('.knowledge-resources');
  const row = section.locator(`a[data-page-id="${id}"]`);
  await section.locator('[data-page-id]').first().waitFor();
  if (!await row.isVisible()) await section.locator('.knowledge-resource-more').click();
  for (const open of await section.locator('[data-page-id][aria-expanded=true]').all()) await open.click();
  await row.click();
  await section.getByRole('button', { name: 'Open page ›' }).click();
  return sheet(page);
}

async function closeSheet(page) {
  const pane = sheet(page);
  await pane.locator('.notebook-sheet-close').click();
  await pane.waitFor({ state: 'hidden' });
}

async function expectView(scope, mode) {
  const editor = textEditor(scope);
  await editor.waitFor({ state: 'attached' });
  await editor.waitFor({ state: mode === 'Text' ? 'visible' : 'hidden' });
}

async function chooseView(page, scope, mode) {
  await scope.getByRole('button', { name: /^Edit page title:/ }).waitFor();
  const viewButton = scope.getByRole('group', { name: 'Notebook view' }).getByRole('button', { name: mode, exact: true });
  if (await viewButton.isVisible()) await viewButton.click();
  else {
    await scope.getByRole('button', { name: 'This page', exact: true }).click();
    await page.getByRole('group', { name: 'View', exact: true }).getByText(mode, { exact: true }).click();
  }
  await expectView(scope, mode);
}

async function capture(page, width, name) {
  await page.screenshot({ path: `${out}/${width}-${name}.png`, animations: 'disabled', caret: 'initial' });
  report.push({ width, case: name });
}

async function createPage(page, width, entry, actor) {
  const phone = width === 390;
  const title = `${entry} Notebook ${width}`;
  if (entry === 'Floating' || entry === 'Phone') {
    await page.locator(phone ? '#phone-note' : '#new-message').click();
    const composer = page.locator('#new-message-sheet[open]');
    await composer.getByRole('tab', { name: 'Note' }).click();
    await composer.locator('#inline-note-page').selectOption('');
    await composer.getByRole('button', { name: 'Start page', exact: true }).click();
  } else {
    const point = entry === 'Knowledge' ? await knowledge(page) : page.locator('#outcome-references');
    if (entry === 'Knowledge') {
      await point.getByRole('button', { name: 'Add to notes, files and links', exact: true }).click();
      await page.getByRole('menuitem', { name: 'New page', exact: true }).click();
    } else await point.getByRole('button', { name: '+ New page', exact: true }).click();
  }
  const draft = page.getByRole('textbox', { name: 'Page title', exact: true });
  await draft.fill(title);
  if (phone) await page.getByRole('button', { name: 'Done', exact: true }).click();
  else await draft.press('Enter');
  const scope = entry === 'Floating' ? page.locator('.notebook-window[data-notebook-page]') : sheet(page);
  await scope.getByRole('button', { name: 'Edit page title: ' + title, exact: true }).waitFor();
  await expectView(scope, initialMode);
  if (!baseline) {
    await scope.locator('.notebook-text:focus').waitFor();
    assert.equal(await textEditor(scope).evaluate(field => field.selectionStart), 0);
    assert.equal(await scope.locator('.deck-editor:visible').count(), 0);
    const writing = 'Text entered immediately after creation.';
    const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'memory.revise');
    await page.keyboard.insertText(writing);
    assert.match(await textEditor(scope).evaluate(field => field.value), /entered immediately/);
    const response = await (await saved).json();
    assert.equal(response.status, 'committed');
    const id = await scope.locator('[data-notebook-page-id]').getAttribute('data-notebook-page-id');
    const pageRecord = await control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: id } });
    assert.equal(pageRecord.body.trim(), writing);
  }
  await capture(page, width, entry.toLowerCase() + '-created');
  if (entry === 'Floating') {
    await scope.getByRole('button', { name: 'Close, keeping your writing' }).click();
    await scope.waitFor({ state: 'hidden' });
  } else await closeSheet(page);
}

async function notePencil(page, width) {
  await page.locator(width === 390 ? '#phone-note' : '#new-message').click();
  const pencil = page.locator('#new-message-sheet[open]');
  await pencil.getByRole('tab', { name: 'Note' }).click();
  return pencil;
}

async function shortcutCreatesPage(page, width, actor, words, title, name) {
  const pencil = await notePencil(page, width);
  await pencil.locator('#inline-note-page').selectOption('');
  const field = pencil.locator('#inline-writing-body');
  await field.fill(words);
  await field.press('Meta+Enter');
  const scope = sheet(page);
  await scope.getByRole('button', { name: 'Edit page title: ' + title, exact: true }).waitFor();
  await expectView(scope, initialMode);
  if (!baseline) {
    await scope.locator('.notebook-text:focus').waitFor();
    assert.equal(await textEditor(scope).evaluate(field => field.selectionStart), '## '.length);
    assert.equal(await scope.locator('.deck-editor:visible').count(), 0);
  }
  const id = await scope.locator('[data-notebook-page-id]').getAttribute('data-notebook-page-id');
  const pageRecord = await control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: id } });
  assert.equal(pageRecord.title, title);
  assert.equal(pageRecord.body.trim(), words ? '## ' + words.replace('\n', '\n\n') : '## ' + title);
  await capture(page, width, name);
  await closeSheet(page);
}

async function shortcutAddsCard(page, width, id) {
  const pencil = await notePencil(page, width);
  await pencil.locator('#inline-note-page').selectOption(id);
  const field = pencil.locator('#inline-writing-body');
  const title = 'Added with Command-Return at ' + width;
  await field.fill(title + '\nKeep this in the existing page.');
  await field.press('Meta+Enter');
  const scope = sheet(page);
  await expectView(scope, 'Cards');
  const card = visibleCard(scope, title);
  await card.waitFor();
  assert.equal(await card.evaluate(title => title.closest('.deck-card').getAttribute('aria-current')), 'true');
  await capture(page, width, 'command-return-add-card');
}

try {
  const { actor, origin } = await control({ method: 'ready' });
  const seeded = await control({ method: 'seed', memory_items: 5 });
  const [unviewed, saved, restore, linked, empty] = seeded.item_ids;
  const receipt = await control({ method: 'memory_revise', operation_id: '1507-explicit-card',
    item_id: linked, expected_revision: 1, title: 'Linked Notebook',
    body: `## Opening\n\nThis is the first card.\n\n## Target\n\nThe ${searchWords} card.\n\n<!-- theseus-card: {"id":"${targetCard}","aliases":[],"color":null} -->\n` });
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  const emptyReceipt = await control({ method: 'memory_revise', operation_id: '1507-empty',
    item_id: empty, expected_revision: 1, title: 'An empty Notebook', body: '' });
  assert.equal(emptyReceipt.status, 'committed', JSON.stringify(emptyReceipt));

  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 950 },
      colorScheme: phone ? 'dark' : 'light', hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const faults = [];
    page.on('pageerror', error => {
      // WebKit reports interrupted fixture requests when a document navigates or reloads.
      if (engine === 'webkit' && /^\/127\.0\.0\.1:\d+\/api\/(?:view|command) due to access control checks\.$/.test(error.message)) {
        webkitTransportMessages.push({ width, message: error.message });
      } else faults.push(error.message);
    });
    page.setDefaultTimeout(10_000);
    await page.goto(origin + '/?topic=t1');
    await ready(page);

    await expectView(await openRow(page, unviewed), initialMode);
    await capture(page, width, 'unviewed');
    await closeSheet(page);
    await openRow(page, saved);
    await chooseView(page, sheet(page), 'Cards');
    await closeSheet(page);
    await expectView(await openRow(page, saved), 'Cards');
    await capture(page, width, 'saved-cards');
    await chooseView(page, sheet(page), 'Text');
    await closeSheet(page);
    await expectView(await openRow(page, saved), phone && baseline ? 'Cards' : 'Text');
    await capture(page, width, 'saved-text');
    await closeSheet(page);

    if (!phone) {
      await openRow(page, restore);
      await chooseView(page, sheet(page), 'Text');
      await sheet(page).getByRole('button', { name: 'Pop out into a window' }).click();
      const floated = windowFor(page, restore);
      await expectView(floated, 'Text');
      await page.reload();
      await ready(page);
      await expectView(floated, 'Text');
      await chooseView(page, floated, 'Cards');
      await page.reload();
      await ready(page);
      await expectView(floated, baseline ? 'Text' : 'Cards');

      await chooseView(page, floated, 'Text');
      await page.evaluate(id => {
        const key = Object.keys(sessionStorage).find(name => {
          try { return JSON.parse(sessionStorage.getItem(name))?.some?.(row => row.id === id && row.mode === 'text'); }
          catch { return false; }
        });
        if (!key) throw Error('No saved floating window');
        const records = JSON.parse(sessionStorage.getItem(key));
        delete records.find(row => row.id === id).mode;
        sessionStorage.setItem(key, JSON.stringify(records));
      }, restore);
      await page.reload();
      await ready(page);
      await expectView(floated, initialMode);
      await capture(page, width, 'restored-without-mode');
      await floated.getByRole('button', { name: 'Close, keeping your writing' }).click();
      await floated.waitFor({ state: 'hidden' });
      await page.goto(origin + '/?topic=t1');
      await ready(page);
      await createPage(page, width, 'Floating', actor);
    }
    await page.goto(origin + (phone ? '/?topic=t1' : '/?workspace=w1'));
    await ready(page);
    await createPage(page, width, phone ? 'Phone' : 'Docked', actor);
    await page.goto(origin + '/?topic=t1');
    await ready(page);
    await createPage(page, width, 'Knowledge', actor);

    await page.goto(origin + '/?topic=t1');
    await ready(page);
    await shortcutCreatesPage(page, width, actor, 'Keyed Notebook\nWritten from Note.', 'Keyed Notebook', 'command-return-created');
    await shortcutCreatesPage(page, width, actor, '', 'Notebook page', 'command-return-empty');
    await openRow(page, linked);
    await chooseView(page, sheet(page), 'Text');
    await closeSheet(page);
    await page.getByRole('tab', { name: /^Feed/ }).click();
    await shortcutAddsCard(page, width, linked);
    await chooseView(page, sheet(page), 'Text');
    await closeSheet(page);
    await page.locator(phone ? '#phone-note' : '#new-message').click();
    const composer = page.locator('#new-message-sheet[open]');
    await composer.getByRole('tab', { name: 'Search' }).click();
    await composer.locator('#inline-search-query').fill(searchWords);
    await composer.getByRole('option').filter({ hasText: 'Linked Notebook' }).click();
    await expectView(sheet(page), 'Cards');
    await visibleCard(sheet(page), 'Target').waitFor();
    assert.equal(await visibleCard(sheet(page), 'Target').evaluate(title => title.closest('.deck-card').getAttribute('aria-current')), 'true');
    await capture(page, width, 'card-search');
    await chooseView(page, sheet(page), 'Text');
    await closeSheet(page);

    await page.goto(origin + `/?cards=${linked}&card=${targetCard}`);
    await ready(page);
    const full = page.locator('#deck-page');
    await expectView(full, 'Cards');
    await visibleCard(full, 'Target').waitFor();
    assert.equal(await visibleCard(full, 'Target').evaluate(title => title.closest('.deck-card').getAttribute('aria-current')), 'true');
    await capture(page, width, 'explicit-card-link');

    await page.goto(origin + `/?cards=${empty}&write=new`);
    await ready(page);
    await expectView(full, initialMode);
    const firstEditor = full.locator(baseline ? '.deck-editor:focus' : '.notebook-text:focus');
    await firstEditor.waitFor();
    await page.goto(origin + `/?cards=${empty}&view=cards&write=new`);
    await ready(page);
    await expectView(full, 'Cards');
    await full.locator('.deck-editor:focus').waitFor();
    report.push({ width, case: 'empty-writing-link-default-and-cards' });
    assert.deepEqual(faults, []);
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  const clean = await exit;
  await writeFile(out + '/report.json', JSON.stringify({ engine, version, report, webkitTransportMessages, cleanup: clean, errors: errors() }, null, 2));
}
