import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(['chromium', 'webkit'].includes(engine));
assert.ok(output && process.env.AIM_PLAYWRIGHT_CORE);
if (engine === 'chromium') assert.ok(process.env.AIM_CHROME);
await mkdir(output, { recursive: true });
const { [engine]: browserType } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), crossings: [], errors: [] };
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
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
  const { cover_revision: coverRevision } = await committed({ method: 'stack_act', kind: 'stack.cover', operation_id: '912-cover',
    sender: agent, message_id: root, args: { stands } });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const view = async (width = 1280, touch = false) => {
    const height = width === 1024 ? 768 : touch ? 780 : 860;
    const context = await browser.newContext({ viewport: { width, height },
      hasTouch: touch, isMobile: touch, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    const cover = page.locator(`#messages .reply-stack[data-stack="${root}"] > .dossier-cover`);
    await cover.getByText('Register entries', { exact: true }).waitFor();
    report[touch ? 'touchCover' : 'desktopCover'] = await cover.evaluate(box => ({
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
  const wheelSession = engine === 'chromium' ? await context.newCDPSession(page) : null;
  const timestamp = (await page.evaluate(() => performance.timeOrigin + performance.now())) / 1000;
  const y = 320;
  for (let step = 0; step < 32; step++) {
    const hitCover = await cover.evaluate((box, point) =>
      box.contains(document.elementFromPoint(point.x, point.y)), { x, y });
    const before = await sample();
    if (wheelSession) {
      await wheelSession.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel', x, y, deltaX: 0, deltaY: 36, timestamp: timestamp + step * .016,
      });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    } else {
      await page.mouse.wheel(0, 36);
      await page.waitForFunction(y => window.scrollY > y, before.page);
    }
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
  // WebKit can send a final pointerover after the outer scroll settles.
  await page.waitForFunction(box => getComputedStyle(box).overflowY === 'auto', await cover.elementHandle(), { timeout: 2000 });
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

  // Leave the card partway through and wheel as soon as the pointer returns.
  // A pause here would hide the lock by letting the ordinary rest timer fire.
  const reenter = async (offset, delta) => {
    await cover.evaluate((box, top) => { box.scrollTop = top; }, offset);
    await page.mouse.move(5, 280);
    const outside = await sample();
    assert.equal(outside.overflow, 'hidden');
    assert.equal(outside.inner, offset);
    await page.mouse.move(x, 295);
    const turn = await wheelInside(delta);
    assert.equal(turn.before.inner, offset);
    return turn;
  };
  // A partially read cover passing under a stationary pointer must still
  // let the page move. Bring it under the pointer without moving the mouse.
  await page.mouse.move(5, 280);
  await position(360);
  await page.mouse.move(x, 320);
  await wheelInside(100);
  assert.equal(await cover.evaluate((box, x) => box.contains(document.elementFromPoint(x, 320)), x), true);
  const crossing = await wheelInside(100);
  assert.equal(crossing.before.overflow, 'hidden');
  assert.equal(crossing.after.inner, read.after.inner);
  assert.ok(crossing.after.page > crossing.before.page);
  report.partialCrossing = crossing;

  const down = await reenter(300, 120);
  const up = await reenter(300, -300);
  report.resume = { down, up };
  assert.ok(down.after.inner > 300, 'first downward wheel resumes the cover');
  assert.equal(down.after.page, down.before.page);
  assert.equal(up.after.inner, 0, 'first upward wheel reaches the top of the cover');
  assert.equal(up.after.page, up.before.page);
  const upper = await wheelInside(-100);
  assert.equal(upper.after.inner, 0);
  assert.ok(upper.after.page < upper.before.page);
  const lower = await reenter(read.after.max, 120);
  assert.equal(lower.before.overflow, 'auto');
  assert.equal(lower.after.inner, read.after.max);
  assert.ok(lower.after.page > lower.before.page);
  await cover.evaluate(box => { box.scrollTop = 0; });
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

  const question = ['Which register should the next shift keep?', ...Array.from({ length: 8 }, () =>
    'Check the signed copy against the station index before putting the register on the handoff shelf.')].join('\n\n');
  const options = ['Keep the signed copy', 'Replace the register', 'Wait for the next count'];
  await committed({ method: 'agent_message', source: 'topic', sender: agent, whole_topic: true,
    operation_id: '983-ask', topic_id: topic, body: question, post_args: {
      reply_to: root, reply_without_quote: 'The question is about the whole register.',
      addressees: [actor], intent: 'ask', go_ahead: false, ask_wait: {
        root_id: root, cover_revision: coverRevision,
        questions: [{ actor_id: actor, text: question, options, default: options[0], reason: null }],
      },
    } });
  report.touchViews = [];
  // The touch fixture sends native swipes through Chromium's CDP session.
  for (const width of engine === 'chromium' ? [390, 375, 320, 1024] : []) {
    const phone = await view(width, true);
    await phone.position(130);
    const field = phone.cover.locator('.cover-ask-field:enabled');
    const touch = await phone.context.newCDPSession(phone.page);
    const swipe = async (x, dy = 280) => {
      const y = dy > 0 ? 605 : 270;
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let step = 1; step <= 10; step++) {
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x, y: Math.round(y - step * dy / 10) }],
        });
        await phone.page.waitForTimeout(18);
      }
      await phone.page.waitForTimeout(120);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const start = await phone.sample();
    assert.equal(await phone.page.evaluate(() => matchMedia('(pointer:coarse)').matches), true);
    assert.equal(start.overflow, 'visible');
    assert.ok(start.height > 780);
    const askInView = async () => field.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return rect.top > 160 && rect.bottom < innerHeight && node.contains(document.elementFromPoint(
        rect.left + rect.width / 2, rect.top + rect.height / 2));
    });
    assert.equal(await askInView(), false);
    for (let step = 0; step < 40 && !(await askInView()); step++) {
      const previous = (await phone.sample()).page;
      const top = await field.evaluate(node => node.getBoundingClientRect().top);
      const distance = Math.min(280, Math.max(75, Math.abs(top - 420)));
      await swipe(phone.x, top < 420 ? -distance : distance);
      assert.notEqual((await phone.sample()).page, previous, `swipe moves the feed at ${width}px with the field at y=${top}`);
    }
    assert.ok(await askInView(), `the Ask field can be reached at ${width}px by swiping`);
    const reached = await phone.sample();
    assert.equal(reached.inner, 0);
    await phone.page.screenshot({ path: join(output, `ask-reached-${width}.png`), animations: 'disabled' });
    const fieldBox = await field.boundingBox();
    await phone.page.touchscreen.tap(fieldBox.x + fieldBox.width / 2, fieldBox.y + fieldBox.height / 2);
    await phone.page.keyboard.type('Please check the signed copy.');
    assert.equal(await field.inputValue(), 'Please check the signed copy.');
    await field.blur();
    const coverBox = await phone.cover.boundingBox();
    const beside = Math.min(width - 5, Math.ceil(coverBox.x + coverBox.width + 5));
    assert.equal(await phone.cover.evaluate((box, x) => box.contains(document.elementFromPoint(x, 605)), beside), false);
    const previous = (await phone.sample()).page;
    await swipe(beside);
    await phone.page.waitForFunction(y => window.scrollY > y, previous);
    report.touchViews.push({ width, feedDelta: reached.page - start.page, inner: reached.inner });
    await phone.context.close();
  }
  assert.deepEqual(report.errors, []);
  console.log('PASS', engine, 'cover crossing, pointer rest, immediate re-entry, both edges and focus,', report.touchViews.length, 'touch views');
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'cover-scroll.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');
