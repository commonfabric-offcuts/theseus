import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out] = process.argv.slice(2);
const renameOnly = process.argv.includes('--rename-only');
assert.ok(out);
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser, page;
const rail = '#things .things-sec[data-key="notebook"]';
const panels = '.notebook-window';
const firstCard = '.deck-card .deck-words';
const sheet = page => page.locator('#notebook-sheet-dialog[open]');
const popSheet = page => sheet(page).getByRole('button', { name: 'Pop out into a window' }).click();

async function blankHeader(header) {
  const point = await header.evaluate(node => {
    const box = node.getBoundingClientRect(), y = box.y + box.height / 2;
    for (let x = box.x + 8; x < box.right; x += 4) {
      if (document.elementFromPoint(x, y) === node) return { x, y };
    }
  });
  assert.ok(point);
  return point;
}

// This multi-window regression also needs unobstructed access to the right rail.
async function clearRail(page, panel) {
  const point = await blankHeader(panel.locator('.floating-window-header'));
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x - 280, point.y - 70, { steps: 8 });
  await page.mouse.up();
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const seed = await control({ method: 'seed', memory_items: 3 });
  const [one, two, three] = seed.item_ids;
  for (const [item_id, title] of [[one, 'Garden notes'], [two, 'Seed list'], [three, 'Third notebook']]) {
    const receipt = await control({ method: 'memory_revise', operation_id: '711-' + item_id, item_id,
      expected_revision: 1, title, body: '## Watering\n\nLemon trees need regular water.\n\n## Soil\n\nAdd compost.' });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  }
  const image = await control({ method: 'agent_message', operation_id: '711-picture', sender: agent,
    topic_id: 't1', source: 'topic', addressees: [actor], intent: 'tell', join: true, member: true,
    divergence_reason: 'A picture for the shared stack check.', body: 'The garden picture.',
    attachments: [{ name: 'Garden.png', png: [800, 540] }] });
  assert.equal(image.status, 'committed', JSON.stringify(image));
  const cover = await control({ method: 'stack_act', kind: 'stack.cover',
    sender: actor, message_id: image.result.message_id, operation_id: '711-cover',
    args: { nature: 'Build', stands: 'The live garden notebook.', payload: {
      kind: 'page', text: 'Open the garden note', message_id: image.result.message_id,
      link: origin + '/?topic=t1&page=' + one,
    } } });
  assert.equal(cover.status, 'committed', JSON.stringify(cover));
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const previousTopic = 'notebook-back-711';
  await control({ method: 'navigation_topics', topics: [{ id: previousTopic, title: 'Before garden notes' }] });
  const link = await control({ method: 'agent_message', operation_id: '711-back-link', sender: 'person',
    topic_id: previousTopic, source: 'topic', body: '[Open garden topic](?topic=t1)', divergence_reason: 'A history entry for the rename check.' });
  assert.equal(link.status, 'committed', JSON.stringify(link));
  page = await browser.newPage({ viewport: { width: 1280, height: 950 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(9_000);
  const renameErrors = [];
  page.on('pageerror', error => renameErrors.push(error.stack));
  await page.goto(origin + '/?topic=' + previousTopic);
  await page.locator('body[data-ready=true]').waitFor();
  await page.evaluate(() => { window.notebookBackProbe = true; });
  const readThird = () => control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: three } });
  for (const floating of [false, true]) {
    await page.getByRole('link', { name: 'Open garden topic', exact: true }).click();
    await page.waitForURL('**/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const shelf = page.locator(rail);
    if (await shelf.getAttribute('open') === null) await shelf.locator('summary').click();
    await shelf.locator('a[data-page-id="' + three + '"]').click();
    if (floating) await popSheet(page);
    const editingTitle = floating ? page.locator(panels + '[data-notebook-page="' + three + '"]') : sheet(page);
    const prior = floating ? 'Third notebook after docked Back' : 'Third notebook';
    const renamed = 'Third notebook after ' + (floating ? 'floating' : 'docked') + ' Back';
    await editingTitle.getByRole('button', { name: 'Edit page title: ' + prior }).click();
    const field = editingTitle.getByRole('textbox', { name: 'Page title' });
    await field.fill(renamed);
    assert.equal(await field.evaluate(input => input === document.activeElement), true);
    assert.equal((await readThird()).title, prior);
    await page.goBack();
    await page.waitForURL('**/?topic=' + previousTopic);
    await editingTitle.waitFor({ state: 'detached' });
    await page.locator('#topic-title').getByText('Before garden notes', { exact: true }).waitFor();
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.evaluate(() => window.notebookBackProbe), true, 'Back occurred in the same document');
    assert.equal((await readThird()).title, renamed, 'Back preserved the focused title rename');
    assert.deepEqual(renameErrors, []);
    report.push({ focusedRenameBack: true, surface: floating ? 'floating' : 'docked', title: renamed });
  }
  await page.close();

  for (const layout of renameOnly ? [] : ['paper', 'bookends', 'phone', 'coarse']) {
    const phone = layout === 'phone', touch = phone || layout === 'coarse';
    const context = await browser.newContext({ viewport: { width: phone ? 390 : 1280, height: phone ? 844 : 950 },
      colorScheme: layout === 'paper' ? 'light' : 'dark', hasTouch: touch, isMobile: phone, reducedMotion: 'reduce' });
    const runtimeErrors = [];
    page = await context.newPage();
    page.on('pageerror', error => runtimeErrors.push(error.stack));
    page.setDefaultTimeout(9_000);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    if (layout === 'paper') await page.getByRole('button', { name: 'Paper', exact: true }).click();
    const openRail = async () => {
      const toggle = page.locator('#things-open');
      if (await toggle.isVisible() && await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
      const section = page.locator(rail);
      await section.waitFor();
      if (await section.getAttribute('open') === null) await section.locator('summary').click();
      return section;
    };
    const section = await openRail();
    const row = id => section.locator('a[data-page-id="' + id + '"]');
    if (layout === 'paper') await page.getByRole('link', { name: 'Open the garden note', exact: true }).click();
    else await row(one).click();
    if (!touch) await popSheet(page);
    const garden = touch ? page.locator('#notebook-sheet-dialog[open]') : page.locator(panels + '[data-notebook-page="' + one + '"]');
    await garden.locator(firstCard).first().waitFor();
    assert.equal(await page.locator(panels).count(), touch ? 0 : 1);
    if (touch) {
      const box = await garden.boundingBox();
      assert.equal(box.width, phone ? 390 : 1280);
      assert.equal(box.height, phone ? 844 : 950);
      const back = garden.getByRole('button', { name: 'Back, keeping your writing' });
      const backBox = await back.boundingBox();
      const titleBox = await garden.locator('.notebook-sheet-title').boundingBox();
      assert.ok(backBox.height >= 44 && backBox.x < titleBox.x);
      await garden.locator(firstCard).first().tap();
      await garden.locator('textarea.deck-editor').waitFor();
      await back.click();
      await garden.waitFor({ state: 'hidden' });
    } else {
      const words = garden.locator(firstCard).first();
      await garden.getByRole('button', { name: 'This page', exact: true }).waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const point = await words.evaluate(element => {
        const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
        const range = document.createRange();
        range.setStart(text, 3);
        range.setEnd(text, 4);
        const { x, y, width, height } = range.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return { x: x - box.x + width / 4, y: y - box.y + height / 2 };
      });
      await words.click({ position: point });
      const field = garden.locator('textarea.deck-editor');
      await field.waitFor();
      assert.equal(await field.evaluate(el => el.selectionStart), 'Watering\n'.length + 3);
      await page.screenshot({ path: out + '/' + layout + '-editing.png', caret: 'initial' });
      await page.keyboard.insertText('!');
      await page.keyboard.press('Escape');
      await field.waitFor({ state: 'hidden' });
      await garden.getByText('Lem!on trees need regular water.').waitFor();
      await garden.getByRole('button', { name: 'Edit page title: Garden notes' }).click();
      await garden.getByRole('textbox', { name: 'Page title' }).fill('Garden notes ' + layout);
      await page.keyboard.press('Escape');
      await garden.getByRole('button', { name: 'Edit page title: Garden notes ' + layout }).waitFor();
      if (await field.isVisible()) await page.keyboard.press('Escape');
      const band = garden.locator('.floating-window-header');
      const blank = await blankHeader(band);
      await page.mouse.click(blank.x, blank.y);
      assert.equal(await garden.getAttribute('data-folded'), 'true');
      await page.screenshot({ path: out + '/' + layout + '-folded.png' });
      if (layout === 'paper') {
        await garden.locator('.notebook-window-saved time').waitFor({ state: 'attached' });
        const saved = await control({ method: 'agent_view', actor, name: 'memory_current', args: { item_id: one } });
        const revision = await control({ method: 'memory_revise', operation_id: '711-folded-source', item_id: one,
          expected_revision: saved.source_ref.revision, title: saved.title, body: saved.body.replace('Add compost.', 'Add more compost.') });
        assert.equal(revision.status, 'committed', JSON.stringify(revision));
      }
      await garden.locator('.floating-window-title').click();
      assert.equal(await garden.getAttribute('data-folded'), 'false');
      await garden.locator(firstCard).first().waitFor();
      if (layout === 'paper') await garden.getByText('Add more compost.', { exact: true }).waitFor();

      await garden.locator('.deck-card').first().focus();
      await page.keyboard.press('Enter');
      await field.fill('A card below');
      await page.keyboard.press('Escape');
      await garden.getByText('A card below', { exact: true }).waitFor();
      await garden.locator('.deck-card').filter({ hasText: 'A card below' }).focus();
      await page.keyboard.press('Alt+Enter');
      await field.fill('A card above');
      await page.keyboard.press('Escape');
      assert.deepEqual(await garden.locator('.deck-title').allTextContents(),
        ['Watering', 'A card above', 'A card below', 'Soil']);
      await garden.getByText('A card below', { exact: true }).click();
      await field.fill('A card below\n\nWords to split');
      await field.evaluate(el => el.setSelectionRange(el.value.indexOf('Words'), el.value.length));
      await page.keyboard.press('Meta+Enter');
      assert.equal((await field.inputValue()).trim(), 'Words to split');
      await page.keyboard.press('Escape');
      await garden.getByText('Words to split', { exact: true }).waitFor();
      await clearRail(page, garden);
      await row(two).click();
      await popSheet(page);
      const second = page.locator(panels + '[data-notebook-page="' + two + '"]');
      await second.locator(firstCard).first().waitFor();
      await clearRail(page, second);
      if (layout === 'paper') {
        const other = await context.newPage();
        await other.goto(origin + '/?topic=t1');
        await other.locator('body[data-ready=true]').waitFor();
        await other.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
        assert.equal(await other.locator(panels).count(), 0, 'another tab does not reopen these editors');
        await other.close();
        await page.bringToFront();
        await page.reload();
        await garden.getByRole('button', { name: 'New card (Return)' }).waitFor();
        await second.getByRole('button', { name: 'New card (Return)' }).waitFor();

        await row(three).click();
        await popSheet(page);
        const third = page.locator(panels + '[data-notebook-page="' + three + '"]');
        await third.getByRole('button', { name: 'New card (Return)' }).waitFor();
        await page.waitForFunction(id => document.activeElement.closest('[data-notebook-page]')?.dataset.notebookPage === id, three);
        const reads = [];
        const countRead = request => {
          if (!request.url().endsWith('/api/view') || !request.postData()) return;
          const { name, args } = request.postDataJSON();
          if (['memory_items', 'memory_status', 'memory_current'].includes(name)) reads.push([name, args]);
        };
        await page.waitForLoadState('networkidle');
        await page.evaluate(() => document.activeElement.blur());
        page.on('request', countRead);
        const refreshed = page.waitForResponse(response => {
          if (!response.url().endsWith('/api/view')) return false;
          const read = response.request().postDataJSON();
          return read?.name === 'memory_items' && read.args.limit === 1;
        });
        // The agent is already a member and participant. One post makes this
        // count about a single commit, separate from draft or membership acts.
        refreshed.catch(() => {});
        const update = await control({ method: 'agent_message', operation_id: '711-unrelated-commit', sender: agent,
          topic_id: 't1', whole_topic: true, post_args: { addressees: [actor], intent: 'tell',
            divergence_reason: 'An independent fixture post to check Notebook refresh grouping.' },
          body: 'Fresh unrelated words.' });
        assert.equal(update.status, 'committed', JSON.stringify(update));
        await refreshed;
        await page.waitForLoadState('networkidle');
        page.off('request', countRead);
        report.push({ layout, commit: 'unrelated Tell with three open editors', reads });
        assert.equal(reads.filter(([name, args]) => name === 'memory_items' && args.limit === 1).length, 1);
        assert.equal(await page.evaluate(() => document.activeElement.closest('.notebook-window') === null), true);
        await third.getByRole('button', { name: 'Close, keeping your writing' }).click();
      }
      const thumb = page.locator('#things [data-rail-image] img').first();
      await thumb.click();
      const picture = page.locator('.image-window');
      await picture.locator('.floating-window-body img').waitFor();
      assert.equal(await page.locator('#message-windows>.floating-window').count(), 3);
      await page.screenshot({ path: out + '/' + layout + '-three-windows.png' });
      await row(one).click();
      const order = window => window.evaluate(el => Number(el.style.zIndex));
      assert.ok(await order(garden) > await order(second));
      assert.ok(await order(garden) > await order(picture));
      await garden.getByRole('button', { name: 'Close, keeping your writing' }).click();
      await picture.getByRole('button', { name: 'Close window' }).click();
      await second.getByRole('button', { name: 'Close, keeping your writing' }).click();
      if (layout === 'paper') {
        await row(one).click();
        await popSheet(page);
        await garden.locator(firstCard).first().waitFor();
        const drag = await band.boundingBox();
        await page.mouse.move(drag.x + 315, drag.y + 20);
        await page.mouse.down();
        await page.mouse.move(drag.x + 260, drag.y - 20, { steps: 8 });
        await page.mouse.up();
        const moved = await garden.boundingBox();
        assert.ok(moved.x < drag.x - 35 && moved.y < drag.y - 20);
        assert.equal(await garden.getAttribute('data-folded'), 'false');
        await page.reload();
        await garden.locator(firstCard).first().waitFor();
        assert.deepEqual(await garden.boundingBox(), moved);
        await garden.getByRole('button', { name: 'Close, keeping your writing' }).click();
      }
      // Keep the fixture title and body predictable for the next layout.
      const reset = await control({ method: 'agent_view', sender: agent, name: 'memory_current', args: { item_id: one } });
      if (reset.source_ref?.revision) {
        assert.match(reset.body, /Lem!on trees/);
        const receipt = await control({ method: 'memory_revise', operation_id: '711-reset-' + layout, item_id: one,
          expected_revision: reset.source_ref.revision, title: 'Garden notes',
          body: '## Watering\n\nLemon trees need regular water.\n\n## Soil\n\nAdd compost.' });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      }
    }
    const newPage = async () => (await openRail()).getByRole('button', { name: '+ New page' }).click();
    const draft = page.locator(touch ? '.notebook-window-mobile[open]' : panels).filter({
      has: page.getByRole('textbox', { name: 'First card' }),
    });
    const first = draft.getByRole('textbox', { name: 'First card' });
    await newPage();
    await first.waitFor();
    assert.equal(await first.evaluate(el => document.activeElement === el), true);
    await page.keyboard.press('Escape');
    await draft.waitFor({ state: 'hidden' });
    await newPage();
    await first.fill('Keep these words');
    await page.screenshot({ path: out + '/' + layout + '-draft.png', caret: 'initial' });
    const draftBack = draft.getByRole('button', { name: touch ? 'Back, keeping your writing' : 'Close, keeping your writing' });
    if (touch) {
      const backBox = await draftBack.boundingBox();
      const titleBox = await draft.getByRole('textbox', { name: 'Page title' }).boundingBox();
      assert.ok(backBox.height >= 44 && backBox.x < titleBox.x);
    }
    await draftBack.click();
    await draft.getByText('Discard this page?').waitFor();
    await page.screenshot({ path: out + '/' + layout + '-discard.png' });
    await draft.getByRole('button', { name: 'Keep editing' }).click();
    assert.equal(await first.inputValue(), 'Keep these words');
    await draftBack.click();
    await draft.getByRole('button', { name: 'Discard', exact: true }).click();
    await draft.waitFor({ state: 'hidden' });
    await newPage();
    await first.fill('New ' + layout + '\n\nA first card');
    await page.keyboard.press('Escape');
    const made = sheet(page);
    await made.getByText('A first card').waitFor();
    await page.screenshot({ path: out + '/' + layout + '-new-page.png' });
    await made.getByRole('button', { name: touch ? 'Back, keeping your writing' : 'Close, keeping your writing' }).click();
    const after = await openRail();
    await after.locator('.things-list a.row').first().filter({ hasText: 'New ' + layout }).waitFor();
    if (await page.locator('#things-open').isVisible() &&
        await page.locator('#things-open').getAttribute('aria-expanded') === 'true')
      await page.keyboard.press('Escape');
    const compose = async () => {
      await page.locator('#new-message').click();
      const composer = page.locator('#new-message-sheet[open]');
      await composer.getByRole('tab', { name: 'Note' }).click();
      await composer.locator('#inline-note-page').selectOption('');
      return composer;
    };
    let composer = await compose();
    await composer.getByRole('button', { name: 'Start page' }).click();
    await first.waitFor();
    assert.equal(await first.inputValue(), '');
    await page.keyboard.press('Escape');
    await draft.waitFor({ state: 'hidden' });
    composer = await compose();
    await composer.locator('#inline-writing-body').fill('From composer ' + layout + '\n\nKept from the composer');
    await composer.getByRole('button', { name: 'Start page' }).click();
    assert.equal(await first.inputValue(), 'From composer ' + layout + '\n\nKept from the composer');
    await draft.getByRole('textbox', { name: 'Page title' }).fill('Titled ' + layout);
    await page.keyboard.press('Enter');
    const composed = touch ? made : page.locator(panels);
    await composed.getByRole('button', { name: 'Edit page title: Titled ' + layout }).waitFor();
    const editing = composed.locator('.deck-editor');
    await editing.waitFor();
    assert.match(await editing.inputValue(), /Kept from the composer/);
    await page.keyboard.press('Escape');
    await composed.getByRole('button', { name: touch ? 'Back, keeping your writing' : 'Close, keeping your writing' }).click();
    composer = await compose();
    assert.equal(await composer.locator('#inline-writing-body').inputValue(), '');
    if (layout === 'paper') {
      const kept = 'The tab closed before the page existed.';
      await composer.locator('#inline-writing-body').fill(kept);
      await page.locator('#inline-save-state [data-save="saved"], #inline-save-state[data-save="saved"]').waitFor({ state: 'attached' });
      await composer.getByRole('button', { name: 'Start page' }).click();
      assert.equal(await first.inputValue(), kept);
      await page.close();
      page = await context.newPage();
      page.on('pageerror', error => runtimeErrors.push(error.stack));
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      composer = await compose();
      assert.equal(await composer.locator('#inline-writing-body').inputValue(), kept);
      await composer.locator('#inline-writing-body').fill('');
      await page.locator('#inline-save-state [data-save="saved"], #inline-save-state[data-save="saved"]').waitFor({ state: 'attached' });
    }
    assert.deepEqual(runtimeErrors, []);
    report.push({ layout, passed: true });
    await context.close();
  }
} catch (error) {
  report.push({ error: error.stack, url: page?.url() });
  await page?.screenshot({ path: out + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(out + '/report.json', JSON.stringify({ report, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
