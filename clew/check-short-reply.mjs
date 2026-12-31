// A short folded thread can run out of scrolling room during a live arrival.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const fixture = fileURLToPath(new URL('short-reply.py', import.meta.url));

async function check(browser, name, height, expanded) {
  const host = spawn('/usr/bin/python3', ['-IB', fixture, checkout, scratch], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  let page;
  try {
    const { origin, instance, middle } = await read();
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(instance, 'scale-1250');
    page = await browser.newPage({ viewport: { width: 390, height }, hasTouch: true, isMobile: true, colorScheme: 'dark' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(6000);
    const settle = () => page.evaluate(async () => {
      await document.fonts.ready;
      for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
    });
    const picture = async phase => {
      if (!CLEW_PICTURES) return;
      await page.screenshot({ path: [CLEW_PICTURES, name + '-' + height + '-' +
        (expanded ? 'expanded' : 'folded') + '-' + phase + '.png'].join('/') });
    };
    const row = id => page.locator('.message-card[data-id="' + id + '"]');
    const fold = page.locator('.stack-run');
    await page.goto(origin + '/clew/?topic=garden');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await fold.waitFor();
    if (expanded) {
      await fold.tap();
      await row(middle).waitFor({ state: 'attached' });
    }
    const box = page.locator('#inline-writing-body');
    await box.tap();
    await settle();
    assert.equal(await fold.getAttribute('aria-expanded'), String(expanded));
    const letters = 'abcdefghijklmnopqrstuvwxyz1234';
    await picture('before');
    await box.evaluate(field => {
      const initial = field.getBoundingClientRect().top;
      const trace = window.typing = { field, initial, shift: 0, keys: 0 };
      const sample = () => {
        trace.shift = Math.max(trace.shift, Math.abs(field.getBoundingClientRect().top - initial));
        trace.frame = requestAnimationFrame(sample);
      };
      sample();
      field.addEventListener('keydown', event => { if (event.key.length === 1) trace.keys++; });
    });
    await page.keyboard.type(letters.slice(0, 7), { delay: 18 });
    host.stdin.write('arrival\n');
    const id = await read();
    await row(id).waitFor({ state: 'attached' });
    // Keep typing without asking Playwright to focus the field again.
    await page.keyboard.type(letters.slice(7), { delay: 18 });
    await settle();
    const result = await box.evaluate(field => {
      const { frame, initial, shift, keys } = window.typing;
      cancelAnimationFrame(frame);
      return { initial, shift, keys, focused: field === window.typing.field && document.activeElement === field,
        caret: [field.selectionStart, field.selectionEnd], viewport: [innerWidth, innerHeight] };
    });
    await picture('after');
    console.log(JSON.stringify({ name, version: browser.version(), height, expanded, ...result, errors }));
    assert.deepEqual(errors, []);
    assert.deepEqual(result.viewport, [390, height]);
    assert.equal(await fold.getAttribute('aria-expanded'), String(expanded));
    assert.equal(await box.inputValue(), letters);
    assert.equal(result.keys, letters.length);
    assert.equal(result.focused, true);
    assert.deepEqual(result.caret, [letters.length, letters.length]);
    assert.equal(result.shift, 0);
  } finally {
    await page?.close();
    if (!host.stdin.destroyed) host.stdin.end();
    assert.equal((await exit)[0], 0);
  }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try {
    for (const height of [844, 240]) for (const expanded of [false, true]) {
      try { await check(browser, engine.name(), height, expanded); }
      catch (error) {
        console.error(engine.name(), { height, expanded }, error);
        process.exitCode = 1;
      }
    }
  } finally { await browser.close(); }
}
