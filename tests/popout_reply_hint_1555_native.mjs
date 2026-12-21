// Run from either checkout with OUT chromium|webkit [label regex] [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, filter = '.'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const build = pencilBuild(['aim.css', 'look.css', 'stack-look.css', 'message-menu.mjs', 'topic-pins.mjs', 'message-windows.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

function measure(button) {
  const rect = node => {
    const { left, top, right, bottom, width, height } = node.getBoundingClientRect();
    return { left, top, right, bottom, width, height };
  };
  const parts = ['[data-glyph=reply]', '.message-reply-label', 'kbd'].map(s => rect(button.querySelector(s)));
  const box = rect(button);
  const fits = parts.every(p => p.width > 0 && p.height > 0 && p.left > box.left && p.right < box.right &&
    p.top >= box.top && p.bottom <= box.bottom) && parts[0].right < parts[1].left && parts[1].right < parts[2].left &&
    Math.max(...parts.map(p => p.top)) < Math.min(...parts.map(p => p.bottom));
  return { box, parts, fits, radius: getComputedStyle(button).borderRadius };
}

async function widen(page, panel) {
  const drag = async (selector, dx, dy) => {
    const { x, y } = await panel.locator(selector).boundingBox();
    await page.mouse.move(x + 5, y + 8);
    await page.mouse.down();
    await page.mouse.move(x + 5 + dx, y + 8 + dy, { steps: 7 });
    await page.mouse.up();
  };
  await drag('.message-window-header', -300, -100);
  await drag('.message-window-resize', 240, 0);
}

async function checkCircles(panel) {
  const circles = await panel.locator('.message-window-footer-actions :is(.reaction-first[data-thumb-chip],.message-window-reply)')
    .evaluateAll(buttons => buttons.map(b => {
      const { width, height } = b.getBoundingClientRect();
      return { width, height, radius: getComputedStyle(b).borderRadius };
    }));
  const circle = { width: 32, height: 32, radius: '50%' };
  assert.deepEqual(circles, [circle, circle]);
  return circles;
}

try {
  const { origin, token, instance_id, agent } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const topic_id = 't1';
  const { message_id } = committed(await control({ method: 'agent_message', operation_id: 'pier',
    sender: agent, join: true, source: 'topic', topic_id, read: true, divergence_reason: 'Field notes.',
    body: 'The west pier opens at nine. Meet by the ferry gate.' }));
  committed(await api.command({ v: 1, instance_id, operation_id: 'pin-pier', kind: 'topic_pin.set',
    target: { topic_id, message_id }, args: { kind: 'message', pinned: true },
    expected: { authority: { authority_id, authority_epoch } } }));
  for (const width of [390, 600, 1440]) for (const look of ['black', 'paper']) for (const touch of [false, true]) {
    if (touch && width === 1440) continue;
    const label = [engine, width, look, touch ? 'touch' : 'mouse'].join('-');
    if (!new RegExp(filter).test(label)) continue;
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: touch, isMobile: touch,
      colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    page.setDefaultTimeout(6000);
    const path = name => join(out, label + '-' + name);
    const facts = { label, before, browser: browser.version(), errors: [], cycles: [] };
    page.on('pageerror', error => facts.errors.push(error.message));
    try {
      await page.addInitScript(({ look, width, touch }) => {
        localStorage.setItem('theseus-look', look);
        // Permit the desktop pop-out below its usual launch threshold, as in
        // message_window_fit_759_native. CSS and touch eligibility stay native.
        if (!touch && width < 761) {
          const media = window.matchMedia.bind(window);
          window.matchMedia = query => media(query === '(min-width: 761px) and (any-pointer: fine)'
            ? '(any-pointer: fine)' : query);
        }
      }, { look, width, touch });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      facts.assets = await verifyPencilBuild(page, build);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      assert.equal(await page.evaluate(() => matchMedia('(pointer:coarse)').matches), touch);
      const feed = page.locator('#messages .message-card[data-id="' + message_id + '"]');
      const pill = feed.locator('[data-reply-pill]');
      await feed.waitFor();
      if (touch) {
        await feed.locator(':scope > .message-reactions').tap();
        await pill.waitFor();
        facts.touch = await pill.evaluate(measure);
        assert.ok(facts.touch.box.width >= 44 && facts.touch.box.height >= 44);
        assert.equal(facts.touch.parts[2].width, 0, 'the shortcut is hidden on touch');
        assert.equal(await feed.locator('[data-card-tool=pop]').isVisible(), false);
        await feed.screenshot({ path: path('feed.png') });
      } else {
        const panel = page.locator('[data-window-message="' + message_id + '"]');
        const hint = panel.locator('.message-card-reply[data-reply-pill]');
        await page.locator('.topic-pin-open').click();
        for (const cycle of [1, 2]) {
          await page.locator('.topic-pin-launch').click();
          await hint.waitFor();
          const wide = width === 1440 && cycle === 2;
          if (wide) await widen(page, panel);
          await page.mouse.move(1, 1);
          const windowWidth = (await panel.boundingBox()).width;
          if (wide) assert.ok(windowWidth >= 600, 'wide desktop pop-out');
          assert.ok(windowWidth <= width && (width > 760 || windowWidth >= width - 1));
          assert.equal(await hint.locator('.message-reply-label').textContent(), 'Reply');
          assert.equal(await hint.locator('kbd').textContent(), 'R');
          const idle = await hint.evaluate(measure);
          const circles = await checkCircles(panel);
          if (cycle === 1 || wide) await panel.screenshot({ path: path(wide ? 'wide.png' : 'popout.png') });
          await hint.hover();
          const hover = await hint.evaluate(measure);
          facts.cycles.push({ windowWidth, idle, hover, circles });
          for (const layout of [idle, hover]) {
            assert.equal(layout.fits, !before, 'the entire Reply hint must fit inside its button on one line');
            assert.equal(layout.radius === '50%', before);
          }
          await hint.click();
          const field = panel.locator('.card-reply-composer').getByRole('textbox', { name: 'Reply', exact: true });
          await field.waitFor();
          await page.keyboard.press('Escape');
          await field.waitFor({ state: 'hidden' });
          await panel.locator('.message-window-close').click();
          await feed.waitFor();
          await feed.hover();
          await pill.waitFor();
          facts.returned = await pill.evaluate(measure);
          assert.ok(facts.returned.fits);
        }
      }
      assert.deepEqual(facts.errors, []);
      console.log(label, touch ? 'touch' : facts.cycles.map(c => [c.windowWidth, c.idle.box.width, c.idle.fits]));
    } catch (error) {
      await page.screenshot({ path: path('error.png') }).catch(() => {});
      throw error;
    } finally {
      await writeFile(path('result.json'), JSON.stringify(facts, null, 2));
      await page.close();
    }
  }
} finally {
  await browser.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
