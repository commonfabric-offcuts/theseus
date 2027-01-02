// Cover projections and receipts are synthetic and confined to the loopback fixture.
import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_CAPTURE_DIR } = process.env;
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

const root = 'm-' + '1'.padStart(32, '0');
const now = 'Check the [rail drawing](https://example.org/rail) and mark both ends of the board before we cut.';
const steps = '| Slot | Work |\n|---|---|\n| Now | ' + now +
  ' |\n| Next | Hang the painted rails and check that the gate still swings clear of the oak shelf. |';

function sample(long) {
  const sections = [{ key: 'how', text: steps }];
  if (long) sections.push(
    { key: 'what', text: '| Area | Change | Who will check |\n|---|---|---|\n' +
      '| South wall | Leave room for the gate to open. | Maple and Rowan will test both hinges. |\n' +
      '| Oak shelf | Cut the board to 60 cm. | Rowan |' },
    { key: 'when', text: 'Before the first rain.' }, { key: 'log', text: 'The hinges arrived.' });
  if (long) sections[0].text += '\n\nUse the old hinges.';
  return { root_id: root, by: 'maple', at_ms: new Date().setHours(9, 21, 0, 0),
    birth: { nature: 'Question', done_when: 'Both rails are in place and the gate swings freely.' },
    stands: 'The rail by the south wall needs two more boards before we can paint it and hang the old gate.', sections };
}

