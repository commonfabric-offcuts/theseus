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
let browser, activePage;
const pageReads = new WeakMap();
const finishReads = async page => {
  // Let same-origin reads settle before tearing down the document. WebKit can
  // report a cancelled startup read as an access-control error during reload.
  const reads = pageReads.get(page);
  const expires = Date.now() + 4000;
  while (reads.size && Date.now() < expires) await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(reads.size, 0, 'Wiki fixture still has reads in progress before navigation');
};
try {
  const { origin } = await control({ method: 'ready' });
  const { wiki, owner } = await control({ method: 'wiki_frame_setup' });
  const view = (name, args) => control({ method: 'agent_view', actor: owner, name, args });
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const wikiUI = async (width, height) => {
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 500, colorScheme: 'dark' });
    activePage = page;
    await page.addInitScript(() => localStorage.setItem('theseus-look', 'black'));
    page.setDefaultTimeout(9000);
    const pending = new Set();
    pageReads.set(page, pending);
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') pending.add(request);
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
  const frame = await site(page);
  assert.deepEqual(modules, []);
  assert.equal(reads.some(name => ['knowledge_page_duplicates', 'knowledge_page_kinds'].includes(name)), false);
  const open = frame.getByRole('button', { name: '＋ New page', exact: true });
  const sheet = page.getByRole('dialog', { name: 'New page' });
  const name = sheet.getByLabel('Name', { exact: true });
  const create = sheet.getByRole('button', { name: 'Create page', exact: true });
  const receipt = kind => page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON().kind === kind).then(response => response.json());
  const committed = answer => {
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    return answer.result;
  };

  await open.click();
  await sheet.waitFor();
  assert.equal(modules.length, 1);
  assert.equal(await name.evaluate(input => input === input.ownerDocument.activeElement), true);
  await name.fill('Sam Rivera');
  const first = receipt('knowledge.wiki_page_create');
  await create.click();
  const sam = committed(await first);
  const afterFirst = await view('knowledge_wiki_contents', { wiki_id: wiki });
  assert.equal(afterFirst.items.at(-1).id, sam.page_id);
  assert.notEqual(afterFirst.items[0].id, sam.page_id);
  await frame.getByRole('heading', { name: 'Sam Rivera', exact: true }).waitFor();
  assert.equal(await frame.getByRole('tab', { name: 'Notes', exact: true }).getAttribute('aria-selected'), 'true');
  await open.click();
  await name.fill('Sam');
  await sheet.getByText('Sam Rivera already has a page').waitFor();
  assert.equal(await create.isDisabled(), true);
  await sheet.getByRole('button', { name: 'Open ›' }).click();
  await sheet.waitFor({ state: 'hidden' });
  await frame.getByRole('heading', { name: 'Sam Rivera', exact: true }).waitFor();
  await open.click();
  await name.fill('Sam');
  await sheet.getByRole('button', { name: 'Make another anyway' }).click();
  assert.equal(await create.isEnabled(), true);
  report.verified.push('The sheet loads on demand and duplicate names require an explicit choice');

  await sheet.getByLabel('Instruct archivist').fill('Photograph of a field note.');
  await name.evaluate((input, bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(bytes), char => char.charCodeAt(0))], 'field-note.png', { type: 'image/png' }));
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, png);
  await sheet.getByText('Screenshot · archivist will read its text', { exact: true }).waitFor();
  await sheet.locator('input[type=file]').setInputFiles({
    name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  });
  await sheet.locator('.wiki-new-photo-circle img').waitFor();
  await sheet.evaluate(async dialog => {
    await Promise.all(dialog.getAnimations().map(animation => animation.finished));
  });
  const desktop = await sheet.boundingBox();
  assert.ok(Math.abs(desktop.x + desktop.width / 2 - 640) < 1 &&
    Math.abs(desktop.y + desktop.height / 2 - 450) < 1, JSON.stringify(desktop));
  assert.ok((await sheet.getByLabel('Instruct archivist').boundingBox()).width > desktop.width - 100);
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
  await sheet.getByText('Screenshot · archivist will read its text', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.wiki-new-create')?.disabled);

  const next = receipt('knowledge.wiki_page_create');
  await name.press(shortcut);
  const made = committed(await next);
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
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  committed(await undo);
  const restored = await view('knowledge_wiki_contents', { wiki_id: wiki });
  assert.ok(restored.items.some(item => item.id === sam.page_id));
  assert.ok(!restored.items.some(item => item.id === made.page_id));
  const retired = await view('memory_current', { item_id: made.notes_page_id });
  assert.ok(retired.deleted || retired.error?.code === 'PAGE_DELETED', JSON.stringify(retired));
  report.verified.push('Undo retires the created page and Notes and preserves the original page');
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
  assert.ok(Math.abs(bounds.width - 390) < 1 && Math.abs(bounds.height - 750) < 1, JSON.stringify(bounds));
  assert.ok((await phoneSheet.getByLabel('Instruct archivist').boundingBox()).width > bounds.width - 100);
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
  await phoneSheet.getByLabel('Name', { exact: true }).press('Escape');
  await phoneSheet.waitFor({ state: 'hidden' });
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
  await recoverySheet.getByRole('button', { name: 'Other…' }).click();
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
  report.passed = true;
} catch (error) {
  report.error = error.stack;
  report.sheetStatus = await activePage?.locator('.wiki-new-status').allTextContents().catch(() => []);
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'native.json'), JSON.stringify(report, null, 2));
}
