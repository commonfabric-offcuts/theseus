// node tests/reader_edit_refresh_1428_native.mjs /absolute/evidence chromium|webkit
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const browsers = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const phone = engine === 'webkit';
const build = pencilBuild(['freshness.mjs', 'reader.mjs']);
await mkdir(out, { recursive: true });

// Let the real edit notification finish its reads while the editor still owns
// the Reader. Hold its completion in the drain until Save has left edit mode.
async function overlapSave({ id, revision, move }) {
  const entry = document.querySelector('script[type="module"][src$="/app.mjs"]').src;
  const { Freshness } = await import(new URL('freshness.mjs', entry));
  const { Api } = await import(new URL('api.mjs', entry));
  const { Reader } = await import(new URL('reader.mjs', entry));
  const { drawnText } = await import(new URL('message-format.mjs', entry));
  const stopEdit = Reader.prototype.stopEdit;
  Reader.prototype.stopEdit = function () {
    Reader.prototype.stopEdit = stopEdit;
    window.readEdit = () => ({ displayed: this.source.revision, words: drawnText(this.sourceBody) });
    return stopEdit.call(this);
  };
  const command = Api.prototype.command, refresh = Freshness.prototype.refreshResource;
  let scanned;
  const notice = new Promise(resolve => { scanned = resolve; });
  const resume = new Promise(resolve => { window.releaseRefresh = resolve; });
  Api.prototype.command = async function (...args) {
    const receipt = await command.apply(this, args);
    if (args[0].kind === 'message.edit' && receipt.status === 'committed') {
      Api.prototype.command = command;
      await notice;
    }
    return receipt;
  };
  Freshness.prototype.refreshResource = async function (key, captured, read, current) {
    const done = await refresh.call(this, key, captured, read, current);
    if (key === 'edit:' + id && captured.version === revision && done !== false) {
      Freshness.prototype.refreshResource = refresh;
      window.heldEdit = document.querySelector('textarea.message-edit-field')?.getClientRects().length ? revision : null;
      scanned();
      await resume;
      // A startup move lookup can see the new revision before the edit
      // repaint. Run that real lookup first on the second save.
      if (move) window.moveRefreshed = await this.refresh('dossier_move', 0, read, current);
    }
    return done;
  };
}

const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, token } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const seed = await control({ method: 'agent_message', sender: 'person', source: 'topic', topic_id: 't1',
    operation_id: 'reader-refresh-' + engine, body: 'The harbor today.',
    attachments: [1, 2, 3].map(n => ({ name: 'View ' + n + '.png', png: [60 + n, 40] })) });
  assert.equal(seed.status, 'committed', JSON.stringify(seed));
  const id = seed.result.message_id;
  const source = () => api.view('source', { source_ref: { kind: 'message', id } });
  let prior = await source();
  browser = await browsers[engine].launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: phone ? 390 : 1280, height: 880 }, isMobile: phone, hasTouch: phone });
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  page.setDefaultTimeout(6500);
  await page.goto(origin + '/?topic=t1&message=' + id);
  const reader = page.locator('#reader[open]');
  const field = reader.locator('textarea.message-edit-field');
  const press = button => phone ? button.tap() : button.click();
  await reader.getByAltText('View 3.png', { exact: true }).waitFor();
  await verifyPencilBuild(page, build);
  const topicTitle = await reader.locator('#reader-title').innerText();
  const reply = reader.locator('#writing-body');
  const draft = 'My unsent reply';
  await reply.fill(draft);
  // Removing the words exposes the picture title. Restoring them hides it.
  for (const body of ['', 'The harbor after the tide turned.']) {
    const revision = prior.revision + 1, name = 'View ' + (prior.attachments.length + 1) + '.png';
    await press(reader.locator('#reader-menu'));
    await press(page.getByRole('menuitem', { name: 'Edit', exact: true }));
    assert.equal(await field.inputValue(), prior.body);
    await field.fill(body);
    await field.evaluate(async (node, { name, color }) => {
      const data = new DataTransfer(), canvas = document.createElement('canvas');
      canvas.width = 72; canvas.height = 42;
      const context = canvas.getContext('2d');
      context.fillStyle = color; context.fillRect(0, 0, canvas.width, canvas.height);
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      data.items.add(new File([png], name, { type: 'image/png' }));
      node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
    }, { name, color: body ? '#be632b' : '#188598' });
    await reader.locator('.message-edit-attachments .image-open[aria-label*=" · Ready"]').waitFor();
    await page.evaluate(overlapSave, { id, revision, move: Boolean(body) });
    try {
      await press(reader.getByRole('button', { name: 'Save the edit', exact: true }));
      await field.waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.heldEdit), revision, 'edit notice completed while editing');
    } finally { await page.evaluate(() => window.releaseRefresh()); }
    const saved = await source();
    assert.equal(saved.revision, revision);
    assert.equal(saved.body, body);
    assert.deepEqual(saved.attachments.slice(0, -1), prior.attachments);
    assert.equal(saved.attachments.at(-1).name, name);
    const names = saved.attachments.map(file => file.name);
    let observed;
    try {
      for (const file of names) {
        const image = reader.getByAltText(file, { exact: true });
        await image.waitFor();
        await image.evaluate(node => node.decode());
      }
    } finally {
      observed = {
        revision, saved: names, ...await page.evaluate(() => window.readEdit()),
        shown: await reader.locator('img[alt]').evaluateAll(list => list.map(img => img.alt)),
        title: await reader.locator('#reader-title').innerText(),
        target: await reader.locator('#reply-target').innerText(), faults,
      };
      console.log(engine, JSON.stringify(observed));
      const file = join(out, engine + '-' + revision);
      await writeFile(file + '.json', JSON.stringify(observed, null, 2));
      await page.screenshot({ path: file + '.png' });
    }
    assert.deepEqual(observed.shown, names);
    assert.equal(observed.displayed, revision);
    assert.equal(observed.words, body);
    assert.ok(observed.target.endsWith('“' + (body || names[0]) + '”'), observed.target);
    assert.equal(await reply.inputValue(), draft);
    if (body) {
      assert.equal(await page.evaluate(() => window.moveRefreshed), true);
      assert.equal(observed.title, topicTitle);
    } else assert.ok(observed.title.startsWith(saved.dossier.first.title_from.sender + ', '), observed.title);
    prior = saved;
  }
  assert.deepEqual(faults, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
}
