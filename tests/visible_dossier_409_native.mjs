import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
const field = page => page.locator('#inline-writing-body');
const readValue = async (page, words) => {
  const deadline = Date.now() + 8000;
  let actual;
  do {
    actual = await field(page).inputValue();
    if (actual === words) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.equal(actual, words);
};
const commandReceipt = (page, kind, words) => page.waitForResponse(response => {
  try {
    const request = response.request().postDataJSON();
    return request?.kind === kind && (words === undefined || request.args?.body === words);
  } catch {
    return false;
  }
}).then(response => response.json());

try {
  await mkdir(output, { recursive: true });
  const facts = await control({ method: 'ready' });
  const read = (name, args) => control({ method: 'agent_view', actor: facts.actor, name, args });
  for (const [engine, launcher] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
    try {
      for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
        const key = `${engine}-${width}-${colorScheme}`;
        const folder = join(output, key);
        await mkdir(folder, { recursive: true });
        const result = { engine, version: browser.version(), width, colorScheme, errors: [] };
        report.push(result);
        const contexts = [];
        const activate = locator => width < 760 ? locator.tap() : locator.click();
        const created = await control({ method: 'agent_topic', operation_id: `visible-dossier-${key}`,
          title: 'Workshop notes', body: 'A place for working notes about the workshop.' });
        const topicId = created.topic_id;
        const scope = { source_ref: { kind: 'topic', id: topicId }, topic_id: topicId };
        const open = async () => {
          const phone = width < 760;
          const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, hasTouch: phone, isMobile: phone });
          contexts.push(context);
          const page = await context.newPage();
          page.setDefaultTimeout(10000);
          page.on('pageerror', error => result.errors.push(error.message));
          await page.goto(facts.origin + '/?topic=' + topicId);
          await page.locator('body[data-ready=true]').waitFor();
          await activate(page.locator('#new-message'));
          await field(page).waitFor();
          return page;
        };
        let other, sender, releaseSend;
        try {
          [other, sender] = await Promise.all([open(), open()]);
          const saved = 'Move the workshop to Friday so the team can attend.';
          const visible = 'Keep the workshop on Thursday. Send the recording on Friday.';
          const displaced = saved + ' Ask about the projector first.';
          const firstSave = commandReceipt(other, 'draft.save', saved);
          await field(other).fill(saved);
          assert.equal((await firstSave).status, 'committed');
          const staleSave = commandReceipt(sender, 'draft.save', visible);
          await field(sender).fill(visible);
          assert.equal((await staleSave).error?.code, 'REVISION_CONFLICT');
          await sender.waitForFunction(() => document.querySelector('#inline-save-state')?.textContent === 'Saved on this device');
          assert.equal(await sender.locator('#inline-send').isEnabled(), true);
          await sender.screenshot({ path: join(folder, 'visible-draft.png') });

          let arrived;
          const sending = new Promise(resolve => { arrived = resolve; });
          const waitForRelease = new Promise(resolve => { releaseSend = resolve; });
          await sender.route('**/api/command', async route => {
            if (route.request().postDataJSON()?.kind === 'message.send') {
              arrived();
              await waitForRelease;
            }
            await route.continue();
          });
          const published = commandReceipt(sender, 'message.send');
          published.catch(() => {});
          await activate(sender.locator('#inline-send'));
          await Promise.race([sending, published]);
          assert.equal(await field(other).inputValue(), saved, 'the other draft stays visible before commit');
          const reopened = await open();
          assert.equal(await field(reopened).inputValue(), saved, 'opening the draft during Send keeps its words');
          const lateSave = commandReceipt(other, 'draft.save', displaced);
          await field(other).fill(displaced);
          assert.equal((await lateSave).status, 'committed');
          releaseSend();
          const receipt = await published;
          assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
          const messageId = receipt.result.message_id;
          const source = await read('source', { kind: 'message', id: messageId });
          assert.equal(source.body, visible);
          assert.equal(source.reply_to, null);
          const page = await read('topic_messages', { topic_id: topicId });
          assert.equal(page.items.filter(item => item.body === visible).length, 1);
          await readValue(other, '');
          await readValue(reopened, '');
          const history = await read('reply_draft_history', scope);
          assert.deepEqual(history.items[0].versions.map(draft => draft.body), [saved, displaced]);
          const link = other.getByRole('button', { name: 'Draft history', exact: true });
          await activate(link);
          await other.locator('#review-content').getByText(displaced, { exact: true }).waitFor();
          await other.screenshot({ path: join(folder, 'draft-history.png'), animations: 'disabled' });
          const dialog = other.getByRole('dialog', { name: 'Draft history' });
          const clear = dialog.getByRole('button', { name: 'Clear draft history for this topic' });
          await activate(clear);
          await dialog.getByRole('status').getByText('Draft history cleared').waitFor();
          await link.waitFor({ state: 'hidden' });
          assert.deepEqual((await read('reply_draft_history', scope)).items, []);
          await other.screenshot({ path: join(folder, 'draft-history-cleared.png'), animations: 'disabled' });
          await activate(dialog.getByRole('button', { name: 'Undo', exact: true }));
          await dialog.getByText(displaced, { exact: true }).waitFor();
          assert.equal(await link.isVisible(), true);
          await activate(clear);
          await dialog.getByRole('status').getByText('No saved drafts').waitFor();
          await activate(dialog.getByRole('button', { name: 'Close comparison' }));
          await link.waitFor({ state: 'hidden' });
          await readValue(reopened, '');
          assert.deepEqual((await read('reply_draft_history', scope)).items, []);
          result.clearAndUndoPassed = true;
          assert.deepEqual(result.errors, []);
          Object.assign(result, { passed: true, messageId, historyVersions: history.items[0].versions.length });
        } catch (error) {
          result.error = error.stack;
          if (sender) await sender.screenshot({ path: join(folder, 'sender-failure.png') }).catch(() => {});
          if (other) await other.screenshot({ path: join(folder, 'peer-failure.png') }).catch(() => {});
        } finally {
          releaseSend?.();
          for (const context of contexts) await context.close();
          console.log(JSON.stringify(result));
          await writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n');
        }
      }
    } finally {
      await browser.close();
    }
  }
  assert.equal(report.filter(result => result.passed).length, 4);
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
