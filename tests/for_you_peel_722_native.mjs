import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });

const separated = (one, other) =>
  one.y + one.height <= other.y || other.y + other.height <= one.y ||
  one.x + one.width <= other.x || other.x + other.width <= one.x;

const cases = [
  { label: 'bookends-light', scheme: 'light' },
  { label: 'paper-dark', scheme: 'dark' },
];

const results = [];

async function waitForHeld(page, routes, description) {
  for (let attempt = 0; attempt < 150 && !routes.length; attempt++) await page.waitForTimeout(50);
  assert.ok(routes.length, 'Did not intercept ' + description);
}
for (const { label, scheme } of cases.filter(item => item.label.includes(filter))) {
  const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { first, other, preview: delivered } = await fixture.control({ method: 'agent-card-waits' });
    const distant = await fixture.control({ method: 'agent-question-distant-preview', delivered_in_reply: true });
    assert.notEqual(distant.source, distant.root, 'cross-topic fixture wait lives on a non-root reply');

    const context = await browser.newContext({
      viewport: { width: 1280, height: 880 },
      colorScheme: scheme,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    if (label === 'paper-dark') await page.getByRole('button', { name: 'Paper', exact: true }).click();

    const panel = page.locator('.for-you-window');
    const title = panel.locator('.floating-window-title');
    const row = root => panel.locator(`[data-dossier="${root}"]`);
    const count = n => panel.getByText(`For you · ${n}`, { exact: true }).waitFor();

    await count(5);
    await title.click();
    assert.equal(await panel.getAttribute('data-folded'), 'false');

    // 1. Same-topic non-root reply wait (delivered !== root) pops out the reply message and returns on window close.
    const previewSource = panel.locator('.agent-card-wait-source').filter({ hasText: 'Review the revised mock' });
    await previewSource.waitFor({ state: 'visible' });
    const previewRoot = await previewSource.evaluate(node => node.closest('[data-dossier]').dataset.dossier);
    assert.notEqual(previewRoot, delivered);
    await row(previewRoot).scrollIntoViewIfNeeded();
    await row(previewRoot).locator('button.for-you-pop').click();
    const deliveredWindow = page.locator(`.message-window[data-window-message="${delivered}"]`);
    await deliveredWindow.waitFor();
    await count(5);
    await row(previewRoot).locator('button.for-you-popped-out').waitFor();
    await deliveredWindow.locator('.message-window-close').click();
    await deliveredWindow.waitFor({ state: 'detached' });
    await count(5);
    await row(previewRoot).locator('button.for-you-popped-out').waitFor({ state: 'hidden' });
    assert.equal(await row(previewRoot).isVisible(), true);

    // 2. Verify ⧉ button attributes and geometry inside the For you row footer, pop out beside For you, and Bring back from feed.
    const targetRow = row(other);
    await targetRow.scrollIntoViewIfNeeded();
    const popButton = targetRow.locator('button.for-you-pop');
    await popButton.waitFor();
    const popMeta = await popButton.evaluate(btn => {
      const box = btn.getBoundingClientRect();
      const panelBox = btn.closest('.for-you-window').getBoundingClientRect();
      const cornerBox = btn.closest('.for-you-list-row').querySelector('.for-you-check-corner').getBoundingClientRect();
      return {
        text: btn.textContent,
        title: btn.title,
        aria: btn.getAttribute('aria-label'),
        inside: box.width > 0 && box.left >= panelBox.left && box.right <= panelBox.right && cornerBox.right <= panelBox.right + 1,
      };
    });
    assert.deepEqual(popMeta, {
      text: '⧉',
      title: 'Pop out (drag the header too)',
      aria: 'Pop out message',
      inside: true,
    });

    assert.equal(await panel.locator('.floating-window-name').textContent(), 'For you · 5');
    await page.screenshot({ path: join(output, `${label}-before-peel-button.png`) });
    await popButton.click();
    const targetWindow = page.locator(`.message-window[data-window-message="${other}"]`);
    await targetWindow.waitFor();
    await count(5);
    const raise = targetRow.locator('button.for-you-popped-out');
    await raise.waitFor();
    assert.equal(await raise.textContent(), 'popped out');
    assert.match(await raise.getAttribute('aria-label'), /^popped out · Bring .+ forward$/);
    assert.equal(await targetRow.locator('.agent-card-wait-actions').isVisible(), false);
    assert.equal(await targetRow.locator('.agent-card-wait-dossier').getAttribute('href'),
      await targetRow.locator('.for-you-dossier').getAttribute('href'));
    await raise.focus();
    await page.keyboard.press('Enter');
    assert.equal(await targetWindow.evaluate(window => window.contains(document.activeElement)), true);
    await targetRow.locator('.agent-card-wait-source').click();
    assert.equal(await targetWindow.evaluate(window => window.contains(document.activeElement)), true);
    assert.equal(await targetWindow.count(), 1, 'the row raises the existing window');
    const forYouBox = await panel.boundingBox();
    const poppedBox = await targetWindow.boundingBox();
    assert.ok(separated(forYouBox, poppedBox), `popped window ${JSON.stringify(poppedBox)} must not overlap For you ${JSON.stringify(forYouBox)}`);
    const composerBox = await page.locator('#new-message-sheet').boundingBox();
    if (composerBox && composerBox.height > 0 && composerBox.y > 0 && composerBox.y < 880) {
      const clearHorizontally = poppedBox.x + poppedBox.width <= composerBox.x - 11 || poppedBox.x >= composerBox.x + composerBox.width + 11;
      const clearAbove = poppedBox.y + poppedBox.height <= composerBox.y - 11;
      assert.ok(clearAbove || clearHorizontally,
        `popped window ${JSON.stringify(poppedBox)} must sit >=12px clear of composer ${JSON.stringify(composerBox)}`);
    }
    await page.screenshot({ path: join(output, `${label}-peel-button.png`) });

    const placeholder = page.locator(`#messages [data-window-reference="message"][data-id="${other}"]`);
    await placeholder.waitFor();
    await placeholder.getByRole('button', { name: 'Bring back', exact: true }).click();
    await targetWindow.waitFor({ state: 'detached' });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await targetRow.waitFor({ state: 'visible' });
    assert.equal(await targetRow.isVisible(), true, 'unanswered row returns to For you when brought back');
    await page.screenshot({ path: join(output, `${label}-brought-back.png`) });

    // Wait for any feed-current refresh after scrollTo(0) to settle before measuring counts.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 240)));
    const settledNum = Number((await panel.locator('.floating-window-name').textContent()).split('·')[1]);

    // 3. Dragging the row header and releasing inside For you does nothing.
    await targetRow.scrollIntoViewIfNeeded();
    const metaBoxInside = await targetRow.locator('.agent-card-wait-meta').boundingBox();
    await page.mouse.move(metaBoxInside.x + 24, metaBoxInside.y + metaBoxInside.height / 2);
    await page.mouse.down();
    await page.mouse.move(metaBoxInside.x + 4, metaBoxInside.y + 28, { steps: 5 });
    assert.equal(await page.locator('.for-you-drag-ghost').count(), 1);
    assert.equal(await page.locator('.for-you-drag-ghost[data-out]').count(), 0);
    await page.mouse.up();
    assert.equal(await page.locator('.for-you-drag-ghost').count(), 0);
    assert.equal(await page.locator(`.message-window[data-window-message="${other}"]`).count(), 0);
    await count(settledNum);

    // 4. Dragging the row header out of For you pops it out at the drop position; answering inside keeps it out.
    await targetRow.scrollIntoViewIfNeeded();
    const rowBox = await targetRow.boundingBox();
    const metaBox = await targetRow.locator('.agent-card-wait-meta').boundingBox();
    const startX = metaBox.x + 30;
    const startY = metaBox.y + metaBox.height / 2;
    const dx = -440, dy = 20;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + dx, startY + dy, { steps: 10 });
    await page.locator('.for-you-drag-ghost[data-out]').waitFor();
    await page.screenshot({ path: join(output, `${label}-drag-ghost.png`) });
    await page.mouse.up();

    await targetWindow.waitFor();
    assert.equal(await page.locator('.for-you-drag-ghost').count(), 0);
    await count(settledNum);
    await targetRow.locator('button.for-you-popped-out').waitFor();
    const droppedBox = await targetWindow.boundingBox();
    assert.ok(Math.abs(droppedBox.x - (rowBox.x + dx)) <= 3, `drop x ${droppedBox.x} vs expected ${rowBox.x + dx}`);
    assert.ok(Math.abs(droppedBox.y - (rowBox.y + dy)) <= 3, `drop y ${droppedBox.y} vs expected ${rowBox.y + dy}`);
    await page.screenshot({ path: join(output, `${label}-drag-dropped.png`) });

    // Answer inside the popped-out message window while holding the for_you view response, then close the window
    // before the for_you read completes: the answered row must stay hidden and the count must not jump back up.
    const heldForYou = [];
    let holdingForYou = true;
    const holdForYou = async route => {
      if (holdingForYou && route.request().postDataJSON()?.name === 'for_you') {
        heldForYou.push(route);
        return;
      }
      await route.continue();
    };
    await page.route('**/api/view', holdForYou);
    const choiceCommitted = page.waitForResponse(async res => {
      if (!res.url().endsWith('/api/command')) return false;
      if (res.request().postDataJSON()?.kind !== 'message.choose') return false;
      const body = await res.json().catch(() => null);
      return body?.status === 'committed';
    });
    await targetWindow.getByRole('button', { name: /^First\b/ }).click();
    await choiceCommitted;
    await waitForHeld(page, heldForYou, 'the choice refresh');
    await targetWindow.locator('.message-window-close').click();
    await targetWindow.waitFor({ state: 'detached' });

    // Assert immediately while for_you is still held, and again after acts settles while for_you remains held.
    assert.ok(heldForYou.length >= 1, 'for_you view read is held in flight across window close');
    assert.equal(await targetRow.isVisible(), false, 'confirmed answered row stays hidden when window closes while for_you read is pending');
    await count(settledNum - 1);
    await page.waitForTimeout(100);
    assert.equal(await targetRow.isVisible(), false, 'confirmed answered row stays hidden after acts refresh while for_you read is still pending');
    await count(settledNum - 1);

    // Release the held for_you reads and confirm the final settled count and row removal.
    holdingForYou = false;
    const releasedForYou = page.waitForResponse(res => res.url().endsWith('/api/view') && res.request().postDataJSON()?.name === 'for_you');
    for (const r of heldForYou.splice(0)) await r.continue();
    await releasedForYou;
    await page.unroute('**/api/view', holdForYou);
    await targetRow.waitFor({ state: 'detached' });
    await count(settledNum - 1);

    // 4b. Committed 👍 (answered: true) on a popped-out non-go-ahead Ask with held for_you read, plus refused,
    // unanswered, and undo return checks.
    const afterChoiceNum = settledNum - 1;
    const firstRow = row(first);
    await firstRow.scrollIntoViewIfNeeded();
    await firstRow.locator('button.for-you-pop').click();
    const firstWindow = page.locator(`.message-window[data-window-message="${first}"]`);
    await firstWindow.waitFor();
    await count(afterChoiceNum);
    await firstRow.locator('button.for-you-popped-out').waitFor();

    // Refused 👍 returns the row immediately when the window closes.
    let rejectNextThumb = true;
    const refuseThumb = async route => {
      const body = route.request().postDataJSON();
      if (rejectNextThumb && body?.kind === 'message.thumb') {
        rejectNextThumb = false;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            instance_id: body.instance_id,
            operation_id: body.operation_id,
            kind: 'message.thumb',
            recorded: true,
            status: 'rejected',
            error: { code: 'REVISION_CONFLICT', message: 'This thumbs-up changed since it was read; nothing was changed' },
          }),
        });
        return;
      }
      await route.continue();
    };
    await page.route('**/api/command', refuseThumb);
    const refusedThumbResp = page.waitForResponse(res => res.url().endsWith('/api/command') && res.request().postDataJSON()?.kind === 'message.thumb');
    await firstWindow.locator('.message-window-thumbs button[data-react="thumb"]').click();
    await refusedThumbResp;
    await page.unroute('**/api/command', refuseThumb);
    await firstWindow.locator('.message-window-close').click();
    await firstWindow.waitFor({ state: 'detached' });
    await count(afterChoiceNum);
    assert.equal(await firstRow.isVisible(), true, 'refused thumb returns the unanswered Ask row when window closes');

    // Committed 👍 followed by undo (thumbed: false) while for_you is held returns the row immediately on close.
    await firstRow.scrollIntoViewIfNeeded();
    await firstRow.locator('button.for-you-pop').click();
    await firstWindow.waitFor();
    await count(afterChoiceNum);

    const heldThumbForYou = [];
    let holdingThumbForYou = true;
    const holdThumbForYou = async route => {
      if (holdingThumbForYou && route.request().postDataJSON()?.name === 'for_you') {
        heldThumbForYou.push(route);
        return;
      }
      await route.continue();
    };
    await page.route('**/api/view', holdThumbForYou);

    const waitThumbCommit = expectedThumbed => page.waitForResponse(async res => {
      if (!res.url().endsWith('/api/command') || res.request().postDataJSON()?.kind !== 'message.thumb') return false;
      const body = await res.json().catch(() => null);
      return body?.status === 'committed' && body?.result?.thumbed === expectedThumbed;
    });

    const givenThumb = waitThumbCommit(true);
    await firstWindow.locator('.message-window-thumbs button[data-react="thumb"]').click();
    const givenUndoReceipt = await (await givenThumb).json();
    assert.equal(givenUndoReceipt.result.answered, true);
    // Wait until the button reflects pressed state before clicking again to undo.
    await firstWindow.locator('.message-window-thumbs button[data-react="thumb"][aria-pressed="true"]').waitFor();
    const undoneThumb = waitThumbCommit(false);
    await firstWindow.locator('.message-window-thumbs button[data-react="thumb"]').click();
    await undoneThumb;
    await firstWindow.locator('.message-window-close').click();
    await firstWindow.waitFor({ state: 'detached' });
    assert.ok(heldThumbForYou.length >= 1, 'for_you view read is held in flight across undone-thumb window close');
    assert.equal(await firstRow.isVisible(), true, 'undone thumb returns the Ask row immediately while for_you is still held');
    await count(afterChoiceNum);

    // Flush the held undo reads so reloader is idle before testing committed 👍 close-before-refresh.
    holdingThumbForYou = false;
    for (const r of heldThumbForYou.splice(0)) await r.continue();
    await page.waitForTimeout(100);
    await count(afterChoiceNum);
    assert.equal(await firstRow.isVisible(), true);

    // Peel again, hold for_you, commit 👍 (answered: true), and close window before for_you completes.
    holdingThumbForYou = true;
    await firstRow.scrollIntoViewIfNeeded();
    await firstRow.locator('button.for-you-pop').click();
    await firstWindow.waitFor();
    await count(afterChoiceNum);
    const finalThumbCommitted = waitThumbCommit(true);
    await firstWindow.locator('.message-window-thumbs button[data-react="thumb"]').click();
    const thumbRes = await finalThumbCommitted;
    await waitForHeld(page, heldThumbForYou, 'the thumb refresh');
    const thumbJson = await thumbRes.json();
    assert.equal(thumbJson.result.answered, true, 'thumb on non-go-ahead Ask commits with answered: true');
    await firstWindow.locator('.message-window-close').click();
    await firstWindow.waitFor({ state: 'detached' });

    assert.ok(heldThumbForYou.length >= 1, 'for_you view read is held in flight across thumb window close');
    assert.equal(await firstRow.isVisible(), false, 'thumb-answered Ask stays hidden when window closes while for_you is pending');
    await count(afterChoiceNum - 1);
    await page.waitForTimeout(100);
    assert.equal(await firstRow.isVisible(), false, 'thumb-answered Ask stays hidden after reactions read settles while for_you is pending');
    await count(afterChoiceNum - 1);

    holdingThumbForYou = false;
    const releasedThumbForYou = page.waitForResponse(res => res.url().endsWith('/api/view') && res.request().postDataJSON()?.name === 'for_you');
    for (const r of heldThumbForYou.splice(0)) await r.continue();
    await releasedThumbForYou;
    await page.unroute('**/api/view', holdThumbForYou);
    await firstRow.waitFor({ state: 'detached' });
    await count(afterChoiceNum - 1);

    // A separate Ask leaves the committed-thumb control unchanged.
    const writtenAsk = await fixture.control({ method: 'desktop-header-ask', actor: 'agent-a',
      words: 'Which wording should we use for the test reply?' });
    await count(afterChoiceNum);
    const writtenRow = row(writtenAsk);
    await writtenRow.locator('button.for-you-pop').click();
    const writtenWindow = page.locator(`.message-window[data-window-message="${writtenAsk}"]`);
    await writtenWindow.waitFor();
    await count(afterChoiceNum);

    holdingThumbForYou = true;
    await page.route('**/api/view', holdThumbForYou);
    const writtenThumb = waitThumbCommit(true);
    const thumbButton = writtenWindow.locator('.message-window-thumbs button[data-react="thumb"]');
    await thumbButton.click();
    const writtenThumbReceipt = await (await writtenThumb).json();
    assert.equal(writtenThumbReceipt.result.answered, true);
    await waitForHeld(page, heldThumbForYou, 'the refresh before the written reply');
    await thumbButton.and(writtenWindow.locator('[aria-pressed="true"]:not(:disabled)')).waitFor();

    await writtenWindow.getByRole('button', { name: 'Reply', exact: true }).click();
    const editor = writtenWindow.locator('.card-reply-composer');
    const words = 'Thanks.';
    await editor.getByRole('textbox', { name: 'Reply', exact: true }).fill(words);
    await editor.locator('[data-save="saved"]').waitFor();
    const heldCanonical = [];
    let holdingCanonical = true;
    const holdCanonical = async route => {
      const request = route.request().postDataJSON();
      if (holdingCanonical && request?.name === 'topic_messages' && request.args?.topic_id === 't1') {
        heldCanonical.push(route);
        return;
      }
      await route.fallback();
    };
    await page.route('**/api/view', holdCanonical);
    const replyCommands = [];
    const watchReply = response => {
      const command = response.url().endsWith('/api/command');
      if (!command && !response.url().endsWith('/api/view')) return;
      const request = response.request().postDataJSON();
      const kind = command ? request?.kind : request?.name;
      replyCommands.push(response.json().then(receipt => ({ kind, status: receipt.status, error: receipt.error }),
        () => ({ kind, http: response.status() })));
    };
    page.on('response', watchReply);
    let replySent;
    try {
      [replySent] = await Promise.all([
        page.waitForResponse(response => response.url().endsWith('/api/command')
          && response.request().postDataJSON()?.kind === 'message.send'),
        editor.getByRole('textbox', { name: 'Reply', exact: true }).press('Meta+Enter'),
      ]);
    } catch (failure) {
      const status = await editor.locator('[role=status]').allTextContents();
      const commands = await Promise.all(replyCommands);
      const dialogs = await page.locator('dialog[open]').allTextContents();
      throw Error(JSON.stringify({ status, commands, dialogs }), { cause: failure });
    } finally { page.off('response', watchReply); }
    const replyReceipt = await replySent.json();
    assert.equal(replyReceipt.status, 'committed');
    assert.ok(replyReceipt.result.message_id);
    await editor.waitFor({ state: 'hidden' });
    const [published] = await fixture.control({ method: 'agent-day-composed', body: words });
    assert.equal(published.reply_to, writtenAsk);
    assert.equal(published.intent, 'tell', 'Core classified the reply as a Tell');
    await waitForHeld(page, heldCanonical, 'the confirmed reply’s canonical message read');
    assert.equal(await page.locator(`#messages [data-id="${replyReceipt.result.message_id}"]`).count(), 0);

    await thumbButton.and(writtenWindow.locator('[aria-pressed="true"]')).waitFor();
    const writtenUndo = waitThumbCommit(false);
    await thumbButton.click();
    await writtenUndo;
    await thumbButton.and(writtenWindow.locator('[aria-pressed="false"]')).waitFor();
    await writtenWindow.locator('.message-window-close').click();
    await writtenWindow.waitFor({ state: 'detached' });
    assert.ok(heldThumbForYou.length, 'For you has not learned about the saved reply yet');
    assert.ok(heldThumbForYou.every(route => !Object.hasOwn(route.request().postDataJSON().args, 'exclude_root')));
    assert.equal(await writtenRow.isVisible(), false, 'the written reply keeps the row out after taking back the thumb');
    const heldState = await panel.evaluate(window => ({
      label: window.querySelector('.floating-window-name').textContent,
      rows: [...window.querySelectorAll('.for-you-list-row')].map(row => ({ id: row.dataset.dossier, hidden: row.hidden })),
    }));
    assert.equal(heldState.label, `For you · ${afterChoiceNum - 1}`, JSON.stringify({ writtenAsk, heldState }));
    holdingCanonical = false;
    for (const route of heldCanonical.splice(0)) await route.continue();
    await page.unroute('**/api/view', holdCanonical);
    holdingThumbForYou = false;
    const writtenListRefreshed = page.waitForResponse(res => res.url().endsWith('/api/view')
      && res.request().postDataJSON()?.name === 'for_you');
    for (const route of heldThumbForYou.splice(0)) await route.continue();
    const released = await (await writtenListRefreshed).json();
    await page.unroute('**/api/view', holdThumbForYou);
    await writtenRow.waitFor({ state: 'detached' });
    const refreshed = await panel.evaluate(window => ({
      label: window.querySelector('.floating-window-name').textContent,
      rows: [...window.querySelectorAll('.for-you-list-row')].map(row => ({ id: row.dataset.dossier, hidden: row.hidden })),
    }));
    assert.ok(released.items.every(item => item.root_id !== writtenAsk), 'Core also leaves the written answer out');
    const before = heldState.rows.filter(row => !row.hidden).map(row => row.id);
    const after = refreshed.rows.filter(row => !row.hidden).map(row => row.id);
    assert.deepEqual(after, before, JSON.stringify({ heldState, refreshed }));
    assert.equal(refreshed.label, 'For you · ' + after.length);

    // 5. Other-topic fallback before 680: both ⧉ and header drag-out open that topic at the waiting message.
    const checkOtherTopicOpen = async via => {
      const distantRow = row(distant.root);
      await distantRow.waitFor();
      await distantRow.scrollIntoViewIfNeeded();
      if (via === 'button') {
        await distantRow.locator('button.for-you-pop').click();
      } else {
        const box = await distantRow.locator('.agent-card-wait-meta').boundingBox();
        await page.mouse.move(box.x + 28, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x - 420, box.y, { steps: 10 });
        await page.locator('.for-you-drag-ghost[data-out]').waitFor();
        await page.mouse.up();
      }
      const landedCard = page.locator(`#messages [data-id="${distant.source}"]`).first();
      await landedCard.waitFor();
      assert.equal(await page.locator('#reader[open]').count(), 0, `${via}: lands on the message in the feed without opening modal Reader`);
      const visibleInFeed = await landedCard.evaluate(el => {
        const r = el.getBoundingClientRect();
        return r.height > 0 && r.top < innerHeight && r.bottom > 0;
      });
      assert.equal(visibleInFeed, true, `${via}: waiting reply card ${distant.source} is visible on screen`);
      if (via === 'button') await page.screenshot({ path: join(output, `${label}-other-topic-landed.png`) });
    };

    await checkOtherTopicOpen('button');
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    if (label === 'paper-dark') await page.getByRole('button', { name: 'Paper', exact: true }).click();
    await title.waitFor();
    await title.click();
    await checkOtherTopicOpen('drag');

    assert.deepEqual(errors, []);
    results.push({ label, passed: true, thumbOnlyUndoRestored: true, writtenReplyIntent: published.intent,
      writtenReplyUndoKeptOut: true, countWhileReadHeld: heldState.label,
      confirmedThumbStayedOut: true, refusedThumbReturned: true, choiceAnswerStayedOut: true,
      poppedRowCounted: true, raisedExistingWindowWithMouseAndKeyboard: true, dossierLinksMatch: true });
    await context.close();
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}

assert.equal(results.length, filter ? results.length : 2);
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
