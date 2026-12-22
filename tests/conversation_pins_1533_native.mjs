// Run in the checkout under test with OUT chromium|webkit [--before] [WIDTH-LOOK].
// Use the explicit Conversation route so that bare outcome links are independent.
import { openPinMenu } from './pin_action_controls.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const before = flags.includes('--before'), only = flags.find(flag => !flag.startsWith('--'));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css']);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});

async function check(width, look) {
  const phone = width === 390;
  const label = [engine, width, look].join('-');
  const row = { label, before, version: browser.version(), writes: [], errors: [] };
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
    isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  let page;
  context.setDefaultTimeout(8500);
  context.on('weberror', event => row.errors.push(event.error().message));
  const snap = name => page.screenshot({ path: join(out, label + '-' + name + '.png'), animations: 'disabled' });
  const press = target => phone ? target.tap() : target.click();
  try {
    const { origin, token, instance_id, agent } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const { conversation: { topic_id } } = await api.view('conversation', { workspace_id: 'w1' });
    const item_id = 'field-notes';
    // A quiet topic can have an empty summary even if its mount ran.
    // Check the request as well as the rendered card, using a topic with a headline.
    row.summaries = [];
    context.on('request', request => {
      if (request.url() !== origin + '/api/view' || request.method() !== 'POST') return;
      const { name, args } = request.postDataJSON();
      if (name === 'topic_pulse') row.summaries.push(args.topic_id);
    });
    const root = committed(await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
      topic_id, sender: 'person', source: 'topic', body: 'Where should we meet for the coastal walk?',
      attachments: [{ name: 'Coast trail.png', png: [150, 105] }] })).message_id;
    const source = await api.view('source', { source_ref: { kind: 'message', id: root } });
    const attachment_id = source.attachments[0].id;
    committed(await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'memory.create',
      target: { item_id, owner_scope: { kind: 'topic', id: topic_id } },
      expected: { item_revision: 0, authority: { authority_id, authority_epoch } },
      args: { title: 'Field notes', body: 'Look for herons near the bridge.', attachments: [], references: [] } }));
    // Reopen in a fresh tab. No in-memory pin state can survive the visit.
    const visit = async (path = '/?conversation=w1') => {
      if (page) await page.close();
      page = await context.newPage();
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + path);
      await page.locator('body[data-ready=true][data-outcome-conversation]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    await visit();
    const card = page.locator('#messages .message-card[data-id="' + root + '"]:visible');
    const bar = page.locator('.message-bar:visible'), menu = page.locator('.message-menu-list:visible');
    const strip = () => page.locator('#topic-pins');
    const pin = kind => strip().locator('.topic-pin[data-kind=' + kind + ']');
    const panel = pin('message').locator('.topic-pin-panel');
    const show = async action => {
      const folded = card.locator('.message-folded:visible');
      if (await folded.count()) await press(folded);
      const author = card.locator('.message-author');
      await author.scrollIntoViewIfNeeded();
      if (!phone) await author.hover();
      else if (!await card.evaluate(el => el.classList.contains('lit')) || !await bar.count()) await author.tap();
      await press(bar.locator('[data-act=' + action + ']'));
      await menu.waitFor();
    };
    const change = async (kind, pinned, button) => {
      const [res] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON()?.kind === 'topic_pin.set'),
        press(button),
      ]);
      const request = res.request().postDataJSON();
      assert.equal(committed(await res.json()).changed, true);
      assert.deepEqual(request.args, { kind, pinned });
      assert.deepEqual(request.target, kind === 'page' ? { topic_id, item_id } :
        { topic_id, message_id: root, ...(kind === 'picture' ? { attachment_id } : {}) });
      await pin(kind).waitFor({ state: pinned ? 'attached' : 'detached' });
      const { pins } = await api.view('topic_pins', { topic_id });
      assert.equal(pins.some(p => p.kind === kind), pinned);
      assert.equal(await strip().locator('.topic-pin-open').count(), pins.length);
      row.writes.push({ kind, pinned, count: pins.length });
    };
    row.build = await verifyPencilBuild(page, build);
    await card.waitFor();
    await show('more');
    row.menu = await menu.locator('[data-menu-key^=pin-]').evaluateAll(items =>
      items.map(item => item.getAttribute('aria-label') || item.textContent));
    assert.deepEqual(row.menu, before ? [] : ['Whole dossier', 'Cover card', 'This card']);
    assert.equal(await page.locator('#feed-wheelhouse .wh-topic').count(), 0);
    assert.equal(await strip().isVisible(), false);
    await snap('menu');
    if (!before) {
      const cardPin = menu.locator('[data-menu-key=pin-message]');
      await change('message', true, cardPin);
      await show('more');
      await change('message', false, cardPin);
      await show('more');
      await change('message', true, cardPin);
      for (let round = 0; round < 2; ++round) {
        await press(pin('message').locator('.topic-pin-open'));
        await panel.locator('[data-pin-message]').waitFor();
        assert.match(await panel.innerText(), /coastal walk/);
        if (!round) {
          await snap('open');
          await press(panel.locator('.topic-pin-fold'));
          await panel.waitFor({ state: 'hidden' });
        }
      }
      await openPinMenu(panel, press);
      await change('message', false, page.getByRole('menuitem', { name: 'Unpin', exact: true }));
      await strip().waitFor({ state: 'hidden' });
      for (const kind of ['dossier', 'cover']) {
        await show('pin');
        await change(kind, true, menu.locator('[data-menu-key=pin-' + kind + ']'));
      }
      const image = card.locator('.card-image img').first();
      await image.scrollIntoViewIfNeeded();
      if (phone) {
        const box = await image.boundingBox();
        const touch = { pointerId: 3, isPrimary: true, pointerType: 'touch', button: 0,
          clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
        await image.dispatchEvent('pointerdown', { ...touch, buttons: 1 });
        await page.getByRole('menu').waitFor();
        await image.dispatchEvent('pointerup', touch);
      } else await image.click({ button: 'right' });
      const pinAction = () => page.getByRole('menuitem', { name: 'Pin to top', exact: true });
      await change('picture', true, pinAction());
      await visit('/?topic=' + topic_id + '&page=' + item_id);
      const sheet = page.locator('.notebook-sheet');
      await press(sheet.locator('.notebook-menu'));
      await change('page', true, pinAction());
      await press(sheet.locator('.notebook-sheet-close'));
      await visit();
      await pin('page').waitFor();
      assert.deepEqual(await strip().locator('.topic-pin').evaluateAll(rows => rows.map(r => r.dataset.kind)),
        ['dossier', 'cover', 'picture', 'page']);
      assert.equal(await page.locator('#feed-wheelhouse .wh-topic').count(), 0);
      await snap('persisted');
      for (const kind of ['page', 'picture', 'cover', 'dossier']) {
        await press(pin(kind).locator('.topic-pin-open'));
        await openPinMenu(pin(kind), press);
        await change(kind, false, page.getByRole('menuitem', { name: 'Unpin', exact: true }));
      }
      await strip().waitFor({ state: 'hidden' });
      await snap('unpin');
    }
    assert.deepEqual(row.summaries, []);
    await page.close();
    await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
    const [topic] = await control({ method: 'navigation_topics',
      topics: [{ id: 'nearby', title: 'Harbor', participants: [agent] }] });
    committed(topic);
    const headline = 'The west trail is open.';
    committed(await control({ method: 'agent_pulse', topic_id: 'nearby', sender: agent, revision: 0,
      operation_id: crypto.randomUUID(), args: { headline } }));
    page = await context.newPage();
    await page.goto(origin + '/?topic=nearby');
    await page.locator('#feed-wheelhouse .wh-topic').getByText(headline).waitFor();
    assert.ok(row.summaries.includes('nearby'));
    assert.deepEqual(row.errors, []);
    console.log(label, row.writes.length, 'confirmed changes');
  } catch (error) {
    if (page && !page.isClosed()) await snap('failure');
    console.error(label, row.errors, row.writes);
    throw error;
  } finally {
    await writeFile(join(out, label + '.json'), JSON.stringify(row, null, 2));
    await context.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}

try {
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    if (!only || only === width + '-' + look) await check(width, look);
  }
} finally {
  await browser.close();
}
