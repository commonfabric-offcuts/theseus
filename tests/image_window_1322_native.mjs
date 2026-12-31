import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { crc32 } from 'node:zlib';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = [], faults = [];
let browser, page;

// Render the same schedule at two resolutions. The mock has a 144 dpi
// pHYs chunk and the preview has no density information.
async function schedule(width, height, name, retina) {
  const art = await browser.newPage({ viewport: { width, height } });
  await art.setContent(`<body style="margin:6vw;background:#fcf7ea;color:#182b49;font:3.2vw/1.4 system-ui">
    <strong style="color:#bd4623;font-size:2vw;letter-spacing:.12em">SOUTH SOUND &nbsp; / &nbsp; ROUTE 04</strong>
    <h1 style="margin:.2em 0 .6em;letter-spacing:-.05em">Morning ferry schedule</h1>
    <table style="width:100%;font:inherit;line-height:2;text-align:left;font-variant-numeric:tabular-nums">
      <tr style="background:#182b49;color:white"><th>Harbor</th><th>Oak Point</th><th>Bay Pier</th></tr>
      <tr><td>07:10</td><td>07:30</td><td>07:45</td></tr>
      <tr style="background:#f2e5c5"><td>08:10</td><td>08:30</td><td>08:45</td></tr>
      <tr><td>09:10</td><td>09:30</td><td>09:45</td></tr>
    </table><hr><small>Boarding closes five minutes before departure.</small>`);
  const png = await art.screenshot();
  await art.close();
  const chunks = [png.subarray(0, 33)];
  if (retina) {
    const density = Buffer.from('000000097048597300001625000016250100000000', 'hex');
    density.writeUInt32BE(crc32(density.subarray(4, 17)), 17);
    chunks.push(density);
  }
  for (let at = 33; at < png.length;) {
    const next = at + 12 + png.readUInt32BE(at);
    if (png.toString('ascii', at + 4, at + 8) !== 'pHYs') chunks.push(png.subarray(at, next));
    at = next;
  }
  const image = resolve(out, name);
  await writeFile(image, Buffer.concat(chunks));
  return { name, image };
}

const near = (actual, expected, delta = 1) =>
  assert.ok(Math.abs(actual - expected) < delta, actual + ' should be close to ' + expected);
async function drag(target, dx, dy) {
  const box = await target.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}
