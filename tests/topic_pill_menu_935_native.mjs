import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output, selected] = process.argv.slice(2);
await mkdir(output, { recursive: true });

async function check(device) {
  const phone = device === 'phone', manager = device !== 'member';
  const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-pill-menu',
    ...(manager ? [] : ['--topic-pill-menu-reader'])]);
  const fixture = fixtureControl(child);
  let page;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const first = await fixture.control({ method: 'desktop-header-ask', actor: 'agent-a', words: 'Is this the oldest question?' });
    await fixture.control({ method: 'desktop-header-ask', actor: 'agent-a', words: 'This question came second.' });
    await fixture.control({ method: 'desktop-header-ask', actor: 'relay', words: 'A question from outside the topic.' });
    const context = await browser.newContext({
      viewport: { width: phone ? 390 : 1280, height: 880 },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce',
    });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(8000);
    const tap = control => phone ? control.tap() : control.click();
    const header = page.locator('.topic-header-bar');
    const people = page.locator('.topic-header-roster');
    const pill = id => people.locator(`button[data-topic-agent="${id}"]:not(.topic-header-measure *)`);
    const carbon = pill('agent-a'), watcher = pill('watcher'), relay = pill('relay');
    const more = people.locator('.topic-header-more');
    const popup = people.locator('.topic-header-people-popover');
    const menu = page.getByRole('menu', { name: 'People pill actions' });
    const row = label => menu.getByRole('menuitem', { name: label, exact: true });
    const sheet = page.locator('#new-message-sheet[open]');
    const reveal = async control => {
      if (!await people.isVisible()) await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (!await control.isVisible()) {
        if (!await popup.isVisible()) await tap(more);
      }
      await control.waitFor();
    };
    const touch = phone ? await context.newCDPSession(page) : null;
    const open = async (control, key) => {
      await reveal(control);
      if (key) await control.press(key);
      else if (phone) {
        const box = await control.boundingBox();
        const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        try { await menu.waitFor(); }
        finally { await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
      } else await control.click({ button: 'right' });
      await menu.waitFor();
    };
    const escape = async target => {
      await page.keyboard.press('Escape');
      await target.waitFor({ state: 'detached' });
    };
    const addressed = async (intent, label) => {
      await tap(row(`${intent} ${label}…`));
      await menu.waitFor({ state: 'detached' });
      const verb = intent === 'Whisper' ? 'Whisper to' : intent;
      await sheet.locator('#inline-who-chip').filter({ hasText: new RegExp(`^${verb} ${label} ·`) }).waitFor();
      await sheet.locator('#inline-writing-body:focus').waitFor();
      assert.equal(await sheet.locator('#inline-design').getAttribute('aria-pressed'), 'false');
      assert.equal(await sheet.locator('#inline-design-options').isVisible(), false);
      if (intent === 'Whisper') assert.equal(await sheet.locator('#inline-design').isVisible(), false);
      await escape(sheet);
    };
    const change = async (control, id, present) => {
      const reply = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'participation.set' &&
        response.request().postDataJSON()?.args.actor_id === id &&
        response.request().postDataJSON()?.args.present === present);
      await tap(control);
      const result = await (await reply).json();
      assert.equal(result.status, 'committed', JSON.stringify(result.error));
    };

    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await header.getByRole('tab', { name: 'Feed', exact: true }).waitFor();
    if (manager) await carbon.locator('..').locator('.pill-wait-count').filter({ hasText: /^2$/ }).waitFor({ state: 'attached' });

    await open(carbon);
    await row('Ask carbon…').and(page.locator(':focus')).waitFor();
    assert.equal(await sheet.count(), 0, 'holding or right-clicking does not use the primary pill action');
    await page.screenshot({ path: join(output, `${device}-menu.png`) });
    if (!manager) {
      assert.equal(await row('Remove from topic').count(), 0);
      await escape(menu);
      await carbon.and(page.locator(':focus')).waitFor();
      return;
    }
    await escape(menu);
    await carbon.and(page.locator(':focus')).waitFor();

    await open(watcher);
    const wrapped = await row(/^Ask CoordinationNotes/u).evaluate(control => {
      const text = control.firstChild;
      const range = document.createRange();
      range.selectNodeContents(text);
      const { left, right, top, bottom } = control.closest('[role=menu]').getBoundingClientRect();
      return { lines: range.getClientRects().length, inside: control.scrollWidth <= control.clientWidth &&
        left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight && scrollX === 0 };
    });
    assert.ok(wrapped.lines > 1 && wrapped.inside, 'the long unbroken name wraps without horizontal overflow');
    await page.screenshot({ path: join(output, `${device}-long-name.png`) });
    await escape(menu);

    if (phone) {
      await open(carbon);
      await addressed('Whisper', 'carbon');
      return;
    }
    await open(carbon, 'Shift+F10');
    await page.keyboard.press('ArrowDown');
    await row('Whisper carbon…').and(page.locator(':focus')).waitFor();
    await page.mouse.click(2, 2);
    await menu.waitFor({ state: 'detached' });
    await carbon.and(page.locator(':focus')).waitFor();

    await open(carbon, 'ContextMenu');
    await addressed('Ask', 'carbon');
    const lin = people.getByRole('button', { name: 'Lin', exact: true });
    const who = sheet.locator('#inline-who-chip'), writing = sheet.locator('#inline-writing-body');
    const command = (kind, match = () => true) => page.waitForResponse(response => {
      const request = response.url().endsWith('/api/command') && response.request().postDataJSON();
      return request?.kind === kind && match(request.args);
    });
    const whisperDraft = async (label, text, recipient, expectNew) => {
      const save = command('draft.save', args => args.body === text && args.addressees.includes(recipient));
      await row(`Whisper ${label}…`).click();
      await who.filter({ hasText: new RegExp(`^Whisper to ${label} · only you two`) }).waitFor();
      await sheet.locator('#inline-writing-body:focus').waitFor();
      assert.equal(await sheet.locator('#inline-design').isVisible(), false, 'Whispers have no Design switch');
      if (expectNew) await writing.fill(text);
      else assert.equal(await writing.inputValue(), text, 'the explicit menu choice keeps the draft body');
      const response = await save;
      const { body, addressees, intent, whisper } = response.request().postDataJSON().args;
      assert.deepEqual({ body, addressees, intent, whisper }, { body: text, addressees: [recipient], intent: null, whisper: true });
      assert.equal((await response.json()).status, 'committed');
    };
    const sendWhisper = async (recipient, text) => {
      const [prepared, published] = await Promise.all([
        command('submission.prepare'), command('message.send'), sheet.locator('#inline-send').click(),
      ]);
      const receipt = await prepared.json();
      assert.equal(receipt.status, 'committed');
      assert.equal(prepared.request().postDataJSON().args.whisper_addressee, recipient);
      assert.deepEqual(await fixture.control({ method: 'topic-pill-prepared', submission_id: receipt.result.submission_id }),
        { addressees: [recipient], intent: null, whisper: true });
      const sent = await published.json();
      assert.equal(sent.status, 'committed');
      const id = sent.result.message_id;
      await page.locator(`#messages .message-card.whisper[data-id="${id}"]`).getByText(text, { exact: true }).first().waitFor();
      const readers = await fixture.control({ method: 'topic-pill-whisper-visibility', message_id: id });
      assert.deepEqual(Object.entries(readers).filter(([, value]) => value === text).map(([actor]) => actor),
        ['owner', recipient], 'only the sender and recipient can read the whisper');
      await sheet.waitFor({ state: 'detached' });
    };
    await open(carbon);
    await whisperDraft('carbon', 'Private first words for carbon.', 'agent-a', true);
    await sendWhisper('agent-a', 'Private first words for carbon.');

    await open(carbon);
    await whisperDraft('carbon', 'A draft to review before sending.', 'agent-a', true);
    const multiple = '@carbon @Lin Now tell both people.';
    await writing.fill(multiple);
    await who.filter({ hasText: /^Tell carbon and Lin · everyone here/ }).waitFor();
    const tellNotice = sheet.locator('#inline-notice').filter({ hasText: '@Lin makes this a Tell that everyone in the topic sees. Remove @Lin to keep whispering carbon, or choose Tell everyone.' });
    await tellNotice.waitFor();
    assert.equal(await sheet.locator('#inline-send').isDisabled(), true);
    assert.equal(await sheet.locator('#inline-send .send-word').textContent(), 'Whisper');
    assert.equal(await sheet.locator('#inline-design').isVisible(), false);
    assert.ok(await writing.evaluate(field => field.classList.contains('whispering')));
    await page.screenshot({ path: join(output, 'desktop-confirm-tell.png') });
    await writing.fill('@carbon Now tell both people.');
    await tellNotice.waitFor({ state: 'hidden' });
    await who.filter({ hasText: /^Whisper to carbon · only you two/ }).waitFor();
    await sheet.locator('#inline-send:enabled').waitFor();
    await writing.fill(multiple);
    await tellNotice.waitFor();
    const confirm = tellNotice.getByRole('button', { name: 'Tell everyone', exact: true });
    const unsolicited = [];
    const observe = request => {
      if (request.url().endsWith('/api/command') && ['submission.prepare', 'message.send'].includes(request.postDataJSON()?.kind)) {
        unsolicited.push(request);
      }
    };
    page.on('request', observe);
    try {
      await writing.press('Meta+Enter');
      await tellNotice.waitFor();
      await who.focus();
      await page.keyboard.press('Shift+Tab');
      await confirm.and(page.locator(':focus')).waitFor();
      await page.keyboard.press('Enter');
      await tellNotice.waitFor({ state: 'hidden' });

      await writing.fill('@carbon Now tell both people.');
      await who.click();
      await sheet.locator('#inline-intent-row [data-intent="whisper"]').click();
      await sheet.locator('#inline-who-done').click();
      await writing.fill(multiple);
      await confirm.waitFor();
      await confirm.press('Space');
      await tellNotice.waitFor({ state: 'hidden' });
      assert.equal(unsolicited.length, 0, 'confirming the audience and the blocked send shortcut do not publish writing');
    } finally { page.off('request', observe); }
    const [tellPreparation, tellPublication] = await Promise.all([
      command('submission.prepare'), command('message.send'), sheet.locator('#inline-send').click(),
    ]);
    const tellReceipt = await tellPreparation.json();
    assert.equal(tellReceipt.status, 'committed');
    assert.equal(tellPreparation.request().postDataJSON().args.whisper_addressee, undefined);
    assert.deepEqual(await fixture.control({ method: 'topic-pill-prepared', submission_id: tellReceipt.result.submission_id }),
      { addressees: ['agent-a', 'visitor-person'], intent: 'tell', whisper: false });
    assert.equal((await tellPublication.json()).status, 'committed');
    await sheet.waitFor({ state: 'detached' });

    await reveal(carbon);
    await carbon.click();
    await who.filter({ hasText: /^Ask carbon ·/ }).waitFor();
    assert.equal(await sheet.locator('#inline-design').getAttribute('aria-pressed'), 'false');
    assert.equal(await sheet.locator('#inline-design-options').isVisible(), false);
    await escape(sheet);
    await open(lin);
    await addressed('Whisper', 'Lin');
    const body = 'Keep these words when changing who gets the draft.';
    await open(carbon);
    await row('Ask carbon…').click();
    await who.filter({ hasText: /^Ask carbon ·/ }).waitFor();
    await writing.fill(body);
    await who.click();
    await sheet.locator('#inline-intent-row [data-intent="ask"]').click();
    await sheet.locator('#inline-who-done').click();
    await escape(sheet);
    await reveal(lin);
    await lin.click();
    await who.filter({ hasText: /^Ask carbon ·/ }).waitFor();
    assert.equal(await writing.inputValue(), body, 'the primary pill keeps the saved choice and writing');
    const withMention = '@carbon ' + body;
    await writing.fill(withMention);
    await escape(sheet);
    const notice = page.locator('#inline-notice');
    await open(lin);
    await row('Whisper Lin…').click();
    await notice.filter({ hasText: 'This draft starts with @carbon. Remove it to whisper Lin.' }).waitFor();
    assert.equal(await writing.inputValue(), withMention, 'the menu leaves conflicting leading addressing intact');
    await who.filter({ hasText: /^Ask carbon ·/ }).waitFor();
    await escape(sheet);
    await notice.waitFor({ state: 'hidden' });
    await open(lin);
    await row('Whisper Lin…').click();
    await notice.filter({ hasText: 'This draft starts with @carbon.' }).waitFor();
    await writing.fill(body);
    await notice.waitFor({ state: 'hidden' });
    await escape(sheet);
    await open(lin);
    await whisperDraft('Lin', body, 'visitor-person', false);
    await notice.waitFor({ state: 'hidden' });
    await page.screenshot({ path: join(output, 'desktop-whisper-retargeted-draft.png') });
    await sendWhisper('visitor-person', body);

    await open(lin);
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),
      ['Ask Lin…', 'Whisper Lin…', 'Copy @name', 'Remove from topic']);
    await row('Copy @name').click();
    await page.locator('#app-status').filter({ hasText: 'Name copied.' }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '@Lin');

    const helper = pill('header-helper-11');
    await open(helper);
    assert.ok(await helper.evaluate(name => name.closest('.topic-header-folded-pills') !== null));
    await row('Copy @name').click();
    await page.waitForFunction(async () => await navigator.clipboard.readText() === '@Helper 11');
    const copyRestoredFocus = await more.evaluate(node => node === document.activeElement);

    await open(carbon);
    await row('Open its page').click();
    const day = page.locator('[data-agent-view="agent-a"]');
    await day.getByRole('heading', { name: 'carbon', exact: true }).waitFor();
    await header.getByRole('tab', { name: 'Feed', exact: true }).click();
    await day.waitFor({ state: 'detached' });

    await open(carbon);
    await row('Open its card in a window').click();
    const windowCard = page.locator('.window-agent-card');
    await windowCard.getByRole('heading', { name: 'carbon', exact: true }).waitFor();
    await escape(windowCard);

    await open(carbon);
    await row('Show in Agents').click();
    await page.locator('.topic-agents-list h2').filter({ hasText: /^carbon$/ }).waitFor();
    await header.getByRole('tab', { name: 'Feed', exact: true }).click();

    await page.locator('.for-you-window[data-folded="true"]').waitFor();
    await open(helper);
    await menu.getByRole('separator').waitFor();
    await change(row('Remove from topic'), 'header-helper-11', false);
    await helper.waitFor({ state: 'detached' });
    const toast = page.locator('.topic-participation-undo').filter({ hasText: 'Removed Helper 11 from this topic' });
    const undo = toast.getByRole('button', { name: 'Undo', exact: true });
    await undo.waitFor();
    const undoButtonClickable = await undo.evaluate(node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    });
    assert.deepEqual({ copyRestoredFocus, undoButtonClickable }, { copyRestoredFocus: true, undoButtonClickable: true });
    await page.screenshot({ path: join(output, 'desktop-undo-with-for-you.png') });
    await page.waitForTimeout(5150);
    await change(undo, 'header-helper-11', true);
    await helper.waitFor({ state: 'attached' });

    await open(relay);
    assert.equal(await relay.getAttribute('data-visiting'), '');
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),
      ['Ask Relay…', 'Whisper Relay…', 'Open its page', 'Add to topic']);
    await whisperDraft('Relay', 'A private note to the visiting agent.', 'relay', true);
    const rosterView = /\/api\/view(?:\?|$)/;
    let releaseRoster;
    const heldRoster = new Promise(resolve => { releaseRoster = resolve; });
    const requestedRoster = page.waitForRequest(request =>
      rosterView.test(request.url()) && request.postDataJSON()?.name === 'workspace_members');
    const holdRoster = async route => {
      if (route.request().postDataJSON()?.name === 'workspace_members') await heldRoster;
      if (!route.request().failure()) await route.fallback();
    };
    await page.route(rosterView, holdRoster);
    try {
      await page.reload();
      await page.locator('body[data-ready=true]').waitFor();
      await requestedRoster;
      await page.locator('#new-message').click();
      await writing.waitFor();
      assert.equal(await writing.inputValue(), 'A private note to the visiting agent.');
      await who.filter({ hasText: /^Whisper to .* · only you two/ }).waitFor();
      assert.equal(await sheet.locator('#inline-send').isDisabled(), true, 'Whisper waits for its saved recipient');
      await who.click();
      await sheet.getByRole('button', { name: 'Tell', exact: true }).waitFor();
      assert.equal(await sheet.getByRole('button', { name: 'Tell', exact: true }).isEnabled(), true);
      await page.screenshot({ path: join(output, 'desktop-whisper-awaiting-recipient.png') });
      await sheet.locator('#inline-who-done').click();
    } finally {
      releaseRoster();
      await page.unrouteAll({ behavior: 'wait' });
    }
    await sheet.locator('#inline-send:enabled').waitFor();
    await sendWhisper('relay', 'A private note to the visiting agent.');
    await page.reload();
    await page.locator('body[data-ready=true]').waitFor();
    await open(relay);
    assert.equal(await relay.getAttribute('data-visiting'), '', 'whispering does not add the visitor to the topic');
    await change(row('Add to topic'), 'relay', true);
    await page.waitForFunction(() => !document.querySelector('button[data-topic-agent="relay"]')?.hasAttribute('data-visiting'));
    await open(people.getByRole('button', { name: 'Tony', exact: true }));
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['Copy @name']);
    await escape(menu);
    await open(carbon);
    await row('Go to its question for you (2)').click();
    await page.locator(`[data-question-source="${first}"]:focus, .message-card[data-id="${first}"]:focus`).waitFor();
    assert.deepEqual(errors, []);
  } catch (error) {
    await page?.screenshot({ path: join(output, `${device}-failure.png`) }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}

for (const device of selected ? [selected] : ['desktop', 'phone', 'member']) {
  await check(device);
  console.log(`PASS ${device} people pill menu`);
}
