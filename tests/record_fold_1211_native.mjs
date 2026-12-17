import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fixtureControl } from './fixture_control.mjs';

// Use the same live fixture for a release control and a candidate checkout.
const engine = process.env.AIM_ENGINE ?? 'chromium';
const widths = (process.env.AIM_WIDTHS ?? '1280,390,320').split(',').map(Number);
const selected = process.argv[2];
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) <= 2, message);
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of widths) for (const mode of ['away', 'batch', 'typing', 'new-above', 'selection']) {
    if (selected && selected !== mode) continue;
    const topic = 'record-fold-' + width + '-' + mode;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Station transfer' }] });
    let serial = 0;
    const post = async (body, replyTo, read = false) => {
      const receipt = await control({
        method: 'agent_message', sender: agent, source: 'topic', join: true, topic_id: topic,
        operation_id: topic + '-' + ++serial, addressees: [actor], intent: 'tell', body, read,
        ...(replyTo ? { reply_to: replyTo, reply_without_quote: 'Continue the fixture dossier.' }
          : { divergence_reason: 'A separate fixture dossier.' }),
      });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    let below;
    if (mode === 'away' || mode === 'new-above' || mode === 'selection') {
      for (let index = 0; index < 5; index++) below = await post(
        ('Ferry roster ' + index + '. ' + 'The crew checked the gate. '.repeat(22) + '\n\n').repeat(3));
    }
    const root = await post('What purpose does the night crew serve?');
    let previous;
    for (let index = 0; index < 4; index++) previous = await post(
      'Reply ' + index + '. ' + 'The crew reads the board first. '.repeat(width < 500 ? 4 : 6), root, Boolean(below));
    const height = mode === 'typing' && width === 320 ? 1700
      : mode === 'typing' || mode === 'batch' ? 1450 : 1150;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 500,
      reducedMotion: 'reduce' });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const entry = id => page.locator('#messages [data-id="' + id + '"][data-seq]').first();
    const look = () => page.evaluate(({ root, previous, below }) => {
      const feed = document.querySelector('#messages');
      const section = feed.querySelector('[data-stack="' + root + '"]');
      const box = id => id && feed.querySelector('[data-id="' + id + '"][data-seq]')?.getBoundingClientRect();
      const active = document.activeElement;
      const source = active.closest('.message-card');
      const preview = source?.querySelector(':scope > .message-preview');
      const header = [...document.querySelectorAll('main > .topic-header, #topic-target, .topic-header-bar:not([data-pinned])')]
        .filter(node => !node.hidden).map(node => node.getBoundingClientRect())
        .filter(rect => rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight)
        .map(({ top, bottom }) => [top, bottom]);
      return {
        y: scrollY, pad: parseFloat(feed.style.paddingTop) || 0, previous: box(previous)?.top, header,
        sourceEnd: source?.hasAttribute('data-dossier-end'),
        sourceHeight: preview?.getBoundingClientRect().height,
        sourceCap: preview && getComputedStyle(preview).maxHeight,
        dossierBottom: section.getBoundingClientRect().bottom, below: box(below)?.top,
        record: Boolean(section.querySelector('.stack-record-toggle')?.getBoundingClientRect().height),
        field: active.matches('textarea') ? { top: active.getBoundingClientRect().top, value: active.value } : null,
      };
    }, { root, previous, below });

    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      await entry(previous).waitFor();
      // Let the ordinary read receipts settle before delivering the live reply.
      await page.waitForTimeout(4000);
      const field = page.locator('#reply-' + previous + '-writing-body');
      if (mode === 'typing') {
        await entry(previous).locator('.message-preview').first().click();
        await field.fill('Keep this draft in place.');
        // The saved-draft badge can wrap the byline on the narrowest phone.
        await entry(previous).locator('.carry-reply').waitFor({ state: 'attached' });
      }
      await page.evaluate(y => window.scrollTo({ top: y, behavior: 'instant' }), mode === 'away' || mode === 'new-above' || mode === 'selection' ? 16 : 0);
      if (mode === 'typing') await field.evaluate(node => {
        const bottom = node.getBoundingClientRect().bottom + scrollY;
        window.scrollTo({ top: Math.max(0, bottom - innerHeight + 4), behavior: 'instant' });
      });
      await page.waitForTimeout(500);
      const before = await look();
      assert.equal(before.record, false, 'the fixture starts with the previous reply in the feed');
      if (mode === 'batch') {
        assert.ok(before.previous >= 0 && before.previous < height, 'the batch fixture keeps its earlier reply visible');
        await context.setOffline(true);
      }
      const arrival = await post('A new reply. ' + 'The plan holds. '.repeat(8), root);
      if (mode === 'batch') {
        await post('A separate report. ' + 'The ferry leaves here. '.repeat(30));
        await context.setOffline(false);
      }
      await entry(arrival).waitFor({ state: 'attached' });
      await page.waitForTimeout(650);
      const held = await look();
      assert.equal(held.pad, 0, JSON.stringify({ width, mode, before, held }));
      if (mode !== 'typing') {
        assert.equal(held.record, false, 'the dossier keeps its visible replies on arrival');
        near(held.previous, before.previous, JSON.stringify({ width, mode, before, held }));
      }
      if (mode === 'typing') {
        assert.equal(held.field?.value, 'Keep this draft in place.');
        assert.ok(before.field.top >= 0 && before.field.top < height, 'the fixture keeps the draft visible');
        assert.equal(before.sourceEnd, true, 'the draft starts on the newest reply');
        assert.equal(before.sourceCap, 'none', 'the newest reply still displays its whole source');
        assert.equal(held.sourceEnd, false, 'the arriving reply becomes the newest');
        assert.equal(held.record, false, 'the Record fold waits during writing');
        near(held.sourceHeight, before.sourceHeight, 'the source keeps its height above the editor');
        near(held.field.top, before.field.top, JSON.stringify({ width, mode, before, held }));
        assert.ok(before.header.length, 'the fixture keeps the topic header visible while writing');
        near(held.y, before.y, JSON.stringify({ width, mode, before, held }));
        assert.deepEqual(held.header, before.header, 'the visible header keeps its position');
        await field.press('Space');
        const typed = await look();
        assert.equal(typed.field?.value, 'Keep this draft in place. ');
        near(typed.field.top + typed.y, held.field.top + held.y,
          JSON.stringify({ width, mode, held, typed }));
        await page.mouse.move(Math.round(width / 2), 240);
        await page.mouse.wheel(0, 60);
        await page.waitForFunction(y => scrollY !== y, typed.y);
        assert.equal((await look()).pad, 0, 'one page scroll leaves no writing room behind');
      }
      if (mode === 'away') {
        const immediate = await entry(below).evaluate(node => {
          window.scrollBy({ top: node.getBoundingClientRect().top + 25, behavior: 'instant' });
          return node.getBoundingClientRect().top;
        });
        await page.locator('#messages [data-stack="' + root + '"] .stack-record-toggle').waitFor();
        const settled = await look();
        assert.ok(settled.dossierBottom <= 0, 'the dossier is off screen');
        near(settled.below, immediate, 'applying the fold keeps the current card in place');
        assert.equal(settled.pad, 0);
      }
      if (mode === 'selection') {
        const second = await post('A second reply. ' + 'The plan holds. '.repeat(8), root);
        await entry(second).waitFor({ state: 'attached' });
        await page.waitForTimeout(650);
        assert.equal((await look()).record, false, 'the fold still waits after a second arrival');

        const words = await entry(previous).evaluate(card => {
          const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
          let text = walker.nextNode();
          while (text && !text.data.includes('The crew reads')) text = walker.nextNode();
          if (!text) throw Error('The fixture could not find the older reply text.');
          const start = text.data.indexOf('The crew reads');
          const selection = document.getSelection();
          selection.setBaseAndExtent(text, start, text, start + 24);
          return selection.toString();
        });
        assert.match(words, /^The crew reads/);
        await entry(below).evaluate(node =>
          window.scrollBy({ top: node.getBoundingClientRect().top + 25, behavior: 'instant' }));
        await page.waitForTimeout(650);
        const offscreen = await look();
        assert.ok(offscreen.dossierBottom <= 0, 'the selected dossier is off screen');
        assert.equal(await page.evaluate(() => document.getSelection().toString()), words,
          'scrolling past the dossier preserves the selected words');
        assert.equal(offscreen.record, false, 'the waiting fold has not swallowed the selection');

        await page.evaluate(() => {
          document.getSelection().removeAllRanges();
          window.scrollBy({ top: 24, behavior: 'instant' });
        });
        await page.locator('#messages [data-stack="' + root + '"] .stack-record-toggle').waitFor();
        assert.equal((await look()).pad, 0);
      }
      if (mode === 'new-above') {
        await page.evaluate(() => window.scrollBy({ top: 160, behavior: 'instant' }));
        const news = await post('A new ferry report. ' + 'The ferry leaves here. '.repeat(24));
        await entry(news).waitFor({ state: 'attached' });
        const offer = page.locator('.new-above:not([hidden])');
        if (width < 500) await offer.tap();
        else await offer.click();
        const landed = await entry(news).evaluate(node => {
          const { top, bottom } = node.getBoundingClientRect();
          return { visible: bottom > 0 && top < innerHeight, focused: node.contains(document.activeElement) };
        });
        assert.deepEqual(landed, { visible: true, focused: true });
        assert.equal((await look()).record, true, 'New above applies the waiting Record fold');
      }
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ engine, width, mode, before, held, after: await look() }));
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
