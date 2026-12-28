import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, selected = '', scenario = 'composer'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const results = [];

async function checkOpenings(browser, engine, theme, width) {
  const name = `${engine}-${width}-${theme}`;
  const result = { name, errors: [] };
  results.push(result);
  const phone = width === 390;
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, isMobile: phone, hasTouch: phone });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  let page, resumeReads, resumeFreshReads, resumeRoster;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const source = await fixture.control({ method: 'name-pill-details', waiting: false });
    const earlier = await fixture.control({ method: 'agent-day-openings' });
    page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => result.errors.push(error.message));
    const press = locator => phone ? locator.tap() : locator.click();
    const keyboard = name === 'chromium-1280-light';
    const awaitRead = async (promise, label) => {
      let timeout;
      try {
        return await Promise.race([promise, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error(label)), 9000);
        })]);
      } finally { clearTimeout(timeout); }
    };
    if (keyboard) {
      const rosterGate = new Promise(resolve => { resumeRoster = resolve; });
      await page.route('**/api/view', async route => {
        if (route.request().postDataJSON().name === 'workspace_members') await rosterGate;
        await route.fallback();
      });
    }
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const original = page.locator(`#messages .message-card[data-id="${source}"]`);
    const card = page.locator('[data-window-agent-card]');
    const day = page.locator('[data-agent-view=agent-a]');
    const field = day.getByRole('textbox', { name: 'Message Builder', exact: true });
    const focusComposer = async (pill, surface) => {
      if (keyboard && surface === 'feed') {
        assert.equal(await pill.evaluate(node => node.tabIndex), 0);
        await pill.press('Enter');
        resumeRoster();
        await page.unrouteAll({ behavior: 'wait' });
      } else await press(pill);
      await card.getByRole('button', { name: 'Message…', exact: true }).waitFor();
      await card.getByRole('button', { name: 'Message…', exact: true }).click({ trial: true });
      await card.screenshot({ path: join(output, `${name}-${surface}-agent-card.png`) });
      await press(card.getByRole('button', { name: 'Message…', exact: true }));
      await field.waitFor();
      assert.equal(await field.evaluate(node => node === document.activeElement), true);
      await day.getByText('With you · 3', { exact: true }).waitFor();
      result[surface] = true;
    };
    await focusComposer(original.locator('.author-name'), 'feed');
    if (!phone) {
      await page.getByRole('tab', { name: 'Feed', exact: true }).click();
      await original.locator(':scope > .message-author').hover();
      await original.getByRole('button', { name: 'Pop out message', exact: true }).click();
      const floated = page.locator(`.message-window .message-card[data-id="${source}"]`);
      await focusComposer(floated.locator('.author-name'), 'window');
    }
    const group = day.locator('[data-agent-day-section=with_you]');
    const readyRows = group.locator('[data-dossier]');
    assert.deepEqual(await readyRows.evaluateAll(rows => rows.map(row => row.dataset.dossier)), earlier.toReversed());

    // Freeze the read answer before a send lands, then let it through only
    // after the receipt has already rendered its card.
    let captured = false;
    const readGate = new Promise(resolve => { resumeReads = resolve; });
    const freshGate = new Promise(resolve => { resumeFreshReads = resolve; });
    let sawOldPage, sawFreshPage;
    const oldPage = new Promise(resolve => { sawOldPage = resolve; });
    const freshPage = new Promise(resolve => { sawFreshPage = resolve; });
    await page.route('**/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'workspace_team_agent_dossiers' || args.section) return route.continue();
      if (captured) {
        sawFreshPage();
        await freshGate;
        return route.continue();
      }
      captured = true;
      const response = await route.fetch();
      sawOldPage((await response.json()).with_you?.count);
      await readGate;
      await route.fulfill({ response });
    });
    await fixture.control({ method: 'agent-day-refresh' });
    assert.equal(await awaitRead(oldPage, 'The pre-send With you read was not held.'), 3);
    for (const [index, text] of ['Please check the first decision.', 'Please check the second decision.'].entries()) {
      const writing = '@agent-b ' + text + '\nA second line for the dossier.';
      await field.fill(writing);
      assert.deepEqual(await day.locator('#inline-writing-to .person-pill').allTextContents(), ['Builder', 'Reviewer']);
      if (index === 0) await page.screenshot({ path: join(output, name + '-recipients.png') });
      await press(day.getByRole('button', { name: /^Tell/ }));
      await group.getByText(text, { exact: false }).waitFor();
      assert.equal(await field.inputValue(), '');
      assert.equal(await field.evaluate(node => node === document.activeElement), true);
      assert.equal(await readyRows.count(), 3);
      assert.match(await readyRows.first().innerText(), new RegExp(text.replace('.', '\\.')));
      const sent = await fixture.control({ method: 'agent-day-composed', body: writing });
      assert.equal(sent.length, 1);
      assert.deepEqual(sent[0].addressees, ['agent-a', 'agent-b']);
      await group.getByText(`With you · ${4 + index}`, { exact: true }).waitFor();
      result.sends = index + 1;
    }
    resumeReads();
    await awaitRead(freshPage, 'The agent page did not finish applying the held read.');
    await group.getByText('With you · 5', { exact: true }).waitFor();
    assert.match(await readyRows.first().innerText(), /Please check the second decision/);
    await page.screenshot({ path: join(output, name + '-with-you.png') });
    resumeFreshReads();
    await page.unrouteAll({ behavior: 'wait' });
    await press(group.getByRole('button', { name: '+2 more', exact: true }));
    await group.getByText('Earlier opening 1', { exact: true }).waitFor();
    assert.equal(await readyRows.count(), 5);
    assert.equal(await group.getByRole('link', { name: 'Open in topic ›' }).count(), 5);
    result.staleReadKeptBothSends = true;
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (error) {
    result.failure = error.stack;
    await page?.screenshot({ path: join(output, name + '-failure.png') }).catch(() => {});
  } finally {
    resumeReads?.();
    resumeFreshReads?.();
    resumeRoster?.();
    await context.close();
    child.stdin.end();
    result.fixtureExit = await fixture.exit;
  }
}

