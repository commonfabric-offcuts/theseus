// Functional checks on a disposable loopback board. No timings or speed verdict.
import { beforePreload } from './check-cold.mjs';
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
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { checkWords } from './check-words.mjs';

const unavailableOnly = process.argv.includes('--unavailable-only');
const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] =
  process.argv.slice(2).filter(arg => arg !== '--unavailable-only');
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function openActions(page, card) {
  await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
  await page.keyboard.press('Shift+F10');
}

async function sample(page, name, width, height, retina = false) {
  const png = await page.evaluate(([w, h]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const c = canvas.getContext('2d');
    c.scale(w / 1200, h / 800);
    c.fillStyle = '#1f495b';
    c.fillRect(0, 0, 1200, 800);
    c.fillStyle = '#708b62';
    c.strokeStyle = '#dcc99b';
    c.lineWidth = 30;
    c.beginPath();
    c.moveTo(-20, -20);
    c.lineTo(-20, 240);
    c.bezierCurveTo(900, 410, 480, 130, 1220, 220);
    c.lineTo(1220, -20);
    c.fill();
    c.stroke();
    c.font = 'bold 32px sans-serif';
    c.textAlign = 'center';
    for (const [x, y, label] of [[260, 265, 'West pier'], [600, 246, 'Middle pier'], [950, 184, 'East pier']]) {
      c.fillStyle = '#bc905e';
      c.fillRect(x - 18, y, 36, 350);
      c.fillStyle = '#f4f7f8';
      c.fillText(label, x, y + 408);
      for (const dy of [128, 228]) {
        c.beginPath();
        c.moveTo(x + 45, y + dy - 16);
        c.lineTo(x + 112, y + dy);
        c.lineTo(x + 45, y + dy + 16);
        c.fill();
      }
    }
    return canvas.toDataURL().split(',')[1];
  }, [width, height]);
  let bytes = Buffer.from(png, 'base64');
  if (retina) {
    const density = Buffer.alloc(21);
    density.writeUInt32BE(9);
    density.write('pHYs', 4);
    for (const at of [8, 12]) density.writeUInt32BE(5669, at);
    density[16] = 1;
    density.writeUInt32BE(crc32(density.subarray(4, 17)), 17);
    bytes = Buffer.concat([bytes.subarray(0, 33), density, bytes.subarray(33)]);
  }
  const file = { name: name + '.png', id: 'media-' + name, content_type: 'image/png', inline: true,
    size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  if (!retina) Object.assign(file, { width, height });
  return { file, bytes };
}

const longName = 'West-pier-' + 'inspection-'.repeat(8) + 'detail.png';

async function board(page, origin, single = false, layout) {
  const sizes = layout === 'sizes' || layout === 'sizes-error';
  const small = sizes ? await sample(page, 'Key', 24, 16) : await sample(page, 'Key', 48, 32);
  const map = layout === 'sizes-error' ? await sample(page, 'Piers', 320, 180)
    : layout === 'live-descriptor' ? await sample(page, 'Piers', 300, 900)
    : layout === 'own' ? await sample(page, 'Piers', 48, 32) : await sample(page, 'Piers', 1200, 800);
  const screen = layout === 'sizes-error' ? await sample(page, 'Screen', 128, 72)
    : sizes ? await sample(page, 'Screen', 300, 900) : await sample(page, 'Screen', 360, 180, true);
  if (layout === 'sizes-error') screen.file.name = longName;
  const media = [small, map, screen];
  const gate = Promise.withResolvers();
  if (!sizes) {
    delete map.file.width;
    delete map.file.height;
  }
  let instance, first, second;
  const views = [], reads = [], loaded = [];
  page.on('request', request => {
    if (/picture-viewer\.(mjs|css)/.test(request.url())) loaded.push(request.url());
  });
  await page.route(origin + '/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    views.push(name);
    if (name !== 'topic_opening' || args.topic_id !== 'orchard') return route.continue();
    const response = await route.fetch(), json = await response.json();
    instance = json.instance_id;
    json.feed = expandPositions(json.feed);
    [first, second] = [...json.feed.items].sort((a, b) => a.seq - b.seq);
    const stack = { ...first.stack_position, root_id: first.id, name: null };
    Object.assign(first, { reply_to: null, stack_position: stack, preview: false,
      body: 'Boat assignments\n\nHere are the three piers after the repair.\n\n![Key](attachment:media-Key)\n\n![Piers](attachment:media-Piers)\n\n' +
        'The middle pier has two boats. The blue boat can move to the east pier once the crew has finished. ' +
        'Leave the inside berth free until the new lines arrive.\n\n' +
        'West pier\n\nThe walkway is open again. The crew replaced the loose boards and checked both cleats. ' +
        'Keep the path to the steps clear for deliveries from shore.\n\n' +
        'Middle pier\n\nThe launch leaves at seven. Load from the outer berth and come back along the north channel. ' +
        'Please check the tide board and carry the extra jackets on the first trip.\n\n' +
        'East pier\n\nThe crew will tie off at the end of the pier. Bring the long rope from the shed. ' +
        'I will meet you by the gate with the key and the new map.\n\n' +
        Array.from({ length: 10 }, (_, i) => 'Berth ' + (i + 1) + ' · Check the line before departure.').join('\n'),
      attachments: [small.file, map.file, { ...small.file, id: 'removed', removal: {} }] });
    if (layout === 'long') first.body = 'Leave the dock clear.\n'.repeat(18) + '\n' + first.body;
    if (layout === 'short' || layout === 'own' || layout === 'live-descriptor') {
      first.body = '![Piers](attachment:media-Piers)\n\nThe middle pier has two boats.';
      first.attachments = [map.file];
      if (layout === 'own') Object.assign(first, { author_id: 'reader', author_kind: 'human', writer_id: null });
      if (layout === 'live-descriptor') first.acts = { ...first.acts, starred: true };
    }
    Object.assign(second, { reply_to: first.id, stack_position: stack, preview: false,
      body: 'Screen detail\n\n![Screen](attachment:media-Screen)', attachments: [screen.file] });
    if (sizes) {
      first.body = 'Boat assignments\n\n![Piers](attachment:media-Piers)\n\n' +
        '![Screen](attachment:media-Screen)\n\n![Key](attachment:media-Key)\n\nThe map ends here.';
      first.attachments = [map.file, screen.file, small.file];
      first.acts = { ...first.acts, starred: true };
      second.body = 'End of the boat assignments.';
      second.attachments = [];
    }
    json.feed.items = [first, second];
    json.feed.dossiers = [{ root_id: first.id, message_cursor: null, reply_total: 1 }];
    json.feed.newest_seq = second.seq;
    if (single) {
      first.acts = { ...first.acts, starred: false, folded: false };
      first.attachments = [map.file];
      first.body = first.body.replace('![Key](attachment:media-Key)\n\n', '');
      json.feed.items = [first];
      json.feed.dossiers[0].reply_total = 0;
      json.feed.newest_seq = first.seq;
    }
    await route.fulfill({ response, json });
  });
  await page.context().route(origin + '/api/media/read', async route => {
    const args = route.request().postDataJSON();
    reads.push(args);
    const { file, bytes } = media.find(m => m.file.id === args.media_id);
    assert.deepEqual(args.source_ref, { kind: 'message', id: !sizes && file === screen.file ? second.id : first.id });
    if (sizes || file === map.file) await gate.promise;
    if (layout === 'sizes-error') return route.fulfill({ status: 404 });
    const { id, name, content_type, size_bytes, sha256, inline } = file;
    return route.fulfill({ body: bytes, contentType: 'image/png', headers: {
      'X-AIM-Media': JSON.stringify({ instance_id: instance, media_id: id, name, content_type, size_bytes, sha256, inline }),
    } });
  });
  // The other window loads the normal standalone image page. Project
  // the same local attachment descriptors into its fresh source read.
  await page.context().route(origin + '/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name !== 'source') return route.continue();
    const source = args.source_ref ?? args;
    const item = [first, second].find(m => m.id === source.id);
    assert(item);
    await route.fulfill({ json: { ...item, instance_id: instance, source_ref: source } });
  });
  return { views, reads, loaded, gate };
}

