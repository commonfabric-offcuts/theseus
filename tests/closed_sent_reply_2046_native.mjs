// Send in a closed dossier. The new document has no transient send receipt.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { watchWikiPageErrors } from './wiki_navigation_errors.mjs';

const [output, engineName = 'webkit', onlyWidth, onlyLook] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const engine = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engineName];
const build = pencilBuild(['reply-stacks.mjs', 'stack-order.mjs']);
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
      const faults = [], cancelledReads = [];
      let navigating = false;
      await watchWikiPageErrors(page, { engine: engineName, origin, leaving: () => navigating, errors: faults, cancelledReads });
      const main = request => request.isNavigationRequest() && request.frame() === page.mainFrame();
      page.on('request', request => { if (main(request)) navigating = true; });
      page.on('requestfailed', request => { if (main(request)) navigating = false; });
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigating = false; });
      for (let pass = 1; pass <= 2; pass++) {
        const topic = ['closed-sent', engineName, width, look, pass].join('-');
        await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station repairs' }] });
        const post = async (label, body, parent, read) => (await commit({ method: 'agent_message',
          topic_id: topic, operation_id: topic + '-' + label, sender: agent, join: true,
          whole_topic: true, read, body, post_args: parent ? { reply_to: parent,
            reply_without_quote: 'A separate update on this work.', addressees: [actor], intent: 'tell' }
            : { divergence_reason: 'Station repairs in a fresh dossier.', addressees: [actor], intent: 'tell' } })).message_id;
        const root = await post('root', 'The station needs repairs.', null, true);
        await post('previous', 'The west track needs inspection.', root, true);
        const source = await post('earlier', 'The west track is closed.', root, true);
        await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: root,
          operation_id: topic + '-cover', args: { nature: 'Tracking', stands: 'Repairs are underway.' } });
        await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', message_id: root,
          operation_id: topic + '-close', args: { level: 'folded' } });
        const section = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
        const card = id => section.locator('.message-card[data-id="' + id + '"]');
        const words = id => card(id).locator(':scope > .message-preview');
        const toggle = section.locator(':scope > .stack-toggle');
        try {
          await page.goto(origin + '/?' + new URLSearchParams({ topic }));
          await page.locator('body[data-ready=true]').waitFor();
          if (pass === 1) console.log('Verified served modules', JSON.stringify(await verifyPencilBuild(page, build)));
          assert.equal(await toggle.getAttribute('data-state'), 'folded');
          const record = section.locator(':scope > .stack-record-toggle');
          await press(record);
          await card(source).waitFor();
          if (!await words(source).isVisible()) await press(card(source).locator(':scope > .message-folded'));
          await press(words(source));
          const sentText = 'Use the east track for now.';
          const prefix = '#reply-' + source + '-';
          await page.locator(prefix + 'writing-body').fill(sentText);
          await press(page.locator(prefix + 'who-chip'));
          await press(page.locator(prefix + 'intent-row [data-intent="tell"]'));
          await press(page.locator(prefix + 'who-done'));
          await press(record);
          assert.equal(await record.getAttribute('aria-expanded'), 'false');
          const confirmed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
            response.request().postDataJSON()?.kind === 'message.send');
          confirmed.catch(() => {});
          await press(page.locator(prefix + 'send'));
          const receipt = await (await confirmed).json();
          assert.equal(receipt.status, 'committed');
          const sent = receipt.result.message_id;
          await card(sent).waitFor();
          assert.equal(await toggle.getAttribute('data-state'), 'folded');
          // The old document must not read any of the four incoming replies
          // for the reader. Let the reloaded page send its usual receipts.
          let release, reloaded = false;
          const held = new Promise(resolve => { release = resolve; });
          const holdRead = async route => {
            if (!reloaded && route.request().postDataJSON()?.kind === 'topic.read_through') {
              await held;
              return route.abort('aborted');
            }
            await route.continue();
          };
          await page.route('**/api/command', holdRead);
          const replies = [];
          try {
            for (let n = 1; n <= 4; n++) replies.push(await post('new-' + n, 'Track report number ' + n, root, false));
            assert.deepEqual(faults, []);
            await page.reload({ waitUntil: 'commit' });
          } finally {
            reloaded = true;
            release();
          }
          // Changing interception while Chrome is requesting the new
          // document's scripts can stall startup. New reads pass through.
          await page.locator('body[data-ready=true]').waitFor();
          await page.unroute('**/api/command', holdRead);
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
          if (!phone && pass === 2) await more.press('Enter');
          else await press(more);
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
      assert.deepEqual(faults, [], 'No late page faults');
      console.log('WebKit reads cancelled during navigation', JSON.stringify(cancelledReads));
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
