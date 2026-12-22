// Run from either checkout with an evidence directory and chromium or webkit.
// --before expects the Reader clipping on the unpatched checkout.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const build = pencilBuild(['aim.css', 'image-rows.mjs']);
const drivers = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });

// Give the real paste listener a picture without reading or changing the system clipboard.
async function paste(field) {
  await field.focus();
  assert.ok(await field.evaluate(async node => {
    const canvas = document.createElement('canvas');
    canvas.width = 48; canvas.height = 36;
    const context = canvas.getContext('2d');
    context.fillStyle = '#86c4dc'; context.fillRect(0, 0, 48, 36);
    context.fillStyle = '#337369'; context.fillRect(0, 20, 48, 16);
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const data = new DataTransfer();
    data.items.add(new File([png], 'harbor.png', { type: 'image/png' }));
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    node.dispatchEvent(event);
    return event.defaultPrevented;
  }));
}

// The pseudo-element's containing block is the thumbnail row's padding box.
// Measure all four edges against the strip's actual scrollport, excluding borders.
function clearance(row) {
  const strip = row.closest('.image-strip'), box = strip.getBoundingClientRect();
  const chip = row.getBoundingClientRect(), mark = getComputedStyle(row, '::after');
  const left = chip.left + row.clientLeft + parseFloat(mark.left) - box.left - strip.clientLeft;
  const top = chip.top + row.clientTop + parseFloat(mark.top) - box.top - strip.clientTop;
  const width = parseFloat(mark.width), height = parseFloat(mark.height);
  return { left, top, right: strip.clientWidth - left - width, bottom: strip.clientHeight - top - height,
    width, height, content: mark.content, overflow: strip.scrollWidth - strip.clientWidth,
    coarse: matchMedia('(pointer: coarse)').matches, look: document.documentElement.dataset.look };
}

const browser = await drivers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const topic = 'harbor-' + width + '-' + look;
    const [seed] = await control({ method: 'navigation_topics', topics: [
      { id: topic, title: 'Harbor survey', participants: [agent] },
    ] });
    const reply = await control({ method: 'agent_message', operation_id: 'map-' + topic, topic_id: topic,
      whole_topic: true, body: 'Can you share a picture of the harbor?', post_args: { intent: 'tell',
        addressees: [actor], reply_to: seed.result.message_id, reply_without_quote: 'Request a picture.' } });
    assert.equal(reply.status, 'committed');
    for (const surface of ['reader', 'feed']) {
      const reader = surface === 'reader', prefix = [out + '/' + engine, width, look, surface].join('-');
      const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
        isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
      const result = { engine, version: browser.version(), head, before, width, look, surface, attempts: [], errors: [] };
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => result.errors.push(error.message));
      try {
        await page.addInitScript(theme => localStorage.setItem('theseus-look', theme), look);
        await page.route('**/api/media/upload', route => route.abort('failed'));
        await page.goto(origin + '/?topic=' + topic + (reader ? '&message=' + reply.result.message_id : ''));
        await page.locator('body[data-ready=true]').waitFor();
        result.assets = await verifyPencilBuild(page, build);
        const press = target => phone ? target.tap() : target.click();
        const field = page.locator(reader ? '#reader[open] #writing-body' : '#inline-writing-body');
        if (!reader && !await field.isVisible()) await press(page.locator('#new-message'));
        await field.fill('Here is the view from the pier.');
        const strip = page.locator(reader ? '#writing-attachments' : '#inline-attachments');
        const row = strip.locator('.image-choice[data-needs]');
        for (let attempt = 1; attempt <= 2; attempt++) {
          await Promise.all([page.waitForRequest('**/api/media/upload'), paste(field)]);
          await row.waitFor();
          await row.scrollIntoViewIfNeeded();
          const mark = await row.evaluate(clearance);
          result.attempts.push(mark);
          await page.screenshot({ path: prefix + '-' + attempt + '.png' });
          assert.equal(mark.look, look);
          assert.equal(mark.coarse, phone);
          assert.equal(mark.content, '"!"');
          assert.ok(mark.width > 0 && mark.width === mark.height);
          assert.equal(mark.overflow, 0);
          assert.ok(Math.min(mark.top, mark.right, mark.bottom) >= 0, JSON.stringify(mark));
          assert.ok(before && reader ? mark.left < 0 : mark.left >= 0, JSON.stringify(mark));
          await press(row.locator('[data-method=remove]'));
          await strip.locator('.image-choice').waitFor({ state: 'detached' });
        }
        assert.equal(await field.inputValue(), 'Here is the view from the pier.');
        assert.deepEqual(result.errors, []);
        console.log(prefix, result.attempts.map(mark => mark.left));
      } catch (error) {
        await page.screenshot({ path: prefix + '-failure.png' }).catch(() => {});
        throw error;
      } finally {
        await writeFile(prefix + '.json', JSON.stringify(result, null, 2));
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
