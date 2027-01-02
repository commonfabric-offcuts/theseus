// Drive the standalone test card in fresh Chromium and WebKit contexts.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { watchPage } from './check-page-errors.mjs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';

const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_ASK_CAPTURES } = process.env;
assert(AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
assert(AIM_PLAYWRIGHT_CORE);
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

const files = new Set(['/fixtures/ask.html', '/fixtures/ask.mjs', '/src/ask.mjs',
  '/public/clew.css', '/public/ask.css']);
const fonts = /^\/public\/fonts\/instrument-sans\/instrument-sans-latin(?:-ext)?-(?:normal|italic)\.woff2$/;
const contentTypes = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://127.0.0.1');
  const shared = /^\/web\/[a-z0-9-]+\.m?js$/u.test(pathname);
  if (!files.has(pathname) && !fonts.test(pathname) && !shared) {
    res.writeHead(404).end();
    return;
  }
  try {
    // Match the bundle's formatter navigation adapter in this isolated page.
    const file = pathname === '/web/in-place-navigation.mjs' ? './src/format-visit.mjs'
      : (shared ? '..' : '.') + pathname;
    const contents = await readFile(new URL(file, import.meta.url));
    res.writeHead(200, { 'content-type': contentTypes[extname(pathname)] }).end(contents);
  } catch {
    res.writeHead(404).end();
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;

async function check(browser, name, width) {
  const phone = width === 390;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone });
  try {
    const page = await context.newPage();
    const visits = watchPage(page);
    page.setDefaultTimeout(5000);
    const card = page.locator('.clew-ask');
    const mark = page.locator('#topic-mark');
    const next = page.locator('#next-message');
    const status = card.getByRole('status');
    const result = page.locator('.clew-ask-result');
    const options = card.locator('.clew-ask-choice');
    const capture = async scene => {
      if (CLEW_ASK_CAPTURES) {
        await page.screenshot({ path: join(CLEW_ASK_CAPTURES, [name, scene, width].join('-') + '.png') });
      }
    };
    const open = async (mode, takePicture = false) => {
      await visits.goto(origin + '/fixtures/ask.html?mode=' + mode);
      await card.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const rect = await card.boundingBox();
      const expectedWidth = phone ? 362 : width - 624 - 114;
      assert(Math.abs(rect.width - expectedWidth) < 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      const paint = await card.evaluate(el => {
        const css = getComputedStyle(el);
        return [css.backgroundColor, css.color, css.borderRadius, css.fontFamily];
      });
      assert.deepEqual(paint.slice(0, 3), ['rgb(239, 189, 85)', 'rgb(23, 18, 3)', '5px']);
      assert.match(paint[3], /Instrument Sans/);
      if (phone) {
        for (const button of await card.getByRole('button').all()) {
          const tapTarget = await button.boundingBox();
          assert(tapTarget.width >= 44 && tapTarget.height >= 44);
        }
      }
      if (takePicture) await capture(mode);
      return rect.height;
    };
    const press = button => phone ? button.tap() : button.click();
    const state = key => page.evaluate(key => window.askFixture[key], key);
    const saved = () => result.waitFor();
    const choicesHeight = await open('delayed');
    const before = await next.boundingBox();
    await press(options.first());
    await page.waitForFunction(() => typeof window.askFixture.release === 'function');
    assert.equal(await options.first().getAttribute('aria-pressed'), 'true');
    assert.equal(await options.nth(1).getAttribute('aria-disabled'), 'true');
    assert.equal(await card.getAttribute('aria-busy'), 'true');
    assert.deepEqual(await next.boundingBox(), before);
    assert(await mark.isVisible());
    assert.deepEqual(await state('reads'), []);
    assert.equal((await state('commands')).length, 1);
    await page.evaluate(() => window.askFixture.release());
    await saved();
    assert.equal(await card.count(), 0);
    assert(!await mark.isVisible());
    assert.equal((await state('results')).length, 1);

    await open('choices', true);
    const label = await options.nth(1).textContent();
    await press(options.nth(1));
    await saved();
    assert.equal(await result.textContent(), 'You chose ' + label);
    assert.equal(await result.locator('span').textContent(), label);
    assert.deepEqual(await result.evaluate(el => {
      const css = getComputedStyle(el);
      return [css.color, css.fontSize, css.backgroundColor, getComputedStyle(el.firstElementChild).color];
    }), ['rgb(163, 174, 172)', '14px', 'rgba(0, 0, 0, 0)', 'rgb(255, 255, 255)']);
    if (width !== 1280) await capture('answered');
    const [choice] = await state('commands');
    assert.equal(choice.kind, 'message.choose');
    assert.deepEqual(choice.target, { message_id: 'm-garden' });
    assert.deepEqual(choice.args, { ordinal: 1 });
    assert.equal(choice.expected.message_revision, 3);
    assert.deepEqual(choice.expected.authority, { authority_id: 'garden-reader', authority_epoch: 1 });

    await open('choices');
    await page.evaluate(() => window.askFixture.editOptions());
    await press(options.first());
    await saved();
    const [snapshot] = await state('commands');
    assert.equal(snapshot.expected.message_revision, 3);
    assert.deepEqual(snapshot.args, { ordinal: 0 });

    await open('permission');
    await press(card.getByRole('button', { name: 'Skip', exact: true }));
    await saved();
    assert.equal(await result.textContent(), 'You chose Skip');
    let [decision] = await state('commands');
    assert.deepEqual(decision.args, { answer: 'no' });
    assert.equal(decision.kind, 'message.answer');
    assert.equal(decision.expected.answer_revision, 0);
    assert.equal(decision.expected.message_revision, 3);
    await open('permission-stale');
    await press(options.first());
    await page.getByText('This Ask changed. Open it again to review it.').waitFor();
    assert.equal(await options.first().getAttribute('aria-disabled'), 'true');
    assert(await mark.isVisible());
    assert.deepEqual(await state('refreshIds'), ['m-garden']);
    assert.deepEqual(await state('reads'), []);
    const permissionHeight = await open('permission-design', true);
    await press(options.first());
    await saved();
    [decision] = await state('commands');
    assert.deepEqual(decision.args, { answer: 'yes' });
    assert.equal(decision.expected.answer_revision, 5);
    assert.equal((await state('results'))[0].answer_revision, 6);
    await open('permission-unchanged');
    await press(options.first());
    await saved();
    assert.deepEqual(await state('results'), [{
      message_id: 'm-garden', answer: 'yes', answer_revision: 5, changed: false,
    }]);
    for (const mode of ['permission-invalid', 'permission-invalid-unchanged', 'permission-missing-flag',
      'permission-missing-reply', 'permission-noop-with-reply']) {
      await open(mode);
      await press(options.first());
      await status.getByText('Couldn’t confirm this update.').waitFor();
      assert(await mark.isVisible());
      assert.equal(await result.count(), 0);
      assert.deepEqual(await state('results'), []);
      assert.equal((await state('reads')).length, 1);
    }

    await open('choices');
    await press(card.getByRole('button', { name: 'Remind me later', exact: true }));
    const dialog = page.getByRole('dialog', { name: 'Snooze until' });
    await dialog.waitFor();
    const times = await dialog.locator('.clew-ask-preset-time').allTextContents();
    assert.equal(times.length, 4);
    assert.match(times[0], /^\d{1,2}:\d{2}\s[AP]M$/);
    assert.match(times[3], /^Mon \d{1,2}:\d{2}\s[AP]M$/);
    if (width !== 1280) await capture('later');
    await page.evaluate(() => window.askFixture.remount());
    await dialog.waitFor({ state: 'hidden' });
    await press(card.getByRole('button', { name: 'Remind me later', exact: true }));
    await dialog.waitFor();
    await press(dialog.getByRole('button', { name: 'Cancel', exact: true }));
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(await state('commands'), []);
    await press(card.getByRole('button', { name: 'Remind me later', exact: true }));
    await dialog.locator('input').fill('2020-01-01T09:00');
    await press(dialog.getByRole('button', { name: 'Snooze', exact: true }));
    await dialog.getByText('Choose a valid time within the next 365 days.').waitFor();
    await press(dialog.getByRole('button', { name: /^In 1 hour/ }));
    await saved();
    assert.match(await result.textContent(), /^Snoozed until \w{3} \d{1,2}:\d{2}\s[AP]M$/);
    const [snooze] = await state('commands');
    assert.equal(snooze.kind, 'ask.snooze');
    assert(snooze.args.until_ms - Date.now() > 59 * 60000);
    assert.deepEqual(snooze.expected, { authority: choice.expected.authority });

    await open('text');
    assert.equal(await card.getByRole('button').count(), 1);
    await press(card.getByRole('button', { name: 'Answer in your own words', exact: true }));
    const field = page.getByRole('textbox', { name: 'Answering Rowan’s Ask' });
    await field.waitFor();
    assert(await field.evaluate(el => el === document.activeElement));
    assert.deepEqual(await state('replyIds'), ['m-garden']);
    await field.fill('Use the south wall.');
    await press(page.getByRole('button', { name: 'Send', exact: true }));
    await page.getByText('Couldn’t save your reply. Your writing is kept.').waitFor();
    assert.equal(await field.inputValue(), 'Use the south wall.');
    assert(await mark.isVisible());
    await press(page.getByRole('button', { name: 'Send', exact: true }));
    await saved();
    assert.equal(await result.textContent(), 'You answered');
    assert.deepEqual(await state('results'), [{ message_id: 'r-written', body: 'Use the south wall.',
      answered_ask: { id: 'm-garden' } }]);
    if (width === 1440) {
      for (const [mode, draft] of [['text', 'Should we use the south wall?'], ['permission', 'Use the south wall.']]) {
        await open(mode);
        await press(card.getByRole('button', { name: 'Answer in your own words', exact: true }));
        await page.getByRole('textbox').fill(draft);
        await press(page.getByRole('button', { name: 'Send', exact: true }));
        await page.getByText('Couldn’t save your reply. Your writing is kept.').waitFor();
        await press(page.getByRole('button', { name: 'Send', exact: true }));
        await page.getByText('Answer saved.', { exact: true }).waitFor();
        assert(await mark.isVisible());
        assert.equal(await result.count(), 0);
        assert.deepEqual(await state('results'), [{ message_id: 'r-written', body: draft }]);
      }
    }

    await open('refusal');
    await press(options.first());
    await page.getByText('Couldn’t save your answer. Try again.').waitFor();
    assert(await mark.isVisible());
    assert.equal(await options.first().getAttribute('aria-pressed'), 'false');
    await press(options.nth(1));
    await saved();
    const [refused, accepted] = await state('commands');
    assert.notEqual(refused.operation_id, accepted.operation_id);
    assert.deepEqual(accepted.args, { ordinal: 1 });

    for (const mode of ['lost', 'wrong']) {
      await open(mode);
      await press(options.first());
      await saved();
      const [request] = await state('commands');
      assert.equal((await state('commands')).length, 1);
      assert.deepEqual(await state('reads'), [{ name: 'operation', operation_id: request.operation_id }]);
    }

    await open('uncertain');
    await press(options.first());
    await status.getByText('Couldn’t confirm this update.').waitFor();
    assert.equal(await options.nth(1).getAttribute('aria-disabled'), 'true');
    await press(card.getByRole('button', { name: 'Check and retry', exact: true }));
    await saved();
    const commands = await state('commands');
    assert.equal(commands.length, 2);
    assert.deepEqual(commands[0], commands[1]);
    assert.equal((await state('reads')).length, 2);

    await open('retired');
    await press(options.first());
    await page.waitForFunction(() => typeof window.askFixture.release === 'function');
    await page.evaluate(() => {
      window.askFixture.retire();
      window.askFixture.release();
    });
    await card.waitFor({ state: 'hidden' });
    assert.deepEqual(await state('results'), []);
    await open('deferred-retire');
    await press(options.first());
    await page.waitForFunction(() => typeof window.askFixture.release === 'function');
    await page.evaluate(() => {
      window.askFixture.retire();
      window.askFixture.release();
    });
    await card.waitFor({ state: 'hidden' });
    assert.deepEqual(await state('commands'), []);
    const readingShifts = {};
    for (const mode of ['scrolled', 'scrolled-retry']) {
      await open(mode);
      await press(options.first());
      if (mode === 'scrolled-retry') {
        await status.getByText('Couldn’t confirm this update.').waitFor();
        await press(card.getByRole('button', { name: 'Check and retry', exact: true }));
      }
      await page.waitForFunction(() => typeof window.askFixture.release === 'function');
      const reading = page.getByText('Garden note 12', { exact: true });
      const oldTop = await reading.evaluate(el => {
        document.documentElement.style.overflowAnchor = 'none';
        el.scrollIntoView({ block: 'start', behavior: 'instant' });
        return el.getBoundingClientRect().top;
      });
      assert(await card.evaluate(el => el.getBoundingClientRect().bottom < 0));
      await page.evaluate(() => window.askFixture.release());
      await saved();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const shift = await reading.evaluate(el => el.getBoundingClientRect().top) - oldTop;
      assert.equal(shift, 0, mode + ' moved the reading line');
      readingShifts[mode] = shift;
    }
    assert.deepEqual(visits.failures(), []);
    console.log(JSON.stringify({ browser: name, version: browser.version(), width, touch: phone,
      choicesHeight, permissionHeight, choices: 'passed', permission: 'passed',
      typedReplyFixture: 'passed', snooze: 'passed', replay: 'passed', retirement: 'passed', readingShifts }));
  } finally {
    await context.close();
  }
}

try {
  for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 1280, 390]) await check(browser, name, width);
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
  await once(server, 'close');
}
