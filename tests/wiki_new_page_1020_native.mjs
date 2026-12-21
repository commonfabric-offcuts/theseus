import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2], engine = process.env.AIM_ENGINE ?? 'chromium';
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), engine, verified: [], pageErrors: [] };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQLi74DwADyQIG7GFyVwAAAABJRU5ErkJggg==';
const portraitPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQiNv1HwAD8gIwMW5hDQAAAABJRU5ErkJggg==';
let browser, activePage;
const pageReads = new WeakMap();
const finishReads = async page => {
  // The driver leaves the document below. Use the app's departure handling so
  // that its background reads cannot start during WebKit's navigation.
  await page.evaluate(async () => {
    const app = document.querySelector('script[type=module][src$="/app.mjs"]');
    const { depart } = await import(new URL('./api.mjs', app.src).href);
    depart();
  });
  const reads = pageReads.get(page);
  const expires = Date.now() + 4000;
  while (reads.size && Date.now() < expires) await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(reads.size, 0, 'Wiki fixture still has reads in progress before navigation: ' +
    [...reads].map(request => request.postDataJSON().name).join(', '));
};
try {
  const { origin } = await control({ method: 'ready' });
  const { wiki, owner, marked, original, mention, unplaced_mention: unplaced, keeper } =
    await control({ method: 'wiki_frame_setup', create_offers: process.env.AIM_CREATE_OFFERS === '1' });
  const view = (name, args) => control({ method: 'agent_view', actor: owner, name, args });
  const { wiki: currentWiki } = await view('knowledge_wiki_contents', { wiki_id: wiki });
  const screenshotCaption = 'Screenshot · ' + (currentWiki.keeper?.name || currentWiki.keeper_name || 'the agent')
    + ' will read its text';
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const wikiUI = async (width, height) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 500, colorScheme: 'dark' });
    const page = await context.newPage();
    activePage = page;
    await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
    page.setDefaultTimeout(9000);
    const pending = new Set();
    pageReads.set(page, pending);
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) pending.clear();
    });
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view' && request.postDataJSON().name.startsWith('knowledge_')) {
        pending.add(request);
      }
    });
    page.on('requestfinished', request => pending.delete(request));
    page.on('requestfailed', request => pending.delete(request));
    page.on('pageerror', error => report.pageErrors.push({ message: error.message, stack: error.stack, phase: report.phase }));
    return page;
  };
  const site = async page => {
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    await page.getByRole('button', { name: 'Harbor Field Guide Learns' }).click();
    const frame = page.locator('.wiki-page-frame');
    await frame.getByRole('complementary', { name: 'Wiki Contents' }).waitFor();
    return frame;
  };
  const page = await wikiUI(1280, 900);
  report.phase = 'desktop';
  const reads = [], modules = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path === '/api/view') reads.push(request.postDataJSON().name);
    if (path.endsWith('/wiki-new-page.mjs')) modules.push(path);
  });
  report.commands = [];
  page.on('response', async response => {
    if (!/\/api\/(?:command|media\/upload)$/.test(response.url())) return;
    const answer = await response.json().catch(() => ({}));
    report.commands.push({ kind: answer.kind, status: answer.status, code: answer.error?.code, message: answer.error?.message });
  });
  let releaseContents;
  const initialContents = new Promise(resolve => { releaseContents = resolve; });
  let contentsHeld = false;
  await page.route('**/api/view', async route => {
    if (!contentsHeld && route.request().postDataJSON().name === 'knowledge_wiki_contents') {
      contentsHeld = true;
      await initialContents;
    }
    await route.continue();
  });
  const frame = await site(page);
  assert.deepEqual(modules, []);
  assert.equal(reads.some(name => ['knowledge_page_duplicates', 'knowledge_page_kinds'].includes(name)), false);
  const open = frame.getByRole('button', { name: '＋ New page', exact: true });
  const sheet = page.getByRole('dialog', { name: 'New page' });
  const name = sheet.getByLabel('Name', { exact: true });
  const note = sheet.getByLabel('Start with', { exact: true });
  const create = sheet.getByRole('button', { name: 'Create page', exact: true });
  const receipt = kind => page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON().kind === kind).then(response => response.json());
  const committed = answer => {
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer.result;
  };

  try {
    await open.click();
    await sheet.waitFor();
    assert.equal(contentsHeld, true);
    assert.match(await sheet.getByRole('link', { name: '(change in topic settings)' }).getAttribute('href'),
      /topic=t1#act=topic-settings$/);
  } finally {
    releaseContents();
  }
  assert.equal(modules.length, 1);
  assert.equal(await name.evaluate(input => input === input.ownerDocument.activeElement), true);
  const cancel = sheet.getByRole('button', { name: 'Cancel', exact: true });
  const discard = page.locator('.release-toast').filter({ hasText: 'Page draft discarded' });
  const restoreDraft = () => discard.getByRole('button', { name: 'Undo', exact: true }).click();
  const circle = sheet.locator('.wiki-new-photo-circle');
  const assertCircle = async (locator, size) => {
    const { width, height } = await locator.boundingBox();
    assert.deepEqual({ width, height }, { width: size, height: size });
  };
  await assertCircle(circle, 40);
  await cancel.click();
  await sheet.waitFor({ state: 'hidden' });
  assert.equal(await discard.count(), 0);
  await open.click();
  await sheet.waitFor();
  await name.fill('Draft at the pier');
  await sheet.getByRole('button', { name: 'Other…' }).click();
  await sheet.getByLabel('Other kind').fill('Field log');
  const selectPicture = (input, filename, bytes) => input.setInputFiles({
    name: filename, mimeType: 'image/png', buffer: Buffer.from(bytes, 'base64'),
  });
  await selectPicture(sheet.locator('.wiki-new-photo input[type=file]'), 'draft-portrait.png', portraitPng);
  await selectPicture(sheet.locator('.wiki-new-composer input[type=file]'), 'draft-note.png', png);
  await sheet.getByRole('button', { name: 'Remove draft-note.png' }).waitFor();
  await circle.locator('img').waitFor();
  const readPixels = () => sheet.locator('img').evaluateAll(images => Promise.all(images.map(async image => {
    await image.decode();
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data);
  })));
  const pixels = await readPixels();
  assert.equal(pixels.length, 2);
  assert.notDeepEqual(pixels[0], pixels[1]);
  const blockingPage = await page.context().newPage();
  const blockingFrame = await site(blockingPage);
  await page.bringToFront();
  await note.fill('The last input stays with this draft.');
  await note.press('Escape');
  await discard.waitFor();
  await page.screenshot({ path: join(output, 'desktop-draft-undo.png') });
  await blockingFrame.getByRole('button', { name: '＋ New page', exact: true }).click();
  await blockingPage.getByRole('dialog', { name: 'New page' }).waitFor();
  await page.bringToFront();
  await restoreDraft();
  const blockedUndo = page.locator('.release-toast').filter({ hasText: 'Couldn’t restore the draft.' });
  await blockedUndo.waitFor();
  assert.equal(await sheet.isVisible(), false);
  const retryUndo = blockedUndo.getByRole('button', { name: 'Undo', exact: true });
  await retryUndo.waitFor({ timeout: 1500 });
  await blockingPage.close();
  await page.waitForFunction(async () => (await navigator.locks.query()).held.every(
    lock => !lock.name.includes('"kind":"wiki-page-create"')));
  await retryUndo.click();
  assert.equal(await name.inputValue(), 'Draft at the pier');
  assert.equal(await note.inputValue(), 'The last input stays with this draft.');
  assert.equal(await sheet.getByLabel('Other kind').inputValue(), 'Field log');
  await sheet.getByRole('button', { name: 'Remove draft-note.png' }).waitFor();
  await circle.locator('img').waitFor();
  assert.deepEqual(await readPixels(), pixels);
  await page.screenshot({ path: join(output, 'desktop-draft-restored.png') });
  await cancel.click();
  await discard.waitFor();
  const shownAt = Date.now();
  await discard.waitFor({ state: 'hidden' });
  assert.ok(Date.now() - shownAt >= 5700);
  await open.click();
  assert.equal(await name.inputValue(), '');
  assert.equal(await note.inputValue(), '');
  assert.equal(await sheet.locator('img').count(), 0);
  report.verified.push('Untouched Cancel stays quiet. Undo retries after a second tab releases the New page journal and restores text, kind and both pictures. Expiration clears the draft.');
  const activeKind = sheet.locator('button[data-kind][aria-pressed=true]');
  assert.equal(await activeKind.count(), 0);
  for (const [words, kind] of [
    ['Dr. Priya Patel', 'Person'], ['Bright Smiles Dental', 'Organization'],
    ['Harbor Lane Project', 'Place'], ['North Subaru Trip', 'Thing'],
    ['Kitchen Remodel', 'Project'], ['Lost Puppy', 'Pet'], ['Sam Rivera', 'Person'],
  ]) {
    await name.fill(words);
    assert.equal(await activeKind.getAttribute('data-kind'), kind);
    if (words.startsWith('Dr.')) assert.equal(await sheet.locator('.wiki-new-photo-circle').textContent(), 'PP');
  }
  await name.fill('Sam Rivera');
  const first = receipt('knowledge.wiki_page_create');
  await create.click();
  const sam = committed(await first);
  assert.equal(sam.kind, 'Person');
  const afterFirst = await view('knowledge_wiki_contents', { wiki_id: wiki });
  assert.equal(afterFirst.items.at(-1).id, sam.page_id);
  assert.notEqual(afterFirst.items[0].id, sam.page_id);
  await frame.getByRole('heading', { name: 'Sam Rivera', exact: true }).waitFor();
  assert.equal(await frame.getByRole('tab', { name: 'Notes', exact: true }).getAttribute('aria-selected'), 'true');
  await open.click();
  await name.fill('Sam');
  await sheet.getByText('Sam Rivera already has a page').waitFor();
  assert.equal(await create.isDisabled(), true);
  let finishDuplicate;
  const duplicateRead = new Promise(resolve => { finishDuplicate = resolve; });
  const holdDuplicate = async route => {
    if (route.request().postDataJSON().name === 'knowledge_wiki_sections') await duplicateRead;
    await route.continue();
  };
  await page.route('**/api/view', holdDuplicate);
  try {
    await sheet.getByRole('button', { name: 'Open ›' }).click();
    await sheet.waitFor({ state: 'hidden' });
    await restoreDraft();
  } finally {
    finishDuplicate();
    await page.unroute('**/api/view', holdDuplicate);
  }
  await frame.getByRole('heading', { name: 'Sam Rivera', exact: true }).waitFor();
  assert.equal(await name.inputValue(), 'Sam');
  await sheet.getByRole('button', { name: 'Make another anyway' }).click();
  assert.equal(await create.isEnabled(), true);
  const makingAnother = sheet.getByRole('button', { name: '✓ Making another' });
  assert.equal(await makingAnother.getAttribute('aria-pressed'), 'true');
  await makingAnother.click();
  assert.equal(await create.isDisabled(), true);
  await sheet.getByRole('button', { name: 'Make another anyway' }).click();
  report.verified.push('The sheet loads on demand and duplicate names require an explicit choice');

  await note.fill('Photograph of a field note.');
  const picker = page.waitForEvent('filechooser');
  await sheet.getByRole('button', { name: 'Add pictures to instructions' }).click();
  await (await picker).setFiles({ name: 'extra.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await sheet.getByRole('button', { name: 'Remove extra.png' }).click();
  await name.evaluate((input, bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(bytes), char => char.charCodeAt(0))], 'field-note.png', { type: 'image/png' }));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, png);
  await sheet.getByText(screenshotCaption, { exact: true }).waitFor();
  await sheet.locator('.wiki-new-photo input[type=file]').setInputFiles({
    name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  });
  await sheet.locator('.wiki-new-photo-circle img').waitFor();
  await sheet.evaluate(async dialog => {
    await Promise.all(dialog.getAnimations().map(animation => animation.finished));
  });
  const desktop = await sheet.boundingBox();
  assert.ok(Math.abs(desktop.x + desktop.width / 2 - 640) < 1 &&
    Math.abs(desktop.y + desktop.height / 2 - 450) < 1, JSON.stringify(desktop));
  assert.ok((await note.boundingBox()).width > desktop.width - 100);
  assert.equal(await sheet.getByRole('button', { name: 'Create page', exact: true }).evaluate(node => getComputedStyle(node).fontSize), '12.5px');
  await page.screenshot({ path: join(output, 'desktop-sheet.png') });

  const uploads = [];
  await page.route('**/api/media/upload', async route => {
    const command = JSON.parse(route.request().headers()['x-aim-command']);
    uploads.push(command.operation_id);
    if (uploads.length > 1) return route.continue();
    // WebKit's routing bridge can omit the intercepted Blob body on fetch.
    // The two inputs in this fixture deliberately contain the same PNG bytes.
    const forwarded = await route.fetch({ postData: Buffer.from(png, 'base64') });
    const answer = await forwarded.json();
    report.interruptedUpload = { status: answer.status, error: answer.error };
    await route.fulfill({ response: forwarded, json: {
      instance_id: answer.instance_id, operation_id: answer.operation_id, kind: answer.kind,
      status: 'unknown', recorded: false, error: { message: 'Image confirmation was interrupted.' },
    } });
  });
  const shortcut = process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter';
  await name.press(shortcut);
  await sheet.getByText('Image confirmation was interrupted.', { exact: true }).waitFor();
  assert.equal(report.interruptedUpload.status, 'committed', JSON.stringify(report.interruptedUpload));
  await finishReads(page);
  report.phase = 'desktop recovery';
  await site(page);
  await open.click();
  await sheet.waitFor();
  assert.equal(await name.inputValue(), 'Sam');
  await sheet.locator('.wiki-new-photo-circle img').waitFor();
  await sheet.getByText(screenshotCaption, { exact: true }).waitFor();
  await sheet.locator('.wiki-new-create:not(:disabled)').waitFor();

  const next = receipt('knowledge.wiki_page_create');
  await name.press(shortcut);
  const made = committed(await next);
  assert.equal(made.kind, 'Other');
  assert.equal(uploads.length, 3);
  assert.equal(uploads[0], uploads[1]);
  assert.notEqual(uploads[1], uploads[2]);
  report.verified.push('Reload recovers the draft and retries the exact interrupted image upload');
  await frame.getByRole('heading', { name: 'Sam', exact: true }).waitFor();
  await frame.locator('.wiki-page-avatar img').waitFor();
  assert.equal(await frame.getByRole('tab', { name: 'Notes', exact: true }).getAttribute('aria-selected'), 'true');
  const readNotes = await view('memory_current', { item_id: made.notes_page_id });
  assert.match(readNotes.body, /Photograph of a field note/);
  assert.match(readNotes.body, /field-note\.png/);
  assert.doesNotMatch(readNotes.body, /portrait\.png/);
  assert.equal(readNotes.attachments.length, 2);
  assert.ok(readNotes.attachments.some(attachment => attachment.id === made.photo_ref));
  report.verified.push('Pasting in Name adds a screenshot and Create saves the photo with Notes');

  const undo = receipt('knowledge.wiki_page_create_undo');
  await page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true }).click();
  committed(await undo);
  const restored = await view('knowledge_wiki_contents', { wiki_id: wiki });
  assert.ok(restored.items.some(item => item.id === sam.page_id));
  assert.ok(!restored.items.some(item => item.id === made.page_id));
  const retired = await view('memory_current', { item_id: made.notes_page_id });
  assert.ok(retired.deleted || retired.error?.code === 'PAGE_DELETED', JSON.stringify(retired));
  report.verified.push('Undo retires the created page and Notes and preserves the original page');

  await open.click();
  await name.fill('Dr. Priya Patel');
  const citedWords = 'Priya leads the harbor survey.';
  await note.fill(citedWords);
  const titled = receipt('knowledge.wiki_page_create');
  await create.click();
  const titledPage = committed(await titled);
  await frame.getByRole('heading', { name: 'Dr. Priya Patel', exact: true }).waitFor();
  assert.equal(await frame.locator('.wiki-page-avatar').textContent(), 'PP');
  await open.click();
  await name.fill('Separate draft');
  await cancel.click();
  await discard.waitFor();
  const createToast = page.locator('.release-toast').filter({ hasText: 'Made page “Dr. Priya Patel”' });
  const createToastBounds = await createToast.boundingBox();
  const discardBounds = await discard.boundingBox();
  assert.ok(createToastBounds.y + createToastBounds.height <= discardBounds.y);
  committed(await control({ method: 'wiki_frame_cite_notes', notes: titledPage.notes_page_id, words: citedWords }));
  const refusedUndo = receipt('knowledge.wiki_page_create_undo');
  await createToast.getByRole('button', { name: 'Undo', exact: true }).click();
  assert.equal((await refusedUndo).error.code, 'REVISION_CONFLICT');
  await page.getByText('This page is already in use, so it was kept.', { exact: true }).waitFor();
  await page.screenshot({ path: join(output, 'desktop-page-kept.png') });
  assert.ok((await view('knowledge_wiki_contents', { wiki_id: wiki })).items.some(item => item.id === titledPage.page_id));
  assert.equal((await view('memory_current', { item_id: titledPage.notes_page_id })).body, citedWords);
  report.verified.push('A recorded Create Undo refused for Notes cited by a fact explains that the page was kept');
  if (marked) {
    report.phase = 'create from an unlinked name and undo only the links';
    const contents = frame.getByRole('complementary', { name: 'Wiki Contents' });
    await contents.getByRole('button', { name: /^Dr\. Priya Patel\b/ }).waitFor();
    const milo = contents.getByRole('button', { name: /^Milo\b/ });
    await milo.press('Enter');
    await frame.getByRole('heading', { name: 'Milo', exact: true }).waitFor();
    await frame.getByRole('button', { name: 'Taylor', exact: true }).click();
    const matches = frame.getByRole('dialog', { name: 'Taylor', exact: true });
    await matches.getByRole('button', { name: 'Taylor West ›' }).waitFor();
    await matches.getByRole('button', { name: 'Taylor North ›' }).click();
    await frame.getByRole('heading', { name: 'Taylor North', exact: true }).waitFor();
    await milo.press('Enter');
    const nameButton = frame.getByRole('button', { name: marked, exact: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await nameButton.click();
    const nameOffer = frame.getByRole('dialog', { name: marked, exact: true });
    await nameOffer.getByText('No page yet', { exact: true }).waitFor();
    const make = nameOffer.getByRole('button', { name: 'Make a page for ' + marked });
    await make.waitFor();
    assert.deepEqual(await nameButton.evaluate(button => {
      const style = getComputedStyle(button);
      return [style.textDecorationLine, style.textDecorationStyle];
    }), ['underline', 'dotted']);
    const mobileOffer = await nameOffer.boundingBox();
    assert.ok(mobileOffer.x >= 0 && mobileOffer.x + mobileOffer.width <= 390, 'name offer fits on the phone');
    assert.ok((await make.boundingBox()).height >= 44, 'phone name offer has a full-height action');
    await nameOffer.screenshot({ path: join(output, 'name-offer-phone.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await nameOffer.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1280, height: 900 });
    await nameButton.click();
    await nameButton.evaluate(button => { button.dataset.beforeRefresh = 'true'; });
    await make.click();
    await sheet.waitFor();
    assert.equal(await frame.locator('.wiki-fact-card-host[open]').count(), 0);
    committed(await control({ method: 'wiki_frame_refresh_name_row', page: original }));
    await frame.locator('.wiki-fact-name[data-before-refresh]').waitFor({ state: 'detached' });
    await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
    await sheet.waitFor({ state: 'hidden' });
    assert.equal(await open.evaluate(button => button === document.activeElement), true);
    await nameButton.click();
    await make.click();
    await sheet.waitFor();
    assert.equal(await name.inputValue(), marked);
    await note.fill('Office hours are Tuesday mornings.');
    const creation = receipt('knowledge.wiki_page_create');
    await create.click();
    const created = committed(await creation);
    assert.equal(created.description_requested, true);
    const { items: delivery } = await control({ method: 'agent_view', actor: keeper, name: 'deliveries', args: {} });
    assert.ok(delivery.some(row => row.message.body.includes('Please offer facts from its Notes.')));
    await frame.getByRole('heading', { name: marked, exact: true }).waitFor();
    await page.getByText('Made page “' + marked + '”', { exact: true }).waitFor();
    await frame.getByText('Found 2 facts that mention ' + marked + '. Link them to this page?').waitFor();
    committed(await control({ method: 'wiki_frame_pin_match', fact: unplaced }));
    const [stale] = await Promise.all([
      receipt('knowledge.page_link'), frame.getByRole('button', { name: 'Link 2', exact: true }).click(),
    ]);
    assert.equal(stale.error?.code, 'REVISION_CONFLICT');
    await frame.getByText('Couldn’t link these facts because one of them changed.', { exact: true }).waitFor();
    await frame.getByRole('button', { name: 'Check for mentions', exact: true }).click();
    const link = receipt('knowledge.page_link');
    await frame.getByRole('button', { name: 'Link 2', exact: true }).click();
    const linked = committed(await link);
    assert.deepEqual(new Set(linked.facts.map(fact => fact.fact_id)), new Set([mention, unplaced]));
    const notice = page.locator('.kept-dossier-toast').filter({ hasText: 'Linked 2 facts to “' + marked + '”' });
    await notice.waitFor();
    assert.equal(await page.getByText('Made page “' + marked + '”', { exact: true }).count(), 0);
    const linkedFrom = () => view('knowledge_page_linked_from', { page_id: created.page_id });
    const linkedItems = (await linkedFrom()).items;
    const [unlink] = await Promise.all([
      receipt('knowledge.page_link_undo'), notice.getByRole('button', { name: 'Undo', exact: true }).click(),
    ]);
    assert.equal(committed(unlink).linked, false);
    assert.equal(linkedItems.find(fact => fact.fact_id === mention).original_page.page_id, original);
    assert.equal(linkedItems.find(fact => fact.fact_id === unplaced).original_page, null);
    assert.deepEqual((await linkedFrom()).items, []);
    assert.equal((await view('knowledge_page', { page_id: created.page_id })).page.state, 'current');
    assert.equal((await view('knowledge_page', { page_id: original })).items.some(fact => fact.fact_id === mention), true);
    const draft = committed(await control({ method: 'wiki_frame_description_offer', wiki, keeper, page: created.page_id,
      note: created.notes_page_id, revision: created.notes_revision }));
    const liveWiki = await view('knowledge_wiki_contents', { wiki_id: wiki });
    const review = frame.getByRole('button', {
      name: liveWiki.wiki.keeper.name + ' drafted 1 fact from your description · Review', exact: true,
    });
    await review.waitFor();
    await page.screenshot({ path: join(output, 'draft-review.png'), animations: 'disabled' });
    await review.click();
    await page.getByRole('dialog').getByText('Tuesday mornings', { exact: true }).waitFor();
    assert.equal((await view('knowledge_fact', { fact_id: draft.fact_id })).fact.state, 'proposed');
    await page.keyboard.press('Escape');
    report.verified.push('The keeper receives the saved description and its facts stay proposed when the reader opens Review');
    report.verified.push('Cancel restores focus after a refresh, matching pages open, and a stale Link can be checked again');
    report.verified.push('An unlinked marked name prefills Create, and Link Undo keeps the new page and original placement');
  }
  await control({ method: 'wiki_frame_unfile', wiki, page: titledPage.page_id });
  await open.click();
  await name.fill('Dr. Priya');
  await sheet.getByText('Dr. Priya Patel already has a page').waitFor();
  await sheet.getByRole('button', { name: 'Open ›' }).click();
  const notes = page.locator('#notebook-sheet-dialog[open] .notebook-text:focus');
  await notes.waitFor();
  assert.equal(await notes.evaluate(el => el.value), citedWords);
  await discard.waitFor();
  await restoreDraft();
  assert.equal(await name.inputValue(), 'Dr. Priya');
  report.verified.push('Open on an unfiled match focuses its Notebook page and Undo restores the original draft');
  await cancel.click();
  await sheet.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await page.locator('dialog:modal').waitFor({ state: 'hidden' });
  await finishReads(page);
  await page.close();

  const phone = await wikiUI(390, 750);
  report.phase = 'phone';
  const phoneFrame = await site(phone);
  await phoneFrame.getByRole('button', { name: '＋ New page', exact: true }).click();
  const phoneSheet = phone.getByRole('dialog', { name: 'New page' });
  await phoneSheet.waitFor();
  await phoneSheet.evaluate(async dialog => {
    await Promise.all(dialog.getAnimations().map(animation => animation.finished));
  });
  const bounds = await phoneSheet.boundingBox();
  const footer = phoneSheet.locator('.wiki-new-actions');
  const phoneNote = phoneSheet.getByLabel('Start with', { exact: true });
  assert.ok(Math.abs(bounds.width - 390) < 1 && Math.abs(bounds.height - 750) < 1, JSON.stringify(bounds));
  const noteBounds = await phoneNote.boundingBox();
  assert.ok(noteBounds.width > bounds.width - 100 && noteBounds.height >= 112, JSON.stringify(noteBounds));
  assert.equal(await phoneNote.evaluate(node => getComputedStyle(node).fontSize), '16px');
  assert.ok((await phoneSheet.getByRole('button', { name: 'Add pictures to instructions' }).boundingBox()).height >= 44);
  await assertCircle(phoneSheet.locator('.wiki-new-photo-circle'), 44);
  assert.equal(await phoneSheet.locator('kbd').isVisible(), false);
  assert.match(await phoneSheet.getByRole('link', { name: '(change in topic settings)' }).getAttribute('href'), /topic=t1#act=topic-settings$/);
  assert.equal(await footer.evaluate(node => getComputedStyle(node).position), 'sticky');
  await phone.screenshot({ path: join(output, 'phone-sheet.png') });
  const before = await footer.boundingBox();
  const scrolled = await phoneSheet.locator('.wiki-new-body').evaluate(node => {
    Object.assign(node.querySelector('textarea').style, { height: '38rem', maxHeight: 'none' });
    node.scrollTop = node.scrollHeight;
    return node.scrollTop;
  });
  assert.ok(scrolled > 0);
  const bottom = await footer.boundingBox();
  assert.ok(bottom.y + bottom.height <= 751, JSON.stringify(bottom));
  assert.ok(Math.abs(before.y - bottom.y) < 1);
  const phoneName = phoneSheet.getByLabel('Name', { exact: true });
  await phoneName.fill('Phone draft');
  await phoneSheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  const phoneDiscard = phone.locator('.release-toast').filter({ hasText: 'Page draft discarded' });
  await phoneDiscard.waitFor();
  await phone.screenshot({ path: join(output, 'phone-draft-undo.png') });
  await phoneDiscard.getByRole('button', { name: 'Undo', exact: true }).tap();
  assert.equal(await phoneName.inputValue(), 'Phone draft');
  await finishReads(phone);
  await phone.close();
  report.verified.push('The 390 px sheet fills the viewport, keeps Create at the bottom and closes with Escape');

  const recovery = await wikiUI(1280, 900);
  report.phase = 'authority recovery';
  const recoveryFrame = await site(recovery);
  const recoveryOpen = recoveryFrame.getByRole('button', { name: '＋ New page', exact: true });
  const recoverySheet = recovery.getByRole('dialog', { name: 'New page' });
  const recoveryName = recoverySheet.getByLabel('Name', { exact: true });
  const attempts = [];
  await recovery.route('**/api/command', async route => {
    const command = route.request().postDataJSON();
    if (command.kind !== 'knowledge.wiki_page_create') return route.continue();
    attempts.push(command.operation_id);
    await route.fulfill({ json: {
      instance_id: command.instance_id, operation_id: command.operation_id, kind: command.kind,
      status: 'unknown', recorded: false, error: { message: 'Create confirmation was interrupted.' },
    } });
  });
  await recoveryOpen.click();
  await recoveryName.fill('Field log');
  const pickKind = recoverySheet.getByRole('button', { name: 'Other…' });
  await pickKind.click();
  assert.equal(await pickKind.getAttribute('aria-pressed'), 'true');
  await recoverySheet.getByLabel('Other kind').fill('Logbook');
  await recoverySheet.getByRole('button', { name: 'Create page', exact: true }).click();
  await recoverySheet.getByText('Create confirmation was interrupted.', { exact: true }).waitFor();
  await finishReads(recovery);
  await control({ method: 'epoch', epoch: 'wiki-1020-restored-epoch', complete: false });
  await site(recovery);
  await recoveryOpen.click();
  await recoverySheet.getByRole('button', { name: 'Check Create page' }).click();
  await recoverySheet.getByText(/Theseus cannot confirm the earlier Create/).waitFor();
  assert.equal(await recoveryName.inputValue(), 'Field log');
  assert.equal(await recoverySheet.getByLabel('Other kind').inputValue(), 'Logbook');
  await recoverySheet.getByRole('button', { name: 'Set aside saved Create' }).click();
  await recoverySheet.waitFor({ state: 'hidden' });
  await recoveryOpen.click();
  await recoverySheet.waitFor();
  assert.equal(await recoveryName.inputValue(), '');
  assert.equal(attempts.length, 1);
  await finishReads(recovery);
  await recovery.close();
  assert.deepEqual(report.pageErrors, []);
  report.verified.push('After an authority change, an unknown Create can be set aside without sending it again');
  report.verified.push('Kind suggestions follow the approved order, the duplicate override toggles, and the picture picker works');
  report.passed = true;
} catch (error) {
  report.error = error.stack;
  report.sheetStatus = await activePage?.locator('.wiki-new-status').allTextContents().catch(() => []);
  report.wikiHeadings = await activePage?.locator('.wiki-page-title').allTextContents().catch(() => []);
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'native.json'), JSON.stringify(report, null, 2));
}
