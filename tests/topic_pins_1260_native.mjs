import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, only] = process.argv.slice(2);
const { [engine]: launcher } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
await mkdir(out, { recursive: true });
const rows = [];
let browser;

try {
  assert.ok(loadavg()[0] < 12, 'Wait for the native browser load limit');
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) for (const look of ['bookends', 'paper']) {
    const label = [engine, width, look].join('-');
    if (only && label !== only) continue;
    const row = { label, errors: [] };
    rows.push(row);
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const phone = width === 390;
    let context, page;
    try {
      const facts = await control({ method: 'ready' });
      const { authority } = await control({ method: 'agent_view', actor: facts.actor, name: 'capabilities', args: {} });
      const post = async (id, body, parent) => {
        const receipt = await control({ method: 'agent_message', operation_id: id, sender: 'person', body,
          ...(parent ? { reply_to: parent } : { whole_topic: true }) });
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return receipt.result.message_id;
      };
      const roots = [];
      for (let n = 0; n < 6; n++) roots.push(await post('pins-root-' + n, 'Pins fixture dossier ' + n));
      const reply = await post('pins-reply', 'Original reply words', roots[5]);
      const child = await post('pins-child', 'Nested reply words', reply);
      const long = 'Really long dossier name '.repeat(2) + '1967801234';
      const name = await control({ method: 'stack_act', operation_id: 'pins-name', sender: facts.actor,
        kind: 'stack.name', message_id: roots[5], args: { name: long } });
      assert.equal(name.status, 'committed');
      context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
        colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
      await context.addInitScript(look => {
        localStorage.setItem('theseus-look', look === 'paper' ? 'paper' : '');
        window.pinReadChecks = [];
        const fetchRead = window.fetch;
        window.fetch = function(url, options) {
          if (String(url).endsWith('/api/view')) {
            try {
              const { name, args } = JSON.parse(options?.body);
              window.pinReadChecks.push({ name, args, ready: document.body.dataset.ready === 'true' });
            } catch {}
          }
          return fetchRead.apply(this, arguments);
        };
      }, look);
      page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror', error => row.errors.push(error.message));
      const target = facts.origin + '/?topic=t1';
      const strip = page.locator('#topic-pins');
      const rowsShowing = strip.locator('.topic-pin:visible');
      const title = text => strip.getByRole('button', { name: text });
      const wantRows = count => page.waitForFunction(count =>
        document.querySelectorAll('#topic-pins:not([hidden]) .topic-pin:not([hidden])').length === count, count);
      const opened = () => page.waitForFunction(() => window.pinReadChecks.some(call => call.name === 'topic_pins'));
      await page.goto(target);
      await opened();
      assert.equal(await strip.isVisible(), false, 'an empty strip takes no space');
      row.emptyReads = await page.evaluate(() => window.pinReadChecks.filter(call => !call.ready));
      assert.equal(row.emptyReads.some(call => call.name === 'topic_pins'), false);

      const menuButton = page.locator(`#messages .reply-stack[data-dossier="${roots[5]}"]`)
        .getByRole('button', { name: 'More for this dossier', exact: true });
      if (!phone) await menuButton.locator('..').hover();
      await (phone ? menuButton.tap() : menuButton.click());
      const menu = page.getByRole('menu', { name: 'This message' });
      await menu.getByRole('menuitem', { name: 'Whole dossier', exact: true }).click();
      await wantRows(1);
      await title(new RegExp(long)).click();
      await strip.getByText('Nested reply words', { exact: true }).waitFor();
      await title(new RegExp(long)).click();
      await strip.getByText('Nested reply words', { exact: true }).waitFor({ state: 'detached' });

      const { authority_id, authority_epoch } = authority;
      const command = async (kind, target, args, expected = {}) => {
        const reply = await page.request.post(facts.origin + '/api/command', {
          headers: { Authorization: 'Bearer ' + facts.token, Origin: facts.origin },
          data: { v: 1, operation_id: kind + '-' + Math.random(), instance_id: facts.instance_id, kind, target, args,
                  expected: { authority: { authority_id, authority_epoch }, ...expected } },
        });
        const result = await reply.json();
        assert.equal(result.status, 'committed', JSON.stringify(result));
        return result;
      };
      const set = (id, kind) => command('topic_pin.set', { topic_id: 't1', message_id: id }, { kind, pinned: true });

      const cover = await control({ method: 'stack_act', operation_id: 'pins-cover', sender: facts.actor,
        kind: 'stack.cover', message_id: roots[5], args: { nature: 'Question', stands: 'The current pin cover.' } });
      assert.equal(cover.status, 'committed');
      await set(roots[5], 'cover');
      await set(reply, 'message');
      await page.reload();
      await wantRows(3);
      await title(new RegExp(long + '.*Cover card', 'i')).click();
      await strip.getByText('The current pin cover.', { exact: true }).waitFor();
      await title(new RegExp(long + '.*Cover card', 'i')).click();
      await title(/Original reply words/).click();
      await strip.getByText('Nested reply words', { exact: true }).waitFor();
      await title(/Original reply words/).click();
      for (const root of roots.slice(0, 4)) await set(root, 'dossier');
      await page.reload();
      await wantRows(5);
      row.sevenReads = await page.evaluate(() => window.pinReadChecks.filter(call => !call.ready));
      assert.equal(row.sevenReads.some(call => call.name === 'topic_pins'), false);
      assert.equal(row.sevenReads.some(call => call.name === 'topic_messages' && call.args.dossier_branch), false);
      assert.equal(await rowsShowing.count(), 5);
      assert.equal(await strip.locator('[title]').count(), 0);
      await strip.getByRole('button', { name: '+2 more', exact: true }).click();
      await wantRows(7);
      const size = await rowsShowing.first().boundingBox();
      if (phone) assert.ok(size.height >= 44);
      await page.screenshot({ path: out + '/' + label + '.png' });

      const edited = await command('message.edit', { message_id: reply }, { body: 'Updated reply words' }, { message_revision: 1 });
      assert.equal(edited.result.message_revision ?? edited.result.revision, 2);
      await page.reload();
      await title(/Updated reply words/).waitFor();
      await command('message.retract', { message_id: child }, {});
      await page.reload();
      await title(/Updated reply words/).click();
      await strip.getByText('Retracted message', { exact: true }).waitFor();

      await title(/Updated reply words/).focus();
      await page.keyboard.press('Delete');
      await title(/Updated reply words/).waitFor({ state: 'detached' });
      const pins = await control({ method: 'agent_view', actor: facts.actor, name: 'topic_pins', args: { topic_id: 't1' } });
      assert.equal(pins.pins.length, 6);
      const preferences = await control({ method: 'agent_view', actor: facts.actor, name: 'capabilities', args: {} });
      await command('dossier_order.set', {}, { enabled: true }, { order_revision: preferences.steady_dossier_order.revision });
      await page.reload();
      await page.locator('#messages[data-single-dossier-view]').waitFor();
      const chosen = roots[5];
      await title(new RegExp(long + '.*Dossier', 'i')).click();
      await page.locator(`#messages .reply-stack[data-dossier="${chosen}"]:visible`).waitFor();
      assert.equal(await strip.isVisible(), true, 'Pins stay above the centered dossier');
      row.oneDossier = true;
      assert.deepEqual(row.errors, []);
      row.passed = true;
    } catch (error) {
      row.failure = error.stack;
      if (page) await page.screenshot({ path: out + '/' + label + '-failure.png' }).catch(() => {});
      throw error;
    } finally {
      await context?.close();
      fixture.stdin.end();
      row.fixtureExit = await exit;
      assert.deepEqual(row.fixtureExit, { code: 0, signal: null });
      assert.equal(errors(), '');
    }
  }
} finally {
  await browser?.close();
  await writeFile(out + '/results.json', JSON.stringify({ head, rows, browserClosed: browser ? !browser.isConnected() : null }, null, 2));
}
