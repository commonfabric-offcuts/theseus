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
      await sheet.locator('#inline-who-chip').filter({ hasText: new RegExp(`^${intent} ${label} ·`) }).waitFor();
      await sheet.locator('#inline-writing-body:focus').waitFor();
      assert.equal(await sheet.locator('#inline-design').getAttribute('aria-pressed'), 'false');
      assert.equal(await sheet.locator('#inline-design-options').isVisible(), false);
      await escape(sheet);
    };
    const change = async (control, id, present) => {
      const reply = page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === 'participation.set' &&
        response.request().postDataJSON()?.args.actor_id === id &&
        response.request().postDataJSON()?.args.present === present);
      await tap(control);
      assert.equal((await (await reply).json()).status, 'committed');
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
      await addressed('Ask', 'carbon');
      return;
    }
    await open(carbon, 'Shift+F10');
    await page.keyboard.press('ArrowDown');
    await row('Tell carbon…').and(page.locator(':focus')).waitFor();
    await page.mouse.click(2, 2);
    await menu.waitFor({ state: 'detached' });
    await carbon.and(page.locator(':focus')).waitFor();

    await open(carbon, 'ContextMenu');
    await addressed('Ask', 'carbon');
    await open(carbon);
    await addressed('Tell', 'carbon');
    const lin = people.getByRole('button', { name: 'Lin', exact: true });
    const who = sheet.locator('#inline-who-chip'), writing = sheet.locator('#inline-writing-body');
    await reveal(carbon);
    await carbon.click();
    await who.filter({ hasText: /^Ask carbon ·/ }).waitFor();
    assert.equal(await sheet.locator('#inline-design').getAttribute('aria-pressed'), 'false');
    assert.equal(await sheet.locator('#inline-design-options').isVisible(), false);
    await escape(sheet);
    await open(lin);
    await addressed('Tell', 'Lin');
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
    await escape(sheet);
    await open(lin);
    await row('Tell Lin…').click();
    await who.filter({ hasText: /^Tell Lin ·/ }).waitFor();
    assert.equal(await writing.inputValue(), body, 'the explicit menu choice keeps the draft body');
    await page.screenshot({ path: join(output, 'desktop-tell-retargeted-draft.png') });
    const command = kind => page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === kind);
    const [prepared, published] = await Promise.all([
      command('submission.prepare'), command('message.send'), sheet.locator('#inline-send').click(),
    ]);
    const receipt = await prepared.json();
    assert.equal(receipt.status, 'committed');
    assert.deepEqual(await fixture.control({ method: 'topic-pill-prepared', submission_id: receipt.result.submission_id }),
      { addressees: ['visitor-person'], intent: 'tell' });
    const sent = await published.json();
    assert.equal(sent.status, 'committed');
    await page.locator(`#messages .message-card[data-id="${sent.result.message_id}"]`).getByText(body, { exact: true }).first().waitFor();
    await sheet.waitFor({ state: 'detached' });

    await open(lin);
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),
      ['Ask Lin…', 'Tell Lin…', 'Copy @name', 'Remove from topic']);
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
      ['Ask Relay…', 'Tell Relay…', 'Open its page', 'Add to topic']);
    await change(row('Add to topic'), 'relay', true);
    await page.waitForFunction(() => !document.querySelector('button[data-topic-agent="relay"]')?.hasAttribute('data-visiting'));
    await open(people.getByRole('button', { name: 'Tony', exact: true }));
    assert.equal(await row('Remove from topic').count(), 0);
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
