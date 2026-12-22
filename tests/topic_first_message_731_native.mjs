import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, selected = '.', previousWeb] = process.argv.slice(2);
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const reports = [];
await mkdir(output, { recursive: true });

async function check(phone) {
  const label = phone ? 'webkit-390' : 'chromium-1280';
  if (!new RegExp(selected).test(label)) return;
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-agents-730']);
  const fixture = fixtureControl(child);
  const report = { label, errors: [] };
  reports.push(report);
  let browser, page, releaseReceipt;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
    const context = await browser.newContext({ viewport: { width: phone ? 390 : 1280, height: 930 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => report.errors.push(error.message));
    const press = control => phone ? control.tap() : control.click();
    const ready = () => page.locator('body[data-ready=true]').waitFor();
    const agents = page.locator('.topic-agent-roster');
    const picker = agents.getByRole('heading', { name: 'Agents and people' });
    const feed = agents.getByRole('button', { name: 'Go to the feed ›' });
    const prompt = agents.locator('button.topic-first-message');
    const sheet = page.locator('#new-message-sheet');
    const composer = sheet.locator('#inline-composer');
    const openSheet = page.locator('#new-message-sheet[open]');
    const field = sheet.locator('#inline-writing-body');
    const openFeedPencil = async () => {
      const button = page.locator('#new-message');
      if (phone && !await button.isVisible()) await press(page.locator('#things-open'));
      await press(button);
    };
    const close = sheet.locator('#new-message-close');
    const who = sheet.locator('#inline-who-chip');
    const intent = value => sheet.locator(`#inline-intent-row [data-intent=${value}]`);
    const whoDone = sheet.locator('#inline-who-done');
    const saved = composer.locator('#inline-save-state[data-save=saved]');
    const send = sheet.locator('#inline-send');
    const title = ('A long title for a new workshop topic — ' + 'coordination notes and review evidence '.repeat(9)).trimEnd();

    await page.goto(origin + '/?topic=t1');
    await ready();
    assert.equal(await agents.isVisible(), false, 'an existing topic opens on Feed');
    const startTopic = async name => {
      const before = new URL(page.url()).searchParams.get('topic');
      const newTopic = page.locator('#ol-pencil-w1');
      await newTopic.waitFor({ state: 'attached' });
      if (phone) await press(page.locator('#rail-open'));
      await press(newTopic);
      await page.locator('#ol-new-topic-w1').fill(name);
      await page.locator('#ol-new-topic-w1').press('Enter');
      await page.waitForURL(url => url.searchParams.has('topic') && url.searchParams.get('topic') !== before);
      await ready();
      await picker.waitFor();
      return new URL(page.url()).searchParams.get('topic');
    };
    const topicId = await startTopic(title);
    await agents.getByText("· 1 here · they get this topic's messages", { exact: true }).waitFor();
    await feed.waitFor();
    assert.equal(await prompt.isVisible(), false);
    await press(agents.getByRole('button', { name: 'Add Builder', exact: true }));
    await press(prompt);
    await who.filter({ hasText: 'Builder' }).waitFor();
    await press(close);
    await openSheet.waitFor({ state: 'detached' });
    // The empty opening keeps no recipient choice in the regular pencil.
    await press(feed);
    await openFeedPencil();
    await who.filter({ hasText: /^Everyone here$/ }).waitFor();
    await press(who);
    if (phone) assert.equal(await sheet.locator('#inline-recipient-named .chip').count(), 0);
    else assert.equal(await sheet.locator('#inline-recipient-chips [aria-pressed=true]').count(), 0);
    await press(whoDone);
    await press(close);
    await openSheet.waitFor({ state: 'detached' });
    await press(page.locator('#topic-team-link'));
    // With no writing or explicit choice, a reopening offers the current roster.
    await press(agents.getByRole('button', { name: 'Add Relay', exact: true }));
    await prompt.waitFor();
    assert.equal(await agents.locator('textarea, .first-message-to, #inline-send').count(), 0);
    const hint = prompt.locator('.first-message-hint');
    await hint.filter({ hasText: /^to Builder, Relay ·/ }).waitFor();
    assert.equal(await hint.textContent(), `to Builder, Relay · starts a dossier in “${title}” · their replies land there`);
    assert.equal(await hint.getAttribute('title'), await hint.textContent());
    assert.equal(await hint.evaluate(node => getComputedStyle(node).textOverflow), 'ellipsis');
    assert.ok((await prompt.boundingBox()).height >= (phone ? 44 : 32));

    // Capture the pencil’s editor before opening from Agents. Both entry
    // points must share that editor, dialog and saved draft.
    await page.evaluate(() => { window.pencilEditor = document.querySelector('#inline-composer'); });
    if (phone) await press(prompt);
    else await prompt.press('Enter');
    await sheet.locator('#inline-writing-body:focus').waitFor();
    assert.equal(await composer.evaluate(node => node === window.pencilEditor), true);
    await who.filter({ hasText: /Builder.*Relay/ }).waitFor();
    await page.screenshot({ path: join(output, label + '-pencil.png') });

    if (phone) {
      const geometry = () => page.evaluate(() => ({
        sheetBottomInset: Math.round(visualViewport.height - document.querySelector('#new-message-sheet').getBoundingClientRect().bottom),
        agents: document.querySelector('.topic-agent-roster').getBoundingClientRect().top,
        scroll: window.scrollY,
      }));
      const original = await geometry();
      const heights = [645, 930];
      for (const height of heights) {
        await page.setViewportSize({ width: 390, height });
        await page.waitForFunction(h => Math.round(visualViewport.height) === h &&
          getComputedStyle(document.documentElement).getPropertyValue('--vv-height').trim() === `${h}px`, height);
        assert.deepEqual(await geometry(), original, 'the pencil stays at the visible edge and the Agents page stays in place');
        assert.equal(await field.evaluate(node => node === document.activeElement), true);
      }
      report.keyboardViewportHeights = heights;
    }

    await press(who);
    await press(intent('tell'));
    await press(whoDone);
    await saved.waitFor();
    await press(close);
    await openSheet.waitFor({ state: 'detached' });
    await press(prompt);
    await who.filter({ hasText: /^Tell Builder and Relay/ }).waitFor();

    await press(sheet.locator('#inline-plus-button'));
    await sheet.locator('#inline-plus-panel').waitFor();
    await press(sheet.locator('#inline-plus-button'));
    await field.fill('A line to make the taller field available.\n'.repeat(6) + 'One more line.');
    await sheet.locator('#inline-taller-field[aria-pressed=true]').waitFor();
    await press(sheet.locator('#inline-taller-field'));
    await sheet.locator('#inline-taller-field[aria-pressed=false]').waitFor();
    await press(sheet.locator('#inline-taller-field'));
    await sheet.locator('#inline-taller-field[aria-pressed=true]').waitFor();

    const words = `Can you review this first message from ${label}?`;
    await field.fill(words);
    await press(who);
    await press(intent('ask'));
    await press(whoDone);
    await saved.waitFor();
    await press(close);
    await openSheet.waitFor({ state: 'detached' });
    await prompt.waitFor();
    assert.equal(await page.locator('body').getAttribute('data-topic-agents'), '');
    await press(prompt);
    assert.equal(await field.inputValue(), words);
    await who.filter({ hasText: /Builder.*Relay/ }).waitFor();

    // Commit in the fixture but keep the browser’s send response pending.
    // The live topic read must hide the prompt while the sheet is still open.
    let commit;
    const committed = new Promise(resolve => { commit = resolve; });
    const isSend = request => request.url().endsWith('/api/command') && request.postDataJSON()?.kind === 'message.send';
    const gate = new Promise(resolve => { releaseReceipt = resolve; });
    const command = '**/api/command';
    const hold = async route => {
      if (!isSend(route.request())) return route.continue();
      const response = await route.fetch();
      commit(await response.json());
      await gate;
      if (!page.isClosed()) await route.fulfill({ response }).catch(error => {
        if (!page.isClosed()) report.errors.push(error.message);
      });
    };
    await page.route(command, hold);
    const request = page.waitForRequest(isSend);
    request.catch(() => {});
    await press(send);
    await request;
    const receipt = await committed;
    assert.equal(receipt.status, 'committed');
    const id = receipt.result.message_id;
    await prompt.waitFor({ state: 'hidden' });
    assert.equal(await sheet.evaluate(dialog => dialog.open), true);
    assert.equal(await agents.isVisible(), true);
    const received = page.waitForResponse(response => isSend(response.request()));
    releaseReceipt();
    await received;
    await page.unroute(command, hold);
    await openSheet.waitFor({ state: 'detached' });
    await agents.waitFor({ state: 'hidden' });
    await page.locator('#messages .md-p').getByText(words, { exact: true }).waitFor();
    const header = page.locator('#messages .stack-head:focus');
    await header.waitFor();
    assert.ok(await header.evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= visualViewport.height;
    }), 'Feed focused the new dossier in the visible viewport');
    if (phone) await press(page.locator('#things-open'));
    await page.locator(`[data-open-dossier="${id}"][aria-current=true]`).first().waitFor({ state: 'attached' });
    if (phone) await press(page.locator('#things-close'));
    const observed = await fixture.control({ method: 'agent-day-composed', body: words });
    assert.deepEqual(observed, [{ body: words, topic_id: topicId, reply_to: null,
      addressees: ['agent-a', 'relay'], intent: 'ask', attachments: [], quotes: [] }]);
    await page.screenshot({ path: join(output, label + '-landed.png') });

    await press(page.locator('#topic-team-link'));
    await press(agents.locator('.topic-roster-toggle[aria-expanded=false]'));
    await agents.getByRole('heading', { name: 'In this topic · 3' }).waitFor();
    assert.equal(await prompt.isVisible(), false);

    // Exercise a draft from the previous Agents field across a page
    // release when the control tree is supplied. A standalone run writes
    // the same saved body and recipient choice through the shared pencil.
    const priorTopic = await startTopic('Keep the old first-message draft');
    await press(agents.getByRole('button', { name: 'Add Builder', exact: true }));
    await press(agents.getByRole('button', { name: 'Add Relay', exact: true }));
    const prior = 'Writing that predates the replacement prompt.';
    if (previousWeb) {
      await fixture.control({ method: 'publish-web-build', previous_web: previousWeb });
      await page.reload();
      await ready();
      if (!await agents.isVisible()) await press(page.locator('#topic-team-link'));
      const old = agents.locator('#inline-composer[data-first-message-composer]');
      await old.locator('#inline-writing-body').fill(prior);
      await press(old.getByRole('button', { name: 'Leave Builder out' }));
      await old.locator('#inline-save-state[data-save=saved]').waitFor();
      report.draftRelease = await fixture.control({ method: 'publish-web-build' });
    } else {
      await press(feed);
      await openFeedPencil();
      await field.fill(prior);
      await press(who);
      if (phone) await press(sheet.locator('#inline-recipient-open'));
      await press(sheet.locator('#inline-recipient-chips').getByRole('button', { name: /^Relay/ }));
      if (phone) await press(sheet.locator('#inline-recipient-done'));
      await press(intent('tell'));
      await press(whoDone);
      await saved.waitFor();
      await press(close);
    }
    await page.reload();
    await ready();
    if (!await agents.isVisible()) await press(page.locator('#topic-team-link'));
    await press(prompt);
    assert.equal(await field.inputValue(), prior);
    await who.filter({ hasText: 'Relay' }).waitFor();
    assert.doesNotMatch(await who.textContent(), /Builder/);
    await press(send);
    await page.locator('#messages .stack-head:focus').waitFor();
    const [tell] = await fixture.control({ method: 'agent-day-composed', body: prior });
    assert.deepEqual([tell.topic_id, tell.reply_to, tell.addressees, tell.intent], [priorTopic, null, ['relay'], 'tell']);

    const unnamedTopic = await startTopic('Keep an empty To row');
    await press(agents.getByRole('button', { name: 'Add Builder', exact: true }));
    await press(prompt);
    await who.filter({ hasText: 'Builder' }).waitFor();
    await press(who);
    const remove = phone ? sheet.getByRole('button', { name: 'Remove Builder', exact: true })
      : sheet.locator('#inline-recipient-chips').getByRole('button', { name: /^Builder/ });
    await press(remove);
    await press(whoDone);
    const unnamed = 'This update goes to the topic, with no named addressee.';
    await field.fill(unnamed);
    await saved.waitFor();
    await press(close);
    await openSheet.waitFor({ state: 'detached' });
    await page.reload();
    await ready();
    await press(page.locator('#topic-team-link'));
    await press(prompt);
    assert.equal(await field.inputValue(), unnamed);
    await who.filter({ hasText: /^Everyone here$/ }).waitFor();
    await press(send);
    await page.locator('#messages .stack-head:focus').waitFor();
    const [publicUpdate] = await fixture.control({ method: 'agent-day-composed', body: unnamed });
    assert.deepEqual([publicUpdate.topic_id, publicUpdate.addressees, publicUpdate.intent], [unnamedTopic, [], null]);

    assert.deepEqual(report.errors, []);
    report.passed = true;
    report.ask = observed[0];
    report.tell = tell;
  } catch (error) {
    report.failure = error.stack;
    report.page = await page?.evaluate(() => ({ href: location.href,
      agents: document.querySelector('#team-page')?.innerText.slice(0, 2100),
      dialog: document.querySelector('#new-message-sheet')?.getBoundingClientRect().toJSON(),
      who: document.querySelector('#inline-who-chip')?.textContent,
      notice: document.querySelector('#inline-notice')?.textContent,
      rail: document.querySelector('.rail')?.innerText.slice(0, 1100),
      active: document.activeElement?.outerHTML.slice(0, 250) })).catch(() => null);
  } finally {
    releaseReceipt?.();
    await browser?.close();
    child.stdin.end();
    report.fixtureExit = await fixture.exit;
  }
}

try {
  for (const phone of [false, true]) await check(phone);
} finally {
  await writeFile(join(output, 'result.json'), JSON.stringify(reports, null, 2));
}
assert.ok(reports.length);
assert.deepEqual(reports.filter(report => !report.passed), []);
