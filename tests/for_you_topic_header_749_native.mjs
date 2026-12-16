import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const cases = [
  ['bookends-light', chromium, 1280, 'light'],
  ['paper-dark', chromium, 1280, 'dark'],
  ['phone-light', webkit, 390, 'light'],
  ['phone-dark', webkit, 390, 'dark'],
  ['open-row-desktop', chromium, 1280, 'light'],
  ['open-row-phone', webkit, 390, 'dark'],
  ['open-row-single-desktop', chromium, 1280, 'light'],
  ['open-row-single-check', chromium, 1280, 'light'],
  ['dismissed-row-desktop', chromium, 1280, 'light'],
  ['dismissed-row-phone', webkit, 390, 'dark'],
  ['short-dock', chromium, 1280, 'light'],
  ['partial-count', chromium, 1280, 'light'],
  ['moved-reply', chromium, 1280, 'light'],
  ['global-draft', chromium, 1280, 'light'],
  ['combined-anchors', chromium, 1280, 'light'],
  ['auto-page-refresh', chromium, 1280, 'light'],
  ['kept-desktop', chromium, 1280, 'light'],
  ['kept-phone', webkit, 390, 'dark'],
];
const results = [];

async function checkDismissedWait({ label, page, fixture, origin, phone }) {
  const { preview, popped, checking, opened } = await fixture.control({ method: 'dismissed-wait-header' });
  const firstCardBeforeRefresh = [];
  let completeReadStarted = false;
  await page.route('**/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (args?.topic_id !== 't1') return route.continue();
    if (!completeReadStarted && name === 'topic_dossier_counts') {
      firstCardBeforeRefresh.push(await page.locator('#messages .message-card').first().isVisible());
      if (phone && firstCardBeforeRefresh.length === 1)
        return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_BUSY', message: 'Fixture read unavailable' } } });
      completeReadStarted = true;
    } else if (!completeReadStarted && ['topic_opening', 'topic_unread'].includes(name)) {
      const response = await route.fetch();
      const body = await response.json();
      const counts = name === 'topic_opening' ? body.feed?.counts : body.agent_attention;
      if (counts) delete counts.waiting_roots;
      return route.fulfill({ response, json: body });
    }
    return route.continue();
  });
  const recovered = phone ? page.waitForResponse(response => response.ok() &&
    response.url().endsWith('/api/view') && response.request().postDataJSON()?.name === 'topic_dossier_counts') : null;
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const header = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
  const panel = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
  const activate = control => phone ? control.tap() : control.click();
  const row = root => panel.locator(`[data-dossier="${root}"]`);
  const waiting = number => header.and(page.locator(`[aria-label="${phone ? `For you · ${number}` : `${number} for you`}"]`)).waitFor();
  const tally = number => panel.locator(phone ? '#for-you-sheet-title' : '.floating-window-name').filter({
    hasText: new RegExp(`^For you · ${number}$`),
  }).waitFor();
  const railFilter = page.locator('#outline-only-waiting');
  const railTally = number => railFilter.locator('.n').filter({
    hasText: new RegExp(`^${number}$`),
  }).waitFor({ state: 'attached' });

  await waiting(4);
  if (recovered) await recovered;
  await page.waitForFunction(() => document.querySelector('#messages .message-card')?.getClientRects().length);
  const openedCard = page.locator(`#messages .reply-stack[data-dossier="${opened}"]`);
  await openedCard.evaluate(section => scrollBy(0, section.getBoundingClientRect().top - innerHeight / 4));
  if (phone) await header.and(page.locator('[aria-haspopup="dialog"]')).waitFor();
  await activate(header);
  await tally(4);
  await row(opened).getByText('open now', { exact: true }).waitFor();
  if (!phone) {
    await row(popped).locator('.for-you-pop').click();
    await row(popped).getByRole('button', { name: /^popped out/ }).waitFor();
    await waiting(4);
    await tally(4);
  }

  await activate(row(checking).getByRole('button', { name: 'Ask if still needed' }));
  await panel.getByText('Checking · 1', { exact: true }).waitFor();
  await waiting(3);
  await tally(3);
  const feedback = "Asked Builder if it's still needed";
  await row(checking).getByText(feedback, { exact: false }).waitFor();
  await page.screenshot({ path: join(output, label + '-still-needed.png') });
  await row(checking).waitFor({ state: 'detached' });

  await railTally(3);
  await page.screenshot({ path: join(output, label + '-before-dismissal.png') });
  const hide = row(preview).locator('button.for-you-dismiss');
  assert.equal(await hide.getAttribute('aria-label'), 'Hide this dossier until its cover changes');
  await activate(hide);
  await row(preview).waitFor({ state: 'detached' });
  await waiting(2);
  await tally(2);
  await railTally(3);
  assert.equal(await panel.getByText(feedback, { exact: false }).count(), 0);
  await panel.getByText('Checking · 1', { exact: true }).waitFor();
  await page.screenshot({ path: join(output, label + '-dismissed.png') });

  await fixture.control({ method: 'dismissed-wait-revise', root: preview });
  await row(preview).waitFor({ state: 'visible' });
  await waiting(3);
  await tally(3);
  assert.deepEqual(firstCardBeforeRefresh, phone ? [true, true] : [true]);
  await page.screenshot({ path: join(output, label + '.png') });
  return { label, broaderThanFirstDossierPage: true, totals: [4, 3, 2, 3], railBeforeAndAfterDismissal: [3, 3], firstCardBeforeRefresh: true,
    openedRetained: true, poppedRetained: !phone, checkingListed: true, refreshRetried: phone };
}