async function touchGestures(page, engine, box) {
  const y = box.y + box.height / 2;
  if (engine === chromium) {
    const session = await page.context().newCDPSession(page);
    try {
      const send = (type, ...xs) => session.send('Input.dispatchTouchEvent', {
        type, touchPoints: xs.map((x, id) => ({ x, y, id })),
      });
      await send('touchStart', 130, 250);
      await send('touchMove', 65, 315);
      await send('touchEnd');
      await page.locator('.picture-stage.zoomed').waitFor();
      await page.keyboard.press('0');
      await send('touchStart', 300);
      await send('touchMove', 190);
      await send('touchMove', 75);
      await send('touchEnd');
    } finally { await session.detach(); }
  } else {
    // WebKit offers a trusted tap but no multi-touch driver. Use real
    // pointer dragging for swipe and separate pointer events for pinch.
    await page.locator('.picture-stage img').evaluate((image, y) => {
      const pointer = (type, id, x) => image.dispatchEvent(new PointerEvent('pointer' + type,
        { bubbles: true, pointerType: 'touch', pointerId: id, clientX: x, clientY: y }));
      image.setPointerCapture = () => {};
      try {
        pointer('down', 1, 130);
        pointer('down', 2, 250);
        pointer('move', 1, 65);
        pointer('move', 2, 315);
        pointer('up', 1, 65);
        pointer('up', 2, 315);
      } finally { delete image.setPointerCapture; }
    }, y);
    await page.locator('.picture-stage.zoomed').waitFor();
    await page.keyboard.press('0');
    await page.mouse.move(300, y);
    await page.mouse.down();
    await page.mouse.move(75, y, { steps: 6 });
    await page.mouse.up();
  }
}

