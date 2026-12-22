// Run this driver from both checkouts with --before on the control.
import { openPinMenu } from './pin_action_controls.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, only = '.'] = process.argv.slice(2).filter(arg => arg !== '--before');
const before = process.argv.includes('--before');
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-palette.mjs', 'topic-pins.mjs', 'stack-feed.mjs', 'message-windows.mjs']);
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
await mkdir(out, { recursive: true });

async function check(label, width, look) {
  const phone = width === 390;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 1000 },
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const report = { label, before, version: browser.version(), offers: [], commands: [], errors: [] };
  let page;
  const file = suffix => join(out, label + '-' + suffix);
  const shot = name => page.screenshot({ path: file(name + '.png'), animations: 'disabled' });
  try {
    const { origin, token, instance_id, agent, actor } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch }, steady_dossier_order: order } = await api.bootstrap();
    const commit = async promise => {
      const receipt = await promise;
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const send = (kind, target, args, expected = {}) => commit(api.command({ v: 1, instance_id,
      operation_id: crypto.randomUUID(), kind, target, args, expected: { ...expected, authority: { authority_id, authority_epoch } } }));
    const topic_id = 't1';
    const post = (sender, body, extra) => commit(control({ method: 'agent_message', operation_id: crypto.randomUUID(),
      topic_id, source: 'topic', sender, body, ...extra }));
    if (!order.enabled) await send('dossier_order.set', {}, { enabled: true }, { order_revision: order.revision });
    const { message_id: root } = await post(actor, 'Walk along the shore', { divergence_reason: 'Trail fixture.' });
    const { message_id: child } = await post(agent, 'The west gate opens at nine.',
      { reply_to: root, reply_without_quote: 'Trail conditions.', join: true });
    await commit(control({ method: 'stack_act', kind: 'stack.birth', operation_id: crypto.randomUUID(), sender: agent,
      message_id: root, args: { nature: 'Build', reply_id: child, stands: 'The trail is clear.', done_when: 'The trail is open.' } }));
    const { message_id: bare } = await post(actor, 'Check the tide tables', { divergence_reason: 'Separate trail fixture.' });
    for (const kind of ['dossier', 'cover']) await send('topic_pin.set', { topic_id, message_id: root }, { kind, pinned: true });
    const position = async id => (await api.view('stack_positions', { topic_id, message_ids: [id] })).items[0].stack_position;
    const pins = async () => (await api.view('topic_pins', { topic_id })).pins.map(({ kind, id }) => [kind, id]);
    const pinned = await pins();
    assert.equal(pinned.length, 2);
    const press = node => phone ? node.tap() : node.click();
    const ready = async id => {
      await page?.close();
      page = await context.newPage();
      page.setDefaultTimeout(12000);
      page.on('pageerror', e => report.errors.push(String(e)));
      page.on('request', req => {
        if (!req.url().endsWith('/api/command')) return;
        const { kind, args, target } = req.postDataJSON();
        if (['stack.aside', 'topic_pin.set'].includes(kind)) report.commands.push({ kind, args, target });
      });
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?topic=t1&message=' + id + '&land=dossier');
      await page.locator('body[data-ready=true]').waitFor();
      await page.locator('#messages .reply-stack[data-dossier="' + id + '"]:visible').first().waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      report.served = await verifyPencilBuild(page, build);
      // The pin rail arrives after first paint and moves the card under the pointer.
      await page.locator('#topic-pins .topic-pin-open').nth(1).waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.waitForTimeout(650);
      await page.evaluate(() => window.scrollTo(0, 0));
    };
    const right = async node => {
      await node.hover();
      await node.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      // Use the trailing space. WebKit selects a word under a secondary
      // click on text, which intentionally leaves the native selection menu.
      const position = await node.evaluate(el => ({
        x: el.classList.contains('message-window-header') ? el.clientWidth * 0.64 : el.clientWidth - 5,
        y: el.clientHeight / 2,
      }));
      await node.click({ button: 'right', position });
    };
    const openPin = async kind => {
      const row = page.locator('#topic-pins .topic-pin[data-kind=' + kind + ']');
      const panel = row.locator('.topic-pin-panel');
      if (!await panel.isVisible()) await press(row.locator('.topic-pin-open'));
      await panel.locator(kind === 'cover' ? '.dossier-cover' : '[data-pin-message]').first().waitFor();
      return panel;
    };
    const run = async (name, id, open) => {
      report.phase = name;
      const previous = await position(id);
      const other = id === root ? bare : root;
      const previousOther = await position(other);
      await open();
      const menu = page.locator('.message-menu-list:visible');
      await menu.waitFor();
      const rows = await menu.getByRole('menuitem').evaluateAll(nodes => nodes.map(node =>
        node.dataset.menuKey ?? node.getAttribute('aria-label') ?? node.textContent.trim()));
      const done = menu.locator('[data-menu-key=mark-done]');
      report.offers.push({ name, rows });
      await shot(name);
      const card = ['bare', 'reply', 'window-card'].includes(name);
      if (card) {
        assert.ok(rows.includes('reply') && rows.includes('keep-dossier'), rows.join(' | '));
        assert.ok(rows.includes('pin-message') && rows.includes('File to wiki…'), rows.join(' | '));
      }
      if (before) {
        assert.equal(await done.count(), 0);
        await page.keyboard.press('Escape');
        return;
      }
      assert.equal(await done.count(), 1, rows.join(' | '));
      if (card) assert.equal(rows.indexOf('mark-done'), rows.indexOf('keep-dossier') + 1);
      if (name === 'cover') assert.equal(rows.at(-4), 'update');
      if (name === 'cover' || name === 'dossier') assert.deepEqual(rows.slice(-3), ['mark-done', 'copy', 'unpin']);
      assert.match(await done.innerText(), /Mark done/);
      assert.equal(await done.locator('.menu-keys').innerText(), '⇧⌘→');
      const act = async (node, undo) => {
        const [response] = await Promise.all([page.waitForResponse(res => res.url().endsWith('/api/command') &&
          res.request().postDataJSON().kind === 'stack.aside'), press(node)]);
        const request = response.request().postDataJSON();
        assert.equal(request.target.message_id, id);
        assert.ok(undo ? request.args.undo_done : request.args.done === true);
        await commit(response.json());
      };
      await act(done, false);
      const notice = page.locator('.kept-dossier-toast').filter({ hasText: 'Marked done' });
      await notice.waitFor();
      assert.equal((await position(id)).aside_done.manual, true);
      assert.deepEqual(await pins(), pinned);
      await act(notice.getByRole('button', { name: 'Undo' }), true);
      const restored = await position(id);
      assert.equal(restored.through, previous.through);
      assert.equal(restored.order_key, previous.order_key);
      assert.ok(!restored.aside_done);
      assert.deepEqual(await pins(), pinned);
      assert.equal((await position(other)).aside_revision, previousOther.aside_revision);
      console.log(label, name, 'restored');
    };
    const body = (host, id, words) => page.locator(host + ' .message-card[data-id="' + id + '"]:visible').getByText(words, { exact: true }).first();
    for (let i = 0; i < (before ? 1 : 2); i++) {
      if (!phone) {
        await ready(bare);
        await run('bare', bare, () => right(body('#messages', bare, 'Check the tide tables')));
        await ready(root);
        await run('reply', root, () => right(body('#messages', child, 'The west gate opens at nine.')));
      }
      for (const kind of ['dossier', 'cover']) {
        await ready(bare);
        await run(kind, root, async () => {
          const panel = await openPin(kind);
          if (phone || before || i === 0) await openPinMenu(panel, press);
          else await right(panel.locator('.topic-pin-heading'));
        });
        await press(page.locator('.topic-pin-panel:visible .topic-pin-fold').first());
      }
      if (!phone) {
        for (const name of ['window-card', 'window-header']) {
          await ready(root);
          const reply = page.locator('#messages .message-card[data-id="' + child + '"]:visible');
          await reply.locator(':scope > .message-author').hover();
          await press(reply.getByRole('button', { name: 'Pop out message', exact: true }));
          const floating = page.locator('.message-window:visible').first();
          await floating.waitFor();
          if (name === 'window-header' && before) {
            await right(floating.locator('.message-window-header:visible').first());
            assert.equal(await page.locator('.message-menu-list:visible [data-menu-key=mark-done]').count(), 0);
            await shot(name);
            await page.keyboard.press('Escape');
          } else await run(name, root, () => right(name === 'window-card'
            ? body('.message-window', child, 'The west gate opens at nine.')
            : floating.locator('.message-window-header:visible').first()));
          if (await floating.isVisible()) await press(floating.locator('.message-window-close'));
        }
      }
    }
    assert.equal(report.commands.length, before ? 0 : report.offers.length * 2);
    assert.deepEqual(report.errors, []);
    report.passed = true;
  } catch (error) {
    report.failure = String(error);
    if (page && !page.isClosed()) await shot('failure').catch(() => {});
    console.error(label, report.phase);
    throw error;
  } finally {
    await writeFile(file('result.json'), JSON.stringify(report, null, 2));
    await context.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const label = [engine, width, look].join('-');
    if (new RegExp(only).test(label)) await check(label, width, look);
  }
} finally { await browser.close(); }