for (const [label, launcher, width, colorScheme] of cases.filter(([name]) => name.includes(filter))) {
  const phone = launcher === webkit;
  const browser = await launcher.launch(phone ? {} : { executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    if (label.startsWith('dismissed-row-')) {
      const page = await browser.newPage({ viewport: { width, height: 880 }, colorScheme,
        hasTouch: phone, reducedMotion: 'reduce' });
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      results.push(await checkDismissedWait({ label, page, fixture, origin, phone }));
      assert.deepEqual(errors, []);
      continue;
    }
    const movedReply = label === 'moved-reply';
    const total = movedReply ? 3 : 9;
    const kept = label.startsWith('kept-');
    const globalDraft = label === 'global-draft';
    const combinedAnchors = label === 'combined-anchors';
    const partial = label === 'partial-count' || combinedAnchors;
    const openRow = label.startsWith('open-row-');
    const checkCentered = label === 'open-row-single-check';
    const singleDossier = label === 'open-row-single-desktop' || checkCentered;
    const { here, elsewhere, first } = await fixture.control(globalDraft
      ? { method: 'agent-card-waits' }
      : { method: 'for-you-topic-header', recent: partial, moved_reply: movedReply,
          mixed_defaults: openRow, single_dossier: singleDossier });
    const page = await browser.newPage({ viewport: { width, height: 880 }, colorScheme,
      hasTouch: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(12000);
    const errors = [], reads = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/view', async route => {
      const view = route.request().postDataJSON();
      if (view.name === 'for_you') reads.push(view.args);
      // The kept outcome can still have the preceding waiting snapshot.
      // Keep that wait available when the header tries to land on it.
      if (kept && view.name === 'outcome_light' && view.args.workspace_id === 'w1') {
        const response = await route.fetch();
        const light = await response.json();
        await route.fulfill({ response, json: { ...light, lead: { kind: 'completed' } } });
        return;
      }
      return route.continue();
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const surface = page.locator(phone ? '#for-you-sheet' : '.for-you-window');
    const activate = control => phone ? control.tap() : control.click();
    if (globalDraft) {
      await activate(surface.locator('.floating-window-title'));
      const retained = surface.locator(`[data-dossier="${first}"]`);
      await activate(retained.getByRole('button', { name: 'Reply…', exact: true }));
      const draft = retained.getByRole('textbox', { name: 'Reply', exact: true });
      await draft.fill('This draft stays available');
      assert.equal(await surface.locator('.for-you-scope:visible').count(), 0);
      assert.ok(reads.every(args => args.cursor == null), 'leave the original global first page open');
      await fixture.control({ method: 'outcome-team-answer', first });
      await retained.getByText('Close this reply to update the wait.').waitFor({ state: 'attached' });
      assert.equal(await draft.isVisible(), true);
      assert.equal(await draft.inputValue(), 'This draft stays available');
      assert.deepEqual(errors, []);
      results.push({ label, answeredOldestWait: true, retainedDraftVisible: true });
      continue;
    }
    const trigger = page.locator(phone ? '#phone-for-you' : '.topic-header-wait');
    if (phone) await trigger.waitFor();
    else await trigger.getByText('2', { exact: true }).waitFor();
    const topic = (await page.locator('#topic-title').textContent()).trim();
    const rows = () => surface.locator('.for-you-list-row:visible').evaluateAll(nodes => nodes.map(node => node.dataset.dossier));
    if (singleDossier) {
      const center = page.locator('#messages [data-center-dossier]:visible');
      await center.waitFor();
      const root = await center.getAttribute('data-dossier');
      assert.ok(here.includes(root));
      const reply = page.locator('#inline-center-dossier-reply textarea[id$="-writing-body"]');
      await reply.waitFor();
      const draft = 'Keep this centered reply.';
      await reply.fill(draft);
      if (checkCentered) {
        const original = await reply.elementHandle();
        const assertDraft = async () => {
          assert.equal(await reply.isVisible(), true, 'the centered Reply field stays visible');
          assert.equal(await reply.evaluate((field, former) => field === former, original), true);
          assert.equal(await reply.inputValue(), draft);
        };
        await activate(trigger);
        const row = surface.locator(`[data-dossier="${root}"][data-open-now]`);
        const check = row.getByRole('button', { name: 'Ask if still needed', exact: true });
        const refusal = 'This fixture refused the check.';
        for (const refuse of [true, false]) {
          const { promise: held, resolve: release } = Promise.withResolvers();
          const intercept = async route => {
            const request = route.request().postDataJSON();
            if (request.kind !== 'for_you.check') return route.continue();
            await held;
            if (!refuse) return route.continue();
            return route.fulfill({ status: 200, json: { v: 1, instance_id: request.instance_id,
              operation_id: request.operation_id, kind: request.kind, status: 'rejected', recorded: true,
              error: { code: 'FORBIDDEN', message: refusal } } });
          };
          await page.route('**/api/command', intercept);
          try {
            await Promise.all([
              page.waitForRequest(request => request.url().endsWith('/api/command') &&
                request.postDataJSON().kind === 'for_you.check' && request.postDataJSON().target.ask_id === root),
              check.click(),
            ]);
            await assertDraft();
            release();
            if (refuse) await row.getByText(refusal, { exact: true }).waitFor();
            else await surface.getByText('Checking · 1', { exact: true }).waitFor();
            await assertDraft();
          } finally {
            release();
            await page.unroute('**/api/command', intercept);
          }
          await page.screenshot({ path: join(output, `${label}-${refuse ? 'refused' : 'committed'}.png`) });
        }
        assert.deepEqual(errors, []);
        results.push({ label, keptCenteredDraftDuringCheck: true, keptAfterRefusalAndSuccess: true });
        continue;
      }
      await page.locator('#inline-kind-message').click();
      await reply.waitFor({ state: 'hidden' });
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      await reply.waitFor({ state: 'hidden' });
      await activate(trigger);
      const row = surface.locator(`[data-dossier="${root}"]:visible`);
      await row.getByRole('button', { name: 'Yes', exact: true }).waitFor();
      assert.equal(await row.locator('.for-you-open-now').isVisible(), false);
      await row.getByRole('button', { name: 'Reply…', exact: true }).click();
      await reply.and(page.locator(':focus')).waitFor();
      assert.equal(await reply.inputValue(), draft);
      assert.deepEqual(errors, []);
      results.push({ label, centeredReplyFocused: true });
      continue;
    }
    if (openRow) {
      const current = page.locator(`#messages .reply-stack[data-dossier="${here.at(-1)}"]`);
      await current.evaluate(section => scrollBy(0, section.getBoundingClientRect().top - innerHeight / 4));
      await activate(trigger);
      const row = surface.locator('.for-you-list-row[data-open-now]:visible');
      await row.getByText('open now', { exact: true }).waitFor();
      const root = await row.getAttribute('data-dossier');
      assert.ok(here.includes(root));
      assert.deepEqual((await rows()).sort(), [...here].sort());
      await row.getByRole('button', { name: 'Yes', exact: true }).waitFor();
      await row.getByRole('button', { name: /Later/ }).waitFor();
      await row.getByRole('button', { name: 'Reply…', exact: true }).waitFor();
      await row.getByRole('button', { name: 'Ask if still needed', exact: true }).waitFor();
      await row.locator('.for-you-pop').waitFor({ state: 'hidden' });
      const suffixes = await row.locator('.ask-choice-suffix').allTextContents();
      assert.equal(suffixes.some(words => words.includes('default')), root !== here[0]);
      assert.ok(reads.length > 0 && reads.every(args => !Object.hasOwn(args, 'exclude_root')));
      await page.screenshot({ path: join(output, label + '.png') });
      if (!phone) {
        for (const name of [/^Knowledge/, /^Agents$/]) {
          await page.getByRole('tab', { name }).click();
          await page.waitForFunction(() => !document.querySelector('.for-you-window [data-open-now]'));
          await page.getByRole('tab', { name: /^Feed/ }).click();
          await surface.locator(`[data-dossier="${root}"][data-open-now]`).waitFor({ state: 'attached' });
        }
        if (await trigger.getAttribute('aria-expanded') !== 'true') await activate(trigger);
      }
      await activate(row.locator('.agent-card-wait-source'));
      const landed = page.locator(`#messages [data-question-source="${root}"]:focus, #messages [data-id="${root}"]:focus`);
      await landed.waitFor();
      if (phone) {
        assert.equal(await surface.isVisible(), false);
        await activate(trigger);
        const sameRow = surface.locator(`[data-dossier="${root}"]`);
        const dossierName = sameRow.locator('a.agent-card-wait-dossier');
        await dossierName.waitFor();
        assert.equal(await dossierName.getAttribute('href'), await sameRow.locator('a.for-you-dossier').getAttribute('href'));
        await activate(dossierName);
        await landed.waitFor();
        assert.equal(await surface.isVisible(), false);
      } else {
        const other = here.find(id => id !== root);
        const otherRow = surface.locator(`[data-dossier="${other}"]`);
        await otherRow.locator('button.for-you-pop').click();
        const window = page.locator(`.message-window[data-window-message="${other}"]`);
        await window.waitFor();
        await otherRow.getByRole('button', { name: /^popped out/ }).waitFor();
        await otherRow.getByRole('button', { name: 'Yes', exact: true }).waitFor();
        await otherRow.getByRole('button', { name: 'Reply…', exact: true }).waitFor();
        await otherRow.locator('.for-you-pop').waitFor({ state: 'hidden' });
        assert.deepEqual((await rows()).sort(), [...here].sort());
        assert.equal(await surface.locator('.floating-window-name').textContent(), 'For you · 2');
        assert.equal(await trigger.getByText('2', { exact: true }).isVisible(), true);
        await page.screenshot({ path: join(output, label + '-popped-out.png') });
      }
      assert.deepEqual(errors, []);
      results.push({ label, keptOpenRow: true, landedInFeed: true,
        ...(phone ? { titleLinkLandedInFeed: true } : { headerMatchesPoppedOutRows: true }) });
      continue;
    }
    if (kept) {
      await page.locator('#outcome-kept').waitFor();
      await activate(trigger);
      const oldest = here[0];
      await page.locator(`[data-question-source="${oldest}"]:focus, #messages [data-id="${oldest}"]:focus`).waitFor();
      assert.equal(await surface.isVisible(), false);
      if (phone) assert.equal(await trigger.getAttribute('aria-haspopup'), null);
      else assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
      assert.deepEqual(errors, []);
      results.push({ label, oldestWaitLanded: true, usedForYou: false });
      continue;
    }
    const entry = phone ? trigger.and(page.getByRole('button', { name: `For you · ${here.length}`, exact: true }))
      : surface.locator('.floating-window-name').filter({ hasText: new RegExp(`^For you · ${total}$`) });
    await entry.waitFor();
    assert.equal(reads.filter(args => args.cursor != null).length, 0, 'the automatic window only reads its first page');
    if (label === 'short-dock') {
      const title = surface.locator('.floating-window-title');
      const drag = async (handle, dx, dy, returnToStart = false) => {
        const box = await handle.boundingBox();
        const x = box.x + 8, y = box.y + 8;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 8 });
        if (returnToStart) await page.mouse.move(x, y, { steps: 8 });
        await page.mouse.up();
      };
      const grip = surface.locator('.floating-window-grip');
      const height = async () => (await surface.boundingBox()).height;
      const openGlobalAfterReload = async () => {
        await page.reload();
        await title.click();
        return height();
      };
      await title.click();
      await drag(grip, 0, -288);
      const savedHeight = await height();
      assert.ok(savedHeight < 75, `expected a short saved dock, got ${savedHeight} px`);
      assert.equal(await openGlobalAfterReload(), savedHeight);
      await activate(trigger);
      const body = surface.locator('.floating-window-body');
      const controls = surface.locator('.for-you-scope-link');
      await controls.waitFor();
      const bodyHeight = (await body.boundingBox()).height;
      const controlsHeight = (await controls.boundingBox()).height;
      assert.ok(bodyHeight > controlsHeight + 60,
        `scope controls take ${controlsHeight} px of a ${bodyHeight} px body`);
      await drag(grip, -70, 0);
      assert.equal(await openGlobalAfterReload(), savedHeight, 'a sideways drag keeps the global height');
      await activate(trigger);
      const scopedHeight = await height();
      await drag(grip, 0, -50, true);
      assert.equal(await height(), scopedHeight);
      assert.equal(await openGlobalAfterReload(), savedHeight, 'a vertical round trip keeps the global height');
      await activate(trigger);
      await drag(grip, 0, -50);
      assert.equal(await height(), scopedHeight);
      assert.equal(await openGlobalAfterReload(), savedHeight, 'dragging against the scope minimum keeps the global height');
      await activate(trigger);
      await drag(title, 0, -150);
      await drag(grip, 0, 60);
      const resizedHeight = await height();
      assert.equal(resizedHeight, scopedHeight + 60, 'a net drag resizes the scoped window');
      assert.equal(await openGlobalAfterReload(), resizedHeight, 'a net resize saves the actual height');
      await activate(trigger);
      const oldest = surface.locator(`[data-dossier="${here[0]}"]`);
      await oldest.getByRole('button', { name: 'Reply…', exact: true }).click();
      const editor = oldest.getByRole('textbox', { name: 'Reply', exact: true });
      await editor.fill('Still reachable with a short saved dock');
      assert.equal(await editor.inputValue(), 'Still reachable with a short saved dock');
      assert.deepEqual(errors, []);
      results.push({ label, savedHeight, bodyHeight, controlsHeight, scopedHeight, resizedHeight,
        sidewaysKept: true, roundTripKept: true, minimumKept: true, netResizeSaved: true, replyReachable: true });
      continue;
    }
    if (phone) await page.locator('#phone-for-you[aria-haspopup=dialog]').waitFor();
    await activate(trigger);
    const title = surface.locator('.floating-window-name');
    const scopeLink = surface.locator('.for-you-scope-link');
    const only = phone ? surface.getByRole('heading', { name: /^For you · 2\+?$/ })
      : title.filter({ hasText: /^For you · 2\+?$/ });
    const all = scopeLink;
    const showMore = async () => {
      const n = (await rows()).length;
      await surface.getByRole('button', { name: 'Show more' }).click();
      await surface.locator('.for-you-list-row:visible').nth(n).waitFor();
    };
    await only.waitFor();
    if (label === 'auto-page-refresh') {
      for (const id of here) await surface.locator(`[data-dossier="${id}"]:visible`).waitFor();
      await activate(all);
      await title.filter({ hasText: /^For you · 9$/ }).waitFor();
      await showMore();
      const before = await rows();
      assert.equal(before.length, 9);
      const arrival = await fixture.control({ method: 'desktop-header-ask', actor: 'agent-a', words: 'A new wait arrives' });
      await surface.locator(`[data-dossier="${arrival}"]:visible`).waitFor();
      assert.deepEqual(await rows(), [arrival, ...before]);
      assert.deepEqual(errors, []);
      results.push({ label, keptDiscoveredRows: true });
      continue;
    }
    if (combinedAnchors) {
      await activate(all);
      await surface.getByRole('heading', { name: /^Topic · 2\+?$/, exact: true }).waitFor();
      await showMore();
      await surface.getByRole('heading', { name: topic + ' · 2', exact: true }).waitFor();
      const anchor = surface.locator(`[data-dossier="${here[0]}"]`);
      const offset = () => anchor.evaluate(row => row.getBoundingClientRect().top - row.closest('.floating-window-body').getBoundingClientRect().top);
      await anchor.evaluate(row => {
        const body = row.closest('.floating-window-body');
        body.scrollTop += row.getBoundingClientRect().top - body.getBoundingClientRect().top - 100;
      });
      const before = await offset();
      assert.ok(Math.abs(before - 100) <= 1, String(before));
      const created = await fixture.control({ method: 'desktop-header-ask', actor: 'agent-a', words: 'A new local wait arrives' });
      await surface.locator(`[data-dossier="${created}"]`).waitFor();
      await surface.getByRole('heading', { name: topic + ' · 3', exact: true }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const after = await offset();
      assert.ok(Math.abs(after - before) <= 2, JSON.stringify({ before, after }));
      assert.deepEqual(errors, []);
      results.push({ label, before, after });
      continue;
    }
    if (movedReply) {
      await activate(all);
      const source = elsewhere.at(-1);
      const row = surface.locator(`[data-dossier="${source}"]`);
      await row.getByRole('button', { name: 'Reply…', exact: true }).click();
      const body = 'Keep this reply with its original destination.';
      const draft = row.getByRole('textbox', { name: 'Reply', exact: true });
      await draft.fill(body);
      await fixture.control({ method: 'for-you-move-wait', root: source });
      await row.getByText('Close this reply to update the wait.').waitFor({ state: 'attached' });
      const more = surface.getByRole('button', { name: 'Show more' });
      const current = surface.getByRole('heading', { name: /^Topic · \d+$/ });
      const group = await row.evaluate(element => {
        let heading = element.previousElementSibling;
        while (heading && heading.tagName !== 'H3') heading = heading.previousElementSibling;
        return heading?.textContent;
      });
      assert.equal(group, await current.textContent());
      await activate(trigger);
      await title.filter({ hasText: /^For you · \d+$/ }).waitFor();
      assert.equal(await draft.isVisible(), true);
      assert.equal(await draft.inputValue(), body);
      assert.equal(await title.textContent(), `For you · ${(await rows()).length}`);
      assert.equal(await surface.getByText('Nothing needs you', { exact: true }).isVisible(), false);
      assert.equal(await more.isVisible(), false);

      const editor = row.locator('.card-reply-composer');
      await editor.locator('button[id$="-who-chip"]').click();
      const audience = editor.locator('[id$="-who-panel"]');
      await audience.locator('button[data-intent="tell"]').click();
      await audience.getByRole('button', { name: 'Close', exact: true }).click();
      const prepares = page.waitForRequest(request => request.url().endsWith('/api/command') &&
        request.method() === 'POST' && request.postDataJSON()?.kind === 'submission.prepare');
      await editor.locator('button[id$="-send"]').click();
      const confirmation = page.locator('#reply-target-confirm');
      await confirmation.getByText(/This reply goes to “Other work”/).waitFor();
      await confirmation.getByRole('button', { name: 'Send reply', exact: true }).click();
      const { target, args } = (await prepares).postDataJSON();
      assert.equal(target.topic_id, 't-for-you-elsewhere');
      assert.deepEqual(args.visible_reply.source_ref, { kind: 'message', id: source });
      assert.equal(args.visible_reply.body, body);
      assert.deepEqual(errors, []);
      results.push({ label, visibleInDestination: true, group, keptOriginalSendTopic: true });
      continue;
    }
    if (partial) {
      assert.equal(reads.filter(args => args.cursor != null).length, 0, 'a local first page needs no automatic continuation');
      const hidden = surface.locator(`[data-dossier="${here[1]}"]`);
      await hidden.getByRole('button', { name: 'Ask if still needed' }).click();
      await hidden.waitFor({ state: 'detached' });
      await title.filter({ hasText: /^For you · 1\+$/ }).waitFor();
      await scopeLink.click();
      await surface.getByRole('heading', { name: 'Elsewhere · 5+', exact: true }).waitFor();
      assert.deepEqual(await surface.getByRole('heading', { level: 3 }).allTextContents(), [topic + ' · 1+', 'Elsewhere · 5+']);
      await showMore();
      await surface.getByRole('heading', { name: topic + ' · 1', exact: true }).waitFor();
      assert.deepEqual(await surface.getByRole('heading', { level: 3 }).allTextContents(), [topic + ' · 1', 'Elsewhere · 7']);
      assert.deepEqual(await rows(), [here[0], ...[...elsewhere].reverse()]);
      const retained = surface.locator(`[data-dossier="${here[0]}"]`);
      await retained.getByRole('button', { name: 'Reply…', exact: true }).click();
      const draft = retained.getByRole('textbox', { name: 'Reply', exact: true });
      await draft.fill('Keep this reply open');
      await fixture.control({ method: 'outcome-team-answer', first: here[0] });
      await retained.getByText('Close this reply to update the wait.').waitFor();
      await title.filter({ hasText: /^For you · 7$/ }).waitFor();
      await surface.getByRole('heading', { name: /^Topic · 0\+?$/ }).waitFor();
      assert.equal(await draft.inputValue(), 'Keep this reply open');
      const more = surface.getByRole('button', { name: 'Show more' });
      if (await more.isVisible()) await more.click();
      await surface.getByRole('heading', { name: topic + ' · 0', exact: true }).waitFor();
      assert.equal(await draft.inputValue(), 'Keep this reply open');
      assert.deepEqual(errors, []);
      results.push({ label, dismissalReducedTotal: true, partialCountsHonest: true, completeCountsExact: true, retainedDraftExcluded: true });
      continue;
    }
    for (const id of here) await surface.locator(`[data-dossier="${id}"]:visible`).waitFor();
    assert.deepEqual(await rows(), [...here].reverse());
    if (phone) assert.equal(await surface.getAttribute('data-topic-scope'), '');
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
    assert.ok(reads.some(args => args.cursor != null), 'the scoped view can find rows after the first page');
    await page.screenshot({ path: join(output, label + '-topic.png') });

    const readsBeforeSwitch = reads.length;
    await activate(all);
    if (phone) {
      await surface.getByRole('heading', { name: 'For you · 9', exact: true }).waitFor();
      const more = surface.getByRole('button', { name: 'Show more' });
      if (await more.isVisible()) await showMore();
    } else {
      await title.filter({ hasText: /^For you · 9$/ }).waitFor();
      await showMore();
    }
    assert.deepEqual((await surface.getByRole('heading', { level: 3 }).allTextContents()),
      [topic + ' · 2', 'Elsewhere · 7']);
    assert.deepEqual(await rows(), [...here].reverse().concat([...elsewhere].reverse()));
    if (phone) assert.ok(reads.slice(readsBeforeSwitch).every(args => args.workspace_id === 'w1'));
    else assert.ok(reads.slice(readsBeforeSwitch).some(args => args.workspace_id === 'w1' && args.cursor == null));
    await page.screenshot({ path: join(output, label + '-everywhere.png') });

    if (phone) {
      const box = await surface.boundingBox();
      assert.ok(Math.abs(box.height - 618) < 25 && box.y > 100, JSON.stringify(box));
      await surface.getByRole('button', { name: 'For you sheet actions' }).tap();
      await surface.getByRole('menuitem', { name: 'Show this topic' }).tap();
      await only.waitFor();
      assert.deepEqual(await rows(), [...here].reverse());
      await all.tap();
      await page.touchscreen.tap(box.x + 2, box.y + box.height / 2);
      assert.equal(await surface.isVisible(), true, 'a tap in the sheet padding stays inside');
      await page.touchscreen.tap(width / 2, box.y / 2);
    } else {
      assert.equal(await surface.evaluate(panel => panel.contains(document.activeElement)), true,
        'paging keeps keyboard focus in the desktop For you window');
      await page.keyboard.press('Escape');
    }
    await surface.waitFor({ state: 'hidden' });
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    await page.locator(phone ? '#phone-for-you:focus' : '.topic-header-wait:focus').waitFor();

    await activate(trigger);
    await only.waitFor();
    if (phone) assert.equal(await surface.getAttribute('data-topic-scope'), '', 'a second press always starts on this topic');
    assert.deepEqual(await rows(), [...here].reverse());
    await activate(surface.locator(`[data-dossier="${here[1]}"]`).getByRole('button', { name: 'Yes', exact: true }));
    if (phone) {
      await surface.getByRole('heading', { name: 'For you · 1', exact: true }).waitFor();
    } else {
      await title.filter({ hasText: /^For you · 1\+?$/ }).waitFor();
    }
    assert.equal(await surface.locator(`[data-dossier="${here[0]}"]:visible`).count(), 1);

    await activate(surface.getByRole('button', { name: 'Close For you', exact: true }));
    await surface.waitFor({ state: 'hidden' });
    if (phone) {
      const updatedChip = trigger.and(page.getByRole('button', { name: 'For you · 1', exact: true }))
        .and(page.locator('[aria-haspopup=dialog]'));
      await activate(updatedChip);
      try {
        await surface.getByRole('heading', { name: /^For you · 1\+?$/ }).waitFor();
      } catch (error) {
        throw new Error(JSON.stringify({ url: page.url(), sheet: await surface.allTextContents(), reads, errors }), { cause: error });
      }
      assert.equal(await surface.locator(`[data-dossier="${elsewhere.at(-1)}"]`).isVisible(), false);
      await all.tap();
      await surface.locator(`[data-dossier="${elsewhere.at(-1)}"]:visible`).waitFor();
    }
    assert.deepEqual(errors, []);
    results.push({ label, topicCount: 2, everywhereCount: 9, scopeUsedExistingPages: true,
      closed: phone ? 'scrim tap' : 'Escape', returnedFocus: true, reopeningResetScope: true, answeredInPlace: true });
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
