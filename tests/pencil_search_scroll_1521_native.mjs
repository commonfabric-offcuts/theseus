// Run from the checkout under test with the isolated UI fixture and Playwright.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const build = pencilBuild(['sheet-dense.css', 'pencil-search.mjs', 'pencil-height.mjs']);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];

async function seed() {
  const { origin, token, instance_id } = await control({ method: 'ready' });
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const sources = Array.from({ length: 18 }, (_, i) => ({
    kind: 'url', ref: 'https://example.test/notes/' + i, label: 'Estuary field observations from station ' + i,
  }));
  for (let i = 1; i <= 5; i++) {
    const answer = await api.command({ v: 1, instance_id, operation_id: 'scroll-fact-' + i,
      kind: 'knowledge.add', target: { topic_id: 't1' }, expected: { authority: { authority_id, authority_epoch } },
      args: { subject: 'Station ' + i, sources, words: 'Sandpiper count at station ' + i + '. ' +
        'A flock settled among the reeds as the tide turned. '.repeat(8) } });
    assert.equal(answer.status, 'committed', JSON.stringify(answer));
    await control({ method: 'agent_message', operation_id: 'scroll-dossier-' + i, topic_id: 't1',
      whole_topic: true, sender: 'person', body: 'Sandpiper sightings near the estuary, day ' + i + '.',
      post_args: { divergence_reason: 'Seed distinct search results.' } });
  }
  return origin;
}

