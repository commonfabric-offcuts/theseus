import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, selected = '.'] = process.argv.slice(2);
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
  let browser, page;
  try {
    const { origin } = await fixture.control({ method: 'ready' });
    browser = await (phone ? webkit.launch() : chromium.launch({ executablePath: process.env.AIM_CHROME }));
    const context = await browser.newContext({ viewport: { width: phone ? 390 : 1280, height: 930 },
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    if (!phone) await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    page = await context.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', error => report.errors.push(error.message));
    const press = control => phone ? control.tap() : control.click();
    const ready = () => page.locator('body[data-ready=true]').waitFor();
    const agents = page.locator('.topic-agent-roster');
    const picker = agents.getByRole('heading', { name: 'Pick who works here' });
    const feed = agents.getByRole('button', { name: 'Go to the feed ›' });
    const composer = agents.locator('#inline-composer');
    const text = composer.getByRole('textbox', { name: 'Write the first message' });
    const to = composer.getByRole('group', { name: 'First message recipients' });
    const pills = to.getByRole('button');
    const send = composer.getByRole('button', { name: 'Send', exact: true });
    const alert = composer.locator('#inline-notice');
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
    await agents.getByText("Agents you add here get this topic's messages.", { exact: true }).waitFor();
    await feed.waitFor();
    assert.equal(await composer.count(), 0);
    await page.evaluate(() => { window.sharedComposer = document.querySelector('#inline-composer'); });
    await press(agents.getByRole('button', { name: 'Add Builder', exact: true }));
    await text.waitFor();
    assert.equal(await text.getAttribute('placeholder'), 'Write the first message…');
    assert.equal(await composer.evaluate(node => node === window.sharedComposer), true);
    await to.getByRole('button', { name: 'Leave Builder out' }).waitFor();

    await press(send);
    await alert.getByText('Write a few words first', { exact: true }).waitFor();
    assert.equal(await text.evaluate(node => node === document.activeElement), true);
    await text.fill('A private draft that survives the switch to Feed.');
    await press(feed);
    await agents.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#new-message-sheet #inline-writing-body').inputValue(), 'A private draft that survives the switch to Feed.');
    await press(page.locator('#topic-team-link'));
    await text.waitFor();
    assert.equal(await text.inputValue(), 'A private draft that survives the switch to Feed.');
    await press(agents.getByRole('button', { name: 'Add Relay', exact: true }));
    await to.getByRole('button', { name: 'Leave Relay out' }).waitFor();
    assert.equal(await pills.count(), 2, 'each newly added agent starts included');

    const reloadDraft = async () => {
      await composer.locator('#inline-save-state[data-save=saved]').waitFor();
      await page.reload();
      await ready();
      assert.equal(await agents.isVisible(), false, 'an empty topic with agents opens on Feed');
      await press(page.locator('#topic-team-link'));
      await text.waitFor();
      assert.equal(await text.inputValue(), 'A private draft that survives the switch to Feed.');
    };
    await press(to.getByRole('button', { name: 'Leave Builder out' }));
    await reloadDraft();
    assert.equal(await to.getByRole('button', { name: 'Put Builder back' }).count(), 1,
      'the saved draft keeps Builder out after reload');
    await press(agents.getByRole('button', { name: 'Add Watcher', exact: true }));
    const watcher = to.getByRole('button', { name: 'Leave Watcher out' });
    await watcher.waitFor();
    await reloadDraft();
    await watcher.waitFor();
    await to.getByRole('button', { name: 'Put Builder back' }).waitFor();
    await press(watcher);
    const relay = to.getByRole('button', { name: 'Leave Relay out' });
    if (phone) await press(relay);
    else await relay.press('Enter');
    assert.equal(await to.getByRole('button', { name: 'Put Relay back' }).getAttribute('aria-pressed'), 'false');
    await reloadDraft();
    assert.equal(await to.getByRole('button', { name: /^Put .* back$/ }).count(), 3,
      'the saved draft can intentionally address nobody');
    assert.equal(await alert.getByText('Address at least one agent').count(), 0, 'a recipient toggle does not send');
    await composer.locator('#inline-send:not([disabled])').waitFor();
    if (phone) await press(send);
    else await text.press('Control+Enter');
    await alert.getByText('Address at least one agent', { exact: true }).waitFor();
    await press(to.getByRole('button', { name: 'Put Relay back' }));
    assert.equal(await to.getByRole('button', { name: 'Leave Relay out' }).getAttribute('aria-pressed'), 'true');
    await alert.waitFor({ state: 'hidden' });
    await text.fill('@Builder This must follow the To row.');
    await press(send);
    await alert.getByText('Use the To row to choose who gets this message.', { exact: true }).waitFor();
    const hint = composer.getByText(/^Starts a dossier in /);
    assert.equal(await hint.textContent(), `Starts a dossier in “${title}” · their replies land there`);
    assert.equal(await hint.getAttribute('title'), title);
    assert.ok(await hint.evaluate(node => {
      const name = node.querySelector('.first-message-destination');
      const line = parseFloat(getComputedStyle(node).lineHeight);
      return node.scrollWidth <= node.clientWidth && name.scrollWidth > name.clientWidth &&
        node.getBoundingClientRect().height <= line * 2 + 1;
    }), 'the full title is available, with the hint taking no more than two lines');
    const footer = await send.boundingBox(), writing = await text.boundingBox(), footerHint = await hint.boundingBox();
    assert.ok(footer.y >= writing.y + writing.height - 1 && footer.y < footerHint.y + footerHint.height &&
      footer.y + footer.height > footerHint.y && footer.x >= footerHint.x + footerHint.width - 1,
    'Send stays in the footer beside the hint');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    const words = `Please review this first message from ${label}.`;
    await text.fill(words);
    if (phone) {
      await text.evaluate(node => {
        const data = new DataTransfer();
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), char => char.charCodeAt(0));
        data.items.add(new File([png], 'first-photo.png', { type: 'image/png' }));
        node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      });
    } else {
      await page.evaluate(async () => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 24, height: 12 });
        const pen = canvas.getContext('2d');
        pen.fillStyle = '#145a70';
        pen.fillRect(0, 0, canvas.width, canvas.height);
        const image = await new Promise(resolve => canvas.toBlob(resolve));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
      });
      await text.press('Meta+V');
    }
    await composer.locator('.image-open').filter({ hasText: / · Ready$/ }).waitFor();
    await page.screenshot({ path: join(output, label + '-before-send.png') });
    if (phone) await press(send);
    else await text.press('Meta+Enter');
    await agents.waitFor({ state: 'hidden' });

    await page.locator('#messages .md-p').getByText(words, { exact: true }).waitFor();
    await page.locator('#messages .stack-head:focus').waitFor();
    const sent = await fixture.control({ method: 'agent-day-composed', body: words });
    assert.equal(sent.length, 1);
    const [{ attachments, quotes, ...message }] = sent;
    assert.deepEqual(message, { body: words, topic_id: topicId, reply_to: null, addressees: ['relay'], intent: 'tell' });
    assert.equal(attachments.length, 1);
    assert.deepEqual(quotes, []);
    await page.screenshot({ path: join(output, label + '-landed.png') });

    await press(page.locator('#topic-team-link'));
    await agents.getByRole('heading', { name: 'In this topic · 3' }).waitFor();
    assert.equal(await composer.count(), 0);
    await page.reload();
    await ready();
    assert.equal(await agents.isVisible(), false, 'a topic with agents and a message opens on Feed');

    const askTopic = await startTopic('Keep the pencil’s Ask');
    await press(agents.getByRole('button', { name: 'Add Builder', exact: true }));
    await text.waitFor();
    await press(feed);
    const pencil = page.locator('#new-message-sheet');
    const field = pencil.locator('#inline-writing-body');
    await press(page.locator('#new-message'));
    const question = '@Builder Can you confirm the date from ' + label + '?';
    await field.fill(question);
    const sendAsk = pencil.getByRole('button', { name: /^Ask/ }).and(pencil.locator('#inline-send'));
    await sendAsk.waitFor();
    await press(pencil.locator('#new-message-close'));
    await press(page.locator('#topic-team-link'));
    await picker.waitFor();
    assert.equal(await composer.count(), 0, 'the pencil’s default Ask keeps its draft');
    await press(feed);
    await press(page.locator('#new-message'));
    await press(pencil.locator('#inline-who-chip'));
    await press(pencil.locator('#inline-intent-row [data-intent=ask]'));
    await press(pencil.locator('#inline-who-done'));
    await pencil.locator('#inline-save-state[data-save=saved]').waitFor();
    await press(pencil.locator('#new-message-close'));
    await press(page.locator('#topic-team-link'));
    await picker.waitFor();
    assert.equal(await composer.count(), 0, 'an Ask draft stays in the pencil');
    await press(feed);
    await press(page.locator('#new-message'));
    assert.equal(await field.inputValue(), question);
    await press(sendAsk);
    await page.locator('#messages .message-card[data-id] .md-p').filter({ hasText: 'Can you confirm the date from ' + label }).waitFor();
    const [ask] = await fixture.control({ method: 'agent-day-composed', body: question });
    assert.deepEqual([ask.topic_id, ask.reply_to, ask.addressees, ask.intent], [askTopic, null, ['agent-a'], 'ask']);

    assert.deepEqual(report.errors, []);
    report.passed = true;
    report.message = message;
    report.attachment = attachments[0].name;
  } catch (error) {
    report.failure = error.stack;
    report.page = await page?.evaluate(() => ({ href: location.href,
      agents: document.querySelector('#team-page')?.innerText.slice(0, 2100),
      notice: document.querySelector('#inline-notice')?.textContent,
      rail: document.querySelector('.rail')?.innerText.slice(0, 1100),
      active: document.activeElement?.outerHTML.slice(0, 250) })).catch(() => null);
  } finally {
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
