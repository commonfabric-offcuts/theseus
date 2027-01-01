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

async function inspect(browser, width, { origin, instance }, { message, options, sent, revision }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390, engine = browser.browserType().name();
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 960 },
    isMobile: phone, hasTouch: phone, colorScheme: 'dark', timezoneId: 'UTC' });
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  // Exercise both sides of midnight even when the host clock changes during the run.
  const yesterday = revision === 2;
  const example = yesterday ? 'edited' : options.length;
  await page.clock.setFixedTime(sent + (yesterday ? 86_400_000 : 0));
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
    if (surface === 'team') {
      const line = await card.locator('.agent-card-message-meta').innerText();
      assert.equal(line.match(/\d+:\d{2}/g)?.length, 1);
      assert.equal(await card.locator('.clew-ask time').count(), 0);
    } else if (surface === 'for-you') {
      assert.equal(await card.locator('xpath=ancestor::*[@data-message][1]//time').count(), 1);
      assert.equal(await card.locator('time').count(), 0);
    }
    const question = card.locator('.clew-ask-question'), details = card.locator('.clew-ask-description');
    const title = (options.length === 4 ? '@worker is free. ' : '') + 'Which seed swap plan should I hold?';
    assert.equal((await question.innerText()).trim().replace(/\s+/g, ' '), title);
    const links = [[question, 'seed swap', 'swap']];
    if (revision === 2) {
      assert.equal(await details.count(), 0);
      assert.doesNotMatch(await card.innerText(), /opening hours|Mill Lane Hall/);
    } else {
      const facts = (await details.innerText()).trim();
      assert(facts.startsWith(options.length === 3 ? 'The hall is free on both days.' : 'The hall has new opening hours.'));
      assert.doesNotMatch(facts, /Which seed swap/);
      assert.equal(await details.locator('.md-marker').first().evaluate(el => getComputedStyle(el, '::after').width), '5px');
      assert.deepEqual(await details.locator('.md-item strong').allTextContents(), ['Two halves', 'One day']);
      links.push([details, 'Mill Lane Hall', 'hall']);
    }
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
        path: join(CLEW_PICTURES, [engine, width, 'page', example].join('-') + '.png'),
      });
      await card.screenshot({ path: join(CLEW_PICTURES, [engine, width, surface, example].join('-') + '.png') });
    }
    for (const [block, name, path] of links) {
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
        path: join(CLEW_PICTURES, [engine, width, surface, example, 'expanded'].join('-') + '.png'),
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
    await cover.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const original = page.locator('.message-card[data-id="' + message + '"] .message-link time');
    const stamp = cover.locator('time');
    assert.equal(await stamp.count(), 1);
    assert.equal(await stamp.getAttribute('datetime'), new Date(sent).toISOString());
    const clock = await original.innerText();
    assert.equal(await stamp.innerText(), clock);
    assert.equal((await cover.ariaSnapshot()).split(clock).length - 1, 1);
    assert.deepEqual(await cover.locator('.message-day:visible').allTextContents(), yesterday ? ['Yesterday'] : []);
    if (!yesterday) {
      // A tab left open overnight should repaint its day without replacing
      // the focused control or changing the original message time.
      const control = cover.getByRole('button', { name: 'Remind me later', exact: true });
      await control.focus();
      await page.clock.setFixedTime(sent + 86_400_000);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      assert.deepEqual(await cover.locator('.message-day:visible').allTextContents(), ['Yesterday']);
      assert.equal(await stamp.innerText(), clock);
      assert(await control.evaluate(el => document.activeElement === el));
      await page.clock.setFixedTime(sent);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      assert.equal(await cover.locator('.message-day:visible').count(), 0);
      await control.evaluate(el => el.blur());
    }
    const clockStyle = el => {
      const style = getComputedStyle(el);
      return [style.fontFamily, style.fontSize, style.lineHeight, style.fontWeight, style.fontVariantNumeric];
    };
    assert.deepEqual(await stamp.evaluate(clockStyle), await original.evaluate(clockStyle));
    const first = await cover.boundingBox();
    const time = await stamp.boundingBox(), byline = await cover.locator('.clew-ask-author').boundingBox();
    assert(Math.abs(time.y + time.height / 2 - byline.y - byline.height / 2) <= 1);
    assert(time.x >= 0 && time.x + time.width <= byline.x);
    const source = await original.boundingBox();
    async function checkClockPosition() {
      const card = await cover.boundingBox();
      const panel = await page.locator('#thread-cover').boundingBox();
      assert(Math.abs(card.x - panel.x) <= 1);
      assert(Math.abs(card.x + card.width - panel.x - panel.width) <= 1);
      const inset = await cover.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft));
      const x = (await stamp.boundingBox()).x;
      assert(Math.abs(x - (phone ? card.x + inset : source.x)) <= 1);
    }
    await checkClockPosition();
    assert(Math.abs(time.width - source.width) <= 1);
    const links = await cover.locator('.clew-ask-links button').evaluateAll(nodes =>
      nodes.map(node => node.getBoundingClientRect().toJSON()));
    assert.equal(links.length, 2);
    assert(links.every(box => box.left >= first.x && box.right <= first.x + first.width + 1));
    assert(links[1].top >= links[0].bottom || links[1].left >= links[0].right);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    assert.deepEqual(await cover.boundingBox(), first);
    if (CLEW_PICTURES) {
      await cover.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.screenshot({
        path: join(CLEW_PICTURES, [engine, width, example, yesterday ? 'yesterday' : 'today'].join('-') + '.png'),
      });
    }
    const reminder = cover.getByRole('button', { name: 'Remind me later', exact: true });
    for (let i = 0; i < 2; i++) {
      await press(reminder);
      const menu = page.getByRole('dialog', { name: 'Snooze until' });
      await menu.waitFor();
      assert.equal(await menu.locator('.clew-ask-preset').count(), 4);
      await press(menu.getByRole('button', { name: 'Cancel' }));
      await menu.waitFor({ state: 'detached' });
    }
    assert.deepEqual(submitted(), []);
    await cardCheck('cover', cover);
    // The cover moves the same card into the drop-down and the wide side pane.
    await page.evaluate(() => {
      document.activeElement?.blur();
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
    });
    const held = page.locator('#held .held-title');
    await held.waitFor();
    await press(held);
    const dropped = page.locator('#cover-drop #ask-' + message + ' time');
    await dropped.waitFor();
    assert.equal(await dropped.innerText(), clock);
    await checkClockPosition();
    if (CLEW_PICTURES) await page.screenshot({
      path: join(CLEW_PICTURES, [engine, width, example, 'drop'].join('-') + '.png'),
    });
    if (phone) await press(page.locator('#cover-drop [data-dismiss]'));
    else {
      await press(page.locator('#cover-drop [data-keep]'));
      const side = page.locator('#cover-side #ask-' + message + ' time');
      await side.waitFor();
      const pane = await page.locator('#cover-side').boundingBox();
      assert.equal(await side.innerText(), clock);
      assert((await side.boundingBox()).x >= pane.x);
      if (CLEW_PICTURES) await page.screenshot({
        path: join(CLEW_PICTURES, [engine, width, example, 'side'].join('-') + '.png'),
      });
      await press(page.locator('#cover-side .cover-side-bar button'));
    }
    assert.equal(await cover.locator('time').count(), 1);
    await press(page.locator('.open-team:visible'));
    await press(page.locator('#team-list a[href*="view=agents"]:visible'));
    await cardCheck('team', page.locator('[data-agent-card-ask="' + message + '"]'));
    await page.keyboard.press('Escape');
    await page.locator('#clew-team-cards').waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await page.locator('#team-list').waitFor({ state: 'hidden' });
    await press(page.locator('#for-you'));
    const row = page.locator('#for-you-dialog [data-message="' + message + '"] .clew-ask');
    const choices = await cardCheck('for-you', row);
    assert.equal(await choices.nth(options.length === 4 ? 2 : 1).textContent(), 'Later');
    await press(row.getByRole('button', { name: 'Later', exact: true }));
    await row.waitFor({ state: 'detached' });
    assert.deepEqual(submitted().map(op => [op.kind, op.target.message_id, op.args.ordinal]),
      [['message.choose', message, 1]]);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, choices: options.length, links: revision === 2 ? 3 : 6, nativeTap: phone,
      day: yesterday ? 'yesterday' : 'today', revision, clock, remindersCanceled: 2, answer: 'Later' }));
  } catch (error) {
    console.error({ engine, width, choices: options.length, errors, reads, commands: commands.map(op => op.kind),
      layout: await page.evaluate(() => ({ scrollY, height: document.documentElement.scrollHeight,
        messages: document.querySelectorAll('.message-card').length, active: document.activeElement?.className })),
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
        assert.deepEqual(board.cards.map(c => [c.options.length, c.revision]), [[3, 1], [4, 1], [4, 2]]);
        // Team shows only the two newest pending Asks. Each visit answers
        // one, making the next older Ask visible on the following visit.
        for (const card of board.cards.reverse()) await inspect(browser, width, board, card);
      }
    } finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  await stopped;
}
