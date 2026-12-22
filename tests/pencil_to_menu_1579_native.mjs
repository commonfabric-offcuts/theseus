// Use this driver against both checkouts, with --before on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode] = process.argv.slice(2);
const before = mode === '--before';
const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const build = pencilBuild(['inline-composer.mjs', 'sheet-dense.css', 'pencil-destination.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
const outcome = 'Watershed Restoration and Wildlife Management Committee';
const long = 'Winter workshop on waterways and wilderness management across the Upper Columbia River and the surrounding mountain regions';
const targets = [
  ['short', 'Timetable', 'Isolated wiring'],
  ['long', long, outcome],
];

function measure(sheet) {
  const box = selector => {
    const node = sheet.querySelector(selector);
    const { left, top, right, bottom, width, height } = node.getBoundingClientRect();
    return { left, top, right, bottom, width, height, center: (top + bottom) / 2 };
  };
  const text = sheet.querySelector('#inline-post-destination > span');
  const style = getComputedStyle(text);
  return {
    tabs: box('#inline-kind'), who: box('#inline-who-chip'), close: box('#new-message-close'),
    chip: box('#inline-post-destination'), send: box('#inline-send'),
    sheet: sheet.clientWidth, content: sheet.scrollWidth,
    lines: Math.round(text.getBoundingClientRect().height / parseFloat(style.lineHeight)),
    ellipsis: style.textOverflow, clipped: text.scrollWidth > text.clientWidth + 1,
  };
}

async function exercise(browser, engine, origin, width, look) {
  const phone = width === 390;
  const label = engine + '-' + width + '-' + look;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  page.setDefaultTimeout(8000);
  const result = { label, version: browser.version(), errors: [], posts: [], frames: [] };
  results.push(result);
  page.on('pageerror', error => result.errors.push(error.message));
  page.on('request', request => {
    if (request.url().endsWith('/api/command') && request.postDataJSON().kind === 'message.post') result.posts.push('post');
  });
  const sheet = page.locator('#new-message-sheet[open]');
  const field = sheet.locator('#inline-writing-body');
  const chip = sheet.locator('#inline-post-destination');
  const press = node => phone ? node.tap() : node.click();
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=' + label);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    result.served = await verifyPencilBuild(page, build);
    await page.keyboard.press('Alt+KeyD');
    await sheet.locator('#inline-writing-body:not([readonly])').waitFor();
    if (!phone) {
      await sheet.screenshot({ path: join(out, label + '-unselected.png'), animations: 'disabled' });
      const { tabs, who } = await sheet.evaluate(measure);
      result.unselected = { tabs, who };
    }
    for (const [length, topic, workspace] of targets) {
      await field.fill('Please review #' + topic.split(' ')[0]);
      await field.press('End');
      await press(sheet.getByRole('option', { name: topic + ' in ' + workspace, exact: true }));
      await chip.waitFor();
      const name = workspace + ' › ' + topic;
      assert.equal(await chip.getAttribute('aria-label'), 'Clear destination ' + name);
      assert.equal(await field.inputValue(), 'Please review ');
      if (!phone) await chip.hover();
      const title = await chip.getAttribute('title');
      for (const narrow of phone ? [false] : [false, true]) {
        if (narrow) await sheet.evaluate(node => {
          node.style.minWidth = '0';
          node.style.maxWidth = '490px';
        });
        const frame = label + '-' + length + (narrow ? '-narrow' : '');
        await sheet.screenshot({ path: join(out, frame + '.png'), animations: 'disabled' });
        const layout = await sheet.evaluate(measure);
        result.frames.push({ frame, title, ...layout });
        const { tabs, who, close, chip: destination, send, lines, ellipsis, clipped } = layout;
        assert.ok(layout.content <= layout.sheet + 1 && destination.left >= 0 && send.right <= width, frame);
        assert.ok(who.width > 0 && destination.width > 0 && destination.right <= send.left, frame);
        assert.ok(Math.abs(destination.center - send.center) <= 2, frame);
        if (phone || narrow || before) assert.ok(who.top >= tabs.bottom - 1, frame);
        else {
          assert.ok(Math.abs(tabs.center - who.center) <= 2 && Math.abs(close.center - who.center) <= 2, frame);
          assert.ok(tabs.right <= who.left && who.right <= close.left, frame);
          const original = result.unselected;
          assert.ok(Math.abs(who.left - original.who.left) <= 1, frame + ' To moved after selection');
          assert.ok(Math.abs((who.left - tabs.right) - (original.who.left - original.tabs.right)) <= 1,
            frame + ' gap after tabs changed');
        }
        assert.ok(destination.top >= who.bottom - 1, frame);
        if (!before) {
          assert.equal(title, name);
          assert.equal(lines, 1, frame);
          if (length === 'long') {
            assert.equal(clipped, true, frame);
            assert.equal(ellipsis, 'ellipsis', frame);
          }
        } else assert.equal(title, null);
        if (narrow) await sheet.evaluate(node => {
          node.style.removeProperty('min-width');
          node.style.removeProperty('max-width');
        });
      }
      await press(sheet.locator('#inline-who-chip'));
      await sheet.locator('#inline-who-panel').waitFor();
      // On the control, a wrapped destination can put the phone's
      // resize grip over the close button. Check the real tap on the fix.
      if (before && phone) await page.keyboard.press('Escape');
      else await press(sheet.locator('#inline-who-done'));
      await sheet.locator('#inline-who-panel').waitFor({ state: 'hidden' });
      await press(chip);
      await chip.waitFor({ state: 'hidden' });
    }
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.posts, []);
    console.log(label, result.frames.length, 'frames passed');
  } catch (error) {
    await page.screenshot({ path: join(out, label + '-failure.png') });
    throw error;
  } finally { await page.close(); }
}

try {
  const { origin } = await control({ method: 'ready' });
  const workspaces = [{ id: 'western', title: outcome, team: [], purpose: '' }];
  const topics = [{ id: 'train', title: 'Timetable' }, { id: 'river', title: long, workspace_id: 'western' }];
  for (const engine of ['chromium', 'webkit']) for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const id = engine + '-' + width + '-' + look;
    topics.push({ id, title: 'Planning ' + id });
  }
  for (const answer of [...await control({ method: 'navigation_workspaces', workspaces }),
    ...await control({ method: 'navigation_topics', topics })]) assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
  for (const [engine, driver, executablePath] of [
    ['chromium', chromium, process.env.AIM_CHROME], ['webkit', webkit, process.env.AIM_WEBKIT],
  ]) {
    const browser = await driver.launch({ executablePath });
    try {
      for (const width of [1440, 390]) for (const look of ['black', 'paper']) await exercise(browser, engine, origin, width, look);
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  await writeFile(join(out, 'results.json'), JSON.stringify({ before, results }, null, 2));
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
