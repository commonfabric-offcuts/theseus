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
  const { origin, agent } = await control({ method: 'ready' });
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
      const plus = composer.locator('#inline-plus-button');
      const press = control => phone ? control.tap() : control.click();
      const openSheet = async () => {
        if (phone) await page.locator('#new-message').tap();
        else await field.press('Alt+KeyD');
        await page.locator('#new-message-sheet[open]').waitFor();
      };
      const putBack = async () => {
        await field.press('Escape');
        await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      };
      const sendDraft = async () => {
        const [prepared, published] = await Promise.all([
          page.waitForRequest(request => kind(request, 'submission.prepare')),
          page.waitForResponse(response => kind(response.request(), 'message.send')),
          phone ? send.tap() : field.press('Meta+Enter'),
        ]);
        const receipt = await published.json();
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        return { design: prepared.postDataJSON().args.design, messageId: receipt.result.message_id };
      };
      const designPressed = () => button.getAttribute('aria-pressed');
      const emptyField = () => page.waitForFunction(() => document.querySelector('#inline-writing-body').value === '');
      await openSheet();
      assert.equal(await designPressed(), 'false', 'a fresh sheet starts with Design off');
      assert.equal(await button.textContent(), '✦ Design: off', 'the sheet keeps the labelled Design control');
      assert.equal(await button.getAttribute('aria-label'), null);
      assert.equal(await mobile.isVisible(), false, 'an empty sheet has no inline preview');
      assert.equal(await beside.isVisible(), false, 'an empty sheet has no side preview');
      await sheet.screenshot({ path: join(output, `sheet-off-${width}.png`) });
      if (!phone) {
        const fieldPosition = () => field.evaluate(node => {
          const { left, width } = node.getBoundingClientRect();
          return { left, width };
        });
        const before = await fieldPosition();
        await field.press('A');
        assert.equal(await beside.isVisible(), false);
        assert.deepEqual(await fieldPosition(), before, 'the first character leaves the writing area in place');
        await field.fill('A one-line draft with Design off.');
        await sheet.screenshot({ path: join(output, 'sheet-off-written-1280.png') });
        await press(button);
        await beside.waitFor();
        await options.waitFor();
        assert.ok((await fieldPosition()).width < before.width, 'enabling Design makes room for the side preview');
        await press(button);
        assert.equal(await beside.isVisible(), false, 'the switch closes the preview with writing still present');
        assert.equal(await options.isVisible(), false, 'the switch closes the grid');
        assert.deepEqual(await fieldPosition(), before, 'the switch restores the plain writing width');
        assert.equal(await field.inputValue(), 'A one-line draft with Design off.');
        await sheet.screenshot({ path: join(output, 'sheet-on-to-off-1280.png') });
        await press(button);
        await beside.waitFor();
        await field.fill('');
        assert.equal(await designPressed(), 'false', 'clearing writing turns Design off');
        assert.equal(await beside.isVisible(), false, 'clearing writing closes the preview');
        assert.equal(await options.isVisible(), false, 'clearing writing closes the grid');
        assert.deepEqual(await fieldPosition(), before, 'clearing writing restores the plain width');
      }
      await press(button);
      assert.equal(await designPressed(), 'true');
      await putBack();
      await button.and(page.locator('[aria-pressed=false]')).waitFor();
      await openSheet();
      assert.equal(await designPressed(), 'false', 'opening an empty sheet again starts fresh');
      await putBack();
      const plainBody = 'This was written inline as a plain draft.';
      await field.fill(plainBody);
      assert.equal(await designPressed(), 'false');
      await openSheet();
      assert.equal(await designPressed(), 'false', `${width}: the untouched inline draft stays plain in the sheet`);
      assert.equal(await mobile.isVisible(), false, 'a plain sheet has no inline preview');
      assert.equal(await beside.isVisible(), false, 'a plain draft never draws the side preview');
      await putBack();
      assert.equal(await field.inputValue(), plainBody);
      assert.equal(await designPressed(), 'false');
      await openSheet();
      assert.equal((await sendDraft()).design ?? null, null, `${width}: the sheet sends the moved draft without a design`);
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      await emptyField();

      const cardAbove = page.locator(`#messages .message-card[data-id="${previous.result.message_id}"]`);
      const body = 'The delegates agreed on a new schedule.\n\nThe next session is on Friday.';
      await field.fill(body);
      assert.ok(await button.isVisible(), `${width}: the feed composer offers Design`);
      assert.equal(await button.textContent(), '✦', 'the inline control shows only the Design icon');
      assert.equal(await button.getAttribute('title'), 'Design this message');
      assert.equal(await button.getAttribute('aria-label'), 'Design this message');
      const toggleBox = await button.boundingBox();
      const sendBox = await send.boundingBox();
      assert.ok(Math.abs(toggleBox.width - toggleBox.height) <= .5, 'Design is square');
      assert.ok(Math.abs(toggleBox.height - sendBox.height) <= .5, 'Design matches the Send height');
      assert.ok(Math.abs(toggleBox.y + toggleBox.height / 2 - sendBox.y - sendBox.height / 2) < 1,
        'Design shares the Send row');
      const gap = sendBox.x - toggleBox.x - toggleBox.width;
      assert.ok(gap >= 0 && gap <= 12, 'Design is immediately before Send');
      const plusBox = await plus.boundingBox();
      assert.ok(plusBox.y > toggleBox.y + toggleBox.height - 1, 'the attachment control starts the writing row');
      if (!phone) {
        await send.focus();
        await page.keyboard.press('Shift+Tab');
        assert.equal(await button.evaluate(node => node === document.activeElement), true,
          'keyboard navigation reaches Design beside Send');
      }
      await composer.screenshot({ path: join(output, `toolbar-off-${width}.png`) });
      assert.equal(await button.getAttribute('aria-pressed'), 'false');
      assert.equal(await options.isVisible(), false);
      assert.equal(await mobile.isVisible(), false);
      if (phone) await composer.screenshot({ path: join(output, 'closed-390.png') });
      await button.scrollIntoViewIfNeeded();
      const before = await cardAbove.boundingBox();
      const fieldBefore = await field.boundingBox();
      const tallerBefore = await taller.boundingBox();
      const sendBefore = await send.boundingBox();
      if (phone) await press(button);
      else await page.keyboard.press('Space');
      const preview = mobile.locator('.designed-card');
      await preview.waitFor();
      assert.equal(await designPressed(), 'true');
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
      await composer.screenshot({ path: join(output, `toolbar-on-${width}.png`) });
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

      await openSheet();
      const sheetPreview = phone ? preview : beside.locator('.designed-card');
      await sheetPreview.waitFor();
      assert.deepEqual(await appearance(sheetPreview), selected);
      await sheet.screenshot({ path: join(output, `sheet-${width}.png`) });
      await putBack();
      assert.equal(await field.inputValue(), body);
      await preview.waitFor();
      assert.deepEqual(await appearance(preview), selected);
      await press(button);
      assert.equal(await mobile.isVisible(), false);
      assert.equal(await options.isVisible(), false);
      await press(button);
      assert.deepEqual(await appearance(preview), selected);

      const designed = await sendDraft();
      assert.ok(Number.isInteger(selectedDesign.seed));
      assert.deepEqual(designed.design, selectedDesign);
      const sent = page.locator(`#messages .message-card[data-id="${designed.messageId}"] .designed-card`);
      await sent.waitFor();
      assert.deepEqual(await appearance(sent), selected);
      await emptyField();
      await field.fill('A new plain inline draft.');
      assert.equal(await designPressed(), 'false');
      assert.equal((await sendDraft()).design ?? null, null);
      await emptyField();

      await openSheet();
      await field.fill('A new draft begun in the sheet.');
      assert.equal(await designPressed(), 'false', `${width}: a previously designed draft leaves a fresh sheet off`);
      await press(button);
      await sheetPreview.waitFor();
      const sheetDefault = await sheetPreview.evaluate(card => card.parentElement.design);
      await putBack();
      assert.equal(await designPressed(), 'true');
      await preview.waitFor();
      assert.deepEqual((await sendDraft()).design, sheetDefault);
      await emptyField();

      await field.fill('An abandoned inline opening.');
      await press(button);
      assert.equal(await designPressed(), 'true');
      await field.fill('');
      assert.equal(await designPressed(), 'false', 'clearing the draft resets Design in place');
      await openSheet();
      await field.fill('These new words started in the sheet.');
      const designAfterClearing = Boolean((await sendDraft()).design);
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });

      if (!phone) {
        const recovery = topic + '-recovery';
        await control({ method: 'navigation_topics', topics: [{ id: recovery, title: 'Resume a plain sheet draft' }] });
        const opening = await control({ method: 'agent_message', topic_id: recovery, operation_id: recovery + '-opening',
          sender: agent, join: true, member: true, source: 'topic', whole_topic: true,
          body: 'Here is a separate topic for draft recovery.',
          post_args: { divergence_reason: 'Start an isolated recovery fixture.' } });
        assert.equal(opening.status, 'committed', JSON.stringify(opening));
        await page.goto(origin + '/?topic=' + recovery);
        await page.locator('body[data-ready=true]').waitFor();
        await page.evaluate(agent => {
          const key = 'theseus-design-preference:' + JSON.stringify(['ux-http-fixture', 'fixture-person', agent]);
          localStorage.setItem(key, 'false');
        }, agent);
        const changeRecipient = async () => {
          await composer.locator('#inline-who-chip').click();
          await composer.locator(`#inline-recipient-chips button[data-name="${agent}"]`).click();
          const done = composer.locator('#inline-who-done');
          if (await done.isVisible()) await done.click();
        };
        await openSheet();
        await changeRecipient();
        await field.fill('Clear the writing without clearing its recipient.');
        await press(button);
        assert.equal(await designPressed(), 'true');
        await field.fill('');
        assert.equal(await designPressed(), 'false', 'a named draft resets when its writing is cleared');
        assert.equal(await options.isVisible(), false);
        const savedBody = 'Keep these words when the page reloads.';
        await field.fill(savedBody);
        assert.equal(await designPressed(), 'false', 'Design starts off with a named recipient');
        await composer.locator('#inline-save-state[data-save="saved"]').waitFor();
        await putBack();
        await page.reload();
        await page.locator('body[data-ready=true]').waitFor();
        await page.waitForFunction(words => document.querySelector('#inline-writing-body').value === words, savedBody);
        await openSheet();
        assert.equal(await designPressed(), 'false', 'the restored draft keeps its Design switch off');
        await changeRecipient();
        const designAfterRemovingRecipient = Boolean((await sendDraft()).design);
        assert.deepEqual({ designAfterClearing, designAfterRemovingRecipient },
          { designAfterClearing: false, designAfterRemovingRecipient: false });
        console.log('PASS 1280: the restored plain sheet draft stays off after removing its recipient');
      } else {
        assert.equal(designAfterClearing, false, 'a fresh sheet starts off after clearing the feed');
      }
      assert.deepEqual(faults, []);
      console.log(`PASS ${width}: drafts keep their Design state when moved and can start fresh after clearing`);
    } finally {
      await browser.close();
    }
  }
} finally {
  server.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
