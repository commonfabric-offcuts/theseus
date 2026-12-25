import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine, mode] = process.argv.slice(2);
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
await mkdir(out, { recursive: true });
let browser;

try {
  const { origin, token, instance_id, actor, agent } = await control({ method: 'ready' });
  const request = async (path, body) => {
    const response = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const { authority: { authority_id, authority_epoch } } = await request('bootstrap');
  const command = async (kind, target, args, expected = {}) => {
    const receipt = await request('command', { v: 1, instance_id, operation_id: randomUUID(), kind, target,
      args, expected: { ...expected, authority: { authority_id, authority_epoch } } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const view = (name, args) => request('view', { name, args });
  const post = async (topic_id, body, sender = 'person', post_args = {}) => {
    const receipt = await control({ method: 'agent_message', operation_id: randomUUID(),
      topic_id, sender, body, whole_topic: true, post_args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const reply = (topic, parent, words) => post(topic, words, agent, {
    reply_to: parent, reply_without_quote: 'The native check answers the whole fixture item.',
  });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const repeatTouches = mode === 'touch-repeat';
  const cells = repeatTouches ? Array.from({ length: 10 }, () => [390, 'black', 'dark'])
    : mode === 'quick' ? [[1440, 'paper', 'light'], [390, 'black', 'dark']]
    : [1440, 390].flatMap(width => ['black', 'paper'].flatMap(look =>
      ['light', 'dark'].map(color => [width, look, color])));
  for (const [index, [width, look, colorScheme]] of cells.entries()) {
    const phone = width === 390, layout = `conversation-${width}-${look}-${colorScheme}`;
    const key = repeatTouches ? `${layout}-${index + 1}` : layout;
    const title = 'Harbor plan ' + index;
    const { conversation_id: topic } = await command('workspace.create', {}, {
      id: key, title, team: [agent], coordinator: agent,
    });
    const notices = [];
    for (let number = 1; number <= (index === 0 && !repeatTouches ? 50 : 2); number++) {
      notices.push(await post(topic, 'Runner report ' + number, agent, {
        intent: 'tell', addressees: [actor], divergence_reason: 'A separate notice in the fixture.',
      }));
    }
    const initial = await post(topic, 'Where does the repair stand?');
    const answered = await reply(topic, initial, 'The west pier is open.');
    const pending = await post(topic, 'What is still left to do?');
    const opened = await post(topic, 'The site needs another topic.');
    const filed = await post(topic, 'Give the repair a pipeline item.');
    await command('opening.save', { opening_id: key + '-opening' }, {
      workspace_id: key, topic_id: key + '-report', title: 'Repair report',
      participants: [], body: 'Report', attachments: [], source_message_id: opened,
    }, { opening_revision: 0 });
    await command('opening.publish', { opening_id: key + '-opening' }, {}, { opening_revision: 1 });
    await command('pipeline.configure', { workspace_id: key }, { enabled: true }, { pipeline_revision: 0 });
    await command('pipeline.item_add', { workspace_id: key }, {
      title: 'Repair the east pier', sources: [{ message_id: filed }],
    });
    const context = await browser.newContext({ viewport: { width, height: 890 }, colorScheme,
      reducedMotion: 'reduce', hasTouch: phone, isMobile: phone });
    let page;
    const result = { key, pageErrors: [] };
    results.push(result);
    const openPage = async () => {
      const opened = await context.newPage();
      opened.setDefaultTimeout(10000);
      opened.on('pageerror', error => { if (page === opened) result.pageErrors.push(error.message); });
      return opened;
    };
    try {
      await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      if (repeatTouches) await context.addInitScript(() => {
        window.dockSwitchEvents = [];
        for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'touchend', 'click']) {
          document.addEventListener(type, event => {
            const dock = document.querySelector('#open-dossiers-popup[open]');
            if (!dock) return;
            const control = event.target.closest('button[data-view]');
            window.dockSwitchEvents.push({ type, target: event.target.className?.baseVal ?? event.target.className,
              mode: control?.dataset.view, disabled: control?.getAttribute('aria-disabled'),
              pressed: control?.getAttribute('aria-pressed'), time: performance.now() });
          }, { capture: true, passive: true });
        }
      });
      page = await openPage();
      const press = locator => phone ? locator.tap() : locator.click();
      const dock = () => page.locator(phone ? '#open-dossiers-popup' : '#things .things-sec[data-key=dossiers]');
      const grouped = () => dock().locator('button[data-open-notices]');
      const row = id => dock().locator(`button[data-open-dossier="${id}"]`);
      const stack = id => page.locator(`#messages > .reply-stack[data-dossier="${id}"]`);
      const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
      const ready = () => page.locator('body[data-ready=true]').waitFor();
      const openDock = async () => {
        if (await dock().evaluate(el => el.open)) return;
        await press(phone ? page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first()
          : dock().locator('.things-disclosure'));
      };
      const closePhoneDock = async () => {
        if (phone && await dock().isVisible()) await page.keyboard.press('Escape');
      };
      const showFeedDossier = async id => {
        if (!await stack(id).isVisible()) {
          await openDock();
          await press(row(id));
          await closePhoneDock();
        }
        await stack(id).waitFor();
      };
      const chooseView = async (name, enabled) => {
        await openDock();
        const choice = dock().getByRole('button', { name, exact: true });
        const receipt = page.waitForResponse(response => {
          const sent = response.request().postDataJSON();
          return sent?.kind === 'dossier_order.set' && sent.args?.enabled === enabled;
        });
        receipt.catch(() => {});
        await press(choice);
        assert.equal((await (await receipt).json()).status, 'committed');
        await page.locator('#messages[data-single-dossier-view]').waitFor({ state: enabled ? 'attached' : 'detached' });
      };
      const measured = page.waitForRequest(request => request.postDataJSON()?.args?.records?.some(row =>
        row.kind === 'topic_open' && row.topic_id === topic), { timeout: 20000 });
      measured.catch(() => {});
      await page.goto(origin + '/?conversation=' + key);
      await ready();
      assert.equal(await page.locator('#topic-title').textContent(), title);
      assert.equal(await page.locator('#workspace-name').isVisible(), false);
      assert.equal(await page.getByRole('tab', { name: 'Conversation', exact: true }).count(), 0);
      if (index === 0 && !phone) {
        await page.getByRole('button', { name: 'New message', exact: true }).click();
        const sheet = page.locator('#new-message-sheet');
        const field = sheet.locator('#inline-writing-body');
        await field.fill('#Repair');
        await field.press('End');
        const destination = sheet.getByRole('listbox', { name: 'Topics and outcomes' });
        await destination.getByRole('option', { name: /Repair report/ }).first().waitFor();
        assert.equal(await sheet.getByRole('tab', { name: 'Conversation', exact: true }).count(), 0);
        await field.fill('');
        await sheet.locator('#new-message-close').click();
        result.pencilDestination = true;
      }
      const timing = (await measured).postDataJSON().args.records.find(row => row.kind === 'topic_open');
      result.firstCard = { fromNavigation: timing.first_card_ms, fromReads: timing.first_card_ms - timing.burst_ms };
      assert.ok(timing.first_card_ms > 0 && timing.burst_ms > 0 &&
        (repeatTouches || result.firstCard.fromReads <= 300),
        JSON.stringify(result.firstCard));
      await openDock();
      await grouped().getByText(`${notices.length} posts, no replies`).waitFor();
      assert.ok(await grouped().evaluate(el => el.parentElement === el.parentElement.parentElement.lastElementChild));
      await press(grouped());
      const noticesPage = page.locator('#messages .notices-page-heading');
      await noticesPage.getByRole('heading', { name: 'Notices' }).waitFor();
      assert.equal(await page.locator('#messages > [data-notice-card]:visible').count(), notices.length);
      if (notices.length === 50) {
        await press(noticesPage.getByRole('button', { name: 'Archive', exact: true }));
        const undo = page.locator('.release-toast', { hasText: `Archived ${notices.length} notices` });
        await undo.getByRole('button', { name: /Undo/ }).waitFor();
        await press(undo.getByRole('button', { name: /Undo/ }));
        await openDock();
        await grouped().getByText(`${notices.length} posts, no replies`).waitFor();
        await press(grouped());
        await noticesPage.waitFor();
        result.archiveUndo = true;
      }
      await post(topic, 'The notice has been followed up.', 'person', { reply_to: notices[0] });
      await page.waitForFunction(id => !document.querySelector(`#messages > [data-notice-card][data-dossier="${id}"]`), notices[0]);
      // The group drops back to an ordinary row in the two-notice cells.
      if (notices.length === 2) await noticesPage.waitFor({ state: 'detached' });
      // Open the canonical link independently of the old document's reads.
      const previous = page;
      page = await openPage();
      await previous.close();
      await page.goto(origin + '/?topic=' + topic);
      await ready();
      await showFeedDossier(initial);
      await card(initial).locator('.item-tag', { hasText: /^Answered$/ }).waitFor();
      assert.equal(await stack(initial).locator(`[data-id="${answered}"]`).count(), 1);
      if (phone) {
        await press(stack(initial).locator('.stack-who').first());
        await press(stack(initial).locator(':scope > .stack-tools [data-tool=menu]'));
        await press(page.getByRole('menu', { name: 'This message' }).locator('[data-menu-key=keep-dossier]'));
      } else {
        await press(stack(initial).getByRole('button', { name: 'Close · stays in Dossiers', exact: true }));
      }
      await stack(initial).waitFor({ state: 'hidden' });
      await openDock();
      await row(initial).and(dock().locator('button[data-kept]')).waitFor();
      await reply(topic, initial, 'Inspection is complete.');
      await row(initial).and(dock().locator('button:not([data-kept])')).waitFor();

      for (const [id, label] of [[pending, 'New'], [opened, 'Taken into a topic'], [filed, 'On the pipeline']]) {
        await showFeedDossier(id);
        await card(id).locator('.item-tag', { hasText: new RegExp('^' + label + '$') }).waitFor();
      }
      if (!phone && index === 0) {
        await command('message.star', { message_id: filed }, { starred: true }, { star_revision: 0 });
        await openDock();
        const bookmarked = row(filed);
        await bookmarked.click({ modifiers: ['Shift'] });
        await bookmarked.press('Shift+F10');
        const close = page.getByRole('menuitem', { name: 'Close 1', exact: true });
        const moved = page.waitForResponse(response => response.request().postDataJSON()?.args?.act === 'stack.aside');
        moved.catch(() => {});
        await close.click();
        assert.equal((await (await moved).json()).status, 'committed');
        await row(filed).and(dock().locator('button[data-kept]')).waitFor();
        await stack(filed).waitFor({ state: 'hidden' });
        result.starredBatchClose = true;
      }
      await chooseView('One dossier at a time', true);
      await openDock();
      await press(row(pending));
      await closePhoneDock();
      const active = stack(pending).locator('[data-id="' + pending + '"] .message-preview').first();
      await active.waitFor();
      assert.equal(await page.locator('#messages > .reply-stack:visible').count(), 1);
      await page.screenshot({ path: join(out, key + '.png') });
      if (phone && engine === 'chromium') {
        await active.scrollIntoViewIfNeeded();
        const box = await active.boundingBox();
        const x = Math.round(box.x + 10), y = Math.round(box.y + box.height / 2);
        const cdp = await context.newCDPSession(page);
        for (const [type, dx] of [['touchStart', 0], ['touchMove', 38], ['touchMove', 92], ['touchEnd', 92]]) {
          await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }] });
        }
        await cdp.detach();
      } else if (phone) {
        // Put-it-away is the touch alternative to the same swipe path.
        await press(stack(pending).getByRole('button', { name: 'Put away' }));
      } else {
        await active.hover();
        await page.mouse.wheel(-91, 0);
      }
      await stack(pending).waitFor({ state: 'hidden' });
      // Restore the actor-wide preference before the next matrix case.
      await chooseView('Every dossier in the feed', false);
      assert.deepEqual(result.pageErrors, []);
      result.checked = { notices: notices.length, tags: 4, close: true, reopen: true, one: true, swipe: !phone || engine === 'chromium' };
    } catch (error) {
      result.failure = String(error);
      await page.screenshot({ path: join(out, key + '-failed.png'), timeout: 2500 }).catch(() => {});
      if (!repeatTouches) throw error;
    } finally {
      if (repeatTouches) {
        result.switchEvents = await page?.evaluate(() => window.dockSwitchEvents).catch(() => null);
        const order = await view('capabilities', {});
        if (order.steady_dossier_order.enabled)
          await command('dossier_order.set', {}, { enabled: false }, { order_revision: order.steady_dossier_order.revision });
      }
      await context.close();
    }
  }
  if (repeatTouches) {
    assert.equal(results.filter(result => result.checked?.one).length, 10, 'All ten phone Dock switches must complete');
  }
  const { conversation_id: empty } = await command('workspace.create', {}, {
    id: 'empty-outcome-1240', title: 'An empty harbor', team: [agent],
  });
  await command('workspace.owner_set', { workspace_id: 'empty-outcome-1240' }, { owner_id: agent }, { workspace_revision: 1 });
  const record = await view('topic', { topic_id: empty });
  assert.equal(record.topic.owner_id, agent);
  const page = await browser.newPage();
  await page.goto(origin + '/?conversation=empty-outcome-1240');
  await page.locator('body[data-ready=true]').waitFor();
  assert.equal(await page.locator('#topic-title').textContent(), 'An empty harbor');
  assert.equal(await page.locator('#messages .message-card').count(), 0);
  assert.equal(await page.getByRole('tab', { name: 'Conversation', exact: true }).count(), 0);
  const dock = page.locator('#things .things-sec[data-key=dossiers]');
  await dock.getByRole('button', { name: 'One dossier at a time' }).click();
  const caught = page.locator('.one-dossier-caught-up');
  await caught.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
  assert.deepEqual(await caught.locator(':scope > *').allTextContents(), ['You’re all caught up']);
  await dock.getByRole('button', { name: 'Every dossier in the feed' }).click();
  await page.locator('#messages[data-single-dossier-view]').waitFor({ state: 'detached' });
  await page.close();
  results.push({ empty: true, nonOwner: true, caughtUpTitle: true });

  const { conversation_id: unreadTopic } = await command('workspace.create', {}, {
    id: 'unread-outcome-1240', title: 'The unread harbor', team: [agent], coordinator: agent,
  });
  const unreadRoot = await post(unreadTopic, 'When does the tide turn?');
  const unread = await post(unreadTopic, 'It turns at noon.', agent, {
    reply_to: unreadRoot, intent: 'tell', addressees: [actor],
    reply_without_quote: 'The whole fixture item receives an answer.',
  });
  await post(unreadTopic, 'Plan the next crossing.');
  const { feed } = await view('topic_opening', { topic_id: unreadTopic });
  assert.equal(feed.oldest_unread.id, unread);
  assert.equal(feed.unread_dossier_id, unreadRoot);
  const unreadContext = await browser.newContext();
  const unreadPage = await unreadContext.newPage();
  const seen = unreadPage.waitForResponse(response => {
    const sent = response.request().postDataJSON();
    return sent?.kind === 'topic.read_through' && sent.target.topic_id === unreadTopic &&
      Number.isInteger(sent.args?.seen_revisions?.[unread]);
  });
  seen.catch(() => {});
  await unreadPage.goto(origin + '/?topic=' + unreadTopic + '&at=unread');
  await unreadPage.locator(`#messages [data-dossier="${unreadRoot}"] .message-card[data-id="${unread}"]:focus`).waitFor();
  assert.equal((await (await seen).json()).status, 'committed');
  await unreadPage.close();
  const reloaded = await unreadContext.newPage();
  await reloaded.goto(origin + '/?topic=' + unreadTopic);
  await reloaded.locator(`#messages [data-dossier="${unreadRoot}"] .message-card[data-id="${unread}"]`).waitFor();
  assert.equal((await view('topic_unread', { topic_id: unreadTopic })).oldest_unread, null);
  await unreadContext.close();
  results.push({ unreadLanding: true, readStateAfterReopen: true });
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.equal((await exit).code, 0, errors());
  await writeFile(join(out, 'results.json'), JSON.stringify({ engine, results }, null, 2));
}
