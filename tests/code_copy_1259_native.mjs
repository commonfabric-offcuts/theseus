import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine] = process.argv.slice(2);
const playwright = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const fence = '\x60'.repeat(3);
const script = 'npm test -- --grep fence';
const linkedCode = 'npm test';
const linkedBody = '[`npm test`](/?topic=t1)\n\n[Run `npm test` now](/?topic=t1)';
const twoChips = '[`npm test` and `npm lint`](/?topic=t1)';
const block = 'blocks';
const multiple = 'cd ~/theseus/designer\n./an inbox\n./an watch --once';
const body = [
  "Here's the fix. Run \x60" + script + "\x60 first, then set \x60AIM_ENGINE=webkit\x60 to repeat it in Safari.",
  'The one-line form:', fence + block + '\n' + fence,
  'The three-line form:', fence + '\n' + block + '\n' + fence,
  'A longer block:', fence + '\n' + multiple + '\n' + fence,
  'The flag is \x60--grep\x60, not \x60-g\x60.',
].join('\n\n');
const ticket = process.env.AIM_TONY_CODE_SOURCE ? await readFile(process.env.AIM_TONY_CODE_SOURCE, 'utf8') :
  'Code such as \x60those cases\x60 should have a clean copy.\n\n' +
  fence + 'blocks\n' + fence + '\n\n' + fence + '\nblocks\n' + fence;
const design = { family: 'poster', face: 'anton', crop: 'headline', loudness: 1, seed: 42,
  palette: { ground: '#f5f0e4', ink: '#282225', accent: '#8b2e3f' } };
const results = [];
let browser;

await mkdir(output, { recursive: true });
const note = await control({ method: 'wiki_frame_setup', notes: true, notes_suffix: '\n\n## Code example\n' + body });
const { origin } = await control({ method: 'ready' });
const fixtures = {};
const clippedFence = fence + '\n' + 'Unfinished excerpt. '.repeat(160) + '\n' + fence;
for (const [name, words] of Object.entries({ plain: body, designed: body, own: ticket, clipped: clippedFence,
  linked: linkedBody, 'linked-own': linkedBody })) {
  const topic = 'code-copy-' + name;
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: topic }] });
  const own = name === 'own' || name === 'linked-own';
  const sent = await control({ method: 'agent_message', topic_id: topic, operation_id: topic, join: !own,
    sender: own ? 'person' : undefined, source: 'topic', body: words, whole_topic: true,
    post_args: { divergence_reason: 'Put the code sample in its own dossier.' } });
  assert.equal(sent.status, 'committed', JSON.stringify(sent));
  fixtures[name] = { topic, id: sent.result.message_id };
}
await control({ method: 'outcome_reference', operation_id: 'code-copy-notebook', item_id: 'code-copy-notebook',
  title: 'Notebook code', body: '## Command\n' + body + '\n\n' + linkedBody + '\n\n' + twoChips });

const chip = (host, words = script) => host.locator('code.md-code').filter({ hasText: words }).first();
const cardOf = (p, { id }) => p.locator('#messages .message-card[data-id="' + id + '"]');
const gesture = (locator, phone, options) => phone ? locator.tap(options) : locator.click(options);
const litPassages = page => page.evaluate(() => ['lit-passage', 'reader-lit-passage', 'reader-designed-passage']
  .reduce((count, name) => count + (CSS.highlights?.get(name)?.size ?? 0), 0));
const textPoint = code => code.evaluate(element => {
  const box = element.getBoundingClientRect(), first = element.getClientRects()[0];
  return { x: first.left - box.left + Math.min(12, first.width / 2), y: first.top - box.top + first.height / 2 };
});

async function copy(p, locator, expected, options, keyboard = false) {
  const before = await p.evaluate(() => window.writes.length);
  if (keyboard) {
    await locator.focus();
    await p.keyboard.press('Enter');
  } else await gesture(locator, p.phone, options);
  await p.waitForFunction(n => window.writes.length === n + 1, before);
  const last = await p.evaluate(() => window.writes.at(-1));
  assert.deepEqual(last, { text: expected, activation: true });
}

async function copyControl(p, anchor, selector) {
  // Wiki Notes can repaint code while loading its revision. Resolve the Copy
  // control from the current node after scrolling and moving the pointer.
  await anchor.waitFor();
  await anchor.evaluate(node => node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }));
  if (!p.phone) await anchor.hover(selector === '.inline-code-copy' ? { position: await textPoint(anchor) } : {});
  const id = await anchor.getAttribute('id');
  const control = id
    ? p.locator('button[aria-controls="' + id + '"]')
    : anchor.locator(selector);
  await control.waitFor();
  assert.equal(await control.getAttribute('aria-label'), 'Copy');
  assert.equal(await control.getAttribute('title'), null);
  return control;
}

