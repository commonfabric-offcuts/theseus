import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--media']);
const { control, exit, errors } = fixtureControl(fixture);

try {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin), {
    ...init, headers: { ...init.headers, Origin: facts.origin }
  }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  async function command(kind, operation_id, args, target = {}, expected = {}) {
    const receipt = await api.command({
      v: 1, instance_id: facts.instance_id, kind, operation_id, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } }
    });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  }
  const secondImage = 'draft-history-second-image';
  await command('media.begin', 'draft-history-begin-image', {
    name: 'second.png', content_type: 'image/png', size_bytes: 3, sha256: '0'.repeat(64),
    publish_operation_id: 'draft-history-publish-image'
  }, { media_id: secondImage }, { media_revision: 0 });
  const attachments = [facts.media[0].id, secondImage, facts.media[1].id].map(id => ({ id }));

  async function seedHistory(scope, key, words, files = []) {
    const state = await api.view('editor_state', scope);
    const draft_id = state.draft?.id ?? 'draft-' + key;
    const saved = await command('draft.save', 'save-' + key, {
      ...scope, body: words, attachments: files, generation: state.draft?.generation ?? 'gA'
    }, { draft_id }, { draft_revision: state.draft?.revision ?? 0 });
    const sending = 'send-' + key;
    const prep = await command('submission.prepare', 'prepare-' + key, {
      draft_id, submission_id: 'submission-' + key, send_operation_id: sending,
      visible_reply: { source_ref: scope.source_ref, body: 'Sent writing ' + key }
    }, { topic_id: scope.topic_id }, {
      draft_revision: saved.draft_revision, reply_through: state.submissions.reply_through
    });
    await command('message.send', sending, { submission_id: prep.submission_id }, { topic_id: scope.topic_id });
  }

  for (const [name, launcher, width] of [['desktop', chromium, 1280], ['phone', webkit, 390]]) {
    const source = await control({
      method: 'agent_message', sender: 'person', whole_topic: true, body: 'Draft history ' + name,
      operation_id: 'history-source-' + name
    });
    const id = source.result.message_id, scope = { source_ref: { kind: 'message', id }, topic_id: 't1' };
    const words = 'An earlier saved draft on ' + name;
    await seedHistory(scope, name, words, attachments);
    const browser = await launcher.launch({ executablePath: width === 1280 ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
    try {
      const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390 });
      page.setDefaultTimeout(12000);
      const readerURL = facts.origin + '/?topic=t1&message=' + id;
      const history = async () => (await api.view('reply_draft_history', scope)).items;
      const menu = page.locator('#reader[open] #reader-menu');
      const menuEntry = page.getByRole('menuitem', { name: 'Discarded reply drafts' });
      const dialog = page.getByRole('dialog', { name: 'Discarded reply drafts' });
      const clear = dialog.getByRole('button', { name: 'Clear draft history for this topic' });
      await page.goto(readerURL);
      await menu.click();
      await menuEntry.click();
      await dialog.getByText(words, { exact: true }).waitFor();
      const heading = dialog.getByRole('heading', { name: 'Discarded reply drafts' });
      assert.deepEqual(await heading.evaluate(node => ({
        focused: document.activeElement === node, outline: getComputedStyle(node).outlineStyle
      })), { focused: true, outline: 'none' });
      await dialog.getByText('2 images', { exact: true }).waitFor();
      await dialog.getByText('document.html', { exact: true }).waitFor();
      assert.ok(!(await dialog.textContent()).includes(attachments[0].id));
      await page.screenshot({ path: join(out, name + '-history.png'), animations: 'disabled' });
      await clear.click();
      await dialog.getByRole('status').filter({ hasText: 'Draft history cleared' }).waitFor();
      assert.deepEqual(await history(), []);
      await page.screenshot({ path: join(out, name + '-cleared.png'), animations: 'disabled' });
      await dialog.getByRole('button', { name: 'Undo', exact: true }).click();
      await dialog.getByText(words, { exact: true }).waitFor();
      assert.equal((await history()).length, 1);
      await clear.click();
      await dialog.getByText('No saved drafts', { exact: true }).waitFor();
      await dialog.getByRole('button', { name: 'Close comparison' }).click();
      await menu.click();
      await page.getByRole('menu', { name: 'This message' }).waitFor();
      assert.equal(await menuEntry.count(), 0);
      await page.goto(readerURL);
      assert.deepEqual(await history(), []);
      const later = 'A later replaced draft on ' + name;
      await seedHistory(scope, name + '-later', later);
      await page.goto(readerURL);
      await menu.click();
      await menuEntry.click();
      await dialog.getByText(later, { exact: true }).waitFor();
      assert.equal(await dialog.getByText(words, { exact: true }).count(), 0);

      const clearOperations = [];
      await page.route('**/api/command', async route => {
        const command = route.request().postDataJSON();
        if (command?.kind !== 'reply_draft_history.clear') { await route.continue(); return; }
        clearOperations.push(command.operation_id);
        if (clearOperations.length > 1) { await route.continue(); return; }
        const response = await route.fetch();
        assert.equal((await response.json()).status, 'committed');
        await route.abort('failed');
      });
      await clear.click();
      await dialog.getByRole('status').waitFor();
      await page.waitForFunction(() => !document.querySelector('#review-clear-history').disabled);
      assert.equal(clearOperations.length, 1);
      assert.deepEqual(await history(), []);
      await dialog.getByRole('button', { name: 'Close comparison' }).click();
      const newest = 'Draft replaced after a lost Clear receipt on ' + name;
      await seedHistory(scope, name + '-after-lost-clear', newest);
      await menu.click();
      await menuEntry.click();
      await dialog.getByText(newest, { exact: true }).waitFor();
      assert.deepEqual(clearOperations, [clearOperations[0], clearOperations[0]]);
      await clear.click();
      await dialog.getByRole('status').filter({ hasText: 'Draft history cleared' }).waitFor();
      assert.equal(clearOperations.length, 3);
      assert.notEqual(clearOperations[2], clearOperations[0]);
      assert.deepEqual(await history(), []);
      console.log(name + ' passed attachment labels, Clear, Undo, expiry, later history, and a lost Clear receipt');
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
