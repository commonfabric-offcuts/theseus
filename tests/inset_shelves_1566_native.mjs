// Run the same driver from the untouched control (--before) and candidate.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'rails.css', 'look.css', 'rail-dense.css', 'stack-look.css']);
await mkdir(out, { recursive: true });
const report = { engine, before, cases: [] };
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const topic = 'harbor';
let browser;

async function seed() {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  let serial = 0;
  async function send(kind, target, args, revision) {
    const receipt = await api.command({ v: 1, instance_id, operation_id: 'survey-' + ++serial, kind, target, args,
      expected: { authority: { authority_id, authority_epoch }, ...revision } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result;
  }
  const tag = target => send('stack.tag', target, { name: 'Survey', applied: true }, { tag_revision: 0 });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Harbor restoration' }] });
  for (const [i, title] of ['Pier repairs', 'Walking route', 'Waterfront access', 'Shoreline planting',
    'Survey drawings', 'Lighting design', 'Harbor map', 'Field notes'].entries()) {
    const posted = await control({ method: 'agent_message', source: 'topic', topic_id: topic,
      sender: 'person', operation_id: 'harbor-' + i, read: true, divergence_reason: 'Separate survey.',
      body: '**' + title + '**\n\nThe team walked the shore at low tide. Compare the new plan with last week’s observations.\n\n' +
        (i ? 'The next visit will cover the east pier and the footpath.' : '[Site plan](' + origin + '/preview/plan)'),
      attachments: i ? [] : [{ name: 'Pier notes.txt', text: 'Notes for the survey.' }, { name: 'Map.png', png: [60, 45] }] });
    assert.equal(posted.status, 'committed', JSON.stringify(posted));
    if (i < 4) await tag({ message_id: posted.result.message_id });
  }
  for (const offset of [0, 1]) await tag({ topic_id: topic, media_id: 'harbor-0-media-' + offset });
  const link = await send('workspace.link_set', { workspace_id: 'w1' },
    { url: origin + '/preview/plan', title: 'Site plan', removed: false }, { link_revision: 0 });
  await tag({ workspace_id: 'w1', link_seq: link.link.seq });
  return origin;
}

async function check(origin, width, look, colorScheme) {
  const phone = width === 390, height = phone ? 844 : 860;
  const key = [width, look, colorScheme].join('-');
  const cell = { key, errors: [] };
  report.cases.push(cell);
  const page = await browser.newPage({ viewport: { width, height }, colorScheme, isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => cell.errors.push(error.message));
  const rail = page.locator('#things'), row = rail.locator('button[data-open-dossier]').first();
  async function shot(name) {
    await frames(page);
    return page.screenshot({ path: join(out, key + '-' + name + '.png'), animations: 'disabled' });
  }
  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    if (!report.build) report.build = await verifyPencilBuild(page, build);
    if (phone) await page.locator('#things-open').tap();
    await row.waitFor();
    const filter = rail.locator('.tag-switch[data-tag-key=survey]');
    await filter.waitFor();
    await shot('feed');
    // Ordinary topics show only Dossiers until a tag selects Files and Links.
    await filter.click();
    for (const key of ['dossiers', 'notebook', 'images', 'previews']) {
      const section = rail.locator('.things-sec[data-key=' + key + ']');
      await section.locator('summary').waitFor();
      if (!await section.evaluate(el => el.open)) await section.locator('.things-disclosure').click();
    }
    await row.waitFor();
    await rail.evaluate(el => { el.scrollTop = 0; });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await frames(page);
    const metrics = () => rail.evaluate(el => {
      const main = document.getElementById('main');
      const describe = node => {
        const { x, y, right, bottom, width, height } = node.getBoundingClientRect();
        const s = getComputedStyle(node);
        return { x, y, right, bottom, width, height, position: s.position, fill: s.backgroundColor, shadow: s.boxShadow,
          radius: [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius].map(parseFloat) };
      };
      return { scrollY, rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
        main: describe(main), rail: describe(el), left: describe(document.getElementById('rail')),
        shelves: [...el.querySelectorAll('.things-sec:not([hidden])')].map(section => ({
          key: section.dataset.key, ...describe(section), heading: getComputedStyle(section.querySelector('summary')).color,
        })),
        overflow: el.scrollWidth - el.clientWidth, edge: getComputedStyle(el.parentElement, '::after').boxShadow };
    });
    cell.rest = await metrics();
    for (const name of ['dossiers', 'notebook', 'images', 'previews']) {
      assert.ok(cell.rest.shelves.some(s => s.key === name));
    }
    const png = await shot('rest');
    if (phone) {
      assert.equal(cell.rest.rail.position, 'fixed');
      assert.equal(cell.rest.rail.width, width);
      assert.equal(cell.rest.rail.bottom, height);
      assert.ok(cell.rest.shelves.every(s => s.shadow === 'none'));
      await rail.locator('.things-close').tap();
      await rail.waitFor({ state: 'hidden' });
      await page.locator('#things-open').tap();
      await row.waitFor();
      assert.deepEqual((await metrics()).rail, cell.rest.rail);
    } else {
      await page.evaluate(() => window.scrollBy(0, 240));
      await frames(page);
      await page.locator('.topic-header-bar[data-pinned]').waitFor();
      cell.scrolled = await metrics();
      const scrolled = await shot('scrolled');
      await verifyBench(page, cell, png, scrolled, width, look);
      await rail.locator('.rail-tag-clear').click();
      const inactive = rail.locator('button[data-open-dossier]:not([aria-current=true])').nth(2);
      const id = await inactive.getAttribute('data-open-dossier');
      const target = rail.locator('button[data-open-dossier="' + id + '"]');
      const fill = () => target.evaluate(el => getComputedStyle(el).backgroundColor);
      const idle = await fill();
      await target.hover();
      const hover = await fill();
      await target.click();
      await rail.locator('button[data-open-dossier="' + id + '"][aria-current=true]').waitFor();
      await page.mouse.move(0, 0);
      await shot('dossier');
      cell.row = { idle, hover, current: await fill() };
      assert.equal(new Set(Object.values(cell.row)).size, 3);
      await page.getByRole('tab', { name: /^Knowledge/ }).click();
      await page.locator('body[data-topic-knowledge]').waitFor();
      assert.equal(await rail.isVisible(), false);
      assert.ok((await metrics()).main.radius[1] > 0);
    }
    assert.deepEqual(cell.errors, []);
  } catch (error) {
    await shot('failure');
    console.error(key, await rail.innerText(), cell);
    throw error;
  } finally { await page.close(); }
}

// Compare actual painted pixels, including the line above the first shelf.
// A pair of adjacent rectangles alone cannot rule out a one-pixel shadow.
async function seam(page, png, x, y) {
  return page.evaluate(async ({ data, x, y }) => {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 8 - Math.round(x), 0);
    bitmap.close();
    const pixels = new Uint32Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer);
    const colors = row => pixels.subarray(row * canvas.width, (row + 1) * canvas.width);
    const breaks = [];
    for (let i = 0; i < canvas.height; i++) if (new Set(colors(i)).size !== 1) breaks.push(i);
    const top = Math.round(y);
    return { breaks, line: [top - 2, top - 1, top, top + 1].map(i => colors(i)[0]) };
  }, { data: png.toString('base64'), x, y });
}