async function checkSingle(page, origin, engine, width) {
  const visits = watchPage(page);
  const { gate } = await board(page, origin, true);
  gate.resolve();
  await visits.goto(origin + '/clew/?topic=orchard');
  const button = page.locator('#messages button[data-picture=media-Piers]');
  const words = page.locator('#messages .message-words').first();
  await words.evaluate(el => { if (el.closest('article').dataset.foldLines) el.click(); });
  assert.equal(await button.count(), 1, 'an available picture needs an open button');
  await button.locator('img').waitFor();
  if (width === 390) await button.tap();
  else await button.click();
  const dialog = page.locator('dialog.picture-viewer[open]');
  await dialog.locator('img[alt="Piers.png"]:visible').evaluate(el => el.decode());
  assert(await dialog.evaluate(el => el === document.activeElement && getComputedStyle(el).outlineStyle === 'none'));
  assert(await dialog.locator('.picture-count').isHidden());
  assert.equal(await dialog.locator('.picture-arrow:visible').count(), 0);
  if (process.env.CLEW_PICTURES) await page.screenshot({ path:
    join(process.env.CLEW_PICTURES, engine.name() + '-' + width + '-single.png') });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  const text = words.locator('[data-start]').filter({ hasText: 'The middle pier has two boats' }).first();
  if (width === 390) {
    await text.tap();
    // The first tap on unlit text highlights the message.
    if (!await words.evaluate(el => el.closest('article').dataset.foldLines)) await text.tap();
  } else await text.click();
  assert(await words.evaluate(el => !!el.closest('article').dataset.foldLines),
    'text click should still fold the message. ' + (await page.locator('.fold-note').allTextContents()).join(' '));
  assert.deepEqual(visits.failures(), []);
}

