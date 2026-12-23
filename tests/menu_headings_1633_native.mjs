// Run from either checkout with OUT chromium|webkit [--before]. Uses a disposable UI fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['message-menu.mjs', 'topic-pins.mjs', 'aim.css', 'team-page.css', 'stack-look.css']);
const title = 'Footbridge inspection notes for the December safety review — '.padEnd(300, 'W');
const file = 'Footbridge inspection report '.padEnd(196, 'R') + '.txt';

async function seed(control) {
  const { origin, instance_id, actor, token } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const committed = receipt => assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
  const command = async (kind, target, args, expected = {}) => committed(await api.command({
    v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
    expected: { ...expected, authority: { authority_id, authority_epoch } },
  }));
  const item_id = 'inspection', topic_id = 't1';
  committed(await control({ method: 'agent_message', sender: actor, source: 'topic', topic_id,
    operation_id: crypto.randomUUID(), body: 'Review the attached inspection report.',
    attachments: [{ name: file, text: 'South gate checked.' }] }));
  await command('memory.create', { item_id, owner_scope: { kind: 'topic', id: topic_id } },
    { title, body: 'Walkthrough notes', attachments: [], references: [] }, { item_revision: 0 });
  await command('topic_pin.set', { topic_id, item_id }, { kind: 'page', pinned: true });
  return origin;
}

// Measure against a copy with exactly the same actions, independent of padding,
// fonts, palette minimums and any key hints added by the platform.
function measure(heading) {
  const menu = heading.parentElement;
  const copy = menu.cloneNode(true);
  copy.style.visibility = 'hidden';
  menu.after(copy);
  const sample = copy.querySelector('.menu-heading');
  sample.textContent = 'M';
  const css = getComputedStyle(heading);
  const padding = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
  const line = sample.clientHeight - padding;
  sample.remove();
  const actionWidth = copy.getBoundingClientRect().width;
  copy.remove();
  const { width, left, right, top, bottom } = menu.getBoundingClientRect();
  return { label: menu.getAttribute('aria-label'), width, actionWidth, left, right, top, bottom,
    sheet: menu.classList.contains('menu-sheet'), text: heading.textContent, title: heading.title,
    lines: (heading.clientHeight - padding) / line, clamp: css.webkitLineClamp, overflow: css.overflowY,
    bottomPadding: css.paddingBottom, overflowX: menu.scrollWidth - menu.clientWidth };
}

async function check(browser, origin, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, isMobile: phone,
    hasTouch: phone, reducedMotion: 'reduce', colorScheme: phone ? 'dark' : 'light' });
  const result = { engine, version: browser.version(), width, before, checks: [], errors: [] };
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => result.errors.push(error.message));
  const path = name => join(out, engine + '-' + width + '-' + name);
  try {
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    result.assets = await verifyPencilBuild(page, build);
    const open = async (tile, kind, words) => {
      for (let i = 0; i < 2; i++) {
        await tile.scrollIntoViewIfNeeded();
        if (phone) await tile.press('Shift+F10');
        else await tile.click({ button: 'right' });
        const heading = page.locator('.message-menu-list:visible > .menu-heading').filter({ hasText: words });
        await heading.waitFor();
        const m = await heading.evaluate(measure);
        result.checks.push(m);
        if (!i) await page.screenshot({ path: path(kind + '.png'), animations: 'disabled' });
        assert.equal(m.text, words);
        assert.equal(m.sheet, phone);
        if (!before) {
          assert.equal(m.title, words);
          assert.equal(m.clamp, '2');
          assert.equal(m.overflow, 'hidden');
          assert.equal(m.bottomPadding, '0px', 'clipped third line must not paint into padding');
          assert.ok(Math.abs(m.lines - 2) < 0.15, JSON.stringify(m));
          assert.ok(Math.abs(m.width - m.actionWidth) <= 1, JSON.stringify(m));
          // Notebook palettes already reserve 16px on narrow screens.
          if (phone) assert.equal(m.width, kind === 'page' ? width - 16 : width);
          assert.ok(m.overflowX <= 1 && m.left >= -1 && m.right <= width + 1, JSON.stringify(m));
        }
        await page.keyboard.press('Escape');
        await heading.waitFor({ state: 'detached' });
      }
    };
    await open(page.locator('#topic-pins .topic-pin-open').first(), 'pin', title);
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    const shelf = page.locator('.knowledge-shelf');
    await open(shelf.locator('a[data-rail-file]').first(), 'file', file);
    await open(shelf.locator('a[data-page-id="inspection"]'), 'page', title);
    assert.deepEqual(result.errors, []);
    console.log(engine, width, result.checks.map(m => [m.label, m.width, m.actionWidth, m.lines, m.title.length]));
  } catch (error) {
    await page.screenshot({ path: path('error.png') });
    throw error;
  } finally {
    await writeFile(path('result.json'), JSON.stringify(result, null, 2));
    await page.close();
  }
}

await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const origin = await seed(control);
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1440, 390]) await check(browser, origin, width);
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
