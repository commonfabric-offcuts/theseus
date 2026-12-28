import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium', phase = 'candidate', viewport] = process.argv.slice(2);
const browsers = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const headerProbe = phase === 'rename-header';
const expandedRecovery = phase === 'expanded-rename-refusal';
const checkDepthPaths = ['local-refusals', 'recovered-refusals'].includes(phase);
const checkReload = checkDepthPaths || expandedRecovery || phase === 'recovered-create-rename';
const widths = viewport ? [Number(viewport)] : headerProbe ? [390] : checkReload ? [1280, 390] : [390, 1280];
assert.ok(widths.every(width => width === 390 || width === 1280), 'choose a supported viewport width');
const report = [];

// Deliberately scroll the actual editor behind the sticky header, then hit
// test each overlap. Locator clicks would scroll the controls into view.
function probeStickyRename(input) {
  return input.evaluate(async field => {
    const rail = field.closest('#rail');
    const header = rail.querySelector('.ol-for-you');
    const close = rail.querySelector('#rail-close');
    rail.scrollTop += field.getBoundingClientRect().top - header.offsetHeight / 4;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { top, bottom, left, right } = header.getBoundingClientRect();
    const overlap = control => {
      if (!control) return null;
      const bounds = control.getBoundingClientRect();
      const lo = Math.max(top, bounds.top, 0), hi = Math.min(bottom, bounds.bottom, innerHeight);
      const start = Math.max(left, bounds.left, 0), end = Math.min(right, bounds.right, innerWidth);
      if (lo >= hi || start >= end) return null;
      const hit = document.elementFromPoint((start + end) / 2, (lo + hi) / 2);
      return { headerOnTop: header.contains(hit), closeOnTop: close.contains(hit),
        controlOnTop: control.contains(hit), pixels: hi - lo };
    };
    const retry = field.closest('.ol-folder').querySelector('.ol-folder-draft-retry');
    return { sticky: header.hasAttribute('data-stuck'), field: overlap(field), retry: overlap(retry) };
  });
}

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
    let unknownOperation, recoveryRefresh, expectedRejection;
    try {
      const { origin, actor } = await control({ method: 'ready' });
      const initialTopic = await control({ method: 'navigation_topics', topics: [{ id: 'folder-1865', title: 'Folder test' }] });
      assert.equal(initialTopic[0].status, 'committed');
      const seed = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
        args: { name: 'Parent' }, operation_id: 'folder-1865-parent' });
      assert.equal(seed.status, 'committed');
      const parentId = seed.result.folder.id;
      if (phone && (headerProbe || phase === 'recovered-refusals')) {
        for (let index = 1; index <= 28; index++) {
          const added = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
            args: { name: 'Folder ' + index }, operation_id: 'folder-1865-scroll-' + index });
          assert.equal(added.status, 'committed');
        }
      }
      const parents = [parentId];
      let followingFolder;
      if (checkDepthPaths) {
        for (let depth = 2; depth <= 8; depth++) {
          const nested = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
            args: { name: 'Depth ' + depth, parent_id: parents.at(-1) }, operation_id: 'folder-1865-depth-' + depth });
          assert.equal(nested.status, 'committed');
          parents.push(nested.result.folder.id);
        }
        const sibling = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
          args: { name: 'Following folder' }, operation_id: 'folder-1865-following' });
        assert.equal(sibling.status, 'committed');
        followingFolder = sibling.result.folder.id;
      }
      let requestChanged = 0;
      let reloadPhase = 'before-reload';
      page.on('pageerror', error => {
        row.faults.push(error.message);
        if (checkReload) (row.pageErrors ??= []).push({ phase: reloadPhase, stack: error.stack });
      });
      const pendingRequests = new Set();
      if (checkReload) {
        page.on('request', request => {
          if (!/\/api\/(view|command)$/.test(request.url())) return;
          pendingRequests.add(request);
          requestChanged = Date.now();
        });
        for (const event of ['requestfinished', 'requestfailed']) {
          page.on(event, request => {
            if (!pendingRequests.delete(request)) return;
            requestChanged = Date.now();
            if (event === 'requestfailed') {
              const requestBody = request.postDataJSON();
              (row.failedRequests ??= []).push({
                phase: reloadPhase, name: requestBody?.name ?? requestBody?.kind, error: request.failure()?.errorText,
              });
            }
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
      if (headerProbe) {
        await press(rootAdd);
        await editor.waitFor();
        row.renameHeader = await probeStickyRename(editor);
        await page.screenshot({ path: join(output, 'rename-header-' + width + '.png') });
        assert.ok(row.renameHeader.sticky && row.renameHeader.field, JSON.stringify(row.renameHeader));
        assert.deepEqual(row.faults, []);
        continue;
      }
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
        if (expectedRejection?.kind === request.kind) {
          const rejection = expectedRejection;
          expectedRejection = null;
          if (request.kind === 'folder.rename') {
            const other = await control({ method: 'folder', kind: request.kind, target: request.target,
              args: { name: 'Name saved elsewhere' }, expected: { folder_revision: request.expected.folder_revision },
              operation_id: 'competing-' + request.operation_id });
            assert.equal(other.status, 'committed');
          }
          const result = await route.fetch();
          const receipt = await result.json();
          assert.equal(receipt.status, 'rejected');
          assert.equal(receipt.error.code, rejection.code);
          assert.equal(receipt.recorded, true);
          rejection.receipt.resolve(receipt);
          if (rejection.deliver) return route.fulfill({ response: result });
          unknownOperation = { instance_id: request.instance_id, operation_id: request.operation_id,
            status: 'unknown', recorded: false };
          return route.fulfill({ status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED' } } });
        }
        if (request.kind === 'folder.create' && unconfirmNext) {
          unconfirmNext = false;
          unknownOperation = { instance_id: request.instance_id, operation_id: request.operation_id,
            status: 'unknown', recorded: false };
          const result = await route.fetch();
          const committed = await result.json();
          assert.equal(committed.status, 'committed');
          if (phase === 'recovered-create-rename') row.lostCreate = committed.result.folder.id;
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
      if (phase === 'nested-refusal' || phase === 'narrow-root-refusal') {
        const nested = phase === 'nested-refusal';
        if (!nested && !phone) {
          const handle = await page.locator('.rail-resize').boundingBox();
          await page.mouse.move(handle.x + handle.width / 2, handle.y + 50);
          await page.mouse.down();
          await page.mouse.move(190, handle.y + 50, { steps: 8 });
          await page.mouse.up();
          assert.equal(await page.locator('#rail').evaluate(rail => rail.offsetWidth), 200);
        }
        const first = Promise.withResolvers(), second = Promise.withResolvers();
        gates.push(first, second);
        refusalGate = first;
        const create = () => page.waitForRequest(request =>
          request.url().endsWith('/api/command') && request.postDataJSON().kind === 'folder.create');
        const pendingFirst = create();
        const addButton = nested ? nestedAdd : rootAdd;
        assert.equal(await add(addButton), true);
        await page.keyboard.insertText('Willow');
        const refusedId = (await pendingFirst).postDataJSON().operation_id;
        hold = ({ kind }) => kind === 'folder.create' ? second.promise : undefined;
        const pendingSecond = create();
        assert.equal(await add(addButton), true);
        await page.keyboard.insertText('Orchard');
        const orchard = await editor.elementHandle();
        const position = () => orchard.evaluate(async field => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          let port = field.parentElement;
          while (port && !['auto', 'scroll'].includes(getComputedStyle(port).overflowY)) port = port.parentElement;
          const bounds = field.getBoundingClientRect();
          return {
            x: bounds.x, y: bounds.y, fieldBottom: bounds.bottom,
            footTop: document.querySelector('#rail > .rail-foot').getBoundingClientRect().top,
            footBottom: document.querySelector('#rail > .rail-foot').getBoundingClientRect().bottom,
            railPadding: getComputedStyle(document.querySelector('#rail')).paddingBottom,
            hit: document.elementFromPoint(bounds.x + bounds.width / 2, bounds.bottom - 2) === field,
            scroller: port.className, scroll: port.scrollTop, limit: port.scrollHeight - port.clientHeight,
            focused: document.activeElement === field, text: field.value,
            start: field.selectionStart, end: field.selectionEnd,
          };
        });
        const before = await position();
        assert.ok(before.limit <= 1 && before.focused, 'the short list starts without scroll room');
        first.resolve();
        const retry = workspace.locator('.ol-folder-draft-retry:visible');
        await retry.waitFor();
        assert.equal(await retry.evaluate(button =>
          button.closest('.ol-folder').hasAttribute('data-folder-draft-error')), true);
        const secondId = (await pendingSecond).postDataJSON().operation_id;
        const after = await position();
        const geometry = await retry.evaluate(button => {
          const failed = button.closest('.ol-folder');
          const field = failed.querySelector('input');
          const bounds = button.getBoundingClientRect(), row = failed.getBoundingClientRect();
          const type = getComputedStyle(field), canvas = document.createElement('canvas').getContext('2d');
          canvas.font = [type.fontWeight, type.fontSize, type.fontFamily].join(' ');
          const space = field.clientWidth - parseFloat(type.paddingInlineStart) - parseFloat(type.paddingInlineEnd);
          const middle = document.elementFromPoint((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2);
          return {
            name: field.value, space, ten: canvas.measureText('0000000000').width,
            fieldBottom: field.getBoundingClientRect().bottom, buttonTop: bounds.top, buttonBottom: bounds.bottom,
            rowBottom: row.bottom, hit: button.contains(middle),
          };
        });
        row.refusalAnchor = { before, after, geometry };
        await page.screenshot({ path: join(output, phase + '-' + width + '.png') });
        assert.ok(Math.abs(after.y - before.y) < 1 && Math.abs(after.x - before.x) < 1, JSON.stringify(row.refusalAnchor));
        assert.ok(after.scroll > before.scroll, 'temporary room allows the short list to scroll');
        assert.ok(after.focused, 'the same Orchard input has focus');
        assert.equal(after.text, 'Orchard');
        assert.deepEqual([after.start, after.end], [before.start, before.end]);
        assert.equal(geometry.name, 'Willow');
        assert.ok(geometry.space >= geometry.ten, 'the refused name has room for ten characters');
        assert.ok(geometry.buttonTop >= geometry.fieldBottom - 1 && geometry.buttonBottom <= geometry.rowBottom + 1,
          'Try again is below the field and inside the row');
        assert.ok(geometry.hit, 'Try again is exposed to a pointer or touch');
        assert.ok(after.hit && after.fieldBottom <= after.footTop, 'the next editor is exposed through its lower edge');
        assert.ok(Math.abs(after.footBottom - before.footBottom) < 1, 'the account footer stays at the bottom');
        assert.equal(row.commands.filter(request => request.kind === 'folder.create').length, 2, 'no automatic resend');
        await press(retry);
        await retry.waitFor({ state: 'hidden' });
        assert.equal(await workspace.locator('[data-folder-draft-error]').count(), 0);
        const cleared = await position();
        row.refusalAnchor.cleared = cleared;
        assert.ok(cleared.hit && Math.abs(cleared.footBottom - before.footBottom) < 1, 'retry leaves the next editor clear');
        assert.ok(Math.abs(cleared.y - before.y) < 1 && Math.abs(cleared.x - before.x) < 1,
          JSON.stringify(row.refusalAnchor));
        assert.equal(cleared.text, 'Orchard');
        const retried = command('folder.create', request =>
          request.operation_id !== refusedId && request.operation_id !== secondId);
        second.resolve();
        assert.equal((await (await retried).json()).status, 'committed');
        await workspace.getByText('Willow', { exact: true }).waitFor();
        const writes = row.commands.filter(request => request.kind === 'folder.create');
        assert.equal(writes.length, 3);
        assert.equal(new Set(writes.map(request => request.operation)).size, 3);
        assert.ok(writes.every(request => (request.args.parent_id ?? null) === (nested ? parentId : null)));
        assert.deepEqual(row.faults, []);
        continue;
      }
      if (checkReload) {
        const folderRow = id => workspace.locator(`.ol-folder[data-folder-id="${id}"]`);
        const requestsQuiet = () => !pendingRequests.size && Date.now() - requestChanged >= 500;
        const loadingRows = workspace.locator('.ol-folder-loading:visible, .rail-topic-pending:visible');
        const waitForFolderLoads = async () => {
          const deadline = Date.now() + 8000;
          while (Date.now() < deadline && (!requestsQuiet() || await loadingRows.count())) await delay(25);
          const remaining = await loadingRows.count();
          assert.ok(requestsQuiet() && remaining === 0,
            'the recovered folder must finish loading: ' + JSON.stringify({ remaining, pendingRequests: pendingRequests.size }));
          return remaining;
        };
        const forceReload = async () => {
          // Leave the result unconfirmed while the old page's transport settles.
          const deadline = Date.now() + 5000;
          while (!requestsQuiet() && Date.now() < deadline) await delay(25);
          assert.ok(requestsQuiet(), 'the old page has no requests left in flight');
          reloadPhase = 'reloading';
          await page.reload({ waitUntil: 'domcontentloaded' });
          await page.locator('body[data-ready=true]').waitFor();
          if (phone && !await page.locator('#outline').isVisible()) await page.locator('#rail-open').tap();
          if (await disclosure.getAttribute('aria-expanded') === 'false') await press(disclosure);
          reloadPhase = 'after-reload';
        };
        const checkRetry = async (retryRow, name, message, frame) => {
          const retry = retryRow.locator(':scope > .ol-folder-draft-error:not([hidden]) > button.ol-folder-draft-retry');
          await retry.waitFor({ timeout: 6000 });
          assert.equal(await retry.count(), 1);
          assert.equal(await retry.textContent(), 'Try again');
          assert.equal(await retryRow.locator('input[aria-label="Folder name"]').inputValue(), name);
          assert.equal(await retry.getAttribute('aria-description'), message);
          const reason = retryRow.locator(':scope > .ol-folder-draft-error [role="status"]');
          assert.equal(await reason.count(), 1);
          assert.match(await reason.textContent(), /Couldn’t (add|rename to) “.+”\./);
          assert.ok((await reason.textContent()).endsWith(message));
          assert.equal(await page.locator('.kept-dossier-toast').filter({ hasText: message }).count(), 0);
          if (frame === 'folder.rename') {
            const afterScroll = await loadingRows.count();
            // Scrolling into view can trigger lazy reads after the header probe.
            const beforeCapture = await waitForFolderLoads();
            row.recoveryLoading = { afterScroll, beforeCapture, pendingRequests: pendingRequests.size };
          }
          await page.screenshot({ path: join(output, frame + '-' + width + '.png') });
          if (frame === 'folder.rename') {
            row.recoveryLoading.afterCapture = await loadingRows.count();
            assert.equal(row.recoveryLoading.afterCapture, 0, 'loading reappeared while capturing Rename');
          }
          return retry;
        };
        const freshRetry = async (kind, rejected, retry, name, folderId) => {
          const retried = command(kind, request => request.operation_id !== rejected.operation_id);
          await press(retry);
          const response = await retried;
          const answer = await response.json();
          assert.equal(answer.status, kind === 'folder.create' ? 'rejected' : 'committed');
          if (kind === 'folder.rename') {
            const request = response.request().postDataJSON();
            assert.equal(request.target.folder_id, folderId);
            assert.equal(request.expected.folder_revision, rejected.error.current_versions.folder_revision);
            assert.equal(answer.result.folder.id, folderId);
            assert.equal(answer.result.folder.name, name);
          }
          return answer.status;
        };
        if (phase === 'recovered-create-rename') {
          const name = 'Alder Grove';
          unconfirmNext = true;
          assert.equal(await add(rootAdd), true);
          await page.keyboard.insertText(name);
          await page.keyboard.press('Enter');
          await workspace.locator('button.ol-folder-draft-status:visible').waitFor();
          const creationId = unknownOperation.operation_id;
          const receipt = Promise.withResolvers();
          expectedRejection = { kind: 'folder.rename', code: 'REVISION_CONFLICT', receipt, deliver: true };
          unknownOperation = null;
          await forceReload();
          const rejected = await Promise.race([receipt.promise, delay(12000, null, { ref: false })]);
          assert.ok(rejected, 'the queued Rename reached Core and was rejected');
          const rename = row.commands.find(request => request.operation === rejected.operation_id);
          const folderId = rename.target.folder_id;
          assert.equal(folderId, row.lostCreate, 'the queued Rename targets the recovered folder');
          assert.equal(rename.args.name, name);
          row.queuedRename = { creationId, folderId, name, rejected };
          const retryRow = folderRow(folderId).and(workspace.locator('[data-folder-draft]'));
          const retry = await checkRetry(retryRow, name, rejected.error.message, 'queued-rename');
          assert.ok(reconciled.includes(creationId), 'recovery checked the original Create');
          assert.equal(row.commands.filter(request => request.kind === 'folder.create').length, 1);
          assert.equal(row.commands.filter(request => request.kind === 'folder.rename').length, 1);
          row.queuedRename.retryStatus = await freshRetry('folder.rename', rejected, retry, name, folderId);
          assert.equal(row.commands.filter(request => request.kind === 'folder.create').length, 1);
          assert.equal(row.commands.filter(request => request.kind === 'folder.rename').length, 2);
          assert.deepEqual(row.faults, []);
          continue;
        }
        const deepDraft = workspace.locator('.ol-folder[data-folder-draft]:not([data-folder-id])');
        const checkDepth = async frame => {
          const geometry = await deepDraft.evaluate(async (draft, siblingId) => {
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const input = draft.querySelector('input');
            const retry = draft.querySelector('.ol-folder-draft-retry');
            const type = getComputedStyle(input);
            const canvas = document.createElement('canvas').getContext('2d');
            canvas.font = [type.fontWeight, type.fontSize, type.fontFamily].join(' ');
            const space = input.clientWidth - parseFloat(type.paddingInlineStart) - parseFloat(type.paddingInlineEnd);
            const ten = canvas.measureText('0000000000').width;
            const field = input.getBoundingClientRect();
            const button = retry.getBoundingClientRect();
            const outline = draft.closest('#outline').getBoundingClientRect();
            const outcome = draft.closest('.ol-outcome');
            const topic = outcome.querySelector('a[data-topic-id="folder-1865"]');
            const sibling = outcome.querySelector('[data-folder-id="' + siblingId + '"] > .ol-folder-name');
            return { space, ten, fieldBottom: field.bottom, buttonTop: button.top,
              buttonBottom: button.bottom, rowBottom: draft.getBoundingClientRect().bottom,
              topicTop: topic?.getBoundingClientRect().top ?? null,
              siblingTop: sibling?.getBoundingClientRect().top ?? null,
              rightOverflow: Math.max(field.right, button.right) - outline.right };
          }, followingFolder);
          (row.geometry ??= {})[frame] = geometry;
          await writeFile(join(output, frame + '-' + width + '.json'), JSON.stringify(geometry, null, 2) + '\n');
          assert.ok(geometry.space >= geometry.ten, 'the name field has room for ten characters');
          assert.ok(geometry.buttonTop >= geometry.fieldBottom - 1, 'retry is under the name');
          assert.ok(geometry.buttonBottom <= geometry.rowBottom + 1, 'retry is inside its row');
          assert.ok(geometry.topicTop !== null && geometry.buttonBottom <= geometry.topicTop + 1,
            'retry stays above the following topic');
          assert.ok(geometry.siblingTop !== null && geometry.buttonBottom <= geometry.siblingTop + 1,
            'retry stays above the following folder');
          assert.ok(geometry.rightOverflow <= 1, 'both controls fit within the outline');
          await folderRow(followingFolder).locator(':scope > .ol-folder-name').click({ trial: true, timeout: 2000 });
          await workspace.locator('a[data-topic-id="folder-1865"]').first().click({ trial: true, timeout: 2000 });
        };
        const expandedPosition = child => child.evaluate(heading => {
          const parent = heading.closest('.ol-folder-body').parentElement;
          const title = parent.querySelector(':scope > .ol-folder-name').getBoundingClientRect();
          const retry = parent.querySelector(':scope > .ol-folder-draft-error:not([hidden]) > button');
          const button = retry?.getBoundingClientRect();
          return { headingHeight: title.height, retryHeight: button?.height,
            retryBottom: button?.bottom, childTop: heading.getBoundingClientRect().top,
            firstChildOffset: heading.getBoundingClientRect().top - title.top,
            followingRowOffset: parent.nextElementSibling.getBoundingClientRect().top - title.top };
        });
        const recoverRejection = async ({ kind, code, name, start, parentId }) => {
          const receipt = Promise.withResolvers();
          expectedRejection = { kind, code, receipt };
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
          if (expandedRecovery) {
            const folderId = original.target.folder_id;
            for (let i = 1; i <= 3; i++) {
              const child = await control({ method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
                args: { name: 'Child ' + i, parent_id: folderId }, operation_id: 'expanded-rename-child-' + i });
              assert.equal(child.status, 'committed');
            }
            const heading = folderRow(folderId).locator(':scope > .ol-folder-name');
            await heading.press('Space');
            // Check disclosure after the keyboard tree has also repainted.
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            assert.equal(await heading.getAttribute('aria-expanded'), 'true');
          }
          const checkedBeforeReload = reconciled.filter(id => id === rejected.operation_id).length;
          unknownOperation = null;
          await forceReload();
          const retryRow = workspace.locator(kind === 'folder.create'
            ? '.ol-folder[data-folder-draft]:not([data-folder-id])'
            : `.ol-folder[data-folder-draft][data-folder-id="${original.target.folder_id}"]`);
          if (kind === 'folder.rename') {
            await retryRow.waitFor();
            if (phone && !expandedRecovery) {
              const field = retryRow.getByRole('textbox', { name: 'Folder name', exact: true });
              row.renameHeader = await probeStickyRename(field);
              await page.screenshot({ path: join(output, 'recovered-rename-header-' + width + '.png') });
              const { sticky, field: fieldOverlap, retry: retryOverlap } = row.renameHeader;
              assert.ok(sticky && fieldOverlap?.headerOnTop && (retryOverlap?.headerOnTop || retryOverlap?.closeOnTop),
                JSON.stringify(row.renameHeader));
              await retryRow.evaluate(async row => {
                row.scrollIntoView({ block: 'center', behavior: 'instant' });
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
              });
            }
          }
          if (expandedRecovery) {
            const child = retryRow.locator(':scope > .ol-folder-body .ol-folder-name').first();
            await child.waitFor();
            row.expandedRetryBeforeQuiet = { ...await expandedPosition(child), loading: await loadingRows.count() };
            await child.click({ trial: true });
          }
          const retry = await checkRetry(retryRow, name, rejected.error.message, kind);
          if (expandedRecovery) {
            const child = retryRow.locator(':scope > .ol-folder-body .ol-folder-name').first();
            assert.equal(await loadingRows.count(), 0);
            row.expandedRetry = await expandedPosition(child);
            assert.ok(row.expandedRetry.retryBottom <= row.expandedRetry.childTop + 1,
              'Retry stays above the first child: ' + JSON.stringify(row.expandedRetry));
            if (phone) assert.ok(row.expandedRetry.retryHeight >= 44, 'the touch Retry target is 44 px tall');
          }
          if (kind === 'folder.create') await checkDepth('restored-create');
          if (parentId) {
            assert.equal(await retryRow.evaluate(row => row.parentElement.closest('[data-folder-id]')?.dataset.folderId),
              parentId, 'recovered Create stays under the requested parent');
          }
          assert.ok(reconciled.filter(id => id === rejected.operation_id).length > checkedBeforeReload,
            'reload looked up the original write');
          assert.equal(row.commands.slice(first).filter(request => request.kind === kind).length, 1, 'no automatic resend');
          row[kind].retryStatus = await freshRetry(kind, rejected, retry, name, original.target.folder_id);
          if (expandedRecovery) {
            await retry.waitFor({ state: 'hidden' });
            await waitForFolderLoads();
            const expanded = folderRow(original.target.folder_id);
            const child = expanded.locator(':scope > .ol-folder-body .ol-folder-name').first();
            const cleared = row.expandedRetryCleared = await expandedPosition(child);
            for (const field of ['headingHeight', 'firstChildOffset', 'followingRowOffset']) {
              assert.ok(Math.abs(cleared[field] - row.expandedRetry[field]) < 1,
                field + ' stays in place when Retry clears');
            }
            await page.screenshot({ path: join(output, 'folder.rename-cleared-' + width + '.png') });
          }
        };
        const startDeep = async () => {
          for (const id of parents) {
            const heading = folderRow(id).locator(':scope > .ol-folder-name');
            if (await heading.getAttribute('aria-expanded') !== 'false') continue;
            if (phone) await press(heading);
            else await heading.press('Space');
          }
          const leaf = folderRow(parents.at(-1));
          const heading = leaf.locator(':scope > .ol-folder-name');
          const nestedAdd = leaf.locator(':scope > .ol-folder-actions .ol-new-folder');
          if (phone) await press(nestedAdd);
          else {
            await heading.focus();
            await nestedAdd.press('Enter');
          }
        };
        const name = 'Willow Grove';
        if (phase === 'local-refusals') {
          const localGate = Promise.withResolvers();
          gates.push(localGate);
          hold = ({ kind }) => kind === 'folder.create' ? localGate.promise : undefined;
          await startDeep();
          await editor.waitFor();
          await page.keyboard.insertText(name);
          await page.keyboard.press('Enter');
          const refused = command('folder.create');
          localGate.resolve();
          const localReceipt = await (await refused).json();
          assert.equal(localReceipt.status, 'rejected');
          assert.equal(localReceipt.error.code, 'FOLDER_DEPTH');
          const retry = await checkRetry(deepDraft, name, localReceipt.error.message, 'local-create');
          assert.equal(await editor.inputValue(), name, 'the rejected name remains focused');
          await checkDepth('local-create');
          if (!phone) {
            await page.evaluate(() => {
              document.documentElement.style.setProperty('--rail-w', '200px');
              document.documentElement.setAttribute('data-rail-w', '');
            });
            await checkDepth('local-create-200px-rail');
            await page.screenshot({ path: join(output, 'local-create-200px-rail.png') });
          }
          assert.equal(await freshRetry('folder.create', localReceipt, retry, name), 'rejected');
          await checkRetry(deepDraft, name, localReceipt.error.message, 'local-retry');
          assert.equal(row.commands.filter(request => request.kind === 'folder.create').length, 2);
          assert.deepEqual(row.faults, []);
          continue;
        }
        if (!expandedRecovery) {
          await recoverRejection({ kind: 'folder.create', code: 'FOLDER_DEPTH', name,
            start: startDeep, parentId: parents.at(-1) });
        }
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
      if (checkReload) {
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