async function open(context, route) {
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  page.phone = context.phone;
  page.errors = [];
  page.on('pageerror', failure => page.errors.push(failure.message));
  await page.route('**/api/view', async route => {
    const query = route.request().postDataJSON();
    // Keep the server's excerpt on screen while the expanded source is unavailable.
    if (query.name === 'source' && query.args?.source_ref?.id === fixtures.clipped.id) {
      return route.fulfill({ status: 503, json: { error: { code: 'BUSY', message: 'Fixture source is still loading.' } } });
    }
    if (!['topic_opening', 'topic_dossiers', 'topic_messages', 'source'].includes(query.name)) return route.continue();
    const { id, topic } = fixtures.designed;
    if (query.args?.topic_id !== topic && query.args?.source_ref?.id !== id) return route.continue();
    const response = await route.fetch();
    const data = await response.json();
    const item = (data.feed?.items ?? data.items)?.find(item => item.id === id) ??
      (data.source_ref?.id === id ? data : null);
    if (item) { item.design = design; item.design_revision = 1; }
    await route.fulfill({ response, json: data });
  });
  await page.goto(origin + route);
  await page.locator('body[data-ready=true]').waitFor();
  return page;
}

async function verifyFences(p, host, payloads = [block, block, multiple]) {
  const fences = host.locator('.md-fence');
  assert.equal(await fences.count(), payloads.length);
  const insets = [];
  for (const [index, payload] of payloads.entries()) {
    const anchor = fences.nth(index);
    assert.equal(await anchor.locator('.md-pre').textContent(), payload);
    const control = await copyControl(p, anchor, '.fence-copy');
    const layout = await anchor.evaluate((element, id) => {
      const button = id ? document.querySelector('button[aria-controls="' + id + '"]') : element.querySelector('button');
      const rect = button.getBoundingClientRect();
      const pre = element.querySelector('.md-pre').getBoundingClientRect();
      const wrap = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height, beside: pre.right <= rect.left + 1,
        inset: getComputedStyle(element.querySelector('.md-pre')).paddingLeft,
        noBand: pre.top - wrap.top < 2, overflow: document.documentElement.scrollWidth > innerWidth };
    }, await anchor.getAttribute('id'));
    assert.ok(layout.beside && layout.noBand && !layout.overflow, JSON.stringify(layout));
    insets.push(layout.inset);
    if (p.phone) assert.ok(layout.width >= 44 && layout.height >= 44, JSON.stringify(layout));
    await copy(p, control, payload);
    await p.waitForFunction(() => document.querySelector('[role=status].fence-copy-announcement')?.textContent === 'Copied fenced text.');
    assert.equal(await litPassages(p), 0, 'the fence Copy button clears the passage light');
  }
  assert.equal(new Set(insets).size, 1, 'short and long fences share the same left padding');
}

async function verifyReadOnly(p, host, name) {
  const code = chip(host);
  await code.waitFor();
  await code.scrollIntoViewIfNeeded();
  await p.evaluate(() => document.fonts.ready);
  assert.equal(await code.getAttribute('title'), null);
  const { designed, background } = await code.evaluate(element => ({
    designed: Boolean(element.closest('.designed-card')),
    background: getComputedStyle(element).backgroundColor,
  }));
  assert.equal(background === 'rgba(0, 0, 0, 0)', !designed && !process.argv.includes('--control'));
  const place = () => code.evaluate(element => {
    const chip = element.getBoundingClientRect(), line = element.parentElement.getBoundingClientRect();
    return [chip.left - line.left, chip.top - line.top, chip.width, chip.height].map(value => Math.round(value * 100) / 100);
  });
  const position = await textPoint(code);
  if (!p.phone) await code.hover({ position });
  const beforeCopy = await place(), litBeforeCopy = await litPassages(p);
  await copy(p, code, script, { position });
  await p.waitForFunction(() => document.querySelector('.md-code[data-copied]') &&
    document.querySelector('[role=status].fence-copy-announcement')?.textContent === 'Copied');
  assert.equal(await p.locator('.inline-code-badge').textContent(), '✓ Copied');
  assert.equal(await litPassages(p), 0, 'the Copy click clears the passage light');
  assert.equal(await p.locator('#quote-selection:visible').count(), 0, 'Copy leaves the Reader quote closed');
  assert.deepEqual(await place(), beforeCopy, 'Copy feedback leaves the line in place');
  await p.screenshot({ path: join(output, name + '.png') });
  await host.locator('.md-code[data-copied]').waitFor({ state: 'detached' });
  if (!p.phone) {
    if (litBeforeCopy) {
      await p.mouse.move(0, 0);
      await code.hover({ position: await textPoint(code) });
      assert.equal(await litPassages(p), litBeforeCopy, 'the pointer can light the passage again');
    }
    const anchor = await code.boundingBox();
    const before = await p.evaluate(() => window.writes.length);
    await p.mouse.move(anchor.x + 9, anchor.y + anchor.height / 2);
    await p.mouse.down();
    await p.mouse.move(anchor.x + Math.min(83, anchor.width - 6), anchor.y + anchor.height / 2, { steps: 7 });
    await p.mouse.up();
    assert.ok((await p.evaluate(() => getSelection().toString())).length > 1, 'drag still selects the code');
    assert.equal(await p.evaluate(() => window.writes.length), before);
    await p.evaluate(() => getSelection().removeAllRanges());
  }
  await verifyFences(p, host);
}

