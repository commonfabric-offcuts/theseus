// Run from each checkout with OUT chromium|webkit. Use this driver on both sides.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css']);
const results = [];
await mkdir(out, { recursive: true });

async function seed(control) {
  const { origin, token, instance_id, actor } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const topic_id = 't1', ids = [];
  for (const body of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']) {
    const post = await control({ method: 'agent_message', operation_id: crypto.randomUUID(),
      topic_id, source: 'topic', sender: actor, body, divergence_reason: 'Pin target fixture.' });
    assert.equal(post.status, 'committed', JSON.stringify(post));
    const { message_id } = post.result;
    const pin = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'topic_pin.set',
      target: { topic_id, message_id }, args: { kind: 'message', pinned: true },
      expected: { authority: { authority_id, authority_epoch } } });
    assert.equal(pin.status, 'committed', JSON.stringify(pin));
    ids.push(message_id);
  }
  return { origin, ids };
}

function measure(strip) {
  strip.scrollIntoView({ block: 'center', behavior: 'instant' });
  const tiles = [...strip.querySelectorAll('.topic-pin-line')].map(line => {
    const column = line.getBoundingClientRect();
    const open = line.querySelector('.topic-pin-open'), remove = line.querySelector('.topic-pin-remove');
    const icon = open.querySelector('.topic-pin-icon').getBoundingClientRect();
    const circle = remove.getBoundingClientRect(), extra = getComputedStyle(remove, '::before');
    const width = parseFloat(extra.width), height = parseFloat(extra.height);
    const left = circle.right - parseFloat(extra.right) - width, top = circle.top + parseFloat(extra.top);
    const cx = icon.left + icon.width / 2, cy = icon.top + icon.height / 2;
    // Check the corners, edges and center of separate 44px squares in the browser's hit map.
    const offsets = [1, 22, 43];
    const owns = (button, x, y) => offsets.every(dx => offsets.every(dy =>
      document.elementFromPoint(x + dx, y + dy)?.closest('button') === button));
    return { x: column.x, bottom: column.bottom, width, height, top,
      inside: left >= column.left - .01 && left + width <= column.right + .01,
      unpinBottom: top + height, openTop: open.getBoundingClientRect().top, iconTop: icon.top,
      unpin: owns(remove, left, top), open: owns(open, cx - 22, cy - 22) };
  });
  return { scroll: strip.scrollWidth, client: strip.clientWidth, page: document.documentElement.scrollWidth, tiles };
}

async function check(page, sample, control) {
  const { origin, ids } = await seed(control);
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), sample.look);
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  const strip = page.locator('#topic-pins'), pins = strip.locator('.topic-pin');
  await strip.locator('.topic-pins-more').tap();
  await pins.nth(7).locator('.topic-pin-open').waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('html').getAttribute('data-look'), sample.look);
  sample.served = await verifyPencilBuild(page, build);
  const { scroll, client, page: pageWidth, tiles } = sample.geometry = await strip.evaluate(measure);
  await page.screenshot({ path: join(out, sample.label + '.png'), animations: 'disabled' });
  assert.ok(scroll <= client, 'Strip scroll width ' + scroll + ' exceeds ' + client);
  assert.ok(pageWidth <= sample.width);
  assert.equal(tiles.length, 8);
  assert.equal(new Set(tiles.map(tile => tile.x)).size, 4);
  for (const [i, tile] of tiles.entries()) {
    assert.ok(tile.width >= 44 && tile.height >= 44 && tile.inside && tile.unpin && tile.open, JSON.stringify(tile));
    assert.ok(tile.unpinBottom <= tile.openTop && tile.openTop <= tile.iconTop, JSON.stringify(tile));
    if (i >= 4) assert.ok(tile.top >= tiles[i - 4].bottom, 'Unpin overlaps the preceding row');
  }

  const writes = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/command') return;
    const command = request.postDataJSON();
    if (command.kind === 'topic_pin.set') writes.push(command);
  });
  // Tap each icon and caption independently, then unpin right-to-left so the columns stay fixed.
  for (let i = 0; i < ids.length; i++) {
    const pin = pins.nth(i), panel = pin.locator('.topic-pin-panel');
    const icon = pin.locator('.topic-pin-icon');
    // The conversation path starts along the top stroke. Tap the rendered line
    // itself, even if a different button would receive the touch.
    const stroke = await icon.locator('svg[data-glyph=conversation] path').evaluate(path => {
      path.closest('.topic-pin-line').scrollIntoView({ block: 'center', behavior: 'instant' });
      const { x, y } = path.getPointAtLength(5).matrixTransform(path.getScreenCTM());
      return { x, y, hit: document.elementFromPoint(x, y)?.closest('button')?.className };
    });
    sample.strokes.push(stroke);
    const nearCenter = await icon.evaluate(el => ({ x: el.clientWidth / 2 - 6, y: el.clientHeight / 2 - 6 }));
    for (const tap of [() => page.touchscreen.tap(stroke.x, stroke.y), () => icon.tap({ position: nearCenter }),
      () => icon.tap(), () => pin.locator('.topic-pin-title').tap()]) {
      await tap();
      await panel.waitFor();
      await panel.locator('.topic-pin-fold').tap();
      await panel.waitFor({ state: 'hidden' });
      assert.equal(writes.length, 0);
      assert.equal(stroke.hit, 'topic-pin-open');
      sample.opens++;
    }
  }
  for (let i = ids.length - 1; i >= 0; i--) {
    const remove = pins.nth(i).locator('.topic-pin-remove');
    const point = await remove.evaluate((button, extension) => {
      button.scrollIntoView({ block: 'center', behavior: 'instant' });
      const box = button.getBoundingClientRect();
      return { x: extension ? box.right - 38 : box.left + box.width / 2, y: box.top + box.height / 2 };
    }, i >= 4);
    const [response] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON().kind === 'topic_pin.set'),
      page.touchscreen.tap(point.x, point.y),
    ]);
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed');
    assert.deepEqual(receipt.result, { topic_id: 't1', message_id: ids[i], kind: 'message', pinned: false, changed: true });
    await pins.nth(i).waitFor({ state: 'detached' });
    assert.equal(await pins.count(), i);
    sample.unpins.push({ point, id: ids[i] });
    assert.equal(writes.length, sample.unpins.length);
  }
}

const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [320, 390]) for (const look of ['black', 'paper']) {
    const label = [engine, width, look].join('-');
    const sample = { label, width, look, version: browser.version(), opens: 0, strokes: [], unpins: [], errors: [] };
    results.push(sample);
    const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true,
      reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => sample.errors.push(error.stack));
    const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live',
      '--teardown-observations', join(out, label + '-teardown.jsonl')]);
    const { control, exit, errors } = fixtureControl(child);
    try {
      await check(page, sample, control);
      assert.deepEqual(sample.errors, []);
      console.log(label, 'passed');
    } catch (error) {
      sample.failure = error.stack;
      console.error(label, error);
      process.exitCode = 1;
      await page.screenshot({ path: join(out, label + '-failure.png') });
    } finally {
      child.stdin.end();
      await page.close();
      assert.deepEqual(await exit, { code: 0, signal: null }, errors());
    }
  }
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(results, null, 2) + '\n');
}
