import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const cases = [];
let browser;

try {
  const { origin, token, actor, agent } = await control({ method: 'ready' });
  const headers = { Authorization: `Bearer ${token}`, Origin: origin, 'Content-Type': 'application/json' };
  const boot = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const { authority_id, authority_epoch } = boot.authority;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const label = width + '-' + colorScheme, phone = width === 390, topic_id = 'badge-' + label;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme, isMobile: phone, hasTouch: phone });
    const page = await context.newPage(), run = { label, lookups: [], errors: [] };
    cases.push(run);
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => run.errors.push(error.message));
    try {
      await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Trail planning' }] });
      let counter = 0;
      const post = async (body, rest = {}) => {
        const receipt = await control({ method: 'agent_message', operation_id: `${topic_id}-${++counter}`,
          topic_id, source: 'topic', sender: actor, body, divergence_reason: 'Separate trail plans.', ...rest });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result.message_id;
      };
      const roots = {};
      for (const [name, title] of [['pointer', 'South route'], ['return', 'Creek footbridge'], ['stale', 'Trail permits']]) {
        roots[name] = { root: await post(title) };
      }
      for (let index = 1; index <= 10; index++) await post('Trail note ' + index);
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      // An ordinary open goes to the topic's oldest unread message. Make the
      // arrivals while the browser is already reading a different dossier.
      let joined = false;
      for (const entry of Object.values(roots)) {
        const reply = body => post(body, { sender: agent, join: !joined, reply_to: entry.root, addressees: [actor],
          reply_without_quote: 'An update for this dossier.' });
        entry.first = await reply('Oldest unread update');
        joined = true;
        entry.second = await reply('Later unread update');
      }
      const id = roots.stale.first;
      const position = await control({ method: 'agent_view', actor, name: 'topic_messages', args: { topic_id, message_ids: [id, roots.stale.second] } });
      const seqs = position.items.map(item => item.seq).sort((a, b) => a - b);
      const readStale = async () => {
        const command = { v: 1, instance_id: boot.instance_id, operation_id: `${topic_id}-read-stale`, kind: 'topic.read_through',
          target: { topic_id }, expected: { authority: { authority_id, authority_epoch } }, args: { from_seq: seqs[0], seq: seqs[1] } };
        const response = await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify(command) });
        assert.equal((await response.json()).status, 'committed');
      };
      await page.route('**/api/view', async route => {
        const request = route.request().postDataJSON();
        if (request?.name !== 'dossier_oldest_unread') return route.continue();
        const root = request.args.root_id;
        run.lookups.push(root);
        if (root === roots.stale.root) await readStale();
        const response = await route.fetch(), answer = await response.json();
        assert.equal(answer.topic_id, topic_id);
        if (root === roots.stale.root) assert.equal(answer.oldest_unread, null);
        assert.deepEqual(Object.keys(answer).sort(), ['instance_id', 'oldest_unread', 'root_id', 'topic_id']);
        await route.fulfill({ response });
      });
      const row = root => page.locator(`#things button[data-open-dossier="${root}"]`);
      const openRail = async () => {
        if (phone) await page.locator('#things-open').tap();
        await row(roots.pointer.root).waitFor();
      };
      const badge = root => row(root).locator('.unread-count[data-lands=unread]');
      const press = locator => phone ? locator.tap() : locator.click();
      const focusMessage = mid => page.waitForFunction(id => document.activeElement?.matches(`.message-card[data-id="${id}"]`), mid);
      const focusHeader = root => page.waitForFunction(id => document.activeElement?.matches('.stack-head') &&
        document.activeElement.closest('.reply-stack')?.dataset.dossier === id, root);
      await openRail();
      await badge(roots.pointer.root).waitFor();
      assert.deepEqual(run.lookups, [], 'the rail loaded without resolving any unread targets');
      assert.equal(await badge(roots.pointer.root).getAttribute('title'), 'Show the oldest unread message');
      if (!phone) await badge(roots.pointer.root).hover();
      await page.screenshot({ path: join(out, label + '-unread-badge.png'), animations: 'disabled' });
      await press(badge(roots.pointer.root));
      await focusMessage(roots.pointer.first);
      assert.deepEqual(run.lookups, [roots.pointer.root]);

      await openRail();
      await row(roots.return.root).scrollIntoViewIfNeeded();
      await row(roots.return.root).focus();
      assert.equal(await row(roots.return.root).evaluate(button => document.activeElement === button), true);
      await page.keyboard.press('Enter');
      await focusMessage(roots.return.first);
      assert.deepEqual(run.lookups, [roots.pointer.root, roots.return.root]);

      await openRail();
      await press(badge(roots.stale.root));
      await focusHeader(roots.stale.root);
      assert.deepEqual(run.lookups, [roots.pointer.root, roots.return.root, roots.stale.root]);

      await openRail();
      await press(row(roots.pointer.root).locator('.open-dossier-title'));
      await focusHeader(roots.pointer.root);
      assert.equal(run.lookups.length, 3, 'a pointer press on the title needs no unread read');
      assert.deepEqual(run.errors, []);
      run.ok = true;
    } catch (error) {
      run.failure = String(error);
      await page.screenshot({ path: join(out, label + '-failure.png'), animations: 'disabled' }).catch(() => {});
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, cases, fixture: await exit }, null, 2) + '\n');
}
