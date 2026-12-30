// Run this driver from either checkout with OUTPUT and chromium or webkit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { seedMessage } from './posting_seed.mjs';

const [out, engine] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'write-black.css', 'reader-dense.css', 'sheet-dense.css']);
const rows = [], faults = [];
await mkdir(out, { recursive: true });

// Composite transparent fields over the actual composer, then the dashed line over its fill.
function measure(node) {
  const style = getComputedStyle(node);
  const ctx = document.createElement('canvas').getContext('2d');
  const paint = color => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); };
  ctx.globalCompositeOperation = 'destination-over';
  for (let el = node; el; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (s.opacity !== '1' || s.backgroundImage !== 'none') throw Error('unexpected layer on ' + el.id);
    paint(s.backgroundColor);
    if (ctx.getImageData(0, 0, 1, 1).data[3] === 255) break;
  }
  if (ctx.getImageData(0, 0, 1, 1).data[3] !== 255) throw Error('no opaque background');
  ctx.globalCompositeOperation = 'source-over';
  const rgb = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
  const fill = rgb();
  paint(style.borderTopColor);
  return { fill, line: rgb(), style: style.borderStyle, borderWidth: style.borderWidth };
}

function luminance(rgb) {
  const [r, g, b] = rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return .2126 * r + .7152 * g + .0722 * b;
}

async function visit(browser, width) {
  const phone = width < 760;
  const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
    '--teardown-observations', join(out, width + '-cleanup.jsonl')]);
  const { control, exit, errors } = fixtureControl(fixture);
  const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
    colorScheme: 'light', reducedMotion: 'reduce', serviceWorkers: 'block' });
  context.on('weberror', event => faults.push(event.error().message));
  context.setDefaultTimeout(12000);
  context.setDefaultNavigationTimeout(30000);
  const page = await context.newPage();
  const press = button => phone ? button.tap() : button.click();
  const schemes = ['light', 'dark'];
  const shot = key => page.screenshot({ path: join(out, width + '-' + key + '.png'), animations: 'disabled' });

  async function check(place, composer, agent) {
    const field = composer.locator('textarea[id$="writing-body"]'), chip = composer.locator('.who-chip');
    await field.fill('Please keep the guest list private.');
    await press(chip);
    const whisper = composer.locator('button[data-intent="whisper"]');
    if (await whisper.isDisabled()) {
      if (phone) await press(composer.locator('[id$="recipient-open"]'));
      await press(page.locator('button[data-name="' + agent + '"]:visible'));
      if (phone) await press(page.locator('[id$="recipient-done"]:visible'));
    }
    await press(whisper);
    await page.keyboard.press('Escape');
    await whisper.waitFor({ state: 'hidden' });
    await page.mouse.move(2, 2);
    await composer.locator('[data-save="saving"]').waitFor({ state: 'detached' });
    for (const scheme of schemes) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForFunction(s => matchMedia('(prefers-color-scheme: ' + s + ')').matches, scheme);
      for (const [part, locator] of [['field', field], ['chip', chip]]) {
        await locator.waitFor();
        const sample = await locator.evaluate(measure);
        assert.equal(sample.style, 'dashed', place + ' ' + part);
        assert.equal(sample.borderWidth, '1px');
        const [low, high] = [sample.line, sample.fill].map(luminance).sort((a, b) => a - b);
        rows.push({ width, place, scheme, part, ...sample, ratio: (high + .05) / (low + .05) });
      }
      await shot(place + '-' + scheme);
    }
    await press(chip);
    await press(composer.locator('button[data-intent="tell"]'));
    await page.keyboard.press('Escape');
    await whisper.waitFor({ state: 'hidden' });
    for (const locator of [field, chip]) assert.notEqual(await locator.evaluate(el => getComputedStyle(el).borderTopStyle), 'dashed');
    await page.emulateMedia({ colorScheme: 'light' });
  }

  try {
    const { origin, agent, topic_id } = await control({ method: 'ready' });
    const post = (operation_id, body, extra = {}) => seedMessage(control, {
      method: 'agent_message', operation_id, body, source: 'topic', read: true, ...extra,
    }).then(r => r.result.message_id);
    const url = origin + '/?topic=' + topic_id;
    const privateId = await post('private', 'Just for you.', { sender: 'person', whisper: true, addressees: [agent] });
    const publicId = await post('public', 'The meeting starts at ten.');
    const reading = await context.newPage();
    await reading.goto(url + '&message=' + privateId);
    const privateSource = reading.locator('#reader[open] #source-body');
    await privateSource.getByText('Just for you.', { exact: true }).waitFor();
    assert.deepEqual(await privateSource.evaluate(el => [getComputedStyle(el).borderTopStyle, getComputedStyle(el).borderTopColor]),
      ['dashed', 'rgb(34, 42, 48)']);
    await reading.screenshot({ path: join(out, width + '-private-reading.png') });
    await reading.close();
    await page.goto(url + '&message=' + publicId);
    const source = page.locator('#reader[open] #source-body');
    await source.getByText('The meeting starts at ten.', { exact: true }).waitFor();
    await verifyPencilBuild(page, build);
    assert.notEqual(await source.evaluate(el => getComputedStyle(el).borderTopStyle), 'dashed');
    await check('reader', page.locator('#reader-composer'), agent);
    await press(page.locator('#reader-close'));
    await check('card', page.locator('#reply-' + publicId + '-composer'), agent);
    await check('inline', page.locator('#inline-composer'), agent);
    if (phone) await press(page.locator('#things-open'));
    await press(page.locator('#new-message'));
    await press(page.locator('#inline-kind-message'));
    await check('pencil', page.locator('#new-message-sheet[open] #inline-composer'), agent);
  } catch (error) {
    await shot('error').catch(() => {});
    throw error;
  } finally {
    await context.close();
    fixture.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}

const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [1280, 390]) await visit(browser, width);
} finally {
  if (engine === 'chromium') {
    const session = await browser.newBrowserCDPSession();
    await session.send('Browser.close');
    if (browser.isConnected()) await new Promise(done => browser.once('disconnected', done));
  } else await browser.close();
  await writeFile(join(out, 'contrast.json'), JSON.stringify({ build, rows, faults }, null, 2));
}
assert.deepEqual(faults, []);
assert.equal(rows.length, 32);
assert.deepEqual(rows.filter(row => row.ratio < 3), [], 'Whisper lines must contrast with their own fill');