async function checkSizes(page, origin, engine, width) {
  const visits = watchPage(page);
  const { gate } = await board(page, origin, false, 'sizes');
  const card = page.locator('#messages > .message-card').first();
  const words = card.locator('.message-words');
  const buttons = words.locator('button[data-picture]');
  const slots = buttons.locator('.picture-slot');
  const tail = words.getByText('The map ends here.', { exact: true });
  const press = target => width === 390 ? target.tap() : target.click();
  const bounds = () => slots.evaluateAll(elements => elements.map(slot => slot.getBoundingClientRect().toJSON()));
  const clear = (actual, expected) => assert(Math.abs(actual - expected) < 1, actual + ' vs ' + expected);
  let before, line;
  try {
    await visits.goto(origin + '/clew/?topic=orchard');
    await tail.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await tail.evaluate(node => node.scrollIntoView({ block: 'end' }));
    await frames(page);
    assert.equal(await words.locator('img').count(), 0);
    before = await bounds();
    line = await tail.boundingBox();
    assert.equal(before.length, 3);
    const available = await card.evaluate((node, phone) => {
      const style = getComputedStyle(node.querySelector('.message-words'));
      return node.clientWidth - (phone ? 0 : 108) -
        parseFloat(style.paddingInlineStart) - parseFloat(style.paddingInlineEnd);
    }, width === 390);
    clear(before[0].width, Math.min(600, available));
    clear(before[0].height, before[0].width * 2 / 3);
    clear(before[1].width, 140);
    clear(before[1].height, 420);
    clear(before[2].width, 24);
    clear(before[2].height, 16);
  } finally { gate.resolve(); }
  for (const slot of await slots.all()) {
    await slot.locator('img').evaluate(image => image.decode());
  }
  await frames(page);
  const after = await bounds();
  const images = await slots.locator('img').evaluateAll(elements => elements.map(image => image.getBoundingClientRect().toJSON()));
  for (const key of ['x', 'y', 'width', 'height']) {
    after.forEach((slot, index) => {
      clear(slot[key], before[index][key]);
      clear(images[index][key], slot[key]);
    });
  }
  clear((await tail.boundingBox()).y, line.y);
  if (process.env.CLEW_PICTURES) {
    await words.screenshot({ path: join(process.env.CLEW_PICTURES, engine.name() + '-' + width + '-sizes.png') });
  }

  // A wide Feed frame still opens the viewer and returns to the same card.
  for (let repeat = 0; repeat < 2; repeat++) {
    await press(buttons.first());
    const viewer = page.locator('dialog.picture-viewer[open]');
    await viewer.locator('img[alt="Piers.png"]:visible').evaluate(image => image.decode());
    assert.equal(await viewer.locator('.picture-count').innerText(), '1 of 3');
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });
  }
  const tiny = buttons.last();
  await tiny.scrollIntoViewIfNeeded();
  const hit = await tiny.boundingBox();
  assert(hit.width >= 44 && hit.height >= 44, 'Tiny picture keeps a 44 px target at native image size');
  if (width === 390) await page.touchscreen.tap(hit.x + hit.width - 3, hit.y + hit.height / 2);
  else await tiny.click();
  const tinyViewer = page.locator('dialog.picture-viewer[open]');
  await tinyViewer.locator('img[alt="Key.png"]:visible').evaluate(image => image.decode());
  await page.keyboard.press('Escape');
  await tinyViewer.waitFor({ state: 'detached' });

  await openActions(page, card);
  await page.locator('[role=menu] [data-command=reader]').click();
  const reader = page.locator('dialog.room[open] .room-words');
  await reader.locator('[data-picture=media-Piers] img').evaluate(image => image.decode());
  const wide = await reader.locator('[data-picture=media-Piers]').boundingBox();
  clear(wide.width, Math.min(600, (await reader.boundingBox()).width));
  clear(wide.height, wide.width * 2 / 3);
  await press(reader.locator('[data-picture=media-Piers]'));
  const viewer = page.locator('dialog.picture-viewer[open]');
  await viewer.locator('img[alt="Piers.png"]:visible').evaluate(image => image.decode());
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  assert.deepEqual(visits.failures(), []);
  console.log(engine.name(), width, 'wide, tall and tiny frames stayed in place', before.map(({ width, height }) => [width, height]));
}

async function checkUnavailablePicture(page, origin, engine, width) {
  const visits = watchPage(page);
  const { gate } = await board(page, origin, false, 'sizes-error');
  gate.resolve();
  await visits.goto(origin + '/clew/?topic=orchard');
  const card = page.locator('#messages > .message-card').first();
  for (const reader of [false, true]) {
    if (reader) {
      await openActions(page, card);
      await page.locator('[role=menu] [data-command=reader]').click();
    }
    const words = reader ? page.locator('dialog.room[open] .room-words') : card.locator('.message-words');
    for (const [id, name] of [['Piers', 'Piers.png'], ['Screen', longName], ['Key', 'Key.png']]) {
      const button = words.locator('button[data-picture=media-' + id + ']');
      await button.scrollIntoViewIfNeeded();
      await button.getByText('Picture unavailable', { exact: true }).waitFor();
      assert(await button.isDisabled());
      assert.equal(await button.getAttribute('aria-label'), name + ' · Picture unavailable');
      assert.equal(await button.locator('img').count(), 0);
      const file = button.getByText(name, { exact: true });
      assert(await file.isVisible(), name + ' missing from failed picture');
      const layout = await file.evaluate(async node => {
        await document.fonts.ready;
        const notice = node.nextElementSibling;
        const button = node.closest('button');
        const frame = button.getBoundingClientRect();
        const column = button.closest('.message-words, .room-words').getBoundingClientRect();
        const label = node.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(notice);
        const ink = Array.from(range.getClientRects());
        const inside = box => box.left >= frame.left && box.right <= frame.right &&
          box.top >= frame.top && box.bottom <= frame.bottom;
        return {
          fits: inside(label) && label.width > 0 && ink.length > 0 && ink.every(inside),
          withinColumn: frame.left >= column.left && frame.right <= column.right,
          readable: getComputedStyle(button).opacity === '1',
          beside: ink.every(box => box.left >= label.right),
          below: ink.every(box => box.top >= label.bottom),
          overflow: node.scrollWidth > node.clientWidth,
          ellipsis: getComputedStyle(node).textOverflow === 'ellipsis',
        };
      });
      assert(layout.fits && layout.withinColumn, 'Filename and notice fit the failed picture and text column');
      assert(id === 'Piers' ? layout.beside : layout.below, 'Notice beside a wide filename or below in narrow space');
      assert(layout.readable, 'Reader must not dim the failure message');
      assert.equal(layout.overflow, name === longName);
      if (layout.overflow) assert(layout.ellipsis);
    }
    if (process.env.CLEW_PICTURES) {
      await words.evaluate(node => node.scrollIntoView({ block: 'start' }));
      await frames(page);
      await page.screenshot({ path: join(process.env.CLEW_PICTURES,
        [engine.name(), width, reader ? 'reader' : 'feed', 'unavailable.png'].join('-')) });
    }
  }
  assert.deepEqual(visits.failures(), []);
  console.log(engine.name(), width, 'unavailable pictures in thread and Reader passed');
}

