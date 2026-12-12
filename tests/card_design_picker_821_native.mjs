import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, mode] = process.argv.slice(2);
const frameOnly = mode === '--frame-only';
const checkStandaloneLink = !frameOnly && mode !== '--before-standalone-links';
const chrome = process.env.AIM_CHROME_FOR_TESTING;
assert.ok(output);
assert.ok(chrome, 'Set AIM_CHROME_FOR_TESTING to the Chrome for Testing executable.');
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const standaloneUrl = 'https://www.bbc.com/news';
const prose = 'The end of a terrible era.\nI hope.';
const words = prose + '\n\n' + standaloneUrl;

async function assertDesignLink(frame) {
  const link = frame.locator(`a[href="${standaloneUrl}"]`);
  assert.equal(await link.count(), 1, 'the design has one link for the standalone URL');
  assert.match((await link.textContent()).trim(), /^(?:bbc\.com|BBC News)(?:\s*↗)?$/i,
    'the link shows its site or saved title');
  assert.ok(!(await frame.textContent()).includes(standaloneUrl), 'the raw URL leaves the designed words');
}

try {
  const facts = await control({ method: 'ready' });
  for (const [width, engine] of [[1280, chromium], [390, webkit]]) {
    const phone = width === 390;
    const topic = 'design821-' + width;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Card design picker fixture' }] });
    const recipient = await control({ method: 'emoji_reactor', topic_id: topic, register: !phone });
    const offeredAgent = await control({ method: 'agent_message', topic_id: topic, operation_id: topic + '-warmup',
      sender: facts.agent, join: true, member: true, source: 'topic', whole_topic: true,
      body: 'Here is a fixture opener.', post_args: { divergence_reason: 'Start an isolated preview fixture.' } });
    assert.equal(offeredAgent.status, 'committed', JSON.stringify(offeredAgent));
    const browser = await engine.launch(phone ? {} : { executablePath: chrome });
    try {
      const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone });
      const page = await context.newPage();
      page.setDefaultTimeout(9000);
      const faults = [];
      page.on('pageerror', error => faults.push(error.message));
      await page.goto(facts.origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const open = page.locator('#new-message');
      const sheet = page.locator('#new-message-sheet');
      const field = sheet.locator('#inline-writing-body');
      const design = sheet.locator('#inline-design');
      await open.click();
      await field.fill(words);
      assert.equal(await design.isVisible(), true);
      const chooseRecipient = async id => {
        await sheet.locator('#inline-who-chip').click();
        const naming = sheet.locator('#inline-recipient-open');
        const narrow = await naming.isVisible();
        if (narrow) await naming.click();
        await sheet.locator(`#inline-recipient-chips button[data-name="${id}"]`).click();
        if (narrow) await sheet.locator('#inline-recipient-done').click();
        const done = sheet.locator('#inline-who-done');
        if (await done.isVisible()) await done.click();
      };
      await chooseRecipient(facts.agent);
      assert.equal(await design.isVisible(), true);
      await sheet.locator('#inline-who-chip').click();
      await sheet.locator('#inline-intent-row').getByRole('button', { name: 'Whisper', exact: true }).click();
      const whoDone = sheet.locator('#inline-who-done');
      if (await whoDone.isVisible()) await whoDone.click();
      assert.equal(await design.isVisible(), false);
      await chooseRecipient(recipient);
      await design.waitFor();
      assert.equal(await design.getAttribute('aria-pressed'), 'false');
      await design.click();
      assert.equal(await design.getAttribute('aria-pressed'), 'true');
      assert.equal(await design.textContent(), '✦ Design: on');
      const options = sheet.locator('.design-picker-option');
      const families = () => options.locator('.designed-card').evaluateAll(nodes => nodes.map(node => node.dataset.family));
      let offered = await families();
      assert.equal(offered.length, frameOnly ? 1 : 6);
      assert.equal(new Set(offered).size, offered.length);
      assert.equal(await options.locator('.designed-card > div').count(), offered.length);
      const previewSelector = phone ? '.design-picker-mobile .designed-card' : '#inline-design-preview .designed-card';
      const selected = sheet.locator(previewSelector);
      await selected.waitFor();
      await sheet.locator('#inline-plus-button').click();
      const file = page.waitForEvent('filechooser');
      await sheet.locator('#inline-choose-image').click();
      await (await file).setFiles('tests/fixtures/media/screen.png');
      const photo = selected.locator('img.image-thumb:not([hidden])').first();
      await photo.waitFor();
      await photo.evaluate(node => node.decode());
      await page.locator('#inline-save-state[data-save="saved"]').waitFor();
      await page.waitForFunction(() => [...document.querySelectorAll('.design-picker-option .designed-card')].every(card => {
        const tile = card.parentElement.getBoundingClientRect();
        const face = card.getBoundingClientRect();
        return card.offsetWidth === 360 && Math.abs(face.left - tile.left) < 1 &&
          Math.abs(face.right - tile.right) < 1 && Math.abs(face.top - tile.top) < 1;
      }));
      offered = await families();
      assert.equal(new Set(offered).size, offered.length);
      if (checkStandaloneLink) {
        for (const body of [standaloneUrl + '\n\n' + prose, standaloneUrl, words]) {
          await field.fill(body);
          await assertDesignLink(selected);
          for (const thumbnail of await options.locator('.designed-card').all()) {
            await assertDesignLink(thumbnail);
          }
          if (body === standaloneUrl) await page.screenshot({ path: join(output, 'design-link-only-' + width + '.png') });
        }
      }
      await page.screenshot({ path: join(output, 'design-options-' + width + '.png') });
      const select = options.last().getByRole('button');
      await select.click();
      assert.equal(await selected.getAttribute('data-family'), offered.at(-1));
      const snapshot = shown => shown.evaluate(node => ({
        family: node.dataset.family, crop: node.dataset.crop, face: node.dataset.face,
        loudness: node.dataset.loudness, ground: node.style.getPropertyValue('--design-ground'),
        ink: node.style.getPropertyValue('--design-ink'), accent: node.style.getPropertyValue('--design-accent'),
      }));
      const before = () => snapshot(selected);
      const choice = await before();
      await sheet.locator('#inline-writing-body').press('Escape');
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      await open.click();
      assert.deepEqual(await before(), choice);
      assert.equal(await field.inputValue(), words);
      const familyLock = sheet.getByRole('button', { name: 'This design', exact: false });
      const paletteLock = sheet.getByRole('button', { name: 'Colours', exact: false });
      await familyLock.click();
      await paletteLock.click();
      await page.locator('#inline-save-state[data-save="saved"]').waitFor();
      const restored = await context.newPage();
      const restoredError = error => faults.push(error.message);
      restored.on('pageerror', restoredError);
      try {
        await restored.goto(facts.origin + '/?topic=' + topic);
        await restored.locator('body[data-ready=true]').waitFor();
        await restored.locator('#new-message').click();
        assert.deepEqual(await snapshot(restored.locator(previewSelector)), choice);
        assert.equal(await restored.getByRole('button', { name: 'This design', exact: false }).getAttribute('aria-pressed'), 'true');
        assert.equal(await restored.getByRole('button', { name: 'Colours', exact: false }).getAttribute('aria-pressed'), 'true');
      } finally {
        restored.off('pageerror', restoredError);
        await restored.close();
      }
      await familyLock.click();
      await paletteLock.click();
      await design.click();
      assert.equal(await options.first().isVisible(), false);
      assert.equal(await design.textContent(), '✦ Design: off');
      const plainPreview = sheet.locator('.design-picker-plain');
      assert.equal(await plainPreview.isVisible(), !phone);
      if (!phone) {
        assert.equal(await plainPreview.locator('.message-preview').evaluate(async node =>
          (await import('/message-format.mjs')).drawnText(node)), words);
        assert.equal(await plainPreview.locator(`a[href="${standaloneUrl}"]`).textContent(), standaloneUrl);
        await plainPreview.locator('img.image-thumb:not([hidden])').waitFor();
      }
      await page.screenshot({ path: join(output, 'design-off-' + width + '.png') });
      await chooseRecipient(recipient);
      await chooseRecipient(recipient);
      assert.equal(await design.getAttribute('aria-pressed'), 'false');
      await design.click();
      const angrier = sheet.getByRole('button', { name: 'Angrier', exact: true });
      await angrier.click();
      assert.equal(await angrier.getAttribute('aria-pressed'), 'true');
      assert.equal((await before()).loudness, '2');
      const steered = await before();
      const why = sheet.locator('.design-picker-reason');
      assert.match(await why.textContent(), /^Why /);
      await sheet.getByRole('button', { name: 'This design', exact: false }).click();
      await sheet.getByRole('button', { name: 'Colours', exact: false }).click();
      const reroll = sheet.getByRole('button', { name: /Six more|Roll again/ });
      await reroll.click();
      const locked = await families();
      assert.ok(locked.length >= 1 && locked.length <= 6);
      assert.deepEqual(locked, Array(locked.length).fill(steered.family));
      assert.equal((await before()).ground, steered.ground);
      const dial = sheet.getByRole('slider', { name: 'Design loudness' });
      await dial.focus();
      await dial.press('Home');
      assert.equal((await before()).loudness, '0');
      assert.equal((await before()).ground, steered.ground);
      const geometry = await sheet.evaluate(dialog => {
        const options = dialog.querySelector('#inline-design-options').getBoundingClientRect();
        const send = dialog.querySelector('#inline-send').getBoundingClientRect();
        const outside = [...dialog.querySelectorAll('.design-picker-option')].some(tile => tile.scrollWidth > tile.clientWidth + 2);
        return { optionsBelowSend: options.bottom > send.top + 2, outside, wide: dialog.scrollWidth > dialog.clientWidth + 2 };
      });
      assert.deepEqual(geometry, { optionsBelowSend: false, outside: false, wide: false });
      await design.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, 'design-' + width + '.png') });
      if (!frameOnly) {
        const submit = async () => {
          const kind = (request, command) => request.method() === 'POST' &&
            request.url().endsWith('/api/command') && request.postDataJSON()?.kind === command;
          const prepared = page.waitForRequest(request => kind(request, 'submission.prepare'));
          const sent = page.waitForResponse(response => kind(response.request(), 'message.send'));
          await sheet.locator('#inline-send').click();
          const record = (await prepared).postDataJSON().args.design;
          const reply = await (await sent).json();
          assert.equal(reply.status, 'committed', JSON.stringify(reply));
          await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
          return { record, card: page.locator(`#messages .message-card[data-id="${reply.result.message_id}"]`) };
        };
        const { record, card } = await submit();
        assert.equal(record.family, steered.family);
        assert.equal(record.loudness, 0);
        const painted = card.locator('.designed-card[data-family="' + steered.family + '"]');
        await painted.waitFor();
        await painted.locator('img.image-thumb:not([hidden])').first().waitFor();
        if (checkStandaloneLink) await assertDesignLink(painted);
        assert.equal(await card.locator(':scope > .message-preview').evaluate(async node =>
          (await import('/message-format.mjs')).drawnText(node)), words);
        await open.click();
        await field.fill('A plain follow-up draft.');
        await chooseRecipient(recipient);
        assert.equal(await design.getAttribute('aria-pressed'), 'false');
        const plain = await submit();
        assert.equal(plain.record, undefined);
        await plain.card.waitFor();
        assert.equal(await plain.card.locator('.designed-card').count(), 0);
      }
      assert.deepEqual(faults, []);
      console.log(JSON.stringify({ width, families: offered, frameOnly, standaloneLink: checkStandaloneLink }));
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
