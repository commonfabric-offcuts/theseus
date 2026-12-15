import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = resolve(process.argv[2]);
const engine = process.env.AIM_ENGINE ?? 'chromium';
const preview = process.argv.includes('--preview');
const holdOnly = process.argv.includes('--held');
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
await mkdir(output, { recursive: true });

let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const art = await browser.newPage({ viewport: { width: 1758, height: 706 }, deviceScaleFactor: 1 });
  await art.setContent(`<body style="margin:0;padding:64px;background:#202228;color:#e7e8eb;font:36px/1.5 system-ui">
    <h1 style="margin-top:0">Ferry schedule for the holidays</h1>
    <p>The first boat leaves East Harbor at 7:10 AM every day except December 25, when there is no service.</p>
    <p>The ticket office is open from 8:00 AM to 5:00 PM, Monday to Friday. Bicycles travel free, and dogs are welcome on the upper deck.</p>
  </body>`);
  const sample = join(output, 'fixture-wide.png');
  await art.screenshot({ path: sample });
  await art.close();

  const topics = ['wide', 'image-only', 'three', 'tall', 'phone-shot', 'icon', 'agent', 'wide-three', 'eight'];
  const topicId = name => 'pictures-1204-' + name;
  await control({ method: 'navigation_topics', topics: [...topics, 'delayed'].map(name => ({ id: topicId(name), title: name })) });
  const post = async (name, attachments, sender = 'person', body = 'Pictures from the harbor.', topic = topicId(name)) => {
    const result = await control({ method: 'agent_message', operation_id: topicId(name) + '-post',
      topic_id: topic, source: 'topic', sender, body, attachments,
      ...(sender !== 'person' && { join: true, member: true, addressees: [actor], intent: 'tell' }),
      divergence_reason: 'Separate fixture message for picture layout.' });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  };
  const shape = (name, width, height) => ({ name: name + '.png', png: [width, height] });
  const pictures = [
    shape('wide photo', 1060, 900), shape('square photo', 900, 900), shape('portrait photo', 830, 900),
  ];
  const prepared = {
    wide: await post('wide', [{ name: 'schedule.png', image: sample }]),
    'image-only': await post('image-only', [{ name: 'schedule.png', image: sample }], 'person', ''),
    three: await post('three', pictures),
    tall: await post('tall', [shape('tall', 1000, 8000)]),
    'phone-shot': await post('phone-shot', [shape('phone screenshot', 390, 844)]),
    icon: await post('icon', [shape('icon', 64, 64)]),
    agent: await post('agent', pictures, agent),
    'wide-three': await post('wide-three', Array.from({ length: 3 }, (_, n) => shape('wide ' + n, 550, 220))),
    eight: await post('eight', Array.from({ length: 8 }, (_, n) => shape('photo ' + n, 350 + n * 12, 350))),
  };
  const second = await control({ method: 'second_reader', actor_id: 'fixture-other-person', workspace_id: 'w1' });
  const closeEnough = (a, b, message) => assert.ok(Math.abs(a - b) < 1, message ?? JSON.stringify([a, b]));
  const views = holdOnly ? [] : preview
    ? [1280, 390, 1680].map(width => ({ width, look: 'black', colorScheme: 'dark' }))
    : [1280, 390, 320].flatMap(width => ['black', 'paper'].flatMap(look =>
      ['dark', 'light'].map(colorScheme => ({ width, look, colorScheme }))));
  if (!preview) {
    await checkHeldImage();
    if (!holdOnly) await checkConversationAndWindow();
  }
  for (const { width, look, colorScheme } of views) {
    const readers = preview ? [['sender', origin]] : [['sender', origin], ['reader', second.origin]];
    for (const [who, site] of readers) {
      const context = await browser.newContext({ viewport: { width, height: 844 },
        colorScheme, reducedMotion: 'reduce', hasTouch: width < 761, isMobile: width < 761 });
      await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const page = await context.newPage();
      const pageErrors = [];
      let leaving = false;
      const leavingPage = (request, pending) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) leaving = pending;
      };
      page.on('request', request => leavingPage(request, true));
      page.on('requestfailed', request => leavingPage(request, false));
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) leaving = false; });
      page.on('pageerror', error => {
        // Match the reading suite's treatment of WebKit cancelling a
        // background view while the old document is being left.
        const cancelled = /^Fetch API cannot load \S+\/api\/view due to access control checks\.$/.test(error.stack?.split('\n')[0] ?? '');
        if (engine === 'webkit' && leaving && cancelled) console.log('WebKit cancelled a background read during navigation.');
        else pageErrors.push(error.stack ?? error.message);
      });
      page.setDefaultTimeout(8_000);
      for (const name of preview ? (width === 1680 ? ['three'] : ['wide', 'three']) : topics) {
        await page.goto(site + '/?topic=' + topicId(name));
        console.log(`${engine} ${width} ${look} ${colorScheme} ${who} ${name}`);
        await page.locator('body[data-ready=true]').waitFor();
        assert.equal(await page.locator('html').getAttribute('data-look'), look);
        if (name === 'agent' && who === 'reader')
          await page.locator(`.message-fold[data-id="${prepared[name]}"] .fold-line`).click();
        const card = page.locator(`.message-card[data-id="${prepared[name]}"]:visible`);
        const strip = card.locator(':scope > .card-images');
        await card.waitFor();
        const tiles = strip.locator('.card-image');
        await tiles.first().locator('img').waitFor();
        const count = await tiles.count();
        const images = strip.locator('img:not([hidden])');
        await images.last().waitFor();
        await page.waitForFunction(({ id, count, name }) => {
          const strip = document.querySelector(`.message-card[data-id="${id}"]:not([hidden]) > .card-images`);
          return strip && [...strip.querySelectorAll('img')].filter(image =>
            image.naturalWidth && (name === 'agent' || image.parentElement.hasAttribute('data-picture-loaded'))).length === count;
        }, { id: prepared[name], count, name });
        const geometry = await strip.evaluate(strip => [...strip.querySelectorAll('img')].map(image => {
          const box = image.getBoundingClientRect(), native = [image.naturalWidth, image.naturalHeight];
          return { width: box.width, height: box.height, y: box.top, native, fit: getComputedStyle(image).objectFit };
        }));
        if (name === 'agent') {
          for (const tile of geometry) { closeEnough(tile.width, tile.height); assert.ok(tile.width < 70); }
        } else {
          assert.equal(await card.locator('.message-author .carry-image:visible').count(), 0);
          for (const tile of geometry) assert.ok(tile.width <= tile.native[0] + 0.5, 'a picture must not upscale');
        }
        if (name === 'wide' || name === 'image-only') {
          closeEnough(geometry[0].width, geometry[0].height * 1758 / 706);
          assert.equal(geometry[0].fit, 'contain');
          if (name === 'wide' && who === 'sender' && look === 'black' && colorScheme === 'dark') await card.screenshot({ path: join(output, `wide-${width}.png`) });
          if (name === 'wide' && width === 390 && who === 'reader') {
            await images.first().tap();
            const viewer = page.locator('#image-page');
            await viewer.locator('img').waitFor();
            const size = viewer.getByRole('button', { name: 'Actual size' });
            await size.tap();
            assert.ok(await viewer.locator('img').evaluate(image => image.clientWidth > innerWidth));
            await viewer.getByRole('button', { name: 'Fit', exact: true }).tap();
          }
        }
        if (name === 'three') {
          if (width === 1680) {
            for (const tile of geometry) {
              closeEnough(tile.height, geometry[0].height);
              closeEnough(tile.y, geometry[0].y);
              assert.ok(tile.width >= 219.5);
            }
          } else {
            assert.ok(geometry[2].y > geometry[0].y, 'the last picture wraps');
            closeEnough(geometry[2].height, geometry[1].height, 'the last picture keeps the preceding row height');
          }
          if (who === 'sender' && look === 'black' && colorScheme === 'dark')
            await card.screenshot({ path: join(output, `three-at-${width}.png`) });
        }
        if (name === 'phone-shot') {
          closeEnough(geometry[0].width, geometry[0].height * 390 / 844);
          const cap = await page.evaluate(() => Math.min(.8 * innerHeight, 46 * parseFloat(getComputedStyle(document.documentElement).fontSize)));
          assert.ok(geometry[0].height <= cap + .5);
        }
        if (name === 'wide-three') assert.equal(new Set(geometry.map(tile => tile.y)).size, 3);
        if (name === 'eight') {
          assert.ok(new Set(geometry.map(tile => tile.y)).size > 1);
          assert.ok(geometry.every(tile => tile.width >= (width < 761 ? 139.5 : 219.5)));
        }
        if (name === 'icon') closeEnough(geometry[0].width, 64);
        if (name === 'tall') {
          const expand = strip.getByRole('button', { name: 'Show all ⌄' });
          await expand.waitFor();
          assert.ok(geometry[0].width <= 416.5);
          const height = async () => images.first().evaluate(image => image.clientHeight);
          const collapsed = await height();
          await expand.click();
          assert.ok(await height() > collapsed);
        }
      }
      assert.deepEqual(pageErrors, []);
      await context.close();
    }
  }

  async function checkConversationAndWindow() {
    const conversation = await control({ method: 'coordinator', operation_id: '1204-conversation', coordinator: agent });
    const conversationPicture = await post('conversation-wide', [{ name: 'schedule.png', image: sample }],
      'person', 'Pictures in the Conversation.', conversation.topic_id);
    const page = await browser.newPage({ viewport: { width: 1280, height: 844 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(7500);
    const checkCard = async (scope, id) => {
      const card = scope.locator(`.message-card[data-id="${id}"]:visible`);
      const picture = card.locator('.card-image[data-picture-loaded] img');
      await picture.waitFor();
      const box = await picture.boundingBox();
      closeEnough(box.width, box.height * 1758 / 706);
      return card;
    };
    try {
      await page.goto(origin + '/?conversation=w1');
      await checkCard(page, conversationPicture);
      await page.goto(origin + '/?topic=' + topicId('wide'));
      const card = await checkCard(page, prepared.wide);
      await card.locator('.message-author').hover();
      await card.getByRole('button', { name: 'Pop out message', exact: true }).click();
      const window = page.locator(`.message-window[data-window-message="${prepared.wide}"]`);
      await checkCard(window, prepared.wide);
    } finally {
      await page.close();
    }
    console.log(engine + ': Conversation and popped-out message cards displayed the whole picture.');
  }

  async function checkHeldImage() {
    const delayed = await post('delayed', [shape('held screenshot', 1000, 1100)]);
    const following = [];
    for (let index = 0; index < 14; index++) {
      const result = await control({ method: 'agent_message', operation_id: '1204-later-' + index,
        topic_id: topicId('delayed'), sender: 'person', reply_to: delayed,
        body: `Keep this line in place, message ${index + 1}.` });
      assert.equal(result.status, 'committed', JSON.stringify(result));
      following.push(result.result.message_id);
    }
    const reading = await browser.newPage({ viewport: { width: 1280, height: 844 }, reducedMotion: 'reduce' });
    reading.setDefaultTimeout(7500);
    let allowImage, imageRequested;
    const gate = new Promise(resolve => { allowImage = resolve; });
    const requested = new Promise(resolve => { imageRequested = resolve; });
    await reading.route('**/api/media/read', async route => {
      const request = route.request().postDataJSON();
      if (request.media_id === topicId('delayed') + '-post-media-0') { imageRequested(); await gate; }
      await route.continue();
    });
    try {
      await reading.goto(origin + '/?topic=' + topicId('delayed') + '&message=' + delayed + '&land=dossier');
      const initial = reading.locator(`.message-card[data-id="${delayed}"]:visible`);
      await initial.scrollIntoViewIfNeeded();
      await Promise.race([requested, new Promise((_, reject) => {
        const timer = setTimeout(() => reject(Error('The held image was not requested.')), 8000);
        timer.unref();
      })]);
      const readingCard = reading.locator(`.message-card[data-id="${following[11]}"]:visible`);
      const passage = readingCard.locator('.message-preview:visible');
      const stack = reading.locator(`#messages .reply-stack[data-dossier="${delayed}"]`);
      const run = stack.locator('.stack-run[aria-expanded=false]').first();
      await run.click();
      const earlier = readingCard.locator('.message-earlier');
      if (await earlier.isVisible()) await earlier.click();
      const opening = initial.locator('.message-earlier, .message-folded');
      if (await opening.first().isVisible()) await opening.first().click();
      await initial.locator('.card-images').waitFor();
      await passage.evaluate(node => node.scrollIntoView({ block: 'center' }));
      const bounds = await passage.evaluate(node => {
        const doc = node.ownerDocument, texts = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let words;
        while ((words = texts.nextNode()) && !words.data.includes('Keep this line in place')) {}
        const range = doc.createRange();
        range.selectNodeContents(words);
        const { left, right, top, bottom } = range.getBoundingClientRect();
        return { left, right, y: (top + bottom) / 2 };
      });
      await reading.mouse.move(bounds.left + 1, bounds.y);
      await reading.mouse.down();
      await reading.mouse.move(bounds.right + 2, bounds.y, { steps: 12 });
      const position = () => passage.evaluate(node => ({ text: node.ownerDocument.getSelection().toString(),
        top: node.getBoundingClientRect().top }));
      const before = await position();
      assert.match(before.text, /message 12/, JSON.stringify({ before, bounds }));
      const above = await initial.boundingBox();
      assert.ok(above.y + above.height < 0, JSON.stringify(above));
      allowImage();
      await initial.locator('.card-image[data-picture-loaded]').waitFor();
      await reading.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const after = await position();
      await reading.mouse.up();
      assert.equal(after.text, before.text);
      closeEnough(after.top, before.top, 'the held image must not move the selected passage');
      assert.ok((await initial.boundingBox()).height > above.height + 300);
      console.log(`${engine}: selected passage at ${before.top}px before and ${after.top}px after the held image loaded.`);
    } catch (error) {
      await reading.screenshot({ path: join(output, 'held-image-failure.png') }).catch(() => {});
      throw error;
    } finally {
      allowImage();
      await reading.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  assert.equal(ended.code, 0, errors());
}