async function exercise(browser, origin, engine, width, update) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: width === 390, hasTouch: width === 390, colorScheme: 'dark' });
  page.setDefaultTimeout(7000);
  const requests = [];
  const cover = page.locator('#thread-cover'), held = page.locator('.held-title');
  const capture = async n => {
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (CLEW_CAPTURE_DIR) await page.screenshot({ path: join(CLEW_CAPTURE_DIR, engine + '-p' + n + '-' + width + '.png') });
  };
  // Keep native observation and capture the title crossing in each direction.
  // A fast Rename exit can deliver both positions in one callback.
  if (width === 1280) await page.addInitScript(() => {
    let inline, away;
    window.IntersectionObserver = class extends IntersectionObserver {
      constructor(callback, options) {
        super((entries, source) => {
          callback(entries, source);
          const entry = entries.at(-1);
          if (entry.target.id !== 'thread-head') return;
          if (entry.intersectionRatio === 1) inline = entry;
          if (entry.boundingClientRect.bottom < 0) away = entry;
          window.replayTitle = () => {
            const held = document.getElementById('held');
            callback([away, inline], source);
            const atTop = held.hidden;
            callback([inline, away], source);
            return [atTop, held.hidden];
          };
        }, options);
      }
    };
  });
  const visits = watchPage(page);
  let long = false, structured = false, available = true, destination;
  await page.route(origin + '/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name !== 'topic_opening' || args.topic_id !== 'orchard') return route.continue();
    const response = await route.fetch(), json = await response.json();
    json.feed = expandPositions(json.feed);
    const feed = json.feed, first = feed.items[0], reply = feed.items.at(-1);
    destination ??= reply.id;
    const facts = { name: { text: 'While the garden bed waits' }, cover: sample(long), cover_revision: 4 };
    if (structured) facts.cover.stands += '\n\n- **Paint** the rails.\n- Fit the gate.\n\n' +
      '| Part | Count |\n|---|---|\n| Hinges | 2 |';
    if (!available) facts.cover = null;
    json.header.topic.title = 'Today';
    feed.items = Array.from({ length: 22 }, (_, i) => ({
      ...first, seq: i + 1, id: i === 21 ? destination : 'm-' + (i + 1).toString().padStart(32, '0'),
      // Keep enough unfolded rows for a timestamp to cross the desktop title.
      author_id: i % 2 ? 'maple' : 'rowan', author_kind: 'agent', unread: i > 10,
      sent_ms: new Date().setHours(8, 20 + i, 0, 0), reply_to: i ? root : null,
      reply_basis: null, preview: false, body: (i % 2 ? 'The gate is ready for paint.' : 'Two more boards will fit by the garden wall.'),
      acts: { ...first.acts, ...(i ? {} : facts) },
      stack_position: { ...first.stack_position, ...facts, root_id: root, member_count: 22 },
    }));
    feed.newest_seq = 22;
    feed.dossiers = [{ root_id: root, message_cursor: null }];
    await route.fulfill({ response, json });
  });
  await page.route(origin + '/api/command', async route => {
    const request = route.request().postDataJSON();
    if (request.kind !== 'stack.cover_refresh') return route.continue();
    requests.push(request);
    const { instance_id, operation_id, kind } = request;
    await route.fulfill({ json: { instance_id, operation_id, kind, status: 'committed', recorded: true,
      result: { refresh: { state: 'pending', operation_id }, refresh_revision: 1 } } });
  });
  try {
    async function open() {
      await visits.goto(origin + '/clew/?topic=orchard' + (long ? '&view=long' : ''));
      await cover.waitFor();
      await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
      await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await cover.locator('.cover-now a').textContent(), 'rail drawing');
      const a = await cover.locator('.cover-now').boundingBox();
      const b = await cover.locator('.cover-next').boundingBox();
      assert(width === 390 ? a.y + a.height < b.y : a.y === b.y && a.x < b.x);
    }
    async function leave() {
      const other = page.locator('#outline a:not([aria-current])').first();
      if (!await other.isVisible()) {
        const topics = await held.isVisible() ? '.held-back' : '#phone-nav [aria-controls="topic-panel"]';
        await page.locator(topics).click();
      }
      await other.click();
      await cover.waitFor({ state: 'hidden' });
      assert.equal(await cover.textContent(), '');
      assert.equal(await held.getAttribute('aria-expanded'), null);
    }
    const layout = {};
    async function atTop(label) {
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      const metrics = await page.evaluate(() => ({
        scrollY, spacer: document.querySelector('#reading-adjust').getBoundingClientRect().height,
        gap: document.querySelector('.stack-run').getBoundingClientRect().top -
          document.querySelector('#thread-cover').getBoundingClientRect().bottom,
      }));
      layout[label] = metrics;
      assert.deepEqual(metrics, { scrollY: 0, spacer: 0, gap: 26 }, label);
    }
    structured = true;
    await open();
    for (const selector of ['.md-list', '.md-table td']) {
      const style = await cover.locator('.cover-stands ' + selector).first().evaluate(el => {
        const css = getComputedStyle(el);
        return [css.fontSize, css.fontWeight, css.color];
      });
      assert.deepEqual(style, ['15px', '400', 'rgb(163, 174, 172)']);
    }
    assert.equal(await cover.locator('.md-list strong').evaluate(el => getComputedStyle(el).color), 'rgb(243, 244, 241)');
    await atTop('long');
    await capture('3-list');
    structured = false;
    await update();
    await cover.locator('.md-list').waitFor({ state: 'detached' });
    await atTop('liveShort');
    structured = true;
    await update();
    await cover.locator('.md-list').waitFor();
    await atTop('liveLong');
    structured = false;
    await open();
    assert.equal(await cover.getByRole('tab').count(), 0);
    await atTop('reopenShort');
    await capture(3);
    await leave();
    await visits.goBack();
    await cover.waitFor();
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await atTop('back');
    available = false;
    await update();
    await cover.waitFor({ state: 'hidden' });
    available = true;
    await update();
    await cover.waitFor();
    await atTop('late');
    await page.locator('.stack-run').click();
    const nearEnd = page.locator('.message-card .message-words').last();
    await nearEnd.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await held.waitFor();
    assert(await cover.evaluate(el => el.getBoundingClientRect().bottom < 0));
    const start = (await nearEnd.boundingBox()).y;
    structured = true;
    await update();
    await cover.locator('.md-list').waitFor();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    layout.offscreenShift = (await nearEnd.boundingBox()).y - start;
    assert(Math.abs(layout.offscreenShift) < 1);
    structured = false;
    long = true;
    await open();
    assert.equal(await cover.getByRole('tab').count(), 4);
    const what = cover.getByRole('tab', { name: 'What' });
    assert.equal(await cover.getByRole('tabpanel').count(), 0);
    await capture('3-tabs');
    await what.click();
    assert.equal(await cover.getByRole('row').count(), 3);
    await atTop('opened');
    await capture(4);
    await what.click();
    assert.equal(await cover.getByRole('tabpanel').count(), 0);
    await atTop('closed');
    await what.press('ArrowRight');
    assert.equal(await cover.getByRole('tabpanel').innerText(), 'Use the old hinges.');
    await page.keyboard.press('End');
    assert.match(await cover.getByRole('tabpanel').innerText(), /hinges arrived/);
    await page.keyboard.press('Home');
    assert.equal(await what.getAttribute('aria-selected'), 'true');
    structured = true;
    await update();
    await cover.locator('.md-list').waitFor();
    assert(await what.evaluate(el => el === document.activeElement), 'A live cover edit lost keyboard focus');
    assert.equal(await what.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('ArrowRight');
    assert.equal(await cover.getByRole('tabpanel').innerText(), 'Use the old hinges.');
    await page.keyboard.press('Home');
    const panel = cover.getByRole('tabpanel');
    await panel.evaluate(el => el.focus({ preventScroll: true }));
    structured = false;
    await update();
    await cover.locator('.md-list').waitFor({ state: 'detached' });
    assert(await panel.evaluate(el => el === document.activeElement), 'A live cover edit lost panel focus');
    await atTop('edited');
    await page.locator('.message-card').last().evaluate(el => el.scrollIntoView({ block: 'center' }));
    await held.waitFor();
    assert.equal(await held.textContent(), 'While the garden bed waits');
    if (width === 1280) {
      const hidden = await page.evaluate(() => window.replayTitle());
      assert.deepEqual(hidden, [true, false], 'The last title position in each batch controls the held menu');
    }
    const line = await held.boundingBox();
    assert(line.y >= 0 && line.y < 200);
    if (width === 390) {
      const back = await page.locator('.held-back').boundingBox();
      assert(back.width >= 44);
      assert(back.height >= 44);
      assert(await page.locator('.held-back .held-topic').isVisible());
    }
    await capture(8);
    // Put a real timestamp under the sticky title, including its left gutter.
    const prior = await page.evaluate(() => scrollY);
    const covered = await page.evaluate(async () => {
      const bar = document.querySelector('#clew > .held-header') || document.querySelector('.held-line');
      const bounds = bar.getBoundingClientRect();
      const y = bounds.top + bounds.height / 2;
      const stamp = [...document.querySelectorAll('.message-card .message-link')].reverse().find(node => {
        const rect = node.getBoundingClientRect();
        return rect.width && rect.bottom < 0 && rect.top + scrollY > bounds.bottom;
      });
      if (!stamp) return 'no timestamp';
      const box = stamp.getBoundingClientRect();
      scrollBy(0, box.top + box.height / 2 - y);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const after = stamp.getBoundingClientRect();
      if (after.top > y || after.bottom < y) return 'timestamp missed the title';
      return bar.contains(document.elementFromPoint(after.left + after.width / 2, y));
    });
    await capture('8-time');
    assert.equal(covered, true, 'A message time must scroll behind the title');
    await page.evaluate(y => scrollTo(0, y), prior);

    const drop = page.locator('#cover-drop');
    const side = page.locator('#cover-side');
    const keep = drop.locator('[data-keep]');
    const field = page.locator('#inline-writing-body');
    await field.fill('Leave the gate open.');
    await field.blur();
    const first = await page.evaluate(() => {
      const inset = document.querySelector('.held-line').getBoundingClientRect().bottom;
      return [...document.querySelectorAll('.message-card')].find(row => {
        const rect = row.querySelector('.message-words').getBoundingClientRect();
        return rect.height && rect.bottom > inset && rect.top < innerHeight;
      }).dataset.id;
    });
    const message = page.locator('[data-id="' + first + '"] .message-words');
    const top = async () => (await message.boundingBox()).y;
    const y = await top();
    const end = page.locator('.message-card .message-words').last();
    const last = (await end.boundingBox()).y;
    async function sameLine() {
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      assert(Math.abs(await top() - y) < 1.1, 'Reading line moved from ' + y + ' to ' + await top());
      // Docking changes line breaks. Opening the drop-down or returning
      // to the original width must also leave the last message in place.
      if (!await side.isVisible()) assert(Math.abs((await end.boundingBox()).y - last) < 1.1);
      assert.equal(await field.inputValue(), 'Leave the gate open.');
      assert.equal(await page.locator('#thread-cover').count(), 1);
      assert.equal(await what.getAttribute('aria-selected'), 'true');
    }
    await held.click();
    await drop.waitFor();
    assert.equal(await held.getAttribute('aria-expanded'), 'true');
    assert.equal(await keep.isVisible(), width >= 1200);
    const actions = await drop.locator('.cover-actions').boundingBox();
    assert(actions.y + actions.height < 800);
    await sameLine();
    await what.click();
    await capture(19);
    await what.click();
    const firstRow = await cover.getByRole('row').first().boundingBox();
    assert(firstRow.y + firstRow.height <= actions.y, 'The opened table is clipped by the action bar');
    await sameLine();
    await capture('19-open');
    await page.keyboard.press('Escape');
    await drop.waitFor({ state: 'hidden' });
    assert(await held.evaluate(el => el === document.activeElement));
    await sameLine();
    await held.click();
    await drop.locator('[data-dismiss]').click();
    await sameLine();
    await held.click();
    await page.mouse.click((await page.locator('#clew').boundingBox()).x + 5, width === 390 ? 730 : 840);
    await drop.waitFor({ state: 'hidden' });
    await sameLine();
    await held.click();
    if (width >= 1200) {
      await keep.click();
      await side.waitFor();
      await sameLine();
      const rect = await side.boundingBox();
      assert(rect.x >= (await field.boundingBox()).x + (await field.boundingBox()).width);
      assert(rect.x + rect.width <= width);
      const credit = await side.locator('.cover-credit').boundingBox();
      const refresh = await side.locator('.cover-refresh').boundingBox();
      assert.equal(credit.y + credit.height / 2, refresh.y + refresh.height / 2);
      await capture('20-open');
      await what.click();
      await capture(20);
      await what.click();
      await side.getByRole('button', { name: 'Show threads' }).click();
      await side.waitFor({ state: 'hidden' });
      await sameLine();
      await capture(22);
      await held.click();
      await keep.click();
      await side.waitFor();
      await what.focus();
      await page.setViewportSize({ width, height: 639 });
      await side.waitFor({ state: 'hidden' });
      assert(await held.evaluate(el => el === document.activeElement), 'Closing the side cover lost keyboard focus');
      assert.equal(await field.inputValue(), 'Leave the gate open.');
      await page.setViewportSize({ width, height: 900 });
      await held.click();
      await keep.click();
      await side.waitFor();
      await field.evaluate(el => el.focus({ preventScroll: true }));
      await page.setViewportSize({ width: 390, height: 844 });
      await side.waitFor({ state: 'hidden' });
      await page.locator('#cover-home #thread-cover').waitFor();
      assert(await field.evaluate(el => el === document.activeElement), 'Closing the side cover took draft focus');
      assert.equal(await field.inputValue(), 'Leave the gate open.');
      await page.setViewportSize({ width, height: 900 });
      await page.waitForFunction(w => innerWidth === w && parseFloat(getComputedStyle(
        document.querySelector('#clew')).getPropertyValue('--held-top')) > 0, width);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
      layout.afterResize = await page.evaluate(() => ({
        y: scrollY, title: document.querySelector('#thread-title').getBoundingClientRect().top,
        held: !document.querySelector('#held').hidden,
      }));
      assert(layout.afterResize.held, JSON.stringify(layout.afterResize));
      await held.click();
    }
    await drop.locator('[data-go]').click();
    await held.waitFor({ state: 'hidden' });
    await page.locator('#cover-home #thread-cover').waitFor();
    assert.equal(await held.getAttribute('aria-expanded'), 'false');
    if (width >= 1200) {
      // Pin as soon as the title crosses the header, with part of the
      // inline cover still visible. There must be no phantom spacer.
      await cover.evaluate(el => el.scrollIntoView({ block: 'start' }));
      await held.waitFor();
      assert(await cover.evaluate(el => el.getBoundingClientRect().bottom > 200));
      await held.click();
      await keep.click();
      await side.waitFor();
      assert(await page.locator('#reading-adjust').evaluate(el => el.getBoundingClientRect().height < 1));
      await page.evaluate(() => scrollTo(0, 0));
      await held.waitFor({ state: 'hidden' });
      await side.getByRole('button', { name: 'Show threads' }).click();
      assert.equal(await page.evaluate(() => scrollY), 0);
    }
    await cover.locator('.cover-refresh').click();
    await cover.getByRole('button', { name: 'Requested' }).waitFor();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].target.message_id, root);
    assert.equal(requests[0].expected.cover_revision, 4);
    await leave();
    assert.deepEqual(visits.failures(), []);
    console.log(JSON.stringify({ engine, version: browser.version(), width, tabs: 4, heldTop: line.y, refresh: requests.length, layout }));
  } catch (error) {
    console.error(visits.failures(), await page.locator('body').innerText().then(text => text.slice(0, 400)));
    throw error;
  } finally { await page.close(); }
}
for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'cover-'));
  const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const { origin, instance } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const width of [1440, 1280, 390]) await exercise(browser, origin, engine.name(), width, async () => {
      host.stdin.write('orchard\n');
      assert.equal(JSON.parse((await lines.next()).value).topic, 'orchard');
    });
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
