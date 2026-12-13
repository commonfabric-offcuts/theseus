import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output, selected] = process.argv.slice(2);
await mkdir(output, { recursive: true });

for (const [device, width, height] of [
  ['desktop', 1280, 880], ['tablet', 820, 880], ['phone', 390, 880], ['short-phone', 390, 650],
]) {
  if (selected && selected !== device) continue;
  const phone = width === 390;
  const browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-pill-actions']);
  const fixture = fixtureControl(child);
  let page;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    const first = await fixture.control({ method: 'desktop-header-ask', actor: 'agent-a', words: 'Is this the oldest question?' });
    await fixture.control({ method: 'desktop-header-ask', actor: 'agent-a', words: 'This question came second.' });
    const context = await browser.newContext({ viewport: { width, height },
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(8000);
    const press = control => phone ? control.tap() : control.click();
    const shot = name => page.screenshot({ path: join(output, device + '-' + name + '.png') });
    const header = page.locator('.topic-header-bar');
    const feed = header.getByRole('tab', { name: 'Feed', exact: true });
    const agents = header.getByRole('tab', { name: /^Agents/ });
    const people = page.locator('.topic-header-roster');
    const pill = people.locator('button[data-topic-agent="agent-a"]:not(.topic-header-measure *)');
    const human = people.locator('button.pill-name:not(.topic-header-measure *)').filter({ hasText: /^Lin$/ });
    const more = people.locator('.topic-header-more');
    const popup = people.locator('.topic-header-people-popover');
    const badge = pill.locator('..').locator('.pill-wait-count');
    const sheet = page.locator('#new-message-sheet[open]');
    const field = sheet.locator('#inline-writing-body');
    const who = sheet.locator('#inline-who-chip');
    const choose = intent => sheet.locator(`#inline-intent-row [data-intent="${intent}"]`);
    const shownPills = () => people.locator('.chips > .person-pill > .pill-name')
      .evaluateAll(pills => pills.map(node => node.textContent));
    const reveal = async control => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (!await control.isVisible()) await press(more);
      await control.waitFor();
      return await control.evaluate(node => Boolean(node.closest('.topic-header-folded-pills')));
    };
    const addressed = async (intent, label) => {
      await sheet.waitFor();
      await sheet.getByRole('tab', { name: 'Dossier', selected: true }).waitFor();
      await who.filter({ hasText: new RegExp('^' + intent + ' ' + label + ' ·', 'i') }).waitFor();
      assert.deepEqual(await field.evaluate(node => [node === document.activeElement, node.selectionStart]), [true, 0]);
      await press(who);
      assert.equal(await choose(intent).getAttribute('aria-pressed'), 'true');
      await press(sheet.locator('#inline-who-done'));
    };
    const escape = async () => {
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'detached' });
    };

    const sendAsk = async (addressee, label) => {
      const command = kind => page.waitForResponse(response => response.url().endsWith('/api/command') &&
        response.request().postDataJSON()?.kind === kind);
      const [prepared, published] = await Promise.all([
        command('submission.prepare'), command('message.send'), press(sheet.locator('#inline-send')),
      ]);
      const receipt = await prepared.json();
      assert.equal(receipt.status, 'committed');
      const snapshot = await fixture.control({ method: 'topic-pill-prepared', submission_id: receipt.result.submission_id });
      assert.deepEqual(snapshot, { addressees: [addressee], intent: 'ask', whisper: false }, label);
      const sent = await published.json();
      assert.equal(sent.status, 'committed');
      await page.locator(`#messages .message-card[data-id="${sent.result.message_id}"]`).waitFor();
      await sheet.waitFor({ state: 'detached' });
    };

    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await feed.waitFor();
    await badge.filter({ hasText: /^2$/ }).waitFor({ state: 'attached' });
    for (let opening = 0; opening < 2; opening++) {
      const folded = await reveal(pill);
      if (phone || opening === 0) await press(pill);
      else await pill.press('Enter');
      await addressed('ask', 'carbon');
      await popup.waitFor({ state: 'hidden' });
      if (!opening) await shot('ask');
      await escape();
      await (folded ? more : pill).and(page.locator(':focus')).waitFor();
    }
    assert.match(await pill.getAttribute('title'), /^Ask carbon(?: ·|$)/);
    await press(page.locator('#new-message'));
    await sheet.waitFor();
    assert.match(await who.textContent(), /^Everyone here/);
    await escape();

    const foldedHuman = await reveal(human);
    await press(human);
    await addressed('tell', 'Lin');
    await popup.waitFor({ state: 'hidden' });
    await field.fill('An update for Lin');
    await who.filter({ hasText: /^Tell Lin ·/ }).waitFor();
    await shot('tell');
    await field.fill('');
    await escape();
    await (foldedHuman ? more : human).and(page.locator(':focus')).waitFor();
    await reveal(pill);
    await press(pill);
    await addressed('ask', 'carbon');
    await escape();

    const onFeed = await shownPills();
    await press(agents);
    await agents.and(page.locator('[aria-selected=true]')).waitFor();
    await page.locator('.topic-agent-roster').waitFor();
    assert.deepEqual(await shownPills(), onFeed, 'switching tabs keeps the same pills in view');
    assert.match(await pill.getAttribute('title'), /^Open carbon's page(?: ·|$)/);
    for (let opening = 0; opening < 2; opening++) {
      const folded = await reveal(pill);
      await press(pill);
      const day = page.locator('[data-agent-view="agent-a"]');
      await day.getByRole('heading', { name: 'carbon', exact: true }).waitFor();
      await popup.waitFor({ state: 'hidden' });
      if (!opening) {
        await shot('agent-page');
        await press(day.getByRole('button', { name: '‹ Agents', exact: true }));
        await day.waitFor({ state: 'detached' });
        const restored = folded ? more : await pill.isVisible() ? pill : agents;
        await restored.and(page.locator(':focus')).waitFor();
      }
    }
    await reveal(badge);
    await press(badge);
    await page.locator(`[data-question-source="${first}"]:focus, .message-card[data-id="${first}"]:focus`).waitFor();
    await feed.and(page.locator('[aria-selected=true]')).waitFor();
    await shot('oldest-question');
    assert.equal(await sheet.count(), 0);

    // Model a roster snapshot taken before the last helper joined the team.
    const lastHelper = 'header-helper-11';
    let staleTeamRead = false;
    const staleRoster = async route => {
      const name = route.request().postDataJSON()?.name;
      if (name !== 'workspace_members' && (name !== 'workspace_team' || staleTeamRead)) return route.continue();
      const response = await route.fetch();
      const answer = await response.json();
      if (name === 'workspace_team') staleTeamRead = true;
      answer.items = answer.items.filter(row => row.actor_id !== lastHelper);
      await route.fulfill({ response, json: answer });
    };
    await page.route('**/api/view', staleRoster);
    const { last } = await fixture.control({ method: 'desktop-topic-header' });
    assert.equal(last, lastHelper);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await press(agents);
    await page.locator('.topic-agent-roster').waitFor();
    assert.equal(staleTeamRead, true);
    const foldedAgent = popup.locator(`button[data-topic-agent="${last}"]`);
    await foldedAgent.waitFor({ state: 'attached' });
    await press(more);
    await press(foldedAgent);
    const foldedDay = page.locator(`[data-agent-view="${last}"]`);
    await foldedDay.waitFor();
    await popup.waitFor({ state: 'hidden' });
    await press(foldedDay.getByRole('button', { name: '‹ Agents', exact: true }));
    await more.and(page.locator(':focus')).waitFor();
    await page.unroute('**/api/view', staleRoster);

    await press(feed);
    const inlineField = page.locator('#new-message-sheet:not([open]) #inline-writing-body');
    for (const eraseIn of ['sheet', 'Feed']) {
      const draft = `Some unaddressed writing to erase in ${eraseIn}`;
      await inlineField.fill(draft);
      await press(feed);
      await reveal(human);
      await press(human);
      await who.filter({ hasText: /^Tell Lin ·/ }).waitFor();
      assert.equal(await field.inputValue(), draft);
      if (eraseIn === 'sheet') await field.fill('');
      await escape();
      if (eraseIn === 'Feed') await inlineField.fill('');
      await press(feed);
      await reveal(pill);
      await press(pill);
      await field.fill(`Could you check the notes about ${eraseIn}?`);
      await sendAsk('agent-a', `erasing in ${eraseIn} clears the automatic Tell`);
    }
    await inlineField.fill('Writing with a deliberate choice');
    await press(feed);
    await reveal(human);
    await press(human);
    if (width < 900) {
      const design = sheet.locator('#inline-design');
      assert.equal(await design.getAttribute('aria-pressed'), 'false', 'writing moved from Feed starts plain');
      await press(design);
      await sheet.locator('#inline-design-options').waitFor();
    }
    await press(who);
    await press(choose('ask'));
    const checkStackedDesign = async () => {
      // Measure together because the two rows can move as the sheet settles.
      const { writing, preview, first } = await sheet.evaluate(dialog => {
        const rect = selector => dialog.querySelector(selector).getBoundingClientRect().toJSON();
        return {
          writing: rect('#inline-writing-body'),
          preview: rect('#inline-design-mobile'),
          first: rect('.design-picker-option'),
        };
      });
      assert.ok(writing.height && preview.height && first.height);
      assert.ok(writing.bottom <= preview.top + 1, 'writing ends before the stacked preview');
      assert.ok(preview.bottom <= first.top + 1, 'stacked preview ends before the design options');
    };
    if (width < 900) await checkStackedDesign();
    await shot('recipient-picker');
    await press(sheet.locator('#inline-who-done'));
    await sheet.locator('#inline-who-panel').waitFor({ state: 'hidden' });
    if (width < 900) {
      await checkStackedDesign();
      await shot('recipient-picker-closed');
    }
    await escape();
    await inlineField.fill('');
    await press(feed);
    await reveal(pill);
    await press(pill);
    await who.filter({ hasText: /^Ask Lin ·/ }).waitFor();
    await field.fill('Lin, could you check this deliberate choice?');
    await sendAsk('visitor-person', 'erasing preserves the deliberate Ask to Lin');

    assert.deepEqual(errors, []);
    console.log(`PASS ${device}: prepared Ask to carbon after erasing in the sheet or Feed, preserved deliberate Ask to Lin, More and waiting badge`);
  } catch (error) {
    await page?.screenshot({ path: join(output, device + '-failure.png') }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    child.stdin.end();
    assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
  }
}
