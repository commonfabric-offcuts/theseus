import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;

const topic_id = 'shift-sweep-423';
const rail = '#things';
const row = id => `${rail} button[data-open-dossier="${id}"]`;
const twoFrames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const visibleRows = page => page.locator(`${rail} button[data-open-dossier]:visible`);
const selected = page => page.locator(`${rail} [data-open-dossier][aria-selected="true"]`)
  .evaluateAll(rows => rows.map(each => each.dataset.openDossier));
const active = page => page.locator(`${rail} [data-open-dossier]:focus`).getAttribute('data-open-dossier', { timeout: 2500 });
const list = `${rail} .open-dossiers-list`;
const scrollPosition = page => page.evaluate(selectors => selectors.map(selector => document.querySelector(selector).scrollTop),
  ['html', rail, list]);

async function move(page, id, dy = 0) {
  const box = await page.locator(row(id)).boundingBox();
  assert.ok(box, id);
  await page.mouse.move(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2 + dy));
}

async function openPage(origin) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const reads = [], errors = [], pending = new Set();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/view') {
      reads.push(request.postDataJSON());
      pending.add(request);
    }
  });
  page.on('requestfinished', request => pending.delete(request));
  page.on('requestfailed', request => pending.delete(request));
  const settle = async () => {
    const deadline = performance.now() + 6000;
    while (performance.now() < deadline) {
      const count = reads.length;
      await delay(200);
      if (!pending.size && reads.length === count) return;
    }
    assert.fail('the pages’ initial Core reads did not settle');
  };
  await page.goto(origin + '/?topic=' + topic_id);
  await page.locator('body[data-ready=true]').waitFor();
  await visibleRows(page).nth(6).waitFor();
  const ids = await visibleRows(page).evaluateAll(rows => rows.slice(0, 7).map(each => each.dataset.openDossier));
  await settle();
  return { page, ids, reads, errors, settle };
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Dossier selection sweep' }] });
  for (let index = 1; index <= 23; index++) {
    const answer = await control({ method: 'agent_message', sender: agent, source: 'topic', topic_id,
      operation_id: `shift-sweep-dossier-${index}`, join: true, read: true,
      body: `Dossier for survey stop ${String(index).padStart(2, '0')}.`, divergence_reason: 'Independent fixture dossier.' });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
  }
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const first = await openPage(origin);
  const { page, ids } = first;
  try {
    await page.locator(row(ids[1])).click();
    await page.locator(`#messages .reply-stack[data-dossier="${ids[1]}"]:focus-within`).waitFor();
    await first.settle();
    first.reads.length = 0;
    const originalScroll = await scrollPosition(page);

    await page.keyboard.down('Shift');
    for (const index of [2, 3, 4]) await move(page, ids[index]);
    assert.deepEqual(await selected(page), ids.slice(1, 5), 'rows 2–5 are selected');
    assert.equal(await active(page), ids[4]);
    assert.deepEqual(await scrollPosition(page), originalScroll, 'sweep does not scroll the rail');
    await page.screenshot({ path: `${out}/${engine}-1280-sweep-expanded.png` });
    await move(page, ids[3]);
    assert.deepEqual(await selected(page), ids.slice(1, 4), 'moving back shrinks to rows 2–4');
    assert.equal(await active(page), ids[3]);
    await page.keyboard.up('Shift');
    await move(page, ids[5]);
    assert.deepEqual(await selected(page), ids.slice(1, 4), 'pointer movement after Shift release leaves the range alone');
    assert.equal(await active(page), ids[3]);
    assert.deepEqual(await scrollPosition(page), originalScroll);
    await first.settle();
    assert.deepEqual(first.reads, [], 'the sweep and its focus issue no Core view');

    const selectionRead = page.waitForRequest(request => request.method() === 'POST' &&
      new URL(request.url()).pathname === '/api/view' && request.postDataJSON()?.name === 'dossier_selection');
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu', { name: '3 dossiers selected' });
    const archive = menu.getByRole('menuitem', { name: 'Archive 3', exact: true });
    await archive.waitFor();
    assert.deepEqual((await selectionRead).postDataJSON().args.message_ids, ids.slice(1, 4));
    await page.screenshot({ path: `${out}/${engine}-1280-sweep-set-menu.png` });
    const archived = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/command' && response.request().postDataJSON()?.kind === 'stack.batch');
    await archive.click();
    const response = await archived;
    const command = response.request().postDataJSON();
    assert.equal(command.args.act, 'stack.aside');
    assert.deepEqual(command.args.targets.map(item => item.message_id), ids.slice(1, 4));
    assert.equal((await response.json()).status, 'committed');
    const positions = await control({ method: 'agent_view', actor, name: 'stack_positions',
      args: { topic_id, message_ids: ids.slice(0, 5) } });
    assert.deepEqual(positions.items.map(item => item.stack_position.below), [false, true, true, true, false]);
    assert.deepEqual(first.errors, []);
  } finally {
    await page.context().close();
  }

  const second = await openPage(origin);
  const fresh = second.page, rows = second.ids;
  try {
    await twoFrames(fresh);
    second.reads.length = 0;
    await fresh.keyboard.down('Shift');
    await move(fresh, rows[1]);
    assert.deepEqual(await selected(fresh), [rows[1]], 'the first real hover supplies the anchor');
    await move(fresh, rows[3]);
    assert.deepEqual(await selected(fresh), rows.slice(1, 4));
    await fresh.keyboard.up('Shift');
    await fresh.keyboard.down('Shift');
    await move(fresh, rows[4]);
    assert.deepEqual(await selected(fresh), [rows[4]], 'a new Shift press starts a new first-hover range');
    await fresh.keyboard.up('Shift');
    await second.settle();
    assert.deepEqual(second.reads, [], 'a first-hover sweep issues no Core view');

    await fresh.keyboard.down('Shift');
    const beforeScroll = await fresh.locator(list).evaluate(el => el.scrollTop);
    await fresh.mouse.wheel(1, 180);
    await fresh.waitForFunction(({ selector, start }) => document.querySelector(selector).scrollTop > start,
      { selector: list, start: beforeScroll });
    assert.deepEqual(await selected(fresh), [rows[4]], 'scrolling with Shift does not sweep');
    await fresh.keyboard.up('Shift');

    await fresh.locator(list).evaluate(el => { el.scrollTop = 0; });
    await fresh.keyboard.down('Shift');
    await fresh.keyboard.down('Alt');
    await move(fresh, rows[1]);
    assert.deepEqual(await selected(fresh), [rows[4]], 'Shift must be the only modifier');
    await fresh.keyboard.up('Alt');

    await fresh.mouse.move(990, 60);
    await fresh.mouse.down();
    await move(fresh, rows[2]);
    assert.deepEqual(await selected(fresh), [rows[4]], 'a held button does not sweep');
    await fresh.mouse.up();
    await fresh.keyboard.up('Shift');

    await fresh.locator('#inline-writing-body').focus();
    await fresh.keyboard.down('Shift');
    await move(fresh, rows[2]);
    await move(fresh, rows[3]);
    assert.deepEqual(await selected(fresh), [rows[4]], 'while typing the pointer leaves selection alone');
    assert.equal(await fresh.locator('#inline-writing-body:focus').count(), 1);
    await fresh.keyboard.up('Shift');
    await fresh.locator('#inline-writing-body').blur();

    await fresh.locator(list).evaluate((port, selector) => {
      const bounds = document.querySelector(selector).getBoundingClientRect();
      port.scrollTop += bounds.top - port.getBoundingClientRect().top + Math.floor(bounds.height / 3);
    }, row(rows[2]));
    await twoFrames(fresh);
    const clipped = await scrollPosition(fresh);
    await fresh.keyboard.down('Shift');
    await move(fresh, rows[2], 4);
    assert.deepEqual(await selected(fresh), [rows[2]], 'the visible part of a clipped row is selectable');
    assert.equal(await active(fresh), rows[2]);
    assert.deepEqual(await scrollPosition(fresh), clipped, 'focusing the clipped row leaves it clipped');
    await fresh.keyboard.up('Shift');
    assert.deepEqual(second.errors, []);
  } finally {
    await fresh.context().close();
  }

  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
  });
  try {
    await phone.goto(origin + '/?topic=' + topic_id);
    await phone.locator('body[data-ready=true]').waitFor();
    await phone.locator('#things-open').tap();
    await phone.waitForFunction(() => getComputedStyle(document.querySelector('#things')).transform === 'none');
    await visibleRows(phone).nth(3).waitFor();
    const phoneRows = await visibleRows(phone).evaluateAll(items => items.slice(0, 4).map(each => each.dataset.openDossier));
    await phone.keyboard.down('Shift');
    await move(phone, phoneRows[1]);
    await move(phone, phoneRows[2]);
    await phone.keyboard.up('Shift');
    assert.deepEqual(await selected(phone), [], 'the phone rail does not sweep with a physical pointer');
  } finally {
    await phone.context().close();
  }

  const responsePage = await browser.newPage();
  const response = await responsePage.request.get(origin + '/dossier-selection.mjs');
  assert.ok(response.ok());
  assert.deepEqual(await response.body(), await readFile('web/dossier-selection.mjs'));
  await responsePage.context().close();
  console.log(`PASS ${engine} 1280: range, endpoint, first hover, Shift release, rail scrolling, typing, bounded set and Archive; 390: phone sweep stays off`);
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
