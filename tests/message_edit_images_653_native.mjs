import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [out, only] = process.argv.slice(2);
const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const png = [...Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')];
const results = [];
await mkdir(out, { recursive: true });

async function verify(engine, width) {
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);

  try {
    const facts = await control({ method: 'ready' });
    const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
      { ...init, headers: { ...init.headers, Origin: facts.origin } }));
    const seed = await control({ method: 'agent_message', source: 'topic', sender: 'person',
      operation_id: '653-' + engine, topic_id: 't1', body: 'A harbor sign is ready for the noticeboard.',
      attachments: [{ name: 'Original harbor.png', png: [60, 40] }] });
    assert.equal(seed.status, 'committed', JSON.stringify(seed));
    const id = seed.result.message_id;
    const launch = engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {};
    const browser = await engines[engine].launch(launch);
    try {
      const phone = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 880 }, isMobile: phone, hasTouch: phone,
        colorScheme: phone ? 'light' : 'dark' });
      if (phone) await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const problems = [];
      page.on('pageerror', error => problems.push(error.message));
      page.setDefaultTimeout(6500);
      await page.goto(facts.origin + '/?topic=t1');
      const card = page.locator(`#messages .message-card[data-id="${id}"]`);
      const field = card.locator('.message-edit-in-card .message-edit-field');
      const chips = card.locator('.message-edit-attachments');
      const save = card.getByRole('button', { name: 'Done', exact: true });
      const beginEdit = async () => {
        await page.locator('body[data-ready=true]').waitFor();
        const words = card.locator(':scope > .message-preview');
        if (phone) await words.tap({ position: { x: 16, y: 10 } });
        else {
          await words.click({ button: 'right' });
          await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
        }
      };
      const openEdit = async () => {
        await beginEdit();
        await field.waitFor();
      };
      // Give the browser's paste and drop listeners the actual transfer
      // contents without touching the host clipboard or file manager.
      const transfer = (kind, name, target = field) => target.evaluate((element, { kind, name, png }) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(png)], name, { type: 'image/png' }));
        const event = kind === 'paste'
          ? new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })
          : new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data });
        element.dispatchEvent(event);
      }, { kind, name, png });
      const ready = name => chips.locator('.image-choice')
        .filter({ has: page.getByRole('button', { name: 'Remove ' + name, exact: true }) })
        .locator('.image-open[aria-label*=" · Ready"]').waitFor();
      const source = () => api.view('source', { source_ref: { kind: 'message', id } });
      const original = await source();

      await openEdit();
      assert.equal(await chips.locator('.image-choice').count(), 0);
      await transfer('paste', 'Pasted harbor.png');
      await ready('Pasted harbor.png');
      await transfer('drop', 'Remove this.png');
      await ready('Remove this.png');
      const remove = chips.getByRole('button', { name: 'Remove Remove this.png', exact: true });
      if (phone) {
        const box = await remove.boundingBox();
        assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box));
      }
      await (phone ? remove.tap() : remove.click());
      await remove.waitFor({ state: 'detached' });
      assert.deepEqual((await source()).attachments, original.attachments, 'selection and removal do not change the message');
      await page.reload();
      await openEdit();
      await ready('Pasted harbor.png');
      assert.equal(await chips.locator('.image-choice').count(), 1, 'only the kept selection survives reload');
      let releaseBegin;
      const holdBegin = new Promise(resolve => { releaseBegin = resolve; });
      const pauseFirstUpload = async route => {
        const command = route.request().postDataJSON();
        if (command?.kind === 'media.begin' && command.args?.name === 'First drop.png') await holdBegin;
        await route.continue();
      };
      await page.route('**/api/command', pauseFirstUpload);
      try {
        await transfer('drop', 'First drop.png');
        await chips.getByRole('button', { name: 'Remove First drop.png', exact: true }).waitFor();
        await transfer('drop', 'Second drop.png');
        await ready('Second drop.png');
        assert.equal(await save.isDisabled(), true, 'Save waits for all selected uploads');
      } finally { releaseBegin(); }
      await ready('First drop.png');
      await page.unroute('**/api/command', pauseFirstUpload);
      assert.equal(await field.evaluate(el => el.value), original.body, 'an image-only edit keeps the same words');
      assert.ok(await chips.evaluate(strip => strip.scrollHeight <= strip.clientHeight), 'all three staged chips fit at this viewport');
      await card.screenshot({ path: join(out, engine + '-chips.png') });
      const saved = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'message.edit');
      await (phone ? save.tap() : save.click());
      const receipt = await (await saved).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      await field.waitFor({ state: 'hidden' });
      const result = await source();
      assert.equal(result.body, original.body);
      assert.equal(result.revision, original.revision + 1);
      assert.deepEqual(result.attachments[0], original.attachments[0]);
      assert.deepEqual(result.attachments.slice(1).map(file => file.name), ['Pasted harbor.png', 'First drop.png', 'Second drop.png']);
      assert.equal(result.attachments.every(file => file.inline), true);
      await openEdit();
      assert.equal(await chips.locator('.image-choice').count(), 0, 'a committed edit clears its staged selections');

      for (const retry of [false, true]) {
        const name = retry ? 'Retry on Escape.png' : 'Keep on Escape.png';
        await page.evaluate(({ name, retry }) => {
          const arrayBuffer = Blob.prototype.arrayBuffer;
          delete window.completeEditFileRead;
          let failFirstRead = retry;
          Blob.prototype.arrayBuffer = function () {
            if (this.name !== name) return arrayBuffer.call(this);
            if (failFirstRead) {
              failFirstRead = false;
              return Promise.reject(Error('The first local file read failed.'));
            }
            Blob.prototype.arrayBuffer = arrayBuffer;
            return new Promise((resolve, reject) => {
              window.completeEditFileRead = () => arrayBuffer.call(this).then(resolve, reject);
            });
          };
        }, { name, retry });
        await transfer('paste', name);
        const remove = { name: 'Remove ' + name, exact: true };
        const kept = chips.locator('.image-choice').filter({ has: page.getByRole('button', remove) });
        await kept.waitFor();
        if (retry) {
          await kept.locator('.image-open[aria-label*="Bytes not saved"]').click();
          await kept.getByRole('button', { name: 'Retry device save', exact: true }).click();
        }
        await page.waitForFunction(() => typeof window.completeEditFileRead === 'function');
        await field.press('Escape');
        await field.waitFor({ state: 'hidden' });
        await beginEdit();
        try {
          assert.equal(await field.isVisible(), false, 'reopening waits for the capture lock');
        } finally { await page.evaluate(() => window.completeEditFileRead()); }
        await field.waitFor();
        await kept.locator('.image-open').click();
        await kept.getByRole('button', { name: 'Continue upload', exact: true }).click();
        await ready(name);
        await kept.getByRole('button', remove).click();
        await kept.waitFor({ state: 'detached' });
      }
      await field.press('Escape');

      const readerPage = await browser.newPage({ viewport: { width, height: 880 }, isMobile: phone, hasTouch: phone });
      readerPage.on('pageerror', error => problems.push(error.message));
      readerPage.setDefaultTimeout(6500);
      await readerPage.goto(facts.origin + '/?topic=t1&message=' + id);
      const reader = readerPage.locator('#reader[open]');
      await reader.waitFor();
      const press = control => phone ? control.tap() : control.click();
      await press(reader.locator('#reader-menu'));
      await press(readerPage.getByRole('menuitem', { name: 'Edit', exact: true }));
      const readerField = reader.locator('textarea.message-edit-field');
      await readerField.waitFor();
      await transfer('paste', 'Reader harbor.png', readerField);
      await reader.locator('.message-edit-attachments .image-open[aria-label*=" · Ready"]').waitFor();
      await press(reader.getByRole('button', { name: 'Save the edit', exact: true }));
      await readerField.waitFor({ state: 'hidden' });
      await reader.getByAltText('Reader harbor.png', { exact: true }).waitFor();
      const readerResult = await source();
      assert.deepEqual(readerResult.attachments.slice(0, -1), result.attachments);
      assert.equal(readerResult.attachments.at(-1).name, 'Reader harbor.png');
      assert.deepEqual(problems, []);
      const evidence = { engine, width, attachments: readerResult.attachments.map(file => file.name) };
      console.log(JSON.stringify(evidence));
      return evidence;
    } finally { await browser.close(); }
  } finally {
    fixture.stdin.end();
    const ended = await exit;
    assert.equal(ended.code, 0, errors());
  }
}

try {
  for (const [engine, width] of [['chromium', 1280], ['webkit', 390]]) {
    if (!only || only === engine) results.push(await verify(engine, width));
  }
} finally {
  await writeFile(join(out, 'observations.json'), JSON.stringify(results, null, 2));
}
