import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const scenario = process.argv[2];
assert.ok(['width', 'reading', 'covered', 'covered-folded', 'covered-dragging'].includes(scenario));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const topic = 'window-reading-' + scenario;
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop plans' }] });
  const send = async args => {
    const receipt = await control({ method: 'agent_message', topic_id: topic, ...args });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const body = Array.from({ length: 6 }, (_, i) =>
    `Workshop plan ${i + 1}. Please check the agenda with the registration desk.`).join('\n\n');
  const root = await send({ operation_id: topic + '-root', sender: 'person', whole_topic: true, body });
  const coverId = scenario.startsWith('covered')
    ? await send({ operation_id: topic + '-cover', sender: 'person', whole_topic: true, body })
    : null;
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({
    viewport: { width: scenario === 'width' ? 750 : 1280, height: 900 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(6500);
  const failures = [], sightings = [];
  page.on('pageerror', error => failures.push(error.message));
  const sighting = request => request.method() === 'POST' && request.url().endsWith('/api/command') ? request.postDataJSON() : null;
  page.on('request', request => {
    const command = sighting(request);
    if (command?.kind === 'topic.read_through') sightings.push(command.args.seen_revisions);
  });
  await page.goto(`${origin}/?topic=${topic}&message=${root}&land=dossier`);
  await page.locator('body[data-ready=true]').waitFor();

  const button = page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'Pop out message' });
  const openWindow = async id => {
    const card = page.locator(`#messages .message-card[data-id="${id}"]`);
    await card.hover();
    await button.click();
    const panel = page.locator(`.message-window[data-window-message="${id}"]`);
    await panel.waitFor();
    return panel;
  };
  const drag = async (panel, x, y) => {
    const header = await panel.locator('.message-window-header').boundingBox();
    await page.mouse.move(header.x + 54, header.y + header.height / 2);
    await page.mouse.down();
    await page.mouse.move(x + 54, y + header.height / 2, { steps: 8 });
    await page.mouse.up();
  };
  const source = page.locator(`#messages .message-card[data-id="${root}"]`);
  if (scenario === 'width') {
    await source.waitFor();
    assert.equal(await button.isVisible(), false, 'the narrow page has no visible Pop out control');
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  const floating = await openWindow(root);
  if (scenario !== 'width') {
    const viewport = floating.locator('.message-window-body');
    await drag(floating, 438, 24);

    const size = await floating.boundingBox();
    const handle = await floating.locator('.message-window-resize').boundingBox();
    await page.mouse.move(handle.x + 9, handle.y + 9);
    await page.mouse.down();
    await page.mouse.move(handle.x + 9, handle.y + 9 + 230 - size.height, { steps: 8 });
    await page.mouse.up();
    assert.ok((await floating.boundingBox()).y + 230 < 450, 'the short window stays above the page midpoint');

    const title = floating.locator('.message-window-title');
    await title.press('Enter');
    const longBody = Array.from({ length: 40 }, (_, i) =>
      `Registration details ${i + 1}. The sign-in desk is beside the workshop entrance.`).join('\n\n');
    const reply = await send({ operation_id: topic + '-reply', sender: agent, join: true, reply_to: root,
      addressees: [actor], reply_without_quote: 'This is a reply to the whole workshop plan.', body: longBody });
    const replyCard = floating.locator(`[data-floating-entry][data-id="${reply}"]`);
    await floating.locator('.message-window-new').filter({ hasText: /↩ 1/ }).waitFor();
    assert.equal(await replyCard.isVisible(), false);
    assert.ok(!sightings.some(seen => seen?.[reply]), 'folded replies remain unread');
    await title.press('Enter');
    await replyCard.waitFor();
    const box = await viewport.boundingBox(), card = await replyCard.boundingBox();
    assert.ok(card.height > box.height * 2, 'the entire short viewport cannot show half this reply');
    assert.ok(card.y > box.y + box.height, 'the reply starts below the visible window body');

    const cover = coverId && await openWindow(coverId);
    if (cover) {
      const position = await floating.boundingBox();
      const middle = box.y + box.height / 2;
      await drag(cover, position.x + 46, scenario === 'covered-folded' ? middle - 14 : position.y);
      if (scenario === 'covered-folded') await cover.locator('.message-window-title').press('Enter');
      const overlapping = await cover.boundingBox();
      assert.ok(overlapping.x < box.x + box.width / 2 && overlapping.y <= middle && middle < overlapping.y + overlapping.height,
        'the second window covers the first window’s body midpoint');
    }
    const acknowledged = () => page.waitForResponse(response => {
      const command = sighting(response.request());
      return command?.kind === 'topic.read_through' && command.args.seen_revisions?.[reply] === 1;
    });
    let reading = cover ? null : acknowledged();
    if (scenario === 'covered-dragging') {
      const handle = cover.locator('.message-window-header .message-time');
      await handle.hover();
      const header = await handle.boundingBox();
      const y = header.y + header.height / 2;
      await page.mouse.move(header.x + header.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(header.x + header.width / 2 + 8, y, { steps: 4 });
      assert.equal(await cover.evaluate(panel => getComputedStyle(panel).opacity), '0.85');
      await viewport.evaluate(body => { body.scrollTop = body.scrollHeight; });
    } else {
      await page.mouse.move(box.x + 15, box.y + box.height / 2);
      await page.mouse.wheel(0, Math.round(card.y - box.y + box.height));
    }
    if (cover) {
      await page.waitForFunction(id => document.querySelector(`[data-window-message="${id}"] .message-window-body`).scrollTop > 0, root);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.ok(!sightings.some(seen => seen?.[reply]), 'the covered reply remains unread while its body scrolls');
      if (scenario === 'covered-dragging') await page.mouse.up();
      reading = acknowledged();
      await cover.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
    }
    const receipt = await (await reading).json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    assert.equal(receipt.result.seen_revisions[reply], 1);
    assert.ok(receipt.result.acknowledged > 0, 'scrolling the local viewport cleared the actual delivery');
  }
  assert.deepEqual(failures, []);
  console.log(scenario + ' passed');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
