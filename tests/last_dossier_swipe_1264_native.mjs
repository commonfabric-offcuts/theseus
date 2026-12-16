import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
assert.ok(out);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
await mkdir(out, { recursive: true });
const failures = [];
let browser;
try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const request = async (path, body) => {
    const response = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const { authority: { authority_id, authority_epoch } } = await request('bootstrap');
  const command = async (kind, target, args, expected = {}) => {
    const receipt = await request('command', { v: 1, instance_id, operation_id: randomUUID(), kind, target,
      args, expected: { ...expected, authority: { authority_id, authority_epoch } } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = async (topic_id, body, sender, post_args) => {
    const receipt = await control({ method: 'agent_message', operation_id: randomUUID(),
      topic_id, body, sender, whole_topic: true, post_args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const tell = { intent: 'tell', addressees: [actor], divergence_reason: 'The sole dossier in this check.' };
  await command('dossier_order.set', {}, { enabled: true }, { order_revision: 0 });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const state of ['unread', 'read', 'ask', 'conversation']) {
    for (const archived of [false, true]) {
      const name = state + (archived ? '-archive' : '-dock');
      if (only && name !== only) continue;
      const key = 'last-dossier-' + name;
      let topic, root;
      if (state === 'conversation') {
        ({ conversation_id: topic } = await command('workspace.create', {}, {
          id: key, title: 'Field observations', team: [agent], coordinator: agent,
        }));
        root = await post(topic, 'When does the tide station open?', 'person');
        await post(topic, 'The tide station is open', agent, {
          ...tell, reply_to: root, reply_without_quote: 'Answer to the sole item in the Conversation.',
        });
      } else {
        topic = key;
        const [created] = await control({ method: 'navigation_topics',
          topics: [{ id: topic, title: 'Field observations', participants: [agent] }] });
        assert.equal(created.status, 'committed', JSON.stringify(created));
        root = created.result.message_id;
        if (state !== 'read') {
          const reply = { reply_to: root, reply_without_quote: 'For the whole fixture dossier.' };
          const question = 'Which station should we open?';
          await post(topic, state === 'ask' ? question : 'The tide station is open', agent, state === 'ask'
            ? { ...reply, intent: 'ask', addressees: [actor], ask_wait: { root_id: root, cover_revision: 0,
                questions: [{ actor_id: actor, text: question, options: ['East', 'West'], default: 'East', reason: null }] } }
            : { ...tell, ...reply });
        }
      }
      assert.ok(root);
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.setDefaultTimeout(5500);
      page.setDefaultNavigationTimeout(20000);
      const errors = [];
      const dockRead = Promise.withResolvers();
      page.on('pageerror', error => errors.push(error.message));
      const readDossier = async () => {
        const data = await control({ method: 'agent_view', actor, name: 'topic_messages',
          args: { topic_id: topic, message_ids: [root] } });
        return data.items[0].stack_position;
      };
      const waitForAct = kind => {
        const result = page.waitForResponse(response => {
          if (new URL(response.url()).pathname !== '/api/command') return false;
          const envelope = response.request().postDataJSON();
          return envelope?.kind === kind && envelope.target.message_id === root;
        }).then(response => response.json());
        result.catch(() => {});
        return result;
      };
      try {
        await page.goto(origin + (state === 'conversation' ? '/?conversation=' + key : '/?topic=' + topic));
        const list = page.locator('#messages[data-single-dossier-view]');
        const center = list.locator(`[data-center-dossier][data-dossier="${root}"]`);
        const caught = list.locator('.one-dossier-caught-up');
        const row = page.locator(`button[data-open-dossier="${root}"]:visible`).first();
        await list.waitFor();
        await row.waitFor();
        if (state === 'read') {
          await caught.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
          await row.click();
        }
        await center.waitFor();
        const card = center.locator('.message-preview:visible').first();
        await card.hover();
        await page.evaluate(() => document.activeElement?.blur());
        if (archived) {
          await page.route(url => url.pathname === '/api/view', async route => {
            const view = route.request().postDataJSON();
            if (view?.name === 'topic_open_dossiers' && view.args.topic_id === topic) await dockRead.promise;
            await route.continue();
          });
        }
        const swipe = waitForAct(archived ? 'stack.aside' : 'stack.clear_new');
        // Enter the archive branch by changing the modifier during the swipe.
        // This exercises the result independently of the initial Meta handling.
        if (archived) {
          await page.mouse.wheel(-45, 0);
          const band = page.locator('.one-dossier-swipe-band');
          await band.getByText('Dock', { exact: true }).waitFor({ state: 'attached' });
          await page.keyboard.down('Meta');
          assert.match(await band.textContent(), /Archive/);
          await page.mouse.wheel(-46, 0);
        } else await page.mouse.wheel(-91, 0);
        await page.keyboard.up('Meta');
        const receipt = await swipe;
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        await center.waitFor({ state: 'hidden' });
        await caught.getByRole('heading', {
          name: state === 'ask' && !archived ? 'Nothing else is new' : 'You’re all caught up',
        }).waitFor();
        assert.equal((await readDossier()).below, archived);
        if (state === 'ask' && !archived) await caught.getByText('One question still waits for you.').waitFor();
        await page.screenshot({ path: join(out, name + '.png'), animations: 'disabled' });
        if (archived) {
          if (state === 'ask') {
            // Let this Archive stand while the Dock catches up. The other
            // archive cases exercise Undo while the read is still held.
            dockRead.resolve();
            await row.waitFor({ state: 'hidden' });
            await caught.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
            await page.screenshot({ path: join(out, name + '-dock-settled.png'), animations: 'disabled' });
          }
          const restore = waitForAct('stack.aside');
          await page.getByRole('button', { name: 'Undo', exact: true }).click();
          const undone = await restore;
          assert.equal(undone.status, 'committed', JSON.stringify(undone));
          assert.equal(undone.result.through, null);
        } else {
          await page.evaluate(() => document.activeElement?.blur());
          await page.keyboard.press('Meta+z');
        }
        await center.waitFor();
        await caught.waitFor({ state: 'detached' });
        assert.equal((await readDossier()).below, false);
        assert.deepEqual(errors, []);
        console.log(name + ' passed');
      } catch (error) {
        await page.screenshot({ path: join(out, name + '-failed.png') });
        failures.push(new Error(name, { cause: error }));
        console.error(name, error.message);
      } finally {
        dockRead.resolve();
        await context.close();
      }
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Last dossier swipe');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
