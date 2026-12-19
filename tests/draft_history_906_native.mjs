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

  async function sendOverDraft(scope, key, words, files = []) {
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
      method: 'agent_message', sender: 'person', whole_topic: true, body: 'Check the workshop notes on ' + name,
      operation_id: 'history-source-' + name
    });
    const id = source.result.message_id, scope = { source_ref: { kind: 'message', id }, topic_id: 't1' };
    const words = 'An earlier saved draft on ' + name;
    await sendOverDraft(scope, name, words, attachments);
    const browser = await launcher.launch({ executablePath: width === 1280 ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
    try {
      const phone = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: phone, isMobile: phone,
        reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light' });
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), phone ? 'black' : 'paper');
      page.setDefaultTimeout(12000);
      const readerURL = facts.origin + '/?topic=t1&message=' + id;
      const requests = [];
      page.on('request', request => {
        if (request.method() === 'POST' && /reply_draft_history|keep_discarded_reply/.test(request.postData() ?? ''))
          requests.push(request.url());
      });
      await page.goto(readerURL);
      const field = page.locator('#reader[open] #writing-body');
      await field.waitFor();
      assert.equal(await field.inputValue(), '');
      const opener = page.locator('#reader-menu');
      if (phone) await opener.tap();
      else await opener.click();
      const menu = page.locator('#reader .reader-palette');
      await menu.waitFor();
      assert.equal(await menu.getByText('Discarded reply drafts').count(), 0);
      assert.equal(await page.locator('#review-clear-history').count(), 0);
      assert.equal(await page.getByText(words, { exact: true }).count(), 0);
      await page.screenshot({ path: join(out, name + '-menu.png'), animations: 'disabled' });
      const state = await api.view('editor_state', scope);
      assert.deepEqual(state.draft.attachments, []);
      assert.equal(Object.hasOwn(state.submissions, 'discarded_reply'), false);
      assert.deepEqual(requests, []);
      console.log(name + ' Reader menu and empty reply passed after sending over words and attachments');
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
