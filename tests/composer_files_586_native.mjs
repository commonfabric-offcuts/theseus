import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out, widthText = '1280', colorScheme = 'light'] = process.argv.slice(2);
const width = Number(widthText), phone = width < 760;
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const pdf = Buffer.from(await readFile(new URL('./fixtures/rail-preview.pdf.b64', import.meta.url), 'utf8'), 'base64');
const zip = Buffer.alloc(22);
zip.writeUInt32LE(0x06054b50);
const pdfName = 'Harbor plan.pdf';
const zipName = 'Survey of the northern shoreline and its many small harbors.zip';
const files = [
  { name: pdfName, mimeType: 'application/pdf', buffer: pdf },
  { name: zipName, mimeType: 'application/zip', buffer: zip },
];
const checks = [];
await mkdir(out, { recursive: true });
let browser, page;

try {
  const facts = await control({ method: 'ready' });
  const { origin } = facts;
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const configure = (kind, operation_id, workspace_revision, args) => api.command({
    v: 1, instance_id: facts.instance_id, kind, operation_id, target, args,
    expected: { authority: { authority_id, authority_epoch }, workspace_revision },
  });
  const member = await configure('workspace.member_set', '586-member', workspace.version, { actor_id: facts.agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await configure('workspace.coordinator_set', '586-coordinator', member.result.version, { actor_id: facts.agent });
  assert.equal(coordinator.status, 'committed');
  const seed = await control({ method: 'agent_message', source: 'topic', sender: 'person', operation_id: '586-attachment-source',
    topic_id: 't1', body: 'Files for the harbor survey.', attachments: [{ name: pdfName, pdf: pdf.toString('ascii') },
      { name: zipName, text: zip.toString('ascii') }] });
  assert.equal(seed.status, 'committed');
  const message = seed.result.message_id;
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme, isMobile: phone, hasTouch: phone,
    acceptDownloads: true });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const savedDrafts = [];
  page.on('response', async response => {
    const request = response.request();
    if (!request.url().endsWith('/api/command')) return;
    const command = request.postDataJSON();
    if (command?.kind !== 'draft.save') return;
    const receipt = await response.json().catch(() => null);
    savedDrafts.push({ status: receipt?.status, selected: command.args?.attachments?.length, code: receipt?.error?.code });
  });
  const press = target => phone ? target.tap() : target.click();
  const ready = async () => {
    await page.locator('body[data-ready=true]').waitFor();
  };
  const pencil = () => page.getByRole('button', { name: 'New message', exact: true }).click();
  const choose = async (scope, plus) => {
    await press(plus);
    const add = scope.getByRole('button', { name: 'Add file', exact: true });
    await add.waitFor();
    const box = await add.boundingBox();
    if (phone) assert.ok(box.width >= 44 && box.height >= 44);
    const hint = scope.locator('.plus-panel:not([hidden]) .plus-path-hint');
    assert.equal(await hint.isVisible(), !phone && process.platform === 'darwin');
    const next = page.waitForEvent('filechooser');
    await press(add);
    return next;
  };
  const stripReady = async (scope, names) => {
    for (const name of names) {
      const chip = scope.locator('.image-choice[data-file]').filter({ has: page.getByRole('button', { name: `Remove ${name}`, exact: true }) });
      await chip.locator('.image-open').filter({ hasText: /\d+ (?:B|KB)/ }).waitFor();
      await chip.locator('.image-open[aria-label*=" · Ready"]').waitFor();
      const suffix = name.slice(name.lastIndexOf('.'));
      assert.equal(await chip.locator('.image-open>span>span:nth-of-type(2)').textContent(), suffix);
    }
  };
  const drop = async (field, file) => {
    const payload = { name: file.name, type: file.mimeType, bytes: Array.from(file.buffer) };
    await field.evaluate((element, payload) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(payload.bytes)], payload.name, { type: payload.type }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
    }, payload);
  };
  const exercise = async ({ scope, plus, field, label }) => {
    await field.fill(`Writing in the ${label} with attachments.`);
    const missing = await choose(scope, plus);
    await missing.setFiles([]);
    assert.equal(await scope.locator('.image-choice[data-file]').count(), 0);
    const picker = await choose(scope, plus);
    assert.equal(picker.isMultiple(), true);
    await picker.setFiles(files);
    await stripReady(scope, [pdfName, zipName]);
    const dropped = { ...files[0], name: `${label} drop.pdf` };
    await drop(field, dropped);
    await stripReady(scope, [dropped.name]);
    await scope.getByRole('button', { name: `Remove ${dropped.name}`, exact: true }).click();
    await scope.getByRole('button', { name: `Remove ${dropped.name}`, exact: true }).waitFor({ state: 'detached' });
    await page.screenshot({ path: `${out}/${label}.png` });
    checks.push(`${label} picker, cancellation, file chips, drop and remove`);
  };

  await page.goto(origin + '/?topic=t1');
  await ready();
  await pencil();
  const sheet = page.locator('#new-message-sheet');
  const pencilScope = sheet.locator('#inline-composer');
  const pencilField = pencilScope.locator('#inline-writing-body');
  await exercise({ scope: pencilScope, plus: pencilScope.locator('#inline-plus-button'), field: pencilField, label: 'Pencil' });
  await pencilScope.locator('#inline-save-state[data-save="saved"]').waitFor();
  checks.push({ pencilSaveReceipts: savedDrafts.slice() });
  await page.reload();
  await ready();
  await pencil();
  await stripReady(pencilScope, [pdfName, zipName]);
  assert.equal(await pencilField.inputValue(), 'Writing in the Pencil with attachments.');
  checks.push('Pencil draft and files restore after navigation');

  await page.goto(origin + `/?topic=t1&message=${message}`);
  await ready();
  const reader = page.locator('#reader');
  await reader.waitFor();
  const readerField = reader.locator('#writing-body');
  await exercise({ scope: reader, plus: reader.locator('#plus-button'), field: readerField, label: 'Reader' });
  const fileTile = reader.getByRole('button', { name: `Open ${zipName} in a new tab`, exact: true });
  const opened = context.waitForEvent('page');
  await press(fileTile);
  const tab = await opened;
  await tab.getByRole('heading', { name: zipName, exact: true }).waitFor();
  assert.equal(await tab.evaluate(() => window.opener === null), true);
  const [saved] = await Promise.all([tab.waitForEvent('download'), tab.getByRole('link', { name: 'Download' }).click()]);
  assert.equal(saved.suggestedFilename(), zipName);
  assert.deepEqual(await readFile(await saved.path()), zip);
  await tab.close();
  await fileTile.focus();
  await page.keyboard.press('Shift+F10');
  const menu = reader.getByRole('menu', { name: 'File' });
  await menu.getByRole('menuitem', { name: 'Open', exact: true }).waitFor();
  await menu.getByRole('menuitem', { name: 'Copy link', exact: true }).waitFor();
  await menu.getByRole('menuitem', { name: 'Download', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  const pdfOpened = context.waitForEvent('page');
  const pdfResponse = context.waitForEvent('response', { predicate: response => response.url().endsWith('/api/media/pdf-preview') });
  await press(reader.getByRole('button', { name: `Open ${pdfName} in a new tab`, exact: true }));
  const [pdfTab, response] = await Promise.all([pdfOpened, pdfResponse]);
  assert.equal(response.status(), 200);
  assert.match(response.headers()['content-disposition'], /^inline;/);
  await pdfTab.close();
  checks.push('Reader opens an authorized PDF and a separate file page with explicit Download and file menu');

  await page.goto(origin + '/?workspace=w1');
  await ready();
  await pencil();
  await press(sheet.getByRole('tab', { name: 'Conversation', exact: true }));
  await pencilField.fill('Can you review the harbor attachments?');
  await press(pencilScope.locator('#inline-send'));
  const dossier = sheet.getByRole('region', { name: 'Posted dossier' });
  const reply = dossier.getByRole('textbox', { name: 'Reply', exact: true });
  await reply.waitFor();
  await exercise({ scope: dossier, plus: dossier.getByRole('button', { name: 'Add to this message', exact: true }), field: reply, label: 'Dossier' });
  await press(dossier.getByRole('button', { name: 'Send reply', exact: true }));
  await dossier.getByRole('button', { name: `Open ${zipName} in a new tab`, exact: true }).waitFor();
  checks.push('Dossier reply sends its files and displays their tiles inside the sheet');
  assert.deepEqual(pageErrors, []);
} catch (error) {
  if (page) checks.push(await page.locator('#inline-composer').evaluate(node => ({
    writing: node.querySelector('#inline-writing-body')?.value, strip: node.querySelector('#inline-attachments')?.innerText,
    notice: node.querySelector('#inline-notice')?.innerText,
    saved: node.querySelector('#inline-save-state')?.outerHTML,
  })).catch(() => null));
  await page?.screenshot({ path: `${out}/failure.png` }).catch(() => {});
  checks.push(error.stack);
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(`${out}/report.json`, JSON.stringify({ width, colorScheme, checks, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
