import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output && process.env.AIM_CHROME && process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), crossings: [], errors: [] };
let browser;

try {
  const { origin, agent } = await control({ method: 'ready' });
  const topic = 'cover-scroll-912';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station register' }] });
  const committed = async request => {
    const receipt = await control(request);
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  };
  const post = (operation, body, extra = {}) => committed({
    method: 'agent_message', operation_id: operation, topic_id: topic,
    source: 'topic', join: true, body, sender: agent, read: true, ...extra,
  });
  const { message_id: root } = await post('912-root', 'Review the station register.', {
    divergence_reason: 'Independent tall-cover scroll fixture.',
  });
  const { message_id: reply } = await post('912-reply', 'The cover has the register.', {
    reply_to: root, reply_without_quote: 'Answer the whole fixture request.',
  });
  const stands = ['[Station index](https://example.org/)', '## Register entries', ...Array.from({ length: 60 }, (_, index) =>
    `Entry ${index + 1}. Compare the evening count with the signed register before returning the books to the station.`)].join('\n\n');
  await committed({ method: 'stack_act', kind: 'stack.birth', operation_id: '912-birth',
    sender: agent, message_id: root, args: { reply_id: reply, nature: 'Fix', done_when: 'Check the register.', stands } });
  await committed({ method: 'stack_act', kind: 'stack.cover', operation_id: '912-cover',
    sender: agent, message_id: root, args: { stands } });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const view = async (phone = false) => {
    const context = await browser.newContext({ viewport: { width: phone ? 390 : 1280, height: phone ? 780 : 860 },
      hasTouch: phone, isMobile: phone, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const cover = page.locator(`#messages .reply-stack[data-stack="${root}"] > .dossier-cover`);
    await cover.getByText('Register entries', { exact: true }).waitFor();
    report[phone ? 'phoneCover' : 'desktopCover'] = await cover.evaluate(box => ({
      height: box.scrollHeight, clip: box.clientHeight,
    }));
    // Leave physical space before and after the measured card even if the
    // fixture feed puts this dossier first or last.
    await page.addStyleTag({ content: '#messages { padding-block: 100vh 130vh }' });
    const sample = () => cover.evaluate(box => ({
      page: window.scrollY, inner: box.scrollTop, max: box.scrollHeight - box.clientHeight,
      height: box.scrollHeight, overflow: getComputedStyle(box).overflowY,
    }));
    const position = offset => cover.evaluate((box, y) => {
      window.scrollTo({ top: box.getBoundingClientRect().top + window.scrollY - y, behavior: 'instant' });
    }, offset);
    const idle = () => page.waitForTimeout(620);
    await position(360);
    await idle();
    const rect = await cover.boundingBox();
    return { context, page, cover, sample, position, idle, x: Math.round(rect.x + rect.width - 36) };
  };

  const desktop = await view();
  const { context, page, cover, sample, position, idle, x } = desktop;
  await page.mouse.move(x, 320);
  const wheelSession = await context.newCDPSession(page);
  const timestamp = (await page.evaluate(() => performance.timeOrigin + performance.now())) / 1000;
  const y = 320;
  for (let step = 0; step < 32; step++) {
    const hitCover = await cover.evaluate((box, point) =>
      box.contains(document.elementFromPoint(point.x, point.y)), { x, y });
    const before = await sample();
    await wheelSession.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x, y, deltaX: 0, deltaY: 36, timestamp: timestamp + step * .016,
    });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    const after = await sample();
    report.crossings.push({ hitCover, page: after.page - before.page, inner: after.inner - before.inner });
  }
  assert.ok(report.crossings[0].hitCover === false && report.crossings.at(-1).hitCover === false &&
    report.crossings.some(step => step.hitCover), 'the wheel crosses all of the cover from above to below');
  assert.ok(report.crossings.every(step => step.page > 0 && step.inner === 0), JSON.stringify(report.crossings));
  await page.mouse.move(5, 280);
  await position(155);
  await idle();

  // A wheel freshly aimed at an unlit, clipped cover also belongs to the feed.
  await page.mouse.move(x, 295);
  const unlit = await sample();
  assert.ok(unlit.height >= 3000, JSON.stringify(unlit));
  assert.equal(unlit.overflow, 'hidden', 'moving the pointer has not taken the wheel yet');
  await page.mouse.wheel(0, 60);
  await page.waitForFunction(y => window.scrollY > y, unlit.page);
  assert.equal((await sample()).inner, 0);
  await idle();
  const wheelInside = async delta => {
    const before = await sample();
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(({ before, root }) => {
      const box = document.querySelector(`#messages .reply-stack[data-stack="${root}"] > .dossier-cover`);
      return box.scrollTop !== before.inner || window.scrollY !== before.page;
    }, { before, root });
    return { before, after: await sample() };
  };
  const read = await wheelInside(160);
  assert.ok(read.after.inner > read.before.inner);
  assert.equal(read.after.page, read.before.page);
  report.read = read.after;
  await page.screenshot({ path: join(output, 'cover-reading.png'), animations: 'disabled' });

  await page.mouse.move(5, 280);
  assert.equal((await sample()).overflow, 'hidden');
  assert.equal((await sample()).inner, read.after.inner);
  await page.mouse.move(x, 295);
  await idle();
  assert.equal((await sample()).inner, read.after.inner);
  const limit = await sample();
  await cover.evaluate(box => { box.scrollTop = box.scrollHeight; });
  await idle();
  const lower = await wheelInside(120);
  assert.equal(lower.after.inner, limit.max);
  assert.ok(lower.after.page > lower.before.page);
  await cover.evaluate(box => { box.scrollTop = 0; });
  await idle();
  const upper = await wheelInside(-100);
  assert.equal(upper.after.inner, 0);
  assert.ok(upper.after.page < upper.before.page);
  report.edges = { down: lower.after.page - lower.before.page, up: upper.after.page - upper.before.page };

  await position(155);
  await page.mouse.move(5, 280);
  const section = cover.locator('details.cover-section').filter({ hasText: 'Register entries' });
  const summary = section.locator('summary');
  await summary.click();
  assert.equal(await section.evaluate(node => node.open), false);
  await cover.getByRole('link', { name: 'Station index' }).focus();
  await page.keyboard.press('Tab');
  assert.equal(await summary.evaluate(node => document.activeElement === node), true);
  await page.keyboard.press('Enter');
  assert.equal(await section.evaluate(node => node.open), true);
  assert.equal((await sample()).overflow, 'auto', 'keyboard opens the tall cover without moving focus');
  await page.screenshot({ path: join(output, 'cover-keyboard.png'), animations: 'disabled' });
  const popOut = cover.getByRole('button', { name: 'Pop out cover' });
  await popOut.press('Enter');
  const floating = page.locator(`.message-window[data-window-cover="${root}"] .dossier-cover`);
  await floating.waitFor();
  assert.equal(await floating.evaluate(box => getComputedStyle(box).overflowY), 'visible');
  assert.equal(await floating.evaluate(box => box.classList.contains('scroll-in-place')), false);
  await page.locator(`.message-window[data-window-cover="${root}"] .message-window-close`).click();
  await cover.waitFor();
  assert.equal((await sample()).overflow, 'hidden');
  await context.close();

  const phone = await view(true);
  await phone.position(130);
  const touch = await phone.context.newCDPSession(phone.page);
  const swipe = async () => {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: phone.x, y: 470 }] });
    for (let step = 1; step <= 8; step++) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: phone.x, y: 470 - step * 21 }],
      });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const beforeSwipe = await phone.sample();
  await swipe();
  await phone.page.waitForFunction(y => window.scrollY > y, beforeSwipe.page);
  const afterSwipe = await phone.sample();
  assert.equal(afterSwipe.inner, beforeSwipe.inner);
  assert.equal(afterSwipe.overflow, 'hidden');
  report.phoneFeedDelta = afterSwipe.page - beforeSwipe.page;
  await phone.idle();
  await phone.position(130);
  await phone.idle();
  await phone.page.touchscreen.tap(phone.x, 470);
  assert.equal((await phone.sample()).overflow, 'auto', 'a tap lights the cover');
  const beforeReading = await phone.sample();
  await swipe();
  assert.ok((await phone.sample()).inner > beforeReading.inner, 'swipe reads inside the lit cover');
  assert.equal((await phone.sample()).page, beforeReading.page);
  report.phoneInnerDelta = (await phone.sample()).inner - beforeReading.inner;
  assert.deepEqual(report.errors, []);
  await phone.context.close();
  console.log('PASS cover crossing, pointer rest, both scroll edges, focus, and native touch');
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'cover-scroll.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');