async function checkZoom(page, photo, box, phone) {
  if (phone) {
    await photo.tap();
    assert.equal((await photo.boundingBox()).width, box.width);
    await photo.tap();
    assert.equal((await photo.boundingBox()).width, 2 * box.width);
    await photo.tap();
    await photo.tap();
  } else {
    const x = Math.round(box.x + box.width * .6), y = Math.round(box.y + box.height * .45);
    await page.mouse.click(x, y);
    const zoomed = await photo.boundingBox();
    assert.equal(zoomed.width, box.width * 2);
    assert(Math.abs(zoomed.x - (2 * box.x - x)) < 2 && Math.abs(zoomed.y - (2 * box.y - y)) < 2,
      'zoom must stay anchored at the click');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 4, y + 3, { steps: 4 });
    await page.mouse.up();
    const panned = await photo.boundingBox();
    assert.equal(panned.width, zoomed.width, 'a drag must not toggle zoom');
    assert(panned.x > zoomed.x && panned.y > zoomed.y);
    await page.mouse.click(x, y);
  }
  assert.equal((await photo.boundingBox()).width, box.width);
}

// An explicit selection wins over a guess about which line is being
// read. Hold the bytes until a native drag selects words below the slot.
async function checkSelection(page, origin, reader, layout) {
  const visits = watchPage(page);
  const { gate } = await board(page, origin, false, layout);
  const card = page.locator('#messages > .message-card').first();
  const host = reader ? page.locator('dialog.room[open]') : card;
  const map = host.locator('[data-picture=media-Piers]');
  const capture = async step => {
    if (process.env.CLEW_PICTURES && layout === 'long') {
      const engine = page.context().browser().browserType().name(), width = page.viewportSize().width;
      await page.screenshot({ path: join(process.env.CLEW_PICTURES,
        [engine, width, reader ? 'reader' : 'thread', 'selection', step].join('-') + '.png') });
    }
  };
  const selection = () => page.evaluate(() => {
    const selected = getSelection();
    const { top, left } = selected.getRangeAt(0).getBoundingClientRect();
    return { text: String(selected), top, left };
  });
  let before;
  try {
    await visits.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    if (reader) {
      await openActions(page, card);
      await page.locator('[role=menu] [data-command=reader]').click();
    } else {
      await card.locator('.message-words').evaluate(el => {
        if (el.closest('article').dataset.foldLines) el.click();
      });
    }
    await map.waitFor();
    await page.evaluate(() => document.fonts.ready);
    if (layout === 'long') {
      await host.locator('[data-picture=media-Key] img').waitFor();
      await map.evaluate(el => {
        const root = el.closest('.room') ?? window;
        root.scrollBy({ top: el.getBoundingClientRect().top - 320, behavior: 'instant' });
      });
      await frames(page);
      assert(Math.abs((await map.boundingBox()).y - 320) <= 1);
    }
    if (layout === 'own') assert(await card.evaluate(el => el.classList.contains('own')));
    const line = host.locator('[data-start]').filter({ hasText: 'The middle pier has two boats' }).first();
    const { x, y } = await line.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects()[0].toJSON();
    });
    await page.mouse.move(x + 1, y + 8);
    await page.mouse.down();
    await page.mouse.move(x + 110, y + 8, { steps: 6 });
    await page.mouse.up();
    before = await selection();
    assert.match(before.text, /middle/);
    assert.equal((await map.boundingBox()).height, 44);
    await capture('before');
  } finally { gate.resolve(); }
  await map.locator('img').waitFor();
  await frames(page);
  const after = await selection();
  await capture('after');
  assert.equal(after.text, before.text);
  assert(Math.abs(after.top - before.top) <= 1, (reader ? 'Reader' : 'thread') +
    ' selection moved ' + (after.top - before.top) + ' px when the picture loaded');
  assert(Math.abs(after.left - before.left) <= 1, 'selection moved horizontally by ' + (after.left - before.left));
  console.log(layout, reader ? 'Reader' : 'thread', 'selection shift', after.left - before.left, after.top - before.top);
  if (layout === 'short') {
    await host.getByRole('button', { name: 'Next message', exact: true }).click();
    await host.locator('[data-picture=media-Screen] img').waitFor();
    assert.equal(await host.evaluate(el => el.scrollTop), 0);
    assert.equal(await host.locator(':scope > .picture-space').count(), 0);
  }
  if (layout === 'own') {
    await page.evaluate(() => getSelection().removeAllRanges());
    await frames(page);
    assert.equal(await host.locator('.message-words').evaluate(el => el.style.width), '');
  }
  assert.deepEqual(visits.failures(), []);
}

