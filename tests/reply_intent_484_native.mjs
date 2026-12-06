import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [];
let browser, browserClosed = false;
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const examples = [
    { width: 390, theme: 'dark', words: "ah, that's prob it", choice: 'Tell', intent: 'tell' },
    { width: 1280, theme: 'light', words: 'that was very helpful', choice: 'Tell', intent: 'tell' },
    { width: 1280, theme: 'dark', words: 'The note for the south window', choice: 'Ask', intent: 'ask' },
    { width: 390, theme: 'dark', variant: 'emphasis', words: '**Thanks!**', choice: 'Tell', intent: 'tell' },
    { width: 1280, theme: 'light', variant: 'emphasis', words: '**Check the release notes**', choice: 'Ask', intent: 'ask', waitAfterAck: true },
  ];
  for (const { width, theme, variant, words, choice, intent, waitAfterAck = false } of examples) {
    const key = [width, theme, variant].filter(Boolean).join('-');
    const parent = await control({ method: 'agent_message', operation_id: `reply-intent-source-${key}`,
      sender: agent, body: `An update on the field notes (${theme}).`, whole_topic: true,
      post_args: { addressees: [actor], intent: 'tell', divergence_reason: 'Independent fixture source' } });
    assert.equal(parent.status, 'committed');
    const parentId = parent.result.message_id;
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 840 }, colorScheme: theme,
      hasTouch: phone, isMobile: phone });
    page.setDefaultTimeout(10000);
    const pageErrors = [];
    const openingReads = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') openingReads.push(request.postDataJSON().name);
    });
    try {
      await page.goto(`${origin}/?topic=t1&message=${parentId}`);
      await page.locator('#reader[open] #source-body').waitFor();
      const field = page.locator('#writing-body');
      if (phone) await field.tap(); else await field.click();
      await page.keyboard.insertText(words);
      await page.locator('#reader-composer[data-compose=writing]').waitFor();
      const send = page.locator('#send-reply');
      await page.waitForFunction(expected => document.querySelector('#send-reply .send-word')?.textContent === expected, choice);
      await page.screenshot({ path: join(output, `${key}-${choice.toLowerCase()}.png`), animations: 'disabled' });
      const response = page.waitForResponse(r => {
        const request = r.request();
        return request.method() === 'POST' && new URL(request.url()).pathname === '/api/command' &&
          request.postDataJSON().kind === 'message.send';
      });
      if (phone) await send.tap(); else await send.click();
      const sent = await (await response).json();
      assert.equal(sent.status, 'committed');
      const messageId = sent.result.message_id;
      const deliveries = await control({ method: 'agent_view', actor: agent, name: 'deliveries', args: { limit: 50 } });
      const delivery = deliveries.items.find(item => item.message_id === messageId);
      assert.equal(delivery?.message.intent, intent);
      const source = () => control({ method: 'agent_view', actor: agent, name: 'source',
        args: { source_ref: { kind: 'message', id: messageId } } });
      const kept = await source();
      assert.equal(kept.reply_to, parentId);
      assert.equal(kept.body.trim(), words);
      if (intent === 'ask') {
        assert.deepEqual(kept.question.waiting_on, [agent]);
        const ack = await control({ method: 'agent_read_and_ack', operation_id: `reply-intent-ack-${key}`,
          sender: agent, message_id: messageId });
        assert.ok(ack.result.acknowledged);
        assert.deepEqual((await source()).question.waiting_on, waitAfterAck ? [agent] : []);
      } else assert.equal(kept.question, null);
      assert.deepEqual(pageErrors, []);
      cases.push({ width, theme, choice, intent, variant, waitAfterAck, openingReads });
    } finally {
      await page.close();
    }
  }
} finally {
  if (browser) { await browser.close(); browserClosed = !browser.isConnected(); }
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ cases, fixtureExit, fixtureErrors: errors(), browserClosed }, null, 2));
  assert.equal(fixtureExit.code, 0);
}
