// Functional checks on a disposable loopback board. No timings or speed verdict.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

for (const sheet of ['messages', 'clew', 'pinned-pieces']) {
  const css = await readFile(join(checkout, 'clew/public', sheet + '.css'), 'utf8');
  assert.doesNotMatch(css, /:has\(/i, sheet);
}

const defects = [];
const close = (a, b) => Math.abs(a - b) <= 1;

async function exercise(engine, browser, width) {
  const dir = await mkdtemp(join(scratch, 'tables-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-tables.py', import.meta.url)),
    fixture, checkout, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const phone = width === 390;
  const check = (ok, label, detail) => {
    if (!ok) defects.push([engine.name(), width, label, detail]);
  };
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 980 },
    reducedMotion: 'reduce', hasTouch: phone, isMobile: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(6500);
  const find = css => page.locator(css), entry = find('#open-pins'), gallery = find('#pins-gallery');
  const cards = gallery.locator('.pins-card');
  const press = node => phone ? node.tap() : node.click();
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const capture = async name => {
    await frame();
    if (process.env.CLEW_PICTURES) await page.screenshot({
      path: join(process.env.CLEW_PICTURES, [engine.name(), width, name].join('-') + '.png'),
    });
  };
  const measure = async (el, name) => {
    const info = await el.evaluate(node => {
      const table = node.querySelector('table');
      const wrap = table.closest('.md-table-wrap');
      const box = node.getBoundingClientRect();
      const lines = el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return new Set([...range.getClientRects()].filter(r => r.width).map(r => Math.round(r.top))).size;
      };
      const cells = [...table.querySelectorAll('th, td')];
      return {
        width: box.width, right: box.right, scroll: wrap.scrollWidth - wrap.clientWidth,
        aligned: cells.every(cell => getComputedStyle(cell).verticalAlign === 'top'),
        intact: cells.every(cell => getComputedStyle(cell).overflowWrap === 'normal'),
        bold: [...table.querySelectorAll('th')].every(cell => Number(getComputedStyle(cell).fontWeight) >= 600),
        last: [...table.rows[table.rows.length - 1].cells].every(cell => !parseFloat(getComputedStyle(cell).borderBottomWidth)),
        eta: [...table.querySelectorAll('td:last-child .md-cell')].map(lines),
        first: table.querySelector('th .md-cell').getBoundingClientRect().left,
        text: node.querySelector('.message-words > :first-child')?.getBoundingClientRect().left,
        rows: [...table.rows].map(row => Math.max(...[...row.querySelectorAll('.md-cell')].map(lines))),
      };
    });
    for (const key of ['aligned', 'intact', 'bold', 'last']) check(info[key], name + ' ' + key, info);
    check(info.eta.every(n => n === 1), name + ' short values', info.eta);
    console.log(name, info.width, 'overflow', info.scroll, 'lines', info.rows);
    return info;
  };
  const scrollTable = async el => el.locator('.md-table-wrap').evaluate(wrap => {
    wrap.scrollLeft = wrap.scrollWidth;
    const moved = wrap.scrollLeft > 0;
    wrap.scrollLeft = 0;
    return moved && document.documentElement.scrollWidth <= innerWidth;
  });
  try {
    const data = JSON.parse((await lines.next()).value);
    const { origin, thread, instance } = data;
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    console.log(engine.name(), width);
    await page.addInitScript(({ instance, two, four, intro, quote, mixed }) => {
      sessionStorage.setItem(JSON.stringify(['clew-fold', instance, 'reader', 'orchard']),
        JSON.stringify([[quote, true], [mixed, true], [two, true], [four, true], [intro, 'intro']]));
    }, data);
    const address = origin + '/clew/?topic=orchard&message=' + thread;
    await page.goto(address);
    await find('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready);
    await frame();
    const card = id => find('.message-card[data-id="' + id + '"]');
    const gap = find('#messages .history-gap:visible').last();
    if (!await card(data.two).count() && await gap.isVisible()) await press(gap);
    const run = find('#messages button.stack-run:visible').first();
    if (await run.isVisible()) await press(run);
    await card(data.two).waitFor();
    const reply = await find('#reply .reply-box').boundingBox();
    const normal = phone ? reply.width : Math.min(600, reply.width - 108);
    const plain = await card(data.plain).locator('.message-bubble').boundingBox();
    check(close(plain.width, normal), 'ordinary prose', plain.width);
    for (const kind of ['two', 'four']) {
      const row = card(data[kind]), bubble = row.locator('.message-bubble'), button = row.locator('.message-fold');
      await button.waitFor();
      await bubble.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await capture(kind + '-folded');
      const folded = await bubble.boundingBox(), label = await button.getAttribute('data-label');
      const shown = await row.getAttribute('data-fold-lines');
      await press(button);
      await bubble.locator('table').waitFor();
      await bubble.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await capture(kind + '-open');
      const info = await measure(bubble, kind);
      check(close(info.first, info.text), kind + ' aligns to prose', info);
      check(close(folded.width, info.width), kind + ' stable folded width', [folded.width, info.width, shown]);
      check(info.right <= reply.x + reply.width + 1, 'reply edge', info.right);
      const extra = 1 + info.rows.reduce((a, b) => a + b) - (shown === 'intro' ? 1 : Number(shown));
      check(label === extra + ' more lines', 'fold count', [label, shown, extra, info.rows]);
      if (kind === 'two') check(info.width < 300 && !info.scroll, 'compact table', info);
      else {
        check(width === 1728 ? info.width > normal && info.width < reply.width : close(reply.width, info.width),
          'wide table', [normal, reply.width, info.width]);
        const selected = await bubble.locator('th .md-cell').first().evaluate(cell => {
          const range = document.createRange(), selection = getSelection();
          range.selectNodeContents(cell);
          selection.removeAllRanges();
          selection.addRange(range);
          const value = selection.toString();
          selection.removeAllRanges();
          return value;
        });
        assert.equal(selected, 'Message');
        if (!phone) {
          await bubble.hover();
          const bar = row.locator('.message-bar');
          await bar.waitFor();
          await frame();
          const rect = await bar.boundingBox();
          check(close(rect.x + rect.width, info.right), 'hover bar', [rect, info.right]);
          await bubble.locator('.message-words').dblclick({ position: { x: 25, y: 22 } });
          const reader = find('dialog.room[open] .room-words');
          await reader.locator('table').waitFor();
          await capture('reader');
          check(await reader.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Reader overflow');
          await page.keyboard.press('Escape');
          await find('dialog.fold-reader').waitFor({ state: 'detached' });
          check(await row.evaluate(el => el.contains(document.activeElement)), 'Reader returned focus to message');
        }
      }
      await button.focus();
      await page.keyboard.press('Enter');
      assert.equal(await button.getAttribute('aria-expanded'), 'false');
      check(await button.evaluate(el => el === document.activeElement), 'fold retained focus');
    }
    if (!phone) {
      // Hit-test the part of each popup that covers the following message.
      const row = card(data.four), bubble = row.locator('.message-bubble');
      for (const [action, selector] of [['more', '[role=menu]'], ['react', '.emoji-picker']]) {
        await bubble.evaluate(el => scrollBy(0, el.getBoundingClientRect().top - 230));
        await bubble.hover();
        await row.locator('[data-action=' + action + ']').click();
        const popup = find(selector);
        await popup.waitFor();
        if (action === 'react') await popup.locator('.emoji-category:enabled').last().waitFor();
        await capture(action);
        const next = await card(data.prose).locator('.message-bubble').boundingBox();
        const onTop = await popup.evaluate((el, next) => {
          const box = el.getBoundingClientRect();
          const left = Math.max(box.left, next.x), right = Math.min(box.right, next.x + next.width);
          const top = Math.max(box.top, next.y), bottom = Math.min(box.bottom, next.y + next.height);
          return left < right && top < bottom &&
            el.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
        }, next);
        check(onTop, action + ' above next message', [await popup.boundingBox(), next]);
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'hidden' });
      }
    }
    const prose = await card(data.prose).locator('.message-bubble').boundingBox();
    check(close(prose.width, phone ? reply.width * .88 : normal), 'prose beside a compact table', prose.width);
    for (const id of [data.fence, data.quotedFence]) {
      const bubble = card(id).locator('.message-bubble');
      const fence = await bubble.boundingBox();
      if (id === data.quotedFence) await bubble.locator('.md-quote .md-fence').waitFor();
      check(close(fence.width, phone ? reply.width * .88 : normal), 'long code beside compact table', fence.width);
      check(fence.x >= reply.x - 1 && fence.x + fence.width <= reply.x + reply.width + 1, 'code bounds', fence);
    }
    const intro = card(data.intro), toggle = intro.locator('.message-fold');
    const preview = await intro.locator('.message-bubble').boundingBox();
    assert.equal(await intro.getAttribute('data-fold-lines'), 'intro');
    await press(toggle);
    await intro.locator('table').waitFor();
    const expanded = await intro.locator('.message-bubble').boundingBox();
    if (!phone) check(close(preview.width, expanded.width), 'intro fold width', [preview.width, expanded.width]);
    await press(toggle);
    const wide = card(data.wide).locator('.message-bubble');
    const overflow = await measure(wide, 'wide');
    check(close(overflow.width, reply.width * (phone ? .88 : 1)), 'oversized own message', overflow.width);
    check(await scrollTable(wide), 'oversized word scrolls inside message');
    for (const id of [data.quote, data.mixed]) {
      const row = card(id), bubble = row.locator('.message-bubble');
      const before = await bubble.boundingBox();
      const fold = row.locator('.message-fold');
      if (await fold.count() && await fold.getAttribute('aria-expanded') === 'false') await press(fold);
      const block = bubble.locator('.md-quote');
      await block.locator('table').waitFor();
      await measure(block, 'quoted');
      const after = await bubble.boundingBox();
      check(close(before.width, after.width) && (phone ? close(after.width, reply.width * .88) :
        after.width > normal && after.width <= reply.width + 1), 'quoted width', [before.width, after.width]);
    }
    for (const state of ['alone','group']) {
      if (state === 'group') {
        host.stdin.write('add\n');
        assert.equal((await lines.next()).value, 'added');
        await cards.nth(2).waitFor();
      }
      if (state === 'alone') await press(entry);
      await gallery.locator('.topic-tabs [aria-current=page]#open-pins').waitFor();
      const pin = cards.filter({has:find('.md-table')});
      await pin.locator('table').waitFor();
      await capture('pin-' + state);
      const info = await measure(pin, state), grid = await gallery.locator('.pins-grid').boundingBox();
      check(close(info.width, grid.width), state + ' spans grid', [info.width, grid.width]);
      const title = pin.locator('.pins-piece-name');
      check(await title.textContent() === data.title, state + ' entire heading', await title.textContent());
      check(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
        state + ' wrapped heading');
      const quotes = await pin.locator('.md-quote').allTextContents();
      check(quotes.length === 1 && quotes[0] === 'Please close the gate.', 'only later quote remains', quotes);
      if (state === 'group') {
        const small = await cards.filter({ hasNot: find('table') }).evaluateAll(nodes =>
          nodes.map(node => node.getBoundingClientRect().toJSON()));
        check(small.length === 2 && (width === 1728 ? close(small[0].y, small[1].y) &&
          small[0].width < grid.width * .5 : small.every(box => close(box.width, grid.width))), 'ordinary grid', small);
      }
      const spacing = await pin.evaluate(node => {
        const bounds = css => node.querySelector(css).getBoundingClientRect();
        const table = bounds('table');
        return [table.top - bounds('.pins-item-bar').bottom, bounds('.md-quote:last-child').top - table.bottom];
      });
      check(spacing[0] >= 7.9 && spacing[1] >= 11.9, 'pin spacing', spacing);
      if (state === 'group') {
        host.stdin.write('quotes\n');
        const ids = JSON.parse((await lines.next()).value);
        for (const [n, id] of ids.entries()) {
          const piece = gallery.locator('.pins-card[data-pin*="' + id + '"]');
          await piece.scrollIntoViewIfNeeded();
          const edit = piece.locator('button.message-edited');
          await edit.waitFor();
          for (const changes of [false, true, false]) {
            if (await edit.getAttribute('aria-expanded') !== String(changes)) await press(edit);
            const quote = piece.locator('.md-quote');
            check(await quote.count() === (n ? 0 : 1), 'quote content preserved', [n, changes]);
            if (n === 0) check((await piece.innerText()).includes('basket'), 'quote-only pin readable', changes);
          }
        }
      }
      if (state === 'group' && !phone) {
        await press(pin.getByText('Keep beside the chat'));
        await find('.pins-beside table').waitFor();
        await capture('beside');
        const side = find('.pins-beside .pins-card');
        const narrow = await measure(side, 'beside');
        check(narrow.width < grid.width && await scrollTable(side), 'narrow pin scrolls within rail', narrow);
        await press(entry);
      }
    }
    host.stdin.write('titles\n');
    const {ids, heading, eta, correction} = JSON.parse((await lines.next()).value);
    for (const [i, id] of ids.entries()) {
      const piece = gallery.locator('.pins-card[data-pin*="' + id + '"]');
      await piece.scrollIntoViewIfNeeded();
      await piece.locator('table').waitFor();
      const title = await piece.locator('.pins-piece-name').textContent();
      check(title === (i === 3 ? eta : heading), 'full edited title', [i, title]);
      const details = piece.locator('.pins-details');
      check(!(await details.innerText()).includes('Final visit'), 'title appears only once', i);
      if (i >= 4) check(await details.locator('.md-quote').count() === 0, 'omit long preface', i);
      if (i === 0 || i >= 3) {
        const values = await piece.locator('.md-table-wrap ~ .md-p').allTextContents();
        check(values.some(value => value.trim() === correction), 'correction stays below table', values);
      }
      if (i === 2) check((await details.innerText()).includes('Tomorrow at noon.'), 'keep second line');
      if (i === 3 || i === 4) {
        await piece.evaluate(node => {
          const shelf = node.closest('.pins-gallery');
          const top = shelf.querySelector('.pins-heading').getBoundingClientRect().bottom;
          shelf.scrollTop += node.getBoundingClientRect().top - top - 12;
        });
        await capture(i === 3 ? 'pin-eta' : 'pin-long-quote');
      }
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error({errors,url:page.url()});
    await capture('failure');
    throw error;
  } finally {
    await page.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(dir), []);
    await rmdir(dir);
  }
}
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try {
    for (const width of [1280,390,1728]) await exercise(engine, browser, width);
  } finally { await browser.close(); }
}
assert.deepEqual(defects, []);
