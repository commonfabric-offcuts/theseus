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
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css', 'cover-refresh.mjs']);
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
    for (const [kind, message_id] of [['cover', root], ['message', child], ['dossier', root]]) {
      await send('topic_pin.set', { topic_id, message_id }, { kind, pinned: true });
    }
    const press = node => phone ? node.tap() : node.click();
    page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => report.errors.push(String(e)));
    page.on('request', req => {
      if (!req.url().endsWith('/api/command')) return;
      const { kind, args, target } = req.postDataJSON();
      if (['stack.aside', 'topic_pin.set', 'stack.cover_refresh'].includes(kind)) report.commands.push({ kind, args, target });
    });
    await page.addInitScript(value => {
      localStorage.setItem('theseus-look', value);
      window.copies = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async link => window.copies.push(link) } });
    }, look);
    await page.goto(origin + '/?topic=t1&message=' + bare + '&land=dossier');
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#topic-pins .topic-pin-open').nth(2).waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => window.scrollTo(0, 0)));
    await page.waitForLoadState('networkidle');
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.served = await verifyPencilBuild(page, build);
    const menu = page.getByRole('menu', { name: 'Pin actions' });
    const checkMenu = async (panel, labels, name) => {
      await openPinMenu(panel, press);
      await menu.waitFor();
      const rows = await menu.getByRole('menuitem').evaluateAll(nodes => nodes.map(btn => btn.firstChild.textContent.trim()));
      report.offers.push({ name, rows });
      if (!before) assert.deepEqual(rows, labels);
      await shot(name);
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
    };
    const command = async (kind, node) => {
      const [response] = await Promise.all([page.waitForResponse(res => res.url().endsWith('/api/command') &&
        res.request().postDataJSON().kind === kind), press(node)]);
      assert.equal(response.request().postDataJSON().target.message_id, root);
      await commit(response.json());
    };
    for (const kind of ['cover', 'message', 'dossier']) {
      report.phase = kind;
      const row = page.locator('#topic-pins .topic-pin[data-kind=' + kind + ']');
      const panel = row.locator('.topic-pin-panel'), head = panel.locator('.topic-pin-head');
      await press(row.locator('.topic-pin-open'));
      await panel.locator(kind === 'cover' ? '.dossier-cover' : '[data-pin-message]').first().waitFor();
      const full = [kind === 'message' ? 'Open message' : 'Open dossier', 'Open in window',
        ...(kind !== 'dossier' ? ['Ask for update'] : []), ...(kind !== 'message' ? ['Mark done'] : []), 'Copy link', 'Unpin'];
      const compact = [full[0], 'Pin actions', 'Fold'];
      const inspect = async (name, small, touch = phone) => {
        report.phase = name;
        await page.mouse.move(1, 1);
        const state = await head.evaluate(node => ({
          panelWidth: node.parentElement.getBoundingClientRect().width,
          overflow: node.scrollWidth - node.clientWidth,
          buttons: [...node.querySelectorAll('button')].filter(button => button.getClientRects().length)
            .map(button => ({ label: button.getAttribute('aria-label'), title: button.title,
              width: button.offsetWidth, height: button.offsetHeight })),
        }));
        report.offers.push({ name, ...state });
        if (!before) {
          assert.deepEqual(state.buttons.map(b => b.label), small ? compact : [...full, 'Fold'], JSON.stringify(state));
          assert.ok(state.overflow <= 1);
          for (const button of state.buttons) {
            assert.equal(button.title, button.label === 'Mark done' ? 'Mark done (⇧⌘→)' : button.label);
            assert.deepEqual([button.width, button.height], touch ? [44, 44] : [28, 28]);
          }
        }
        await shot(name);
      };
      await inspect(kind, phone);
      await checkMenu(panel, phone ? full.slice(1) : full, kind + '-menu');
      if (!phone && kind !== 'dossier') {
        for (const size of [479, 480]) {
          await panel.evaluate((node, px) => node.style.flex = '0 0 ' + px + 'px', size);
          await inspect(kind + '-' + size, size < 480);
          assert.equal(Math.round(report.offers.at(-1).panelWidth), size);
          if (size === 479) await checkMenu(panel, full.slice(1), kind + '-narrow-menu');
        }
        await panel.evaluate(node => node.style.removeProperty('flex'));
      }
      if (!before && kind === 'cover') {
        const action = async key => {
          const direct = head.locator('[data-pin-action=' + key + ']');
          if (await direct.isVisible()) return direct;
          await openPinMenu(panel, press);
          return menu.locator('[data-menu-key=' + key + ']');
        };
        for (let pass = 1; pass <= 2; pass++) {
          report.phase = 'copy-' + pass;
          await press(await action('copy'));
          await page.waitForFunction(count => window.copies.length === count, pass);
          assert.ok((await page.evaluate(() => window.copies.at(-1))).includes(root));
          report.phase = 'done-' + pass;
          await command('stack.aside', await action('mark-done'));
          const notice = page.locator('.kept-dossier-toast').filter({ hasText: 'Marked done' });
          await command('stack.aside', notice.getByRole('button', { name: 'Undo' }));
          await notice.waitFor({ state: 'hidden' });
        }
        report.phase = 'refresh';
        await command('stack.cover_refresh', await action('update'));
        const asked = head.locator('[data-pin-action=update][aria-disabled=true][title="Update asked"]');
        await asked.waitFor({ state: 'attached' });
        assert.equal(await asked.evaluate(button => getComputedStyle(button).opacity), '0.4');
        await shot('asked');
        await openPinMenu(panel, press);
        const muted = menu.locator('[data-menu-key=update]');
        await muted.waitFor();
        assert.equal(await muted.getAttribute('aria-disabled'), 'true');
        await muted.press('Enter');
        assert.ok(await menu.isVisible());
        await page.keyboard.press('Escape');
        assert.equal(report.commands.filter(c => c.kind === 'stack.cover_refresh').length, 1);
        assert.deepEqual(report.commands.filter(c => c.kind === 'stack.aside').map(c => Boolean(c.args.undo_done)),
          [false, true, false, true]);
        assert.ok(!report.commands.some(c => c.kind === 'topic_pin.set'));
      }
      if (kind === 'dossier' && !phone) {
        // Isolate the viewport cutoff from the panel's own width.
        await panel.evaluate(node => { node.style.width = '520px'; node.style.flex = '0 0 520px'; });
        for (const viewport of [760, 761]) {
          await page.setViewportSize({ width: viewport, height: 960 });
          await inspect('viewport-' + viewport, viewport === 760, viewport === 760);
          assert.equal(Math.round(report.offers.at(-1).panelWidth), 520);
        }
        await page.setViewportSize({ width, height: 1000 });
      }
      await press(head.locator('.topic-pin-fold'));
      await row.locator('.topic-pin-open').waitFor();
    }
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