async function check(browser, engine, theme, width) {
  const name = `${engine}-${width}-${theme}`;
  const result = { name, errors: [] };
  results.push(result);
  const phone = width === 390;
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, isMobile: phone, hasTouch: phone });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  let page;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const { working } = await fixture.control({ method: 'agent-day' });
    if (!phone) await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => result.errors.push(error.message));
    const press = locator => phone ? locator.tap() : locator.click();
    const ready = () => page.locator('body[data-ready=true]').waitFor();
    const day = page.locator('[data-agent-view=agent-a]');
    const field = day.getByRole('textbox', { name: 'Message Builder', exact: true });
    const open = async () => {
      await ready();
      await page.evaluate(() => { window.feedComposerForCheck = document.querySelector('#inline-composer'); });
      await press(page.locator('#topic-team-link'));
      await press(page.locator('[data-team-actor=agent-a]').getByRole('button', { name: 'Builder', exact: true }));
      await field.waitFor();
      assert.equal(await day.evaluate(element => element.querySelector('#inline-composer') === window.feedComposerForCheck), true,
        'Day moves the same composer instance from the topic feed');
    };
    await page.goto(origin + '/?topic=t1');
    await open();

    await field.fill('Please look at this with @Rev');
    const mention = day.locator('.mention-pick [data-actor-id=agent-b]');
    await mention.waitFor();
    await press(mention);
    assert.match(await field.inputValue(), /Please look at this with @/);
    assert.equal(await mention.isVisible(), false);
    let words = 'Please review the attached test screenshot.';
    if (!phone) {
      const cover = day.locator(`[data-dossier="${working}"] [data-cover-quote-part=stands]`);
      await cover.waitFor();
      const text = await cover.evaluate(element => {
        document.activeElement?.blur();
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = document.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        return range.toString().trim();
      });
      await page.keyboard.press('Enter');
      const quoted = await field.inputValue();
      assert.ok(text && quoted.includes('> ' + text), 'Day sends the cover selection to its composer');
      assert.ok(quoted.includes('[Source cover](') && quoted.includes(working));
      words = quoted + words;
    }
    await field.fill(words);
    const attached = day.locator('#inline-attachments .image-choice').filter({
      has: page.locator('.image-open').filter({ hasText: / · Ready$/ }),
    });
    if (phone) {
      await press(day.getByRole('button', { name: 'Add to this message', exact: true }));
      const choose = page.waitForEvent('filechooser');
      await press(day.getByRole('button', { name: 'Add file', exact: true }));
      await (await choose).setFiles({ name: 'agent-day-photo.png', mimeType: 'image/png', buffer: png });
    } else {
      await page.evaluate(async () => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 24, height: 12 });
        const ink = canvas.getContext('2d');
        ink.fillStyle = '#145a70';
        ink.fillRect(0, 0, 24, 12);
        const blob = await new Promise(resolve => canvas.toBlob(resolve));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      });
      await field.press(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
    }
    await attached.waitFor();
    await day.locator('#inline-save-state[data-save=saved]').waitFor();
    await day.screenshot({ path: join(output, name + '-attachment.png') });

    await page.reload();
    await open();
    assert.equal(await field.inputValue(), words);
    await attached.waitFor();
    if (phone) await press(day.getByRole('button', { name: /^Tell/ }));
    else await field.press('Meta+Enter');
    await day.getByText('Sent.', { exact: true }).waitFor();
    const sent = await fixture.control({ method: 'agent-day-composed', body: words });
    assert.equal(sent.length, 1);
    const [{ attachments, quotes, ...message }] = sent;
    assert.deepEqual(message, { body: words, topic_id: 't1', reply_to: null, addressees: ['agent-a'], intent: 'tell' });
    assert.equal(attachments.length, 1);
    if (phone) assert.equal(attachments[0].name, 'agent-day-photo.png');
    else assert.match(attachments[0].name, /^(?:image|pasted)\.png$/);
    assert.deepEqual(quotes, [], 'the inline field sent a new dossier');
    result.sent = message;
    result.attachment = attachments[0].name;

    await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
    await press(page.locator('#topic-team-link'));
    assert.equal(await page.evaluate(() => document.querySelector('#new-message-sheet').contains(window.feedComposerForCheck)), true);
    const ordinaryField = page.locator('#inline-writing-body');
    await ordinaryField.fill('An ordinary topic draft.');
    await press(page.locator('#topic-team-link'));
    await press(page.locator('[data-team-actor=agent-a]').getByRole('button', { name: 'Builder', exact: true }));
    await field.waitFor({ state: 'detached' });
    await press(day.getByRole('button', { name: 'Open New message', exact: true }));
    await page.locator('#new-message-sheet[open]').waitFor();
    assert.equal(await ordinaryField.inputValue(), 'An ordinary topic draft.');
    result.keptOrdinaryDraft = true;
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (error) {
    result.failure = error.stack;
    result.status = await page?.evaluate(() => ['inline-notice', 'inline-save-state', 'inline-attachments']
      .map(id => document.getElementById(id)?.textContent)).catch(() => null);
  } finally {
    await context.close();
    child.stdin.end();
    result.fixtureExit = await fixture.exit;
  }
}

