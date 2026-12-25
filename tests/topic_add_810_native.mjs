import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output] = process.argv.slice(2);
const readerOnly = process.argv.includes('--reader-only');
await mkdir(output, { recursive: true });

const results = [];
for (const width of readerOnly ? [1280, 390] : [1280, 390, 320]) {
  const phone = width < 761;
  const engine = process.env.AIM_ENGINE ?? (phone ? 'webkit' : 'chromium');
  const browser = await (engine === 'webkit' ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
  const context = await browser.newContext({
    viewport: { width, height: 850 }, hasTouch: phone, isMobile: phone,
    colorScheme: width === 390 ? 'dark' : 'light', reducedMotion: 'reduce',
  });
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const fixture = fixtureControl(child);
  const readerChild = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-add-reader']);
  const reader = fixtureControl(readerChild);
  let page;
  const errors = [];
  const open = async url => {
    page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.locator('body[data-ready=true]').waitFor();
    const closeForYou = page.getByRole('button', { name: 'Close For you', exact: true });
    if (await closeForYou.isVisible()) await closeForYou.click();
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  };
  try {
    const press = locator => phone ? locator.tap() : locator.click();
    const { origin } = await fixture.control({ method: 'ready' });
    await fixture.control({ method: 'topic-add-crowds' });
    for (const count of readerOnly ? [] : [1, 4, 12]) {
      await open(origin + '/?topic=add-crowd-' + count);
      const roster = page.locator('.topic-header-roster');
      const add = roster.getByRole('button', { name: 'Add to this topic', exact: true });
      const seat = roster.locator('.add-chip');
      const more = roster.locator('.topic-header-more');
      const row = roster.locator('.topic-add-row');
      const field = row.getByRole('textbox', { name: 'Find someone to add' });
      const bar = page.locator('.topic-header-bar');
      const measured = () => roster.evaluate(tray => {
        const chips = tray.querySelector('.chips');
        const button = chips.querySelector('.add-chip');
        const bound = tray.getBoundingClientRect();
        const box = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        const target = getComputedStyle(button, '::after');
        const centerX = box.left + box.width / 2, centerY = box.top + box.height / 2;
        const owns = (dx, dy) => document.elementFromPoint(centerX + dx, centerY + dy)?.closest('button') === button;
        return {
          tail: button === chips.lastElementChild,
          previous: button.previousElementSibling?.classList.contains('topic-header-more') ?? false,
          fits: box.left >= bound.left - 1 && box.right <= bound.right + 1 && document.documentElement.scrollWidth <= innerWidth,
          buttonRight: box.right,
          rosterRight: bound.right,
          visiblePeople: chips.querySelectorAll('.person-pill').length,
          outerHit: { x: centerX, y: centerY - 21 },
          visible: [box.width, box.height, style.borderRadius],
          target: [parseFloat(target.width), parseFloat(target.height)],
          hits: [[-21, 0], [21, 0], [0, -21], [0, 21]].every(([x, y]) => owns(x, y)),
          border: style.borderTopStyle,
          glyph: button.querySelector('svg')?.dataset.glyph,
          glyphWidth: button.querySelector('svg')?.getBoundingClientRect().width,
        };
      });
      await seat.waitFor();
      assert.equal(await seat.getAttribute('aria-label'), 'Add to this topic');
      assert.equal(await add.getAttribute('title'), 'Add to this topic');
      assert.equal(await add.getAttribute('aria-expanded'), 'false');
      if (count === 12) await more.waitFor();
      const fit = await measured();
      assert.equal(fit.tail && fit.fits, true, `${width} px with ${count} participants`);
      assert.deepEqual(fit.visible, phone ? [34, 34, '8px'] : [32, 32, '50%']);
      assert.deepEqual(fit.target, [44, 44]);
      assert.equal(fit.hits, true, 'all four edges of the invisible target hit the seat');
      assert.equal(fit.border, 'dashed');
      assert.equal(fit.glyph, 'person-add');
      assert.equal(fit.glyphWidth, 17);
      if (count === 12) assert.equal(fit.previous, true);
      const preHeight = (await bar.boundingBox()).height;
      if (count === 12) await page.screenshot({ path: join(output, `${width}-12-roster.png`) });
      if (phone) await page.touchscreen.tap(fit.outerHit.x, fit.outerHit.y);
      else await page.mouse.click(fit.outerHit.x, fit.outerHit.y);
      await field.waitFor();
      const done = roster.getByRole('button', { name: 'Done', exact: true });
      assert.equal(await done.getAttribute('title'), 'Done');
      assert.equal(await done.getAttribute('aria-expanded'), 'true');
      assert.ok(await field.evaluate(input => input === document.activeElement));
      assert.equal((await bar.boundingBox()).height, preHeight);
      const barBox = await bar.boundingBox();
      assert.ok((await row.boundingBox()).y >= barBox.y + barBox.height - 1);
      assert.ok(await field.evaluate(input => {
        const { x, y, width, height } = input.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2) === input;
      }));
      await row.getByRole('button', { name: 'Cynthia', exact: true }).waitFor();
      const openFit = await measured();
      assert.ok(openFit.tail && openFit.fits, `the tail still fits with the picker open at ${width} px with ${count} people: ${JSON.stringify(openFit)}`);
      assert.deepEqual(openFit.visible, fit.visible, 'opening keeps the same seat geometry');
      assert.deepEqual(openFit.target, fit.target);
      assert.equal(openFit.hits, true);
      assert.equal(openFit.border, 'solid');
      assert.equal(openFit.glyph, 'seat-done');
      if (!phone && (count === 1 || count === 12)) {
        await page.waitForFunction(() => {
          const chips = document.querySelector('.topic-header-roster .chips');
          const remove = chips.querySelector('.person-pill .pill-remove');
          if (!remove) return false;
          const pill = remove.closest('.person-pill').getBoundingClientRect();
          const control = remove.getBoundingClientRect();
          const next = remove.closest('.person-pill').nextElementSibling?.getBoundingClientRect();
          return control.width > 0 && control.right <= pill.right + 1 && next?.left >= pill.right + 5;
        });
        await roster.screenshot({ path: join(output, `${width}-${count}-open-roster.png`) });
      }
      await page.screenshot({ path: join(output, `${width}-${count}-picker.png`) });
      await page.keyboard.press('Escape');
      await row.waitFor({ state: 'hidden' });
      assert.ok(await add.evaluate(button => button === document.activeElement));
      if (count === 12) {
        await press(more);
        const popup = roster.getByRole('dialog');
        await popup.waitFor();
        assert.equal(await popup.getByRole('button', { name: 'Add to this topic', exact: true }).count(), 0);
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'hidden' });
      }
      if (count === 4) {
        await press(add);
        await field.fill('Cynth');
        const choice = row.getByRole('button', { name: 'Cynthia', exact: true });
        await press(choice);
        await choice.waitFor({ state: 'hidden' });
        await roster.locator('.person-pill').getByText('Cynthia', { exact: true }).waitFor({ state: 'attached' });
        assert.ok((await measured()).tail);
        await page.waitForFunction(() => document.activeElement?.matches('.topic-add-row input'));
        await press(roster.getByRole('button', { name: 'Done', exact: true }));
        await row.waitFor({ state: 'hidden' });
        assert.ok(await add.evaluate(button => button === document.activeElement));
      }
      results.push({ width, count, ...fit, barHeight: preHeight, focused: true, added: count === 4 });
      assert.deepEqual(errors, []);
      page.removeAllListeners('pageerror');
      await page.close();
      page = null;
    }
    await open(origin + '/?topic=add-crowd-4');
    const managerRoster = page.locator('.topic-header-roster');
    await press(managerRoster.getByRole('button', { name: 'Add to this topic', exact: true }));
    await managerRoster.locator('.pill-remove').first().waitFor({ state: 'attached' });
    if (!readerOnly) {
      await press(page.getByRole('button', { name: 'Someone else? All agents ›', exact: true }));
      await page.locator('.topic-agents-list .team-grid').waitFor();
      await page.locator('.topic-agent-roster button:focus').waitFor();
    }
    await page.close();
    page = null;

    const { origin: readerOrigin } = await reader.control({ method: 'ready' });
    const { cynthia, conversation } = await reader.control({ method: 'topic-add-crowds', counts: [] });
    await reader.control({ method: 'desktop-header-ask', actor: 'relay', recipient: 'visitor-person',
      words: 'Can you read this as a visitor?' });
    await open(readerOrigin + '/?topic=t1');
    const roster = page.locator('.topic-header-roster');
    const add = roster.getByRole('button', { name: 'Add to this topic', exact: true });
    const choose = roster.locator('.topic-add-row');
    const remove = roster.getByRole('button', { name: /^Remove / });
    const select = async (button, actorId) => {
      const response = page.waitForResponse(reply => {
        if (!reply.url().endsWith('/api/command')) return false;
        const command = reply.request().postDataJSON();
        return command?.kind === 'participation.set' && command.args?.actor_id === actorId;
      });
      response.catch(() => {});
      await press(button);
      const reply = await response;
      assert.equal(reply.request().postDataJSON().args.present, true);
      const receipt = await reply.json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
      return receipt.result.actor_id;
    };
    await add.waitFor();
    await press(add);
    await choose.waitFor();
    assert.equal(await remove.count(), 0, 'a reader has no Remove buttons with the picker open');
    const added = [];
    added.push(await select(choose.getByRole('button', { name: 'Cynthia', exact: true }), cynthia));
    added.push(await select(choose.getByRole('button', { name: 'Have Reviewer follow this topic', exact: true }), 'agent-b'));
    assert.equal(await roster.locator('.topic-participation-undo').count(), 0);
    await press(roster.getByRole('button', { name: 'Done', exact: true }));

    const visitor = roster.locator('button[data-topic-team="relay"][data-visiting]:visible');
    if (!await visitor.isVisible()) await press(roster.locator('.topic-header-more'));
    await visitor.press('Shift+F10');
    const menu = page.getByRole('menu', { name: 'People pill actions' });
    added.push(await select(menu.getByRole('menuitem', { name: /^Have Relay follow this topic/ }), 'relay'));
    await menu.waitFor({ state: 'detached' });

    await press(page.locator('#new-message'));
    await press(page.locator('#inline-who-chip'));
    if (phone) await press(page.locator('#inline-recipient-open'));
    const field = page.locator('#inline-recipient-input');
    await field.fill('z-extra');
    await field.press('Enter');
    const addRecipient = page.getByRole('button', { name: 'Add to topic (gets all its messages)', exact: true });
    added.push(await select(addRecipient, 'z-extra'));
    assert.deepEqual(added, [cynthia, 'agent-b', 'relay', 'z-extra']);
    await page.screenshot({ path: join(output, `${width}-reader.png`) });
    await page.close();

    await open(readerOrigin + '/?topic=' + conversation);
    await page.locator('#topic-title').getByText('Conversation', { exact: true }).waitFor();
    assert.equal(await page.locator('#participants .add-chip, #participants .pill-remove').count(), 0);
    await page.close();

    await open(readerOrigin + '/?team=w1');
    await press(page.getByRole('radio', { name: /^All agents · / }));
    const outside = page.locator('.team-additions [data-outside-actor="z-extra"]');
    await outside.waitFor();
    assert.equal(await outside.getByRole('button', { name: 'Add Additional agent to this team' }).count(), 0);
    await page.close();

    await reader.control({ method: 'topic-add-reader-leaves-team' });
    await open(readerOrigin + '/?topic=t1');
    const topicOnlyRoster = page.locator('.topic-header-roster');
    await press(topicOnlyRoster.getByRole('button', { name: 'Add to this topic', exact: true }));
    const topicOnlyPicker = topicOnlyRoster.locator('.topic-add-row');
    await topicOnlyPicker.getByText('People and agents', { exact: true }).waitFor();
    assert.equal(await topicOnlyPicker.getByRole('button', { name: /All agents/ }).count(), 0);
    const topicOnlyAdded = await select(topicOnlyPicker.getByRole('button', { name: 'Have Watcher follow this topic', exact: true }), 'watcher');
    results.push({ width, engine, readerAdded: added, topicOnlyAdded, readerCanRemove: false,
      conversationCanAdd: false, teamCanAdd: false });
    assert.deepEqual(errors, []);
  } catch (error) {
    if (page) {
      await page.screenshot({ path: join(output, `${width}-failure.png`) }).catch(() => {});
      console.error(await page.evaluate(() => ({
        status: document.querySelector('#app-status')?.textContent,
        focused: document.activeElement?.outerHTML.slice(0, 210),
      })).catch(() => null), errors);
    }
    throw error;
  } finally {
    await context.close();
    await browser.close();
    for (const [process, server] of [[child, fixture], [readerChild, reader]]) {
      process.stdin.end();
      assert.deepEqual(await server.exit, { code: 0, signal: null }, server.errors());
    }
  }
}
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
