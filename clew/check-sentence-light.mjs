// Functional checks on a disposable loopback board. No timings or speed verdict.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

const first = 'The morning train follows the river through the valley and stops just past the old bridge where a narrow lane winds uphill to the station.';
const second = 'The market opens at noon.';
const last = 'Bring a basket.';
const prose = first + ' ' + second + ' ' + last;
const table = '| Fruit | Count |\n| --- | --- |\n| Apples | 12 |\n| Pears | 14 |';

async function checkLight(page, origin, width, engine) {
  const phone = width === 390;
  await page.goto(origin + '/clew/?topic=trail');
  await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
  const input = page.locator('#reply textarea');
  const title = 'Saturday trip ' + width;
  await input.fill(title + '\n\n' + prose + '\n\n' + table);
  await input.press('Meta+Enter');
  const card = page.locator('.message-card:visible').filter({ hasText: title }).last();
  await card.waitFor();
  const id = await card.getAttribute('data-id');
  await page.evaluate(() => {
    document.addEventListener('copy', event => { window.lastCopy = event.clipboardData.getData('text/plain'); });
  });
  await page.evaluate(() => document.fonts.ready);
  const room = page.locator('dialog.room[open]');
  const capture = async name => {
    if (process.env.CLEW_CAPTURE_DIR) await page.screenshot({
      path: join(process.env.CLEW_CAPTURE_DIR, engine + '-' + width + '-' + name + '.png'),
    });
  };
  for (const view of ['thread', 'reader']) {
    const reader = view === 'reader';
    const focus = () => card.evaluate(el => { el.tabIndex = -1; el.focus({ preventScroll: true }); });
    if (!phone || reader) await focus();
    if (reader) {
      await page.keyboard.press('Shift+F10');
      await page.locator('[role=menu] [data-command=reader]').click();
      await room.locator('.room-side textarea').waitFor();
      assert.equal(await room.getAttribute('data-message'), id);
    }
    const words = reader ? room.locator('.room-words') : card.locator('.message-words');
    const sentence = text => words.locator(':scope > [data-start][data-end]').filter({ hasText: text });
    const start = sentence(first), row = words.locator('tbody tr').first();
    await start.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await frames(page);
    if (phone) {
      for (const [part, target] of [['sentence', start], ['table', row]]) {
        await target.tap();
        await frames(page);
        if (reader) await room.locator('.room-meta strong').tap();
        else await input.tap();
        await frames(page);
        const tint = await words.evaluate(el => [...el.querySelectorAll(':scope > [data-start], tbody tr, td')]
          .filter(node => getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)').map(node => node.className));
        assert.deepEqual(tint, [], view + ' sticky ' + part);
        assert.equal(await page.evaluate(() => CSS.highlights.has('lit-passage')), false);
        await capture(view + '-' + part);
      }
      continue;
    }
    const rects = target => target.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return [...range.getClientRects()].filter(r => r.width > 5).map(r => [r.x + 4, r.y + r.height / 2]);
    });
    const lit = () => page.evaluate(() => [...(CSS.highlights.get('lit-passage') || [])].map(String).join('').trimEnd());
    const lines = await rects(start);
    // WebKit may return a distinct rect for each word on a single line.
    assert(lines.at(-1)[1] > lines[0][1]);
    const [x, y] = lines[0];
    for (let at = y; at <= lines.at(-1)[1]; at += 2) {
      await page.mouse.move(x, at);
      assert.equal(await lit(), first, view + ' scan at ' + at);
    }
    const field = await words.evaluate(el => {
      const box = el.style.backgroundImage ? el : el.parentElement;
      const style = getComputedStyle(el), width = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return { width, image: getComputedStyle(box).backgroundImage, line: parseFloat(style.lineHeight),
        layers: box.style.backgroundSize.split(',').map(size => size.trim().split(' ').map(parseFloat)) };
    });
    assert.match(field.image, /rgb\(55, 58, 59\)/);
    assert.equal(field.layers.length, 7, 'one continuous band with four corners');
    assert(field.layers[0][0] >= field.width - 6 && field.layers[0][1] >= lines.at(-1)[1] - y + field.line - 2);
    await capture(view);
    await page.keyboard.down('Shift');
    await page.mouse.move(...(await rects(sentence(second)))[0]);
    assert.equal(await lit(), first + ' ' + second);
    await page.mouse.click(...(await rects(sentence(last)))[0]);
    await page.keyboard.up('Shift');
    assert.equal(await lit(), prose);
    assert(await page.evaluate(() => getSelection().isCollapsed));
    await page.keyboard.press('Meta+c');
    assert.equal(await page.evaluate(() => window.lastCopy), prose);
    await row.hover();
    assert.equal(await row.evaluate(el => getComputedStyle(el.cells[0]).backgroundColor), 'rgb(55, 58, 59)');
    await page.keyboard.press('Meta+c');
    assert.equal(await page.evaluate(() => window.lastCopy), 'Apples\t12');
    await page.mouse.move(x, y);
    assert.equal(await lit(), first);
    await page.keyboard.down('Shift');
    await page.mouse.click(...(await rects(sentence(last)))[0]);
    await page.keyboard.up('Shift');
    assert.equal(await lit(), prose, 'Shift-click keeps the first passage');
    const box = reader ? room.locator('.room-side textarea') : input;
    const before = reader ? await box.inputValue() : '';
    await page.keyboard.press('Enter');
    await (reader ? room : page.locator('#reply')).locator('textarea:focus').waitFor();
    assert.equal(await box.inputValue(), before + '> ' + prose + '\n\n');
    assert.equal(await lit(), '');
    if (!reader) assert.equal(await page.locator('#reply').getAttribute('data-reply-target'), id);
    await page.mouse.move(x, y + 6);
    assert.equal(await lit(), '', 'a focused reply keeps Return');

    // Revisit the source without switching writers. A second Return must
    // append only its own passage and leave the first quote intact.
    await (reader ? words : card).focus();
    await start.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await frames(page);
    await page.mouse.move(...(await rects(start))[0]);
    assert.equal(await lit(), first);
    await page.keyboard.press('Enter');
    await (reader ? room : page.locator('#reply')).locator('textarea:focus').waitFor();
    assert.equal(await box.inputValue(), before + '> ' + prose + '\n\n> ' + first + '\n\n');
    assert.equal(await lit(), '');
  }
}
for (const engine of [webkit, chromium]) {
  const directory = await mkdtemp(join(scratch, 'light-'));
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
    for (const [width,height] of [[1440,900],[1280,800],[390,844]]) {
      const page = await browser.newPage({viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390});
      try {
        const errors = [];
        page.setDefaultTimeout(10000);
        page.on('pageerror', e => errors.push(e.message));
        await checkLight(page, origin, width, engine.name());
        assert.deepEqual(errors, []);
        console.log(engine.name(), width, 'thread and Reader sentence light');
      } finally { await page.close(); }
    }
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
