import { expandPositions } from '../web/dossier-positions.mjs';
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

const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

const first = 'The morning train follows the river through the valley and stops just past the old bridge where a narrow lane winds uphill to the station.';
const second = 'The market opens at noon.';
const last = 'Bring a basket.';
const prose = first + ' ' + second + ' ' + last;
const table = '| Fruit | Count |\n| --- | --- |\n| Apples | 12 |\n| Pears | 14 |';

// Keep the real formatter, cards and read boundary. Supply another author's
// prose in a disposable thread so both foreground colors are exercised.
async function peerLight(page, origin, engine) {
  const lines = [
    ['maple', 'The river walk starts at the station and follows the old towpath past the mill, where the footbridge reopens on Saturday.'],
    ['rowan', 'I checked the market list.\n\n' + table],
    ['maple', 'The first train leaves at eight and arrives before the fruit stalls open, so we have time to walk along the river.'],
  ];
  await page.route(origin + '/api/view', async route => {
    if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
    const response = await route.fetch(), json = await response.json();
    json.feed = expandPositions(json.feed);
    const items = [...json.feed.items].sort((a, b) => a.seq - b.seq).slice(0, lines.length);
    lines.forEach(([author_id, body], i) => Object.assign(items[i], {
      author_id, body, author_kind: 'agent', unread: i === 2, reply_to: i ? items[0].id : null,
      stack_position: { ...items[0].stack_position, root_id: items[0].id }, reply_basis: null,
    }));
    json.feed.items = items;
    json.feed.dossiers = [{ root_id: items[0].id, message_cursor: null, reply_total: items.length - 1 }];
    json.feed.newest_seq = items.at(-1).seq;
    await route.fulfill({ response, json });
  });
  await page.goto(origin + '/clew/?topic=orchard');
  await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
  const cards = page.locator('#messages > .message-card');
  await cards.nth(2).waitFor();
  await page.evaluate(() => document.fonts.ready);
  const capture = async name => {
    if (process.env.CLEW_CAPTURE_DIR) await page.screenshot({
      path: join(process.env.CLEW_CAPTURE_DIR, engine + '-1280-' + name + '.png'),
    });
  };
  for (const [i, state] of [[0, 'read'], [2, 'unread']]) {
    const card = cards.nth(i), words = card.locator('.message-words');
    assert.equal(await card.evaluate(el => el.classList.contains('own')), false);
    assert.equal(await card.evaluate(el => el.classList.contains('unread')), state === 'unread');
    // No focus, second move or synthetic event to compensate for a cold import.
    const sentence = words.locator(':scope > [data-start]').first();
    await sentence.scrollIntoViewIfNeeded();
    await frames(page);
    const [x, y] = await sentence.evaluate(node => {
      const rect = node.getClientRects()[0];
      return [rect.x + rect.width / 2, rect.y + rect.height / 2];
    });
    await page.mouse.move(x, y);
    await page.waitForFunction(expected =>
      String([...(CSS.highlights.get('lit-passage') ?? [])][0]) === expected, lines[i][1]);
    await frames(page);
    assert.equal(await page.evaluate(() => String([...CSS.highlights.get('lit-passage')][0])), lines[i][1]);
    assert.match(await words.evaluate(el => getComputedStyle(el).backgroundImage), /rgb\(80, 84, 85\)/);
    await capture(state);
  }
  const row = cards.nth(1).locator('tbody tr').first();
  await row.hover();
  const colors = await row.evaluate(el => {
    const style = getComputedStyle(el.cells[0]);
    return [style.backgroundColor, style.color, getComputedStyle(document.querySelector('.message-name')).color];
  });
  assert.equal(colors[0], 'rgb(80, 84, 85)');
  assert.equal(colors[1], colors[2]);
  await capture('table');
  await page.unroute(origin + '/api/view');
}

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
  async function checkCopy(expected) {
    // The lazy document handler may install after this test starts.
    // Observe each event once, after it has passed through the document.
    await page.evaluate(() => {
      window.lastCopy = null;
      window.addEventListener('copy', event => {
        window.lastCopy = { text: event.clipboardData.getData('text/plain'), prevented: event.defaultPrevented };
      }, { once: true });
    });
    await page.keyboard.press('Meta+c');
    assert.deepEqual(await page.evaluate(() => window.lastCopy), { text: expected, prevented: true });
  }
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
        // Chromium can keep the touch press active for a few frames after release.
        if (engine === 'chromium') await words.locator(':active').first()
          .waitFor({ state: 'detached', timeout: 500 });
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
      const left = Math.min(...box.style.backgroundPosition.split(',').map(parseFloat));
      const inset = el.getBoundingClientRect().left + parseFloat(style.paddingLeft) - box.getBoundingClientRect().left - left;
      return { width, inset, image: getComputedStyle(box).backgroundImage, line: parseFloat(style.lineHeight),
        layers: box.style.backgroundSize.split(',').map(size => size.trim().split(' ').map(parseFloat)) };
    });
    assert.match(field.image, /rgb\(80, 84, 85\)/);
    assert(Math.abs(field.inset - 5) <= 1, view + ' left inset ' + field.inset);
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
    await checkCopy(prose);
    await row.hover();
    assert.equal(await row.evaluate(el => getComputedStyle(el.cells[0]).backgroundColor), 'rgb(80, 84, 85)');
    await checkCopy('Apples\t12');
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
// Keep the actual writer, journal and templates. Change a destination at
// the two asynchronous boundaries without depending on live feed timing.
async function checkSwitch(page, origin) {
  const html = await readFile(join(checkout, 'clew/public/index.html'), 'utf8');
  await page.route(origin + '/switch-test', route =>
    route.fulfill({ contentType: 'text/html', body: html.slice(html.indexOf('<body>')) }));
  await page.route(url => url.origin === origin && /^\/(clew\/src|web)\/[\w-]+\.mjs$/.test(url.pathname),
    route => route.fulfill({ contentType: 'text/javascript', path: join(checkout, new URL(route.request().url()).pathname) }));
  await page.goto(origin + '/switch-test');
  const beforeRead = ['stale', 'save fails', 'missing', 'remove', 'withhold', 'edit', 'dialog'];
  for (const change of [...beforeRead, 'revise', 'refuse', 'type', 'success', 'return']) {
    const result = await page.evaluate(async change => {
      const { mountWriting } = await import('/clew/src/new-thread.mjs');
      const bootstrap = { actor: 'self', instance_id: 'synthetic-' + change,
        authority: { authority_id: 'one', authority_epoch: 'epoch', continuity: 'initial' } };
      const topicId = 'trail', selection = { id: 'A', remember() {} };
      const messages = new Map(['A', 'B'].map(id => [id, { id, revision: 1, author_id: 'self', topic_id: topicId }]));
      const target = messages.get('B'), host = document.getElementById('reply');
      const life = new AbortController(), reads = [];
      let field;
      const api = { async view(name, { source_ref }) {
        reads.push(source_ref.id);
        if (source_ref.id === 'B') {
          if (change === 'revise') messages.set('B', { ...target, revision: 2 });
          if (change === 'type') type('Still typing in A');
        }
        return { instance_id: bootstrap.instance_id, source_ref, destination: { topic_id: topicId },
          source_available: source_ref.id !== 'B' || change !== 'refuse', destination_available: true,
          submissions: { instance_id: bootstrap.instance_id, items: [] } };
      } };
      const writer = mountWriting(host, { bootstrap, topicId, threadId: 'A', selection, api, signal: life.signal,
        messages: () => messages }, {});
      function type(text) {
        field.focus();
        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.blur();
      }
      try {
        await writer.ready;
        const primary = await writer.primary();
        field = primary.field;
        type('Draft A');
        if (change === 'stale') messages.set('B', { ...target, revision: 2 });
        const { journal } = primary, save = journal.save.bind(journal);
        journal.save = async (...args) => {
          if (change === 'save fails') throw Error('Test strict write failure');
          const stamp = await save(...args);
          if (change === 'dialog') document.body.appendChild(document.createElement('dialog')).showModal();
          if (change === 'missing') messages.delete('B');
          if (change === 'withhold') messages.set('B', { ...target, withheld: true });
          if (change === 'edit') messages.set('B', { ...target, revision: 2 });
          if (change === 'remove') messages.set('B', { ...target, removal: true });
          return stamp;
        };
        await writer.quote(target, 'Words from B');
        if (change === 'return') await writer.quote(messages.get('A'), 'Back to A');
        const active = await writer.primary();
        return { reads, same: field.isConnected, id: active?.target.id, selected: selection.id, text: active?.field.value,
          ready: host.dataset.journal, retry: !!host.querySelector('[data-retry]') };
      } finally {
        document.querySelector('dialog[open]')?.remove();
        life.abort();
      }
    }, change);
    const switched = change === 'success';
    const back = change === 'return', id = switched ? 'B' : 'A';
    const text = { success: '> Words from B\n\n', type: 'Still typing in A', return: 'Draft A\n\n> Back to A\n\n' };
    const reads = beforeRead.includes(change) ? ['A'] : back ? ['A', 'B', 'A'] : ['A', 'B'];
    assert.deepEqual(result, { reads, same: !switched && !back, selected: id, id, text: text[change] ?? 'Draft A',
      ready: 'ready', retry: false }, change);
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
        if (width === 1280) await peerLight(page, origin, engine.name());
        await checkLight(page, origin, width, engine.name());
        assert.deepEqual(errors, []);
        console.log(engine.name(), width, 'thread and Reader sentence light');
      } finally { await page.close(); }
    }
    const writing = await browser.newPage();
    try {
      await checkSwitch(writing, origin);
      console.log(engine.name(), 'quote switch preserves the active draft');
    } finally { await writing.close(); }
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