async function checkTopOfTopic(page, origin, engine, width) {
  const { gate } = await board(page, origin, false, 'live-descriptor');
  const card = page.locator('#messages > .message-card').first();
  const picture = card.locator('[data-picture=media-Piers]');
  const title = page.locator('#thread-title');
  const caption = card.locator('[data-start]').filter({ hasText: 'The middle pier has two boats.' }).first();
  let before, beforeTitle, beforePicture;
  try {
    await page.goto(origin + '/clew/?topic=orchard');
    await caption.waitFor();
    await frames(page);
    assert.equal(await page.evaluate(() => window.scrollY), 0, 'the reader starts at the top of the Feed');
    assert(await page.evaluate(() => document.getSelection().isCollapsed), 'the reader has no selection');
    assert.equal(await picture.locator('img').count(), 0, 'the picture bytes are still held');
    beforePicture = await picture.boundingBox();
    assert.equal(beforePicture.height, 44, 'Core provides no dimensions for this picture');
    before = await caption.boundingBox();
    beforeTitle = await title.boundingBox();
    assert(before.y > 0 && before.y + before.height < page.viewportSize().height, 'the caption starts in view');
    assert(beforeTitle?.height > 0 && beforeTitle.y >= 0, 'the title starts in view');
  } finally { gate.resolve(); }
  await picture.locator('img').waitFor({ state: 'attached' });
  await frames(page);
  assert.equal(await page.evaluate(() => window.scrollY), 0, 'decoding a picture at the top scrolled the topic');
  const afterPicture = await picture.boundingBox();
  assert.equal(afterPicture.height, 420, 'the decoded picture reaches the height cap');
  const { y } = await caption.boundingBox();
  assert(Math.abs((await title.boundingBox()).y - beforeTitle.y) <= 1, 'the title moved during decode');
  assert(Math.abs(afterPicture.y - beforePicture.y) <= 1, 'the top of the picture moved during decode');
  assert(Math.abs(y - before.y - (afterPicture.height - beforePicture.height)) <= 1, 'the caption did not follow the growing picture');
  console.log(engine.name(), width, 'title and picture top held at scrollY 0; caption moved once by', y - before.y);
}