async function verifyEditing(p, host, words, field, body, screenshot) {
  const code = chip(host, words);
  const button = await copyControl(p, code, '.inline-code-copy');
  await copy(p, button, words);
  if (!p.phone) await copy(p, button, words, undefined, true);
  assert.equal(await field.isVisible(), false, 'the button leaves editing closed');
  if (screenshot) await p.screenshot({ path: join(output, screenshot + '.png') });
  await gesture(code, p.phone, { position: await textPoint(code) });
  await field.waitFor();
  const value = await field.evaluate(el => el.value);
  assert.equal(value, body ?? value);
  const caret = await field.evaluate(element => element.selectionStart);
  assert.ok(caret > value.indexOf(words) - 2 && caret <= value.indexOf(words) + words.length,
    'caret is inside the clicked code: ' + JSON.stringify({ caret, value }));
}

async function verifyLinkedCode(p, host) {
  const link = host.getByRole('link', { name: linkedCode, exact: true });
  const code = link.locator('code.md-code');
  await code.waitFor();
  assert.equal(await link.locator('button').count(), 0, 'Copy is outside the anchor');
  assert.equal(new URL(await link.getAttribute('href'), origin).searchParams.get('topic'), 't1');
  const id = await code.getAttribute('id');
  const button = id ? p.locator('button[aria-controls="' + id + '"]') :
    link.locator('xpath=following-sibling::*[1]').locator('button.inline-code-copy');
  if (p.phone) {
    assert.equal(await button.isVisible(), false, 'a phone keeps the linked chip for navigation');
    return;
  }
  const layout = () => code.evaluate(element => [element.offsetWidth, element.parentElement.offsetWidth]);
  const before = await layout(), url = p.url();
  await code.hover({ position: await textPoint(code) });
  await copy(p, button, linkedCode);
  await copy(p, button, linkedCode, undefined, true);
  assert.deepEqual(await layout(), before, 'the Copy overlay does not move the words');
  assert.equal(p.url(), url, 'Copy leaves the link closed');
  assert.equal(await p.locator('.message-edit-in-card .message-edit-field:visible, .deck-editor:visible').count(), 0, 'Copy leaves editing closed');
}

