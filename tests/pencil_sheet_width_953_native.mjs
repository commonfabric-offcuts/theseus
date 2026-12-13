import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const closeEnough = (before, after, label) =>
  assert.ok(Math.abs(after - before) <= 1, `${label}: ${before} → ${after}`);
const neverNarrower = (before, after, label) =>
  assert.ok(after >= before - 1, `${label}: ${before} → ${after}`);
const failures = [];

try {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, revision, args) => api.command({ v: 1, instance_id, kind, target,
    operation_id: '953-' + kind, expected: { authority: { authority_id, authority_epoch }, workspace_revision: revision }, args });
  const agent = 'fixture-notebook-agent';
  const member = await command('workspace.member_set', workspace.version, { actor_id: agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', member.result.version, { actor_id: agent });
  assert.equal(coordinator.status, 'committed');
  const { item_ids: [notebookPage] } = await control({ method: 'seed', memory_items: 1 });

  for (const [engine, launcher, width, docked] of [
    ['chromium', chromium, 1280], ['chromium', chromium, 2000],
    ['webkit', webkit, 1280], ['webkit', webkit, 2000], ['webkit', webkit, 390],
    ['chromium', chromium, 1280, true], ['webkit', webkit, 2000, true],
  ]) {
    const key = `${engine}-${width}${docked ? '-dock' : ''}`;
    if (only && key !== only) continue;
    const topic = 'pencil-width-' + key, phone = width === 390;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Width workshop' }] });
    const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    const page = await browser.newPage({ viewport: { width, height: 940 }, hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const sheet = page.locator('#new-message-sheet');
    const field = sheet.locator('#inline-writing-body');
    const panel = sheet.locator('#inline-design-options');
    const preview = sheet.locator('#inline-design-preview');
    const design = sheet.locator('#inline-design');
    const open = page.locator('#new-message');
    const close = sheet.locator('#new-message-close');
    const press = target => phone ? target.tap() : target.click();
    const tab = name => sheet.getByRole('tab', { name, exact: true });
    const size = async () => {
      await sheet.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      return sheet.evaluate(node => {
        const measure = element => {
          const { left, right, width } = element.getBoundingClientRect();
          return { left, right, width };
        };
        const composer = node.querySelector('#inline-composer');
        return { sheet: measure(node), sheetInterior: node.clientWidth, composer: measure(composer),
          field: measure(composer.querySelector('#inline-writing-body')), viewport: innerWidth };
      });
    };
    try {
      const params = new URLSearchParams({ topic });
      if (docked) params.set('page', notebookPage);
      await page.goto(origin + '/?' + params);
      await page.locator('body[data-ready=true]').waitFor();
      if (docked) await page.locator('body.notebook-docked #notebook-sheet-dialog[open]').waitFor();
      await press(open);
      const initial = await size();
      assert.equal(await design.getAttribute('aria-pressed'), 'false');
      if (docked) {
        const notebook = await page.locator('#notebook-sheet-dialog').boundingBox();
        const rail = await page.locator('#rail').boundingBox();
        assert.ok(initial.sheet.left >= rail.x + rail.width && initial.sheet.right <= notebook.x);
        for (let toggle = 0; toggle < 2; toggle++) {
          await press(design);
          await panel.waitFor();
          const designed = await size();
          if (toggle === 0) await sheet.screenshot({ path: join(output, key + '-design.png') });
          await press(design);
          await panel.waitFor({ state: 'hidden' });
          const plain = await size();
          closeEnough(designed.sheet.width, plain.sheet.width, key + ' turning off Design');
          closeEnough(initial.sheet.left, designed.sheet.left, key + ' Design keeps the feed-column position');
          closeEnough(initial.sheet.right, designed.sheet.right, key + ' Design stays within the feed column');
          closeEnough(initial.sheet.left, plain.sheet.left, key + ' restoring plain keeps the feed-column position');
        }
        await sheet.screenshot({ path: join(output, key + '-plain.png') });
        await press(design);
        await sheet.locator('#inline-design-mobile').waitFor();
        await preview.waitFor({ state: 'hidden' });
        assert.deepEqual(pageErrors, []);
        console.log(key + ': Design stays inside the feed column through repeated toggles');
        continue;
      }
      let previous = initial;
      for (const mode of ['Note', 'Search', 'Conversation', 'Dossier']) {
        await press(tab(mode));
        const current = await size();
        neverNarrower(previous.sheet.width, current.sheet.width, key + ' ' + mode);
        previous = current;
      }
      if (phone) {
        closeEnough(width, previous.sheet.width, key + ' phone width');
        assert.deepEqual(pageErrors, []);
        console.log(key + ': full-width phone and mode changes passed');
        continue;
      }

      await press(design);
      await preview.waitFor();
      const openDesign = await size();
      neverNarrower(previous.sheet.width, openDesign.sheet.width, key + ' turning on Design');
      await sheet.screenshot({ path: join(output, key + '-design.png') });
      await press(design);
      await preview.waitFor({ state: 'hidden' });
      await panel.waitFor({ state: 'hidden' });
      const closedDesign = await size();
      neverNarrower(openDesign.sheet.width, closedDesign.sheet.width, key + ' turning off Design');
      assert.ok(closedDesign.composer.width > openDesign.composer.width + 100, key + ' writing takes the freed space');
      closeEnough(closedDesign.sheetInterior, closedDesign.composer.width, key + ' composer fills sheet');
      await field.press('x');
      const typed = await size();
      closeEnough(closedDesign.field.left, typed.field.left, key + ' first-letter position');
      closeEnough(closedDesign.field.width, typed.field.width, key + ' first-letter width');
      assert.equal(await design.getAttribute('aria-pressed'), 'false');
      await sheet.screenshot({ path: join(output, key + '-plain.png') });
      await press(close);
      await press(open);
      closeEnough(initial.sheet.width, (await size()).sheet.width, key + ' reopening restores default width');

      const dragNarrower = async distance => {
        const edge = sheet.getByRole('separator', { name: 'Resize composer from right' });
        const box = await edge.boundingBox();
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - distance, y, { steps: 4 });
        await page.mouse.up();
        return size();
      };
      const narrow = await dragNarrower(120);
      assert.ok(narrow.sheet.width < initial.sheet.width - 100, key + ' manual resize narrows the sheet');
      await press(design);
      const grown = await size();
      assert.ok(grown.sheet.width > narrow.sheet.width + 50, key + ' the preview can grow a narrow sheet');
      const designEdge = await sheet.getByRole('separator', { name: 'Resize composer from right' }).boundingBox();
      closeEnough(grown.sheet.right, designEdge.x + designEdge.width, key + ' edge belongs to the outer Design frame');
      await press(tab('Note'));
      await preview.waitFor({ state: 'hidden' });
      closeEnough(grown.sheet.width, (await size()).sheet.width, key + ' Note keeps the grown Design width');
      await press(tab('Dossier'));
      if (await design.getAttribute('aria-pressed') === 'true') await press(design);
      const held = await size();
      closeEnough(grown.sheet.width, held.sheet.width, key + ' the grown width is held after Design closes');

      await page.setViewportSize({ width: 950, height: 940 });
      const fit = await size();
      assert.ok(fit.sheet.left >= 0 && fit.sheet.right <= fit.viewport + 1 && fit.sheet.width < held.sheet.width);
      await page.setViewportSize({ width, height: 940 });
      closeEnough(held.sheet.width, (await size()).sheet.width, key + ' widening restores the held width');
      await press(close);
      await press(open);
      closeEnough(narrow.sheet.width, (await size()).sheet.width, key + ' reopening restores the manual preference');

      await press(design);
      await preview.waitFor();
      await press(design);
      const beforeManual = await size();
      const manuallyHeld = await dragNarrower(90);
      assert.ok(manuallyHeld.sheet.width < beforeManual.sheet.width - 100, key + ' dragging can replace the held width');
      await press(tab('Search'));
      closeEnough(manuallyHeld.sheet.width, (await size()).sheet.width, key + ' mode change keeps the replacement width');
      assert.deepEqual(pageErrors, []);
      console.log(key + ': modes, Design, first letter, drag, viewport clamp, and reopen passed');
    } catch (error) {
      failures.push(error);
      await page.screenshot({ path: join(output, key + '-failure.png') }).catch(() => {});
    } finally { await browser.close(); }
  }
} finally {
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
}
