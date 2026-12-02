import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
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
  const { origin, actor, token } = await control({ method: 'ready' });
  const headers = { Authorization: `Bearer ${token}`, Origin: origin, 'Content-Type': 'application/json' };
  const boot = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const { authority_id, authority_epoch } = boot.authority;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const label = width + '-' + colorScheme, phone = width === 390, topic_id = 'dossier-order-' + label;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme,
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    const page = await context.newPage(), run = { label, errors: [] };
    cases.push(run);
    page.on('pageerror', error => run.errors.push(error.message));
    try {
      await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Trail maintenance' }] });
      const ids = [];
      for (const title of ['Map the south path', 'Check the water gauge', 'Bring trail markers', 'Inspect the bridge']) {
        const receipt = await control({ method: 'agent_message', operation_id: topic_id + '-' + ids.length,
          topic_id, source: 'topic', sender: actor, body: title, read: true, join: !ids.length,
          divergence_reason: 'Separate trail maintenance records.' });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        ids.push(receipt.result.message_id);
      }
      const [a, b, c, d] = ids;
      const view = async (name, args) => control({ method: 'agent_view', name, actor, args: { topic_id, ...args } });
      const positions = (await view('stack_positions', { message_ids: [d, c, b, a] })).items;
      const messages = (await view('topic_messages', { message_ids: ids })).items;
      const window = [d, c, b, a].map(message_id => {
        const state = positions.find(item => item.message_id === message_id).stack_position;
        return { message_id, order: [state.order_key, state.order_tie, messages.find(message => message.id === message_id).seq],
          place_revision: state.place_revision };
      });
      const command = async (kind, operation_id, target, args) => {
        const envelope = { v: 1, instance_id: boot.instance_id, operation_id, kind, target: { topic_id, ...target },
          expected: { authority: { authority_id, authority_epoch } }, args };
        const response = await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify(envelope) });
        const receipt = await response.json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt;
      };
      const watchRows = async order => {
        const until = Date.now() + 10000;
        let actual;
        do {
          actual = await page.locator('#things button[data-open-dossier]').evaluateAll((rows, expected) =>
            rows.map(row => row.dataset.openDossier).filter(id => expected.includes(id)), order);
          if (JSON.stringify(actual) === JSON.stringify(order)) return;
          await setTimeout(50);
        } while (Date.now() < until);
        assert.deepEqual(actual, order);
      };

      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await page.locator('#things-open').tap();
      await watchRows([d, c, b, a]);
      const forward = topic_id + '-move';
      const targets = window.filter(row => row.message_id === c || row.message_id === a)
        .map(row => ({ message_id: row.message_id, revision: row.place_revision }));
      const moved = await command('stack.batch', forward, {}, { act: 'stack.place', direction: 'up', window, targets });
      assert.equal(moved.affected.length, 1);
      await watchRows([c, a, d, b]);
      await page.screenshot({ path: join(out, label + '-after-move.png'), animations: 'disabled' });
      await command('stack.batch_undo', topic_id + '-undo', { operation_id: forward }, {});
      await watchRows([d, c, b, a]);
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
