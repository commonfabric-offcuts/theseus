// Native title and menu gestures against a disposable Core board.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', scratch],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');

const editor = page => page.getByRole('textbox', { name: 'Thread title' });
const title = page => page.locator('#thread-title');
const notice = page => page.locator('#thread-rename-notice');
const gesture = (phone, node, options) => phone ? node.tap(options) : node.click(options);
const root = page => page.locator('#messages').getAttribute('data-thread-id');
async function open(page, href) {
  await page.goto(href);
  await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
}
async function fromMenu(page, phone) {
  const bounds = await title(page).boundingBox();
  await gesture(phone, title(page), { position: { x: bounds.width - 16, y: phone ? 25 : 12 } });
  await gesture(phone, page.getByRole('menuitem', { name: 'Rename', exact: true }));
  await editor(page).waitFor();
}
async function shown(page, words) {
  await title(page).and(page.getByText(words, { exact: true })).waitFor({ state: 'attached' });
}
async function scenario(browser, origin, width) {
  const phone = width === 390, preview = width === 1280;
  const settings = { hasTouch: phone, viewport: { width, height: phone ? 844 : 900 } };
  const page = await browser.newPage(settings);
  page.setDefaultTimeout(6500);
  let second;
  try {
    const engine = browser.browserType().name(), suffix = engine + ' ' + width;
    const writes = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (request.url() !== origin + '/api/command') return;
      const body = request.postDataJSON();
      if (body.kind === 'stack.name') writes.push(body);
    });
    await open(page, origin + '/clew/?topic=orchard');
    const id = await root(page), initial = await title(page).textContent();
    assert(id && initial);
    const field = editor(page);
    const picture = async kind => {
      if (CLEW_PICTURES && (phone || preview)) {
        await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-' + kind + '.png') });
      }
    };
    const direct = { position: { x: 12, y: phone ? 25 : 12 } };
    await title(page).dblclick(direct);
    if (phone) {
      assert.equal(await field.count(), 0);
      await fromMenu(page, phone);
    } else {
      await field.waitFor();
    }
    assert(await field.evaluate(node => document.activeElement === node));
    assert.equal(await field.inputValue(), initial);
    await field.fill('A new name for the orchard');
    await picture('rename');
    if (preview) return;
    await page.keyboard.press('Escape');
    assert.equal(await field.count(), 0);
    await shown(page, initial);

    await fromMenu(page, phone);
    await field.fill('   ');
    await page.keyboard.press('Enter');
    assert.match(await notice(page).textContent(), /Enter a title/);
    assert.equal(writes.length, 0);
    let saved = 'Orchard renamed ' + suffix;
    await field.fill(saved);
    if (phone) await page.getByRole('button', { name: 'Save', exact: true }).tap();
    else await page.keyboard.press('Enter');
    await field.waitFor({ state: 'detached' });
    await shown(page, saved);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].target.message_id, id);

    await fromMenu(page, phone);
    const typed = 'My unfinished title ' + suffix;
    await field.fill(typed);
    second = await browser.newPage(settings);
    await open(second, origin + '/clew/?topic=orchard&message=' + id);
    await fromMenu(second, phone);
    saved = 'Changed in another tab ' + suffix;
    await editor(second).fill(saved);
    await second.keyboard.press('Enter');
    await shown(second, saved);
    await shown(page, saved);
    assert.match(await notice(page).textContent(), /renamed this thread/);
    assert.equal(await field.inputValue(), typed);
    await picture('conflict');
    await page.keyboard.press('Enter');
    assert.equal(writes.length, 1);
    await gesture(phone, page.getByRole('button', { name: 'Save my title', exact: true }));
    await field.waitFor({ state: 'detached' });
    await shown(page, typed);
    assert.equal(writes.length, 2);
    assert.equal(writes[1].expected.name_revision, writes[0].expected.name_revision + 2);

    // Also let Core see a stale revision before this tab hears the new name.
    await fromMenu(page, phone);
    const stale = 'Words kept after refusal ' + suffix;
    await field.fill(stale);
    const view = origin + '/api/view';
    let release;
    const paused = new Promise(resolve => { release = resolve; });
    const hold = async route => { await paused; await route.continue(); };
    await page.route(view, hold);
    try {
      await fromMenu(second, phone);
      saved = 'Newer title at Core ' + suffix;
      await editor(second).fill(saved);
      await second.keyboard.press('Enter');
      await shown(second, saved);
      const refused = page.waitForResponse(response => {
        if (response.url() !== origin + '/api/command') return false;
        const request = response.request().postDataJSON();
        return request.kind === 'stack.name' && request.args.name === stale;
      });
      await page.keyboard.press('Enter');
      const receipt = await (await refused).json();
      assert.equal(receipt.error?.code, 'REVISION_CONFLICT');
      assert.equal(await field.inputValue(), stale);
    } finally {
      release();
      await page.unroute(view, hold);
    }
    await shown(page, saved);
    assert(await page.getByRole('button', { name: 'Save my title', exact: true }).isEnabled());
    await gesture(phone, page.getByRole('button', { name: 'Cancel', exact: true }));
    await shown(page, saved);

    const threads = page.locator('#phone-nav button[aria-controls=all-threads]');
    if (phone) await gesture(phone, threads);
    const rail = phone ? '#all-threads' : '#threads';
    const other = page.locator(rail + ' a[data-thread-id]:not([data-thread-id="' + id + '"])').filter({ visible: true }).first();
    const nextId = await other.getAttribute('data-thread-id');
    assert(nextId);
    await gesture(phone, other, { position: { x: 10, y: 10 } });
    await page.locator('#messages[data-thread-id="' + nextId + '"]').waitFor({ state: 'attached' });
    assert.equal(await field.count(), 0);
    assert.deepEqual(errors, []);
    console.log(suffix + ' title, menu, empty, cancel, save, concurrent rename, list click');
  } finally {
    await second?.close();
    await page.close();
  }
}

const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
const failures = [];
try {
  const { value } = await lines.next();
  const { origin } = JSON.parse(value);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of CLEW_PICTURES ? [1440, 390, 1280] : [1440, 390]) {
        try { await scenario(browser, origin, width); }
        catch (error) {
          console.error(engine.name() + ' ' + width, error);
          failures.push(error);
        }
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end();
  await exited;
}
assert.equal(failures.length, 0, 'Thread rename scenarios failed');
