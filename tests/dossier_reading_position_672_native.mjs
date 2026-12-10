import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only, gesture] = process.argv.slice(2);
const interruptingFold = gesture === 'key' || gesture === 'wheel';
const checkForYou = gesture === 'for-you';
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  if (output) await mkdir(output, { recursive: true });
  const results = [];
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const label = `${width}-${theme}`;
    if (only && only !== label) continue;
    if (checkForYou && width < 761) continue;
    const topic = `record-position-${label}`, phone = width === 390;
    const reduced = theme === 'dark';
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone,
      colorScheme: theme, reducedMotion: reduced || checkForYou ? 'reduce' : 'no-preference' });
    if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    const page = await context.newPage();
    page.setDefaultTimeout(checkForYou ? 18000 : 9000);
    const failures = [];
    page.on('pageerror', error => failures.push(error.message));
    const topics = [{ id: topic, title: 'Workshop record' }];
    const waitingTopic = topic + '-for-you';
    if (checkForYou) topics.push({ id: waitingTopic, title: 'Workshop review' });
    await control({ method: 'navigation_topics', topics });
    let serial = 0;
    const post = async (sender, body, { parent, read = false } = {}) => {
      const result = await control({ method: 'agent_message', topic_id: topic, operation_id: `${topic}-${++serial}`,
        sender, body, read, join: sender !== 'person', whole_topic: true, post_args: {
          ...(parent && { reply_to: parent, reply_without_quote: 'Workshop follow-up.' }),
          ...(sender !== 'person' && { intent: 'tell', addressees: [actor] }),
        } });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      return result.result.message_id;
    };
    const details = title => Array.from({ length: 16 }, (_, i) =>
      `${title} ${i + 1}. Confirm where the workshop team will set up the room and check supplies.`).join('\n\n');
    const extra = !phone && theme === 'light';
    const windowSource = extra ? await post('person', details('Notes in the other window')) : null;
    const root = await post('person', 'Plans for the workshop');
    const other = 'fixture-outside-agent';
    await post(agent, 'Initial room plan', { parent: root, read: true });
    await page.goto(`${origin}/?topic=${topic}`);
    await page.locator('body[data-ready=true]').waitFor();
    const forYou = checkForYou
      ? await page.evaluateHandle(async () => (await import('/for-you-window.mjs')).ForYouWindow)
      : null;
    const stack = page.locator(`.reply-stack[data-stack="${root}"]`);
    const card = id => stack.locator(`.message-card[data-id="${id}"]:not([data-window-reference])`);
    await stack.waitFor();
    let release;
    const waitForSeed = new Promise(resolve => { release = resolve; });
    await page.route('**/api/command', async route => {
      if (route.request().postDataJSON()?.kind === 'topic.read_through') await waitForSeed;
      await route.continue();
    });
    const earlier = [];
    for (let i = 1; i <= 3; i++) {
      const id = await post(agent, details(`Earlier plan ${i}`), { parent: root });
      await card(id).waitFor();
      earlier.push(id);
    }
    const survivor = await post(agent, details('Keep this room plan'), { parent: root });
    await card(survivor).waitFor();
    const tail = await post(other, details('Keep this supply plan'), { parent: root });
    await card(tail).waitFor();
    const seeded = [...earlier, survivor, tail];
    const receipts = seeded.map(id => page.waitForResponse(response => {
      const request = response.request();
      if (request.method() !== 'POST' || !request.url().endsWith('/api/command')) return false;
      const command = request.postDataJSON();
      return command.kind === 'topic.read_through' && command.args.seen_revisions?.[id] === 1;
    }));
    release();
    for (const [index, id] of seeded.entries()) {
      await card(id).scrollIntoViewIfNeeded();
      assert.equal((await (await receipts[index]).json()).status, 'committed');
      // Seed the actual reading state before triggering the Record fold.
      // The new-message offer requires a sustained view of this card.
      await page.waitForTimeout(1050);
    }
    await page.evaluate(() => window.scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' }));
    await page.locator('.new-below').waitFor({ state: 'hidden' });
    await card(survivor).evaluate(node => window.scrollBy({ top: node.getBoundingClientRect().top - 180, behavior: 'instant' }));
    const initial = await card(survivor).evaluate(node => ({
      top: node.getBoundingClientRect().top, height: node.getBoundingClientRect().height,
      distance: document.scrollingElement.scrollHeight - innerHeight - scrollY,
      overflowAnchor: getComputedStyle(document.documentElement).overflowAnchor,
    }));
    assert.equal(initial.overflowAnchor, 'none');
    assert.ok(initial.distance > 120, JSON.stringify(initial));
    await page.evaluate(({ id, top }) => {
      const samples = [];
      const sample = () => {
        const node = document.querySelector(`#messages [data-id="${id}"]`);
        const slot = document.querySelector('.record-fold-space');
        samples.push({ delta: node ? Math.abs(node.getBoundingClientRect().top - top) : null,
          slot: Boolean(slot), height: slot?.getBoundingClientRect().height ?? 0, y: scrollY, max: document.scrollingElement.scrollHeight - innerHeight });
        if (!window.stopRecordSampling) requestAnimationFrame(sample);
      };
      window.recordSamples = samples;
      requestAnimationFrame(sample);
    }, { id: survivor, top: initial.top });
    const one = await post(agent, details('First arrival'), { parent: root });
    await card(one).waitFor();
    await card(earlier.at(-1)).waitFor({ state: 'hidden' });
    const pill = page.locator('.new-below');
    await page.getByRole('button', { name: 'Read 1 new message below', exact: true }).waitFor();
    if (checkForYou) {
      await page.evaluate(() => { window.stopRecordSampling = true; });
      const text = 'Review the workshop before ordering supplies?';
      const ask = await control({ method: 'agent_message', topic_id: waitingTopic, sender: agent,
        operation_id: waitingTopic + '-ask', join: true, whole_topic: true, body: text,
        post_args: { intent: 'ask', addressees: [actor], divergence_reason: 'This is a separate workshop decision.',
          ask_wait: { root_id: null, cover_revision: 0,
          questions: [{ actor_id: actor, text, options: ['Review', 'Later'], default: 'Review', reason: null }] } } });
      assert.equal(ask.status, 'committed', JSON.stringify(ask));
      const view = await control({ method: 'agent_view', actor, name: 'for_you', args: { window: true } });
      assert.equal(view.count, 1);
      // Mount the production frame with the Core row while the feed's real jump is showing.
      const geometry = await page.evaluate(async ({ view, actor, ForYouWindow }) => {
        const layer = document.getElementById('message-windows');
        const jump = document.querySelector('.new-below');
        const docked = new ForYouWindow({ layer, read: async () => view, reader: actor,
          nameOf: name => name, colorOf: () => null, current: () => true,
          boundary: () => ({ right: innerWidth - 12, bottom: innerHeight - 12,
            observe: [], below: jump.getBoundingClientRect() }),
          dismissed: new Map(), notice: error => { throw error; }, changed: () => {} });
        await docked.load();
        docked.frame.state.folded = false;
        docked.frame.state.width = 784;
        docked.place();
        await new Promise(resolve => requestAnimationFrame(resolve));
        docked.place();
        const panel = docked.frame.panel.getBoundingClientRect().toJSON();
        const below = jump.getBoundingClientRect().toJSON();
        const target = document.elementFromPoint(below.x + below.width / 2, below.y + below.height / 2);
        return { panel, below, hit: target === jump, text: jump.textContent };
      }, { view, actor, ForYouWindow: forYou });
      const { panel, below, hit, text: label } = geometry;
      assert.equal(label, '↓ 1 new');
      assert.ok(panel.height > 100, JSON.stringify(geometry));
      assert.ok(panel.x < below.right && below.x < panel.right, JSON.stringify(geometry));
      assert.ok(panel.bottom <= below.y, JSON.stringify(geometry));
      assert.ok(hit, JSON.stringify(geometry));
      if (output) await page.screenshot({ path: join(output, `${width}-${theme}-for-you-new-below.png`) });
      await pill.click();
      await pill.waitFor({ state: 'hidden' });

      await control({ method: 'coordinator', operation_id: waitingTopic + '-coordinator', coordinator: agent });
      const conversation = await context.newPage();
      conversation.on('pageerror', error => failures.push(error.message));
      await conversation.goto(origin + '/?conversation=w1');
      await conversation.getByRole('heading', { name: 'Conversation', exact: true }).waitFor();
      await conversation.locator('.for-you-window').waitFor();
      assert.deepEqual(failures, []);
      results.push({ width, theme, gapAboveJump: below.y - panel.bottom, hit, seenInConversation: true });
      await context.close();
      continue;
    }
    if (!reduced) {
      // Normal runs keep observations even if the fold finished before Playwright reached this step.
      await page.waitForFunction(interrupt => interrupt ? !!document.querySelector('.record-fold-space') :
        window.recordSamples.some(sample => sample.slot), interruptingFold);
      if (output && extra && !gesture && await page.locator('.record-fold-space').count()) {
        await page.screenshot({ path: join(output, '1280-light-mid-fold.png') });
      }
      if (gesture === 'key') await page.keyboard.press('Shift');
      if (gesture === 'wheel') await page.evaluate(() => document.dispatchEvent(new WheelEvent('wheel')));
    }
    await page.waitForFunction(() => !document.querySelector('.record-fold-space'));
    const samples = await page.evaluate(() => {
      window.stopRecordSampling = true;
      return window.recordSamples;
    });
    const active = samples.filter(sample => sample.slot);
    if (output) await writeFile(join(output, `${label}-frames.json`), JSON.stringify({initial,samples}, null, 2));
    assert.ok(samples.every(sample => sample.delta !== null && sample.delta <= 1),
      `${label}: anchor moved ${Math.max(...samples.map(sample => sample.delta))} px beginning at ${initial.top}`);
    if (interruptingFold) {
      assert.ok(active.length > 0 && active.at(-1).height > 0, 'the gesture finished an active fold in place');
      results.push({ width, theme, gesture, animationFrames: active.length,
        maxAnchorMovement: Math.max(...samples.map(sample => sample.delta)) });
      await context.close();
      continue;
    }
    if (reduced) assert.equal(active.length, 0);
    else assert.ok(active.length > 2 && active[0].height > active.at(-1).height, `${label}: the temporary space collapses`);

    const two = await post(other, details('Second arrival'), { parent: root });
    await card(two).waitFor();
    await page.getByRole('button', { name: 'Read 2 new messages below', exact: true }).waitFor();
    assert.equal(await pill.textContent(), '↓ 2 new');
    assert.equal(await pill.evaluate(node => node.getBoundingClientRect().height >= (matchMedia('(pointer:coarse)').matches ? 44 : 36)), true);
    if (output) await page.screenshot({ path: join(output, `${label}-catch-up.png`) });
    const pressJump = () => phone ? pill.tap() : pill.click();
    const jumpedTo = id => page.waitForFunction(id => {
      const card = document.querySelector(`#messages .message-card[data-id="${id}"]`);
      const edge = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      return card?.contains(document.activeElement) && Math.abs(card.getBoundingClientRect().top - edge - 12) <= 2;
    }, id);
    await pressJump();
    await jumpedTo(one);
    await page.waitForFunction(() => document.querySelector('.new-below')?.textContent.endsWith('1 new'));
    await pressJump();
    await jumpedTo(two);
    await pill.waitFor({ state: 'hidden' });
    const followTall = phone && theme === 'light';
    const interruptingFollow = gesture === 'interrupt-follow';
    if (interruptingFollow) await page.evaluate(() => {
      const frame = window.requestAnimationFrame;
      window.requestAnimationFrame = callback => {
        if (callback.name !== 'follow') return frame.call(window, callback);
        window.requestAnimationFrame = frame;
        window.resumeRecordFollow = () => frame.call(window, callback);
        return 0;
      };
    });
    // A Record repaint can change the scroll range just after catch-up.
    // Start the next arrival with the reader 78px from the settled end.
    const near = await page.evaluate(() => new Promise((resolve, reject) => {
      const deadline = performance.now() + 2500;
      const target = 78;
      let lastHeight = 0, quiet = 0;
      const position = now => {
        const height = document.scrollingElement.scrollHeight;
        const distance = height - innerHeight - scrollY;
        if (Math.abs(distance - target) > 1 || height !== lastHeight) {
          window.scrollTo({ top: height - innerHeight - target, behavior: 'instant' });
          quiet = 0;
        } else quiet++;
        lastHeight = height;
        if (quiet === 5) resolve(distance);
        else if (now > deadline) reject(new Error('The viewport did not settle near the feed end.'));
        else requestAnimationFrame(position);
      };
      requestAnimationFrame(position);
    }));
    assert.ok(Math.abs(near - 78) <= 1);

    const three = await post(agent, details('Followed arrival'), { parent: root });
    await card(three).waitFor();
    if (interruptingFollow) {
      await page.waitForFunction(() => typeof window.resumeRecordFollow === 'function');
      const start = await page.evaluate(() => ({ y: scrollY,
        x: document.querySelector('#messages').getBoundingClientRect().left + 2 }));
      await page.mouse.move(start.x, 450);
      await page.mouse.wheel(0, -350);
      await page.waitForFunction(y => scrollY <= y - 150, start.y);
      const geometry = await card(three).evaluate(node => ({ bottom: node.getBoundingClientRect().bottom, viewport: innerHeight }));
      assert.ok(geometry.bottom > geometry.viewport, 'the wheel leaves the arriving card below the viewport');
      await page.evaluate(() => window.resumeRecordFollow());
      await page.getByRole('button', { name: 'Read 1 new message below', exact: true }).waitFor();
      assert.deepEqual(failures, []);
      if (output) await page.screenshot({ path: join(output, `${label}-interrupted-follow.png`) });
      results.push({ width, theme, followedFrom: near, gesture: 'wheel up', remainingCount: 1 });
      await context.close();
      continue;
    }
    try {
      await card(three).evaluate((node, expectTall) => new Promise((resolve, reject) => {
        const by = performance.now() + 2500;
        const first = scrollY;
        let landed;
        const check = now => {
          const last = scrollY, box = node.getBoundingClientRect();
          const top = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
          const visible = box.top >= top - 1 && (!expectTall || box.height >= innerHeight * 1.5) &&
            (box.height > innerHeight - top ? box.top <= top + 13 : box.bottom <= innerHeight + 1);
          if (visible) landed ??= now;
          else landed = undefined;
          if (landed !== undefined && now - landed >= 180) resolve();
          else if (performance.now() > by) reject(new Error(JSON.stringify({ top: box.top, bottom: box.bottom, height: box.height, first, last,
            distance: document.scrollingElement.scrollHeight - innerHeight - scrollY })));
          else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }), followTall);
    } catch (error) {
      throw new Error(`${label}: the arrival within 120 pixels should scroll into view`, { cause: error });
    }
    assert.equal(await pill.isVisible(), false);
    if (followTall) {
      if (output) await page.screenshot({ path: join(output, '390-light-tall-arrival.png') });
    }
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const four = await post(other, details('Manual catch-up'), { parent: root });
    await card(four).waitFor();
    await page.getByRole('button', { name: 'Read 1 new message below', exact: true }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.record-fold-space'));
    // At the end a tall, still-unseen start is above the viewport.
    await page.evaluate(() => window.scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' }));
    await page.getByRole('button', { name: 'Read 1 new message above', exact: true }).waitFor();
    const reading = await card(four).evaluate(node => {
      window.scrollBy({ top: node.getBoundingClientRect().top - 180, behavior: 'instant' });
      return { y: scrollY, top: node.getBoundingClientRect().top,
        distance: document.scrollingElement.scrollHeight - innerHeight - scrollY };
    });
    assert.ok(reading.distance > 1, 'the card is reached away from the document end');
    await pill.waitFor({ state: 'hidden' });
    const settled = await card(four).evaluate(node => ({ y: scrollY, top: node.getBoundingClientRect().top }));
    assert.ok(Math.abs(settled.y - reading.y) <= 1 && Math.abs(settled.top - reading.top) <= 1,
      JSON.stringify({ reading, settled }));
    if (extra) {
      const source = page.locator(`#messages .message-card[data-id="${windowSource}"]`);
      await source.hover();
      await page.getByRole('toolbar', { name: 'This message' }).getByRole('button', { name: 'Pop out message' }).click();
      const panel = page.locator(`.message-window[data-window-message="${windowSource}"]`);
      await panel.waitFor();
      const drag = async (target, x, y) => {
        const handle = await target.boundingBox();
        await page.mouse.move(handle.x + 54, handle.y + handle.height / 2);
        await page.mouse.down();
        await page.mouse.move(x + 54, y + handle.height / 2, { steps: 8 });
        await page.mouse.up();
      };
      const header = panel.locator('.message-window-header');
      const nearBottom = () => page.evaluate(() => window.scrollTo({
        top: document.scrollingElement.scrollHeight - innerHeight - 78, behavior: 'instant',
      }));
      await drag(header, 8, 18);
      await nearBottom();
      const beside = await post(agent, 'Follow while the workshop notes are open beside the feed.', { parent: root });
      await card(beside).waitFor();
      await page.waitForFunction(id => {
        const box = document.querySelector(`#messages .message-card[data-id="${id}"]`).getBoundingClientRect();
        return box.top >= 0 && box.bottom <= innerHeight + 1;
      }, beside);
      assert.equal(await pill.isVisible(), false);
      if (output) await page.screenshot({ path: join(output, '1280-light-window-beside.png') });

      const center = await card(beside).evaluate(node => { const box = node.getBoundingClientRect(); return box.left + box.width / 2; });
      await drag(header, center - 130, 10);
      const panelBox = await panel.boundingBox();
      const grip = await panel.locator('.message-window-resize').boundingBox();
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
      await page.mouse.down();
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 + 870 - panelBox.height, { steps: 8 });
      await page.mouse.up();
      const blocking = await panel.boundingBox();
      assert.ok(blocking.x < center && center < blocking.x + blocking.width && blocking.height > 750);
      await nearBottom();
      const sightings = [];
      page.on('request', request => {
        if (request.method() !== 'POST' || !request.url().endsWith('/api/command')) return;
        const command = request.postDataJSON();
        if (command.kind === 'topic.read_through') sightings.push(command.args.seen_revisions);
      });
      const covered = await post(other, 'This arrival would land behind the pop-out.', { parent: root });
      await card(covered).waitFor();
      await page.getByRole('button', { name: /^Read 1 new message (below|above)$/ }).waitFor();
      assert.ok(await pill.evaluate(node => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      }), 'the catch-up button is reachable above the overlapping window');
      assert.ok(!sightings.some(seen => seen?.[covered]), 'the window prevents a reading receipt behind it');
      if (output) await page.screenshot({ path: join(output, '1280-light-window-covered.png') });
      await panel.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
    }
    assert.deepEqual(failures, []);
    const result = { width, theme, reduced, samples: samples.length, animationFrames: active.length,
      maxAnchorMovement: Math.max(...samples.map(sample => sample.delta)), count: 2, clearedBy: ['press', 'scroll'],
      followedFrom: 78, ...(followTall && { tallCardTop: 'in view' }) };
    results.push(result);
    console.log(JSON.stringify(result));
    await context.close();
  }
  if (output) await writeFile(join(output, 'summary.json'), JSON.stringify(results, null, 2) + '\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