async function checkLiveReplies(browser, engine, theme, width) {
  const name = `${engine}-${width}-${theme}`;
  const result = { name, errors: [] };
  results.push(result);
  const phone = width === 390;
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, isMobile: phone, hasTouch: phone });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  let page;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    await fixture.control({ method: 'agent-day' });
    const earlier = await fixture.control({ method: 'agent-day-openings' });
    page = await context.newPage();
    page.setDefaultTimeout(14000);
    page.on('pageerror', error => result.errors.push(error.message));
    const press = locator => phone ? locator.tap() : locator.click();
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await press(page.locator('#topic-team-link'));
    await press(page.locator('[data-team-actor=agent-a]').getByRole('button', { name: 'Builder', exact: true }));
    const day = page.locator('[data-agent-view=agent-a]');
    const main = day.locator('#inline-composer');
    const field = day.getByRole('textbox', { name: 'Message Builder', exact: true });
    const group = day.locator('[data-agent-day-section=with_you]');
    const startWords = '@Rev Look at the new draft.';
    await field.fill(startWords);
    await field.evaluate(node => node.setSelectionRange(4, 4));
    await field.press('ArrowLeft');
    await field.press('ArrowRight');
    await press(main.locator('.mention-pick [data-actor-id=agent-b]'));
    await main.locator('.to-note').getByText('Reviewer', { exact: true }).waitFor();
    await press(main.getByRole('button', { name: /^Tell/ }));
    const first = group.locator('[data-dossier]').filter({ hasText: 'Look at the new draft' });
    await first.waitFor();
    const parent = await first.getAttribute('data-dossier');
    const anchor = group.locator(`[data-dossier="${earlier.at(-1)}"]`);
    await anchor.evaluate(node => {
      node.closest('.team-agent-day').style.paddingBottom = '100vh';
      window.scrollBy({ top: node.getBoundingClientRect().top + 75, behavior: 'instant' });
    });
    const before = (await anchor.boundingBox()).y;
    const one = await fixture.control({ method: 'agent-day-live-reply', actor: 'agent-a', parent, body: 'The draft is ready for your first review.' });
    const replyOne = first.locator(`[data-agent-day-reply][data-id="${one}"]`);
    await replyOne.waitFor();
    const two = await fixture.control({ method: 'agent-day-live-reply', actor: 'agent-b', parent, body: 'I checked the second part of the draft.' });
    const replyTwo = first.locator(`[data-agent-day-reply][data-id="${two}"]`);
    await replyTwo.waitFor();
    const after = (await anchor.boundingBox()).y;
    assert.ok(Math.abs(after - before) <= 1, `The same opening stays at the reading position (${before} to ${after})`);
    assert.match(await replyOne.getAttribute('class'), /agent-violet/);
    assert.equal(await replyOne.getAttribute('data-cover-window-new'), '');
    assert.equal(await replyOne.locator('.cover-window-new-label').isVisible(), true);
    const replyButton = replyTwo.getByRole('button', { name: 'Reply', exact: true });
    await replyOne.scrollIntoViewIfNeeded();
    await replyOne.locator('.cover-window-new-label').waitFor({ state: 'hidden' });
    assert.equal(await replyOne.isVisible(), true, 'Reading keeps the original card');
    const thumb = replyOne.locator('.message-window-thumbs button[data-react=thumb]');
    await press(thumb);
    await replyOne.locator('.message-window-thumbs button[data-react=thumb][aria-pressed=true]').waitFor();
    await press(replyButton);
    const composer = replyTwo.locator('.card-reply-composer');
    const words = 'Thank you. I will use that change.';
    await composer.getByRole('textbox', { name: 'Reply', exact: true }).fill(words);
    await page.screenshot({ path: join(output, name + '-inline-reply.png') });
    await press(composer.locator('[id$="-send"]'));
    const own = first.locator('[data-agent-day-reply].own-message').filter({ hasText: words });
    await own.waitFor();
    const [sent] = await fixture.control({ method: 'agent-day-composed', body: words });
    assert.equal(sent.reply_to, two);
    assert.equal(await own.getByRole('button', { name: 'Reply', exact: true }).count(), 0);
    const text = own.locator('.message-preview');
    if (phone) await press(text);
    else {
      await text.scrollIntoViewIfNeeded();
      const at = await text.evaluate(node => {
        const first = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode();
        const range = document.createRange();
        range.setStart(first, 2);
        range.setEnd(first, 3);
        const box = range.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      });
      await page.mouse.click(at.x, at.y);
    }
    const edit = own.getByRole('group', { name: 'Edit your message' });
    await edit.waitFor();
    await press(edit.getByRole('button', { name: 'Cancel', exact: true }));
    if (!phone) {
      assert.equal(await own.evaluate(node => node.tabIndex), 0);
      await own.press('Enter');
      await edit.waitFor();
      await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
      await press(page.locator('[data-team-actor=agent-a]').getByRole('button', { name: 'Builder', exact: true }));
      await own.waitFor();
      await own.press('Enter');
      await edit.waitFor();
      await press(edit.getByRole('button', { name: 'Cancel', exact: true }));
    }
    await field.fill('Here is another dossier.');
    await press(main.getByRole('button', { name: /^Tell/ }));
    await group.getByText('Here is another dossier.', { exact: true }).waitFor();
    assert.equal(await first.locator('[data-agent-day-reply]').count(), 3);
    await page.screenshot({ path: join(output, name + '-with-live-replies.png') });
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (error) {
    result.failure = error.stack;
    await page?.screenshot({ path: join(output, name + '-failure.png') }).catch(() => {});
  } finally {
    await context.close();
    child.stdin.end();
    result.fixtureExit = await fixture.exit;
  }
}

