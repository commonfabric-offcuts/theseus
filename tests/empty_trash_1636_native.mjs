// Run from either checkout with OUT chromium|webkit [--before|--race] [WIDTH-LOOK].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, ...flags] = process.argv.slice(2);
const race = flags.includes('--race');
const before = flags.includes('--before'), only = flags.find(flag => !flag.startsWith('--'));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['archive-shelf.mjs', 'archive-controls.mjs', 'archive-trash.mjs', 'stack-feed.mjs', 'open-dossiers.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const report = { engine, before, cases: [] };
let browser, serial = 0;

async function check({ origin, actor }, width, look, focus) {
  const label = [engine, width, look].join('-'), topic_id = 'bay-' + width + '-' + look + '-' + focus;
  const [seed] = await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Coastal survey' }] });
  assert.equal(seed.status, 'committed');
  const command = async request => {
    const receipt = await control({ sender: actor, topic_id, operation_id: 'coast-' + ++serial, ...request });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = body => command({ method: 'agent_message', source: 'topic', read: true, body,
    divergence_reason: 'A separate site survey.' });
  for (const state of focus === 'done' ? ['done', 'archive'] : focus === 'archive' ? ['archive'] : []) {
    const { message_id, seq } = await post(state === 'done' ? 'Bridge inspection' : 'Tide tables');
    await command({ method: 'stack_act', kind: 'stack.aside', message_id, args: { through: seq, ...(state === 'done' && { done: true }) } });
  }
  const { message_id } = await post('Dune restoration');
  await command({ method: 'agent_message', source: 'topic', read: true, body: 'The west path has reopened.',
    reply_to: message_id, reply_without_quote: 'Survey update in the same dossier.' });
  const phone = width === 390;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 }, hasTouch: phone, isMobile: phone,
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  await context.addInitScript(mode => localStorage.setItem('theseus-look', mode), look);
  const page = await context.newPage();
  const row = { label, focus, phase: 'open', reads: [], errors: [], writes: [], held: [] };
  report.cases.push(row);
  page.setDefaultTimeout(7500);
  page.on('pageerror', error => row.errors.push(error.message));
  const press = locator => phone ? locator.tap() : locator.click();
  const rail = page.locator('#things'), shelf = rail.locator('.archive-shelf'), trash = shelf.locator('.shelf-trash-toggle');
  const count = trash.locator('.ol-footer-count'), panel = shelf.locator('.archive-trash');
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const openRail = async () => {
    if (phone && !await rail.isVisible()) await press(page.locator('#things-open'));
    await rail.locator('.dock-heading').waitFor();
    await frames();
  };
  // Exercise the actual acts refresh before and after delivery of a committed
  // restore. With two rows the fold must stay open on the remaining dossier.
  if (race) {
    const two = focus.startsWith('two'), countsFirst = focus.endsWith('counts');
    let remaining;
    if (two) {
      remaining = (await post('Marsh baseline')).message_id;
      await command({ method: 'stack_act', kind: 'stack.trash', message_id: remaining, args: { trashed: true } });
    }
    await command({ method: 'stack_act', kind: 'stack.trash', message_id, args: { trashed: true } });
    await post('Active survey');
    let resume;
    const held = new Promise(resolve => { resume = resolve; });
    const isTrash = request => new URL(request.url()).pathname === '/api/command' &&
      request.postDataJSON()?.kind === 'stack.trash';
    try {
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      report.served ??= await verifyPencilBuild(page, build);
      await openRail();
      await trash.waitFor();
      await press(trash);
      const action = panel.locator('li[data-id="' + message_id + '"] .archive-trash-action');
      const other = panel.locator('li[data-id="' + remaining + '"]');
      await action.waitFor();
      if (two) await other.waitFor();
      assert.equal(await count.textContent(), two ? '2' : '1');
      if (countsFirst) {
        await page.route('**/api/command', async route => {
          if (!isTrash(route.request())) return route.continue();
          const response = await route.fetch();
          await held;
          await route.fulfill({ response });
        });
      } else {
        await page.route('**/api/view', async route => {
          const name = route.request().postDataJSON()?.name;
          if (['topic_dossiers', 'topic_dossier_counts', 'topic_open_dossiers'].includes(name)) await held;
          await route.continue();
        });
      }
      const ack = page.waitForResponse(response => isTrash(response.request()));
      await press(action);
      await press(page.getByRole('menuitem', { name: 'Move out of trash', exact: true }));
      const restored = async () => {
        if (two) {
          await count.filter({ hasText: /^1$/ }).waitFor();
          assert.equal(await trash.getAttribute('aria-expanded'), 'true');
          await other.waitFor();
        } else {
          await trash.waitFor({ state: 'hidden' });
          assert.equal(await shelf.isVisible(), false);
          assert.equal(await page.evaluate(() => sessionStorage.getItem('theseus-shelf-trash')), 'closed');
          const active = await page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.textContent);
          assert.match(active, /Dossiers/i);
        }
        assert.equal(await trash.getAttribute('aria-expanded'), String(two));
      };
      if (!countsFirst) await ack;
      await restored();
      resume();
      const receipt = await (await ack).json();
      assert.equal(receipt.status, 'committed');
      assert.equal(receipt.result.trashed, false);
      const undo = page.locator('.kept-dossier-toast:visible').getByRole('button', { name: 'Undo', exact: true }).last();
      await undo.waitFor();
      await action.waitFor({ state: 'hidden' });
      await rail.locator('button[data-open-dossier="' + message_id + '"]').waitFor();
      await restored();
      const reverted = page.waitForResponse(response => isTrash(response.request()));
      await press(undo);
      assert.equal((await (await reverted).json()).result.trashed, true);
      await count.filter({ hasText: two ? /^2$/ : /^1$/ }).waitFor();
      assert.equal(await trash.getAttribute('aria-expanded'), String(two));
      assert.deepEqual(row.errors, []);
      row.phase = 'passed';
      console.log(label, focus, row.phase);
    } finally { resume(); await context.close(); }
    return;
  }
  const shot = async stage => {
    if (focus !== 'heading') return;
    await frames();
    await page.screenshot({ path: join(out, label + '-' + stage + '.png'), animations: 'disabled' });
  };
  let release, held;
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/command' && request.postDataJSON()?.kind === 'stack.trash') {
      held = new Promise(resolve => { release = resolve; });
    }
  });
  await page.route('**/api/view', async route => {
    const name = route.request().postDataJSON()?.name;
    if (name === 'dossier_trash') row.reads.push(name);
    if (held && ['topic_dossiers', 'topic_dossier_counts', 'topic_open_dossiers'].includes(name)) {
      row.held.push([row.phase, name]);
      await held;
    }
    await route.continue();
  });
  const move = async (action, trashed) => {
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON()?.kind === 'stack.trash');
    const [, response] = await Promise.all([press(action), saved]);
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed');
    assert.equal(receipt.result.trashed, trashed);
    assert.equal(receipt.result.message_id, message_id);
    row.writes.push(trashed);
    await frames();
  };
  const resume = () => { held = null; release(); };
  try {
    await page.goto(origin + '/?topic=' + topic_id + '&message=' + message_id + '&land=dossier');
    await page.locator('body[data-ready=true]').waitFor();
    report.served ??= await verifyPencilBuild(page, build);
    const stack = page.locator('#messages > .reply-stack[data-dossier="' + message_id + '"]:visible');
    await stack.waitFor();
    await openRail();
    await shelf.waitFor({ state: 'attached' });
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    row.empty = { shelf: await shelf.isVisible(), trash: await trash.isVisible() };
    assert.deepEqual(row.empty, { shelf: before || focus !== 'heading', trash: before });
    await shot('empty');
    if (phone) {
      await page.keyboard.press('Escape');
      await page.locator('html[data-things-open]').waitFor({ state: 'detached' });
    }
    row.phase = 'trash';
    const trigger = stack.locator('.stack-tools [data-tool=menu]').first();
    if (phone) {
      await stack.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await stack.locator('.message-card:visible').first().focus();
      await frames();
    }
    else await stack.hover();
    if (phone) await trigger.press('Enter'); else await press(trigger);
    await page.getByRole('menuitem', { name: /^Move to Trash/i }).waitFor();
    await move(page.getByRole('menuitem', { name: /^Move to Trash/i }), true);
    await openRail();
    await trash.waitFor();
    row.firstCount = await count.textContent();
    assert.equal(row.firstCount, before ? '' : '1');
    assert.equal(row.reads.length, 0);
    resume();
    const openRow = rail.locator('button[data-open-dossier="' + message_id + '"]');
    await openRow.waitFor({ state: 'hidden' });
    assert.equal(await count.textContent(), row.firstCount);
    await shot('one');
    row.phase = 'open Trash';
    await press(trash);
    const action = panel.locator('li[data-id="' + message_id + '"] .archive-trash-action');
    await action.waitFor();
    await shot('open');
    await press(action);
    row.phase = 'restore';
    await move(page.getByRole('menuitem', { name: 'Move out of trash', exact: true }), false);
    if (!before) {
      await trash.waitFor({ state: 'hidden' });
      assert.equal(await panel.isVisible(), false);
      assert.equal(await shelf.isVisible(), focus !== 'heading');
      assert.equal(await trash.getAttribute('aria-expanded'), 'false');
      row.focused = await page.evaluate(() => {
        const el = document.activeElement;
        return { tag: el.tagName, text: el.textContent.slice(0, 64), id: el.id, label: el.getAttribute('aria-label'),
          inRail: Boolean(el.closest('#things')), visible: Boolean(el.getClientRects().length) };
      });
      assert.ok(row.focused.visible);
      if (focus === 'heading') assert.match(row.focused.label || row.focused.text, /Dossiers/i);
      else assert.equal(row.focused.label, focus === 'done' ? 'Done' : 'Archived');
    } else await action.waitFor({ state: 'hidden' });
    resume();
    await openRow.waitFor();
    if (!before) {
      assert.equal(await trash.isVisible(), false);
      assert.ok(await page.evaluate(() => Boolean(document.activeElement.closest('#things'))));
    }
    await shot('restored');
    row.phase = 'undo';
    const undo = page.locator('.kept-dossier-toast:visible').getByRole('button', { name: 'Undo', exact: true }).last();
    await move(undo, true);
    await trash.waitFor();
    if (!before) {
      assert.equal(await count.textContent(), '1');
      assert.equal(await trash.getAttribute('aria-expanded'), 'false');
      assert.equal(row.reads.length, 1);
    }
    resume();
    await openRow.waitFor({ state: 'hidden' });
    if (!before) assert.equal(await count.textContent(), '1');
    await shot('undo');
    const view = await control({ method: 'agent_view', actor, name: 'topic_dossier_counts', args: { topic_id } });
    if (!before) assert.equal(view.counts.trashed, 1);
    assert.deepEqual(row.errors, []);
    row.phase = 'passed';
    console.log(label, focus, row.phase);
  } catch (error) {
    console.error(JSON.stringify(row));
    await page.screenshot({ path: join(out, label + '-failure.png') });
    throw error;
  } finally { release?.(); await context.close(); }
}

try {
  const ready = await control({ method: 'ready' });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
    if (only && only !== width + '-' + look) continue;
    const cases = race ? ['one-counts', 'two-counts', 'one-receipt', 'two-receipt'] :
      before ? ['heading'] : ['heading', 'done', 'archive'];
    for (const focus of cases) await check(ready, width, look, focus);
  }
  assert.ok(report.cases.length);
} finally {
  await browser?.close();
  fixture.kill();
  report.fixture = await exit;
  await writeFile(join(out, engine + '.json'), JSON.stringify(report, null, 2) + '\n');
}