async function exercise(browser, engine, origin, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: 844 }, isMobile: phone, hasTouch: phone,
    reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  await page.goto(origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  const query = sheet.locator('#inline-search-query');
  const list = sheet.locator('#inline-search-results');
  const content = sheet.locator('.knowledge-card-content');
  const edge = sheet.getByRole('separator', { name: 'Sheet height' });
  const use = node => phone ? node.tap() : node.click();
  await use(page.locator(phone ? '#phone-note' : '#new-message'));
  await use(sheet.getByRole('tab', { name: 'Search' }));
  await query.fill('Sandpiper');
  const facts = list.getByRole('group', { name: /^Knowledge/ }).getByRole('option');
  await facts.nth(4).waitFor();
  const dossiers = list.getByRole('group', { name: /^Dossiers/ }).getByRole('option');
  await dossiers.nth(4).waitFor();
  assert.equal(await edge.isVisible(), !phone);

  const top = node => node.evaluate(n => n.scrollTop);
  const reset = node => node.evaluate(n => { n.scrollTop = 0; });
  const options = list.getByRole('option');
  async function move(node) {
    await reset(node);
    const { x, y, width, height } = await node.boundingBox();
    const mid = x + width / 2;
    if (phone && engine === 'chromium') {
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, fraction) => cdp.send('Input.dispatchTouchEvent', {
        type, touchPoints: fraction ? [{ x: mid, y: y + height * fraction }] : [],
      });
      // Let inertia finish before checking that moving the other pane leaves this one still.
      const swipe = await node.evaluateHandle(n => {
        const state = { done: false };
        n.addEventListener('scrollend', () => { state.done = true; }, { once: true });
        return state;
      });
      await touch('touchStart', .8);
      for (const fraction of [.7, .6, .5, .4, .3]) await touch('touchMove', fraction);
      await touch('touchEnd');
      await cdp.detach();
      await page.waitForFunction(state => state.done, swipe);
      await swipe.dispose();
    } else if (phone) {
      // Mobile WebKit supports taps but Playwright cannot drive wheel or swipe there.
      await node.evaluate(n => n.scrollBy(0, 80));
    } else {
      await page.mouse.move(mid, y + height / 2);
      await page.mouse.wheel(0, 100);
    }
    await page.waitForFunction(n => n.scrollTop > 0, await node.elementHandle());
    return top(node);
  }

  async function check(size, detail) {
    const name = [engine, width, size, detail ? 'fact' : 'list'].join('-');
    const frame = await sheet.boundingBox();
    const metrics = await list.evaluate(n => ({
      height: n.clientHeight, full: n.scrollHeight,
      overflow: getComputedStyle(n).overflowY, overscroll: getComputedStyle(n).overscrollBehaviorY,
    }));
    const box = await list.boundingBox();
    const method = phone ? (engine === 'chromium' ? 'swipe' : 'scrollBy') : 'wheel';
    const record = { name, method, frame, box, metrics };
    results.push(record);
    await page.screenshot({ path: join(output, name + '.png') });
    assert.ok(box.y >= frame.y && box.y + box.height <= frame.y + frame.height + 1, JSON.stringify(record));
    assert.ok(metrics.height > 0 && metrics.full > metrics.height, JSON.stringify(record));
    assert.equal(metrics.overflow, 'auto');
    assert.equal(metrics.overscroll, 'contain');
    if (detail) {
      const card = await content.boundingBox();
      assert.ok(phone ? card.y >= box.y + box.height : card.x >= box.x + box.width);
      assert.ok(card.height > 0 && card.y + card.height <= frame.y + frame.height + 1);
      const actions = await sheet.locator('.knowledge-card-actions').boundingBox();
      assert.ok(actions.y >= card.y + card.height - 1 && actions.y + actions.height <= frame.y + frame.height + 1);
      record.detail = await content.evaluate(n => ({ height: n.clientHeight, full: n.scrollHeight }));
      assert.ok(record.detail.full > record.detail.height);
      await reset(list);
      record.factScroll = await move(content);
      assert.equal(await top(list), 0);
    }
    record.listScroll = await move(list);
    if (detail) assert.equal(await top(content), record.factScroll);
    await reset(list);
    await query.focus();
    assert.equal(await query.getAttribute('aria-activedescendant'), await options.first().getAttribute('id'));
    const count = await options.count();
    const lastDossier = await dossiers.last().getAttribute('id');
    let reachedDossier = false;
    for (let i = 1; i < count; i++) {
      await query.press('ArrowDown');
      if (await query.getAttribute('aria-activedescendant') === lastDossier) {
        const hit = await dossiers.last().boundingBox();
        reachedDossier = hit.y >= box.y && hit.y + hit.height <= box.y + box.height + 1;
      }
    }
    assert.ok(reachedDossier, 'ArrowDown reveals the last dossier before the trailing actions');
    assert.equal(await query.getAttribute('aria-activedescendant'), await options.last().getAttribute('id'));
    const last = await options.last().boundingBox();
    record.keyboardScroll = await top(list);
    assert.ok(record.keyboardScroll > 0 && last.y >= box.y && last.y + last.height <= box.y + box.height + 1);
    if (detail) assert.equal(await top(content), record.factScroll);
    await page.screenshot({ path: join(output, name + '-last.png') });
    await query.press('ArrowDown');
    await reset(list);
  }

  for (const size of phone ? ['default'] : ['default', 'taller', 'full']) {
    let target;
    if (size !== 'default') {
      const grip = await edge.boundingBox();
      const x = grip.x + grip.width / 2;
      await page.mouse.move(x, grip.y + 4);
      await page.mouse.down();
      target = size === 'full' ? Number(await edge.getAttribute('aria-valuemax')) : 600;
      const { height } = await sheet.boundingBox();
      await page.mouse.move(x, size === 'full' ? 1 : grip.y + 4 + height - target, { steps: 10 });
      await page.mouse.up();
      assert.ok(await sheet.evaluate(n => n.hasAttribute('data-pencil-height')));
    }
    await check(size, false);
    if (target !== undefined) assert.ok(Math.abs((await sheet.boundingBox()).height - target) <= 1, size);
    await use(facts.first());
    await content.waitFor();
    await check(size, true);
    await use(sheet.locator('.knowledge-card-close'));
    await content.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(faults, []);
  await page.close();
}

try {
  const origin = await seed();
  for (const engine of ['chromium', 'webkit']) {
    const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const width of [1280, 390]) await exercise(browser, engine, origin, width);
    } finally {
      await browser.close();
    }
  }
} finally {
  fixture.stdin.end();
  const { code } = await exit;
  await writeFile(join(output, 'scroll.json'), JSON.stringify(results, null, 2) + '\n');
  assert.equal(code, 0, errors());
}