async function capture(name) {
  await page.mouse.move(3, 3);
  await page.screenshot({ path: resolve(out, name + '.png') });
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const longName = 'Morning ferry schedule — '.padEnd(296, 'x') + '.png';
  // Browser contexts share the fixture's read and reply state. Start both
  // looks with their own topic so the reader’s map is still a fresh card.
  async function pictures(look) {
    const topic = 'image-window-1322-' + look, picture = '1322-picture-' + look;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Ferry timetable ' + look }] });
    const message = await control({ method: 'agent_message', sender: agent, operation_id: picture,
      topic_id: topic, source: 'topic', join: true, member: true, divergence_reason: 'Image sizing fixture.',
      addressees: [actor], intent: 'tell', body: 'A mockup and a preview for the morning sailings.',
      attachments: [{ ...await schedule(2160, 1500, 'Schedule.png', true), name: longName }, await schedule(1440, 720, 'Preview.png', false),
        { name: 'Half.png', png: [1276, 638] }] });
    assert.equal(message.status, 'committed');
    const source = message.result.message_id;
    const human = await control({ method: 'agent_message', sender: 'person', operation_id: '1381-human-' + look,
      topic_id: topic, source: 'topic', body: 'My own map.', attachments: [{ name: 'Map.png', png: [640, 480] }] });
    assert.equal(human.status, 'committed', JSON.stringify(human));
    return { look, topic, picture, source, human };
  }
  const black = await pictures('black');
  for (const { look, topic, picture, source, human } of [black, await pictures('paper')]) {
    const context = await browser.newContext({ viewport: { width: 1512, height: 900 }, reducedMotion: 'reduce' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    page = await context.newPage();
    page.setDefaultTimeout(7000);
    page.on('pageerror', error => faults.push(error.message));
    let reads = 0, lastActivity = 0;
    // A rendered Ask can still have live feed reads in flight. Reloading at
    // that point cancels them in WebKit. Keep all page errors fatal and wait
    // for the fixture's short requests to drain, excluding its live stream.
    const pending = new Set();
    page.on('request', request => {
      if (request.url().endsWith('/api/media/read')) reads++;
      if (request.method() === 'POST') pending.add(request);
    });
    const finished = request => { if (pending.delete(request)) lastActivity = Date.now(); };
    page.on('requestfinished', finished);
    page.on('requestfailed', finished);
    const reload = async () => {
      const deadline = Date.now() + 7000;
      while (pending.size || Date.now() - lastActivity < 500) {
        assert.ok(Date.now() < deadline, 'fixture requests did not settle before reload');
        await delay(50);
      }
      await page.reload();
    };
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    const thumbs = page.locator('.message-card[data-id="' + source + '"] .card-image img');
    const panel = page.locator('.image-window');
    const body = panel.locator('.floating-window-body'), image = body.locator('img');
    const button = name => panel.getByRole('button', { name, exact: true });
    const fit = button('Fit'), screen = button('Screen size');
    const check = async (percent, selected) => {
      assert.equal(await panel.locator('.image-window-percent').textContent(), percent);
      for (const control of [fit, screen]) {
        assert.equal(await control.getAttribute('aria-pressed'), String(selected === control));
        const fill = await control.evaluate(el => getComputedStyle(el).backgroundColor);
        assert.equal(fill === 'rgb(232, 237, 237)', selected === control);
      }
    };
    await thumbs.first().click();
    await image.waitFor();
    assert.equal(await panel.locator('footer').getByText('2160 × 1500 · 2×').count(), 1);
    assert.deepEqual(await panel.locator('footer .image-window-sizes > button').evaluateAll(buttons =>
      buttons.map(button => getComputedStyle(button).borderInlineStartWidth)),
    ['1px', '0px'], 'Fit and Screen size share a single divider');
    await check('59%', fit);
    assert.deepEqual(await panel.locator('header .floating-window-action').evaluateAll(items =>
      items.map(el => el.getAttribute('aria-label'))),
    ['Star picture', 'Ask for update', 'Copy image', 'Full height', 'More image actions', 'Close window']);
    const original = await panel.boundingBox();
    const restored = async (expected = original) => {
      const box = await panel.boundingBox();
      for (const key of Object.keys(box)) near(box[key], expected[key]);
      assert.equal(await button('Full height').getAttribute('aria-pressed'), 'false');
    };
    await capture(look + '-fit');
    await button('Full height').click();
    const full = await panel.boundingBox();
    near(full.y, 8);
    near(full.height, 884);
    near(full.width, 1496);
    near(full.x, 8);
    assert.equal(await button('Back to its size').getAttribute('aria-pressed'), 'true');
    assert.equal(await button('Back to its size').textContent(), '⤡');
    await check('107%', fit);
    await capture(look + '-full');
    await screen.click();
    await check('100%', screen);
    near((await image.boundingBox()).width, 1080);
    near((await image.boundingBox()).height, 750);
    await capture(look + '-full-screen');
    await button('Back to its size').click();
    await restored();
    await check('100%', screen);
    await capture(look + '-screen');
    await button('Full height').click();
    await reload();
    await image.waitFor();
    near((await panel.boundingBox()).height, 884);
    await button('Back to its size').click();
    await restored();
    await check('59%', fit);
    const before = reads;
    for (const [name, key, steps, limit] of [['Zoom in', '=', 6, '400%'], ['Zoom out', '-', 3, '25%']]) {
      await button(name).focus();
      for (let i = 0; i < steps; i++) await page.keyboard.press(key);
      await check(limit, null);
      assert.ok(await button(name).isDisabled());
      await page.keyboard.press('0');
      await check('59%', fit);
    }
    await button('Zoom in').click();
    await check('67%', null);
    await button('Zoom in').click();
    await check('100%', screen);
    await button('Zoom out').click();
    await check('67%', null);
    await body.click();
    for (const [key, percent, active] of [['0', '59%', fit], ['1', '100%', screen],
      ['=', '150%'], ['+', '200%'], ['-', '150%']]) {
      await page.keyboard.press(key);
      await check(percent, active);
    }
    const stage = await body.boundingBox();
    const start = await image.boundingBox();
    near(start.x + start.width / 2, stage.x + stage.width / 2);
    near(start.y + start.height / 2, stage.y + stage.height / 2);
    const x = Math.round(stage.x + 180), y = Math.round(stage.y + 120);
    await page.mouse.move(x, y);
    await page.mouse.wheel(75, 95);
    await page.waitForFunction(left => document.querySelector('.image-window img').getBoundingClientRect().x < left, start.x);
    const panned = await image.boundingBox();
    near(panned.x, start.x - 75);
    near(panned.y, start.y - 95);
    assert.equal(await body.evaluate(node => getComputedStyle(node).cursor), 'grab');
    await body.evaluate(node => {
      node.addEventListener('wheel', event => {
        window.imagePinch = [event.isTrusted, event.ctrlKey, event.defaultPrevented];
      }, { once: true });
    });
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -25);
    await page.keyboard.up('Control');
    await page.waitForFunction(() => window.imagePinch);
    assert.deepEqual(await page.evaluate(() => window.imagePinch), [true, true, true]);
    const zoomed = await image.boundingBox();
    assert.ok(zoomed.width > panned.width && zoomed.width < 2 * 1080);
    near((x - zoomed.x) * panned.width / zoomed.width, x - panned.x);
    near((y - zoomed.y) * panned.height / zoomed.height, y - panned.y);
    await drag(body, 55, 36);
    near((await image.boundingBox()).x, zoomed.x + 55, 2);
    await page.mouse.wheel(3000, 3000);
    await page.waitForFunction(right => document.querySelector('.image-window img').getBoundingClientRect().right <= right + 1,
      stage.x + stage.width);
    const clamped = await image.boundingBox();
    near(clamped.y + clamped.height, stage.y + stage.height, 2);
    await fit.click();
    await check('59%', fit);
    assert.equal(reads, before, 'changing zoom only uses the verified picture');
    await button('Full height').click();
    await drag(panel.locator('.floating-window-title'), 60, 0);
    assert.equal(await button('Full height').getAttribute('aria-pressed'), 'false');
    await button('Full height').click();
    await drag(panel.locator('.floating-window-grip'), -1320, -670);
    assert.equal(await button('Full height').getAttribute('aria-pressed'), 'false');
    near((await panel.boundingBox()).width, 288);
    assert.ok(await panel.locator('footer').evaluate(el => el.scrollWidth <= el.clientWidth &&
      el.querySelector('button:last-child').getBoundingClientRect().right <= el.getBoundingClientRect().right - 16));
    await screen.click();
    await check('100%', screen);
    await button('Close window').click();

    await thumbs.nth(1).click();
    await image.waitFor();
    assert.equal(await panel.locator('.image-window-dimensions').textContent(), '1440 × 720');
    const box = await body.boundingBox();
    await body.dblclick({ position: { x: box.width * .6, y: box.height * .6 } });
    await check('100%', screen);
    const preview = await image.boundingBox();
    near(preview.width, 1440);
    near(preview.height, 720);
    near(preview.x + preview.width * .6, box.x + box.width / 2, 4);
    await capture(look + '-preview');
    await body.dblclick();
    await check('44%', fit);
    await button('Full height').click();
    const wide = await panel.boundingBox();
    near(wide.x, 8);
    near(wide.width, 1496);
    near(wide.height, 884);
    await button('Close window').click();

    // A zoom step that selects Fit must continue to follow the window.
    await thumbs.nth(2).click();
    await image.waitFor();
    await check('50%', fit);
    await screen.click();
    await button('Zoom out').click();
    await button('Zoom out').click();
    await check('50%', fit);
    await button('Full height').click();
    await check('117%', fit);
    // Use the same verified schedule from a fresh window. Keep the clipboard
    // local to this isolated document and consume the promised PNG.
    await button('Close window').click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      window.copies = [];
      Object.defineProperty(navigator, 'clipboard', { value: {
        async write([item]) {
          const blob = await item.getType('image/png');
          window.copies.push([blob.type, blob.size]);
          document.body.dataset.pngCopies = window.copies.length;
        },
        async writeText(text) { window.copiedLink = text; },
      } });
    });
    await thumbs.first().click();
    await image.waitFor();
    const reopened = await panel.boundingBox();
    const header = panel.locator('header');
    assert.equal(await header.locator('.floating-window-name').textContent(), longName);
    assert.ok(await header.evaluate(el => el.scrollWidth <= el.clientWidth));
    const ask = button('Ask for update');
    await ask.waitFor();
    const menu = page.getByRole('menu', { name: 'Image', exact: true });
    const more = () => button('More image actions').click();
    const choose = async name => {
      await more();
      await menu.getByRole('menuitem', { name }).click();
    };
    await more();
    const icons = await menu.getByRole('menuitem').evaluateAll(rows =>
      rows.map(row => row.querySelector('[data-glyph]').dataset.glyph));
    // Both “Open message” and “Next picture” use the forward chevron.
    assert.deepEqual(icons, ['pin', 'refresh', 'copy', 'link', 'down', 'star', 'openpage', 'chevron',
      'back', 'chevron', 'full', 'layout', 'image', 'unfold', 'fold', 'up', 'close']);
    const rights = await menu.locator('.menu-keys').evaluateAll(nodes =>
      nodes.map(el => Math.round(el.getBoundingClientRect().right)));
    assert.equal(rights.length, 8);
    assert.equal(new Set(rights).size, 1);
    await capture(look + '-menu');
    await menu.getByRole('menuitem', { name: 'Screen size' }).click();
    await check('100%', screen);
    await choose('Fit');
    await check('59%', fit);
    await restored(reopened);
    await fit.click();
    near((await panel.boundingBox()).height, 884);
    await page.keyboard.press('0');
    near((await panel.boundingBox()).height, 884);
    await choose('Back to its size');
    await restored(reopened);
    await choose('Fit');
    near((await panel.boundingBox()).height, 884);
    await button('Back to its size').click();
    await choose('Zoom in');
    await check('67%', null);
    await choose('Zoom out');
    await check('50%', null);
    await fit.click();
    await button('Copy image').click();
    await page.locator('body[data-png-copies="1"]').waitFor();
    await choose('Copy image');
    await page.locator('body[data-png-copies="2"]').waitFor();
    const copies = await page.evaluate(() => window.copies);
    assert.equal(copies[0][0], 'image/png');
    assert.ok(copies[0][1] > 100);
    assert.deepEqual(copies[0], copies[1]);
    await choose('Copy link');
    assert.equal(new URL(await page.evaluate(() => window.copiedLink)).search,
      '?image=' + picture + '-media-0&message=' + source);
    const [download] = await Promise.all([page.waitForEvent('download'), choose('Download')]);
    assert.equal(await download.failure(), null);
    await capture(look + '-header');
    const posted = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'message.post');
    if (look === 'black') await ask.click();
    else await choose('Ask for update');
    const response = await posted;
    const request = response.request().postDataJSON(), receipt = await response.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    assert.equal(request.target.topic_id, topic);
    assert.equal(request.args.reply_to, source);
    assert.equal(request.args.intent, 'ask');
    assert.deepEqual(request.args.addressees, [agent]);
    assert.ok(request.args.body.includes(longName));
    await panel.waitFor({ state: 'detached' });
    const reply = page.locator('.message-card[data-id="' + receipt.result.message_id + '"]');
    await reply.waitFor();
    assert.ok((await reply.textContent()).includes('Please redraw'));
    await thumbs.first().click();
    const waiting = async () => {
      await header.locator('.item-waiting').waitFor();
      await more();
      assert.ok(await menu.getByRole('menuitem', { name: 'Waiting for an image update' }).isDisabled());
      await page.keyboard.press('Escape');
    };
    await waiting();
    await capture(look + '-before-reload');
    await reload();
    await waiting();
    await capture(look + '-waiting');
    const answer = await control({ method: 'agent_message', sender: agent, operation_id: '1381-answer-' + look,
      topic_id: topic, reply_to: receipt.result.message_id, reply_without_quote: 'Responding to the image request.',
      addressees: [actor], intent: 'tell', body: 'The schedule is up to date.' });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    await ask.waitFor();
    await choose('Close');
    await panel.waitFor({ state: 'detached' });
    await page.locator('.message-card[data-id="' + human.result.message_id + '"] .card-image img').first().click();
    await image.waitFor();
    assert.equal(await ask.count(), 0);
    await more();
    assert.equal(await menu.getByRole('menuitem', { name: 'Ask for update' }).count(), 0);
    await menu.getByRole('menuitem', { name: 'Close' }).click();
    report.push({ look, original, full, panned, zoomed, preview, wide });
    await context.close();
  }

  page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => faults.push(error.message));
  for (const [index, width, height] of [[0, 1080, 750], [1, 1440, 720]]) {
    await page.goto(origin + '/?image=' + black.picture + '-media-' + index + '&message=' + black.source);
    const phone = page.locator('#image-page');
    const image = phone.locator('img');
    await image.waitFor();
    const fit = await image.boundingBox();
    assert.ok(fit.width <= 390);
    for (let n = 0; n < 2; n++) {
      if (n === 0) await capture('phone-fit-' + index);
      await phone.getByRole('button', { name: 'Screen size' }).tap();
      const size = await image.boundingBox();
      near(size.width, width);
      near(size.height, height);
      if (n === 0) await capture('phone-' + index);
      await phone.getByRole('button', { name: 'Fit', exact: true }).tap();
      near((await image.boundingBox()).width, fit.width);
    }
    report.push({ phone: index, width, height });
  }
  assert.deepEqual(faults, []);
} catch (error) {
  report.push({ error: error.stack });
  await page?.screenshot({ path: resolve(out, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(resolve(out, 'report.json'), JSON.stringify({ engine, report, faults, fixtureExit, errors: errors() }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null }, errors());
}