try {
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const context = await browser.newContext({ viewport: { width, height: 900 },
      hasTouch: width === 390, isMobile: width === 390, colorScheme: look === 'black' ? 'dark' : 'light' });
    context.phone = width === 390;
    await context.addInitScript(look => {
      localStorage.setItem('theseus-look', look);
      window.writes = [];
      const native = navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText = text => {
        window.writes.push({ text, activation: navigator.userActivation.isActive });
        return native(text);
      };
    }, look);
    const name = width + '-' + look;
    try {
      for (const kind of ['plain', 'designed']) {
        const data = fixtures[kind], p = await open(context, '/?topic=' + data.topic);
        const card = cardOf(p, data);
        const host = card.locator(kind === 'designed' ? '.designed-card [data-designed-words]:not(a)' : '.message-preview');
        await verifyReadOnly(p, host, name + '-' + kind);
        assert.equal(await p.locator('#reader').evaluate(e => e.open), false);
        assert.deepEqual(p.errors, []);
        await p.close();
      }
      const plain = fixtures.plain, reader = await open(context, '/?topic=' + plain.topic + '&message=' + plain.id);
      await verifyReadOnly(reader, reader.locator('#source-body'), name + '-reader');
      assert.deepEqual(reader.errors, []);
      await reader.close();
      const own = fixtures.own, message = await open(context, '/?topic=' + own.topic);
      const ownCard = cardOf(message, own), edit = message.locator('.message-edit-in-card .message-edit-field');
      await verifyFences(message, ownCard, ['blocks', 'blocks']);
      await verifyEditing(message, ownCard, 'those cases', edit, ticket, name + '-own');
      if (width === 390 && look === 'paper') {
        await edit.fill(ticket.replace('those cases', 'fresh code'));
        await ownCard.getByRole('button', { name: 'Done' }).click();
        const fresh = chip(ownCard, 'fresh code');
        await fresh.waitFor();
        assert.equal(await fresh.evaluate(e => e.classList.contains('inline-code-editable')), true);
        assert.ok(await fresh.getAttribute('id'), 'the edited card keeps its external Copy control');
        await copy(message, await copyControl(message, fresh, '.inline-code-copy'), 'fresh code');
      }
      assert.deepEqual(message.errors, []);
      await message.close();
      const notebook = await open(context, '/?cards=code-copy-notebook');
      const notebookCard = notebook.locator('.deck-card:not(.deck-writing)').first();
      await verifyFences(notebook, notebookCard);
      await verifyLinkedCode(notebook, notebookCard);
      const twoCodeLink = notebookCard.getByRole('link', { name: 'npm test and npm lint', exact: true });
      const twoControls = twoCodeLink.locator('xpath=following-sibling::*[1]').locator('button.inline-code-copy');
      assert.equal(await twoControls.count(), 2);
      if (notebook.phone) assert.ok(await twoControls.evaluateAll(buttons => buttons.every(button => getComputedStyle(button).display === 'none')));
      else {
        await copy(notebook, twoControls.first(), 'npm test', undefined, true);
        await copy(notebook, twoControls.last(), 'npm lint', undefined, true);
      }
      await verifyEditing(notebook, notebookCard, script, notebook.locator('.deck-editor'));
      assert.deepEqual(notebook.errors, []);
      await notebook.close();
      const wiki = await open(context, '/?topic=t1');
      await wiki.getByRole('tab', { name: /^Knowledge/ }).click();
      await wiki.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
      const frame = wiki.locator('.wiki-page-frame');
      if (wiki.phone) await frame.getByRole('button', { name: /^Contents/ }).click();
      await frame.getByRole('link', { name: note.project_name }).click();
      await frame.getByRole('tab', { name: 'Notes', exact: true }).click();
      const notes = frame.locator('.wiki-notes-editor');
      await frame.locator('.wiki-notes-editor + p.knowledge-status:empty').waitFor({ state: 'attached' });
      await verifyEditing(wiki, notes, script, notes.locator('.deck-editor'));
      assert.deepEqual(wiki.errors, []);
      await wiki.close();
      const clipped = fixtures.clipped, excerpt = await open(context, '/?topic=' + clipped.topic);
      const cue = cardOf(excerpt, clipped).locator('.fence-copy-unavailable');
      assert.equal(await cue.getAttribute('aria-label'), 'Open message to copy');
      assert.equal(await excerpt.locator('.fence-copy[data-message="' + clipped.id + '"]').count(), 0);
      assert.deepEqual(excerpt.errors, []);
      await excerpt.close();
      for (const editable of [false, true]) {
        const fixture = editable ? fixtures['linked-own'] : fixtures.linked;
        const page = await open(context, '/?topic=' + fixture.topic);
        const card = cardOf(page, fixture);
        await verifyLinkedCode(page, card);
        const writes = await page.evaluate(() => window.writes.length);
        const codeOnlyLink = card.getByRole('link', { name: linkedCode, exact: true }).locator('code');
        await gesture(codeOnlyLink, page.phone, { position: await textPoint(codeOnlyLink) });
        await page.waitForURL(url => url.searchParams.get('topic') === 't1');
        assert.equal(await page.evaluate(() => window.writes.length), writes, 'link activation leaves the clipboard alone');
        assert.deepEqual(page.errors, []);
        await page.close();
      }
      const linked = fixtures.linked, linkedReader = await open(context, '/?topic=' + linked.topic + '&message=' + linked.id);
      const linkedSource = linkedReader.locator('#source-body');
      await verifyLinkedCode(linkedReader, linkedSource);
      const readOnlyButtons = linkedSource.locator('.linked-code-controls > .inline-code-copy');
      await readOnlyButtons.first().evaluate(button => button.blur());
      await linkedReader.mouse.move(0, 0);
      assert.equal(await readOnlyButtons.first().evaluate(button => getComputedStyle(button).opacity), '0');
      assert.equal(await readOnlyButtons.first().evaluate(button => button.parentElement.getBoundingClientRect().width), 0);
      if (!linkedReader.phone) {
        await linkedSource.getByRole('link', { name: linkedCode, exact: true }).focus();
        await linkedReader.keyboard.press('Enter');
        await linkedReader.waitForURL(url => url.searchParams.get('topic') === 't1');
      }
      assert.deepEqual(linkedReader.errors, []);
      await linkedReader.close();
      results.push({ width, look, passed: true });
      console.log(engine, name, 'passed');
    } catch (error) {
      results.push({ width, look, error: String(error.stack) });
      for (const page of context.pages()) await page.screenshot({ path: join(output, name + '-failure.png') }).catch(() => {});
      console.error(engine, name, error);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const closed = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ engine, results, closed }, null, 2));
  assert.equal(closed.code, 0, errors());
}
assert.ok(results.length === 4 && results.every(result => result.passed), 'Every theme and viewport passed.');
