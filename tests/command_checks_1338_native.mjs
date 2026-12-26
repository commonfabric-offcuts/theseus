// Lose the answer after an isolated Core records the command. Hold
// recovery in both engines to inspect the intermediate state without a sleep.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', only] = process.argv.slice(2);
const { [engine]: type } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
const unconfirmed = { status: 500, json: { error: {
  code: 'REQUEST_UNCONFIRMED', message: 'The request could not be confirmed; reconcile its operation.',
} } };
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await type.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [name, kind, action] of [
    ['fold', 'message.fold', 'folding “The lamps are ready'],
    ['fold-again', 'message.fold', 'folding “The lamps are ready'],
    ['lost', 'message.fold', 'folding “The lamps are ready'],
    ['same', 'message.fold', 'folding “The lamps are ready'],
    ['archive', 'stack.aside', 'archiving'],
    ['notices', 'stack.batch', 'archiving notices'],
    ['folder', 'folder.create', 'creating the folder'],
    ['folder-unknown', 'folder.create', 'creating the folder'],
    ['refusal', 'folder.create', 'creating the folder'],
    ['read', 'topic.read_through', 'marking the topic read'],
    ['manual', 'topic.read_through', 'marking the topic read'],
    ['reader', 'message.mark', 'marking the message unread'],
    ['reply', 'message.send', 'sending your reply'],
  ]) {
    if (only && name !== only) continue;
    const topic = 'check-' + name;
    const folder = kind === 'folder.create' && (await control({ method: 'folder', kind: 'folder.create',
      args: { name: 'Field notes ' + name }, target: { workspace_id: 'w1' }, operation_id: topic + '-folder' })).result.folder;
    const [created] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop', participants: [agent] }] });
    const root = created.result.message_id;
    const posted = await control({ method: 'agent_message', sender: agent, topic_id: topic, join: true, read: true,
      source: 'topic', operation_id: topic + '-source', reply_to: root, reply_without_quote: 'Fixture observation.',
      body: 'The lamps are ready for the reading room.', addressees: [actor] });
    const id = posted.result.message_id;
    if (name === 'notices') for (const n of [1, 2]) {
      const notice = await control({ method: 'agent_message', operation_id: topic + '-notice-' + n, sender: agent,
        source: 'topic', topic_id: topic, body: 'Workshop notice ' + n, addressees: [actor],
        divergence_reason: 'An independent fixture notice.' });
      assert.equal(notice.status, 'committed');
    }
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
    await context.addInitScript(look => {
      localStorage.setItem('theseus-fold-on-swipe', 'on');
      localStorage.setItem('theseus-look', look);
    }, name === 'archive' || name === 'manual' ? 'paper' : 'black');
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const result = { name, writes: [], reads: 0, errors: [] };
    const manual = ['manual', 'reader', 'notices'].includes(name);
    results.push(result);
    const gate = Promise.withResolvers();
    const capture = key => page.screenshot({ path: join(out, name + '-' + key + '.png'), animations: 'disabled' });
    page.on('pageerror', error => result.errors.push(error.message));
    let armed = false;
    try {
      await page.route('**/api/command*', async route => {
        const command = route.request().postDataJSON();
        if (!armed || command.kind !== kind) return route.continue();
        result.writes.push(command);
        if (name === 'folder-unknown') {
          if (result.writes.length === 1) return route.fulfill(unconfirmed);
          const response = await route.fetch();
          result.first = await response.json();
          return route.fulfill({ response });
        }
        if (result.writes.length === 1) {
          if (name === 'refusal') {
            const removal = await control({ method: 'folder', kind: 'folder.delete', args: {},
              expected: { folder_revision: folder.revision }, target: { workspace_id: 'w1', folder_id: folder.id },
              operation_id: topic + '-delete' });
            assert.equal(removal.status, 'committed');
          }
          if (name === 'same') {
            const other = await control({ method: 'stack_act', kind: 'message.fold', message_id: id,
              sender: actor, operation_id: topic + '-other', args: { folded: true } });
            assert.equal(other.status, 'committed');
          }
          const first = await route.fetch();
          result.first = await first.json();
          return name === 'lost' ? route.abort() : route.fulfill(unconfirmed);
        }
        await gate.promise;
        return route.continue();
      });
      await page.route('**/api/view*', async route => {
        const read = route.request().postDataJSON();
        if (read.name === 'operation' && read.args.operation_id === result.writes[0]?.operation_id) {
          ++result.reads;
          await gate.promise;
          if (manual && result.reads <= 2) return route.fulfill(unconfirmed);
        }
        return route.continue();
      });
      const rail = kind === 'topic.read_through' || folder;
      await page.goto(origin + '/?topic=' + (rail ? 't1' : topic) + (name === 'reader' ? '&message=' + id : ''));
      await page.locator('body[data-ready=true]').waitFor();
      await page.evaluate(() => {
        window.rawErrors = [];
        const scan = text => { if (/REQUEST_UNCONFIRMED|reconcile its operation/i.test(text)) window.rawErrors.push(text); };
        new MutationObserver(rows => {
          for (const row of rows) {
            for (const node of row.addedNodes) scan(node.textContent);
            if (row.type === 'characterData') scan(row.target.textContent);
          }
        }).observe(document.body, { childList: true, characterData: true, subtree: true });
      });
      const section = page.locator('#messages .reply-stack[data-dossier="' + root + '"]');
      const card = section.locator('.message-card[data-id="' + id + '"]');
      if (name === 'notices') {
        const dock = page.locator('#things .things-sec[data-key=dossiers]');
        if (!await dock.evaluate(el => el.open)) await dock.locator('.things-disclosure').click();
        await dock.locator('button[data-open-notices]').click();
        armed = true;
        await page.locator('#messages .notices-page-heading').getByRole('button', { name: 'Archive', exact: true }).click();
      } else if (name === 'reader') {
        await page.locator('#reader[open] #reader-menu').click();
        const mark = page.locator('#reader .reader-palette [data-menu-key="Mark unread"]');
        await mark.waitFor();
        armed = true;
        await mark.click();
      } else if (rail) {
        const outcome = page.locator('#outline .ol-outcome[data-workspace-id=w1]');
        const disclosure = outcome.locator('.ol-disclosure').first();
        if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
        const row = folder ? outcome.locator('.ol-folder[data-folder-id="' + folder.id + '"] > .ol-folder-name') :
          outcome.locator('a[data-topic-id="' + topic + '"]');
        await row.click({ button: 'right' });
        armed = true;
        await page.getByRole('menuitem', { name: folder ? 'New folder inside' : 'Mark all read', exact: true }).click();
      } else if (name === 'archive') {
        const archive = section.locator(':scope > .stack-tools [data-tool=archive]');
        await archive.focus();
        armed = true;
        await archive.click();
      } else {
        const toggle = section.locator(':scope > .stack-toggle');
        if (await toggle.getAttribute('data-state') !== 'open') await toggle.click();
        const words = card.locator(':scope > .message-preview');
        await words.waitFor();
        if (name === 'reply') {
          await words.click();
          await page.locator('#reply-' + id + '-writing-body').fill('Thanks for testing the lights.');
          armed = true;
          await page.locator('#reply-' + id + '-send').click();
        } else {
          await words.hover({ position: { x: 34, y: 12 } });
          armed = true;
          await page.mouse.wheel(-100, 0);
        }
      }
      const host = name === 'reader' ? '#reader-updates' : '#page-notices';
      const notice = page.locator(host + ' > .notice:visible').filter({ hasText: action });
      const check = notice.getByRole('button', { name: 'Check again', exact: true });
      await check.waitFor();
      result.text = await notice.innerText();
      assert.match(result.text, /checking whether it saved/i);
      assert.ok(await notice.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
      await capture('checking');
      if (name === 'lost') await check.click();
      gate.resolve();
      if (manual || name === 'folder-unknown') {
        await notice.filter({ hasText: 'Check again to see whether it saved' }).waitFor();
        if (name === 'manual' && process.argv.includes('--wait-minute')) {
          const start = Date.now();
          await new Promise(resolve => setTimeout(resolve, 61000));
          result.waitedMs = Date.now() - start;
          assert.ok(result.waitedMs > 60000 && await check.isVisible());
          assert.equal(result.reads, 2);
          await capture('after-minute');
        }
        assert.equal(result.writes.length, 1);
        if (name === 'notices') assert.ok(await page.locator('.notices-page-heading')
          .getByRole('button', { name: 'Put away', exact: true }).isDisabled());
        await check.click();
      }
      if (name === 'refusal') {
        await notice.filter({ hasText: 'couldn’t finish' }).waitFor();
        assert.equal(await check.count(), 0);
        await page.locator('.ol-folder-check').waitFor({ state: 'hidden' });
        assert.doesNotMatch(await page.locator('body').innerText(), /Your folder change didn't confirm/);
      } else await notice.waitFor({ state: 'hidden' });
      assert.equal(result.first.status, ['refusal', 'same'].includes(name) ? 'rejected' : 'committed');
      if (kind === 'message.fold') await card.locator('.message-folded').waitFor();
      if (name === 'reply') await page.locator('#messages .message-card[data-id="' + result.first.result.message_id + '"]').waitFor();
      if (manual) assert.equal(result.reads, 3);
      if (name === 'notices') {
        await page.locator('.release-toast').filter({ hasText: 'Archived 2 notices' }).waitFor();
        assert.doesNotMatch(await page.locator('#app-status').innerText(), /was not confirmed/);
      }
      if (name === 'reader') {
        await page.locator('#mark-unread[aria-pressed=true]').waitFor({ state: 'attached' });
        assert.doesNotMatch(await page.locator('#reader').innerText(), /Press again to send the same request/);
      }
      assert.equal(result.writes.length, ['message.fold', 'stack.aside'].includes(kind) || name === 'folder-unknown' ? 2 : 1);
      for (const write of result.writes) assert.deepEqual(write, result.writes[0]);
      const receipt = await control({ method: 'agent_view', actor, name: 'operation',
        args: { operation_id: result.writes[0].operation_id } });
      assert.deepEqual(receipt, result.first);
      if (name === 'manual') {
        const later = await control({ method: 'agent_message', sender: agent, topic_id: topic, join: true, read: true,
          source: 'topic', operation_id: topic + '-later', reply_to: root, reply_without_quote: 'Fixture observation.',
          body: 'One more lamp arrived.', addressees: [actor] });
        const next = page.waitForRequest(request => request.url().includes('/api/command') &&
          request.postDataJSON().kind === kind);
        await page.locator('#outline a[data-topic-id="' + topic + '"]').click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Mark all read', exact: true }).click();
        const second = (await next).postDataJSON();
        assert.notEqual(second.operation_id, result.writes[0].operation_id);
        assert.equal(second.args.seq, later.result.seq);
      }
      assert.deepEqual(await page.evaluate(() => window.rawErrors), []);
      assert.deepEqual(result.errors, []);
      await capture(name === 'refusal' ? 'refused' : 'confirmed');
      console.log(name, 'passed');
    } catch (error) {
      result.failure = error.stack;
      result.notices = await page.locator('#page-notices').textContent();
      result.raw = await page.evaluate(() => window.rawErrors);
      await capture('failed');
      console.error(name, error.message);
    } finally {
      gate.resolve();
      await context.close();
    }
  }
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, version, results, ended, stderr: errors() }, null, 2));
}
assert.ok(results.length && results.every(result => !result.failure), 'inspect report.json');
