import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const results = [];
for (const width of [1280, 390]) {
  // Each viewport reads a fresh topic. The desktop reload case grows its history.
  const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(child);
  try {
    const { origin, agent, actor } = await control({ method: 'ready' });
    const topic = 'dossier-toolbar-801';
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop schedule' }] });
    const committed = receipt => (assert.equal(receipt.status, 'committed', JSON.stringify(receipt)), receipt.result);
    const post = async (operation, sender, body, parent = null, joinTopic = false) => committed(await control({
      method: 'agent_message', operation_id: operation, topic_id: topic, sender, join: joinTopic, whole_topic: true, body,
      post_args: parent ? { reply_to: parent, reply_without_quote: 'The note refers to the workshop.' }
        : sender === agent ? { divergence_reason: 'A separate workshop dossier.' } : {},
    })).message_id;
    const root = await post('801-covered', agent, 'The workshop starts at nine.', null, true);
    const direct = await post('801-direct', agent, 'Please reserve a breakout room.', root);
    const nested = await post('801-nested', agent, 'Room two now has a projector.', direct);
    const plain = await post('801-plain', 'person', 'Registration closes at noon.');
    const latest = await post('801-latest', agent, 'The registration desk will stay open until lunch.', plain);
    const nestedPlain = await post('817-nested', 'fixture-outside-agent', 'Additional tickets are ready.', latest, true);
    // The agent's answer folds the person's message in Core. Start this case
    // after the person has opened that first card again.
    committed(await control({ method: 'stack_act', sender: actor, kind: 'message.fold',
      message_id: plain, operation_id: '817-open-first', args: { folded: false } }));
    const partial = await post('817-partial', 'person', 'A longer dossier has earlier pages.');
    const partialReplies = [];
    for (let i = 0; i < 58; i++)
      partialReplies.push(await post('818-earlier-' + i, agent, 'Earlier registration reply ' + i, partial));
    const own = await post('801-own', 'person', 'I will bring the workshop handouts.');
    const ownLatest = await post('801-own-latest', agent, 'Print two extra copies for the presenters.', own);
    committed(await control({ method: 'stack_act', sender: actor, kind: 'stack.cover',
      message_id: own, operation_id: '801-own-cover', args: { nature: 'Build', stands: 'The handouts are ready.' } }));
    committed(await control({ method: 'stack_act', sender: agent, kind: 'stack.cover',
      message_id: root, operation_id: '801-cover', args: { nature: 'Build', stands: 'The workshop is ready.' } }));

    const phone = width === 390;
    const browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
    try {
      const context = await browser.newContext({
        viewport: { width, height: 900 }, hasTouch: phone, reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light',
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const stack = id => page.locator(`#messages .reply-stack[data-stack="${id}"]`);
      const tools = id => stack(id).locator(':scope > .stack-tools');
      const ask = page.locator(`[data-cover-window-source="${root}"] .cover-ask-field:enabled`);
      const covered = tools(root), coverless = tools(plain);
      const pop = covered.getByRole('button', { name: 'Pop out dossier', exact: true });
      const close = page.getByRole('button', { name: 'Close (Esc)', exact: true });
      const focus = field => page.waitForFunction(element => document.activeElement === element, field);
      const openMore = async id => {
        const card = stack(id).locator('.message-card:visible').last();
        if (!await card.evaluate(element => element.classList.contains('lit'))) {
          await card.locator('.message-author').tap();
          await card.and(page.locator('.lit')).waitFor();
        }
        await tools(id).getByRole('button', { name: 'More for this dossier' }).tap();
      };
      const reply = async (id, label) => {
        if (phone) {
          await openMore(id);
          await page.getByRole('menuitem', { name: label, exact: true }).tap();
        } else {
          await tools(id).getByRole('button', { name: label, exact: true }).click();
        }
      };
      const ownSheet = page.locator(`[data-cover-window-source="${own}"]`);
      const ownAsk = ownSheet.locator('.cover-ask-field:disabled');
      const ownWriting = page.locator(`#reply-${ownLatest}-writing-body`);
      await ownAsk.waitFor({ state: 'attached' });
      assert.equal(await ownAsk.isVisible(), false);
      const fallbackLabel = 'Reply to the latest message';
      if (phone) {
        await openMore(own);
        const menu = page.getByRole('menu', { name: 'This message', exact: true });
        await menu.getByRole('menuitem', { name: fallbackLabel, exact: true }).waitFor();
        assert.equal(await menu.getByRole('menuitem', { name: 'Ask about this dossier' }).count(), 0);
        await menu.screenshot({ path: join(output, '390-self-cover-more.png') });
        await menu.getByRole('menuitem', { name: fallbackLabel, exact: true }).tap();
      } else {
        await reply(own, fallbackLabel);
        await ownWriting.waitFor();
        await stack(own).screenshot({ path: join(output, '1280-self-cover-reply.png') });
      }
      await ownWriting.waitFor();
      await focus(await ownWriting.elementHandle());
      await ownWriting.press('Escape');
      await ownWriting.waitFor({ state: 'hidden' });
      await ask.waitFor();
      await reply(root, 'Ask about this dossier');
      assert.equal(await ask.evaluate(element => document.activeElement === element), true,
        'the dossier Reply puts focus in the cover Ask field');
      assert.equal(await page.locator(`#reply-${nested}-writing-body:visible`).count(), 0);
      await page.screenshot({ path: join(output, width + '-cover-ask.png') });
      const currentAsk = page.locator(`[data-cover-window-source="${root}"] .cover-ask-field`);
      const arrow = covered.locator('[data-tool=reply]');
      const arrowLabel = label => page.waitForFunction(([id, label]) =>
        document.querySelector(`.reply-stack[data-stack="${id}"] [data-tool=reply]`)?.getAttribute('aria-label') === label, [root, label]);
      if (phone) {
        await openMore(root);
        const menu = page.getByRole('menu', { name: 'This message', exact: true });
        await menu.getByRole('menuitem', { name: 'Ask about this dossier' }).waitFor();
        await currentAsk.evaluate(field => { field.disabled = true; });
        await menu.waitFor({ state: 'hidden' });
        await openMore(root);
        await menu.getByRole('menuitem', { name: fallbackLabel, exact: true }).waitFor();
        await currentAsk.evaluate(field => { field.disabled = false; });
        await menu.waitFor({ state: 'hidden' });
      } else {
        // Press before the observer can repaint the old button title.
        await arrow.evaluate((button, id) => {
          document.querySelector(`[data-cover-window-source="${id}"] .cover-ask-field`).disabled = true;
          button.click();
        }, root);
        const changedWriting = page.locator(`#reply-${nested}-writing-body`);
        await changedWriting.waitFor();
        await focus(await changedWriting.elementHandle());
        await changedWriting.press('Escape');
        await changedWriting.waitFor({ state: 'hidden' });
        await currentAsk.evaluate(field => { field.disabled = false; });
      }
      await arrowLabel('Ask about this dossier');
      await reply(plain, 'Reply to the latest message');
      const writing = page.locator(`#reply-${nestedPlain}-writing-body`);
      await writing.waitFor();
      await focus(await writing.elementHandle());
      await writing.press('Escape');
      await writing.waitFor({ state: 'hidden' });
      const popPlain = coverless.getByRole('button', { name: 'Pop out dossier', exact: true });
      const popPartial = tools(partial).getByRole('button', { name: 'Pop out dossier', exact: true });
      await stack(partial).waitFor();
      assert.equal(await popPartial.count(), phone ? 0 : 1,
        'desktop offers a coverless dossier window while earlier pages are missing');
      if (phone) {
        assert.equal(await popPlain.count(), 0);
        assert.equal(await pop.count(), 0);
      } else {
        const panel = page.locator(`.message-window[data-window-cover="${root}"]`);
        await pop.scrollIntoViewIfNeeded();
        assert.equal(await page.evaluate(() => matchMedia('(hover:hover) and (pointer:fine)').matches), true);
        const cdp = await context.newCDPSession(page);
        const touchPop = async (button, fallback) => {
          await button.focus();
          const box = await button.boundingBox();
          assert.ok(box);
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{
            x: box.x + box.width / 2, y: box.y + box.height / 2,
          }] });
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          assert.equal(await page.locator('html[data-touch-card-tools]').count(), 1);
          assert.equal(await button.isVisible(), false);
          assert.equal(await panel.count(), 0);
          assert.equal(await fallback.evaluate(el => document.activeElement === el), true);
        };
        const replyButton = covered.getByRole('button', { name: 'Ask about this dossier' });
        const sheet = page.locator(`[data-cover-window-source="${root}"]`);
        const coverPop = sheet.getByRole('button', { name: 'Pop out cover', exact: true });
        const coverMore = sheet.locator('.message-window-more');
        try {
          await touchPop(pop, replyButton);
          await page.keyboard.press('Tab');
          await pop.waitFor();
          assert.equal(await page.locator('html[data-touch-card-tools]').count(), 0);
          await coverPop.scrollIntoViewIfNeeded();
          await page.mouse.move(30, 90);
          await touchPop(coverPop, coverMore);
          assert.equal(await pop.isVisible(), false);
          const coverArea = await sheet.boundingBox();
          await page.screenshot({ path: join(output, 'cover-pop-out-after-touch.png'),
            clip: { x: coverArea.x, y: coverArea.y, width: coverArea.width, height: coverArea.height } });
        } finally { await cdp.detach(); }
        await page.mouse.move(35, 400);
        await covered.getByRole('button', { name: 'Ask about this dossier' }).hover();
        await pop.waitFor();
        for (let run = 0; run < 2; run++) {
          if (run === 0) await pop.click();
          else await pop.press('Enter');
          await panel.waitFor();
          await panel.locator('[data-cover-window-source]').waitFor();
          const first = await post('801-window-direct-' + run, agent, 'A room reservation just arrived.', root);
          const childReply = await post('801-window-nested-' + run, agent, 'Put the projector in that room.', first);
          const windowed = panel.locator('[data-floating-entry]');
          await panel.locator(`[data-floating-entry][data-id="${childReply}"]`).waitFor({ state: 'attached' });
          const ids = await windowed.evaluateAll(entries => entries.map(entry => entry.dataset.id));
          assert.ok(ids.includes(first) && ids.includes(childReply));
          if (run === 0) {
            await panel.locator('.message-window-title').press('Enter');
            await reply(root, 'Ask about this dossier');
            await focus(await panel.locator('.cover-ask-field:enabled').elementHandle());
          }
          assert.equal(await page.locator(`[data-window-message="${root}"]`).count(), 0);
          if (run === 0) await page.screenshot({ path: join(output, width + '-cover-window.png') });
          await close.click();
          await panel.waitFor({ state: 'detached' });
          assert.equal(await pop.evaluate(el => document.activeElement === el), true);
        }
      }
      if (!phone) {
        await coverless.getByRole('button', { name: 'Reply to the latest message' }).hover();
        await popPlain.click();
        const panel = page.locator(`[data-window-dossier="${plain}"]`);
        const windowEntry = id => panel.locator(`[data-floating-entry][data-id="${id}"]`);
        await panel.waitFor();
        const first = panel.locator(`.dossier-window-first .message-card[data-id="${plain}"]`);
        const firstAuthor = first.locator(':scope > .message-author');
        const header = panel.locator(':scope > header');
        await firstAuthor.waitFor();
        assert.equal(await firstAuthor.evaluate(node => node.classList.contains('message-window-header')), false);
        assert.equal(await header.locator('.message-window-byline').textContent(), 'Dossier');
        assert.equal(await header.locator('.message-window-preview').textContent(), '· 2 replies');
        for (const id of [latest, nestedPlain]) await windowEntry(id).waitFor({ state: 'attached' });
        assert.equal(await page.locator(`[data-window-message="${plain}"]`).count(), 0);
        const member = await post('817-joined', agent, 'A note that belongs with registration.');
        committed(await control({ method: 'stack_act', sender: agent, kind: 'stack.join',
          message_id: member, operation_id: '817-join-note', args: { into: plain } }));
        await windowEntry(member).waitFor({ state: 'attached' });
        assert.equal(await header.locator('.message-window-preview').textContent(), '· 3 replies');
        await header.getByRole('button', { name: 'Star for me' }).click();
        await header.getByRole('button', { name: 'Unstar' }).waitFor();
        await header.getByRole('button', { name: 'Unstar' }).click();
        await header.getByRole('button', { name: 'Star for me' }).waitFor();
        await firstAuthor.waitFor();
        await page.screenshot({ path: join(output, '1280-coverless-window.png') });
        const record = panel.locator('.cover-window-record-toggle');
        if (!(await windowEntry(member).isVisible())) await record.click();
        const author = windowEntry(member).locator('.message-author');
        const aim = await author.evaluate(async row => {
          row.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const box = row.getBoundingClientRect();
          const hits = [];
          for (let y = box.top + 4; y < box.bottom; y += 4) {
            for (let x = box.right - 8; x > box.left + 8; x -= 8) {
              const at = document.elementFromPoint(x, y);
              const control = at?.closest('a, button, input, textarea, [contenteditable], [role=button]');
              if (row.contains(at) && !row.contains(control)) return { point: { x, y } };
              if (hits.length < 6) hits.push(at?.outerHTML.slice(0, 180));
            }
          }
          return { box: box.toJSON(), hits, html: row.outerHTML.slice(0,400) };
        });
        assert.ok(aim.point, JSON.stringify(aim));
        const { x, y } = aim.point;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 80, y + 35, { steps: 8 });
        await page.mouse.up();
        const separate = page.locator(`[data-window-message="${member}"]`);
        await separate.waitFor();
        await windowEntry(member).waitFor({ state: 'detached' });
        assert.equal(await page.locator(`[data-floating-entry][data-id="${member}"]`).count(), 1);
        await separate.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
        await windowEntry(member).waitFor({ state: 'attached' });
        committed(await control({ method: 'stack_act', sender: actor, kind: 'message.fold',
          message_id: plain, operation_id: '817-fold-first', args: { folded: true } }));
        await page.reload();
        await panel.waitFor();
        await first.locator(':scope > .message-folded').waitFor();
        assert.equal(await header.locator('.message-window-byline').textContent(), 'Dossier');
        await windowEntry(member).waitFor({ state: 'attached' });
        committed(await control({ method: 'stack_act', sender: agent, kind: 'stack.join',
          message_id: member, operation_id: '817-split-note', args: { into: null } }));
        await windowEntry(member).waitFor({ state: 'detached' });

        // The saved whole window was opened with every member loaded. Let it
        // grow so reopening the topic needs more than one 30-message read.
        const more = [];
        for (let index = 0; index < 42; index++) {
          more.push(await post('817-growth-' + index, agent, 'Registration reply ' + index, plain));
        }
        await windowEntry(more.at(-1)).waitFor({ state: 'attached' });
        const restoredPages = [];
        page.on('request', request => {
          if (!request.url().endsWith('/api/view') || !request.postData()) return;
          const view = request.postDataJSON();
          if (view.name === 'topic_messages' && view.args.dossier_id === plain && view.args.limit === 30)
            restoredPages.push(view.args.cursor);
        });
        await page.reload();
        await windowEntry(latest).waitFor({ state: 'attached' });
        await windowEntry(more.at(-1)).waitFor({ state: 'attached' });
        assert.ok(restoredPages.length >= 2, 'restoring the whole window reads more than one page');
        assert.equal(new Set(restoredPages).size, restoredPages.length, 'each recovery cursor advances');
        await panel.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
        await panel.waitFor({ state: 'detached' });

        await tools(partial).getByRole('button', { name: 'More for this dossier' }).hover();
        await popPartial.click();
        const historyPanel = page.locator(`[data-window-dossier="${partial}"]`);
        const recordRows = historyPanel.locator('.cover-window-record');
        const earlierMessages = recordRows.getByRole('button', { name: 'Earlier messages', exact: true });
        await historyPanel.waitFor();
        const idsWithin = parent => parent.locator('[data-floating-entry]').evaluateAll(
          entries => entries.map(entry => entry.dataset.id));
        const initial = await idsWithin(historyPanel);
        const older = partialReplies.filter(id => !initial.includes(id));
        assert.ok(older.length > 30 && older.length <= 60, 'exactly two earlier pages are outstanding');
        await historyPanel.locator('.cover-window-record-toggle').click();
        const readsEarlier = request => {
          if (!request.url().endsWith('/api/view')) return false;
          const view = request.postDataJSON();
          return view.name === 'topic_messages' && view.args.dossier_id === partial && view.args.limit === 30;
        };
        let release;
        const resumeEarlier = new Promise(resolve => { release = resolve; });
        const pauseFirstPage = async route => {
          if (readsEarlier(route.request())) await resumeEarlier;
          await route.continue();
        };
        await page.route('**/api/view', pauseFirstPage);
        try {
          await Promise.all([page.waitForRequest(readsEarlier), earlierMessages.click()]);
          const loadingHistory = recordRows.getByRole('button', { name: 'Loading…', exact: true });
          await loadingHistory.waitFor();
          assert.equal(await loadingHistory.getAttribute('aria-disabled'), 'true');
          const arrival = await post('818-during-history', agent, 'Registration now closes at one.', partial);
          const newest = historyPanel.locator(`.cover-window-messages [data-floating-entry][data-id="${arrival}"]`);
          await newest.waitFor({ state: 'attached' });
          release();
          await earlierMessages.waitFor();
          await page.waitForFunction(el => el.getAttribute('aria-disabled') === 'false',
            await earlierMessages.elementHandle());
          const firstPage = new Set(await idsWithin(recordRows));
          assert.ok(firstPage.has(older.at(-1)) && !firstPage.has(older[0]), 'the nearer page loads first');

          // A partial restore stops at the loaded page. The reader can ask for the rest.
          await page.reload();
          await recordRows.locator(`[data-floating-entry][data-id="${older.at(-1)}"]`).waitFor({ state: 'attached' });
          assert.equal(await historyPanel.locator(`[data-floating-entry][data-id="${older[0]}"]`).count(), 0);
          await historyPanel.locator('.cover-window-record-toggle').click();
          await earlierMessages.scrollIntoViewIfNeeded();
          const row = await earlierMessages.boundingBox();
          const panelBounds = await historyPanel.boundingBox();
          const cropTop = Math.floor(Math.max(panelBounds.y, row.y - 48));
          const clip = {
            x: Math.floor(panelBounds.x), y: cropTop, width: Math.floor(panelBounds.width),
            height: Math.ceil(Math.min(panelBounds.y + panelBounds.height, row.y + row.height + 36) - cropTop),
          };
          await page.mouse.move(0, 0);
          await page.screenshot({ path: join(output, '1280-earlier-messages-rest.png'), clip });
          await earlierMessages.hover();
          await page.screenshot({ path: join(output, '1280-earlier-messages-hover.png'), clip });
          await earlierMessages.focus();
          await earlierMessages.press('Enter');
          await earlierMessages.waitFor({ state: 'hidden' });
          assert.equal(await historyPanel.locator('.cover-window-record-toggle').evaluate(
            control => control === control.ownerDocument.activeElement), true, 'the last page returns focus to Record');
          assert.deepEqual((await idsWithin(recordRows)).filter(id => older.includes(id)), older);
          assert.equal(await newest.count(), 1, 'the concurrent arrival remains single in the stream');
          await page.reload();
          await recordRows.locator(`[data-floating-entry][data-id="${older[0]}"]`).waitFor({ state: 'attached' });
          assert.deepEqual((await idsWithin(recordRows)).filter(id => older.includes(id)), older);
          assert.equal((await idsWithin(historyPanel)).filter(id => id === arrival).length, 1);
          await historyPanel.locator('.cover-window-record-toggle').click();
          await page.screenshot({ path: join(output, '1280-dossier-window-history.png') });
        } finally {
          release();
          await page.unrouteAll({ behavior: 'wait' });
        }
      }
      results.push({ width, ask: true, latest: true, selfCoverLatest: true,
        changingAsk: true, coverlessPop: !phone, dossierHistory: !phone, mixedInput: !phone });
      await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
      console.log(width + ': dossier Reply and Pop out checks passed');
    } finally { await browser.close(); }
  } finally {
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