async function verifyBench(page, cell, png, scrolled, width, look) {
  const { main, rail, rem, shelves } = cell.rest;
  const gap = (look === 'black' ? .6 : .5) * rem;
  const close = (n, expected) => assert.ok(Math.abs(n - expected) < .05, n + ' vs ' + expected);
  cell.seam = await seam(page, png, rail.x, main.y);
  cell.scrolledSeam = await seam(page, scrolled, rail.x, main.y);
  if (before) {
    assert.notEqual(main.fill, rail.fill);
    assert.ok(cell.seam.breaks.length);
    assert.ok(shelves.every(s => s.shadow === 'none'));
    return;
  }
  assert.ok(cell.scrolled.scrollY > 0);
  assert.equal(cell.rest.scrollY, 0);
  for (const state of [cell.rest, cell.scrolled]) {
    assert.equal(state.main.right, state.rail.x);
    assert.equal(state.rail.fill, state.main.fill);
    assert.equal(state.rail.position, 'sticky');
    assert.equal(state.overflow, 0);
    close(state.rail.y, gap);
    close(width - state.rail.right, gap);
    assert.equal(state.main.shadow, 'none');
    assert.notEqual(state.edge, 'none');
  }
  assert.equal(rail.y, main.y);
  assert.equal(cell.rest.left.right, main.x);
  assert.deepEqual(cell.seam.breaks, []);
  assert.deepEqual(cell.scrolledSeam.breaks, []);
  assert.ok(new Set(cell.seam.line).size >= 3, 'top line is distinct from the bench and page');
  assert.equal(new Set(cell.scrolledSeam.line).size, 1, 'no pinned edge after the Feed scrolls');
  const outer = rem * 1.1;
  [outer, 0, 0, outer].forEach((r, i) => close(main.radius[i], r));
  [0, outer, outer, 0].forEach((r, i) => close(rail.radius[i], r));
  for (const shelf of shelves) {
    assert.ok(shelf.width > 0 && shelf.x > rail.x && shelf.right < rail.right);
    for (const radius of shelf.radius) close(radius, .9 * rem);
    assert.equal(shelf.fill, shelves[0].fill);
    assert.equal(shelf.heading, shelves[0].heading);
    assert.notEqual(shelf.fill, rail.fill);
    assert.equal(shelf.shadow.match(/inset/g)?.length, 3);
  }
}

try {
  const origin = await seed();
  browser = await driver[engine].launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const width of [1440, 1512, 390]) {
    for (const [look, scheme] of [['black', 'dark'], ['paper', 'dark'], ['paper', 'light']]) {
      await check(origin, width, look, scheme);
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
