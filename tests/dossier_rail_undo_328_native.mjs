import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', mode] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const viewports = mode === 'five-closes' ? [[1440, 'dark']] : [[1280, 'light'], [390, 'dark']];
  for (const [width, colorScheme] of viewports) {
    const phone = width === 390;
    const topic_id = `rail-undo-${width}`;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(12000);
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Undo desk' }] });
    let serial = 0;
    const commit = async request => {
      const receipt = await control({ topic_id, operation_id: `${topic_id}-${++serial}`, ...request });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, join = false) => commit({ method: 'agent_message', sender: agent, source: 'topic', body, read: true, join,
      divergence_reason: 'An independent Undo test dossier.' });
    const creek = await post('Creek crossing', true);
    const trail = await post('North trail');
    const marker = await post('Survey marker');
    const journal = phone ? null : await post('Field journal');
    const map = phone ? null : await post('Survey map');
    if (journal) await commit({ method: 'agent_message', sender: agent, reply_to: journal.message_id, read: true,
      reply_without_quote: 'Fixture reply.', body: 'A reply makes the journal a feed dossier.' });
    const writes = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/command') writes.push(request.postDataJSON());
    });
    const after = async (kind, act) => {
      const response = page.waitForResponse(reply => new URL(reply.url()).pathname === '/api/command' &&
        reply.request().postDataJSON()?.kind === kind);
      await act();
      const answer = await response;
      return { request: answer.request().postDataJSON(), receipt: await answer.json() };
    };
    await page.goto(`${origin}/?topic=${topic_id}`);
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#things-open').tap();
    const rail = page.locator('#things');
    const row = dossier => rail.locator(`button[data-open-dossier="${dossier.message_id}"]`);
    const notice = page.locator('.toast-tray > .dossier-set-notice');
    const railUndo = () => row(marker).press('Meta+z');
    const archive = async () => {
      if (await row(trail).getAttribute('data-kept') === null) {
        const closed = await after('stack.aside', () => row(trail).press('Meta+ArrowRight'));
        assert.equal(closed.receipt.status, 'committed');
        assert.equal(closed.request.args.keep, true);
        await row(trail).and(rail.locator('[data-kept]')).waitFor();
      }
      return after('stack.batch', () => row(trail).press('Meta+ArrowRight'));
    };
    const trash = () => after('stack.batch', () => row(creek).press('Meta+Backspace'));

    if (mode === 'five-closes') {
      const dossiers = [[creek, 'Creek crossing'], [trail, 'North trail'], [marker, 'Survey marker'],
        [journal, 'Field journal'], [map, 'Survey map']];
      const tray = page.locator('.toast-tray');
      for (const [dossier] of dossiers) {
        const closed = await after('stack.aside', () => row(dossier).press('Meta+ArrowRight'));
        assert.equal(closed.receipt.status, 'committed');
        assert.equal(closed.request.target.message_id, dossier.message_id);
        assert.equal(closed.request.args.keep, true);
        await row(dossier).and(rail.locator('[data-kept]')).waitFor();
      }
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const names = await tray.locator('.kept-dossier-toast > [role=status]').evaluateAll(statuses =>
        statuses.map(status => status.getAttribute('aria-label')));
      assert.deepEqual(names, dossiers.slice(-3).map(([, name]) => `Closed “${name}”`), 'the tray shows the latest three closes');
      await page.screenshot({ path: join(out, `${engine}-five-closes.png`) });
      for (const [dossier] of dossiers.reverse()) {
        const reopened = await after('stack.aside', () => page.locator('#open-dossiers-count').press('Meta+z'));
        assert.equal(reopened.receipt.status, 'committed');
        assert.equal(reopened.request.target.message_id, dossier.message_id);
      }
      await page.close();
      console.log(`${engine}: the three latest closes show, and keyboard Undo reopens all five newest first.`);
      continue;
    }

    const filed = await archive();
    assert.equal(filed.receipt.status, 'committed');
    await row(trail).waitFor({ state: 'detached' });
    const removed = await trash();
    assert.equal(removed.receipt.status, 'committed');
    await row(creek).waitFor({ state: 'detached' });
    assert.notEqual(await row(marker).getAttribute('aria-selected'), 'true');
    const undoTrash = await after('stack.batch_undo', railUndo);
    assert.equal(undoTrash.receipt.status, 'committed');
    assert.equal(undoTrash.request.target.operation_id, removed.request.operation_id);
    await notice.getByText('Took “Creek crossing” out of Trash', { exact: true }).waitFor();
    await row(creek).waitFor();
    await rail.getByText('Loading archives…', { exact: true }).waitFor({ state: 'hidden' });
    await page.screenshot({ path: join(out, `${width}-${colorScheme}-trash-undo.png`) });
    const undoArchive = await after('stack.batch_undo', railUndo);
    assert.equal(undoArchive.receipt.status, 'committed');
    assert.equal(undoArchive.request.target.operation_id, filed.request.operation_id);
    await row(trail).and(rail.locator('[data-kept]')).waitFor();
    await notice.getByText('Brought back “North trail”', { exact: true }).waitFor({ state: 'hidden' });
    await rail.getByText('Loading archives…', { exact: true }).waitFor({ state: 'hidden' });
    await page.screenshot({ path: join(out, `${width}-${colorScheme}-archive-undo.png`) });

    await row(creek).click({ modifiers: ['Meta', 'Shift'] });
    await row(creek).click({ modifiers: ['Meta', 'Shift'] });
    await row(trail).press('Space');
    const setTrash = await after('stack.batch', () => row(trail).press('Meta+Backspace'));
    assert.equal(setTrash.receipt.status, 'committed');
    assert.deepEqual(new Set(setTrash.request.args.targets.map(target => target.message_id)),
      new Set([creek.message_id, trail.message_id]));
    await row(trail).waitFor({ state: 'detached' });
    const editor = page.locator('#rail-undo-editor');
    await rail.evaluate(node => {
      const field = document.createElement('input');
      field.id = 'rail-undo-editor';
      node.querySelector('.things-head').append(field);
    });
    await editor.press('Meta+z');
    assert.equal(writes.filter(request => request.kind === 'stack.batch_undo').length, 2);
    await editor.evaluate(node => node.remove());
    const undoSet = await after('stack.batch_undo', railUndo);
    assert.equal(undoSet.receipt.status, 'committed');
    assert.equal(undoSet.request.target.operation_id, setTrash.request.operation_id);
    await notice.getByText('Took 2 dossiers out of Trash', { exact: true }).waitFor();
    await row(trail).waitFor();

    if (journal) {
      const feedSelector = `#messages .reply-stack[data-stack="${journal.message_id}"] > .stack-toggle`;
      const feedRow = page.locator(feedSelector);
      await feedRow.hover();
      await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), feedSelector);
      const single = await after('stack.aside', () => page.keyboard.press('Meta+ArrowRight'));
      assert.equal(single.receipt.status, 'committed');
      const undone = await after('stack.aside', railUndo);
      assert.equal(undone.receipt.status, 'committed');
      assert.equal(undone.request.expected.aside_revision, single.receipt.result.aside_revision);
      assert.equal(single.request.args.keep, true);
      assert.equal(undone.receipt.result.through, null);
      await feedRow.waitFor();

      const swipeMap = async () => {
        await row(map).hover();
        const box = await row(map).boundingBox();
        await page.mouse.wheel(-105, 0);
        await page.mouse.move(box.x + 25, box.y + box.height / 2);
      };
      const refuseSwipe = route => {
        const request = route.request().postDataJSON();
        if (request.kind === 'stack.batch' && request.args.act === 'stack.aside' &&
            request.args.targets[0]?.message_id === map.message_id) {
          request.args.targets[0].revision++;
          return route.continue({ postData: request });
        }
        return route.continue();
      };
      await page.route('**/api/command', refuseSwipe);
      const refusal = await after('stack.batch', swipeMap);
      await page.unroute('**/api/command', refuseSwipe);
      assert.equal(refusal.receipt.status, 'rejected');
      const failure = page.locator('.toast-tray > .kept-dossier-toast[data-tone="trouble"]');
      await failure.waitFor();
      // A second wheel gesture starts after the swipe handler's quiet period.
      await setTimeout(265);
      const swiped = await after('stack.batch', swipeMap);
      const success = page.locator('.toast-tray > .kept-dossier-toast').getByRole('status', { name: 'Archived “Survey map”', exact: true });
      await success.waitFor();
      assert.equal(await failure.isVisible(), true, 'the next Archive leaves the prior failure visible');
      await page.screenshot({ path: join(out, `${width}-refusal-and-archive.png`) });
      assert.equal(swiped.receipt.status, 'committed');
      await row(map).waitFor({ state: 'detached' });
      const undoSwipe = await after('stack.batch_undo', railUndo);
      assert.equal(undoSwipe.receipt.status, 'committed');
      assert.equal(undoSwipe.request.target.operation_id, swiped.request.operation_id);
      await row(map).and(rail.locator('button:not([data-kept])')).waitFor();

      const olderCommitted = Promise.withResolvers(), releaseOlder = Promise.withResolvers();
      const holdRailArchive = async route => {
        const request = route.request().postDataJSON();
        if (request.kind !== 'stack.batch' || request.args.act !== 'stack.aside') return route.continue();
        const response = await route.fetch();
        olderCommitted.resolve((await response.json()).status);
        await releaseOlder.promise;
        await route.fulfill({ response });
      };
      await page.route('**/api/command', holdRailArchive);
      const older = archive();
      older.catch(() => {});
      let newer;
      try {
        assert.equal(await Promise.race([olderCommitted.promise, setTimeout(6000, 'missing', { ref: false })]), 'committed');
        await feedRow.hover();
        await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), feedSelector);
        newer = await after('stack.aside', () => page.keyboard.press('Meta+ArrowRight'));
        assert.equal(newer.receipt.status, 'committed');
      } finally {
        releaseOlder.resolve();
      }
      const olderRail = await older;
      await page.unroute('**/api/command', holdRailArchive);
      const undoNewer = await after('stack.aside', railUndo);
      assert.equal(undoNewer.receipt.status, 'committed');
      assert.equal(undoNewer.request.target.message_id, journal.message_id);
      assert.equal(undoNewer.request.expected.aside_revision, newer.receipt.result.aside_revision);
      const undoOlder = await after('stack.batch_undo', railUndo);
      assert.equal(undoOlder.receipt.status, 'committed');
      assert.equal(undoOlder.request.target.operation_id, olderRail.request.operation_id);
      await row(trail).waitFor();
    }

    const stale = await archive();
    assert.equal(stale.receipt.status, 'committed');
    await row(trail).waitFor({ state: 'detached' });
    await commit({ method: 'stack_act', sender: actor, message_id: trail.message_id,
      kind: 'stack.aside', args: { through: null } });
    const refusedUndo = await after('stack.batch_undo', railUndo);
    assert.equal(refusedUndo.request.target.operation_id, stale.request.operation_id);
    assert.equal(refusedUndo.receipt.status, 'rejected');
    await notice.getByText(/Nothing changed/).waitFor();
    await row(trail).waitFor();

    const refuseTrash = route => {
      const request = route.request().postDataJSON();
      if (request.kind === 'stack.batch' && request.args.act === 'stack.trash') {
        request.args.targets[0].revision++;
        return route.continue({ postData: request });
      }
      return route.continue();
    };
    await page.route('**/api/command', refuseTrash);
    const refusedAct = await trash();
    assert.equal(refusedAct.receipt.status, 'rejected');
    await notice.getByText(/Nothing changed/).waitFor();
    const before = writes.filter(request => request.kind === 'stack.batch_undo').length;
    await railUndo();
    await row(creek).waitFor();
    assert.equal(writes.filter(request => request.kind === 'stack.batch_undo').length, before,
      'a refused Trash never adds a batch Undo');
    await page.close();
    console.log(`${engine} ${width} ${colorScheme}: newest-first rail Undo, stale receipt and refused act passed.`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