async function check(page, origin, engine, width) {
  const visits = watchPage(page);
  const phone = width === 390;
  const shot = async name => {
    if (process.env.CLEW_PICTURES) await page.screenshot({ path:
      join(process.env.CLEW_PICTURES, engine.name() + '-' + width + '-' + name + '.png') });
  };
  const press = el => phone ? el.tap() : el.click();
  const { views, reads, loaded, gate } = await board(page, origin);
  const card = page.locator('#messages > .message-card').first();
  const viewer = page.locator('dialog.picture-viewer[open]');
  const photo = viewer.locator('img');
  const draft = 'Put the blue boat on the east pier, second berth.';
  const field = page.locator('#reply textarea');
  const pictures = card.locator('button.message-picture');
  await visits.goto(origin + '/clew/?topic=orchard');
  await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
  await field.fill(draft);
  await field.blur();
  await card.locator('.message-words').evaluate(el => {
    if (el.closest('article').dataset.foldLines) el.click();
  });
  // Hold an old attachment with no stored dimensions. Read the sentence
  // just below its placeholder while the decode replaces that slot.
  const map = pictures.nth(1);
  const line = card.locator('[data-start]').filter({ hasText: 'The middle pier has two boats' }).first();
  let y;
  try {
    assert.equal(await pictures.count(), 2, 'each available picture needs an open button');
    await map.evaluate(el => el.scrollIntoView({ block: 'start' }));
    await page.evaluate(() => scrollBy(0, -72));
    await frames(page);
    y = (await line.boundingBox()).y;
    assert(y > 0 && y < page.viewportSize().height);
    assert((await map.boundingBox()).y < 220);
  } finally { gate.resolve(); }
  await map.locator('img').waitFor();
  await frames(page);
  assert(Math.abs((await line.boundingBox()).y - y) <= 1, 'reading position moved after decode');
  await map.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await frames(page);
  assert.equal((await pictures.first().locator('img').boundingBox()).width, 48);
  const thumb = await pictures.nth(1).locator('img').boundingBox();
  assert(thumb.width <= 600 && thumb.width > 200 && Math.abs(thumb.width / thumb.height - 1.5) < .02);
  assert.deepEqual(loaded, []);
  await shot('thread');
  const room = page.locator('dialog.room[open]');
  const locate = el => el.evaluate(button => ({
    top: scrollY, room: button.closest('.room')?.scrollTop, fold: button.closest('.message-card')?.dataset.foldLines,
  }));
  const expectImage = async (name, count) => {
    await viewer.locator('img[alt="' + name + '.png"]:visible').waitFor();
    await photo.evaluate(el => el.decode());
    assert.equal(await viewer.locator('.picture-name').innerText(), name + '.png');
    assert.equal(await viewer.locator('.picture-count').innerText(), count + ' of 3');
    assert.match(await viewer.locator('.picture-by').innerText(), /.+, \d+:\d\d/);
    return photo.boundingBox();
  };
  for (const reader of [false, true]) {
    if (reader) {
      await openActions(page, card);
      await page.locator('[role=menu] [data-command=reader]').click();
      await room.locator('[data-picture=media-Piers] img').waitFor();
      await frames(page);
      assert.equal(await room.evaluate(el => el.scrollTop), 0, 'opening Reader must not skip the header');
      await room.locator('textarea').fill(draft);
      await room.locator('textarea').blur();
    }
    const button = (reader ? room : card).locator('[data-picture=media-Piers]');
    await button.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await button.locator('img').waitFor();
    await frames(page);
    const before = await locate(button);
    const checkReturn = async () => {
      await viewer.waitFor({ state: 'detached' });
      await frames(page);
      assert(await button.evaluate(el => document.activeElement === el));
      assert.deepEqual(await locate(button), before);
      assert.equal(await (reader ? room.locator('textarea') : field).inputValue(), draft);
    };
    const history = () => views.filter(name => /history|feed|source|page/.test(name));
    const requests = history();
    if (!reader && !phone) {
      const wait = Promise.withResolvers();
      await page.route('**/picture-viewer.css', async route => { await wait.promise; await route.continue(); });
      const loading = page.waitForRequest('**/picture-viewer.css');
      try {
        await pictures.first().click();
        await loading;
        await page.keyboard.press('Escape');
        await pictures.first().click();
        await press(button);
      } finally { wait.resolve(); }
    } else await press(button);
    const box = await expectImage('Piers', 2);
    assert(await viewer.evaluate(el => document.activeElement === el), 'pointer open should focus the dialog');
    assert(box.width <= Math.min(width, 1200) && Math.abs(box.width / box.height - 1.5) < .02, JSON.stringify(box));
    await shot(reader ? 'reader' : 'viewer');
    await checkZoom(page, photo, box, phone);
    assert(await viewer.evaluate(el => !!el.closest('#clew')), 'must stay under the People session cover');
    if (!reader && width === 1280) {
      await page.setViewportSize({ width: 680, height: 840 });
      assert(await viewer.locator('.picture-window').isVisible());
      assert((await viewer.locator('.picture-next').boundingBox()).width >= 44);
      await page.setViewportSize({ width, height: 800 });
    }
    await page.keyboard.press('=');
    assert((await photo.boundingBox()).width > box.width);
    await page.keyboard.press('0');
    assert.equal((await photo.boundingBox()).width, box.width);
    await page.keyboard.press('ArrowLeft');
    assert.equal((await expectImage('Key', 1)).width, 48);
    await page.keyboard.press('ArrowRight');
    await expectImage('Piers', 2);
    if (phone) await touchGestures(page, engine, box);
    else await viewer.locator('.picture-next').click();
    const small = await expectImage('Screen', 3);
    assert.equal(small.width, 180);
    if (!phone) await checkZoom(page, photo, small, false);
    if (phone) {
      assert(await page.locator('#all-threads').isHidden(), 'viewer swipe reached the thread list');
      // A drag on the dark space around a tiny picture is not a tap.
      if (engine === chromium) {
        const session = await page.context().newCDPSession(page);
        try {
          for (const [type, x] of [['touchStart', 60], ['touchMove', 200], ['touchMove', 305], ['touchEnd']]) {
            await session.send('Input.dispatchTouchEvent', { type, touchPoints: x ? [{ x, y: box.y + 20 }] : [] });
          }
        } finally { await session.detach(); }
      } else {
        await page.mouse.move(60, box.y + 20);
        await page.mouse.down();
        await page.mouse.move(305, box.y + 20, { steps: 5 });
        await page.mouse.up();
      }
      await expectImage('Piers', 2);
    }
    assert.deepEqual(history(), requests);
    await page.keyboard.press('Escape');
    await checkReturn();
    await button.press('Enter');
    await expectImage('Piers', 2);
    assert(await viewer.locator('.picture-close').evaluate(el => document.activeElement === el && el.matches(':focus-visible')));
    await press(viewer.locator('.picture-close'));
    await checkReturn();
    await press(button);
    await expectImage('Piers', 2);
    await page.keyboard.press('ArrowLeft');
    await expectImage('Key', 1);
    const outside = viewer.locator('.picture-stage');
    const position = { x: 20, y: 20 };
    if (phone) await outside.tap({ position });
    else await outside.click({ position });
    await checkReturn();
    if (!reader && !phone) {
      await press(button);
      await expectImage('Piers', 2);
      const opened = page.context().waitForEvent('page');
      await viewer.locator('.picture-window').click();
      const child = await opened;
      await child.waitForURL(origin + '/?image=media-Piers&message=' + await card.getAttribute('data-id'));
      assert(await child.evaluate(() => window.opener === null));
      child.setDefaultTimeout(7000);
      await child.locator('.image-page-view img[alt="Piers.png"]').waitFor();
      await child.locator('.picture-next').click();
      await child.locator('.image-page-view img[alt="Screen.png"]').waitFor();
      await child.close();
      await checkReturn();
    }
  }
  assert.equal(loaded.length, 2);
  assert.deepEqual(visits.failures(), []);
  console.log(engine.name(), width, 'thread + Reader passed', reads.length, 'verified reads');
}
for (const engine of [chromium, webkit]) {
  for (const [width, height] of [[1440, 900], [1280, 800], [390, 844]]) {
    const directory = await mkdtemp(join(scratch, 'pictures-'));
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
      const options = { viewport: { width, height }, hasTouch: width === 390, isMobile: width === 390 };
      const unavailable = await browser.newPage(options);
      unavailable.setDefaultTimeout(7000);
      try { await checkUnavailablePicture(unavailable, origin, engine, width); }
      finally { await unavailable.close(); }
      if (unavailableOnly) continue;
      const sizes = await browser.newPage(options);
      sizes.setDefaultTimeout(7000);
      try { await checkSizes(sizes, origin, engine, width); }
      finally { await sizes.close(); }
      const caption = await browser.newPage(options);
      caption.setDefaultTimeout(7000);
      try { await checkTopOfTopic(caption, origin, engine, width); }
      finally { await caption.close(); }
      for (const [reader, layout] of [[false, 'own'], [false, 'long'], [true, 'long'], [true, 'short']]) {
        const selection = await browser.newPage(options);
        selection.setDefaultTimeout(7000);
        try { await checkSelection(selection, origin, reader, layout); }
        finally { await selection.close(); }
      }
      // The Reader case below leaves a reply open, which protects its message from folding.
      const single = await browser.newPage(options);
      single.setDefaultTimeout(7000);
      try { await checkSingle(single, origin, engine, width); }
      finally { await single.close(); }
      const page = await browser.newPage(options);
      await beforePreload(page);
      page.setDefaultTimeout(7000);
      try {
        await check(page, origin, engine, width);
        if (width === 390) await checkWords(browser, origin);
      } catch (error) {
        console.error(engine.name(), width, await page.locator('.picture-status').allTextContents());
        if (process.env.CLEW_PICTURES) await page.screenshot({ path: join(process.env.CLEW_PICTURES, 'failure.png') });
        throw error;
      } finally { await page.close(); }
    } finally {
      await browser?.close();
      if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
      const [code] = await exited;
      assert.equal(code, 0);
      assert.deepEqual(await readdir(directory), []);
      await rmdir(directory);
    }
  }
}
