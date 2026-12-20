// node tests/paper_contrast_1499_native.mjs OUTPUT [CASE_REGEX]
// Set AIM_PLAYWRIGHT_CORE to the ESM entry and AIM_CHROME to Chrome for Testing.
// Measure the rendered foreground over the actual layers, including the
// translucent topic text and dimmed states, before evaluating any failures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, filter = '.'] = process.argv.slice(2);
const drivers = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['look.css', 'team-page.css', 'wheelhouse.css', 'rails.css', 'rail-dense.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/knowledge_home.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const readings = {}, issues = [];

async function seed({ origin, token, agent, actor, instance_id }) {
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const order = await api.command({ v: 1, instance_id, operation_id: crypto.randomUUID(),
    kind: 'dossier_order.set', target: {}, args: { enabled: true },
    expected: { order_revision: 0, authority: { authority_id, authority_epoch } } });
  assert.equal(order.status, 'committed');
  await control({ method: 'item_757', action: 'knowledge_home_setup' });
  await control({ method: 'coordinator', coordinator: agent, operation_id: crypto.randomUUID() });
  for (const item of await control({ method: 'navigation_topics', topics: [
    { id: 'bridge', title: 'Bridge repairs', participants: [agent] },
    { id: 'garden', title: 'Garden plans' }, { id: 'tools', title: 'Tools and supplies' },
  ] })) assert.equal(item.status, 'committed');
  for (const request of [
    { method: 'folder', kind: 'folder.create', target: { workspace_id: 'w1' },
      args: { name: 'Supplies', topic_ids: ['tools'] } },
    { method: 'agent_pulse', topic_id: 'bridge', revision: 0, sender: agent,
      args: { headline: 'The west trail is open while repairs continue on the east bridge.' } },
    { method: 'agent_message', topic_id: 't1', sender: agent, join: true, whole_topic: true,
      body: 'Which path opens first?', post_args: { divergence_reason: 'Trail opening dates.',
        addressees: [actor], intent: 'ask', ask_wait: { root_id: null, cover_revision: 0,
          questions: [{ actor_id: actor, text: 'Which path opens first?', options: ['North', 'South'],
            default: 'North', reason: null }] } } },
    { method: 'agent_message', sender: 'person', source: 'topic', topic_id: 't1',
      body: '[Trail map](https://example.invalid/preview/map)',
      attachments: [{ name: 'Trail notes.txt', text: 'Meet at the footbridge.' }] },
  ]) {
    const result = await control({ ...request, operation_id: crypto.randomUUID() });
    assert.equal(result.status, 'committed', JSON.stringify(result.error));
  }
  await control({ method: 'item_757', action: 'knowledge_resource_pages', topic: 't1', count: 2 });
}

function colors(element, surface) {
  const canvas = document.createElement('canvas');
  canvas.width = 2;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // One pixel of ink and one of background. The canvas also resolves
  // color-mix() results, which browsers report as color(srgb ...).
  const tokens = getComputedStyle(element);
  ctx.fillStyle = surface ? tokens.getPropertyValue('--muted') : tokens.color;
  ctx.fillRect(0, 0, 1, 1);
  if (surface) {
    ctx.fillStyle = tokens.getPropertyValue(surface);
    ctx.fillRect(1, 0, 1, 1);
  }
  for (let node = element; node && !surface; node = node.parentElement) {
    const style = getComputedStyle(node);
    ctx.globalCompositeOperation = 'destination-over';
    ctx.fillStyle = style.backgroundColor;
    ctx.fillRect(0, 0, 2, 1);
    if (style.opacity !== '1') {
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = 'rgba(0,0,0,' + style.opacity + ')';
      ctx.fillRect(0, 0, 2, 1);
    }
    if (ctx.getImageData(1, 0, 1, 1).data[3] === 255) break;
  }
  const pixels = [...ctx.getImageData(0, 0, 2, 1).data];
  if (pixels[7] !== 255) throw Error('Unresolved background for ' + element.className);
  const ink = pixels.slice(0, 3), fill = pixels.slice(4, 7);
  const light = rgb => {
    const [r, g, b] = rgb.map(value => {
      const x = value / 255;
      return x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  };
  const hex = rgb => '#' + rgb.map(n => n.toString(16).padStart(2, '0')).join('');
  const a = light(ink), b = light(fill);
  return { ink: hex(ink), fill: hex(fill), ratio: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
}

async function inspect(browser, origin, key, look, colorScheme) {
  const page = await browser.newPage({ viewport: { width: 1480, height: 1000 }, colorScheme, reducedMotion: 'reduce' });
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => issues.push(key + ' ' + error.message));
  await page.route('https://example.invalid/**', route => route.abort());
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  const paper = look === 'paper', light = paper && colorScheme === 'light';
  const samples = readings[key] = {};
  const check = (ok, message) => { if (!ok) issues.push(key + ' ' + message); };
  const away = () => page.mouse.move(900, 8);
  const shot = (name, region) => {
    const options = { path: join(out, key + '-' + name + '.png'), animations: 'disabled' };
    return region ? region.screenshot(options) : page.screenshot(options);
  };
  const sample = async (name, locator, required = true, surface) => {
    assert.ok(await locator.isVisible(), key + ' ' + name);
    const result = samples[name] = await locator.evaluate(colors, surface);
    if (required) check(result.ratio >= 4.5, name + ' contrast ' + result.ratio.toFixed(3));
    return result;
  };
  try {
    await page.goto(origin + '/?topic=bridge');
    await verifyPencilBuild(page, build);
    await page.locator('body[data-ready=true]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.look || ''), look);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
    if (paper) for (const surface of ['--look-floor', '--row-hover', '--soft']) {
      await sample('muted' + surface.slice(1), page.locator('main#main'), true, surface);
    }
    await page.locator('#messages .wh-topic .wh-heartbeat').click();
    const checked = page.locator('.wh-heartbeat-menu .wh-cadence[aria-checked=true]');
    await checked.waitFor();
    await away();
    const title = await sample('title', checked.locator('span').last());
    const detail = await sample('detail', checked.locator('small'));
    check(detail.ratio < title.ratio, 'detail should read below the title');
    await shot('schedule');
    await checked.hover();
    await sample('detail-hover', checked.locator('small'));
    await shot('schedule-hover', page.locator('.wh-heartbeat-menu'));
    await away();
    await checked.hover();
    assert.deepEqual(await checked.locator('small').evaluate(colors), samples['detail-hover']);
    await page.keyboard.press('Escape');

    const disclosure = page.locator('#outline .ol-outcome[data-workspace-id=w1] > .ol-row > .ol-disclosure');
    if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
    const folder = page.locator('#outline .ol-folder-name').filter({ hasText: 'Supplies' });
    const topic = page.locator('#outline a.nav-item[data-topic-id=garden]');
    await topic.waitFor();
    await folder.waitFor();
    for (const [name, row, selector] of [['folder', folder, '.ol-folder-title'], ['topic', topic, '.topic-rail-title']]) {
      const label = row.locator(selector);
      for (const dim of [false, true]) {
        const state = name + (dim ? '-dim' : '');
        const toggle = () => row.click({ modifiers: ['Alt'], position: { x: 30, y: 9 } });
        if (dim) {
          await toggle();
          await row.and(page.locator('[data-dimmed=true]')).waitFor();
        }
        await away();
        const rest = await sample(state, label, paper);
        if (light) check(rest.fill === '#e7e6e1', state + ' background ' + rest.fill);
        if (paper) await shot(state, page.locator('#outline'));
        await label.hover();
        const hover = await sample(state + '-hover', label, paper);
        if (light) check(hover.fill === '#ddddd8', state + ' hover ' + hover.fill);
        if (paper) await shot(state + '-hover', page.locator('#outline'));
        if (dim) {
          await toggle();
          await row.and(page.locator('[data-dimmed=false]')).waitFor();
          await away();
          assert.deepEqual(await label.evaluate(colors), samples[name]);
        }
      }
    }

    if (paper) {
      if (await folder.getAttribute('aria-expanded') === 'true') await folder.click();
      const waiting = page.locator('#outline-only-waiting');
      await waiting.click();
      await page.locator('#outline[data-only=waiting]').waitFor();
      await away();
      await sample('waiting-folder', folder.locator('.ol-folder-title'));
      await sample('waiting-topic', topic.locator('.topic-rail-title'));
      await shot('waiting', page.locator('#outline'));
      await waiting.click();
    }

    // Switch in the app so WebKit can finish pending rail reads on this document.
    const resources = page.locator('#outline a.nav-item[data-topic-id=t1]');
    await resources.click();
    await resources.and(page.locator('[aria-current=page]')).waitFor();
    await page.getByRole('tab', { name: /^Knowledge/ }).click();
    const shelf = page.locator('.knowledge-resources');
    await shelf.locator('.knowledge-link-site').first().waitFor();
    await shelf.scrollIntoViewIfNeeded();
    await away();
    await sample('knowledge-caption', page.locator('.knowledge-materials-head > span'), paper);
    await sample('knowledge-byline', page.locator('.topic-wiki-meta').first(), paper);
    await shot('knowledge');
    if (light) {
      for (const [selector, value] of [['main#main', '#ebebe7'], ['#rail', '#ddddd8'], ['#things', '#ddddd8']]) {
        const actual = await page.locator(selector).first().evaluate(el => getComputedStyle(el).getPropertyValue('--row-hover').trim());
        check(actual === value, selector + ' hover ' + actual);
      }
    }
    for (const [name, selector, meta] of [['page', 'a.row', '.things-opening'], ['file', 'a.thumb'],
      ['link', 'a.outcome-link', '.knowledge-link-site']]) {
      const row = shelf.locator(selector).first();
      const label = row.locator('.knowledge-page-title, .file-name, .link-title').first();
      await away();
      const rest = await sample(name, label, paper);
      if (meta) await sample(name + '-meta', row.locator(meta), paper);
      await row.hover();
      const hover = await sample(name + '-hover', label, paper);
      if (meta) await sample(name + '-meta-hover', row.locator(meta), paper);
      if (paper) check(hover.fill !== rest.fill, name + ' invisible hover');
      if (light) check(hover.fill === '#ebebe7', name + ' hover ' + hover.fill);
      await shot(name + '-hover', shelf);
      await away();
      assert.deepEqual(await label.evaluate(colors), rest);
      await row.hover();
      assert.deepEqual(await label.evaluate(colors), hover);
    }
    if (light) {
      await shelf.locator('a.row').first().click();
      await page.locator('.notebook-sheet-dialog').waitFor();
      const value = await page.locator('.notebook-sheet-dialog').evaluate(el => getComputedStyle(el).getPropertyValue('--row-hover').trim());
      check(value === '#f4f1ea', 'Notebook sheet hover ' + value);
      await page.keyboard.press('Escape');
    }
    await page.getByRole('tab', { name: /^Agents/ }).click();
    const card = page.locator('.team-agent-card[data-card-look=agent]').first();
    await card.waitFor();
    await away();
    const byline = card.locator('.agent-card-message-meta:visible').first();
    await byline.waitFor();
    await shot('agents');
    await sample('agents-caption', card.locator('.agent-card-status .agent-card-label'), paper);
    await sample('agents-byline', byline, paper);
    await page.waitForLoadState('networkidle');
    console.log(key, Object.entries(samples).map(([n, v]) => n + ' ' + v.ink + '/' + v.fill + ' ' + v.ratio.toFixed(2)).join(' · '));
  } catch (error) {
    console.error(key, issues);
    await shot('failure');
    throw error;
  } finally { await page.close(); }
}

try {
  const info = await control({ method: 'ready' });
  await seed(info);
  for (const engine of ['chromium', 'webkit']) {
    const browser = await drivers[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const look of ['paper', 'black', '']) for (const scheme of ['light', 'dark']) {
        const key = [engine, look || 'bookends', scheme].join('-');
        if (new RegExp(filter).test(key)) await inspect(browser, info.origin, key, look, scheme);
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  await writeFile(join(out, 'colors.json'), JSON.stringify({ build, readings, issues }, null, 2) + '\n');
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
assert.ok(Object.keys(readings).length);
assert.deepEqual(issues, []);
