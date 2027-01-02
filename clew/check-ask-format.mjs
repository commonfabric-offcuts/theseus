// Check real choice rows, taps and receipts without contacting a link destination.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-for-you.py', import.meta.url)),
  fixture, scratch, '--cards', ...(checkout ? ['--checkout', checkout] : [])], { stdio: ['pipe', 'pipe', 'inherit'] });
const stopped = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();

async function inspect(browser, width, { origin, instance }, { message, options }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390, engine = browser.browserType().name();
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
    isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const press = button => phone ? button.tap() : button.click();
  const commands = [], errors = [], reads = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url() === origin + '/api/command') commands.push(request.postDataJSON());
    if (request.url() === origin + '/api/view') reads.push(request.postDataJSON().name);
  });
  await context.route('https://example.com/**', route => route.fulfill({ contentType: 'text/html', body: 'Local sample' }));
  const submitted = () => commands.filter(op => ['message.choose','message.answer','submission.prepare','ask.snooze'].includes(op.kind));
  async function cardCheck(surface, card) {
    await card.waitFor();
    const question = card.locator('.clew-ask-question'), details = card.locator('.clew-ask-description');
    const title = (options.length === 4 ? '@worker is free. ' : '') + 'Which seed swap plan should I hold?';
    assert.equal((await question.innerText()).trim().replace(/\s+/g, ' '), title);
    const facts = (await details.innerText()).trim();
    assert(facts.startsWith(options.length === 3 ? 'The hall is free on both days.' : 'The hall has new opening hours.'));
    assert.doesNotMatch(facts, /Which seed swap/);
    assert.equal(await details.locator('.md-marker').first().evaluate(el => getComputedStyle(el, '::after').width), '5px');
    assert.deepEqual(await details.locator('.md-item strong').allTextContents(), ['Two halves', 'One day']);
    assert.doesNotMatch(await card.innerText(), /\*\*|https?:|@reader|Not this, try another/);
    const choices = card.locator('button:is(.clew-ask-choice,[data-option]):visible');
    const more = card.getByRole('button', { name: 'Show 3 more options', exact: true });
    const shown = options.length === 3 ? options : [options[2]];
    const labels = () => choices.evaluateAll(nodes => nodes.map(b => b.dataset.option ?? b.textContent));
    assert.deepEqual(await labels(), shown);
    assert.equal(await more.count(), options.length === 3 ? 0 : 1);
    await page.evaluate(() => document.fonts.ready);
    if (CLEW_PICTURES) {
      await card.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      if (surface === 'for-you') await page.screenshot({
        path: join(CLEW_PICTURES, [engine, width, 'page', options.length].join('-') + '.png'),
      });
      await card.screenshot({ path: join(CLEW_PICTURES, [engine, width, surface, options.length].join('-') + '.png') });
    }
    for (const [block, name, path] of [[question, 'seed swap', 'swap'], [details, 'Mill Lane Hall', 'hall']]) {
      const link = block.getByRole('link', { name, exact: true });
      assert(await link.evaluate(a => {
        const style = getComputedStyle(a);
        return style.textDecorationLine.includes('underline') && +style.fontWeight === 600 &&
          style.color === getComputedStyle(a.parentElement).color;
      }));
      const [popup] = await Promise.all([page.waitForEvent('popup'), press(link)]);
      await popup.waitForURL('https://example.com/' + path);
      assert(await popup.evaluate(() => !opener));
      await popup.close();
      assert(await card.isVisible());
      assert.deepEqual(submitted(), []);
    }
    if (options.length > 3) {
      const before = [reads.length, commands.length];
      if (surface === 'team' && width === 1440) {
        await choices.first().press('ArrowDown');
        assert(await more.evaluate(el => el === document.activeElement));
      }
      if (phone) await more.tap();
      else if (width === 1280) await more.dblclick();
      else await more.press('Enter');
      assert.deepEqual(await labels(), [options[2], options[0], options[1], options[3]]);
      assert.equal(await more.count(), 0);
      assert(await choices.nth(1).evaluate(el => el === document.activeElement));
      if (surface === 'team' && width === 1440) {
        await page.keyboard.press('ArrowUp');
        assert(await choices.first().evaluate(el => el === document.activeElement));
        await page.keyboard.press('ArrowDown');
        assert(await choices.nth(1).evaluate(el => el === document.activeElement));
      }
      assert.deepEqual([reads.length, commands.length], before);
      if (CLEW_PICTURES) await card.screenshot({
        path: join(CLEW_PICTURES, [engine, width, surface, 'expanded'].join('-') + '.png'),
      });
    }
    const fits = await choices.evaluateAll(buttons => buttons.every((button, index) => {
      const rect = button.getBoundingClientRect();
      return button.scrollWidth <= button.clientWidth + 1 && button.scrollHeight <= button.clientHeight + 1 &&
        rect.left >= 0 && rect.right <= innerWidth + 1 &&
        (!index || buttons[index - 1].getBoundingClientRect().bottom <= rect.top);
    }));
    assert(fits, surface + ' should wrap each choice in its own row');
    return choices;
  }
  try {
    await page.goto(origin + '/clew/?topic=orchard&message=' + message);
    await page.locator('#reply[data-journal=ready] textarea').waitFor({ state: 'attached' });
    const cover = page.locator('#thread-asks #ask-' + message + ' .clew-ask');
    await cardCheck('cover', cover);
    await press(page.locator('.open-team:visible'));
    await press(page.locator('#team-list a[href*="view=agents"]:visible'));
    await cardCheck('team', page.locator('[data-agent-card-ask="' + message + '"]'));
    await page.keyboard.press('Escape');
    await page.locator('#clew-team-cards').waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await page.locator('#team-list').waitFor({ state: 'hidden' });
    await press(page.locator('#for-you'));
    const row = page.locator('#for-you-dialog [data-message="' + message + '"] .clew-ask');
    const slot = page.locator('#for-you-dialog article[data-message="' + message + '"]').locator('..');
    await slot.waitFor();
    const line = slot.locator('.for-you-line-button');
    if (await line.isVisible()) await press(line);
    const choices = await cardCheck('for-you', row);
    await press(choices.nth(options.length === 4 ? 2 : 1));
    await row.waitFor({ state: 'detached' });
    assert.deepEqual(submitted().map(op => [op.kind, op.target.message_id, op.args.ordinal]),
      [['message.choose', message, 1]]);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, choices: options.length, links: 6, nativeTap: phone }));
  } catch (error) {
    console.error({ engine, width, choices: options.length, errors, reads, commands: commands.map(op => op.kind),
      visible: (await page.locator('body').innerText()).slice(0, 650) });
    throw error;
  } finally {
    await context.close();
  }
}

try {
  let first = true;
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [390, 1280, 1440]) {
        if (!first) host.stdin.write('fresh\n');
        first = false;
        const board = JSON.parse((await lines.next()).value);
        for (const card of board.cards) await inspect(browser, width, board, card);
      }
    } finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  await stopped;
}
