import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

// Two viewport and appearance pairs per engine, with native keyboard input.
const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, topic_id = 'feed-trash-' + width;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(12000);
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Trail survey' }] });
    let serial = 0;
    const commit = async request => {
      const receipt = await control({ topic_id, operation_id: topic_id + '-' + ++serial, ...request });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, reply_to, join = false) => commit({ method: 'agent_message', sender: agent, source: 'topic', body, read: true, join,
      ...(reply_to ? { reply_to, reply_without_quote: 'Fixture reply.' }
        : { divergence_reason: 'An independent survey dossier.' }) });
    const root = (await post('Earlier ford sketch', null, true)).message_id;
    const reply = (await post('Replaced by the survey after the rain.', root)).message_id;
    const survivor = (await post('Field notes for the east trail')).message_id;
    const changing = (await post('North ridge map')).message_id;
    const kept = await post('Survey index');
    const act = (message_id, kind, args) => commit({ method: 'stack_act', sender: actor, message_id, kind, args });
    await act(kept.message_id, 'message.star', { starred: true });
    await act(kept.message_id, 'stack.aside', { through: kept.seq, clear_new: true });
    const card = id => page.locator('#messages .message-card[data-id="' + id + '"]');
    const section = page.locator('#messages .reply-stack[data-stack="' + root + '"]');
    const toggle = section.locator(':scope > .stack-toggle');
    const writes = [];
    const trashCommand = request => new URL(request.url()).pathname === '/api/command' &&
      request.postDataJSON()?.kind === 'stack.trash';
    const keptRow = page.locator('#things button[data-open-dossier="' + kept.message_id + '"]');
    page.on('request', request => { if (trashCommand(request)) writes.push(request.postDataJSON()); });
    const replyToTrash = () => {
      const receipt = page.waitForResponse(answer => trashCommand(answer.request())).then(answer => answer.json());
      receipt.catch(() => {}); // A preceding assertion may close the page first.
      return receipt;
    };
    const focus = async locator => {
      await locator.focus();
      assert.equal(await locator.evaluate(node => node === document.activeElement), true);
    };
    const focused = locator => locator.evaluate(node => node === document.activeElement);
    const undo = () => page.keyboard.press('Meta+z');
    const emptyHistory = async () => {
      const before = writes.length;
      await undo();
      assert.equal(await page.locator('#stack-said').textContent(), 'Nothing to put back');
      assert.equal(writes.length, before);
    };
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    await section.waitFor();

    await focus(toggle);

    // Forward a bad fence to Core once so the normal refusal path runs.
    const badFence = async route => {
      if (!trashCommand(route.request())) return route.fallback();
      const request = route.request().postDataJSON();
      request.expected.trash_revision++;
      await route.continue({ postData: request });
    };
    await page.route('**/api/command', badFence);
    const refused = replyToTrash();
    await page.keyboard.press('Meta+Backspace');
    const refusal = await refused;
    await page.unroute('**/api/command', badFence);
    assert.equal(refusal.status, 'rejected');
    assert.equal(refusal.error.code, 'REVISION_CONFLICT');
    await section.waitFor();
    assert.equal(await focused(toggle), true);
    await emptyHistory();
    const refusalNotice = page.locator('#app-status').filter({ hasText: 'was not saved' });
    await refusalNotice.getByRole('button', { name: 'Close notice' }).click();

    // Open the dossier and pick its reply. Withhold the command while focus
    // moves to another dossier. Keep Backspace held through confirmation.
    await toggle.click();
    await card(reply).waitFor();
    if (!phone) await keptRow.hover();
    await focus(card(reply));
    if (!phone) assert.equal(await keptRow.evaluate(node => node.matches(':hover')), true);
    const release = Promise.withResolvers();
    const holdTrash = async route => {
      if (!trashCommand(route.request())) return route.fallback();
      await release.promise;
      await route.continue();
    };
    await page.route('**/api/command', holdTrash);
    try {
      const committed = replyToTrash();
      const sent = page.waitForRequest(trashCommand);
      await page.keyboard.down('Meta');
      await page.keyboard.down('Backspace');
      const request = (await sent).postDataJSON();
      assert.notEqual(request.target.message_id, kept.message_id, 'a hovered kept row must yield to the focused feed');
      assert.equal(request.target.message_id, root, 'the focused reply names its containing dossier');
      assert.equal(request.expected.trash_revision, 0);
      await focus(card(survivor));
      release.resolve();
      const result = await committed;
      assert.equal(result.status, 'committed', JSON.stringify(result));
      await section.waitFor({ state: 'hidden' });
      assert.equal(await focused(card(survivor)), true, 'confirmation leaves later feed focus in place');
      await page.keyboard.down('Backspace');
      assert.equal(writes.length, 2, 'holding Backspace does not trash the next focused dossier');
      await card(survivor).waitFor();
      await page.keyboard.up('Backspace');
      await page.keyboard.up('Meta');
      await page.unroute('**/api/command', holdTrash);

      if (phone) await page.locator('#things-open').tap();
      const trash = page.locator('#things .archive-trash');
      if (phone) await trash.locator('summary').tap();
      else await trash.locator('summary').click();
      await trash.locator('li[data-id="' + root + '"]').waitFor();
      await page.locator('#things button[data-open-dossier="' + root + '"]').waitFor({ state: 'hidden' });
      await page.screenshot({ path: join(out, engine + '-' + width + '-' + colorScheme + '.png') });
      const reversed = replyToTrash();
      if (phone) {
        await page.keyboard.press('Escape');
        await focus(card(survivor));
        await undo();
      } else {
        await page.locator('#things button[data-open-dossier="' + survivor + '"]').press('Meta+z');
      }
      assert.equal((await reversed).status, 'committed');
      assert.equal(writes.at(-1).target.message_id, root);
      assert.equal(writes.at(-1).args.trashed, false);
      assert.equal(writes.at(-1).expected.trash_revision, result.result.trash_revision);
      await section.waitFor();
    } finally {
      release.resolve();
    }

    // A second session changes the selected dossier's revision before Core
    // sees the shortcut. Move the test's focus to the survivor after capture,
    // since a live refresh may remove the original card between the two writes.
    // The earlier refusal and late-focus checks cover focus on their own.
    const forward = Promise.withResolvers();
    const holdStale = async route => {
      if (!trashCommand(route.request())) return route.fallback();
      await forward.promise;
      await route.continue();
    };
    await page.route('**/api/command', holdStale);
    try {
      await focus(card(changing));
      const refused = replyToTrash();
      const stale = page.waitForRequest(trashCommand);
      await page.keyboard.press('Meta+Backspace');
      const before = (await stale).postDataJSON();
      assert.equal(before.target.message_id, changing);
      assert.equal(before.expected.trash_revision, 0);
      await focus(card(survivor));
      await act(changing, 'stack.trash', { trashed: true });
      await card(changing).waitFor({ state: 'hidden' });
      await act(changing, 'stack.trash', { trashed: false });
      forward.resolve();
      const receipt = await refused;
      assert.equal(receipt.status, 'rejected');
      assert.equal(receipt.error.code, 'REVISION_CONFLICT');
      const positions = await control({ method: 'agent_view', actor, name: 'stack_positions',
        args: { topic_id, message_ids: [changing, survivor, kept.message_id] } });
      const byId = new Map(positions.items.map(item => [item.message_id, item.stack_position]));
      assert.equal(byId.get(changing).trash_revision, 2);
      assert.equal(byId.get(changing).trashed, false);
      assert.equal(byId.get(survivor).trash_revision ?? 0, 0);
      assert.equal(byId.get(kept.message_id).trash_revision ?? 0, 0, 'a hovered kept row never received the feed key');
      await card(changing).waitFor();
      const beforeUndo = writes.length;
      await card(survivor).press('Meta+z'); // Puts back the dossier opening above.
      assert.equal(writes.length, beforeUndo, 'the stale Trash command added no Undo');
      await emptyHistory();
    } finally {
      forward.resolve();
    }
    // Safari can end composition with isComposing false and keyCode 229.
    await focus(toggle);
    const compositionClaimed = await toggle.evaluate(node => {
      const event = new KeyboardEvent('keydown', { key: 'Backspace', metaKey: true, bubbles: true, cancelable: true });
      Object.defineProperty(event, 'keyCode', { value: 229 });
      node.dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(compositionClaimed, false, 'the feed must leave the composition-ending key alone');

    if (!phone) await keptRow.hover();
    await focus(toggle);
    const beforeEditing = writes.length;
    await page.keyboard.press('Meta+Enter');
    const editor = page.locator('#writing-body:visible, #inline-writing-body:visible');
    await editor.waitFor();
    await editor.fill('A draft line');
    await page.keyboard.press('Meta+Backspace');
    assert.equal(await focused(editor), true);
    assert.equal(writes.length, beforeEditing, 'the active composer owns its editing key');
    await editor.clear();

    if (!phone) {
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      await keptRow.hover();
      await page.evaluate(() => document.activeElement.blur());
      const hovered = replyToTrash();
      await page.keyboard.press('Meta+Backspace');
      assert.equal((await hovered).status, 'committed');
      assert.equal(writes.at(-1).target.message_id, kept.message_id, 'a kept row still accepts its hover shortcut');
    }

    // With no newer focus, a confirmed feed Trash moves to the next title.
    await page.reload();
    await page.locator('body[data-ready=true]').waitFor();
    const feedSections = page.locator('#messages > .reply-stack:visible');
    const order = await feedSections.evaluateAll(rows => rows.map(row => row.dataset.dossier));
    const rootAt = order.indexOf(root);
    assert.ok(rootAt >= 0);
    const adjacent = order[rootAt + 1] ?? order[rootAt - 1];
    assert.ok(adjacent);
    await focus(toggle);
    const nextTrash = replyToTrash();
    await page.keyboard.press('Meta+Backspace');
    assert.equal((await nextTrash).status, 'committed');
    const neighboringTitle = feedSections.and(page.locator(`[data-dossier="${adjacent}"]`))
      .locator(':scope > .stack-toggle:focus, :scope > .stack-frame-head .stack-name:focus');
    await neighboringTitle.waitFor();
    await page.screenshot({ path: join(out, engine + '-' + width + '-' + colorScheme + '-neighbor.png') });
    const nextUndo = replyToTrash();
    await undo();
    assert.equal((await nextUndo).status, 'committed');
    await section.waitFor();
    await neighboringTitle.waitFor();

    const deckId = topic_id + '-deck';
    await commit({ method: 'outcome_reference', item_id: deckId, title: 'Survey notebook',
      body: '## Working copy\n\nOld notes\n\n## Field notes\n\nCurrent notes\n' });
    const trashWrites = writes.length;
    await page.goto(origin + '/?cards=' + deckId);
    await page.locator('body[data-ready=true]').waitFor();
    const deck = page.locator('#deck-page');
    const deckCard = deck.locator('.deck-card').filter({ hasText: 'Working copy' });
    await deckCard.and(deck.locator('[aria-current=true]')).press('Meta+Backspace');
    await deckCard.waitFor({ state: 'detached' });
    await deck.locator('.deck-card').filter({ hasText: 'Field notes' }).waitFor();
    assert.equal(writes.length, trashWrites, 'Deck handled its card removal');
    await page.close();
    console.log(engine + ' ' + width + ' ' + colorScheme + ': refusal, held key, late focus, revision conflict and shared Undo passed');
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
