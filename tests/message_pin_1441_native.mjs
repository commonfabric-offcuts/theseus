// Run the same live arrivals against a control checkout by launching this file from that checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, only] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css']);
const rows = [];
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const label = [engine, width, look].join('-');
    if (only && only !== label) continue;
    const row = { label, version: browser.version(), errors: [], states: [], requests: [] };
    rows.push(row);
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const phone = width === 390;
    let page;
    try {
      const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
      const api = new Api(token, (path, init) => fetch(new URL(path, origin),
        { ...init, headers: { ...init.headers, Origin: origin } }));
      const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
      const topic_id = 't1';
      const post = async (body, options = {}) => {
        const result = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
          sender: 'person', topic_id, body, ...options });
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result.result.message_id;
      };
      const pin = async (message_id, kind = 'message') => {
        const result = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
          kind: 'topic_pin.set', target: { topic_id, message_id }, args: { kind, pinned: true },
          expected: { authority: { authority_id, authority_epoch } } });
        assert.equal(result.status, 'committed', JSON.stringify(result));
      };
      const root = await post('Opening the waterfront trail', { whole_topic: true });
      const message = await post('Let’s meet at the trailhead at nine. Bring a bottle of water.', { reply_to: root });
      const map = await post('The route follows the shoreline.', { reply_to: root, read: true,
        attachments: [{ name: 'Trail map.png', png: [60, 40] }] });
      // Keep the receiving dossier out of the feed until the reader follows the link.
      const other = await post('Trail conditions will be posted here.', { whole_topic: true, read: true });
      const preference = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
        kind: 'dossier_order.set', target: {}, args: { enabled: true },
        expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
      assert.equal(preference.status, 'committed');
      await pin(message);
      await pin(map);
      page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone,
        hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => row.errors.push(error.message));
      page.on('request', request => {
        if (!request.url().endsWith('/api/view')) return;
        const { name, args } = request.postDataJSON();
        if (name === 'topic_messages' && (args.dossier_branch === message || args.message_ids?.includes(message)))
          row.requests.push(args);
      });
      await page.addInitScript(look => localStorage.setItem('theseus-look', look), look);
      await page.goto(origin + '/?topic=' + topic_id + '&message=' + other + '&land=dossier');
      await page.locator(`#messages [data-center-dossier][data-dossier="${other}"]`).waitFor();
      const strip = page.locator('#topic-pins');
      const buttons = strip.locator('.topic-pin-open');
      const panel = strip.locator('.topic-pin-panel').first();
      // On a phone the initial dossier and the feed landing can still move the page.
      // Let each target settle before sending a single native tap.
      const press = async node => {
        if (!phone) return node.click();
        await node.scrollIntoViewIfNeeded();
        await page.evaluate(() => { window.tapPosition = null; });
        await page.waitForFunction(target => {
          const rect = target.getBoundingClientRect();
          const point = [rect.left + rect.width / 2, rect.top + rect.height / 2];
          if (!target.contains(document.elementFromPoint(...point))) {
            target.scrollIntoView({ block: 'center', behavior: 'instant' });
            window.tapPosition = null;
            return false;
          }
          if (window.tapPosition !== point.join()) {
            window.tapPosition = point.join();
            window.stillSince = performance.now();
          }
          return performance.now() - window.stillSince >= 350;
        }, await node.elementHandle());
        await node.tap();
      };
      const screenshot = name => page.screenshot({ path: out + '/' + label + '-' + name + '.png' });
      await buttons.nth(1).waitFor();
      row.assets = await verifyPencilBuild(page, build);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.look), look);
      row.requests.length = 0;
      await press(buttons.first());
      const source = panel.locator(`[data-pin-message="${message}"]`);
      await source.waitFor();
      const inspect = async count => {
        await page.waitForFunction(count => document.querySelector('.topic-pin-open')?.getAttribute('aria-label')
          ?.endsWith(count ? 'Message + ' + count + (count === 1 ? ' reply' : ' replies') : 'Message'), count);
        // On the control the summary paints before the branch read finishes.
        if (row.requests.some(args => args.dossier_branch)) await panel.locator('[data-pin-message]').nth(count).waitFor();
        await strip.scrollIntoViewIfNeeded();
        await screenshot(String(count));
        const summary = await control({ method: 'agent_view', actor, name: 'topic_pins', args: { topic_id } });
        row.states.push({ count, unread: summary.pins[0].unread,
          cards: await panel.locator('[data-pin-message]').evaluateAll(cards => cards.map(card => card.dataset.pinMessage)),
          links: await panel.locator('a').allTextContents(),
          earlier: await panel.getByText('Earlier replies').count() });
      };
      await inspect(0);
      await post('I’ll bring the trail markers.', { sender: agent, reply_to: message,
        reply_without_quote: 'Confirming the plans.', addressees: [actor] });
      await inspect(1);
      const text = 'Which path should we take?';
      const ask = await post(text, { sender: agent, whole_topic: true, post_args: {
        reply_to: message, reply_without_quote: 'Choose the route for the walk.', intent: 'ask', addressees: [actor],
        ask_wait: { root_id: root, cover_revision: 0, questions: [
          { actor_id: actor, text, options: ['North', 'South'], default: 'North', reason: null },
        ] } } });
      await inspect(2);
      await press(buttons.nth(1));
      const attachment = strip.locator('.topic-pin-panel').nth(1);
      await attachment.locator(`[data-pin-message="${map}"]`).waitFor();
      row.attachmentLinks = await attachment.locator('a').allTextContents();
      await screenshot('attachment');
      await press(attachment.locator('.topic-pin-fold'));
      const link = panel.getByRole('link', { name: '2 replies · Open in topic ›', exact: true });
      assert.deepEqual(row.states, ['Open in topic ›', '1 reply · Open in topic ›', '2 replies · Open in topic ›']
        .map((words, count) => ({ count, unread: count, cards: [message], links: [words], earlier: 0 })));
      assert.deepEqual(row.attachmentLinks, ['Open in topic ›']);
      assert.ok(row.requests.length > 0);
      for (const args of row.requests) assert.deepEqual(args, {
        topic_id, message_ids: [message], read_marks: true, window_snapshot: true, position_format: 'root-table-v1',
      });
      assert.equal(await link.getAttribute('href'), '?topic=t1&message=' + message);
      for (let i = 0; i < 2; i++) {
        await press(link);
        await page.locator(`#messages .message-card[data-id="${message}"]:focus`).waitFor();
        assert.equal(await page.locator('dialog[open]').count(), 0);
      }
      const choices = page.locator(`#messages .message-card[data-id="${ask}"] .message-ask-choices`);
      const north = choices.locator('button[data-option="North"]');
      await north.waitFor();
      if (phone) await page.locator('#messages .waiting-landing').waitFor({ state: 'hidden' });
      await north.scrollIntoViewIfNeeded();
      await screenshot('feed');
      await press(north);
      await choices.locator('[data-result=chosen]').waitFor();
      row.chosen = await choices.locator('[data-result=chosen]').innerText();
      assert.match(row.chosen, /North/);
      assert.deepEqual(row.errors, []);
      row.passed = true;
    } catch (error) {
      row.failure = error.stack;
      console.error(label, error.message);
      await page?.screenshot({ path: out + '/' + label + '-failure.png' }).catch(() => {});
      process.exitCode = 1;
    } finally {
      await page?.close();
      fixture.stdin.end();
      assert.deepEqual(await exit, { code: 0, signal: null });
      assert.equal(errors(), '');
      await writeFile(out + '/results.json', JSON.stringify(rows, null, 2));
    }
  }
  assert.ok(rows.length);
} finally {
  await browser.close();
}