async function checkEditRecovery(browser, engine, theme, width, manualRetry = false) {
  const name = `${engine}-${width}-${theme}-${manualRetry ? 'edit-retry' : 'edit-recovery'}`;
  const phone = width === 390;
  const result = { name, errors: [], reloadNetworkErrors: [] };
  results.push(result);
  const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, isMobile: phone, hasTouch: phone });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  let page;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    await fixture.control({ method: 'agent-day' });
    const { topics, roots } = await fixture.control({ method: 'cross-window-openings' });
    const original = 'The original words in another topic.';
    const revised = 'The revised words survived a reload.';
    const reply = await fixture.control({ method: 'cross-window-post', topic: topics[0], root: roots[0], body: original });
    const source = () => fixture.control({ method: 'agent-day-edit-source', message: reply });
    page = await context.newPage();
    page.setDefaultTimeout(9000);
    const press = locator => phone ? locator.tap() : locator.click();
    let reloading = false, interrupted = null;
    const commands = new Set();
    const commandURL = origin + '/api/command';
    page.on('request', request => {
      if (request.url() !== commandURL) return;
      commands.add(request);
      if (interrupted) interrupted = null;
    });
    for (const event of ['requestfinished', 'requestfailed'])
      page.on(event, request => commands.delete(request));
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) interrupted = null;
    });
    result.interruptions = [];
    page.on('pageerror', error => {
      if (reloading && error.message === `/${new URL(origin).host}/api/view due to access control checks.`) {
        result.reloadNetworkErrors.push(error.message);
      } else if (engine === 'webkit' && interrupted &&
          error.message === `/${new URL(origin).host}/api/command due to access control checks.`) {
        // WebKit can report the single edit we just aborted in the old
        // document. A new request, main frame commit or second error fails.
        result.interruptions.push({ attempt: interrupted, message: error.message });
        interrupted = null;
      } else result.errors.push(error.message);
    });

    const saves = [];
    const held = Array.from({ length: manualRetry ? 4 : 2 }, () => Promise.withResolvers());
    const saveAt = async index => {
      let timeout;
      try {
        return await Promise.race([held[index].promise, new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error(`Edit attempt ${index + 1} did not arrive.`)), 9000);
        })]);
      } finally { clearTimeout(timeout); }
    };
    await page.route('**/api/command', route => {
      const command = route.request().postDataJSON();
      if (command?.kind !== 'message.edit' || command.target?.message_id !== reply) return route.continue();
      const gate = held[saves.length];
      saves.push(command);
      if (!gate) return route.abort('failed');
      gate.resolve(route);
    });
    const reloadDuring = async route => {
      const request = route.request();
      assert.ok(saves.length === 1 || saves.length === 3);
      reloading = true;
      try {
        const navigation = page.reload();
        if (commands.size === 1 && commands.has(request)) interrupted = saves.length;
        await route.abort('failed');
        await navigation;
      } finally {
        interrupted = null;
        reloading = false;
      }
    };
    await page.goto(origin + '/?conversation=w1&member=agent-a');
    const day = page.locator('[data-agent-view=agent-a]');
    const card = day.locator(`[data-agent-day-section=with_you] [data-agent-day-reply][data-id="${reply}"]`);
    const words = card.locator(':scope > .message-preview');
    await words.getByText(original).waitFor();
    assert.equal(await page.locator(`#messages [data-id="${reply}"]`).count(), 0);
    if (phone) await words.tap();
    else await card.press('Enter');
    const editor = card.getByRole('group', { name: 'Edit your message' });
    await editor.getByRole('textbox').fill(revised);
    await press(editor.getByRole('button', { name: 'Done', exact: true }));

    const first = await saveAt(0);
    const before = { body: original, topic_id: topics[0], reply_to: roots[0], revision: 1 };
    assert.deepEqual(await source(), before, 'the journaled Done has not reached Core');
    await reloadDuring(first);

    const recovering = card.locator('.message-edit-recovery');
    const second = await saveAt(1);
    await recovering.getByText(revised).waitFor();
    assert.equal(await words.isVisible(), false, 'recovery replaces the old words while the Save is pending');
    await card.screenshot({ path: join(output, name + '-saving.png') });
    let final = second;
    if (manualRetry) {
      await second.abort('failed');
      const retry = recovering.getByRole('button', { name: 'Try again', exact: true });
      await retry.waitFor();
      await card.screenshot({ path: join(output, name + '-try-again.png') });
      await press(retry);
      const third = await saveAt(2);
      assert.deepEqual(await source(), before, 'Try again is still waiting outside Core');
      await reloadDuring(third);
      final = await saveAt(3);
      await recovering.getByText(revised).waitFor();
      assert.equal(await words.isVisible(), false, 'the replacement card keeps the recovery row');
    }
    assert.deepEqual(saves, held.map(() => saves[0]), 'all attempts use the original journaled envelope');
    await final.continue();
    await words.getByText(revised).waitFor();
    await recovering.waitFor({ state: 'detached' });
    assert.deepEqual(await source(), { ...before, body: revised, revision: 2 });
    await card.screenshot({ path: join(output, name + '-saved.png') });
    assert.deepEqual(result.errors, []);
    result.attempts = saves.length;
    result.passed = true;
  } catch (error) {
    result.failure = error.stack;
    await page?.screenshot({ path: join(output, name + '-failure.png') }).catch(() => {});
  } finally {
    await context.close();
    child.stdin.end();
    result.fixtureExit = await fixture.exit;
  }
}

try {
  for (const [engine, width] of [['webkit', 390], ['chromium', 1280]]) {
    const themes = ['light', 'dark'].filter(theme => !selected || new RegExp(selected).test(`${engine}-${width}-${theme}`));
    if (!themes.length) continue;
    const browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
    const test = ({ dossiers: checkOpenings, replies: checkLiveReplies, 'edit-recovery': checkEditRecovery })[scenario] ?? check;
    try {
      for (const theme of themes) {
        if (scenario === 'edit-retry') await checkEditRecovery(browser, engine, theme, width, true);
        else await test(browser, engine, theme, width);
      }
    }
    finally { await browser.close(); }
  }
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2));
}
assert.ok(results.length);
assert.deepEqual(results.filter(result => !result.passed).map(result => [result.name, result.failure]), []);
