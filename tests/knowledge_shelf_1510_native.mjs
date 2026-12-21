// Run from a clean control (--before) or candidate checkout. All writes go to a disposable fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['knowledge-shelf.mjs', 'workspace-links.mjs', 'dossier-set-menu.mjs',
  'notebook-rail-menu.mjs', 'notebook-delete-ui.mjs', 'notebook-writing.mjs', 'menu-door.mjs', 'stack-look.css', 'team-page.css']);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [];
let browser;

async function setup() {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const { conversation } = await control({ method: 'item_757', action: 'outcome_knowledge_setup' });
  await control({ method: 'item_757', action: 'knowledge_resource_pages', topic: 't1', count: 2 });
  const resetLink = async revision => {
    const reset = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
      kind: 'workspace.link_set', target: { workspace_id: 'w1' }, args: { url: 'https://example.invalid/pier', title: 'Pier guide', removed: false },
      expected: { authority: { authority_id, authority_epoch }, link_revision: revision } });
    assert.equal(reset.status, 'committed');
  };
  await resetLink(0);
  return { origin, conversation, api, resetLink };
}

try {
  const { origin, conversation, api, resetLink } = await setup();
  browser = await browserType.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) for (const name of ['topic', 'outcome']) {
    const phone = width === 390, key = [engine, width, look, name].join('-');
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(6500);
    const result = { key, errors: [], writes: [] };
    report.push(result);
    page.on('pageerror', error => result.errors.push(error.message));
    page.on('request', req => {
      if (!req.url().endsWith('/api/command')) return;
      const cmd = req.postDataJSON();
      if (cmd?.kind?.startsWith('workspace.link') || cmd?.kind === 'memory.delete') result.writes.push({ kind: cmd.kind, target: cmd.target, args: cmd.args, id: cmd.operation_id });
    });
    const frame = label => page.screenshot({ path: join(output, key + '-' + label + '.png'), animations: 'disabled' });
    try {
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?topic=' + (name === 'topic' ? 't1' : conversation));
      await page.locator('body[data-ready=true]').waitFor();
      const press = node => phone ? node.tap() : node.click();
      await press(page.getByRole('tab', { name: /^Knowledge/ }));
      const grid = page.locator('.knowledge-grid');
      const link = grid.locator('[data-outcome-link="https://example.invalid/pier"]');
      const note = grid.locator('[data-page-id]').first();
      await link.waitFor();
      await note.waitFor();
      result.assets = await verifyPencilBuild(page, build);
      await page.evaluate(() => document.fonts.ready);
      if (look === 'paper') await press(page.getByRole('button', { name: 'By kind', exact: true }));
      await check({ api, resetLink, page, grid, link, note, phone, frame, result, press });
      // The existing outcome Notebook dock can emit this once on WebKit
      // while the wiki grid resizes (also exercised by the 1503 fixture).
      if (engine === 'webkit' && name === 'outcome' && !phone && result.errors.length) {
        assert.deepEqual(result.errors, ['ResizeObserver loop completed with undelivered notifications.']);
        result.dockNotice = result.errors.pop();
      }
      assert.deepEqual(result.errors, []);
      console.log(key, result.writes.map(x => x.kind));
    } catch (error) {
      result.failure = String(error);
      await frame('failure');
      console.error(key, (await page.locator('body').innerText()).slice(-540), result.errors, result.writes);
      throw error;
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(output, engine + '.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}

async function check({ api, resetLink, page, grid, link, note, phone, frame, result, press }) {
  const id = await note.getAttribute('data-page-id');
  const specific = grid.locator('[data-page-id="' + id + '"]');
  const count = page.locator('.knowledge-resource-count');
  const initial = await count.innerText();
  const menu = page.locator('.message-menu-list:visible');
  const action = label => menu.getByRole('menuitem', { name: label, exact: true });
  async function hold(tile, label) {
    // Keep the emulated mouse outside the grid. WebKit otherwise sends
    // a mouse move when the page scrolls under it, cancelling the hold.
    if (engine === 'webkit') await page.mouse.move(1, 1);
    await tile.evaluate(async el => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      // Let the scroll cancel any prior gesture before starting this hold.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const { x, y, width, height } = await tile.boundingBox();
    const point = { x: x + width / 2, y: y + height / 2 };
    if (engine === 'chromium') {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await action(label).waitFor();
      // The control can retarget the release to an unrelated item under
      // the finger. Record and stop that click only on the old build.
      if (before) await page.evaluate(() => {
        window.intercept = event => {
          if (!event.target.closest('.message-menu-list')) return;
          window.hit = event.target.closest('button')?.innerText;
          event.preventDefault();
          event.stopImmediatePropagation();
        };
        window.addEventListener('click', window.intercept, true);
      });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      if (before) (result.controlReleases ??= []).push(await page.evaluate(() => {
        window.removeEventListener('click', window.intercept, true);
        const hit = window.hit;
        delete window.hit;
        return hit;
      }));
      await cdp.detach();
    } else {
      const opts = { pointerType: 'touch', isPrimary: true, clientX: point.x, clientY: point.y };
      await tile.dispatchEvent('pointerdown', opts);
      await action(label).waitFor();
      await tile.dispatchEvent('pointerup', opts);
      const cancelled = await tile.evaluate(el => !el.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: true })));
      assert.equal(cancelled, !before);
      if (!cancelled) await tile.dispatchEvent('click', { button: 0 });
    }
  }
  async function open(tile, label) {
    const more = tile.locator('..').locator('.topic-pin-actions');
    if (phone) {
      assert.equal(await more.isVisible(), false);
      await hold(tile, label);
      if (!before) {
        await action(label).waitFor();
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        await tile.press('Enter');
        assert.equal(await tile.getAttribute('aria-expanded'), 'true');
        await tile.press('Enter');
        assert.equal(await tile.getAttribute('aria-expanded'), 'false');
        (result.keyboardAfterHold ??= []).push(label);
        await hold(tile, label);
      }
    } else {
      await page.mouse.move(1, 1);
      await tile.focus();
      assert.equal(await more.evaluate(el => getComputedStyle(el).opacity), '1');
      await more.press('Enter');
      await action(label).waitFor();
      const choices = await menu.getByRole('menuitem').allInnerTexts();
      await page.keyboard.press('Escape');
      await tile.click({ button: 'right' });
      await action(label).waitFor();
      assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), choices);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Newest', exact: true }).focus();
      await tile.hover();
      assert.equal(await more.evaluate(el => getComputedStyle(el).opacity), '1');
      await more.click();
      await action(label).waitFor();
      assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), choices);
    }
    await action(label).waitFor();
    assert.equal(await tile.getAttribute('aria-expanded'), 'false');
    await action(label).scrollIntoViewIfNeeded();
    await frame(label === 'Remove' ? 'link-menu' : 'page-menu');
    await press(action(label));
  }

  const url = await link.getAttribute('data-outcome-link');
  const revision = await link.evaluate(el => el.linkRecord.revision);
  await open(link, 'Remove');
  await link.waitFor({ state: 'detached' });
  assert.notEqual(await count.innerText(), initial);
  const undo = page.locator('.release-toast:visible').getByRole('button', { name: 'Undo', exact: true });
  if (before) {
    assert.equal(result.writes[0].kind, 'workspace.link_set');
    assert.equal(result.writes[0].args.removed, true);
    assert.equal(await undo.count(), 0);
    // The control has no Undo for a single link. Reseed only that fixture record.
    await resetLink(revision + 1);
  } else {
    assert.equal(result.writes[0].kind, 'workspace.link_batch_remove');
    assert.deepEqual(result.writes[0].args.targets, [{ url, revision }]);
    await undo.waitFor();
    await frame('link-removed');
    await press(undo);
  }
  await link.waitFor();
  assert.equal(await link.count(), 1);
  assert.equal(await count.innerText(), initial);
  if (!before) {
    assert.equal(result.writes[1].kind, 'workspace.link_batch_undo');
    assert.deepEqual(result.writes[1].target, { workspace_id: 'w1', operation_id: result.writes[0].id });
  }
  await frame('link-restored');
  const readPage = () => api.view('memory_current', { item_id: id });
  const original = await readPage();
  assert.ok(original.reader_may_delete);
  await open(specific, 'Delete page');
  await specific.waitFor({ state: 'detached' });
  assert.notEqual(await count.innerText(), initial);
  assert.equal((await readPage()).deleted, true);
  if (before) {
    assert.equal(await undo.count(), 0);
    await page.keyboard.press('Meta+z');
  } else {
    await undo.waitFor();
    await frame('page-deleted');
    await press(undo);
  }
  await specific.waitFor({ state: 'attached' });
  assert.equal(await specific.count(), 1);
  assert.equal(await count.innerText(), initial);
  const restored = await readPage();
  assert.equal(restored.deleted, false);
  assert.equal(restored.body, original.body);
  assert.equal(restored.title, original.title);
  assert.equal(restored.source_ref.revision, original.source_ref.revision + 2);
  assert.deepEqual(result.writes.slice(before ? 1 : 2).map(w => [w.kind, w.target.item_id, w.args.deleted]),
    [['memory.delete', id, true], ['memory.delete', id, false]]);
  const close = page.getByRole('button', { name: /^(Back|Close), keeping your writing$/ }).first();
  await press(close);
  await close.waitFor({ state: 'hidden' });
  await specific.waitFor();
  await frame('page-restored');
}
