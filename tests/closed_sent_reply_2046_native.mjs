// Send in a closed dossier. The new document has no transient send receipt.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engineName = 'webkit', onlyWidth, onlyLook] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const engine = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engineName];
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async command => {
  const receipt = await control(command);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await engine.launch(engineName === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of onlyWidth ? [Number(onlyWidth)] : [390, 1280]) {
    for (const look of onlyLook ? [onlyLook] : ['black', 'paper']) {
      const phone = width === 390;
      const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone,
        hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
      if (look === 'paper') await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      page.setDefaultTimeout(8000);
      const press = node => phone ? node.tap() : node.click();
      const faults = [];
      page.on('pageerror', error => faults.push(error.message));
      for (let pass = 1; pass <= 2; pass++) {
        const topic = ['closed-sent', engineName, width, look, pass].join('-');
        await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station repairs' }] });
        const post = async (label, body, parent, read) => (await commit({ method: 'agent_message',
          topic_id: topic, operation_id: topic + '-' + label, sender: agent, join: true,
          whole_topic: true, read, body, post_args: parent ? { reply_to: parent,
            reply_without_quote: 'A separate update on this work.', addressees: [actor], intent: 'tell' }
            : { divergence_reason: 'Station repairs in a fresh dossier.' } })).message_id;
        const root = await post('root', 'The station needs repairs.', null, true);
        const source = await post('earlier', 'Which track should we use?', root, true);
        await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root,
          operation_id: topic + '-close', args: { level: 'folded' } });
        const section = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
        const card = id => section.locator('.message-card[data-id="' + id + '"]');
        const words = id => card(id).locator(':scope > .message-preview');
        const toggle = section.locator(':scope > .stack-toggle');
        try {
          await page.goto(origin + '/?' + new URLSearchParams({ topic }));
          await page.locator('body[data-ready=true]').waitFor();
          assert.equal(await toggle.getAttribute('data-state'), 'folded');
          await press(words(source));
          const sentText = 'Use the east track for now.';
          await page.locator('#reply-' + source + '-writing-body').fill(sentText);
          const confirmed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
            response.request().postDataJSON()?.kind === 'message.send');
          confirmed.catch(() => {});
          await press(page.locator('#reply-' + source + '-send'));
          const receipt = await (await confirmed).json();
          assert.equal(receipt.status, 'committed');
          const sent = receipt.result.message_id;
          await card(sent).waitFor();
          assert.equal(await toggle.getAttribute('data-state'), 'folded');
          const replies = [];
          for (let n = 1; n <= 4; n++) replies.push(await post('new-' + n, 'Track report number ' + n, root, false));
          await page.reload();
          await page.locator('body[data-ready=true]').waitFor();
          const more = section.getByRole('button', { name: '··· 1 more new', exact: true });
          await more.waitFor();
          assert.equal(await toggle.getAttribute('data-state'), 'folded');
          await card(sent).locator(':scope > .message-folded').filter({ hasText: sentText }).waitFor();
          assert.equal(await words(sent).isVisible(), false);
          assert.equal(await card(replies[0]).isVisible(), false);
          for (const id of replies.slice(1)) await words(id).waitFor();
          const shown = await section.locator('.stack-replies .message-card:visible, .stack-more-new:visible')
            .evaluateAll(nodes => nodes.map(node => node.dataset.id ?? node.textContent));
          assert.deepEqual(shown, [sent, '··· 1 more new', ...replies.slice(1)]);
          await page.screenshot({ path: join(output, topic + '-closed.png') });
          await press(more);
          await words(replies[0]).waitFor();
          await page.waitForFunction(id => document.activeElement?.closest('.message-card')?.dataset.id === id, replies[0]);
          assert.equal(await toggle.getAttribute('data-state'), 'open');
          assert.equal(await more.count(), 0);
          assert.equal(await page.locator('#reader[open]').count(), 0);
          assert.deepEqual(faults, []);
          await page.screenshot({ path: join(output, topic + '-open.png') });
          console.log(topic, 'passed', JSON.stringify({ sent, replies, shown }));
        } catch (error) {
          await page.screenshot({ path: join(output, topic + '-failure.png') }).catch(() => {});
          console.error(topic, faults, (await section.innerText().catch(() => '')).slice(0, 900));
          throw error;
        }
      }
      await page.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
