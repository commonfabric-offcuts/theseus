import assert from 'node:assert/strict';

// A task after the first animation frame lets the scroll handler's own
// frame callbacks draw the paths before we measure them.
export async function checkHeader(page, lines, hasCover) {
  const held = page.locator('.held-title'), title = page.locator('#thread-title');
  await page.locator('#topic-line[d]').waitFor({ state: 'attached' });
  await page.locator('#thread-line[d]').waitFor({ state: 'attached' });
  await page.evaluate(() => scrollTo(0, 0));
  await title.waitFor();
  await title.focus();
  const rows = await page.evaluate(async () => {
    const get = id => document.getElementById(id);
    const frame = () => new Promise(resolve => requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(null);
    }));
    const end = (id, last) => {
      const arm = get(id.replace('-line', '-arm'));
      const path = arm ?? get(id);
      if (!path.hasAttribute('d')) throw new Error(id + ' disappeared');
      return path.getPointAtLength(!arm && last ? path.getTotalLength() : 0).matrixTransform(path.getScreenCTM()).y;
    };
    await document.fonts.ready;
    await frame();
    await frame();
    const header = get('clew').querySelector('header');
    const top = parseFloat(getComputedStyle(get('clew')).getPropertyValue('--held-top'));
    const edge = Math.floor(get('thread-head').getBoundingClientRect().top - top);
    const step = Array.from({ length: 9 }, (_, i) => edge - 4 + i);
    const samples = [];
    for (const y of [0, 1, 19, 20, ...step, 1e6, ...step.reverse(), 0, edge + 12, 0, 1e6]) {
      scrollTo({ top: y, behavior: 'instant' });
      await frame();
      const pinned = !get('held').hidden;
      const button = pinned ? document.querySelector('.held-title') : get('thread-title');
      const dots = get(pinned ? 'held-more' : 'thread-more').getBoundingClientRect();
      const text = button.firstElementChild;
      const range = document.createRange();
      range.selectNodeContents(text);
      const line = range.getClientRects()[0];
      const topic = get('topic-title');
      const mid = topic.getBoundingClientRect().top + parseFloat(getComputedStyle(topic).lineHeight) / 2;
      const row = get('thread-head').getBoundingClientRect();
      samples.push({ y: scrollY, pinned, top, rowY: row.top, x: line.x, textY: line.y,
        lines: text.offsetHeight / parseFloat(getComputedStyle(text).lineHeight),
        dotsX: dots.x, dotsY: dots.y, focus: document.activeElement === button,
        topicError: end('topic-line', true) - mid, threadError: end('thread-line', false) - line.y - line.height / 2,
        attached: get('thread-arm')?.closest('#held, #thread-head') === button.closest('#held, #thread-head') &&
          get('topic-arm')?.closest('.title-arm')?.nextElementSibling === header,
        opaque: getComputedStyle(header).backgroundColor === getComputedStyle(get('clew')).backgroundColor });
    }
    return samples;
  });
  const first = rows[0];
  assert(rows.some(row => row.pinned) && !first.pinned);
  for (const row of rows) {
    const reason = JSON.stringify(row);
    assert.equal(row.lines, lines, reason);
    assert(Math.abs(row.topicError) <= 1 && Math.abs(row.threadError) <= 1, reason);
    assert.equal(row.x, first.x, reason);
    assert.equal(row.dotsX, first.dotsX, reason);
    const travel = Math.min(row.y, first.rowY - row.top);
    assert(Math.abs(row.textY - first.textY + travel) < 0.1, reason);
    assert(Math.abs(row.dotsY - first.dotsY + travel) < 0.1, reason);
    assert(row.focus && row.opaque, reason);
  }
  // A path redrawn on the next scroll event can pass a step test even
  // though the compositor has already moved the words away from it.
  assert(rows.every(row => row.attached), 'Connectors must move with their headings');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY), 'none');
  await page.locator('#held-more').click();
  await page.getByRole('menu').waitFor();
  await page.keyboard.press('Escape');
  await held.press('Enter');
  await page.locator(hasCover ? '#cover-drop #thread-cover' : '#cover-drop #thread-info').waitFor();
  await page.keyboard.press('Escape');
  assert(await held.evaluate(node => node === document.activeElement));
  await page.evaluate(() => scrollTo(0, 0));
  await title.waitFor();
  assert(await title.evaluate(node => node === document.activeElement));
  // All three controls have a second copy. Scrolling while writing
  // must leave focus in the draft instead of choosing a header control.
  for (const [original, copy] of [
    ['#thread-more', '#held-more'],
    ['#close-thread', '#held-close-thread'],
    ['#reply textarea', '#reply textarea'],
  ]) {
    const focused = await page.evaluate(async ([original, copy]) => {
      document.querySelector(original).focus({ preventScroll: true });
      const result = [];
      for (const [top, target] of [[1e6, copy], [0, original]]) {
        scrollTo({ top, behavior: 'instant' });
        await new Promise(resolve => requestAnimationFrame(resolve));
        result.push(document.activeElement === document.querySelector(target));
      }
      return result;
    }, [original, copy]);
    assert.deepEqual(focused, [true, true], original);
  }
  await page.keyboard.press('Escape');
  await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    scrollTo({ top: 0, behavior: 'instant' });
  });
  await title.waitFor();
  console.log('Header', lines, 'lines, cover', hasCover, rows.length, 'frames');
}
