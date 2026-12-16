import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const writing = Array.from({ length: 9 }, (_, i) => `Observation ${i + 1}: a clear morning at the station.`).join('\n');
const viewports = [760, 900, 1100].map(height => ({ width: 1440, height }));
viewports.push({ width: 390, height: 844 });
const failures = [];
const caret = locator => locator.evaluate(input => ({
  focused: input === document.activeElement, start: input.selectionStart, end: input.selectionEnd, length: input.value.length,
}));
let browser;
try {
  await mkdir(out, { recursive: true });
  const { origin, instance_id, token, actor, agent } = await control({ method: 'ready' });
  const headers = { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' };
  const bootstrap = await (await fetch(origin + '/api/bootstrap', { headers })).json();
  const { authority_id, authority_epoch } = bootstrap.authority;
  const order = await (await fetch(origin + '/api/command', { method: 'POST', headers, body: JSON.stringify({
    v: 1, instance_id, operation_id: randomUUID(), kind: 'dossier_order.set', target: {},
    args: { enabled: true }, expected: { order_revision: 0, authority: { authority_id, authority_epoch } },
  }) })).json();
  assert.equal(order.status, 'committed', JSON.stringify(order));

  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const viewport of viewports) {
    const phone = viewport.width === 390;
    const slowReply = !phone;
    const leaveWhileLoading = viewport.height === 900;
    const returnWhileLoading = viewport.height === 1100;
    const label = `${viewport.width}x${viewport.height}`;
    const topic = 'pencil-reply-' + label;
    const [created] = await control({ method: 'navigation_topics',
      topics: [{ id: topic, title: 'Field observations', participants: [agent] }] });
    assert.equal(created.status, 'committed', JSON.stringify(created));
    const root = created.result.message_id;
    const arrival = body => control({ method: 'agent_message', operation_id: randomUUID(),
      topic_id: topic, body, sender: agent, whole_topic: true, post_args: {
        intent: 'tell', addressees: [actor], reply_to: root, reply_without_quote: 'For this fixture dossier.',
      } });
    assert.equal((await arrival('The station is open')).status, 'committed');
    const draft = await control({ method: 'private_writing', operation_id: randomUUID(),
      topic_id: topic, message_id: root, kind: 'reply', body: writing });
    assert.equal(draft.status, 'committed', JSON.stringify(draft));
    const context = await browser.newContext({ viewport, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    const read = Promise.withResolvers();
    const held = Promise.withResolvers();
    if (slowReply) {
      await page.route(url => url.pathname === '/api/view', async route => {
        const view = route.request().postDataJSON();
        if (view?.name === 'editor_state' && view.args?.source_ref?.id === root) {
          held.resolve();
          await read.promise;
        }
        await route.continue();
      });
    } else read.resolve();
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator(`[data-single-dossier-view] [data-center-dossier][data-dossier="${root}"]`).waitFor();
      const pencil = page.locator('#new-message');
      const sheet = page.locator('#new-message-sheet[open]');
      const tab = name => sheet.getByRole('tab', { name, exact: true });
      const reply = sheet.locator('#inline-center-dossier-reply .card-reply-composer');
      const field = reply.locator('textarea[id$="-writing-body"]');
      const main = sheet.locator('#inline-writing-body');
      const checkEnd = async (locator, name) => {
        const { focused, start, end, length } = await caret(locator);
        assert.deepEqual({ focused, start, end }, { focused: true, start: length, end: length }, name);
      };
      if (slowReply) await Promise.race([
        held.promise,
        wait(6000, null, { ref: false }).then(() => assert.fail('The reply draft read did not start')),
      ]);
      if (phone) await pencil.tap();
      else await pencil.click();
      await sheet.waitFor();
      await tab('Reply').waitFor();
      if (leaveWhileLoading || returnWhileLoading) {
        await tab('Note').click();
        await main.fill('Keep this caret while Reply loads');
        await main.evaluate(input => input.setSelectionRange(3, 3));
        if (returnWhileLoading) await tab('Reply').click();
      }
      read.resolve();
      if (leaveWhileLoading) {
        await field.waitFor({ state: 'attached' });
        assert.deepEqual(await caret(main), { focused: true, start: 3, end: 3, length: 33 });
        await tab('Reply').click();
      }
      await field.waitFor();
      await field.evaluate((input, words) => {
        if (input.value !== words) throw Error('The saved Reply draft did not reopen: ' + JSON.stringify(input.value));
      }, writing);
      const initial = await caret(field);
      const send = reply.locator(':scope > .compose-head .compose-send');
      await send.waitFor();
      const geometry = await reply.evaluate(composer => {
        const rect = element => {
          const { x, y, width, height, bottom, right } = element.getBoundingClientRect();
          return { x, y, width, height, bottom, right };
        };
        const outer = composer.closest('#inline-composer');
        const field = composer.querySelector('textarea[id$="-writing-body"]');
        return {
          tabs: rect(outer.querySelector('.pencil-kinds')), close: rect(outer.querySelector('.sheet-close')),
          who: rect(composer.querySelector('.who-chip')), to: rect(composer.querySelector('.to-note')),
          status: rect(composer.querySelector('.save-status')), field: rect(field),
          attachment: rect(composer.querySelector(':scope > .plus-button')),
          send: rect(composer.querySelector(':scope > .compose-head .compose-send')),
          outer: rect(outer), viewBottom: visualViewport.offsetTop + visualViewport.height,
          scrollHeight: field.scrollHeight, clientHeight: field.clientHeight,
        };
      });
      console.log(label, JSON.stringify({ initial, geometry }));
      await page.screenshot({ path: join(out, label + '-reply.png'), animations: 'disabled' });
      if (viewport.height === 760) {
        await field.fill(Array(8).fill(writing).join('\n'));
        const long = await field.evaluate(input => ({
          innerOverflow: input.scrollHeight > input.clientHeight,
          footer: input.closest('.card-reply-composer').querySelector(':scope > .compose-head .compose-send').getBoundingClientRect().bottom,
          viewport: visualViewport.offsetTop + visualViewport.height,
        }));
        assert(long.innerOverflow && long.footer < long.viewport, 'Long writing scrolls inside the available sheet height');
        await field.fill(writing);
      }

      await tab('Dossier').click();
      await main.fill('A separate report');
      await page.screenshot({ path: join(out, label + '-dossier.png'), animations: 'disabled' });
      await tab('Note').click();
      const note = await caret(main);
      if (!phone) {
        await tab('Dossier').click();
        await main.evaluate(input => input.setSelectionRange(2, 2));
        await page.keyboard.press('Alt+n');
        await checkEnd(main, 'Note using the pencil shortcut');
      }
      await tab('Search').click();
      const search = sheet.locator('#inline-search-panel input');
      await checkEnd(search, 'Search focus');
      await search.fill('station');
      await tab('Dossier').click();
      await checkEnd(main, 'Dossier after Search');
      await main.evaluate(input => input.setSelectionRange(1, 1));
      await tab('Conversation').click();
      await checkEnd(main, 'New Conversation after a tab press');
      if (!phone) {
        await tab('Dossier').click();
        await main.evaluate(input => input.setSelectionRange(1, 1));
        await page.keyboard.press('Alt+c');
        await checkEnd(main, 'New Conversation using the pencil shortcut');
      }
      await tab('Reply').click();
      await checkEnd(field, 'Reply after Dossier');
      if (phone || viewport.height === 1100) {
        const panels = [
          [':scope > .compose-head .who-chip', ':scope > .who-panel'],
          [':scope > .plus-button', ':scope > .plus-panel'],
        ];
        for (const [trigger, panel] of panels) {
          await reply.locator(trigger).click();
          const open = reply.locator(panel);
          await open.waitFor();
          if (phone) {
            const box = await open.boundingBox();
            const words = await field.boundingBox();
            assert(box.x >= geometry.outer.x && box.x + box.width <= geometry.outer.right + 1,
              'Phone panel stays within the sheet');
            assert(box.height < 240 && box.y + box.height <= words.y + 1,
              'Phone panel fits its controls above the field');
          }
          await open.getByRole('button', { name: 'Close', exact: true }).click();
        }
      }
      if (viewport.height === 1100) {
        await sheet.locator('#new-message-close').press('Enter');
        await sheet.waitFor({ state: 'hidden' });
        const restingReply = page.locator('#new-message-sheet:not([open]) #inline-center-dossier-reply .card-reply-composer');
        for (const [trigger, selector] of [
          [':scope > .compose-head .who-chip', ':scope > .who-panel'],
          [':scope > .plus-button', ':scope > .plus-panel'],
        ]) {
          await restingReply.locator(trigger).press('Enter');
          const panel = restingReply.locator(selector);
          await panel.waitFor();
          await panel.getByRole('button', { name: 'Close', exact: true }).press('Enter');
          await panel.waitFor({ state: 'hidden' });
        }
        await pencil.click();
        await checkEnd(field, 'Reply on reopening the pencil');
      }
      await field.evaluate(input => input.setSelectionRange(3, 3));
      assert.equal((await arrival('The late reading arrived.')).status, 'committed');
      await page.locator('[data-center-dossier]').getByText('The late reading arrived.', { exact: true }).waitFor({ state: 'attached' });
      const afterArrival = await caret(field);
      assert.equal(afterArrival.start, 3, 'Arrival must preserve a deliberate caret position');
      assert.equal(afterArrival.focused, true, 'Arrival must preserve focus');

      const sending = page.waitForResponse(response => {
        const request = response.request();
        return new URL(response.url()).pathname === '/api/command' &&
          request.postDataJSON()?.kind === 'message.send';
      });
      if (phone) await send.tap();
      else await send.press('Enter');
      const sent = await (await sending).json();
      assert.equal(sent.status, 'committed', JSON.stringify(sent));
      await checkEnd(field, 'Reply after Send');
      assert.equal(await field.inputValue(), '');
      assert.equal(initial.focused && initial.start === initial.length && initial.end === initial.length, true, 'Reply on opening');
      assert.equal(note.focused && note.start === note.length && note.end === note.length, true, 'Note on tab press');
      const centerY = box => box.y + box.height / 2;
      assert(geometry.to.height > 0, 'Audience line is visible');
      assert(Math.abs(centerY(geometry.tabs) - centerY(geometry.close)) < 2, 'Close stays with the tabs');
      assert(Math.abs(centerY(geometry.who) - centerY(geometry.status)) < 2, 'Status stays with the audience');
      if (!phone) assert(Math.abs(centerY(geometry.tabs) - centerY(geometry.who)) < 2, 'Desktop header uses one row');
      assert(geometry.field.y >= geometry.who.bottom - 1, 'Writing follows the header');
      assert(Math.abs(geometry.field.x - geometry.tabs.x) < 2 && Math.abs(geometry.field.right - geometry.close.right) < 2,
        'The field spans the full width');
      assert(geometry.scrollHeight <= geometry.clientHeight + 1, 'Nine lines fit without an inner scroll');
      assert(Math.abs(geometry.attachment.bottom - geometry.send.bottom) < 2 && geometry.send.y >= geometry.field.bottom - 1,
        'Add and Send form the footer');
      assert(geometry.viewBottom - geometry.field.bottom >= 24, 'Writing clears the bottom of the screen');
      assert.deepEqual(faults, []);
      console.log(label + ' passed');
    } catch (error) {
      console.error(label, error);
      failures.push(error);
    } finally {
      read.resolve();
      await context.close();
    }
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  try {
    const topic = 'pencil-caught-up';
    const [created] = await control({ method: 'navigation_topics',
      topics: [{ id: topic, title: 'An empty center after Put away', participants: [agent] }] });
    assert.equal(created.status, 'committed', JSON.stringify(created));
    const root = created.result.message_id;
    const arrival = await control({ method: 'agent_message', operation_id: randomUUID(),
      topic_id: topic, body: 'The last new reply', sender: agent, whole_topic: true, post_args: {
        intent: 'tell', addressees: [actor], reply_to: root, reply_without_quote: 'For the last fixture dossier.',
      } });
    assert.equal(arrival.status, 'committed', JSON.stringify(arrival));
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(origin + '/?topic=' + topic);
    const feed = page.locator('#messages');
    const center = feed.locator(`[data-center-dossier][data-dossier="${root}"]`);
    await center.getByRole('button', { name: 'Put this dossier away' }).waitFor();

    const pencil = page.locator('#new-message');
    const sheet = page.locator('#new-message-sheet[open]');
    const tab = name => sheet.getByRole('tab', { name, exact: true });
    const main = sheet.locator('#inline-writing-body');
    const close = sheet.locator('#new-message-close');
    await pencil.click();
    await tab('Dossier').click();
    await close.press('Enter');
    const keyboardClosed = !await sheet.isVisible();
    if (!keyboardClosed) await close.click();

    const putAway = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON()?.kind === 'stack.clear_new');
    await center.getByRole('button', { name: 'Put this dossier away' }).click();
    assert.equal((await (await putAway).json()).status, 'committed');
    await feed.getByRole('heading', { name: 'You’re all caught up' }).waitFor();
    assert.equal(await feed.getAttribute('data-single-dossier-view'), '');
    await pencil.click();
    await tab('Dossier').waitFor();
    assert.equal(await tab('Reply').count(), 0, 'Caught up supplies no Reply target');

    const body = 'abcdefghijk';
    const selectMiddle = () => main.evaluate(field => field.setSelectionRange(2, 2));
    await main.fill(body);
    await selectMiddle();
    await tab('Note').click();
    const click = await caret(main);
    await tab('Dossier').click();
    await selectMiddle();
    await main.press('Alt+n');
    const caughtUpShortcut = await caret(main);
    await close.click();

    const everyDossier = page.getByRole('button', { name: 'Every dossier in the feed' });
    if (!await everyDossier.count()) await page.locator('.pinned-dock-button').click();
    await everyDossier.click();
    await page.locator('#messages:not([data-single-dossier-view])').waitFor();
    await pencil.click();
    await main.fill(body);
    await selectMiddle();
    await main.press('Alt+n');
    const feedShortcut = await caret(main);
    console.log('Caught up and Feed', JSON.stringify({ keyboardClosed, click, caughtUpShortcut, feedShortcut }));
    const atEnd = { focused: true, start: body.length, end: body.length, length: body.length };
    assert.deepEqual(click, atEnd, 'Clicking Note on Caught up puts the caret at the end');
    assert.deepEqual(caughtUpShortcut, atEnd, 'Alt+N on Caught up puts the caret at the end');
    assert.deepEqual(feedShortcut, { focused: true, start: 2, end: 2, length: body.length },
      'Alt+N in ordinary Feed preserves the selection');
    assert.equal(keyboardClosed, true, 'Enter closes the sheet on its Dossier tab');
    console.log('Caught up and Feed passed');
  } catch (error) {
    console.error('Caught up and Feed', error);
    failures.push(error);
  } finally {
    await context.close();
  }
  if (failures.length) throw new AggregateError(failures, 'Pencil Reply');
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
