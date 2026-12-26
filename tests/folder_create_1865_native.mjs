import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', phase = 'candidate'] = process.argv.slice(2);
const browsers = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const widths = [390, 1280];
const report = [];
await mkdir(output, { recursive: true });
const browser = await browsers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of widths) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: engine === 'webkit' ? 'light' : 'dark' });
    const page = await context.newPage();
    const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
    const { control, exit, errors } = fixtureControl(fixture);
    const row = { width, commands: [], faults: [] };
    report.push(row);
    let hold, delayRoot = false, armedRoot = false, refusalGate, unconfirmNext = false;
    const reconciled = [], gates = [];
    let unknownOperation, recoveryRefresh, lostRejection;
    try {
      const { origin, actor } = await control({ method: 'ready' });
      const initialTopic = await control({ method: 'navigation_topics', topics: [{ id: 'folder-1865', title: 'Folder test' }] });
      assert.equal(initialTopic[0].status, 'committed');
      const seed = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
        args: { name: 'Parent' }, operation_id: 'folder-1865-parent' });
      assert.equal(seed.status, 'committed');
      const parentId = seed.result.folder.id;
      const parents = [parentId];
      if (phase === 'recovered-refusals') {
        for (let depth = 2; depth <= 8; depth++) {
          const nested = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
            args: { name: 'Depth ' + depth, parent_id: parents.at(-1) }, operation_id: 'folder-1865-depth-' + depth });
          assert.equal(nested.status, 'committed');
          parents.push(nested.result.folder.id);
        }
      }
      let viewChanged = 0;
      let reloadPhase = 'before-reload';
      page.on('pageerror', error => {
        row.faults.push(error.message);
        if (phase === 'recovered-refusals') (row.pageErrors ??= []).push({ phase: reloadPhase, stack: error.stack });
      });
      const pendingViews = new Set();
      if (phase === 'recovered-refusals') {
        page.on('request', request => {
          if (!request.url().endsWith('/api/view')) return;
          pendingViews.add(request);
          viewChanged = Date.now();
        });
        for (const event of ['requestfinished', 'requestfailed']) {
          page.on(event, request => {
            if (!pendingViews.delete(request)) return;
            viewChanged = Date.now();
            if (event === 'requestfailed') (row.failedReads ??= []).push({
              phase: reloadPhase, view: request.postDataJSON()?.name, error: request.failure()?.errorText,
            });
          });
        }
      }
      page.setDefaultTimeout(12000);
      await page.addInitScript(look => {
        localStorage.setItem('theseus-look', look);
        document.addEventListener('click', event => {
          if (!event.target.closest('.ol-new-folder')) return;
          window.folderFocus = new Promise(resolve => requestAnimationFrame(() => {
            const input = document.activeElement;
            resolve(input?.getAttribute('aria-label') === 'Folder name');
          }));
        }, true);
      }, engine === 'webkit' ? 'paper' : 'dark');
      await page.goto(origin + '/?topic=folder-1865');
      await page.locator('body[data-ready=true]').waitFor();
      if (phone && !await page.locator('#outline').isVisible()) await page.locator('#rail-open').tap();
      const workspace = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
      const press = control => phone ? control.tap() : control.click();
      const disclosure = workspace.locator('.ol-disclosure').first();
      if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
      const parent = workspace.locator(`.ol-folder[data-folder-id="${parentId}"]`);
      const rootAdd = workspace.locator('#ol-folder-plus-w1');
      const nestedAdd = page.locator('#ol-folder-plus-' + parentId);
      if (!phone) await parent.locator(':scope > .ol-folder-name').hover();
      await parent.waitFor();
      const editor = page.getByRole('textbox', { name: 'Folder name', exact: true }).and(page.locator(':focus'));
      const command = (kind, predicate = () => true) => page.waitForResponse(response =>
        response.url().endsWith('/api/command') && response.request().postDataJSON().kind === kind
          && predicate(response.request().postDataJSON()));
      await page.route('**/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (name === 'operation') {
          reconciled.push(args.operation_id);
          if (args.operation_id === unknownOperation?.operation_id) {
            return route.fulfill({ json: unknownOperation });
          }
          if (args.operation_id === recoveryRefresh?.operationId) {
            const receipt = await route.fetch();
            recoveryRefresh.armed = true;
            return route.fulfill({ response: receipt });
          }
        }
        if (recoveryRefresh?.armed && name === 'workspace_topics' && args.scope === 'root') {
          recoveryRefresh.armed = false;
          recoveryRefresh.intercepted.resolve(true);
          await recoveryRefresh.gate.promise;
        }
        if (armedRoot && delayRoot && name === 'workspace_topics' && args.scope === 'root') {
          delayRoot = false;
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
        await route.continue();
      });
      await page.route('**/api/command', async route => {
        const request = route.request().postDataJSON();
        if (['folder.create', 'folder.rename', 'outline.order_set'].includes(request.kind))
          row.commands.push({ kind: request.kind, operation: request.operation_id, target: request.target, args: request.args });
        if (request.kind === 'folder.create' && refusalGate) {
          const gate = refusalGate;
          refusalGate = null;
          await gate.promise;
          return route.fulfill({ json: { status: 'rejected', recorded: false,
            error: { code: 'FORBIDDEN', message: 'Folder creation was refused.' } } });
        }
        if (lostRejection?.kind === request.kind) {
          const rejection = lostRejection;
          lostRejection = null;
          if (request.kind === 'folder.rename') {
            const other = await control({ method: 'folder', kind: request.kind, target: request.target,
              args: { name: 'Name saved elsewhere' }, expected: { folder_revision: request.expected.folder_revision },
              operation_id: 'folder-1865-competing-rename' });
            assert.equal(other.status, 'committed');
          }
          const result = await route.fetch();
          const receipt = await result.json();
          assert.equal(receipt.status, 'rejected');
          assert.equal(receipt.error.code, rejection.code);
          assert.equal(receipt.recorded, true);
          unknownOperation = { instance_id: request.instance_id, operation_id: request.operation_id,
            status: 'unknown', recorded: false };
          rejection.receipt.resolve(receipt);
          return route.fulfill({ status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED' } } });
        }
        if (request.kind === 'folder.create' && unconfirmNext) {
          unconfirmNext = false;
          unknownOperation = { instance_id: request.instance_id, operation_id: request.operation_id,
            status: 'unknown', recorded: false };
          const result = await route.fetch();
          assert.equal((await result.json()).status, 'committed');
          return route.fulfill({ status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED' } } });
        }
        await hold?.(request);
        await route.continue();
      });
      const add = async button => {
        if (!phone) {
          const heading = button === nestedAdd ? parent.locator(':scope > .ol-folder-name') : workspace.locator('.ol-name').first();
          await heading.hover();
        }
        await press(button);
        if (!await page.evaluate(() => window.folderFocus)) return false;
        await editor.waitFor();
        return true;
      };
      if (phase === 'recovered-refusals') {
        const folderRow = id => workspace.locator(`.ol-folder[data-folder-id="${id}"]`);
        const forceReload = async () => {
          // Leave the rejected command unconfirmed, but let the old page's
          // folder reads settle before navigating away.
          const deadline = Date.now() + 5000;
          while ((pendingViews.size || Date.now() - viewChanged < 250) && Date.now() < deadline) await delay(25);
          assert.equal(pendingViews.size, 0, 'the old page has no reads left in flight');
          reloadPhase = 'reloading';
          await page.reload({ waitUntil: 'domcontentloaded' });
          await page.locator('body[data-ready=true]').waitFor();
          if (phone && !await page.locator('#outline').isVisible()) await page.locator('#rail-open').tap();
          if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
          reloadPhase = 'after-reload';
        };
        const recoverRejection = async ({ kind, code, name, start, parentId }) => {
          const receipt = Promise.withResolvers();
          lostRejection = { kind, code, receipt };
          const first = row.commands.length;
          await start();
          await editor.waitFor();
          await page.keyboard.insertText(name);
          await page.keyboard.press('Enter');
          const rejected = await Promise.race([receipt.promise, delay(12000, null, { ref: false })]);
          assert.ok(rejected, 'Core recorded the expected rejection');
          const original = row.commands.find(request => request.operation === rejected.operation_id);
          row[kind] = { rejected, name };
          await page.locator('button.ol-folder-draft-status:visible').waitFor();
          const checkedBeforeReload = reconciled.filter(id => id === rejected.operation_id).length;
          unknownOperation = null;
          await forceReload();
          const retryRow = workspace.locator(kind === 'folder.create'
            ? '.ol-folder[data-folder-draft]:not([data-folder-id])'
            : `.ol-folder[data-folder-draft][data-folder-id="${original.target.folder_id}"]`);
          const retry = retryRow.locator(':scope > .ol-folder-draft-error:not([hidden]) > button.ol-folder-draft-retry');
          await retry.waitFor({ timeout: 6000 });
          assert.equal(await retry.textContent(), 'Try again');
          if (parentId) {
            assert.equal(await retryRow.evaluate(row => row.parentElement.closest('[data-folder-id]')?.dataset.folderId),
              parentId, 'recovered Create stays under the requested parent');
          }
          assert.equal(await retryRow.locator('input[aria-label="Folder name"]').inputValue(), name);
          assert.equal(await retry.getAttribute('aria-description'), rejected.error.message);
          const reason = retryRow.locator(':scope > .ol-folder-draft-error [role="status"]');
          assert.equal(await reason.count(), 1);
          assert.equal(await reason.textContent(), rejected.error.message);
          assert.ok(reconciled.filter(id => id === rejected.operation_id).length > checkedBeforeReload,
            'reload looked up the original write');
          assert.equal(row.commands.slice(first).filter(request => request.kind === kind).length, 1, 'no automatic resend');
          assert.equal(await page.locator('.kept-dossier-toast').filter({ hasText: rejected.error.message }).count(), 0);
          await page.screenshot({ path: join(output, kind + '-' + width + '.png') });
          const retried = command(kind, request => request.operation_id !== rejected.operation_id);
          await press(retry);
          const answer = await (await retried).json();
          assert.equal(answer.status, kind === 'folder.create' ? 'rejected' : 'committed');
          if (kind === 'folder.rename') assert.equal(answer.result.folder.name, name);
          row[kind].retryStatus = answer.status;
        };
        for (const id of parents) {
          const heading = folderRow(id).locator(':scope > .ol-folder-name');
          if (await heading.getAttribute('aria-expanded') !== 'false') continue;
          if (phone) await press(heading);
          else await heading.press('Space');
        }
        const leaf = folderRow(parents.at(-1));
        await recoverRejection({
          kind: 'folder.create', code: 'FOLDER_DEPTH', name: 'Willow',
          start: async () => {
            const heading = leaf.locator(':scope > .ol-folder-name');
            const nestedAdd = leaf.locator(':scope > .ol-folder-actions .ol-new-folder');
            if (phone) await press(nestedAdd);
            else {
              await heading.focus();
              await nestedAdd.press('Enter');
            }
          },
          parentId: parents.at(-1),
        });
        await recoverRejection({
          kind: 'folder.rename', code: 'REVISION_CONFLICT', name: 'Alder',
          start: async () => { assert.equal(await add(rootAdd), true); },
        });
        assert.deepEqual(row.faults, []);
        continue;
      }
      const earliest = command('folder.create');
      delayRoot = phase !== 'control';
      hold = async ({ kind }) => {
        if (kind === 'folder.create') {
          await new Promise(resolve => setTimeout(resolve, 2000));
          armedRoot = true;
        } else if (kind === 'outline.order_set' && phase !== 'control') {
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      };
      row.immediate = await add(rootAdd);
      if (phase === 'control') {
        assert.equal(row.immediate, false, 'control focused before its delayed receipt');
        await earliest;
        continue;
      }
      assert.equal(row.immediate, true, 'the first frame should contain the focused name');
      const inline = await editor.elementHandle();
      const position = await inline.boundingBox();
      await page.keyboard.insertText('Typed while creating');
      await page.screenshot({ path: join(output, 'pending-' + width + '.png') });
      assert.equal(await editor.inputValue(), 'Typed while creating');
      const created = (await (await earliest).json()).result.folder;
      await page.waitForFunction(({ field, id }) => field.closest('.ol-folder')?.dataset.folderId === id, { field: inline, id: created.id });
      assert.equal(await editor.evaluate((input, original) => input === original, inline), true);
      const adopted = await inline.boundingBox();
      assert.ok(Math.abs(adopted.y - position.y) < 1 && Math.abs(adopted.x - position.x) < 1,
        JSON.stringify({ position, adopted }));
      const renamed = command('folder.rename');
      await page.keyboard.press('Enter');
      assert.equal((await (await renamed).json()).result.folder.name, 'Typed while creating');
      await workspace.locator('.ol-folder-title').getByText('Typed while creating', { exact: true }).waitFor();
      hold = ({ kind }) => kind === 'folder.rename' ? new Promise(resolve => setTimeout(resolve, 2000)) : null;
      const names = Array.from({ length: 7 }, (_, n) => 'Queued folder ' + (n + 1));
      const sixth = page.waitForRequest(request => {
        if (!request.url().endsWith('/api/command')) return false;
        const { kind, args } = request.postDataJSON();
        return kind === 'folder.rename' && args.name === names[5];
      }, { timeout: 35000 });
      for (const [index, name] of names.entries()) {
        if (index === 6) await sixth;
        assert.equal(await add(nestedAdd), true, 'every Add focuses even during the previous rename');
        await page.keyboard.insertText(name);
        await page.keyboard.press('Enter');
      }
      await parent.locator('.ol-folder-title').getByText(names[6], { exact: true }).waitFor({ timeout: 35000 });
      const folderNames = await workspace.locator('.ol-folder-title').allTextContents();
      assert.deepEqual(folderNames.filter(name => names.includes(name)), names);
      const nestedWrites = row.commands.filter(request => request.kind === 'folder.create' && request.args.parent_id === parentId);
      assert.equal(nestedWrites.length, 7);
      assert.equal(new Set(nestedWrites.map(request => request.operation)).size, 7);
      assert.deepEqual(row.commands.filter(request => request.kind === 'folder.rename').slice(1).map(request => request.args.name), names);
      hold = null;
      const retry = workspace.locator('.ol-folder-draft-retry:visible');
      const early = Promise.withResolvers();
      refusalGate = early;
      gates.push(early);
      assert.equal(await add(rootAdd), true);
      await page.keyboard.insertText('Willow after early refusal');
      early.resolve();
      await retry.waitFor();
      assert.equal(await editor.inputValue(), 'Willow after early refusal');
      await page.keyboard.press('Enter');
      await workspace.getByText('Willow after early refusal', { exact: true }).waitFor();

      const deferred = Promise.withResolvers();
      refusalGate = deferred;
      gates.push(deferred);
      const refusedStart = row.commands.length;
      const failingWrite = page.waitForRequest(request =>
        request.url().endsWith('/api/command') && request.postDataJSON().kind === 'folder.create');
      assert.equal(await add(rootAdd), true);
      await page.keyboard.insertText('Retained after refusal');
      await failingWrite;
      assert.equal(await add(rootAdd), true);
      await page.keyboard.insertText('Next after refusal');
      const nextEditor = await editor.elementHandle();
      const beforeRefusal = await editor.boundingBox();
      deferred.resolve();
      await retry.waitFor();
      const afterRefusal = await editor.boundingBox();
      assert.equal(await editor.evaluate((input, original) => input === original, nextEditor), true);
      assert.ok(Math.abs(beforeRefusal.y - afterRefusal.y) < 1, JSON.stringify({ beforeRefusal, afterRefusal }));
      const refused = workspace.locator('[data-folder-draft]').filter({ has: page.locator('.ol-folder-draft-retry:visible') });
      assert.equal(await refused.getByRole('textbox', { name: 'Folder name' }).inputValue(), 'Retained after refusal');
      await page.keyboard.press('Enter');
      await workspace.getByText('Next after refusal', { exact: true }).waitFor();
      await page.screenshot({ path: join(output, 'refused-' + width + '.png') });
      await press(retry);
      await workspace.getByText('Retained after refusal', { exact: true }).waitFor();
      const retryWrites = row.commands.slice(refusedStart).filter(request => request.kind === 'folder.create');
      assert.equal(retryWrites.length, 3);
      assert.equal(new Set(retryWrites.map(request => request.operation)).size, 3);

      const placing = page.waitForRequest(request =>
        request.url().endsWith('/api/command') && request.postDataJSON().kind === 'outline.order_set');
      const releasePlacement = Promise.withResolvers();
      gates.push(releasePlacement);
      hold = async ({ kind }) => {
        if (kind !== 'outline.order_set') return;
        hold = null;
        await releasePlacement.promise;
      };
      const undoneFolder = command('folder.create');
      assert.equal(await add(rootAdd), true);
      await page.keyboard.insertText('Undone before rename');
      const undoneId = (await (await undoneFolder).json()).result.folder.id;
      await placing;
      assert.equal(await add(rootAdd), true);
      await page.keyboard.insertText('Kept after Undo');
      await page.keyboard.press('Enter');
      const undo = command('folder.place_undo');
      await press(page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true }));
      assert.equal((await (await undo).json()).status, 'committed');
      releasePlacement.resolve();
      await workspace.getByText('Kept after Undo', { exact: true }).waitFor();
      assert.equal(row.commands.filter(request => request.kind === 'folder.rename' && request.target.folder_id === undoneId).length, 0);
      assert.equal(await workspace.locator(`[data-folder-id="${undoneId}"]`).count(), 0);

      const recoverAdd = async (name, gate) => {
        unconfirmNext = true;
        const started = row.commands.length;
        assert.equal(await add(rootAdd), true);
        await page.keyboard.insertText(name);
        await page.keyboard.press('Enter');
        await workspace.locator('button.ol-folder-draft-status:visible').waitFor();
        assert.equal(await page.locator('.ol-selection-bar').isVisible(), false, 'a pending Add only shows its row marker');
        const operationId = unknownOperation.operation_id;
        if (gate) recoveryRefresh = { operationId, gate, intercepted: Promise.withResolvers() };
        unknownOperation = null;
        const reload = page.waitForEvent('domcontentloaded');
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
        await reload;
        await page.locator('body[data-ready=true]').waitFor();
        if (phone && !await page.locator('#outline').isVisible()) await page.locator('#rail-open').tap();
        if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
        return { started, operationId };
      };
      const { started: unconfirmedStart } = await recoverAdd('Reconciled after timeout');
      await workspace.getByText('Reconciled after timeout', { exact: true }).waitFor();
      const reconciledWrites = row.commands.slice(unconfirmedStart).filter(request => request.kind === 'folder.create');
      assert.equal(reconciledWrites.length, 1);
      assert.ok(reconciled.includes(reconciledWrites[0].operation), 'recovery checks the original operation before any resend');

      const releaseRecovery = Promise.withResolvers();
      gates.push(releaseRecovery);
      const discardedName = 'Discarded after reload';
      const { operationId: discardedCreation } = await recoverAdd(discardedName, releaseRecovery);
      const recoveredUndo = page.locator('.kept-dossier-toast').getByRole('button', { name: 'Undo', exact: true });
      await recoveredUndo.waitFor();
      const held = await Promise.race([recoveryRefresh.intercepted.promise, delay(12000, false, { ref: false })]);
      assert.equal(held, true, 'the recovered create refresh is held');
      const hasQueuedRename = () => page.evaluate(creationId => Object.keys(sessionStorage)
        .filter(key => key.startsWith('aim-next.folder-action.v1:'))
        .some(key => JSON.parse(sessionStorage.getItem(key)).renames?.some(rename => rename.creationId === creationId)),
      discardedCreation);
      assert.equal(await hasQueuedRename(), true, 'recovery kept the submitted name through reload');
      const undoneRecovery = command('folder.place_undo', request => request.target.operation_id === discardedCreation);
      await press(recoveredUndo);
      assert.equal((await (await undoneRecovery).json()).status, 'committed');
      assert.equal(await hasQueuedRename(), false, 'Undo removes the matching queued rename from tab storage');
      releaseRecovery.resolve();

      const escaped = command('folder.create');
      assert.equal(await add(rootAdd), true);
      await page.keyboard.insertText('Ignore this name');
      await page.keyboard.press('Escape');
      const defaultFolder = (await (await escaped).json()).result.folder;
      const defaultLabel = workspace.locator('[data-folder-id="' + defaultFolder.id + '"] > button > .ol-folder-title');
      await defaultLabel.waitFor();
      assert.equal(await defaultLabel.textContent(), 'New folder');
      assert.equal(row.commands.filter(request => request.args.name === 'Ignore this name').length, 0);
      assert.equal(row.commands.filter(request => request.args.name === discardedName).length, 0);
      const source = await control({ method: 'agent_view', actor, name: 'workspace_topics',
        args: { workspace_id: 'w1', scope: 'root', limit: 25 } });
      assert.deepEqual(source.folders.filter(folder => names.includes(folder.name)).map(folder => folder.name).sort(), names);
      assert.equal(delayRoot, false, 'the first Add also waited for a held root refresh');
      assert.deepEqual(row.faults, []);
      await page.screenshot({ path: join(output, width + '.png') });
    } catch (error) {
      row.error = error.message;
      if (phase === 'recovered-refusals') {
        row.reconciled = reconciled;
        row.drafts = await page.locator('.ol-folder[data-folder-draft]').evaluateAll(rows => rows.map(draft => ({
          folder: draft.dataset.folderId ?? null,
          parent: draft.parentElement.closest('[data-folder-id]')?.dataset.folderId ?? null,
          name: draft.querySelector('input[aria-label="Folder name"]')?.value ?? null,
          retry: Boolean(draft.querySelector('.ol-folder-draft-error:not([hidden]) > .ol-folder-draft-retry')),
        })));
      }
      await page.screenshot({ path: join(output, 'failed-' + width + '.png') });
      throw error;
    } finally {
      for (const gate of gates) gate.resolve();
      await context.close();
      fixture.stdin.end();
      assert.equal((await exit).code, 0, errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
