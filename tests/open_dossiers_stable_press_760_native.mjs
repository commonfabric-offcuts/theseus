import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;

try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [1280, 390]) {
    const phone = width === 390;
    const topic_id = `stable-dossiers-${width}`;
    const [opening] = await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes' }] });
    let serial = 0;
    const commit = async request => {
      const receipt = await control({ ...request, operation_id: `${topic_id}-${++serial}` });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = body => commit({ method: 'agent_message', topic_id, sender: 'person', source: 'topic',
      body, read: true, divergence_reason: 'A separate field record.' });
    const target = await post('Creek crossing');
    const last = await post('South trail');
    const id = target.message_id;
    await commit({ method: 'stack_act', sender: actor, message_id: id,
      kind: 'stack.aside', args: { through: target.seq, keep: true } });

    const savedRows = async () => (await control({ method: 'agent_view', actor,
      name: 'topic_open_dossiers', args: { topic_id } })).items;
    const initial = await savedRows();
    const expectedOrder = [last.message_id, id, opening.result.message_id];
    assert.deepEqual(initial.map(row => row.root_id), expectedOrder);
    const key = initial[1].placement.order_key;

    const page = await browser.newPage({ viewport: { width, height: 860 },
      hasTouch: phone, isMobile: phone, reducedMotion: phone ? 'reduce' : 'no-preference' });
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const popup = page.locator('#open-dossiers-popup');
    const surface = phone ? popup : page.locator('#things [data-key="dossiers"]');
    const rows = surface.locator('button[data-open-dossier]');
    const targetRow = surface.locator(`button[data-open-dossier="${id}"]`);
    const order = () => rows.evaluateAll(buttons => buttons.map(button => button.dataset.openDossier));
    const showPopup = () => page.locator('#open-dossiers-count').tap();
    const landed = () => page.waitForFunction(id =>
      document.activeElement?.closest('.reply-stack')?.dataset.dossier === id, id);
    const assertFeedOrder = async () => {
      const dossiers = page.locator('#messages .reply-stack[data-dossier]');
      const order = await dossiers.evaluateAll(sections => sections.map(section => section.dataset.dossier));
      assert.deepEqual(order, expectedOrder, 'the dossier returns between its former neighbors');
    };
    const pressAt = ({ x, y }) => phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y);
    const pointAt = async button => {
      const box = await button.boundingBox();
      assert.ok(box, 'the named row is visible');
      return { x: box.x + 30, y: box.y + box.height / 2 };
    };
    const rowAt = point => page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.closest('button[data-open-dossier]')?.dataset.openDossier, point);
    const testWrite = request => request.path === '/api/command' && request.kind === 'stack.aside';
    const requests = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/command' || path === '/api/view') requests.push({ path, ...request.postDataJSON() });
    });
    const allowWrite = Promise.withResolvers();
    await page.route('**/api/command', async route => {
      const command = route.request().postDataJSON();
      if (command.kind === 'stack.aside' && command.expected.aside_revision === 1) await allowWrite.promise;
      await route.continue();
    });
    const refreshAt = revision => page.waitForResponse(async response => {
      if (new URL(response.url()).pathname !== '/api/view' || !response.ok() ||
          response.request().postDataJSON().name !== 'topic_open_dossiers') return false;
      const data = await response.json();
      return data.items?.some(row => row.root_id === id && row.placement.aside_revision === revision);
    });
    const confirmRows = async (kept, revision) => {
      const refreshed = await savedRows();
      assert.deepEqual(refreshed.map(row => row.root_id), expectedOrder, 'Core keeps the same row order after the write');
      const row = refreshed[1];
      assert.equal(row.placement.aside_revision, revision);
      assert.equal(row.placement.order_key, key);
      assert.equal(row.kept, kept ? true : undefined);
    };
    const assertPosition = async point => {
      assert.deepEqual(await order(), expectedOrder);
      assert.equal(await rowAt(point), id, 'the same point hits the same dossier');
    };
    await page.goto(`${origin}/?topic=${topic_id}`);
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await showPopup();
    else if (await surface.getAttribute('open') === null) await surface.locator('summary').click();
    await targetRow.waitFor();
    const point = await pointAt(targetRow);
    await assertPosition(point);
    await page.screenshot({ path: join(output, `${width}-before.png`), animations: 'disabled' });
    const firstOffset = requests.length;
    await pressAt(point);
    await landed();
    await assertFeedOrder();
    if (phone) await showPopup();
    await targetRow.and(surface.locator(':not([data-kept])')).waitFor();
    await assertPosition(phone ? await pointAt(rows.nth(1)) : point);
    await confirmRows(true, 1);
    const refreshed = refreshAt(2);
    allowWrite.resolve();
    await refreshed;
    await confirmRows(false, 2);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const refreshedPoint = phone ? await pointAt(rows.nth(1)) : point;
    await assertPosition(refreshedPoint);
    const [returned] = requests.slice(firstOffset).filter(testWrite);
    assert.deepEqual(returned.args, { through: null, key });
    assert.equal(requests.slice(firstOffset).filter(testWrite).length, 1);
    await assertFeedOrder();
    await page.screenshot({ path: join(output, `${width}-returned.png`), animations: 'disabled' });

    const secondOffset = requests.length;
    if (phone) {
      // The phone sheet covers the feed. A second tap lands on the same title.
      await pressAt(refreshedPoint);
      await landed();
      assert.equal(requests.slice(secondOffset).filter(testWrite).length, 0);
    } else {
      const quieted = refreshAt(3);
      await pressAt(refreshedPoint);
      await quieted;
      await confirmRows(true, 3);
      assert.equal(requests.slice(secondOffset).filter(testWrite).length, 1);
      assert.equal(requests.slice(secondOffset).find(testWrite).target.message_id, id);
      const returnedAgain = refreshAt(4);
      await pressAt(point);
      await returnedAgain;
      await confirmRows(false, 4);
    }

    const toast = page.locator('.kept-dossier-toast').filter({ hasText: 'Brought back “Creek crossing”' });
    const undone = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON().kind === 'stack.aside');
    const button = toast.getByRole('button', { name: 'Undo ⌘Z' });
    await (phone ? button.tap() : button.click());
    assert.equal((await (await undone).json()).status, 'committed');
    await confirmRows(true, phone ? 3 : 5);
    if (phone) await showPopup();
    await targetRow.and(surface.locator('[data-kept]')).waitFor();
    await assertPosition(phone ? await pointAt(rows.nth(1)) : point);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: join(output, `${width}-undo.png`), animations: 'disabled' });
    await page.close();
    console.log(`${width}: row order survives the return, refresh, repeat press, and Undo`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
