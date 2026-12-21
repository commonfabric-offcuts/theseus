// Run from each checkout. --before records the original WebKit gap on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, mode] = process.argv.slice(2);
const before = mode === '--before';
const build = pencilBuild(['team-page.css', 'aim.css', 'rails.css']);
const longTitle = 'Orchard '.repeat(37) + 'plan';
assert.equal(longTitle.length, 300);
await mkdir(output, { recursive: true });

// WebKit can report the right title height but align the count to a hidden line.
// Read the visible text fragments independently of the surrounding grid.
function measure(pending = false) {
  const rect = node => {
    if (!node?.getClientRects().length) return null;
    const { left, right, top, bottom, height } = node.getBoundingClientRect();
    return { left, right, top, bottom, height };
  };
  const lines = node => {
    const box = rect(node), range = document.createRange();
    range.selectNodeContents(node);
    const centers = [...range.getClientRects()].filter(r => r.width > 0).map(r => r.top + r.height / 2);
    return [...new Set(centers.filter(y => y > box.top && y < box.bottom))];
  };
  const title = document.querySelector('#topic-title'), count = document.querySelector('#open-dossiers-count');
  // A count of zero still renders (0). Reproduce the separate pending
  // state in one task so a live count refresh cannot race the measurement.
  const wasHidden = count.hidden;
  if (pending) count.hidden = true;
  try {
    return {
      title: rect(title), count: rect(count), pencil: rect(document.querySelector('#topic-title-rename')),
      titleLines: lines(title), countLines: rect(count) ? lines(count) : [], row: rect(title.closest('.title-row')),
      lineHeight: parseFloat(getComputedStyle(title).lineHeight),
      clamp: getComputedStyle(title).webkitLineClamp, overflow: document.documentElement.scrollWidth - innerWidth,
    };
  } finally {
    if (pending) count.hidden = wasHidden;
  }
}

function check(layout, long, key) {
  const { title, count, pencil, titleLines, countLines, row } = layout;
  assert.equal(layout.overflow, 0, key);
  assert.equal(layout.clamp, '2', key);
  assert.equal(titleLines.length, long ? 2 : 1, key);
  if (!before) {
    assert.ok(title.height <= Math.max(44, titleLines.length * layout.lineHeight) + 1, key + ' title bounds');
    assert.ok(row.height <= Math.max(title.height, 44) + 28, key + ' extra height below title');
    if (pencil) {
      assert.ok(pencil.left >= (count || title).right && pencil.left - (count || title).right < 16, key);
      assert.ok(Math.abs((pencil.top + pencil.bottom) / 2 - titleLines.at(-1)) < 12, key + ' pencil alignment');
    }
  }
  if (!count) return;
  assert.equal(countLines.length, 1, key);
  assert.ok(count.left >= title.right && count.left - title.right <= 12, key);
  const offset = Math.abs(countLines[0] - titleLines.at(-1));
  if (before && engine === 'webkit' && long) {
    assert.ok(offset > 100, key + ' reproduces the unclamped baseline');
    return;
  }
  assert.ok(offset < 8, key + ' count must align with the last visible line, offset ' + offset);
}

const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const cases = [], faults = [];
let browser;
try {
  const { origin, agent, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (url, init) => fetch(new URL(url, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const long of [true, false]) {
    const words = long ? longTitle : 'Pear', id = long ? 'orchard' : 'pear';
    await control({ method: 'agent_topic', operation_id: id, team: true, title: words, body: 'Garden notes' });
    const result = await api.command({ v: 1, instance_id, operation_id: id + '-create', kind: 'workspace.create',
      target: {}, args: { id, title: words, team: [agent], coordinator: agent },
      expected: { authority: { authority_id, authority_epoch } } });
    assert.equal(result.status, 'committed');
    for (const width of [390, 600, 1440]) for (const look of ['black', 'paper']) for (const surface of ['topic', 'conversation']) {
      const phone = width === 390, topic = surface === 'topic';
      const key = [engine, width, look, surface, id].join('-');
      const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 920 },
        colorScheme: look === 'black' ? 'dark' : 'light', hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => faults.push([key, error.message]));
      try {
        await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        await page.goto(origin + '/?' + surface + '=' + (topic ? id + '-t' : id));
        await page.locator('body[data-ready=true]').waitFor();
        if (!cases.length) await verifyPencilBuild(page, build);
        const title = page.locator('#topic-title'), count = page.locator('#open-dossiers-count');
        await count.waitFor();
        await page.evaluate(() => document.fonts.ready);
        const sample = async state => {
          await page.evaluate(() => window.scrollTo(0, 0));
          assert.equal(await title.textContent(), words);
          const layout = await page.evaluate(measure);
          if (phone && topic) assert.ok(layout.title.height >= 44, 'preserve the title touch target');
          await page.screenshot({ path: join(output, key + '-' + state + '.png') });
          cases.push({ key, state, layout });
          check(layout, long, key);
          return layout;
        };
        if (!phone && topic) await title.hover();
        const initial = await sample('reading');
        assert.ok(initial.count, key);
        const pending = await page.evaluate(measure, true);
        cases.push({ key, state: 'pending', layout: pending });
        assert.equal(pending.count, null, key);
        check(pending, long, key);
        if (topic && width === 600) {
          await title.focus();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Shift+Tab');
          assert.ok(await title.evaluate(node => node.matches(':focus-visible')), key);
          await sample('focus');
        }
        const menu = page.locator('#outcome-menu');
        if (topic || await menu.isVisible()) {
          if (!topic) {
            await menu.click();
            await page.locator('[role=menu] [data-menu-key=rename]').click();
          } else if (phone) await title.tap();
          else {
            await title.hover();
            await page.locator('#topic-title-rename').click();
          }
          const field = page.locator('#topic-title-edit input');
          assert.equal(await field.inputValue(), words);
          await field.press('Escape');
          await field.waitFor({ state: 'hidden' });
          await count.waitFor();
          assert.deepEqual(await sample('escape'), initial, key);
        }
        if (phone) await count.tap();
        else await count.press('Enter');
        const popup = page.locator('#open-dossiers-popup[open]');
        await popup.waitFor();
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'hidden' });
        console.log('passed', key);
      } finally { await page.close(); }
    }
  }
  assert.deepEqual(faults, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  await writeFile(join(output, engine + '.json'), JSON.stringify({ build, before, cases, faults, status }, null, 2) + '\n');
  assert.deepEqual(status, { code: 0, signal: null }, errors());
}
