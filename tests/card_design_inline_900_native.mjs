import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
const chrome = process.env.AIM_CHROME_FOR_TESTING;
assert.ok(output && chrome);
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const server = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(server);

const appearance = frame => frame.evaluate(card => ({
  family: card.dataset.family, face: card.dataset.face, crop: card.dataset.crop,
  loudness: card.dataset.loudness,
  palette: Object.fromEntries(['ground', 'ink', 'accent'].map(tone =>
    [tone, card.style.getPropertyValue('--design-' + tone)])),
}));
const kind = (request, command) => request.method() === 'POST' && request.url().endsWith('/api/command') &&
  request.postDataJSON()?.kind === command;

try {
  const { origin } = await control({ method: 'ready' });
  for (const [width, engine] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390;
    const topic = 'inline-design-' + width;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Design in the topic feed' }] });
    const previous = await control({ method: 'agent_message', sender: 'person', topic_id: topic,
      operation_id: topic + '-opening', whole_topic: true, body: 'The round of talks starts on Monday.' });
    assert.equal(previous.status, 'committed', JSON.stringify(previous));
    const browser = await engine.launch(phone ? {} : { executablePath: chrome });
    try {
      const page = await browser.newPage({ viewport: { width, height: 920 }, isMobile: phone, hasTouch: phone,
        reducedMotion: 'reduce' });
      page.setDefaultTimeout(9000);
      const faults = [];
      page.on('pageerror', error => faults.push(error.message));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const sheet = page.locator('#new-message-sheet');
      const composer = sheet.locator('#inline-composer');
      const field = composer.locator('#inline-writing-body');
      const button = composer.locator('#inline-design');
      const mobile = composer.locator('#inline-design-mobile');
      const beside = sheet.locator('#inline-design-preview');
      const options = composer.locator('#inline-design-options');
      const taller = composer.locator('#inline-taller-field');
      const send = composer.locator('#inline-send');
      const press = control => phone ? control.tap() : control.click();
      const cardAbove = page.locator(`#messages .message-card[data-id="${previous.result.message_id}"]`);
      const body = 'The delegates agreed on a new schedule.\n\nThe next session is on Friday.';
      await field.fill(body);
      assert.ok(await button.isVisible(), `${width}: the feed composer offers Design`);
      assert.equal(await button.getAttribute('aria-pressed'), 'false');
      assert.equal(await options.isVisible(), false);
      assert.equal(await mobile.isVisible(), false);
      if (phone) await composer.screenshot({ path: join(output, 'closed-390.png') });
      await button.scrollIntoViewIfNeeded();
      const before = await cardAbove.boundingBox();
      const fieldBefore = await field.boundingBox();
      const tallerBefore = await taller.boundingBox();
      const sendBefore = await send.boundingBox();
      await press(button);
      const preview = mobile.locator('.designed-card');
      await preview.waitFor();
      assert.equal(await beside.isVisible(), false);
      assert.ok(Math.abs((await cardAbove.boundingBox()).y - before.y) < 1, 'the preceding card keeps its place');
      assert.ok(Math.abs((await field.boundingBox()).y - fieldBefore.y) < 1, 'the writing keeps its place');
      assert.deepEqual(await taller.boundingBox(), tallerBefore, 'Taller Writing keeps its place');
      assert.deepEqual(await send.boundingBox(), sendBefore, 'Send keeps its place');
      if (!phone) assert.ok(await send.locator('[aria-hidden=true]').isVisible(), 'Send keeps the keyboard hint');
      assert.ok((await mobile.boundingBox()).y >= fieldBefore.y + fieldBefore.height - 1, 'the preview is below the writing');
      assert.ok((await options.boundingBox()).y >= (await mobile.boundingBox()).y + (await mobile.boundingBox()).height - 1,
        'the designs are below the preview');
      assert.ok(await composer.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'the composer stays within its width');
      const choice = options.locator('.design-picker-option > button').nth(2);
      await press(choice);
      assert.equal(await choice.getAttribute('aria-pressed'), 'true');
      const selected = await appearance(preview);
      const selectedDesign = await preview.evaluate(card => card.parentElement.design);
      await composer.screenshot({ path: join(output, `inline-${width}.png`) });
      if (!phone) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ fullPage: true, path: join(output, 'feed-1280.png') });
      }

      if (phone) await page.locator('#new-message').tap();
      else await field.press('Alt+KeyD');
      await page.locator('#new-message-sheet[open]').waitFor();
      const sheetPreview = phone ? preview : beside.locator('.designed-card');
      await sheetPreview.waitFor();
      assert.deepEqual(await appearance(sheetPreview), selected);
      await sheet.screenshot({ path: join(output, `sheet-${width}.png`) });
      await field.press('Escape');
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      assert.equal(await field.inputValue(), body);
      await preview.waitFor();
      assert.deepEqual(await appearance(preview), selected);
      await press(button);
      assert.equal(await mobile.isVisible(), false);
      assert.equal(await options.isVisible(), false);
      await press(button);
      assert.deepEqual(await appearance(preview), selected);

      const [prepared, published] = await Promise.all([
        page.waitForRequest(request => kind(request, 'submission.prepare')),
        page.waitForResponse(response => kind(response.request(), 'message.send')),
        phone ? send.tap() : field.press('Meta+Enter'),
      ]);
      assert.ok(Number.isInteger(selectedDesign.seed));
      assert.deepEqual(prepared.postDataJSON().args.design, selectedDesign);
      const receipt = await published.json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      const sent = page.locator(`#messages .message-card[data-id="${receipt.result.message_id}"] .designed-card`);
      await sent.waitFor();
      assert.deepEqual(await appearance(sent), selected);
      await page.waitForFunction(() => document.querySelector('#inline-writing-body').value === '');
      await field.fill('A new plain draft.');
      assert.equal(await button.getAttribute('aria-pressed'), 'false');
      if (!phone) {
        const [plain, receipt] = await Promise.all([
          page.waitForRequest(request => kind(request, 'submission.prepare')),
          page.waitForResponse(response => kind(response.request(), 'message.send')),
          field.press('Meta+Enter'),
        ]);
        assert.equal(plain.postDataJSON().args.design ?? null, null);
        assert.equal((await receipt.json()).status, 'committed');
      }
      assert.deepEqual(faults, []);
      console.log(`PASS ${width}: inline layout, close, sheet round trip and exact sent design`);
    } finally {
      await browser.close();
    }
  }
} finally {
  server.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
